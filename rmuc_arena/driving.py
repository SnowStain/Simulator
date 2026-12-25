"""One real-time driver's seat, separate from the strategy broadcast."""
from dataclasses import dataclass, field
import asyncio
import math
import time
import uuid
from typing import Literal

from fastapi import HTTPException, WebSocket, WebSocketDisconnect
from pydantic import BaseModel, ConfigDict, Field, StrictInt, ValidationError

from . import seasons
from .engine import DT
from .models import normalize_team_lineup
from .robot_presets import preset_key
from .runner import PLAYER_COAST

PLAYER_INFANTRY = (305, 2733)
PLAYER_HEAVY = 2711
PLAYER_SENTRY = 2771
SENTRY_SKIN = "dogleg"
HEAVY_SKIN = "heavy-concept"


def roster_rules():
    """Only the driving garage is curated. Preserve all official slot numbers."""
    result = {"2027": seasons.summary()["2027"]}
    designs = seasons.config()["robot_designs"]
    for season, rules in result.items():
        infantry = [model for model in PLAYER_INFANTRY if model in rules["legal_models"]
                    and designs[str(model)]["role"] == "infantry"]
        rules["legal_models"] = [
            model for model in rules["legal_models"]
            if (designs[str(model)]["role"] != "infantry" or model in infantry)
            and (designs[str(model)]["role"] != "heavy" or model == PLAYER_HEAVY)
            and (designs[str(model)]["role"] != "sentry" or model == PLAYER_SENTRY)
        ]
        lineup = dict(rules["default_lineup"])
        lineup.update({"3": 2733, "4": 305})
        if rules["roles"].get("7") == "infantry":
            lineup["7"] = 305
        for slot, role in rules["roles"].items():
            if role == "heavy":
                lineup[slot] = PLAYER_HEAVY
            elif role == "sentry":
                lineup[slot] = PLAYER_SENTRY
            elif role == "infantry" and lineup[slot] not in infantry:
                lineup[slot] = infantry[0]
            elif role == "aerial":
                lineup[slot] = next((model for model in rules["legal_models"]
                                     if designs[str(model)].get("drone_count") == 2), lineup[slot])
        rules["default_lineup"] = normalize_team_lineup(lineup, season)
    return result


class PlayerRequest(BaseModel):
    """Original manual-control API, also used by existing clients."""
    model_config = ConfigDict(extra="forbid")
    team: Literal["red", "blue"]
    slot: int = Field(ge=1, le=64)
    action: dict | None = None
    assist: str | None = Field(default=None, max_length=32)


class DriveStart(BaseModel):
    model_config = ConfigDict(extra="forbid")
    season: Literal["2027"]
    team: Literal["red", "blue"]
    slot: StrictInt
    lineup: dict[str, StrictInt]
    red_skins: dict[str, str] = Field(default_factory=dict)
    blue_skins: dict[str, str] = Field(default_factory=dict)


class SeatMessage(BaseModel):
    model_config = ConfigDict(extra="forbid")
    match_id: str = Field(min_length=1, max_length=64)
    player_id: str = Field(min_length=1, max_length=64)
    sequence: StrictInt = Field(ge=1)


class InfantryProfile(BaseModel):
    model_config = ConfigDict(extra="forbid")
    chassis: Literal["hp", "power"]
    weapon: Literal["burst", "cooling"]


class DriveControl(SeatMessage):
    command: Literal["ready", "pause", "resume", "stop", "skip_prematch", "confirm_profile", "profile"]
    profile: InfantryProfile | Literal["melee", "ranged"] | None = None


class DriveInput(PlayerRequest, SeatMessage):
    slot: StrictInt
    tick: StrictInt = Field(ge=0)
    countdown: StrictInt | None = Field(default=None, ge=0)
    action: dict


class DriveArmor(SeatMessage):
    team: Literal["red", "blue"]
    slot: StrictInt
    tick: StrictInt = Field(ge=0)
    selection: dict


@dataclass
class LocalSeat:
    """Single local owner. This object never enters snapshots or replays."""
    team: str
    slot: int
    player_id: str = field(default_factory=lambda: uuid.uuid4().hex)
    sequence: int = 0
    armor_sequence: int = 0
    last_seen: float = field(default_factory=time.monotonic)
    outside: bool = False

    def check(self, message, tick):
        if message.player_id != self.player_id:
            raise HTTPException(409, "当前玩家没有该机位的控制权")
        # Steering and armor may arrive in either order. A pause, resume or stop
        # is a barrier for both streams, so neither can reinstate a held input.
        last = self.armor_sequence if isinstance(message, DriveArmor) else self.sequence
        if isinstance(message, DriveControl):
            last = max(last, self.armor_sequence)
        if message.sequence <= last:
            raise HTTPException(409, "驾驶指令已过期")
        if isinstance(message, (DriveInput, DriveArmor)):
            if (message.team, message.slot) != (self.team, self.slot):
                raise HTTPException(409, "驾驶机位不符")
            if not 0 <= tick - message.tick <= math.ceil(PLAYER_COAST / DT):
                raise HTTPException(409, "驾驶画面已过期")


