"""Title-level sync decisions. No searches, individual episode changes or removals."""

import os
from pathlib import Path

from aligned_artifacts import ready_audio_path
from arr_catalog import positive_id
from arr_topology import canonical_absolute
from ready_index import read_bounded_receipt


def has_prepared_audio(catalog, title):
    """Conservatively protect a title folder with any usable prepared track.

    A single series flag cannot express exceptions for individual episodes.
    Only inspect folders about to be added or re-enabled; never hash media.
    """
    from prepare import MAPPINGS, OUTPUT_ROOT

    _, _, root, local, *_ = catalog.bindings[catalog.primary]
    source = local / canonical_absolute(title["path"]).relative_to(root)
    for mapping in MAPPINGS:
        if not source.is_relative_to(mapping.primary_root):
            continue
        folder = OUTPUT_ROOT / mapping.output_group / source.relative_to(mapping.primary_root)
        if folder.is_symlink() or folder.resolve() != folder:
            raise ValueError("Linked preparation output.")
        try:
            folder.stat()
        except FileNotFoundError:
            continue

        def unavailable(error):
            raise error

        for directory, _, files in os.walk(folder, onerror=unavailable):
            for name in files:
                if name.endswith(".hearalong.json"):
                    receipt = Path(directory) / name
                    if ready_audio_path(receipt, read_bounded_receipt(receipt)):
                        return True
    return False


def validate_title(catalog, role, title):
    catalog.validate_path(role, title)
    if not positive_id(title.get("id")) or type(title.get("monitored")) is not bool:
        raise ValueError("Invalid catalog record.")


def decide(catalog, row, primary, companion, excluded, ongoing):
    """Only follow flags we set or observed matching on an initial monitored pair."""
    if primary["id"] != row["source"]:
        return "protected"
    if row["external"] in excluded:
        return "protected" if row["state"] in ("adding", "changing", "held") else "excluded"
    if companion:
        validate_title(catalog, catalog.companion, companion)
    if row["remote"] is not None and (not companion or row["remote"] != companion["id"]):
        return "protected"  # Removed or replaced in the companion, not ours to restore.
    if row["state"] == "held":
        return "protected" if companion and companion["monitored"] == row["expected"] else "held"
    if row["state"] in ("adding", "changing"):
        if companion and companion["monitored"] == row["expected"]:
            if row["state"] == "adding" and (
                not positive_id(row["profile"])
                or not positive_id(companion.get("qualityProfileId"))
                or companion["qualityProfileId"] != row["profile"]
            ):
                return "protected"  # Never adopt a manually added title under another profile.
            return "recovered"
        # A lost response cannot tell us whether an operator intervened.
        return "held"
    desired = primary["monitored"]
    if not companion:
        if has_prepared_audio(catalog, primary):
            return "protected"
        return "add"
    current = companion["monitored"]
    if row["remote"] is None:
        return "follow" if current and desired else "protected"
    if current != row["expected"]:
        return "protected"
    if not ongoing or desired == current:
        return "follow"
    if desired and has_prepared_audio(catalog, primary):
        return "protected"
    return "update"
