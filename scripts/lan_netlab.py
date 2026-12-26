"""Run short, isolated dedicated matches. No URL, external listener or user saves."""
import argparse
from contextlib import ExitStack
import hashlib
from ipaddress import ip_address
import json
import math
import os
from pathlib import Path
import socket
import subprocess
import sys
import tempfile
import threading
import time

import uvicorn


SOURCE = Path(__file__).resolve().parents[1]
TEAMS = ("red", "blue")
PROFILES = ("lan", "rtt60", "rtt180", "jitter", "stall", "cpu", "cpu60", "cut")


def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def serve(assets, data, stack, published, light=False):
    from rmuc_arena.server import create_app

    app = create_app("trusted-local", data / "submissions", data / "cup-data",
                     workspace_registry=data / "workspaces.json", lan_host="127.0.0.2",
                     dedicated_host=True, frontend_dir=assets, test_mode=light)
    room = app.state.drive
    publish = room._publish

    # Read-only timing probe on this disposable instance. Do no serialization
    # under the simulation lock. Keep the first publish per physics tick.
    def timestamp(frame):
        result = publish(frame)
        if frame["tick"] > 0:
            published.setdefault((room.match_id, frame["tick"]), time.time_ns() / 1e6)
        return result

    room._publish = timestamp

    async def laboratory(scope, receive, send):
        if scope["type"] in ("http", "websocket"):
            assert ip_address(scope["client"][0]).is_loopback
            # Same synthetic peer as tests/test_lan_host.py. Only the test
            # player listener sees it. No header can select a role or address.
            if scope["server"][0] == "127.0.0.2":
                scope = dict(scope, client=("192.168.50.7", scope["client"][1]))
        await app(scope, receive, send)

    sockets = []
    for address in ("127.0.0.1", "127.0.0.2"):
        listener = stack.enter_context(socket.socket(socket.AF_INET, socket.SOCK_STREAM))
        listener.bind((address, 0))
        sockets.append(listener)
    config = uvicorn.Config(laboratory, proxy_headers=False, access_log=False, log_level="warning",
                            ws_max_size=16384, ws_per_message_deflate=True,
                            ws_ping_interval=10, ws_ping_timeout=10)
    server = uvicorn.Server(config)
    thread = threading.Thread(target=server.run, kwargs={"sockets": sockets})
    thread.start()

    def stop():
        server.should_exit = True
        thread.join(40)
        assert not thread.is_alive(), "local server did not stop"

    stack.callback(stop)
    deadline = time.monotonic() + 30
    while not server.started:
        assert thread.is_alive() and time.monotonic() < deadline, "local server did not start"
        time.sleep(.05)
    return room, [s.getsockname()[1] for s in sockets]


