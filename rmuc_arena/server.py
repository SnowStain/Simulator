"""FastAPI control plane with WebSocket broadcasts and durable match records."""
from .strategy_sources import bundled_examples, bundled_manifests
import asyncio
from contextlib import asynccontextmanager
import copy
import json
import os
import secrets
from pathlib import Path
import tempfile
import threading
import time
import uuid
from typing import Literal

from fastapi import FastAPI, Header, HTTPException, Query, Request, WebSocket, WebSocketDisconnect
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, ConfigDict, Field, StrictBool, StrictFloat, StrictInt, field_validator
from starlette.middleware.trustedhost import TrustedHostMiddleware
from starlette.background import BackgroundTask

from .paths import data_path
from .engine import DT, Match, arena_map, SLOT_IDS, RULES_PROFILE, STATIC_FRAME_KEYS, _config as rules_config
from .runner import Battle
from .player_intel import RadarRelay
from .commander import sentry_options, validate_commander_action
from .store import Store
from .strategy_names import canonical_key
from .battle_settings import BattleSettings, normalize as normalize_settings
from .submissions import ROOT, guide_path, load_submission, save_submission
from .worker import SOURCE_LIMIT
from .decks import prepare_decks
from .models import normalize_team_lineup,mirrored_lineups,DEFAULT_TEAM_LINEUP
from . import __version__
from .robot_presets import preset_metadata
from .showcase import PROFILE_FILE, SHOWCASE_FILE, load_profile, load_showcase, validate_profile
from .custom_models import BUILTIN_SKINS, CustomModels
from .strategy_library import StrategyLibrary
from .video_export import JOB_PATTERN, MAX_VIDEO_BYTES, VideoExporter, VideoExportError
from .submissions import write_json, manifest_season
from . import seasons as season_rules
from . import driving, lan

# The bundled baseline pair each season starts with when a request names no strategies.
DEFAULT_PAIRS = {"2026": ("claude_opus55_xhigh_team", "claude_opus55_xhigh_hold"), "2027": ("gpt61_sol_max_2027", "gpt61_sol_max_2027")}

# Pre-match broadcast (rule 6.4 self-check): opening, a title card per team, one camera shot per robot and a face-off.
# frontend/src/intro.ts lays out the same segments, scaled to the duration the server announces. Every segment
# must stay on screen for at least INTRO_MIN_CUT seconds, so the self-check clock grows instead of compressing.
INTRO = {"open": 5.0, "team": 2.4, "faceoff": 4.5, "shot": 2.4, "shots": 28.8, "min_shot": 2.0, "min_cut": 2.0}


def intro_seconds(robots):
    shot = min(INTRO["shot"], max(INTRO["min_shot"], INTRO["shots"] / max(1, robots)))
    return round(INTRO["open"] + 2 * INTRO["team"] + robots * shot + INTRO["faceoff"], 2)


def intro_minimum_seconds(robots):
    """Shortest walk-on that still shows both cards, every chassis and the face-off for `min_cut`."""
    return round((robots + 4) * INTRO["min_cut"], 2)


class BroadcastStaticFiles(StaticFiles):
    """The built client, with the one cache policy that keeps a rebuilt bundle from hiding.

    Vite writes content-hashed file names, so a rebuilt asset can never be the same bytes under the
    same name: those are safe to keep forever. `index.html` is the opposite — it is what names the
    hash, and it is served without `Cache-Control`, which leaves browsers free to reuse it
    heuristically. A viewer who then loads the app after a rebuild fetches the previous bundle, which
    no longer exists, and gets an empty page instead of the new one. Revalidating the HTML costs one
    conditional request per load and removes the whole class of "my change did not load" reports.
    """

    async def get_response(self, path, scope):
        response = await super().get_response(path, scope)
        if path.endswith((".html", ".glb")) or path in ("", "."):
            response.headers["Cache-Control"] = "no-cache"
        elif scope["path"].startswith("/assets/"):
            response.headers["Cache-Control"] = "public, max-age=31536000, immutable"
        return response


class StartRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    # Omitted strategies default to the season's bundled baseline pair.
    red: str | None = None
    blue: str | None = None
    seed: int = Field(default=42, ge=-(2**31), le=2**31-1)
    duration: int = Field(default=420, ge=1, le=420)
    # RMUC 2027 is the default field; RMUC 2026 stays playable with its own rules. Without a
    # map, the season of the selected strategies decides, and 2027 when nothing is selected.
    map: Literal["rmuc2027", "rmuc2026"] | None = None
    sentry_modes: dict[Literal["red", "blue"], Literal["automatic", "semi_automatic"]] | None = None
    sentry_manual_confirmation: dict[Literal["red", "blue"], StrictBool] | None = None
    mode: Literal["standard", "deck"] = "standard"
    red_deck: list[str] = Field(default_factory=list)
    blue_deck: list[str] = Field(default_factory=list)
    team_lineup: dict[str,int] | None = None
    # A standard match keeps each side on its own lineup; these only fill in a side whose strategy
    # declares none (a team strategy always runs the lineup it was developed on).
    red_lineup: dict[str,int] | None = None
    blue_lineup: dict[str,int] | None = None
    red_control: Literal["team","independent"] = "independent"
    blue_control: Literal["team","independent"] = "independent"
    red_team_strategy: str | None = None
    blue_team_strategy: str | None = None
    save_mp4: bool = False
    battle_settings: dict[str, StrictFloat] | None = None
    # Uploaded appearances, by hardware model number.
    red_skins: dict[str,str] = Field(default_factory=dict)
    blue_skins: dict[str,str] = Field(default_factory=dict)


class BattleSettingsRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    season: Literal["2026", "2027"]
    values: dict[str, StrictFloat]


class FreeControllerRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    mode: Literal["team","independent"] = "independent"
    strategy: str = ""


class DeckPresetRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    name: str = Field(min_length=1,max_length=64)
    map: Literal["rmuc2027", "rmuc2026"] | None = None
    decks: dict[Literal["red","blue"],list[str]]
    controllers: dict[Literal["red","blue"],FreeControllerRequest]
    replace: bool = False


class ControlRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    command: Literal["pause", "stop", "speed", "skip_prematch", "extend_prematch"]
    speed: float = 1
    # `extend_prematch`: seconds of extra self-check time, so the lineup intro is never compressed.
    seconds: float = Field(default=0.0, ge=0, le=30)


PlayerRequest = driving.PlayerRequest


