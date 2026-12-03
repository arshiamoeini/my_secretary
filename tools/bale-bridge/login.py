"""ورود دو‌مرحله‌ای به اکانت شخصی بله با balenova.

اجرا:  python login.py --phone 09336050462
کد تأیید از فایل state/code.txt خوانده می‌شود (اپراتور آن را می‌نویسد).
اگر رمز دومرحله‌ای خواسته شد، از state/password.txt.
خروجی: رویدادهای JSONL روی stdout؛ نشست در sessions/owner.session ذخیره می‌شود.
"""

from __future__ import annotations

import argparse
import asyncio
import json
import os
import re
import sys
import time
from pathlib import Path

# balenova 0.5.0 هنگام ذخیرهٔ نشست os.fchmod صدا می‌زند که روی ویندوز وجود ندارد.
if not hasattr(os, "fchmod"):
    os.fchmod = lambda fd, mode: None  # type: ignore[attr-defined]

from bale import Client  # noqa: E402

for _stream in (sys.stdout, sys.stderr):
    if hasattr(_stream, "reconfigure"):
        _stream.reconfigure(encoding="utf-8")

BASE = Path(__file__).resolve().parent
STATE = BASE / "state"
SESSIONS = BASE / "sessions"


def emit(event: str, **fields) -> None:
    print(json.dumps({"event": event, **fields}, ensure_ascii=False), flush=True)


def normalize_phone(raw: str) -> str:
    """بله شماره را بین‌المللی می‌خواهد: 09xxxxxxxxx → +989xxxxxxxxx."""
    digits = re.sub(r"\D", "", raw)
    if digits.startswith("0098"):
        digits = digits[2:]
    elif digits.startswith("0"):
        digits = "98" + digits[1:]
    elif not digits.startswith("98"):
        digits = "98" + digits
    if len(digits) != 12:
        raise ValueError(f"phone number looks wrong after normalization: {digits}")
    return "+" + digits


async def wait_file(path: Path, timeout: float) -> str:
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        if path.exists():
            value = path.read_text(encoding="utf-8").strip()
            path.unlink(missing_ok=True)
            if value:
                return value
        await asyncio.sleep(0.5)
    raise TimeoutError(f"waiting for {path.name} timed out after {timeout}s")


async def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--phone", required=True)
    parser.add_argument("--timeout", type=float, default=420)
    args = parser.parse_args()
    phone = normalize_phone(args.phone)
    emit("phone_normalized", phone=phone)

    STATE.mkdir(parents=True, exist_ok=True)
    SESSIONS.mkdir(parents=True, exist_ok=True)
    code_file = STATE / "code.txt"
    password_file = STATE / "password.txt"
    for stale in (code_file, password_file):
        stale.unlink(missing_ok=True)

    async def phone_prompt(_text: str) -> str:
        return phone

    async def code_prompt(_text: str) -> str:
        emit("code_requested", file=str(code_file), timeout_s=args.timeout)
        return await wait_file(code_file, args.timeout)

    async def password_prompt(_text: str) -> str:
        emit("password_requested", file=str(password_file), timeout_s=args.timeout)
        return await wait_file(password_file, args.timeout)

    async def signup_name_prompt(_text: str) -> str:
        raise RuntimeError("PHONE_NUMBER_UNOCCUPIED: this number has no Bale account")

    client = Client(
        "owner",
        session_dir=SESSIONS,
        phone_prompt=phone_prompt,
        code_prompt=code_prompt,
        password_prompt=password_prompt,
        signup_name_prompt=signup_name_prompt,
    )
    try:
        await client.connect()
    except Exception as error:
        emit("error", type=type(error).__name__, message=str(error)[:500])
        return 1
    try:
        me = client.user
        emit(
            "logged_in",
            user_id=getattr(me, "id", None),
            name=getattr(me, "full_name", None),
            username=getattr(me, "username", None),
            session_file=str(SESSIONS / "owner.session"),
        )
    finally:
        await client.stop()
        await client.close()
    return 0


if __name__ == "__main__":
    sys.exit(asyncio.run(main()))
