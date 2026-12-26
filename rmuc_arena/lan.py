"""One authoritative, in-memory LAN lobby per simulation process."""
from collections import deque
from dataclasses import dataclass
import json
import math
import time
from typing import Literal

from fastapi import HTTPException
from pydantic import BaseModel, ConfigDict, Field, StrictBool, StrictInt

from . import driving, seasons
from .engine import DT


@dataclass
class Member(driving.LocalSeat):
    name: str = ""
    model: int = 0
    ready: bool = False
    loaded: bool = False
    skipped: bool = False
    confirmed: bool = False
    suspended: bool = False
    subscription: object | None = None
    disconnected: bool = False

    def public(self):
        return dict(team=self.team, slot=self.slot, name=self.name, model=self.model)


class Identity(BaseModel):
    model_config = ConfigDict(extra="forbid")
    player_id: str = Field(min_length=1, max_length=64)


class Poll(Identity):
    player_id: str | None = Field(default=None, min_length=1, max_length=64)


class Join(Poll):
    name: str = Field(min_length=1, max_length=16)
    team: Literal["red", "blue"]
    slot: StrictInt
    model: StrictInt


class Ready(Identity):
    ready: StrictBool


class Subscription(Identity):
    match_id: str = Field(min_length=1, max_length=64)
    compact: StrictBool = False
    flow: StrictBool = False


class SnapshotReceipt(BaseModel):
    model_config = ConfigDict(extra="forbid")
    seen: StrictInt = Field(ge=0)


