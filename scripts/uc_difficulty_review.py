"""Run complete RMUC tier fixtures. Pass the rmuc-sim test executable built with --features uc-review."""
import argparse
import concurrent.futures
import itertools
import json
import os
import pathlib
import statistics
import subprocess
import time

TIERS = ("group", "top16", "top8", "final", "infinity")


def fixtures(n, start, seed, mode, rosters=None):
    for index in range(start, start + n):
        roster = rosters[index-start] if rosters else index % 12
        if mode == "infinity":
            yield roster, seed + index, ("final", "infinity"), False
            yield roster, seed + index, ("infinity", "final"), False
            continue
        if mode != "same":
            for low, high in zip(TIERS, TIERS[1:]):
                for pair in ((low, high), (high, low)):
                    yield roster, seed + index, pair, False
        if mode != "adjacent":
            for tier in TIERS:
                yield roster, seed + index, (tier, tier), True


def run(exe, fixture):
    roster, seed, levels, mixed = fixture
    env = dict(os.environ, UC_LEVELS=json.dumps(levels), UC_SEED=str(seed), UC_ROSTER=str(roster))
    for key in ("UC_MIXED", "UC_TRACE", "UC_COLLECT"):
        env.pop(key, None)
    if mixed:
        env["UC_MIXED"] = "1"
    result = subprocess.run([exe, "--exact", "navigation::uc_review::difficulty_match", "--ignored", "--nocapture"],
                            env=env, capture_output=True, text=True, encoding="utf-8",
                            creationflags=getattr(subprocess, "BELOW_NORMAL_PRIORITY_CLASS", 0))
    lines = [s for s in result.stdout.splitlines() if s.startswith("UC_RESULT ")]
    if result.returncode or len(lines) != 1:
        raise RuntimeError((fixture, result.stderr[-1200:], result.stdout[-500:]))
    row = json.loads(lines[0].split(" ", 1)[1])
    assert tuple(row["levels"]) == levels and row["seed"] == seed
    assert (row["red"] != row["blue"]) == mixed and 0 < row["ticks"] <= 8400
    return row


def report(rows, elapsed=None):
    simulated = sum(x["ticks"] for x in rows) / 20
    print("games", len(rows), "simulated seconds", simulated)
    if elapsed and rows:
        print("physics Hz", sorted({x["physics_hz"] for x in rows}),
              "parallel speed", round(simulated / elapsed, 2),
              "median game speed", round(statistics.median(x["ticks"] / 20 / x["wall_s"] for x in rows), 2))
    for level in TIERS:
        defenders = [(x["stats"][i], x["stats"][1-i]) for x in rows for i in (0, 1)
                     if x["levels"][i] == level]
        launched = sum(len(enemy["dart_times"]) for _, enemy in defenders)
        stopped = sum(own["interceptions"] for own, _ in defenders)
        assert stopped <= launched
        print(level, "physical interceptions / incoming launches", stopped, "/", launched,
              f"{100 * stopped / launched:.1f}%" if launched else "n/a")
    for (a, b), games in itertools.groupby(sorted(rows, key=key), key):
        games = list(games)
        high = sum(x["winner"] == ("red" if x["levels"][0] == b else "blue") for x in games)
        draw = sum(x["winner"] not in ("red", "blue") for x in games)
        print(a, b, len(games), "red wins" if a == b else "higher wins", high, "draws", draw)
        for level in dict.fromkeys((a, b)):
            sides = [dict(x["stats"][i], **x["sides"][i]) for x in games for i in (0, 1) if x["levels"][i] == level]
            means = {k:round(statistics.mean(s[k] for s in sides), 2) for k in
                     ("control", "kills", "damage", "crossfire", "dart_hits", "drone_hits",
                      "joint_card_ticks", "heavy_base_damage", "infantry_base_damage", "rapid_reversals",
                      "interceptions", "shared_target_ticks", "rifle_rounds", "dry_rifle_ticks",
                      "rune_starts", "rune_finishes") if k in sides[0]}
            print(" ", level, "zero control", sum(s["control"] == 0 for s in sides), means)


def key(row):
    return tuple(sorted(row["levels"], key=TIERS.index))


if __name__ == "__main__":
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("exe", type=pathlib.Path)
    p.add_argument("output", type=pathlib.Path)
    p.add_argument("--sets", type=int, default=4)
    p.add_argument("--start", type=int, default=0)
    p.add_argument("--seed", type=int, default=602)
    p.add_argument("--jobs", type=int, default=4)
    p.add_argument("--rosters", nargs="+", type=int, choices=range(12),
                   help="One mirror lineup per seed, in order. Overrides --sets.")
    p.add_argument("--check-gradient", action="store_true",
                   help="Require each higher tier to win strictly more than 75 percent of its direct games.")
    p.add_argument("--mode", choices=["all", "same", "adjacent", "infinity"], default="all")
    args = p.parse_args()
    if args.check_gradient and args.mode not in ("adjacent", "all"):
        p.error("--check-gradient requires --mode adjacent or all")
    if args.rosters:
        args.sets = len(args.rosters)
    if args.sets < 1 or args.jobs < 1:
        p.error("--sets and --jobs must be positive")
    batch = list(fixtures(args.sets, args.start, args.seed, args.mode, args.rosters))
    started = time.perf_counter()
    data = []
    with args.output.open("x", encoding="utf-8") as out, concurrent.futures.ThreadPoolExecutor(args.jobs) as pool:
        pending = [pool.submit(run, args.exe.resolve(), item) for item in batch]
        for task in concurrent.futures.as_completed(pending):
            x = task.result()
            out.write(json.dumps(x, ensure_ascii=False) + "\n")
            out.flush()
            data.append(x)
            print(len(data), "/", len(batch), x["seed"], x["levels"], x["winner"], x["reason"],
                  x["ticks"]/20, [s["control"] for s in x["sides"]], round(x["wall_s"], 1), flush=True)
    report(data, time.perf_counter()-started)
    if args.check_gradient:
        failures = []
        for a, b in zip(TIERS, TIERS[1:]):
            games = [g for g in data if key(g)==(a,b)]
            wins = sum(g["winner"]==("red" if g["levels"][0]==b else "blue") for g in games)
            if len(games)!=2*args.sets or 4*wins<=3*len(games):
                failures.append(f"{b} vs {a} {wins}/{len(games)}")
        if failures:
            raise SystemExit("Below target: "+", ".join(failures))
