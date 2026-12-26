"""Single-player traffic on the actual rosters, starts and terrain of the playable season."""
import json
import math
import unittest

from rmuc_arena.driving import roster_rules
from rmuc_arena.engine import Match, POLICY_INTERVAL
from rmuc_arena.models import lineup_deployments
from rmuc_arena.player_navigation import PlayerNavigation, _blocked, _visible


class TrafficTests(unittest.TestCase):
    def setup_match(self, season):
        rules = roster_rules()[season]
        lineups = {team: lineup_deployments(rules["default_lineup"], season) for team in ("red", "blue")}
        match = Match(map_name=rules["map"], lineups=lineups)
        self.addCleanup(match.close)
        return match, PlayerNavigation(match.snapshot())

    def test_parallel_driver_views_keep_per_seat_bytes_and_request_order(self):
        for season in roster_rules():
            match, _ = self.setup_match(season)
            views = [(r["team"], [r["slot"]]) for r in reversed(match.robots)]
            views += [("blue", None), views[0]]
            for static in (False, True):
                expected = match.observations(views, static=static)
                self.assertEqual(match.observations(views, static=static, parallel=True), expected)
                match.step({})
            # A failed chunk must not leave raw lines in the next response.
            with self.assertRaisesRegex(ValueError, "invalid team"):
                match.observations([*views, ("invalid", None)], parallel=True)
            self.assertEqual(match.observations(views[:1], parallel=True), match.observations(views[:1]))

    def test_crossing_stationary_and_separating_traffic(self):
        for season in roster_rules():
            match, nav = self.setup_match(season)
            data = {r["id"]: r for r in match.robots}
            bot = dict(data["red-3"], x=4., y=7., z=0.)
            driver = dict(data["red-4"], x=5., y=7., z=0.)
            drive = {"move": [0., 0.], "fire": True}
            ai = {"move": [1., 0.], "fire": True, "aim": 1.}
            cmds = {"red": {"3": ai, "4": drive}, "blue": {}}
            manual = {"red": {"4": drive}}

            def steer():
                out = nav.route(cmds, [bot, driver], manual, 0)
                self.assertIs(out["red"]["4"], drive)
                self.assertEqual(ai["move"], [1., 0.])  # no edits to held commands
                self.assertTrue(out["red"]["3"]["fire"])
                self.assertEqual(out["red"]["3"]["aim"], 1.)
                return out["red"]["3"]["move"]

            self.assertNotEqual(steer()[1], 0.)
            bot["vx"] = bot["speed_reference_mps"]
            self.assertEqual(steer(), [0., 0.])  # inside stopping distance
            bot["vx"] = 0.
            driver.update(y=6., vy=bot["speed_reference_mps"])
            self.assertNotEqual(steer(), ai["move"])
            driver.update(y=7., vy=0., vx=bot["speed_reference_mps"])
            self.assertEqual(steer(), ai["move"])
            driver.update(vx=0., z=1.)
            self.assertEqual(steer(), ai["move"])

    def test_per_seat_vision_expires_and_never_reads_hidden_motion(self):
        match, nav = self.setup_match("2027")
        ids, lines = match.observations([("red", [3])], static=False)
        self.assertEqual(_visible(lines[0]), json.loads(lines[0])["vision"])
        data = {r["id"]: r for r in match.robots}
        bot = dict(data["red-3"], x=4., y=7., z=0.)
        foe = dict(data["blue-4"], x=5., y=7., z=0.)
        line = json.dumps({"vision": {"3": {"enemies": [foe["id"]]}}}, separators=(",", ":")).encode()
        cmds = {"red": {"3": {"move": [1., 0.]}}, "blue": {}}

        def steer(tick):
            return nav.route(cmds, [bot, foe], {}, tick)["red"]["3"]["move"]

        self.assertEqual(steer(0), [1., 0.])
        nav.observe("red", ids[0], line, 0, [bot, foe])
        self.assertNotEqual(steer(0)[1], 0.)
        foe = dict(foe, x=20.)
        self.assertNotEqual(steer(1)[1], 0.)
        self.assertEqual(steer(POLICY_INTERVAL), [1., 0.])

    def test_backing_out_of_contact_is_not_braked_by_residual_motion(self):
        match, nav = self.setup_match("2027")
        data = {r["id"]: r for r in match.robots}
        bot = dict(data["red-4"], x=3.9, y=9.1, vx=.001, vy=-.001, z=0.)
        mate = dict(data["red-7"], x=4.1, y=8.6, vx=0., vy=0., z=0.)
        escape = [-.2, .4]
        commands = {"red": {"4": {"move": escape}}, "blue": {}}
        routed = nav.route(commands, [bot, mate], {}, 0)
        self.assertEqual(routed["red"]["4"]["move"], escape)

    def test_rotated_wall_and_escape_from_margin(self):
        box = (0., 0., 1., .1, 0., 1.)
        self.assertTrue(_blocked(-1., .8, 2., 0., .3, box))
        self.assertFalse(_blocked(-1., 1.5, 2., 0., .3, box))
        self.assertFalse(_blocked(-.3, 0., -1., 0., .3, box))
        self.assertTrue(_blocked(-.3, 0., 1., 0., .3, box))

    def test_drive_past_parked_player_on_actual_map(self):
        for season in roster_rules():
            match, nav = self.setup_match(season)
            data = {r["id"]: r for r in match.robots}
            bot, player = data["red-3"], data["red-4"]
            start = bot["x"], bot["y"]
            parked = player["x"], player["y"]
            distance = math.dist(start, parked)
            goal = [p+(p-s)/distance for p, s in zip(parked, start)]
            minimum = distance
            for _ in range(100):
                delta = goal[0]-bot["x"], goal[1]-bot["y"]
                move = [d/max(1., math.hypot(*delta)) for d in delta]
                cmds = {"red": {"3": {"move": move}, "4": {"move": [0., 0.]}}, "blue": {}}
                manual = {"red": {"4": cmds["red"]["4"]}}
                match.step(nav.route(cmds, match.robots, manual, match.tick))
                data = {r["id"]: r for r in match.robots}
                bot, player = data["red-3"], data["red-4"]
                minimum = min(minimum, math.dist((bot["x"], bot["y"]), (player["x"], player["y"])))
            self.assertGreater(minimum, bot["radius"] + player["radius"])
            self.assertLess(math.dist(parked, (player["x"], player["y"])), .02)
            self.assertGreater(bot["y"], parked[1])
