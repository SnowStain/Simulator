"""Player-only queue, input isolation and replay of the opt-in command."""
from pathlib import Path
import tempfile
import unittest

from rmuc_arena.replays import verify_replay
from rmuc_arena.runner import Battle
from rmuc_arena.submissions import save_submission


class PlayerArmorTests(unittest.TestCase):
    def battle(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        source = self.root / 'idle.py'
        source.write_text('def act(obs, state):\n    return {}, state\n', encoding='utf8')
        idle = self.root / 'idle'
        save_submission(idle, 'team', {'team': source}, season='2027')
        return Battle(idle, idle, duration=1, sandbox='trusted-local')

    def test_default_off_and_strategy_cannot_submit(self):
        with self.battle() as battle:
            self.assertNotIn('adaptive_armor', battle.step())
            with self.assertRaises(ValueError):
                battle.enable_player_armor('red')
            with self.assertRaises(ValueError):
                battle.queue_armor('red', 3, {'center_mm': [0, 0], 'use': 1})
            with self.assertRaises(ValueError):
                battle.set_manual('red', 3, {'armor_selection': {'center_mm': [0, 0], 'use': 1}})

    def test_opt_in_once_and_verify_every_replay_frame(self):
        with self.battle() as battle:
            battle.enable_player_armor('blue')
            frame = battle.step()
            self.assertEqual(frame['adaptive_armor']['pilot'], 'blue')
            self.assertEqual(frame['adaptive_armor']['teams']['blue']['available'], 0)
            with self.assertRaises(ValueError):
                battle.queue_armor('blue', 3, {'center_mm': [67, 62], 'use': 1})
            self.assertTrue(frame["radar"]["blue"]["online"])
            token = frame["radar"]["blue"]["token"]
            battle.queue_commander("blue", 9, "wave1", {"radar_wave": token})
            result = battle.step()
            self.assertTrue(result["radar"]["red"]["blocked"])
            self.assertEqual(result["radar"]["blue"]["level"], 2)
            battle.queue_referee({"kind": "radar_offline", "team": "blue"})
            self.assertFalse(battle.step()["radar"]["blue"]["online"])
            battle.run()
            self.assertEqual([a['player_armor'] for a in battle.actions if 'player_armor' in a], ['blue'])
            replay = self.root / 'armor.json'
            battle.save(replay)
            self.assertEqual(verify_replay(replay)['verified_ticks'], len(battle.actions))

    def test_queue_rejects_foreign_seat_and_duplicate_and_never_holds(self):
        with self.battle() as battle:
            battle.enable_player_armor('red')
            frame = battle.step()
            # Isolate Python validation. Rust independently checks all gates at execution.
            frame['adaptive_armor']['teams']['red'].update(hits=10, available=1, fraction=1/3)
            battle.frames[-1] = frame
            req = {'center_mm': [67, 62], 'use': 1}
            for team, slot, value in [
                ('blue', 3, req), ('red', 6, req), ('red', True, req),
                ('red', 3, dict(req, team='blue')), ('red', 3, dict(req, use=True)),
                ('red', 3, dict(req, center_mm=[0, 126])), ('red', 3, dict(req, center_mm=[1.0, 2])),
            ]:
                with self.assertRaises(ValueError):
                    battle.queue_armor(team, slot, value)
            with self.assertRaisesRegex(ValueError, "雷达"):
                battle.queue_armor('red', 3, req)
            battle.set_manual('red', 3, {'move': [1, 0]})
            battle.step()
            self.assertEqual(battle.actions[-1]['red']['3']['move'], [1, 0])
            self.assertNotIn('armor_selection', battle.actions[-1])