def authority(room, published):
    assert not room.error and not room.busy, room.error
    battle = room.battle
    assert len(battle.frames) == len(battle.actions) + 1
    rows = []
    for i, commands in enumerate(battle.actions, 1):
        frame = battle.frames[i]
        assert frame["tick"] == i
        row = {"tick": i, "at": published[room.match_id, i]}
        for team in TEAMS:
            unit = next(r for r in frame["robots"] if r["team"] == team and r["slot"] == 7)
            action = commands[team]["7"]
            row[team] = dict(move=action["move"], fire=action["fire"], x=unit["x"], y=unit["y"],
                             score=[frame["teams"][team]["resources"], frame["teams"][team]["kills"],
                                    frame["bases"][team]["hp"], frame["outposts"][team]["hp"]])
        rows.append(row)
    return rows


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--root", type=Path, default=SOURCE, help="server and engine source or extracted Windows package")
    p.add_argument("--engine", type=Path, help="use the same release engine for separate client/server builds")
    p.add_argument("--frontend-dir", type=Path, help="separate production build containing both HTML entry points")
    p.add_argument("--deps", type=Path, default=SOURCE, help="project with Playwright installed")
    p.add_argument("--browser", type=Path, help="browser executable, defaults to Playwright Chromium")
    p.add_argument("--output", type=Path, help="new directory only, defaults to a temporary directory")
    modes = p.add_mutually_exclusive_group()
    modes.add_argument("--profiles", nargs="+", choices=(*PROFILES, "rtt180start"), default=PROFILES)
    modes.add_argument("--light", action="store_true", help="separate compact WS load test for 2 and 10 seats")
    args = p.parse_args()
    root = args.root.resolve()
    assets = (args.frontend_dir or root / "frontend/dist").resolve()
    binary = (args.engine or root / "simulation/target/release" /
              ("rmuc-sim.exe" if os.name == "nt" else "rmuc-sim")).resolve()
    for f in (binary, assets / "index.html", assets / "host.html", root / "rmuc_arena/server.py"):
        if not f.is_file():
            p.error(f"missing {f}")
    if len(set(args.profiles)) != len(args.profiles):
        p.error("each profile can run once per output directory")
    if args.output:
        out = args.output.resolve()
        out.mkdir(parents=True, exist_ok=False)
    else:
        out = Path(tempfile.mkdtemp(prefix="soul-netlab-results-"))
    print(out, flush=True)
    sys.path.insert(0, str(root))
    os.chdir(root)
    with tempfile.TemporaryDirectory(prefix="soul-netlab-room-") as tmp, ExitStack() as stack:
        os.environ.update(RMUC_USER_DATA=tmp, RMUC_RESOURCE_ROOT=str(root), RMUC_SIM_BINARY=str(binary),
                          RMUC_STRATEGY_UPDATES="0", PYTHONDONTWRITEBYTECODE="1", PYTHONUTF8="1")
        sys.dont_write_bytecode = True
        published = {}
        room, ports = serve(assets, Path(tmp), stack, published, args.light)
        build = {f.name: digest(f) for f in [binary, assets / "index.html", assets / "host.html",
                                            *sorted((root / "rmuc_arena").glob("*.py")),
                                            *sorted((assets / "assets").glob("*.js"))]}
        (out / "build.json").write_text(json.dumps(build, indent=2), encoding="utf-8")
        if args.light:
            import asyncio
            for count in (2, 10):
                metrics = asyncio.run(light_match(count, room, ports, published))
                (out / f"light-{count}.json").write_text(json.dumps(metrics, indent=2), encoding="utf-8")
                print(metrics, flush=True)
            return
        failures = []
        for profile in args.profiles:
            if (out / "STOP").exists():
                raise SystemExit("Stopped between matches at the request of the local test operator.")
            print(profile, flush=True)
            settings = dict(ports=ports, profile=profile, out=str(out),
                            browser=str(args.browser.resolve()) if args.browser else None)
            subprocess.run(["node", str(SOURCE / "scripts/lan_netlab.cjs")], cwd=args.deps.resolve(),
                           input=json.dumps(settings).encode(), check=True, timeout=170)
            raw = out / (profile + ".json")
            result = json.loads(raw.read_text(encoding="utf-8"))
            assert room.match_id == result["match"]
            result.update(authority=authority(room, published), seed=room.metadata["seed"], map=room.metadata["map"])
            raw.write_text(json.dumps(result, separators=(",", ":")), encoding="utf-8")
            failures.extend(summarize(result, out))
        if failures:
            raise SystemExit("Check the recorded runs: " + ", ".join(failures))


def distribution(values):
    samples = sorted(v for v in values if v is not None)
    n = len(samples)

    def quantile(q):
        if not n:
            return None
        x = q * (n - 1)
        a, b = math.floor(x), math.ceil(x)
        return round(samples[a] + (samples[b] - samples[a]) * (x - a), 2)

    return dict(n=n, median=quantile(.5), p95=quantile(.95), maximum=quantile(1))


def gaps(rows):
    return distribution(b["at"] - a["at"] for a, b in zip(rows, rows[1:]))


