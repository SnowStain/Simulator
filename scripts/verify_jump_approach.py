r"""Exercise the 305 on the two real ledges of the red approach to the 2027 deck.

Run from the project root: .venv\Scripts\python.exe -X utf8 scripts/verify_jump_approach.py
One isolated Rust process is reset between trials, never between consecutive jumps.
The start pose is a training fixture. Terrain, defences, energy and gravity are unchanged.
Logged distances are in metres, headings in radians and speeds in metres per second.
"""
from pathlib import Path
import json
import math
import sys

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from rmuc_arena.engine import Match, DT
from rmuc_arena.driving import roster_rules
from rmuc_arena.models import lineup_deployments
from rmuc_arena.sdk import terrain_height


# The engine owns the crouch, extension, tuck and landing at 120 Hz.
PROFILES = {"quick": .25, "high": .5}
START = {"x": 7.94, "y": 7., "heading": 0.}
# Each threshold requests a press on the first frame at or past it. The actual
# sampled position, not the request threshold, is used in the measurements.
# Each second-ledge test uses the very same successful first jump and run-up.
TRIALS = [
    ("first-early", ("high", 8.26), None),
    ("first-late", ("high", 8.96), None),
    ("second-early", ("high", 8.45), ("high", 9.40)),
    ("second-late", ("high", 8.45), ("high", 9.83)),
    # After a high first jump the 305 needs the extra run-up on both decks.
    # Compare the two strengths at exactly the same second press.
    ("both", ("high", 8.45), ("high", 9.55)),
    ("quick-first", ("quick", 8.70), None),
    ("space-z", ("quick", 8.70), ("high", 9.50)),
    ("quick-second", ("high", 8.45), ("quick", 9.55)),
]


def sample(r, tick, edge, arena):
    c, s = math.cos(r["heading"]), math.sin(r["heading"])
    half = r["chassis_size_m"][0] / 2
    front = r["x"] + half*c
    # Separate the HUD's plan-view hull centreline from the Rapier trunk.
    # physics::leg_hull defines a rounded box at hip height. Its projected
    # support on the world's +X axis accounts for instantaneous roll/pitch.
    x, y, z, w = r["quaternion"]
    xx, xy, xz = 1-2*(y*y+z*z), 2*(x*y-w*z), 2*(x*z+w*y)
    a, b, h = r["chassis_size_m"]
    outer = r["x"] + xz*r["hip_height_m"] + abs(xx)*a*.45 + abs(xy)*b*.42 + abs(xz)*h/2 + .012
    boundary_x = edge["x"]
    before = terrain_height(arena, boundary_x-1e-6, r["y"])
    after = terrain_height(arena, boundary_x+1e-6, r["y"])
    return dict(tick=tick, x=r["x"], y=r["y"], z=r["z"], heading=r["heading"],
                vx=r["vx"], vy=r["vy"], vz=r["vz"], axial_speed=r["vx"]*c+r["vy"]*s,
                front_x=front, front_y=r["y"]+half*s, front_gap=boundary_x-front,
                trunk_x=outer, trunk_gap=boundary_x-outer, edge_x=boundary_x,
                floor_before=before, floor_after=after, rise=after-before,
                grounded=r["grounded"], upright=r["upright"])


