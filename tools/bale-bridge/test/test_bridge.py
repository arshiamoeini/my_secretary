"""تست‌های آفلاین پل بله — بدون شبکه، بدون تماس واقعی."""

from __future__ import annotations

import json
import sys
import tempfile
import time
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from bale_bridge.audio import FRAME_SAMPLES, pcm_to_wav, split_frames, wav_seconds
from bale_bridge.call import answer_gates, dial_gates, incoming_from_update, write_audit
from bale_bridge.config import Config, load_config, resolve_aval_key


class AudioHelpers(unittest.TestCase):
    def test_pcm_to_wav_header(self):
        pcm = b"\x01\x02" * 1600
        wav = pcm_to_wav(pcm, 16000)
        self.assertEqual(wav[:4], b"RIFF")
        self.assertEqual(wav[8:12], b"WAVE")
        self.assertEqual(len(wav), 44 + len(pcm))
        self.assertAlmostEqual(wav_seconds(wav), 0.1, places=3)

    def test_split_frames_pads_last(self):
        pcm = b"\x00\x01" * (FRAME_SAMPLES * 2 + 10)
        frames = split_frames(pcm)
        self.assertEqual(len(frames), 3)
        self.assertTrue(all(len(f) == FRAME_SAMPLES * 2 for f in frames))
        self.assertTrue(frames[-1].endswith(b"\x00" * (FRAME_SAMPLES * 2 - 20)))

    def test_split_frames_empty(self):
        self.assertEqual(split_frames(b""), [])


