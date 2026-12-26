"""The single-player launcher may only start a local dedicated host on its own NIC."""
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from fastapi.testclient import TestClient
from rmuc_arena import local_hosting
from rmuc_arena.server import create_app


class LocalHostingTests(unittest.TestCase):
    def create(self, lan=None):
        data = tempfile.TemporaryDirectory()
        self.addCleanup(data.cleanup)
        root = Path(data.name)
        app = create_app("trusted-local", root / "subs", root / "cup", test_mode=True, local_hosting=True, lan_host=lan)
        self.addCleanup(app.state.arena.shutdown)
        self.addCleanup(app.state.drive.shutdown)
        return app

    def test_local_only_and_explicit_launch(self):
        app = self.create()
        url = "http://127.0.0.1:57123"
        client = TestClient(app, base_url=url, client=("127.0.0.1", 50000))
        foreign = TestClient(app, base_url=url, client=("192.168.50.7", 50000))
        path = "/api/local/hosting"
        data = {"ip": "192.168.50.3"}
        headers = {"origin": url}
        with patch.object(local_hosting, "launch") as launch, patch.object(local_hosting, "panel_running", return_value=False) as running, patch.object(local_hosting, "choices", return_value=[data["ip"]]):
            self.assertTrue(client.get("/api/health").json()["local_hosting"])
            self.assertEqual(client.get(path).json()["addresses"], [data["ip"]])
            self.assertEqual(foreign.get(path).status_code, 403)
            self.assertEqual(foreign.post(path, json=data, headers=headers).status_code, 403)
            self.assertEqual(client.post(path, json=data).status_code, 403)
            self.assertEqual(client.post(path, json=data, headers={"origin": "http://127.0.0.1:5173"}).status_code, 403)
            self.assertEqual(client.post(path, json={"ip": "127.0.0.1"}, headers=headers).status_code, 409)
            self.assertEqual(client.post(path, json={**data, "port": 1234}, headers=headers).status_code, 422)
            launch.assert_not_called()
            self.assertTrue(client.post(path, json=data, headers=headers).json()["running"])
            running.return_value = True
            self.assertTrue(client.post(path, json=data, headers=headers).json()["running"])
            launch.assert_called_once_with(data["ip"])

    def test_never_registered_on_player_listener(self):
        app = self.create("testserver")
        client = TestClient(app)
        self.assertFalse(client.get("/api/health").json()["local_hosting"])
        self.assertNotIn("/api/local/hosting", app.openapi()["paths"])
