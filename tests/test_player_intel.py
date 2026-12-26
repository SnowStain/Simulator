"""Exercise the player boundary using native RMUC 2027 frames, without a renderer."""
from copy import deepcopy
import json
from pathlib import Path
import tempfile
import unittest

from rmuc_arena.driving import LocalSeat
from rmuc_arena.engine import _config
from rmuc_arena.lan import Lobby
from rmuc_arena.player_intel import RadarRelay
from rmuc_arena.runner import Battle
from rmuc_arena.submissions import save_submission


class RelayTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        with tempfile.TemporaryDirectory() as root:
            source = Path(root) / "idle.py"
            source.write_text("def act(obs, state):\n    return {}, state\n", encoding="utf8")
            idle = Path(root) / "idle"
            save_submission(idle, "team", {"team": source}, season="2027")
            with Battle(idle, idle, duration=2, sandbox="trusted-local") as battle:
                battle.enable_player_armor("red")
                battle.step()
                cls.native = battle.step()

    def setUp(self):
        self.frame = deepcopy(self.native)
        self.relay = RadarRelay(_config["rulebook_2027"])
        self.relay.publish(self.frame)

    def view(self, team, slot=4):
        data = dict(frame=self.frame, events=self.frame["events"], revision=self.frame["tick"],
                    match_id="test", metadata=None, busy=True)
        self.relay.project(data, LocalSeat(team, slot) if team else None)
        return data

    def test_each_station_and_each_slot(self):
        for team, other in (("red", "blue"), ("blue", "red")):
            for slot in (1, 3, 4, 6, 7):
                view = self.view(team, slot)["frame"]
                self.assertEqual(set(view["radar"]), {team})
                self.assertEqual(set(view["adaptive_armor"]["teams"]), {team})
                station = view["radar"][team]
                self.assertNotIn("token", station)
                self.assertTrue(all("p" not in row for row in station["tracks"].values()))
                reports = station["wave"]["robots"]
                self.assertEqual(set(reports), {f"{other}-{i}" for i in (1, 3, 4, 7)})
                for row in reports.values():
                    self.assertTrue({"hp", "point", "ammo", "regen", "defense", "cooling"} <= set(row))
                    self.assertTrue({"max_hp", "heat", "level", "drones", "damage"}.isdisjoint(row))
                self.assertFalse(reports[other + "-7"]["enhanced"])
        self.assertEqual(self.view(None)["frame"]["radar"], {})
        self.assertEqual(self.frame, self.native)

    def test_sampling_jam_loss_and_return(self):
        own = self.frame["radar"]["red"]
        before = self.relay.stations["red"]["wave"]
        own["wave"]["robots"]["blue-3"]["hp"] = 43
        self.frame["tick"] += 1
        self.relay.publish(self.frame)
        self.assertIs(self.relay.stations["red"]["wave"], before)
        own["blocked"] = True
        self.frame["tick"] += 1
        self.relay.publish(self.frame)
        self.assertEqual(self.relay.stations["red"]["wave"]["robots"]["blue-3"]["hp"], 43)
        own["online"] = False
        self.relay.publish(self.frame)
        self.assertIsNone(self.relay.stations["red"]["wave"])
        self.assertEqual(self.relay.stations["red"]["tracks"], {})
        own["online"] = True
        self.frame["tick"] += 1
        self.relay.publish(self.frame)
        self.assertIsNone(self.relay.stations["red"]["wave"])
        self.frame["tick"] += 1
        self.relay.publish(self.frame)
        self.assertIsNotNone(self.relay.stations["red"]["wave"])
        own["sent_off"] = True
        self.relay.publish(self.frame)
        self.assertIsNone(self.relay.stations["red"]["wave"])

    def test_destroyed_chassis_has_no_live_marker(self):
        robot = next(r for r in self.frame["robots"] if r["id"] == "blue-4")
        robot["alive"] = False
        red = self.frame["radar"]["red"]
        red["wave"]["robots"]["blue-4"]["hp"] = 0
        red["tracks"]["blue-4"].update(marked=True, point=[24., 8.])
        self.relay.publish(self.frame)
        view = self.view("red")["frame"]["radar"]["red"]
        self.assertNotIn("blue-4", view["tracks"])
        self.assertNotIn("point", view["wave"]["robots"]["blue-4"])
        self.assertEqual(view["wave"]["robots"]["blue-4"]["state"], "down")

    def test_effects_cards_and_impact_visibility(self):
        wave = self.frame["radar"]["red"]["wave"]
        wave["zones"] = ["red_resource", "red_high_point", "red_base", "blue_outpost",
                         "blue_fortress", "blue_central", "blue_road_0", "blue_road_1", "blue_workbench"]
        self.frame["positions"]["blue_outpost"]["controller"] = "red"
        self.frame["zones"]["blue_fortress"]["occupants"] = ["blue-1"]
        self.frame["teams"]["blue"]["fortress_ammo"] = 31
        next(r for r in self.frame["robots"] if r["id"] == "blue-3")["zone_contacts"]["blue_supply"] = self.frame["time"]
        self.frame["adaptive_armor"]["teams"]["blue"].update(center_mm=[64, 61], fraction=.4)
        wave["hit"] = dict(tick=1, armor=dict(owner="blue", region="reinforced", point_mm=[63, 65]))
        self.frame["events"] = [dict(type="radar_wave", team="blue"), dict(type="radar_double", team="red"),
                                dict(type="hit", **wave["hit"])]
        self.relay.publish(self.frame)
        red = self.view("red")
        packet = red["frame"]["radar"]["red"]["wave"]
        self.assertEqual(set(packet["zones"]), {"blue_fortress", "blue_road"})
        self.assertNotIn("blue_outpost", packet["control"])
        self.assertEqual(packet["robots"]["blue-1"]["ammo"], wave["robots"]["blue-1"]["ammo"] + 3)
        self.assertEqual(packet["robots"]["blue-3"]["regen"], 10)
        self.assertEqual(packet["armor"]["center_mm"], [64, 61])
        self.assertEqual(set(packet["hit"]), {"tick", "point_mm", "region"})
        self.assertEqual([e["type"] for e in red["events"]], ["radar_double", "hit"])
        self.assertNotIn("armor", red["events"][-1])
        self.assertIn("armor", self.frame["events"][-1])

    def test_same_revision_lan_baseline_and_revocation(self):
        lobby = Lobby(None)
        def read(team, slot=4, since=-1, baseline=None):
            return json.loads(lobby.encode_live(self.view(team, slot), since, baseline))["state"]
        for team in ("red", "blue"):
            self.assertEqual(set(read(team)["frame"]["radar"]), {team})
        for r in self.frame["robots"]:
            if r["id"] == "red-3":
                r["red_card"] = True
        self.assertFalse(read("red", 3)["frame"]["radar"])
        self.frame["tick"] = 4
        self.relay.publish(self.frame)
        for team in ("red", "blue"):
            delta = read(team, since=2, baseline=2)
            self.assertEqual(delta["base_revision"], 2)
            self.assertEqual(set(delta["frame"]["radar"]), {team})
        for r in self.frame["robots"]:
            if r["id"] == "red-4":
                r["red_card"] = True
        inactive = read("red", since=2, baseline=2)
        self.assertNotIn("base_revision", inactive)
        self.assertEqual(inactive["frame"]["radar"], {})
        self.assertEqual(inactive["frame"]["adaptive_armor"]["teams"], {})
