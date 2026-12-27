import json
import os
import tempfile
import unittest
from pathlib import Path
from unittest.mock import Mock, patch

import arr_client
import decoder_client
import monitor
import prepare


class ControllerTests(unittest.TestCase):
    def test_one_shot_monitor_does_not_advertise_a_running_service(self):
        with (
            patch("sys.argv", ["monitor.py", "--once"]),
            patch.dict(os.environ, {"HEARALONG_CONTROLLER_ONLY": "1", "HEARALONG_PREPARE_ONLY": "0"}),
            patch.object(monitor, "run_cycle", return_value={}) as cycle,
            patch.object(monitor, "plugin_heartbeat") as pulse,
            patch("builtins.print"),
        ):
            self.assertEqual(monitor.main(), 0)
            cycle.assert_called_once_with(False)
            pulse.assert_not_called()

    def test_conflicting_roles_cannot_publish_a_heartbeat(self):
        with (
            patch("sys.argv", ["monitor.py"]),
            patch.dict(os.environ, {"HEARALONG_CONTROLLER_ONLY": "1", "HEARALONG_PREPARE_ONLY": "1"}),
            patch.object(monitor, "plugin_heartbeat") as pulse,
            patch("sys.stderr"),
        ):
            with self.assertRaises(SystemExit):
                monitor.main()
            pulse.assert_not_called()

    def test_disable_during_connection_edit_prevents_further_arr_work(self):
        with (
            patch.dict(os.environ, {"HEARALONG_CONTROLLER_ONLY": "1", "HEARALONG_PREPARE_ONLY": "0"}),
            patch.object(monitor, "plugin_enabled", side_effect=[True, True, False]),
            patch.object(monitor, "monitor_cycle", return_value={}),
            patch("arr_settings.process_settings") as edit,
            patch("ui_search_requests.tick") as dispatch,
        ):
            monitor.run_cycle()
            edit.assert_called_once()
            dispatch.assert_not_called()

    def test_identity_assessment_separates_known_match_failure_from_unknown_report(self):
        identity = {
            "status": "fail",
            "coverage": 0.0,
            "match_count": 0,
            "supported_ranges": [],
            "policy_revision": "distributed-identity-local-signal-v6+bounded-local-uncertainty-v1+raw-local-offset-targets-v1",
        }
        for revision, expected in (
            (identity["policy_revision"], "identity-not-established"),
            ("future-policy", "preparation-inconclusive"),
        ):
            value = prepare.review_assessment(
                {"confidence": 0.6, "identity_check": {**identity, "policy_revision": revision}}
            )
            self.assertEqual(value, {"version": 1, "verdict": "review-only", "reasonCode": expected})

    def test_corrupt_report_cannot_become_repair_evidence(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            for confidence in ("wrong type", float("nan"), float("inf"), None):
                with self.subTest(confidence=confidence):
                    receipt = root / "review.json"
                    prepare.review_receipt(
                        receipt,
                        "/media/main.mkv",
                        root / "candidate.mkv",
                        "bad report",
                        root / "report.json",
                        {"confidence": confidence},
                        revision=prepare.PREPARATION_ENGINE_REVISION,
                    )
                    result = json.loads(receipt.read_text())
                    self.assertFalse(result["repairAllowed"])
                    self.assertIsNone(result["confidence"])
                    self.assertEqual(
                        result["repairAssessment"],
                        {"version": 1, "verdict": "review-only", "reasonCode": "preparation-inconclusive"},
                    )

    def test_socket_metadata_uses_only_mapped_file_inputs(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp).resolve()
            local = root / "media"
            local.mkdir()
            good = local / "fixture.mkv"
            outside = root / "elsewhere.mkv"
            good.touch()
            outside.touch()
            socket = Mock()
            socket.getresponse.return_value.status = 200
            socket.getresponse.return_value.read.return_value = b'{"streams":[]}'
            with (
                patch.dict(
                    os.environ,
                    {
                        "HEARALONG_DECODER_SOCKET": str(root / "decoder.sock"),
                        "HEARALONG_DECODER_PATHS": json.dumps({str(local): str(root / "isolated")}),
                    },
                ),
                patch.object(decoder_client, "DecoderConnection", return_value=socket),
            ):
                self.assertEqual(decoder_client.probe_isolated(good), {"streams": []})
                with self.assertRaisesRegex(RuntimeError, "configured decoder mount"):
                    decoder_client.probe_isolated(outside)
                socket.request.assert_called_once()

    def test_controller_never_executes_local_media_tools(self):
        with (
            patch.dict(os.environ, {"HEARALONG_CONTROLLER_ONLY": "1"}),
            patch.object(prepare, "probe_isolated", return_value={"streams": []}) as probe,
            patch.object(prepare.subprocess, "run") as spawn,
        ):
            self.assertEqual(prepare.probe(Path("fixture.mkv")), {"streams": []})
            with self.assertRaisesRegex(RuntimeError, "cannot prepare"):
                prepare.prepare_pair(Path("one.mkv"), Path("two.mkv"), 0.9)
        probe.assert_called_once()
        spawn.assert_not_called()

    def test_stale_review_does_not_authorize_repair_or_render(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            primary, companion, receipt = (root / name for name in ("primary.mkv", "companion.mkv", "receipt.json"))
            primary.write_bytes(b"primary")
            companion.write_bytes(b"new companion")
            source = "/media/primary.mkv"
            with (
                patch.dict(
                    os.environ,
                    {
                        "HEARALONG_CONTROLLER_ONLY": "1",
                        "HEARALONG_PREPARE_ONLY": "0",
                        "HEARALONG_CONTROLLER_ALLOW_WRITES": "1",
                    },
                ),
                patch.object(monitor, "STATE_PATH", root / "missing.json"),
                patch.object(monitor, "discover_pairs", return_value=[(primary, companion)]),
                patch.object(monitor, "output_paths", return_value=(None, receipt, None, source)),
                patch.object(
                    monitor,
                    "receipt_state",
                    return_value={
                        "sourcePath": source,
                        "state": "review-required",
                        "repairAllowed": True,
                        "pairGeneration": [["old"], ["old"]],
                    },
                ),
                patch.object(monitor, "prepare_pair") as prepare_job,
            ):
                result = monitor.run_cycle(dry_run=True)
            self.assertEqual(result["preparationQueued"], 1)
            prepare_job.assert_not_called()

    def test_controller_refuses_primary_arr_writes_before_reading_credentials(self):
        with (
            patch.dict(os.environ, {"HEARALONG_CONTROLLER_ONLY": "1"}),
            patch.object(arr_client, "api_key") as read_key,
            patch.object(arr_client.ARR_OPENER, "open") as network,
        ):
            with self.assertRaisesRegex(RuntimeError, "read-only"):
                arr_client.api("primary_radarr", "command", "POST")
            network.assert_not_called()
            read_key.assert_not_called()

    def test_plaintext_allowlist_pins_the_port_before_reading_credentials(self):
        with (
            patch.dict(os.environ, {"HEARALONG_TRUSTED_HTTP_ARR_ORIGINS": "http://radarr:9999"}),
            patch.object(arr_client, "api_key") as read_key,
            patch.dict(arr_client.ARRS, {"primary_radarr": ("http://radarr:7878", "fixture.xml")}),
        ):
            with self.assertRaisesRegex(RuntimeError, "host and port"):
                arr_client.api("primary_radarr", "system/status")
            read_key.assert_not_called()

    def test_combined_legacy_worker_does_not_load_mutation_policy(self):
        with (
            patch.dict(os.environ, {"HEARALONG_CONTROLLER_ONLY": "0", "HEARALONG_PREPARE_ONLY": "0"}),
            patch.object(monitor, "monitor_cycle", return_value={}) as cycle,
        ):
            monitor.run_cycle()
            cycle.assert_called_once_with(False, False, False)

    def test_preparation_retry_is_acknowledged_after_checkpoint(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            primary, companion, receipt, retry = (
                root / name for name in ("primary.mkv", "companion.mkv", "receipt.json", "retry.json")
            )
            for path in (primary, companion, retry):
                path.touch()
            source = "/media/primary.mkv"
            revision = "99e5bd9f-8300-4ea6-9d4b-b0b1748ab10c"
            with (
                patch.dict(os.environ, {"HEARALONG_CONTROLLER_ONLY": "0", "HEARALONG_PREPARE_ONLY": "1"}),
                patch.object(monitor, "STATE_PATH", root / "state.json"),
                patch.object(monitor, "ready_receipt_sources", return_value=set()),
                patch.object(monitor, "load_state", side_effect=lambda: {"readyCount": 0}),
                patch.object(monitor, "cleanup_abandoned_jobs", return_value=0),
                patch.object(monitor, "discover_pairs", return_value=[(primary, companion)]),
                patch.object(monitor, "output_paths", return_value=(None, receipt, None, source)),
                patch.object(monitor, "receipt_state", return_value=None),
                patch.object(
                    monitor, "retry_requests", side_effect=lambda: {monitor.issue_id(source): [(retry, revision)]}
                ),
                patch.object(monitor, "prepare_pair", return_value="prepared") as prepare_job,
                patch.object(monitor, "checkpoint_state", side_effect=[OSError("interrupted"), None]) as checkpoint,
            ):
                with self.assertRaisesRegex(OSError, "interrupted"):
                    monitor.run_cycle()
                self.assertTrue(retry.exists())
                self.assertEqual(monitor.run_cycle()["prepared"], 1)
                self.assertFalse(retry.exists())
                self.assertEqual(prepare_job.call_count, 2)
                self.assertEqual(checkpoint.call_args.args[0]["retryOutcomes"][revision], "needs-review")


if __name__ == "__main__":
    unittest.main()
