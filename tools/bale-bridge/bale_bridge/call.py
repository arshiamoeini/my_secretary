"""نشست تماس زندهٔ بله — StartCall → LiveKit → صدای دوطرفه.

ارسال: TTS Aval → فریم‌های ۱۰ms ترک میکروفون.
دریافت: AudioStream ترک راه‌دور → بافر چرخان → STT Aval.
دروازه‌ها پیش از dial واقعی بررسی می‌شوند؛ هر چرخش قیمت‌گذاری و بودجه‌بندی می‌شود.
"""

from __future__ import annotations

import asyncio
import json
import time
from collections import deque
from pathlib import Path

from livekit import rtc

from bale import Client
from bale.rtc import parse_call_wss_url

from . import aval
from .audio import FRAME_SAMPLES, SAMPLE_RATE, pcm48k_to_wav16k, split_frames
from .config import Config
from .recorder import CallRecorder

BUFFER_KEEP_S = 60.0
SILENCE_END_S = 1.2


def _unwrap(value):
    if isinstance(value, dict):
        return value.get("value", value.get("text"))
    return value


def dial_gates(cfg: Config, to: str, dry_run: bool = False) -> dict | None:
    """هیچ خطایی = مجاز. دروازه‌ها مثل phone-bridge: تأیید انسانی، allowlist، سقف."""
    if dry_run or cfg.dry_run:
        return None
    if not cfg.allow_dial:
        return {"code": "dial-not-allowed", "error": "BALE_ALLOW_DIAL is off; human approval required"}
    if str(to) not in cfg.allowlist:
        return {"code": "not-allowlisted", "error": f"{to} is not in BALE_ALLOWLIST"}
    recent = _recent_call_count(cfg)
    if recent >= cfg.max_calls_per_run:
        return {"code": "call-cap", "error": f"{recent} calls in the last hour (cap {cfg.max_calls_per_run})"}
    return None


def answer_gates(cfg: Config, caller_id) -> dict | None:
    """دروازهٔ پاسخ‌گویی خودکار: تأیید انسانی + allowlist. هیچ خطایی = مجاز."""
    if not cfg.allow_answer:
        return {"code": "answer-not-allowed", "error": "BALE_ALLOW_ANSWER is off; human approval required"}
    if str(caller_id) not in cfg.allowlist:
        return {"code": "not-allowlisted", "error": f"{caller_id} is not in BALE_ALLOWLIST"}
    return None


def incoming_from_update(kind, payload, my_id):
    """استخراج (call_id, caller_id) از رویداد تماس ورودی؛ در غیر این صورت None.

    شکل مشاهده‌شده در وب بله: call_started با {call: {id, admin_uid, peer, ...}}
    (بدون participants؛ peer = خودِ گیرنده، admin_uid = تماس‌گیرنده).
    همچنین call_received با {callId, participants} و پوشش RawUpdate با کلید decoded.
    پژواک تماس خروجی خودمان (admin_uid == my_id) نادیده گرفته می‌شود.
    """
    if kind not in ("call_received", "callReceived", "call_started", "callStarted"):
        return None
    if not isinstance(payload, dict):
        return None
    decoded = payload.get("decoded") if isinstance(payload.get("decoded"), dict) else payload
    call = decoded.get("call") if isinstance(decoded.get("call"), dict) else {}
    call_id = decoded.get("callId", decoded.get("call_id")) or call.get("id")
    admin = call.get("adminUid", call.get("admin_uid"))
    if admin and admin == my_id:
        return None
    participants = decoded.get("participants") or []
    caller = None
    for peer in participants:
        if not isinstance(peer, dict):
            continue
        pid = peer.get("id")
        ptype = peer.get("type", 1)
        if pid and pid != my_id and ptype in (1, None):
            caller = pid
            break
    if not caller and admin and admin != my_id:
        caller = admin
    if not caller:
        peer = call.get("peer")
        if isinstance(peer, dict) and peer.get("id") and peer.get("id") != my_id:
            caller = peer["id"]
    if not call_id or not caller:
        return None
    try:
        return int(call_id), int(caller)
    except (TypeError, ValueError):
        return None


def _recent_call_count(cfg: Config) -> int:
    path = cfg.audit_dir / "calls.jsonl"
    if not path.exists():
        return 0
    cutoff = time.time() - 3600
    count = 0
    try:
        for line in path.read_text(encoding="utf-8").splitlines():
            try:
                record = json.loads(line)
            except ValueError:
                continue
            if record.get("ts", 0) >= cutoff and not record.get("dry_run"):
                count += 1
    except OSError:
        return 0
    return count


def write_audit(cfg: Config, record: dict) -> None:
    try:
        cfg.audit_dir.mkdir(parents=True, exist_ok=True)
        with (cfg.audit_dir / "calls.jsonl").open("a", encoding="utf-8") as stream:
            stream.write(json.dumps(record, ensure_ascii=False) + "\n")
    except OSError:
        pass


