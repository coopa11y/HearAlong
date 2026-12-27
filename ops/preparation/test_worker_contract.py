import hashlib
import json
import unittest
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch

import monitor
import prepare
from preparation_retry import RetryBatch, read_retry_requests
from ready_index import REVISIONS, verified_ready_audio

FIXTURE = Path(__file__).resolve().parents[2] / "test/fixtures/worker-protocol.v1.json"
CONTRACT = json.loads(FIXTURE.read_text(encoding="utf-8"))
SOURCE = CONTRACT["receipt"]["sourcePath"]
ISSUE = monitor.issue_id(SOURCE)


class WorkerContractTest(unittest.TestCase):
    def setUp(self):
        directory = TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.root = Path(directory.name)
        self.state = self.root / "remediation.json"
        self.request = self.root / f"retry-{ISSUE}.json"
        self.job = {**CONTRACT["request"], "issueId": ISSUE}
        self.enterContext(patch.object(monitor, "STATE_PATH", self.state))

    def test_shared_receipt_contract(self):
        receipt = self.root / "sample.hearalong.json"
        audio = self.root / CONTRACT["receipt"]["audioFile"]
        audio.write_bytes(b"companion")
        primary = self.root / "sample.mkv"
        primary.write_bytes(b"primary")
        info = primary.stat()
        row = dict(
            CONTRACT["receipt"],
            sourceSize=str(info.st_size),
            sourceMtimeNs=str(info.st_mtime_ns),
            sourceSha256=hashlib.sha256(primary.read_bytes()).hexdigest(),
            audioSha256=hashlib.sha256(audio.read_bytes()).hexdigest(),
            adSourceSha256="c" * 64,
            adsyncRevision=REVISIONS["current"],
        )
        for case in CONTRACT["receiptCases"]:
            with self.subTest(case=case["name"]):
                actual = verified_ready_audio(receipt, row | case["patch"], SOURCE, info, 0.9)
                self.assertEqual(actual, audio if case["accepted"] else None)
        for version in CONTRACT["unsupportedVersions"]:
            with self.subTest(version=version):
                future = row | {"version": version}
                self.assertIsNone(verified_ready_audio(receipt, future, SOURCE, info, 0.9))
                with self.assertRaisesRegex(prepare.PreparationError, "Unsupported receipt version"):
                    prepare.skip_published_pair(future, receipt, SOURCE, None, info, 0.9, True)

    def test_reject_future_or_malformed_checkpoint_without_overwriting_history(self):
        invalid = [{"schemaVersion": v} for v in CONTRACT["unsupportedVersions"]]
        for fields in invalid + CONTRACT["malformedSections"]:
            with self.subTest(fields=fields):
                row = CONTRACT["status"] | fields
                original = json.dumps(row)
                self.state.write_text(original)
                with self.assertRaises(monitor.MonitorStateError):
                    monitor.load_state()
                with self.assertRaises(monitor.MonitorStateError):
                    monitor.checkpoint_state(row)
                self.assertEqual(self.state.read_text(), original)

    def test_invalid_requests_are_not_acknowledged_or_reinterpreted_as_legacy(self):
        invalid = [{"version": v} for v in CONTRACT["unsupportedVersions"]]
        for fields in invalid + [{"revision": ["bad"]}, {"issueId": [ISSUE]}]:
            with self.subTest(fields=fields):
                self.request.write_text(json.dumps(self.job | fields))
                self.assertEqual(read_retry_requests(self.root), {})
                self.assertTrue(self.request.exists())

    def test_restart_after_checkpoint_before_acknowledgement_does_not_repeat_work(self):
        state = {**CONTRACT["status"], "retryOutcomes": {}}
        self.request.write_text(json.dumps(self.job))
        first = RetryBatch(read_retry_requests(self.root), state["retryOutcomes"])
        claimed = first.claim(ISSUE)
        self.assertEqual(claimed, [(self.request, self.job["revision"])])
        first.finish(claimed, "needs-review")
        monitor.checkpoint_state(state)
        reopened = monitor.load_state()
        self.assertEqual(reopened["retryOutcomes"], CONTRACT["status"]["retryOutcomes"])
        self.assertEqual(reopened["extraField"], "private")
        restart = RetryBatch(read_retry_requests(self.root), reopened["retryOutcomes"])
        self.assertEqual(restart.claim(ISSUE), [])
        restart.acknowledge()
        self.assertFalse(self.request.exists())

    def test_pre_version_status_and_requests_remain_readable(self):
        legacy = dict(CONTRACT["status"])
        del legacy["schemaVersion"]
        self.state.write_text(json.dumps(legacy))
        self.assertEqual(monitor.load_state(), CONTRACT["status"])
        self.request.write_text(json.dumps({"action": "retry", "issueId": ISSUE}))
        self.assertEqual(read_retry_requests(self.root), {ISSUE: [(self.request, None)]})