class CommanderRequest(BaseModel):
    """An explicit one-shot intervention. Never route it through a pilot lease."""
    model_config = ConfigDict(extra="forbid")
    match_id: str = Field(min_length=1, max_length=64)
    team: Literal["red", "blue"]
    slot: StrictInt = Field(ge=1, le=64)
    request_id: str = Field(pattern=r"^[A-Za-z0-9_-]{1,64}$")
    action: dict
    validate_action = field_validator("action")(validate_commander_action)


class HighlightRequest(BaseModel):
    """The moments of one finished match whose frames the post-match reel replays."""
    model_config = ConfigDict(extra="forbid")
    match_id: str = Field(min_length=1, max_length=64)
    at: list[float] = Field(min_length=1, max_length=12)
    # Run-up before the moment, so the shot is seen arriving, and the length of each window.
    before: float = Field(default=1.5, ge=0, le=10)
    seconds: float = Field(default=5.0, gt=0, le=30)


class SubmissionRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    name: str = Field(pattern=r"^[a-zA-Z0-9][a-zA-Z0-9_-]{0,47}$")
    mode: Literal["team", "robot", "squad", "distributed", "adaptive"] = "team"
    robot: int | None = None
    entries: dict[str, str]
    team_lineup: dict[str,int] | None = None
    season: Literal["2026","2027"] | None = None
    # The agent-written presentation is required; the questionnaire classifies the upload.
    showcase: str = Field(min_length=2, max_length=65536)
    profile: dict | None = None


class ProfileRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    agent: dict
    tactic: str = "balanced"
    tags: list[str] = Field(default_factory=list)
    display_name: str | None = None
    author: str | None = None
    description: str | None = None
    github: str | None = None


class CustomModelRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    name: str = Field(min_length=1, max_length=40)
    base_model: int
    forward: Literal["+x", "-x", "+z", "-z"] = "+x"
    author: str | None = Field(default=None, max_length=40)
    glb_base64: str = Field(min_length=8)


class TeamBriefingRequest(BaseModel):
    model_config=ConfigDict(extra='forbid')
    team_lineup:dict[str,int]
    season:Literal["2026","2027"]|None=None


class TeamWorkspaceRequest(TeamBriefingRequest):
    model_config=ConfigDict(extra="forbid")
    name:str=Field(pattern=r"^[a-zA-Z0-9][a-zA-Z0-9_-]{0,47}$")
    minutes:int=Field(default=90,ge=1,le=1440)
    team_lineup:dict[str,int]


class TrainingWorkspaceRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    name: str = Field(pattern=r"^[a-zA-Z0-9][a-zA-Z0-9_-]{0,47}$")
    mode: Literal["team", "robot", "distributed", "adaptive"]
    robot: int | None = None
    minutes: int = Field(default=90, ge=1, le=1440)
    team_lineup: dict[str,int] | None = None
    season: Literal["2026","2027"] | None = None


class RefereeRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    kind: Literal["yellow", "yellow_both", "red", "forfeit"]
    robot: str | None = None
    team: Literal["red", "blue"] | None = None
    reason: str = Field(default="referee_decision", max_length=128)


class PracticeRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    opponent: str = Field(default="baseline", pattern=r"^(baseline|self|[a-f0-9]{16})$")
    duration: int = Field(default=30, ge=1, le=420)
    games: int = Field(default=1, ge=1, le=1000)
    seed: int = Field(default=42, ge=-(2**31), le=2**31-1)
    swap_sides: bool = False


