"""Defensive preparation and Arr transport checks; no live endpoints or media."""

import json
import tempfile
import unittest
from io import BytesIO
from pathlib import Path
from subprocess import CalledProcessError
from unittest.mock import Mock, patch

import arr_client
import prepare
from test_ready_index import ready_publication


class PreparationSecurityTests(unittest.TestCase):
    def test_review_cannot_be_promoted_after_its_render_or_sources_change(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            video, companion, audio, report, receipt = (
                root / name
                for name in ("video.mkv", "companion.mka", "audio.mka", "report.json", "video.hearalong.json")
            )
            for file in (video, companion, audio):
                file.write_bytes(b"fixture")
            report.write_text(
                json.dumps(
                    {
                        "mode": "offset",
                        "confidence": 0.99,
                        "identity_check": {"status": "pass"},
                        "segments": [{"dst_start": 0, "src_start": 0, "stretch": 1}],
                    }
                ),
                encoding="utf-8",
            )
            source = "/library/video.mkv"
            old = {**ready_publication(video, companion, audio, source), "state": "review-required", "reason": "review"}
            receipt.write_text(json.dumps(old), encoding="utf-8")
            verify = Mock()
            args = (old, (audio, report, receipt, source), (video, companion), prepare.Track(), 0.9, (90, 90), verify)
            for file in (video, companion, audio):
                file.write_bytes(b"replacement")
                self.assertFalse(prepare.promote_verified_review(*args))
                self.assertEqual(json.loads(receipt.read_text()), old)
                file.write_bytes(b"fixture")
            verify.assert_not_called()
            with patch.object(prepare, "ending_rule", return_value="strict"):
                self.assertFalse(prepare.promote_verified_review(*args))
            with patch.object(prepare, "ending_rule", return_value=None):
                self.assertTrue(prepare.promote_verified_review(*args))
            verify.assert_called_once_with()
            promoted = json.loads(receipt.read_text())
            self.assertEqual(promoted["state"], "ready")
            proof = prepare.pair_generation(video.stat(), companion.stat())
            self.assertEqual(prepare.matching_ready_audio(receipt, promoted, source, proof, video.stat(), 0.9), audio)
            self.assertEqual(promoted["sourceMtimeNs"], str(video.stat().st_mtime_ns))
            self.assertEqual(promoted["confidence"], 0.99)
            self.assertEqual(old["state"], "review-required")

    def test_promotes_only_the_matching_published_generation(self):
        with tempfile.TemporaryDirectory() as temp, patch.object(prepare, "ending_rule", return_value=None):
            root = Path(temp)
            video, companion, audio, report, receipt = (
                root / name
                for name in (
                    "film.mkv",
                    "other.mkv",
                    "film.companion.mka",
                    "film.alignment-report.json",
                    "film.hearalong.json",
                )
            )
            for file in (video, companion, audio):
                file.write_bytes(b"fixture")
            report.write_text(json.dumps({"confidence": 0.99, "identity_check": {"status": "pass"}}))
            source = "/films/film.mkv"
            payload = {**ready_publication(video, companion, audio, source), "state": "review-required"}
            with patch("aligned_artifacts.output_capacity"):
                prepare.publish_generation(
                    (audio, report, receipt), (audio, report), payload, None, lambda: None, output_root=root
                )
            current = json.loads(receipt.read_bytes())
            args = ((audio, report, receipt, source), (video, companion), prepare.Track(), 0.9, (90, 90), lambda: None)
            for wrong in ({"reportFile": report.name}, {"audioFile": "../" + current["audioFile"]}):
                self.assertFalse(prepare.promote_verified_review({**current, **wrong}, *args))
            self.assertTrue(prepare.promote_verified_review(current, *args))
            published = json.loads(receipt.read_bytes())
            self.assertEqual(published["state"], "ready")
            self.assertEqual(published["audioFile"], current["audioFile"])
            self.assertEqual(published["reportFile"], current["reportFile"])

    def test_failed_copy_verification_keeps_the_published_receipt_and_track(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            audio, report, receipt = root / "film.mka", root / "report.json", root / "film.hearalong.json"
            audio.write_bytes(b"previous")
            receipt.write_text("previous receipt")
            report.write_text("{}")
            with (
                patch("aligned_artifacts.output_capacity"),
                self.assertRaisesRegex(prepare.PreparationDeferred, "failed verification"),
            ):
                prepare.publish_generation(
                    (audio, report, receipt),
                    (audio, report),
                    {"audioSha256": "0" * 64},
                    None,
                    lambda: None,
                    output_root=root,
                )
            self.assertEqual(receipt.read_text(), "previous receipt")
            self.assertEqual(audio.read_bytes(), b"previous")
            self.assertEqual(set(root.iterdir()), {audio, report, receipt})

    def test_publish_keeps_the_retry_receipt_until_generation_commits(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            audio, report, receipt, staged_audio, staged_report = (
                root / name
                for name in ("audio.mka", "report.json", "video.hearalong.json", "staged.mka", "staged.json")
            )
            attempt = prepare.attempt_path(receipt)
            attempt.write_text("previous attempt", encoding="utf-8")

            def interrupted(*_args, **_kwargs):
                self.assertTrue(attempt.exists())
                raise OSError("interrupted")

            args = ((audio, report, receipt), (staged_audio, staged_report), {}, None, Mock())
            with (
                patch.object(prepare, "publish_generation", side_effect=interrupted),
                self.assertRaisesRegex(OSError, "interrupted"),
            ):
                prepare.publish_verified_pair(*args)
            self.assertEqual(attempt.read_text(), "previous attempt")
            with patch.object(prepare, "publish_generation") as publish:
                prepare.publish_verified_pair(*args)
                publish.assert_called_once()
            self.assertFalse(attempt.exists())

    def test_ready_skip_requires_both_current_input_generations(self):
        for changed in (None, "primary", "companion", "legacy", "damaged", "low-confidence"):
            with self.subTest(changed=changed), tempfile.TemporaryDirectory() as temp:
                root = Path(temp)
                video, companion, audio, receipt, report = [
                    root / name for name in ("primary.mkv", "companion.mkv", "audio.mka", "ready.json", "report.json")
                ]
                for file in (video, companion, audio):
                    file.write_bytes(b"fixture")
                source = "/library/primary.mkv"
                entry = ready_publication(video, companion, audio, source)
                if changed == "legacy":
                    del entry["pairGeneration"]
                if changed == "damaged":
                    audio.write_bytes(b"corrupt")
                if changed == "low-confidence":
                    entry["confidence"] = 0.6
                receipt.write_text(json.dumps(entry), encoding="utf8")
                if changed in ("primary", "companion"):
                    (video if changed == "primary" else companion).write_bytes(b"replacement generation")
                with (
                    patch.object(prepare, "resolve_input", side_effect=lambda name, roots: name),
                    patch.object(prepare, "output_paths", return_value=(audio, receipt, report, source)),
                    patch.object(prepare, "WORK_ROOT", root),
                    patch.object(prepare, "media_duration", side_effect=prepare.PreparationError("revalidated")),
                ):
                    if changed is None:
                        self.assertEqual(
                            prepare.prepare_locked_pair(video, companion, 0.9, False, Mock()), "skipped-ready"
                        )
                    else:
                        with self.assertRaisesRegex(prepare.PreparationError, "revalidated"):
                            prepare.prepare_locked_pair(video, companion, 0.9, False, Mock())

    def test_unreadable_companion_probe_publishes_review_without_replacing_ready_audio(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            video, companion, previous, receipt, report = (
                root / name
                for name in ("main.mkv", "invalid.mkv", "previous.mka", "main.hearalong.json", "main.report.json")
            )
            for file in (video, companion, previous):
                file.write_bytes(b"fixture")
            source = "/library/main.mkv"
            old = {
                "state": "ready",
                "sourcePath": source,
                "audioFile": previous.name,
                "sourceSha256": prepare.hash_file(video),
            }
            receipt.write_text(json.dumps(old), encoding="utf8")
            with (
                patch.object(prepare, "resolve_input", side_effect=lambda name, roots: name),
                patch.object(prepare, "output_paths", return_value=(root / "main.mka", receipt, report, source)),
                patch.object(prepare, "WORK_ROOT", root),
                patch.object(prepare, "media_duration", return_value=90),
                patch.object(prepare, "probe", side_effect=CalledProcessError(1, ["ffprobe"])),
                self.assertRaisesRegex(prepare.PreparationError, "companion media timeline"),
            ):
                prepare.prepare_locked_pair(video, companion, 0.9, True, Mock())
            review = json.loads(prepare.attempt_path(receipt).read_text())
            self.assertEqual(review["state"], "review-required")
            self.assertFalse(review["repairAllowed"])
            self.assertEqual(json.loads(receipt.read_text()), old)
            self.assertEqual(previous.read_bytes(), b"fixture")

    def test_companion_change_during_render_keeps_the_previous_receipt(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            video, companion, previous, receipt, report = [
                root / name
                for name in ("video.mkv", "companion.mka", "audio.previous.mka", "video.hearalong.json", "report.json")
            ]
            for file in (video, companion, previous):
                file.write_bytes(b"fixture")
            source = "/library/video.mkv"
            old = {
                "state": "ready",
                "sourcePath": source,
                "audioFile": previous.name,
                "sourceSha256": prepare.hash_file(video),
            }
            receipt.write_text(json.dumps(old), encoding="utf8")

            def analyze(_run, _command, _report, _published, result, *args):
                result[0] = {"mode": "offset"}

            def render(_run, _source, _stream, _report, _duration, output, *args):
                output.write_bytes(b"rendered audio")
                companion.write_bytes(b"replacement companion bytes")

            with (
                patch.object(prepare, "resolve_input", side_effect=lambda name, roots: name),
                patch.object(prepare, "output_paths", return_value=(root / "audio.mka", receipt, report, source)),
                patch.object(prepare, "WORK_ROOT", root),
                patch.object(prepare, "media_duration", return_value=90),
                patch.object(prepare, "ending_rule", return_value=None),
                patch.object(prepare, "probe", return_value={"format": {"duration": "90"}}) as companion_probe,
                patch.object(prepare, "require_english_ad", return_value={"index": 0}),
                patch.object(prepare, "analyze_alignment", side_effect=analyze),
                patch.object(prepare, "validate_alignment_report", return_value=0.99),
                patch.object(prepare, "render_audio", side_effect=render),
                self.assertRaisesRegex(prepare.PreparationError, "source changed"),
            ):
                prepare.prepare_locked_pair(video, companion, 0.9, True, Mock(), manual_warp=True)
            companion_probe.assert_called_once_with(companion)
            self.assertEqual(json.loads(receipt.read_text()), old)
            self.assertFalse(json.loads(prepare.attempt_path(receipt).read_text())["repairAllowed"])
            self.assertEqual(previous.read_bytes(), b"fixture")

    def test_all_credentialed_redirects_are_rejected(self):
        for destination in ("https://arr.test/elsewhere", "http://other.test/elsewhere"):
            with self.subTest(destination=destination), BytesIO(b"redirect") as response:

                def redirect(request, *, timeout, location=destination):
                    return arr_client.NoArrRedirects().redirect_request(request, response, 302, "Found", {}, location)

                with (
                    patch.dict(arr_client.ARRS, {"primary_radarr": ("https://arr.test", "unused")}),
                    patch.object(arr_client.ARR_OPENER, "open", side_effect=redirect) as network,
                    self.assertRaises(arr_client.ArrApiError) as caught,
                ):
                    arr_client.api("primary_radarr", "movie", credential="synthetic")
                self.assertEqual(caught.exception.status, 302)
                network.assert_called_once()
                self.assertTrue(response.closed)
