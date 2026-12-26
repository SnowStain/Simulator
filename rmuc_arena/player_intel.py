"""Seat-side RMUC 2027 radar relay. Never mutate a referee frame or a replay."""
from math import floor, pi, sqrt

OTHER = {"red": "blue", "blue": "red"}
GROUND = (1, 3, 4, 7)


def _regen(frame, robot, rules):
    # Match supply_heal_rate and the retained card contacts in season2027.rs.
    team, now = robot["team"], frame["time"]
    if not robot["alive"] or robot["weak"]:
        return 0
    contacts = robot["zone_contacts"]
    supply = f"{team}_supply" in contacts
    if not supply and not any(k in contacts and p["kind"] == "outpost" and
                              p["controller"] == team and p["control"] == "full"
                              for k, p in frame["positions"].items()):
        return 0
    h, base = rules["heal"], frame["bases"][team]
    late = now >= h["late_start_s"] and now - max(robot["last_shot_time"], robot["last_damage_time"]) >= h["disengage_s"] - 1e-8
    rate = h["late_disengaged_supply_ratio_per_s"] if late else h["supply_ratio_per_s"]
    scale = max(.05, 1 - max(0, base["max_hp"] - base["hp"]) / rules["logistics"]["base_loss_divisor_hp"])
    return floor(100 * rate * scale * (1 if supply else h["outpost_ratio_of_supply"]) + .5)


def _report(frame, robot, sample, rules):
    # Tables 1-41 .. 1-45. Fill only protocol fields missing from the engine's
    # wire summary, at the same sampling instant, after checking the receiver.
    if not sample or robot["slot"] not in GROUND or robot["role"] == "aerial":
        return None
    if robot["red_card"]:
        return {"hp": 0}
    team = robot["team"]
    reserve = 0
    if (robot["alive"] and not robot["weak"] and
            frame["positions"][f"{team}_outpost"]["controller"] != team and
            robot["id"] in frame["zones"][f"{team}_fortress"]["occupants"]):
        cost = rules["buffs"]["fortress"]["heavy_reserve_per_42mm"] if robot["role"] == "heavy" else 1
        reserve = frame["teams"][team]["fortress_ammo"] // cost
    invincible = sample["invulnerable"]
    state = "down" if not robot["alive"] else ("weak" if robot["weak"] else "immune") if invincible else "alive"
    data = dict(hp=max(0, sample["hp"]), ammo=sample["ammo"] + reserve, state=state,
                attack=sample["attack"], defense=sample["defense"], vulnerability=sample["vulnerability"],
                cooling=round(max(robot["cooling_rate"] * (sample["cooling"] - 1), robot["cooling_bonus"])),
                regen=_regen(frame, robot, rules))
    if robot["alive"]:
        data["point"] = [round(sample["x"], 2), round(sample["y"], 2)]
    if robot["slot"] == 7:
        data.update(posture=robot["posture"], enhanced=robot.get("posture_enhanced", False))
    return data


def _zones(frame, enemy, active):
    # 0x0A04. A control-dependent card outside the transmitter's authority
    # must be omitted, not reported as an inactive card.
    result = []
    for zone in frame["arena"]["zones"]:
        key, kind, owner = zone["id"], zone["kind"], zone["owner"]
        if key not in active:
            continue
        if kind in ("supply", "high_point"):
            allowed = owner == enemy
        elif kind in ("base", "fortress", "outpost", "central"):
            position = "base" if kind in ("base", "fortress") else "outpost"
            allowed = frame["positions"][f"{owner}_{position}"]["controller"] == enemy
        else:
            allowed = kind in ("highland", "road", "tunnel")
        if allowed:
            # Table 1-44 reports one road crossing bit per side, although
            # each simulated road contains two separate detection cards.
            if kind == "road":
                key = {"red_road_0": "red_road", "red_road_1": "red_road",
                       "blue_road_0": "blue_road", "blue_road_1": "blue_road"}[key]
            if key not in result:
                result.append(key)
    return result


