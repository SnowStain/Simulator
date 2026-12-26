"""Local training edits pass through the existing queue, engine and v4 replay."""
from pathlib import Path
import tempfile
import unittest

from rmuc_arena.engine import Match
from rmuc_arena.referee import validate_referee
from rmuc_arena.replays import verify_replay
from rmuc_arena.runner import Battle
from rmuc_arena.submissions import save_submission


def robot_state(robot="red-3", **values):
    return dict(kind="robot_state", robot=robot, values=values)


def robot(frame, identifier):
    return next(r for r in frame["robots"] if r["id"] == identifier)


class RefereeInputTests(unittest.TestCase):
    def test_exact_schema_and_ownership(self):
        for command in [
            None, [], {}, {"kind": []}, {"kind": "Yellow", "robot": "red-3"},
            {"kind": "red", "robot": "Red-3"}, {"kind": "yellow_both", "robot": None},
            {"kind": "red", "robot": "red-3", "reason": "界" * 129},
            {"kind": "red", "robot": "red-3", "reason": "\ud800"},
            {"kind": "coins", "team": "red", "delta": 0},
            {"kind": "coins", "team": "red", "delta": -65536},
            {"kind": "coins", "team": "red", "set": 5, "delta": -2},
            {"kind": "coins", "team": "red", "set": True},
            {"kind": "coins", "team": "red", "set": 2.0},
            {"kind": "coins", "team": "red", "set": "2"},
            {"kind": "coins", "team": "blue", "set": 65536},
            {"kind": "coins", "team": "red", "set": 5, "robot": "red-3"},
            {"kind": "coins", "team": "RED", "set": 0},
            {"kind": "team_state", "team": "red", "values": {"level_cap": 11}},
            {"kind": "team_state", "team": "red", "values": {"energy_units_left": 7}},
            {"kind": "team_state", "team": "red", "values": {"fortress_ammo": 501}},
            {"kind": "locator_online", "robot": "blue-6"},
            {"kind": "robot_state", "robot": "red-3", "values": None},
            robot_state(), robot_state("red-6", hp=1), robot_state("red-1", level=5),
            robot_state("red-7", experience=1), robot_state("red-2", hp=1),
            robot_state(level=3, experience=1100), robot_state(HP=20), robot_state(max_hp=0),
            robot_state(hp=0, buffer_energy_j=10), robot_state(hp=2, max_hp=1),
            robot_state(weak=1), robot_state(ammo=-1), robot_state(heat=float("nan")),
            robot_state(heat=float("inf")), robot_state(max_heat=65536),
            robot_state(buffer_energy_j=61), robot_state(invulnerable_s=421),
            robot_state(red_card=False), robot_state(powered=True), robot_state(alive=True),
        ]:
            with self.subTest(command=command), self.assertRaises(ValueError):
                validate_referee(command)
        with self.assertRaises(ValueError):
            validate_referee(robot_state(hp=1), ["blue-3"])

    def test_exact_boundaries_and_private_copy(self):
        for command in [
            dict(kind="red", robot="red-3", reason="界" * 128),
            dict(kind="yellow_both"), dict(kind="forfeit", team="blue"),
            dict(kind="coins", team="red", set=0), dict(kind="coins", team="red", delta=-65535),
            dict(kind="team_state", team="red", values=dict(level_cap=10, energy_units_left=6)),
            robot_state(hp=65535, max_hp=65535, weak=False, experience=5000, ammo=65535,
                        buffer_energy_j=60, heat=0, cooling_rate=0, max_heat=65535,
                        power_cutoff_s=0, invulnerable_s=420, fpv_blocked_s=1),
        ]:
            self.assertEqual(validate_referee(command), {"reason": "referee_decision", **command})
        command = robot_state(hp=22)
        copy = validate_referee(command)
        command["values"]["hp"] = 18
        self.assertEqual(copy["values"], {"hp": 22})


