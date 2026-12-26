"""Single-player controllers, including the installed workers and measured field."""
import json
import math
from pathlib import Path
import runpy
import sys
import unittest
from unittest.mock import patch

from rmuc_arena import sdk
from rmuc_arena.driving import DriveStart, deployment, roster_rules
from rmuc_arena.engine import Match
from rmuc_arena.ground_policy import act
from rmuc_arena.models import lineup_deployments
from rmuc_arena.robot_presets import preset_key
from rmuc_arena.runner import Battle
from rmuc_arena.sdk import point_in_polygon, zone_center
from rmuc_arena.submissions import load_submission
from rmuc_arena.terrain_routes import drive, field, local, xy


RULES = roster_rules()["2027"]


class GroundPolicyTests(unittest.TestCase):
    def setUp(self):
        lineup = lineup_deployments(RULES["default_lineup"], "2027")
        game = Match(map_name=RULES["map"], lineups=dict(red=lineup, blue=lineup), player_terrain=True)
        self.addCleanup(game.close)
        self.obs = game.observation("red", [3, 4, 7])
        self.robots = {r["slot"]: r for r in self.obs["robots"]}
        self.obs.update(time=30., tick=600, enemies=[], enemy_drones=[])
        for r in self.robots.values():
            r.update(ammo=140)

    def test_links_follow_hardware_and_allow_return_without_bumps(self):
        arena = self.obs["arena"]
        for side in ("red", "blue"):
            for slot, kind in ((3, "tunnel"), (4, "steps"), (7, "steps")):
                r = self.robots[slot]
                start = local(arena, side, *xy(r))
                goal = zone_center(arena, side+"_central")
                graph = field(arena, dict(r, team=side))
                for origin, target, expected in (
                        (start, goal, kind),
                        (goal, start, "tunnel" if slot == 3 else "drop")):
                    route = graph.plan(origin, target)
                    self.assertEqual([op for _, op in route if op != "drive"], [expected])
                    for p, op in route:
                        if op == "drive":
                            self.assertEqual(graph.cost(origin, p), math.dist(origin, p))
                        origin = p

    def test_short_runup_and_fold_interlock(self):
        arena = self.obs["arena"]
        r = dict(self.robots[4], x=8.85, y=7.65, heading=0., grounded=True, vx=0., vy=0.)
        action = drive(r, (10.8, 7.5), arena, {}, 2.)
        self.assertTrue(action["climb"])
        self.assertNotIn("jump", action)
        r = dict(self.robots[3], x=9.32, y=11.4, heading=math.pi/2, grounded=True, vx=0., vy=0.)
        nav = {}
        for progress in (0., .5, .98, 1.):
            r["transform_progress"] = progress
            action = drive(r, (12., 10.), arena, nav, 2.+progress)
            self.assertTrue(action["transform"])
            self.assertNotIn("climb", action)
            self.assertEqual(action["move"][1] > 0, progress == 1.)
        # A new assignment mid-tunnel must not unfold the mast.
        r.update(y=12.7)
        self.assertTrue(drive(r, (3.2, 6.15), arena, nav, 4.)["transform"])

    def heavy_controller(self):
        preset = preset_key(2711, "balanced", "2027")
        _, entries = load_submission(Path(__file__).resolve().parents[1] / "examples" / preset)
        with patch.dict(sys.modules, {"sdk": sdk}):
            heavy = runpy.run_path(str(entries["2711"]))["act"]
        self.obs["controlled_ids"] = ["1"]
        return heavy

    def test_escort_counts_either_hand_even_after_the_last_bay_is_empty(self):
        from rmuc_arena.ground_policy import _mission
        obs = self.obs
        lead, guard = sorted((m for m in obs["robots"] if m["role"] == "infantry"),
                             key=lambda m: (not m["transform_allowed"], m["slot"]))
        home = obs["positions"]["red_outpost"]
        home["controller"] = None
        obs["zones"][home["zones"][0]]["occupants"] = [lead["id"]]
        guard["x"], guard["y"] = lead["x"], lead["y"]
        heavy = self.robots[1]
        heavy.update(carried_units=0, unit_pickup=None)
        for hands in ([None, 4056286], [4056286, None], [None, None]):
            heavy["dual_cargo"] = {"bays": [None, None], "hands": hands}
            self.assertEqual(_mission(obs, guard, [], False)[0], "escort" if any(hands) else "flank")

    def test_loaded_heavy_climbs_without_spinning_and_returns_to_workbench(self):
        arena = self.obs["arena"]
        heavy = self.heavy_controller()
        r = self.robots[1]
        r.update(carried_units=2, launcher="locked", last_damage_time=self.obs["time"],
                 x=8.85, y=7.08, vx=1.6, vy=0., heading=0., grounded=True)
        # Exercise both drive types even when running with an older player engine.
        r.update(step_climb_m=0.)
        self.assertFalse(field(arena, r).links)
        r.update(step_climb_m=.2)
        for team in ("red", "blue"):
            graph = field(arena, dict(r, team=team))
            rack = sdk.resource_pickup_point(dict(r, team=team), arena)
            core = zone_center(arena, team+"_assembly")
            route = graph.plan(rack, core)
            self.assertEqual([op for _, op in route if op != "drive"], ["steps"])
            self.assertIn("drop", [op for _, op in graph.plan(core, rack)])
        commands, state = heavy(self.obs, None)
        move = commands["1"]
        self.assertTrue(move["climb"])
        self.assertGreater(move["move"][0], 0.)
        self.assertEqual(move["heading"], 0.)
        self.assertFalse(any(move.get(k) for k in ("jump", "yaw_rate", "assembly", "transform")))
        r.update(launcher="unlocked", carried_units=0, last_damage_time=0.)
        r["x"], r["y"] = sdk.workbench_point(r, arena)
        commands, _ = heavy(self.obs, state)
        self.assertTrue(commands["1"]["install_launcher"])
        self.assertTrue(commands["1"]["brake"])

    def test_stalled_grip_and_contested_fourth_level(self):
        heavy = self.heavy_controller()
        arena = self.obs["arena"]
        r = self.robots[1]
        # An unchanged grip must trigger a fresh approach, even though
        # levels 1-3 have no automatic assembly timeout.
        r.update(launcher="locked", carried_units=1)
        r["x"], r["y"] = zone_center(arena, "red_assembly")
        core = self.obs["assemblies"]["red"]
        core.update(stage="inserting", difficulty=1, operation="inserting", operation_progress=.5)
        commands, state = heavy(self.obs, None)
        self.assertTrue(commands["1"]["assembly_insert"])
        self.obs["time"] += 5.1
        commands, state = heavy(self.obs, json.loads(json.dumps(state)))
        self.assertGreater(math.hypot(*commands["1"]["move"]), 0)
        self.assertFalse(commands["1"].get("assembly_extract"))

        self.obs["time"] = 200.
        self.obs["teams"]["red"]["completed_difficulties"] = [1, 2, 3]
        r.update(launcher="fitted", carried_units=2, step_climb_m=.2, arm_count=2)
        core.update(stage="complete", difficulty=3)
        other = self.obs["assemblies"]["blue"]
        other.update(stage="moving", difficulty=4)
        commands, state = heavy(self.obs, None)
        self.assertIn("battery", state)
        self.assertFalse(commands["1"].get("assembly"))
        other.update(stage="failed")
        core.update(stage="inserting", difficulty=4, blocked_reason="arm_out_of_reach")
        r.update(carried_units=0)
        state = None
        for now in (201., 206.1, 211.2, 216.3):
            self.obs["time"] = now
            commands, state = heavy(self.obs, state)
        self.assertTrue(state["heavy"]["leave_core"])
        self.assertIn("battery", state)
        self.assertFalse(commands["1"].get("assembly_insert"))

    def test_single_arm_uses_three_units_then_fights_even_if_the_core_is_free(self):
        heavy = self.heavy_controller()
        obs, r = self.obs, self.robots[1]
        self.assertEqual(r["arm_count"], 1)
        obs.update(time=200., tick=4000)
        team = obs["teams"]["red"]
        team.update(completed_difficulties=[1, 2], energy_units_left=3)
        r.update(launcher="locked", carried_units=1, step_climb_m=.2)
        r["x"], r["y"] = sdk.resource_pickup_point(r, obs["arena"])
        commands, _ = heavy(obs, None)
        self.assertFalse(commands["1"].get("pick_unit"))
        self.assertGreater(math.hypot(*commands["1"]["move"]), 0.)
        team["completed_difficulties"].append(3)
        for launcher, carried, point in (("fitted", 0, sdk.workbench_point(r, obs["arena"])),
                                         ("installed", 2, zone_center(obs["arena"], "red_assembly"))):
            r.update(launcher=launcher, carried_units=carried, x=point[0], y=point[1])
            commands, state = heavy(obs, None)
            self.assertIn("battery", state)
            self.assertFalse(commands["1"].get("pick_unit"))
            self.assertNotIn("assembly", commands["1"])
        # Resuming a match started by an old controller cannot restart a dual-core job.
        obs["assemblies"]["red"].update(stage="inserting", difficulty=4)
        commands, state = heavy(obs, None)
        self.assertIn("battery", state)
        self.assertFalse(commands["1"].get("assembly_insert"))

    def test_heavy_tracks_meet_both_risers_square_on(self):
        # H_01_test CAD, distances in metres from the chassis centre.
        nose, half_track, axle = .341658, .18625, .180275
        arena = self.obs["arena"]
        ledges = [next(t["x"] for t in arena["terrain"] if t["id"] == name)
                  for name in ("central_red_band", "central_red_rim")]
        for team in ("red", "blue"):
            r = dict(self.robots[1], team=team, step_climb_m=.2, grounded=True, vx=0., vy=0.,
                     heading=0. if team == "red" else math.pi)
            goal = zone_center(arena, team+"_assembly")
            path = field(arena, r).plan(sdk.resource_pickup_point(r, arena), goal)
            i = next(i for i, (_, op) in enumerate(path) if op == "steps")
            start, lane = local(arena, team, *path[i-1][0])
            finish, exit_lane = local(arena, team, *path[i][0])
            self.assertAlmostEqual(lane, exit_lane)
            nav = {}
            for edge in ledges:
                self.assertLess(start, edge-nose)
                for y in (lane-half_track, lane+half_track):
                    def height(x):
                        return sdk.terrain_height(arena, *local(arena, team, x, y))
                    rise = height(edge+.001)-height(edge-.001)
                    self.assertGreater(rise, .13)
                    self.assertLessEqual(rise, r["step_climb_m"])
                for x in (edge-nose, edge-axle, edge+axle):
                    r["x"], r["y"] = local(arena, team, x, lane)
                    step = drive(r, goal, arena, nav, x)
                    self.assertTrue(step["climb"])
                    self.assertAlmostEqual(step["move"][1], 0.)
                    self.assertGreater(step["move"][0]*math.cos(r["heading"]), 0.)
                start = edge+axle
            self.assertLess(start, finish)

    def test_heavy_does_not_queue_for_ammo_after_the_team_limit(self):
        heavy = self.heavy_controller()
        team = self.obs["teams"]["red"]
        limit = sdk.RULES_2027["economy"]["ammo"]["42mm"]["team_purchase_cap"]
        team.update(resources=800, purchased_42=limit-3)
        r = self.robots[1]
        r.update(launcher="installed", ammo=0, last_raw_zones=["red_supply"])
        r["x"], r["y"] = sdk.workbench_point(r, self.obs["arena"])
        commands, _ = heavy(self.obs, None)
        self.assertEqual(commands["1"]["buy_ammo"], {"amount": 3, "remote": False})
        team["purchased_42"] = limit
        commands, state = heavy(self.obs, None)
        self.assertNotIn("buy_ammo", commands["1"])
        self.assertIn("battery", state)

    def test_wait_before_entering_occupied_steps_and_reroute(self):
        arena = self.obs["arena"]
        r = dict(self.robots[7], x=8.13, y=7.08, heading=0., grounded=True, vx=0., vy=0.)
        carrier = dict(self.robots[1], x=9., y=7.08, vx=-.6, vy=0.)
        nav = {}
        first = drive(r, (10.8, 7.5), arena, nav, 30., [r, carrier])
        self.assertEqual(first["move"], (0., 0.))
        self.assertNotIn("climb", first)
        nav = json.loads(json.dumps(nav, allow_nan=False))
        drive(r, (10.8, 7.5), arena, nav, 30.1, [r, carrier])
        self.assertIn("road", [op for _, op in nav["path"]])

    def test_hold_rotate_relieve_recover_and_finish_fortress_timer(self):
        obs = self.obs
        _, state = act(obs, None)
        state = json.loads(json.dumps(state, allow_nan=False))
        self.assertEqual([state[k]["job"] for k in ("3", "4", "7")], ["capture", "flank", "screen"])
        sentry = self.robots[7]
        x, y = state["7"]["goal"]
        sentry.update(x=x, y=y)
        _, state = act(obs, state)
        obs["time"] += 6
        _, state = act(obs, state)
        self.assertGreater(math.dist((x, y), state["7"]["goal"]), 1)
        obs["positions"]["red_outpost"].update(controller="blue", control="temporary", active=["blue"])
        _, state = act(obs, state)
        self.assertEqual(state["7"]["job"], "recover_post")
        self.assertEqual(state["4"]["job"], "recover_post")
        obs["positions"]["red_outpost"].update(controller="red", control="full", active=["red"])
        obs["positions"]["blue_outpost"].update(controller="red", control="temporary", active=["red"])
        obs["time"] = 185.
        _, state = act(obs, state)
        self.assertEqual(state["4"]["job"], "open")
        self.assertEqual(state["3"]["job"], "hold")
        obs["positions"]["blue_outpost"].update(controller="blue", control="full", active=[])
        self.robots[4].update(fortress_hold=8., fortress_last_contact=185.)
        obs["time"] += 1
        _, state = act(obs, state)
        self.assertEqual(state["4"]["job"], "open")
        self.assertEqual(tuple(state["4"]["goal"]), zone_center(obs["arena"], "blue_fortress"))
        obs["bases"]["blue"]["armor_open"] = True
        self.robots[4].update(hp=20.)
        _, state = act(obs, state)
        self.assertEqual(state["4"]["job"], "recover")
        self.robots[4].update(hp=110.)
        _, state = act(obs, state)
        self.assertEqual(state["4"]["job"], "recover")
        self.robots[4].update(hp=200., weak=True, weak_until=188.)
        _, state = act(obs, state)
        self.assertNotEqual(state["4"]["job"], "recover")

    def test_blocked_approach_is_not_retried_immediately(self):
        r = self.robots[7]
        graph = field(self.obs["arena"], r)
        route = graph.plan(xy(r), (10.8, 7.5))
        blocked = next(p for p, op in route if op == "steps")
        alternate = graph.plan(xy(r), (10.8, 7.5), blocked)
        self.assertIn("road", [op for _, op in alternate])
        self.assertNotIn(blocked, [p for p, _ in alternate])


