"""Build the display index from durable receipts, not retry or pair state."""

from __future__ import annotations

from datetime import datetime
from functools import lru_cache
import hashlib
import json
import math
import os
from pathlib import Path, PurePosixPath
import re
import stat
from typing import TYPE_CHECKING

from aligned_artifacts import ready_audio_path

if TYPE_CHECKING:
    from prepare import MediaMapping

SHA256 = re.compile(r"[a-f0-9]{64}")
REVISION_FILE = Path(__file__).with_name("preparation-engine-revisions.json")
if not REVISION_FILE.is_file():
    REVISION_FILE = Path(__file__).resolve().parents[2] / "packages/shared/src/preparation-engine-revisions.json"
REVISIONS = json.loads(REVISION_FILE.read_text(encoding="utf8"))
SUPPORTED = frozenset([REVISIONS["current"], *REVISIONS["legacy"]])


def audio_generation(info: os.stat_result) -> tuple[int, ...]:
    return (info.st_dev, info.st_ino, info.st_size, info.st_mtime_ns, info.st_ctime_ns)


@lru_cache(maxsize=16384)
def audio_digest(path: Path, generation: tuple[int, ...]) -> str:
    fd = os.open(path, os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0) | getattr(os, "O_NONBLOCK", 0))
    with os.fdopen(fd, "rb") as handle:
        before = os.fstat(handle.fileno())
        if not stat.S_ISREG(before.st_mode) or before.st_size <= 0 or audio_generation(before) != generation:
            raise OSError("Companion audio changed.")
        digest = hashlib.file_digest(handle, "sha256").hexdigest()
        if audio_generation(os.fstat(handle.fileno())) != generation or audio_generation(path.lstat()) != generation:
            raise OSError("Companion audio changed.")
        return digest


def valid_receipt_metadata(row: dict) -> bool:
    title, track = row.get("streamTitle"), row.get("preparationTrack")
    if (not isinstance(row.get("adsyncRevision"), str) or row["adsyncRevision"] not in SUPPORTED
            or not isinstance(title, str) or not title.strip()):
        return False
    if "preparationTrack" in row and (not isinstance(track, dict)
            or not re.fullmatch("[a-zA-Z]{3}", str(track.get("language", "")))
            or track["language"].lower() == "und" or track.get("kind") not in ("description", "standard")):
        return False
    try:
        return datetime.fromisoformat(row["generatedAt"].replace("Z", "+00:00")).tzinfo is not None
    except (KeyError, ValueError, AttributeError, TypeError):
        return False


def same_primary_generation(row: dict, info: os.stat_result) -> bool:
    if "sourceSize" in row or "sourceMtimeNs" in row:
        return row.get("sourceSize") == str(info.st_size) and row.get("sourceMtimeNs") == str(info.st_mtime_ns)
    # Older verified receipts predate stat fields. Use the same timestamp
    # boundary as playback; playback also verifies the stored audio hash.
    try:
        produced = datetime.fromisoformat(row["generatedAt"].replace("Z", "+00:00"))
        return produced.tzinfo is not None and info.st_mtime_ns // 1_000_000 <= int(produced.timestamp() * 1_000)
    except (KeyError, TypeError, AttributeError, OverflowError, ValueError, OSError):
        return False


def read_bounded_receipt(path: Path) -> dict | None:
    try:
        if not getattr(os, "O_NOFOLLOW", 0) and path.is_symlink():
            return None
        fd = os.open(path, os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0) | getattr(os, "O_NONBLOCK", 0))
        with os.fdopen(fd, "rb") as handle:
            info = os.fstat(handle.fileno())
            if not stat.S_ISREG(info.st_mode) or not 0 < info.st_size <= 65_536:
                return None
            data = handle.read(65_537)
            if len(data) > 65_536:
                return None
            value = json.loads(data)
        return value if isinstance(value, dict) else None
    except (OSError, ValueError, RecursionError):
        return None


def receipt_source(receipt_path: Path, output: Path, mappings: tuple[MediaMapping, ...], minimum_confidence: float) -> str | None:
    row = read_bounded_receipt(receipt_path)
    if not row or type(row.get("version")) is not int or row["version"] != 1 or row.get("state") != "ready" or not valid_receipt_metadata(row):
        return None
    source = row.get("sourcePath")
    confidence = row.get("confidence")
    if (not isinstance(source, str) or type(confidence) not in (int, float)
            or not math.isfinite(confidence) or not minimum_confidence <= confidence <= 1
            or not all(SHA256.fullmatch(str(row.get(field, "")))
                       for field in ("sourceSha256", "adSourceSha256", "audioSha256"))):
        return None
    canonical = PurePosixPath(source)
    if not canonical.is_absolute() or canonical.as_posix() != source or ".." in canonical.parts:
        return None
    for mapping in mappings:
        prefix = PurePosixPath(mapping.primary_canonical.as_posix())
        if not canonical.is_relative_to(prefix) or canonical == prefix:
            continue
        relative = canonical.relative_to(prefix)
        expected = output / mapping.output_group / relative.with_suffix(".hearalong.json")
        if expected != receipt_path:
            continue
        primary = mapping.primary_root / relative
        try:
            root = mapping.primary_root.resolve(strict=True)
            resolved = primary.resolve(strict=True)
            if resolved != root / relative:
                continue
            info = resolved.stat()
            audio = ready_audio_path(receipt_path, row)
            if (stat.S_ISREG(info.st_mode) and same_primary_generation(row, info)
                    and audio is not None and ":" not in audio.name
                    and audio_digest(audio, audio_generation(audio.lstat())) == row["audioSha256"]):
                return source
        except (OSError, RuntimeError):
            continue
    return None


def recover_ready_sources(output: Path, mappings: tuple[MediaMapping, ...], minimum_confidence: float) -> set[str]:
    if not output.is_dir() or output.is_symlink():
        return set()
    sources: set[str] = set()
    for directory, _, names in os.walk(output, followlinks=False):
        for filename in names:
            if not filename.endswith(".hearalong.json"):
                continue
            receipt = Path(directory, filename)
            if not receipt.is_symlink() and (source := receipt_source(receipt, output, mappings, minimum_confidence)):
                sources.add(source)
    return sources
