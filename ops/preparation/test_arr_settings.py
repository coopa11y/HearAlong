import json
import os
import tempfile
import unittest
from hashlib import sha256
from pathlib import Path
from unittest.mock import patch

import arr_inventory
import arr_settings
import arr_topology
from arr_client import ArrApiError

RADARR = {
    "primary_radarr": {
        "endpoint": "http://radarr:7878",
        "libraryRoot": "/movies",
        "key": sha256(b"fixture-primary").hexdigest(),
    },
    "ad_radarr": {
        "endpoint": "http://radarr-ad:7878",
        "libraryRoot": "/movies",
        "key": sha256(b"fixture-companion").hexdigest(),
    },
}
REVISION = "12345678-1234-1234-1234-123456789abc"


def edit(roles):
    return {"version": 2, "revision": REVISION, "kind": "radarr", "expectedRevision": None, "roles": roles}


def manifest():
    return {
        "version": 1,
        "roles": {
            role: {
                "endpoint": row["endpoint"],
                "arrRoot": row["libraryRoot"],
                "localRoot": "/" + role,
                "credentialSha256": "0" * 64,
                "marker": "hearalong-identity-" + str(index) * 32,
            }
            for index, (role, row) in enumerate(RADARR.items())
        },
    }


class ArrSettingsTests(unittest.TestCase):
    def test_connection_test_reports_roles_without_committing_or_retaining_keys(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp).resolve()
            state, intake, private = (root / name for name in ("state", "intake", "private"))
            for path in (state, intake, private):
                path.mkdir()
            bindings = manifest()
            for role, binding in bindings["roles"].items():
                library = root / role
                library.mkdir()
                (library / binding["marker"]).mkdir()
                binding["localRoot"] = str(library)
            base = root / "bindings.json"
            base.write_text(json.dumps(bindings))
            active = private / "active.json"
            active.write_text(
                json.dumps({"version": 1, "manifestPin": arr_settings.manifest_pin(bindings), "roles": RADARR})
            )
            previous = active.read_bytes()
            revision_file = state / "arr-settings-result.json"
            revision_file.write_text('{"revision":"unchanged"}')
            probe = {
                "version": 1,
                "revision": REVISION,
                "kind": "radarr",
                "roles": {
                    **RADARR,
                    "primary_radarr": {**RADARR["primary_radarr"], "key": ""},
                },
            }
            (intake / "test.json").write_text(json.dumps(probe))
            marker = bindings["roles"]["primary_radarr"]["marker"]

            def read(role, _endpoint, resource, method, **kwargs):
                self.assertEqual(method, "GET")
                self.assertEqual(kwargs["credential"], RADARR[role]["key"])
                self.assertEqual(list(intake.iterdir()), [])
                if role == "ad_radarr":
                    raise ArrApiError(role, resource, method, 401)
                return {
                    "system/status": {"appName": "Radarr", "version": "6.2.1"},
                    "rootfolder": [{"path": "/movies", "accessible": True}],
                    "filesystem": {"directories": [{"name": marker, "path": f"/movies/{marker}"}]},
                }[resource]

            env = {
                "HEARALONG_CONTROLLER_ONLY": "1",
                "HEARALONG_ARR_SETTINGS_DIR": str(intake),
                "HEARALONG_ARR_ACTIVE_DIR": str(private),
            }
            with (
                patch.dict(os.environ, env),
                patch.object(arr_topology, "bound_directory", side_effect=Path),
                patch.object(arr_topology, "_request_api", side_effect=read) as network,
            ):
                self.assertFalse(arr_settings.process_settings(state, base))
                self.assertEqual(network.call_count, 4)
                report = state / "arr-test-result.json"
                self.assertEqual(
                    json.loads(report.read_bytes()),
                    {
                        "revision": REVISION,
                        "statuses": {
                            "primary_radarr": "passed",
                            "ad_radarr": "authentication",
                        },
                    },
                )
                network.reset_mock()
                probe["roles"]["primary_radarr"]["endpoint"] = "https://unapproved.invalid"
                (intake / "test.json").write_text(json.dumps(probe))
                self.assertFalse(arr_settings.process_settings(state, base))
                network.assert_not_called()
                self.assertEqual(json.loads(report.read_bytes())["statuses"], dict.fromkeys(RADARR, "configuration"))
            self.assertEqual(active.read_bytes(), previous)
            self.assertEqual(revision_file.read_text(), '{"revision":"unchanged"}')
            self.assertEqual(list(private.iterdir()), [active])
            self.assertEqual(list(intake.iterdir()), [])
            self.assertFalse((state / "companion-inventory.sqlite").exists())

    def test_pair_patch_keeps_the_other_current_pair(self):
        sonarr = {"primary_sonarr": {}, "ad_sonarr": {}}
        binding = {**manifest(), "roles": {**manifest()["roles"], **sonarr}}
        current = {
            **RADARR,
            "primary_sonarr": {"endpoint": "https://sonarr.invalid", "libraryRoot": "/tv", "key": "private"},
            "ad_sonarr": {"endpoint": "https://sonarr-ad.invalid", "libraryRoot": "/tv", "key": "private-ad"},
        }

        def read_current(_role, _manifest, previous):
            return previous["endpoint"], "", previous["libraryRoot"], None, "", previous["key"]

        with (
            patch.object(arr_settings, "active_overrides", return_value=current),
            patch.object(arr_settings, "read_binding", side_effect=read_current),
        ):
            merged = arr_settings.requested_roles(
                binding,
                {
                    "version": 2,
                    "revision": REVISION,
                    "expectedRevision": None,
                    "kind": "radarr",
                    "roles": {},
                },
            )
        self.assertEqual(merged, {role: current[role] for role in sonarr})

    def test_controller_rejects_a_stale_pair_edit(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            (root / "arr-settings-result.json").write_text(json.dumps({"revision": REVISION}))
            with self.assertRaisesRegex(ValueError, "changed"):
                arr_settings.verify_edit_revision(root, {"version": 2, "expectedRevision": None})
            arr_settings.verify_edit_revision(root, {"version": 2, "expectedRevision": REVISION})
            with self.assertRaisesRegex(ValueError, "Unsupported"):
                arr_settings.verify_edit_revision(root, {"version": 1, "revision": REVISION, "roles": RADARR})

    def test_verifies_an_alternate_approved_endpoint_using_get_only(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            marker = "hearalong-identity-" + "0" * 32
            (root / marker).mkdir()
            replies = [
                {"appName": "Radarr", "version": "6.2.1"},
                [{"path": "/movies", "accessible": True}],
                {"directories": [{"name": marker, "path": f"/movies/{marker}"}]},
            ]
            with patch.object(arr_topology, "_request_api", side_effect=replies) as get:
                arr_topology.verify_remote(
                    "primary_radarr", "/movies", marker, root, "fake", "https://approved.invalid:443"
                )
                self.assertEqual(
                    [call.args[2] for call in get.call_args_list], ["system/status", "rootfolder", "filesystem"]
                )
                self.assertTrue(all(call.args[3] == "GET" for call in get.call_args_list))

    def test_rejects_unapproved_endpoints_or_partial_pairs_before_contact(self):
        values = manifest()
        for roles in (
            {"primary_radarr": RADARR["primary_radarr"]},
            {**RADARR, "ad_radarr": {**RADARR["ad_radarr"], "endpoint": "https://unapproved.invalid"}},
        ):
            with (
                patch.object(arr_topology, "bound_directory", side_effect=Path),
                patch.object(arr_settings, "verify_remote") as check,
            ):
                with self.assertRaises(ValueError):
                    arr_settings.validate_candidate(values, edit(roles))
                check.assert_not_called()

    def test_accepts_only_radarr_and_supports_no_integrations(self):
        with (
            patch.object(arr_topology, "bound_directory", side_effect=Path),
            patch.object(arr_topology, "overlaps", return_value=False),
            patch.object(arr_settings, "verify_remote") as check,
        ):
            self.assertEqual(arr_settings.validate_candidate(manifest(), edit(RADARR)), RADARR)
            self.assertEqual(check.call_count, 2)
            check.reset_mock()
            self.assertEqual(arr_settings.validate_candidate(manifest(), edit({})), {})
            check.assert_not_called()

    def test_invalid_candidate_does_not_replace_active_credentials(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp).resolve()
            state = root / "state"
            state.mkdir()
            intake = root / "intake"
            intake.mkdir()
            private = root / "private"
            private.mkdir()
            base = root / "bindings.json"
            base.write_text(json.dumps(manifest()))
            active = private / "active.json"
            active.write_text(
                json.dumps({"version": 1, "manifestPin": arr_settings.manifest_pin(manifest()), "roles": RADARR})
            )
            original = active.read_bytes()
            (intake / "pending.json").write_text(json.dumps(edit(RADARR)))
            with (
                patch.dict(
                    os.environ,
                    {
                        "HEARALONG_CONTROLLER_ONLY": "1",
                        "HEARALONG_ARR_SETTINGS_DIR": str(intake),
                        "HEARALONG_ARR_ACTIVE_DIR": str(private),
                    },
                ),
                patch.object(arr_topology, "bound_directory", side_effect=Path),
                patch.object(arr_topology, "overlaps", return_value=False),
                patch.object(arr_settings, "verify_remote", side_effect=RuntimeError("bad fixture key")),
            ):
                self.assertTrue(arr_settings.process_settings(state, base))
                self.assertEqual(active.read_bytes(), original)
            result = json.loads((state / "arr-settings-result.json").read_bytes())
            self.assertEqual(result, {"revision": REVISION, "result": "rejected"})
            self.assertFalse((private / "checking.json").exists())
            self.assertFalse((intake / "pending.json").exists())

    def test_interrupted_commit_replays_without_importing_old_settings(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp).resolve()
            state, intake, private = (root / name for name in ("state", "intake", "private"))
            for path in (state, intake, private):
                path.mkdir()
            base = root / "bindings.json"
            base.write_text(json.dumps(manifest()))
            (intake / "pending.json").write_text(json.dumps(edit(RADARR)))
            env = {
                "HEARALONG_CONTROLLER_ONLY": "1",
                "HEARALONG_ARR_SETTINGS_DIR": str(intake),
                "HEARALONG_ARR_ACTIVE_DIR": str(private),
            }
            for role in RADARR:
                (root / role).mkdir()
            with (
                patch.dict(os.environ, env),
                patch.object(arr_topology, "bound_directory", side_effect=lambda name: root / Path(name).name),
                patch.object(arr_topology, "overlaps", return_value=False),
                patch.object(arr_settings, "verify_remote") as verify,
            ):
                self.assertIsNone(arr_settings.active_overrides(manifest()))
                self.assertFalse((private / "active.json").exists())
                with (
                    patch.object(arr_inventory, "apply_inventory_rebinds", side_effect=OSError("fixture interrupted")),
                    self.assertRaises(OSError),
                ):
                    arr_settings.process_settings(state, base)
                self.assertFalse((state / "arr-settings-result.json").exists())
                self.assertEqual(json.loads((state / "arr-settings-pending.json").read_bytes()), {"revision": REVISION})
                self.assertEqual(list(intake.iterdir()), [])
                self.assertTrue((private / "prepared.json").exists())
                self.assertTrue(arr_settings.process_settings(state, base))
                self.assertEqual(verify.call_count, 2)  # No repeat verification on recovery.
                self.assertEqual(arr_settings.active_overrides(manifest()), RADARR)
                self.assertFalse((private / "prepared.json").exists())
                self.assertEqual(
                    json.loads((state / "arr-settings-result.json").read_bytes()),
                    {"revision": REVISION, "result": "applied"},
                )
                self.assertNotIn(RADARR["primary_radarr"]["key"], (state / "arr-connections.json").read_text())

    def test_controller_refuses_to_use_intake_as_private_storage(self):
        with tempfile.TemporaryDirectory() as temp:
            directory = str(Path(temp).resolve())
            env = {
                "HEARALONG_CONTROLLER_ONLY": "1",
                "HEARALONG_ARR_SETTINGS_DIR": directory,
                "HEARALONG_ARR_ACTIVE_DIR": directory,
            }
            with patch.dict(os.environ, env), self.assertRaisesRegex(ValueError, "separate mounts"):
                arr_settings.settings_root()
