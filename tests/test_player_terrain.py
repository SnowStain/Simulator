"""Player STEP geometry and compatibility through the public transport."""
import math
from pathlib import Path
import tempfile
import unittest

from rmuc_arena.engine import Match
from rmuc_arena.player_navigation import PlayerNavigation
from rmuc_arena.replays import verify_replay, write_replay
from rmuc_arena.runner import FrameLog
from rmuc_arena.sdk import terrain_height


class PlayerTerrain(unittest.TestCase):
    def test_height_reset_and_navigation(self):
        with Match(map_name="rmuc2027", player_terrain=True) as game:
            arena = game.arena
            self.assertTrue(arena["field_geometry"]["player_terrain"])
            nav = PlayerNavigation(game.snapshot())
            slope = math.tan(math.radians(arena["floor_slope_deg"]))
            for x, y, z in [(9.5, 7.4, .19996 + slope*7.4),
                            (10.05, 7.4, .35001 + slope*7.4),
                            (14., 7.5, .346394), (12.65, 7.25, .596394)]:
                self.assertAlmostEqual(terrain_height(arena, x, y), z, places=6)
                self.assertAlmostEqual(nav._height(x, y), z, places=6)
            profiles = [t for t in arena["terrain"] if "profile_m" in t]
            self.assertEqual(len(profiles), 2)
            for t in profiles:
                y = t["y"] + .5*t["h"]
                floor = slope*min(y, arena["height"]-y)
                profile = t["profile_m"]
                self.assertEqual(len(profile), 205)
                for (ax, az), (bx, bz) in zip(profile, profile[1:]):
                    x, z = .5*(ax + bx), floor + .5*(az + bz)
                    self.assertAlmostEqual(terrain_height(arena, x, y), z, places=6)
                    self.assertAlmostEqual(nav._height(x, y), z, places=6)
            old = game.reset(map_name="rmuc2027")["arena"]
            self.assertNotIn("player_terrain", old["field_geometry"])
            self.assertFalse(any("profile_m" in t or "plane_m" in t for t in old["terrain"]))
            self.assertEqual(game.reset(map_name="rmuc2026")["arena"]["name"], "rmuc2026")

    def test_replay_selects_the_recorded_terrain(self):
        for enabled in (True, False):
            with self.subTest(enabled=enabled), tempfile.TemporaryDirectory() as folder:
                path = Path(folder)/"replay.json"
                with Match(map_name="rmuc2027", player_terrain=enabled) as game:
                    initial = game.snapshot()
                    meta = dict(seed=game.seed, duration=game.duration, map=game.arena["name"],
                                season=game.arena["season"], engine_hash=initial["engine_hash"])
                    if enabled:
                        meta["player_terrain"] = True
                    frames = FrameLog(initial)
                    actions = [{"player_drive": True, "player_field": True}, {}]
                    for action in actions:
                        frames.append(game.step(action))
                    result = dict(reason=game.reason, digest=game.digest())
                    write_replay(path, meta, frames, actions, [], result)
                self.assertEqual(verify_replay(path)["digest"], result["digest"])
