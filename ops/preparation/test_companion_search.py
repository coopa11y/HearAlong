import json
import os
import sqlite3
import tempfile
import unittest
from contextlib import closing
from hashlib import sha256
from pathlib import Path
from unittest.mock import patch

import arr_client
import companion_search as search
from imported_pairs import imported_pairs


def companion_binding(endpoint):
    return (endpoint, sha256(b"unused").hexdigest(), "/media", None, "", "unused")


class CompanionSearchTests(unittest.TestCase):
    def test_cli_release_refuses_a_live_or_potentially_sent_search(self):
        path = Path(self.enterContext(tempfile.TemporaryDirectory())) / "search.sqlite"
        journal = search.journal
        with journal.submission_guard(path):
            journal.reserve(path, "tmdb:1", "pin", 1)
            with self.assertRaises(journal.SearchHeld):
                journal.release_cli_reservation(path, "tmdb:1")
        journal.release_cli_reservation(path, "tmdb:1")
        journal.reserve(path, "tmdb:1", "pin", 1)
        journal.mark_dispatching(path, "tmdb:1")
        with self.assertRaises(journal.SearchHeld):
            journal.release_cli_reservation(path, "tmdb:1")
        self.assertTrue(journal.exists(path, "tmdb:1", for_submission=True))

    def test_disabled_search_never_reads_bindings_or_opens_network(self):
        with (
            patch.object(search, "companion_search_enabled", return_value=False),
            patch.object(search, "read_manifest_bindings") as bindings,
            patch.object(search, "_request_api") as network,
            self.assertRaisesRegex(RuntimeError, "disabled"),
        ):
            search.submit({}, Path("unused"), "movie", 90)
        bindings.assert_not_called()
        network.assert_not_called()

    def test_ambiguous_response_cannot_submit_twice_after_restart(self):
        binding = {"ad_sonarr": companion_binding("https://ad.invalid:443")}
        with tempfile.TemporaryDirectory() as tmp:
            database = Path(tmp) / "state.sqlite"
            with (
                patch.object(search, "companion_search_enabled", return_value=True),
                patch.object(search, "read_manifest_bindings", return_value=binding),
                patch.object(search, "verify_target", return_value=("ad_sonarr", 17, "scope", "records")),
                patch.object(search.journal, "binding_pin", return_value="test-pin"),
                patch.dict(os.environ, {"AD_SONARR_ALLOWED_ENDPOINTS": "https://ad.invalid"}),
                patch.object(arr_client.ARR_OPENER, "open", side_effect=TimeoutError("lost response")) as post,
            ):
                with self.assertRaises(TimeoutError):
                    search.submit({}, database, "episode", 90, 0, 2)
                with self.assertRaisesRegex(RuntimeError, "already reserved"):
                    search.submit({}, database, "episode", 90, 0, 2)
            post.assert_called_once()
            request = post.call_args.args[0]
            self.assertEqual(request.full_url, "https://ad.invalid:443/api/v3/command")
            self.assertEqual(request.get_method(), "POST")
            self.assertEqual(json.loads(request.data), {"name": "EpisodeSearch", "episodeIds": [17]})
            self.assertFalse(search.journal.cancel_unsent(database, "tvdb:90:0:2"))
            with closing(sqlite3.connect(database)) as db:
                self.assertEqual(
                    db.execute("SELECT identity, command_id FROM submitted").fetchall(), [("tvdb:90:0:2", None)]
                )

    def test_plugin_disabled_after_preflight_allows_only_fresh_confirmation_on_approved_alias(self):
        binding = {"ad_radarr": companion_binding("https://alternate.invalid:443/radarr")}
        env = {
            "HEARALONG_CONTROLLER_ONLY": "1",
            "HEARALONG_COMPANION_SEARCH": "1",
            "AD_RADARR_ALLOWED_ENDPOINTS": "https://alternate.invalid/radarr",
        }
        with (
            tempfile.TemporaryDirectory() as folder,
            patch.dict(os.environ, env, clear=True),
            patch.object(search, "plugin_enabled", side_effect=[True, False, True, True]),
            patch.object(search, "read_manifest_bindings", return_value=binding),
            patch.object(search, "verify_target", side_effect=[("ad_radarr", i, "scope", "records") for i in (17, 18)]),
            patch.object(search.journal, "binding_pin", side_effect=["old", "old", "fresh", "fresh"]),
            patch.object(arr_client.ARR_OPENER, "open") as network,
        ):
            db = Path(folder) / "state.sqlite"
            with self.assertRaisesRegex(search.NotSubmitted, "disabled"):
                search.submit({}, db, "movie", 90, expected_pin="old")
            network.assert_not_called()
            self.assertEqual(search.journal.pending(db), [])
            network.return_value.__enter__.return_value.read.return_value = b'{"id":33}'
            result = search.submit({}, db, "movie", 90, expected_pin="fresh")
            self.assertEqual(result["commandId"], 33)
            self.assertEqual(search.journal.check_binding(db, "tmdb:90", "fresh").record, 18)
            with self.assertRaisesRegex(RuntimeError, "already reserved"):
                search.submit({}, db, "movie", 90)
            network.assert_called_once()
            request = network.call_args.args[0]
            self.assertEqual(request.full_url, "https://alternate.invalid:443/radarr/api/v3/command")
            self.assertEqual(json.loads(request.data), {"name": "MoviesSearch", "movieIds": [18]})

    def test_unapproved_subpath_or_stale_key_stops_before_dispatch(self):
        approved = "https://alternate.invalid:443/approved"
        valid = companion_binding(approved)
        cases = [companion_binding(approved + "-other"), (*valid[:-1], "changed")]
        with (
            tempfile.TemporaryDirectory() as folder,
            patch.dict(os.environ, {"AD_RADARR_ALLOWED_ENDPOINTS": approved}),
            patch.object(search, "companion_search_enabled", return_value=True),
            patch.object(search, "verify_target", return_value=("ad_radarr", 17, "scope", "records")),
            patch.object(search.journal, "binding_pin", return_value="pin"),
            patch.object(arr_client.ARR_OPENER, "open") as network,
        ):
            db = Path(folder) / "state.sqlite"
            for binding in cases:
                with (
                    patch.object(search, "read_manifest_bindings", return_value={"ad_radarr": binding}),
                    self.assertRaises(search.NotSubmitted),
                ):
                    search.submit({}, db, "movie", 90)
                self.assertFalse(search.journal.exists(db, "tmdb:90", for_submission=True))
            network.assert_not_called()

    def test_only_one_new_claim_after_cancellation_and_never_after_uncertain_submission(self):
        with tempfile.TemporaryDirectory() as folder:
            db = Path(folder) / "state.sqlite"
            identity = "tmdb:67"
            search.journal.reserve(db, identity, "pin", 1)
            self.assertTrue(search.journal.cancel_unsent(db, identity))
            search.journal.reserve(db, identity, "next", 2)
            with self.assertRaises(search.journal.SearchHeld):
                search.journal.reserve(db, identity, "racer", 3)
            search.journal.mark_dispatching(db, identity)
            search.journal.defer(db, identity, held=True)
            self.assertFalse(search.journal.cancel_unsent(db, identity))
            with self.assertRaises(search.journal.SearchHeld):
                search.journal.reserve(db, identity, "next", 2)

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
            self.assertEqual(search.journal.check_binding(db, "tmdb:10", "pinned").record, 1)

            def collect(_, state, kind, number):
                if number == 11:
                    raise search.ImportPending("not ready")
                if number == 12:
                    raise search.journal.SearchHeld("different binding")
                search.journal.complete(
                    state,
                    f"tmdb:{number}",
                    kind,
                    "one.mkv",
                    "two.mkv",
                    pin="pinned",
                    binding=("v1:" + "a" * 64, "one", "two"),
                    reservation=search.journal.check_binding(state, f"tmdb:{number}", "pinned"),
                )

            with (
                patch.object(search, "collect", side_effect=collect) as checked,
                patch.object(search, "submit") as submit,
            ):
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
            with (
                patch.object(search, "companion_search_enabled", return_value=True),
                patch.object(search, "read_manifest_bindings", return_value={}),
                patch.object(search, "verify_target", return_value=("ad_radarr", 17, "scope", "records")),
                patch.object(search.journal, "binding_pin", side_effect=["original", "changed"]),
                patch.object(arr_client.ARR_OPENER, "open") as network,
                self.assertRaisesRegex(search.NotSubmitted, "changed before search"),
            ):
                search.submit({}, db, "movie", 90)
            network.assert_not_called()
            with self.assertRaisesRegex(RuntimeError, "stopped before submission"):
                search.journal.check_binding(db, "tmdb:90", "original")
            self.assertEqual(search.journal.pending(db), [])

    def test_controller_rejects_binding_changed_since_ui_confirmation(self):
        with tempfile.TemporaryDirectory() as tmp:
            db = Path(tmp) / "state.sqlite"
            with (
                patch.object(search, "companion_search_enabled", return_value=True),
                patch.object(search, "read_manifest_bindings", return_value={}),
                patch.object(search.journal, "binding_pin", return_value="changed"),
                patch.object(search, "verify_target") as verify,
                patch.object(search, "_request_api") as network,
                self.assertRaisesRegex(RuntimeError, "changed after confirmation"),
            ):
                search.submit({}, db, "movie", 90, expected_pin="original")
            verify.assert_not_called()
            network.assert_not_called()
            self.assertFalse(db.exists())

    def test_raw_transport_refuses_primary_broad_and_non_search_writes(self):
        tries = [
            ("ad_radarr", "command", "POST", {"name": "MoviesSearch", "movieIds": [1]}),
            ("primary_radarr", "command", "POST", {"name": "MoviesSearch", "movieIds": [1]}),
            ("ad_radarr", "command", "POST", {"name": "MissingMoviesSearch"}),
            ("ad_sonarr", "command", "POST", {"name": "EpisodeSearch", "episodeIds": [1, 2]}),
            ("ad_sonarr", "history/failed/8", "POST", None),
            ("ad_radarr", "moviefile/1", "DELETE", None),
        ]
        with (
            patch.dict(os.environ, {"HEARALONG_COMPANION_SEARCH": "1", "HEARALONG_CONTROLLER_ONLY": "1"}),
            patch.dict(arr_client.ARRS, {"ad_radarr": ("https://arr.invalid", "unused")}),
            patch.object(arr_client.ARR_OPENER, "open") as network,
        ):
            for role, path, method, body in tries:
                with self.subTest(role=role, path=path), self.assertRaisesRegex(RuntimeError, "read-only"):
                    arr_client._request_api(role, "https://arr.invalid", path, method, body, credential="unused")
            network.assert_not_called()

    def test_search_contract_refuses_primary_invalid_ids_and_untrusted_http(self):
        env = {
            "HEARALONG_COMPANION_SEARCH": "1",
            "HEARALONG_CONTROLLER_ONLY": "1",
            "AD_RADARR_ALLOWED_ENDPOINTS": "http://alias.invalid:7878",
        }
        binding = companion_binding("http://alias.invalid:7878")
        with patch.dict(os.environ, env, clear=True):
            for role, target in (("primary_radarr", 1), ("ad_radarr", True), ("ad_radarr", [1, 2]), ("ad_radarr", 0)):
                with self.assertRaisesRegex(ValueError, "one verified companion"):
                    search._search_request(role, binding, target)
            with self.assertRaisesRegex(RuntimeError, "HTTPS"):
                search._search_request("ad_radarr", binding, 1)
            os.environ["HEARALONG_PREPARE_ONLY"] = "1"
            with self.assertRaisesRegex(RuntimeError, "disabled"):
                search._search_request("ad_radarr", binding, 1)

    def test_unmonitored_primary_blocks_dispatch_before_reservation(self):
        for kind, title, file in (("movie", False, False), ("episode", False, True), ("episode", True, False)):
            rows = ("primary", "companion", ({"monitored": title}, {"monitored": file}), ({}, {}))
            with (
                patch.object(search, "bound_titles", return_value=rows),
                self.assertRaisesRegex(RuntimeError, "monitoring"),
            ):
                search.verify_target({}, kind, 90, 1, 2)

    def test_existing_companion_or_upgrade_profile_fails_closed(self):
        bindings = {"primary_radarr": ("", "", "/media", None, "", ""), "ad_radarr": ("", "", "/media", None, "", "")}
        primary = {"id": 1, "hasFile": True, "monitored": True}
        missing = {"id": 8, "hasFile": False, "monitored": True, "qualityProfileId": 2}
        existing = {**missing, "hasFile": True}
        with patch.object(search, "verify_remote"):
            with (
                patch.object(search, "fetch_title", side_effect=[(primary, primary), (existing, existing)]),
                self.assertRaisesRegex(RuntimeError, "missing companion"),
            ):
                search.verify_target(bindings, "movie", 90, None, None)
            with (
                patch.object(search, "fetch_title", side_effect=[(primary, primary), (missing, missing)]),
                patch.object(search, "remote_call", return_value={"id": 2, "upgradeAllowed": True}),
                self.assertRaisesRegex(RuntimeError, "upgrades disabled"),
            ):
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
                db.execute("CREATE TABLE import_bindings (kind TEXT PRIMARY KEY, scope TEXT)")
                scope = "v1:" + "a" * 64
                db.executemany("INSERT INTO import_bindings VALUES (?, ?)", [("movie", scope), ("episode", scope)])
                db.execute(
                    "CREATE TABLE imported (kind TEXT, primary_rel TEXT, companion_rel TEXT, "
                    "scope TEXT, primary_root TEXT, companion_root TEXT)"
                )
                db.executemany(
                    "INSERT INTO imported(kind,primary_rel,companion_rel) VALUES ('episode',?,?)",
                    ((left.name, right.name) for _ in range(10_001)),
                )
                db.executemany(
                    "INSERT INTO imported(kind,primary_rel,companion_rel) VALUES (?, ?, ?)",
                    [
                        ("movie", left.name, right.name),
                        ("movie", "../two/companion.mkv", right.name),
                        ("movie", left.name, "/unmapped/companion.mkv"),
                        ("episode", left.name, right.name),
                    ],
                )
                db.execute("UPDATE imported SET scope=?", (scope,))
                markers = [f"hearalong-identity-{i:032x}" for i in (1, 2)]
                (primary / markers[0]).mkdir()
                (companion / markers[1]).mkdir()
                db.execute(
                    "UPDATE imported SET primary_root=?,companion_root=? WHERE kind='movie'",
                    (
                        search.journal.mount_identity(primary, markers[0]),
                        search.journal.mount_identity(companion, markers[1]),
                    ),
                )
            mappings = [(None, primary, None, None, companion, None, "movie")]
            self.assertEqual(imported_pairs(database, mappings, {".mkv"}), [(left, right)])
            self.assertEqual(imported_pairs(database, mappings * 2, {".mkv"}), [])