async def light_match(count, room, ports, published):
    """Actual sockets and seats, no graphics. Ground seats send a neutral level every two ticks."""
    import asyncio
    from contextlib import AsyncExitStack
    import httpx
    from websockets.asyncio.client import connect
    from rmuc_arena.lan import Subscription

    if "compact" not in Subscription.model_fields:
        raise SystemExit("--light requires a server with compact snapshot support")
    options = {"compact": True}
    if "flow" in Subscription.model_fields:
        options["flow"] = True

    url, host = f"http://127.0.0.2:{ports[1]}", f"http://127.0.0.1:{ports[0]}"
    lineup = room.lobby.rules["default_lineup"]
    roster = [(t, int(slot), model) for t in TEAMS for slot, model in lineup.items()
              if count == 10 or slot == "7"]
    assert len(roster) == count
    async with AsyncExitStack() as stack:
        client = await stack.enter_async_context(httpx.AsyncClient(trust_env=False, timeout=20))

        async def post(path, origin=url, **body):
            answer = await client.post(origin + path, headers={"Origin": origin}, json=body)
            return answer.raise_for_status().json()

        players = []
        for team, slot, model in roster:
            player = await post("/api/lan/join", name=f"{team}-{slot}", team=team, slot=slot, model=model)
            key = player["player_id"]
            await post("/api/lan/ready", player_id=key, ready=True)
            players.append((team, slot, key))
        panel = await post("/api/host/start", host)
        match = panel["match"]["match_id"]
        assert panel["total"] == panel["ready"] == count

        async def socket_for(path):
            return await stack.enter_async_context(connect(f"ws://127.0.0.2:{ports[1]}" + path,
                                                          origin=url, proxy=None, max_size=8*1024*1024))

        async def pilot(team, slot, key):
            stream = await socket_for("/api/drive/ws")
            ident = dict(player_id=key, match_id=match)
            await stream.send(json.dumps(dict(**ident, **options)))
            assert json.loads(await stream.recv())["type"] == "static"
            ground = room.lobby.rules["roles"][str(slot)] != "aerial"
            steering = await socket_for("/api/drive/input") if ground else None
            await post("/api/drive/control", **ident, sequence=1, command="ready")
            seq, previous, frame = 1, None, None
            ticks, replies, applied, sent = [], [], [], {}
            while True:
                packet = json.loads(await stream.recv())
                if packet["type"] != "snapshot":
                    continue
                at = time.time_ns()/1e6
                state = packet["state"]
                assert state["match_id"] == match
                if "base_revision" in state:
                    assert state["base_revision"] == previous
                    frame = {**frame, **state["frame"]}
                else:
                    frame = state["frame"]
                previous = state["revision"]
                if "flow" in options:
                    await stream.send(json.dumps({"seen": previous}))
                tick = frame["tick"]
                if tick < 20:
                    continue
                if "input_ack" in packet:
                    stamp = sent.pop(packet["input_ack"]["sequence"], None)
                    if stamp is not None:
                        applied.append(at-stamp)
                if tick >= 180:
                    break
                ticks.append(dict(at=at, tick=tick))
                if steering and tick % 2 == 0:
                    seq += 1
                    msg = dict(**ident, sequence=seq, team=team, slot=slot, tick=tick,
                               action={"move":[0, 0], "fire":False})
                    sent[seq] = time.time_ns()/1e6
                    await steering.send(json.dumps(msg))
                    ack = json.loads(await steering.recv())
                    assert ack["status"] == 200 and ack["sequence"] == seq
                    replies.append(time.time_ns()/1e6 - sent[seq])
            return ticks, replies, applied, seq

        rows = await asyncio.wait_for(asyncio.gather(*(pilot(*p) for p in players)), timeout=45)
        for (_, _, key), (_, _, _, seq) in zip(players, rows):
            await post("/api/drive/control", player_id=key, match_id=match, sequence=seq+1, command="stop")
    room.thread.join(30)
    assert not room.busy and not room.error
    seconds = (published[match, 180] - published[match, 20]) / 1000
    return dict(players=count, match=match, options=options, serverHz=round(160/seconds, 2),
                snapshots=[len(r[0]) for r in rows],
                rtt=distribution(v for r in rows for v in r[1]),
                applied=distribution(v for r in rows for v in r[2]),
                publishToClient=distribution(s["at"]-published[match, s["tick"]] for r in rows for s in r[0]),
                snapGap=distribution(b["at"]-a["at"] for r in rows for a,b in zip(r[0],r[0][1:])))


