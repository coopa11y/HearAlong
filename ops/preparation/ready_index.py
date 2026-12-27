"""Build the display index from durable receipts, not retry or pair state."""

from __future__ import annotations

import hashlib
import json
import os
import re
import stat
from datetime import datetime
from pathlib import Path, PurePosixPath
from typing import TYPE_CHECKING

from aligned_artifacts import audio_digest, ready_audio_path

if TYPE_CHECKING:
    from prepare import MediaMapping

SHA256 = re.compile(r"[a-f0-9]{64}")
TIMESTAMP = re.compile(
    r"[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(?:\.[0-9]{1,6})?(?:Z|[+-](?:[01][0-9]|2[0-3]):[0-5][0-9])"
)
REVISION_FILE = Path(__file__).with_name("preparation-engine-revisions.json")
if not REVISION_FILE.is_file():
    REVISION_FILE = Path(__file__).resolve().parents[2] / "packages/shared/src/preparation-engine-revisions.json"
REVISIONS = json.loads(REVISION_FILE.read_text(encoding="utf8"))
SUPPORTED = frozenset([REVISIONS["current"], *REVISIONS["legacy"]])


def supported_receipt_version(row: dict) -> bool:
    return type(row.get("version")) is int and row["version"] == 1


def valid_receipt_metadata(row: dict) -> bool:
    title, track = row.get("streamTitle"), row.get("preparationTrack")
    if (
        not isinstance(row.get("adsyncRevision"), str)
        or row["adsyncRevision"] not in SUPPORTED
        or not isinstance(title, str)
        or not title.strip()
    ):
        return False
    if "preparationTrack" in row and (
        not isinstance(track, dict)
        or not isinstance(track.get("language"), str)
        or not re.fullmatch("[a-z]{3}", track["language"])
        or track["language"] == "und"
        or track.get("kind") not in ("description", "standard")
    ):
        return False
    try:
        timestamp = row["generatedAt"]
        return TIMESTAMP.fullmatch(timestamp) is not None and datetime.fromisoformat(timestamp).tzinfo is not None
    except KeyError, ValueError, AttributeError, TypeError:
        return False


def same_primary_generation(row: dict, info: os.stat_result) -> bool:
    if "sourceSize" in row or "sourceMtimeNs" in row:
        return row.get("sourceSize") == str(info.st_size) and row.get("sourceMtimeNs") == str(info.st_mtime_ns)
    # Older verified receipts predate stat fields. Use the same timestamp
    # boundary as playback; playback also verifies the stored audio hash.
    try:
        produced = datetime.fromisoformat(row["generatedAt"])
        return produced.tzinfo is not None and info.st_mtime_ns // 1_000_000 <= int(produced.timestamp() * 1_000)
    except KeyError, TypeError, AttributeError, OverflowError, ValueError, OSError:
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
    except OSError, ValueError, RecursionError:
        return None


def verified_ready_audio(
    receipt_path: Path, row: dict | None, source_path: str, primary: os.stat_result, minimum_confidence: float
) -> Path | None:
    """Only advertise a track that playback can still open for this primary."""
    if (
        not row
        or row.get("sourcePath") != source_path
        or row.get("state") != "ready"
        or not supported_receipt_version(row)
        or not valid_receipt_metadata(row)
        or not stat.S_ISREG(primary.st_mode)
        or not same_primary_generation(row, primary)
    ):
        return None
    confidence = row.get("confidence")
    if (
        type(confidence) not in (int, float)
        or not 0 <= minimum_confidence <= confidence <= 1
        or not all(
            isinstance(row.get(field), str) and SHA256.fullmatch(row[field])
            for field in ("sourceSha256", "adSourceSha256", "audioSha256")
        )
    ):
        return None
    try:
        audio = ready_audio_path(receipt_path, row)
        if audio and ":" not in audio.name and audio_digest(audio) == row["audioSha256"]:
            return audio
    except OSError, ValueError:
        pass
    return None


def receipt_for(output: Path, group: str, relative: PurePosixPath, source: str) -> Path:
    """Key the whole canonical filename, not just its stem. Keep existing owners in place."""
    folder = output / group / relative.parent
    key = hashlib.sha256(source.encode("utf-8")).hexdigest()
    current = folder / f"v2-{key}.hearalong.json"
    if current.exists() or current.is_symlink():
        return current
    legacy = folder / relative.with_suffix(".hearalong.json").name
    owner = read_bounded_receipt(legacy)
    return legacy if owner and owner.get("sourcePath") == source else current


def receipt_source(
    receipt_path: Path,
    output: Path,
    mappings: tuple[MediaMapping, ...],
    minimum_confidence: float,
    invalid: set[str] | None = None,
) -> str | None:
    row = read_bounded_receipt(receipt_path)
    if not row or row.get("state") != "ready" or not isinstance(row.get("sourcePath"), str):
        return None
    source = row["sourcePath"]
    canonical = PurePosixPath(source)
    if not canonical.is_absolute() or canonical.as_posix() != source or ".." in canonical.parts:
        return None
    for mapping in mappings:
        prefix = PurePosixPath(mapping.primary_canonical.as_posix())
        if not canonical.is_relative_to(prefix) or canonical == prefix:
            continue
        relative = canonical.relative_to(prefix)
        expected = receipt_for(output, mapping.output_group, relative, source)
        if expected != receipt_path:
            continue
        primary = mapping.primary_root / relative
        try:
            root = mapping.primary_root.resolve(strict=True)
            resolved = primary.resolve(strict=True)
            if resolved != root / relative:
                continue
            info = resolved.stat()
            if verified_ready_audio(receipt_path, row, source, info, minimum_confidence):
                return source
            if invalid is not None and stat.S_ISREG(info.st_mode):
                invalid.add(source)
        except OSError, RuntimeError, ValueError:
            continue
    return None


def recover_ready_sources(
    output: Path, mappings: tuple[MediaMapping, ...], minimum_confidence: float, invalid: set[str] | None = None
) -> set[str]:
    if not output.is_dir() or output.is_symlink():
        return set()
    sources: set[str] = set()
    for directory, _, names in os.walk(output, followlinks=False):
        for filename in names:
            if not filename.endswith(".hearalong.json"):
                continue
            receipt = Path(directory, filename)
            if not receipt.is_symlink() and (
                source := receipt_source(receipt, output, mappings, minimum_confidence, invalid)
            ):
                sources.add(source)
    return sources
