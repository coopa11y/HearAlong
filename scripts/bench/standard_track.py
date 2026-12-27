"""Compare the previous extra copy with a direct standard-track render on a synthetic 5.1 timeline."""

import json
import resource
import subprocess
import sys
from pathlib import Path
from tempfile import TemporaryDirectory
from time import monotonic

SECONDS = 90 * 60
TITLE = "Spanish Companion Audio"


def run(*command):
    return subprocess.run(command, check=True, stdout=subprocess.PIPE, text=True).stdout


def ffmpeg(*args):
    return run("ffmpeg", "-nostdin", "-v", "error", *args)


def measure(folder: Path, direct: bool) -> dict:
    output = folder / "standard.mka"
    intermediate = output if direct else folder / "intermediate.mka"
    started = monotonic()
    run(
        "hearalong-companion",
        "render-audio",
        folder / "fixture.mka",
        folder / "report.json",
        intermediate,
        "--ad-stream",
        "0",
        "--duration",
        str(SECONDS),
        "--language",
        "spa",
        "--ad-title",
        TITLE,
        *(["--standard-track"] if direct else []),
    )
    if not direct:
        ffmpeg("-i", intermediate, "-map", "0:a:0", "-c:a", "copy", "-disposition:a:0", "0", output)
    elapsed = monotonic() - started
    peak_rss = resource.getrusage(resource.RUSAGE_CHILDREN).ru_maxrss * 1024
    probe = json.loads(run("ffprobe", "-v", "error", "-show_format", "-show_streams", "-of", "json", output))
    (stream,) = probe["streams"]
    assert stream["tags"]["language"] == "spa" and stream["tags"]["title"] == TITLE
    assert stream["disposition"]["visual_impaired"] == 0
    assert stream["channels"] == 6 and stream["channel_layout"] == "5.1(side)"
    duration = float(probe["format"]["duration"])
    assert abs(duration - SECONDS) < 0.12
    return {
        "encodedAudio": ffmpeg("-i", output, "-map", "0:a:0", "-c:a", "copy", "-f", "hash", "-").strip(),
        "duration": duration,
        "channelLayout": stream["channel_layout"],
        "title": stream["tags"]["title"],
        "description": stream["disposition"]["visual_impaired"],
        "seconds": round(elapsed, 3),
        "peakChildRssBytes": peak_rss,
        "outputBytes": output.stat().st_size,
        "additionalTempBytes": 0 if direct else intermediate.stat().st_size,
    }


def compare(folder: Path):
    ffmpeg(
        "-f",
        "lavfi",
        "-i",
        f"sine=frequency=440:sample_rate=48000:duration={SECONDS}",
        "-ac",
        "6",
        "-c:a",
        "ac3",
        "-b:a",
        "384k",
        folder / "fixture.mka",
    )
    report = {
        "identity_check": {"status": "pass"},
        "mode": "offset",
        "segments": [{"src_start": 0, "dst_start": 0, "dst_end": SECONDS, "stretch": 1}],
    }
    (folder / "report.json").write_text(json.dumps(report))
    results = {}
    for mode in ("previous", "direct"):
        result = run(sys.executable, __file__, mode, folder)
        results[mode] = json.loads(result)
        (folder / "standard.mka").unlink()
        if mode == "previous":
            (folder / "intermediate.mka").unlink()
    assert results["previous"]["encodedAudio"] == results["direct"]["encodedAudio"]
    print(json.dumps(results))


if __name__ == "__main__":
    if len(sys.argv) == 1:
        with TemporaryDirectory(dir="/work", prefix="standard-track-") as directory:
            compare(Path(directory))
    else:
        print(json.dumps(measure(Path(sys.argv[2]), sys.argv[1] == "direct")))
