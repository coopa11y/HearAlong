import json
import os
import tempfile
import time
import unittest
from pathlib import Path
from unittest.mock import patch

from plugin_runtime import plugin_enabled, plugin_heartbeat, read_plugin_policy

INSTALLATION_ID = "1" * 32


def write_policy(path, preparation, arr):
    path.write_text(
        json.dumps(
            {"version": 1, "installationId": INSTALLATION_ID, "enabled": {"preparation": preparation, "arr": arr}}
        ),
        encoding="utf-8",
    )


class PluginRuntimeTest(unittest.TestCase):
    def test_policy_is_opt_in_and_independent(self):
        with tempfile.TemporaryDirectory() as directory:
            policy = Path(directory, "plugins.json")
            with patch.dict(os.environ, {"HEARALONG_PLUGIN_POLICY_PATH": str(policy)}):
                self.assertFalse(plugin_enabled("arr"))
                policy.write_text('{"version":1,"enabled":{"preparation":true}}', encoding="utf-8")
                self.assertFalse(plugin_enabled("preparation"))
                write_policy(policy, True, False)
                self.assertTrue(plugin_enabled("preparation"))
                self.assertFalse(plugin_enabled("arr"))
                write_policy(policy, False, True)
                self.assertFalse(plugin_enabled("preparation"))
                self.assertTrue(plugin_enabled("arr"))

    def test_disabled_process_still_announces_installation(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            policy = root / "plugins.json"
            write_policy(policy, False, False)
            with patch.dict(os.environ, {"HEARALONG_PLUGIN_POLICY_PATH": str(policy)}):
                self.assertFalse(plugin_enabled("arr"))
                heartbeat = root / "plugin-heartbeat.json"
                with plugin_heartbeat(root, "arr"):
                    deadline = time.monotonic() + 2
                    while not heartbeat.exists() and time.monotonic() < deadline:
                        time.sleep(0.01)
                    pulse = json.loads(heartbeat.read_text(encoding="utf-8"))
                    self.assertEqual((pulse["version"], pulse["capability"], pulse["id"]), (1, "arr", "hearalong.arr"))
                    self.assertEqual(pulse["policyMode"], "managed")
                    self.assertEqual(pulse["installationId"], INSTALLATION_ID)
                    self.assertLess(abs(time.time() * 1000 - pulse["timestamp"]), 2000)

    def test_rejects_incomplete_oversized_and_nonregular_policies(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory, "plugins.json")
            path.write_text('{"version":1,"enabled":{"preparation":true,"arr":true}}', encoding="utf-8")
            self.assertIsNone(read_plugin_policy(str(path)))
            write_policy(path, True, True)
            with path.open("a", encoding="utf-8") as handle:
                handle.write(" " * 4096)
            self.assertIsNone(read_plugin_policy(str(path)))
            self.assertIsNone(read_plugin_policy(directory))
            if hasattr(os, "mkfifo"):
                pipe = Path(directory, "policy.fifo")
                os.mkfifo(pipe)
                self.assertIsNone(read_plugin_policy(str(pipe)))
                link = Path(directory, "policy-link.json")
                write_policy(path, True, True)
                link.symlink_to(path)
                self.assertIsNone(read_plugin_policy(str(link)))
