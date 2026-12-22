"""Manage bounded aligned audio storage and atomically publish verified generations."""

import datetime as dt
import hashlib
import json
import os
import re
import shutil
import stat
import time
import uuid
from functools import lru_cache
from pathlib import Path

from alignment_validation import review_assessment
from ending_policy import rule_fields
from output_budget import StorageHold, account_change, budget_for, stored_bytes
from path_safety import atomic_write, open_parent, safe_unlink
from preparation_errors import PreparationDeferred


def audio_generation(info: os.stat_result) -> tuple[int, ...]:
    return (info.st_dev, info.st_ino, info.st_size, info.st_mtime_ns, info.st_ctime_ns)


def _read_digest(path: Path, generation: tuple[int, ...]) -> str:
    fd = os.open(path, os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0) | getattr(os, "O_NONBLOCK", 0))
    with os.fdopen(fd, "rb") as handle:
        before = os.fstat(handle.fileno())
        if not stat.S_ISREG(before.st_mode) or before.st_size <= 0 or audio_generation(before) != generation:
            raise OSError("Companion audio changed.")
        digest = hashlib.file_digest(handle, "sha256").hexdigest()
        if audio_generation(os.fstat(handle.fileno())) != generation or audio_generation(path.lstat()) != generation:
            raise OSError("Companion audio changed.")
        return digest


_settled_digest = lru_cache(maxsize=16384)(_read_digest)


def audio_digest(path: Path) -> str:
    info = path.lstat()
    # Match the playback verifier. Two writes within one filesystem tick
    # can have identical metadata, so never cache a fresh file's checksum.
    settled = max(info.st_ctime_ns, info.st_mtime_ns) <= time.time_ns() - 2_000_000_000
    digest = _settled_digest if settled else _read_digest
    return digest(path, audio_generation(info))


def receipt_asset(receipt_path: Path, value: object) -> Path | None:
    if not isinstance(value, str) or not value or Path(value).name != value or "\\" in value or value in {".", ".."}:
        return None
    return receipt_path.with_name(value)


def ready_audio_path(receipt_path: Path, receipt: dict | None) -> Path | None:
    if not receipt or receipt.get("state") != "ready":
        return None
    path = receipt_asset(receipt_path, receipt.get("audioFile"))
    return path if path and path.suffix == ".mka" and not path.is_symlink() and path.is_file() else None


def attempt_path(receipt_path: Path) -> Path:
    return receipt_path.with_suffix(".attempt.json")


def utc_now() -> str:
    return dt.datetime.now(dt.UTC).isoformat().replace("+00:00", "Z")


