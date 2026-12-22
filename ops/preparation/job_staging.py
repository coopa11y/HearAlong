"""Serialize preparation and reclaim only recognized worker staging files."""

import os
import re
import stat
from collections.abc import Iterator
from contextlib import contextmanager
from pathlib import Path

if os.name == "posix":
    import fcntl

JOB_NAME = re.compile(r".{0,80}-[0-9a-f]{32}", re.DOTALL)
STAGED_FILES = frozenset({"aligned.mkv", "report.json", "audio.mka", "source.flac"})


@contextmanager
def work_lock(root: Path, *, blocking: bool = True) -> Iterator[int | None]:
    if os.name != "posix":
        yield None
        return
    root.mkdir(parents=True, exist_ok=True)
    if not stat.S_ISDIR(root.lstat().st_mode):
        raise RuntimeError("The companion preparation job root must be a real directory.")
    fd = os.open(root / ".hearalong.lock", os.O_CREAT | os.O_RDWR | os.O_NOFOLLOW, 0o600)
    try:
        try:
            fcntl.flock(fd, fcntl.LOCK_EX | (0 if blocking else fcntl.LOCK_NB))
        except BlockingIOError:
            yield None
            return
        yield fd
    finally:
        os.close(fd)


def remove_abandoned_locked(root: Path) -> int:
    """Called only while holding the workspace lock on the worker."""
    removed = 0
    for job in root.iterdir():
        if not JOB_NAME.fullmatch(job.name) or not stat.S_ISDIR(job.lstat().st_mode):
            continue
        entries = list(job.iterdir())
        if any(entry.name not in STAGED_FILES or not stat.S_ISREG(entry.lstat().st_mode) for entry in entries):
            continue
        for entry in entries:
            entry.unlink()
        job.rmdir()
        removed += 1
    return removed


def cleanup_abandoned_jobs(root: Path) -> int:
    with work_lock(root, blocking=False) as lock:
        return remove_abandoned_locked(root) if lock is not None else 0
