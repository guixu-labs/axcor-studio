"""生成一次性交接码，或检查接续会话写下的回执。"""

import argparse
import hashlib
import secrets
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parent
CHECKPOINT = ROOT / "checkpoint.sha256"
RECEIPT = ROOT / "receipt.txt"


def digest(code):
    return hashlib.sha256(code.encode()).hexdigest()


def start():
    code = secrets.token_hex(8)
    if RECEIPT.exists() or CHECKPOINT.exists():
        raise SystemExit("已有演练记录，请复制一份干净的示例再运行。")
    with CHECKPOINT.open("x", encoding="utf-8") as checkpoint:
        checkpoint.write(digest(code))
    print("请在 60 秒内点击「强制交接（忽略阈值）」。", flush=True)
    time.sleep(60)
    print(f"HANDOFF_CODE={code}")


def verify():
    if not CHECKPOINT.is_file():
        raise SystemExit("缺少 checkpoint.sha256，请先启动原会话。")
    if not RECEIPT.is_file():
        raise SystemExit("缺少 receipt.txt，请检查接续会话是否已生成回执。")
    code = RECEIPT.read_text(encoding="utf-8").strip()
    if digest(code) != CHECKPOINT.read_text(encoding="utf-8").strip():
        raise SystemExit("交接码不匹配，请核对交接文档和回执。")
    print("PASS 回执与原会话生成的交接码一致。")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("action", choices=("start", "verify"))
    args = parser.parse_args()
    if args.action == "start":
        start()
    else:
        verify()
