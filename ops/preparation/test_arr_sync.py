"""Exercise the controller through restarts, changing permissions and uncertain writes."""

import json
import os
import sqlite3
import tempfile
import unittest
from contextlib import closing
from pathlib import Path
from unittest.mock import patch
from uuid import uuid4

from test_mappings import TEST_MAPPINGS

# isort: split
import arr_sync as sync
from arr_client import ArrApiError


def record(key, monitored=True, local=None):
    return {
        "tmdbId": key,
        "tvdbId": key,
        "id": local or key,
        "title": f"Example {key}",
        "path": f"/library/title-{key}",
        "monitored": monitored,
        "qualityProfileId": 3,
    }


class SyncTests(unittest.TestCase):
    def setUp(self):
        self.enterContext(patch.dict(os.environ, HEARALONG_PREPARATION_MAPPINGS=json.dumps(TEST_MAPPINGS)))
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name)
        self.policy = self.root / "policy"
        self.policy.mkdir()
        self.enterContext(
            patch.dict(
                os.environ,
                {
                    "HEARALONG_CONTROLLER_ONLY": "1",
                    "HEARALONG_COMPANION_SYNC": "1",
                    "HEARALONG_INVENTORY_POLICY_FILE": str(self.policy / "inventory.json"),
                },
                clear=True,
            )
        )
        self.bindings = {}
        self.data = {}
        for role in ("primary_radarr", "ad_radarr", "primary_sonarr", "ad_sonarr"):
            local = self.root / role
            local.mkdir()
            self.bindings[role] = (role, "digest", "/library", local, "marker", "fixture")
            self.data[role] = {}
        self.enterContext(patch.object(sync, "load_manifest", return_value={}))
        self.enterContext(patch.object(sync, "read_manifest_bindings", return_value=self.bindings))
        self.enterContext(patch("arr_catalog.verify_remote"))
        self.enterContext(patch.object(sync.Catalog, "get", return_value=[{"id": 6, "name": "Secondary"}]))
        self.exclusions = self.enterContext(patch.object(sync, "exclusions", return_value=set()))
        self.verify = self.enterContext(patch.object(sync, "verify_primary"))
        self.enterContext(patch.object(sync.Catalog, "titles", side_effect=self.data.__getitem__))
        self.add = self.enterContext(patch.object(sync, "add_title", side_effect=self.create))
        self.update = self.enterContext(patch.object(sync, "set_monitored", side_effect=self.monitor))
        self.initial = self.scan()
        self.movies = self.data["primary_radarr"]
        self.other = self.data["ad_radarr"]

    def create(self, catalog, primary, profile, monitored, *, authorized):
        self.assertTrue(authorized())
        key = primary["tmdbId"]
        row = dict(record(key, monitored, key + 1000), qualityProfileId=profile)
        self.data[catalog.companion][key] = row
        return row

    def monitor(self, catalog, companion, monitored, *, authorized):
        self.assertTrue(authorized())
        self.assertTrue(catalog.companion.startswith("ad_"))
        companion["monitored"] = monitored

    def choice(self, provider="radarr", ongoing=True, backfill=True):
        return {"pin": self.initial[provider]["pin"], "profileId": 6, "ongoing": ongoing, "backfill": backfill}

    def save(self, **options):
        (self.policy / sync.DOCUMENT).write_text(
            json.dumps({"version": 1, "revision": str(uuid4()), "options": options})
        )

    def scan(self):
        sync.run_sync(self.root)
        return json.loads((self.root / sync.DOCUMENT).read_text())["pairs"]

    def test_moved_primary_is_held_and_recovers_without_blocking_other_writes(self):
        self.movies.update({1: record(1), 2: dict(record(2), path="/other/title-2"), 3: record(3)})
        self.save(radarr=self.choice())
        status = self.scan()["radarr"]
        self.assertEqual(set(self.other), {1, 3})
        self.assertEqual(status["issues"], [{"externalId": 2, "title": "Example 2", "reason": "invalid"}])
        self.movies[2] = record(2)
        self.verify.side_effect = ValueError("primary moved before write")
        self.assertEqual(self.scan()["radarr"]["state"], "review")
        self.assertEqual(set(self.other), {1, 3})
        self.verify.side_effect = None
        self.assertEqual(self.scan()["radarr"]["state"], "ready")
        self.assertEqual(self.add.call_count, 3)

    def test_ongoing_baseline_lower_ids_and_restart(self):
        self.movies[30] = record(30)
        self.save(radarr=self.choice(backfill=False))
        self.assertEqual(self.scan()["radarr"]["state"], "ready")
        self.movies[1] = record(1)
        self.movies[40] = record(40, False)
        self.assertEqual(self.scan()["radarr"]["added"], 2)
        self.assertEqual(set(self.other), {1, 40})
        self.assertEqual(self.other[1]["qualityProfileId"], 6)
        self.assertFalse(self.other[40]["monitored"])
        self.scan()
        self.assertEqual(self.add.call_count, 2)
        self.movies[40]["monitored"] = True
        self.scan()
        self.assertTrue(self.other[40]["monitored"])
        self.other[1]["monitored"] = False
        self.scan()
        self.movies[1]["monitored"] = False
        self.scan()
        self.movies[1]["monitored"] = True
        self.scan()
        self.assertFalse(self.other[1]["monitored"])
        self.update.assert_called_once()

    def test_backfill_is_a_snapshot_bounded_and_independent(self):
        self.movies.update({i: record(i) for i in range(1, 23)})
        self.data["primary_sonarr"][9] = record(9)
        self.save(radarr=self.choice(ongoing=False))
        self.assertEqual(self.scan()["radarr"]["state"], "running")
        self.assertEqual(len(self.other), sync.MAX_WRITES)
        self.movies[28] = record(28)
        self.scan()
        self.scan()
        self.assertEqual(set(self.other), set(range(1, 23)))
        self.assertFalse(self.data["ad_sonarr"])
        self.save(sonarr=self.choice("sonarr"))
        self.scan()
        self.assertEqual(set(self.data["ad_sonarr"]), {9})
        self.movies[1]["monitored"] = False
        self.scan()
        self.assertTrue(self.other[1]["monitored"])

    def test_existing_matches_follow_future_changes_but_not_an_operator_removal(self):
        self.movies.update({1: record(1), 2: record(2), 3: record(3)})
        self.other.update({1: record(1), 2: record(2)})
        self.save(radarr=self.choice(backfill=False))
        self.scan()
        del self.other[2]
        self.movies[1]["monitored"] = False
        self.scan()
        self.assertFalse(self.other[1]["monitored"])
        self.save(radarr=self.choice())
        self.scan()
        self.assertEqual(set(self.other), {1, 3})

    def test_existing_manual_choices_completed_receipts_removals_and_exclusions(self):
        self.movies.update({i: record(i) for i in range(1, 7)})
        self.other.update({1: record(1, False), 2: record(2), 3: record(3)})
        self.exclusions.return_value = {4}
        self.save(radarr=self.choice())
        import prepare

        output = self.root / "prepared"
        directory = output / "Movies" / "title-5"
        directory.mkdir(parents=True)
        (directory / "episode.hearalong.json").write_text(json.dumps({"state": "ready", "audioFile": "track.mka"}))
        (directory / "track.mka").touch()
        mapping = prepare.MAPPINGS[0]._replace(primary_root=self.root / "primary_radarr", output_group="Movies")
        with patch.object(prepare, "OUTPUT_ROOT", output), patch.object(prepare, "MAPPINGS", (mapping,)):
            self.scan()
        self.assertEqual(set(self.other), {1, 2, 3, 6})
        self.assertFalse(self.other[1]["monitored"])
        del self.other[2]
        self.movies[3]["monitored"] = False
        self.scan()
        self.assertFalse(self.other[3]["monitored"])
        self.assertEqual(self.other[3]["qualityProfileId"], 3)
        self.assertNotIn(2, self.other)
        del self.movies[6]
        self.scan()
        self.assertIn(6, self.other)
        self.add.assert_called_once()

    def dispatch_timeout(self, *args, authorized):
        self.assertTrue(authorized())
        raise TimeoutError()

    def test_baseline_survives_interruption_before_visiting_the_first_pair(self):
        self.movies[1] = record(1)
        self.other[1] = record(1, local=101)
        self.save(radarr=self.choice(backfill=False))
        with patch.object(sync, "MAX_WRITES", 0):
            self.assertEqual(self.scan()["radarr"]["state"], "running")
        self.other.clear()
        self.assertEqual(self.scan()["radarr"]["skipped"], 1)
        self.add.assert_not_called()

    def test_uncertain_add_does_not_adopt_another_profile(self):
        self.movies[1] = record(1)
        self.save(radarr=self.choice())
        self.add.side_effect = self.dispatch_timeout
        self.scan()
        self.other[1] = record(1, local=101)
        result = self.scan()["radarr"]
        self.assertEqual((result["added"], result["skipped"]), (0, 1))
        self.movies[1]["monitored"] = False
        self.scan()
        self.update.assert_not_called()

    def test_invalid_preflight_does_not_starve_other_titles(self):
        self.movies.update({1: record(1), 2: record(2)})
        self.save(radarr=self.choice())

        def add(catalog, primary, *args, **kwargs):
            if primary["id"] == 1:
                raise ValueError("Invalid primary options.")
            return self.create(catalog, primary, *args, **kwargs)

        self.add.side_effect = add
        status = self.scan()["radarr"]
        self.assertEqual((status["failed"], status["added"]), (1, 1))
        self.assertEqual(set(self.other), {2})
        self.add.side_effect = self.create
        self.assertEqual(self.scan()["radarr"]["added"], 2)

    def test_removed_title_during_monitor_check_does_not_block_the_next_title(self):
        self.save(radarr=self.choice())
        self.movies.update({1: record(1), 2: record(2)})
        self.scan()
        for movie in self.movies.values():
            movie["monitored"] = False

        def fresh_check(catalog, companion, monitored, *, authorized):
            if companion["tmdbId"] == 1:
                raise ArrApiError("ad_radarr", "movie/1001", "GET", 404)
            self.monitor(catalog, companion, monitored, authorized=authorized)

        self.update.side_effect = fresh_check
        result = self.scan()["radarr"]
        self.assertEqual((result["updated"], result["failed"]), (1, 0))
        self.assertFalse(self.other[2]["monitored"])
        del self.other[1]
        self.assertEqual(self.scan()["radarr"]["skipped"], 1)
        self.assertNotIn(1, self.other)
        self.assertEqual(self.add.call_count, 2)

    def test_monitor_outage_and_dispatched_404_are_not_stale_title_checks(self):
        self.save(radarr=self.choice())
        self.movies[1] = record(1)
        self.scan()
        self.movies[1]["monitored"] = False
        self.update.side_effect = ArrApiError("ad_radarr", "movie/1001", "GET", 503)
        self.assertEqual(self.scan()["radarr"]["state"], "unavailable")

        def failed_write(*args, authorized):
            self.assertTrue(authorized())
            raise ArrApiError("ad_radarr", "movie/editor", "PUT", 404)

        self.update.side_effect = failed_write
        self.assertEqual(self.scan()["radarr"]["failed"], 1)
        self.assertEqual(self.scan()["radarr"]["state"], "review")
        self.assertEqual(self.update.call_count, 2)

    def test_preflight_timeout_is_retryable_but_sent_update_is_not(self):
        self.save(radarr=self.choice())
        self.movies[1] = record(1)
        self.scan()
        self.movies[1]["monitored"] = False
        self.update.side_effect = TimeoutError()
        self.assertEqual(self.scan()["radarr"]["failed"], 0)
        self.update.side_effect = self.monitor
        self.assertEqual(self.scan()["radarr"]["updated"], 1)
        self.assertFalse(self.other[1]["monitored"])
        self.movies[1]["monitored"] = True
        self.update.side_effect = self.dispatch_timeout
        self.assertEqual(self.scan()["radarr"]["failed"], 1)
        self.assertEqual(self.scan()["radarr"]["state"], "review")
        self.assertEqual(self.update.call_count, 3)

    def test_ambiguous_add_is_reconciled_after_restart_not_replayed(self):
        self.save(radarr=self.choice())
        self.movies[1] = record(1)

        def lost_response(*args, **kwargs):
            self.create(*args, **kwargs)
            raise TimeoutError()

        self.add.side_effect = lost_response
        self.assertEqual(self.scan()["radarr"]["failed"], 1)
        result = self.scan()["radarr"]
        self.assertEqual((result["added"], result["failed"]), (1, 0))
        self.add.assert_called_once()
        self.add.side_effect = self.dispatch_timeout
        self.movies[2] = record(2)
        self.scan()
        self.assertEqual(self.scan()["radarr"]["state"], "review")
        self.scan()
        self.assertEqual(self.add.call_count, 2)
        self.assertEqual(self.scan()["radarr"]["issues"], [{"externalId": 2, "title": "Example 2", "reason": "add"}])
        self.other[2] = record(2)
        self.assertEqual(self.scan()["radarr"]["failed"], 0)
        self.assertEqual(self.add.call_count, 2)

    def test_policy_mismatch_revocation_and_invalid_documents_fail_closed(self):
        self.movies[1] = record(1)
        self.save(radarr=dict(self.choice(), pin="0" * 64))
        self.assertEqual(self.scan()["radarr"]["state"], "review")
        self.save(radarr=dict(self.choice(), profileId=8))
        self.assertEqual(self.scan()["radarr"]["state"], "review")
        self.save(radarr=dict(self.choice(), ongoing=1))
        self.assertFalse(self.scan())
        self.save(radarr=self.choice())
        with patch.object(sync, "exclusions", side_effect=lambda _: self.save() or set()):
            self.scan()
        self.add.assert_not_called()
        self.save(radarr=self.choice())
        with patch.dict(os.environ, {"HEARALONG_COMPANION_SYNC": "0"}):
            self.assertFalse(self.scan())
        with patch.object(sync, "plugin_enabled", return_value=False):
            self.assertFalse(self.scan())
        self.add.assert_not_called()

    def test_failed_reads_isolate_pairs_and_never_authorize_writes(self):
        self.save(radarr=self.choice(), sonarr=self.choice("sonarr"))
        self.movies[1] = record(1)
        self.data["primary_sonarr"][2] = record(2)
        self.exclusions.side_effect = [TimeoutError(), set()]
        status = self.scan()
        self.assertEqual(status["radarr"]["state"], "unavailable")
        self.assertEqual(status["sonarr"]["added"], 1)
        self.assertFalse(self.other)
        self.assertEqual(set(self.data["ad_sonarr"]), {2})

    def test_thousands_of_active_issues_do_not_erode_journal_protection(self):
        self.save(radarr=self.choice())
        self.movies.update({key: record(key) for key in range(1, 3002)})
        with patch.object(sync, "decide", return_value="held"):
            first = self.scan()["radarr"]
        self.assertEqual((first["failed"], len(first["issues"])), (3001, 10))
        report = self.root / "companion-sync-radarr.sqlite"
        with closing(sqlite3.connect(report)) as db:
            self.assertEqual(db.execute("SELECT external FROM issues WHERE position=3000").fetchone(), (3001,))
        self.movies.pop(1)
        second = self.scan()["radarr"]
        self.assertNotEqual(second["issueRevision"], first["issueRevision"])
        self.assertEqual(second["failed"], 3000)
        self.movies[1] = record(1)
        self.assertEqual(self.scan()["radarr"]["failed"], 3001)
        self.add.assert_not_called()

    def test_rotation_requires_new_pin_but_preserves_removals_and_ambiguous_writes(self):
        self.save(radarr=self.choice())
        self.movies[1] = record(1)
        self.scan()
        self.other.pop(1)
        self.movies[2] = record(2)
        self.add.side_effect = self.dispatch_timeout
        self.scan()
        before = self.bindings["ad_radarr"]
        self.bindings["ad_radarr"] = (before[0], "rotated", *before[2:])
        self.initial = self.scan()
        self.assertEqual(self.initial["radarr"]["state"], "review")
        self.save(radarr=self.choice())
        result = self.scan()["radarr"]
        self.assertEqual((result["skipped"], result["failed"]), (1, 1))
        self.assertEqual(self.add.call_count, 2)

    def test_reactivation_drops_unattempted_ongoing_additions_until_backfill(self):
        self.save(radarr=self.choice(backfill=False))
        self.scan()
        self.movies.update({i: record(i) for i in range(1, sync.MAX_WRITES + 2)})
        self.scan()
        self.save()
        self.scan()
        self.save(radarr=self.choice(backfill=False))
        self.scan()
        self.assertEqual(len(self.other), sync.MAX_WRITES)
        self.save(radarr=self.choice())
        self.scan()
        self.assertEqual(len(self.other), sync.MAX_WRITES + 1)
