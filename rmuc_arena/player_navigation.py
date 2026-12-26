"""Local motion planning for single-player bots, after the policy's waypoint choice.

Use local telemetry. A stationary driver can explicitly request pickup alignment.
The output is part of the recorded action, so replay needs no planner state.
"""
from __future__ import annotations

import json
import math

from .engine import DT, POLICY_INTERVAL
from .sdk import _nav_inside, _nav_tiles, _terrain_surface, resource_pickup_point


_REACTION = DT * POLICY_INTERVAL
_DECODER = json.JSONDecoder()


def _visible(line):
    # Compact Rust observations include several numeric 'vision' specs but one
    # vision map. Read just that value; decoding all seats' full robot telemetry
    # on the render-critical tick would duplicate every policy worker's decode.
    marker = b'"vision":{'
    pos = line.rfind(marker)
    if pos < 0:
        return json.loads(line)["vision"]
    return _DECODER.raw_decode(line[pos + len(marker) - 1:].decode())[0]


def _bounds(w):
    angle = w.get("rotation", 0)
    return (w["x"] + w["w"]/2, w["y"] + w["h"]/2, w["w"]/2, w["h"]/2,
            math.cos(angle), math.sin(angle))


def _blocked(x, y, dx, dy, r, box):
    """Segment against an expanded oriented wall; allow moving out from the margin."""
    cx, cy, hw, hh, c, s = box
    u, v = (x-cx)*c + (y-cy)*s, (y-cy)*c - (x-cx)*s
    a, b = dx*c + dy*s, dy*c - dx*s
    if abs(u) < hw+r and abs(v) < hh+r:
        return (u*a if abs(u)-hw >= abs(v)-hh else v*b) < 0
    lo, hi = 0., 1.
    for p, speed, half in ((u, a, hw+r), (v, b, hh+r)):
        if not speed:
            if abs(p) >= half:
                return False
            continue
        left, right = (-half-p)/speed, (half-p)/speed
        lo, hi = max(lo, min(left, right)), min(hi, max(left, right))
        if lo >= hi:
            return False
    return True


