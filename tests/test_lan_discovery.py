"""Room announcements are optional and never confer a seat or host privileges."""
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from fastapi.testclient import TestClient
from rmuc_arena import discovery
from rmuc_arena.server import create_app


class DiscoveryTests(unittest.TestCase):
    def make(self, host=None):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        root = Path(tmp.name)
        app = create_app("trusted-local", root / "subs", root / "data", test_mode=True,
                         lan_host=host, local_discovery=True)
        self.addCleanup(app.state.arena.shutdown)
        self.addCleanup(app.state.drive.shutdown)
        return app

    def test_packet_boundary(self):
        info = dict(busy=False, dedicated=True, used=3, capacity=10, instance="1234567890abcdef")
        packet = discovery.encode(info, 62717)
        source = "192.168.50.3"
        self.assertEqual(discovery.decode(packet, source, []), dict(info, ip=source, port=62717))
        self.assertIsNone(discovery.decode(packet, source, [source]))
        self.assertIsNone(discovery.decode(packet, "1.1.1.1", []))
        for bad in (packet[:-1], packet+b"X", b"X"+packet[1:], discovery.encode(info, 0),
                    discovery.encode(dict(info, used=11), 62717)):
            self.assertIsNone(discovery.decode(bad, source, []))

    def test_public_count_only(self):
        app = self.make("testserver")
        client = TestClient(app)
        self.assertFalse(client.get("/api/health").json()["local_discovery"])
        self.assertNotIn("/api/local/rooms", app.openapi()["paths"])
        origin = "http://127.0.0.1:57123"
        guest = client.post("/api/lan/join", json=dict(name="test-user", team="red", slot=1, model=2712)).json()
        response = client.get("/api/lan/room", headers={"origin": origin})
        self.assertEqual(response.headers["access-control-allow-origin"], origin)
        self.assertNotIn("access-control-allow-credentials", response.headers)
        self.assertEqual(response.json()["used"], 1)
        app.state.drive.lobby.members[guest["player_id"]].last_seen -= 46
        self.assertEqual(client.get("/api/lan/room").json()["used"], 0)
        self.assertNotIn(guest["player_id"], response.text)
        self.assertNotIn("test-user", response.text)
        self.assertNotIn("access-control-allow-origin", client.get("/api/lan/room", headers={
            "origin": "http://localhost.example.com"}).headers)
        self.assertEqual(client.post("/api/lan/state", headers={"origin": origin}, json={}).status_code, 403)

    def test_no_interface_and_local_boundary(self):
        app = self.make()
        url = "http://127.0.0.1:57123"
        local = TestClient(app, base_url=url, client=("127.0.0.1", 50000))
        other = TestClient(app, base_url=url, client=("192.168.50.7", 50000))
        self.assertTrue(local.get("/api/health").json()["local_discovery"])
        with patch.object(discovery, "choices", return_value=[]), patch.object(
                discovery, "receiver", side_effect=OSError) as listen:
            path = "/api/local/rooms"
            self.assertEqual(other.get(path).status_code, 403)
            self.assertEqual(local.get(path, headers={"origin": "http://127.0.0.1:5173"}).status_code, 403)
            listen.assert_not_called()
            self.assertEqual(local.get(path).json(), {"available": False, "rooms": []})
            self.assertEqual(local.get(path).json()["rooms"], [])
            listen.assert_called_once()