def _wave(frame, team, raw, rules):
    enemy = OTHER[team]
    reports = {}
    for robot in frame["robots"]:
        if robot["team"] == enemy:
            row = _report(frame, robot, raw["robots"].get(robot["id"]), rules)
            if row is not None:
                reports[robot["id"]] = row
    result = dict(tick=frame["tick"], robots=reports, coins=raw["coins"], total=raw["total"],
                  zones=_zones(frame, enemy, raw["zones"]),
                  control={key: p["control"] for key, p in frame["positions"].items()
                           if p["controller"] == enemy and p["kind"] in ("base", "outpost")})
    armor = frame["adaptive_armor"]
    side = armor["teams"][enemy]
    if side["center_mm"] is not None and side["fraction"]:
        w, h = armor["size_mm"]
        result["armor"] = dict(center_mm=side["center_mm"], radius_mm=round(sqrt(w*h*side["fraction"]/pi)))
    # §5.2 provides only impact location and region to the attacking team.
    hit = raw.get("hit")
    if hit and hit["armor"]["owner"] == enemy:
        result["hit"] = dict(tick=hit["tick"], point_mm=hit["armor"]["point_mm"], region=hit["armor"]["region"])
    return result


class RadarRelay:
    """One sample per side every two 20 Hz ticks, shared by that side's seats."""
    def __init__(self, rules):
        self.rules = rules
        self.samples = {}
        self.stations = {}

    def publish(self, frame):
        tick = frame["tick"]
        if tick == 0:
            self.samples.clear()
        self.stations = {}
        # The engine retains the old measurement until respawn. It must no
        # longer appear as a live optical target when the chassis is down.
        active = {r["id"] for r in frame["robots"] if r["alive"] and not r["red_card"] and r["slot"] in GROUND}
        for team, station in frame.get("radar", {}).items():
            online = station["online"] and not station["sent_off"]
            wave = station.get("wave") if online and tick and frame["status"] == "running" else None
            if not wave:
                self.samples.pop(team, None)
            elif tick % 2 == 0:
                self.samples[team] = _wave(frame, team, wave, self.rules)
            sample = self.samples.get(team)
            if sample and not 0 <= tick - sample["tick"] <= 1:
                self.samples.pop(team, None)
            # Neither raw station credentials nor the opponent's station or
            # referee-only progress counters belong on the driver channel.
            status = {k: station[k] for k in ("online", "sent_off", "level", "blocked", "double",
                                               "used", "until", "seconds", "automatic")}
            tracks = {}
            if online:
                for key, track in station["tracks"].items():
                    if key not in active:
                        continue
                    tracks[key] = dict(point=track["point"], marked=track["marked"],
                                       vulnerability=track["vulnerability"])
            self.stations[team] = dict(status, tracks=tracks, wave=self.samples.get(team))

    def project(self, state, seat):
        frame = state["frame"]
        team = seat.team if seat else None
        receiving = team and any(r["team"] == team and r["slot"] == seat.slot and not r["red_card"]
                                 for r in frame["robots"])
        audience = team if receiving else None
        # LAN caches use the audience of the projection, never the driver's ID.
        state["radar_side"] = audience
        radar = {audience: self.stations[audience]} if audience in self.stations else {}
        view = dict(frame, radar=radar)
        if armor := frame.get("adaptive_armor"):
            view["adaptive_armor"] = dict(armor, pilot=audience, teams={team: armor["teams"][team]} if receiving else {})

        def visible(events):
            result = []
            for event in events:
                if event["type"] in ("armor_selected", "radar_wave", "radar_double"):
                    if not receiving or event.get("team") != team:
                        continue
                # Only the sampled wave carries details of opposing armor.
                # Retain the event for damage feedback and kill attribution.
                if "armor" in event and event["armor"]["owner"] != audience:
                    event = {k: v for k, v in event.items() if k != "armor"}
                result.append(event)
            return result

        state["events"] = visible(state["events"])
        view["events"] = visible(frame["events"])
        state["frame"] = view
