"""tests/e2e.py — 端到端测试：用 Flask 测试客户端跑完整流程，并验证作弊会被拒。

用法： python3 tests/e2e.py   （需先 pip install Flask）
"""
import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "server"))

import dino_sim as Sim  # noqa: E402
from app import app, captcha  # noqa: E402


# —— 诚实客户端：用 bot 跑游戏（全跳，只用 down），收集到达阈值前的有效按下 tick ——
def solve(seed, cfg, threshold):
    def bot(st):
        if not st["grounded"]:
            return False
        front = cfg["trexX"] + cfg["trexW"]
        speed_px = st["speedFp"] // 1000
        lead = speed_px * 12 + 8
        best = -1
        for ob in st["obstacles"]:
            g = Sim.obstacle_screen_x(st, ob) - front
            if g >= 0 and (best < 0 or g < best):
                best = g
        return best >= 0 and best <= lead

    st = Sim.create_state(seed, cfg)
    for _ in range(cfg["maxTicks"]):
        Sim.step(st, bot(st), False)
        if st["crashed"]:
            return None
        if st["score"] >= threshold:
            return list(st["jumpDowns"])
    return None


PASS = 0
FAIL = 0


def check(name, cond):
    global PASS, FAIL
    if cond:
        PASS += 1
        print("  ✓", name)
    else:
        FAIL += 1
        print("  ✗", name)


def get_challenge(c):
    r = c.post("/api/captcha/challenge", json={})
    j = r.get_json()
    return j


def main():
    c = app.test_client()

    print("[1] 正常流程：玩通关 → 拿 token → 登录成功")
    ch = get_challenge(c)
    inputs = solve(ch["seed"], ch["config"], ch["threshold"])
    check("bot 能解出通关操作", inputs is not None)
    r = c.post("/api/captcha/verify", json={"challengeId": ch["challengeId"], "downs": inputs, "ups": []})
    vj = r.get_json()
    check("verify 通过并返回 token", r.status_code == 200 and vj.get("ok") and vj.get("token"))
    token = vj.get("token")
    r = c.post("/api/login", json={"username": "demo", "password": "demo", "captcha_token": token})
    lj = r.get_json()
    check("登录成功", r.status_code == 200 and lj.get("ok"))

    print("[2] token 一次性：同一 token 再次登录应被拒")
    r = c.post("/api/login", json={"username": "demo", "password": "demo", "captcha_token": token})
    check("重放 token 被拒(403)", r.status_code == 403)

    print("[3] challenge 一次性：同一 challenge 再次 verify 应被拒")
    r = c.post("/api/captcha/verify", json={"challengeId": ch["challengeId"], "downs": inputs, "ups": []})
    j = r.get_json()
    check("重放 challenge 被拒", r.status_code == 400 and j["error"]["code"] == "challenge_used")

    print("[4] 伪造 token：随便编一个应被拒")
    r = c.post("/api/login", json={"username": "demo", "password": "demo", "captcha_token": "totally-fake"})
    check("伪造 token 被拒(403)", r.status_code == 403)

    print("[5] 不玩就想过：空操作应判失败")
    ch2 = get_challenge(c)
    r = c.post("/api/captcha/verify", json={"challengeId": ch2["challengeId"], "downs": [], "ups": []})
    j = r.get_json()
    check("空操作 verify 失败", r.status_code == 400 and j["error"]["code"] == "verify_failed")

    print("[6] 张冠李戴：用别的 seed 的通关操作套到本 challenge 上应失败")
    ch3 = get_challenge(c)
    other = get_challenge(c)
    other_inputs = solve(other["seed"], other["config"], other["threshold"])
    r = c.post("/api/captcha/verify", json={"challengeId": ch3["challengeId"], "downs": other_inputs, "ups": []})
    j = r.get_json()
    check("错配操作 verify 失败", r.status_code == 400 and j["error"]["code"] == "verify_failed")

    print("[7] 不带 token 直接登录应被拒")
    r = c.post("/api/login", json={"username": "demo", "password": "demo"})
    check("无 token 登录被拒(403)", r.status_code == 403)

    print("[8] 非法输入：超界 tick 应被拒")
    ch4 = get_challenge(c)
    r = c.post("/api/captcha/verify", json={"challengeId": ch4["challengeId"], "downs": [999999], "ups": []})
    j = r.get_json()
    check("越界 tick 被拒", r.status_code == 400 and j["error"]["code"] in ("bad_input", "verify_failed"))

    print("\n结果：%d 通过, %d 失败" % (PASS, FAIL))
    return 0 if FAIL == 0 else 1


if __name__ == "__main__":
    sys.exit(main())
