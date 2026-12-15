"""ضبط WAV هر تماس — tee کردن PCM دوطرفه (۴۸kHz مونو) به یک فایل استریو.

کانال چپ = صدای ما (TTS/محلی)، کانال راست = صدای راه‌دور (ولی).
حین تماس هر کانال در یک فایل raw کنار فایل نهایی نوشته می‌شود تا اگر
فرایند میان تماس مُرد، داده از بین نرود؛ در `finalize` همان rawها
بلوک‌بلوک (۱۰۰ms) اینترلیو و یک WAV استریو ساخته می‌شود — حافظه ثابت،
صرف‌نظر از طول تماس.

فعال‌سازی فقط با رضایت صریح مالک (`record_calls` در config / `BALE_RECORD_CALLS`);
پیش‌فرض خاموش. قوانین اعلام ضبط مسئولیت مالک است — پیش از تماسِ ضبط‌شده
به ولی اطلاع داده شود (پیشنهاد: جملهٔ اعلام در greeting).
"""

from __future__ import annotations

import io
import re
import struct
import time
from itertools import chain
from pathlib import Path

from .audio import SAMPLE_RATE

CHUNK_SAMPLES = 4800  # بلوک ۱۰۰ms — هم‌ترازی دو کانال در WAV نهایی
_CHUNK_BYTES = CHUNK_SAMPLES * 2


def _safe_token(value) -> str:
    return re.sub(r"\W+", "", str(value or "unknown"))[:24] or "unknown"


class CallRecorder:
    """یک ضبط per تماس. add_local/add_remote هیچ‌وقت استثنا نمی‌دهند."""

    def __init__(self, record_dir: Path, call_id, to, max_minutes: float = 20.0) -> None:
        self.record_dir = Path(record_dir)
        stamp = time.strftime("%Y%m%d-%H%M%S")
        self.path = self.record_dir / f"call-{stamp}-{call_id}-{_safe_token(to)}.wav"
        self._max_bytes = max(0, int(max_minutes * 60 * SAMPLE_RATE * 2))
        self._sizes = {"local": 0, "remote": 0}
        self._handles: dict[str, object] = {}
        self.capped = False
        self.closed = False
        self.error = ""

    def add_local(self, pcm: bytes) -> None:
        self._append("local", pcm)

    def add_remote(self, pcm) -> None:
        self._append("remote", bytes(pcm))

    def _append(self, kind: str, pcm: bytes) -> None:
        if self.closed or self.error or not pcm:
            return
        if self._sizes[kind] >= self._max_bytes:
            self.capped = True
            return
        if self._sizes[kind] + len(pcm) > self._max_bytes:
            pcm = pcm[: self._max_bytes - self._sizes[kind]]
            self.capped = True
        try:
            if kind not in self._handles:
                self.record_dir.mkdir(parents=True, exist_ok=True)
                self._handles[kind] = open(self._raw_path(kind), "wb")
            self._handles[kind].write(pcm)
            self._sizes[kind] += len(pcm)
        except OSError as error:
            self.error = str(error)[:200]
            self._close_handles()

    def _raw_path(self, kind: str) -> Path:
        return self.path.with_name(f"{self.path.stem}.{kind}.raw")

    def _close_handles(self) -> None:
        for handle in self._handles.values():
            try:
                handle.close()
            except OSError:
                pass
        self._handles.clear()

    def _cleanup_raws(self) -> None:
        for kind in ("local", "remote"):
            try:
                self._raw_path(kind).unlink(missing_ok=True)
            except OSError:
                pass

    def _open_raw(self, kind: str):
        path = self._raw_path(kind)
        if path.exists():
            return open(path, "rb")
        return io.BytesIO(b"")  # کانالی که هیچ داده‌ای نرسیده = سکوت

    def _merge_wav(self) -> float:
        """rawها → WAV استریو. طول (ثانیه) بازنوشت‌شده را برمی‌گرداند."""
        data_bytes = 0
        with open(self.path, "wb") as out:
            out.write(struct.pack(
                "<4sI4s4sIHHIIHH4sI",
                b"RIFF", 36, b"WAVE",
                b"fmt ", 16, 2, 2, SAMPLE_RATE, SAMPLE_RATE * 4, 4, 16,
                b"data", 0,
            ))
            with self._open_raw("local") as locals_, self._open_raw("remote") as remote:
                while True:
                    left = locals_.read(_CHUNK_BYTES)
                    right = remote.read(_CHUNK_BYTES)
                    if not left and not right:
                        break
                    width = max(len(left), len(right))
                    if width % 2:  # مرز نمونهٔ ۱۶بیتی
                        left, right = left[:width - 1], right[:width - 1]
                        width -= 2
                    if len(left) < width:
                        left = left.ljust(width, b"\0")
                    if len(right) < width:
                        right = right.ljust(width, b"\0")
                    # ترتیب نمونهٔ ۱۶بیتی Little-Endian: L-lo, L-hi, R-lo, R-hi
                    out.write(bytes(chain.from_iterable(
                        zip(left[0::2], left[1::2], right[0::2], right[1::2])
                    )))
                    data_bytes += width * 2
            out.seek(4)
            out.write(struct.pack("<I", 36 + data_bytes))
            out.seek(40)
            out.write(struct.pack("<I", data_bytes))
        return data_bytes / 4 / SAMPLE_RATE

    def finalize(self) -> dict | None:
        """WAV را می‌نویسد و اطلاعات ضبط را برمی‌گرداند؛ None یعنی بی‌صدا/خطا."""
        if self.closed:
            return None
        self.closed = True
        self._close_handles()
        if self.error or not any(self._sizes.values()):
            self._cleanup_raws()
            return None
        result = {
            "path": str(self.path),
            "seconds_local": round(self._sizes["local"] / 2 / SAMPLE_RATE, 2),
            "seconds_remote": round(self._sizes["remote"] / 2 / SAMPLE_RATE, 2),
            "capped": self.capped,
        }
        try:
            result["seconds"] = round(self._merge_wav(), 2)
        except OSError as error:
            result["path"] = None
            result["error"] = str(error)[:200]
        finally:
            self._cleanup_raws()
        return result if result["path"] else None
