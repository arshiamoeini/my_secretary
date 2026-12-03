"""پل تماس صوتی بله — balenova + LiveKit + صدای Aval.

همان الگوی tools/phone-bridge: دروازه‌های ایمنی (allowlist، تأیید انسانی dial،
بودجهٔ صوتی) پیش از هر تماس واقعی؛ خروجی JSONL برای محصول.
"""

from __future__ import annotations

import os

# balenova 0.5.0 هنگام ذخیرهٔ نشست os.fchmod صدا می‌زند که روی ویندوز وجود ندارد.
if not hasattr(os, "fchmod"):
    os.fchmod = lambda fd, mode: None  # type: ignore[attr-defined]

__version__ = "0.1.0"
