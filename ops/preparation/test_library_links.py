import os
import sqlite3
import tempfile
import unittest
from contextlib import closing
from pathlib import Path
from unittest.mock import patch

import library_links


class LibraryLinkTests(unittest.TestCase):
    def test_apply_is_off_by_default_before_reading_any_bindings(self):
        with patch.dict(os.environ, {}, clear=True), patch.object(library_links, "load_manifest") as manifest:
            with self.assertRaisesRegex(ValueError, "not enabled"):
                library_links.run_library_links(apply=True)
            manifest.assert_not_called()

    @unittest.skipUnless(os.name == "posix", "descriptor-based link operations need a POSIX filesystem")
    def test_preview_adopt_update_and_never_replace_manual_files(self):
        with tempfile.TemporaryDirectory() as temp, closing(sqlite3.connect(":memory:")) as db:
            root = Path(temp).resolve()
            db.execute("CREATE TABLE managed (destination TEXT PRIMARY KEY, target TEXT NOT NULL)")
            (root / "media.mkv").symlink_to("/primary/one.mkv")
            (root / "manual.mkv").write_text("leave intact")
            relative = Path("media.mkv")
            initial = {relative: Path("/primary/one.mkv"), Path("manual.mkv"): Path("/primary/manual.mkv")}
            self.assertEqual(
                library_links.reconcile_plan(db, root, initial, apply=False),
                {"matching": 1, "new": 0, "updated": 0, "conflict": 1},
            )
            self.assertEqual(db.execute("SELECT COUNT(*) FROM managed").fetchone()[0], 0)
            library_links.reconcile_plan(db, root, initial, apply=True)
            final = {relative: Path("/companion/one.mkv"), Path("new/two.mkv"): Path("/primary/two.mkv")}
            self.assertEqual(
                library_links.reconcile_plan(db, root, final, apply=True),
                {"matching": 0, "new": 1, "updated": 1, "conflict": 0},
            )
            self.assertEqual(os.readlink(root / relative), "/companion/one.mkv")
            self.assertEqual((root / "manual.mkv").read_text(), "leave intact")
            (root / "escape").symlink_to(root / "new")
            with self.assertRaises(OSError):
                library_links.reconcile_plan(db, root, {Path("escape/bad.mkv"): Path("/primary/bad.mkv")}, apply=True)
