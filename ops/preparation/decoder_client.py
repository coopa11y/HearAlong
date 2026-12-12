"""Request metadata from the network-isolated decoder, without launching media tools."""

import http.client
import json
import os
from pathlib import Path
import socket


class DecoderConnection(http.client.HTTPConnection):
    def __init__(self, filename: str):
        super().__init__("localhost", timeout=25)
        self.filename = filename

    def connect(self):
        channel = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        channel.settimeout(self.timeout)
        try:
            channel.connect(self.filename)
        except OSError:
            channel.close()
            raise
        self.sock = channel


def probe_isolated(path: Path) -> dict[str, object]:
    endpoint = os.environ.get("HEARALONG_DECODER_SOCKET", "")
    root_map = json.loads(os.environ.get("HEARALONG_DECODER_PATHS", "{}"))
    if not Path(endpoint).is_absolute() or not isinstance(root_map, dict) or len(root_map) > 32:
        raise RuntimeError("The Arr controller needs a configured isolated decoder.")
    actual = path.resolve(strict=True)
    for local, decoder in root_map.items():
        if not isinstance(decoder, str) or not Path(local).is_absolute() or not Path(decoder).is_absolute():
            raise RuntimeError("Decoder paths must be absolute.")
        relative = actual.relative_to(local) if actual.is_relative_to(local) else None
        if relative and relative.parts:
            value = Path(decoder) / relative
            break
    else:
        raise RuntimeError("The file does not belong to a configured decoder mount.")
    connection = DecoderConnection(endpoint)
    try:
        body = json.dumps({"type": "probe", "input": str(value)}).encode()
        connection.request("POST", "/decode", body, {"Content-Type": "application/json"})
        response = connection.getresponse()
        if response.status != 200:
            raise RuntimeError("The isolated media decoder declined metadata verification.")
        payload = response.read(2 * 1024 * 1024 + 1)
        if len(payload) > 2 * 1024 * 1024:
            raise RuntimeError("The isolated media decoder returned oversized metadata.")
        result = json.loads(payload)
        if not isinstance(result, dict):
            raise RuntimeError("The isolated media decoder returned invalid metadata.")
        return result
    finally:
        connection.close()
