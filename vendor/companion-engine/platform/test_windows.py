"""Native-only checks: python -m pytest platform/test_windows.py from the engine directory."""

import json
import os
import subprocess
import sys
from pathlib import Path

import psutil
import pytest
from hearalong_companion_engine.batch import runner
from hearalong_companion_engine.batch.transaction import commit_state, content_signature

if os.name != "nt":
    raise pytest.UsageError("Run this suite on native Windows with the engine test dependencies installed.")


def test_unc_output_dir_keeps_share_and_filename(monkeypatch):
    from hearalong_companion_engine.media.output import resolve_output_path

    monkeypatch.delenv("HEARALONG_PREPARATION_OUTPUT_DIR", raising=False)
    result = resolve_output_path(Path(r"C:\input\Episode.mkv"), output_dir=Path(r"\\server\share\Movies"))
    assert str(result) == r"\\server\share\Movies\Episode.synced.mkv"


def test_byte_range_lock_makes_output_temporarily_unreadable(tmp_path):
    import msvcrt

    output = tmp_path / "episode.mkv"
    output.write_bytes(b"published bytes" * 100)
    signature = content_signature(output)
    fingerprint = {"video": "v"}
    commit = {
        "phase": "transfer_verified",
        "fingerprint": fingerprint,
        "output_signature": signature,
        "report_signature": signature,
        "qc_signature": signature,
    }
    commit_path = tmp_path / "episode.commit.json"
    commit_path.write_text(json.dumps(commit), encoding="utf-8")
    with output.open("rb+") as handle:
        msvcrt.locking(handle.fileno(), msvcrt.LK_NBLCK, 64)
        try:
            assert commit_state(commit_path, fingerprint) == "unreadable"
        finally:
            handle.seek(0)
            msvcrt.locking(handle.fileno(), msvcrt.LK_UNLCK, 64)
    assert commit_state(commit_path, fingerprint) == "match"


def test_workers_die_when_their_parent_is_killed():
    parent_code = (
        "import subprocess, sys, time\n"
        "from hearalong_companion_engine.batch.runner import _kill_with_parent\n"
        "child = subprocess.Popen([sys.executable, '-c', 'import time; time.sleep(60)'])\n"
        "_kill_with_parent(child)\n"
        "print(child.pid, flush=True)\n"
        "time.sleep(60)\n"
    )
    with subprocess.Popen(
        [sys.executable, "-c", parent_code],
        cwd=Path(runner.__file__).resolve().parents[2],
        stdout=subprocess.PIPE,
        text=True,
    ) as parent:
        try:
            child = psutil.Process(int(parent.stdout.readline()))
        finally:
            parent.kill()
            parent.wait(timeout=10)
        try:
            child.wait(timeout=10)
        finally:
            if child.is_running():
                child.kill()
                child.wait(timeout=10)
