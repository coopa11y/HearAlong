"""Decode and resolve the preparation worker’s configured media pairs."""

import json
import os
from pathlib import Path, PurePosixPath
from typing import NamedTuple

from preparation_config import preparation_setting
from preparation_errors import PreparationError

MEDIA_EXTENSIONS = {".mkv", ".mp4", ".m4v", ".mov", ".webm"}


class PreparationMappingError(RuntimeError):
    """The requested mount contract cannot be used safely."""


class MediaMapping(NamedTuple):
    overlay_root: Path
    primary_root: Path
    primary_canonical: Path
    companion_canonical: Path
    companion_root: Path
    output_group: str
    media_type: str


def load_mappings() -> tuple[MediaMapping, ...]:
    companion_mount = (
        "/media-ad" if not Path("/media-companion").is_dir() and Path("/media-ad").is_dir() else "/media-companion"
    )
    raw = preparation_setting("MAPPINGS")
    if raw is None:
        raw = json.dumps(
            [
                {
                    "overlayPath": "/overlay",
                    "normalPath": "/media",
                    "canonicalPath": "/media",
                    "companionCanonicalPath": companion_mount,
                    "companionPath": companion_mount,
                    "outputGroup": "Media",
                    "mediaType": "movie",
                }
            ]
        )
    try:
        rows = json.loads(raw)
    except ValueError, RecursionError:
        raise PreparationMappingError("HEARALONG_PREPARATION_MAPPINGS must be valid JSON.") from None
    mappings: list[MediaMapping] = []
    if not isinstance(rows, list):
        raise PreparationMappingError("Preparation mappings must be a JSON array.")
    for row in rows:
        if not isinstance(row, dict):
            raise PreparationMappingError("Every preparation mapping must be a JSON object.")
        required = (
            "overlayPath",
            "normalPath",
            "canonicalPath",
            "companionCanonicalPath",
            "companionPath",
            "outputGroup",
            "mediaType",
        )
        if not all(isinstance(row.get(key), str) and row[key] for key in required):
            raise PreparationMappingError(
                "Every preparation mapping must define all path, group and media-type fields."
            )
        media_type = str(row["mediaType"])
        group = str(row["outputGroup"])
        if (
            group in {".", ".."}
            or group.strip() != group
            or any(ch in group for ch in "/\\:")
            or len(group) > 128
            or any(ord(ch) < 32 for ch in group)
        ):
            raise PreparationMappingError("Preparation mapping outputGroup must be a single directory name.")
        if (
            any(not Path(str(row[key])).is_absolute() or ".." in Path(str(row[key])).parts for key in required[:5])
            and os.name == "posix"
        ):
            raise PreparationMappingError("Preparation mappings need absolute paths without traversal.")
        if media_type not in {"movie", "series"}:
            raise PreparationMappingError("Preparation mapping mediaType must be movie or series.")
        mappings.append(
            MediaMapping(
                Path(str(row["overlayPath"])),
                Path(str(row["normalPath"])),
                Path(str(row["canonicalPath"])),
                Path(str(row["companionCanonicalPath"])),
                Path(str(row["companionPath"])),
                str(row["outputGroup"]),
                media_type,
            )
        )
    if not mappings:
        raise PreparationMappingError("At least one preparation path mapping is required.")
    for position in (1, 2, 4):
        roots = [mapping[position] for mapping in mappings]
        if len(set(roots)) != len(roots):
            raise PreparationMappingError("Preparation mappings must not duplicate a source root.")
    return tuple(sorted(mappings, key=lambda mapping: len(mapping.primary_root.parts), reverse=True))


def mapping_error(mappings: tuple[MediaMapping, ...], policy_path: Path) -> str | None:
    """Compare, never adopt, app-supplied roots. Worker access comes only from its mounts/configuration."""
    try:
        with policy_path.open("rb") as handle:
            data = handle.read(65_537)
        if len(data) > 65_536:
            return "configuration"
        policy = json.loads(data)
        preparation = policy["preparation"]
        if "mappingError" in preparation:
            return (
                preparation["mappingError"]
                if preparation["mappingError"] in ("normalPath", "outputGroup")
                else "configuration"
            )
        if "mappings" not in preparation:
            # Older app policies only advertise canonical roots and output groups.
            rows = policy.get("arrIntegration", {}).get("receiptMappings", [])
            if rows:
                for mapping in mappings:
                    matching = [r for r in rows if r.get("canonicalRoot") == mapping.primary_canonical.as_posix()]
                    if not matching:
                        return "canonicalPath"
                    if not any(r.get("outputGroup") == mapping.output_group for r in matching):
                        return "outputGroup"
            return None
        rows = preparation["mappings"]
        if not isinstance(rows, list) or len(rows) != len(mappings):
            return "normalPath"
        expected = {row["normalPath"]: row for row in rows}
        for mapping in mappings:
            row = expected.get(mapping.primary_root.as_posix())
            if row is None:
                return "normalPath"
            fields = (
                "overlayPath",
                "normalPath",
                "canonicalPath",
                "companionCanonicalPath",
                "companionPath",
                "outputGroup",
                "mediaType",
            )
            for field, value in zip(fields, mapping, strict=True):
                if row.get(field) != (value.as_posix() if isinstance(value, Path) else value):
                    return field
        return None
    except FileNotFoundError:
        return "configuration" if os.environ.get("HEARALONG_PLUGIN_POLICY_PATH") else None
    except OSError, ValueError, TypeError, AttributeError, KeyError, RecursionError:
        return "configuration"


