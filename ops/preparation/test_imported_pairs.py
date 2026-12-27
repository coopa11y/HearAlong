"""The worker has no Arr credentials. It can only reopen a controller-approved pair on the same storage."""

import os
import sqlite3
import unittest
from contextlib import closing
from hashlib import sha256
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch

import companion_search as search
import search_journal as journal
from imported_pairs import imported_pairs


class PendingKeyRotationTests(unittest.TestCase):
    def setUp(self):
        self.root = Path(self.enterContext(TemporaryDirectory())).resolve()
        self.path = self.root / "pairs.sqlite"
        self.roles = search.target_roles("movie")
        self.bindings = {}
        self.titles = {}
        for index, role in enumerate(self.roles, 1):
            local = self.root / role
            marker = f"hearalong-identity-{index:032x}"
            (local / marker).mkdir(parents=True)
            (local / "Title").mkdir()
            (local / "Title" / "file.mkv").touch()
            key = str(index) * 32
            url = f"https://arr{index}.invalid:443"
            self.bindings[role] = (url, sha256(key.encode()).hexdigest(), "/media", local, marker, key)
            self.titles[role] = {
                "tmdbId": 90,
                "id": index,
                "monitored": True,
                "path": "/media/Title",
                "qualityProfileId": 7,
                "hasFile": index == 1,
            }
        self.file = {"relativePath": "file.mkv"}
        self.titles["primary_radarr"]["movieFile"] = self.file
        self.enterContext(patch.dict(os.environ, {"AD_RADARR_ALLOWED_ENDPOINTS": "https://arr2.invalid"}))
        self.enterContext(patch.object(search, "companion_search_enabled", return_value=True))
        self.read = self.enterContext(patch.object(search, "read_manifest_bindings", return_value=self.bindings))
        self.verify = self.enterContext(patch.object(search, "verify_remote"))
        self.enterContext(patch.object(search, "remote_call", side_effect=self.arr))
        self.post = self.enterContext(patch.object(search, "_json_response", return_value={"id": 45}))
        self.pin = journal.binding_pin(self.bindings, self.roles)
        search.submit({}, self.path, "movie", 90, expected_pin=self.pin, attempt_id="first")
        self.titles["ad_radarr"].update(hasFile=True, movieFile=self.file)
        endpoint, _, root, local, marker, _ = self.bindings["ad_radarr"]
        key = "3" * 32
        self.rotated = (endpoint, sha256(key.encode()).hexdigest(), root, local, marker, key)
        self.bindings["ad_radarr"] = self.rotated
        self.verify.reset_mock()

    def arr(self, role, binding, path, **kwargs):
        if path == "qualityprofile/7":
            return {"id": 7, "upgradeAllowed": False}
        self.assertEqual(path, "movie")
        return [self.titles[role]]

    def test_restart_and_explicit_collection_reverify_the_pair_without_changing_dispatch_history(self):
        self.assertEqual(search.resume_pending({}, self.path), {"collected": 0, "pending": 0, "held": 1})
        self.verify.assert_not_called()
        result = search.collect({}, self.path, "movie", 90, reconcile=True)
        self.assertTrue(result["pairPublished"])
        self.assertEqual(self.verify.call_count, 2)
        self.assertEqual(self.verify.call_args.args[4], self.rotated[-1])
        with closing(sqlite3.connect(self.path)) as db:
            self.assertEqual(
                db.execute("SELECT handoff,binding_pin,command_id,attempt_id,collected_pin FROM submitted").fetchone(),
                ("collected", self.pin, 45, "first", journal.binding_pin(self.bindings, self.roles)),
            )
            self.assertEqual(db.execute("SELECT identity FROM imported").fetchall(), [("tmdb:90",)])
        with self.assertRaisesRegex(RuntimeError, "already reserved"):
            search.submit({}, self.path, "movie", 90)
        self.post.assert_called_once()

    def test_changed_endpoint_root_mount_marker_or_record_cannot_be_reconciled(self):
        for index, replacement in [(0, "https://other.invalid"), (2, "/other"), (3, self.root), (4, "other")]:
            changed = list(self.rotated)
            changed[index] = replacement
            self.bindings["ad_radarr"] = tuple(changed)
            with self.subTest(index=index), self.assertRaisesRegex(journal.SearchHeld, "no matching"):
                search.collect({}, self.path, "movie", 90, reconcile=True)
        self.verify.assert_not_called()
        self.bindings["ad_radarr"] = self.rotated
        for role in self.roles:
            with patch.dict(self.titles[role], {"id": 123}), self.assertRaisesRegex(journal.SearchHeld, "record"):
                search.collect({}, self.path, "movie", 90, reconcile=True)
        self.assertEqual(journal.pending(self.path), ["tmdb:90"])
        self.post.assert_called_once()

    def test_unavailable_proof_or_a_second_change_during_collection_never_publishes(self):
        changed = {**self.bindings, "ad_radarr": (self.rotated[0], "next", *self.rotated[2:])}
        self.read.side_effect = [self.bindings, changed, self.bindings]
        with self.assertRaisesRegex(journal.SearchHeld, "changed during collection"):
            search.collect({}, self.path, "movie", 90, reconcile=True)
        with closing(sqlite3.connect(self.path)) as db, db:
            db.execute("UPDATE submitted SET record_ids=NULL, collection_scope=NULL")
        with self.assertRaisesRegex(journal.SearchHeld, "lacks the original"):
            search.collect({}, self.path, "movie", 90, reconcile=True)
        self.assertEqual(journal.pending(self.path), ["tmdb:90"])
        self.post.assert_called_once()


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