def countdown_limit(seat, battle, distance):
    """Single-player house rule. The engine samples planar base distance at 120 Hz."""
    if distance > 5.0 and not seat.outside:
        battle.queue_referee({"kind": "red", "robot": f"{seat.team}-{seat.slot}",
                              "reason": "倒计时距己方基地超过 5 米"})
        seat.outside = True


def controllers(cards, driver, season):
    """Resolve the installed single-machine preset for each exact model and official slot."""
    lineup = normalize_team_lineup(driver["lineup"], season)
    paths = []
    for slot, model in lineup.items():
        entry = cards.get(preset_key(model, "balanced", season))
        if not entry or entry["robot"] != model or entry["role"] != seasons.roles(season)[int(slot)]:
            raise ValueError(f"{season} 赛季 {model} 型缺少对应的自动控制，请检查 examples 下的内置控制程序")
        paths.append(entry["path"])
    return {"red": paths, "blue": list(paths)}


def entry_profiles(season):
    config = seasons.config()
    profiles = config[config["seasons"][season]["rules_key"]]["profiles"]
    return {key: {model: levels[0] for model, levels in profiles[key].items()}
            for key in ("infantry_chassis", "infantry_weapon", "hero") if key in profiles}


def describe(metadata, driver):
    metadata.update(driver=driver, test_match=True, match_mode="standard", team_lineup=driver["lineup"])
    for team, entry in metadata["teams"].items():
        entry["display_name"] = "玩家队伍" if team == driver["team"] else "自动对手"
        if team == driver["team"]:
            index = seasons.slots(driver["season"]).index(driver["slot"])
            entry["cards"][index] = {"name": "本地玩家", "model": driver["lineup"][str(driver["slot"])], "version": ""}


async def accept_local(websocket: WebSocket):
    origin = websocket.headers.get("origin")
    allowed = {f"http://{websocket.headers.get('host')}", "http://127.0.0.1:5173", "http://localhost:5173"}
    if origin and origin not in allowed:
        await websocket.close(code=1008)
        return False
    await websocket.accept()
    return True


