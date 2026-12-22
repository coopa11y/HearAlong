import json
import os
import unittest
from hashlib import sha256
from http.client import IncompleteRead
from unittest.mock import MagicMock, patch

import arr_client
import arr_sync_api as sync
from arr_catalog import Catalog


class CompanionApiTests(unittest.TestCase):
    def setUp(self):
        self.authorized = MagicMock(return_value=True)
        self.enterContext(
            patch.dict(
                os.environ,
                {
                    "HEARALONG_CONTROLLER_ONLY": "1",
                    "HEARALONG_COMPANION_SYNC": "1",
                },
                clear=True,
            )
        )
        self.enterContext(patch("arr_catalog.verify_remote"))
        self.network = self.enterContext(patch.object(arr_client.ARR_OPENER, "open"))
        self.key = "synthetic" * 3
        digest = sha256(self.key.encode()).hexdigest()
        self.bindings = {
            role: (f"https://{role.replace('_', '-')}.invalid:443/base", digest, f"/{role}", None, "", self.key)
            for role in arr_client.ARRS
        }
        self.enterContext(
            patch.dict(arr_client.ARRS, {role: (binding[0], "unused") for role, binding in self.bindings.items()})
        )
        self.movie = Catalog(self.bindings, "movie")
        self.series = Catalog(self.bindings, "series")
        self.primary = {
            "id": 3,
            "title": "Synthetic",
            "tmdbId": 83,
            "monitored": True,
            "path": "/primary_radarr/title",
            "tags": [4],
            "qualityProfileId": 77,
            "addOptions": {"searchForMovie": True},
        }
        self.companion = dict(self.primary, id=41, qualityProfileId=2, path="/ad_radarr/title")

    def test_live_primary_must_still_match_the_reviewed_title(self):
        self.respond(
            self.primary,
            dict(self.primary, monitored=False),
            dict(self.primary, path="/other/title"),
            dict(self.primary, tmdbId=99),
        )
        sync.verify_primary(self.movie, self.primary)
        for _ in range(3):
            with self.assertRaises(ValueError):
                sync.verify_primary(self.movie, self.primary)
        for call in self.network.call_args_list:
            self.assertEqual(call.args[0].get_method(), "GET")

    def respond(self, *bodies):
        responses = []
        for body in bodies:
            response = MagicMock()
            response.__enter__.return_value.read.return_value = json.dumps(body).encode()
            responses.append(response)
        self.network.reset_mock()
        self.network.side_effect = responses

    def assert_write(self, method, catalog, resource):
        request = self.network.call_args.args[0]
        self.assertEqual(request.get_method(), method)
        self.assertEqual(request.full_url, f"{self.bindings[catalog.companion][0]}/api/v3/{resource}")
        return json.loads(request.data)

    def test_movie_add_does_not_copy_local_ids_paths_tags_or_search_options(self):
        for monitored in (False, True):
            returned = dict(self.companion, monitored=monitored)
            self.respond(returned)
            self.assertEqual(
                sync.add_title(self.movie, self.primary, 2, monitored, authorized=self.authorized), returned
            )
            self.assertEqual(self.network.call_count, 1)
            body = self.assert_write("POST", self.movie, "movie")
            self.assertEqual(
                body,
                {
                    "tmdbId": 83,
                    "title": "Synthetic",
                    "monitored": monitored,
                    "qualityProfileId": 2,
                    "rootFolderPath": "/ad_radarr",
                    "tags": [],
                    "addOptions": {"monitor": "movieOnly" if monitored else "none", "searchForMovie": False},
                },
            )

    def test_interrupted_post_response_is_a_transport_error_and_not_replayed(self):
        self.network.return_value.__enter__.return_value.read.side_effect = IncompleteRead(b'{"id":')
        with self.assertRaisesRegex(OSError, "interrupted"):
            sync.add_title(self.movie, self.primary, 2, True, authorized=self.authorized)
        self.authorized.assert_called_once()
        self.network.assert_called_once()
        self.assert_write("POST", self.movie, "movie")

    def test_series_add_preserves_season_flags_only_and_suppresses_both_searches(self):
        seasons = [{"seasonNumber": 0, "monitored": False}, {"seasonNumber": 1, "monitored": True}]
        primary = dict(
            self.primary,
            tvdbId=19,
            path="/primary_sonarr/title",
            seriesType="anime",
            monitorNewItems="none",
            seasons=[dict(s, statistics={"totalEpisodeCount": 9}) for s in seasons],
        )
        self.respond(dict(self.companion, tvdbId=19, path="/ad_sonarr/title"))
        sync.add_title(self.series, primary, 2, True, authorized=self.authorized)
        body = self.assert_write("POST", self.series, "series")
        self.assertEqual(body["seasons"], seasons)
        self.assertEqual(body["seriesType"], "anime")
        self.assertEqual(body["monitorNewItems"], "none")
        self.assertEqual(body["tvdbId"], 19)
        self.assertNotIn("tmdbId", body)
        self.assertEqual(
            body["addOptions"],
            {"monitor": "skip", "searchForMissingEpisodes": False, "searchForCutoffUnmetEpisodes": False},
        )

    def test_invalid_or_ambiguous_title_inputs_never_reach_network(self):
        for edits in ({"tmdbId": True}, {"path": "/outside/title"}, {"monitored": False}, {"title": ""}):
            with self.subTest(edits=edits), self.assertRaises(ValueError):
                sync.add_title(self.movie, dict(self.primary, **edits), 2, True, authorized=self.authorized)
        for profile in (True, 0, -1, None):
            with self.subTest(profile=profile), self.assertRaises(ValueError):
                sync.add_title(self.movie, self.primary, profile, True, authorized=self.authorized)
        season = {"seasonNumber": 1, "monitored": True}
        for seasons in (None, [season, season], [{"seasonNumber": 1}], [dict(season, seasonNumber=[])]):
            with self.subTest(seasons=seasons), self.assertRaises(ValueError):
                primary = dict(self.primary, tvdbId=19, path="/primary_sonarr/title", seasons=seasons)
                sync.add_title(self.series, primary, 2, True, authorized=self.authorized)
        self.network.assert_not_called()

    def test_editor_rechecks_target_and_only_changes_one_flag(self):
        for catalog, resource, ids in ((self.movie, "movie", "movieIds"), (self.series, "series", "seriesIds")):
            companion = dict(self.companion, tvdbId=19, path=f"/{catalog.companion}/title")
            self.respond(companion, [dict(companion, monitored=False)])
            sync.set_monitored(catalog, companion, False, authorized=self.authorized)
            self.assertEqual(self.network.call_count, 2)
            first = self.network.call_args_list[0].args[0]
            self.assertEqual(first.get_method(), "GET")
            self.assertTrue(first.full_url.endswith(f"/api/v3/{resource}/41"))
            self.assertEqual(self.assert_write("PUT", catalog, f"{resource}/editor"), {ids: [41], "monitored": False})

    def test_stale_title_never_put_and_mismatched_response_is_not_success(self):
        for change in (
            {"id": 1},
            {"tmdbId": 90},
            {"qualityProfileId": 3},
            {"monitored": False},
            {"path": "/ad_radarr/moved"},
            {"path": "/elsewhere/title"},
        ):
            self.respond(dict(self.companion, **change))
            with self.subTest(change=change), self.assertRaises(ValueError):
                sync.set_monitored(self.movie, self.companion, False, authorized=self.authorized)
            self.assertEqual(self.network.call_count, 1)
            self.assertEqual(self.network.call_args.args[0].get_method(), "GET")
        self.respond(self.companion, [self.companion])
        with self.assertRaises(ValueError):
            sync.set_monitored(self.movie, self.companion, False, authorized=self.authorized)
        self.respond(dict(self.companion, tmdbId=13))
        with self.assertRaises(ValueError):
            sync.add_title(self.movie, self.primary, 2, True, authorized=self.authorized)

    def test_disabled_unapproved_and_unpinned_writes_are_blocked_before_network(self):
        for flag in (
            {"HEARALONG_CONTROLLER_ONLY": "0"},
            {"HEARALONG_COMPANION_SYNC": "0"},
            {"HEARALONG_PREPARE_ONLY": "1"},
        ):
            with patch.dict(os.environ, flag), self.assertRaises(RuntimeError):
                sync.add_title(self.movie, self.primary, 2, True, authorized=self.authorized)
        with patch.object(sync, "plugin_enabled", return_value=False), self.assertRaises(RuntimeError):
            sync.set_monitored(self.movie, self.companion, False, authorized=self.authorized)
        with patch.object(self.movie, "companion", self.movie.primary), self.assertRaises(RuntimeError):
            sync.add_title(self.movie, self.primary, 2, True, authorized=self.authorized)
        original = self.bindings["ad_radarr"]
        for index, value in ((0, self.bindings["primary_radarr"][0]), (1, "stale")):
            changed = list(original)
            changed[index] = value
            with patch.dict(self.bindings, {"ad_radarr": changed}), self.assertRaises(ValueError):
                sync.add_title(self.movie, self.primary, 2, True, authorized=self.authorized)
        self.network.assert_not_called()

    def test_sync_never_unlocks_generic_mutations(self):
        for path, method in (("movie", "POST"), ("movie/editor", "PUT"), ("movie/41", "DELETE"), ("command", "POST")):
            with self.assertRaises(RuntimeError):
                arr_client._request_api(
                    "ad_radarr", self.bindings["ad_radarr"][0], path, method, self.primary, credential=self.key
                )
            with self.assertRaises(RuntimeError):
                arr_client.api("ad_radarr", path, method, self.primary)
        self.network.assert_not_called()

    def test_change_in_plugin_authorization_during_final_read_cancels_put(self):
        self.respond(self.companion)
        with patch.object(sync, "plugin_enabled", side_effect=[True, False]), self.assertRaises(RuntimeError):
            sync.set_monitored(self.movie, self.companion, False, authorized=self.authorized)
        self.assertEqual(self.network.call_count, 1)
        self.assertEqual(self.network.call_args.args[0].get_method(), "GET")

    def test_revoked_policy_blocks_add_and_is_checked_after_final_read(self):
        self.authorized.return_value = False
        with self.assertRaisesRegex(RuntimeError, "authorization changed"):
            sync.add_title(self.movie, self.primary, 2, True, authorized=self.authorized)
        self.network.assert_not_called()
        self.respond(self.companion)
        with self.assertRaisesRegex(RuntimeError, "authorization changed"):
            sync.set_monitored(self.movie, self.companion, False, authorized=self.authorized)
        self.assertEqual(self.network.call_count, 1)
        self.assertEqual(self.network.call_args.args[0].get_method(), "GET")

    def test_exclusions_read_all_pages_and_reject_partial_or_duplicate_results(self):
        for catalog, field, path in (
            (self.movie, "tmdbId", "exclusions"),
            (self.series, "tvdbId", "importlistexclusion"),
        ):
            first = {"page": 1, "totalRecords": 251, "records": [{field: i} for i in range(1, 251)]}
            last = {"page": 2, "totalRecords": 251, "records": [{field: 251}]}
            self.respond(first, last)
            self.assertEqual(sync.exclusions(catalog), set(range(1, 252)))
            request = self.network.call_args.args[0]
            self.assertEqual(request.get_method(), "GET")
            self.assertIn(f"/api/v3/{path}/paged?page=2", request.full_url)
            for records in ([], [{}], [{field: True}], [{field: 1}]):
                self.respond(first, dict(last, records=records))
                with self.assertRaises(ValueError):
                    sync.exclusions(catalog)
