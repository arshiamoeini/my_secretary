"""ابزار صوتی خالص — تبدیل PCM/WAV و اجراى ffmpeg بدون وابستگی خارجی."""

from __future__ import annotations

import asyncio
import struct

SAMPLE_RATE = 48_000  # نرخ ترک LiveKit
FRAME_SAMPLES = 480  # فریم ۱۰ میلی‌ثانیه‌ای
STT_RATE = 16_000


def pcm_to_wav(pcm: bytes, sample_rate: int = STT_RATE) -> bytes:
    """PCM شانزده‌بیتی مونو → WAV (برای STT)."""
    header = struct.pack(
        "<4sI4s4sIHHIIHH4sI",
        b"RIFF", 36 + len(pcm), b"WAVE",
        b"fmt ", 16, 1, 1, sample_rate, sample_rate * 2, 2, 16,
        b"data", len(pcm),
    )
    return header + pcm


def wav_seconds(wav: bytes) -> float:
    try:
        byte_rate = struct.unpack_from("<I", wav, 28)[0]
        return (len(wav) - 44) / byte_rate if byte_rate else 0.0
    except struct.error:
        return 0.0


def split_frames(pcm: bytes, frame_bytes: int = FRAME_SAMPLES * 2) -> list[bytes]:
    """PCM → فریم‌های هم‌اندازهٔ LiveKit (آخرین فریم با سکوت پر می‌شود)."""
    frames = [pcm[i : i + frame_bytes] for i in range(0, len(pcm), frame_bytes)]
    if frames and len(frames[-1]) < frame_bytes:
        frames[-1] = frames[-1].ljust(frame_bytes, b"\0")
    return frames


async def run_ffmpeg(ffmpeg: str, args: list[str], stdin: bytes | None = None, timeout_s: float = 60.0) -> tuple[bool, bytes, str]:
    process = await asyncio.create_subprocess_exec(
        ffmpeg, *args,
        stdin=asyncio.subprocess.PIPE if stdin is not None else asyncio.subprocess.DEVNULL,
        stdout=asyncio.subprocess.PIPE,
        stderr=asyncio.subprocess.PIPE,
    )
    try:
        stdout, stderr = await asyncio.wait_for(process.communicate(stdin), timeout_s)
    except asyncio.TimeoutError:
        process.kill()
        await process.wait()
        return False, b"", f"ffmpeg timed out after {timeout_s}s"
    return process.returncode == 0, stdout, stderr.decode("utf-8", errors="replace")[:500]


async def decode_to_pcm48k(ffmpeg: str, audio: bytes, timeout_s: float = 60.0) -> tuple[bool, bytes, str]:
    """هر فرمت صوتی (mp3/wav/ogg) → PCM s16le مونو ۴۸kHz برای ترک LiveKit."""
    return await run_ffmpeg(
        ffmpeg,
        ["-hide_banner", "-loglevel", "error", "-i", "pipe:0", "-f", "s16le", "-ar", str(SAMPLE_RATE), "-ac", "1", "pipe:1"],
        stdin=audio,
        timeout_s=timeout_s,
    )


async def pcm48k_to_wav16k(ffmpeg: str, pcm: bytes, timeout_s: float = 60.0) -> tuple[bool, bytes, str]:
    """PCM ۴۸kHz ضبط‌شده از تماس → WAV ۱۶kHz برای STT."""
    ok, out, err = await run_ffmpeg(
        ffmpeg,
        ["-hide_banner", "-loglevel", "error", "-f", "s16le", "-ar", str(SAMPLE_RATE), "-ac", "1", "-i", "pipe:0", "-ar", str(STT_RATE), "-ac", "1", "-f", "wav", "pipe:1"],
        stdin=pcm,
        timeout_s=timeout_s,
    )
    if not ok:
        return False, b"", err
    return True, pcm_to_wav(out, STT_RATE), ""
