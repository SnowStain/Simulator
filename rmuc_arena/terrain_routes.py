"""Navigation on the measured single-player field. All distances are in metres.

Only the links below may cross a ledge or pass under a roof. All other arcs
use the SDK's swept tyre and wall tests, including start and goal connectors.
"""
import heapq
import math

if __package__:
    from . import sdk
else:  # Isolated policy worker
    import sdk


def xy(robot):
    return robot["x"], robot["y"]


def local(arena, side, x, y):
    if side == "blue":
        return arena["width"] - x, arena["height"] - y
    return x, y


def wrap(angle):
    return (angle + math.pi) % math.tau - math.pi


def _can_climb(robot):
    # The player engine enables the dog-leg mechanism after the first
    # observation. A heavy must report its fitted drive before taking stairs.
    return robot["model_slot"] in (305, 2771) or robot.get("step_climb_m", 0) >= .2


def _touches(a, b, box):
    lo, hi = 0., 1.
    for start, end, (low, high) in zip(a, b, box):
        if start == end:
            if not low <= start <= high:
                return False
        else:
            x, y = (low-start)/(end-start), (high-start)/(end-start)
            lo, hi = max(lo, min(x, y)), min(hi, max(x, y))
    return lo <= hi


# Turn before the fortress, keep clear of the assembly tables and leave
# space to turn from the highway onto the end slope on either half.
_TURNS = (
    (3.95, 6.05), (3.95, 8.95), (4.9, 5.75), (4.9, 9.25),
    (7.95, 5.8), (7.95, 9.25), (8.4, 10.5), (8.35, 11.8),
    (12.05, 13.55), (12.15, 11.85), (12.1, 10.45), (12.35, 4.8),
    (10.85, 6.0), (10.85, 9.5), (13.7, 4.85), (14.9, 4.85),
)


class Field:
    def __init__(self, arena, robot):
        self.width, self.height, self.radius = arena["width"], arena["height"], robot["radius"]
        self.links = {}
        model = robot["model_slot"]
        self.bumps = [((t["x"], t["x"]+t["w"]), (t["y"], t["y"]+t["h"]))
                      for t in arena["terrain"] if t["kind"] == "bumps"]
        points = list(map(tuple, arena["navigation"]["nodes"]))
        for side in ("red", "blue"):
            def point(x, y):
                return local(arena, side, x, y)

            points.extend(point(x, y) for x, y in _TURNS)
            if _can_climb(robot):
                # The narrow face of central_red_band runs from 6.64103 to
                # 8.06560. Both tracks must hit it at right angles.
                y = 7.65 if model == 305 else 7.08
                self._link(point(8.13, y), point(10.76, y), "steps")
                # The road cards border a second 200 mm step, east of the bumps.
                self._link(point(8.25, 11.82), point(8.25, 13.65), "road")
            if robot["transform_allowed"]:
                # Extend past the last card far enough to clear the mast.
                for name, before, after in (("road_tunnel", .93, .44),
                                             ("near_tunnel", 1.75, .66),
                                             ("far_tunnel", 1.65, 1.55)):
                    start = sdk.zone_center(arena, f"{side}_{name}_0")
                    end = sdk.zone_center(arena, f"{side}_{name}_2")
                    length = math.dist(start, end)
                    axis = [(b-a)/length for a, b in zip(start, end)]
                    self._link(tuple(a-before*d for a, d in zip(start, axis)),
                               tuple(b+after*d for b, d in zip(end, axis)), "tunnel")
        points.extend(a for a, _ in self.links)
        # Keep roofs solid even while folded. Traversal requires the dedicated
        # approach and exit, and the robot might already be unfolding next tick.
        nodes, edges, self.clear, self.inside = sdk._prepare_chapter4(
            arena, robot["team"], False, waypoints=list(dict.fromkeys(points)),
            margin=robot["radius"]+.025)
        self.edges = {a: [(nodes[j], self.cost(a, nodes[j])) for j, _ in adjacent]
                      for a, adjacent in zip(nodes, edges) if not self.inside(a)}
        for (a, b), kind in self.links.items():
            self.edges[a].append((b, math.dist(a, b) + (1.5 if kind == "tunnel" else .8)))

    def _link(self, a, b, kind):
        self.links[a, b] = kind
        self.links[b, a] = "tunnel" if kind == "tunnel" else "drop"

    def cost(self, a, b):
        return math.dist(a, b) + (45 if any(_touches(a, b, box) for box in self.bumps) else 0)

    def plan(self, start, goal, avoid=None, *, snap=False):
        """A* over normal and action edges. Reconnect from the live position."""
        origin = self.inside(start, True)
        valid = (self.radius <= goal[0] <= self.width-self.radius and
                 self.radius <= goal[1] <= self.height-self.radius and not self.inside(goal))
        if valid and not avoid and self.clear(start, goal, origin) and self.cost(start, goal) < 45:
            return [(goal, "drive")]
        queue, best, previous = [], {}, {}

        def offer(a, b, cost):
            if avoid and math.dist(avoid, b) < .65:
                cost += 25
            if cost < best.get(b, math.inf):
                best[b] = cost
                previous[b] = a
                heapq.heappush(queue, (cost+math.dist(b, goal), cost, b))

        for strict in (True, False):
            for p in self.edges:
                if math.dist(start, p) <= 6.5 and self.clear(start, p, origin, strict):
                    offer(None, p, self.cost(start, p))
            if queue:
                break
        while queue:
            _, cost, p = heapq.heappop(queue)
            if cost != best[p]:
                continue
            if p == goal:
                break
            if valid and math.dist(p, goal) <= 6.5 and self.clear(p, goal):
                offer(p, goal, cost+self.cost(p, goal))
            for q, distance in self.edges[p]:
                offer(p, q, cost+distance)
        else:
            if not snap or not previous:
                return []
            # A commander can click a building or an isolated platform.
            p = min(previous, key=lambda q: math.dist(q, goal))
        route = []
        while p is not None:
            prev = previous[p]
            route.append((p, self.links.get((prev, p), "drive")))
            p = prev
        return route[::-1]

    def resume(self, start, goal):
        """Reacquire the axis after a respawn or a new order inside a crossing."""
        options = []
        for (a, b), kind in self.links.items():
            length = math.dist(a, b)
            ux, uy = (b[0]-a[0])/length, (b[1]-a[1])/length
            x, y = start[0]-a[0], start[1]-a[1]
            along, offset = ux*x+uy*y, abs(ux*y-uy*x)
            if .38 < along < length-.38 and offset < (.23 if kind == "tunnel" else .4):
                options.append((math.dist(b, goal), kind, a, b))
        if options:
            _, kind, a, b = min(options)
            return kind, a, b


