// tests/run_js.js — 跑一批 seed，输出结果+轨迹哈希（JSON）。与 run_py.py 必须一致。
// 两类用例：bot 全跳（验证可通关 + 决定论）、随机 down/up（验证变高跳路径决定论）。
const path = require('path');
const Sim = require(path.join(__dirname, '..', 'client', 'dino-sim.js'));

const SEEDS = [];
for (let i = 1; i <= 40; i++) SEEDS.push(i);
SEEDS.push(1337, 99991, 123456789, 2000000000, 4000000000);

const cfg = Sim.DEFAULT_CONFIG;
const TARGET = 50;

// 确定性 bot：障碍临近且在地面就起跳（全跳，不松手）
function botDown(st) {
  if (!st.grounded) return false;
  const front = cfg.trexX + cfg.trexW;
  const speedPx = (st.speedFp / 1000) | 0;
  const lead = speedPx * 12 + 8;
  let best = -1;
  for (const ob of st.obstacles) {
    const g = Sim.obstacleScreenX(st, ob) - front;
    if (g >= 0 && (best < 0 || g < best)) best = g;
  }
  return best >= 0 && best <= lead;
}

function u32(v) { return v >>> 0; }
function fold(h, v) { h = u32(h ^ u32(v)); return u32(Math.imul(h, 16777619)); }
function foldState(h, st) {
  h = fold(h, st.distFp); h = fold(h, st.yOffT); h = fold(h, st.vyT);
  h = fold(h, st.rng); h = fold(h, st.obstacles.length);
  h = fold(h, st.grounded ? 1 : 0); h = fold(h, st.crashed ? 1 : 0); h = fold(h, st.score);
  return h;
}

function runBot(seed) {
  const st = Sim.createState(seed, cfg);
  let h = 2166136261 >>> 0, passedTick = -1;
  for (let t = 0; t < cfg.maxTicks; t++) {
    Sim.step(st, botDown(st), false);
    h = foldState(h, st);
    if (passedTick < 0 && st.score >= TARGET && !st.crashed) passedTick = t;
    if (st.crashed) break;
  }
  return { crashed: st.crashed, score: st.score, tick: st.tick,
           downs: st.jumpDowns.length, passedTick: passedTick, hash: h >>> 0 };
}

// 随机 down/up（独立 PRNG，与 Python 一致）跑固定 600 tick，纯决定论检查
function runRandom(seed) {
  const st = Sim.createState(seed, cfg);
  let r = (seed >>> 0) || 1;
  let h = 2166136261 >>> 0;
  for (let t = 0; t < 600; t++) {
    r = Sim.nextRand(r); const down = (r % 7) === 0;
    r = Sim.nextRand(r); const up = (r % 5) === 0;
    Sim.step(st, down, up);
    h = foldState(h, st);
    if (st.crashed) break;
  }
  return { crashed: st.crashed, score: st.score, tick: st.tick,
           downs: st.jumpDowns.length, ups: st.jumpUps.length, hash: h >>> 0 };
}

const out = SEEDS.map((s) => ({ seed: s, bot: runBot(s), rand: runRandom(s) }));
process.stdout.write(JSON.stringify(out));
