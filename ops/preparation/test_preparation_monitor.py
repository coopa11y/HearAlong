from __future__ import annotations

import json
import os
import tempfile
import unittest
from pathlib import Path
from unittest.mock import Mock, patch

from test_mappings import TEST_MAPPINGS

os.environ["HEARALONG_PREPARATION_MAPPINGS"] = json.dumps(TEST_MAPPINGS)

import monitor
import prepare
from job_staging import cleanup_abandoned_jobs, remove_abandoned_locked, work_lock
from test_ready_index import ready_publication


class PreparationMonitorTests(unittest.TestCase):
    def test_warp_decision_does_not_depend_on_the_message(self) -> None:
        report = {"fingerprint_unmatched": [[880, 1000]]}
        for failure, allowed in (
            (prepare.LowConfidence("different text"), True),
            (prepare.MissingSpan("different text"), True),
            (prepare.PreparationError("Alignment confidence is invalid"), False),
        ):
            with (
                self.subTest(failure=failure),
                tempfile.TemporaryDirectory() as directory,
                patch.object(prepare, "run_analysis", return_value=report) as analyze,
                patch.object(prepare, "validate_alignment_report", side_effect=[failure, 0.99]),
            ):
                args = (Mock(), ["engine"], Path(directory, "report.json"), None, [None], 0.9, 1000, 1000)
                if allowed:
                    self.assertEqual(prepare.analyze_alignment(*args), "warp")
                    self.assertEqual(analyze.call_count, 2)
                else:
                    with self.assertRaises(prepare.PreparationError):
                        prepare.analyze_alignment(*args)
                    analyze.assert_called_once()

    def test_standard_render_is_one_pass_and_still_checked(self) -> None:
        run = Mock()
        selection = prepare.Track("spa", "standard")
        with (
            patch.object(prepare, "probe", return_value={}),
            patch.object(prepare, "select_track") as select,
            patch.object(prepare, "verify_full_timeline") as verify,
        ):
            prepare.render_audio(
                run, Path("source"), {"index": 2}, Path("map"), 7200, Path("audio.mka"), False, selection=selection
            )
        run.assert_called_once()
        command = run.call_args.args[0]
        self.assertEqual(command[4], "audio.mka")
        self.assertIn("--standard-track", command)
        select.assert_called_once_with({}, selection)
        verify.assert_called_once_with({}, 7200)

    def test_discovery_cursor_wraps_without_repeating_a_pair(self) -> None:
        pairs = [(Path(name), Path("companion.mkv")) for name in ("A.mkv", "B.mkv", "C.mkv")]
        self.assertEqual(list(monitor.scheduled_pairs([], "b.mkv", 4)), [])
        self.assertEqual(list(monitor.scheduled_pairs(pairs, "b.mkv", 2)), [pairs[2], pairs[0]])
        self.assertEqual(list(monitor.scheduled_pairs(pairs, "c.mkv", 4)), pairs)

    def test_global_ending_rule_is_opt_in_and_title_rule_wins(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            config = Path(directory, "config.json")
            self.assertIsNone(prepare.ending_rule(config, "/primary"))
            config.write_text(
                json.dumps(
                    {
                        "$default": 92,
                        "/strict": "strict",
                        "/time": {"seconds": 6160},
                        "/percent": 98,
                    }
                ),
                encoding="utf-8",
            )
            self.assertEqual(prepare.ending_rule(config, "/primary"), 92)
            self.assertEqual(prepare.ending_rule(config, "/strict"), "strict")
            self.assertEqual(prepare.ending_rule(config, "/time"), {"seconds": 6160})
            self.assertEqual(prepare.ending_rule(config, "/percent"), 98)

    def test_opt_in_runtime_cutoff_preserves_verified_audio_and_identity_checks(self) -> None:
        report = {
            "mode": "offset",
            "confidence": 0.942,
            "identity_check": {"status": "pass"},
            "segments": [{"dst_start": 0, "src_start": 0.1, "stretch": 1}],
            "fingerprint_unmatched": [[975, 1040]],
        }
        with self.assertRaisesRegex(prepare.PreparationError, "substantial span"):
            prepare.validate_alignment_report(report, 0.9, 1040, 1040)
        self.assertEqual(prepare.validate_alignment_report(report, 0.9, 1040, 1040, 92), 0.942)
        self.assertAlmostEqual(prepare.ending_cutoff(report, [(975, 1040)], 1040, 1040, 92), 974.9)
        self.assertEqual(prepare.validate_alignment_report(report, 0.9, 1040, 1040, {"seconds": 970}), 0.942)
        self.assertIsNone(prepare.ending_cutoff(report, [(975, 1040)], 1040, 1040, {"seconds": 975}))
        with self.assertRaisesRegex(prepare.PreparationError, "substantial span"):
            prepare.validate_alignment_report({**report, "confidence": 0.98}, 0.9, 1040, 1040, "strict")
        self.assertIsNone(prepare.ending_cutoff(report, [(950, 1040)], 1040, 1040, 92))
        self.assertIsNone(prepare.ending_cutoff(report, [(975, 1010)], 1040, 1040, 92))
        for invalid in ({"identity_check": {"status": "fail"}}, {"confidence": 0.89}, {"fp_residual_p95_ms": 200}):
            with self.assertRaises(prepare.PreparationError):
                prepare.validate_alignment_report({**report, **invalid}, 0.9, 1040, 1040, 92)

    def test_default_analysis_cannot_fall_into_warp(self) -> None:
        self.assertEqual(prepare.analysis_mode(False, False), "drift")
        self.assertEqual(prepare.analysis_mode(False, True), "auto")
        self.assertEqual(prepare.analysis_mode(True, False), "warp")
        report = {
            "mode": "offset",
            "segments": [{"dst_start": -0.5, "dst_end": 120.5, "src_start": 0, "stretch": 1}],
            "fingerprint_spans": [{"ad_start": 50, "ad_end": 90, "offset": 0}],
        }
        with self.assertRaisesRegex(prepare.PreparationDeferred, "disagrees with local fingerprint evidence"):
            prepare.validate_linear_fingerprint(report)

    def test_killed_analyzer_defers_instead_of_rejecting_release(self) -> None:
        with tempfile.TemporaryDirectory() as folder:
            report = Path(folder, "report.json")
            report.write_text("{", encoding="utf-8")
            execute = Mock(return_value=Mock(returncode=-9))
            with self.assertRaisesRegex(prepare.PreparationDeferred, "did not complete analysis"):
                prepare.analyze_alignment(
                    execute, ["hearalong-companion"], report, None, [None], 0.9, 1000, 1000, False
                )
            execute.assert_called_once()
            execute.return_value.returncode = 0
            with self.assertRaisesRegex(prepare.PreparationDeferred, "readable analysis report"):
                prepare.analyze_alignment(
                    execute, ["hearalong-companion"], report, None, [None], 0.9, 1000, 1000, False
                )

    def test_terminal_gap_does_not_start_warp_when_disabled(self) -> None:
        with tempfile.TemporaryDirectory() as folder:
            report = Path(folder, "report.json")
            report.write_text(
                json.dumps(
                    {
                        "confidence": 0.91,
                        "identity_check": {"status": "pass"},
                        "fingerprint_unmatched": [[880, 1000]],
                    }
                ),
                encoding="utf-8",
            )
            execute = Mock(return_value=Mock(returncode=0))
            with self.assertRaisesRegex(prepare.PreparationDeferred, "Automatic warp is disabled"):
                prepare.analyze_alignment(
                    execute, ["hearalong-companion"], report, None, [None], 0.9, 1000, 1000, False
                )
            execute.assert_called_once()

    def test_terminal_gap_can_retry_warp_without_relaxing_validation(self) -> None:
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            staged, published = root / "staged.json", root / "report.json"
            baseline = {
                "confidence": 0.91,
                "identity_check": {"status": "pass"},
                "fingerprint_unmatched": [[880, 1000]],
            }
            warped = {**baseline, "confidence": 0.97, "fp_residual_p95_ms": 37}

            def run(command, **_options):
                staged.write_text(json.dumps(warped if "--mode" in command else baseline), encoding="utf-8")
                return Mock(returncode=0)

            execute = Mock(side_effect=run)
            self.assertEqual(
                prepare.analyze_alignment(execute, ["hearalong-companion"], staged, published, [None], 0.9, 1000, 1000),
                "warp",
            )
            self.assertEqual(execute.call_count, 2)
            warped["confidence"] = 0.94
            with self.assertRaisesRegex(prepare.PreparationError, "Fingerprint evidence is missing"):
                prepare.analyze_alignment(execute, ["hearalong-companion"], staged, published, [None], 0.9, 1000, 1000)
            baseline["fingerprint_unmatched"] = [[300, 420]]
            execute.reset_mock()
            with self.assertRaisesRegex(prepare.PreparationError, "Fingerprint evidence is missing"):
                prepare.analyze_alignment(execute, ["hearalong-companion"], staged, published, [None], 0.9, 1000, 1000)
            execute.assert_called_once()

    @unittest.skipIf(os.name == "nt", "POSIX file locking")
    def test_staging_cleanup_requires_a_generated_name_and_known_files(self) -> None:
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            abandoned = root / ("Movie-" + "a" * 32)
            unknown = root / ("Movie-" + "b" * 32)
            manual = root / "manual-job"
            for directory in (abandoned, unknown, manual):
                directory.mkdir()
            (abandoned / "aligned.mkv").touch()
            (unknown / "user-notes.txt").touch()
            (manual / "aligned.mkv").touch()
            self.assertEqual(remove_abandoned_locked(root), 1)
            self.assertFalse(abandoned.exists())
            self.assertTrue((unknown / "user-notes.txt").exists())
            self.assertTrue((manual / "aligned.mkv").exists())

    @unittest.skipIf(os.name == "nt", "POSIX file locking")
    def test_staging_cleanup_skips_a_workspace_with_an_active_job(self) -> None:
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            job = root / ("Movie-" + "a" * 32)
            job.mkdir()
            with work_lock(root):
                self.assertEqual(cleanup_abandoned_jobs(root), 0)
                self.assertTrue(job.exists())
            self.assertEqual(cleanup_abandoned_jobs(root), 1)
            self.assertFalse(job.exists())

    def test_bulk_work_is_bounded_and_restarts_from_durable_progress(self) -> None:
        with tempfile.TemporaryDirectory() as root:
            folder = Path(root)
            pairs = [(folder / f"title-{index}.mkv", folder / "companion.mkv") for index in range(6)]
            for video, companion in pairs:
                video.touch()
                companion.touch()

            def output_paths(video):
                return (
                    video.with_suffix(".mka"),
                    video.with_suffix(".hearalong.json"),
                    video.with_suffix(".report.json"),
                    str(video),
                )

            def prepare(video, companion, *_args, **_kwargs):
                audio, receipt, _, source = output_paths(video)
                audio.write_bytes(b"render")
                receipt.write_text(json.dumps(ready_publication(video, companion, audio, source)), encoding="utf-8")
                return "prepared"

            with (
                patch.object(monitor, "STATE_PATH", folder / "state.json"),
                patch.object(monitor, "OUTPUT_ROOT", folder),
                patch.object(monitor, "WORK_ROOT", folder / "work"),
                patch.object(monitor, "MAX_PREPARATIONS", 4),
                patch.object(monitor, "retry_requests", return_value={}),
                patch.object(monitor, "discover_pairs", return_value=pairs),
                patch.object(monitor, "output_paths", side_effect=output_paths),
                patch.object(monitor, "prepare_pair", side_effect=prepare) as worker,
            ):
                first = monitor.run_cycle()
                second = monitor.run_cycle()
                third = monitor.run_cycle()
                self.assertEqual((first["prepared"], first["preparationQueued"]), (4, 2))
                self.assertEqual((second["prepared"], third["prepared"]), (2, 0))
                self.assertEqual(worker.call_count, 6)

    def test_corrupt_state_does_not_reset_monitor_history(self) -> None:
        with tempfile.TemporaryDirectory() as root:
            state = Path(root, "remediation.json")
            state.write_text("{")
            with (
                patch.object(monitor, "STATE_PATH", state),
                self.assertRaisesRegex(RuntimeError, "Unreadable remediation state"),
            ):
                monitor.run_cycle()

    def test_unknown_state_schema_stops_the_monitor(self) -> None:
        with tempfile.TemporaryDirectory() as root:
            state = Path(root, "remediation.json")
            state.write_text(json.dumps({"schemaVersion": 99}))
            with (
                patch.object(monitor, "STATE_PATH", state),
                self.assertRaisesRegex(RuntimeError, "Unsupported remediation state schema"),
            ):
                monitor.load_state()

    def test_ready_receipt_sources_ignores_review_and_removed_artifacts(self) -> None:
        with tempfile.TemporaryDirectory() as root:
            output = Path(root)
            output.joinpath("ready.hearalong.json").write_text(
                json.dumps({"state": "ready", "sourcePath": "/library/ready.mkv"})
            )
            output.joinpath("review.hearalong.json").write_text(
                json.dumps({"state": "review-required", "sourcePath": "/library/review.mkv"})
            )
            with patch.object(monitor, "OUTPUT_ROOT", output):
                self.assertEqual(monitor.ready_receipt_sources(), set())