_FIELDS = {}


def field(arena, robot):
    key = (arena["layout_revision"], robot["team"], robot["model_slot"],
           robot["radius"], _can_climb(robot), robot["transform_allowed"])
    if key not in _FIELDS:
        _FIELDS[key] = Field(arena, robot)
    return _FIELDS[key]


def _steer(robot, goal, precise=False):
    x, y = xy(robot)
    dx, dy = goal[0]-x, goal[1]-y
    d = math.hypot(dx, dy)
    if d < .025:
        return {"move": (0., 0.)}
    speed = math.hypot(robot["vx"], robot["vy"])
    top = robot["speed_reference_mps"]
    pace = min(.83, d*(2.3 if precise else 3)/top, math.sqrt(4*d)/top)
    if speed > .45 and d < speed*speed/6 + .08:
        return {"move": (0., 0.)}
    result = {"move": (pace*dx/d, pace*dy/d)}
    if robot["supercap_energy_j"] > 250 and d > .7:
        result["power"] = 200
    return result


def _cross(robot, nav, now):
    kind, a, b = nav["cross"]
    dx, dy = b[0]-a[0], b[1]-a[1]
    length = math.hypot(dx, dy)
    ux, uy = dx/length, dy/length
    x, y = robot["x"]-a[0], robot["y"]-a[1]
    along, drift = x*ux+y*uy, y*ux-x*uy
    heading = math.atan2(uy, ux)
    error = wrap(heading-robot["heading"])
    speed = robot["vx"]*ux + robot["vy"]*uy
    tunnel = kind == "tunnel"
    if along >= length-.08 and robot["grounded"]:
        del nav["cross"]
        nav.update(best=0., since=now)
        return None
    if along > nav["best"]+.08:
        nav.update(best=along, since=now)
    if now-nav["since"] > 3.2 or abs(drift) > .55:
        # Clear the lip or the roof before making another approach.
        nav.update(reverse=True, avoid=b, retry=now+8)
    sign = -1 if nav.get("reverse") else 1
    if sign < 0 and (along <= .05 or now-nav["since"] > 7):
        del nav["cross"]
        nav.pop("path", None)
        return None
    result = {"heading": heading, "power": 200}
    if tunnel:
        result["transform"] = True
    if (tunnel and robot["transform_progress"] < .999) or (
            (along < .25 or not tunnel) and abs(error) > .12 and robot["grounded"]):
        return dict(result, move=(0., 0.))
    if kind in ("steps", "road") and sign > 0:
        # Launch only with forward speed and a clear run-up. Keep climbing
        # available for a short approach or a landing on the intermediate tread.
        lead = (1.05 if kind == "steps" else 1.09) - along
        if (robot["model_slot"] == 305 and .48 <= lead <= .82 and speed > 1.35
                and abs(error) < .12 and robot["grounded"] and not nav.get("jumped")):
            result["jump"] = 1.
            nav["jumped"] = now
        elif now-nav.get("jumped", -10) > .95:
            result["climb"] = 1.
    pace = .45 if sign < 0 else .76 if tunnel else .54 if kind == "drop" else .85
    correction = max(-.22, min(.22, -drift*1.5))
    result["move"] = (ux*sign*pace-uy*correction, uy*sign*pace+ux*correction)
    return result