class SnapshotWindow:
    """Independent browser consumption feedback, in authoritative tick units."""

    def __init__(self):
        self.pending = {}
        self.limit = 1
        self.samples = deque(maxlen=32)
        self.previous = None
        self.regular_rtt = None
        self.probe_after = 0.
        self.recover_at = None

    def received(self, revision, now):
        sent = self.pending.get(revision)
        if sent is None:
            return False
        for key in tuple(self.pending):
            if key <= revision:
                del self.pending[key]
        delay = now - sent
        self.samples.append(delay)
        baseline = min(self.samples)
        # RTT is pipeline depth, not evidence of a slow reader. A 180 ms
        # path needs four ticks in flight, plus one for scheduling variation.
        target = min(6, max(2, math.ceil(baseline / DT) + 1))
        if self.previous is not None:
            start, end = self.previous
            delivery_gap, send_gap = now - end, sent - start
            growth = delivery_gap - send_gap
            # Congestion increases residence time between consecutive
            # samples. A pause in *production* stretches both gaps equally.
            regular = 0 < delivery_gap < DT * 1.5 and abs(growth) < DT * .65
            if regular:
                self.regular_rtt = delay
            if self.limit == 1 and regular:
                # Adjacent packets still arrive a tick apart despite a common
                # RTT increase. Reopen the pipeline without waiting for the old floor.
                self.limit, self.recover_at = 2, None
                self.probe_after = 0.
            elif (delivery_gap > DT * 1.55 and growth > DT * .75 and delay > baseline + DT * .75):
                self.limit = max(1, self.limit // 2)
                if self.limit == 1 and self.recover_at is None:
                    # Retain the uncongested floor even when a sustained slow
                    # reader has displaced every good sample in the rolling window.
                    floor = self.regular_rtt if self.regular_rtt is not None else DT * 1.65
                    self.recover_at = min(baseline, floor) + DT * .65
                self.probe_after = now + .45
            elif now >= self.probe_after:
                if self.limit == 1:
                    if delay <= self.recover_at:
                        self.limit = 2
                        self.recover_at = None
                elif regular:
                    # A route change can shift the whole delay distribution.
                    # Rebase only after a run of stable acknowledgements.
                    recent = list(self.samples)[-4:]
                    if len(recent) == 4 and min(recent) > baseline + DT and max(recent)-min(recent) < DT:
                        self.samples.clear()
                        self.samples.extend(recent)
                    self.limit = min(target, self.limit + 1)
        else:
            self.limit = 2
        self.previous = sent, now
        return True


def frame_delta(base, frame):
    """Lossless top-level and per-robot changes. A shape change forces a full frame."""
    if base.keys() != frame.keys() or len(base["robots"]) != len(frame["robots"]):
        return None
    patches = []
    for old, new in zip(base["robots"], frame["robots"]):
        if old["id"] != new["id"]:
            return None
        if old.keys() != new.keys():
            patches.append({"replace": new})
        else:
            patches.append({"patch": {k: v for k, v in new.items() if v != old[k]}})
    delta = {k: v for k, v in frame.items() if k != "robots" and v != base[k]}
    delta["robots"] = patches
    return delta


class Lobby:
    """All mutations, including expiry and match start, run under the room lock."""

    def __init__(self, room, dedicated=False):
        self.room = room
        self.dedicated = dedicated
        self.members: dict[str, Member] = {}
        self.rules = driving.roster_rules()["2027"]
        self.started = 0.
        self._history = {}
        self._packets = {}
        self._revision = None

    def encode_live(self, state, since, baseline=None):
        """Share each event window only within one radar audience. Receipts stay private."""
        public = state.copy()
        audience = public.pop("radar_side", None)
        ack = public.pop("input_ack", None)
        current = public["frame"]
        identity = (public["match_id"], public["revision"])
        if self._revision != identity:
            self._packets.clear()
            self._revision = identity
        if (*identity, audience) not in self._history:
            self._history[(*identity, audience)] = current, public["metadata"]
            # A 6 Hz consumer on the 20 Hz clock skips 3 or 4 ticks, and a
            # control event can also advance the revision between ticks.
            if len(self._history) > 30:
                del self._history[next(iter(self._history))]
        previous = self._history.get((public["match_id"], baseline, audience))
        # A newly disqualified seat may have received an authorized baseline,
        # even if a different seat was already disqualified at that revision.
        if (audience is None or not previous or previous[0]["tick"] != since or not public["busy"] or
                not 0 < current["tick"] - since <= 7 or current["tick"] // 40 != since // 40 or
                previous[1] is not public["metadata"]):
            baseline = None
        key = (since, baseline, audience)
        if key not in self._packets:
            if baseline is not None:
                patch = frame_delta(previous[0], current)
                if patch is not None:
                    public.pop("metadata")
                    public["frame"] = patch
                    public["base_revision"] = baseline
            self._packets[key] = json.dumps(public, ensure_ascii=False, separators=(",", ":"))
        # Different sides can receive different snapshots of the same revision.
        prefix = '{"type":"snapshot",'
        if ack:
            prefix += '"input_ack":' + json.dumps(ack, separators=(",", ":")) + ','
        return prefix + '"state":' + self._packets[key] + '}'

    def member(self, player_id):
        seat = self.members.get(player_id)
        if seat is None:
            raise HTTPException(409, "机位已释放，请重新加入")
        seat.last_seen = time.monotonic()
        return seat

    def expire(self):
        now = time.monotonic()
        for seat in list(self.members.values()):
            if now - seat.last_seen > 45 or (
                self.room.busy and not seat.loaded and now - self.started > 90
            ):
                self.leave(seat)

    def leave(self, seat):
        del self.members[seat.player_id]
        if self.room.busy:
            if self.room.battle:
                self.room.battle.set_manual(seat.team, seat.slot, None)
            if not self.members:
                self.room.stopping = True
            self.check_stage()
            self.room.advance_revision()

    def check_stage(self):
        players = self.members.values()
        if all(p.loaded for p in players):
            self.room.waiting_for_scene = False
        stage = self.room.prematch
        if stage and stage["stage"] == "self_check":
            self.room.skip_prematch = all(p.skipped if stage["lineup"] else p.confirmed for p in players)

    def require_idle(self):
        self.expire()
        if self.room.busy:
            raise HTTPException(409, "本局已开始，请等下一局")

    def join(self, data):
        self.require_idle()
        name = data.name.strip()
        if not name or not name.isprintable():
            raise HTTPException(409, "请输入有效昵称")
        if data.slot not in self.rules["slots"] or data.model not in self.rules["legal_models"]:
            raise HTTPException(409, "无效机位或型号")
        if seasons.config()["robot_designs"][str(data.model)]["role"] != self.rules["roles"][str(data.slot)]:
            raise HTTPException(409, "机体与机位不符")
        for key, other in self.members.items():
            if key != data.player_id and (data.team, data.slot) == (other.team, other.slot):
                raise HTTPException(409, "机位已被占用")
        if data.player_id:
            seat = self.member(data.player_id)
            seat.team, seat.slot = data.team, data.slot
        else:
            seat = Member(data.team, data.slot)
            self.members[seat.player_id] = seat
        seat.name, seat.model, seat.ready = name, data.model, False
        return seat

    def start(self, seat=None):
        first = next(iter(self.members.values()), None)
        if first is None:
            raise HTTPException(409, "请先等玩家加入")
        if (self.dedicated and seat is not None) or (not self.dedicated and seat is not first):
            raise HTTPException(409, "仅房主可以开始比赛")
        # Deployment still needs a real primary driver for legacy replay metadata.
        seat = first
        if not all(p.ready for p in self.members.values()):
            raise HTTPException(409, "请等待所有玩家准备")
        lineups = {team: dict(self.rules["default_lineup"]) for team in ("red", "blue")}
        for p in self.members.values():
            lineups[p.team][str(p.slot)] = p.model
        skins = {team: {"305": "balance"} if 305 in lineup.values() else {}
                 for team, lineup in lineups.items()}
        opponent = "blue" if seat.team == "red" else "red"
        try:
            options, driver = driving.deployment(driving.DriveStart(
                season="2027", team=seat.team, slot=seat.slot, lineup=lineups[seat.team],
                opponent_lineup=lineups[opponent], red_skins=skins["red"], blue_skins=skins["blue"]))
            driver["players"] = [p.public() for p in self.members.values()]
            for p in self.members.values():
                driver["modes"][p.team][str(p.slot)] = "player"
            self.room.start(options, driver=driver)
        except (ValueError, RuntimeError) as exc:
            raise HTTPException(409, str(exc)) from exc
        self.started = time.monotonic()
        for p in self.members.values():
            p.last_seen = self.started

    def snapshot(self, seat):
        host = None if self.dedicated else next(iter(self.members.values()), None)
        result = dict(busy=self.room.busy, dedicated=self.dedicated, players=[dict(p.public(), ready=p.ready, host=p is host)
                      for p in self.members.values()], you=seat.public() if seat else None)
        if seat and self.room.busy and not self.room.stopping:
            # The roster used by the client stays fixed even after a player leaves.
            result["match"] = dict(match_id=self.room.match_id, sequence=max(seat.sequence, seat.armor_sequence),
                                   players=self.room.driver["players"])
        return result


def register(app, room):
    lobby = room.lobby

    @app.post("/api/lan/state")
    def state(data: Poll):
        with room.lock:
            lobby.expire()
            return lobby.snapshot(lobby.member(data.player_id) if data.player_id else None)

    @app.post("/api/lan/join")
    def join(data: Join):
        with room.lock:
            seat = lobby.join(data)
            return dict(lobby.snapshot(seat), player_id=seat.player_id)

    @app.post("/api/lan/ready")
    def ready(data: Ready):
        with room.lock:
            lobby.require_idle()
            seat = lobby.member(data.player_id)
            seat.ready = data.ready
            return lobby.snapshot(seat)

    @app.post("/api/lan/leave")
    def leave(data: Identity):
        with room.lock:
            lobby.require_idle()
            lobby.leave(lobby.member(data.player_id))
            return lobby.snapshot(None)

    if lobby.dedicated:
        return

    @app.post("/api/lan/start")
    def start(data: Identity):
        with room.lock:
            lobby.require_idle()
            seat = lobby.member(data.player_id)
            lobby.start(seat)
            return lobby.snapshot(seat)