def is_under(path: Path, root: Path) -> bool:
    try:
        path.relative_to(root)
        return True
    except ValueError:
        return False


def resolve_input(path: Path, allowed_roots: tuple[Path, ...]) -> Path:
    resolved = path.resolve(strict=True)
    roots = tuple(root.resolve(strict=True) for root in allowed_roots)
    if not any(is_under(resolved, root) for root in roots):
        raise PreparationError(f"Input is outside the read-only media roots: {path}")
    if not resolved.is_file():
        raise PreparationError(f"Input is not a file: {path}")
    return resolved


def canonical_source(video: Path, mappings: tuple[MediaMapping, ...]) -> tuple[str, str, Path]:
    candidate = video.resolve(strict=True)
    for _, normal_root, canonical_root, _, _, output_group, _ in mappings:
        root = normal_root.resolve(strict=True)
        if is_under(candidate, root):
            relative = candidate.relative_to(root)
            return (canonical_root / relative).as_posix(), output_group, relative
    raise PreparationError(f"Normal source is outside a configured media root: {video}")


def source_details(source_path: str, mappings: tuple[MediaMapping, ...]) -> tuple[str, PurePosixPath]:
    source = PurePosixPath(source_path)
    if not source.is_absolute() or ".." in source.parts:
        raise PreparationError("Canonical source path is invalid.")
    for _, _, canonical_root, _, _, _, media_type in sorted(
        mappings, key=lambda mapping: len(mapping[2].parts), reverse=True
    ):
        canonical = PurePosixPath(canonical_root.as_posix())
        try:
            return media_type, source.relative_to(canonical)
        except ValueError:
            continue
    raise PreparationError(f"Canonical source is outside configured media roots: {source_path}")


def contained_file(candidate: Path, root: Path) -> bool:
    try:
        return candidate.is_file() and candidate.resolve(strict=True).is_relative_to(root.resolve(strict=True))
    except OSError, RuntimeError, ValueError:
        return False


def discover_overlay_pairs(overlay_root: Path, normal_root: Path, companion_host_root: Path, companion_root: Path):
    if not overlay_root.is_dir():
        return
    for link in overlay_root.rglob("*"):
        if not link.is_symlink() or link.suffix.lower() not in MEDIA_EXTENSIONS:
            continue
        target = Path(os.readlink(link))
        if not target.is_absolute() or ".." in target.parts or not is_under(target, companion_host_root):
            continue
        normal = normal_root / link.relative_to(overlay_root)
        companion_source = companion_root / target.relative_to(companion_host_root)
        if contained_file(normal, normal_root) and contained_file(companion_source, companion_root):
            yield normal, companion_source


def discover_relative_pairs(normal_root: Path, companion_root: Path):
    if not companion_root.is_dir() or not normal_root.is_dir():
        return
    for companion in companion_root.rglob("*"):
        if companion.suffix.lower() not in MEDIA_EXTENSIONS or companion.is_symlink() or not companion.is_file():
            continue
        normal = normal_root / companion.relative_to(companion_root)
        if normal.is_symlink() or not normal.is_file():
            continue
        if normal.resolve().is_relative_to(normal_root.resolve()) and companion.resolve().is_relative_to(
            companion_root.resolve()
        ):
            yield normal, companion


def discover_pairs(mappings: tuple[MediaMapping, ...]) -> list[tuple[Path, Path]]:
    pairs: dict[Path, tuple[Path, Path]] = {}
    roots = {mapping[1]: mapping[1].resolve() for mapping in mappings}
    for overlay_root, normal_root, _, companion_host_root, companion_root, _, _ in mappings:
        # A nested mapping owns that subtree, even where the parent overlay also
        # has a match. Do not process the same title using the parent's companion.
        nested = tuple(
            real
            for root, real in roots.items()
            if root != normal_root and real != roots[normal_root] and is_under(real, roots[normal_root])
        )
        discovered = dict(discover_overlay_pairs(overlay_root, normal_root, companion_host_root, companion_root))
        if os.environ.get("HEARALONG_PAIR_RELATIVE_PATHS") == "1" and os.environ.get("HEARALONG_PREPARE_ONLY") == "1":
            for normal, companion in discover_relative_pairs(normal_root, companion_root):
                discovered.setdefault(normal, companion)
        for normal, companion_source in discovered.items():
            resolved = normal.resolve()
            if not any(is_under(resolved, root) for root in nested):
                pairs.setdefault(resolved, (normal, companion_source))
    handoff = os.environ.get("HEARALONG_ARR_PAIR_DB")
    if handoff and os.environ.get("HEARALONG_PREPARE_ONLY") == "1":
        from imported_pairs import imported_pairs

        for normal, companion in imported_pairs(Path(handoff), mappings, MEDIA_EXTENSIONS):
            pairs.setdefault(normal.resolve(), (normal, companion))
    return sorted(pairs.values(), key=lambda pair: str(pair[0]).casefold())
