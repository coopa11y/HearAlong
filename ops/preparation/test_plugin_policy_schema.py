from base64 import b64decode
import json
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest

from plugin_runtime import read_plugin_policy


class PluginPolicyContractTests(unittest.TestCase):
    def test_matches_node_policy_readers(self):
        fixture = Path(__file__).resolve().parents[2] / "test/fixtures/plugin-policy-cases.json"
        cases = json.loads(fixture.read_text(encoding="utf-8"))
        with TemporaryDirectory() as directory:
            path = Path(directory) / "plugins.json"
            for item in cases:
                with self.subTest(item["name"]):
                    if "base64" in item:
                        path.write_bytes(b64decode(item["base64"], validate=True))
                    else:
                        raw = item["raw"] if "raw" in item else json.dumps(item["policy"])
                        path.write_text(raw, encoding="utf-8")
                    result = read_plugin_policy(str(path))
                    self.assertEqual(result is not None, item["valid"])
                    if result is not None:
                        self.assertEqual(set(result[1]), {"arr", "preparation"})
