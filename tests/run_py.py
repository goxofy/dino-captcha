"""tests/run_py.py — Python 版轨迹输出，必须与 tests/run_js.js 完全一致。"""
import json
import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "server"))
import dino_sim as Sim  # noqa: E402

U32 = 0xFFFFFFFF
cfg = Sim.DEFAULT_CONFIG
TARGET = 50

SEEDS = list(range(1, 41)) + [1337, 99991, 123456789, 2000000000, 4000000000]


def bot_down(st):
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


def fold(h, v):
    h = (h ^ (v & U32)) & U32
    return (h * 16777619) & U32


def fold_state(h, st):
    h = fold(h, st["distFp"]); h = fold(h, st["yOffT"]); h = fold(h, st["vyT"])
    h = fold(h, st["rng"]); h = fold(h, len(st["obstacles"]))
    h = fold(h, 1 if st["grounded"] else 0)
    h = fold(h, 1 if st["crashed"] else 0); h = fold(h, st["score"])
    return h


def run_bot(seed):
    st = Sim.create_state(seed, cfg)
    h = 2166136261 & U32
    passed_tick = -1
    for t in range(cfg["maxTicks"]):
        Sim.step(st, bot_down(st), False)
        h = fold_state(h, st)
        if passed_tick < 0 and st["score"] >= TARGET and not st["crashed"]:
            passed_tick = t
        if st["crashed"]:
            break
    return {"crashed": st["crashed"], "score": st["score"], "tick": st["tick"],
            "downs": len(st["jumpDowns"]), "passedTick": passed_tick, "hash": h & U32}


def run_random(seed):
    st = Sim.create_state(seed, cfg)
    r = (seed & U32) or 1
    h = 2166136261 & U32
    for t in range(600):
        r = Sim.next_rand(r); down = (r % 7) == 0
        r = Sim.next_rand(r); up = (r % 5) == 0
        Sim.step(st, down, up)
        h = fold_state(h, st)
        if st["crashed"]:
            break
    return {"crashed": st["crashed"], "score": st["score"], "tick": st["tick"],
            "downs": len(st["jumpDowns"]), "ups": len(st["jumpUps"]), "hash": h & U32}


out = [{"seed": s, "bot": run_bot(s), "rand": run_random(s)} for s in SEEDS]
sys.stdout.write(json.dumps(out))
