import json
import os
from pathlib import Path
import sqlite3
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

from test_mappings import TEST_MAPPINGS

os.environ["HEARALONG_PREPARATION_MAPPINGS"] = json.dumps(TEST_MAPPINGS)
import ui_search_requests as ui  # noqa: E402
import search_journal as journal  # noqa: E402


class UiSearchTests(unittest.TestCase):
    def test_handoff_reuses_the_existing_dispatch_and_import_workflow_once(self):
        with TemporaryDirectory() as folder:
            root = Path(folder).resolve()
            request_db, handoff = root / "requests.sqlite", root / "journal.sqlite"
            now = 50_000
            env = {"HEARALONG_UI_COMPANION_SEARCH": "0", "HEARALONG_COMPANION_SEARCH": "1",
                   "HEARALONG_CONTROLLER_ONLY": "1", "HEARALONG_COMPANION_SEARCH_REQUEST_DB": str(request_db),
                   "HEARALONG_ARR_PAIR_DB": str(handoff)}
            with sqlite3.connect(request_db) as db:
                ui.schema(db)
                db.execute("INSERT INTO search_requests VALUES ('tmdb:42','queued',?,?,'fixture-pin')", (now, now))
            db.close()

            def submit(_manifest, filename, kind, external_id, *, expected_pin):
                self.assertEqual((kind, external_id), ("movie", 42))
                self.assertEqual(expected_pin, "fixture-pin")
                journal.reserve(filename, "tmdb:42", "fixture-pin", 17)
                journal.mark_dispatching(filename, "tmdb:42")
                raise RuntimeError("Simulated unconfirmed Arr response")

            def phase():
                db = sqlite3.connect(request_db)
                try:
                    return db.execute("SELECT phase FROM search_requests WHERE identity='tmdb:42'").fetchone()[0]
                finally:
                    db.close()

            with (patch.dict(os.environ, env), patch.object(ui.search, "JOURNAL_PATH", handoff),
                  patch.object(ui.search, "load_manifest", return_value={"fixture": True}),
                  patch.object(ui, "published_bindings", return_value={"movie": "fixture-pin"}),
                  patch.object(ui.search, "submit", side_effect=submit) as dispatch,
                  patch.object(ui.search, "resume_pending") as collect,
                  patch.object(ui, "preparation_phase", return_value="ready"),
                  patch.object(ui.time, "time", return_value=now) as clock):
                ui.tick(lambda _: None)
                dispatch.assert_not_called()
                self.assertEqual(phase(), "queued")
                os.environ["HEARALONG_UI_COMPANION_SEARCH"] = "1"
                ui.tick(lambda _: None)
                dispatch.assert_called_once()
                collect.assert_called_once()
                self.assertEqual(phase(), "waiting-import")
                clock.return_value += 62
                ui.tick(lambda _: None)
                dispatch.assert_called_once()
                journal.complete(handoff, "tmdb:42", "movie", "movie.mkv", "companion.mkv")
                clock.return_value += 62
                ui.tick(lambda _: None)
                self.assertEqual(phase(), "ready")

    def test_stale_queue_and_interrupted_unsubmitted_request_go_to_review(self):
        with sqlite3.connect(":memory:") as db:
            ui.schema(db)
            db.executemany("INSERT INTO search_requests VALUES (?,?,0,0,'fixture-pin')",
                           [("tmdb:1", "queued"), ("tmdb:2", "dispatching")])
            db.commit()
            with patch.object(ui, "journal_phase", return_value="review"):
                ui.update_status(db, lambda _: None, 10_000)
                self.assertIsNone(ui.claim(db, 10_000, {}))
            self.assertEqual(db.execute("SELECT DISTINCT phase FROM search_requests").fetchall(), [("review",)])

    def test_ready_status_requires_the_imported_pair_generation(self):
        with TemporaryDirectory() as folder:
            root = Path(folder).resolve()
            primary, companion = root / "movie.mkv", root / "alternate.mkv"
            audio, receipt = root / "ready.mka", root / "movie.hearalong.json"
            for candidate in (primary, companion, audio):
                candidate.touch()
            proof = ui.pair_generation(primary.stat(), companion.stat())
            details = {"state": "ready", "sourcePath": "/movies/movie.mkv", "audioFile": audio.name, "pairGeneration": []}
            pair = ("movie", primary.name, companion.name)
            with (patch.object(ui, "MAPPINGS", [(None, root, None, None, root, None, "movie")]),
                  patch.object(ui, "output_paths", return_value=(audio, receipt, None, details["sourcePath"]))):
                inspect = lambda name: details if name == receipt else None
                self.assertEqual(ui.preparation_phase(pair, inspect), "preparing")
                details["pairGeneration"] = proof
                self.assertEqual(ui.preparation_phase(pair, inspect), "ready")
