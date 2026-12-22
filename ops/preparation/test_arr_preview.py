import unittest
from collections import Counter
from unittest.mock import patch

import arr_preview
import companion_search


class PreviewTests(unittest.TestCase):
    def setUp(self):
        self.bindings = {
            role: ("https://arr.invalid:443", "", f"/library/{role}", None, "", "unused")
            for kind in ("movie", "episode")
            for role in companion_search.target_roles(kind)
        }

    def title(self, role, **fields):
        return {"id": 7, "path": f"/library/{role}/title", "monitored": True, **fields}

    def run_preview(self, targets, responses):
        def read(role, _base, path, method, **kwargs):
            self.assertEqual(method, "GET")
            return responses[(role, path)]

        with (
            patch.object(arr_preview, "read_manifest_bindings", return_value=self.bindings),
            patch.object(arr_preview, "verify_remote") as verify,
            patch.object(companion_search, "_request_api", side_effect=read) as network,
        ):
            result = arr_preview.preview({}, list(map(arr_preview.parse_target, targets)))
            return result, Counter((call.args[0], call.args[2]) for call in network.call_args_list), verify.call_count

    def test_distinguishes_unadded_imported_and_missing_movies(self):
        primary, companion = companion_search.target_roles("movie")
        result, _, verifications = self.run_preview(
            ["tmdb:1", "tmdb:2", "tmdb:3"],
            {
                (primary, "movie"): [self.title(primary, tmdbId=i, hasFile=True) for i in (1, 2, 3)],
                (companion, "movie"): [
                    self.title(companion, tmdbId=2, hasFile=True),
                    self.title(companion, tmdbId=3, hasFile=False, qualityProfileId=4),
                ],
                (companion, "qualityprofile/4"): {"id": 4, "upgradeAllowed": False},
            },
        )
        self.assertEqual(
            [row["state"] for row in result],
            ["companion-title-not-added", "already-imported", "missing-monitored-companion"],
        )
        self.assertEqual(verifications, 2)

    def test_reuses_episode_listing_and_never_recommends_unmonitored_episodes(self):
        primary, companion = companion_search.target_roles("episode")

        def episode(number, *, monitored=True, file_id=0):
            return {
                "id": number,
                "seriesId": 7,
                "seasonNumber": 1,
                "episodeNumber": number,
                "monitored": monitored,
                "episodeFileId": file_id,
            }

        result, requests, _ = self.run_preview(
            ["tvdb:42:1:1", "tvdb:42:1:2", "tvdb:42:1:3"],
            {
                (primary, "series"): [self.title(primary, tvdbId=42)],
                (companion, "series"): [self.title(companion, tvdbId=42, qualityProfileId=4)],
                (primary, "episode"): [episode(1, file_id=80), episode(2, file_id=81), episode(3, file_id=82)],
                (companion, "episode"): [episode(1, monitored=False), episode(2)],
                (companion, "qualityprofile/4"): {"id": 4, "upgradeAllowed": True},
            },
        )
        self.assertEqual(
            [row["state"] for row in result],
            ["companion-not-monitored", "companion-profile-not-eligible", "companion-episode-not-listed"],
        )
        self.assertEqual(requests[(primary, "episode")], 1)
        self.assertEqual(requests[(companion, "episode")], 1)

    def test_outside_root_duplicate_and_ambiguous_file_state_fail_closed(self):
        primary, companion = companion_search.target_roles("movie")
        valid = self.title(companion, tmdbId=1, hasFile=False)
        for rows, reason in (
            ([{**valid, "path": "/wrong/title"}], "outside"),
            ([valid, valid], "multiple records"),
            ([{**valid, "hasFile": None}], "ambiguous"),
        ):
            with self.subTest(reason=reason), self.assertRaisesRegex(RuntimeError, reason):
                self.run_preview(
                    ["tmdb:1"],
                    {
                        (primary, "movie"): [self.title(primary, tmdbId=1, hasFile=True)],
                        (companion, "movie"): rows,
                    },
                )

    def test_batch_bounds_and_identity_validation_precede_network(self):
        with patch.object(arr_preview, "read_manifest_bindings") as bindings:
            for count in (0, 2, arr_preview.MAX_TARGETS + 1):
                with self.assertRaises(ValueError):
                    arr_preview.preview({}, [arr_preview.Target("movie", 42)] * count)
            for value in ("tmdb:0", "tmdb:01", "tvdb:4:1", "tvdb:4:1:-1"):
                with self.subTest(value=value), self.assertRaises(ValueError):
                    arr_preview.parse_target(value)
            bindings.assert_not_called()

    def test_malformed_primary_id_does_not_match_a_real_title(self):
        primary, _ = companion_search.target_roles("movie")
        result, _, verifications = self.run_preview(
            ["tmdb:1"],
            {
                (primary, "movie"): [self.title(primary, tmdbId=True, hasFile=True)],
            },
        )
        self.assertEqual(result, [{"identity": "tmdb:1", "state": "primary-not-eligible"}])
        self.assertEqual(verifications, 1)
