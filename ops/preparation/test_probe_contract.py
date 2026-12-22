from pathlib import Path
from tempfile import TemporaryDirectory
from unittest import TestCase
from unittest.mock import patch

import monitor
from probe_contract import av_duration, verify_audio_timeline, verify_full_timeline


class ProbeTests(TestCase):
    def test_explicit_preparation_confidence_is_read_from_versioned_policy(self):
        with TemporaryDirectory() as root:
            target = Path(root) / "policy.json"
            target.write_text(
                '{"version":2,"preparation":{"minimumConfidence":0.96,"track":{"language":"eng","kind":"description"}}}'
            )
            with patch.object(monitor, "CONFIG_PATH", target):
                self.assertEqual(monitor.preparation_confidence(), 0.96)
                target.write_text(
                    '{"version":2,"preparation":{"minimumConfidence":0.95,"track":{"language":"spa","kind":"standard"}}}'
                )
                self.assertEqual(monitor.preparation_confidence(), 0.95)
                target.write_text('{"version":3,"preparation":{"minimumConfidence":0.96}}')
                with self.assertRaisesRegex(RuntimeError, "unsupported"):
                    monitor.preparation_confidence()

    def test_full_and_padded_timeline_pass_but_truncated_does_not(self):
        verify_full_timeline({"format": {"duration": "99.98"}}, 100)
        verify_full_timeline({"format": {"duration": "100.03"}, "verifiedThrough": 92}, 100)
        with self.assertRaisesRegex(RuntimeError, "cover"):
            verify_full_timeline({"format": {"duration": "92.0"}}, 100)
        for metadata in ({}, {"format": {"duration": "nan"}}, {"format": {"duration": "inf"}}):
            with self.assertRaisesRegex(RuntimeError, "valid timeline"):
                av_duration(metadata)

    def test_never_overwrites_last_readable_state_with_pending_overflow(self):
        with TemporaryDirectory() as root:
            target = Path(root) / "state.json"
            with patch.object(monitor, "STATE_PATH", target), patch.object(monitor, "STATE_MAX_BYTES", 256):
                monitor.checkpoint_state({"actions": {"first": {"phase": "queued"}}})
                before = target.read_bytes()
                with self.assertRaisesRegex(RuntimeError, "previous readable checkpoint"):
                    monitor.checkpoint_state({"actions": {"never-drop": {"phase": "waiting", "details": "a" * 500}}})
                self.assertEqual(target.read_bytes(), before)

    def test_long_container_does_not_hide_short_or_late_audio(self):
        honest = {"codec_type": "audio", "duration": "100", "start_time": "0"}
        container = {"format": {"duration": "100"}}
        verify_audio_timeline({**container, "streams": [honest]}, 100)
        with self.assertRaisesRegex(RuntimeError, "cover"):
            verify_audio_timeline({**container, "streams": [{**honest, "duration": "92"}]}, 100)
        with self.assertRaisesRegex(RuntimeError, "begin"):
            verify_audio_timeline({**container, "streams": [{**honest, "start_time": "8"}]}, 100)
        with self.assertRaisesRegex(RuntimeError, "no other streams"):
            verify_audio_timeline({**container, "streams": [honest, {"codec_type": "video"}]}, 100)
