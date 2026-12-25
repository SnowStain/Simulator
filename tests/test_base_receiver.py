"""RMUC 2027: the three small base plates are not the dart detector."""
import json
from pathlib import Path
import unittest
from rmuc_arena.engine import Match
from rmuc_arena.driving import roster_rules
from rmuc_arena.models import lineup_deployments

def receiver_frame(enabled=True):
    rules = roster_rules()["2027"]
    m = Match(map_name=rules["map"], player_terrain=True, lineups={
        t: lineup_deployments(rules["default_lineup"], "2027") for t in ("red","blue")})
    try:
        first = dict(player_drive=True, player_armor="red", player_field=True, player_pickup_lift=True)
        if enabled:
            first["step_base_armor"] = True
        m.step(first)
        m.step(dict(step_base_armor=not enabled))
        return m.snapshot()
    finally:
        m.close()

class BaseReceiver(unittest.TestCase):
    def test_separate_plate_poses(self):
        old=receiver_frame(False)
        frame=receiver_frame()
        self.assertEqual(receiver_frame()["bases"],frame["bases"])
        for side in ("red","blue"):
            previous=old["bases"][side]
            base=frame["bases"][side]
            self.assertNotIn("step_base_armor",previous)
            self.assertTrue(base["step_base_armor"])
            self.assertEqual([p["face"] for p in base["armor_plates"]],[3,4,5])
            for p,ref in zip(base["armor_plates"],previous["armor_plates"]):
                self.assertAlmostEqual(ref["center"][2]-previous["z"],1.043)
                self.assertAlmostEqual(p["center"][2]-base["z"],.8793045332)
                self.assertAlmostEqual(p["normal"][2],.88701083266)
                self.assertEqual((p["width"],p["height"]),(ref["width"],ref["height"]))
                self.assertFalse(p["heavy_only"])
        for a,b in zip(frame["bases"]["red"]["armor_plates"],frame["bases"]["blue"]["armor_plates"]):
            for i in (0,1):
                self.assertAlmostEqual(a["normal"][i],-b["normal"][i])

if __name__=="__main__":
    # Reuse the exact engine snapshot for the 3D centre-ray test.
    path=Path(".tmp-qa/receiver-frame.json")
    path.parent.mkdir(exist_ok=True)
    path.write_text(json.dumps([receiver_frame()]),encoding="utf-8")
    unittest.main()
