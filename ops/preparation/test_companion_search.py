from contextlib import closing
import os
from pathlib import Path
import sqlite3
import tempfile
import unittest
from unittest.mock import patch

import test_mappings
import arr_client
import companion_search as search
from imported_pairs import imported_pairs


class CompanionSearchTests(unittest.TestCase):
    def test_disabled_search_never_reads_bindings_or_opens_network(self):
        with (patch.object(search, "companion_search_enabled", return_value=False),
              patch.object(search, "read_manifest_bindings") as bindings,
              patch.object(search, "_request_api") as network):
            with self.assertRaisesRegex(RuntimeError, "disabled"):
                search.submit({}, Path("unused"), "movie", 90)
        bindings.assert_not_called()
        network.assert_not_called()

    def test_ambiguous_response_cannot_submit_twice_after_restart(self):
        binding = {"ad_sonarr": ("https://ad.invalid:443", "", "", None, "", "unused")}
        with tempfile.TemporaryDirectory() as tmp:
            database = Path(tmp) / "state.sqlite"
            with (patch.object(search, "companion_search_enabled", return_value=True),
                  patch.object(search, "read_manifest_bindings", return_value=binding),
                  patch.object(search, "verify_target", return_value=("ad_sonarr", 17)),
                  patch.object(search.journal, "binding_pin", return_value="test-pin"),
                  patch.object(search, "_request_api", side_effect=TimeoutError("lost response")) as post):
                with self.assertRaises(TimeoutError):
                    search.submit({}, database, "episode", 90, 0, 2)
                with self.assertRaisesRegex(RuntimeError, "already reserved"):
                    search.submit({}, database, "episode", 90, 0, 2)
            post.assert_called_once_with("ad_sonarr", "https://ad.invalid:443", "command", "POST",
                                         {"name": "EpisodeSearch", "episodeIds": [17]}, timeout=10, credential="unused")
            with closing(sqlite3.connect(database)) as db:
                self.assertEqual(db.execute("SELECT identity, command_id FROM submitted").fetchall(), [("tvdb:90:0:2", None)])

    def test_resume_only_collects_and_uses_the_original_binding(self):
        with tempfile.TemporaryDirectory() as tmp:
            db = Path(tmp) / "state.sqlite"
            search.journal.reserve(db, "tmdb:10", "pinned", 1)
            search.journal.reserve(db, "tmdb:11", "pinned", 2)
            search.journal.reserve(db, "tmdb:12", "pinned", 3)
            for identity in ("tmdb:10", "tmdb:11", "tmdb:12"):
                search.journal.mark_dispatching(db, identity)
            with self.assertRaisesRegex(RuntimeError, "no matching Arr binding"):
                search.journal.check_binding(db, "tmdb:10", "different")
            self.assertEqual(search.journal.check_binding(db, "tmdb:10", "pinned"), 1)
            def collect(_, state, kind, number):
                if number == 11:
                    raise search.ImportPending("not ready")
                if number == 12:
                    raise search.journal.SearchHeld("different binding")
                search.journal.complete(state, f"tmdb:{number}", kind, "one.mkv", "two.mkv")
            with (patch.object(search, "collect", side_effect=collect) as checked,
                  patch.object(search, "submit") as submit):
                self.assertEqual(search.resume_pending({}, db), {"collected": 1, "pending": 1, "held": 1})
                self.assertEqual(search.resume_pending({}, db), {"collected": 0, "pending": 0, "held": 0})
            self.assertEqual(checked.call_count, 3)
            submit.assert_not_called()

    def test_old_unbound_journal_is_not_replayed_or_adopted(self):
        with tempfile.TemporaryDirectory() as tmp:
            db = Path(tmp) / "state.sqlite"
            with closing(sqlite3.connect(db)) as connection, connection:
                connection.execute("CREATE TABLE submitted (identity TEXT PRIMARY KEY, command_id INTEGER)")
                connection.execute("INSERT INTO submitted VALUES ('tmdb:20', 4)")
            self.assertEqual(search.journal.pending(db), [])
            with self.assertRaisesRegex(RuntimeError, "no matching Arr binding"):
                search.journal.check_binding(db, "tmdb:20", "new")
            with self.assertRaisesRegex(RuntimeError, "already reserved"):
                search.journal.reserve(db, "tmdb:20", "new", 4)

    def test_binding_change_after_reservation_stops_before_post(self):
        with tempfile.TemporaryDirectory() as tmp:
            db = Path(tmp) / "state.sqlite"
            with (patch.object(search, "companion_search_enabled", return_value=True),
                  patch.object(search, "read_manifest_bindings", return_value={}),
                  patch.object(search, "verify_target", return_value=("ad_radarr", 17)),
                  patch.object(search.journal, "binding_pin", side_effect=["original", "changed"]),
                  patch.object(search, "_request_api") as network):
                with self.assertRaisesRegex(RuntimeError, "changed before search"):
                    search.submit({}, db, "movie", 90)
            network.assert_not_called()
            with self.assertRaisesRegex(RuntimeError, "stopped before submission"):
                search.journal.check_binding(db, "tmdb:90", "original")
            self.assertEqual(search.journal.pending(db), [])

    def test_controller_rejects_binding_changed_since_ui_confirmation(self):
        with tempfile.TemporaryDirectory() as tmp:
            db = Path(tmp) / "state.sqlite"
            with (patch.object(search, "companion_search_enabled", return_value=True),
                  patch.object(search, "read_manifest_bindings", return_value={}),
                  patch.object(search.journal, "binding_pin", return_value="changed"),
                  patch.object(search, "verify_target") as verify,
                  patch.object(search, "_request_api") as network):
                with self.assertRaisesRegex(RuntimeError, "changed after confirmation"):
                    search.submit({}, db, "movie", 90, expected_pin="original")
            verify.assert_not_called()
            network.assert_not_called()
            self.assertFalse(db.exists())

    def test_raw_transport_refuses_primary_broad_and_non_search_writes(self):
        tries = [
            ("primary_radarr", "command", "POST", {"name": "MoviesSearch", "movieIds": [1]}),
            ("ad_radarr", "command", "POST", {"name": "MissingMoviesSearch"}),
            ("ad_sonarr", "command", "POST", {"name": "EpisodeSearch", "episodeIds": [1, 2]}),
            ("ad_sonarr", "history/failed/8", "POST", None),
            ("ad_radarr", "moviefile/1", "DELETE", None),
        ]
        with (patch.dict(os.environ, {"HEARALONG_COMPANION_SEARCH": "1", "HEARALONG_CONTROLLER_ONLY": "1"}),
              patch.object(arr_client.ARR_OPENER, "open") as network):
            for role, path, method, body in tries:
                with self.subTest(role=role, path=path), self.assertRaisesRegex(RuntimeError, "read-only"):
                    arr_client._request_api(role, "https://arr.invalid", path, method, body, credential="unused")
            network.assert_not_called()

    def test_existing_companion_or_upgrade_profile_fails_closed(self):
        bindings = {"primary_radarr": ("", "", "/media", None, "", ""), "ad_radarr": ("", "", "/media", None, "", "")}
        primary = {"id": 1, "hasFile": True}
        missing = {"id": 8, "hasFile": False, "monitored": True, "qualityProfileId": 2}
        existing = {**missing, "hasFile": True}
        with patch.object(search, "verify_remote"):
            with patch.object(search, "fetch_title", side_effect=[(primary, primary), (existing, existing)]):
                with self.assertRaisesRegex(RuntimeError, "missing companion"):
                    search.verify_target(bindings, "movie", 90, None, None)
            with (patch.object(search, "fetch_title", side_effect=[(primary, primary), (missing, missing)]),
                  patch.object(search, "remote_call", return_value={"id": 2, "upgradeAllowed": True})):
                with self.assertRaisesRegex(RuntimeError, "upgrades disabled"):
                    search.verify_target(bindings, "movie", 90, None, None)

    def test_import_handoff_only_pairs_files_inside_distinct_mapped_roots(self):
        with tempfile.TemporaryDirectory() as tmp:
            folder = Path(tmp).resolve()
            primary, companion = folder / "one", folder / "two"
            primary.mkdir()
            companion.mkdir()
            left, right = primary / "primary.mkv", companion / "companion.mkv"
            left.touch()
            right.touch()
            database = folder / "handoff.sqlite"
            with closing(sqlite3.connect(database)) as db, db:
                db.execute("CREATE TABLE imported (kind TEXT, primary_rel TEXT, companion_rel TEXT)")
                db.executemany("INSERT INTO imported VALUES (?, ?, ?)", [
                    ("movie", left.name, right.name),
                    ("movie", "../two/companion.mkv", right.name),
                    ("movie", left.name, "/unmapped/companion.mkv"),
                    ("episode", left.name, right.name),
                ])
            mappings = [(None, primary, None, None, companion, None, "movie")]
            self.assertEqual(imported_pairs(database, mappings, {".mkv"}), [(left, right)])
            self.assertEqual(imported_pairs(database, mappings * 2, {".mkv"}), [])
