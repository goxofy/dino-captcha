/*!
 * dino-renderer.js — 客户端渲染层 + 输入采集（Chrome 精灵 + 变高跳手感）
 *
 * 逻辑用 dino-sim.js 固定步进推进；rAF 只决定一帧跑几个 tick，不参与逻辑。
 * 输入：keydown/pointerdown = 起跳(down)，keyup/pointerup = 松手(up)，长按跳更高。
 * 记录有效的 down/up tick（jumpDowns / jumpUps）交服务端重放。
 *
 * 画风：用 window.DinoSprites（dino-sprites.js）里的 Chrome 原版精灵绘制；
 * 若精灵未就绪则退化为简单方块，保证仍可玩。
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory(require('./dino-sim.js'));
  } else {
    root.DinoRenderer = factory(root.DinoSim);
  }
})(typeof self !== 'undefined' ? self : this, function (DinoSim) {
  'use strict';

  function sprites() { return root().DinoSprites; }
  function root() { return typeof self !== 'undefined' ? self : window; }
  function loaded(img) { return img && img.complete && img.naturalWidth > 0; }

  function DinoRenderer(opts) {
    this.canvas = opts.canvas;
    this.ctx = this.canvas.getContext('2d');
    this.cfg = opts.config || DinoSim.DEFAULT_CONFIG;
    this.seed = opts.seed || 1;
    this.threshold = opts.threshold || 50;
    this.onPass = opts.onPass || function () {};
    this.onCrash = opts.onCrash || function () {};
    this.onState = opts.onState || function () {};

    this.canvas.width = this.cfg.worldW;
    this.canvas.height = this.cfg.worldH;

    this.msPerTick = 1000 / this.cfg.tickRate;
    this.state = null;
    this.running = false;
    this.started = false;
    this.done = false;
    this.passedFired = false;
    this.pendingDown = false;
    this.pendingUp = false;
    this.clouds = [];
    this._acc = 0;
    this._last = 0;
    this._raf = 0;

    this._bindInput();
    this.reset();
  }

  DinoRenderer.prototype.reset = function () {
    this.state = DinoSim.createState(this.seed, this.cfg);
    this.started = false;
    this.done = false;
    this.passedFired = false;
    this.pendingDown = false;
    this.pendingUp = false;
    this.clouds = [];
    this._acc = 0;
    this._render();
  };

  DinoRenderer.prototype.start = function () {
    if (this.running) return;
    this.running = true;
    this._last = 0;
    var self = this;
    this._raf = requestAnimationFrame(function (ts) { self._loop(ts); });
  };

  DinoRenderer.prototype.stop = function () {
    this.running = false;
    if (this._raf) cancelAnimationFrame(this._raf);
    this._raf = 0;
  };

  DinoRenderer.prototype.getInputs = function () {
    return { downs: this.state.jumpDowns.slice(), ups: this.state.jumpUps.slice() };
  };
  DinoRenderer.prototype.getScore = function () { return this.state.score; };

  DinoRenderer.prototype._requestDown = function () {
    if (this.done) return;
    if (!this.started) this.started = true;
    this.pendingDown = true;
  };
  DinoRenderer.prototype._requestUp = function () {
    if (this.done) return;
    this.pendingUp = true;
  };

  DinoRenderer.prototype._bindInput = function () {
    var self = this;
    function isJumpKey(e) {
      return e.code === 'Space' || e.code === 'ArrowUp' || e.key === ' ' || e.key === 'ArrowUp';
    }
    function typingTarget() {
      var ae = document.activeElement;
      if (!ae) return false;
      var t = ae.tagName;
      return t === 'INPUT' || t === 'TEXTAREA' || t === 'SELECT' || t === 'BUTTON' || ae.isContentEditable;
    }
    this._onKeyDown = function (e) {
      if (typingTarget() || !isJumpKey(e)) return;
      e.preventDefault();
      if (!e.repeat) self._requestDown();   // 忽略系统重复，按住=一次起跳
    };
    this._onKeyUp = function (e) {
      if (!isJumpKey(e)) return;
      self._requestUp();
    };
    this._onPointerDown = function (e) { e.preventDefault(); self.canvas.focus(); self._requestDown(); };
    this._onPointerUp = function () { self._requestUp(); };

    this.canvas.setAttribute('tabindex', '0');
    document.addEventListener('keydown', this._onKeyDown);
    document.addEventListener('keyup', this._onKeyUp);
    this.canvas.addEventListener('pointerdown', this._onPointerDown);
    root().addEventListener('pointerup', this._onPointerUp);
  };

  DinoRenderer.prototype.destroy = function () {
    this.stop();
    document.removeEventListener('keydown', this._onKeyDown);
    document.removeEventListener('keyup', this._onKeyUp);
    this.canvas.removeEventListener('pointerdown', this._onPointerDown);
    root().removeEventListener('pointerup', this._onPointerUp);
  };

  DinoRenderer.prototype._loop = function (ts) {
    if (!this.running) return;
    var self = this;
    if (!this._last) this._last = ts;
    var dt = ts - this._last;
    this._last = ts;
    if (dt > 250) dt = 250;

    if (this.started && !this.done) {
      this._acc += dt;
      var steps = 0;
      while (this._acc >= this.msPerTick && !this.done && steps < 8) {
        var down = this.pendingDown; this.pendingDown = false;
        var up = this.pendingUp; this.pendingUp = false;
        DinoSim.step(this.state, down, up);
        this._updateClouds();
        this._acc -= this.msPerTick;
        steps++;
        this.onState(this.state);
        // 达到目标分：触发一次验证，但游戏不停止，玩家可继续玩
        if (!this.passedFired && this.state.score >= this.threshold) {
          this.passedFired = true;
          var io = this.getInputs();
          this.onPass({ score: this.state.score, downs: io.downs, ups: io.ups });
        }
        if (this.state.crashed) { this._finish(); break; }
      }
    }

    this._render();
    if (this.running) {
      this._raf = requestAnimationFrame(function (t) { self._loop(t); });
    }
  };

  DinoRenderer.prototype._finish = function () {
    this.done = true;
    this.stop();
    this._render();
    this.onCrash({ score: this.state.score, passed: this.passedFired });
  };

  // 云：纯装饰，不影响判分（用 Math.random，非确定性也无妨）
  DinoRenderer.prototype._updateClouds = function () {
    var cfg = this.cfg;
    var speedPx = (this.state.speedFp / 1000);
    for (var i = 0; i < this.clouds.length; i++) this.clouds[i].x -= speedPx * 0.2;
    this.clouds = this.clouds.filter(function (c) { return c.x > -60; });
    var rightmost = 0;
    for (var j = 0; j < this.clouds.length; j++) rightmost = Math.max(rightmost, this.clouds[j].x);
    if (this.clouds.length < 3 && (this.clouds.length === 0 || rightmost < cfg.worldW - 160)) {
      this.clouds.push({ x: cfg.worldW + Math.random() * 120, y: 20 + Math.random() * 50 });
    }
  };

  // Chrome 风格分数：HI <目标> <当前>，用文字精灵画数字
  DinoRenderer.prototype._drawScore = function (ctx, SP, scale, score) {
    var T = SP.text, img = SP.images.text, y = 10;
    var seq = [T.H, T.I, -1];                       // H, I, 空格
    var gd = ('00000' + this.threshold).slice(-5).split('');
    var cd = ('00000' + score).slice(-5).split('');
    var i;
    for (i = 0; i < gd.length; i++) seq.push(+gd[i]);
    seq.push(-1);                                    // 空格
    for (i = 0; i < cd.length; i++) seq.push(+cd[i]);
    var x = this.cfg.worldW - 10 - seq.length * T.dest;
    for (i = 0; i < seq.length; i++) {
      var c = seq[i];
      if (c >= 0) ctx.drawImage(img, c * T.w * scale, 0, T.w * scale, T.h * scale,
        x + i * T.dest, y, T.w, T.h);
    }
  };

  // ----------------------------- 绘制 -----------------------------
  DinoRenderer.prototype._render = function () {
    var ctx = this.ctx, cfg = this.cfg, st = this.state;
    var W = cfg.worldW, H = cfg.worldH, SP = sprites();
    var scale = SP ? SP.scale : 1;
    var dist = DinoSim.distPxOf(st);
    ctx.clearRect(0, 0, W, H);

    // 云
    if (SP && loaded(SP.images.cloud)) {
      var ci = SP.images.cloud, cw = SP.cloud.w, ch = SP.cloud.h;
      for (var c = 0; c < this.clouds.length; c++) {
        ctx.drawImage(ci, 0, 0, cw * scale, ch * scale, this.clouds[c].x | 0, this.clouds[c].y | 0, cw, ch);
      }
    }

    // 地面（横向滚动的地平线）
    var lineY = cfg.baseY;
    if (SP && loaded(SP.images.horizon)) {
      var hi = SP.images.horizon, hw = SP.horizon.w, hh = SP.horizon.h;
      var off = -(dist % hw);
      for (var seg = 0; seg <= Math.ceil(W / hw); seg++) {
        ctx.drawImage(hi, 0, 0, hw * scale, hh * scale, off + seg * hw, lineY, hw, hh);
      }
    } else {
      ctx.strokeStyle = '#535353'; ctx.lineWidth = 2;
      ctx.beginPath(); ctx.moveTo(0, lineY + 1); ctx.lineTo(W, lineY + 1); ctx.stroke();
    }

    // 障碍（成簇：从精灵 strip 连续画 size 株）
    for (var i = 0; i < st.obstacles.length; i++) {
      var ob = st.obstacles[i];
      var ox = DinoSim.obstacleScreenX(st, ob);
      var oy = cfg.baseY - ob.h;
      var img = SP && SP.images[ob.sprite];
      if (loaded(img)) {
        ctx.drawImage(img, 0, 0, (ob.unitW * ob.size) * scale, ob.h * scale, ox, oy, ob.w, ob.h);
      } else {
        ctx.fillStyle = '#535353'; ctx.fillRect(ox, oy, ob.w, ob.h);
      }
    }

    // 恐龙
    var feet = cfg.baseY - DinoSim.yOffPxOf(st);
    var trexImg = SP && SP.images.trex;
    if (loaded(trexImg)) {
      var fx;
      if (st.crashed) fx = SP.trex.frames.CRASH;
      else if (!this.started) fx = SP.trex.frames.WAIT;
      else if (!st.grounded) fx = SP.trex.frames.JUMP;
      else fx = ((st.tick / 6) | 0) % 2 ? SP.trex.frames.RUN2 : SP.trex.frames.RUN1;
      ctx.drawImage(trexImg, fx * scale, 0, SP.trex.w * scale, SP.trex.h * scale,
        cfg.trexX, feet - SP.trex.h, SP.trex.w, SP.trex.h);
    } else {
      ctx.fillStyle = st.crashed ? '#b23b3b' : '#535353';
      ctx.fillRect(cfg.trexX, feet - cfg.trexH, cfg.trexW, cfg.trexH);
    }

    // 分数（Chrome 风格精灵数字：HI <目标> <当前>，右上角）
    if (SP && loaded(SP.images.text)) {
      this._drawScore(ctx, SP, scale, st.score);
    } else {
      ctx.fillStyle = '#535353'; ctx.font = 'bold 14px monospace'; ctx.textAlign = 'right';
      ctx.fillText('HI ' + ('00000' + this.threshold).slice(-5) + ' ' +
        ('00000' + st.score).slice(-5), W - 10, 22);
      ctx.textAlign = 'left';
    }

    if (!this.started) {
      ctx.fillStyle = '#5f6368';
      ctx.font = '14px sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText('点击此处并按 空格 / ↑ 起跳（长按跳更高）', W / 2, H / 2 - 10);
      ctx.textAlign = 'left';
    }
  };

  return DinoRenderer;
});