def measure_keys(trace, truth, team, replies):
    """Require motion from rest and a corresponding server command in this pulse."""
    downs = [k["at"] for k in trace["keys"] if k["type"] == "keydown"]
    ups = [k["at"] for k in trace["keys"] if k["type"] == "keyup"]
    assert len(downs) == len(ups) and len(downs) >= 3
    samples = []
    for start, release, limit in zip(downs, ups, downs[1:] + [trace["frames"][-1]["at"]]):
        assert start < release < limit
        first = next((x for x in trace["inputs"] if start <= x["at"] < limit and any(x["move"])), None)
        moving = [x for x in truth if start <= x["at"] < limit and any(x[team]["move"])]
        prev = next(f for f in reversed(trace["frames"]) if f["at"] < start)
        if not first or not moving or prev["speed"] != 0:
            samples.append({})
            continue
        dx, dy = first["move"]
        action = next((r for r in moving if r[team]["move"][0]*dx + r[team]["move"][1]*dy > 0), None)
        if not action:
            samples.append({})
            continue
        ack = replies.get(first["sequence"])
        neutral = next((x for x in trace["inputs"] if release <= x["at"] < limit and not any(x["move"])), None)
        neutral_ack = replies.get(neutral["sequence"]) if neutral else None
        visible = [f for f in trace["frames"] if start <= f["at"] < limit and f["connected"]
                   and f["tick"] >= action["tick"]]
        hud = next((f for f in visible if f["speed"] and f["speed"] > 0), None)
        # World coordinates in the ground plane. Require >= 1 cm in the
        # commanded direction, excluding tiny jitter and pure vertical motion.
        x, z = prev["eye"]
        eye = next((f for f in visible if (f["eye"][0]-x)*dx + (f["eye"][1]-z)*dy >= .01), None)
        stopped = next((f for f in truth if release <= f["at"] < limit and not any(f[team]["move"])), None)
        late = [f for f in moving if stopped and f["at"] > stopped["at"]]
        samples.append(dict(send=first["at"]-start, accepted=ack["at"]-start if ack and ack["status"] == 200 else None,
                            releaseRejected=int(neutral_ack["status"] != 200) if neutral_ack else None,
                            publish=action["at"]-start, hud=hud["at"]-start if hud else None,
                            eye=eye["at"]-start if eye else None, restart=len(late),
                            release=stopped["at"]-release if stopped else None))
    return {k: distribution(x.get(k) for x in samples)
            for k in ("send", "accepted", "publish", "hud", "eye", "restart", "release")} | {
                "releaseRejected": sum(x.get("releaseRejected") or 0 for x in samples)}