def register(app, room):
    def check_match(message):
        if (message.match_id != room.match_id or not room.busy or not room.seat or
                room.stopping or room.frame["status"] == "finished"):
            raise HTTPException(409, "本次驾驶已结束，请返回备战")
        room.seat.check(message, room.frame["tick"])
        room.seat.last_seen = time.monotonic()

    def require_running(message):
        check_match(message)
        if (room.waiting_for_scene or room.paused or room.prematch or not room.battle
                or room.frame["status"] != "running"):
            raise HTTPException(409, "比赛尚未开始或已暂停")

    @app.post("/api/drive/start")
    def start(request: DriveStart):
        if seasons.roles(request.season).get(request.slot) in (None, "aerial"):
            raise HTTPException(409, "请选择该赛季可驾驶的地面机位")
        options = {"map": seasons.map_of(request.season), "battle_settings": {},
                   "red_skins": request.red_skins, "blue_skins": request.blue_skins}
        try:
            lineup = normalize_team_lineup(request.lineup, request.season)
            allowed = roster_rules()[request.season]["legal_models"]
            if any(model not in allowed for model in lineup.values()):
                raise ValueError("单人步兵仅可选择 305、2733，重装仅可选择六轴快换重装，哨兵仅可选择狗腿哨兵")
            if PLAYER_HEAVY in lineup.values():
                for side in ("red_skins", "blue_skins"):
                    if options[side].get(str(PLAYER_HEAVY), HEAVY_SKIN) != HEAVY_SKIN:
                        raise ValueError("单人重装仅可使用六轴快换外观")
                    options[side][str(PLAYER_HEAVY)] = HEAVY_SKIN
            if PLAYER_SENTRY in lineup.values():
                for side in ("red_skins", "blue_skins"):
                    if options[side].get(str(PLAYER_SENTRY), SENTRY_SKIN) != SENTRY_SKIN:
                        raise ValueError("单人哨兵仅可使用狗腿哨兵")
                    options[side][str(PLAYER_SENTRY)] = SENTRY_SKIN
            # Mirrored teams have the same hardware. Apply the CAD default to
            # the opponent without replacing a driver's explicit appearance.
            if 305 in lineup.values():
                other = "blue_skins" if request.team == "red" else "red_skins"
                options[other].setdefault("305", "balance")
            with room.lock:
                match_id = room.start(options, driver={"season": request.season, "team": request.team,
                                                       "slot": request.slot, "lineup": lineup})
                return {"ok": True, "match_id": match_id, "player_id": room.seat.player_id}
        except (ValueError, RuntimeError) as exc:
            raise HTTPException(409, str(exc)) from exc

    @app.post("/api/drive/control")
    def control(request: DriveControl):
        with room.lock:
            check_match(request)
            room.seat.sequence = room.seat.armor_sequence = request.sequence
            stage = room.prematch and room.prematch["stage"]
            if request.command in ("skip_prematch", "confirm_profile", "profile"):
                if not room.battle or room.paused or room.battle.match.tick != 0:
                    raise HTTPException(409, "赛前阶段已结束或暂停")
                if stage != "self_check":
                    raise HTTPException(409, "自检已结束")
                elif room.prematch["lineup"]:
                    if request.command != "skip_prematch":
                        raise HTTPException(409, "请等阵容展示结束")
                    room.skip_prematch = True
                elif request.command == "skip_prematch":
                    raise HTTPException(409, "阵容展示已结束")
                else:
                    role = seasons.roles(room.driver["season"])[room.seat.slot]
                    if request.command == "confirm_profile":
                        if role in ("infantry", "hero") and room.battle.driver_profile is None:
                            raise HTTPException(409, "请先完成性能选择")
                        room.skip_prematch = True
                        return {"ok": True}
                    if role == "infantry" and isinstance(request.profile, InfantryProfile):
                        room.battle.driver_profile = request.profile.model_dump()
                    elif role == "hero" and isinstance(request.profile, str):
                        room.battle.driver_profile = request.profile
                    else:
                        raise HTTPException(409, "此机体不适用所选性能配置")
            elif request.command == "ready":
                room.waiting_for_scene = False
            elif request.command == "stop":
                room.stopping = True
                room.seat = None
                if room.battle:
                    room.battle.set_manual(room.driver["team"], room.driver["slot"], None)
            else:
                # Idempotent across repeated visibility changes and reconnects.
                room.paused = request.command == "pause"
                if room.paused and room.battle:
                    room.battle.set_manual(room.driver["team"], room.driver["slot"], None)
            room.advance_revision()
        return {"ok": True}

    @app.post("/api/drive/input")
    def send(request: DriveInput):
        with room.lock:
            if request.countdown is not None:
                check_match(request)
                if (room.paused or not room.battle or
                        not room.prematch or room.prematch["stage"] != "countdown" or
                        not 0 <= room.prematch["sample"] - request.countdown <= math.ceil(PLAYER_COAST / DT)):
                    raise HTTPException(409, "倒计时驾驶指令已过期")
            else:
                require_running(request)
            try:
                player = room.player_control(request.model_dump(include=set(PlayerRequest.model_fields)))
                room.seat.sequence = request.sequence
            except ValueError as exc:
                raise HTTPException(409, str(exc)) from exc
            return {"ok": True, "player": player}

    @app.websocket("/api/drive/input")
    async def steering(websocket: WebSocket):
        # Keep steering independent of snapshot writes. One reader applies
        # messages in wire order through exactly the same seat checks as POST.
        if not await accept_local(websocket):
            return
        try:
            while True:
                data = await websocket.receive_text()
                if len(data.encode("utf-8")) > 600000:
                    await websocket.close(code=1009)
                    return
                try:
                    request = DriveInput.model_validate_json(data)
                except ValidationError:
                    await websocket.send_json({"status": 422, "detail": "驾驶指令格式错误"})
                    continue
                reply = {"sequence": request.sequence, "status": 200}
                try:
                    await asyncio.to_thread(send, request)
                except HTTPException as exc:
                    reply.update(status=exc.status_code, detail=exc.detail)
                await websocket.send_json(reply)
        except (WebSocketDisconnect, ConnectionError):
            pass

    @app.post("/api/drive/armor")
    def armor(request: DriveArmor):
        with room.lock:
            require_running(request)
            if room.driver["season"] != "2027":
                raise HTTPException(409, "仅 2027 单人对局可操作自适应装甲")
            owner = room.seat
            try:
                result = room.battle.queue_armor(owner.team, owner.slot, request.selection)
            except ValueError as exc:
                raise HTTPException(409, str(exc)) from exc
            owner.armor_sequence = request.sequence
            return result
