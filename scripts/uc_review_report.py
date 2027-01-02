"""Compare paired automatic UC regression logs produced with cargo test --nocapture."""
import argparse
import json
from math import dist
from statistics import median
from pathlib import Path


def read(path, seeds=None):
    matches = {}
    conflicts = 0
    regroup = 0
    passed = False
    for line in path.read_text(encoding="utf-8").splitlines():
        if line.startswith("test result: ok."):
            passed = True
        if line.startswith("UC_REVERSE "):
            parts = line.split()
            if parts[7] == "regroup" and float(parts[5]) > float(parts[8]):
                regroup += 1
            if {parts[4], parts[7]} == {"recover", "escort"} and parts[9] == "(0.10s)":
                conflicts += 1
        if not line.startswith("UC_RESULT "):
            continue
        game = json.loads(line.removeprefix("UC_RESULT "))
        if seeds and game["seed"] not in seeds:
            continue
        key = game["seed"], tuple(game["red"]), tuple(game["blue"])
        if game["switches"] or key in matches:
            raise ValueError(f"{path}: expected a unique automatic match for {key}")
        matches[key] = game
    if not passed or not matches:
        raise ValueError(f"{path}: incomplete regression")
    if seeds and set(seeds) != {key[0] for key in matches}:
        raise ValueError(f"{path}: missing requested seed")
    for seed, red, blue in matches:
        if (seed, blue, red) not in matches:
            raise ValueError(f"{path}: missing return leg for seed {seed}, {red} vs {blue}")
    return matches, conflicts, regroup


def summary(matches):
    stats = [side for g in matches.values() for side in g["stats"]]
    seconds = sum(g["ticks"] for g in matches.values()) / 20
    totals = {"seconds": seconds, "destroyed": sum(g["reason"] == "base_destroyed" for g in matches.values())}
    for field in ("paired_advance_ticks","paired_deep_ticks","lone_deep_ticks","base_card_ticks",
                  "heavy_card_ticks","rapid_reversals","heavy_outpost_damage","heavy_base_damage",
                  "infantry_base_damage","crossfire","heavy_revives","rejected_revives"):
        amount = sum(row[field] for row in stats)
        if field.endswith("_ticks"):
            totals[field[:-6] + "_seconds"] = amount / 20
            totals[field[:-6] + "_percent"] = round(100 * amount / (40 * seconds), 2)
        else:
            totals[field] = amount
    totals["reversals_per_team_minute"] = round(totals["rapid_reversals"] * 30 / seconds, 3)
    gaps = [abs(g["sides"][0]["control"]-g["sides"][1]["control"]) for g in matches.values()]
    totals["control_gap_median"] = median(gaps)
    totals["control_gap_mean"] = round(sum(gaps)/len(gaps),2)
    totals["control_gap_max"] = max(gaps)
    totals["control_total"] = sum(s["control"] for g in matches.values() for s in g["sides"])
    totals["zero_games"] = sum(any(s["control"] == 0 for s in g["sides"]) for g in matches.values())
    totals["base_entry_games"] = sum(any(s["base_card_ticks"] for s in g["stats"]) for g in matches.values())
    if all("joint_card_ticks" in s for s in stats):
        totals["joint_games"] = sum(any(s["joint_card_ticks"] for s in g["stats"]) for g in matches.values())
        totals["joint_damage_games"] = sum(any(s["joint_infantry_damage"] for s in g["stats"]) for g in matches.values())
        totals["joint_card_seconds"] = sum(s["joint_card_ticks"] for s in stats) / 20
        totals["joint_infantry_damage"] = sum(s["joint_infantry_damage"] for s in stats)
    return totals


def in_terrain(t, x, y):
    if not (t["x"] <= x <= t["x"] + t["w"] and t["y"] <= y <= t["y"] + t["h"]):
        return False
    return not t.get("polygon") or in_polygon(t["polygon"], x, y)


def in_polygon(vertices, x, y):
    edges = zip(vertices, vertices[1:] + vertices[:1])
    return sum((a[1] > y) != (b[1] > y) and
               x < (b[0]-a[0]) * (y-a[1]) / (b[1]-a[1]) + a[0] for a, b in edges) % 2 == 1


