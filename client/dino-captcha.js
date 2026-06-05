/*!
 * dino-captcha.js — 恐龙验证码前端组件（防篡改版，需配合后端）
 *
 * 流程：向后端要 challenge(seed) → 玩家用该 seed 跑游戏并记录操作 →
 *       达标后把操作交给后端重放校验 → 后端发 token → 业务请求带上 token。
 *
 * 依赖：dino-sim.js、dino-renderer.js（同目录）。
 *
 * 用法：
 *   const cap = DinoCaptcha.render('#cap', {
 *     apiBase: '/api/captcha',
 *     onVerified: ({token, score}) => { /* 启用提交、把 token 放进表单 *\/ },
 *   });
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory(require('./dino-sim.js'), require('./dino-renderer.js'));
  } else {
    root.DinoCaptcha = factory(root.DinoSim, root.DinoRenderer);
  }
})(typeof self !== 'undefined' ? self : this, function (DinoSim, DinoRenderer) {
  'use strict';

  var DEFAULTS = {
    apiBase: '/api/captcha',
    title: '安全验证',
    autoFocus: false,
    onVerified: null,
    onReset: null,
    onError: null,
  };

  function resolveEl(t) {
    var el = typeof t === 'string' ? document.querySelector(t) : t;
    if (!el) throw new Error('DinoCaptcha: 找不到容器 ' + t);
    return el;
  }

  function postJSON(url, body) {
    return fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body || {}),
    }).then(function (r) {
      return r.json().then(function (j) { return { ok: r.ok, status: r.status, json: j }; });
    });
  }

  function Captcha(target, userOpts) {
    var opts = Object.assign({}, DEFAULTS, userOpts || {});
    var root = resolveEl(target);

    var state = { verified: false, token: null, score: 0, threshold: 0, renderer: null, challengeId: null };

    root.classList.add('dino-captcha');
    root.setAttribute('data-state', 'loading');
    root.innerHTML =
      '<div class="dino-captcha__header">' +
        '<span class="dino-captcha__title"></span>' +
        '<span class="dino-captcha__status"></span>' +
      '</div>' +
      '<div class="dino-captcha__game"><canvas class="dino-captcha__canvas"></canvas></div>' +
      '<div class="dino-captcha__bar">' +
        '<span class="dino-captcha__score"></span>' +
        '<button class="dino-captcha__retry" type="button">重玩</button>' +
      '</div>' +
      '<div class="dino-captcha__hint">玩游戏越过仙人掌，达到目标分即通过</div>';

    var $title = root.querySelector('.dino-captcha__title');
    var $status = root.querySelector('.dino-captcha__status');
    var $canvas = root.querySelector('.dino-captcha__canvas');
    var $score = root.querySelector('.dino-captcha__score');
    var $retry = root.querySelector('.dino-captcha__retry');
    $title.textContent = opts.title;

    function setState(s) {
      root.setAttribute('data-state', s);
      var map = {
        loading: '加载中…', idle: '待验证', playing: '验证中…',
        verifying: '校验中…', failed: '失败，请重玩', verified: '✓ 已通过',
        error: '出错，请重试',
      };
      $status.textContent = map[s] || '';
      $retry.hidden = !(s === 'failed' || s === 'verified' || s === 'error');
    }

    function renderScore(n, th) {
      $score.textContent = '得分 ' + n + ' / ' + (th || state.threshold);
    }

    function emit(name, detail) {
      root.dispatchEvent(new CustomEvent('dino-captcha:' + name, { detail: detail, bubbles: true }));
    }

    function fail(code, message) {
      setState(code === 'crashed' || code === 'not_reached' ? 'failed' : 'error');
      emit('error', { code: code, message: message });
      if (typeof opts.onError === 'function') opts.onError({ code: code, message: message });
    }

    function onPass(info) {
      if (state.verified) return;
      setState('verifying');
      renderScore(info.score);
      postJSON(opts.apiBase + '/verify', {
        challengeId: state.challengeId, downs: info.downs, ups: info.ups,
      }).then(function (res) {
        if (res.ok && res.json.ok) {
          state.verified = true;
          state.token = res.json.token;
          state.score = res.json.score;
          // 已验证：禁止再次触发校验，玩家可继续玩而不影响验证
          if (state.renderer) state.renderer.onPass = function () {};
          setState('verified');
          renderScore(res.json.score);
          emit('verified', { token: state.token, score: state.score });
          if (typeof opts.onVerified === 'function') opts.onVerified({ token: state.token, score: state.score });
        } else {
          var err = res.json.error || { code: 'verify_failed', message: '校验未通过' };
          fail(err.code, err.message);
        }
      }).catch(function () { fail('network', '网络错误'); });
    }

    function onCrash(info) {
      // 已通过（或正在校验通过的这局）后撞到，不影响验证，提供“再玩一次”
      if (info.passed || state.verified) {
        $retry.textContent = '再玩一次';
        $retry.hidden = false;
        return;
      }
      renderScore(info.score);
      setState('failed');
      emit('failed', { score: info.score });
    }

    function teardownRenderer() {
      if (state.renderer) { try { state.renderer.destroy(); } catch (e) {} state.renderer = null; }
    }

    function loadChallenge() {
      setState('loading');
      teardownRenderer();
      return postJSON(opts.apiBase + '/challenge', {}).then(function (res) {
        if (!res.ok || !res.json.ok) {
          var err = (res.json && res.json.error) || { code: 'challenge_failed', message: '获取验证失败' };
          fail(err.code, err.message);
          return;
        }
        var ch = res.json;
        state.challengeId = ch.challengeId;
        state.threshold = ch.threshold;
        renderScore(0, ch.threshold);
        state.renderer = new DinoRenderer({
          canvas: $canvas,
          seed: ch.seed,
          config: ch.config,
          threshold: ch.threshold,
          onPass: onPass,
          onCrash: onCrash,
          onState: function (st) {
            if (state.verified) return;
            renderScore(st.score, ch.threshold);
            if (st.score > 0 && root.getAttribute('data-state') === 'idle') setState('playing');
          },
        });
        state.renderer.start();
        setState('idle');
        if (opts.autoFocus) $canvas.focus();
      }).catch(function () { fail('network', '网络错误'); });
    }

    function reset() {
      state.verified = false;
      state.token = null;
      state.score = 0;
      emit('reset', {});
      if (typeof opts.onReset === 'function') opts.onReset();
      return loadChallenge();
    }

    // 重玩按钮：已验证 → 本地重开同一局继续玩（保留 token）；未验证 → 取新 challenge
    $retry.addEventListener('click', function () {
      if (state.verified) {
        if (state.renderer) { state.renderer.reset(); state.renderer.start(); }
        $retry.hidden = true;
      } else {
        reset();
      }
    });
    var ready = loadChallenge();

    return {
      el: root,
      ready: ready,
      isVerified: function () { return state.verified; },
      getToken: function () { return state.token; },
      getScore: function () { return state.score; },
      reset: reset,
      destroy: function () {
        teardownRenderer();
        root.innerHTML = '';
        root.removeAttribute('data-state');
        root.classList.remove('dino-captcha');
      },
    };
  }

  return {
    version: '2.0.0',
    render: function (target, opts) { return new Captcha(target, opts); },
  };
});
