"""Exercise actual Rust steps, leases and replay verification through the LAN API."""
from collections import deque
import json
from pathlib import Path
import tempfile
import time
import unittest

from fastapi.testclient import TestClient
from starlette.websockets import WebSocketDisconnect

from rmuc_arena.lan import SnapshotWindow
from rmuc_arena.replays import verify_replay
from rmuc_arena.server import create_app


class WindowTests(unittest.TestCase):
    def simulate(self, path, interval):
        # Virtual milliseconds, 20 Hz server, two independent network legs.
        window = SnapshotWindow()
        receipts = deque()
        sent = []
        last = -1
        consume = -1
        for now in range(12000):
            if receipts and receipts[0][0] <= now:
                _, rev = receipts.popleft()
                self.assertTrue(window.received(rev, now / 1000))
            tick = now // 50
            if tick == last or len(window.pending) >= window.limit:
                continue
            last = tick
            sent.append(now)
            window.pending[tick] = now / 1000
            self.assertLessEqual(len(window.pending), 6)
            half = path(now) // 2
            consume = max(now + half, consume + interval(now))
            receipts.append((max(consume + half, receipts[-1][0] if receipts else -1), tick))
        return [sum(t <= s < t + 1000 for s in sent) for t in range(0, 12000, 1000)]

    def test_bandwidth_delay_and_route_change(self):
        for path in (lambda t: 180, lambda t: 60 if t < 2000 else 180, lambda t: 2 if t < 2000 else 180):
            with self.subTest(latency=path(0)):
                self.assertGreaterEqual(min(self.simulate(path, lambda t: 0)[4:]), 19)

    def test_slow_reader_and_recovery(self):
        sent = self.simulate(lambda t: 60, lambda t: 167 if 2000 <= t < 7000 else 0)
        self.assertTrue(all(5 <= n <= 7 for n in sent[3:7]), sent)
        self.assertGreaterEqual(min(sent[9:]), 19)
        cold = self.simulate(lambda t: 60, lambda t: 167)
        self.assertTrue(all(5 <= n <= 7 for n in cold[2:]), cold)


class LanTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        root = Path(temp.name)
        app = create_app("trusted-local", root / "submissions", root / "cup", test_mode=True, lan_host="testserver")
        self.client = TestClient(app)
        self.room = app.state.drive
        self.addCleanup(app.state.arena.shutdown)
        self.addCleanup(self.room.shutdown)
        self.seq = {}

    def post(self, path, status=200, **data):
        result = self.client.post("/api/" + path, json=data)
        self.assertEqual(result.status_code, status, result.text[:500])
        return result.json()

    def join(self, team, slot, model):
        return self.post("lan/join", name=f"{team}-{slot}", team=team, slot=slot, model=model)["player_id"]

    def start(self, *members):
        for key in members:
            self.post("lan/ready", player_id=key, ready=True)
        result = self.post("lan/start", player_id=members[0])
        self.match = result["match"]["match_id"]
        for key in members:
            self.assertEqual(self.post("lan/state", player_id=key)["match"]["match_id"], self.match)

    def envelope(self, key):
        self.seq[key] = self.seq.get(key, 0) + 1
        return dict(match_id=self.match, player_id=key, sequence=self.seq[key])

    def control(self, key, command, status=200, **kwargs):
        self.post("drive/control", status, **self.envelope(key), command=command, **kwargs)

    def wait(self, condition):
        until = time.monotonic() + 45
        while time.monotonic() < until:
            self.assertIsNone(self.room.error)
            if condition():
                return
            time.sleep(.02)
        self.fail(str((self.room.busy, self.room.prematch, self.room.frame["tick"])))

    def verify(self, *members):
        self.room.thread.join(40)
        self.assertFalse(self.room.busy)
        self.assertIsNone(self.room.error)
        path = self.room.store.replay_path(self.match)
        replay = path.read_bytes()
        for key in members:
            self.assertNotIn(key.encode(), replay)
        self.assertTrue(verify_replay(path))
        self.assertEqual(self.post("lan/state")["players"], [])

    def test_lobby_and_boundary(self):
        self.assertTrue(self.client.get("/api/health").json()["lan"])
        self.assertEqual(self.client.get("/api/health", headers={"Host": "foreign"}).status_code, 400)
        self.assertEqual(self.client.post("/api/lan/state", json={}, headers={"Origin": "http://localhost:5173"}).status_code, 403)
        self.assertNotIn("/api/drive/start", self.client.get("/openapi.json").json()["paths"])
        self.assertNotIn("delete", self.client.get("/openapi.json").json()["paths"]["/api/matches/{match_id}"])
        host = self.join("red", 1, 2712)
        self.post("lan/join", 409, name="占位", team="red", slot=1, model=2711)
        self.post("lan/join", 409, name="机型", team="blue", slot=1, model=305)
        guest = self.join("blue", 1, 2711)
        self.post("lan/start", 409, player_id=guest)
        self.post("lan/start", 409, player_id=host)
        self.assertNotIn(host, str(self.post("lan/state", player_id=guest)))
        self.room.lobby.members[host].last_seen -= 46
        self.assertTrue(self.post("lan/state")["players"][0]["host"])
        self.post("lan/state", 409, player_id=host)
        self.post("lan/leave", player_id=guest)
        self.assertEqual(self.post("lan/state")["players"], [])

    def test_shared_countdown_and_independent_controls(self):
        self.room.prematch_stages = (("lineup", 12.), ("self_check", 15.), ("countdown", 2.))
        red, blue = self.join("red", 4, 305), self.join("blue", 4, 305)
        self.start(red, blue)
        self.post("lan/join", 409, name="晚到", team="red", slot=1, model=2711)
        self.control(red, "ready")
        self.wait(lambda: self.room.battle)
        self.assertTrue(self.room.waiting_for_scene)
        with self.client.websocket_connect("/api/drive/ws") as ws:
            ws.send_json(dict(match_id=self.match, player_id=blue))
            self.assertEqual(ws.receive_json()["type"], "static")
            state = ws.receive_json()["state"]
            self.assertEqual(state["loading"], dict(loaded=1, total=2))
            self.assertNotIn(red, str(state))
            self.assertNotIn(blue, str(state))
        with self.assertRaises(WebSocketDisconnect), self.client.websocket_connect("/api/drive/ws") as ws:
            ws.send_json(dict(match_id=self.match, player_id="invalid"))
            ws.receive_json()
        self.control(blue, "ready")
        self.wait(lambda: (self.room.prematch or {}).get("lineup"))
        self.control(red, "skip_prematch")
        self.assertFalse(self.room.skip_prematch)
        self.control(blue, "skip_prematch")
        self.wait(lambda: (self.room.prematch or {}).get("lineup") is False)
        profiles = [dict(chassis="hp", weapon="burst"), dict(chassis="power", weapon="cooling")]
        for key, profile in zip((red, blue), profiles):
            self.control(key, "profile", profile=profile)
            self.control(key, "confirm_profile")
        self.wait(lambda: (self.room.prematch or {}).get("stage") == "countdown")
        for key, team in ((red, "red"), (blue, "blue")):
            self.post("drive/input", **self.envelope(key), team=team, slot=4, tick=0,
                      countdown=self.room.prematch["sample"], action={"move": [1, 0]})
        self.wait(lambda: self.room.frame["tick"] >= 2)
        battle = self.room.battle
        self.assertEqual(set(battle.actions[0]["jump_pilots"]), {"red-4", "blue-4"})
        for team, profile in zip(("red", "blue"), profiles):
            self.assertEqual(battle.actions[0][team]["4"]["profile"], profile)
            self.assertEqual(battle.countdown_actions[0][team]["4"]["profile"], profile)
        self.post("drive/input", 409, **self.envelope(red), team="blue", slot=4,
                  tick=self.room.frame["tick"], action={})
        self.control(red, "pause")
        self.assertFalse(self.room.paused)
        self.post("drive/input", 409, **self.envelope(red), team="red", slot=4, tick=self.room.frame["tick"], action={})
        with self.client.websocket_connect("/api/drive/input") as ws:
            obj = dict(**self.envelope(blue), team="blue", slot=4, tick=self.room.frame["tick"],
                       action={"move": [-1, 0], "jump": 1})
            for status in (200, 409):
                ws.send_json(obj)
                self.assertEqual(ws.receive_json()["status"], status)
        self.assertEqual(self.post("lan/state", player_id=blue)["match"]["sequence"], self.seq[blue])
        self.control(red, "resume")
        self.control(red, "stop")
        tick = self.room.frame["tick"]
        self.control(red, "pause", 409)
        self.wait(lambda: self.room.frame["tick"] >= tick+3)
        self.assertTrue(battle.actions[-1]["red"]["4"]["brake"])
        self.control(blue, "stop")
        self.verify(red, blue)

    def test_slow_subscriber_skips_backlog_without_blocking_other_seats(self):
        red, blue = self.join("red", 4, 305), self.join("blue", 4, 305)
        self.start(red, blue)
        for key in (red, blue):
            self.control(key, "ready")
        self.wait(lambda: self.room.frame["tick"] > 1)
        with self.client.websocket_connect("/api/drive/ws") as slow, self.client.websocket_connect("/api/drive/ws") as fast:
            for key, ws in ((red, slow), (blue, fast)):
                ws.send_json(dict(player_id=key, match_id=self.match, compact=True, flow=True))
                self.assertEqual(ws.receive_json()["type"], "static")
            first = slow.receive_json()["state"]
            for _ in range(15):
                normal = fast.receive_json()["state"]
                fast.send_json({"seen": normal["revision"]})
            self.assertGreater(normal["frame"]["tick"] - first["frame"]["tick"], 7)
            self.post("drive/input", 409, **self.envelope(red), team="red", slot=4,
                      tick=first["frame"]["tick"], action={"move":[1,0]})
            # The initial window stays at one until the first receipt.
            slow.send_json({"seen": first["revision"]})
            fresh = slow.receive_json()["state"]
            tick = fresh["frame"]["tick"]
            self.assertGreaterEqual(tick, normal["frame"]["tick"])
            self.post("drive/input", **self.envelope(red), team="red", slot=4, tick=tick, action={"move":[1,0]})
            slow.send_json({"seen": fresh["revision"]})
        self.control(red, "stop")
        self.control(blue, "stop")
        self.verify(red, blue)

    def test_compact_stream_ack_isolation_and_disconnect(self):
        red, blue = self.join("red", 4, 305), self.join("blue", 4, 305)
        self.start(red, blue)
        for key in (red, blue):
            self.control(key, "ready")
        self.wait(lambda: self.room.frame["tick"] > 1)
        greeting = dict(match_id=self.match, player_id=red, compact=True)
        with self.client.websocket_connect("/api/drive/ws") as ws:
            ws.send_json(greeting)
            self.assertEqual(ws.receive_json()["type"], "static")
            first = ws.receive_json()["state"]
            self.assertNotIn("base_revision", first)
            self.assertEqual(set(first["frame"]["radar"]), {"red"})
            self.assertNotIn("token", first["frame"]["radar"]["red"])
            self.post("drive/input", **self.envelope(red), team="red", slot=4,
                      tick=self.room.frame["tick"], action={"move": [1, 0], "jump": 1})
            base = first
            changes = 0
            for _ in range(16):
                packet = ws.receive_json()
                state = packet["state"]
                if "base_revision" in state:
                    changes += 1
                    self.assertEqual(base["revision"], state["base_revision"])
                    self.assertLess(len(json.dumps(state)), len(json.dumps(first)))
                    frame = state["frame"]
                    frame["robots"] = [patch.get("replace") or {**robot, **patch["patch"]}
                                       for robot, patch in zip(base["frame"]["robots"], frame["robots"])]
                    state["frame"] = {**base["frame"], **frame}
                    self.assertEqual(len(state["frame"]["robots"]), 10)
                base = state
                if packet.get("input_ack") and changes:
                    self.assertEqual(packet["input_ack"]["sequence"], self.seq[red])
                    self.assertLessEqual(packet["input_ack"]["tick"], state["frame"]["tick"])
                    break
            else:
                self.fail("No applied input on the compact stream")
            with self.client.websocket_connect("/api/drive/ws") as other:
                other.send_json({**greeting, "player_id": blue})
                other.receive_json()
                reply = other.receive_json()
                self.assertNotIn("input_ack", reply)
                self.assertEqual(set(reply["state"]["frame"]["radar"]), {"blue"})
                self.assertNotIn("token", reply["state"]["frame"]["radar"]["blue"])
                self.assertNotIn(red, str(reply))
        self.wait(lambda: self.room.lobby.members[red].disconnected)
        self.assertNotIn(("red", "4"), self.room.battle.manual)
        self.post("drive/input", 409, **self.envelope(red), team="red", slot=4, tick=self.room.frame["tick"], action={})
        with self.client.websocket_connect("/api/drive/ws") as ws:
            ws.send_json(greeting)
            self.assertEqual(ws.receive_json()["type"], "static")
            self.assertNotIn("base_revision", ws.receive_json()["state"])
            self.post("drive/input", **self.envelope(red), team="red", slot=4, tick=self.room.frame["tick"], action={})
        self.control(red, "stop")
        self.control(blue, "stop")
        self.verify(red, blue)

    def test_full_roster_and_abandoned_seats(self):
        lineup = self.room.lobby.rules["default_lineup"]
        keys = [self.join(team, int(slot), model)
                for team in ("red", "blue") for slot, model in lineup.items()]
        self.assertEqual(len(keys), 10)
        self.start(*keys)
        for key in keys[:-1]:
            self.control(key, "ready")
        self.wait(lambda: self.room.battle)
        self.assertEqual(self.room.battle.policies, [])
        self.assertTrue(self.room.waiting_for_scene)
        with self.room.lock:
            self.room.lobby.members[keys[-1]].last_seen -= 46
            self.room.expire_abandoned_seat()
        self.wait(lambda: self.room.frame["tick"] >= 2)
        self.control(keys[-1], "ready", 409)
        with self.room.lock:
            for seat in self.room.lobby.members.values():
                seat.last_seen -= 46
            self.room.expire_abandoned_seat()
        self.verify(*keys)

    def test_both_commanders_and_human_sentry(self):
        red, blue, sentry = self.join("red", 6, 2762), self.join("blue", 6, 2762), self.join("red", 7, 2771)
        self.start(red, blue, sentry)
        for key in (red, blue, sentry):
            self.control(key, "ready")
        self.wait(lambda: self.room.frame["tick"] > 0)
        battle = self.room.battle
        self.assertEqual(battle.command_teams, {"red", "blue"})
        self.assertTrue(all(not order["drones"] for order in battle.flight_orders.values()))
        self.post("commander", 409, **self.envelope(red), team="red", slot=7,
                  request_id="marker", action={"marker": [5, 5]})
        self.post("commander", 409, **self.envelope(red), team="blue", slot=6,
                  request_id="foreign", action={"drone_mode": "attack"})
        for key, team in ((red, "red"), (blue, "blue")):
            self.post("commander", **self.envelope(key), team=team, slot=6, request_id=team, action={"drone_mode": "scout"})
        self.wait(lambda: all(k in battle.commander.receipts for k in ("red", "blue")))
        for key in (red, blue, sentry):
            self.control(key, "stop")
        self.verify(red, blue, sentry)