def review_trace(path, matches):
    terrain = Path(__file__).resolve().parents[1] / "config/player_terrain_2027.json"
    rules = json.loads(terrain.with_name("rules.json").read_text(encoding="utf8"))
    cards = [z["polygon"] for z in rules["maps"]["rmuc2027"]["zones"]
             if z["kind"] in ("outpost", "central")]
    hills = [t for t in json.loads(terrain.read_text(encoding="utf8"))["terrain"]
             if any(s in t["id"] for s in ("high_point", "trapezoid", "highland"))]
    stationary = {}
    runs = []
    leaders = {(seed, red): [] for seed, red, _ in matches}
    post_seconds = {}
    exposed = front = support = siege = 0
    with path.open(encoding="utf-8") as log:
        for line in log:
            if line.startswith("UC_TRACE "):
                data = json.loads(line.removeprefix("UC_TRACE "))
                game = data[0], tuple(data[1])
                if game not in leaders:
                    continue
                side = data[2]
                home, away = post_seconds.get((game, side), (0, 0))
                post_seconds[game, side] = home + (data[8] == side), away + (data[5] == side)
                def depth(car):
                    return car[2] if side == "red" else 28 - car[2]
                ready = [car for car in data[10] if car[4] > 0 and car[5] > 0 and not car[11] and not car[12]]
                gun = next((car for car in ready if car[0] == 1 and car[6] == "installed"), None)
                if gun and data[4] and (data[5] == side or data[6] != "full"):
                    exposed += 1
                    front += depth(gun) >= 13
                    support += any(car[0] in (3,4) and depth(car) > 14 for car in ready)
                    siege += gun[1] == "siege"
                for car in data[10]:
                    slot, _, x, y, hp, ammo, _, _, _, _, shot, weak, blind, _ = car
                    if slot not in (3, 4):
                        continue
                    key = game, data[2], slot
                    run = stationary.get(key)
                    if hp <= 0 or ammo <= 0 or weak or blind:
                        stationary.pop(key, None)
                        continue
                    if run and shot <= run[0] and dist((x,y), run[1]) <= 0.6 and data[3] == run[0]+run[2]:
                        run[2] += 1
                        run[3] |= any(in_polygon(p, x, y) for p in cards)
                    elif any(in_terrain(t, x, y) for t in hills):
                        stationary[key] = [data[3], (x,y), 1, any(in_polygon(p, x, y) for p in cards)]
                        runs.append(stationary[key])
                    else:
                        stationary.pop(key, None)
                continue
            if not line.startswith("UC_SCORE "):
                continue
            seed, red, tick, a, b = json.loads(line.removeprefix("UC_SCORE "))
            history = leaders.get((seed, tuple(red)))
            if history is not None:
                history.append((tick, a - b))
    if post_seconds:
        print(path, "armed gun and exposed base samples", exposed, "gun >=13m", front,
              "infantry >14m", support, "gun ordered siege", siege)
        for (seed, red, _), game in sorted(matches.items()):
            for i, side in enumerate(("red", "blue")):
                if game["sides"][i]["control"] == 0:
                    print(path, "zero", seed, red, side, "home/away samples",
                          post_seconds[(seed,red),side], "away contact seconds",
                          game["stats"][i]["occupied_ticks"][1] / 20)
    if runs:
        long_runs = [n for _, _, n, _ in runs if n >= 8]
        outside = [n for _, _, n, crossed in runs if n >= 8 and not crossed]
        print(path, "stationary highland runs >= 8 samples", len(long_runs),
              "samples", sum(long_runs), "longest", max(long_runs, default=0))
        print(path, "of which centre always outside both teams' post and central polygons",
              len(outside), "samples", sum(outside), "longest", max(outside, default=0))
    if not all(leaders.values()):
        return
    counts = []
    for history in leaders.values():
        sides = [gap > 0 for _, gap in sorted(history) if gap]
        counts.append(sum(a != b for a, b in zip(sides, sides[1:])))
    print(path, "games with both teams leading", sum(n > 0 for n in counts),
          "of", len(counts), "total changes", sum(counts))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("before", type=Path)
    parser.add_argument("after", type=Path)
    parser.add_argument("--seeds", nargs="+", type=int, help="Compare just these paired seeds")
    args = parser.parse_args()
    old, prev, back_before = read(args.before, args.seeds)
    new, current, back_after = read(args.after, args.seeds)
    if old.keys() != new.keys():
        raise ValueError("Compare identical seeds, sides and rosters")
    print("seed red blue side | reversals | paired_deep_s | base_card_s | heavy_base_damage | heavy_outpost_damage | heavy_revives")
    for key in sorted(new):
        seed, red, blue = key
        for i, side in enumerate(("red", "blue")):
            a, b = old[key]["stats"][i], new[key]["stats"][i]
            def delta(field):
                scale = 20 if field.endswith("_ticks") else 1
                return f"{a[field]/scale:g}->{b[field]/scale:g}"
            print(seed, red, blue, side, "|", " | ".join(map(delta, (
                "rapid_reversals", "paired_deep_ticks", "base_card_ticks",
                "heavy_base_damage", "heavy_outpost_damage", "heavy_revives"))))
    print("before", json.dumps(summary(old)))
    print("after", json.dumps(summary(new)))
    review_trace(args.before, old)
    review_trace(args.after, new)
    # Raw UC_REVERSE diagnostics do not identify a match in concurrent runs.
    print(f"Rapid returns to regroup (whole logs): {back_before} -> {back_after}")
    print(f"0.10s recover/escort reversals (whole logs): {prev} -> {current}")
    if current:
        raise SystemExit("Immediate escort/resupply reversals detected")


if __name__ == "__main__":
    main()
