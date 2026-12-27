"""Synthetic v3 responses only. No indexer, provider, or download client is contacted."""

import json
import os
import sqlite3
import unittest
from contextlib import closing
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch

from test_mappings import TEST_MAPPINGS

os.environ["HEARALONG_PREPARATION_MAPPINGS"] = json.dumps(TEST_MAPPINGS)
import companion_search as search
import prepare
import schedule_arr as checks
from arr_client import ArrApiError
from test_companion_search import companion_binding
from test_ready_index import ready_publication


def page(*records, total=None):
    return {
        "page": 1,
        "pageSize": 1,
        "totalRecords": len(records) if total is None else total,
        "records": list(records),
        "sortKey": "date",
        "sortDirection": "descending",
    }


class ScheduleArrTests(unittest.TestCase):
    def setUp(self):
        self.root = Path(self.enterContext(TemporaryDirectory())).resolve()
        self.bindings = {}
        mappings = []
        for kind in ("movie", "episode"):
            left, right = search.target_roles(kind)
            for role in (left, right):
                local = self.root / role
                (local / "Title").mkdir(parents=True)
                self.bindings[role] = (f"https://{role}.invalid", "", "/media", local, "", "unused")
            mappings.append(
                prepare.MediaMapping(
                    self.root / "overlay",
                    self.root / left,
                    Path("/library") / left,
                    Path("/alt") / right,
                    self.root / right,
                    kind,
                    "movie" if kind == "movie" else "series",
                )
            )
        self.enterContext(patch.object(prepare, "MAPPINGS", tuple(mappings)))
        self.enterContext(patch.object(prepare, "OUTPUT_ROOT", self.root))
        self.movie = self.root / "primary_radarr/Title/Movie.mkv"
        self.episode = self.root / "primary_sonarr/Title/1.mkv"
        for path in (self.movie, self.episode, self.episode.with_name("2.mkv")):
            path.touch()
        self.history, self.queue = page(), []
        self.command = {
            "id": 33,
            "queued": "2026-12-01T12:00:00Z",
            "status": "completed",
            "result": "successful",
            "message": "Completed search for 1 movies. 0 reports downloaded.",
        }
        self.network = self.enterContext(patch.object(search, "_request_api", side_effect=self.respond))

    def respond(self, role, endpoint, path, method, *, query=None, **kwargs):
        self.assertEqual((endpoint, method), (self.bindings[role][0], "GET"))
        primary = role.startswith("primary_")
        if path == "movie":
            movie = {"id": 17, "path": "/media/Title", "tmdbId": 90, "hasFile": primary}
            if primary:
                movie["movieFile"] = {"relativePath": "Movie.mkv"}
            return [movie]
        if path == "series":
            return [{"id": 45, "path": "/media/Title", "tvdbId": 90}]
        if path == "episode":
            return [
                {
                    "id": n + 10,
                    "seriesId": 45,
                    "seasonNumber": 1,
                    "episodeNumber": n,
                    "episodeFileId": n if primary else 0,
                }
                for n in (1, 2)
            ]
        if path in ("episodefile/1", "episodefile/2"):
            self.assertTrue(primary)
            return {"id": int(path[-1]), "relativePath": f"{path[-1]}.mkv"}
        self.assertFalse(primary)
        movie = role == "ad_radarr"
        if path == "queue":
            self.assertEqual(
                query,
                {
                    "page": 1,
                    "pageSize": 1,
                    ("includeUnknownMovieItems" if movie else "includeUnknownSeriesItems"): "true",
                },
            )
            return page({"id": 20}, total=2 if movie else 5)
        if path == "command/33":
            return {
                "name": "MoviesSearch" if movie else "EpisodeSearch",
                "body": {"movieIds": [17]} if movie else {"episodeIds": [11]},
                **self.command,
            }
        if path == "queue/details":
            self.assertEqual(query, {"movieId": 17} if movie else {"seriesId": 45})
            return self.queue
        if path == "history":
            self.assertEqual(query["eventType"], 1)
            self.assertIn(query["movieIds" if movie else "episodeId"], (17,) if movie else (11, 12))
            return self.history
        self.fail(path)

    def test_queue_limit_counts_all_companion_records_including_unknown_items(self):
        self.assertEqual(checks.active_downloads(self.bindings), 7)
        self.assertEqual(self.network.call_count, 2)
        for response in (None, {}, page(total=1), page({"id": 1}, total=0), page(total=False)):
            with patch.object(checks, "remote_call", return_value=response), self.assertRaises(ValueError):
                checks.active_downloads(self.bindings)

    def test_removed_record_and_bad_title_path_are_local_but_transport_failures_are_not(self):
        for rows in ([], [{"tmdbId": 90, "path": "/other/Title"}]):
            with patch.object(search, "remote_call", return_value=rows), self.assertRaises(search.TitleUnavailable):
                checks.eligible(self.bindings, "tmdb:90", 100, None)
        for status, expected in ((404, search.ImportPending), (503, ArrApiError)):
            error = ArrApiError("primary_sonarr", "episodefile/1", "GET", status)
            with patch.object(search, "remote_call", side_effect=error), self.assertRaises(expected):
                search.imported_relative(
                    "primary_sonarr", self.bindings["primary_sonarr"], {}, {"episodeFileId": 1}, "episode"
                )

    def test_explicit_miss_for_either_provider_requires_no_queue_and_no_recent_grab(self):
        for identity, queued, grab in (
            ("tmdb:90", {"movieId": 17}, {"movieId": 17}),
            ("tvdb:90:1:1", {"seriesId": 45, "episodeId": 11}, {"episodeId": 11}),
        ):
            with self.subTest(identity=identity):
                self.queue, self.history = [queued], page()
                self.assertFalse(checks.eligible(self.bindings, identity, 100, 33))
                self.queue = []
                self.history = page({**grab, "eventType": "grabbed", "date": "1970-01-01T00:01:40Z"})
                self.assertFalse(checks.eligible(self.bindings, identity, 100, 33))
                self.assertTrue(checks.eligible(self.bindings, identity, 101, 33))
                self.assertTrue(checks.eligible(self.bindings, identity, 101, None))

    def test_queued_season_pack_blocks_but_another_identified_episode_does_not(self):
        self.queue = [{"seriesId": 45}]
        self.assertFalse(checks.eligible(self.bindings, "tvdb:90:1:1", 100, None))
        self.queue = [{"seriesId": 45, "episodeId": 12}]
        self.assertTrue(checks.eligible(self.bindings, "tvdb:90:1:1", 100, None))

    def test_unknown_or_mismatched_command_can_never_prove_a_miss(self):
        for changes in (
            {"id": 8},
            {"status": "failed"},
            {"result": "unknown"},
            {"name": "MissingMoviesSearch"},
            {"queued": "1970-01-01T00:00:01Z"},
            {"body": {"movieIds": [18]}},
            {"body": {"movieIds": [17, 18]}},
            {"body": None},
            {"exception": "failure"},
        ):
            with patch.dict(self.command, changes), self.assertRaises(ValueError):
                checks.eligible(self.bindings, "tmdb:90", 100, 33)
        for changes in (
            {"status": "started"},
            {"status": "queued"},
            {"message": None},
            {"message": "Completed search for 1 movies. 10 reports downloaded."},
        ):
            with patch.dict(self.command, changes):
                self.assertFalse(checks.eligible(self.bindings, "tmdb:90", 100, 33))
        with patch.object(checks, "remote_call", side_effect=TimeoutError()), self.assertRaises(TimeoutError):
            checks.eligible(self.bindings, "tmdb:90", 100, 33)

    def test_invalid_grab_history_or_wrong_queue_scope_stops_search(self):
        row = {"movieId": 17, "eventType": "grabbed", "date": "1970-01-01T00:00:01Z"}
        for history in (
            page(total=1),
            page({**row, "movieId": 18}),
            page({**row, "date": "2026-10-01"}),
            page({**row, "eventType": "downloadFailed"}),
            {**page(row, total=2), "sortDirection": "ascending"},
        ):
            self.history = history
            with self.assertRaises(ValueError):
                checks.eligible(self.bindings, "tmdb:90", 100, 33)
        self.history, self.queue = page(), [{"movieId": 18}]
        with self.assertRaises(ValueError):
            checks.eligible(self.bindings, "tmdb:90", 100, 33)

    def test_preparation_checks_the_exact_primary_file_not_a_whole_series(self):
        self.assertTrue(checks.eligible(self.bindings, "tvdb:90:1:1", 100, None))
        audio, receipt, _, source = prepare.output_paths(self.episode)
        audio.parent.mkdir(parents=True)
        audio.write_bytes(b"fixture")
        receipt.write_text(json.dumps(ready_publication(self.episode, self.movie, audio, source)), encoding="utf-8")
        self.assertFalse(checks.eligible(self.bindings, "tvdb:90:1:1", 100, None))
        self.assertTrue(checks.eligible(self.bindings, "tvdb:90:1:2", 100, None))
        audio.unlink()
        with self.assertRaisesRegex(ValueError, "requires review"):
            checks.eligible(self.bindings, "tvdb:90:1:1", 100, None)
        with patch.object(prepare, "MAPPINGS", ()), self.assertRaisesRegex(ValueError, "matching preparation mapping"):
            checks.eligible(self.bindings, "tmdb:90", 100, None)
        self.movie.unlink()
        with self.assertRaises(search.ImportPending):
            checks.eligible(self.bindings, "tmdb:90", 100, None)


