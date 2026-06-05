/*!
 * dino-sim.js — 确定性恐龙游戏内核（前后端共享逻辑的 JS 版）
 *
 * 设计要点（保证“同 seed + 同操作 = 同结果”，从而服务端可重放算分）：
 *   1. 纯整数运算（水平用定点 *1000，垂直用定点 *10），不依赖浮点累加误差；
 *   2. 固定时间步（一个 tick 一步），不依赖 requestAnimationFrame 真实时间；
 *   3. 自带 32 位 PRNG（xorshift32），与 Python 版逐位一致；
 *   4. 复刻 Chrome 原版手感：变高跳（按下起跳、松开/到顶封顶下落）。
 *   5. 不触碰 DOM，可在浏览器和 Node 里运行。
 *
 * 输入模型：每 tick 两个布尔 —— down(本 tick 是否按下跳跃) / up(本 tick 是否松开)。
 * 客户端记录“有效的”按下/松开 tick（jumpDowns / jumpUps），交服务端重放。
 *
 * ⚠️ 这里的逻辑必须与 server/dino_sim.py 完全一致，改动需同步并跑 tests 校验。
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();           // Node（测试用）
  } else {
    root.DinoSim = factory();             // 浏览器
  }
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  // —— 默认配置（服务端是唯一权威，会随 challenge 下发；此处仅作离线/测试默认）——
  var DEFAULT_CONFIG = {
    tickRate: 60,
    worldW: 600,
    worldH: 220,
    baseY: 190,         // 地面基线（距画布顶部 px），恐龙与障碍的“脚”都在这条线上
    trexX: 50,          // Chrome START_X_POS
    trexW: 44,          // 精灵帧尺寸
    trexH: 47,
    hitInsetX: 8,       // 碰撞盒内缩，手感更宽容
    hitInsetY: 6,

    // 垂直（定点 *10，复刻 Chrome：GRAVITY 0.6 / 初速 10 / 松手降速 5）
    gravityT: 6,        // 0.6 px/tick^2
    jumpVelT: 100,      // 10.0 px/tick 起跳初速（向上为正）
    dropVelT: 50,       // 5.0 松手/到顶后的封顶上升速度
    minJumpPx: 30,      // 升过此高度才允许被“松手”打断（保证最小跳跃）
    maxJumpPx: 63,      // 升到此高度自动封顶（对应 Chrome MAX_JUMP_HEIGHT）

    // 水平（定点 *1000，复刻 Chrome：SPEED 6 / MAX 12 / ACCEL 0.001）
    speedStart: 6000,
    speedMax: 12000,
    speedAccel: 1,
    coeffNum: 25,       // 分数 = distancePx * 25 / 1000 （=0.025，与 Chrome 一致）
    coeffDen: 1000,

    firstObstacle: 200, // px：第一个障碍出现前的距离
    gapMin: 240,        // px：障碍最小间隔
    gapRange: 200,      // px：随机额外间隔 [0, gapRange)
    gapSpeedFactor: 12, // 速度越快间隔越大：gap += (speedPx-6)*factor
    obstacles: [        // 障碍类型（仙人掌），碰撞/渲染用宽高（与精灵一致）
      { w: 17, h: 35, sprite: 'cactusSmall', maxLen: 3 },  // 小仙人掌可 1~3 株成簇
      { w: 25, h: 50, sprite: 'cactusLarge', maxLen: 2 }   // 大仙人掌可 1~2 株成簇
    ],
    maxTicks: 3600      // 单局最大 tick（约 60s @60Hz），限制服务端计算量
  };

  // —— 32 位 PRNG：xorshift32。state 为非零 uint32 ——
  function nextRand(s) {
    s ^= (s << 13); s = s >>> 0;
    s ^= (s >>> 17);
    s ^= (s << 5);  s = s >>> 0;
    return s >>> 0;
  }

  function createState(seed, cfg) {
    cfg = cfg || DEFAULT_CONFIG;
    var s = (seed >>> 0) || 1;            // 保证非零
    return {
      cfg: cfg,
      rng: s,
      tick: 0,
      speedFp: cfg.speedStart,
      distFp: 0,                          // 已跑距离（定点 px*1000）
      yOffT: 0,                           // 恐龙离地高度（定点 *10，>=0 向上）
      vyT: 0,                             // 垂直速度（定点 *10，>0 向上）
      grounded: true,
      jumping: false,
      reachedMin: false,
      obstacles: [],                      // {spawnDist, w, h, sprite}
      distNextObstacle: cfg.firstObstacle,
      crashed: false,
      score: 0,
      jumpDowns: [],                      // 记录有效按下 tick
      jumpUps: []                         // 记录有效松开 tick
    };
  }

  function distPxOf(st) { return (st.distFp / 1000) | 0; }
  function yOffPxOf(st) { return (st.yOffT / 10) | 0; }

  // 障碍当前屏幕 x（左边缘）
  function obstacleScreenX(st, ob) {
    return st.cfg.worldW - (distPxOf(st) - ob.spawnDist);
  }

  // 恐龙碰撞盒
  function trexBox(st) {
    var cfg = st.cfg;
    var feet = cfg.baseY - yOffPxOf(st);           // 跳跃时整只恐龙抬高
    var top = feet - cfg.trexH;
    return {
      x1: cfg.trexX + cfg.hitInsetX,
      y1: top + cfg.hitInsetY,
      x2: cfg.trexX + cfg.trexW - cfg.hitInsetX,
      y2: feet
    };
  }

  function overlap(a, bx1, by1, bx2, by2) {
    return a.x1 < bx2 && a.x2 > bx1 && a.y1 < by2 && a.y2 > by1;
  }

  // 松手/到顶：若已过最小高度且还在快速上升，则把上升速度封顶 → 变高跳的关键
  function endJump(st) {
    if (st.reachedMin && st.vyT > st.cfg.dropVelT) st.vyT = st.cfg.dropVelT;
  }

  /**
   * 推进一个 tick。down=本 tick 按下跳跃；up=本 tick 松开。
   */
  function step(st, down, up) {
    var cfg = st.cfg;

    // 1) 起跳（仅地面有效）
    if (down && st.grounded) {
      st.vyT = cfg.jumpVelT;
      st.grounded = false;
      st.jumping = true;
      st.reachedMin = false;
      st.jumpDowns.push(st.tick);
    }
    // 2) 松手（仅在跳跃中有效）
    if (up && st.jumping) {
      endJump(st);
      st.jumpUps.push(st.tick);
    }

    // 3) 垂直物理（复刻 Chrome updateJump 顺序：先移动、再加重力、再判定）
    if (!st.grounded) {
      st.yOffT += st.vyT;
      st.vyT -= cfg.gravityT;
      var yp = (st.yOffT / 10) | 0;
      if (yp >= cfg.minJumpPx) st.reachedMin = true;
      if (yp >= cfg.maxJumpPx) endJump(st);
      if (st.yOffT <= 0) {
        st.yOffT = 0; st.vyT = 0; st.grounded = true; st.jumping = false;
      }
    }

    // 4) 加速
    st.speedFp += cfg.speedAccel;
    if (st.speedFp > cfg.speedMax) st.speedFp = cfg.speedMax;

    // 5) 前进
    st.distFp += st.speedFp;
    var distPx = distPxOf(st);
    var speedPx = (st.speedFp / 1000) | 0;

    // 6) 生成障碍（PRNG 调用顺序必须与 Python 版一致：类型 → 株数 → 间隔）
    if (distPx >= st.distNextObstacle) {
      st.rng = nextRand(st.rng);
      var type = st.rng % cfg.obstacles.length;
      var def = cfg.obstacles[type];
      st.rng = nextRand(st.rng);
      var size = 1 + st.rng % def.maxLen;          // 成簇株数
      st.rng = nextRand(st.rng);
      var gapRand = st.rng % cfg.gapRange;
      st.obstacles.push({
        spawnDist: distPx, w: def.w * size, h: def.h,
        sprite: def.sprite, size: size, unitW: def.w
      });
      var gap = cfg.gapMin + gapRand + (speedPx - 6) * cfg.gapSpeedFactor;
      st.distNextObstacle = distPx + gap;
    }

    // 7) 移除离场障碍
    var alive = [];
    for (var i = 0; i < st.obstacles.length; i++) {
      var ob = st.obstacles[i];
      if (distPx - ob.spawnDist <= cfg.worldW + ob.w) alive.push(ob);
    }
    st.obstacles = alive;

    // 8) 碰撞检测
    var box = trexBox(st);
    for (var j = 0; j < st.obstacles.length; j++) {
      var o = st.obstacles[j];
      var ox = obstacleScreenX(st, o);
      var oy = cfg.baseY - o.h;
      if (overlap(box, ox, oy, ox + o.w, cfg.baseY)) {
        st.crashed = true;
        break;
      }
    }

    // 9) 计分
    st.score = ((st.distFp * cfg.coeffNum) / (1000 * cfg.coeffDen)) | 0;

    st.tick += 1;
  }

  /**
   * 服务端重放：用 seed + 操作（downs/ups）跑完整一局，自己算分。
   * 返回 {passed, crashed, timedout, score, tick}
   */
  function replay(seed, cfg, threshold, downs, ups) {
    cfg = cfg || DEFAULT_CONFIG;
    var dset = {}, uset = {}, k;
    for (k = 0; k < downs.length; k++) dset[downs[k]] = true;
    for (k = 0; ups && k < ups.length; k++) uset[ups[k]] = true;
    var st = createState(seed, cfg);
    for (var t = 0; t < cfg.maxTicks; t++) {
      step(st, !!dset[t], !!uset[t]);
      if (st.crashed) return { passed: false, crashed: true, timedout: false, score: st.score, tick: t };
      if (st.score >= threshold) return { passed: true, crashed: false, timedout: false, score: st.score, tick: t };
    }
    return { passed: false, crashed: false, timedout: true, score: st.score, tick: cfg.maxTicks };
  }

  return {
    DEFAULT_CONFIG: DEFAULT_CONFIG,
    nextRand: nextRand,
    createState: createState,
    step: step,
    replay: replay,
    trexBox: trexBox,
    obstacleScreenX: obstacleScreenX,
    distPxOf: distPxOf,
    yOffPxOf: yOffPxOf
  };
});
