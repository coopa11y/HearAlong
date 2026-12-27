"""Replay the last 1.1 checkpoint before an interrupted preparation attempt."""

import json
import unittest
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch

import monitor
from preparation_plan import due_retry
from preparation_retry import retry_fields
from preparation_track import Track, read_preparation_policy

FIXTURE = Path(__file__).resolve().parents[2] / "test/fixtures/upgrade-1.1.json"


class WorkerUpgradeTest(unittest.TestCase):
    def test_interrupted_last_reservation_does_not_replay_after_upgrade(self):
        archived = json.loads(FIXTURE.read_text(encoding="utf-8"))
        with TemporaryDirectory() as folder:
            checkpoint = Path(folder) / "remediation.json"
            checkpoint.write_text(json.dumps(archived["workerState"]), encoding="utf-8")
            policy = Path(folder) / "policy.json"
            policy.write_text(json.dumps(archived["workerPolicy"]), encoding="utf-8")
            self.assertEqual(read_preparation_policy(policy), (0.96, Track("spa", "standard")))
            source = "/fixture/Interrupted.mkv"
            reservation = archived["workerState"]["records"][source]["autoRetry"]
            proof = reservation["generation"]
            failure = {"state": "review-required", "localRetryEligible": True, "pairGeneration": proof}
            with patch.object(monitor, "STATE_PATH", checkpoint):
                for now in (1800000000, 1900000000):
                    state = monitor.load_state()
                    record = state["records"][source]
                    # The reserved attempt was written before work began. The
                    # old display count can lag the durable budget after a crash.
                    self.assertEqual(record["autoRetry"], reservation)
                    self.assertIsNone(due_retry(record, failure, proof, now))
                    record.update(retry_fields(record, failure, True, now))
                    self.assertEqual(record["attempts"], 2)
                    self.assertFalse(record["actionPending"])
                    monitor.checkpoint_state(state)
                self.assertEqual(monitor.load_state()["records"][source]["autoRetry"], reservation)
