import os
import sqlite3
import tempfile
import unittest
from contextlib import closing
from pathlib import Path
from unittest.mock import patch

import arr_catalog
import arr_inventory as inventory


class InventoryTests(unittest.TestCase):
    def test_default_does_not_read_arr_or_create_state(self):
        with patch.dict(os.environ, {}, clear=True), patch.object(inventory, "load_manifest") as manifest:
            self.assertEqual(inventory.inventory_options(), (False, False))
            self.assertEqual(inventory.run_inventory(ongoing=False, backfill=False), {})
            manifest.assert_not_called()

    def test_flags_are_independent_and_do_not_need_search_permission(self):
        for option, expected in (("MONITOR", (True, False)), ("BACKFILL", (False, True))):
            with patch.dict(os.environ, {f"HEARALONG_COMPANION_{option}": "1"}, clear=True):
                self.assertEqual(inventory.inventory_options(), expected)

    def test_restart_resumes_baseline_and_backfill_covers_all_ids_without_a_list(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "inventory.sqlite"
            with closing(inventory.open_inventory(path)) as db:
                inventory.initialize(db)
                self.assertTrue(
                    inventory.save_batch(
                        db, "movie", "pin", 0, 0, [("tmdb:1", "title-not-added", "First (2026)")], 1, False, True, True
                    )
                )
            with closing(inventory.open_inventory(path)) as db:
                self.assertEqual(inventory.read_cursor(db, "movie", "pin"), (1, 0))
                inventory.save_batch(
                    db,
                    "movie",
                    "pin",
                    1,
                    0,
                    [("tmdb:3", "missing", ""), ("tmdb:4", "ineligible", "")],
                    0,
                    True,
                    True,
                    True,
                )
                self.assertEqual(inventory.report(path, "", 100, "ongoing"), [])
                self.assertEqual(
                    [row["identity"] for row in inventory.report(path, "", 100, "backfill")], ["tmdb:1", "tmdb:3"]
                )
                self.assertEqual(
                    [row["identity"] for row in inventory.report(path, "tmdb:1", 1, "backfill")], ["tmdb:3"]
                )
                inventory.save_batch(
                    db,
                    "movie",
                    "pin",
                    0,
                    1,
                    [
                        ("tmdb:1", "title-not-added", "First (2026)"),
                        ("tmdb:2", "missing", ""),
                        ("tmdb:3", "imported", ""),
                        ("tmdb:4", "missing", ""),
                    ],
                    0,
                    True,
                    True,
                    True,
                )
                self.assertEqual(
                    [row["identity"] for row in inventory.report(path, "", 100, "ongoing")], ["tmdb:2", "tmdb:4"]
                )
                with self.assertRaisesRegex(ValueError, "binding changed"):
                    inventory.read_cursor(db, "movie", "new-pin")

    def test_catalog_pass_uses_only_get_and_matches_episodes_by_coordinates(self):
        roots = {role: f"/library/{role}" for role in ("primary_sonarr", "ad_sonarr")}
        bindings = {role: ("", "", root, None, "", "fixture") for role, root in roots.items()}
        responses = {
            ("primary_sonarr", "series"): [
                {
                    "tvdbId": 11,
                    "id": 3,
                    "title": "Fixture Series",
                    "path": roots["primary_sonarr"] + "/title",
                    "monitored": True,
                },
                {"tvdbId": 12, "id": 4, "path": roots["primary_sonarr"] + "/other", "monitored": True},
            ],
            ("ad_sonarr", "series"): [
                {"tvdbId": 11, "id": 5, "path": roots["ad_sonarr"] + "/different-name", "monitored": True},
            ],
        }

        def api(role, endpoint, resource, method, *, query, **kwargs):
            self.assertEqual(method, "GET")
            self.assertIn(resource, {"series", "episode"})
            if resource == "series":
                return responses[(role, resource)]
            series_id = query["seriesId"]
            return [
                {
                    "seriesId": series_id,
                    "seasonNumber": 1,
                    "episodeNumber": 2,
                    "episodeFileId": 20 if role == "primary_sonarr" else 0,
                    "monitored": True,
                }
            ]

        with (
            patch.object(arr_catalog, "verify_remote"),
            patch.object(arr_catalog, "_request_api", side_effect=api) as network,
        ):
            with closing(sqlite3.connect(":memory:")) as db:
                inventory.initialize(db)
                view = inventory.inventory_sweep.read_slice(db, arr_catalog.Catalog(bindings, "series"), "pin", 0)
                rows, cursor, done = view.rows, view.next_cursor, view.state == "complete"
            self.assertEqual(
                rows, [("tvdb:11:1:2", "missing", "Fixture Series · S01E02"), ("tvdb:12:1:2", "title-not-added", "")]
            )
            self.assertEqual((cursor, done), (0, True))
            self.assertEqual(network.call_count, 5)
