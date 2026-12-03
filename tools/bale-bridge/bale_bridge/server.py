"""فرایند نشست تماس — یک تماس زنده را نگه می‌دارد و فرمان‌های JSONL می‌گیرد.

اجرا (توسط cli.dial به‌صورت detached):
    python -m bale_bridge.server --to <user_id> [--greeting "..."]
کنترل: TCP روی 127.0.0.1:<port> — هر اتصال یک خط JSON فرمان، یک خط JSON پاسخ.
وضعیت در state/call.json؛ پس از hangup یا بیکاری طولانی پاک می‌شود.
"""

from __future__ import annotations

import argparse
import asyncio
import contextlib
import json
import os
import sys
import time

from bale import Client

from .call import CallSession, dial_gates
from .config import Config, load_config

for _stream in (sys.stdout, sys.stderr):
    if hasattr(_stream, "reconfigure"):
        _stream.reconfigure(encoding="utf-8")

IDLE_TIMEOUT_S = 600.0


async def serve_control(session: CallSession, cfg: Config, state_extra: dict | None = None) -> None:
    """حلقهٔ کنترل TCP مشترک تماس خروجی/ورودی؛ پس از پایان تماس برمی‌گردد."""
    state_file = cfg.state_dir / "call.json"
    last_command = time.monotonic()

    async def handle(reader: asyncio.StreamReader, writer: asyncio.StreamWriter) -> None:
        nonlocal last_command
        try:
            line = await asyncio.wait_for(reader.readline(), 30)
            request = json.loads(line.decode("utf-8") or "{}")
            op = request.get("op")
            last_command = time.monotonic()
            if op == "say":
                result = await session.say(str(request.get("text") or ""))
            elif op == "listen":
                result = await session.listen(request.get("seconds"))
            elif op == "hangup":
                result = await session.hangup(str(request.get("reason") or "hangup"))
            elif op == "status":
                result = session.status()
            else:
                result = {"ok": False, "code": "unknown-op", "error": f"unknown op: {op}"}
            result.pop("pcm", None)
            writer.write((json.dumps(result, ensure_ascii=False) + "\n").encode("utf-8"))
            await writer.drain()
        except Exception as error:
            with contextlib.suppress(Exception):
                writer.write((json.dumps({"ok": False, "code": "server-error", "error": cfg.redact(str(error))[:300]}, ensure_ascii=False) + "\n").encode("utf-8"))
                await writer.drain()
        finally:
            writer.close()
            with contextlib.suppress(Exception):
                await writer.wait_closed()

    server = await asyncio.start_server(handle, "127.0.0.1", 0)
    port = server.sockets[0].getsockname()[1]
    state_file.write_text(
        json.dumps(
            {"pid": os.getpid(), "port": port, "call_id": session.call_id, "to": session.to, "started_at": time.time(), **(state_extra or {})},
            ensure_ascii=False,
        ),
        encoding="utf-8",
    )
    print(json.dumps({"ok": True, "event": "call-ready", "port": port, "call_id": session.call_id}, ensure_ascii=False), flush=True)

    try:
        while True:
            await asyncio.sleep(1)
            if session.ended:
                await asyncio.sleep(5)  # فرصت کوتاه برای پرس‌وجوی وضعیت نهایی
                break
            if time.monotonic() - last_command > IDLE_TIMEOUT_S:
                await session.hangup("idle-timeout")
                break
    finally:
        server.close()
        with contextlib.suppress(Exception):
            await server.wait_closed()
        if not session.ended:
            await session.hangup("server-exit")
        state_file.unlink(missing_ok=True)


async def serve(to: str, greeting: str | None) -> int:
    cfg = load_config()
    gate = dial_gates(cfg, to)
    if gate:
        print(json.dumps({"ok": False, **gate}, ensure_ascii=False), flush=True)
        return 1
    cfg.state_dir.mkdir(parents=True, exist_ok=True)
    cfg.audit_dir.mkdir(parents=True, exist_ok=True)

    client = Client("owner", session_dir=cfg.session_dir)
    await client.connect()
    session = CallSession(client, cfg)
    try:
        dialed = await session.dial(to, greeting)
    except Exception as error:
        print(json.dumps({"ok": False, "code": "dial-failed", "error": cfg.redact(str(error))[:400]}, ensure_ascii=False), flush=True)
        await client.stop()
        await client.close()
        return 1
    if not dialed.get("ok"):
        print(json.dumps(dialed, ensure_ascii=False), flush=True)
        await session.hangup("dial-failed")
        await client.stop()
        await client.close()
        return 1

    try:
        await serve_control(session, cfg)
    finally:
        await client.stop()
        await client.close()
    return 0


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--to", required=True)
    parser.add_argument("--greeting", default=None)
    args = parser.parse_args()
    raise SystemExit(asyncio.run(serve(args.to, args.greeting)))


if __name__ == "__main__":
    main()
