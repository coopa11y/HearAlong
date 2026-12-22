"""Isolated real-worker load and crash recovery companion to mixed-load.mjs."""

import hashlib
import json
import os
import shutil
import signal
import subprocess
import time
from pathlib import Path

import numpy as np
import soundfile as sf

ROOT = Path("/bench")
MEDIA, AD, OVERLAY = [ROOT / name for name in ("media", "ad", "overlay")]
OUT = ROOT / "output" / "Fixture"
JOBS = ROOT / "work" / "jobs"
MONITOR = ["python", "/opt/hearalong/monitor.py", "--once"]
TITLES = ("Fixture", "Queue A", "Queue B")
FIXTURE_SECONDS = int(os.environ.get("HEARALONG_LOAD_FIXTURE_SECONDS", "90"))


def ffmpeg(*args):
    subprocess.run(["ffmpeg", "-v", "error", "-nostdin", *map(str, args)], check=True)


def generate():
    for directory in (MEDIA, AD, OVERLAY, OUT, JOBS):
        directory.mkdir(parents=True, exist_ok=True)
    if not 90 <= FIXTURE_SECONDS <= 7200:
        raise ValueError("Fixture duration must be between 90 seconds and two hours")
    rate = 16000
    rng = np.random.default_rng(8713)
    wave = ROOT / "synthetic.wav"
    with sf.SoundFile(wave, "w", samplerate=rate, channels=1, subtype="FLOAT") as output:
        for second in range(0, FIXTURE_SECONDS, 8):
            t = second + np.arange(rate * min(8, FIXTURE_SECONDS - second)) / rate
            samples = (
                rng.normal(0, 0.06, t.size) * (0.7 + 0.25 * np.sin(t))
                + 0.04 * np.sin(2 * np.pi * (110 * t + 3 * t * t))
            ).astype(np.float32)
            output.write(samples)
    ffmpeg(
        "-f",
        "lavfi",
        "-i",
        f"color=black:s=160x90:r=1:d={FIXTURE_SECONDS}",
        "-i",
        wave,
        "-i",
        wave,
        "-map",
        "0:v",
        "-map",
        "1:a",
        "-map",
        "2:a",
        "-c:v",
        "mpeg4",
        "-c:a",
        "ac3",
        "-ac",
        "6",
        "-ar",
        "48000",
        "-metadata:s:a:0",
        "language=eng",
        "-metadata:s:a:1",
        "language=eng",
        "-metadata:s:a:1",
        "title=English Audio Description",
        "-disposition:a:1",
        "visual_impaired",
        MEDIA / "Fixture.mkv",
    )
    ffmpeg(
        "-i",
        wave,
        "-c:a",
        "ac3",
        "-ac",
        "6",
        "-ar",
        "48000",
        "-metadata:s:a:0",
        "language=eng",
        "-metadata:s:a:0",
        "title=English Audio Description",
        "-disposition:a:0",
        "visual_impaired",
        AD / "Fixture.mkv",
    )
    wave.unlink()
    for title in TITLES[1:]:
        for directory in (MEDIA, AD):
            shutil.copyfile(directory / "Fixture.mkv", directory / f"{title}.mkv")
    for title in TITLES:
        (OVERLAY / f"{title}.mkv").symlink_to(AD / f"{title}.mkv")


def poll(predicate, timeout=120):
    end = time.monotonic() + timeout
    while time.monotonic() < end:
        if predicate():
            return
        time.sleep(0.05)
    raise RuntimeError("Timed out waiting for benchmark milestone")


def receipt(title):
    source = (MEDIA / f"{title}.mkv").as_posix()
    return OUT / f"v2-{hashlib.sha256(source.encode()).hexdigest()}.hearalong.json"


def snapshot(title):
    data = receipt(title).read_bytes()
    result = json.loads(data)
    assert result["state"] == "ready", result
    with (OUT / result["audioFile"]).open("rb") as handle:
        digest = hashlib.file_digest(handle, "sha256").hexdigest()
    assert digest == result["audioSha256"]
    return data, digest


def cycle():
    run = subprocess.run(MONITOR, check=True, capture_output=True, text=True)
    result = json.loads(run.stdout.splitlines()[-1])
    print(run.stdout, flush=True)
    assert "error" not in result, result
    return result


def interrupt():
    child = subprocess.Popen(MONITOR, start_new_session=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    try:
        poll(lambda: any(folder.is_dir() for folder in JOBS.iterdir()) or child.poll() is not None, timeout=30)
        abandoned = [folder.name for folder in JOBS.iterdir() if folder.is_dir()]
        assert child.poll() is None and len(abandoned) == 1, "Worker was not inside preparation"
    finally:
        if child.poll() is None:
            os.killpg(child.pid, signal.SIGKILL)
        child.wait(timeout=5)
    return abandoned[0]


def main():
    generate()
    initial = cycle()
    assert initial["prepared"] == 1 and initial["preparationQueued"] == 2, initial
    first = snapshot("Fixture")
    (ROOT / "worker-ready").touch()
    poll((ROOT / "mixed-started").exists)
    started = time.time()
    abandoned = interrupt()
    assert not receipt("Queue A").exists() and not receipt("Queue B").exists()
    recovered = cycle()
    assert recovered["stagingCleaned"] == 1 and recovered["prepared"] == 1, recovered
    assert not (JOBS / abandoned).exists()
    next_cycle = cycle()
    assert next_cycle["prepared"] == 1 and next_cycle["preparationQueued"] == 0, next_cycle
    fixed = [snapshot(title) for title in TITLES]
    assert first == fixed[0]
    idle = cycle()
    assert idle["prepared"] == 0 and idle["searches"] == 0

    invalid = AD / "new-untagged.mkv"
    ffmpeg(
        "-i",
        AD / "Fixture.mkv",
        "-map",
        "0:a",
        "-map_metadata",
        "-1",
        "-metadata:s:a:0",
        "language=und",
        "-metadata:s:a:0",
        "title=",
        "-disposition:a:0",
        "0",
        "-c",
        "copy",
        invalid,
    )
    invalid.replace(AD / "Fixture.mkv")
    rejected = cycle()
    assert rejected["prepared"] == 0 and rejected["searches"] == 0
    assert receipt("Fixture").with_suffix(".attempt.json").is_file()
    assert [snapshot(title) for title in TITLES] == fixed
    referenced_audio = {json.loads(data)["audioFile"] for data, _ in fixed}
    published_audio = {track.name for track in OUT.glob("*.mka") if track.is_file()}
    assert len(referenced_audio) == len(TITLES) and published_audio == referenced_audio, (
        "Expected one published audio artifact per ready receipt",
        sorted(referenced_audio),
        sorted(published_audio),
    )
    report = {
        "crashRecovered": True,
        "abandonedJobsCleaned": recovered["stagingCleaned"],
        "publishedExactlyOnce": True,
        "lastGoodByteIdentical": True,
        "arrSearches": 0,
        "batchSeconds": round(time.time() - started, 2),
        "cgroupPeakBytes": int(Path("/sys/fs/cgroup/memory.peak").read_text())
        if Path("/sys/fs/cgroup/memory.peak").is_file()
        else None,
    }
    (ROOT / "worker-result.json").write_text(json.dumps(report, indent=2), encoding="utf-8")
    print(json.dumps(report), flush=True)


if __name__ == "__main__":
    main()
