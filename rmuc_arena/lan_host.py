"""Separate local control panel for a computer dedicated to hosting a match."""
from ipaddress import IPv4Address, IPv4Network
import socket
import secrets
from typing import Literal

from fastapi import FastAPI, HTTPException, Request, WebSocket
from pydantic import BaseModel, ConfigDict, Field, StrictInt
from fastapi.responses import FileResponse, JSONResponse, RedirectResponse
from fastapi.staticfiles import StaticFiles
from starlette.datastructures import Headers

from .custom_models import PLAYER_MODELS
from . import seasons


class RoleChoice(BaseModel):
    model_config = ConfigDict(extra="forbid")
    role: Literal["observer", "referee"]


class Ruling(BaseModel):
    model_config = ConfigDict(extra="forbid")
    match_id: str
    grant: str = Field(max_length=64, pattern=r"^[0-9a-f]*$")
    sequence: StrictInt = Field(ge=1)
    command: dict


def live_decision(room):
    return bool(room.busy and not (room.stopping or room.waiting_for_scene or room.paused or room.prematch)
                and room.battle and room.frame["status"] == "running" and room.frame["tick"] > 0)


def summary(room):
    if not room.match_id:
        return None
    frame = room.frame
    stats = {}
    for team in ("red", "blue"):
        row = frame["teams"][team]
        stats[team] = {k: row[k] for k in ("resources", "kills", "level_cap", "energy_units_left",
                                         "fortress_ammo", "fortress_capacity", "attack_damage")}
        stats[team].update(base=frame["bases"][team]["hp"], outpost=frame["outposts"][team]["hp"],
                           max_experience=seasons.config()["rulebook_2027"]["experience"]["thresholds"][row["level_cap"]-1])
    robots = [{k: r[k] for k in ("id", "team", "slot", "role", "hp", "max_hp", "level", "experience",
               "ammo", "heat", "max_heat", "cooling_rate", "buffer_energy_j", "alive", "weak", "red_card",
               "yellow_cards", "powered", "fpv_blocked_until", "power_cutoff_until", "invulnerable_until",
               "kills", "damage")} for r in frame["robots"]]
    for row, robot in zip(robots, frame["robots"]):
        if robot["role"] == "aerial":
            row["drones"] = [d["state"] for d in robot["drones"]]
    log = []
    if room.battle:
        with room.battle.referee_lock:
            records = room.battle.referee_log
            for index in range(max(0, len(records) - 30), len(records)):
                entry = records[index]
                # Battle.step records the result just before the room publishes its frame.
                if entry["tick"] is not None and entry["tick"] > frame["tick"]:
                    entry = dict(command=entry["command"], tick=None, events=[])
                log.append(dict(entry, index=index + 1))
    return dict(match_id=room.match_id, tick=frame["tick"], time=frame["time"], winner=frame["winner"],
                reason=frame["reason"], teams=stats, robots=robots, log=log, running=live_decision(room))


def private(ip):
    return any(ip in IPv4Network(cidr) for cidr in ("10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16"))


def addresses():
    return sorted({IPv4Address(entry[4][0]) for entry in
                   socket.getaddrinfo(socket.gethostname(), None, socket.AF_INET, socket.SOCK_STREAM)})


def panel_state(room, url):
    lobby = room.lobby
    lobby.expire()
    phase = room.prematch
    if not room.busy:
        stage = "备战"
    elif room.stopping or room.frame["status"] == "finished":
        stage = "正在保存回放"
    elif room.waiting_for_scene:
        stage = "等待场地加载"
    elif phase:
        stage = "开赛倒计时" if phase["stage"] == "countdown" else "阵容展示" if phase["lineup"] else "裁判系统自检"
    else:
        stage = "比赛中"
    members = {(m.team, m.slot): m for m in lobby.members.values()}
    frozen = {(p["team"], p["slot"]): p for p in room.driver["players"]} if room.busy else {}
    seats = []
    for team in ("red", "blue"):
        for slot in lobby.rules["slots"]:
            member = members.get((team, slot))
            past = frozen.get((team, slot))
            model = member.model if member else past["model"] if past else lobby.rules["default_lineup"][str(slot)]
            seats.append(dict(team=team, slot=slot, role=lobby.rules["roles"][str(slot)],
                              model=PLAYER_MODELS[str(model)]["name"],
                              name=member.name if member else past["name"] if past else None,
                              left=bool(past and not member), ready=bool(member and member.ready),
                              loaded=bool(member and member.loaded)))
    return dict(url=url, stage=stage, busy=room.busy, seats=seats,
                total=len(members), ready=sum(p.ready for p in members.values()),
                remaining=phase["remaining"] if phase else room.frame["remaining"] if room.busy else None,
                match=summary(room), error=room.error)


