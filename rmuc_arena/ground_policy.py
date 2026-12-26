"""RMUC 2027 infantry and sentry. Each seat decides from its own observation."""
import math

if __package__:
    from . import sdk
    from .terrain_routes import drive, local, wrap, xy
else:
    import sdk
    from terrain_routes import drive, local, wrap, xy


# Points on the long central RFID strips, and firing positions on both
# sides of the assembly island. Local coordinates face the opponent.
HOME = ((10.8, 6.25), (10.8, 9.35), (10.8, 7.65))
AWAY = ((17.2, 5.65), (17.2, 8.75), (17.2, 7.15))
SCREEN = ((12.25, 4.85), (12.2, 10.3), (10.8, 7.5))
SUPPORT = ((15.35, 10.1), (16.1, 4.65), (13.85, 4.8))
SIEGE = ((19.85, 5.45), (20.05, 9.4), (22.25, 6.1))


def _covered(obs, robot, position):
    return any(r["alive"] and not r["weak"] and r["slot"] != robot["slot"]
               and any(r["id"] in obs["zones"][z]["occupants"] for z in position["zones"])
               for r in obs["robots"])


def _resupply(obs, r, state, fields):
    team, now = r["team"], obs["time"]
    economy = obs["teams"][team]
    at_shop = any(z in r["last_raw_zones"] for z in (f"{team}_base", f"{team}_supply", f"{team}_high_point"))
    for side in ("red", "blue"):
        key = f"{side}_outpost"
        pos = obs["positions"][key]
        if pos["controller"] == team and pos["control"] == "full" and key in r["last_raw_zones"]:
            at_shop = True
    hp = r["hp"]/r["max_hp"]
    # Instant revival clears weakness on a timer. Normal revival requires
    # reaching a friendly card. Do not U-turn for a timer that is about to expire.
    state["heal"] = (r["weak"] and "weak_until" not in r) or hp < (.78 if state.get("heal") else .29)
    if r["weak"]:
        return state["heal"]
    if state["heal"] and not at_shop:
        return True
    if r["role"] == "sentry":
        interval = sdk.RULES_2027["sentry"]["supply_grant"]["interval_s"]
        due = int(now/interval) > r.get("supply_grants_taken", 0)
        home = obs["positions"][f"{team}_outpost"]
        relieved = home["control"] == "full" and home["controller"] == team or _covered(obs, r, home)
        return state["heal"] or (due and (r["ammo"] == 0 or (r["ammo"] < 45 and relieved)))
    if r["ammo"] >= 25 or r["pending_ammo"]:
        return state["heal"]
    prices = sdk.RULES_2027["economy"]["ammo"]["17mm"]
    left = prices["team_purchase_cap"]-economy["purchased_17"]
    coins = economy["resources"]
    if left < prices["local_batch"]:
        return state["heal"]
    if at_shop:
        batches = min(left, 150)//prices["local_batch"]
        batches = min(batches, int(coins//prices["local_cost"]))
        if batches:
            fields["buy_ammo"] = {"amount": batches*prices["local_batch"], "remote": False}
    elif (now-max(r["last_damage_time"], r["last_shot_time"]) >= 6.1
          and coins >= prices["remote_cost"] + 150 and left >= prices["remote_batch"]):
        fields["buy_ammo"] = {"amount": prices["remote_batch"], "remote": True}
    elif not r["ammo"]:
        return True
    return state["heal"]


def _mission(obs, r, enemies, supply):
    team = obs["team"]
    other = "blue" if team == "red" else "red"
    home = obs["positions"][f"{team}_outpost"]
    away = obs["positions"][f"{other}_outpost"]
    base = obs["positions"][f"{team}_base"]
    enemy_base = obs["bases"][other]
    secure = home["controller"] == team and home["control"] == "full" and other not in home["active"]
    captured = away["controller"] == team
    sentry = r["role"] == "sentry"
    ready = [mate for mate in obs["robots"] if mate["alive"] and not mate["weak"]
             and mate["hp"] >= .29*mate["max_hp"]]
    # Folding infantry can arrive behind the enemy post. Keep the jumper free to
    # switch flanks or leave the highland for the fortress.
    infantry = sorted((m for m in ready if m["role"] == "infantry"),
                      key=lambda m: (not m["transform_allowed"], m["slot"]))
    point = not infantry or infantry[0]["slot"] == r["slot"]
    alone = len(infantry) < 2
    fortress = sdk.RULES_2027["buffs"]["fortress"]
    if (not sentry and r["fortress_hold"] > 0 and not enemy_base["armor_open"] and
            obs["time"]-r["fortress_last_contact"] <= fortress["enemy_timer_retention_s"]):
        return "open", ((21.429, 7.5),)
    if supply:
        return "recover", ((2.1, 12.48),) if sentry else ((1.65, 13.45),)
    if other in base["active"] or base["controller"] != team:
        if sentry or not point or alone:
            return "base", ((6.571, 7.5), (4.15, 6.0), (4.15, 9.0))
    if not secure and (sentry or ((not point or alone) and not _covered(obs, r, home))):
        return "recover_post", HOME
    if sentry:
        if any(local(obs["arena"], team, *xy(e))[0] < 12 for e in enemies):
            return "intercept", HOME
        if captured and _covered(obs, r, away):
            return "support", SCREEN
        return "screen", HOME + SCREEN[:2]
    if (captured and obs["time"] >= fortress["enemy_activation_after_s"]
            and not enemy_base["armor_open"] and (alone or not point)):
        return "open", ((21.429, 7.5),)
    if not secure and not any(m["role"] == "sentry" for m in ready) and not _covered(obs, r, home):
        return "recover_post", HOME
    if enemy_base["armor_open"] and captured and (not point or _covered(obs, r, away)):
        return "siege", SIEGE
    target = local(obs["arena"], team, *AWAY[2])
    # Take over from a delayed teammate only when we have a clear lead.
    relieve = (not point and not _covered(obs, r, away) and obs["time"] > 22 and
               math.dist(xy(r), target)+2.5 < math.dist(xy(infantry[0]), target))
    if point or relieve:
        return ("hold" if captured else "capture"), AWAY
    if not secure and any(m["role"] == "heavy" and (
            m["carried_units"] or any(v is not None for v in (m.get("dual_cargo") or {}).get("hands", ()))
            or (m.get("unit_pickup") or {}).get("stage") == "carrying") for m in ready):
        return "escort", SCREEN
    return "flank", SUPPORT


def _objective(obs, r, state, job, points, enemies):
    now, team = obs["time"], obs["team"]
    # Hysteresis keeps a one-frame sighting from reversing the route. Critical
    # orders interrupt immediately. Dwell starts on arrival, not at dispatch.
    if "goal" in state:
        gap = math.dist(xy(r), state["goal"])
        if gap <= .45:
            state.setdefault("arrived", now)
        arrived = state.get("arrived", now)
        if state["job"] == job and (len(points) == 1 or (
                now-arrived < (2.6 if enemies else 4.8) and now-state["sent"] < 19)):
            return state["goal"]
        if (job not in ("recover", "open", "base", "recover_post") and
                state["job"] not in ("recover", "open") and now-state["sent"] < 2):
            return state["goal"]
    allies = [xy(m) for m in obs["robots"] if m["alive"] and m["role"] != "aerial" and m["id"] != r["id"]]
    recent = state.setdefault("recent", [])
    def score(index):
        p = local(obs["arena"], team, *points[index])
        crowd = sum(max(0., 2-math.dist(p, a)) for a in allies)
        standoff = min((math.dist(p, xy(e)) for e in enemies), default=4.)
        exposure = abs(standoff-4.) if enemies else 0.
        repeat = sum((k+1)*3 for k, q in enumerate(recent) if math.dist(p, q) < .7)
        return repeat + 3*crowd + .4*exposure + .18*math.dist(xy(r), p) + .28*index
    index = min(range(len(points)), key=score)
    goal = local(obs["arena"], team, *points[index])
    state.update(job=job, goal=goal, sent=now, recent=(recent+[goal])[-3:])
    state.pop("arrived", None)
    return goal


def _weapon(obs, r, enemies, goal, fields):
    team = r["team"]
    other = "blue" if team == "red" else "red"
    target = None
    for foe in sorted(enemies, key=lambda e: sdk.distance(r, e) + 2*e["hp"]/e["max_hp"]):
        if sdk.distance(r, foe) <= 9.5:
            target = sdk.intercept(r, foe)
            break
    if not target:
        for drone in obs["enemy_drones"]:
            if drone["state"] == "flying" and math.hypot(drone["vx"], drone["vy"]) < 2.5 and sdk.distance(r, drone) < 5:
                target = dict(drone, aim_z=drone["z"])
                break
    if not target and r["ammo"] > 18:
        post = obs["positions"][f"{other}_outpost"]
        base = obs["bases"][other]
        if (post["controller"] != other or post["control"] != "full") and sdk.distance(r, base) <= 9:
            target = dict(base, kind="base")
        else:
            for side in (other, team):
                tower = obs["outposts"][side]
                if tower["owner"] != team and tower["hp"] > 0 and sdk.distance(r, tower) <= 7:
                    target = dict(tower, kind="outpost")
                    break
    if target is None:
        look = goal if math.dist(xy(r), goal) > 1 else xy(obs["bases"][other])
        fields["aim"] = math.atan2(look[1]-r["y"], look[0]-r["x"])
        return False
    aim, pitch = sdk.aim_at(r, target), sdk.aim_pitch(r, target)
    fields.update(aim=aim, pitch=pitch, fire=(
        sdk.can_fire(r) and r["heat"]+20 <= r["max_heat"] and sdk.ballistic_reachable(r, target)
        and abs(wrap(aim-r["aim"])) < .085 and abs(pitch-r["pitch"]) < .075
        and not fields.get("transform") and not fields.get("jump") and r["upright"] > .92))
    return True


def _decide(obs, r, state):
    now = obs["time"]
    if not r["alive"] or r["red_card"]:
        state.clear()
        cost = sdk.instant_revive_cost(r, now)
        return sdk.action(revive=not r["red_card"] and now < 330 and obs["teams"][r["team"]]["resources"] >= cost+200)
    fields = {}
    if obs["tick"] == 0 and r["role"] == "infantry":
        fields["profile"] = {"chassis": r["chassis_profile"], "weapon": r["weapon_profile"]}
    enemies = [e for e in obs["enemies"] if e["role"] != "aerial" and e["alive"]
               and e["targetable"] and not e["invulnerable"]]
    supply = _resupply(obs, r, state, fields)
    job, points = _mission(obs, r, enemies, supply)
    goal = _objective(obs, r, state, job, points, enemies)
    if r["role"] == "infantry" and now < 1.2:
        return sdk.action(**fields)
    if r["slot"] == 4 and now < 3 and any(
            m["role"] == "heavy" and sdk.distance(m, r) < 1.6 and
            local(obs["arena"], r["team"], *xy(m))[1] < 9.55 for m in obs["robots"]):
        return sdk.action(**fields)
    nav = state.setdefault("nav", {})
    fields.update(drive(r, goal, obs["arena"], nav, now, obs["robots"]))
    firing = _weapon(obs, r, enemies, goal, fields)
    if r["role"] == "sentry" and now >= r.get("posture_ready_at", 0):
        wounded = now-r["last_damage_time"] < 2 and r["hp"] < .5*r["max_hp"]
        if "cross" in nav or math.dist(xy(r), goal) > 4:
            posture = "move"
        elif wounded:
            posture = "defense"
        elif firing:
            posture = "attack"
        else:
            posture = "move"
        enhanced = posture == "defense" and r["hp"] < .3*r["max_hp"]
        if posture != r["posture"] or enhanced != r.get("posture_enhanced", False):
            fields.update(posture=posture, posture_enhanced=enhanced)
    return sdk.action(**fields)


def act(obs, state):
    state = state or {}
    commands = {}
    for r in obs["robots"]:
        slot = str(r["slot"])
        if slot in obs["controlled_ids"]:
            commands[slot] = _decide(obs, r, state.setdefault(slot, {}))
    return commands, state