class ArenaService:
    def __init__(self, sandbox="docker", submission_root=None, data_root=None, test_mode=False, workspace_registry=None):
        self.sandbox = sandbox
        self.submission_root = Path(submission_root or data_path("submissions"))
        self.workspace_registry = Path(workspace_registry or data_path(".arena_host/workspaces.json"))
        self.store = Store(data_root or data_path(".arena_data"))
        self.settings = BattleSettings(self.store.directory / "battle-settings.json")
        self.custom_models = CustomModels(self.store.directory / "custom-models")
        with Match(duration=420, map_name=season_rules.map_of(season_rules.DEFAULT_SEASON)) as match:
            initial = match.snapshot()
        self.strategy_library = StrategyLibrary(self.store.directory / "strategy-library", enabled=False)
        self._init_session(initial, test_mode)
        # An untouched arena per map (robots on their start pads), for the field between matches.
        self.previews = {season_rules.map_of(season_rules.DEFAULT_SEASON): self.frame}

    def _init_session(self, initial, test_mode):
        self.lock = threading.RLock()
        self.battle, self.thread, self.error = None, None, None
        self.speed, self.paused, self.stopping, self.revision = 1, False, False, 0
        self.stream_lock = threading.Lock()
        self.streams = set()
        self.driver = None
        self.seat = None
        self.lobby = None
        self.waiting_for_scene = False
        self.frame = initial
        # Snapshots travel to the browser up to 20 times a second, and the static half of a frame
        # (arena geometry, hardware tables, rule text) never changes during a match. It is published
        # once per match instead of being re-sent with every tick.
        self.public_frame = {key: value for key, value in self.frame.items() if key not in STATIC_FRAME_KEYS}
        self.static_frame = {key: self.frame[key] for key in STATIC_FRAME_KEYS if key in self.frame}
        self.metadata, self.match_id = None, None
        self.busy = False
        self.test_mode = test_mode
        self.strategy_version = self.strategy_library.status()["version"]
        # Rule 6.4/6.5: 15 s referee self-check, then a 5 s countdown before the 7 minutes start.
        # None: the self-check lasts as long as the lineup intro (intro_seconds).
        self.prematch_stages = () if test_mode else (("self_check", None), ("countdown", 5.0))
        self.prematch, self.skip_prematch = None, False
        # Seconds the client asked to add to the running self-check: the walk-on must never be squeezed
        # below `min_cut` per segment, so its clock is stretched instead of its cards being cut short.
        self.prematch_extra = 0.0

    def advance_revision(self):
        # Called under the room lock. Each subscriber coalesces updates while
        # writing a snapshot, and reads the newest revision and all unseen events.
        self.revision += 1
        with self.stream_lock:
            for loop, wake in self.streams:
                try:
                    loop.call_soon_threadsafe(wake.set)
                except RuntimeError:
                    # An event loop closing during shutdown cannot stop a match.
                    continue

    def _publish(self, frame):
        """Keep the full frame for HTTP clients and the slim one for the snapshot stream."""
        self.frame = frame
        self.public_frame = {key: value for key, value in frame.items() if key not in STATIC_FRAME_KEYS}
        self.static_frame = {key: frame[key] for key in STATIC_FRAME_KEYS if key in frame}
        return frame

    def catalog(self, modes=("team", "squad", "distributed"), season=None):
        """Saved strategies by key; `season` keeps only strategies written for that season."""
        profiles = {season_rules.rules_profile(season)} if season else set(season_rules.profiles())
        bundled = {p.parent.name: p for p in bundled_manifests()}
        remote = {canonical_key(p.parent.name): p for p in self.strategy_library.paths()}
        paths = [(p, "remote" if key in remote else "bundled") for key, p in (bundled | remote).items()]
        if self.submission_root.exists():
            paths += [(p, "local") for p in self.submission_root.glob("*/manifest.json")]
        choices = {}
        records=json.loads(self.workspace_registry.read_text(encoding="utf-8")) if self.workspace_registry.exists() else {}
        current_entries={str(Path(t["last_submission"]["path"]).resolve())
            for r in records.values() if (t:=r.get("training")) and t.get("last_submission")}
        for manifest_path, source in paths:
            try:
                if manifest_path.parent.name.startswith("entry-") and str(manifest_path.parent.resolve()) not in current_entries:
                    continue
                manifest, _ = load_submission(manifest_path.parent)
                if manifest["mode"] in modes and manifest.get("api_version")==3 and manifest.get("rules_profile") in profiles:
                    key = canonical_key(manifest_path.parent.name)
                    if key in choices:
                        key = "submission-" + key
                    strategy_season = manifest_season(manifest)
                    choices[key] = {"name": canonical_key(manifest_path.parent.name), "mode": manifest["mode"],
                                    "version": manifest["version"], "path": manifest_path.parent, "season": strategy_season, "source": source}
                    if manifest["mode"] == "adaptive":
                        choices[key]["robot"] = manifest["robot"]
                        model = season_rules.config()['robot_designs'][str(manifest["robot"])]
                        choices[key]["model_name"] = model["name"]
                        choices[key]["role"] = model["role"]
                        if source in ("bundled", "remote"):
                            preset = preset_metadata(key, manifest['robot'], model['role'], strategy_season)
                            if preset:
                                choices[key]['preset'] = preset
                    if manifest['mode']=='team':choices[key]['team_lineup']=normalize_team_lineup(manifest.get('team_lineup'),strategy_season)
                    profile = load_profile(manifest_path.parent, bundled=source != "local")
                    choices[key]['agent'] = profile['agent']
                    if profile.get('display_name'):
                        choices[key]['display_name'] = profile['display_name']
            except (ValueError, OSError, KeyError, json.JSONDecodeError):
                continue
        return choices

    def pilot(self):
        """The robot a human is driving right now, or None once their commands go stale."""
        battle = self.battle
        if battle is None or not self.busy:
            return None
        with battle.manual_lock:
            if not battle.manual:
                return None
            team, slot = next(reversed(battle.manual))
        return {"team": team, "slot": int(slot)}

    def state(self, since=-1, slim=False):
        with self.lock:
            strategy_version = self.strategy_library.status()["version"]
            if strategy_version != self.strategy_version:
                self.strategy_version = strategy_version
                self.advance_revision()
            events = []
            if self.battle:
                events = self.battle.frames.events_since(since)
            # Published frames and their events are never mutated, so they are shared rather
            # than copied on every websocket poll. `slim` leaves the static half of the frame out:
            # the snapshot stream delivers it once per match.
            return {"frame": self.public_frame if slim else self.frame, "revision": self.revision, "paused": self.paused,
                    "speed": self.speed, "error": self.error, "metadata": self.metadata, "sandbox": self.sandbox,
                    "match_id": self.match_id, "events": events, "player": self.pilot(),
                    "busy": self.busy, "prematch": copy.copy(self.prematch), "strategy_version": strategy_version}

    def preview(self, map_name):
        """The empty arena of `map_name`: shown once a finished match has been left behind."""
        with self.lock:
            frame = self.previews.get(map_name)
        if frame is None:
            with Match(duration=420, map_name=map_name) as match:
                frame = match.snapshot()
            with self.lock:
                self.previews[map_name] = frame
        return frame

    def static_state(self):
        with self.lock:
            return {"match_id": self.match_id, "frame": self.static_frame}

    def resolve_season(self, args):
        """The request with its map and default strategies filled in: an explicit map wins,
        otherwise the season shared by every selected strategy, otherwise RMUC 2027."""
        for field in ("red", "blue", "red_team_strategy", "blue_team_strategy"):
            setattr(args, field, canonical_key(getattr(args, field)))
        args.red_deck = [canonical_key(key) for key in args.red_deck]
        args.blue_deck = [canonical_key(key) for key in args.blue_deck]
        if args.map:
            season = season_rules.season_of_map(args.map)
        else:
            catalog = self.catalog(("team", "squad", "distributed", "adaptive"))
            keys = [args.red, args.blue, args.red_team_strategy, args.blue_team_strategy, *args.red_deck, *args.blue_deck]
            seasons = {catalog[key]["season"] for key in keys if key and key in catalog}
            season = seasons.pop() if len(seasons) == 1 else season_rules.DEFAULT_SEASON
        defaults = DEFAULT_PAIRS[season]
        return args.model_copy(update={"map": season_rules.map_of(season), "red": args.red or defaults[0],
                                       "blue": args.blue or defaults[1]}), season

    def free_controllers(self,args):
        choices=self.catalog(("team",),season_rules.season_of_map(args.map));controllers={}
        for team in ("red","blue"):
            mode=getattr(args,team+"_control");key=getattr(args,team+"_team_strategy")
            if mode=="team":
                if key not in choices:raise ValueError(f"{'红' if team=='red' else '蓝'}方请选择已保存的 Team 策略")
                controllers[team]=choices[key]["path"]
            elif key:raise ValueError("Independent control does not use a team strategy")
        return controllers

    def start(self, data, *, driver=None):
        args = StartRequest.model_validate(data)
        if driver:
            season = season_rules.season_of_map(args.map)
        else:
            args, season = self.resolve_season(args)
        sentries = sentry_options(season, args.sentry_modes, args.sentry_manual_confirmation)
        args.battle_settings = normalize_settings(args.battle_settings if args.battle_settings is not None else self.settings.get(season)["overrides"], season)
        if args.duration!=420 and not self.test_mode:
            raise ValueError("Ranked matches are 420 seconds; use CLI for unranked short test matches")
        with self.lock:
            if self.busy:
                raise ValueError("请先结束当前比赛")
            choices = {} if driver else self.catalog(season=season)
            decks, lineups, free_team_strategies = None, None, None
            if driver:
                decks = driving.controllers(self.catalog(("adaptive",), season), driver, season)
                lineups, _, team_metadata = prepare_decks(decks, args.seed, season=season, fixed_slots=True)
            elif args.mode == "deck":
                if args.team_lineup is not None or args.red_lineup is not None or args.blue_lineup is not None:
                    raise ValueError("Free battle takes its lineups from the selected robot cards")
                cards = self.catalog(("adaptive",), season)
                if not args.red_deck or not args.blue_deck or any(key not in cards for key in args.red_deck + args.blue_deck):
                    raise ValueError(f"每方至少选择一台机器人，且每台必须绑定 {season} 赛季已保存的单机策略（型号须符合 {season} 制作规范）")
                decks = {"red":[cards[key]["path"] for key in args.red_deck],"blue":[cards[key]["path"] for key in args.blue_deck]}
                free_team_strategies = self.free_controllers(args)
                lineups, _, team_metadata = prepare_decks(decks, args.seed, free_team_strategies, season)
            elif args.red_control!="independent" or args.blue_control!="independent" or args.red_team_strategy or args.blue_team_strategy:
                raise ValueError("Free controllers require free battle mode")
            elif args.red_deck or args.blue_deck:
                raise ValueError("Robot decks require deck mode")
            elif args.red not in choices or args.blue not in choices:
                raise ValueError(f"双方策略都必须是 {season} 赛季的策略" if any(k in self.catalog() for k in (args.red,args.blue)) else "Unknown submission")
            if not decks:
                manifests=[load_submission(choices[key]['path'])[0] for key in (args.red,args.blue)]
                requested={"red":args.red_lineup,"blue":args.blue_lineup}
                chosen={}
                for team,manifest in zip(("red","blue"),manifests):
                    lineup=manifest.get('team_lineup')
                    if lineup is None:lineup=requested[team] if requested[team] is not None else args.team_lineup
                    try:
                        chosen[team]=normalize_team_lineup(lineup,season)
                    except ValueError as exc:
                        raise ValueError(f"{'红' if team=='red' else '蓝'}方阵容不完整或不符合 {season} 制作规范：{exc}") from exc
                if season!=season_rules.LEGACY_SEASON or any(value!=season_rules.default_lineup(season) for value in chosen.values()):
                    lineups={team:[{"slot":int(slot),"model":value[slot]} for slot in value] for team,value in chosen.items()}
            fielded = lineups or mirrored_lineups(season_rules.default_lineup(season),season)
            skins = {team: self.custom_models.resolve(team, getattr(args, team + "_skins"), {d["model"] for d in fielded[team]}) for team in ("red", "blue")}
            with Match(args.seed, args.duration, args.map, lineups=lineups, battle_settings=args.battle_settings, player_terrain=bool(driver) and season == "2027", **sentries) as match:
                self._publish(match.snapshot())
            self.error, self.paused, self.stopping, self.battle = None, False, False, None
            self.driver = driver
            self.waiting_for_scene = driver is not None
            if driver:
                self.speed = 1
                if not self.lobby:
                    self.seat = driving.LocalSeat(driver["team"], driver["slot"])
            self.match_id = uuid.uuid4().hex[:16]
            self.metadata = {"engine":"rust","rules":season_rules.rules_profile(season),"season":season,"roster":list(season_rules.slots(season)),"test_match":args.duration!=420,"seed":args.seed,"duration":args.duration,"map":args.map,
                             "teams":team_metadata if decks else {t:{k:v for k,v in choices[key].items() if k!="path"} for t,key in (("red",args.red),("blue",args.blue))}}
            self.metadata.update({"battle_settings": args.battle_settings, "save_mp4": args.save_mp4})
            self.metadata.update(sentries)
            if args.battle_settings:
                self.metadata["test_match"] = True
            if decks:
                self.metadata.update({"lineups":lineups,"test_match":True,"match_mode":"deck"})
            if driver:
                driving.describe(self.metadata, driver)
                if season == "2027":
                    self.metadata["player_terrain"] = True
            if any(skins.values()):
                self.metadata["skins"] = skins
            self.store.create(self.match_id, self.metadata)
            self.advance_revision()
            self.busy = True
            self.thread = threading.Thread(target=self._run, args=(self.match_id,None if decks else choices[args.red]["path"],None if decks else choices[args.blue]["path"],args,decks,free_team_strategies,skins,None if decks else chosen), daemon=True)
            self.thread.start()
            return self.match_id

    def _run(self, match_id, red, blue, args, decks=None, free_team_strategies=None, skins=None, team_lineups=None):
        try:
            with Battle(red,blue,args.seed,args.duration,args.map,self.sandbox,decks=decks,team_lineup=args.team_lineup,team_lineups=team_lineups,free_team_strategies=free_team_strategies,battle_settings=args.battle_settings,
                        driver=self.driver,
                        sentry_modes=args.sentry_modes, sentry_manual_confirmation=args.sentry_manual_confirmation) as battle:
                battle.metadata["match_id"] = match_id
                battle.metadata["save_mp4"] = args.save_mp4
                if self.driver:
                    driving.describe(battle.metadata, self.driver)
                    if self.driver["season"] == "2027":
                        battle.enable_player_armor(self.driver["team"])
                if skins and any(skins.values()):
                    battle.metadata["skins"] = skins
                with self.lock:
                    self.battle, self.metadata = battle, battle.metadata
                    if self.seat:
                        self.seat.last_seen = time.monotonic()
                self.store.running(match_id,battle.metadata)
                # A cold WebGL load can outlast the countdown. Hold tick zero until
                # the driver's scene has actually drawn, including on slower GPUs.
                while self.waiting_for_scene and not self.stopping:
                    self.expire_abandoned_seat()
                    time.sleep(.03)
                self._prematch()
                while battle.match.status != "finished":
                    if self.driver:
                        self.expire_abandoned_seat()
                    with self.lock:
                        # A newer match may have replaced this one; a stale thread must not keep
                        # stepping or read the new match's pause/stop flags as its own.
                        if self.stopping or self.match_id != match_id:
                            break
                        paused,speed = self.paused,self.speed
                    if paused:
                        time.sleep(.03)
                        continue
                    started = time.monotonic()
                    # Step outside the lock: a policy decision may take up to 200 ms and must not
                    # delay a pilot's control request. Publishing the frame stays atomic.
                    # `budget` keeps the match clock honest when an agent overruns: the team keeps its
                    # previous command for this tick instead of holding the whole field still.
                    frame = battle.step(budget=DT/max(.1,speed))
                    with self.lock:
                        if self.match_id == match_id:
                            self._publish(frame)
                        self.advance_revision()
                    # At 1x the held-action tick usually finishes early. Start
                    # the next policy batch now, outside the room lock, so the
                    # 10 Hz decision cost does not alternate long and short frames.
                    deadline = started + DT / speed
                    if speed == 1 and not self.stopping and time.monotonic() < deadline:
                        battle.prepare_decisions()
                    time.sleep(max(0, deadline - time.monotonic()))
                if self.stopping and battle.match.status != "finished":
                    battle.match.finish(None,"stopped")
                    with self.lock:
                        if self.match_id == match_id:
                            self._publish(battle.match.snapshot())
                            battle.frames[-1] = self.frame
                        self.advance_revision()
                replay_path = self.store.directory / "replays" / f"{match_id}.json"
                battle.save(replay_path)
                self.store.finish(match_id,battle.result(),replay_path)
        except Exception as exc:
            with self.lock:
                self.error = str(exc)
                self.advance_revision()
            self.store.finish(match_id,{},error=str(exc))
        finally:
            with self.lock:
                # Only the thread that still owns the arena may publish into it; a stale match
                # finishing late must not clobber the busy flag of the match that replaced it.
                if self.match_id == match_id:
                    self.busy = False
                    self.prematch = None
                    self.waiting_for_scene = False
                    self.seat = None
                    if self.lobby:
                        self.lobby.members.clear()
                self.advance_revision()

    def _prematch(self):
        """Hold the initial frame through self-check and countdown; honours pause, speed, stop and skip.

        Only the self-check walk-on can be skipped: the 5-4-3-2-1 countdown always runs in full, because
        the match clock and the starting BGM are both cued off it.
        """
        with self.lock:
            self.skip_prematch = False
            self.prematch_extra = 0.0
        for stage, seconds in self.prematch_stages:
            if seconds is None:
                with self.lock:
                    seconds = intro_seconds(len(self.frame["robots"]))
            with self.lock:
                # A skip asked for during the walk-on must not bleed into the countdown.
                if stage != "self_check" or self.driver:
                    self.skip_prematch = False
                    self.prematch_extra = 0.0
            announced, left, last = seconds, seconds, time.monotonic()
            while left > 0:
                with self.lock:
                    if self.lobby:
                        self.lobby.expire()
                    if self.stopping or (stage in ("lineup", "self_check") and self.skip_prematch):
                        break
                    now = time.monotonic()
                    if not self.paused:
                        left -= (now - last) * self.speed
                    last = now
                    # An extension grows the clock and the announced length by the same amount, so the
                    # client's "time already spent" stays put and only the window for the intro grows.
                    if stage == "self_check" and self.prematch_extra:
                        left += self.prematch_extra
                        announced += self.prematch_extra
                        self.prematch_extra = 0.0
                    self.prematch = {"stage": "self_check" if stage=="lineup" else stage, "remaining": round(max(0.0, left), 3), "duration": round(announced, 3)}
                    if self.driver and stage == "countdown":
                        self.prematch["sample"] = int((announced - max(0., left)) / DT)
                        if (self.seat or self.lobby) and not self.paused and left > 0 and (
                                self.battle.manual or self.battle.countdown_actions):
                            commands = self.battle._manual_commands()
                            if not self.battle.countdown_actions:
                                self.battle.apply_driver_setup(commands)
                            self.battle.countdown_actions.append(commands)
                            frame, distance = self.battle.match.countdown_drive(commands, per_robot=bool(self.lobby))
                            self._publish(frame)
                            if self.lobby:
                                for seat in self.lobby.members.values():
                                    driving.countdown_limit(seat, self.battle, distance.get(f"{seat.team}-{seat.slot}", 0.))
                            else:
                                driving.countdown_limit(self.seat, self.battle, distance)
                        if self.seat:
                            self.prematch["outside"] = self.seat.outside
                    if self.driver and stage != "countdown":
                        self.prematch["lineup"] = stage=="lineup"
                        if stage=="self_check":
                            self.prematch["profiles"] = driving.entry_profiles(self.driver["season"])
                            if self.seat:
                                self.prematch["selection"] = self.battle.driver_profiles.get((self.seat.team, str(self.seat.slot)))
                    self.advance_revision()
                time.sleep(max(0., DT-(time.monotonic()-last)) if self.driver and stage=="countdown" else .1)
        with self.lock:
            if self.driver and self.battle:
                for team, slot in self.battle.ground_slots:
                    self.battle.set_manual(team, slot, None)
            self.prematch = None
            self.prematch_extra = 0.0
            self.advance_revision()

    def highlight_clips(self, data):
        """Only the frames a post-match reel plays, taken from the live frame log.

        Handing a browser the whole replay to cut a handful of five-second clips out of it does not
        work: a full seven-minute match is hundreds of megabytes of JSON, and merging its static half
        into every frame froze the tab for seconds. The referee already keeps the frames spooled, so
        the requested windows are sliced here and returned as a replay the scene can play as-is.
        """
        args = HighlightRequest.model_validate(data)
        with self.lock:
            battle, match_id = self.battle, self.match_id
            if not battle or match_id != args.match_id:
                raise ValueError("这场比赛已不在内存中，无法回放高光片段")
            dt = battle.metadata.get("dt") or .05
            total = len(battle.frames)
            if total < 2:
                raise ValueError("这场比赛没有留下可用的逐帧数据")
            windows, frames = [], []
            for at in args.at:
                start = max(0, min(total - 1, int(round((at - args.before) / dt))))
                count = max(1, min(total - start, int(round(args.seconds / dt))))
                windows.append({"start": len(frames), "count": count, "time": at,
                                "from": round(start * dt, 3)})
                frames.extend(json.loads(raw) for raw in battle.frames.encoded_range(start, count))
            return {"format": "rmuc-replay-v4", "metadata": battle.metadata,
                    "static": battle.frames.static, "windows": windows, "frames": frames}

    def control(self, data):
        args = ControlRequest.model_validate(data)
        with self.lock:
            if args.command == "pause":
                self.paused = not self.paused
            elif args.command == "stop":
                self.stopping = True
            elif args.command == "speed":
                if args.speed not in (.5,1,2,4,8):
                    raise ValueError("Unsupported playback speed")
                self.speed = args.speed
            elif args.command == "skip_prematch":
                # Only the walk-on is skippable. The 5-4-3-2-1 countdown always runs in full, so a
                # request that lands after it starts is refused instead of quietly ignored.
                if self.prematch and self.prematch["stage"] != "self_check":
                    raise ValueError("倒计时不可跳过")
                self.skip_prematch = True
            elif args.command == "extend_prematch":
                # A player picking a chassis eats the walk-on's screen time. Rather than cutting a card
                # short, the self-check clock is stretched — the countdown simply starts later.
                if not self.prematch or self.prematch["stage"] != "self_check":
                    raise ValueError("赛前自检已结束")
                self.prematch_extra = min(120.0, self.prematch_extra + args.seconds)
            self.advance_revision()

    def commander_control(self, data):
        args = CommanderRequest.model_validate(data)
        with self.lock:
            if self.match_id != args.match_id or self.battle is None:
                raise ValueError("对局已切换或尚未就绪")
            active = self.busy and not (self.paused or self.prematch or self.stopping)
            return self.battle.queue_commander(args.team, args.slot, args.request_id, args.action, active=active)

    def player_control(self, data, *, sequence=None):
        """Take over one robot of either team while its strategy keeps running for the rest."""
        args = PlayerRequest.model_validate(data)
        with self.lock:
            battle = self.battle
            if not battle or not self.busy:
                # The engine still builds the match on a background thread; say so instead of
                # pretending the match is over.
                raise ValueError("对局正在准备中，请稍候再接管")
            if battle.match.status == "finished":
                raise ValueError("比赛已结束，请重新开始对局")
            if self.lobby:
                # Multiple simultaneous drivers are not handoffs. Keep broadcasts on the match clock.
                battle.set_manual(args.team, args.slot, args.action, args.assist, sequence=sequence)
                return {"team": args.team, "slot": args.slot}
            previous_player, previous_speed = self.pilot(), self.speed
            battle.set_manual(args.team, args.slot, args.action, args.assist)
            # A pilot needs the real-time tick rate, not a sped-up replay of their own inputs.
            if args.action is not None and self.speed != 1:
                self.speed = 1
            # Every input renews the lease. Only a visible handoff or a speed change
            # needs a broadcast before the engine publishes its next physics tick.
            player = self.pilot()
            if player != previous_player or self.speed != previous_speed:
                self.advance_revision()
            return player

    def strategies(self):
        """Every playable strategy with its classification, presentation summary and Elo, for the gallery."""
        standings = {(s["name"], s["version"]): s for s in self.store.leaderboard()}
        result = {}
        for key, entry in {**self.catalog(), **self.catalog(("adaptive",))}.items():
            # Each entry already names its rules season.
            path = entry["path"]
            profile, showcase = load_profile(path, bundled=entry["source"] != "local"), load_showcase(path)
            item = {k: v for k, v in entry.items() if k != "path"}
            item.update(key=key, bundled=entry["source"] != "local", profile=profile,
                        showcase={k: showcase[k] for k in ("title", "tagline", "style")} if showcase else None,
                        created_at=profile.get("created_at") or (path / "manifest.json").stat().st_mtime)
            standing = standings.get((entry["name"], entry["version"]))
            if standing:
                item["standing"] = {k: standing[k] for k in ("rating", "games", "wins", "losses", "draws")}
            result[key] = (item, path)
        return result

    def shutdown(self):
        self.stopping = True
        self.strategy_library.shutdown()
        if self.thread:
            self.thread.join(timeout=30)


