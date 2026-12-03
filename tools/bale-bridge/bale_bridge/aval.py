"""صدای فارسی روی Aval.ai — همان جفت پین‌شدهٔ phone-bridge.

TTS: eleven_v4_turbo (خروجی mp3 → ffmpeg → PCM 48k برای LiveKit)
STT: scribe_v2 (WAV 16k → متن فارسی)
کلید فقط در هدر Authorization می‌رود و از هر خطایی پاک می‌شود.
"""

from __future__ import annotations

import json
import time
from pathlib import Path

import httpx

from .audio import decode_to_pcm48k, wav_seconds
from .config import Config

PRICING_TTL_S = 30 * 24 * 3600


def _estimate_usd(pricing: dict | None, kind: str, characters: int = 0, seconds: float = 0.0) -> float | None:
    if not pricing:
        return None
    if kind == "stt" and pricing.get("input_cost_per_second"):
        return round(float(pricing["input_cost_per_second"]) * seconds, 6)
    if kind == "tts" and pricing.get("output_cost_per_second"):
        return round(float(pricing["output_cost_per_second"]) * seconds, 6)
    if kind == "tts" and pricing.get("input_cost_per_character"):
        return round(float(pricing["input_cost_per_character"]) * characters, 6)
    return None


async def _pricing_for(cfg: Config, model: str, kind: str) -> dict | None:
    cache_file = cfg.audit_dir / "pricing.json"
    try:
        cached = json.loads(cache_file.read_text(encoding="utf-8"))
        if cached.get("expires", 0) > time.time():
            return (cached.get("models") or {}).get(model, {}).get("pricing")
    except (OSError, ValueError):
        pass
    if not cfg.aval.api_key:
        return None
    try:
        async with httpx.AsyncClient(timeout=15) as client:
            res = await client.get(
                f"{cfg.aval.base_url}/models",
                headers={"Authorization": f"Bearer {cfg.aval.api_key}"},
            )
        if res.status_code != 200:
            return None
        table = {m["id"]: {"pricing": m.get("pricing") or {}} for m in res.json().get("data", []) if m.get("id")}
    except (httpx.HTTPError, ValueError, KeyError):
        return None
    try:
        cfg.audit_dir.mkdir(parents=True, exist_ok=True)
        cache_file.write_text(
            json.dumps({"expires": time.time() + PRICING_TTL_S, "models": table}),
            encoding="utf-8",
        )
    except OSError:
        pass
    return table.get(model, {}).get("pricing")


async def speak(cfg: Config, text: str) -> dict:
    """متن فارسی → PCM 48k مونو برای پخش در تماس. خروجی: dict با pcm/seconds/usd."""
    aval = cfg.aval
    if not aval.api_key:
        return {"ok": False, "code": "aval-key-missing", "error": "AVAL_API_KEY is not configured"}
    spoken = " ".join(str(text or "").split())
    if not spoken:
        return {"ok": False, "code": "empty-text", "error": "nothing to say"}
    if len(spoken) > cfg.max_text:
        return {"ok": False, "code": "text-too-long", "error": f"text too long ({len(spoken)} > {cfg.max_text})"}
    if not cfg.ffmpeg:
        return {"ok": False, "code": "ffmpeg-missing", "error": "ffmpeg not found; set BALE_FFMPEG"}

    started = time.monotonic()
    payload = None
    last_error = ""
    for attempt in range(2):  # یک تلاش مجدد برای 503 گذرا
        try:
            async with httpx.AsyncClient(timeout=aval.timeout_s) as client:
                res = await client.post(
                    f"{aval.base_url}/audio/speech",
                    headers={"Authorization": f"Bearer {aval.api_key}"},
                    json={
                        "model": aval.tts_model,
                        "input": spoken,
                        "response_format": aval.tts_format,
                        **({"voice": aval.tts_voice} if aval.tts_voice else {}),
                    },
                )
        except httpx.HTTPError as error:
            return {"ok": False, "code": "tts-failed", "error": cfg.redact(str(error))[:300]}
        if res.status_code == 200:
            payload = res.content
            break
        last_error = cfg.redact(res.text)[:300]
        if res.status_code != 503 or attempt == 1:
            return {
                "ok": False,
                "code": "tts-failed",
                "status": res.status_code,
                "error": last_error,
                "ms": int((time.monotonic() - started) * 1000),
            }
        time.sleep(2)
    ms = int((time.monotonic() - started) * 1000)
    if payload is None:
        return {"ok": False, "code": "tts-failed", "error": last_error, "ms": ms}
    if len(payload) < 1000:
        return {"ok": False, "code": "tts-silent-output", "error": f"voice returned {len(payload)} bytes", "ms": ms}

    ok, pcm, err = await decode_to_pcm48k(cfg.ffmpeg, payload)
    if not ok or not pcm:
        return {"ok": False, "code": "tts-decode-failed", "error": err or "no audio decoded", "ms": ms}
    seconds = len(pcm) / 2 / 48_000
    usd = _estimate_usd(await _pricing_for(cfg, aval.tts_model, "tts"), "tts", characters=len(spoken), seconds=seconds)
    return {"ok": True, "pcm": pcm, "seconds": round(seconds, 3), "usd": usd, "ms": ms, "model": aval.tts_model}


async def hear(cfg: Config, wav: bytes) -> dict:
    """WAV شانزده‌کیلوهرتز → متن فارسی با scribe_v2."""
    aval = cfg.aval
    if not aval.api_key:
        return {"ok": False, "text": "", "code": "aval-key-missing", "error": "AVAL_API_KEY is not configured"}
    if not wav:
        return {"ok": False, "text": "", "code": "missing-audio", "error": "no audio to transcribe"}
    seconds = wav_seconds(wav)
    started = time.monotonic()
    try:
        async with httpx.AsyncClient(timeout=max(aval.timeout_s, 60.0)) as client:
            res = await client.post(
                f"{aval.base_url}/audio/transcriptions",
                headers={"Authorization": f"Bearer {aval.api_key}"},
                data={
                    "model": aval.stt_model,
                    "language": aval.stt_language,
                    "response_format": "json",
                    **({"prompt": aval.stt_prompt[:224]} if aval.stt_prompt else {}),
                },
                files={"file": ("listen.wav", wav, "audio/wav")},
            )
    except httpx.HTTPError as error:
        return {"ok": False, "text": "", "code": "stt-failed", "error": cfg.redact(str(error))[:300]}
    ms = int((time.monotonic() - started) * 1000)
    if res.status_code != 200:
        return {"ok": False, "text": "", "code": "stt-failed", "status": res.status_code, "error": cfg.redact(res.text)[:300], "ms": ms}
    try:
        text = str(res.json().get("text") or "").strip()
    except ValueError:
        text = ""
    usd = _estimate_usd(await _pricing_for(cfg, aval.stt_model, "stt"), "stt", seconds=seconds)
    return {"ok": True, "text": text, "empty": not text, "seconds": round(seconds, 3), "usd": usd, "ms": ms, "model": aval.stt_model}
