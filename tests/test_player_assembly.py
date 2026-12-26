"""Run the shipped 2711 controller against both measured assembly plinths."""
from pathlib import Path
import runpy
import sys
import unittest
from unittest.mock import patch

from rmuc_arena import sdk
from rmuc_arena.driving import PLAYER_HEAVY, roster_rules
from rmuc_arena.engine import Match, POLICY_INTERVAL
from rmuc_arena.player_navigation import PlayerNavigation
from rmuc_arena.robot_presets import preset_key
from rmuc_arena.submissions import load_submission


class PlayerAssemblyTests(unittest.TestCase):
    def test_both_heavies_deliver_units_and_earn_income(self):
        preset = preset_key(PLAYER_HEAVY, "balanced", "2027")
        _, entries = load_submission(Path(__file__).resolve().parents[1] / "examples" / preset)
        with patch.dict(sys.modules, {"sdk": sdk}):
            act = runpy.run_path(str(entries[str(PLAYER_HEAVY)]))["act"]

        teams = ("red", "blue")
        lineups = {team: [{"slot": 1, "model": PLAYER_HEAVY}] for team in teams}
        state = dict.fromkeys(teams)
        rewards = {team: [] for team in teams}
        loaded_climbs = {team: [] for team in teams}
        armed = set()
        payments = {team: set() for team in teams}
        with Match(map_name=roster_rules()["2027"]["map"], lineups=lineups, player_terrain=True) as match:
            nav = PlayerNavigation(match.snapshot())
            while match.time < 190:
                if match.tick % POLICY_INTERVAL == 0:
                    commands = {}
                    for team in teams:
                        obs = match.observation(team, [1])
                        commands[team], state[team] = act(obs, state[team])
                routed = nav.route(commands, match.robots, {}, match.tick, match.teams)
                if not match.tick:
                    routed.update(player_drive=True, player_armor="red", player_field=True,
                                  player_pickup_lift=True, step_base_armor=True)
                before = match.teams
                frame = match.step(routed)
                for carrier in frame["robots"]:
                    if carrier["launcher"] in ("fitted", "installed"):
                        armed.add(carrier["team"])
                        if carrier["arm_count"] == 1:
                            self.assertEqual(carrier["carried_units"], 0)
                for team in teams:
                    old, new = before[team], match.teams[team]
                    if old["tech_income"] and new["next_tech_income"] > old["next_tech_income"]:
                        self.assertGreaterEqual(new["resources"] - old["resources"], old["tech_income"])
                        payments[team].add(old["tech_income"])
                for event in frame["events"]:
                    if event["type"] == "step_climb":
                        carrier = next(r for r in frame["robots"] if r["id"] == event["robot"])
                        if carrier["carried_units"]:
                            loaded_climbs[carrier["team"]].append(event["rise"])
                    if event["type"] == "assembly_success":
                        rewards[event["team"]].append((event["difficulty"], event["income_per_10s"]))
                    if event["type"] == "assembly_start":
                        self.assertLessEqual(event["difficulty"], 3)
            self.assertEqual(armed, set(teams))
            for team in teams:
                with self.subTest(team=team):
                    self.assertEqual(rewards[team], [(1, 40), (2, 60), (3, 80)], frame["assemblies"][team])
                    self.assertEqual(match.teams[team]["completed_difficulties"], [1, 2, 3])
                    self.assertEqual(match.teams[team]["tech_income"], 80)
                    self.assertTrue({40, 60} <= payments[team])
                    carrier = next(r for r in frame["robots"] if r["team"] == team)
                    if carrier.get("step_climb_m", 0) >= .2:
                        # Two trips from the rack to the plinth, two risers each.
                        self.assertGreaterEqual(len(loaded_climbs[team]), 4)
