import hashlib
import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

import test_mappings  # Load fixture media mappings before importing the adapters.
import arr_topology


class ArrTopologyTests(unittest.TestCase):
    def setUp(self):
        stack = tempfile.TemporaryDirectory()
        self.addCleanup(stack.cleanup)
        self.root = Path(stack.name).resolve()
        self.roles = list(arr_topology.ARRS)
        self.endpoints = {role: (f"https://{role.replace('_', '-')}.invalid", role) for role in self.roles}
        self.manifest = {"version": 1, "roles": {}}
        for index, role in enumerate(self.roles):
            local = self.root / role
            marker = f"hearalong-identity-{index:032x}"
            (local / marker).mkdir(parents=True)
            self.manifest["roles"][role] = dict(
                endpoint=self.endpoints[role][0] + ":443", localRoot=local.as_posix(), arrRoot="/media", marker=marker,
                credentialSha256=hashlib.sha256(role.encode()).hexdigest(),
            )
        self.addCleanup(patch.stopall)
        patch.object(arr_topology, "ARRS", self.endpoints).start()
        patch.object(arr_topology, "api_key", side_effect=lambda role: role).start()
        self.api = patch.object(arr_topology, "_request_api", side_effect=self.arr_response).start()

    def arr_response(self, role, endpoint, route, method, **kwargs):
        self.assertEqual((endpoint, method), (self.manifest["roles"][role]["endpoint"], "GET"))
        if route == "system/status":
            return {"appName": role.split("_")[1], "version": "1.0"}
        if route == "rootfolder":
            return [{"id": 1, "accessible": True, "path": "/media"}]
        marker = self.manifest["roles"][role]["marker"]
        return {"directories": [{"name": marker, "path": f"/media/{marker}/"}]}

    @unittest.skipIf(os.name == "nt", "POSIX controller mounts")
    def test_independent_apps_may_share_numeric_ids_and_container_paths(self):
        self.assertEqual(set(arr_topology.verify_manifest(self.manifest)), set(self.roles))
        self.assertEqual(self.api.call_count, 12)

    @unittest.skipIf(os.name == "nt", "POSIX controller mounts")
    def test_alias_with_same_credential_cannot_pass_with_different_dns_name(self):
        self.endpoints["ad_radarr"] = ("https://alias.invalid", "primary_radarr")
        self.manifest["roles"]["ad_radarr"]["endpoint"] = "https://alias.invalid:443"
        self.manifest["roles"]["ad_radarr"]["credentialSha256"] = self.manifest["roles"]["primary_radarr"]["credentialSha256"]
        with self.assertRaisesRegex(ValueError, "distinct"):
            arr_topology.verify_manifest(self.manifest)
        self.api.assert_not_called()

    @unittest.skipIf(os.name == "nt", "POSIX controller mounts")
    def test_key_changed_since_provisioning_is_rejected_without_network(self):
        self.endpoints["ad_radarr"] = (self.endpoints["ad_radarr"][0], "new-key")
        with self.assertRaisesRegex(ValueError, "credential pin changed"):
            arr_topology.verify_manifest(self.manifest)
        self.api.assert_not_called()

    @unittest.skipIf(os.name == "nt", "POSIX controller mounts")
    def test_changed_endpoint_is_rejected_without_network(self):
        self.endpoints["ad_radarr"] = ("https://alias.invalid", "ad_radarr")
        with self.assertRaisesRegex(ValueError, "endpoint pin changed"):
            arr_topology.verify_manifest(self.manifest)
        self.api.assert_not_called()

    @unittest.skipIf(os.name == "nt", "POSIX controller mounts")
    def test_nested_storage_cannot_pass(self):
        parent = Path(self.manifest["roles"]["primary_sonarr"]["localRoot"])
        nested = parent / "nested"
        nested.mkdir()
        self.manifest["roles"]["ad_sonarr"]["localRoot"] = nested.as_posix()
        with self.assertRaisesRegex(ValueError, "storage roots overlap"):
            arr_topology.verify_manifest(self.manifest)
        self.api.assert_not_called()

    def test_rejects_noncanonical_paths(self):
        for path in (None, "/", "relative", "//remote", "/a/../b", "/a//b", "/a/.", "/a\\x"):
            with self.subTest(path=path), self.assertRaises(ValueError):
                arr_topology.canonical_absolute(path)