class Gates(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.cfg = Config(allow_dial=True, allowlist=["111", "222"], audit_dir=Path(self.tmp.name))

    def tearDown(self):
        self.tmp.cleanup()

    def test_dry_run_bypasses_gates(self):
        cfg = Config(allow_dial=False, allowlist=[])
        self.assertIsNone(dial_gates(cfg, "999", dry_run=True))

    def test_allow_dial_required(self):
        self.cfg.allow_dial = False
        gate = dial_gates(self.cfg, "111")
        self.assertEqual(gate["code"], "dial-not-allowed")

    def test_allowlist_required(self):
        gate = dial_gates(self.cfg, "999")
        self.assertEqual(gate["code"], "not-allowlisted")

    def test_allowlisted_passes(self):
        self.assertIsNone(dial_gates(self.cfg, "111"))

    def test_hourly_cap(self):
        self.cfg.max_calls_per_run = 2
        for _ in range(2):
            write_audit(self.cfg, {"ts": time.time(), "to": "111"})
        gate = dial_gates(self.cfg, "111")
        self.assertEqual(gate["code"], "call-cap")

    def test_old_calls_do_not_count(self):
        self.cfg.max_calls_per_run = 1
        write_audit(self.cfg, {"ts": time.time() - 7200, "to": "111"})
        self.assertIsNone(dial_gates(self.cfg, "111"))

    def test_dry_run_records_do_not_count(self):
        self.cfg.max_calls_per_run = 1
        write_audit(self.cfg, {"ts": time.time(), "to": "111", "dry_run": True})
        self.assertIsNone(dial_gates(self.cfg, "111"))


class AnswerGates(unittest.TestCase):
    def setUp(self):
        self.cfg = Config(allow_answer=True, allowlist=["111"])

    def test_allow_answer_required(self):
        self.cfg.allow_answer = False
        gate = answer_gates(self.cfg, "111")
        self.assertEqual(gate["code"], "answer-not-allowed")

    def test_allowlist_required(self):
        gate = answer_gates(self.cfg, "999")
        self.assertEqual(gate["code"], "not-allowlisted")

    def test_allowlisted_passes(self):
        self.assertIsNone(answer_gates(self.cfg, "111"))

    def test_default_config_closed(self):
        cfg = load_config({"BALE_CONFIG": "/nonexistent/bale.config.json"})
        self.assertFalse(cfg.allow_answer)
        self.assertTrue(cfg.answer_greeting)


class IncomingParsing(unittest.TestCase):
    MY = 1298740875

    def test_camelcase_direct(self):
        payload = {"callId": 555, "participants": [{"type": 1, "id": 2006603165, "accessHash": 1}]}
        self.assertEqual(incoming_from_update("callReceived", payload, self.MY), (555, 2006603165))

    def test_snakecase_decoded_wrapper(self):
        payload = {"number": 52810, "decoded": {"call_id": 555, "participants": [{"type": 1, "id": 2006603165}]}}
        self.assertEqual(incoming_from_update("call_received", payload, self.MY), (555, 2006603165))

    def test_self_excluded(self):
        payload = {"callId": 555, "participants": [{"type": 1, "id": self.MY}, {"type": 1, "id": 42}]}
        self.assertEqual(incoming_from_update("callReceived", payload, self.MY), (555, 42))

    def test_call_started_observed_shape(self):
        payload = {"decoded": {"call": {"id": 777, "adminUid": 2006603165, "token": "secret"}, "participants": [{"type": 1, "id": 2006603165}]}}
        self.assertEqual(incoming_from_update("call_started", payload, self.MY), (777, 2006603165))

    def test_call_started_real_shape_no_participants(self):
        # شکل واقعی مشاهده‌شده: snake_case، بدون participants، peer = گیرنده
        payload = {"call": {"id": 938023573183939806, "admin_uid": 2006603165, "peer": {"type": 1, "id": self.MY}, "is_livekit": True}}
        self.assertEqual(incoming_from_update("call_started", payload, self.MY), (938023573183939806, 2006603165))

    def test_outgoing_echo_ignored(self):
        payload = {"call": {"id": 777, "adminUid": self.MY}, "participants": [{"type": 1, "id": 42}]}
        self.assertIsNone(incoming_from_update("call_started", payload, self.MY))

    def test_call_peer_fallback(self):
        payload = {"call": {"id": 777, "peer": {"id": 42}}, "participants": []}
        self.assertEqual(incoming_from_update("call_started", payload, self.MY), (777, 42))

    def test_other_kinds_ignored(self):
        self.assertIsNone(incoming_from_update("message", {"callId": 1}, self.MY))
        self.assertIsNone(incoming_from_update("callDiscarded", {"callId": 1}, self.MY))

    def test_incomplete_payload(self):
        self.assertIsNone(incoming_from_update("callReceived", {}, self.MY))
        self.assertIsNone(incoming_from_update("callReceived", {"callId": 5}, self.MY))
        self.assertIsNone(incoming_from_update("callReceived", None, self.MY))
        self.assertIsNone(incoming_from_update("callReceived", {"callId": 5, "participants": [{"type": 1, "id": self.MY}]}, self.MY))


class ConfigResolution(unittest.TestCase):
    def test_env_wins_over_file(self):
        with tempfile.TemporaryDirectory() as tmp:
            file = Path(tmp) / "bale.config.json"
            file.write_text(json.dumps({"allow_dial": True, "allowlist": ["5"]}), encoding="utf-8")
            cfg = load_config({"BALE_CONFIG": str(file), "BALE_ALLOW_DIAL": "0"})
            self.assertFalse(cfg.allow_dial)
            self.assertEqual(cfg.allowlist, ["5"])

    def test_key_order(self):
        self.assertEqual(resolve_aval_key({"AVAL_API_KEY": "env-key"}, {}), "env-key")
        self.assertEqual(resolve_aval_key({}, {"aval": {"api_key": "file-key"}}), "file-key")
        self.assertEqual(resolve_aval_key({}, {}), "")

    def test_defaults_are_safe(self):
        cfg = load_config({"BALE_CONFIG": "/nonexistent/bale.config.json"})
        self.assertFalse(cfg.allow_dial)
        self.assertEqual(cfg.allowlist, [])
        self.assertEqual(cfg.budget_usd_per_call, 0.15)
        self.assertTrue(cfg.announce_ai)

    def test_redact(self):
        cfg = Config()
        cfg.aval.api_key = "secret-123"
        self.assertEqual(cfg.redact("error with secret-123 inside"), "error with [redacted] inside")


if __name__ == "__main__":
    unittest.main()
