"""پیکربندی پل بله — env بر فایل مقدم است؛ کلید هرگز چاپ نمی‌شود.

ترتیب resolving کلید Aval دقیقاً مثل phone-bridge:
env (AVAL_API_KEY/AVALAI_API_KEY) → bale.config.json → opencode.json.
"""

from __future__ import annotations

import json
import os
import shutil
from dataclasses import dataclass, field
from pathlib import Path

BASE = Path(__file__).resolve().parent.parent
REPO_ROOT = BASE.parent.parent


def _read_json(path: Path) -> dict:
    try:
        return json.loads(path.read_text(encoding="utf-8-sig"))
    except (OSError, ValueError):
        return {}


def _as_bool(value, fallback: bool = False) -> bool:
    if value is None or value == "":
        return fallback
    if isinstance(value, bool):
        return value
    return str(value).lower() in {"1", "true", "yes", "on"}


def _as_number(value, fallback: float) -> float:
    try:
        n = float(value)
    except (TypeError, ValueError):
        return fallback
    return n if n == n else fallback  # NaN guard


def _split_list(value) -> list[str]:
    if isinstance(value, list):
        items = value
    else:
        items = str(value or "").replace(";", ",").replace("\n", ",").split(",")
    return [str(item).strip() for item in items if str(item).strip()]


def resolve_aval_key(env: dict, file_cfg: dict) -> str:
    from_env = env.get("AVAL_API_KEY") or env.get("AVALAI_API_KEY")
    if from_env:
        return str(from_env).strip()
    from_file = str((file_cfg.get("aval") or {}).get("api_key") or "").strip()
    if from_file:
        return from_file
    home = env.get("USERPROFILE") or env.get("HOME") or ""
    if home:
        oc = _read_json(Path(home) / ".config" / "opencode" / "opencode.json")
        return str(
            ((oc.get("providers") or {}).get("avalai") or {}).get("settings", {}).get("apiKey")
            or ""
        ).strip()
    return ""


def resolve_ffmpeg(env: dict, file_cfg: dict) -> str | None:
    candidates = [
        env.get("BALE_FFMPEG") or "",
        str(file_cfg.get("ffmpeg") or ""),
        str(REPO_ROOT / "tools" / "phone-bridge" / "vendor" / "ffmpeg" / "ffmpeg.exe"),
        shutil.which("ffmpeg") or "",
    ]
    for candidate in candidates:
        if candidate and Path(candidate).exists():
            return candidate
    return None


@dataclass
class AvalConfig:
    base_url: str = "https://api.avalai.ir/v1"
    api_key: str = ""
    tts_model: str = "eleven_v4_turbo"
    tts_voice: str = ""
    tts_format: str = "mp3"
    stt_model: str = "scribe_v2"
    stt_language: str = "fa"
    stt_prompt: str = ""
    timeout_s: float = 30.0


@dataclass
class Config:
    allow_dial: bool = False
    allow_answer: bool = False
    answer_greeting: str = "سلام، من دستیار هوشمند آموزشگاه هستم. بفرمایید، در خدمت شما هستم."
    dry_run: bool = False
    allowlist: list[str] = field(default_factory=list)
    max_calls_per_run: int = 3
    budget_usd_per_call: float = 0.15
    announce_ai: bool = True
    listen_seconds: float = 8.0
    max_listen_seconds: float = 30.0
    max_text: int = 1200
    record_calls: bool = False
    record_dir: Path = BASE / "audit" / "recordings"
    record_max_minutes: float = 20.0
    session_dir: Path = BASE / "sessions"
    state_dir: Path = BASE / "state"
    audit_dir: Path = BASE / "audit"
    ffmpeg: str | None = None
    aval: AvalConfig = field(default_factory=AvalConfig)

    def redact(self, text: str) -> str:
        key = self.aval.api_key
        return str(text).replace(key, "[redacted]") if key else str(text)