class ScheduledRetryTests(unittest.TestCase):
    def setUp(self):
        self.db = Path(self.enterContext(TemporaryDirectory())) / "journal.sqlite"
        self.identity = "tmdb:90"
        binding = {"ad_radarr": companion_binding("https://alternate.invalid:443/radarr")}
        self.enterContext(
            patch.dict(
                os.environ,
                {
                    "HEARALONG_CONTROLLER_ONLY": "1",
                    "HEARALONG_COMPANION_SEARCH": "1",
                    "AD_RADARR_ALLOWED_ENDPOINTS": "https://alternate.invalid/radarr",
                },
                clear=True,
            )
        )
        self.enterContext(patch.object(search, "read_manifest_bindings", return_value=binding))
        self.enterContext(patch.object(search.journal, "binding_pin", return_value="pin"))
        self.enterContext(patch.object(search, "verify_target", return_value=("ad_radarr", 17, "scope", "records")))
        self.send = self.enterContext(patch.object(search, "_json_response", return_value={"id": 34}))

    def retry(self, authorize=lambda: True):
        return search.submit({}, self.db, "movie", 90, expected_pin="pin", retry_command=33, authorize=authorize)

    def status(self):
        with closing(sqlite3.connect(self.db)) as db:
            return db.execute("SELECT handoff, command_id FROM submitted WHERE identity=?", (self.identity,)).fetchone()

    def prior_search(self, state="miss"):
        search.journal.reserve(self.db, self.identity, "pin", 17)
        search.journal.mark_dispatching(self.db, self.identity)
        search.journal.acknowledge(self.db, self.identity, 33)
        with closing(sqlite3.connect(self.db)) as db, db:
            db.execute("UPDATE submitted SET handoff=? WHERE identity=?", (state, self.identity))

    def test_exact_confirmed_miss_allows_one_authorized_retry_only(self):
        self.prior_search()
        self.assertFalse(search.journal.pending(self.db))
        with self.assertRaisesRegex(search.journal.SearchHeld, "without a grab"):
            search.journal.check_binding(self.db, self.identity, "pin")
        for pin, target, command in (("other", 17, 33), ("pin", 18, 33), ("pin", 17, 32), ("pin", 17, True)):
            with self.assertRaises(search.journal.SearchHeld):
                search.journal.reserve(self.db, self.identity, pin, target, retry_command=command)
        for kwargs in ({"expected_pin": "pin"}, {"authorize": lambda: True}):
            with self.assertRaises(search.journal.SearchHeld):
                search.submit({}, self.db, "movie", 90, retry_command=33, **kwargs)

        def authorize():
            self.assertEqual(self.status(), ("reserved", 33))
            with self.assertRaises(search.journal.SearchHeld):
                self.retry()
            return True

        self.assertEqual(self.retry(authorize)["commandId"], 34)
        self.assertEqual(self.status(), ("pending", 34))
        with self.assertRaises(search.journal.SearchHeld):
            self.retry()
        self.send.assert_called_once()

    def test_no_prior_miss_or_just_an_acknowledgment_is_insufficient(self):
        with self.assertRaises(search.journal.SearchHeld):
            self.retry()
        self.prior_search("pending")
        with self.assertRaises(search.journal.SearchHeld):
            self.retry()
        self.send.assert_not_called()

    def test_cancelled_retry_remains_a_miss_and_does_not_unlock_manual_submission(self):
        self.prior_search()
        for authorization in (False, None, 1):
            with self.assertRaises(search.NotSubmitted):
                self.retry(lambda allowed=authorization: allowed)
            self.assertEqual(self.status(), ("miss", 33))
        with self.assertRaisesRegex(RuntimeError, "already reserved"):
            search.submit({}, self.db, "movie", 90)
        self.send.assert_not_called()

    def test_lost_response_never_reuses_the_old_miss_even_after_restart(self):
        self.prior_search()
        self.send.side_effect = TimeoutError("lost response")
        with self.assertRaises(TimeoutError):
            self.retry()
        self.assertEqual(self.status(), ("pending", None))
        with self.assertRaises(search.journal.SearchHeld):
            self.retry()
        with self.assertRaisesRegex(RuntimeError, "already reserved"):
            search.submit({}, self.db, "movie", 90)
        self.send.assert_called_once()

    def test_first_authorization_rejection_marks_only_that_unsent_request(self):
        with self.assertRaises(search.NotSubmitted):
            search.submit({}, self.db, "movie", 90, expected_pin="pin", authorize=lambda: False)
        self.assertEqual(self.status(), ("not-submitted", None))
        self.send.assert_not_called()