class PlayerOpeningTests(unittest.TestCase):
    def test_both_teams_cross_obstacles_during_actual_five_on_five(self):
        _, driver = deployment(DriveStart(season="2027", team="red", slot=6, lineup=RULES["default_lineup"]))
        examples = Path(__file__).resolve().parents[1] / "examples"
        decks = {team: [examples / preset_key(n, "balanced", "2027") for n in lineup.values()]
                 for team, lineup in driver["lineups"].items()}
        with Battle(None, None, map_name=RULES["map"], decks=decks,
                    driver=driver, sandbox="trusted-local", record=False) as battle:
            battle.enable_player_armor("red")
            bumps = [t["polygon"] for t in battle.match.arena["terrain"] if t["kind"] == "bumps"]
            events = []
            while battle.match.time < 15:
                frame = battle.step()
                events.extend(frame["events"])
                for r in frame["robots"]:
                    if r["slot"] in (3, 4, 7):
                        self.assertFalse(any(point_in_polygon(*xy(r), poly) for poly in bumps), r["id"])
            self.assertEqual(battle.diagnostics, [])
            self.assertFalse([e for e in events if e["type"] == "invalid_action"])
            for side in decks:
                def recorded(slot, event):
                    return [e for e in events if e.get("robot") == f"{side}-{slot}" and e["type"] == event]
                self.assertIn("tunnel_through", [e["kind"] for e in recorded(3, "terrain_buff")])
                self.assertTrue(recorded(4, "jump"))
                self.assertGreaterEqual(len(recorded(7, "step_climb")), 2)
                for slot in (4, 7):
                    self.assertIn("highland", [e["kind"] for e in recorded(slot, "terrain_buff")])
