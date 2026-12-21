"""Manage bounded aligned audio storage and atomically publish verified generations."""
import datetime as dt
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import time
import uuid

from alignment_validation import review_assessment
from ending_policy import rule_fields
from path_safety import atomic_write, open_parent, safe_unlink
from preparation_errors import PreparationDeferred
from preparation_config import preparation_setting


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
    atomic_write(path, "w", write)


def atomic_copy(source: Path, destination: Path) -> None:
    def write(handle):
        with source.open("rb") as original:
            shutil.copyfileobj(original, handle, 1024 * 1024)
    atomic_write(destination, "wb", write)


def aligned_output_bytes(root: Path, budget: int) -> int:
    used = 0
    if not root.is_dir() or root.is_symlink():
        return 0
    for directory, _, names in os.walk(root, followlinks=False):
        for name in names:
            if not name.endswith((".mka", ".json")):
                continue
            file = Path(directory) / name
            if not file.is_symlink() and file.is_file():
                used += file.stat().st_size
            if used >= budget:
                return used
    return used


def output_capacity(audio: Path, report: Path, current: dict[str, object] | None, reserve: int = 0, *, output_root: Path) -> None:
    """Keep current audio plus a grace period for clients opening the previous generation."""
    floor = max(0, int(preparation_setting("MIN_FREE_BYTES", str(512 * 1024 ** 2))))
    protected = {str(current.get(key)) for key in ("audioFile", "reportFile")} if current else set()
    with open_parent(audio, create=True) as directory:
        retired = 0
        audio_stems, report_stems = [audio.stem], [report.stem]
        # Retire old generations under the same storage budget; keep the receipt's active pair.
        if audio.stem.endswith(".companion") and report.stem.endswith(".alignment-report"):
            audio_stems.append(audio.stem.removesuffix(".companion") + ".ad")
            report_stems.append(report.stem.removesuffix(".alignment-report") + ".adsync-report")
        pattern = re.compile(r"(?:" + "|".join(re.escape(stem) + r"\.[a-f0-9]{16}\." + extension
                             for stems, extension in ((audio_stems, "mka"), (report_stems, "json")) for stem in stems) + ")")
        with os.scandir(audio.parent if directory is None else directory) as entries:
            for entry in entries:
                if entry.name in protected or not pattern.fullmatch(entry.name) or not entry.is_file(follow_symlinks=False):
                    continue
                if entry.stat(follow_symlinks=False).st_mtime < time.time() - 6 * 3600:
                    name = entry.name if directory is not None else str(audio.parent / entry.name)
                    try:
                        os.unlink(name, dir_fd=directory)
                    except FileNotFoundError:
                        pass
                else:
                    retired += 1
        filesystem = os.fstatvfs(directory) if directory is not None else None
        free = filesystem.f_bavail * filesystem.f_frsize if filesystem is not None else shutil.disk_usage(audio.parent).free
        if free < floor + reserve or retired >= 32:
            raise PreparationDeferred("Aligned audio storage needs more free space or has too many recent generations.")
    if reserve:
        budget = max(1, int(os.environ.get("HEARALONG_ALIGNED_AUDIO_MAX_BYTES", str(32 * 1024 ** 3))))
        if reserve > budget or aligned_output_bytes(output_root, budget) + reserve > budget:
            raise PreparationDeferred("Aligned audio storage has reached its configured byte budget; the current track was kept.")


def review_receipt(
    receipt_path: Path,
    source_path: str,
    companion_source: Path,
    reason: str,
    report_path: Path,
    report: dict[str, object] | None,
    ending_after_percent: float | dict | str | None = None,
    pair_generation: list[list[str]] | None = None,
    *, revision: str, local_retry_eligible: bool = False,
) -> None:
    confidence = report.get("confidence") if report else None
    atomic_json(receipt_path, {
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
    })


def generation_paths(audio: Path, report: Path, generation: str) -> tuple[Path, Path]:
    return (audio.with_name(f"{audio.stem}.{generation}.mka"),
            report.with_name(f"{report.stem}.{generation}.json"))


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
    output_capacity(audio, report, previous, staged_audio.stat().st_size + staged_report.stat().st_size, output_root=output_root)
    try:
        atomic_copy(staged_audio, published_audio)
        atomic_copy(staged_report, published_report)
        verify_inputs()
        # The ready receipt is the sole publication point for both artifacts.
        atomic_json(receipt, {**payload, "audioFile": published_audio.name, "reportFile": published_report.name})
    except BaseException:
        try:
            committed = json.loads(receipt.read_text(encoding="utf-8")).get("audioFile") == published_audio.name
        except (OSError, AttributeError, ValueError):
            committed = False
        if not committed:
            safe_unlink(published_audio)
            safe_unlink(published_report)
        raise
