import errno
import json
import os
import unittest
from pathlib import Path
from subprocess import TimeoutExpired
from tempfile import TemporaryDirectory
from unittest.mock import patch

from preparation_errors import PreparationError
from preparation_retry import RETRY_DELAYS, retryable_failure
from test_mappings import TEST_MAPPINGS

os.environ["HEARALONG_PREPARATION_MAPPINGS"] = json.dumps(TEST_MAPPINGS)
import monitor
from test_ready_index import ready_publication


class PreparationRetryTests(unittest.TestCase):
    def test_checkpoint_compaction_retains_retry_limits_and_preserved_track_state(self):
        with TemporaryDirectory() as folder:
            target = Path(folder) / "state.json"
            review = {"state": "review-required"}
            protected = {
                "reserved": {**review, "autoRetry": {"attempts": 1}},
                "exhausted": {**review, "autoRetry": {"attempts": 2}},
                "last-good": {**review, "preservedReady": True},
            }
            records = {
                **protected,
                "discardable": {**review, "reason": "x" * 300_000},
                **{str(i): review for i in range(2000)},
            }
            with patch.object(monitor, "STATE_PATH", target), patch.object(monitor, "STATE_MAX_BYTES", 256_000):
                monitor.checkpoint_state({"records": records})
                remaining = monitor.load_state()["records"]
            self.assertEqual(remaining["discardable"], review)
            self.assertEqual(len(remaining), 2004)
            self.assertEqual({key: remaining[key] for key in protected}, protected)

    def test_large_review_queues_survive_compaction_and_restart(self):
        with TemporaryDirectory() as folder:
            target = Path(folder) / "state.json"
            rows = {
                f"/media/{i}.mkv": {
                    "state": "review-required",
                    "reviewRequired": True,
                    "reason": "x" * 500,
                    "issueCode": "invalid-audio",
                }
                for i in range(5000)
            }
            with patch.object(monitor, "STATE_PATH", target), patch.object(monitor, "STATE_MAX_BYTES", 1_000_000):
                monitor.checkpoint_state({"records": rows})
                restored = monitor.load_state()["records"]
            self.assertEqual(len(restored), 5000)
            self.assertTrue(
                all(row["reviewRequired"] and row["issueCode"] == "invalid-audio" for row in restored.values())
            )

    def test_replaced_companion_rechecks_one_generation_without_spending_an_automatic_retry(self):
        for preserved in (False, True):
            with self.subTest(preserved=preserved), TemporaryDirectory() as folder:
                root = Path(folder)
                primary, companion, audio = root / "film.mkv", root / "alternate.mkv", root / "ready.mka"
                for path in (primary, companion, audio):
                    path.write_bytes(b"old")
                receipt, state = root / "film.hearalong.json", root / "state.json"
                source = "/films/film.mkv"
                original = monitor.Pair.inspect(primary, companion, receipt, source)
                signature, old = original.signature, original.generation
                published = ready_publication(primary, companion, audio, source)
                replacement = root / "new.mkv"
                replacement.write_bytes(b"new")
                os.utime(replacement, ns=(companion.stat().st_atime_ns, companion.stat().st_mtime_ns))
                replacement.replace(companion)
                current = monitor.Pair.inspect(primary, companion, receipt, source)
                same_signature, proof = current.signature, current.generation
                self.assertEqual(signature, same_signature)
                self.assertNotEqual(old, proof)
                state.write_text(
                    json.dumps({"records": {source: {"signature": signature, "preservedReady": preserved}}})
                )
                review = {
                    "sourcePath": source,
                    "state": "review-required",
                    "pairGeneration": old,
                    "repairAllowed": False,
                }
                if preserved:
                    receipt.write_text(json.dumps(published))
                    monitor.attempt_path(receipt).write_text(json.dumps(review))
                else:
                    receipt.write_text(json.dumps(review))

                def prepare(*args, force, destination=receipt, inputs=(primary, companion, audio, source)):
                    self.assertTrue(force)
                    destination.write_text(json.dumps(ready_publication(*inputs)))
                    return "prepared"

                with (
                    patch.object(monitor, "STATE_PATH", state),
                    patch.object(monitor, "OUTPUT_ROOT", root),
                    patch.object(monitor, "ENDING_POLICY_PATH", root / "ending.json"),
                    patch.object(monitor, "cleanup_abandoned_jobs", return_value=0),
                    patch.object(monitor, "retry_requests", return_value={}),
                    patch.object(monitor, "discover_pairs", return_value=[(primary, companion)]),
                    patch.object(monitor, "output_paths", return_value=(audio, receipt, None, source)),
                    patch.object(monitor, "preparation_confidence", return_value=0.9),
                    patch.object(monitor, "plugin_enabled", return_value=True),
                    patch.object(monitor, "prepare_pair", side_effect=prepare) as worker,
                ):
                    first = monitor.monitor_cycle(False, False, True)
                    self.assertEqual((first["prepared"], first["automaticRetries"]), (1, 0))
                    self.assertEqual(monitor.monitor_cycle(False, False, True)["prepared"], 0)
                    worker.assert_called_once()

    def test_only_typed_temporary_failures_are_retryable(self):
        self.assertTrue(retryable_failure(TimeoutExpired("fixture", 1)))
        self.assertTrue(retryable_failure(OSError(errno.EAGAIN, "busy")))
        for error in (
            PreparationError("identity mismatch"),
            PreparationError("timeout in a string"),
            OSError(errno.ENOSPC, "disk full"),
            PermissionError(errno.EACCES, "denied"),
        ):
            self.assertFalse(retryable_failure(error))

    def test_monitor_respects_opt_in_backoff_caps_and_previous_ready_receipts(self):
        with TemporaryDirectory() as folder:
            root = Path(folder)
            primary, companion = root / "film.mkv", root / "alternate.mkv"
            primary.touch()
            companion.touch()
            audio, receipt = root / "ready.mka", root / "film.hearalong.json"
            audio.write_bytes(b"published")
            source = "/films/film.mkv"
            pair = monitor.Pair.inspect(primary, companion, receipt, source)
            signature, proof = pair.signature, pair.generation
            published = ready_publication(primary, companion, audio, source)
            receipt.write_text(json.dumps(published), encoding="utf-8")
            attempt = monitor.attempt_path(receipt)
            attempt.write_text(
                json.dumps(
                    {
                        "state": "review-required",
                        "sourcePath": source,
                        "localRetryEligible": True,
                        "repairAllowed": False,
                        "pairGeneration": proof,
                    }
                ),
                encoding="utf-8",
            )
            state = root / "state.json"
            state.write_text(
                json.dumps({"records": {source: {"signature": signature, "preservedReady": True}}}), encoding="utf-8"
            )

            def fail_attempt(_primary, _companion, _confidence, *, force):
                self.assertTrue(force)
                record = json.loads(state.read_bytes())["records"][source]
                self.assertGreater(record["autoRetry"]["attempts"], 0)
                raise PreparationError("temporary synthetic failure")

            def recorded():
                return json.loads(state.read_bytes())["records"][source]

            with (
                patch.dict(
                    os.environ,
                    {
                        "HEARALONG_PREPARE_ONLY": "1",
                        "HEARALONG_CONTROLLER_ONLY": "0",
                        "HEARALONG_COMPANION_SEARCH": "1",
                        "HEARALONG_AUTO_RETRY_PREPARATION": "0",
                    },
                ),
                patch.object(monitor, "STATE_PATH", state),
                patch.object(monitor, "OUTPUT_ROOT", root),
                patch.object(monitor, "cleanup_abandoned_jobs", return_value=0),
                patch.object(monitor, "retry_requests", return_value={}),
                patch.object(monitor, "discover_pairs", return_value=[(primary, companion)]),
                patch.object(monitor, "output_paths", return_value=(audio, receipt, root / "report.json", source)),
                patch.object(monitor, "preparation_confidence", return_value=0.9),
                patch.object(monitor, "prepare_pair", side_effect=fail_attempt) as worker,
                patch.object(monitor.time, "time", return_value=10_000) as clock,
            ):
                monitor.run_cycle()
                worker.assert_not_called()
                os.environ["HEARALONG_AUTO_RETRY_PREPARATION"] = "1"
                monitor.run_cycle()
                self.assertTrue(recorded()["actionPending"])
                worker.assert_not_called()
                clock.return_value += RETRY_DELAYS[0]
                self.assertEqual(monitor.run_cycle()["automaticRetries"], 1)
                self.assertEqual(recorded()["attempts"], 1)
                self.assertEqual(monitor.run_cycle()["automaticRetries"], 0)
                clock.return_value += RETRY_DELAYS[1]
                self.assertEqual(monitor.run_cycle()["automaticRetries"], 1)
                self.assertFalse(recorded()["actionPending"])
                self.assertEqual(recorded()["attempts"], 2)
                with patch.object(monitor, "discover_pairs", return_value=[]):
                    monitor.run_cycle()
                    self.assertFalse(recorded()["reviewRequired"])
                    self.assertEqual(recorded()["autoRetry"]["attempts"], 2)
                clock.return_value += 86_400
                monitor.run_cycle()
                self.assertTrue(recorded()["reviewRequired"])
                self.assertEqual(recorded()["attempts"], 2)
                self.assertFalse(recorded()["actionPending"])
                self.assertEqual(worker.call_count, 2)
                self.assertEqual(json.loads(receipt.read_bytes()), published)
                self.assertTrue(audio.is_file())

    def test_unverified_edition_and_other_file_generation_are_not_eligible(self):
        from preparation_retry import retry_state

        generation = [["file-a"], ["file-b"]]
        review = {"state": "review-required", "localRetryEligible": False, "pairGeneration": generation}
        self.assertIsNone(retry_state(None, review, generation, 10))
        self.assertIsNone(retry_state(None, {**review, "localRetryEligible": True}, [["new"], ["file-b"]], 10))

    def test_exhausted_budget_survives_empty_mount_and_restart_until_inputs_change(self):
        from preparation_retry import retry_state

        generation = [["primary"], ["companion"]]
        exhausted = {"generation": generation, "attempts": 2, "notBefore": 10}
        records = {"film": {"state": "review-required", "autoRetry": exhausted, "reviewRequired": True}}
        review = {"state": "review-required", "localRetryEligible": True, "pairGeneration": generation}
        with TemporaryDirectory() as folder, patch.object(monitor, "STATE_PATH", Path(folder, "state.json")):
            monitor.expire_missing_records(records, set())
            monitor.checkpoint_state({"records": records})
            restored = monitor.load_state()["records"]["film"]
        self.assertFalse(restored["reviewRequired"])
        self.assertEqual(retry_state(restored, review, generation, 20), exhausted)
        replacement = [["primary"], ["new companion"]]
        next_review = {**review, "pairGeneration": replacement}
        fresh = retry_state(restored, next_review, replacement, 20)
        self.assertEqual(fresh["attempts"], 0)
        self.assertEqual(fresh["notBefore"], 20 + RETRY_DELAYS[0])
