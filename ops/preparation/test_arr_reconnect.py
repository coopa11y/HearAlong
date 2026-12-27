"""Exercise the controller's real intake, inventory and recovery journal with disposable mounts."""

import json
import os
import tempfile
import unittest
from contextlib import closing
from hashlib import sha256
from pathlib import Path
from unittest.mock import patch
from uuid import uuid4

import arr_connection_test
import arr_inventory
import arr_settings
import arr_topology
from search_journal import binding_pin


class PairSettingsTests(unittest.TestCase):
    def setUp(self):
        root = Path(self.enterContext(tempfile.TemporaryDirectory())).resolve()
        self.state, self.intake, self.active = (root / name for name in ("state", "intake", "active"))
        for path in (self.state, self.intake, self.active):
            path.mkdir()
        self.enterContext(
            patch.dict(
                os.environ,
                {
                    "HEARALONG_CONTROLLER_ONLY": "1",
                    "HEARALONG_ARR_ACTIVE_DIR": str(self.active),
                    "HEARALONG_ARR_SETTINGS_DIR": str(self.intake),
                    "HEARALONG_ARR_SECRET_DIR": str(root),
                },
            )
        )
        self.base = root / "bindings.json"
        self.database = self.state / "companion-inventory.sqlite"
        self.roles = {}
        self.pairs = {"radarr": {}, "sonarr": {}}
        for index, (role, (endpoint, _)) in enumerate(arr_topology.ARRS.items()):
            kind = role.split("_", 1)[1]
            local = root / role
            marker = "hearalong-identity-" + str(index) * 32
            (local / marker).mkdir(parents=True)
            self.roles[role] = {
                "endpoint": endpoint,
                "marker": marker,
                "localRoot": str(local),
                "arrRoot": "/media",
                "credentialSha256": "0" * 64,
            }
            self.pairs[kind][role] = {
                "endpoint": endpoint,
                "libraryRoot": "/media",
                "key": sha256(role.encode()).hexdigest(),
            }
        self.manifest = {"version": 1, "roles": self.roles}
        self.base.write_text(json.dumps(self.manifest))
        self.enterContext(patch.object(arr_topology, "bound_directory", side_effect=Path))
        self.verify = self.enterContext(patch.object(arr_settings, "verify_remote"))
        self.revision = None

    def submit(self, kind, roles, **extra):
        revision = str(uuid4())
        request = dict(version=2, revision=revision, expectedRevision=self.revision, kind=kind, roles=roles, **extra)
        (self.intake / "pending.json").write_text(json.dumps(request))
        self.assertTrue(arr_settings.process_settings(self.state, self.base))
        result = json.loads((self.state / "arr-settings-result.json").read_bytes())
        self.assertEqual(result["revision"], revision)
        self.revision = revision
        return result

    def test_either_pair_can_be_probed_and_added_first_without_key_files(self):
        self.assertEqual(arr_topology.read_manifest_bindings(self.manifest), {})
        with self.assertRaisesRegex(ValueError, "Add an Arr integration"):
            arr_topology.verify_manifest(self.manifest)
        for kind, pair in self.pairs.items():
            with self.subTest(kind=kind), patch.object(arr_connection_test, "verify_remote") as probe:
                self.assertEqual(arr_connection_test.check_pair(self.base, kind, pair), dict.fromkeys(pair, "passed"))
                self.assertEqual(probe.call_count, 2)
                self.assertFalse((self.active / "active.json").exists())
                self.assertEqual(self.submit(kind, pair)["result"], "applied")
                self.assertEqual(arr_settings.active_overrides(self.manifest), pair)
                (self.active / "active.json").unlink()
        self.assertFalse(self.database.exists())

    def test_retains_file_provisioned_pair_and_rejects_credential_reuse_before_requests(self):
        for role, row in self.pairs["sonarr"].items():
            self.roles[role]["credentialSha256"] = sha256(row["key"].encode()).hexdigest()
            (self.base.parent / (role.replace("_", "-") + ".key")).write_text(row["key"])
        self.base.write_text(json.dumps(self.manifest))
        self.assertEqual(set(arr_topology.read_manifest_bindings(self.manifest)), set(self.pairs["sonarr"]))
        radarr = self.pairs["radarr"]
        duplicate = {
            **radarr,
            "primary_radarr": {**radarr["primary_radarr"], "key": self.pairs["sonarr"]["ad_sonarr"]["key"]},
        }
        self.assertEqual(self.submit("radarr", duplicate)["result"], "rejected")
        self.verify.assert_not_called()
        self.assertEqual(self.submit("radarr", radarr)["result"], "applied")
        self.assertCountEqual([call.args[0] for call in self.verify.call_args_list], list(radarr))
        self.assertEqual(arr_settings.active_overrides(self.manifest), {**radarr, **self.pairs["sonarr"]})

    def seed_inventory(self):
        for kind, pair in self.pairs.items():
            self.assertEqual(self.submit(kind, pair)["result"], "applied")
        bindings = arr_topology.read_manifest_bindings(self.manifest)
        with closing(arr_inventory.open_inventory(self.database)) as db:
            arr_inventory.initialize(db)
            for kind, provider, identity in (("movie", "radarr", "tmdb:1"), ("series", "sonarr", "tvdb:2:1:1")):
                pin = binding_pin(bindings, (f"primary_{provider}", f"ad_{provider}"))
                arr_inventory.save_batch(db, kind, pin, 0, 0, [(identity, "missing", kind)], 8, False, True, True)

    def assert_inventory(self, movie_cursor, identities):
        bindings = arr_topology.read_manifest_bindings(self.manifest)
        with closing(arr_inventory.open_inventory(self.database, read_only=True)) as db:
            for kind, provider, cursor in (("movie", "radarr", movie_cursor), ("series", "sonarr", 8)):
                pin = binding_pin(bindings, (f"primary_{provider}", f"ad_{provider}"))
                self.assertEqual(arr_inventory.read_cursor(db, kind, pin), (cursor, 0))
            self.assertEqual({row[0] for row in db.execute("SELECT identity FROM inventory")}, identities)

    def test_verified_live_key_rotation_and_same_pair_reconnect_keep_inventory(self):
        self.seed_inventory()
        radarr = self.pairs["radarr"]
        radarr["primary_radarr"]["key"] = sha256(b"rotated").hexdigest()
        self.assertEqual(self.submit("radarr", radarr)["result"], "applied")
        self.assert_inventory(8, {"tmdb:1", "tvdb:2:1:1"})
        self.assertEqual(self.submit("radarr", {})["result"], "applied")
        self.assertEqual(self.submit("radarr", radarr)["result"], "applied")
        self.assert_inventory(8, {"tmdb:1", "tvdb:2:1:1"})

    def test_changed_reconnect_requires_consent_for_exact_pair_and_replays_without_erasing_new_work(self):
        self.seed_inventory()
        journal = self.state / "companion-search.sqlite"
        journal.write_bytes(b"existing search reservations")
        self.assertEqual(self.submit("radarr", {})["result"], "applied")
        radarr = self.pairs["radarr"]
        for index in range(2):
            radarr["primary_radarr"]["key"] = sha256(f"change-{index}".encode()).hexdigest()
            result = self.submit("radarr", radarr, **({"resetInventory": True} if index else {}))
            self.assertEqual(result["result"], "rejected")
            self.assertEqual(result["inventoryConflict"], "radarr")
            self.assertEqual(arr_settings.active_overrides(self.manifest), self.pairs["sonarr"])
            self.assertEqual(len(arr_inventory.report(self.database, "", 10, "backfill")), 2)
        with (
            patch.object(arr_inventory, "publish_connections", side_effect=OSError("interrupted after inventory")),
            self.assertRaisesRegex(OSError, "interrupted"),
        ):
            self.submit("radarr", radarr, resetInventory=True)
        self.assert_inventory(0, {"tvdb:2:1:1"})
        bindings = arr_topology.read_manifest_bindings(self.manifest)
        pin = binding_pin(bindings, ("primary_radarr", "ad_radarr"))
        with closing(arr_inventory.open_inventory(self.database)) as db:
            arr_inventory.save_batch(db, "movie", pin, 0, 0, [("tmdb:3", "missing", "")], 3, False, True, True)
        self.assertTrue(arr_settings.process_settings(self.state, self.base))
        self.assert_inventory(3, {"tmdb:3", "tvdb:2:1:1"})
        self.assertEqual(journal.read_bytes(), b"existing search reservations")
