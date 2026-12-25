"""Exercise the full player flight clock through the released simulator."""
import unittest

from rmuc_arena.engine import Match


class DroneSortieTests(unittest.TestCase):
    def test_patrol_change_cannot_extend_a_sortie_or_skip_charging(self):
        with Match(duration=65, map_name="rmuc2027", player_terrain=True) as match:
            def fleet(frame):
                return next(r["drones"] for r in frame["robots"] if r["id"] == "red-6")

            initial = fleet(match.snapshot())
            schedule = {1: "dispatch", 59: "dispatch", 61: "launch", 119: "launch",
                        121: "position", 219: "position", 401: "dispatch", 461: "position",
                        561: "return", 659: "return", 660: "align", 739: "align",
                        740: "descend", 859: "descend", 860: "charge", 1159: "charge",
                        1161: "dispatch", 1219: "dispatch", 1221: "launch"}
            for tick in range(1, 1222):
                commands = {}
                if tick == 1:
                    commands["player_field"] = True
                if tick in (1, 401):
                    commands["commander"] = [dict(team="red", slot=6, request_id=str(tick),
                        action={"drone_mode": "scout" if tick == 1 else "intercept"})]
                frame = match.step(commands)
                for start, drone in zip(initial, fleet(frame), strict=True):
                    state = "flying" if 60 < tick < 860 or tick > 1220 else "docked"
                    self.assertEqual(drone["state"], state, (tick, drone["id"]))
                    if tick in schedule:
                        self.assertEqual(drone["flight_phase"], schedule[tick], (tick, drone["id"]))
                    if 60 < tick < 860:
                        self.assertEqual(drone["land_at"], 43)
                    if tick == 860:
                        self.assertEqual(drone["charge_until"], 58)
                        self.assertLess(drone["battery_wh"], start["battery_wh"])
                        for axis, target in zip("xyz", start["dock"], strict=True):
                            self.assertAlmostEqual(drone[axis], target, places=5)
                    if tick == 1160:
                        self.assertEqual(drone["battery_wh"], start["battery_wh"])
