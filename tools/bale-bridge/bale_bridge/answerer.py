"""پاسخ‌گویی خودکار به تماس صوتی ورودی بله.

    python -m bale_bridge.answerer

سرویس بلندمدت: به رویدادهای خام گوش می‌دهد؛ تماس ورودیِ شمارهٔ allowlist
را (فقط با BALE_ALLOW_ANSWER=1) جواب می‌دهد، سلام فارسی می‌گوید و همان
پروتکل کنترل تماس خروجی (state/call.json + TCP) را ارائه می‌کند تا
محصول/اپراتور بتواند say/listen/hangup بزند. هر تماس ردشده audit می‌شود.
"""

from __future__ import annotations

import asyncio
import contextlib
import json
import sys
import time

from bale import Client, events

from .call import CallSession, answer_gates, incoming_from_update, write_audit
from .config import load_config
from .server import serve_control

for _stream in (sys.stdout, sys.stderr):
    if hasattr(_stream, "reconfigure"):
        _stream.reconfigure(encoding="utf-8")


def emit(event: str, **fields) -> None:
    print(json.dumps({"event": event, **fields}, ensure_ascii=False), flush=True)


_REDACT_KEYS = {"token", "data", "url", "jwt", "access_token", "join_request"}


def sanitize(obj, depth: int = 0):
    """ساختار رویداد را بدون نشت راز نشان می‌دهد: کلیدها و عددها بله، توکن/رشتهٔ بلند نه."""
    if depth > 5:
        return "..."
    if isinstance(obj, dict):
        return {
            str(k): ("[redacted]" if str(k).lower() in _REDACT_KEYS else sanitize(v, depth + 1))
            for k, v in obj.items()
        }
    if isinstance(obj, (list, tuple)):
        return [sanitize(v, depth + 1) for v in obj[:6]]
    if isinstance(obj, (int, float, bool)) or obj is None:
        return obj
    if isinstance(obj, str):
        return obj if len(obj) <= 24 else f"[str:{len(obj)}]"
    if isinstance(obj, (bytes, bytearray)):
        return f"[bytes:{len(obj)}]"
    return f"[{type(obj).__name__}]"


async def run() -> int:
    cfg = load_config()
    cfg.state_dir.mkdir(parents=True, exist_ok=True)
    cfg.audit_dir.mkdir(parents=True, exist_ok=True)
    if not cfg.allow_answer:
        emit("error", code="answer-not-allowed", error="BALE_ALLOW_ANSWER is off; human approval required")
        return 1

    client = None
    for attempt in range(5):
        candidate = Client("owner", session_dir=cfg.session_dir)
        try:
            await candidate.connect()
            client = candidate
            break
        except Exception as error:
            emit("connect_retry", attempt=attempt + 1, error=cfg.redact(str(error))[:150])
            with contextlib.suppress(Exception):
                await candidate.stop()
                await candidate.close()
            await asyncio.sleep(5 * (attempt + 1))
    if client is None:
        emit("error", code="connect-failed", error="could not connect to Bale after 5 attempts")
        return 1
    my_id = client.user.id
    busy = False
    emit("listening", user_id=my_id, allowlist=cfg.allowlist)

    @client.on(events.Raw)
    async def on_update(event) -> None:
        nonlocal busy
        kind = getattr(event, "kind", "") or ""
        payload = getattr(event, "payload", None)
        incoming = incoming_from_update(kind, payload, my_id)
        if "call" in str(kind).lower():
            # فقط شناسه‌ها لاگ می‌شوند؛ payload تماس توکن LiveKit دارد و هرگز چاپ نمی‌شود.
            emit("call_update_seen", kind=str(kind), parsed=list(incoming) if incoming else None)
            if incoming is None and str(kind) in ("call_started", "callStarted", "call_received", "callReceived"):
                emit("call_payload_shape", kind=str(kind), shape=sanitize(payload))
        if not incoming:
            return
        call_id, caller_id = incoming
        if busy:
            write_audit(cfg, {"ts": time.time(), "event": "incoming-ignored-busy", "from": caller_id, "call_id": call_id})
            emit("incoming_ignored_busy", **{"from": caller_id, "call_id": call_id})
            return
        gate = answer_gates(cfg, caller_id)
        if gate:
            write_audit(cfg, {"ts": time.time(), "event": "incoming-rejected", "from": caller_id, "call_id": call_id, **gate})
            emit("incoming_rejected", **{"from": caller_id, "call_id": call_id, **gate})
            return
        busy = True
        emit("incoming_answering", **{"from": caller_id, "call_id": call_id})
        session = CallSession(client, cfg)
        try:
            attached = await session.attach(call_id, caller_id, cfg.answer_greeting)
            if not attached.get("ok"):
                emit("attach_failed", **{k: v for k, v in attached.items() if k != "greeting"})
                await session.hangup("attach-failed")
                return
            await serve_control(session, cfg, {"direction": "incoming", "from": caller_id})
        except Exception as error:
            emit("answer_error", error=cfg.redact(str(error))[:300])
            await session.hangup("answer-error")
        finally:
            busy = False

    try:
        while True:
            await asyncio.sleep(1)
    except asyncio.CancelledError:
        pass
    finally:
        await client.stop()
        await client.close()
    return 0


def main() -> None:
    raise SystemExit(asyncio.run(run()))


if __name__ == "__main__":
    main()
