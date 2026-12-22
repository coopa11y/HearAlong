import json
import os
import shutil
import subprocess
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import prepare
from preparation_errors import PreparationError
from preparation_track import Track, canonical_language, requested_track, select_track


def stream(index, language, title="", **disposition):
    return {
        "index": index,
        "codec_type": "audio",
        "tags": {"language": language, "title": title},
        "disposition": disposition,
    }


class PreparationTrackTest(unittest.TestCase):
    def test_shared_language_contract(self):
        cases = json.loads(Path(__file__).with_name("language_contract_cases.json").read_text(encoding="utf8"))
        for tag, expected in cases:
            with self.subTest(tag=tag):
                self.assertEqual(canonical_language(tag), expected)

    def test_default_refuses_regular_and_another_languages_description(self):
        with self.assertRaisesRegex(PreparationError, "explicitly marked English"):
            select_track({"streams": [stream(0, "eng"), stream(1, "spa", visual_impaired=1)]}, Track())

    def test_matches_language_and_kind_on_the_same_stream(self):
        data = {
            "streams": [
                stream(0, "eng", visual_impaired=1),
                stream(1, "spa", "Spanish commentary"),
                stream(2, "es-MX"),
                stream(3, "spa", "Audiodescripción"),
            ]
        }
        self.assertEqual(select_track(data, Track("spa", "standard"))["index"], 2)
        self.assertEqual(select_track(data, Track("spa", "description"))["index"], 3)

    def test_accepts_standard_language_aliases_outside_the_common_examples(self):
        self.assertEqual(select_track({"streams": [stream(4, "cy-GB")]}, Track("cym", "standard"))["index"], 4)
        self.assertEqual(
            select_track({"streams": [stream(5, "ice", visual_impaired=1)]}, Track("isl", "description"))["index"], 5
        )

    def test_policy_document_uses_default_when_absent_and_rejects_old_or_incomplete_policies(self):
        with tempfile.TemporaryDirectory() as directory:
            filename = Path(directory, "policy.json")
            with patch.dict(os.environ, {"HEARALONG_WORKER_POLICY_FILE": str(filename)}):
                self.assertEqual(requested_track(), Track())
                filename.write_text(json.dumps({"version": 1, "preparation": {}}))
                with self.assertRaises(PreparationError):
                    requested_track()
                filename.write_text(
                    json.dumps(
                        {
                            "version": 2,
                            "preparation": {
                                "minimumConfidence": 0.9,
                                "track": {"language": "spa", "kind": "standard"},
                            },
                        }
                    )
                )
                self.assertEqual(requested_track(), Track("spa", "standard"))
                filename.write_text(json.dumps({"version": 2, "preparation": {}}))
                with self.assertRaises(PreparationError):
                    requested_track()

    @unittest.skipUnless(shutil.which("ffmpeg") and shutil.which("ffprobe"), "FFmpeg/FFprobe unavailable")
    def test_regular_track_renders_directly_and_checks_the_description_flag(self):
        selection = Track("spa", "standard")
        with tempfile.TemporaryDirectory() as directory:
            output = Path(directory, "finished.mka")

            def run(command, *, check):
                self.assertEqual(command[0], "hearalong-companion")
                self.assertIn("--standard-track", command)
                self.assertEqual(command[4], str(output))
                return subprocess.run(
                    [
                        "ffmpeg",
                        "-v",
                        "error",
                        "-f",
                        "lavfi",
                        "-i",
                        "sine=frequency=440:duration=2",
                        "-c:a",
                        "flac",
                        "-metadata:s:a:0",
                        "language=" + command[command.index("--language") + 1],
                        "-metadata:s:a:0",
                        "title=" + command[command.index("--ad-title") + 1],
                        "-disposition:a:0",
                        disposition,
                        command[4],
                    ],
                    check=check,
                )

            disposition = "0"
            prepare.render_audio(run, output, {"index": 0}, output, 2, output, False, selection=selection)
            checked = prepare.probe(output)["streams"][0]
            self.assertEqual(checked["tags"]["language"], "spa")
            self.assertEqual(checked["tags"]["title"], selection.title)
            self.assertEqual(checked["disposition"]["visual_impaired"], 0)
            self.assertEqual(checked["codec_name"], "flac")
            output.unlink()
            disposition = "visual_impaired"
            with self.assertRaisesRegex(prepare.PreparationDeferred, "No matching Spanish"):
                prepare.render_audio(run, output, {"index": 0}, output, 2, output, False, selection=selection)
