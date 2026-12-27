"""One reconciled output tally per writer batch, with exact publication reservations."""

import os
import shutil
import stat
from contextlib import contextmanager
from contextvars import ContextVar
from dataclasses import dataclass
from pathlib import Path

from path_safety import open_parent
from preparation_config import preparation_setting
from preparation_errors import PreparationDeferred


class StorageHold(PreparationDeferred):
    def __init__(self, code: str, required: int):
        self.code = code
        self.required = required
        reason = {
            "byte-limit": "Raise HEARALONG_ALIGNED_AUDIO_MAX_BYTES or free prepared-audio capacity.",
            "free-space": "Free space on the prepared-audio volume to restore the minimum reserve.",
            "generations": "Wait for recent audio generations to age out before retrying.",
        }[code]
        super().__init__(f"{reason} The previous track was kept.")


def stored_bytes(file: Path) -> int:
    if not file.name.endswith((".mka", ".json")):
        return 0
    try:
        info = file.lstat()
        return info.st_size if stat.S_ISREG(info.st_mode) else 0
    except FileNotFoundError:
        return 0


def _unreadable(error):
    raise error


def measure(root: Path) -> int:
    if not root.is_dir():
        return 0
    if root.is_symlink():
        raise ValueError("Prepared audio root must not be a symbolic link.")
    return sum(
        stored_bytes(Path(directory, name))
        for directory, _, names in os.walk(root, followlinks=False, onerror=_unreadable)
        for name in names
    )


@dataclass
class OutputBudget:
    root: Path
    used: int
    limit: int
    reserve: int
    blocked: str | None = None

    def reason(self, required: int, free: int) -> str | None:
        if self.used + required > self.limit:
            return "byte-limit"
        if free < self.reserve + required:
            return "free-space"
        return None

    def status(self) -> dict:
        free = shutil.disk_usage(self.root).free
        blocked = self.blocked or self.reason(1, free)
        return {
            "usedBytes": self.used,
            "limitBytes": self.limit,
            "freeBytes": free,
            "reserveBytes": self.reserve,
            **({"blocked": blocked} if blocked else {}),
        }


_active: ContextVar[OutputBudget | None] = ContextVar("prepared_audio_budget", default=None)


def budget_for(root: Path) -> OutputBudget:
    active = _active.get()
    if active and active.root == root:
        return active
    limit = max(1, int(os.environ.get("HEARALONG_ALIGNED_AUDIO_MAX_BYTES", str(32 * 1024**3))))
    floor = max(0, int(preparation_setting("MIN_FREE_BYTES", str(512 * 1024**2))))
    return OutputBudget(root, measure(root), limit, floor)


@contextmanager
def writer_batch(root: Path):
    """Cooperate even across containers with different work directories. No lock file in the library."""
    active = _active.get()
    if active and active.root == root:
        yield active
        return
    with open_parent(root / ".budget") as descriptor:
        if descriptor is not None:
            import fcntl

            fcntl.flock(descriptor, fcntl.LOCK_EX)
        budget = budget_for(root)
        token = _active.set(budget)
        try:
            yield budget
        finally:
            _active.reset(token)


@contextmanager
def account_change(path: Path):
    budget = _active.get()
    if not budget or not path.is_relative_to(budget.root):
        yield
        return
    before = stored_bytes(path)
    try:
        yield
    finally:
        budget.used += stored_bytes(path) - before
