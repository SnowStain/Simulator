"""Dedicated panel, simulated peer addresses, real Rust match and replay."""
from pathlib import Path
import tempfile
import time
import unittest

from fastapi.testclient import TestClient
from starlette.websockets import WebSocketDisconnect

from rmuc_arena.replays import verify_replay
from rmuc_arena.server import create_app


class AccessTests(unittest.TestCase):
    def test_room_admission_is_separate_from_host_and_seat(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        root = Path(tmp.name)
        ip = "192.168.50.3"
        app = create_app("trusted-local", root / "submissions", root / "cup", test_mode=True,
                         lan_host=ip, dedicated_host=True, room_code="test-only")
        self.addCleanup(app.state.arena.shutdown)
        self.addCleanup(app.state.drive.shutdown)
        url = f"https://{ip}:62717"
        origin = {"origin": url}
        player = TestClient(app, base_url=url, client=("192.168.50.7", 50000))
        self.assertIn("房间口令", player.get("/").text)
        self.assertEqual(player.get("/api/health").status_code, 403)
        path = "/api/room/access"
        data = {"code": "test-only"}
        self.assertEqual(player.post(path, data=data).status_code, 403)
        self.assertEqual(player.post(path, data={"code":"wrong"}, headers=origin).status_code, 403)
        self.assertEqual(player.post(path, data=data, headers=origin, follow_redirects=False).status_code, 303)
        self.assertTrue(player.get("/api/health").json()["lan"])
        self.assertEqual(player.post("/api/lan/state", headers=origin, json={}).status_code, 200)
        self.assertEqual(player.post("/api/host/role", headers=origin, json={"role":"referee"}).status_code, 403)
        self.assertEqual(player.post("/api/drive/input", headers=origin, json={}).status_code, 422)
        self.assertEqual(player.post("/api/lan/state", headers={"origin": "http://192.168.50.3:62717"},
                                     json={}).status_code, 403)
        self.assertEqual(player.get("http://192.168.50.3:62717/api/health").status_code, 403)


class DedicatedTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        root = Path(tmp.name)
        ip = "192.168.50.3"
        app = create_app("trusted-local", root / "submissions", root / "cup", test_mode=True,
                         lan_host=ip, dedicated_host=True)
        self.room = app.state.drive
        self.addCleanup(app.state.arena.shutdown)
        self.addCleanup(self.room.shutdown)

        def client(server, peer):
            base = f"http://{server}:62717"
            return TestClient(app, base_url=base, client=(peer, 50000), headers={"origin": base})

        self.host = client("127.0.0.1", "127.0.0.1")
        self.local = client(ip, ip)
        self.remote = client(ip, "192.168.50.7")
        self.foreign = client("127.0.0.1", "192.168.50.7")

    def post(self, client, path, status=200, **data):
        res = client.post("/api/" + path, json=data)
        self.assertEqual(res.status_code, status, res.text[:300])
        return res.json()

    def state(self):
        res = self.host.get("/api/host/state")
        self.assertEqual(res.status_code, 200)
        return res.json()

    def wait(self, condition):
        deadline = time.monotonic() + 30
        while time.monotonic() < deadline:
            self.assertIsNone(self.room.error)
            if condition():
                return
            time.sleep(.04)
        self.fail(self.state()["stage"])

    def test_authority(self):
        self.assertEqual(self.state()["total"], 0)
        self.assertEqual(self.local.get("/", follow_redirects=False).headers["location"], "http://127.0.0.1:62717/")
        for client in (self.local, self.host):
            for path in ("lan/join", "drive/control", "drive/input"):
                self.post(client, path, 403)
            with self.assertRaises(WebSocketDisconnect), client.websocket_connect("/api/drive/input"):
                self.fail("本机不可驾驶")
        for client in (self.remote, self.foreign):
            self.assertEqual(client.get("/api/host/state").status_code, 403)
            for path in ("host/start", "host/role", "host/referee", "lan/start"):
                self.post(client, path, 403)
            with self.assertRaises(WebSocketDisconnect), client.websocket_connect("/api/host/watch"):
                self.fail("主持连接只允许本机")
        self.assertEqual(self.host.post("/api/host/role", json={"role": "referee"},
                                       headers={"Origin": "http://192.168.50.3:62717"}).status_code, 403)
        self.post(self.host, "host/start", 409)
        self.post(self.remote, "lan/join", name="驾驶", team="red", slot=1, model=2712)
        self.assertFalse(self.post(self.remote, "lan/state")["players"][0]["host"])
        self.post(self.host, "host/start", 409)

    def launch(self):
        self.players = []
        for team in ("red", "blue"):
            key = self.post(self.remote, "lan/join", name=team, team=team, slot=4, model=305)["player_id"]
            self.players.append(key)
            self.post(self.remote, "lan/ready", player_id=key, ready=True)
        self.assertEqual(self.state()["ready"], 2)
        self.id = self.post(self.host, "host/start")["match"]["match_id"]
        self.assertEqual(self.state()["stage"], "等待场地加载")
        self.grant = self.post(self.host, "host/role", role="referee")["grant"]
        self.seq = 0
        self.rule(409, kind="yellow", robot="red-4")
        for key in self.players:
            self.post(self.remote, "drive/control", match_id=self.id, player_id=key, sequence=1, command="ready")
        self.wait(lambda: self.room.frame["tick"] > 0)

    def rule(self, status=200, **cmd):
        self.seq += 1
        data = dict(grant=self.grant, match_id=self.id, sequence=self.seq, command=cmd)
        self.post(self.remote, "host/referee", 403, **data)
        response = self.post(self.host, "host/referee", status, **data)
        if status == 200:
            self.assertTrue(response["queued"])
            self.post(self.host, "host/referee", 409, **data)
            self.wait(lambda: self.state()["match"]["log"][-1]["tick"] is not None)
            return self.state()["match"]["log"][-1]

    def finish(self):
        self.room.thread.join(30)
        self.assertFalse(self.room.busy)
        self.assertIsNone(self.room.error)
        replay = self.room.store.replay_path(self.id)
        for secret in [self.grant, *self.players]:
            self.assertNotIn(secret.encode(), replay.read_bytes())
        self.assertTrue(verify_replay(replay))
        self.assertFalse(self.state()["busy"])

    def test_training_boundary_result_and_replay(self):
        self.launch()
        self.rule(409, kind="coins", team="red", delta=0)
        self.rule(409, kind="coins", team="red", set=65536)
        self.rule(409, kind="robot_state", robot="blue-6", values={"hp": 10})
        self.rule(409, kind="robot_state", robot="red-7", values={"level": 2})
        for team in ("red", "blue"):
            event = self.rule(kind="coins", team=team, set=760)["events"][0]
            self.assertEqual((event["type"], event["team"], event["after"]["resources"]),
                             ("referee_adjustment", team, 760))
            for amount in (20, -10):
                e = self.rule(kind="coins", team=team, delta=amount)["events"][0]
                self.assertEqual(e["after"]["resources"] - e["before"]["resources"], amount)
        e = self.rule(kind="team_state", team="blue", values={"level_cap": 7})["events"][0]
        self.assertEqual(e["after"]["level_cap"], 7)
        robot = "blue-4"
        changes = dict(level=6, max_hp=480, hp=410, weak=True, ammo=35, heat=60, max_heat=150,
                       cooling_rate=35, buffer_energy_j=51, power_cutoff_s=3, fpv_blocked_s=5, invulnerable_s=8)
        event = self.rule(kind="robot_state", robot=robot, values=changes)["events"][0]
        self.assertEqual(event["type"], "referee_adjustment")
        self.assertEqual(event["command_index"], 0)
        for key, value in changes.items():
            self.assertAlmostEqual(event["after"][key], value)
        with self.remote.websocket_connect("ws://192.168.50.3:62717/api/drive/ws") as ws:
            ws.send_json({"player_id": self.players[1], "match_id": self.id})
            self.assertEqual(ws.receive_json()["type"], "static")
            snapshot = ws.receive_json()["state"]
            target = next(r for r in snapshot["frame"]["robots"] if r["id"] == robot)
            self.assertEqual((target["max_hp"],target["level"]), (480, 6))
            self.assertNotIn(self.grant, str(snapshot))
        rejected = self.rule(kind="robot_state", robot=robot, values={"hp": 481})
        self.assertEqual(rejected["events"][0]["type"], "referee_error")
        self.assertIn("血量上限", rejected["events"][0]["reason"])
        self.rule(kind="red", robot=robot)
        rejected = self.rule(kind="robot_state", robot=robot, values={"hp": 200})
        self.assertEqual(rejected["events"][0]["type"], "referee_error")
        self.rule(kind="forfeit", team="blue")
        self.finish()

    def test_watch_ruling_and_rejoin(self):
        self.launch()
        with self.host.websocket_connect("ws://127.0.0.1:62717/api/host/watch") as ws:
            self.assertEqual(ws.receive_json()["type"], "static")
            frame = ws.receive_json()["state"]["frame"]
            self.assertGreater(frame["tick"], 0)
            self.assertEqual(len(frame["robots"]), len(self.state()["match"]["robots"]))
        for key in self.players:
            self.assertEqual(self.post(self.remote, "lan/state", player_id=key)["match"]["match_id"], self.id)
        self.post(self.host, "host/role", role="observer")
        self.rule(403, kind="yellow", robot="red-4")
        self.grant = self.post(self.host, "host/role", role="referee")["grant"]
        self.rule(409, kind="yellow", robot="invalid")
        log = self.rule(kind="yellow", robot="red-4", reason="模拟判罚")
        self.assertEqual(log["events"][0]["type"], "yellow_card")
        self.assertNotIn(self.grant, str(self.state()))
        self.rule(kind="forfeit", team="blue")
        self.finish()