def hash_file(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def atomic_json(path: Path, value: dict[str, object]) -> None:
    def write(handle):
        json.dump(value, handle, indent=2, sort_keys=True)
        handle.write("\n")

    with account_change(path):
        atomic_write(path, "w", write)


def atomic_copy(source: Path, destination: Path) -> None:
    def write(handle):
        with source.open("rb") as original:
            shutil.copyfileobj(original, handle, 1024 * 1024)

    with account_change(destination):
        atomic_write(destination, "wb", write)


def output_capacity(
    audio: Path,
    report: Path,
    current: dict[str, object] | None,
    reserve: int = 0,
    *,
    output_root: Path,
    replaced: int = 0,
) -> None:
    """Keep current audio plus a grace period for clients opening the previous generation."""
    protected = {str(current.get(key)) for key in ("audioFile", "reportFile")} if current else set()
    with open_parent(audio, create=True) as directory:
        retired = 0
        audio_stems, report_stems = [audio.stem], [report.stem]
        # Retire old generations under the same storage budget; keep the receipt's active pair.
        if audio.stem.endswith(".companion") and report.stem.endswith(".alignment-report"):
            audio_stems.append(audio.stem.removesuffix(".companion") + ".ad")
            report_stems.append(report.stem.removesuffix(".alignment-report") + ".adsync-report")
        pattern = re.compile(
            r"(?:"
            + "|".join(
                re.escape(stem) + r"\.[a-f0-9]{16}\." + extension
                for stems, extension in ((audio_stems, "mka"), (report_stems, "json"))
                for stem in stems
            )
            + ")"
        )
        with os.scandir(audio.parent if directory is None else directory) as entries:
            for entry in entries:
                if (
                    entry.name in protected
                    or not pattern.fullmatch(entry.name)
                    or not entry.is_file(follow_symlinks=False)
                ):
                    continue
                if entry.stat(follow_symlinks=False).st_mtime < time.time() - 6 * 3600:
                    name = entry.name if directory is not None else str(audio.parent / entry.name)
                    try:
                        with account_change(audio.parent / entry.name):
                            os.unlink(name, dir_fd=directory)
                    except FileNotFoundError:
                        pass
                else:
                    retired += 1
        filesystem = os.fstatvfs(directory) if directory is not None else None
        free = (
            filesystem.f_bavail * filesystem.f_frsize
            if filesystem is not None
            else shutil.disk_usage(audio.parent).free
        )
        if retired >= 32:
            raise StorageHold("generations", 0)
    budget = budget_for(output_root)
    # The receipt alone needs more than 512 bytes, even before any media is copied.
    required = max(1, (reserve or 512) - replaced)
    if reason := budget.reason(required, free):
        raise StorageHold(reason, required)
    if free < budget.reserve + reserve:
        raise StorageHold("free-space", reserve)


def review_receipt(
    receipt_path: Path,
    source_path: str,
    companion_source: Path,
    reason: str,
    report_path: Path,
    report: dict[str, object] | None,
    ending_after_percent: float | dict | str | None = None,
    pair_generation: list[list[str]] | None = None,
    *,
    revision: str,
    local_retry_eligible: bool = False,
) -> None:
    confidence = report.get("confidence") if report else None
    atomic_json(
        receipt_path,
        {
            "version": 1,
            "state": "review-required",
            "sourcePath": source_path,
            "adSourcePath": str(companion_source),
            "reason": reason,
            "repairAllowed": False,
            "localRetryEligible": local_retry_eligible,
            "repairAssessment": review_assessment(report),
            **({"pairGeneration": pair_generation} if pair_generation else {}),
            **rule_fields(ending_after_percent),
            "confidence": confidence if type(confidence) in (int, float) and 0 <= confidence <= 1 else None,
            "adsyncRevision": revision,
            "reportFile": report_path.name if report_path.exists() else None,
            "generatedAt": utc_now(),
        },
    )


def generation_paths(audio: Path, report: Path, generation: str) -> tuple[Path, Path]:
    return (audio.with_name(f"{audio.stem}.{generation}.mka"), report.with_name(f"{report.stem}.{generation}.json"))


def review_artifacts(audio: Path, report: Path, receipt: dict) -> tuple[Path, Path] | None:
    """Resolve only this title's original pair or one complete published generation."""
    filename = receipt.get("audioFile")
    if not isinstance(filename, str):
        return None
    if filename != audio.name:
        match = re.fullmatch(re.escape(audio.stem) + r"\.([a-f0-9]{16})\.mka", filename)
        if not match or not receipt.get("reportFile"):
            return None
        audio, report = generation_paths(audio, report, match[1])
    if receipt.get("reportFile", report.name) != report.name:
        return None
    if any(path.is_symlink() or not path.is_file() for path in (audio, report)):
        return None
    return audio, report


def publish_generation(destinations, prepared, payload, previous, verify_inputs, *, output_root: Path):
    audio, report, receipt = destinations
    staged_audio, staged_report = prepared
    published_audio, published_report = generation_paths(audio, report, uuid.uuid4().hex[:16])
    publication = {**payload, "audioFile": published_audio.name, "reportFile": published_report.name}
    required = (
        staged_audio.stat().st_size + staged_report.stat().st_size + len(json.dumps(publication, indent=2).encode()) + 1
    )
    output_capacity(audio, report, previous, required, output_root=output_root, replaced=stored_bytes(receipt))
    try:
        atomic_copy(staged_audio, published_audio)
        atomic_copy(staged_report, published_report)
        if audio_digest(published_audio) != payload["audioSha256"]:
            raise PreparationDeferred("The copied audio failed verification. The previous track was kept.")
        verify_inputs()
        # The ready receipt is the sole publication point for both artifacts.
        atomic_json(receipt, publication)
    except BaseException:
        try:
            committed = json.loads(receipt.read_text(encoding="utf-8")).get("audioFile") == published_audio.name
        except OSError, AttributeError, ValueError:
            committed = False
        if not committed:
            for path in (published_audio, published_report):
                with account_change(path):
                    safe_unlink(path)
        raise
