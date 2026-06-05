"""captcha.py — 恐龙验证码服务端核心逻辑（与具体 Web 框架无关）

职责：
  1. 颁发 challenge（随机 seed + 阈值 + sim 配置），一次性。
  2. 校验 verify：用 seed + 玩家提交的 jump_ticks **服务端重放算分**，
     达标才签发一次性 verification token。
  3. 业务侧 consume_token 一次性核销。

安全模型：
  - 分数完全由服务端重放得出，前端伪造 distance/score/token 均无效。
  - challenge 一次性：无论成功失败都消费，杜绝对同一 seed 暴力试不同操作。
  - token 一次性 + 短时效，绑定到对应 challenge。
  - 已知局限：seed 必须下发给前端才能玩，故“写脚本求解”的高级 bot 仍可通过，
    这是所有客户端技能验证码的共性，需配合限流/风控。详见 README。

存储是可替换的：默认 MemoryStore（单机/演示）。生产可换 Redis，只要实现
同样的 get/set/delete/incr 语义即可。
"""

import hmac
import os
import secrets
import time
from hashlib import sha256

from dino_sim import DEFAULT_CONFIG, replay


# ----------------------------- 存储（可替换） -----------------------------
class MemoryStore:
    """带 TTL 的进程内存储。生产环境请替换为 Redis 等共享存储。"""

    def __init__(self):
        self._d = {}  # key -> (value, expire_ts)

    def set(self, key, value, ttl):
        self._d[key] = (value, time.time() + ttl)

    def get(self, key):
        item = self._d.get(key)
        if not item:
            return None
        value, exp = item
        if time.time() > exp:
            self._d.pop(key, None)
            return None
        return value

    def delete(self, key):
        self._d.pop(key, None)

    def gc(self):
        now = time.time()
        for k in [k for k, (_, e) in self._d.items() if now > e]:
            self._d.pop(k, None)


# ----------------------------- 服务 -----------------------------
class CaptchaError(Exception):
    """带稳定错误码，方便前端/业务区分处理。"""

    def __init__(self, code, message):
        super().__init__(message)
        self.code = code
        self.message = message


class CaptchaService:
    def __init__(
        self,
        store=None,
        config=None,
        secret=None,
        default_threshold=100,
        challenge_ttl=120,   # challenge 有效期（秒）
        token_ttl=120,       # token 有效期（秒）
    ):
        self.store = store or MemoryStore()
        self.config = config or DEFAULT_CONFIG
        self.secret = secret or os.urandom(32)
        self.default_threshold = default_threshold
        self.challenge_ttl = challenge_ttl
        self.token_ttl = token_ttl

    # ---- 1. 颁发 challenge ----
    def new_challenge(self, threshold=None):
        threshold = int(threshold or self.default_threshold)
        cid = secrets.token_urlsafe(18)
        seed = secrets.randbits(32) or 1  # 非零 uint32
        rec = {
            "seed": seed,
            "threshold": threshold,
            "created": time.time(),
            "used": False,
        }
        self.store.set("ch:" + cid, rec, self.challenge_ttl)
        # 下发给前端：seed 不是机密；HMAC secret 永不下发
        return {
            "challengeId": cid,
            "seed": seed,
            "threshold": threshold,
            "config": self.config,
            "ttl": self.challenge_ttl,
        }

    # ---- 2. 校验 verify ----
    def verify(self, challenge_id, downs, ups=None):
        rec = self.store.get("ch:" + str(challenge_id))
        if not rec:
            raise CaptchaError("challenge_not_found", "challenge 不存在或已过期")
        if rec["used"]:
            raise CaptchaError("challenge_used", "challenge 已被使用")

        # 一次性：无论成败都消费，防止对同一 seed 暴力试操作
        rec["used"] = True
        self.store.set("ch:" + str(challenge_id), rec, self.challenge_ttl)

        downs = self._sanitize_ticks(downs, "downs")
        ups = self._sanitize_ticks(ups or [], "ups")

        result = replay(rec["seed"], self.config, rec["threshold"], downs, ups)
        if not result["passed"]:
            reason = "crashed" if result["crashed"] else "not_reached"
            raise CaptchaError(
                "verify_failed",
                "未通过（{}），得分 {}".format(reason, result["score"]),
            )

        token = self._issue_token(challenge_id, result["score"])
        return {"token": token, "score": result["score"]}

    # ---- 3. 业务侧核销 token ----
    def consume_token(self, token):
        if not token or not isinstance(token, str):
            return False
        rec = self.store.get("tk:" + token)
        if not rec or rec.get("used"):
            return False
        # 防伪：校验 HMAC（即便存储被旁路，也无法伪造）
        if not hmac.compare_digest(rec["sig"], self._sign(token, rec["score"])):
            return False
        rec["used"] = True
        self.store.set("tk:" + token, rec, self.token_ttl)
        return True

    # ----------------------------- 内部 -----------------------------
    def _sanitize_ticks(self, ticks, name):
        if not isinstance(ticks, list):
            raise CaptchaError("bad_input", name + " 必须是数组")
        max_ticks = self.config["maxTicks"]
        max_n = max_ticks // 4 + 8  # 物理上不可能比这更频繁的有效操作
        if len(ticks) > max_n:
            raise CaptchaError("bad_input", name + " 操作过多")
        out = []
        last = -1
        for t in ticks:
            if not isinstance(t, int) or isinstance(t, bool):
                raise CaptchaError("bad_input", "tick 必须是整数")
            if t < 0 or t >= max_ticks:
                raise CaptchaError("bad_input", "tick 越界")
            if t <= last:
                raise CaptchaError("bad_input", name + " 必须严格递增且唯一")
            out.append(t)
            last = t
        return out

    def _sign(self, token, score):
        msg = "{}:{}".format(token, score).encode()
        return hmac.new(self.secret, msg, sha256).hexdigest()

    def _issue_token(self, challenge_id, score):
        token = secrets.token_urlsafe(24)
        rec = {
            "challengeId": challenge_id,
            "score": score,
            "created": time.time(),
            "used": False,
            "sig": self._sign(token, score),
        }
        self.store.set("tk:" + token, rec, self.token_ttl)
        return token