def load_config(env: dict | None = None) -> Config:
    env = dict(os.environ if env is None else env)
    file_path = env.get("BALE_CONFIG") or str(BASE / "bale.config.json")
    file_cfg = _read_json(Path(file_path))

    def pick(name: str, fallback):
        value = env.get(name)
        return value if value not in (None, "") else fallback

    aval_file = file_cfg.get("aval") or {}
    aval = AvalConfig(
        base_url=str(pick("AVAL_BASE_URL", aval_file.get("base_url") or "https://api.avalai.ir/v1")).rstrip("/"),
        api_key=resolve_aval_key(env, file_cfg),
        tts_model=str(pick("BALE_AVAL_TTS_MODEL", aval_file.get("tts_model") or "eleven_v4_turbo")),
        tts_voice=str(pick("BALE_AVAL_TTS_VOICE", aval_file.get("tts_voice") or "")),
        tts_format=str(pick("BALE_AVAL_TTS_FORMAT", aval_file.get("tts_format") or "mp3")).lower(),
        stt_model=str(pick("BALE_AVAL_STT_MODEL", aval_file.get("stt_model") or "scribe_v2")),
        stt_language=str(pick("BALE_AVAL_STT_LANGUAGE", aval_file.get("stt_language") or "fa")),
        stt_prompt=str(pick("BALE_AVAL_STT_PROMPT", aval_file.get("stt_prompt") or "")),
        timeout_s=_as_number(pick("BALE_TIMEOUT_S", aval_file.get("timeout_s")), 30.0),
    )
    return Config(
        allow_dial=_as_bool(pick("BALE_ALLOW_DIAL", file_cfg.get("allow_dial")), False),
        allow_answer=_as_bool(pick("BALE_ALLOW_ANSWER", file_cfg.get("allow_answer")), False),
        answer_greeting=str(pick("BALE_ANSWER_GREETING", file_cfg.get("answer_greeting") or "سلام، من دستیار هوشمند آموزشگاه هستم. بفرمایید، در خدمت شما هستم.")),
        dry_run=_as_bool(pick("BALE_DRY_RUN", file_cfg.get("dry_run")), False),
        allowlist=_split_list(pick("BALE_ALLOWLIST", file_cfg.get("allowlist") or [])),
        max_calls_per_run=int(_as_number(pick("BALE_MAX_CALLS", file_cfg.get("max_calls")), 3)),
        budget_usd_per_call=_as_number(pick("BALE_AVAL_BUDGET_USD", aval_file.get("budget_usd_per_call")), 0.15),
        announce_ai=_as_bool(pick("BALE_ANNOUNCE_AI", file_cfg.get("announce_ai")), True),
        listen_seconds=_as_number(pick("BALE_LISTEN_SECONDS", file_cfg.get("listen_seconds")), 8.0),
        max_listen_seconds=_as_number(pick("BALE_MAX_LISTEN_SECONDS", file_cfg.get("max_listen_seconds")), 30.0),
        max_text=int(_as_number(pick("BALE_MAX_TEXT", file_cfg.get("max_text")), 1200)),
        record_calls=_as_bool(pick("BALE_RECORD_CALLS", file_cfg.get("record_calls")), False),
        record_dir=Path(pick("BALE_RECORD_DIR", file_cfg.get("record_dir") or BASE / "audit" / "recordings")),
        record_max_minutes=_as_number(pick("BALE_RECORD_MAX_MINUTES", file_cfg.get("record_max_minutes")), 20.0),
        session_dir=Path(pick("BALE_SESSION_DIR", file_cfg.get("session_dir") or BASE / "sessions")),
        state_dir=Path(pick("BALE_STATE_DIR", file_cfg.get("state_dir") or BASE / "state")),
        audit_dir=Path(pick("BALE_AUDIT_DIR", file_cfg.get("audit_dir") or BASE / "audit")),
        ffmpeg=resolve_ffmpeg(env, file_cfg),
        aval=aval,
    )
