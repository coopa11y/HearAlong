import json
import os
import sqlite3
import unittest
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch

from test_mappings import TEST_MAPPINGS

os.environ["HEARALONG_PREPARATION_MAPPINGS"] = json.dumps(TEST_MAPPINGS)
import arr_inventory as inventory
import search_journal as journal
import search_schedule as scheduler
import ui_search_requests as ui
from schedule_policy import DAY, load_policy

NOW = 20_000 * DAY + 12 * 3600
DEFAULT = {
    "enabled": True,
    "radarr": True,
    "sonarr": True,
    "intervalHours": 6,
    "startHour": 0,
    "endHour": 0,
    "moviesPerRun": 5,
    "episodesPerRun": 10,
    "dailyLimit": 50,
    "maxDownloads": 3,
    "retryDays": 7,
    "maxAttempts": 4,
    "minFreeGB": 50,
    "prioritizeNew": True,
    "backfill": False,
}
PINS = {"movie": "a" * 64, "episode": "b" * 64}


class SchedulerTests(unittest.TestCase):
    def setUp(self):
        self.path = Path(self.enterContext(TemporaryDirectory()))
        self.enterContext(patch("schedule_dispatch.time.monotonic", return_value=1))
        self.enterContext(patch.object(inventory, "STATE", self.path / "inventory.sqlite"))
        self.enterContext(patch.object(ui.search, "JOURNAL_PATH", self.path / "private.sqlite"))
        self.options = self.enterContext(patch.object(inventory, "inventory_options", return_value=(True, True)))
        self.enterContext(patch.object(ui.search, "companion_search_enabled", return_value=True))
        self.enterContext(patch.object(ui.search, "read_manifest_bindings", return_value={"test": True}))
        self.queue = self.enterContext(patch.object(scheduler.schedule_arr, "active_downloads", return_value=0))
        self.live = self.enterContext(patch.object(scheduler.schedule_arr, "eligible", return_value=True))
        self.space = self.enterContext(patch.object(scheduler, "available", return_value=True))
        self.enterContext(patch("schedule_dispatch.available", self.space))
        self.calls = []
        self.real_submit = ui.search.submit
        self.submit = self.enterContext(patch.object(ui.search, "submit", side_effect=self.send))
        self.db = sqlite3.connect(self.path / "requests.sqlite")
        self.addCleanup(lambda: self.db.close())
        ui.schema(self.db)
        self.stock = sqlite3.connect(inventory.STATE)
        self.addCleanup(self.stock.close)
        inventory.initialize(self.stock)
        for kind, pin in PINS.items():
            self.stock.execute("INSERT INTO scan VALUES(?,?,0,1)", ("series" if kind == "episode" else kind, pin))
        self.stock.commit()
        self.add("tmdb:1")
        self.configure()

    def configure(self, paused=False, requested=0, **args):
        options = DEFAULT | args
        pins = {k: v for k, v in PINS.items() if options["enabled"] and options["radarr" if k == "movie" else "sonarr"]}
        with self.db:
            self.db.execute(
                "INSERT OR REPLACE INTO search_schedule VALUES(1,?,?,?,?,?)",
                (str(self.db.total_changes), json.dumps(options), json.dumps(pins), paused, requested),
            )

    def add(self, identity, new=True, seen=NOW):
        with self.stock:
            self.stock.execute(
                "INSERT INTO inventory VALUES(?,?,'missing',?,1,1,?,?,?)",
                (identity, "movie" if identity.startswith("tmdb") else "series", new, seen, identity, seen),
            )

    def send(self, manifest, path, kind, *values, expected_pin, retry_command, authorize, attempt_id):
        identity = ui.search.search_identity(kind, *values)
        journal.reserve(path, identity, expected_pin, 27, retry_command=retry_command, attempt_id=attempt_id)
        if not authorize():
            journal.cancel_unsent(path, identity, retry_command=retry_command)
            raise ui.search.NotSubmitted()
        journal.mark_dispatching(path, identity, retry_command=retry_command)
        self.calls.append(identity)
        command = 100 + len(self.calls)
        journal.acknowledge(path, identity, command)
        return {"commandId": command}

    def step(self, at=NOW, pins=PINS):
        scheduler.run_schedule(self.db, {"lab": True}, pins, at)
        row = self.db.execute("SELECT report FROM schedule_report WHERE id=1").fetchone()
        return json.loads(row[0]) if row else {}

    def restart(self):
        self.db.close()
        self.db = sqlite3.connect(self.path / "requests.sqlite")
        ui.schema(self.db)

    def test_shared_schedule_contract_and_utc_boundaries(self):
        fixture = Path(__file__).resolve().parents[2] / "test/fixtures/search-schedule.v1.json"
        examples = json.loads(fixture.read_text(encoding="utf-8"))
        self.assertEqual(examples["version"], 1)
        defaults = examples["defaults"]
        self.assertEqual(DEFAULT, defaults | {"enabled": True, "radarr": True, "sonarr": True})
        for change, accepted in examples["cases"]:
            self.configure(**(defaults | change))
            if accepted:
                self.assertIsNotNone(load_policy(self.db))
            else:
                with self.assertRaises(ValueError):
                    load_policy(self.db)
        for field, (low, high) in examples["bounds"].items():
            for value in (low, high):
                self.configure(**{field: value})
                self.assertIsNotNone(load_policy(self.db))
            for value in (low - 1, high + 1, *examples["invalidNumbers"]):
                self.configure(**{field: value})
                with self.assertRaises(ValueError):
                    load_policy(self.db)
        for start, end, at, expected in examples["windows"]:
            self.configure(startHour=start, endHour=end)
            self.assertEqual(load_policy(self.db).window(at), expected)

    def test_replaced_policy_revision_during_preflight_blocks_dispatch(self):
        self.queue.side_effect = [0, 0]
        original = self.send

        def replace(*args, **kwargs):
            self.configure()
            return original(*args, **kwargs)

        self.submit.side_effect = replace
        self.step()
        self.assertEqual(self.calls, [])
        self.assertEqual(ui.meta(self.db, "scheduleUsed"), 0)

    def test_defaults_off_paused_unapproved_bad_settings_and_inventory_closed(self):
        with self.db:
            self.db.execute("DELETE FROM search_schedule")
        self.assertFalse(self.step())
        self.configure(enabled=False)
        self.assertEqual(self.step()["reason"], "off")
        self.configure(paused=True)
        self.restart()
        self.assertEqual(self.step()["reason"], "paused")
        self.configure()
        self.assertEqual(self.step(pins={"movie": "c" * 64})["reason"], "connection")
        self.options.return_value = (False, True)
        self.assertEqual(self.step(NOW + 61)["reason"], "inventory")
        self.configure(maxDownloads=True)
        self.step()
        self.queue.assert_not_called()
        self.assertEqual(self.calls, [])

    def test_limit_per_kind_and_interleaving_survive_restart(self):
        self.add("tmdb:2", seen=NOW + 1)
        self.add("tvdb:7:1:1")
        self.configure(moviesPerRun=1, episodesPerRun=1)
        first = self.step()
        self.assertEqual(self.calls, ["tmdb:2"])
        self.assertEqual(first["preview"][0]["identity"], "tvdb:7:1:1")
        self.restart()
        self.step(NOW + 59)
        self.assertEqual(len(self.calls), 1)
        final = self.step(NOW + 60)
        self.assertEqual((final["submitted"], final["running"], final["used"]), (2, False, 2))
        self.assertEqual(self.calls, ["tmdb:2", "tvdb:7:1:1"])
        self.assertEqual(self.step(NOW + 120)["reason"], "waiting")
        self.assertEqual(self.step(NOW + 6 * 3600)["submitted"], 1)
        self.assertEqual(self.calls[-1], "tmdb:1")

    def test_manual_and_scheduled_dispatches_share_one_durable_interval(self):
        def queue(identity, now):
            with self.db:
                self.db.execute(
                    "INSERT INTO search_requests VALUES(?, 'queued', ?, ?, ?)", (identity, now, now, PINS["movie"])
                )

        queue("tmdb:20", NOW)
        identity, pin = ui.claim(self.db, NOW, PINS)
        with patch.object(ui.time, "time", return_value=NOW + 20):
            self.assertTrue(ui.authorize_manual(self.db, identity, pin))
        ui.set_phase(self.db, identity, "waiting-import", NOW + 20)
        self.restart()
        self.assertEqual(self.step(NOW + 60)["reason"], "busy")
        self.assertEqual(self.calls, [])
        self.step(NOW + 120.5)
        self.assertEqual(self.calls, ["tmdb:1"])
        self.restart()
        queue("tmdb:21", NOW + 121)
        self.assertIsNone(ui.claim(self.db, NOW + 180, PINS))
        self.assertEqual(ui.claim(self.db, NOW + 181, PINS), ("tmdb:21", pin))

    def test_overnight_window_inclusive_start_exclusive_end(self):
        self.configure(startHour=22, endHour=4)
        policy = load_policy(self.db)
        day = NOW - 12 * 3600
        self.assertEqual(policy.window(day + 3600), day + 3600)
        self.assertEqual(policy.window(day + 4 * 3600), day + 22 * 3600)
        self.assertEqual(self.step()["reason"], "window")
        self.assertFalse(self.calls)
        self.step(day + 22 * 3600)
        self.assertEqual(self.calls, ["tmdb:1"])

    def test_backfill_requires_both_opt_ins_and_never_displaces_new_by_default(self):
        self.add("tmdb:2", new=False, seen=NOW + 1)
        self.configure(sonarr=False, moviesPerRun=1, backfill=True)
        self.step()
        self.assertEqual(self.calls, ["tmdb:1"])
        self.options.return_value = (True, False)
        self.assertEqual(self.step(NOW + DAY)["eligible"], 0)
        self.options.return_value = (True, True)
        self.configure(sonarr=False)
        self.assertEqual(self.step(NOW + DAY * 2)["eligible"], 0)
        self.configure(backfill=True, sonarr=False)
        self.step(NOW + 3 * DAY)
        self.assertEqual(self.calls, ["tmdb:1", "tmdb:2"])

    def test_pause_during_preflight_and_queue_race_do_not_charge(self):
        self.queue.side_effect = [0, 3]
        self.assertEqual(self.step()["reason"], "capacity")
        self.queue.side_effect = None
        self.live.side_effect = lambda *_: self.configure(paused=True) or True
        self.step(NOW + 60)
        self.assertEqual(self.step(NOW + 120)["reason"], "paused")
        self.assertFalse(self.calls)
        self.assertFalse(ui.meta(self.db, "scheduleUsed"))

    def test_backlog_space_manual_priority_and_no_duplicate_manual_title(self):
        self.space.return_value = False
        self.assertEqual(self.step()["reason"], "space")
        self.space.return_value = True
        with self.db:
            self.db.executemany(
                "INSERT INTO search_requests VALUES(?, 'preparing', ?, ?, ?)",
                [(f"tmdb:{key}", NOW, NOW, PINS["movie"]) for key in range(1, 5)],
            )
        self.assertEqual(self.step(NOW + 60)["reason"], "backlog")
        with self.db:
            self.db.execute("UPDATE search_requests SET phase='queued'")
        self.assertEqual(self.step(NOW + 120)["reason"], "busy")
        with self.db:
            self.db.execute("UPDATE search_requests SET phase='review'")
        self.assertEqual(self.step(NOW + 180)["reason"], "empty")
        self.assertEqual(self.calls, [])

    def test_daily_limit_cannot_be_reset_by_edit_restart_or_run_now(self):
        self.add("tvdb:4:1:1")
        self.configure(dailyLimit=1)
        self.step()
        self.restart()
        self.configure(dailyLimit=1, requested=NOW + 60)
        self.assertEqual(self.step(NOW + 60)["reason"], "daily")
        self.step(NOW + 660)
        self.assertEqual(load_policy(self.db).requested, 0)
        self.assertEqual(len(self.calls), 1)
        self.assertEqual(self.step(NOW + DAY)["used"], 1)
        self.assertEqual(len(self.calls), 2)

    def test_confirmed_miss_retries_only_after_cooldown_and_stops_at_cap(self):
        self.configure(maxAttempts=2)
        self.step()
        self.assertEqual(self.step(NOW + 60)["cooldown"], 1)
        self.restart()
        self.step(NOW + 5 * DAY)
        self.assertEqual(self.calls, ["tmdb:1"])
        self.step(NOW + 7 * DAY)
        self.assertEqual(self.calls, ["tmdb:1", "tmdb:1"])
        self.step(NOW + 7 * DAY + 60)
        self.assertEqual(self.step(NOW + 15 * DAY)["eligible"], 0)
        self.assertEqual(len(self.calls), 2)

    def interrupt_miss(self):
        self.configure(maxAttempts=2)
        self.step()
        # Let the private proof commit, then fail the shared write. Reopening
        # the file-backed request queue drops only this injected TEMP trigger.
        self.db.execute("""CREATE TEMP TRIGGER interrupt_miss BEFORE UPDATE OF missed ON schedule_attempts
                           WHEN NEW.missed=1 BEGIN SELECT RAISE(ABORT,'simulated outage'); END""")
        self.assertEqual(self.step(NOW + 60)["reason"], "unavailable")
        self.assertEqual(self.db.execute("SELECT missed FROM schedule_attempts").fetchone(), (0,))
        self.restart()
        self.live.reset_mock()

    def test_private_miss_survives_outage_and_releases_one_retry_after_cooldown(self):
        self.interrupt_miss()
        ui.update_status(self.db, lambda _: None, NOW + 2 * DAY, PINS)
        self.assertEqual(self.db.execute("SELECT phase FROM search_requests").fetchone(), ("no-match",))
        self.assertEqual(self.step(NOW + 2 * DAY)["cooldown"], 1)
        self.live.assert_not_called()
        self.assertEqual(self.db.execute("SELECT missed FROM schedule_attempts").fetchone(), (1,))
        self.assertEqual(self.calls, ["tmdb:1"])
        self.step(NOW + 7 * DAY)
        self.step(NOW + 7 * DAY + 60)
        self.restart()
        self.step(NOW + 15 * DAY)
        self.assertEqual(self.calls, ["tmdb:1", "tmdb:1"])

    def test_miss_proof_does_not_transfer_to_a_different_attempt_of_the_same_command(self):
        self.interrupt_miss()
        with self.db:
            self.db.execute("UPDATE schedule_attempts SET attempt_id='different'")
        self.step(NOW + 7 * DAY)
        self.live.assert_not_called()
        self.assertEqual(self.db.execute("SELECT missed FROM schedule_attempts").fetchone(), (0,))
        self.assertEqual(self.calls, ["tmdb:1"])

    def test_acknowledgement_alone_is_not_queried_or_retried_after_one_day(self):
        self.step()
        self.live.reset_mock()
        self.restart()
        self.step(NOW + DAY + 1)
        self.step(NOW + 7 * DAY)
        self.live.assert_not_called()
        self.assertEqual(self.db.execute("SELECT missed FROM schedule_attempts").fetchone(), (0,))
        self.assertEqual(self.calls, ["tmdb:1"])

    def test_timeout_does_not_replay_when_arr_or_controller_recovers(self):
        def lose_response(*args, **kwargs):
            with patch.object(journal, "acknowledge"):
                self.send(*args, **kwargs)
            raise TimeoutError("Arr response lost")

        self.submit.side_effect = lose_response
        self.assertEqual(self.step()["reason"], "unavailable")
        self.restart()
        ui.update_status(self.db, lambda _: None, NOW + 60)
        self.assertEqual(self.step(NOW + 60)["pendingImports"], 1)
        self.step(NOW + 10 * DAY)
        self.assertEqual(self.calls, ["tmdb:1"])

    def test_private_ack_before_shared_commit_recovers_only_exact_attempt(self):
        def after_ack(*args, **kwargs):
            self.send(*args, **kwargs)
            raise TimeoutError("Interrupted after journal acknowledgement")

        self.submit.side_effect = after_ack
        self.step()
        self.restart()
        ui.update_status(self.db, lambda _: None, NOW + 60, PINS)
        for i in range(5):
            identity = f"tmdb:{10 + i}"
            self.db.execute("INSERT INTO search_requests VALUES(?, 'no-match', 1, 1, 'old')", (identity,))
            self.db.execute(
                "INSERT INTO schedule_attempts(identity,pin,sent,attempts,command) VALUES(?,'old',?,1,7)",
                (identity, NOW - 10),
            )
        self.db.commit()
        self.assertEqual(
            self.db.execute("SELECT command FROM schedule_attempts WHERE identity='tmdb:1'").fetchone(), (101,)
        )
        self.assertEqual(self.step(NOW + 60)["cooldown"], 1)
        self.assertEqual(self.calls, ["tmdb:1"])
        self.submit.side_effect = self.send
        self.step(NOW + 7 * DAY)
        self.assertEqual(self.calls, ["tmdb:1", "tmdb:1"])

    def test_unrelated_ack_or_pre_transport_reservation_never_replays(self):
        def stop(*args, **kwargs):
            with patch.object(journal, "mark_dispatching", side_effect=TimeoutError()):
                self.send(*args, **kwargs)

        self.submit.side_effect = stop
        self.step()
        self.restart()
        journal.acknowledge(ui.search.JOURNAL_PATH, "tmdb:1", 77)
        ui.update_status(self.db, lambda _: None, NOW + 60, PINS)
        self.assertEqual(self.db.execute("SELECT phase FROM search_requests").fetchone(), ("review",))
        self.db.execute("UPDATE schedule_attempts SET attempt_id='unrelated'")
        self.db.execute("UPDATE search_requests SET phase='dispatching'")
        self.db.commit()
        journal.mark_dispatching(ui.search.JOURNAL_PATH, "tmdb:1", retry_command=77)
        journal.acknowledge(ui.search.JOURNAL_PATH, "tmdb:1", 78)
        ui.update_status(self.db, lambda _: None, NOW + 120, PINS)
        self.assertEqual(self.db.execute("SELECT command FROM schedule_attempts").fetchone(), (None,))
        self.step(NOW + 10 * DAY)
        self.assertEqual(self.calls, [])

    def test_restart_after_admission_releases_only_the_never_sent_request_and_keeps_limits(self):
        with patch.object(journal, "mark_dispatching", side_effect=TimeoutError()):
            self.step()
        self.restart()
        ui.record_interruptions(self.db, NOW + 60)
        self.assertEqual(self.db.execute("SELECT phase FROM search_requests").fetchone(), ("unsent",))
        self.assertEqual(ui.meta(self.db, "scheduleUsed"), 1)
        self.assertFalse(journal.exists(ui.search.JOURNAL_PATH, "tmdb:1", for_submission=True))
        self.step(NOW + 9 * DAY)
        self.assertEqual(self.calls, [])

    def test_interrupted_retry_restores_only_the_prior_proven_miss(self):
        self.step()
        self.step(NOW + 60)
        first = self.db.execute("SELECT command,attempt_id FROM schedule_attempts").fetchone()
        with patch.object(journal, "mark_dispatching", side_effect=TimeoutError()):
            self.step(NOW + 7 * DAY)
        self.restart()
        ui.record_interruptions(self.db, NOW + 7 * DAY + 60)
        self.assertEqual(self.db.execute("SELECT phase FROM search_requests").fetchone(), ("no-match",))
        self.assertEqual(
            self.db.execute("SELECT command,attempt_id,missed,attempts FROM schedule_attempts").fetchone(),
            (*first, 1, 2),
        )
        self.assertTrue(journal.exists(ui.search.JOURNAL_PATH, "tmdb:1", for_submission=True))
        self.assertEqual(self.step(NOW + 8 * DAY)["cooldown"], 1)
        self.assertEqual(self.calls, ["tmdb:1"])

    def test_plugin_disabled_after_retry_admission_keeps_the_miss_and_charged_cooldown(self):
        self.step()
        self.step(NOW + 60)
        first = self.db.execute("SELECT command,attempt_id FROM schedule_attempts").fetchone()
        primary = {"id": 12, "monitored": True, "hasFile": True}
        companion = {"id": 27, "monitored": True, "hasFile": False, "qualityProfileId": 7}
        titles = ("primary_radarr", "ad_radarr", (primary, primary), (companion, companion))

        def enabled():
            return not self.db.execute("SELECT 1 FROM schedule_attempts WHERE attempts=2").fetchone()

        self.submit.side_effect = self.real_submit
        with (
            patch.object(ui.search, "companion_search_enabled", side_effect=enabled),
            patch.object(ui.search, "read_manifest_bindings", return_value={"ad_radarr": ()}),
            patch.object(journal, "binding_pin", return_value=PINS["movie"]),
            patch.object(ui.search, "bound_titles", return_value=titles),
            patch.object(ui.search, "remote_call", return_value={"id": 7, "upgradeAllowed": False}),
            patch.object(ui.search, "_search_request"),
            patch.object(ui.search, "_json_response") as post,
        ):
            self.step(NOW + 7 * DAY)
            post.assert_not_called()
        self.restart()
        ui.record_interruptions(self.db, NOW + 7 * DAY + 60)
        ui.update_status(self.db, None, NOW + 7 * DAY + 60, PINS)
        self.assertEqual(self.db.execute("SELECT phase FROM search_requests").fetchone(), ("no-match",))
        self.assertEqual(
            self.db.execute("SELECT command,attempt_id,missed,attempts FROM schedule_attempts").fetchone(),
            (*first, 1, 2),
        )
        self.assertEqual(ui.meta(self.db, "scheduleUsed"), 1)
        self.assertTrue(journal.exists(ui.search.JOURNAL_PATH, "tmdb:1", for_submission=True))
        self.submit.side_effect = self.send
        self.assertEqual(self.step(NOW + 8 * DAY)["cooldown"], 1)
        self.assertEqual(self.calls, ["tmdb:1"])
        self.step(NOW + 14 * DAY)
        self.assertEqual(self.calls, ["tmdb:1", "tmdb:1"])

    def test_bad_preflight_does_not_starve_next_item(self):
        self.add("tmdb:2")
        self.live.side_effect = [False, True]
        self.assertEqual(self.step()["skipped"], 1)
        self.step(NOW + 61)
        self.assertEqual(self.calls, ["tmdb:2"])

    def test_slow_preflight_cannot_cross_closing_hour(self):
        self.configure(startHour=12, endHour=13)
        with patch("schedule_dispatch.time.monotonic", side_effect=[1, 3]):
            self.assertEqual(self.step(NOW + 3599)["reason"], "window")
        self.assertEqual(self.calls, [])
        self.assertFalse(ui.meta(self.db, "scheduleUsed"))

    def test_run_now_only_overrides_interval_and_consumes_request_once(self):
        self.step()
        self.add("tmdb:2")
        self.configure(requested=NOW + 70)
        # A proven miss no longer consumes an import slot. Fill all three download slots.
        self.queue.return_value = 3
        self.assertEqual(self.step(NOW + 70)["reason"], "capacity")
        self.queue.return_value = 0
        self.step(NOW + 132)
        self.assertEqual(load_policy(self.db).requested, 0)
        self.restart()
        self.add("tmdb:3")
        self.step(NOW + 200)
        self.assertEqual(self.calls, ["tmdb:1", "tmdb:2"])

    def test_uncertain_private_reservation_or_stale_inventory_is_not_sent(self):
        journal.reserve(ui.search.JOURNAL_PATH, "tmdb:1", PINS["movie"], 27)
        self.assertEqual(self.step()["skipped"], 1)
        self.add("tmdb:2")
        with self.stock:
            self.stock.execute("UPDATE scan SET pin='other' WHERE kind='movie'")
        self.assertEqual(self.step(NOW + DAY)["reason"], "inventory")
        self.assertFalse(self.calls)

    def test_pause_previews_inventory_without_acting_on_candidates(self):
        self.configure(paused=True)
        self.add("tvdb:7:1:1")
        report = self.step()
        self.assertEqual((report["reason"], report["eligible"]), ("paused", 2))
        self.assertIsNone(report["nextRun"])
        self.assertIsNone(report["downloads"])
        self.assertEqual([row["identity"] for row in report["preview"]], ["tmdb:1", "tvdb:7:1:1"])
        self.options.return_value = (False, False)
        empty = self.step(NOW + 60)
        self.assertEqual((empty["reason"], empty["preview"]), ("paused", []))
        self.queue.assert_not_called()
        self.live.assert_not_called()
        self.submit.assert_not_called()
        self.assertFalse(self.db.execute("SELECT 1 FROM schedule_progress").fetchone())

    def test_paused_preview_reconciles_only_prior_commands_and_preserves_cooldown(self):
        self.step()
        self.live.reset_mock()
        self.add("tmdb:2")
        self.configure(paused=True)
        paused = self.step(NOW + 60)
        self.assertEqual((paused["cooldown"], paused["eligible"]), (1, 1))
        self.live.assert_called_once_with({"test": True}, "tmdb:1", NOW, 101)
        self.assertEqual(self.calls, ["tmdb:1"])

    def test_stale_title_then_missing_file_do_not_block_the_other_provider(self):
        self.add("tmdb:2")
        self.add("tvdb:7:1:1")
        self.live.side_effect = [ui.search.TitleUnavailable(), ui.search.ImportPending(), True]
        self.assertEqual(self.step()["skipped"], 1)
        self.restart()
        self.assertEqual(self.step(NOW + 60)["skipped"], 2)
        self.assertEqual(self.step(NOW + 120)["used"], 1)
        self.assertEqual(self.calls, ["tvdb:7:1:1"])

    def test_provider_failure_keeps_the_head_instead_of_skipping_titles(self):
        self.add("tmdb:2")
        self.live.side_effect = [TimeoutError(), ValueError("Incomplete queue"), RuntimeError("Unavailable"), True]
        for offset in (0, 60, 120):
            report = self.step(NOW + offset)
            self.assertEqual((report["reason"], report["skipped"], report["used"]), ("unavailable", 0, 0))
        self.step(NOW + 180)
        self.assertEqual(self.calls, ["tmdb:1"])

    def fill_history(self):
        total = self.db.execute("SELECT count(*) FROM search_requests").fetchone()[0]
        with self.db:
            self.db.executemany(
                "INSERT INTO search_requests VALUES(?, 'ready', ?, ?, ?)",
                ((f"tmdb:{key}", NOW, NOW, PINS["movie"]) for key in range(10000, 20000 - total)),
            )
        return True

    def test_large_history_admits_new_work_without_resetting_retry_limits(self):
        self.configure(moviesPerRun=1, maxAttempts=2)
        self.step()
        self.fill_history()
        self.restart()
        self.assertEqual(self.step(NOW + 60)["cooldown"], 1)
        self.step(NOW + 7 * DAY)
        self.step(NOW + 7 * DAY + 60)
        self.add("tmdb:2", seen=NOW + 8 * DAY)
        self.step(NOW + 15 * DAY)
        self.assertEqual(self.calls, ["tmdb:1", "tmdb:1", "tmdb:2"])
        self.assertEqual(self.db.execute("SELECT count(*) FROM search_requests").fetchone()[0], 10001)

    def test_history_growth_during_preflight_does_not_drop_a_new_request(self):
        self.live.side_effect = lambda *_: self.fill_history()
        self.assertEqual(self.step()["used"], 1)
        self.assertEqual(self.calls, ["tmdb:1"])
        self.assertEqual(self.db.execute("SELECT count(*) FROM search_requests").fetchone()[0], 10001)

    def test_manual_request_during_preflight_wins_without_scheduled_send(self):
        def reserve(*_):
            with self.db:
                self.db.execute(
                    "INSERT INTO search_requests VALUES('tmdb:1','queued',?,?,?)", (NOW, NOW, PINS["movie"])
                )
            return True

        self.live.side_effect = reserve
        self.assertEqual(self.step()["used"], 0)
        self.assertFalse(self.calls)
        self.assertFalse(self.db.execute("SELECT 1 FROM schedule_attempts").fetchone())
