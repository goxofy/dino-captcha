"""dino_sim.py — 确定性恐龙游戏内核（服务端权威版）

必须与 client/dino-sim.js 的逻辑、常量、PRNG 调用顺序完全一致。
任何改动都要两边同步，并通过 tests/ 的跨语言一致性测试。

复刻 Chrome 原版手感：变高跳（按下起跳、松开/到顶封顶下落）。
输入模型：每 tick 两个布尔 down/up；服务端用 seed + downs/ups 重放算分。
"""

U32 = 0xFFFFFFFF

DEFAULT_CONFIG = {
    "tickRate": 60,
    "worldW": 600,
    "worldH": 220,
    "baseY": 190,
    "trexX": 50,
    "trexW": 44,
    "trexH": 47,
    "hitInsetX": 8,
    "hitInsetY": 6,

    # 垂直（定点 *10）
    "gravityT": 6,
    "jumpVelT": 100,
    "dropVelT": 50,
    "minJumpPx": 30,
    "maxJumpPx": 63,

    # 水平（定点 *1000）
    "speedStart": 6000,
    "speedMax": 12000,
    "speedAccel": 1,
    "coeffNum": 25,
    "coeffDen": 1000,

    "firstObstacle": 200,
    "gapMin": 240,
    "gapRange": 200,
    "gapSpeedFactor": 12,
    "obstacles": [
        {"w": 17, "h": 35, "sprite": "cactusSmall", "maxLen": 3},
        {"w": 25, "h": 50, "sprite": "cactusLarge", "maxLen": 2},
    ],
    "maxTicks": 3600,
}


def next_rand(s):
    """xorshift32，与 JS 版逐位一致。s 为非零 uint32。"""
    s ^= (s << 13) & U32
    s ^= (s >> 17)
    s ^= (s << 5) & U32
    return s & U32


def create_state(seed, cfg=None):
    cfg = cfg or DEFAULT_CONFIG
    s = (seed & U32) or 1
    return {
        "cfg": cfg,
        "rng": s,
        "tick": 0,
        "speedFp": cfg["speedStart"],
        "distFp": 0,
        "yOffT": 0,
        "vyT": 0,
        "grounded": True,
        "jumping": False,
        "reachedMin": False,
        "obstacles": [],
        "distNextObstacle": cfg["firstObstacle"],
        "crashed": False,
        "score": 0,
        "jumpDowns": [],
        "jumpUps": [],
    }


def dist_px_of(st):
    return st["distFp"] // 1000


def y_off_px_of(st):
    return st["yOffT"] // 10


def obstacle_screen_x(st, ob):
    return st["cfg"]["worldW"] - (dist_px_of(st) - ob["spawnDist"])


def trex_box(st):
    cfg = st["cfg"]
    feet = cfg["baseY"] - y_off_px_of(st)
    top = feet - cfg["trexH"]
    return {
        "x1": cfg["trexX"] + cfg["hitInsetX"],
        "y1": top + cfg["hitInsetY"],
        "x2": cfg["trexX"] + cfg["trexW"] - cfg["hitInsetX"],
        "y2": feet,
    }


def _overlap(a, bx1, by1, bx2, by2):
    return a["x1"] < bx2 and a["x2"] > bx1 and a["y1"] < by2 and a["y2"] > by1


def _end_jump(st):
    if st["reachedMin"] and st["vyT"] > st["cfg"]["dropVelT"]:
        st["vyT"] = st["cfg"]["dropVelT"]


def step(st, down, up):
    cfg = st["cfg"]

    # 1) 起跳（仅地面有效）
    if down and st["grounded"]:
        st["vyT"] = cfg["jumpVelT"]
        st["grounded"] = False
        st["jumping"] = True
        st["reachedMin"] = False
        st["jumpDowns"].append(st["tick"])
    # 2) 松手（仅跳跃中有效）
    if up and st["jumping"]:
        _end_jump(st)
        st["jumpUps"].append(st["tick"])

    # 3) 垂直物理
    if not st["grounded"]:
        st["yOffT"] += st["vyT"]
        st["vyT"] -= cfg["gravityT"]
        yp = st["yOffT"] // 10
        if yp >= cfg["minJumpPx"]:
            st["reachedMin"] = True
        if yp >= cfg["maxJumpPx"]:
            _end_jump(st)
        if st["yOffT"] <= 0:
            st["yOffT"] = 0
            st["vyT"] = 0
            st["grounded"] = True
            st["jumping"] = False

    # 4) 加速
    st["speedFp"] += cfg["speedAccel"]
    if st["speedFp"] > cfg["speedMax"]:
        st["speedFp"] = cfg["speedMax"]

    # 5) 前进
    st["distFp"] += st["speedFp"]
    dist_px = dist_px_of(st)
    speed_px = st["speedFp"] // 1000

    # 6) 生成障碍（PRNG 顺序：类型 → 株数 → 间隔）
    if dist_px >= st["distNextObstacle"]:
        st["rng"] = next_rand(st["rng"])
        otype = st["rng"] % len(cfg["obstacles"])
        d = cfg["obstacles"][otype]
        st["rng"] = next_rand(st["rng"])
        size = 1 + st["rng"] % d["maxLen"]
        st["rng"] = next_rand(st["rng"])
        gap_rand = st["rng"] % cfg["gapRange"]
        st["obstacles"].append({
            "spawnDist": dist_px, "w": d["w"] * size, "h": d["h"],
            "sprite": d["sprite"], "size": size, "unitW": d["w"],
        })
        gap = cfg["gapMin"] + gap_rand + (speed_px - 6) * cfg["gapSpeedFactor"]
        st["distNextObstacle"] = dist_px + gap

    # 7) 移除离场障碍
    st["obstacles"] = [
        ob for ob in st["obstacles"]
        if dist_px - ob["spawnDist"] <= cfg["worldW"] + ob["w"]
    ]

    # 8) 碰撞检测
    box = trex_box(st)
    for o in st["obstacles"]:
        ox = obstacle_screen_x(st, o)
        oy = cfg["baseY"] - o["h"]
        if _overlap(box, ox, oy, ox + o["w"], cfg["baseY"]):
            st["crashed"] = True
            break

    # 9) 计分
    st["score"] = (st["distFp"] * cfg["coeffNum"]) // (1000 * cfg["coeffDen"])

    st["tick"] += 1


def replay(seed, cfg, threshold, downs, ups=None):
    """服务端重放：返回 dict(passed, crashed, timedout, score, tick)。"""
    cfg = cfg or DEFAULT_CONFIG
    dset = set(int(t) for t in downs)
    uset = set(int(t) for t in (ups or []))
    st = create_state(seed, cfg)
    for t in range(cfg["maxTicks"]):
        step(st, t in dset, t in uset)
        if st["crashed"]:
            return {"passed": False, "crashed": True, "timedout": False,
                    "score": st["score"], "tick": t}
        if st["score"] >= threshold:
            return {"passed": True, "crashed": False, "timedout": False,
                    "score": st["score"], "tick": t}
    return {"passed": False, "crashed": False, "timedout": True,
            "score": st["score"], "tick": cfg["maxTicks"]}