class PlayerNavigation:
    def __init__(self, static):
        arena = static["arena"]
        self.models = static["robot_models"]
        self.width, self.height = arena["width"], arena["height"]
        self.tiles = _nav_tiles(arena["terrain"])
        self.slope = math.tan(math.radians(arena["floor_slope_deg"]))
        # Same barriers and restricted areas as sdk._prepare_chapter4, with
        # the moving machine's own footprint instead of one global margin.
        walls = [_bounds(w) for w in arena["obstacles"] if "roof" not in w["id"]]
        self.tunnels = []
        if arena.get("season") == "2027":
            walls.extend((x, y, .34, .34, 1., 0.) for x, y in arena["outposts"].values())
            self.tunnels = [_bounds(w) for w in arena["obstacles"] if "_tunnel_roof" in w["id"]]
        self.walls = {team: walls + [
            _bounds(w) for w in arena["forbidden"]
            if w["kind"] in ("base", "pad", "highway", "dart_station")
            or w.get("owner") not in (None, team)
        ] for team in ("red", "blue")}
        self.seen = {}
        self.arena = arena
        self.docks = {}
        self.last_aim = {}

    def observe(self, team, slots, line, tick, robots):
        vision = _visible(line)
        for slot in slots:
            ids = vision[slot]["enemies"] if slot in vision else ()
            # Freeze the observed state until the next policy sample. Never
            # consult a hidden opponent's current position between updates.
            self.seen[team, slot] = tick, [r for r in robots if r["id"] in ids and r["role"] != "aerial"]

    def _height(self, x, y):
        floor = min(y, self.height-y)*self.slope
        h = 0.
        for x0, x1, y0, y1, terrain, edges in self.tiles.get((math.floor(x), math.floor(y)), ()):
            if x0 <= x <= x1 and y0 <= y <= y1 and (edges is None or _nav_inside(x, y, edges)):
                h = max(h, _terrain_surface(terrain, x, y, floor))
        return h + floor

    def _passable(self, bot, dx, dy):
        x, y, radius = bot["x"], bot["y"], bot["radius"]
        if not (min(x, radius) <= x+dx <= max(x, self.width-radius)
                and min(y, radius) <= y+dy <= max(y, self.height-radius)):
            return False
        walls = self.walls[bot["team"]]
        if bot["transform_progress"] < .99 and self.tunnels:
            walls = walls + self.tunnels
        if any(_blocked(x, y, dx, dy, radius, w) for w in walls):
            return False
        # As in sdk.clear, sample the centre and both tyre paths every 20 cm.
        length = math.hypot(dx, dy)
        steps = math.ceil(length/.2)
        ox, oy = -dy*radius/length, dx*radius/length
        for side in (0, 1, -1):
            sx, sy = x+side*ox, y+side*oy
            last = self._height(sx, sy)
            for k in range(1, steps+1):
                h = self._height(sx+dx*k/steps, sy+dy*k/steps)
                if abs(h-last) > .13:
                    return False
                last = h
        return True

    def _dock(self, bot, action, manual, team_state, tick):
        """Align the player heavies with the real rack. Only the engine can select a unit."""
        team = bot["team"]
        units = team_state.get("resource_units")
        if (not units or bot["model_slot"] not in (2711, 2712) or bot["weak"]
                or team + "_resource" not in bot["last_raw_zones"]
                or action.get("rescue") or action.get("assembly")
                or "arm" in action or "arm2" in action):
            return None
        pickup = bot.get("unit_pickup")
        if pickup and pickup["stage"] == "carrying":
            return None
        if manual:
            # The cockpit normally mirrors aim into heading, even at rest.
            # Preserve deliberate movement, spin, braking and mouse turns.
            aim = action.get("aim")
            last, previous = self.last_aim.get(team, (-1, aim))
            self.last_aim[team] = tick, aim
            if (action.get("pick_unit") is not True or action.get("move") not in ([0,0],(0,0))
                    or action.get("brake") or action.get("fire") or "yaw_rate" in action
                    or action.get("heading") != aim
                    or (last == tick-1 and previous != aim)):
                return None
        elif "pick_unit" not in action:
            return None
        if team not in self.docks:
            # The old fixture specifies reach but not the STEP cylinder axis.
            # Average every socket, including empty ones, so collecting a unit
            # cannot move the vehicle between two successive grips.
            station = next(f for f in self.arena["field_geometry"]["fixtures"]
                           if f["kind"] == "resource" and f["team"] == team)
            reach = math.dist(station["pick_point"][:2], resource_pickup_point(bot, self.arena))
            fx, fy = units[0]["feed"][:2]
            x, y = (sum(u["bore"][k] for u in units)/len(units) for k in range(2))
            self.docks[team] = x-fx*reach, y-fy*reach, math.atan2(fy, fx), reach
        x, y, facing, reach = self.docks[team]
        dock = {**action, "heading": facing, "brake": True, "move": [0., 0.], "pick_unit": True}
        # Never interrupt a request between arm stages. The held policy can
        # still be driving to the old waypoint when the grab starts.
        if pickup:
            return dock
        if not any(u["available"] for u in units):
            return None
        dx, dy = x-bot["x"], y-bot["y"]
        model = self.models[str(bot["model_slot"])]
        arm = model["arm"]
        margin = arm["grasp_tolerance_m"]/2
        gap = math.hypot(dx, dy)
        turn = abs(math.remainder(facing-bot["heading"], math.tau))
        response = DT + 1/model["velocity_gain_per_s"]
        speed = math.hypot(bot["vx"], bot["vy"])
        # The first stow can shift the chassis a few millimetres on the
        # sloping floor. Do not drive it back into stiction between grabs.
        # Keep the tighter fore/aft band to clear the minimum boom reach.
        axial = abs(dx*math.cos(facing) + dy*math.sin(facing))
        if axial > margin or gap > arm["grasp_tolerance_m"]:
            # Approach within one response distance without overrunning the
            # short forward offset between the new rack and the old fixture.
            # Stay within the pilot's stationary pickup threshold in pilot.tsx.
            pace = min(.6, max(gap, arm["grasp_tolerance_m"])/response, bot["speed_reference_mps"])
            scale = pace / (gap*bot["speed_reference_mps"])
            return {**dock, "move": [dx*scale, dy*scale], "brake": False, "pick_unit": False}
        dock["pick_unit"] = (turn <= math.atan2(margin, reach)
                             and speed*response <= margin and team_state.get("resource_target") is not None)
        return dock

    def route(self, commands, robots, manual, tick, teams=None):
        routed = {team: slots.copy() for team, slots in commands.items()}
        for bot in robots:
            team, slot = bot["team"], str(bot["slot"])
            if (bot["role"] == "aerial" or not bot["alive"] or not bot["powered"]
                    or bot["deployed"] or not bot["grounded"]):
                continue
            action = commands[team].get(slot)
            driven = slot in manual.get(team, {})
            if action and teams and bot["role"] == "heavy":
                dock = self._dock(bot, action, driven, teams[team], tick)
                if dock is not None:
                    routed[team][slot] = action = dock
            if driven:
                continue
            if not action or any(action.get(op) for op in ("brake", "rescue", "jump", "climb", "assembly_insert")):
                continue
            move = action.get("move")
            if not isinstance(move, (tuple, list)) or len(move) != 2 or not all(
                    type(v) in (int, float) and -1 <= v <= 1 for v in move):
                continue
            magnitude = math.hypot(*move)
            if magnitude < .01:
                continue
            allies = [r for r in robots if r["team"] == team and r is not bot and r["role"] != "aerial"]
            stamp, foes = self.seen.get((team, slot), (tick, ()))
            if tick - stamp < POLICY_INTERVAL:
                allies.extend(foes)
            adjusted = self._avoid(bot, move, magnitude, allies, (tick-stamp)*DT)
            if adjusted is not None:
                # Yield in line under a low roof. Turning onto a tangent
                # would drive the folded chassis into the tunnel wall.
                routed[team][slot] = {**action, "move": [0., 0.] if action.get("transform") else adjusted}
        return routed

    def _avoid(self, bot, move, magnitude, nearby, age):
        model = self.models[str(bot.get("model_slot", bot["slot"]))]
        ux, uy = move[0]/magnitude, move[1]/magnitude
        pace = min(magnitude, 1.)
        target = pace*bot["speed_reference_mps"]
        speed = math.hypot(bot["vx"], bot["vy"])
        brake = min(model["brake_force_max_n"]/bot["mass_kg"], 9.81*model["tire_friction"])
        # Plan over one response time plus the distance needed to brake.
        horizon = _REACTION + 1/model["velocity_gain_per_s"] + speed/(2*brake)
        stop = speed*(_REACTION + speed/(2*brake))
        risks = []
        for r in nearby:
            if abs(r["z"]-bot["z"]) > max(r["chassis_size_m"][2], bot["chassis_size_m"][2]):
                continue
            dt = 0. if r["team"] == bot["team"] else age
            x, y = r["x"] + r["vx"]*dt - bot["x"], r["y"] + r["vy"]*dt - bot["y"]
            gap = bot["radius"] + r["radius"]
            dist = math.hypot(x, y)
            if dist > gap + horizon*(max(speed, target) + math.hypot(r["vx"], r["vy"])):
                continue
            risks.append((x, y, r["vx"], r["vy"], gap, dist))
        if not risks:
            return None

        def contact(a, b):
            first = None
            for x, y, vx, vy, gap, dist in risks:
                dx, dy = a-vx, b-vy
                closing = dx*x + dy*y
                if closing <= 0:
                    continue
                t = min(horizon, closing/(dx*dx+dy*dy))
                if math.hypot(x-t*dx, y-t*dy) < gap and (first is None or t < first[0]):
                    first = t, x, y, gap, dist
            return first

        if speed and (impact := contact(bot["vx"], bot["vy"])) and impact[4]-impact[3] <= stop:
            # Contact discs can overlap when two rectangular hulls touch.
            # After braking to a crawl, allow a separating order instead of
            # repeatedly cancelling it because of residual wheel motion.
            if (speed <= brake*DT and impact[4] < impact[3]
                    and ux*impact[1]+uy*impact[2] < 0 and contact(ux*target, uy*target) is None):
                return None
            return [0., 0.]
        impact = contact(ux*target, uy*target)
        if impact is None:
            return None
        _, x, y, gap, dist = impact
        # Follow either tangent to the exclusion disc. In symmetric head-on
        # encounters both vehicles choose their own right. A wall can rule out
        # either side. Never accelerate beyond the requested pace.
        angle = math.atan2(y, x)
        # Leave enough room for a motor response before the next observation,
        # including the first sample when both cars are still stationary.
        travel = max(speed, min(target, _REACTION*model["motor_force_max_n"]/bot["mass_kg"]))
        tangent = math.asin(min(1., (gap+_REACTION*travel)/dist))
        first = 1 if ux*y-uy*x <= 0 else -1
        # Near a corner both direct tangents can hit a wall. Traverse the
        # free side of the corner before rejoining the original route.
        for turn in (tangent, (tangent+math.pi/2)/2, math.pi/2):
            for sign in (first, -first):
                a, b = math.cos(angle+sign*turn), math.sin(angle+sign*turn)
                if a*ux+b*uy < -1e-9:
                    continue
                if not contact(a*target, b*target) and self._passable(bot, a*target*horizon, b*target*horizon):
                    return [pace*a, pace*b]
        return [0., 0.]
