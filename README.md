# DinoCaptcha 🦖

把 Chrome 离线小恐龙游戏改造成的**防篡改人机验证码**。玩家越过仙人掌、得分达到目标即通过验证。
核心在于：**分数不由前端决定，而是服务端用玩家的操作重新模拟整局算出来的**，因此改前端分数、
伪造 token 都无效。

![演示截图](show.png)

- 前端：原生 JS（无框架），Chrome 原版精灵 + 原版手感（变高跳）
- 后端：Python（示例用 Flask），与前端共享同一套确定性游戏内核
- 自带：可复用组件、可运行的登录 demo、跨语言一致性测试、端到端测试

---

## 目录

- [防篡改原理](#防篡改原理确定性重放)
- [目录结构](#目录结构)
- [快速开始](#快速开始)
- [前端用法](#前端用法)
- [后端接入](#后端接入)
- [配置与调难度](#配置与调难度)
- [测试](#测试)
- [安全边界](#安全边界务必了解)
- [素材来源与许可](#素材来源与许可)

---

## 防篡改原理：确定性重放

普通做法（前端玩、前端报分、后端签发）并不安全，因为“分数”是前端说了算。本项目把判分权收回服务端：

1. **游戏内核是确定性的**：纯整数运算（水平定点 ×1000、垂直定点 ×10）、固定时间步、自带 32 位
   PRNG（xorshift32）。于是“**同一个 seed + 同一串操作 = 同一个结果**”。
2. **同一套逻辑前后端各一份**：`client/dino-sim.js` ↔ `server/dino_sim.py`，常量、公式、PRNG
   调用顺序逐行对齐，并用 `tests/conformance.py` 锁死两端逐位一致。
3. **流程**：

```
浏览器                                      服务端
  │  POST /challenge                          │
  │ ──────────────────────────────────────▶  │  生成随机 seed + 阈值，存一次性记录
  │  ◀────────────────────────────────────── │  下发 {challengeId, seed, threshold, config}
  │                                           │
  │  用该 seed 跑游戏，记录每次「按下/松开」的 tick │
  │                                           │
  │  POST /verify {challengeId, downs, ups}   │
  │ ──────────────────────────────────────▶  │  用 seed + 操作 **重放整局、自己算分**
  │  ◀────────────────────────────────────── │  达标 → 发一次性 token；否则失败
  │                                           │
  │  POST /login {..., captcha_token}         │
  │ ──────────────────────────────────────▶  │  核销 token（一次性）→ 执行真正登录
```

前端改 `distance`/`score`、伪造 token、对同一 seed 反复试操作，全部无效：分数是服务端用你的
操作重放出来的，伪造的操作要么撞上仙人掌，要么到不了目标分；challenge / token 都是一次性的。

### 还原 Chrome 原版手感

垂直物理直接复刻 Chrome：重力 0.6、起跳初速 10、**变高跳**（长按跳更高、点一下跳低，松手或到顶
后封顶下落）。为支持变高跳，输入模型记录两类 tick：

- `downs`：有效「按下起跳」的 tick（仅在地面有效）
- `ups`：有效「松开」的 tick（仅在跳跃中有效，用于提前结束上升）

服务端重放时同时使用 downs / ups，因此变高跳也在防篡改校验范围内。

---

## 目录结构

```
client/
  dino-sim.js        确定性游戏内核（浏览器 + Node 测试通用，复刻 Chrome 物理/变高跳）
  dino-sprites.js    Chrome 原版精灵图（base64 内嵌，含 1x/2x，仅用于渲染）
  dino-renderer.js   canvas 渲染 + 输入采集（固定步进驱动 sim，记录按下/松开）
  dino-captcha.js    验证码组件，编排 challenge→play→verify，暴露全局 DinoCaptcha
  dino-captcha.css   样式（含暗色模式）
server/
  dino_sim.py        与 dino-sim.js 完全一致的内核（服务端权威判分）
  captcha.py         challenge/verify/token 逻辑 + 可替换的一次性存储（默认内存版）
  app.py             Flask 示例服务（/challenge /verify /login + 静态托管）
  requirements.txt
demo/
  index.html         登录页演示
tests/
  conformance.py     跨语言一致性测试（JS vs Python 逐位比对 + bot 可通关率）
  run_js.js / run_py.py
  e2e.py             端到端 HTTP 测试（含多种作弊场景应被拒）
```

> 注：`example/`（第三方网页快照）和 `1.png`（原版参考截图）只是参考素材，已在 `.gitignore` 中忽略，
> 不属于本项目代码。

---

## 快速开始

```bash
cd server
python3 -m venv .venv && source .venv/bin/activate
pip install -r requirements.txt
python app.py
# 打开 http://127.0.0.1:5000
```

可用环境变量：

- `DINO_THRESHOLD`：通过所需分数，默认 `100`
- `DINO_SECRET`：HMAC 密钥（生产务必固定，不要用随机值，否则重启后旧 token 失效）

---

## 前端用法

引入顺序：`dino-sprites.js` → `dino-sim.js` → `dino-renderer.js` → `dino-captcha.js`。

```html
<link rel="stylesheet" href="/client/dino-captcha.css">
<script src="/client/dino-sprites.js"></script>
<script src="/client/dino-sim.js"></script>
<script src="/client/dino-renderer.js"></script>
<script src="/client/dino-captcha.js"></script>

<div id="cap"></div>
<script>
  const cap = DinoCaptcha.render('#cap', {
    apiBase: '/api/captcha',                 // 后端前缀
    onVerified: ({ token, score }) => {      // 通过：拿到一次性 token
      // 启用提交按钮、把 token 放进表单，连同业务请求发给后端
    },
  });
</script>
```

### 选项

| 选项 | 说明 |
| --- | --- |
| `apiBase` | 后端接口前缀，默认 `/api/captcha` |
| `title` | 顶部标题，默认「安全验证」 |
| `autoFocus` | 渲染后自动聚焦游戏区，默认 `false` |
| `onVerified(detail)` | 通过回调，`detail = {token, score}` |
| `onReset()` / `onError({code,message})` | 重置 / 出错回调 |

### 实例方法

| 方法 | 说明 |
| --- | --- |
| `cap.isVerified()` | 是否已通过 |
| `cap.getToken()` | 一次性 token（未通过为 `null`） |
| `cap.getScore()` | 当前/最终得分 |
| `cap.reset()` | 重新取一个 challenge 重玩 |
| `cap.destroy()` | 销毁组件，清空容器 |
| `cap.ready` | Promise，首个 challenge 加载完成 |

### 事件（可用 `addEventListener` 监听）

`dino-captcha:verified` `dino-captcha:failed` `dino-captcha:reset` `dino-captcha:error`。

### 交互说明

- 空格 / ↑ 或点击游戏区起跳，**长按跳更高**。
- 达到目标分后**游戏不会停止**，玩家可以继续玩；此时验证已锁定，之后即使撞到也不影响已通过状态，
  并可点「再玩一次」本地重开同一局（不影响 token）。

---

## 后端接入

把判分逻辑用到你自己的项目里（默认内存存储，单进程/演示用）：

```python
from captcha import CaptchaService, CaptchaError

# 生产：传入固定 secret 和共享存储（如 Redis 版 store）
captcha = CaptchaService(default_threshold=100)

# 1) 颁发 challenge
ch = captcha.new_challenge()                  # -> {challengeId, seed, threshold, config, ttl}

# 2) 校验（达标返回 {token, score}，否则抛 CaptchaError）
try:
    res = captcha.verify(challenge_id, downs, ups)   # downs/ups = 玩家按下/松开的 tick 列表
except CaptchaError as e:
    ...  # e.code / e.message

# 3) 业务接口里核销 token（一次性）
if not captcha.consume_token(token):
    abort(403)
```

**HTTP 接口**（见 `server/app.py`）：

- `POST /api/captcha/challenge` → `{ok, challengeId, seed, threshold, config, ttl}`
- `POST /api/captcha/verify` body `{challengeId, downs, ups}` → `{ok, token, score}` 或 `{ok:false, error}`
- `POST /api/login` body `{username, password, captcha_token}` → 核销 token 后才执行登录

**换存储**：实现与 `MemoryStore` 相同的 `set/get/delete` 语义（如 Redis），注入
`CaptchaService(store=...)`，即可支持多实例/重启不丢。

**换后端语言**：把 `dino_sim.py` 按相同逻辑、常量、PRNG 顺序重写一份（Go/PHP/Node…），并参照
`tests/` 的思路做跨语言一致性测试。常量集中在 `DEFAULT_CONFIG` 并随 challenge 下发，能减少分叉点。

---

## 配置与调难度

游戏参数集中在 `server/dino_sim.py` 的 `DEFAULT_CONFIG`（前端会收到同一份）：

- 通过分数：`CaptchaService(default_threshold=...)` 或环境变量 `DINO_THRESHOLD`（**只在服务端设，前端改不了**）
- 障碍：`firstObstacle` / `gapMin` / `gapRange`；仙人掌成簇株数 `obstacles[*].maxLen`
- 手感：`gravityT` / `jumpVelT` / `maxJumpPx`（垂直定点 ×10，复刻 Chrome 0.6 / 10 / 63）
- 速度：`speedStart` / `speedMax` / `speedAccel`（水平定点 ×1000，复刻 Chrome 6 / 12 / 0.001）

> 改动任何 sim 参数后，务必同步改 `client/dino-sim.js` 并重跑 `tests/conformance.py`，
> 保证前后端仍逐位一致；也可跑一遍 bot 可通关率，避免难度调到无解。

---

## 测试

```bash
python3 tests/conformance.py     # 前后端 sim 是否逐位一致 + bot 可通关率
python3 tests/e2e.py             # 完整 HTTP 流程 + 作弊拦截（需先 pip install Flask）
```

- `conformance`：用确定性 bot 跑一批 seed，比对 JS 与 Python 的逐 tick 轨迹哈希（含随机
  按下/松开用例覆盖变高跳路径）。
- `e2e`：用 Flask 测试客户端跑「正常通关→拿 token→登录」，并验证 token 重放、challenge 重放、
  伪造 token、空操作、张冠李戴（套用别 seed 的操作）、越界输入等作弊均被拒。

---

## 安全边界（务必了解）

- ✅ **能防住**：前端改分数/距离、伪造或重放 token、对同一 seed 暴力试操作（challenge 一次性消费）。
- ⚠️ **防不住**：会写求解脚本的高级 bot。因为 seed 必须下发给前端才能玩，攻击者可在本地用确定性
  内核搜索出一套能通关的操作再提交——这是**所有客户端技能验证码的共性**。
- 因此生产环境务必叠加：限流（`app.py` 已内置每 IP 简单限流）、行为风控、必要时提高难度或与其他
  信号组合。本验证码定位是「提升自动化成本 + 趣味交互」，不是单点安全保证。
- token 用 HMAC 签名、一次性、短时效；secret 仅存在服务端，绝不下发。

---

## 素材来源与许可

`client/dino-sprites.js` 内嵌的精灵图来自 Chromium 离线小恐龙游戏（BSD 许可），仅用于渲染。
游戏物理与判分逻辑为本项目实现。
