"""app.py — 最小可运行的 Flask 演示服务

路由：
  GET  /                          演示登录页
  GET  /client/<file>             前端组件静态资源
  POST /api/captcha/challenge     颁发 challenge
  POST /api/captcha/verify        校验游戏过程，发 token
  POST /api/login                 业务接口，核销 token 才放行

运行：
  cd server && pip install -r requirements.txt && python app.py
  打开 http://127.0.0.1:5000
"""
import os
import time

from flask import Flask, jsonify, request, send_from_directory

from captcha import CaptchaService, CaptchaError

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
CLIENT_DIR = os.path.join(ROOT, "client")
DEMO_DIR = os.path.join(ROOT, "demo")

app = Flask(__name__)

# 单实例服务（内存存储）。生产请注入 Redis 版 store 并固定 secret。
captcha = CaptchaService(
    default_threshold=int(os.environ.get("DINO_THRESHOLD", "100")),
    secret=os.environ.get("DINO_SECRET", "").encode() or None,
)

# —— 极简限流（每 IP 滑动窗口）。生产请换成专门的限流中间件/网关 ——
_RATE = {}  # ip -> [timestamps]
_RATE_MAX = 30        # 每窗口最多请求数
_RATE_WINDOW = 60.0   # 窗口秒数


def rate_limited(ip):
    now = time.time()
    bucket = [t for t in _RATE.get(ip, []) if now - t < _RATE_WINDOW]
    if len(bucket) >= _RATE_MAX:
        _RATE[ip] = bucket
        return True
    bucket.append(now)
    _RATE[ip] = bucket
    return False


def client_ip():
    return request.headers.get("X-Forwarded-For", request.remote_addr or "").split(",")[0].strip()


# ----------------------------- 静态 -----------------------------
@app.get("/")
def index():
    return send_from_directory(DEMO_DIR, "index.html")


@app.get("/client/<path:fname>")
def client_files(fname):
    return send_from_directory(CLIENT_DIR, fname)


# ----------------------------- API -----------------------------
@app.post("/api/captcha/challenge")
def api_challenge():
    if rate_limited(client_ip()):
        return jsonify(ok=False, error={"code": "rate_limited", "message": "请求过于频繁"}), 429
    data = request.get_json(silent=True) or {}
    # 阈值由服务端决定，忽略前端传入（前端不可调难度）
    ch = captcha.new_challenge()
    return jsonify(ok=True, **ch)


@app.post("/api/captcha/verify")
def api_verify():
    if rate_limited(client_ip()):
        return jsonify(ok=False, error={"code": "rate_limited", "message": "请求过于频繁"}), 429
    data = request.get_json(silent=True) or {}
    cid = data.get("challengeId")
    downs = data.get("downs")
    ups = data.get("ups")
    try:
        result = captcha.verify(cid, downs, ups)
    except CaptchaError as e:
        return jsonify(ok=False, error={"code": e.code, "message": e.message}), 400
    return jsonify(ok=True, token=result["token"], score=result["score"])


@app.post("/api/login")
def api_login():
    data = request.get_json(silent=True) or {}
    username = (data.get("username") or "").strip()
    password = data.get("password") or ""
    token = data.get("captcha_token")

    if not captcha.consume_token(token):
        return jsonify(ok=False, error={"code": "captcha_required",
                                        "message": "人机验证未通过或已失效"}), 403

    # —— 这里才是你真正的登录逻辑（演示：任意非空账号密码即成功）——
    if not username or not password:
        return jsonify(ok=False, error={"code": "bad_credentials",
                                        "message": "请输入用户名和密码"}), 400

    return jsonify(ok=True, message="登录成功（演示）", user=username)


if __name__ == "__main__":
    app.run(host="0.0.0.0", port=5000, debug=True)