class DriveRoom(ArenaService):
    """Independent live clock and battle. The journal and installed assets belong to the host."""
    def __init__(self, host):
        self.sandbox, self.store = host.sandbox, host.store
        self.custom_models, self.strategy_library = host.custom_models, host.strategy_library
        self.catalog = host.catalog
        self._init_session(host.frame, host.test_mode)
        self.radar_relay = RadarRelay(rules_config["rulebook_2027"])
        self.prematch_stages = () if host.test_mode else (("lineup", None), ("self_check", 15.), ("countdown", 5.))

    def _publish(self, frame):
        self.radar_relay.publish(frame)
        return super()._publish(frame)

    def state(self, since=-1, slim=False, viewer=None):
        with self.lock:
            if self.seat:
                self.seat.last_seen = time.monotonic()
            if viewer and (viewer.match_id != self.match_id or
                           self.busy and viewer.player_id not in self.lobby.members):
                raise HTTPException(409, "机位已释放")
            state = super().state(since, slim)
            if viewer and self.busy:
                seat = self.lobby.member(viewer.player_id)
                if viewer.compact and seat.subscription is not viewer:
                    raise HTTPException(409, "机位已在另一连接恢复")
                state["player"] = None
                if viewer.compact and self.battle:
                    applied = self.battle.applied_inputs.get((seat.team, str(seat.slot)))
                    if applied and applied["tick"] <= self.frame["tick"]:
                        state["input_ack"] = applied
                players = self.lobby.members.values()
                if self.waiting_for_scene:
                    state["loading"] = {"loaded": sum(p.loaded for p in players), "total": len(players)}
                stage = state["prematch"]
                if stage:
                    if stage["stage"] == "countdown":
                        stage["outside"] = seat.outside
                    elif stage["lineup"]:
                        stage["skipped"] = seat.skipped
                    else:
                        stage["selection"] = self.battle.driver_profiles.get((seat.team, str(seat.slot)))
                        stage["confirmed"] = seat.confirmed
            # The observer stream has no LAN subscription. Do not use the
            # primary driver from metadata to identify a network recipient.
            if viewer or not self.lobby:
                recipient = (seat if self.busy else None) if viewer else self.seat
                self.radar_relay.project(state, recipient)
            return state

    def expire_abandoned_seat(self):
        # An interrupted page load or a crashed browser cannot send pagehide.
        with self.lock:
            if self.lobby:
                self.lobby.expire()
            elif self.seat and time.monotonic() - self.seat.last_seen > 45:
                self.stopping = True
                self.seat = None
                self.advance_revision()

    def shutdown(self):
        self.stopping = True
        if self.thread:
            self.thread.join(timeout=30)


