"""Exercise the full player flight clock through the released simulator."""
import math
import unittest

from rmuc_arena.engine import Match
from rmuc_arena.commander import CommanderOrders


class DroneSortieTests(unittest.TestCase):
    def test_cross_deck_approach_clears_descending_neighbour_and_latches(self):
        # Approach both mirrored hangars from the side of the odd-numbered
        # pads. On the old low crossing, 4 wedged under 3 and neither latched.
        for model, count in [(2762, 2), (2763, 3), (2761, 4)]:
            lineups = {t: [{"slot": 6, "model": model}] for t in ("red", "blue")}
            with self.subTest(model=model), Match(
                duration=65, map_name="rmuc2027", player_terrain=True, lineups=lineups
            ) as match:
                orders = {t: {"6": {"drones": {
                    str(i): {"goto": [8+i, 4+.2*i, 1.9] if t == "red" else [20-i, 11-.2*i, 1.9]}
                    for i in range(1, count+1)
                }}} for t in lineups}
                crossed = set()
                for tick in range(1, 860 + (count-1)*120 + 45):
                    frame = match.step(orders)
                    radius = frame["robot_models"][str(model)]["drone"]["radius_m"]
                    for r in frame["robots"]:
                        drones = r["drones"]
                        self.assertEqual(len(drones), count)
                        for i, d in enumerate(drones):
                            age = tick - 120*i
                            self.assertEqual(d["state"], "flying" if 60 < age < 860 else "docked",
                                             (d["id"], tick))
                            if age == 860:
                                self.assertEqual(d["flight_phase"], "charge")
                            if age == 904:
                                self.assertAlmostEqual(d["lift_drop_m"], .108)
                            if d["state"] == "docked":
                                self.assertAlmostEqual(d["z"], d["dock"][2] - d["lift_drop_m"], places=5)
                            if i % 2 and d["flight_phase"] == "align":
                                other = drones[i-1]
                                if math.hypot(d["x"]-other["x"], d["y"]-other["y"]) < 2*radius:
                                    self.assertGreater(d["z"]-other["z"], .8*radius, (d["id"], tick))
                                    crossed.add((r["team"], d["index"]))
                self.assertEqual(crossed, {(t, k) for t in lineups for k in range(2, count+1, 2)})

    def test_individual_assignment_moves_only_its_lift_and_preserves_other_sorties(self):
        lineups = {"red": [{"slot": 6, "model": 2761}], "blue": [{"slot": 6, "model": 2762}]}
        with Match(duration=65, map_name="rmuc2027", player_terrain=True, lineups=lineups) as match:
            channel = CommanderOrders(match.robots)
            for index in [0, True, 1.5, 3, 5]:
                with self.assertRaises(ValueError):
                    channel.submit("blue", 6, "bad", {"drone_order": {"index": index, "mode": "scout"}}, active=True)
            def step(count=1, order=None):
                for tick in range(count):
                    msg = {}
                    if tick == 0 and order:
                        index, mode = order
                        channel.submit("red", 6, str(match.tick), {"drone_order": {"index": index, "mode": mode}}, active=True)
                        msg["commander"] = channel.for_tick()
                    frame = match.step(msg)
                    channel.settle(frame["events"])
                return next(r["drones"] for r in frame["robots"] if r["id"]=="red-6")
            drones = step(80)
            self.assertTrue(all(d["state"]=="docked" and d["lift_drop_m"]>.107 for d in drones))
            drones = step(22, (2, "scout"))
            self.assertAlmostEqual(drones[1]["lift_drop_m"], .054, places=4)
            self.assertAlmostEqual(drones[1]["z"], drones[1]["dock"][2]-.054, places=4)
            self.assertTrue(all(d["lift_drop_m"]>.107 for d in drones if d["index"]!=2))
            drones = step(10, (1, "attack"))
            self.assertEqual(drones[0]["flight_phase"], "queued")
            self.assertAlmostEqual(drones[0]["lift_drop_m"], .108)
            step(32, (1, "dock"))
            drones = step(140, (4, "intercept"))
            self.assertEqual([d["state"] for d in drones], ["docked","flying","docked","flying"])
            deadlines = [d["land_at"] for d in drones]
            drones = step(4, (2, "attack"))
            self.assertEqual(drones[1]["assignment"], "attack")
            self.assertEqual(drones[3]["assignment"], "intercept")
            self.assertEqual([d["land_at"] for d in drones], deadlines)
            drones = step(1, (2, "dock"))
            self.assertEqual(drones[1]["flight_phase"], "return")
            drones = step(353)
            self.assertEqual(drones[1]["state"], "docked")
            self.assertAlmostEqual(drones[1]["lift_drop_m"], .108)
            self.assertEqual(drones[3]["state"], "flying")

    def test_patrol_change_cannot_extend_a_sortie_or_skip_charging(self):
        with Match(duration=65, map_name="rmuc2027", player_terrain=True) as match:
            def fleet(frame):
                return next(r["drones"] for r in frame["robots"] if r["id"] == "red-6")

            initial = fleet(match.snapshot())
            schedule = {1: "dispatch", 59: "dispatch", 61: "launch", 119: "launch",
                        121: "position", 219: "position", 401: "dispatch", 461: "position",
                        561: "return", 659: "return", 660: "align", 739: "align",
                        740: "descend", 859: "descend", 860: "charge", 1159: "charge",
                        1161: "queued", 1221: "queued", 1280: "dispatch"}
            for tick in range(1, 1300):
                commands = {}
                if tick == 1:
                    commands["player_field"] = True
                if tick in (1, 401):
                    commands["commander"] = [dict(team="red", slot=6, request_id=str(tick),
                        action={"drone_mode": "scout" if tick == 1 else "intercept"})]
                drones = fleet(match.step(commands))
                if tick in schedule:
                    self.assertEqual(drones[0]["flight_phase"], schedule[tick], tick)
                self.assertLessEqual(sum(d["flight_phase"]=="launch" for d in drones), 1)
                self.assertLessEqual(sum(d["flight_phase"]=="descend" for d in drones), 1)
                self.assertLessEqual(sum(.00001 < d["lift_drop_m"] < .10799 for d in drones), 1)
                for i, (start, drone) in enumerate(zip(initial, drones, strict=True)):
                    # Measured from each individual release, even across team retasking.
                    age = tick - 120*i
                    state = "flying" if 60 < age < 860 else "docked"
                    self.assertEqual(drone["state"], state, (tick, drone["id"]))
                    if age < 1:
                        self.assertEqual(drone["flight_phase"], "queued")
                        self.assertAlmostEqual(drone["lift_drop_m"], .108)
                    if 60 < age < 860:
                        self.assertEqual(drone["land_at"], 43 + 6*i)
                    if age == 860:
                        self.assertEqual(drone["charge_until"], 58 + 6*i)
                        self.assertLess(drone["battery_wh"], start["battery_wh"])
                        for axis, target in zip("xyz", start["dock"], strict=True):
                            self.assertAlmostEqual(drone[axis], target, places=5)
                    if age == 1160:
                        self.assertEqual(drone["battery_wh"], start["battery_wh"])

    def test_fleet_recall_staggers_descent_and_retracts_each_lift(self):
        lineups = {"red": [{"slot": 6, "model": 2761}], "blue": [{"slot": 6, "model": 2762}]}
        with Match(duration=65, map_name="rmuc2027", player_terrain=True, lineups=lineups) as match:
            landed = {}
            for tick in range(1, 1221):
                commands = {}
                if tick in (1, 501):
                    commands["commander"] = [dict(team="red", slot=6, request_id=str(tick),
                        action={"drone_mode": "scout" if tick == 1 else "dock"})]
                frame = match.step(commands)
                drones = next(r["drones"] for r in frame["robots"] if r["id"]=="red-6")
                if tick == 500:
                    self.assertTrue(all(d["state"]=="flying" for d in drones))
                if tick > 500:
                    self.assertLessEqual(sum(d["flight_phase"]=="descend" for d in drones), 1)
                    for d in drones:
                        if d["state"]=="docked":
                            landed.setdefault(d["index"], tick)
            self.assertEqual(landed, {1:800, 2:920, 3:1040, 4:1160})
            self.assertTrue(all(d["lift_drop_m"]>.107 for d in drones))

    def test_hover_and_acceleration_are_physical_and_bounded(self):
        target = [8., 6., 1.8]
        lineups = {"red": [{"slot": 6, "model": 2761}], "blue": [{"slot": 6, "model": 2762}]}
        with Match(duration=25, map_name="rmuc2027", player_terrain=True, lineups=lineups) as match:
            points, speeds = [], []
            for tick in range(1, 361):
                cmd = {"goto": target} if tick <= 320 else {"move": [1, 0, 0] if tick <= 340 else [0, 0, 0]}
                frame = match.step({"red": {"6": {"drones": {"1": cmd}}}})
                d = next(r for r in frame["robots"] if r["id"]=="red-6")["drones"][0]
                if 240 < tick <= 320:
                    point = [d[axis] for axis in "xyz"]
                    self.assertLess(math.dist(target, point), .055)
                    points.append(point)
                elif tick > 320:
                    speeds.append(d["vx"])
            for axis in zip(*points, strict=True):
                self.assertGreater(max(axis) - min(axis), .008)
            # Compare successive 50 ms changes after opening and closing the stick.
            self.assertLess(speeds[1] - speeds[0], speeds[4] - speeds[3])
            self.assertGreater(speeds[19], 4.)
            self.assertLess(speeds[19] - speeds[20], speeds[25] - speeds[26])
            self.assertLess(speeds[-1], 2.)

    def test_one_shot_queue_preserves_order_after_retask(self):
        lineups = {"red": [{"slot": 6, "model": 2761}], "blue": [{"slot": 6, "model": 2762}]}
        with Match(duration=25, map_name="rmuc2027", player_terrain=True, lineups=lineups) as match:
            released = {}
            orders = {1: {"2": {"launch": True}}, 2: {"4": {"launch": True}},
                      3: {"1": {"launch": True}}, 4: {"4": {"goto": [8., 6., 1.8]}}}
            for tick in range(1, 311):
                frame = match.step({"red": {"6": {"drones": orders.get(tick, {})}}})
                drones = next(r["drones"] for r in frame["robots"] if r["id"]=="red-6")
                for d in drones:
                    if d["state"]=="flying":
                        released.setdefault(d["index"], tick)
            self.assertEqual(released, {2:61, 4:181, 1:301})
