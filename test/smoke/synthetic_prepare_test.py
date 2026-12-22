"""End-to-end preparation test using only deterministic generated signals."""

from __future__ import annotations

import hashlib
import json
import os
import shutil
import subprocess
from pathlib import Path

import numpy as np
import soundfile as sf
from prepare import PreparationError, validate_alignment_report
from scipy.signal import correlate


def sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def assert_audio_timing(path: Path, reference: np.ndarray, sample_rate: int, checkpoints: tuple[int, ...]) -> None:
    decoded = subprocess.run(
        [
            "ffmpeg",
            "-v",
            "error",
            "-nostdin",
            "-i",
            str(path),
            "-ac",
            "1",
            "-ar",
            str(sample_rate),
            "-f",
            "f32le",
            "pipe:1",
        ],
        check=True,
        capture_output=True,
    ).stdout
    rendered = np.frombuffer(decoded, dtype="<f4")
    margin = sample_rate
    for second in checkpoints:
        start = second * sample_rate
        expected = reference[start : start + sample_rate]
        window = rendered[start - margin : start + sample_rate + margin]
        scores = correlate(window, expected, mode="valid")
        match = int(np.argmax(scores))
        delay = (match - margin) / sample_rate
        actual = window[match : match + sample_rate]
        similarity = float(scores[match] / (np.linalg.norm(expected) * max(1e-9, np.linalg.norm(actual))))
        assert abs(delay) <= 0.12 and similarity >= 0.3, (second, delay, similarity)


