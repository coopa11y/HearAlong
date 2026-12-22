"""The worker has no Arr credentials. It can only reopen a controller-approved pair on the same storage."""

import sqlite3
import unittest
from contextlib import closing
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch

import companion_search as search
import search_journal as journal
from imported_pairs import imported_pairs


class ImportedPairsTests(unittest.TestCase):
    def setUp(self):
        self.root = Path(self.enterContext(TemporaryDirectory())).resolve()
        self.path = self.root / "pairs.sqlite"
        self.enterContext(patch.object(search, "JOURNAL_PATH", self.path))
        self.roles = search.target_roles("movie")
        self.bindings = {}
        self.files = []
        for index, role in enumerate(self.roles):
            folder = self.root / role
            marker = f"hearalong-identity-{index:032x}"
            (folder / marker).mkdir(parents=True)
            media = folder / "Title" / f"{role}.mkv"
            media.parent.mkdir()
            media.touch()
            self.bindings[role] = (f"https://{role}.invalid", "credential-digest", "/media", folder, marker, "key")
            self.files.append(media)
        self.pin = journal.binding_pin(self.bindings, self.roles)
        self.identity = "tmdb:123"
        journal.reserve(self.path, self.identity, self.pin, 123)
        journal.mark_dispatching(self.path, self.identity)
        journal.acknowledge(self.path, self.identity, 18)

    def collect(self):
        def title(role):
            record = {
                "id": 123,
                "path": "/media/Title",
                "hasFile": True,
                "movieFile": {"relativePath": f"{role}.mkv"},
            }
            return record, record

        left, right = self.roles
        with (
            patch.object(search, "companion_search_enabled", return_value=True),
            patch.object(search, "read_manifest_bindings", return_value=self.bindings),
            patch.object(search, "bound_titles", return_value=(left, right, title(left), title(right))),
        ):
            search.collect({}, self.path, "movie", 123)

    def pairs(self, roots=None):
        primary, companion = roots or [self.bindings[role][3] for role in self.roles]
        mappings = [(None, primary, None, None, companion, None, "movie")]
        return imported_pairs(self.path, mappings, {".mkv"})

    def test_replacement_root_with_identical_relative_names_and_marker_is_held(self):
        self.collect()
        self.assertEqual(self.pairs(), [tuple(self.files)])
        for index, role in enumerate(self.roles):
            with self.subTest(role=role):
                roots = [self.bindings[name][3] for name in self.roles]
                replacement = self.root / f"replacement-{index}"
                (replacement / self.bindings[role][4]).mkdir(parents=True)
                (replacement / "Title").mkdir()
                (replacement / "Title" / self.files[index].name).touch()
                roots[index] = replacement
                self.assertEqual(self.pairs(roots), [])
        binding = self.bindings[self.roles[0]]
        (binding[3] / binding[4]).rmdir()
        self.assertEqual(self.pairs(), [])
        self.assertTrue(journal.exists(self.path, self.identity, for_submission=True))

    def test_binding_change_and_disconnect_hold_pairs_but_rotation_and_restart_keep_them(self):
        self.collect()
        role = self.roles[1]
        endpoint, _, root, local, marker, _ = self.bindings[role]
        rotated = (endpoint, "new-digest", root, local, marker, "new-key")
        self.bindings[role] = rotated
        self.assertNotEqual(journal.binding_pin(self.bindings, self.roles), self.pin)
        search.refresh_imports(self.bindings)
        self.assertEqual(self.pairs(), [tuple(self.files)])
        for changed in ({}, {**self.bindings, role: ("https://other.invalid", *rotated[1:])}):
            search.refresh_imports(changed)
            self.assertEqual(self.pairs(), [])
            self.assertTrue(journal.exists(self.path, self.identity, for_submission=True))
            search.refresh_imports(self.bindings)
            self.assertEqual(self.pairs(), [tuple(self.files)])
        with closing(sqlite3.connect(self.path)) as db:
            self.assertEqual(db.execute("SELECT command_id,handoff FROM submitted").fetchone(), (18, "collected"))

    def test_legacy_rows_stay_held_until_revalidated_by_collection(self):
        with closing(sqlite3.connect(self.path)) as db, db:
            db.execute("CREATE TABLE imported(identity TEXT PRIMARY KEY,kind TEXT,primary_rel TEXT,companion_rel TEXT)")
            db.execute("UPDATE submitted SET handoff='collected'")
            db.executemany(
                "INSERT INTO imported VALUES(?, 'movie', 'Title/primary_radarr.mkv', 'Title/ad_radarr.mkv')",
                [(self.identity,), ("tmdb:456",)],
            )
        search.refresh_imports(self.bindings)
        self.assertEqual(self.pairs(), [])
        self.collect()
        self.assertEqual(self.pairs(), [tuple(self.files)])
        with closing(sqlite3.connect(self.path)) as db, db:
            self.assertEqual(db.execute("SELECT scope FROM imported WHERE identity='tmdb:456'").fetchone(), (None,))
            future = "v2:" + "a" * 64
            db.execute("UPDATE import_bindings SET scope=?", (future,))
            db.execute("UPDATE imported SET scope=?", (future,))
        self.assertEqual(self.pairs(), [])
        with self.assertRaises(journal.SearchHeld):
            journal.reserve(self.path, self.identity, self.pin, 123)