def _occupied(robot, start, end, allies):
    """A stopped or oncoming chassis needs room to clear a single-file link."""
    span = math.dist(start, end)
    ux, uy = (end[0]-start[0])/span, (end[1]-start[1])/span
    for mate in allies:
        if mate["id"] == robot["id"] or mate["role"] == "aerial":
            continue
        x, y = mate["x"]-start[0], mate["y"]-start[1]
        if not .18 < x*ux+y*uy < span+.35:
            continue
        if abs(x*uy-y*ux) >= robot["radius"]+mate["radius"]:
            continue
        if not mate["alive"] or mate["vx"]*ux+mate["vy"]*uy < .15:
            return True
    return False


def drive(robot, goal, arena, nav, now, allies=()):
    """Hold the selected crossing until clear, even if combat changes the objective."""
    if not arena["field_geometry"].get("player_terrain"):
        return {"move": sdk.navigate(robot, goal, arena)}
    if "cross" in nav:
        action = _cross(robot, nav, now)
        if action is not None:
            return action
    start, goal = xy(robot), tuple(goal)
    if math.dist(start, goal) <= .23:
        nav.clear()
        return {"move": (0., 0.)}
    graph = field(arena, robot)
    if now < nav.get("back_until", -1):
        return {"move": nav["back"]}
    if not nav.get("path") or tuple(nav["goal"]) != goal:
        crossing = graph.resume(start, goal)
        if crossing:
            nav.update(cross=crossing, since=now, best=0., reverse=False)
            nav.pop("jumped", None)
            nav.pop("path", None)
            return _cross(robot, nav, now)
        avoid = nav.get("avoid") if now < nav.get("retry", -1) else None
        path = graph.plan(start, goal, avoid)
        if not path:
            return {"move": (0., 0.)}
        nav.update(goal=goal, path=path, since=now)
        nav.pop("best", None)
    path = nav["path"]
    while len(path) > 1:
        target, kind = path[0]
        nxt, op = path[1]
        gap = math.dist(start, target)
        if op != "drive":
            # Avoidance cannot steer around an oncoming robot during a climb.
            # Yield before committing, while we still have room to change lanes.
            if gap < .85 and _occupied(robot, target, nxt, allies):
                nav.update(avoid=nxt, retry=now+6)
                nav.pop("path")
                return {"move": (0., 0.)}
            if gap > .14 or math.hypot(robot["vx"], robot["vy"]) > .52:
                break
            path.pop(0)
            path[0] = (nxt, "drive")
            nav.update(cross=(op, target, nxt), since=now, best=0., reverse=False)
            nav.pop("jumped", None)
            return _cross(robot, nav, now)
        if gap > .25 and not (gap < 1.1 and graph.clear(start, nxt)):
            break
        path.pop(0)
        nav.update(since=now)
        nav.pop("best", None)
    target = path[0][0]
    distance = math.dist(start, target)
    if distance < nav.get("best", math.inf)-.14:
        nav.update(since=now, best=distance)
    if now-nav["since"] > 2.4:
        angle = math.atan2(target[1]-start[1], target[0]-start[0])
        turn = 2.35 if nav.get("left") else -2.35
        nav.update(avoid=target, retry=now+6, back_until=now+.55,
                   back=(-.4*math.cos(angle), -.4*math.sin(angle)), left=turn < 0)
        for side in (turn, -turn):
            vec = math.cos(angle+side), math.sin(angle+side)
            if graph.clear(start, (start[0]+vec[0]*.6, start[1]+vec[1]*.6), graph.inside(start)):
                nav["back"] = (.45*vec[0], .45*vec[1])
                break
        nav.pop("path")
        return {"move": nav["back"]}
    return _steer(robot, target, len(path) == 1 or path[1][1] != "drive")