def exercise(match, opts, name, first, second):
    initial = match.reset(**opts)
    design = initial["robot_models"]["305"]
    terrain = {t["id"]: t for t in match.arena["terrain"]}
    band, rim = terrain["central_red_band"], terrain["central_red_rim"]
    match.step({"player_drive": True, "jump_pilot": "red-4", "player_field": True, "player_armor": "red"})
    for _ in range(16):
        match.step({})
    records = []
    for stage, (mode, threshold) in enumerate([first] + ([second] if second else [])):
        edge = band if stage == 0 else rim
        strength = PROFILES[mode]
        record = dict(stage=stage+1, edge=edge["id"], mode=mode, trigger=threshold, frames=[], jumps=0)
        records.append(record)
        pressed = flight = landing = None
        for _ in range(90):
            tick = match.tick
            robot = next(r for r in match.robots if r["id"] == "red-4")
            assert robot["model_slot"] == 305
            r = dict(robot, hip_height_m=design["hip_height_m"])
            pose = sample(r, tick, edge, match.arena)
            if pressed is None and r["x"] >= threshold:
                pressed = tick
                record["press"] = pose
            if pressed is not None and tick >= pressed:
                if flight is None and not r["grounded"]:
                    flight = tick
                    record["takeoff"] = pose
                if flight is not None and landing is None and r["grounded"]:
                    landing = tick
                    record["touch"] = pose
                    record["air_s"] = (landing-flight)*DT
            since_landing = None if landing is None else tick-landing
            if stage == 0 and since_landing == 10:
                # Measure the first landing before giving the reverse command.
                record["settled"] = pose
                if second is None:
                    break
            if stage == 0 and since_landing == 35:
                record["runup_start"] = pose
                break
            if stage == 1 and pressed is not None and tick-pressed == 30:
                record["settled"] = pose
                break
            forward = 1 if landing is None or (stage == 1 and since_landing < 5) else 0
            # Leave room to accelerate again after braking on the narrow band.
            if stage == 0 and landing is not None and 10 <= since_landing < 18:
                forward = -1
            action = {"aim": 0., "pitch": 0., "move": [forward, 0], "fire": False}
            if forward:
                action.update(heading=0., power=r["power_limit"])
            action["leg_height"] = design["leg_nominal_m"]
            if tick == pressed:
                action["jump"] = strength
                record["impulse"] = pose
            record["frames"].append(dict(state=pose, action=action))
            frame = match.step({"red": {"4": action}})
            record["jumps"] += sum(e["type"] == "jump" and e["robot"] == r["id"] for e in frame["events"])
        assert record["jumps"] == 1 and landing is not None and "settled" in record, (name, stage, record["jumps"])
        end = record["settled"]
        crossed = band["x"] < end["x"] < rim["x"] if stage == 0 else end["x"] > rim["x"]+rim["w"]
        record["cleared"] = crossed and end["grounded"] and end["upright"] > .98
        p = record["press"]
        print(f"{name:14} {stage+1} {mode:5} {p['tick']:3} {p['x']:.4f} {p['y']:.4f} {p['heading']:+.4f} "
              f"{p['axial_speed']:.4f} {p['front_x']:.4f} {p['front_gap']:+.4f} {p['rise']:.3f} "
              f"{record['touch']['x']:.4f} {end['x']:.4f} {end['z']:.4f} {record['cleared']}")
    return records


def main():
    rules = roster_rules()["2027"]
    measured = "--player-terrain" in sys.argv
    opts = dict(player_terrain=measured, map_name=rules["map"], training_scenario={"robots": {"red-4": START}},
                lineups={t: lineup_deployments(rules["default_lineup"], "2027") for t in ("red", "blue")})
    print("trial          # mode tick x      y      yaw     axial  front_x gap    rise  touch_x end_x end_z clear")
    match = Match(**opts)
    try:
        trials = {}
        for name, first, second in TRIALS:
            if not measured and name == "second-late":
                # The taller legacy lip stops the chassis before x=9.83.
                # Trigger at front contact so this trial still attempts a jump.
                rim = next(t for t in match.arena["terrain"] if t["id"] == "central_red_rim")
                robot = next(r for r in match.robots if r["id"] == "red-4")
                second = second[0], rim["x"] - robot["chassis_size_m"][0] / 2
            trials[name] = exercise(match, opts, name, first, second)
        result = dict(dt=DT, start=START, engine_hash=match.snapshot()["engine_hash"], trials=trials)
    finally:
        match.close()
    out = ROOT / ".tmp-qa" / ("terrain-jump-approach.json" if measured else "jump-approach.json")
    out.parent.mkdir(exist_ok=True)
    out.write_text(json.dumps(result, ensure_ascii=False, indent=2, allow_nan=False), encoding="utf8")
    print(out)
    assert all(stage["cleared"] for stage in trials["both"])
    assert all(stage["cleared"] for stage in trials["space-z"])
    # The two grades have distinct reach at the same takeoff speed and pose.
    assert trials["quick-first"][0]["cleared"]
    assert not trials["quick-second"][-1]["cleared"]
    for name in ("first-early", "first-late", "second-early", "second-late"):
        assert not trials[name][-1]["cleared"], name


if __name__ == "__main__":
    main()
