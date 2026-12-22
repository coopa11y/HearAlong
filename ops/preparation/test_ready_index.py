import hashlib
import json
import shutil
import sqlite3
import unittest
from contextlib import closing
from datetime import UTC, datetime, timedelta
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch

import monitor
from aligned_artifacts import audio_digest
from prepare import MediaMapping
from ready_index import REVISIONS, read_bounded_receipt, recover_ready_sources


def ready_publication(primary, companion, audio, source):
    info = primary.stat()
    return {
        "version": 1,
        "state": "ready",
        "sourcePath": source,
        "audioFile": audio.name,
        "streamTitle": "Fixture audio",
        "adsyncRevision": REVISIONS["current"],
        "confidence": 0.98,
        "sourceSize": str(info.st_size),
        "sourceMtimeNs": str(info.st_mtime_ns),
        "generatedAt": datetime.now(UTC).isoformat(),
        "pairGeneration": monitor.pair_generation(info, companion.stat()),
        "audioSha256": hashlib.sha256(audio.read_bytes()).hexdigest(),
        "sourceSha256": hashlib.sha256(primary.read_bytes()).hexdigest(),
        "adSourceSha256": hashlib.sha256(companion.read_bytes()).hexdigest(),
    }


class ReadyReceiptRecovery(unittest.TestCase):
    def setUp(self):
        self.temp = TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.primary = self.root / "primary"
        self.primary.mkdir()
        self.old_output = self.root / "old-output"
        self.old_output.joinpath("Movies").mkdir(parents=True)
        self.mappings = (
            MediaMapping(
                self.root / "overlay",
                self.primary,
                Path("/library"),
                Path("/companions"),
                self.root / "retired",
                "Movies",
                "movie",
            ),
        )

    def publish(self, name, **changes):
        media = self.primary / f"{name}.mkv"
        media.write_bytes(b"test-media")
        audio = self.old_output / "Movies" / f"{name}.mka"
        audio.write_bytes(b"test-audio")
        info = media.stat()
        row = {
            "sourcePath": f"/library/{name}.mkv",
            "sourceSize": str(info.st_size),
            "sourceMtimeNs": str(info.st_mtime_ns),
            "state": "ready",
            "version": 1,
            "audioFile": audio.name,
            "confidence": 0.98,
            "streamTitle": "Fixture description",
            "adsyncRevision": REVISIONS["current"],
            "generatedAt": datetime.now(UTC).isoformat(),
            **dict.fromkeys(("sourceSha256", "adSourceSha256"), "a" * 64),
            "audioSha256": hashlib.sha256(b"test-audio").hexdigest(),
            **changes,
        }
        self.old_output.joinpath("Movies", f"{name}.hearalong.json").write_text(json.dumps(row), encoding="utf-8")
        return media, audio

    def test_receipt_reads_reject_oversized_deep_and_non_object_data(self):
        receipt = self.root / "fixture.hearalong.json"
        for payload in (b" " * 65_537, b"[" * 5000 + b"]" * 5000, b"[]"):
            receipt.write_bytes(payload)
            self.assertIsNone(read_bounded_receipt(receipt))
            self.assertIsNone(monitor.receipt_state(receipt))
        receipt.write_bytes(b'{"state":"review-required"}')
        self.assertEqual(read_bounded_receipt(receipt), {"state": "review-required"})

    def test_damaged_ready_track_reports_review_until_a_retry_actually_repairs_it(self):
        primary, audio = self.publish("movie")
        companion = self.root / "companion.mkv"
        companion.write_bytes(b"source")
        source = "/library/movie.mkv"
        receipt = audio.with_suffix(".hearalong.json")
        receipt.write_text(json.dumps(ready_publication(primary, companion, audio, source)))
        control = self.root / "control"
        control.mkdir()
        issue = monitor.issue_id(source)
        request = control / f"retry-{issue}.json"

        def queue(revision):
            request.write_text(json.dumps({"action": "retry", "issueId": issue, "revision": revision}))

        def repair(*_args, force):
            self.assertTrue(force)
            audio.write_bytes(b"test-audio")
            return "prepared"

        def scan():
            result = monitor.monitor_cycle(False, False, True)
            return result, monitor.load_state()

        with (
            patch.object(monitor, "OUTPUT_ROOT", self.old_output),
            patch.object(monitor, "MAPPINGS", self.mappings),
            patch.object(monitor, "STATE_PATH", self.root / "state.json"),
            patch.object(monitor, "CONTROL_PATH", control),
            patch.object(monitor, "discover_pairs", return_value=[(primary, companion)]) as discover,
            patch.object(monitor, "output_paths", return_value=(audio, receipt, None, source)),
            patch.object(monitor, "cleanup_abandoned_jobs", return_value=0),
            patch.object(monitor, "preparation_confidence", return_value=0.9),
            patch.object(monitor, "plugin_enabled", return_value=True),
            patch.object(monitor, "prepare_pair", return_value="prepared") as worker,
        ):
            self.assertEqual(scan()[0]["ready"], 1)
            audio.write_bytes(b"truncated")
            result, state = scan()
            self.assertEqual((result["ready"], result["review"]), (0, 1))
            self.assertEqual(state["records"][source]["issueCode"], "invalid-audio")
            self.assertNotIn(source, state["readySignatures"])
            discover.return_value = []
            self.assertEqual(scan()[1]["records"][source]["issueCode"], "missing-input")
            discover.return_value = [(primary, companion)]
            self.assertEqual(scan()[1]["records"][source]["issueCode"], "invalid-audio")
            worker.assert_not_called()
            first = "99e5bd9f-8300-4ea6-9d4b-b0b1748ab10c"
            queue(first)
            result, state = scan()
            self.assertEqual(state["retryOutcomes"][first], "needs-review")
            self.assertEqual(result["ready"], 0)
            self.assertFalse(request.exists())
            worker.side_effect = repair
            last = "99e5bd9f-8300-4ea6-9d4b-b0b1748ab10d"
            queue(last)
            result, state = scan()
            self.assertEqual(state["retryOutcomes"][last], "verified")
            self.assertEqual(result["ready"], 1)
            self.assertNotIn(source, state["records"])
            self.assertFalse(request.exists())

    def test_only_settled_unchanged_generations_reuse_a_checksum(self):
        _, audio = self.publish("cache")
        now = max(audio.stat().st_ctime_ns, audio.stat().st_mtime_ns)
        with (
            patch("aligned_artifacts.time.time_ns", return_value=now) as clock,
            patch("aligned_artifacts.hashlib.file_digest", wraps=hashlib.file_digest) as digest,
        ):
            expected = audio_digest(audio)
            self.assertEqual(audio_digest(audio), expected)
            self.assertEqual(digest.call_count, 2)
            clock.return_value += 5_000_000_000
            self.assertEqual(audio_digest(audio), expected)
            self.assertEqual(audio_digest(audio), expected)
            self.assertEqual(digest.call_count, 3)
            audio.write_bytes(b"changed")
            self.assertNotEqual(audio_digest(audio), expected)
            self.assertEqual(digest.call_count, 4)

    def test_copied_receipts_rebuild_fresh_state_without_companions_or_a_pair_index(self):
        self.publish("retired-companion")
        self.publish("recent")
        self.publish("missing-audio")[1].unlink()
        self.publish("missing-primary")[0].unlink()
        self.publish("source-was-replaced")[0].write_bytes(b"replacement")
        self.publish("wrong-slot", sourcePath="/library/recent.mkv")
        self.publish("below-confidence", confidence=0.5)
        self.publish("unsupported", adsyncRevision="1" * 40)
        self.publish("damaged")[1].write_bytes(b"corrupted!")
        self.publish("review", state="review-required")
        self.publish("escaping-audio", audioFile="../private.mka")
        new_output = self.root / "new-output"
        shutil.copytree(self.old_output, new_output)
        state_file = self.root / "fresh-state.json"
        with (
            patch.object(monitor, "OUTPUT_ROOT", new_output),
            patch.object(monitor, "MAPPINGS", self.mappings),
            patch.object(monitor, "STATE_PATH", state_file),
            patch.object(monitor, "discover_pairs", return_value=[]),
            patch.object(monitor, "cleanup_abandoned_jobs", return_value=0),
            patch.object(monitor, "retry_requests", return_value={}),
            patch.object(monitor, "preparation_confidence", return_value=0.9),
            patch.object(monitor, "prepare_pair") as prepare,
        ):
            self.assertEqual(monitor.monitor_cycle(False, False, True)["ready"], 2)
            state = monitor.load_state()
            self.assertEqual(state["readyCount"], 2)
            self.assertEqual(state["readySignatures"], {})
            self.assertEqual(state["retryOutcomes"], {})
            index = self.root / "ending-titles.sqlite"
            with closing(sqlite3.connect(index.as_uri() + "?mode=ro", uri=True)) as db:
                self.assertEqual(
                    db.execute("SELECT source FROM titles ORDER BY source").fetchall(),
                    [("/library/recent.mkv",), ("/library/retired-companion.mkv",)],
                )
            prepare.assert_not_called()
            self.assertEqual(monitor.monitor_cycle(False, False, True)["ready"], 2)
            (new_output / "Movies" / "recent.mka").unlink()
            self.assertEqual(monitor.monitor_cycle(False, False, True)["ready"], 1)
            with closing(sqlite3.connect(index.as_uri() + "?mode=ro", uri=True)) as db:
                self.assertEqual(
                    db.execute("SELECT source FROM titles").fetchall(), [("/library/retired-companion.mkv",)]
                )

    def test_recovery_does_not_follow_linked_receipts_or_assets(self):
        _, audio = self.publish("linked-audio")
        moved = self.root / "elsewhere.mka"
        audio.rename(moved)
        try:
            audio.symlink_to(moved)
            receipt = self.old_output / "Movies" / "symlink.hearalong.json"
            receipt.symlink_to(self.old_output / "Movies" / "linked-audio.hearalong.json")
        except OSError:
            self.skipTest("Creating symlinks is not available.")
        self.assertEqual(recover_ready_sources(self.old_output, self.mappings, 0.9), set())

    def test_parity_with_playback_receipt_fixtures(self):
        fixtures = Path(__file__).resolve().parents[2] / "test/fixtures/prepared-receipt-cases.json"
        parity = json.loads(fixtures.read_text(encoding="utf-8"))
        revisions = {"current": REVISIONS["current"], "legacy": REVISIONS["legacy"][0], "unsupported": "1" * 40}
        for case in parity["cases"]:
            name = case["name"]
            media, audio = self.publish(name)
            media.write_text(parity["primaryBytes"], encoding="utf-8")
            audio.write_text(parity["corruptAudioBytes"] if case["damaged"] else parity["audioBytes"], encoding="utf-8")
            receipt = self.old_output / "Movies" / f"{name}.hearalong.json"
            row = json.loads(receipt.read_text(encoding="utf-8"))
            row.update(
                adsyncRevision=revisions[case["revision"]],
                generatedAt=(datetime.now(UTC) + timedelta(seconds=10)).isoformat(),
                audioSha256=hashlib.sha256(parity["audioBytes"].encode("utf-8")).hexdigest(),
            )
            if case["statFields"]:
                info = media.stat()
                row.update(sourceSize=str(info.st_size), sourceMtimeNs=str(info.st_mtime_ns))
            else:
                del row["sourceSize"], row["sourceMtimeNs"]
            receipt.write_text(json.dumps(row), encoding="utf-8")
        expected = {f"/library/{case['name']}.mkv" for case in parity["cases"] if case["ready"]}
        self.assertEqual(recover_ready_sources(self.old_output, self.mappings, 0.9), expected)

    def test_accepts_legacy_receipts_only_when_the_primary_predates_preparation(self):
        self.publish("legacy-ready", adsyncRevision=REVISIONS["legacy"][0])
        self.publish("legacy-stale")
        for name, delta in (("legacy-ready", 10), ("legacy-stale", -10)):
            receipt = self.old_output / "Movies" / f"{name}.hearalong.json"
            row = json.loads(receipt.read_text(encoding="utf-8"))
            del row["sourceSize"], row["sourceMtimeNs"]
            row["generatedAt"] = (datetime.now(UTC) + timedelta(seconds=delta)).isoformat()
            receipt.write_text(json.dumps(row), encoding="utf-8")
        self.assertEqual(recover_ready_sources(self.old_output, self.mappings, 0.9), {"/library/legacy-ready.mkv"})
