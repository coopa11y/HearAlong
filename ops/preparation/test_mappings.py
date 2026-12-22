"""Regression tests for deployment-configured companion preparation path mappings."""

from __future__ import annotations

import json
import os
import unittest
from pathlib import Path, PurePosixPath
from tempfile import TemporaryDirectory
from unittest.mock import patch

TEST_MAPPINGS = [
    {
        "overlayPath": "/overlay/movies",
        "normalPath": "/media/movies",
        "canonicalPath": "/library/movies",
        "companionCanonicalPath": "/library/movies-ad",
        "companionPath": "/media/movies-ad",
        "outputGroup": "Movies",
        "mediaType": "movie",
    },
    {
        "overlayPath": "/overlay/tv",
        "normalPath": "/media/tv",
        "canonicalPath": "/library/tv",
        "companionCanonicalPath": "/library/tv-ad",
        "companionPath": "/media/tv-ad",
        "outputGroup": "TV",
        "mediaType": "series",
    },
]
os.environ["HEARALONG_PREPARATION_MAPPINGS"] = json.dumps(TEST_MAPPINGS)

from preparation_mappings import discover_overlay_pairs, mapping_error
from prepare import PreparationError, discover_pairs, load_mappings, source_details


class MappingTests(unittest.TestCase):
    def test_preflight_compares_each_field_without_granting_new_roots(self) -> None:
        with (
            TemporaryDirectory() as folder,
            patch.dict(os.environ, {"HEARALONG_PREPARATION_MAPPINGS": json.dumps(TEST_MAPPINGS)}),
        ):
            mappings = load_mappings()
            policy = Path(folder) / "policy.json"
            for field in [None, *TEST_MAPPINGS[0]]:
                with self.subTest(field=field):
                    rows = list(reversed(TEST_MAPPINGS))
                    if field:
                        rows[1] = {**rows[1], field: "/not-an-authorized-root"}
                    policy.write_text(json.dumps({"preparation": {"mappings": rows}}))
                    self.assertEqual(mapping_error(mappings, policy), field)
                    self.assertEqual(mappings, load_mappings())

    def test_legacy_movies_and_series_paths_and_groups(self) -> None:
        with patch.dict(os.environ, {"HEARALONG_ADSYNC_MAPPINGS": json.dumps(TEST_MAPPINGS)}, clear=True):
            self.assertEqual(
                [
                    (m.primary_root.as_posix(), m.companion_root.as_posix(), m.output_group, m.media_type)
                    for m in load_mappings()
                ],
                [
                    ("/media/movies", "/media/movies-ad", "Movies", "movie"),
                    ("/media/tv", "/media/tv-ad", "TV", "series"),
                ],
            )
            os.environ["HEARALONG_PREPARATION_MAPPINGS"] = json.dumps([{**TEST_MAPPINGS[0], "outputGroup": "New"}])
            self.assertEqual([mapping.output_group for mapping in load_mappings()], ["New"])
            os.environ["HEARALONG_PREPARATION_MAPPINGS"] = ""
            with self.assertRaisesRegex(RuntimeError, "valid JSON"):
                load_mappings()

    def test_invalid_explicit_value_does_not_discover_default_roots(self) -> None:
        for name in ("HEARALONG_PREPARATION_MAPPINGS", "HEARALONG_ADSYNC_MAPPINGS"):
            for invalid in ("", "{broken", "{}", "[]", json.dumps([TEST_MAPPINGS[0], 1])):
                with (
                    self.subTest(name=name, invalid=invalid),
                    patch.dict(os.environ, {name: invalid}, clear=True),
                    self.assertRaises(RuntimeError),
                ):
                    load_mappings()

    @unittest.skipUnless(os.name == "posix", "worker mount and symlink behavior")
    def test_overlay_cannot_discover_symlink_target_outside_approved_root(self) -> None:
        with TemporaryDirectory() as root:
            base = Path(root)
            overlay, normal, companion = (base / name for name in ("overlay", "normal", "companion"))
            for directory in (overlay, normal, companion):
                directory.mkdir()
            (normal / "Film.mkv").touch()
            (base / "Outside.mkv").touch()
            (companion / "Film.mkv").symlink_to(base / "Outside.mkv")
            (overlay / "Film.mkv").symlink_to("/host/companion/Film.mkv")
            self.assertEqual(list(discover_overlay_pairs(overlay, normal, Path("/host/companion"), companion)), [])
            self.assertTrue((base / "Outside.mkv").is_file())

    def test_relative_discovery_is_exact_and_preparation_only(self) -> None:
        with TemporaryDirectory() as root:
            base = Path(root)
            normal, companion = base / "normal", base / "companion"
            for directory in (normal, companion):
                (directory / "Movie").mkdir(parents=True)
                (directory / "Movie" / "Movie.mkv").touch()
            (companion / "Movie" / "Unrelated.mkv").touch()
            settings = {"HEARALONG_PAIR_RELATIVE_PATHS": "1", "HEARALONG_PREPARE_ONLY": "1"}
            mapping = [(base / "empty", normal, normal, companion, companion, "Library", "movie")]
            with patch("prepare.MAPPINGS", mapping), patch.dict(os.environ, settings):
                self.assertEqual(discover_pairs(), [(normal / "Movie/Movie.mkv", companion / "Movie/Movie.mkv")])
                os.environ["HEARALONG_PREPARE_ONLY"] = "0"
                self.assertEqual(discover_pairs(), [])

    def test_source_details_selects_movie_and_series_roots(self) -> None:
        self.assertEqual(
            source_details("/library/movies/Film/Film.mkv"),
            ("movie", PurePosixPath("Film/Film.mkv")),
        )
        self.assertEqual(
            source_details("/library/tv/Show/Season 01/Episode.mkv"),
            ("series", PurePosixPath("Show/Season 01/Episode.mkv")),
        )

    def test_nested_series_mapping_owns_discovery_even_with_a_parent_match(self) -> None:
        with TemporaryDirectory() as root:
            base = Path(root)
            primary = base / "primary"
            film_companion, series_companion = base / "film", base / "series"
            relative = Path("Season 01/Title S01E01.mkv")
            for file in (primary / "tv" / relative, film_companion / "tv" / relative, series_companion / relative):
                file.parent.mkdir(parents=True)
                file.touch()
            mappings = [
                (base / "film-overlay", primary, Path("/catalog"), film_companion, film_companion, "Movies", "movie"),
                (
                    base / "tv-overlay",
                    primary / "tv",
                    Path("/catalog/tv"),
                    series_companion,
                    series_companion,
                    "TV",
                    "series",
                ),
            ]
            with (
                patch("prepare.MAPPINGS", mappings),
                patch.dict(
                    os.environ,
                    {
                        "HEARALONG_PAIR_RELATIVE_PATHS": "1",
                        "HEARALONG_PREPARE_ONLY": "1",
                    },
                ),
            ):
                self.assertEqual(discover_pairs(), [(primary / "tv" / relative, series_companion / relative)])
                self.assertEqual(
                    source_details("/catalog/tv/Season 01/Title S01E01.mkv"),
                    ("series", PurePosixPath(relative.as_posix())),
                )
                (series_companion / relative).unlink()
                self.assertEqual(discover_pairs(), [])

    def test_source_outside_configured_roots_is_rejected(self) -> None:
        with self.assertRaises(PreparationError):
            source_details("/unconfigured/Film.mkv")

    def test_invalid_media_type_is_rejected(self) -> None:
        previous = os.environ["HEARALONG_PREPARATION_MAPPINGS"]
        invalid = [{**TEST_MAPPINGS[0], "mediaType": "music"}]
        os.environ["HEARALONG_PREPARATION_MAPPINGS"] = json.dumps(invalid)
        try:
            with self.assertRaisesRegex(RuntimeError, "movie or series"):
                load_mappings()
        finally:
            os.environ["HEARALONG_PREPARATION_MAPPINGS"] = previous


if __name__ == "__main__":
    unittest.main()
