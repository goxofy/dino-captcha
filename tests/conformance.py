"""tests/conformance.py — 跑 JS 与 Python 两版，逐 seed 比对结果与轨迹哈希。

用法： python3 tests/conformance.py
退出码 0 = 完全一致；非 0 = 有分叉。
"""
import json
import os
import subprocess
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)


def main():
    js = subprocess.run(
        ["node", os.path.join(HERE, "run_js.js")],
        capture_output=True, text=True, cwd=ROOT,
    )
    if js.returncode != 0:
        print("node 运行失败:\n", js.stderr)
        return 2
    py = subprocess.run(
        [sys.executable, os.path.join(HERE, "run_py.py")],
        capture_output=True, text=True, cwd=ROOT,
    )
    if py.returncode != 0:
        print("python 运行失败:\n", py.stderr)
        return 2

    a = json.loads(js.stdout)
    b = json.loads(py.stdout)

    if len(a) != len(b):
        print(f"用例数量不一致: js={len(a)} py={len(b)}")
        return 1

    mismatches = 0
    winnable = 0
    for ja, jb in zip(a, b):
        if ja != jb:
            mismatches += 1
            print(f"✗ seed={ja['seed']} 分叉:\n   js={ja}\n   py={jb}")
        if ja["bot"]["passedTick"] >= 0:
            winnable += 1

    total = len(a)
    print(f"\n用例数: {total}  分叉: {mismatches}")
    print(f"bot 可达 score>=50 的局数: {winnable}/{total} "
          f"({winnable * 100 // total}%)")

    if mismatches == 0:
        print("✓ 前后端 sim 逐位一致")
        if winnable < total * 0.8:
            print("⚠ 可通关率偏低，建议调参（lead / firstObstacle / gap）")
        return 0
    return 1


if __name__ == "__main__":
    sys.exit(main())