def summarize(result, out):
    start, duration = result["begin"], result["duration"]

    def inside(rows):
        return [r for r in rows if start <= r["at"] < start + duration]

    truth = result["authority"]
    reference = {r["tick"]: r for r in truth}
    panels = [p for p in result["panels"] if start <= reference[p["tick"]]["at"] < start + duration]
    assert panels and any(p["scores"][0][0] == 760 for p in panels)
    for panel in panels:
        assert panel["id"] == result["match"] and panel["total"] == panel["ready"] == 2
        assert sorted(panel["seats"]) == sorted([[team, 7, True] for team in TEAMS])
        assert panel["scores"] == [reference[panel["tick"]][t]["score"] for t in TEAMS]
    failures = []
    summary = dict(profile=result["profile"], match=result["match"], panels=len(panels), failures=failures,
                   serverHz=1000*len(inside(truth))/duration, serverGap=gaps(inside(truth)))
    for i, team in enumerate(TEAMS):
        trace, chunks = result["traces"][i], result["chunks"][i]
        frames = inside(trace["frames"])
        assert frames and all([f["width"], f["height"]] == [1280, 720] for f in frames)
        snaps = inside(trace["snaps"])
        assert snaps
        if not any(s["red"][0] == 760 for s in snaps):
            failures.append(f"{result['profile']} {team} score not received in window")
        for s in snaps:
            assert s["match"] == result["match"]
            assert all(s[t] == reference[s["tick"]][t]["score"] for t in TEAMS)
        replies = {a["sequence"]: a for a in trace["acks"]}
        acks = {seq: a for seq, a in replies.items() if a["status"] == 200}
        applied = {}
        for s in trace["snaps"]:
            if "ack" in s:
                assert s["ack"]["tick"] <= s["tick"]
                applied.setdefault(s["ack"]["sequence"], s)
        inputs = inside(trace["inputs"])
        assert inputs and len(set(x["sequence"] for x in inputs)) == len(inputs)

        def latency(receipts):
            return distribution(receipts[x["sequence"]]["at"] - x["at"]
                                for x in inputs if x["sequence"] in receipts)

        network = result["after"][i].get("network")
        if network is not None:
            assert network["deltaSnapshots"] > 0
            if network["appliedSequence"] is not None:
                assert applied[network["appliedSequence"]]["ack"]["tick"] == network["appliedTick"]
            if network["acceptedSequence"] is not None:
                assert network["acceptedSequence"] in acks
            if any(network[k] is None for k in ("rttMs", "appliedMs", "tickHz", "fps",
                                                 "snapshotAgeMs", "snapshotGapMs", "inputSequence")):
                failures.append(f"{result['profile']} {team} incomplete telemetry")
        rejected = sum(x["sequence"] in replies and x["sequence"] not in acks for x in inputs)
        seen = inside(trace.get("seen", []))
        if trace.get("subscriptions") and trace["subscriptions"][0].get("flow"):
            assert seen
        metrics = dict(fps=1000*len(frames)/duration, frameGap=gaps(frames), seen=len(seen),
                       key=measure_keys(trace, truth, team, replies), sent=len(inputs),
                       inputHz=1000*len(inputs)/duration, snapshotHz=1000*len(snaps)/duration,
                       inputAge=distribution(x["at"]-reference[x["tick"]]["at"] for x in inputs if x["tick"] > 0),
                       http=sum(x["http"] for x in inputs), rejected=rejected, response=latency(replies),
                       endLag=inside(truth)[-1]["tick"]-snaps[-1]["tick"],
                       rtt=latency(acks), applied=latency(applied), snapGap=gaps(snaps), snapshots=len(snaps),
                       delta=sum(s["delta"] for s in snaps), chars=sum(s["chars"] for s in snaps),
                       snapAge=distribution(f["network"]["snapshotAgeMs"] for f in frames if "network" in f),
                       publishToBrowser=distribution(s["at"]-reference[s["tick"]]["at"] for s in snaps),
                       up=distribution(x["wait"] for x in chunks if x["up"]),
                       down=distribution(x["wait"] for x in chunks if not x["up"]),
                       downBytes=sum(x["size"] for x in chunks if not x["up"]),
                       stalls=sum(x["stall"] for x in chunks), closes=len(inside(trace["closed"])))
        summary[team] = metrics
        expected = sum(k["type"]=="keydown" for k in trace["keys"])
        if any(metrics["key"][k]["n"] != expected for k in ("eye", "hud", "release")):
            failures.append(f"{result['profile']} {team} missed motion")
        if metrics["key"]["restart"]["maximum"]:
            failures.append(f"{result['profile']} {team} movement after stop")
        if rejected:
            failures.append(f"{result['profile']} {team} rejected {rejected} inputs")
        print(team, "FPS", metrics["fps"], "RTT", metrics["rtt"], "eye", metrics["key"]["eye"], flush=True)
    if result["cut"]:
        cut, red = result["cut"], result["traces"][0]
        first, end = cut["start"], cut["end"]
        assert any(k["type"]=="keyup" and first < k["at"] < end for k in red["keys"])
        assert any(x["route"] == "/api/drive/ws" and first <= x["at"] < end for x in red["closed"])
        resumed = next(x for x in red["snaps"] if x["at"] >= end)
        draw = next(x for x in red["frames"] if x["at"] >= end and x["connected"] and x["tick"] >= resumed["tick"])
        until = next(x["at"] for x in red["keys"] if x["type"] == "keydown" and x["at"] > end)
        quiet = [r for r in truth if first <= r["at"] < until]
        assert any(any(r["red"]["move"]) for r in truth if first-160 < r["at"] < first)
        brake = next(r for r in quiet if not any(r["red"]["move"]))
        stale = [r["tick"] for r in quiet if r["tick"] > brake["tick"]
                 and (any(r["red"]["move"]) or r["red"]["fire"])]
        summary["recovery"] = dict(cut=end-first, brake=brake["at"]-first, stale=stale,
                                   snap=resumed["at"]-end, draw=draw["at"]-end,
                                   blueSnaps=sum(first <= s["at"] < resumed["at"] for s in result["traces"][1]["snaps"]))
        print(summary["recovery"], flush=True)
        if stale or not summary["recovery"]["blueSnaps"]:
            failures.append("cut recovery")
    (out / (result["profile"] + ".summary.json")).write_text(json.dumps(summary, indent=2), encoding="utf-8")
    return failures


if __name__ == "__main__":
    main()
