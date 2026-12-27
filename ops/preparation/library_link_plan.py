"""Compute library links without modifying files or Arr."""

import os
from pathlib import Path

from arr_catalog import Catalog, episode_identity, positive_id, row_index
from arr_topology import canonical_absolute


def primary_tree(root):
    for directory, folders, files in os.walk(root, followlinks=False):
        folders[:] = [name for name in folders if not (Path(directory) / name).is_symlink()]
        for name in files:
            path = Path(directory) / name
            if not path.is_symlink() and path.is_file():
                yield path.relative_to(root)


def verified_relative(binding, title, file):
    match file:
        case dict():
            candidate = file.get("path")
        case _:
            raise ValueError("Arr did not include the imported file record.")
    root, local = Path(binding[2]), binding[3]
    folder = Path(canonical_absolute(title.get("path")))
    if not candidate:
        relative = file.get("relativePath")
        if not isinstance(relative, str) or not relative or relative.startswith("/"):
            raise ValueError("Invalid Arr file location.")
        candidate = f"{folder}/{relative}"
    path = Path(canonical_absolute(candidate))
    if not folder.is_relative_to(root) or not path.is_relative_to(folder) or path == folder or folder == root:
        raise ValueError("Arr file is outside the bound title folder.")
    relative = path.relative_to(root)
    actual = local / relative
    if not actual.is_file() or actual.resolve(strict=True) != actual:
        raise ValueError("An Arr import is unavailable on the bound mount.")
    return relative


def episode_files(catalog, role, title):
    if title is None:
        return {}
    series = title.get("id")
    if not positive_id(series):
        raise ValueError("Invalid Arr series record.")
    episodes = catalog.get(role, "episode", {"seriesId": series, "includeEpisodeFile": "true"})
    indexed = row_index(episodes, lambda row: episode_identity(row, series))
    return {
        coordinate: verified_relative(catalog.bindings[role], title, row.get("episodeFile"))
        for coordinate, row in indexed.items()
        if row.get("hasFile") is True
    }


def enrich_movies(catalog, primary, companion, mapping, desired):
    for external_id, movie in primary.items():
        other = companion.get(external_id)
        if movie.get("hasFile") is not True or not other or other.get("hasFile") is not True:
            continue
        left = verified_relative(catalog.bindings[catalog.primary], movie, movie.get("movieFile"))
        right = verified_relative(catalog.bindings[catalog.companion], other, other.get("movieFile"))
        desired[left] = mapping.companion_canonical / right


def enrich_series(catalog, primary, companion, mapping, desired):
    for external_id, other in companion.items():
        title = primary.get(external_id)
        if title is None or not (other.get("statistics") or {}).get("episodeFileCount"):
            continue
        right = episode_files(catalog, catalog.companion, other)
        if not right:
            continue
        left = episode_files(catalog, catalog.primary, title)
        for coordinate, relative in left.items():
            if coordinate in right:
                desired[relative] = mapping.companion_canonical / right[coordinate]


def plan_library_links(bindings, mapping):
    catalog = Catalog(bindings, mapping.media_type)
    if bindings[catalog.primary][3] != mapping.primary_root or bindings[catalog.companion][3] != mapping.companion_root:
        raise ValueError("Library link source mounts differ from the Arr bindings.")
    desired = {relative: mapping.primary_canonical / relative for relative in primary_tree(mapping.primary_root)}
    primary, companion = catalog.titles(catalog.primary), catalog.titles(catalog.companion)
    enrich = enrich_movies if mapping.media_type == "movie" else enrich_series
    enrich(catalog, primary, companion, mapping, desired)
    return desired
