"""Real STEP seats, 2711 travel stops, single-player commands and recorded inputs."""
import math
import unittest

from rmuc_arena.driving import roster_rules
from rmuc_arena.engine import Match
from rmuc_arena.models import lineup_deployments
from rmuc_arena.player_navigation import PlayerNavigation
from rmuc_arena.sdk import resource_pickup_point


class PickupTests(unittest.TestCase):
    def setUp(self):
        rules = roster_rules()["2027"]
        self.teams = ("red", "blue")
        self.opts = dict(map_name=rules["map"], lineups={
            t: lineup_deployments(rules["default_lineup"], "2027") for t in self.teams})
        self.m = Match(**self.opts)
        self.addCleanup(self.m.close)
        self.nav = PlayerNavigation(self.m.snapshot())
        self.stations = {s["team"]:s for s in self.m.arena["field_geometry"]["fixtures"]
                         if s["kind"] == "resource"}
        # Start at the previously requested SDK pose on each side.
        starts = {}
        self.heading = {}
        for robot in self.m.robots:
            if robot["role"] == "heavy":
                t = robot["team"]
                x, y = resource_pickup_point(robot,self.m.arena)
                dx, dy = self.stations[t]["pick_dir"][:2]
                self.heading[t] = math.atan2(dy,dx)
                starts[robot["id"]] = dict(x=x,y=y,heading=self.heading[t])
        self.opts["training_scenario"] = {"robots": starts}
        self.m.reset(**self.opts)

    def warm(self, adaptive=True):
        first = dict(player_drive=True,player_armor="red",player_field=True)
        if adaptive:
            first["player_pickup_lift"] = True
        self.m.step(first)
        for _ in range(11):
            self.m.step({})
        return [first]+[{}]*11

    def request(self):
        return {t: {"1": dict(move=[0.,0.], aim=h, heading=h, pick_unit=True, fire=False)}
                for t,h in self.heading.items()}

    def route(self,cmd):
        return self.nav.route(cmd,self.m.robots,{"red":cmd["red"]},self.m.tick,self.m.teams)

    def test_align_driver_and_bot(self):
        recorded = self.warm()
        for _ in range(340):
            cmd=self.request()
            # The preset is still steering down its original lane.
            cmd["blue"]["1"].update(move=[0.,-.1],pick_unit=False)
            out=self.route(cmd)
            frame=self.m.step(out)
            recorded.append(out)
            self.assertFalse(any(e["type"]=="unit_pickup_cancelled" for e in frame["events"]))
            if all(self.m.teams[t]["energy_units_left"]==4 for t in self.teams):
                break
        self.assertEqual([r["carried_units"] for r in self.m.robots if r["role"]=="heavy"],[2,2])
        self.assertEqual([sum(u["available"] for u in self.m.teams[t]["resource_units"])
                          for t in self.teams],[4,4])
        digest=self.m.digest()
        self.m.reset(**self.opts)
        for cmd in recorded:
            self.m.step(cmd)
        self.assertEqual(self.m.digest(),digest)

    def test_driver_priority(self):
        self.warm()
        for override in (dict(move=[.1,0.]),dict(yaw_rate=1.),dict(heading=0.),
                         dict(pick_unit=False),dict(brake=True),dict(fire=True)):
            cmd=self.request()
            cmd["red"]["1"].update(**override)
            self.assertIs(self.route(cmd)["red"]["1"],cmd["red"]["1"])
        self.assertFalse(self.route(self.request())["red"]["1"]["pick_unit"])

    def test_driver_turn_and_departure(self):
        self.warm()
        cmd = self.request()
        self.m.step(self.route(cmd))
        # Turning with the mouse mirrors aim into the heading command.
        cmd["red"]["1"].update(heading=math.pi-.1, aim=math.pi-.1)
        self.assertIs(self.route(cmd)["red"]["1"], cmd["red"]["1"])
        self.m.reset(map_name=self.opts["map_name"], lineups=self.opts["lineups"])
        self.warm()
        for side in self.teams:
            self.assertIs(self.route(cmd)[side]["1"], cmd[side]["1"])

    def test_upper_socket_and_old_recording(self):
        # At this old docking point the second socket clears axially, then
        # asks for a vertical stroke longer than the remaining mast travel.
        for adaptive in (False,True):
            self.m.reset(**self.opts)
            self.warm(adaptive)
            cancelled=[]
            for _ in range(390):
                cmd=self.request()
                for t in self.teams:
                    cmd[t]["1"]["brake"]=True
                frame=self.m.step(cmd)
                cancelled.extend(e for e in frame["events"] if e["type"]=="unit_pickup_cancelled")
                if cancelled or all(self.m.teams[t]["energy_units_left"]==4 for t in self.teams):
                    break
            if adaptive:
                self.assertFalse(cancelled)
                self.assertEqual([r["carried_units"] for r in self.m.robots if r["role"]=="heavy"],[2,2])
            else:
                self.assertTrue(cancelled)
                self.assertEqual(cancelled[0]["reason"],"unreachable")