def create_app(sandbox="docker",submission_root=None,data_root=None,test_mode=False,workspace_registry=None,
               *, lan_host=None, dedicated_host=False, frontend_dir=None, room_code=None, local_hosting=False, local_discovery=False):
    if dedicated_host and not lan_host:
        raise ValueError("专职主持需要局域网地址")
    service = ArenaService(sandbox,submission_root,data_root,test_mode,workspace_registry)
    drive = DriveRoom(service)
    directory = None
    @asynccontextmanager
    async def lifespan(app):
        yield
        if directory:
            await asyncio.to_thread(directory.close)
        await asyncio.gather(asyncio.to_thread(drive.shutdown), asyncio.to_thread(service.shutdown))
    app = FastAPI(title="ARTINX-Soul (A-SOUL)",version=__version__,lifespan=lifespan)
    app.state.arena = service
    app.state.drive = drive
    if lan_host:
        drive.lobby = lan.Lobby(drive, dedicated_host)
        lan.register(app, drive)
        from .discovery import register_room
        register_room(app, drive.lobby)
    elif local_discovery:
        from .discovery import register_local
        directory = register_local(app)
    if local_hosting and not lan_host:
        from .local_hosting import register
        register(app, drive)
    driving.register(app, drive)
    app.add_middleware(TrustedHostMiddleware,allowed_hosts=[lan_host] if lan_host else ["127.0.0.1","localhost","testserver"])
    if not lan_host:
        app.add_middleware(CORSMiddleware,allow_origins=["http://127.0.0.1:5173","http://localhost:5173"],allow_methods=["GET","POST","DELETE"],allow_headers=["Content-Type"])

    @app.middleware("http")
    async def boundary(request:Request,call_next):
        if request.method in ("POST","DELETE"):
            origin = request.headers.get("origin")
            allowed = {f"{request.url.scheme}://{request.headers.get('host')}"}
            if not lan_host:
                allowed.update(("http://127.0.0.1:5173","http://localhost:5173"))
            if origin and origin not in allowed:
                return JSONResponse({"error":"Invalid origin"},status_code=403)
        if request.method == "POST":
            video = request.url.path == "/api/video-export" or (request.url.path.startswith("/api/matches/") and request.url.path.endswith("/video"))
            expected_type = "video/webm" if video else "application/json"
            if request.headers.get("content-type","").split(";")[0] != expected_type:
                return JSONResponse({"error": f"{expected_type} required"},status_code=415)
            try:
                size=int(request.headers.get("content-length",0))
                # Strategy sources and robot models are larger than ordinary control requests.
                limit=MAX_VIDEO_BYTES if video else 48*1024*1024 if request.url.path=="/api/custom-models" else 8*1024*1024 if request.url.path=="/api/submissions" else 600000
                if lan_host and (size <= 0 or request.headers.get("transfer-encoding")):
                    return JSONResponse({"error":"Content-Length required"},status_code=411)
                if size>limit:
                    return JSONResponse({"error":"Request too large"},status_code=413)
            except ValueError:
                return JSONResponse({"error":"Invalid body size"},status_code=400)
        return await call_next(request)

    @app.get("/api/health")
    def health():
        default=season_rules.DEFAULT_SEASON
        # Ammunition prices per season, so the cockpit can price an order before sending it.
        economy={}
        # Heat each round adds, so the cockpit can stop firing before the barrel crosses its limit.
        heat={}
        for season in driving.roster_rules():
            profile="rulebook_2027" if season=="2027" else "rulebook"
            ammo=rules_config.get(profile,{}).get("economy",{}).get("ammo",{})
            economy[season]={kind:{"local":{"batch":rule.get("local_batch",0),"cost":rule.get("local_cost",0),"cap":rule.get("team_purchase_cap",0)},
                                    "remote":{"batch":rule.get("remote_batch",0),"cost":rule.get("remote_cost",0),"cap":rule.get("team_purchase_cap",0)}}
                             for kind,rule in ammo.items()}
            projectiles=rules_config.get(profile,{}).get("projectiles",{})
            heat[season]={kind:rule.get("heat_per_shot",0) for kind,rule in projectiles.items() if isinstance(rule,dict)}
        return {"lan":bool(lan_host),"local_hosting":bool(local_hosting and not lan_host),"local_discovery":directory is not None,
                "version":__version__,"rules":season_rules.rules_profile(default),"season":default,"roster":list(season_rules.slots(default)),
                "team_size":len(season_rules.slots(default)),"seasons":driving.roster_rules(),"duration":420,"engine":service.frame["engine"],
                "simulation_hz":20,"policy_hz":10,"transport":"websocket","sandbox":sandbox,
                # Level spans, so a first-person HUD can draw the experience bar from the rules.
                "experience":{"thresholds":rules_config["rulebook"]["experience"]["thresholds"]},
                "economy":economy,"heat":heat,
                "projectile_speed":{season:{role:spec["projectile_speed"] for role,spec in rules_config["seasons"][season]["specs"].items()}
                                    for season in driving.roster_rules()}}

    @app.get("/api/matches/{match_id}/video")
    def match_video(match_id: str):
        path = service.store.video_path(match_id)
        if not path or not path.is_file():
            raise HTTPException(404, "MP4 not found")
        return FileResponse(path, media_type="video/mp4", filename=f"rmuc-{match_id}.mp4", content_disposition_type="inline")

    @app.get('/api/models')
    def models():
        from .models import model_catalog
        default=season_rules.DEFAULT_SEASON
        return {'models':{k:v for k,v in model_catalog().items() if v['slot'] in season_rules.legal_models(default)},'default_team_lineup':season_rules.default_lineup(default),'slots':list(season_rules.slots(default)),
                'default_season':default,'seasons':{default:season_rules.summary()[default]},'builtin_skins':list(BUILTIN_SKINS.values())}

    @app.get('/api/drive/models')
    def drive_models():
        from .custom_models import PLAYER_MODELS
        hardware = models()
        rules = driving.roster_rules()
        allowed = {model for season in rules.values() for model in season['legal_models']}
        hardware['models'] = {k: {**v, **PLAYER_MODELS[k]} for k, v in hardware['models'].items()
                              if v['slot'] in allowed}
        for key in (*driving.HEAVY_SKINS.values(), driving.SENTRY_SKIN):
            skin = BUILTIN_SKINS[key]
            hardware['models'][str(skin['base_model'])]['asset'] = skin['asset']
        hardware['seasons'] = rules
        hardware['default_team_lineup'] = rules[hardware['default_season']]['default_lineup']
        return hardware

    @app.get("/api/custom-models")
    def custom_models():
        return service.custom_models.list()

    @app.get("/api/custom-models/{model_id}.glb")
    def custom_model_file(model_id:str):
        path = service.custom_models.path(model_id)
        if not path or not path.is_file():
            raise HTTPException(404, "Model not found")
        return FileResponse(path, media_type="model/gltf-binary", headers={"Cache-Control": "public, max-age=86400, immutable"})

    @app.get("/api/arena-preview")
    def arena_preview(map: Literal["rmuc2027"] = "rmuc2027"):
        return {"frame": service.preview(map)}

    @app.websocket("/api/drive/ws")
    async def drive_broadcast(websocket:WebSocket):
        await stream(websocket, drive)

    async def stream(websocket: WebSocket, service: DriveRoom, *, observer=False):
        if not await driving.accept_local(websocket, lan=bool(lan_host)):
            return
        viewer = None
        if lan_host and not observer:
            # Keep private identifiers out of URLs, access logs and shared frames.
            try:
                raw = await asyncio.wait_for(websocket.receive_text(), timeout=5)
                viewer = lan.Subscription.model_validate_json(raw)
                with service.lock:
                    if viewer.match_id != service.match_id or viewer.player_id not in service.lobby.members:
                        raise ValueError("机位已释放")
                    if viewer.compact:
                        seat = service.lobby.member(viewer.player_id)
                        seat.subscription, seat.disconnected = viewer, False
            except WebSocketDisconnect:
                return
            except (ValueError, asyncio.TimeoutError):
                await websocket.close(code=1008)
                return
        # `match_id` is None before the first match starts, so the initial sentinel must be
        # something else or the idle arena never receives its static frame.
        revision,since,match_id=-1,-1,object()
        last_send=time.monotonic()
        wake = asyncio.Event()
        listener = asyncio.get_running_loop(), wake
        # A successful TCP write does not mean the browser's main thread has
        # consumed the snapshot. Bound each subscriber independently.
        flow = viewer and viewer.flow
        window = lan.SnapshotWindow() if flow else None
        credit = asyncio.Event()

        async def receive_until_close():
            try:
                while True:
                    raw = await websocket.receive_text()
                    if flow:
                        try:
                            seen = lan.SnapshotReceipt.model_validate_json(raw).seen
                        except ValueError:
                            continue
                        if window.received(seen, time.monotonic()):
                            credit.set()
            finally:
                credit.set()
                wake.set()

        reader = asyncio.create_task(receive_until_close())
        with service.stream_lock:
            service.streams.add(listener)
        try:
            while not reader.done():
                while window and len(window.pending) >= window.limit and not reader.done():
                    credit.clear()
                    await asyncio.wait_for(credit.wait(), timeout=3)
                if reader.done():
                    break
                # Clear before reading: a publish racing with the read or send
                # either appears in this snapshot or wakes the next iteration.
                wake.clear()
                current=await asyncio.to_thread(service.state,since,True,viewer)
                if current["match_id"]!=match_id:
                    match_id=current["match_id"]
                    since=-1
                    current=await asyncio.to_thread(service.state,since,True,viewer)
                    # The static half of the frame — arena geometry, hardware tables, rule text —
                    # never changes during a match, so a new connection receives it once and the
                    # snapshot stream stays about a third of its former size.
                    static=await asyncio.to_thread(service.static_state)
                    if static["frame"]:
                        await websocket.send_json({"type":"static","state":static})
                        current=await asyncio.to_thread(service.state,since,True,viewer)
                if current["revision"]!=revision:
                    if window:
                        window.pending[current["revision"]] = time.monotonic()
                    if viewer and current["prematch"] is None:
                        packet = service.lobby.encode_live(current, since, revision if viewer.compact else None)
                        await asyncio.wait_for(websocket.send_text(packet), timeout=2)
                        if not current["busy"]:
                            return
                    else:
                        await websocket.send_json({"type":"snapshot","state":current})
                    revision=current["revision"]
                    since=current["frame"]["tick"]
                    last_send=time.monotonic()
                elif time.monotonic()-last_send>10:
                    await websocket.send_json({"type":"heartbeat"})
                    last_send=time.monotonic()
                # Idle rooms still need strategy-library updates and heartbeats.
                try:
                    await asyncio.wait_for(wake.wait(), timeout=1)
                except asyncio.TimeoutError:
                    pass
        except HTTPException:
            await websocket.close(code=1008)
        except asyncio.TimeoutError:
            await websocket.close(code=1013)
        except (WebSocketDisconnect,RuntimeError,ConnectionError):
            pass
        finally:
            if viewer and viewer.compact:
                with service.lock:
                    seat = service.lobby.members.get(viewer.player_id)
                    if seat and seat.subscription is viewer:
                        seat.subscription, seat.disconnected = None, True
                        if service.battle:
                            service.battle.set_manual(seat.team, seat.slot, None)
            with service.stream_lock:
                service.streams.discard(listener)
            reader.cancel()
            await asyncio.gather(reader, return_exceptions=True)

    @app.get("/api/matches")
    def matches():
        return service.store.matches()

    @app.get("/api/matches/{match_id}")
    def match_record(match_id:str):
        value=service.store.match(match_id)
        if not value:
            raise HTTPException(404,"Unknown match")
        return value

    def delete_match(match_id:str):
        with drive.lock:
            if drive.busy and drive.match_id==match_id:
                raise HTTPException(409,"Stop the match before deleting it")
        try:
            deleted=service.store.delete(match_id)
        except ValueError as exc:
            raise HTTPException(409,str(exc)) from exc
        if not deleted:
            raise HTTPException(404,"Unknown match")
        return {"deleted":match_id}

    if not lan_host:
        app.delete("/api/matches/{match_id}")(delete_match)

    @app.get("/api/replays")
    def replays():
        return [m for m in service.store.matches() if m["has_replay"]]

    @app.get("/api/replays/{match_id}")
    def replay_file(match_id:str):
        path=service.store.replay_path(match_id)
        if not path or not path.is_file():
            raise HTTPException(404,"Replay not found")
        return FileResponse(path,media_type="application/json",filename=f"rmuc-{match_id}.json")

    @app.post("/api/highlights")
    def highlight_clips(data:HighlightRequest):
        """The highlight windows of a finished match that the post-match reel replays."""
        try:
            return drive.highlight_clips(data.model_dump())
        except ValueError as exc:
            raise HTTPException(409,str(exc)) from exc

    assets=frontend_dir or ROOT/"frontend/dist"
    if room_code:
        from .lan_access import RoomAccess
        app.add_middleware(RoomAccess, host=lan_host, code=room_code)
    if dedicated_host:
        from .lan_host import DedicatedHost
        app.add_middleware(DedicatedHost, room=drive, lan_host=lan_host, assets=assets, stream=stream)
    if assets.exists():
        app.mount("/",BroadcastStaticFiles(directory=assets,html=True),name="frontend")
    return app


def serve(port=8765,sandbox="docker",submission_root=None):
    import uvicorn
    uvicorn.run(create_app(sandbox,submission_root),host="127.0.0.1",port=port,log_level="warning",ws_per_message_deflate=False)