def main() -> int:
    regular = os.environ.get("HEARALONG_SYNTHETIC_REGULAR_AUDIO") == "1"
    language, title, description = (
        ("spa", "Spanish Companion Audio", "0") if regular else ("eng", "English Audio Description", "visual_impaired")
    )
    assert (
        validate_alignment_report(
            {
                "confidence": 0.98,
                "identity_check": {"status": "pass"},
                "fp_residual_p95_ms": 12,
                "fingerprint_unmatched": [],
            },
            0.9,
        )
        == 0.98
    )
    assert (
        validate_alignment_report(
            {
                "confidence": 0.98,
                "identity_check": {"status": "pass"},
                "fp_residual_p95_ms": 12,
                "fingerprint_unmatched": [80, 90],
            },
            0.9,
            video_duration=90,
            companion_duration=90,
        )
        == 0.98
    )
    assert (
        validate_alignment_report(
            {
                "confidence": 0.93,
                "identity_check": {"status": "pass"},
                "fingerprint_unmatched": [90, 120],
            },
            0.9,
            video_duration=90,
            companion_duration=120,
        )
        == 0.93
    )
    try:
        validate_alignment_report(
            {
                "confidence": 0.98,
                "identity_check": {"status": "pass"},
                "fp_residual_p95_ms": 12,
                "fingerprint_unmatched": [100, 180],
            },
            0.9,
        )
    except PreparationError:
        pass
    else:
        raise AssertionError("A substantial unmatched span must require review")

    test_root = Path("/work/synthetic-test")
    output_root = Path("/output/Synthetic")
    shutil.rmtree(test_root, ignore_errors=True)
    shutil.rmtree(output_root, ignore_errors=True)
    normal_dir = test_root / "media/Synthetic Test"
    companion_dir = test_root / "media-ad/Synthetic Test"
    normal_dir.mkdir(parents=True, exist_ok=True)
    companion_dir.mkdir(parents=True, exist_ok=True)
    source_wav = normal_dir / "source.wav"
    video = normal_dir / "Synthetic Test.mkv"
    companion_wav = companion_dir / "Synthetic Test AD.wav"
    companion_source = companion_dir / "Synthetic Test AD.mka"

    sample_rate, duration = 16_000, 90
    rng = np.random.default_rng(20261122)
    time = np.arange(sample_rate * duration) / sample_rate
    signal = (
        rng.normal(0, 0.08, len(time)) * (0.65 + 0.25 * np.sin(0.7 * time))
        + 0.035 * np.sin(2 * np.pi * (120 * time + 2 * time * time))
    ).astype(np.float32)
    sf.write(source_wav, signal, sample_rate, subtype="FLOAT")
    cut_start, cut_length = 45 * sample_rate, round(0.75 * sample_rate)
    sf.write(companion_wav, np.r_[signal[:cut_start], signal[cut_start + cut_length :]], sample_rate, subtype="FLOAT")
    subprocess.run(
        [
            "ffmpeg",
            "-v",
            "error",
            "-nostdin",
            "-i",
            str(companion_wav),
            "-c:a",
            "flac",
            "-metadata:s:a:0",
            f"language={language}",
            "-metadata:s:a:0",
            f"title={title}",
            "-disposition:a:0",
            description,
            str(companion_source),
        ],
        check=True,
    )
    subprocess.run(
        [
            "ffmpeg",
            "-hide_banner",
            "-loglevel",
            "error",
            "-y",
            "-f",
            "lavfi",
            "-i",
            f"color=c=black:s=160x90:r=1:d={duration}",
            "-i",
            str(source_wav),
            "-map",
            "0:v:0",
            "-map",
            "1:a:0",
            "-c:v",
            "mpeg4",
            "-q:v",
            "5",
            "-c:a",
            "aac",
            "-shortest",
            str(video),
        ],
        check=True,
    )
    source_wav.unlink()

    prepare_environment = os.environ.copy()
    policy_path = test_root / "policy.json"
    prepare_environment["HEARALONG_WORKER_POLICY_FILE"] = str(policy_path)
    if regular:
        policy_path.write_text(
            json.dumps(
                {
                    "version": 2,
                    "preparation": {
                        "minimumConfidence": 0.9,
                        "track": {"language": language, "kind": "standard"},
                    },
                }
            ),
            encoding="utf8",
        )
    prepare_environment["HEARALONG_PREPARATION_MAPPINGS"] = json.dumps(
        [
            {
                "overlayPath": str(test_root / "overlay"),
                "normalPath": str(test_root / "media"),
                "canonicalPath": "/media",
                "companionCanonicalPath": "/media-ad",
                "companionPath": str(test_root / "media-ad"),
                "outputGroup": "Synthetic",
                "mediaType": "movie",
            }
        ]
    )
    subprocess.run(
        [
            "python",
            "/opt/hearalong/prepare.py",
            "prepare",
            str(video),
            str(companion_source),
            "--minimum-confidence",
            "0.9",
            "--warp",
        ],
        check=True,
        env=prepare_environment,
    )

    output_dir = output_root / "Synthetic Test"
    source = "/media/Synthetic Test/Synthetic Test.mkv"
    receipt_path = output_dir / f"v2-{hashlib.sha256(source.encode()).hexdigest()}.hearalong.json"
    receipt = json.loads(receipt_path.read_text(encoding="utf-8"))
    audio = output_dir / receipt["audioFile"]
    report = output_dir / receipt["reportFile"]
    assert receipt["state"] == "ready"
    assert (
        receipt["adsyncRevision"]
        == Path("/opt/companion-engine/ENGINE_ORIGIN_COMMIT").read_text(encoding="ascii").strip()
    )
    assert receipt["sourcePath"] == source
    assert receipt["confidence"] >= 0.9
    assert receipt["audioSha256"] == sha256(audio)
    assert receipt["sourceSha256"] == sha256(video)
    assert report.is_file()
    assert video.is_file() and companion_source.is_file()
    assert not list(Path("/work/jobs").rglob("aligned.mkv"))
    probe = json.loads(
        subprocess.run(
            ["ffprobe", "-v", "error", "-show_streams", "-of", "json", str(audio)],
            check=True,
            capture_output=True,
            text=True,
        ).stdout
    )
    audio_streams = [stream for stream in probe["streams"] if stream.get("codec_type") == "audio"]
    assert len(audio_streams) == 1
    assert audio_streams[0]["tags"]["language"] == language
    assert audio_streams[0]["tags"]["title"] == receipt["streamTitle"]
    assert audio_streams[0]["channels"] == 1
    assert audio_streams[0]["disposition"]["visual_impaired"] == int(not regular)
    assert_audio_timing(audio, signal, sample_rate, (20, 70))
    original_receipt = receipt_path.read_bytes()
    failed = subprocess.run(
        [
            "python",
            "/opt/hearalong/prepare.py",
            "prepare",
            str(video),
            str(companion_wav),
            "--force",
        ],
        check=False,
        env=prepare_environment,
    )
    assert failed.returncode != 0, "Untagged audio must not qualify for the configured track"
    assert receipt_path.read_bytes() == original_receipt
    assert receipt["audioSha256"] == sha256(audio)
    print(json.dumps({"status": "pass", "receipt": receipt, "receiptPath": receipt_path.as_posix()}))
    shutil.rmtree(test_root)
    shutil.rmtree(output_root)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