class RefereeSimulationTests(unittest.TestCase):
    def test_both_views_see_health_but_only_own_economy_and_no_private_audit(self):
        with Match(map_name="rmuc2027") as match:
            frame = match.step({"referee": [
                dict(kind="coins", team="red", set=640),
                dict(kind="coins", team="blue", set=25),
                robot_state(hp=99, max_hp=244),
            ]})
            for team, balance in (("red", 640), ("blue", 25)):
                report = match.observation(team, [3])["referee"]
                self.assertEqual(report["economy"]["resources"], balance)
                self.assertEqual(robot(report, "red-3")["hp"], 99)
                self.assertEqual(robot(report, "red-3")["max_hp"], 244)
                self.assertNotIn("referee_adjustment", [e["type"] for e in report["events"]])
            self.assertEqual(len([e for e in frame["events"] if e["type"] == "referee_adjustment"]), 3)
            self.assertEqual(frame["events"][2]["after"], {"hp": 99, "max_hp": 244})
            frame = match.step({"red": {"3": {"referee": [robot_state(hp=1)]}}})
            self.assertEqual(robot(frame, "red-3")["hp"], 99)
            self.assertNotIn("referee_adjustment", [e["type"] for e in frame["events"]])

    def test_real_battle_queue_and_replay(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            source = root / "idle.py"
            source.write_text("def act(obs, state):\n    return {}, state\n", encoding="utf-8")
            idle = root / "idle"
            save_submission(idle, "team", {"team": source}, season="2027")
            with Battle(idle, idle, duration=1, sandbox="trusted-local") as battle:
                with self.assertRaises(ValueError):
                    battle.queue_referee(robot_state(hp=-1))
                command = robot_state(level=7, hp=175, ammo=122)
                for entry in [dict(kind="team_state", team="red", values=dict(level_cap=7)),
                              command, dict(kind="coins", team="blue", set=200),
                              dict(kind="coins", team="blue", delta=-17)]:
                    battle.queue_referee(entry)
                command["values"]["hp"] = 0
                self.assertEqual(battle.match.teams["blue"]["resources"], 0)
                self.assertEqual(battle.match.tick, 0)
                first = battle.step()
                self.assertEqual(first["teams"]["blue"]["resources"], 183)
                self.assertEqual(robot(first, "red-3")["hp"], 175)
                self.assertEqual(robot(first, "red-3")["level"], 7)
                self.assertEqual(robot(first, "red-3")["ammo"], 122)
                self.assertEqual(len(battle.actions[0]["referee"]), 4)
                self.assertEqual(battle.step()["teams"]["blue"]["resources"], 183)
                self.assertNotIn("referee", battle.actions[1])
                battle.queue_referee(dict(kind="yellow", robot="blue-3"))
                battle.queue_referee(dict(kind="coins", team="blue", delta=-184))
                rejected = battle.step()
                self.assertEqual(robot(rejected, "blue-3")["yellow_cards"], 0)
                self.assertEqual(rejected["teams"]["blue"]["resources"], 183)
                self.assertEqual([e["command_index"] for e in rejected["events"]
                                  if e["type"] == "referee_error"], [1])
                battle.queue_referee(robot_state(hp=0))
                self.assertFalse(robot(battle.step(), "red-3")["alive"])
                battle.queue_referee(robot_state(hp=86))
                self.assertEqual(robot(battle.step(), "red-3")["hp"], 86)
                for _ in range(16):
                    battle.queue_referee(dict(kind="coins", team="red", delta=1))
                with self.assertRaises(ValueError):
                    battle.queue_referee(dict(kind="coins", team="red", delta=1))
                self.assertEqual(battle.step()["teams"]["red"]["resources"], 16)
                battle.queue_referee(dict(kind="forfeit", team="blue"))
                self.assertEqual(battle.step()["winner"], "red")
                with self.assertRaises(ValueError):
                    battle.queue_referee(robot_state(hp=1))
                path = root / "referee.json"
                battle.save(path)
                result = verify_replay(path)
                self.assertEqual(result["verified_ticks"], len(battle.actions))
                self.assertEqual(result["digest"], battle.match.digest())