class DedicatedHost:
    """Dispatch by actual TCP endpoints. The public app never owns the host routes."""

    def __init__(self, app, room, lan_host, assets, stream):
        self.grant = None
        self.sequence = 0
        self.sequence_match = None
        self.app = app
        self.lan_host = lan_host
        self.local = {lan_host, *(str(ip) for ip in addresses())}
        self.panel = FastAPI(openapi_url=None, docs_url=None, redoc_url=None)

        @self.panel.get("/")
        def index():
            return FileResponse(assets / "host.html", headers={"Cache-Control": "no-store",
                                                               "X-Frame-Options": "DENY"})

        @self.panel.get("/api/host/state")
        def state(request: Request):
            with room.lock:
                port = request.url.port or (443 if request.url.scheme == "https" else 80)
                return JSONResponse(panel_state(room, f"{request.url.scheme}://{lan_host}:{port}/"),
                                    headers={"Cache-Control": "no-store"})

        @self.panel.post("/api/host/start")
        def start(request: Request):
            with room.lock:
                room.lobby.require_idle()
                room.lobby.start()
                return state(request)

        @self.panel.websocket("/api/host/watch")
        async def watch(websocket: WebSocket):
            await stream(websocket, room, observer=True)

        @self.panel.post("/api/host/role")
        def role(data: RoleChoice):
            with room.lock:
                self.grant = secrets.token_hex(32) if data.role == "referee" else None
                self.sequence = 0
                return JSONResponse({"grant": self.grant}, headers={"Cache-Control": "no-store"})

        @self.panel.post("/api/host/referee")
        def referee(data: Ruling):
            with room.lock:
                if not self.grant or not secrets.compare_digest(self.grant, data.grant):
                    raise HTTPException(403, "当前为只读状态，请由本机主持人选择裁判")
                if data.match_id != room.match_id or not live_decision(room):
                    raise HTTPException(409, "仅当前比赛正式进行时可操作")
                if data.match_id == self.sequence_match and data.sequence <= self.sequence:
                    raise HTTPException(409, "操作已提交，请核对裁判记录")
                with room.battle.referee_lock:
                    if room.battle.referee_log and room.battle.referee_log[-1]["tick"] is None:
                        raise HTTPException(409, "上一条操作正在等待裁判结果")
                try:
                    index = room.battle.queue_referee(data.command)
                except ValueError as exc:
                    raise HTTPException(409, str(exc)) from exc
                self.sequence_match = data.match_id
                self.sequence = data.sequence
                return {"queued": True, "index": index}

        if assets.exists():
            self.panel.mount("/", StaticFiles(directory=assets), name="panel_assets")

    async def __call__(self, scope, receive, send):
        if scope["type"] not in ("http", "websocket"):
            return await self.app(scope, receive, send)
        peer, server = scope.get("client"), scope.get("server")
        http = scope["type"] == "http"
        path = scope["path"]
        if peer and server:
            try:
                loopback = IPv4Address(peer[0]).is_loopback
            except ValueError:
                loopback = None
            local = loopback is not False or peer[0] in self.local
            secure = scope["scheme"] in ("https", "wss")
            scheme = "https" if secure else "http"
            if server[0] == "127.0.0.1":
                authority = "127.0.0.1" if server[1] == (443 if secure else 80) else f"127.0.0.1:{server[1]}"
                headers = Headers(scope=scope)
                if loopback and headers.get("host") == authority:
                    if not http and path == "/api/host/watch":
                        return await self.panel(scope, receive, send)
                    if not http:
                        await send({"type": "websocket.close", "code": 1008})
                        return
                    read = scope["method"] == "GET" and (
                        path in ("/", "/api/host/state", "/favicon.svg") or
                        path.startswith("/assets/"))
                    change = (scope["method"] == "POST" and path in (
                              "/api/host/start", "/api/host/role", "/api/host/referee")
                              and headers.get("origin") == f"{scheme}://{authority}"
                              and headers.get("content-type") == "application/json"
                              and not headers.get("transfer-encoding")
                              and headers.get("content-length", "").isdigit()
                              and len(headers["content-length"]) <= 5
                              and 0 < int(headers["content-length"]) <= 8192)
                    if read or change:
                        return await self.panel(scope, receive, send)
            elif local:
                if http and scope["method"] == "GET" and path == "/":
                    return await RedirectResponse(f"{scheme}://127.0.0.1:{server[1]}/")(scope, receive, send)
            elif (server[0] == self.lan_host and path not in ("/host.html", "/api/lan/start")
                  and not path.startswith("/api/host/")):
                return await self.app(scope, receive, send)
        if not http:
            await send({"type": "websocket.close", "code": 1008})
            return
        await JSONResponse({"detail": "专职主持与操作手须使用不同电脑"}, status_code=403)(scope, receive, send)
