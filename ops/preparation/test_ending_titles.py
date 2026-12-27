import sqlite3
import unittest
from contextlib import closing
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch

import monitor
from ending_titles import publish_titles


class EndingTitleIndexTests(unittest.TestCase):
    def setUp(self):
        temporary = TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name)
        self.checkpoint = self.root / "remediation.json"
        self.index = self.root / "ending-titles.sqlite"
        self.enterContext(patch.object(monitor, "STATE_PATH", self.checkpoint))

    def test_compaction_and_restart_keep_healthy_titles_without_ready_signatures(self):
        sources = {f"/library/Film {index:05d}/Film {index:05d}.mkv" for index in range(80_000)}
        state = {"readySignatures": dict.fromkeys(sources, "a" * 64)}
        with patch.object(monitor, "ready_receipt_sources", return_value=sources):
            monitor.rebuild_ready_index(state, 0.9, publish=True)
            monitor.checkpoint_state(state)
            reopened = monitor.load_state()
            self.assertEqual(reopened["readySignatures"], {})
            self.assertEqual(reopened["readyCount"], len(sources))
            self.assertLessEqual(self.checkpoint.stat().st_size, monitor.STATE_MAX_BYTES)
            with closing(sqlite3.connect(self.index.as_uri() + "?mode=ro", uri=True)) as db:
                self.assertEqual(db.execute("SELECT count(*) FROM titles").fetchone()[0], len(sources))
                self.assertEqual(
                    db.execute("SELECT revision FROM snapshot").fetchone()[0], reopened["endingTitles"]["revision"]
                )
                source = "/library/Film 79999/Film 79999.mkv"
                self.assertEqual(
                    db.execute("SELECT id, source FROM titles WHERE term='film 79999'").fetchone(),
                    (monitor.issue_id(source), source),
                )
            monitor.rebuild_ready_index(reopened, 0.9, publish=True)
            self.assertEqual(state["endingTitles"], reopened["endingTitles"])
            self.index.unlink()
            monitor.rebuild_ready_index(reopened, 0.9, publish=True)
            self.assertTrue(self.index.is_file())

    def test_partial_rebuild_preserves_previous_complete_index_and_retry_state(self):
        state = {"endingTitles": publish_titles(self.checkpoint, {"/films/first.mkv"}, None)}
        with (
            patch.object(monitor, "ready_receipt_sources", return_value={"/films/second.mkv"}),
            patch("ending_titles.title_row", side_effect=sqlite3.OperationalError("interrupted")),
        ):
            monitor.rebuild_ready_index(state, 0.9, publish=True)
        self.assertEqual(state["endingTitles"], {"unavailable": True})
        with closing(sqlite3.connect(self.index.as_uri() + "?mode=ro", uri=True)) as db:
            self.assertEqual(db.execute("SELECT source FROM titles").fetchall(), [("/films/first.mkv",)])
        self.assertEqual(list(self.root.glob(".ending-titles-*")), [])

    def test_dry_run_and_controller_do_not_publish_a_preparation_cache(self):
        with (
            patch.object(monitor, "ready_receipt_sources", return_value={"/films/first.mkv"}),
            patch.object(monitor, "discover_pairs", return_value=[]),
        ):
            monitor.monitor_cycle(True, False, True)
            self.assertFalse(self.index.exists())
            monitor.monitor_cycle(False, True, False)
            self.assertFalse(self.index.exists())
