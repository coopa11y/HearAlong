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
import search_journal as journal
import ui_search_requests as ui
from test_ready_index import ready_publication

FIXTURE_BINDING = ("v1:" + "a" * 64, "primary", "companion")


class UiSearchTests(unittest.TestCase):
    def test_handoff_reuses_the_existing_dispatch_and_import_workflow_once(self):
        with TemporaryDirectory() as folder:
            root = Path(folder).resolve()
            request_db, handoff = root / "requests.sqlite", root / "journal.sqlite"
            now = 50_000
            env = {
                "HEARALONG_UI_COMPANION_SEARCH": "0",
                "HEARALONG_COMPANION_SEARCH": "1",
                "HEARALONG_CONTROLLER_ONLY": "1",
                "HEARALONG_COMPANION_SEARCH_REQUEST_DB": str(request_db),
                "HEARALONG_ARR_PAIR_DB": str(handoff),
            }
            with closing(sqlite3.connect(request_db)) as db, db:
                ui.schema(db)
                db.execute("INSERT INTO search_requests VALUES ('tmdb:42','queued',?,?,'fixture-pin')", (now, now))

            def submit(_manifest, filename, kind, external_id, *, expected_pin, authorize):
                self.assertEqual((kind, external_id), ("movie", 42))
                self.assertEqual(expected_pin, "fixture-pin")
                journal.reserve(filename, "tmdb:42", "fixture-pin", 17)
                self.assertTrue(authorize())
                journal.mark_dispatching(filename, "tmdb:42")
                raise RuntimeError("Simulated unconfirmed Arr response")

            def phase():
                with closing(sqlite3.connect(request_db)) as db:
                    return db.execute("SELECT phase FROM search_requests WHERE identity='tmdb:42'").fetchone()[0]

            with (
                patch.dict(os.environ, env),
                patch.object(ui.search, "JOURNAL_PATH", handoff),
                patch.object(ui.search, "load_manifest", return_value={"fixture": True}),
                patch.object(ui, "published_bindings", return_value={"movie": "fixture-pin"}),
                patch.object(ui.search, "submit", side_effect=submit) as dispatch,
                patch.object(ui.search, "resume_pending") as collect,
                patch.object(ui, "preparation_phase", return_value="ready"),
                patch.object(ui.time, "time", return_value=now) as clock,
            ):
                ui.tick(lambda _: None)
                dispatch.assert_not_called()
                self.assertEqual(phase(), "queued")
                os.environ["HEARALONG_UI_COMPANION_SEARCH"] = "1"
                ui.tick(lambda _: None)
                dispatch.assert_called_once()
                collect.assert_called_once()
                self.assertEqual(phase(), "delivery-unknown")
                clock.return_value += 62
                ui.tick(lambda _: None)
                dispatch.assert_called_once()
                journal.complete(
                    handoff,
                    "tmdb:42",
                    "movie",
                    "movie.mkv",
                    "companion.mkv",
                    pin="fixture-pin",
                    binding=FIXTURE_BINDING,
                    reservation=journal.check_binding(handoff, "tmdb:42", "fixture-pin"),
                )
                clock.return_value += 62
                ui.tick(lambda _: None)
                self.assertEqual(phase(), "ready")

    def test_manual_interval_starts_after_slow_preflight_and_survives_restart(self):
        root = Path(self.enterContext(TemporaryDirectory())).resolve()
        queue, private = root / "queue.sqlite", root / "journal.sqlite"
        env = {
            "HEARALONG_UI_COMPANION_SEARCH": "1",
            "HEARALONG_COMPANION_SEARCH_REQUEST_DB": str(queue),
            "HEARALONG_ARR_PAIR_DB": str(private),
        }
        sent = []

        def enqueue(identity, now):
            with closing(sqlite3.connect(queue)) as db, db:
                ui.schema(db)
                db.execute("INSERT INTO search_requests VALUES (?, 'queued', ?, ?, 'pin')", (identity, now, now))

        def verify(_bindings, _kind, movie, *_):
            if movie == 1:
                clock.return_value += 20.25
            return "ad_radarr", movie, "scope", "records"

        def post(*_):
            sent.append(clock.return_value)
            return {"id": len(sent)}

        with (
            patch.dict(os.environ, env),
            patch.object(ui.time, "time", return_value=4000) as clock,
            patch.object(ui.search, "JOURNAL_PATH", private),
            patch.object(ui.search, "companion_search_enabled", return_value=True),
            patch.object(ui.search, "load_manifest", return_value={"fixture": True}),
            patch.object(ui.search, "read_manifest_bindings", return_value={"ad_radarr": ()}),
            patch.object(ui, "published_bindings", return_value={"movie": "pin"}),
            patch.object(journal, "binding_pin", return_value="pin"),
            patch.object(ui.search, "verify_target", side_effect=verify),
            patch.object(ui.search, "_search_request"),
            patch.object(ui.search, "_json_response", side_effect=post),
            patch.object(ui.search, "resume_pending"),
        ):
            enqueue("tmdb:1", 4000)
            ui.tick(None)
            self.assertEqual(sent, [4020.25])
            enqueue("tmdb:2", 4021)
            for now in (4060, 4080):
                clock.return_value = now
                ui.tick(None)  # Reopens both SQLite databases on every pass.
                self.assertEqual(sent, [4020.25])
            clock.return_value = 4081
            ui.tick(None)
            self.assertEqual(sent, [4020.25, 4081])

    def test_late_repair_only_accepts_verified_audio_and_does_not_hold_up_new_work(self):
        with closing(sqlite3.connect(":memory:")) as db:
            ui.schema(db)
            db.executemany(
                "INSERT INTO search_requests VALUES (?,?,0,0,'pin')",
                [(f"tmdb:{i}", "waiting-import") for i in range(6)],
            )
            now = ui.WAIT_LIMIT + 1
            with patch.object(ui, "journal_phase", return_value="waiting-import"):
                ui.update_status(db, None, now)
            db.execute("INSERT INTO search_requests VALUES ('tmdb:9','dispatching',?,?, 'pin')", (now, now))
            with patch.object(
                ui,
                "journal_phase",
                side_effect=["waiting-import", "unsent", "no-match", OSError(), "ready", "ready", "ready"],
            ) as check:
                ui.update_status(db, None, now + ui.REVIEW_INTERVAL)
                self.assertEqual(check.call_count, 5)
                self.assertEqual(
                    db.execute("SELECT phase FROM search_requests WHERE identity='tmdb:9'").fetchone(),
                    ("waiting-import",),
                )
                db.execute("DELETE FROM search_requests WHERE identity='tmdb:9'")
                ui.update_status(db, None, now + ui.REVIEW_INTERVAL + 1)
                self.assertEqual(check.call_count, 7)
                self.assertEqual(
                    [r[0] for r in db.execute("SELECT phase FROM search_requests ORDER BY identity")],
                    ["review"] * 3 + ["ready"] * 3,
                )

    def test_only_expired_queued_request_is_safe_to_confirm_again(self):
        with closing(sqlite3.connect(":memory:")) as db:
            ui.schema(db)
            db.executemany(
                "INSERT INTO search_requests VALUES (?,?,0,0,'fixture-pin')",
                [("tmdb:1", "queued"), ("tmdb:2", "dispatching")],
            )
            db.commit()
            with patch.object(ui, "journal_phase", return_value="review"):
                ui.update_status(db, lambda _: None, 10_000)
                self.assertIsNone(ui.claim(db, 10_000, {}))
            self.assertEqual(
                db.execute("SELECT phase FROM search_requests ORDER BY identity").fetchall(), [("unsent",), ("review",)]
            )

    def test_restart_unlocks_only_a_confirmed_cancellation_on_the_original_binding(self):
        with TemporaryDirectory() as folder, closing(sqlite3.connect(":memory:")) as db:
            state = Path(folder).resolve() / "journal.sqlite"
            ui.schema(db)
            for number in range(1, 6):
                identity = f"tmdb:{number}"
                journal.reserve(state, identity, "different" if number == 2 else "pin", number)
                db.execute("INSERT INTO search_requests VALUES (?, 'dispatching', 4000, 4000, 'pin')", (identity,))
            for number in (1, 2, 3):
                self.assertTrue(journal.cancel_unsent(state, f"tmdb:{number}"))
            journal.acknowledge(state, "tmdb:3", 5)  # Contradictory evidence must fail closed.
            journal.mark_dispatching(state, "tmdb:4")  # Arr may already have accepted this one.
            with patch.object(ui.search, "JOURNAL_PATH", state):
                ui.update_status(db, lambda _: None, 4001)
                self.assertIsNone(ui.claim(db, 4002, {"movie": "pin"}))
            self.assertEqual(
                db.execute("SELECT phase FROM search_requests ORDER BY identity").fetchall(),
                [("unsent",), ("review",), ("review",), ("delivery-unknown",), ("review",)],
            )

    def test_preflight_rejection_is_not_an_automatic_retry(self):
        with TemporaryDirectory() as folder:
            queue = Path(folder).resolve() / "queue.sqlite"
            env = {
                "HEARALONG_COMPANION_SEARCH_REQUEST_DB": str(queue),
                "HEARALONG_UI_COMPANION_SEARCH": "1",
                "HEARALONG_ARR_PAIR_DB": str(ui.search.JOURNAL_PATH),
            }
            with closing(sqlite3.connect(queue)) as db, db:
                ui.schema(db)
                db.execute("INSERT INTO search_requests VALUES ('tmdb:42','queued',4000,4000,'pin')")
            with (
                patch.dict(os.environ, env),
                patch.object(ui.search, "companion_search_enabled", return_value=True),
                patch.object(ui.search, "load_manifest", return_value={"enabled": True}),
                patch.object(ui, "published_bindings", return_value={"movie": "pin"}),
                patch.object(ui.time, "time", return_value=4001) as clock,
                patch.object(ui.search, "submit", side_effect=ui.search.NotSubmitted("profile")) as submit,
            ):
                ui.tick(lambda _: None)
                clock.return_value += 120
                ui.tick(lambda _: None)
                submit.assert_called_once()
            with closing(sqlite3.connect(queue)) as db:
                self.assertEqual(db.execute("SELECT phase FROM search_requests").fetchone(), ("unsent",))
                self.assertEqual(ui.meta(db, "lastDispatch"), 0)

    def test_interruption_before_schedule_admission_needs_manual_confirmation_without_charging(self):
        with TemporaryDirectory() as folder, closing(sqlite3.connect(":memory:")) as db:
            state = Path(folder).resolve() / "journal.sqlite"
            ui.schema(db)
            journal.reserve(state, "tmdb:10", "pin", 14, attempt_id="pending")
            with patch.object(ui.search, "JOURNAL_PATH", state):
                ui.record_interruptions(db, 1000)
                ui.record_interruptions(db, 2000)
                self.assertIsNone(ui.claim(db, 2001, {"movie": "pin"}))
            self.assertEqual(
                db.execute("SELECT identity,phase FROM search_requests").fetchall(), [("tmdb:10", "unsent")]
            )
            self.assertEqual(ui.meta(db, "scheduleUsed"), 0)
            self.assertFalse(journal.exists(state, "tmdb:10", for_submission=True))

    def test_manual_live_submission_is_protected_and_recovery_survives_a_failed_queue_write(self):
        root = Path(self.enterContext(TemporaryDirectory())).resolve()
        queue, state = root / "queue.sqlite", root / "journal.sqlite"
        self.enterContext(patch.object(ui.search, "JOURNAL_PATH", state))
        with closing(sqlite3.connect(queue)) as db, db:
            ui.schema(db)
            with journal.submission_guard(state) as free:
                self.assertTrue(free)
                for number in range(1, 4):
                    identity = f"tmdb:{number}"
                    db.execute("INSERT INTO search_requests VALUES (?, 'dispatching', 1, 1, 'pin')", (identity,))
                    journal.reserve(state, identity, "pin", number)
                journal.mark_dispatching(state, "tmdb:2")
                journal.mark_dispatching(state, "tmdb:3")
                journal.acknowledge(state, "tmdb:3", 27)
                ui.record_interruptions(db, 1000)
                self.assertTrue(journal.exists(state, "tmdb:1", for_submission=True))
            db.execute("""CREATE TEMP TRIGGER offline BEFORE UPDATE OF phase ON search_requests
                          BEGIN SELECT RAISE(ABORT, 'queue offline'); END""")
            with self.assertRaises(sqlite3.IntegrityError):
                ui.record_interruptions(db, 1100)
            self.assertTrue(journal.exists(state, "tmdb:1", for_submission=True))
        with closing(sqlite3.connect(queue)) as db:
            ui.record_interruptions(db, 1200)
            ui.update_status(db, None, 1200)
            self.assertIsNone(ui.claim(db, 1201, {"movie": "pin"}))
            self.assertEqual(
                db.execute("SELECT phase FROM search_requests ORDER BY identity").fetchall(),
                [("unsent",), ("delivery-unknown",), ("waiting-import",)],
            )
            self.assertFalse(journal.exists(state, "tmdb:1", for_submission=True))
            for identity in ("tmdb:2", "tmdb:3"):
                self.assertTrue(journal.exists(state, identity, for_submission=True))

    def test_completed_search_becomes_history_on_replacement_or_new_binding(self):
        with TemporaryDirectory() as folder, closing(sqlite3.connect(":memory:")) as db:
            state = Path(folder).resolve() / "journal.sqlite"
            ui.schema(db)
            db.execute("INSERT INTO search_requests VALUES('tmdb:10','ready',1,1,'pin')")
            journal.reserve(state, "tmdb:10", "pin", 14)
            journal.mark_dispatching(state, "tmdb:10")
            journal.acknowledge(state, "tmdb:10", 41)
            journal.complete(
                state,
                "tmdb:10",
                "movie",
                "primary.mkv",
                "alternate.mkv",
                pin="pin",
                binding=FIXTURE_BINDING,
                reservation=journal.check_binding(state, "tmdb:10", "pin"),
            )
            with (
                patch.object(ui.search, "JOURNAL_PATH", state),
                patch.object(ui, "preparation_phase", side_effect=["preparing", "ready", "ready"]),
                patch.object(ui.search, "submit") as send,
            ):
                for now, pin, expected in [
                    (100, "pin", "previously-ready"),
                    (200, "pin", "ready"),
                    (300, "new", "previously-ready"),
                ]:
                    ui.update_status(db, lambda _: None, now, {"movie": pin})
                    self.assertEqual(
                        db.execute("SELECT phase,binding_pin FROM search_requests").fetchone(), (expected, "pin")
                    )
                    self.assertTrue(journal.exists(state, "tmdb:10", for_submission=True))
                send.assert_not_called()

    def test_key_rotation_requires_a_reverified_collection_for_ready_status(self):
        state = Path(self.enterContext(TemporaryDirectory())).resolve() / "journal.sqlite"
        self.enterContext(patch.object(ui.search, "JOURNAL_PATH", state))
        self.enterContext(patch.object(ui, "preparation_phase", return_value="ready"))
        journal.reserve(state, "tmdb:10", "original", 14)
        journal.mark_dispatching(state, "tmdb:10", collection_scope="pair", records="[1, 1, 14, 14]")
        journal.defer(state, "tmdb:10", held=True)
        with closing(sqlite3.connect(":memory:")) as db:
            ui.schema(db)
            db.execute("INSERT INTO search_requests VALUES('tmdb:10','review',1,1,'original')")
            ui.update_status(db, None, 500, {"movie": "new"})
            self.assertEqual(db.execute("SELECT phase FROM search_requests").fetchone(), ("review",))
            journal.complete(
                state,
                "tmdb:10",
                "movie",
                "primary.mkv",
                "alternate.mkv",
                pin="new",
                binding=FIXTURE_BINDING,
                reservation=journal.check_binding(state, "tmdb:10", "new", collection_scope="pair"),
            )
            for now, active, expected in [
                (900, "new", "ready"),
                (1000, "other", "previously-ready"),
                (1100, "new", "ready"),
            ]:
                ui.update_status(db, None, now, {"movie": active})
                self.assertEqual(
                    db.execute("SELECT phase,binding_pin FROM search_requests").fetchone(), (expected, "new")
                )
            self.assertEqual(db.execute("SELECT original_pin FROM search_collection_history").fetchone(), ("original",))

    def test_ready_status_requires_the_imported_pair_generation(self):
        with TemporaryDirectory() as folder:
            root = Path(folder).resolve()
            primary, companion = root / "first" / "movie.mkv", root / "second" / "alternate.mkv"
            roots = []
            for index, folder in enumerate((primary.parent, companion.parent)):
                marker = f"hearalong-identity-{index:032x}"
                (folder / marker).mkdir(parents=True)
                roots.append(journal.mount_identity(folder, marker))
            audio, receipt = root / "ready.mka", root / "movie.hearalong.json"
            for candidate in (primary, companion, audio):
                candidate.write_bytes(b"fixture")
            details = ready_publication(primary, companion, audio, "/movies/movie.mkv")
            proof = details.pop("pairGeneration")
            pair = ("movie", primary.name, companion.name, *roots)
            mapping = (None, primary.parent, None, None, companion.parent, None, "movie")
            policy = root / "policy.json"
            with (
                patch.dict(
                    os.environ,
                    {"HEARALONG_WORKER_POLICY_FILE": str(policy), "HEARALONG_PREPARATION_MINIMUM_CONFIDENCE": "0.9"},
                ),
                patch.object(ui, "MAPPINGS", [mapping]),
                patch.object(ui, "output_paths", return_value=(audio, receipt, None, details["sourcePath"])),
            ):
                inspect = lambda name: details if name == receipt else None
                self.assertEqual(ui.preparation_phase(pair, inspect), "preparing")
                details["pairGeneration"] = proof
                self.assertEqual(ui.preparation_phase(pair, inspect), "ready")
                self.assertEqual(ui.preparation_phase((*pair[:-1], "stale"), inspect), "review")
                policy.write_text(
                    json.dumps(
                        {
                            "version": 2,
                            "preparation": {
                                "minimumConfidence": 0.99,
                                "track": {"language": "eng", "kind": "description"},
                            },
                        }
                    )
                )
                self.assertEqual(ui.preparation_phase(pair, inspect), "review")
                policy.unlink()
                audio.write_bytes(b"corrupt")
                self.assertEqual(ui.preparation_phase(pair, inspect), "review")
                audio.write_bytes(b"fixture")
                self.assertEqual(ui.preparation_phase(pair, inspect), "ready")
                audio.unlink()
                self.assertEqual(ui.preparation_phase(pair, inspect), "review")
