"""Disposable worker publications, without a codec, live media, or provider."""

import json
import os
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest import TestCase, skipUnless
from unittest.mock import Mock, patch

import monitor
import output_budget
import prepare
from aligned_artifacts import atomic_copy, atomic_json, output_capacity
from output_budget import StorageHold, writer_batch
from ready_index import recover_ready_sources
from test_ready_index import ready_publication


class OutputBudgetTests(TestCase):
    def setUp(self):
        root = Path(self.enterContext(TemporaryDirectory())).resolve()
        self.output = root / "output"
        self.output.mkdir()
        self.inputs = root / "input"
        self.inputs.mkdir()
        self.enterContext(
            patch.dict(
                os.environ,
                {
                    "HEARALONG_ALIGNED_AUDIO_MAX_BYTES": "100000",
                    "HEARALONG_PREPARATION_MIN_FREE_BYTES": "0",
                    "HEARALONG_PREPARE_ONLY": "1",
                    "HEARALONG_CONTROLLER_ONLY": "0",
                    "HEARALONG_WORKER_POLICY_FILE": str(root / "policy.json"),
                },
            )
        )

    def test_one_tally_includes_actual_writes_replacement_and_interruption(self):
        source = self.inputs / "source"
        source.write_bytes(b"fixture")
        other = self.output / "unrelated.json"
        other.write_bytes(b"user")
        with patch.object(output_budget, "measure", wraps=output_budget.measure) as measure:
            with writer_batch(self.output) as budget:
                for index in range(25):
                    audio = self.output / f"{index}.mka"
                    output_capacity(audio, other, None, output_root=self.output)
                    atomic_copy(source, audio)
                    atomic_json(self.output / "status.json", {"title": index})
                with (
                    patch("aligned_artifacts.shutil.copyfileobj", side_effect=OSError("interrupted")),
                    self.assertRaises(OSError),
                ):
                    atomic_copy(source, self.output / "failed.mka")
                self.assertEqual(budget.used, sum(path.stat().st_size for path in self.output.iterdir()))
            measure.assert_called_once_with(self.output)
        self.assertEqual(other.read_bytes(), b"user")

    @skipUnless(os.name == "posix", "Worker output-directory advisory locking")
    def test_writer_locks_the_volume_not_just_its_work_directory(self):
        import fcntl

        descriptor = os.open(self.output, os.O_RDONLY | os.O_DIRECTORY)
        self.addCleanup(os.close, descriptor)
        with writer_batch(self.output), self.assertRaises(BlockingIOError):
            fcntl.flock(descriptor, fcntl.LOCK_EX | fcntl.LOCK_NB)
        fcntl.flock(descriptor, fcntl.LOCK_EX | fcntl.LOCK_NB)

    def test_full_volume_does_not_probe_hash_render_or_replace_ready_audio(self):
        primary, companion = self.inputs / "primary.mkv", self.inputs / "other.mkv"
        audio, report, receipt = (self.output / name for name in ("ready.mka", "data.json", "receipt.json"))
        for file in (primary, companion, audio):
            file.write_bytes(b"fixture")
        source = "/library/primary.mkv"
        row = ready_publication(primary, companion, audio, source)
        atomic_json(receipt, row)
        for key, value, code in (
            ("HEARALONG_ALIGNED_AUDIO_MAX_BYTES", "1", "byte-limit"),
            ("HEARALONG_PREPARATION_MIN_FREE_BYTES", str(2**61), "free-space"),
        ):
            with (
                self.subTest(code=code),
                patch.dict(os.environ, {key: value}),
                patch.object(prepare, "OUTPUT_ROOT", self.output),
                patch.object(prepare, "WORK_ROOT", self.inputs),
                patch.object(prepare, "output_paths", return_value=(audio, receipt, report, source)),
                patch.object(prepare, "resolve_input", side_effect=lambda path, _: path),
                patch.object(prepare, "probe_pair") as probe,
                patch.object(prepare, "hash_file") as digest,
                patch.object(prepare, "render_verified_track") as render,
            ):
                for _ in range(2):
                    with self.assertRaises(StorageHold) as held:
                        prepare.prepare_pair(primary, companion, 0.9, force=True)
                    self.assertEqual(held.exception.code, code)
                for operation in (probe, digest, render):
                    operation.assert_not_called()
                self.assertEqual(json.loads(receipt.read_bytes()), row)
                self.assertEqual(audio.read_bytes(), b"fixture")
                self.assertFalse(prepare.attempt_path(receipt).exists())

    def test_final_size_hold_survives_restart_then_resumes(self):
        primary, companion = self.inputs / "film.mkv", self.inputs / "other.mkv"
        primary.touch()
        companion.touch()
        state = self.inputs / "state.json"
        receipt = self.output / "film.hearalong.json"
        with (
            patch.dict(os.environ, {"HEARALONG_ALIGNED_AUDIO_MAX_BYTES": "800"}),
            patch.object(monitor, "OUTPUT_ROOT", self.output),
            patch.object(monitor, "STATE_PATH", state),
            patch.object(monitor, "cleanup_abandoned_jobs", return_value=0),
            patch.object(monitor, "discover_pairs", return_value=[(primary, companion)]),
            patch.object(monitor, "retry_requests", return_value={}),
            patch.object(monitor, "plugin_enabled", return_value=True),
            patch.object(monitor, "preparation_confidence", return_value=0.9),
            patch.object(monitor, "output_paths", return_value=(None, receipt, None, "/library/film.mkv")),
            patch.object(monitor, "prepare_pair", side_effect=[StorageHold("byte-limit", 1000), "prepared"]) as job,
        ):
            for _ in range(2):
                self.assertEqual(monitor.monitor_cycle(False, False, True)["preparationQueued"], 1)
                self.assertEqual(json.loads(state.read_bytes())["storage"]["blocked"], "byte-limit")
            job.assert_called_once()
            os.environ["HEARALONG_ALIGNED_AUDIO_MAX_BYTES"] = "2000"
            self.assertEqual(monitor.monitor_cycle(False, False, True)["prepared"], 1)
            self.assertNotIn("blocked", json.loads(state.read_bytes())["storage"])
            self.assertFalse(json.loads(state.read_bytes())["storageHolds"])

    def test_unpaired_storage_holds_are_reclaimed_only_after_a_complete_sweep(self):
        state = self.inputs / "state.json"
        state.write_text(json.dumps({"storageHolds": {"gone": 10000}, "readyCount": 0}))
        with (
            patch.object(monitor, "OUTPUT_ROOT", self.output),
            patch.object(monitor, "STATE_PATH", state),
            patch.object(monitor, "cleanup_abandoned_jobs", return_value=0),
            patch.object(monitor, "discover_pairs", return_value=[(self.inputs, self.inputs)]) as pairs,
            patch.object(monitor, "retry_requests", return_value={}),
            patch.object(monitor, "plugin_enabled", return_value=False),
            patch.object(monitor, "preparation_confidence", return_value=0.9),
        ):
            monitor.monitor_cycle(False, False, True)
            self.assertEqual(json.loads(state.read_bytes())["storageHolds"], {"gone": 10000})
            pairs.return_value = []
            monitor.monitor_cycle(False, False, True)
            self.assertFalse(json.loads(state.read_bytes())["storageHolds"])

    def test_same_stem_extensions_and_roots_keep_distinct_owners_including_legacy(self):
        mappings = []
        sources = set()
        filenames = set()
        files = []
        for folder in ("movies", "archive"):
            media = self.inputs / folder
            media.mkdir()
            mappings.append(
                prepare.MediaMapping(media, media, Path("/library") / folder, media, media, "Media", "movie")
            )
        with patch.object(prepare, "OUTPUT_ROOT", self.output), patch.object(prepare, "MAPPINGS", tuple(mappings)):
            for mapping in mappings:
                for extension in (".mkv", ".mp4"):
                    primary = mapping.primary_root / ("Film" + extension)
                    primary.write_bytes(b"fixture")
                    audio, receipt, _, source = prepare.output_paths(primary)
                    if not sources:
                        receipt = receipt.with_name("Film.hearalong.json")
                        audio = receipt.with_name("Film.companion.mka")
                    audio.parent.mkdir(exist_ok=True)
                    audio.write_bytes(source.encode())
                    atomic_json(receipt, ready_publication(primary, primary, audio, source))
                    sources.add(source)
                    filenames.add(receipt)
                    files.append((primary, receipt, receipt.read_bytes()))
            self.assertEqual(len(filenames), 4)
            for _ in range(2):
                for primary, receipt, snapshot in files:
                    self.assertEqual(prepare.output_paths(primary)[1], receipt)
                    self.assertEqual(prepare.prepare_locked_pair(primary, primary, 0.9, False, Mock()), "skipped-ready")
                    self.assertEqual(receipt.read_bytes(), snapshot)
                self.assertEqual(recover_ready_sources(self.output, tuple(mappings), 0.9), sources)