class CallSession:
    def __init__(self, client: Client, cfg: Config) -> None:
        self.client = client
        self.cfg = cfg
        self.room: rtc.Room | None = None
        self.source: rtc.AudioSource | None = None
        self.call_id: int | str | None = None
        self.to: str | None = None
        self.started_at = 0.0
        self.ended = False
        self.end_reason = ""
        self._audited = False
        self.spent_usd = 0.0
        self.turns = 0
        self.remote_joined = False
        self._buffer: deque[tuple[float, bytes]] = deque()
        self._listen_marker = 0.0
        self._tasks: list[asyncio.Task] = []
        self.recorder: CallRecorder | None = None
        self.recording: dict | None = None

    async def dial(self, to: str, greeting: str | None = None) -> dict:
        self.to = str(to)
        self.started_at = time.time()
        response = await self.client.start_call(self.to)
        error = await self._connect_call(response.get("call") or {})
        if error:
            return error
        return await self._finish_connect(greeting, {"call_id": self.call_id, "to": self.to})

    async def attach(self, call_id, caller_id, greeting: str | None = None) -> dict:
        """پاسخ به تماس ورودی: AcceptCall → همان مسیر LiveKit تماس خروجی."""
        self.to = str(caller_id)
        self.started_at = time.time()
        response = await self.client.accept_call(call_id)
        call = dict(response.get("call") or {})
        if not call.get("id"):
            call["id"] = call_id
        error = await self._connect_call(call)
        if error:
            return error
        return await self._finish_connect(greeting, {"call_id": self.call_id, "to": self.to, "direction": "incoming"})

    async def _connect_call(self, call: dict) -> dict | None:
        """url/token تماس → اتصال LiveKit + ترک میکروفون. None یعنی موفق."""
        self.call_id = call.get("id")
        if not self.call_id:
            return {"ok": False, "code": "start-call-failed", "error": "call response has no call id"}
        url = _unwrap(call.get("url"))
        token = call.get("token")
        if not url:
            url = await self.client.get_call_wss_url(self.call_id)
        if not url or not token:
            return {"ok": False, "code": "rtc-credentials-missing", "error": "call has no LiveKit url/token yet"}
        connection = parse_call_wss_url(url, access_token=token)
        self.room = await connection.connect()
        self._listen_marker = time.monotonic()
        self._wire_room_events()
        self.source = rtc.AudioSource(SAMPLE_RATE, 1, queue_size_ms=100)
        track = rtc.LocalAudioTrack.create_audio_track("bale-bridge", self.source)
        options = rtc.TrackPublishOptions(source=rtc.TrackSource.SOURCE_MICROPHONE)
        await self.room.local_participant.publish_track(track, options)
        if self.cfg.record_calls:
            self.recorder = CallRecorder(self.cfg.record_dir, self.call_id, self.to, self.cfg.record_max_minutes)
        return None

    async def _finish_connect(self, greeting: str | None, result: dict) -> dict:
        result = {"ok": True, **result}
        if self.cfg.record_calls:
            result["recording"] = bool(self.recorder)
            result["record_notice"] = "call is being recorded; tell the guardian before sensitive content"
        if greeting:
            said = await self.say(greeting)
            result["greeting"] = {k: v for k, v in said.items() if k != "pcm"}
            if not said.get("ok"):
                result["ok"] = False
                result["code"] = said.get("code", "greeting-failed")
        return result

    def _wire_room_events(self) -> None:
        room = self.room
        assert room is not None

        @room.on("track_subscribed")
        def on_track_subscribed(track: rtc.Track, publication, participant) -> None:
            if track.kind == rtc.TrackKind.KIND_AUDIO:
                self.remote_joined = True
                self._tasks.append(asyncio.create_task(self._consume_remote(track)))

        @room.on("participant_connected")
        def on_participant(participant) -> None:
            self.remote_joined = True

        @room.on("disconnected")
        def on_disconnected(*_args) -> None:
            self.ended = True
            self.end_reason = self.end_reason or "room-disconnected"

    async def _consume_remote(self, track: rtc.Track) -> None:
        stream = rtc.AudioStream(track, sample_rate=SAMPLE_RATE, num_channels=1)
        try:
            async for event in stream:
                now = time.monotonic()
                chunk = bytes(event.frame.data)
                self._buffer.append((now, chunk))
                if self.recorder:
                    self.recorder.add_remote(chunk)
                cutoff = now - BUFFER_KEEP_S
                while self._buffer and self._buffer[0][0] < cutoff:
                    self._buffer.popleft()
        except asyncio.CancelledError:
            raise
        except Exception:
            pass  # ترک بسته شد؛ تماس از طریق رویداد disconnected پایان می‌یابد

    async def say(self, text: str) -> dict:
        if self.ended or self.source is None:
            return {"ok": False, "code": "call-ended", "error": "call is not active"}
        result = await aval.speak(self.cfg, text)
        if not result.get("ok"):
            return result
        pcm = result.pop("pcm")
        if self.recorder:
            self.recorder.add_local(pcm)
        self.spent_usd += result.get("usd") or 0.0
        self.turns += 1
        if self.spent_usd > self.cfg.budget_usd_per_call:
            await self.hangup("budget-exceeded")
            return {**result, "ok": False, "code": "budget-exceeded", "error": f"voice budget ${self.cfg.budget_usd_per_call} exceeded", "spent_usd": round(self.spent_usd, 6)}
        for chunk in split_frames(pcm):
            if self.ended:
                break
            frame = rtc.AudioFrame(data=chunk, sample_rate=SAMPLE_RATE, num_channels=1, samples_per_channel=FRAME_SAMPLES)
            await self.source.capture_frame(frame)
        return {**result, "spent_usd": round(self.spent_usd, 6)}

    async def listen(self, seconds: float | None = None) -> dict:
        if self.ended:
            return {"ok": False, "text": "", "code": "call-ended", "error": "call is not active"}
        window = min(float(seconds or self.cfg.listen_seconds), self.cfg.max_listen_seconds)
        marker = self._listen_marker
        deadline = time.monotonic() + window
        heardSpeech = False
        lastAudio = 0.0
        while time.monotonic() < deadline and not self.ended:
            await asyncio.sleep(0.1)
            newest = self._buffer[-1][0] if self._buffer else 0.0
            if newest > marker:
                heardSpeech = True
                lastAudio = newest
            if heardSpeech and lastAudio and time.monotonic() - lastAudio > SILENCE_END_S:
                break
        self._listen_marker = time.monotonic()
        pcm = b"".join(chunk for ts, chunk in self._buffer if ts > marker)
        if not pcm:
            return {"ok": True, "text": "", "empty": True, "seconds": 0.0}
        if not self.cfg.ffmpeg:
            return {"ok": False, "text": "", "code": "ffmpeg-missing", "error": "ffmpeg not found"}
        ok, wav, err = await pcm48k_to_wav16k(self.cfg.ffmpeg, pcm)
        if not ok:
            return {"ok": False, "text": "", "code": "audio-convert-failed", "error": err}
        result = await aval.hear(self.cfg, wav)
        self.spent_usd += result.get("usd") or 0.0
        if self.spent_usd > self.cfg.budget_usd_per_call:
            await self.hangup("budget-exceeded")
            return {**result, "ok": False, "code": "budget-exceeded", "spent_usd": round(self.spent_usd, 6)}
        return {**result, "spent_usd": round(self.spent_usd, 6)}

    async def hangup(self, reason: str = "hangup") -> dict:
        if self._audited:
            return {"ok": True, "already_ended": True, "reason": self.end_reason}
        self.ended = True
        self.end_reason = self.end_reason or reason
        duration = int(time.time() - self.started_at) if self.started_at else 0
        for task in self._tasks:
            task.cancel()
        if self.room is not None:
            try:
                await self.room.disconnect()
            except Exception:
                pass
        if self.call_id is not None:
            try:
                await self.client.discard_call(self.call_id, duration=duration)
            except Exception as error:
                write_audit(self.cfg, {"ts": time.time(), "event": "discard-failed", "error": self.cfg.redact(str(error))[:200]})
        if self.recorder:
            self.recording = self.recorder.finalize()
        audit = {
            "ts": time.time(),
            "to": self.to,
            "call_id": self.call_id,
            "duration_s": duration,
            "spent_usd": round(self.spent_usd, 6),
            "turns": self.turns,
            "reason": self.end_reason,
        }
        if self.recorder:
            audit["recording"] = (self.recording or {}).get("path")
            audit["recorded"] = bool(self.recording)
        write_audit(self.cfg, audit)
        self._audited = True
        out = {"ok": True, "duration_s": duration, "spent_usd": round(self.spent_usd, 6), "reason": self.end_reason}
        if self.recorder:
            out["recording"] = (self.recording or {}).get("path")
        return out

    def status(self) -> dict:
        out = {
            "ok": True,
            "active": not self.ended,
            "call_id": self.call_id,
            "to": self.to,
            "remote_joined": self.remote_joined,
            "duration_s": int(time.time() - self.started_at) if self.started_at else 0,
            "spent_usd": round(self.spent_usd, 6),
            "turns": self.turns,
            "end_reason": self.end_reason,
        }
        if self.recorder:
            out["recording"] = (self.recording or {}).get("path")
            out["recording_active"] = not self.ended
        return out
