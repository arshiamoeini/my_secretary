"""CLI پل بله — خروجی JSON یک‌خطی برای محصول (همان الگوی phone-bridge).

    python -m bale_bridge.cli readiness
    python -m bale_bridge.cli dial --to <user_id> [--greeting "..."] [--dry-run]
    python -m bale_bridge.cli say --text "..."
    python -m bale_bridge.cli listen [--seconds 8]
    python -m bale_bridge.cli hangup
    python -m bale_bridge.cli status
    python -m bale_bridge.cli contacts
"""

from __future__ import annotations

import argparse
import asyncio
import json
import subprocess
import sys
import time
from pathlib import Path

from .call import dial_gates
from .config import BASE, load_config

# خروجی JSON فارسی روی pipe ویندوز نباید به encoding محلی برگردد.
for _stream in (sys.stdout, sys.stderr):
    if hasattr(_stream, "reconfigure"):
        _stream.reconfigure(encoding="utf-8")


def emit(payload: dict) -> None:
    print(json.dumps(payload, ensure_ascii=False, default=str))


def read_state(cfg) -> dict | None:
    path = cfg.state_dir / "call.json"
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None


async def rpc(cfg, request: dict, timeout_s: float = 120.0) -> dict:
    state = read_state(cfg)
    if not state:
        return {"ok": False, "code": "no-active-call", "error": "no active Bale call; dial first"}
    try:
        reader, writer = await asyncio.wait_for(
            asyncio.open_connection("127.0.0.1", int(state["port"])), 10
        )
    except (OSError, asyncio.TimeoutError, KeyError, ValueError) as error:
        return {"ok": False, "code": "call-process-gone", "error": str(error)[:200]}
    try:
        writer.write((json.dumps(request, ensure_ascii=False) + "\n").encode("utf-8"))
        await writer.drain()
        line = await asyncio.wait_for(reader.readline(), timeout_s)
        return json.loads(line.decode("utf-8") or "{}")
    except (OSError, asyncio.TimeoutError, ValueError) as error:
        return {"ok": False, "code": "rpc-failed", "error": str(error)[:200]}
    finally:
        writer.close()


def cmd_readiness(_args) -> None:
    cfg = load_config()
    session_file = cfg.session_dir / "owner.session"
    try:
        from livekit import rtc  # noqa: F401
        livekit_ok = True
    except ImportError:
        livekit_ok = False
    checks = {
        "session": session_file.exists(),
        "livekit": livekit_ok,
        "ffmpeg": bool(cfg.ffmpeg),
        "aval_key": bool(cfg.aval.api_key),
        "allow_dial": cfg.allow_dial,
        "allow_answer": cfg.allow_answer,
        "allowlist_size": len(cfg.allowlist),
        "record_calls": cfg.record_calls,
        "active_call": read_state(cfg) is not None,
    }
    emit({"ok": all(checks[k] for k in ("session", "livekit", "ffmpeg", "aval_key")), "checks": checks,
          "hint": None if checks["allow_dial"] else "real dial needs BALE_ALLOW_DIAL=1 and the target in BALE_ALLOWLIST"})


def cmd_dial(args) -> None:
    cfg = load_config()
    to = str(args.to)
    gate = dial_gates(cfg, to, dry_run=args.dry_run)
    if gate:
        emit({"ok": False, **gate})
        return
    if args.dry_run or cfg.dry_run:
        emit({"ok": True, "dry_run": True, "to": to, "greeting": args.greeting, "note": "preview only; no call placed"})
        return
    if read_state(cfg):
        emit({"ok": False, "code": "call-active", "error": "a call is already active; hangup first"})
        return
    cfg.audit_dir.mkdir(parents=True, exist_ok=True)
    log = (cfg.audit_dir / "server.log").open("a", encoding="utf-8")
    command = [sys.executable, "-u", "-m", "bale_bridge.server", "--to", to]
    if args.greeting:
        command += ["--greeting", args.greeting]
    flags = 0
    if sys.platform == "win32":
        flags = subprocess.DETACHED_PROCESS | subprocess.CREATE_NEW_PROCESS_GROUP
        try:
            subprocess.Popen(command, cwd=str(BASE), stdout=log, stderr=log, stdin=subprocess.DEVNULL,
                             creationflags=flags | subprocess.CREATE_BREAKAWAY_FROM_JOB, close_fds=True)
        except (PermissionError, OSError):
            subprocess.Popen(command, cwd=str(BASE), stdout=log, stderr=log, stdin=subprocess.DEVNULL,
                             creationflags=flags, close_fds=True)
    else:
        subprocess.Popen(command, cwd=str(BASE), stdout=log, stderr=log, stdin=subprocess.DEVNULL,
                         start_new_session=True, close_fds=True)
    deadline = time.monotonic() + 45
    while time.monotonic() < deadline:
        state = read_state(cfg)
        if state:
            emit({"ok": True, "call_id": state.get("call_id"), "to": to, "port": state.get("port")})
            return
        time.sleep(0.5)
    emit({"ok": False, "code": "dial-timeout", "error": "call process did not become ready in 45s; see audit/server.log"})


def cmd_say(args) -> None:
    emit(asyncio.run(rpc(load_config(), {"op": "say", "text": args.text})))


def cmd_listen(args) -> None:
    emit(asyncio.run(rpc(load_config(), {"op": "listen", "seconds": args.seconds}, timeout_s=max(120, (args.seconds or 8) + 90))))


def cmd_hangup(_args) -> None:
    emit(asyncio.run(rpc(load_config(), {"op": "hangup"})))


def cmd_status(_args) -> None:
    cfg = load_config()
    state = read_state(cfg)
    if not state:
        emit({"ok": True, "active": False})
        return
    emit(asyncio.run(rpc(cfg, {"op": "status"})))


def cmd_contacts(_args) -> None:
    async def run() -> None:
        from bale import Client
        cfg = load_config()
        client = Client("owner", session_dir=cfg.session_dir)
        await client.connect()
        try:
            result = await client.get_contacts()
            users = [{"id": u.id, "name": u.full_name} for u in result.get("users", [])]
            emit({"ok": True, "contacts": users})
        finally:
            await client.stop()
            await client.close()
    asyncio.run(run())


def main() -> None:
    parser = argparse.ArgumentParser(prog="bale_bridge.cli")
    sub = parser.add_subparsers(dest="command", required=True)
    sub.add_parser("readiness").set_defaults(func=cmd_readiness)
    dial = sub.add_parser("dial")
    dial.add_argument("--to", required=True)
    dial.add_argument("--greeting", default=None)
    dial.add_argument("--dry-run", action="store_true")
    dial.set_defaults(func=cmd_dial)
    say = sub.add_parser("say")
    say.add_argument("--text", required=True)
    say.set_defaults(func=cmd_say)
    listen = sub.add_parser("listen")
    listen.add_argument("--seconds", type=float, default=None)
    listen.set_defaults(func=cmd_listen)
    sub.add_parser("hangup").set_defaults(func=cmd_hangup)
    sub.add_parser("status").set_defaults(func=cmd_status)
    sub.add_parser("contacts").set_defaults(func=cmd_contacts)
    args = parser.parse_args()
    args.func(args)


if __name__ == "__main__":
    main()
