import json
import os
import runpy
import tempfile
import unittest
from pathlib import Path
from unittest.mock import MagicMock, patch
from urllib.error import HTTPError

HELPER = runpy.run_path(str(Path(__file__).with_name("create-emby-key.py")))


class KeyHelperTests(unittest.TestCase):
    def test_explicit_credential_and_private_atomic_output(self):
        with tempfile.TemporaryDirectory() as temp:
            output = Path(temp).resolve() / "hearalong.env"
            other = output.with_suffix(".tmp")
            other.write_text("do not modify", encoding="utf8")
            response = MagicMock()
            response.__enter__.return_value.read.return_value = json.dumps(
                [{"AppName": "HearAlong", "AccessToken": "fixture-generated-key"}]
            ).encode()
            with patch.dict(
                HELPER["run"].__globals__,
                {"build_opener": MagicMock(return_value=MagicMock(open=MagicMock(return_value=response)))},
            ):
                HELPER["run"]("https://emby.invalid", "fixture-explicit-token", output)
            self.assertIn("EMBY_API_KEY=fixture-generated-key", output.read_text(encoding="utf8"))
            self.assertEqual(other.read_text(encoding="utf8"), "do not modify")
            if os.name == "posix":
                self.assertEqual(output.stat().st_mode & 0o777, 0o600)
            self.assertEqual(sorted(p.name for p in output.parent.iterdir()), ["hearalong.env", "hearalong.tmp"])

    def test_redirect_never_produces_credential_output(self):
        with tempfile.TemporaryDirectory() as temp:
            output = Path(temp).resolve() / "hearalong.env"
            exception = HTTPError("https://emby.invalid", 302, "Found", {}, None)
            opener = MagicMock(open=MagicMock(side_effect=exception))
            builder = MagicMock(return_value=opener)
            with patch.dict(HELPER["run"].__globals__, {"build_opener": builder}), self.assertRaises(HTTPError):
                HELPER["run"]("https://emby.invalid", "fixture-explicit-token", output)
            handler = builder.call_args.args[0]
            self.assertIsNone(handler.redirect_request(None, None, 302, "Found", {}, "https://unrelated.invalid"))
            opener.open.assert_called_once()
            self.assertFalse(output.exists())
