"""End-to-end single-player ownership against the actual local simulator."""
from pathlib import Path
import tempfile
import time
import unittest

from fastapi.testclient import TestClient

from rmuc_arena import seasons
from rmuc_arena.driving import roster_rules, countdown_limit, LocalSeat
from rmuc_arena.replays import verify_replay
from rmuc_arena.server import create_app


class DrivingTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        root = Path(temp.name)
        self.app = create_app("trusted-local", root / "submissions", root / "data", test_mode=True)
        self.client = TestClient(self.app)
        self.room = self.app.state.drive
        self.addCleanup(self.app.state.arena.shutdown)
        self.addCleanup(self.room.shutdown)

    def start(self, season="2027", **changes):
        data = dict(season=season, lineup=roster_rules()[season]["default_lineup"], team="blue", slot=7)
        response = self.client.post("/api/drive/start", json={**data, **changes})
        self.assertEqual(response.status_code, 200, response.text)
        result = response.json()
        self.auth = {k: result[k] for k in ("match_id", "player_id")}
        self.assertNotIn(result["player_id"], str(self.room.state()))
        return result["match_id"]

    def control(self, command, sequence, status=200, **changes):
        data = {**self.auth, "command": command, "sequence": sequence, **changes}
        response = self.client.post("/api/drive/control", json=data)
        self.assertEqual(response.status_code, status, response.text)

    def send(self, sequence, status=200, *, armor=None, **changes):
        data = {**self.auth, "sequence": sequence, "team": "blue", "slot": 7,
                "tick": self.room.frame["tick"], **changes}
        if armor is None:
            path = "/api/drive/input"
            data["action"] = {"move": [1, 0], "fire": True, "aim": 0., "pitch": 0.}
        else:
            path = "/api/drive/armor"
            data["selection"] = armor
        response = self.client.post(path, json=data)
        self.assertEqual(response.status_code, status, response.text)
        return response.json()

    def wait_tick(self, tick):
        end = time.monotonic() + 60
        while self.room.frame["tick"] < tick and self.room.busy and time.monotonic() < end:
            time.sleep(.03)
        self.assertGreaterEqual(self.room.frame["tick"], tick, self.room.error)

    def stop(self, sequence):
        self.control("stop", sequence)
        self.room.thread.join(35)
        self.assertFalse(self.room.busy)
        self.assertIsNone(self.room.seat)
        self.assertIsNone(self.room.error)
        self.assertEqual(self.room.frame["reason"], "stopped")
        self.assertTrue(verify_replay(self.room.store.replay_path(self.room.match_id)))

    def test_self_check_and_countdown_card(self):
        self.room.prematch_stages = (("lineup", 8.), ("self_check", 15.), ("countdown", 1.5))
        self.start(slot=3)
        self.control("ready", 1)

        def wait_for(stage, lineup=False):
            until = time.monotonic() + 10
            while time.monotonic() < until:
                phase = self.room.prematch or {}
                if phase.get("stage") == stage and phase.get("lineup", False) == lineup:
                    return
                time.sleep(.02)
            self.fail(str(self.room.prematch))

        wait_for("self_check", True)
        self.control("skip_prematch", 2)
        wait_for("self_check")
        self.assertEqual(self.room.prematch["duration"], 15.)
        self.control("confirm_profile", 3, 409)
        profile = {"weapon": "burst", "chassis": "power"}
        self.control("profile", 4, profile=profile)
        self.control("confirm_profile", 5)
        wait_for("countdown")
        self.control("skip_prematch", 6, 409)
        self.control("profile", 7, 409, profile=profile)
        self.send(8, 409, slot=3)
        self.send(9, 409, slot=3, countdown=100)
        before = next(r for r in self.room.frame["robots"] if r["id"] == "blue-3")
        self.send(10, slot=3, countdown=self.room.prematch["sample"])
        time.sleep(.35)
        after = next(r for r in self.room.frame["robots"] if r["id"] == "blue-3")
        self.assertEqual(self.room.frame["tick"], 0)
        self.assertNotEqual(before["x"], after["x"])
        self.assertNotEqual(before["aim"], after["aim"])
        self.wait_tick(3)
        robot = next(r for r in self.room.frame["robots"] if r["id"] == "blue-3")
        self.assertFalse(robot["red_card"])
        self.assertEqual((robot["chassis_profile"], robot["weapon_profile"]), ("power", "burst"))
        self.assertFalse(self.room.seat.outside)
        self.send(12, 409, slot=3, countdown=0)
        self.stop(13)

    def test_highlights_read_the_driver_frame_log(self):
        match_id = self.start()
        self.control("ready", 1)
        self.wait_tick(7)
        self.stop(2)
        query = {"match_id": match_id, "at": [.15], "before": .05, "seconds": .15}
        reply = self.client.post("/api/highlights", json=query)
        self.assertEqual(reply.status_code, 200, reply.text[:120])
        data = reply.json()
        self.assertEqual([frame["tick"] for frame in data["frames"]], [2, 3, 4])
        self.assertEqual(data["windows"][0]["count"], 3)
        self.assertEqual(data["static"]["arena"]["name"], self.room.frame["arena"]["name"])
        query["match_id"] = "other"
        self.assertEqual(self.client.post("/api/highlights", json=query).status_code, 409)

    def test_jump_edge_survives_steering(self):
        self.start(team="red", slot=4)
        self.control("ready",1)
        self.wait_tick(3)
        self.control("pause",2)
        time.sleep(.15)
        battle=self.room.battle
        self.assertEqual(battle.jump_pilot,"red-4")
        for strength in (.25,.5):
            battle.set_manual("red",4,{"jump":strength})
            battle.set_manual("red",4,{"move":[1,0]})
            sampled=battle._manual_commands()["red"]["4"]
            self.assertEqual(sampled["move"],[1,0])
            self.assertEqual(sampled["jump"],strength)
            self.assertNotIn("jump",battle._manual_commands()["red"]["4"])
            battle.set_manual("red",4,{"jump":strength})
            battle.set_manual("red",4,None)
            self.assertNotIn("jump",battle._manual_commands()["red"]["4"])
        self.stop(3)

    def test_trigger_tap_and_hold_during_steering(self):
        self.start(team="red", slot=3)
        self.control("ready", 1)
        self.wait_tick(3)
        self.control("pause", 2)
        time.sleep(.15)
        battle = self.room.battle

        def send(fire):
            battle.set_manual("red", 3, {"fire":fire, "move":[1,0] if fire else [0,0]})

        def sample():
            return battle._manual_commands()["red"]["3"]

        send(True)
        send(False)
        tap = sample()
        self.assertEqual(tap["move"], [0,0])
        self.assertTrue(tap["fire"])
        self.assertFalse(sample()["fire"])
        send(True)
        self.assertTrue(sample()["fire"])
        send(True)
        send(False)
        self.assertFalse(sample()["fire"])
        send(True)
        battle.set_manual("red", 3, None)
        send(False)
        self.assertFalse(sample()["fire"])
        self.stop(3)

    def test_countdown_boundary(self):
        from unittest.mock import Mock
        import math
        for team in ("blue","red"):
            seat=LocalSeat(team,3)
            battle=Mock()
            for distance in (0., 4.99, 5., math.hypot(3.,4.)):
                countdown_limit(seat,battle,distance)
            battle.queue_referee.assert_not_called()
            for distance in (5.000001, 5.3, 4., 6.):
                countdown_limit(seat,battle,distance)
            battle.queue_referee.assert_called_once()
            self.assertEqual(battle.queue_referee.call_args.args[0]["robot"], team+"-3")

    def test_countdown_crossing(self):
        self.check_crossing("red", 1)

    def test_countdown_crossing_blue(self):
        self.check_crossing("blue", -1)

    def check_crossing(self,team,direction):
        import math
        self.room.prematch_stages = (("countdown", 5.),)
        self.start(team=team, slot=3)
        self.control("ready",1)
        end=time.monotonic()+15
        while not self.room.prematch and time.monotonic()<end:
            time.sleep(.02)
        self.assertTrue(self.room.prematch)
        start=self.room.frame["bases"][team]
        seq=2
        crossed=False
        while self.room.prematch and time.monotonic()<end:
            with self.room.lock:
                phase=self.room.prematch
                if not phase or phase["remaining"]<.15:
                    break
                r=next(r for r in self.room.frame["robots"] if r["id"]==team+"-3")
                d=math.hypot(r["x"]-start["x"],r["y"]-start["y"])
                if d>5:
                    crossed=True
                self.assertEqual(len(self.room.battle.pending_referee), int(crossed))
            response=self.client.post("/api/drive/input",json={**self.auth,"sequence":seq,
                "team":team,"slot":3,"tick":0,"countdown":phase["sample"],
                "action":{"move":[direction,0],"aim":0. if direction==1 else math.pi}})
            self.assertEqual(response.status_code,200,response.text)
            seq+=1
            time.sleep(.08)
        self.wait_tick(3)
        self.assertTrue(crossed,d)
        self.assertTrue(next(r for r in self.room.frame["robots"] if r["id"]==team+"-3")["red_card"])
        self.stop(seq)

    def test_single_player_only_accepts_2027(self):
        speeds = self.client.get("/api/health").json()["projectile_speed"]["2027"]
        self.assertEqual(speeds["infantry"], 25)
        self.assertEqual(speeds["heavy"], 15.6)
        for path in ("/api/health", "/api/models", "/api/drive/models"):
            self.assertEqual(list(self.client.get(path).json()["seasons"]), ["2027"])
        self.assertEqual(self.client.get("/api/arena-preview?map=rmuc2026").status_code, 422)
        data = dict(team="blue", slot=7, season="2026", lineup=seasons.default_lineup("2026"))
        response = self.client.post("/api/drive/start", json=data)
        self.assertEqual(response.status_code, 422)
        self.assertEqual(response.json()["detail"][0]["loc"], ["body", "season"])
        self.assertFalse(self.room.busy)

    def test_role_and_slot_validation(self):
        hardware = self.client.get("/api/drive/models").json()
        self.assertEqual(list(hardware["seasons"]), ["2027"])
        self.assertEqual(hardware["default_season"], "2027")
        for season, rules in hardware["seasons"].items():
            infantry = [mid for mid in rules["legal_models"] if hardware["models"][str(mid)]["role"] == "infantry"]
            self.assertEqual(infantry, [305, 2733])
            heavy = [mid for mid in rules["legal_models"] if hardware["models"][str(mid)]["role"] == "heavy"]
            self.assertEqual(heavy, [2711, 2712])
            self.assertEqual([rules["default_lineup"][str(k)] for k in (3, 4)], [2733, 305])
            self.assertEqual(rules["slots"], list(seasons.slots(season)))
        self.assertIn(3, self.client.get("/api/models").json()["seasons"]["2027"]["legal_models"])
        lineup = hardware["seasons"]["2027"]["default_lineup"]
        data = dict(team="blue", slot=7, season="2027", lineup=lineup)
        self.assertEqual(hardware["models"]["2711"]["asset"], "/assets/robot-heavy-concept.glb")
        self.assertEqual(hardware["models"]["2712"]["asset"], "/assets/robot-heavy-dual.glb")
        self.assertEqual({k: v["name"] for k, v in hardware["models"].items()},
                         {"2711": "H_01_test", "2712": "华农26双臂魔改", "305": "In_Bal_01", "2733": "In_Cro_01",
                          "2771": "Sen_DL_01", "2761": "UAV_4_01", "2762": "UAV_2_01", "2763": "UAV_3_01"})
        self.assertNotIn("2772", hardware["models"])
        for model in (3, 4, 7, 301, 302, 303, 304, 2731, 2732):
            response = self.client.post("/api/drive/start", json={**data, "lineup": {**lineup, "4": model}})
            self.assertEqual(response.status_code, 409)
        for changes in ({"lineup": {**lineup, "7": 2772}}, {"blue_skins": {"2771": "balance"}},
                        {"lineup": {**lineup, "1": 2712}, "blue_skins": {"2712": "heavy-concept"}},
                        {"lineup": {**lineup, "1": 2713}},
                        {"red_skins": {"2711": ""}}, {"blue_skins": {"2711": "balance"}},
                        {"slot": 2}, {"lineup": {**lineup, "3": 2711}},
                        {"lineup": {**lineup, "6": 6}}, {"lineup": {**lineup, "radar": 1}},
                        {"lineup": {key: model for key, model in lineup.items() if key != "4"}},
                        {"red_skins": {"2712": "heavy-concept"}}):
            response = self.client.post("/api/drive/start", json={**data, **changes})
            self.assertEqual(response.status_code, 409, response.text)
        self.assertEqual(self.client.post("/api/drive/start", json={**data, "slot": "7"}).status_code, 422)
        self.assertFalse(self.room.busy)

    def test_dual_heavy_driver_and_opponent(self):
        lineup = {**roster_rules()["2027"]["default_lineup"], "1": 2712}
        self.start(slot=1, lineup=lineup)
        self.control("ready", 1)
        self.wait_tick(12)
        for team in ("red", "blue"):
            bot = next(r for r in self.room.frame["robots"] if r["id"] == team + "-1")
            self.assertEqual((bot["model_slot"], bot["arm_count"]), (2712, 2))
            self.assertEqual(self.room.metadata["skins"][team]["2712"]["id"], "heavy-dual")
        self.assertEqual(self.room.battle.driver_slot, ("blue", "1"))

    def test_command_seat_drives_sentry_only_after_receipt_and_preserves_air_ai(self):
        self.start(slot=6, sentry_mode="semi_automatic", modes={"blue":{"7":"idle"}})
        self.control("ready", 1)
        self.wait_tick(22)
        self.assertTrue(self.room.battle.command_seat)
        self.assertEqual(self.room.battle._manual_commands(), {})
        self.assertIn("darts", self.room.frame)
        def robot():
            return next(r for r in self.room.frame["robots"] if r["team"]=="blue" and r["slot"]==7)
        def order(seq, action, status=200, **fields):
            data = {**self.auth, "sequence":seq, "request_id":str(seq), "team":"blue",
                    "slot":7, "action":action, **fields}
            reply = self.client.post("/api/commander", json=data)
            self.assertEqual(reply.status_code, status, reply.text)
            return reply.json()
        self.send(2, 409, slot=6)
        goal = [round(robot()["x"],2),round(robot()["y"]+1.2,2)]
        marker = {"marker":goal}
        order(3,marker,409,team="red")
        order(4,marker,409,player_id="wrong")
        order(5,{"dart_open":"fixed"},409)
        order(6,{"dart_open":"fixed"},slot=8)
        self.wait_tick(self.room.frame["tick"]+3)
        self.assertEqual(order(7,{"dart_open":"fixed"},slot=8,request_id="6")["result"]["type"], "commander_refused")
        order(8,marker)
        self.wait_tick(self.room.frame["tick"]+45)
        self.assertEqual(order(9,marker,request_id="8")["result"]["cost"],0)
        self.assertEqual(robot()["commander_marker"]["point"], goal)
        self.assertAlmostEqual(robot()["y"],goal[1],delta=robot()["radius"])
        self.assertTrue(any("drones" in c["blue"].get("6",{}) for c in self.room.battle.actions))
        order(10,{"drone_mode":"scout"},409)
        order(11,{"drone_mode":"scout"},slot=6)
        self.wait_tick(self.room.frame["tick"]+3)
        self.assertEqual(next(r for r in self.room.frame["robots"] if r["id"]=="blue-6")["drone_mode"],"scout")
        self.control("pause",12)
        order(13,marker,409)
        self.stop(14)

    def test_drive_control_modes_validation(self):
        lineup = roster_rules()["2027"]["default_lineup"]
        data = dict(team="blue", slot=7, season="2027", lineup=lineup)
        for changes in ({"modes": {"blue": {"7": "idle"}}}, {"modes": {"blue": {"7": "off"}}},
                        {"modes": {"blue": {"7": "ai"}}}, {"modes": {"red": {"2": "off"}}},
                        {"modes": {"red": {s: "off" for s in lineup}}},
                        {"opponent_lineup": {**lineup, "3": 2711}}):
            response = self.client.post("/api/drive/start", json={**data, **changes})
            self.assertEqual(response.status_code, 409, response.text)
        self.assertFalse(self.room.busy)

    def test_reduced_teams_keep_pads_and_ai_recovers_after_slow_decision(self):
        import math
        from unittest.mock import patch
        from rmuc_arena.runner import Policy
        other = {**roster_rules()["2027"]["default_lineup"], "3": 305}
        modes = {"red": {"1": "off", "4": "off", "6": "idle", "7": "off"},
                 "blue": {"1": "idle", "4": "off", "6": "off"}}
        receive = Policy._receive

        def delayed(policy, until, limit):
            # Exceed the old three 200 ms deadlines on the first observation.
            if policy.calls == 1:
                time.sleep(.85)
            return receive(policy, until, limit)

        with patch.object(Policy, "_receive", delayed):
            self.start(opponent_lineup=other, modes=modes)
            robots = {r["id"]: r for r in self.room.frame["robots"]}
            self.assertEqual(set(robots), {"red-3", "red-6", "blue-1", "blue-3", "blue-7"})
            self.assertEqual(robots["red-3"]["model_slot"], 305)
            self.assertEqual(robots["blue-3"]["model_slot"], 2733)
            for r in robots.values():
                pad = self.room.frame["arena"]["spawn_points"][r["team"]][str(r["slot"])]
                self.assertEqual([r["x"], r["y"]], pad)
            self.control("ready", 1)
            self.wait_tick(140)
        battle = self.room.battle
        self.assertEqual({(t, slots[0]) for t, slots, _ in battle.policies}, {("red", 3), ("blue", 3)})
        self.assertTrue(all(not policy.disabled and not policy.errors for _, _, policy in battle.policies))
        self.assertEqual(battle.metadata["roster"], {"red": [3, 6], "blue": [1, 3, 7]})
        self.assertEqual(battle.metadata["teams"]["red"]["display_name"], "ARTINX")
        self.assertEqual(battle.metadata["teams"]["blue"]["display_name"], "BRTINX")
        self.assertEqual(battle.metadata["teams"]["blue"]["cards"][-1]["name"], "本地玩家")
        for r in self.room.frame["robots"]:
            start = robots[r["id"]]
            distance = math.hypot(r["x"]-start["x"], r["y"]-start["y"])
            if r["slot"] == 3:
                self.assertGreater(distance, 1., r["id"])
                self.assertGreater(r["ammo"], 0)
            else:
                self.assertLess(distance, .05, r["id"])
        self.assertTrue(all(a["red"]["6"]["brake"] and a["blue"]["1"]["brake"]
                            and not a["blue"]["1"]["fire"] for a in battle.actions))
        self.stop(2)

    def test_no_ai_duel(self):
        self.start(modes={"red": {"1": "off", "3": "idle", "4": "off", "6": "off", "7": "off"},
                          "blue": {"1": "off", "3": "off", "4": "off", "6": "off"}})
        self.control("ready", 1)
        self.wait_tick(5)
        self.assertEqual(self.room.battle.policies, [])
        self.assertEqual(self.room.metadata["agents"], {"red": {}, "blue": {}})
        self.assertEqual(self.room.metadata["roster"], {"red": [3], "blue": [7]})
        self.stop(2)

    def test_paired_hangar_identical_infantry_and_ownership(self):
        def check_controllers():
            battle = self.room.battle
            self.assertCountEqual([(team, slots[0]) for team, slots, _ in battle.policies],
                                  [(team, slot) for team in ("red", "blue") for slot in (1, 3, 4, 7)
                                   if (team, slot) != ("blue", 7)])
            self.assertEqual(set(battle.flight_orders), {("red", "6"), ("blue", "6")})

        lineup = {"1": 2711, "3": 305, "4": 305, "6": 2762, "7": 2771}
        first = self.start(lineup=lineup, blue_skins={"2711": "heavy-concept"})
        self.send(1, 409)
        self.assertEqual(self.room.frame["tick"], 0)
        self.assertFalse(self.app.state.arena.busy)
        self.control("ready", 1)
        self.wait_tick(10)
        check_controllers()
        for team in ("red", "blue"):
            actual = {str(robot["slot"]): robot["model_slot"] for robot in self.room.frame["robots"]
                      if robot["team"] == team}
            self.assertEqual(actual, lineup)
            self.assertEqual(self.room.metadata["skins"][team]["2711"]["id"], "heavy-concept")
            self.assertEqual(self.room.metadata["skins"][team]["2771"]["id"], "dogleg")
        self.assertEqual(self.room.frame["adaptive_armor"]["pilot"], "blue")
        self.assertEqual(self.room.battle.driver_slot, ("blue", "7"))
        for invalid in ({"match_id": "wrong"}, {"player_id": "wrong"}, {"team": "red"}, {"slot": 4},
                        {"tick": 0}, {"tick": 99999}):
            self.send(2, 409, **invalid)
        self.send(2)
        self.send(2, 409)
        # Legacy clients cannot spend reinforcement credits.
        self.send(4)
        choice = {"center_mm": [67, 62], "use": 1}
        answer = self.send(3, 409, armor=choice)
        self.assertIn("雷达", answer["detail"])
        self.send(5, 409, armor=choice, slot=3)
        self.send(5, 409, armor={**choice, "team": "red"})
        self.control("pause", 6)
        self.send(7, 409)
        self.send(7, 409, armor=choice)
        self.assertFalse(self.room.battle.manual)
        self.control("resume", 8)
        self.send(7, 409)
        self.assertIn("过期", self.send(7, 409, armor=choice)["detail"])
        self.send(9)
        self.stop(10)
        self.send(11, 409)
        self.assertFalse(self.app.state.arena.busy)
        second = self.start("2027")
        self.assertNotEqual(first, second)
        self.control("stop", 100, 409, match_id=first)
        self.control("ready", 1)
        self.wait_tick(2)
        check_controllers()
        self.assertEqual(self.room.frame["adaptive_armor"]["pilot"], "blue")
        self.send(2)
        self.stop(3)

    def test_ordered_input_stream_shares_ownership_and_pause_barriers(self):
        from starlette.websockets import WebSocketDisconnect

        with self.assertRaises(WebSocketDisconnect) as rejected:
            with self.client.websocket_connect("/api/drive/input", headers={"Origin":"https://other.example"}):
                self.fail("unexpected cross-origin stream")
        self.assertEqual(rejected.exception.code, 1008)
        self.start()
        self.control("ready", 1)
        self.wait_tick(3)
        with self.client.websocket_connect("/api/drive/input") as stream:
            def write(sequence, **changes):
                stream.send_json({**self.auth, "sequence":sequence, "team":"blue", "slot":7,
                                  "tick":self.room.frame["tick"],
                                  "action":{"move":[0,0],"fire":False,"aim":0.,"pitch":0.}, **changes})

            write(2, tick="3")
            self.assertEqual(stream.receive_json()["status"], 422)
            for invalid in ({"player_id":"wrong"}, {"team":"red"}, {"tick":99999}):
                write(2, **invalid)
                self.assertEqual(stream.receive_json()["status"], 409)
            write(2, action={"move":[1,0],"fire":True,"aim":0.,"pitch":0.})
            write(3)
            for sequence in (2, 3):
                self.assertEqual(stream.receive_json(), {"status":200,"sequence":sequence})
            with self.room.battle.manual_lock:
                last = self.room.battle.manual[("blue", "7")][0]
                self.assertFalse(last["fire"])
                self.assertFalse(any(last["move"]))
            self.send(3, 409)
            self.control("pause", 4)
            write(5)
            self.assertEqual(stream.receive_json()["status"], 409)
            self.control("resume", 6)
            write(5)
            self.assertEqual(stream.receive_json()["status"], 409)
            self.assertFalse(self.room.battle.manual)
            write(7)
            self.assertEqual(stream.receive_json()["status"], 200)
        self.send(8)
        self.stop(9)

    def test_lost_loading_tab_releases_seat(self):
        self.start()
        with self.room.lock:
            self.room.seat.last_seen -= 60
            self.room.expire_abandoned_seat()
        self.room.thread.join(40)
        self.assertFalse(self.room.busy)
        self.assertIsNone(self.room.seat)
        self.assertIsNone(self.room.error)
