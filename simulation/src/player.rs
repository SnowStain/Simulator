//! Standalone player. A single simulation thread owns the engine and the
//! scheduler. Socket writers only retain the most recent published state.
#[path = "player/cloud.rs"]
mod cloud;
#[path = "player/browser.rs"]
mod browser;
#[path = "player/desktop.rs"]
mod desktop;
#[path = "player/history.rs"]
mod history;
#[path = "player/intel.rs"]
mod intel;
#[path = "player/lan_delta.rs"]
mod lan_delta;
mod navigation;
use sha2::{Digest, Sha256};
#[path = "player/net.rs"]
mod net;
#[path = "player/rig_import.rs"]
mod rig_import;
#[path = "player/panel.rs"]
mod panel;
#[path = "player/ping.rs"]
mod ping;
use axum::{
    extract::{
        ws::{Message, WebSocket, WebSocketUpgrade},
        Path, State,
    },
    http::StatusCode,
    response::{IntoResponse, Response},
    routing::get,
    Json, Router,
};
use rmuc_sim::{AiDifficulty, Engine, AI_DIFFICULTY_VERSION, RMUL_MAP, RMUL_SECONDS, RMUL_SLOTS};
use serde_json::{json, Value as V};
use std::{
    fs,
    io::Write,
    sync::{Arc, LazyLock, Mutex},
    time::{Duration, Instant},
};
use tokio::sync::watch;
use uuid::Uuid;
static DATA: LazyLock<V> =
    LazyLock::new(|| serde_json::from_str(include_str!("../../player/catalog.json")).unwrap());
const SIDES: [&str; 2] = ["red", "blue"];
fn rules() -> &'static V {
    &DATA["health"]["seasons"]["2027"]
}
fn health() -> V {
    let mut result = DATA["health"].clone();
    result["ai_difficulty_version"] = json!(AI_DIFFICULTY_VERSION);
    result
}
fn requested_difficulty(q: &V) -> Result<AiDifficulty, String> {
    if !q["ai_difficulty"].is_string() {
        return Err("无效的 AI 难度".into());
    }
    serde_json::from_value(q["ai_difficulty"].clone()).map_err(|_| "无效的 AI 难度".into())
}
fn initial_difficulty(league: bool, q: &V) -> Result<AiDifficulty, String> {
    if league || q.get("ai_difficulty").is_none() {
        return Ok(AiDifficulty::default());
    }
    requested_difficulty(q)
}
fn requested_map(q: &V) -> Result<bool, String> {
    match q.get("map") {
        None => Ok(false),
        Some(v) if v == "rmuc2027" => Ok(false),
        Some(v) if v == RMUL_MAP => Ok(true),
        _ => Err("不支持的比赛场地".into()),
    }
}
fn playable(league: bool, slot: &V) -> bool {
    slot.is_u64() && if league { matches!(slot.as_u64(), Some(1 | 3 | 7)) }
        else { rules()["roles"][slot.to_string()].is_string() }
}
fn uid() -> String {
    Uuid::new_v4().simple().to_string()
}
fn legal(team: &str, slot: &str, model: &V) -> bool {
    SIDES.contains(&team)
        && model.is_u64()
        && rules()["legal_models"].as_array().unwrap().contains(model)
        && rules()["roles"][slot].is_string()
        && DATA["drive/models"]["models"][model.to_string()]["role"] == rules()["roles"][slot]
}
// Rebuild the public display selection from preset IDs. Never retain client URLs,
// arbitrary properties, or a claimed identity for the partner.
fn set_crew(public: &mut V, value: &V) {
    let portrait = |id: &V| matches!(id.as_str(), Some("mecha" | "pilot" | "engineer" | "console" | "signal" | "stand" | "programmer" | "hyj" | "hope"));
    if value["style"] != "portrait" || !portrait(&value["operator"]) {
        return;
    }
    let mut crew = json!({"style":value["style"], "operator":value["operator"]});
    if portrait(&value["developer"]) {
        crew["developer"] = value["developer"].clone();
    }
    public["crew"] = crew;
}

struct Seat {
    ping: ping::Samples,
    session: String,
    token: String,
    public: V,
    private_rig: Option<String>,
    rig_cache: Vec<String>,
    rig_keys: u32,
    ready: bool,
    loaded: bool,
    skip: bool,
    confirmed: bool,
    paused: bool,
    sequence: u64,
    profile: V,
    input: navigation::pilot::Pilot,
    pending_input: Option<u64>,
    sampled_input: Option<(u64, u64)>,
    seen: Instant,
}
impl Seat {
    fn new(public: V) -> Self {
        Self {
            ping: Default::default(),
            session: String::new(),
            token: uid(),
            public,
            private_rig: None,
            rig_cache: Vec::new(),
            rig_keys: 0,
            ready: false,
            loaded: false,
            skip: false,
            confirmed: false,
            paused: false,
            sequence: 0,
            profile: V::Null,
            input: Default::default(),
            pending_input: None,
            sampled_input: None,
            seen: Instant::now(),
        }
    }
    fn team(&self) -> &str {
        self.public["team"].as_str().unwrap()
    }
    fn slot(&self) -> String {
        self.public["slot"].to_string()
    }
}
#[derive(Default)]
struct Room {
    league: bool,
    matrix_armor: bool,
    ai_difficulty: AiDifficulty,
    difficulty_revision: u64,
    cloud: cloud::Lobby,
    dedicated: bool,
    log: Vec<V>,
    grant: Option<String>,
    sequence: u64,
    lan: bool,
    players: Vec<Seat>,
    id: String,
    busy: bool,
    stop: bool,
    stage: u8,
    tick: u64,
    sample: u64,
    rev: u64,
    players_at_start: V,
    orders: Vec<V>,
}
const WATCH_LIMIT: usize = 4;
struct App {
    directory: Mutex<cloud::Directory>,
    url: String,
    instance: u64,
    room: Mutex<Room>,
    tx: watch::Sender<Option<Arc<Packet>>>,
    preview: V,
    lan: bool,
}
struct Packet {
    id: String,
    prematch: bool,
    revision: u64,
    base: Arc<String>,
    live: Option<Arc<lan_delta::View>>,
    player_views: [Option<Arc<lan_delta::View>>; 2],
    receiving: Vec<(String, usize, Option<(u64, u64)>)>,
    watch: Option<Arc<lan_delta::View>>,
}
type Shared = Arc<App>;
fn reply(r: Result<V, String>) -> Response {
    match r {
        Ok(v) => Json(v).into_response(),
        Err(e) => (StatusCode::CONFLICT, Json(json!({"detail":e}))).into_response(),
    }
}
fn profile_ok(slot: &str, v: &V) -> bool {
    rules()["roles"][slot] == "infantry"
        && ["power", "hp"].iter().any(|s| v["chassis"] == *s)
        && ["burst", "cooling"].iter().any(|s| v["weapon"] == *s)
}
impl Room {
    fn write_difficulty(&self, value: &mut V) {
        if !self.league {
            value["ai_difficulty"] = json!(self.ai_difficulty);
            value["ai_difficulty_version"] = json!(AI_DIFFICULTY_VERSION);
        }
    }
    fn write_lobby_difficulty(&self, value: &mut V) {
        self.write_difficulty(value);
        if !self.league {
            value["difficulty_revision"] = json!(self.difficulty_revision);
        }
    }
    fn check_difficulty(&self, q: &V) -> Result<(), String> {
        if self.league {
            return Ok(());
        }
        // Old clients can ready or start an unchanged lobby. After a change
        // even a late request from a previously ready player must be rejected.
        let current = match q.get("difficulty_revision") {
            Some(v) => v.as_u64() == Some(self.difficulty_revision),
            None => self.difficulty_revision == 0,
        };
        if !current {
            return Err("AI 难度已更改，请刷新房间并重新准备".into());
        }
        Ok(())
    }
    fn choose_difficulty(&mut self, q: &V) -> Result<(), String> {
        if self.league || self.busy {
            return Err("只能在 RMUC 备战时选择 AI 难度".into());
        }
        if q.get("difficulty_revision").is_none() {
            return Err("请刷新房间后选择 AI 难度".into());
        }
        self.check_difficulty(q)?;
        let level = requested_difficulty(q)?;
        if level != self.ai_difficulty {
            self.ai_difficulty = level;
            self.difficulty_revision += 1;
            for seat in &mut self.players {
                seat.ready = false;
            }
        }
        Ok(())
    }
    fn armor_style(&self) -> &'static str {
        if self.matrix_armor { "matrix" } else { "classic" }
    }
    fn choose_armor(&mut self, q: &V) -> Result<(), String> {
        if self.busy {
            return Err("只能在赛前选择装甲板".into());
        }
        self.matrix_armor = match q["armor_style"].as_str() {
            Some("classic") => false,
            Some("matrix") => true,
            _ => return Err("无效的装甲板样式".into()),
        };
        Ok(())
    }
    fn map(&self) -> &'static str {
        if self.league { RMUL_MAP } else { "rmuc2027" }
    }
    fn slots(&self) -> &'static [V] {
        static LEAGUE: LazyLock<V> = LazyLock::new(|| json!(RMUL_SLOTS));
        let slots = if self.league { &*LEAGUE } else { &rules()["slots"] };
        slots.as_array().unwrap()
    }
    fn default_lineup(&self) -> V {
        let mut lineup = json!({});
        for slot in self.slots() {
            let key = slot.to_string();
            lineup[&key] = rules()["default_lineup"][&key].clone();
        }
        lineup
    }
    fn find(&self, q: &V) -> Result<usize, String> {
        self.players
            .iter()
            .position(|p| q["player_id"] == p.token)
            .ok_or_else(|| "当前玩家没有该机位的控制权".into())
    }
    fn command(&mut self, q: &V, kind: &str) -> Result<V, String> {
        if !self.busy || self.stop || q["match_id"] != self.id {
            return Err("本次驾驶已结束，请返回备战".into());
        }
        let i = self.find(q)?;
        let p = &mut self.players[i];
        let seq = q["sequence"].as_u64().ok_or("驾驶指令格式错误")?;
        if seq <= p.sequence {
            return Err("驾驶指令已过期".into());
        }
        if kind == "control" {
            match q["command"].as_str().unwrap_or("") {
                "ready" => {
                    p.loaded = true;
                    p.paused = false
                }
                "skip_prematch" if self.stage == 0 => p.skip = true,
                "profile" if self.stage == 1 && profile_ok(&p.slot(), &q["profile"]) => {
                    p.profile = q["profile"].clone()
                }
                "confirm_profile"
                    if self.stage == 1
                        && (rules()["roles"][p.slot()] != "infantry" || !p.profile.is_null()) =>
                {
                    p.confirmed = true
                }
                "pause" => {
                    p.paused = true;
                    p.pending_input = None;
                    p.input = Default::default()
                }
                "resume" => p.paused = false,
                "stop" => {
                    if self.lan && self.players.len() > 1 {
                        self.players.remove(i);
                    } else {
                        self.stop = true;
                    }
                    return Ok(json!({"ok":true}));
                }
                _ => return Err("驾驶指令格式错误".into()),
            }
        } else {
            if p.paused || !p.loaded || self.stage < 2 || (self.league && self.stage == 2) || !q["action"].is_object() {
                return Err("比赛尚未开始或已暂停".into());
            }
            if q["team"] != p.public["team"] || q["slot"] != p.public["slot"] {
                return Err("驾驶机位不符".into());
            }
            let tick = q["tick"].as_u64().ok_or("驾驶画面已过期")?;
            if !(tick..=tick.saturating_add(7)).contains(&self.tick)
                || (self.stage == 2) != q["countdown"].is_number()
                || self.stage == 2
                    && q["countdown"]
                        .as_u64()
                        .is_none_or(|v| v > self.sample || self.sample - v > 7)
                || !q["action"]["aim_point"].is_null()
                    && q["action"]["aim_point"].as_array().is_none_or(|a| {
                        a.len() != 3
                            || a.iter().any(|v| {
                                v.as_f64()
                                    .is_none_or(|x| !(-2147483648.0..2147483648.0).contains(&x))
                            })
                    })
            {
                return Err("驾驶画面已过期".into());
            }
            if p.private_rig.is_some() {
                p.rig_keys = q["action"]["rig_keys"].as_u64().unwrap_or(0) as u32;
            }
            p.input.send(q, &p.public["model"]);
            p.pending_input = Some(seq);
        }
        p.sequence = seq;
        p.seen = Instant::now();
        Ok(json!({"ok":true}))
    }
    fn end_round(&mut self, completed: bool) {
        self.busy = false;
        if !self.lan || !completed {
            self.players.clear();
            self.cloud.finish();
            return;
        }
        // Keep identity, rig cache and host order. begin() resets the driving state.
        for seat in &mut self.players {
            seat.ready = false;
            seat.seen = Instant::now();
        }
    }
    fn rigs_synced(&self, driver: &Seat) -> bool {
        self.players.iter().filter_map(|p| p.public["rig_id"].as_str())
            .all(|id| driver.rig_cache.iter().any(|known| known == id))
    }
    fn lobby(&self, i: Option<usize>, download: bool) -> V {
        let mut result = json!({"busy":self.busy,"dedicated":self.dedicated,"you":i.map(|k|&self.players[k].public),"players":self.players.iter().enumerate().map(|(j,p)|{let mut v=p.public.clone();v["ready"]=json!(p.ready);v["host"]=json!(j==0);v}).collect::<Vec<_>>()});
        result["map"] = json!(self.map());
        result["armor_style"] = json!(self.armor_style());
        self.write_lobby_difficulty(&mut result);
        for (row, seat) in result["players"].as_array_mut().unwrap().iter_mut().zip(&self.players) {
            row["ping"] = seat.ping.summary(Instant::now());
            row["rigs_synced"] = json!(self.rigs_synced(seat));
        }
        if i.is_none() && self.busy {
            result["watch_match"] = json!(self.id);
            result["watch_free"] = json!(WATCH_LIMIT - self.cloud.watching())
        }
        if let Some(index) = i {
            if self.busy {
                result["match"] = json!({"match_id":self.id,"sequence":self.players[index].sequence,"players":self.players_at_start});
                self.write_difficulty(&mut result["match"]);
            }
            // Only a seated driver's state poll may fetch missing packages.
            // Start responses contain IDs only. A fresh page can recover via state.
            if download {
                for p in &self.players {
                    if let (Some(id), Some(blob)) = (p.public["rig_id"].as_str(), &p.private_rig) {
                        if !self.players[index].rig_cache.iter().any(|known| known == id) {
                            result["rig_downloads"][id] = json!(blob);
                        }
                    }
                }
            }
        }
        result
    }
    fn begin(&mut self, app: &Shared, q: &V) -> Result<V, String> {
        if self.lan && self.players.iter().any(|p| !self.rigs_synced(p)) {
            return Err("请等待所有驾驶员接收私人机体".into());
        }
        if self.busy {
            return Err("本局已开始，请等下一局".into());
        }
        let mut lineups = json!({});
        let mut modes = json!({});
        let mut skins = json!({"red":{},"blue":{}});
        let mut deployments = json!({});
        let mut teams = json!({});
        let user = &self.players[0];
        let spectate = !self.lan && q["spectate"] == true;
        let mut seats = vec![];
        let mut orders = json!({"red":{},"blue":{}});
        for side in SIDES {
            let mut lineup = if self.lan {
                self.default_lineup()
            } else if side == user.team() {
                q["lineup"].clone()
            } else if q["opponent_lineup"].is_null() {
                self.default_lineup()
            } else {
                q["opponent_lineup"].clone()
            };
            if !lineup.is_object() {
                return Err("无效机位或型号".into());
            }
            for p in &self.players {
                if side == p.team() {
                    lineup[p.slot()] = p.public["model"].clone()
                }
            }
            if lineup.as_object().map(|x| x.len())
                != Some(self.slots().len())
            {
                return Err("无效机位或型号".into());
            }
            let mut list = vec![];
            let mut cards = vec![];
            for s in self.slots() {
                let slot = s.to_string();
                let m = &lineup[&slot];
                if !legal(side, &slot, m) {
                    return Err("机体与机位不符".into());
                }
                let role = &rules()["roles"][&slot];
                let human = self
                    .players
                    .iter()
                    .find(|p| !spectate && side == p.team() && slot == p.slot());
                let mode = if human.is_some() {
                    "player"
                } else {
                    q["modes"][side][&slot].as_str().unwrap_or("ai")
                };
                if self.league && ((s == 7 && human.is_none() && !matches!(mode, "ai" | "off")) ||
                    (human.is_none() && mode == "player")) {
                    return Err("RMUL 机位控制方式无效".into());
                }
                modes[side][&slot] = json!(mode);
                if mode == "off" {
                    continue;
                }
                list.push(json!({"slot":s,"model":m}));
                let model = &DATA["drive/models"]["models"][m.to_string()];
                cards.push(json!({"model":m,"name":human.map(|p|&p.public["name"]).unwrap_or(&model["name"]),"version":""}));
                let skin = match m.as_u64().unwrap() {
                    2711 => "heavy-concept",
                    2712 => "heavy-dual",
                    2771 if self.lan && human.is_some_and(|p| p.public["friction_wheels"] == 3) => "dogleg-three",
                    2771 if !self.lan && q[format!("{side}_skins")]["2771"] == "dogleg-three" => "dogleg-three",
                    2771 => "dogleg",
                    // LAN head choices are per seat. Both infantry can use 305.
                    305 if self.lan || side != user.team() && q["opponent_lineup"].is_null() => {
                        "balance"
                    }
                    _ => q[format!("{side}_skins")][m.to_string()]
                        .as_str()
                        .unwrap_or(""),
                };
                if let Some(entry) = DATA["drive/models"]["builtin_skins"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .find(|v| v["id"] == skin && v["base_model"] == *m)
                {
                    skins[side][m.to_string()] = entry.clone()
                }
                if mode == "idle" {
                    orders[side][&slot] = json!({"move":[0.,0.],"fire":false,"brake":true})
                } else if role != "aerial" && mode == "ai" {
                    seats.push(json!({"team":side,"slot":s,"kind":if role=="heavy"{"heavy"}else{"ground"}}))
                } else if !matches!(mode, "player" | "ai") {
                    return Err("控制设置包含无效机位".into());
                }
            }
            teams[side] = json!({"name":if side=="red"{"红方卡组"}else{"蓝方卡组"},"mode":"adaptive","controller":"independent","version":format!("{:x}",Sha256::digest(serde_json::to_vec(&cards).unwrap()))[..16].to_owned(),"display_name":if side=="red"{"ARTINX"}else{"BRTINX"},"cards":cards});
            deployments[side] = json!(list);
            lineups[side] = lineup;
        }
        let duration = if self.league { RMUL_SECONDS } else { 420 };
        let series = q.get("rmul_series").filter(|_| self.league && !self.lan);
        let detailed_mechanisms = q["detailed_mechanisms"] == true;
        let mut e = Engine::new_for_round(
            42,
            duration as f64,
            self.map(),
            Some(serde_json::from_value(deployments.clone()).map_err(|_| "无效机位或型号")?),
            None,
            true,
            series,
        )?.with_player_mechanisms(detailed_mechanisms);
        let test_drive = !self.lan && q["test_drive"] == true;
        if !self.league && !test_drive {
            e.set_ai_difficulty(self.ai_difficulty);
        }
        let mut sentry = json!({});
        for p in &self.players {
            if rules()["roles"][p.slot()] == "aerial" {
                sentry[p.team()] = json!(q["sentry_mode"].as_str().unwrap_or("automatic"))
            }
        }
        e.configure_gimbals(&skins);
        let mut layouts = json!({});
        let mut mounts = json!({});
        if self.lan {
            for p in &self.players {
                if p.private_rig.is_some() {
                    let id=format!("{}-{}", p.team(), p.slot());
                    layouts[&id] = p.public["private_armor"].clone();
                    if !p.public["private_mounts"].is_null(){mounts[&id]=p.public["private_mounts"].clone();}
                }
            }
        } else if !q["private_armor"].is_null() {
            layouts = q["private_armor"].clone();
            if !q["private_mounts"].is_null(){mounts=q["private_mounts"].clone();}
        }
        e.configure_private_armor(&layouts)?;
        e.configure_private_mounts(&mounts)?;
        if self.lan {
            for robot in &mut e.robots {
                if robot.design_slot() == 305 {
                    let three = self.players.iter().any(|p| {
                        p.team() == robot.team && p.public["slot"] == robot.slot
                            && p.public["friction_wheels"] == 3
                    });
                    robot.friction_wheels = three.then_some(3);
                }
            }
        }
        e.configure_sentries_2027(Some(&sentry), None)?;
        let mut sched = navigation::Scheduler::default();
        sched.setup(&e, &json!({"interval":2,"orders":orders,"seats":seats,"modes":modes}))?;
        self.id = uid();
        // A fast rematch subscription must not see the previous final packet
        // while the simulation thread is preparing this round's first frame.
        app.tx.send_replace(None);
        self.players_at_start = json!(self.players.iter().filter(|_| !spectate).map(|p| &p.public).collect::<Vec<_>>());
        let driver = json!({"spectate":spectate,"team":user.team(),"slot":user.public["slot"],"season":"2027","lineup":lineups[user.team()],"lineups":lineups,"modes":modes,"players":self.players_at_start});
        let init = e.dynamic_snapshot();
        let meta = json!({"season":"2027","map":self.map(),"match_id":self.id,"dt":0.05,"seed":42,"duration":duration,"api_version":3,"engine":"rust","rules":e.rules_profile(),"teams":teams,"player_terrain":true,"lineups":deployments,"skins":skins,"driver":driver,"engine_hash":init["engine_hash"],"rules_hash":init["rules_hash"],"sentry_modes":sentry});
        let mut meta = meta;
        if mounts != json!({}) { meta["private_mounts"] = mounts; }
        if layouts != json!({}) { meta["private_armor"] = layouts; }
        meta["detailed_mechanisms"] = json!(detailed_mechanisms);
        meta["armor_style"] = json!(self.armor_style());
        if !test_drive { self.write_difficulty(&mut meta); }
        if let Some(s) = series { meta["rmul_series"] = s.clone(); }
        let mut credentials = json!({"ok":true,"match_id":self.id,"player_id":user.token});
        if !test_drive { self.write_difficulty(&mut credentials); }
        self.log.clear();
        self.orders.clear();
        self.sequence = 0;
        self.busy = true;
        if test_drive {
            meta["test_drive"] = json!(true);
            self.stage = 3;
        } else {
            self.stage = 0;
        }
        self.tick = 0;
        self.stop = false;
        self.sample = 0;
        for p in &mut self.players {
            p.loaded = false;
            p.skip = false;
            p.confirmed = false;
            p.paused = false;
            p.input = Default::default();
            p.pending_input = None;
            p.sampled_input = None;
            p.profile = V::Null;
            p.seen = Instant::now()
        }
        let a = app.clone();
        std::thread::spawn(move || play(a, e, sched, meta));
        Ok(credentials)
    }
}

fn play(app: Shared, mut e: Engine, mut scheduler: navigation::Scheduler, meta: V) {
    let base = json!(e
        .static_snapshot()
        .into_iter()
        .collect::<std::collections::BTreeMap<_, _>>());
    let fixed = Arc::new(
        json!({"type":"static","state":{"frame":base,"match_id":meta["match_id"]}}).to_string(),
    );
    let mut frame = e.dynamic_snapshot();
    let profiles = if e.court.name == RMUL_MAP {
        // RMUL 2027 table 3-4, before choices are locked for the whole game.
        json!({
            "infantry_chassis":{"power":{"hp":300,"power_w":90},"hp":{"hp":350,"power_w":75}},
            "infantry_weapon":{"burst":{"max_heat":230,"cooling":14},"cooling":{"max_heat":88,"cooling":24}}
        })
    } else { DATA["profiles"].clone() };
    let mut log = if meta["test_drive"] == true { None } else {
        Recording::new(&meta, &base, &frame)
            .map_err(|e| eprintln!("Replay: {e}"))
            .ok()
    };
    let mut actions = vec![];
    let mut destinations = std::collections::BTreeMap::<String, (V, bool, Option<u64>)>::new();
    let mut countdown = vec![];
    let mut outside = std::collections::BTreeSet::new();
    let mut elapsed = 0u64;
    let mut error = None;
    let mut cache = [V::Null, V::Null];
    let mut recent = [lan_delta::Recent::default(), lan_delta::Recent::default()];
    let mut watch_recent = lan_delta::Recent::default();
    let mut host_recent = lan_delta::Recent::default();
    let workers = std::thread::available_parallelism().map_or(1, |n| (n.get() / 2).clamp(1, 3));
    loop {
        let now = Instant::now();
        let mut room = app.room.lock().unwrap();
        if room.lan {
            if room
                .players
                .iter()
                .all(|p| p.seen.elapsed().as_secs() >= 45)
            {
                room.stop = true
            } else {
                room.players.retain(|p| p.seen.elapsed().as_secs() < 45)
            }
        } else if app.tx.receiver_count() == 0 && room.players[0].seen.elapsed().as_secs() > 90 {
            room.stop = true
        }
        let mut paused = !room.lan && room.players[0].paused;
        let loaded = room.players.iter().all(|p| p.loaded);
        let stage_ticks = |stage| match stage {
            // Both modes use introSeconds: 14.3 s of cards + 2.4 s per robot at 20 Hz.
            0 => 286 + 48 * e.robots.len() as u64,
            1 => 300,
            _ => 100,
        };
        let duration = stage_ticks(room.stage);
        if room.stage < 3 && loaded && !paused {
            if elapsed >= duration
                || room.stage == 0 && room.players.iter().all(|p| p.skip)
                || room.stage == 1 && room.players.iter().all(|p| p.confirmed)
            {
                room.stage += 1;
                if room.stage == 1 && meta["driver"]["spectate"] == true { room.stage = 2; }
                elapsed = 0;
                if room.stage == 3 {
                    for p in &mut room.players {
                        p.pending_input = None;
                        p.input = Default::default()
                    }
                }
            }
        }
        let stage = room.stage;
        let mut prematch = match stage {
            0 => json!({"stage":"self_check","lineup":true,"profiles":profiles}),
            1 => {
                json!({"stage":"self_check","lineup":false,"profiles":profiles,"selection":room.players[0].profile})
            }
            2 => json!({"stage":"countdown","sample":elapsed,"outside":!outside.is_empty()}),
            _ => V::Null,
        };
        if stage < 3 {
            let ticks = stage_ticks(stage);
            prematch["remaining"] = json!(ticks.saturating_sub(elapsed) as f64 / 20.);
            prematch["duration"] = json!(ticks as f64 / 20.);
        }
        let done = room.stop || e.status == "finished" || error.is_some();
        if done && e.status != "finished" {
            e.finish(None, "stopped");
            frame = e.dynamic_snapshot();
            paused = false;
        }
        if done {
            if let Some(rec) = log.take() {
                if let Err(err) = rec.finish(&e, &frame, &actions, &meta) {
                    error = Some(err.to_string());
                }
            }
        }
        if room.lan {
            // Share the lobby's server-measured samples without session keys or rig data.
            let sampled_at = Instant::now();
            frame["player_seats"] = json!(room.players.iter().map(|p|
                (&p.public["team"], &p.public["slot"], p.ping.summary(sampled_at))).collect::<Vec<_>>());
        }
        room.tick = e.tick;
        room.rev += 1;
        room.sample = elapsed;
        let state = json!({"frame":frame,"revision":room.rev,"paused":paused,"speed":1,"error":error,"metadata":meta,"sandbox":"trusted-local","match_id":room.id,"events":frame["events"],"player":null,"busy":!done,"prematch":prematch,"strategy_version":0});
        let receiving: Vec<_> = room
            .players
            .iter()
            .filter(|p| {
                frame["robots"].as_array().unwrap().iter().any(|r| {
                    r["team"] == p.public["team"]
                        && r["slot"] == p.public["slot"]
                        && r["red_card"] != true
                })
            })
            .map(|p| (p.token.clone(), usize::from(p.team() == "blue"), p.sampled_input))
            .collect();
        let watching=meta["driver"]["spectate"]==true;
        let player_views = std::array::from_fn(|i| {
            if !receiving.iter().any(|(_, side, _)| *side == i) {
                return None;
            }
            let mut v = state.clone();
            if watching {
                v["radar_side"]=json!("watch");
                v["frame"]["ai_routes"]=scheduler.watch_routes(&e,&destinations);
            } else { intel::project(&mut v, Some(SIDES[i]), &mut cache[i], &base["court"]); }
            Some(recent[i].publish(v,room.rev))
        });
        let watch = if room.cloud.streaming()
            || receiving.len() != room.players.len()
            || done
        {
            let mut v = state.clone();
            intel::project(&mut v, None, &mut V::Null, &base["court"]);
            v["radar_side"] = json!("watch");
            v["frame"]["ai_routes"]=scheduler.watch_routes(&e,&destinations);
            if let Some(m) = v["metadata"].as_object_mut() {
                m.retain(|k, _| {
                    matches!(
                        k.as_str(),
                        "skins" | "armor_style" | "season" | "map" | "match_id" | "duration" | "dt"
                            | "ai_difficulty" | "ai_difficulty_version"
                    )
                });
            }
            if let Some(m) = v["prematch"].as_object_mut() {
                m.retain(|k, _| {
                    matches!(
                        k.as_str(),
                        "stage" | "remaining" | "duration" | "lineup" | "sample"
                    )
                });
            }
            Some(watch_recent.publish(v, room.rev))
        } else {
            None
        };
        app.tx.send_replace(Some(Arc::new(Packet {
            id: room.id.clone(),
            prematch: stage < 3 && !done,
            revision: room.rev,
            base: fixed.clone(),
            player_views,
            receiving,
            watch,
            live: room.dedicated.then(|| host_recent.publish(state, room.rev)),
        })));
        if done {
            let completed = !room.stop && error.is_none();
            room.end_round(completed);
            drop(room);
            return;
        }
        if paused || !loaded || stage < 2 || room.league && stage == 2 {
            if loaded && !paused {
                elapsed += 1
            }
            drop(room);
            std::thread::sleep(Duration::from_millis(50).saturating_sub(now.elapsed()));
            continue;
        }
        let mut cmd = json!({"red":{},"blue":{}});
        let mut manual = cmd.clone();
        let mut has_input = false;
        for p in room.players.iter_mut().filter(|_| meta["driver"]["spectate"] != true) {
            let team = p.team().to_owned();
            let slot = p.slot();
            if rules()["roles"][&slot] == "aerial" {
                continue;
            }
            let Some(robot) = frame["robots"]
                .as_array()
                .unwrap()
                .iter()
                .find(|r| r["team"] == team && r["slot"] == p.public["slot"])
            else {
                continue;
            };
            let (mut action, active) = p.input.sample(
                &frame,
                robot,
                &e,
                &e.robot_models[&robot["model_slot"].to_string()],
            );
            has_input |= active;
            if stage == 3 {
                if let Some(seq) = p.pending_input.take().filter(|_| active) {
                    p.sampled_input = Some((seq, e.tick + 1));
                }
            }
            if e.tick == 0 && !p.profile.is_null() {
                action["profile"] = p.profile.clone()
            }
            cmd[&team][&slot] = action;
            manual[&team][&slot] = V::Null;
        }
        if stage == 2 {
            if has_input || !countdown.is_empty() {
                for (id, distance) in e.countdown_distances(&cmd) {
                    if distance > 5.0
                        && room
                            .players
                            .iter()
                            .any(|p| format!("{}-{}", p.team(), p.slot()) == id)
                    {
                        outside.insert(id);
                    }
                }
                countdown.push(cmd);
                frame = e.dynamic_snapshot()
            }
            elapsed += 1;
            drop(room);
            std::thread::sleep(Duration::from_millis(50).saturating_sub(now.elapsed()));
            continue;
        }
        if e.tick == 0 {
            cmd["player_drive"] = json!(true);
            if !outside.is_empty() {
                cmd["referee"] = json!(outside
                    .iter()
                    .map(|id| json!({"kind":"red","robot":id,"reason":"倒计时距己方基地超过 5 米"}))
                    .collect::<Vec<_>>())
            }
            cmd["player_field"] = json!(true);
            if !room.league {
                cmd["player_pickup_lift"] = json!(true);
                cmd["step_base_armor"] = json!(true);
                cmd["player_armor"] = meta["driver"]["team"].clone();
            }
            if !countdown.is_empty() {
                cmd["countdown_actions"] = json!(std::mem::take(&mut countdown))
            }
        }
        if let Some(v) = room.log.last().filter(|v| v["tick"].is_null()) {
            cmd["referee"] = json!([v["command"]])
        }
        if !room.orders.is_empty() {
            cmd["commander"] = json!(std::mem::take(&mut room.orders))
        }
        drop(room);
        if e.court.name != RMUL_MAP {
            e.command_ai_hangars(&meta["driver"]["modes"], &mut cmd, &scheduler.commander);
        }
        let mut patrols = vec![];
        if !destinations.is_empty() {
            if let Ok(plan) = scheduler.plan(&e, workers) {
                destinations.retain(|id,(goal,fresh,until)|{
                    let Some(robot)=e.robots.iter().find(|r|&r.id==id) else{return false};
                    if robot.red_card||until.is_some_and(|t|e.tick>=t||!robot.alive){return false}
                    if !robot.alive{*fresh=true;return true}
                    if *fresh{
                        if let Ok(snap)=scheduler.route(&e,&json!({"id":id,"goal":goal,"commander":true,"snap":true,"reset":true})){
                            if snap["goal"].is_array(){*goal=snap["goal"].clone();}
                        }
                    }
                    let Ok(next)=scheduler.route(&e,&json!({"id":id,"goal":goal,"commander":true,"reset":fresh,"reachable":true}))else{return false};
                    *fresh=false;if next["patrol"]==true{until.get_or_insert(e.tick+300);patrols.push(id.clone());}
                    let slot=robot.slot.to_string();let mut a=plan["actions"][&robot.team][&slot].clone();
                    let Some(fields)=a.as_object_mut()else{return false};
                    if next["cross"]==true || next["motion"]["transform"].is_boolean() || next["motion"]["climb"].is_number() {
                        fields.remove("yaw_rate");
                        fields.remove("scan_trim_yaw");
                    }
                    for key in ["heading","yaw_boost","climb","power","jump","transform","crouch","leg_height","lean"]{fields.remove(key);}
                    fields.insert("brake".into(),json!(false));
                    if let Some(m)=next["motion"].as_object(){fields.extend(m.clone())}
                    cmd[&robot.team][&slot]=a;true
                });
            }
        }
        match scheduler.step(
            &mut e,
            workers,
            &json!({"commands":cmd,"manual":manual,"patrols":patrols,"speed":1}),
        ) {
            Ok((f, applied)) => {
                if applied["referee"].is_array() {
                    if let Some(v) = app.room.lock().unwrap().log.last_mut() {
                        v["events"] = f["events"].clone();
                        v["tick"] = json!(e.tick);
                    }
                }
                if let Some(orders) = applied["commander"].as_array() {
                    for event in f["events"]
                        .as_array()
                        .unwrap()
                        .iter()
                        .filter(|v| v["type"] == "commander_applied")
                    {
                        if let (Some(id), Some(order)) = (
                            event["robot"].as_str(),
                            orders.iter().find(|o| {
                                o["request_id"] == event["request_id"]
                                    && o["action"]["marker"].is_array()
                            }),
                        ) {
                            destinations
                                .insert(id.into(), (order["action"]["marker"].clone(), true, None));
                        }
                    }
                }
                frame = f;
                actions.push(applied);
                if let Some(rec) = &mut log {
                    if let Err(err) = rec.frame(&frame) {
                        eprintln!("Replay: {err}");
                        log = None
                    }
                }
                scheduler.set_marked(destinations.keys());
                if let Err(err) = scheduler.wait(&e, workers) {
                    error = Some(err)
                }
            }
            Err(err) => error = Some(err),
        }
    }
}
static ARCHIVE: LazyLock<String> = LazyLock::new(|| {
    std::env::var("RMUC_USER_DATA")
        .map(|p| format!("{p}/native"))
        .unwrap_or_else(|_| ".soul_data/native".into())
});
struct Recording {
    out: std::io::BufWriter<fs::File>,
    path: String,
    last: u64,
    offsets: Vec<u64>,
    base: V,
}
impl Recording {
    fn new(meta: &V, base: &V, frame: &V) -> std::io::Result<Self> {
        fs::create_dir_all(&*ARCHIVE)?;
        let path = format!("{}/{}", *ARCHIVE, meta["match_id"].as_str().unwrap());
        let mut out = std::io::BufWriter::new(fs::File::create(format!("{path}.part"))?);
        write!(
            out,
            "{{\"format\":\"rmuc-replay-v4\",\"metadata\":{meta},\"static\":{base},\"frames\":["
        )?;
        let mut r = Self {
            out,
            path,
            last: 0,
            offsets: vec![],
            base: base.clone(),
        };
        r.frame(frame)?;
        Ok(r)
    }
    fn frame(&mut self, v: &V) -> std::io::Result<()> {
        use std::io::Seek;
        if self.last != 0 {
            write!(self.out, ",")?
        }
        self.last = self.out.stream_position()?;
        self.offsets.push(self.last);
        serde_json::to_writer(&mut self.out, v)?;
        Ok(())
    }
    fn finish(mut self, e: &Engine, frame: &V, actions: &[V], meta: &V) -> std::io::Result<()> {
        use std::io::Seek;
        self.out.seek(std::io::SeekFrom::Start(self.last))?;
        let result = json!({"time":frame["time"],"teams":frame["teams"],"digest":e.digest(),"winner":frame["winner"],"reason":frame["reason"],"ticks":e.tick,"policy_errors":0});
        write!(self.out, "{frame}],\"actions\":")?;
        serde_json::to_writer(&mut self.out, actions)?;
        write!(self.out, ",\"diagnostics\":[],\"result\":{result}}}")?;
        self.out.flush()?;
        let end = self.out.stream_position()?;
        self.out.get_ref().set_len(end)?;
        drop(self.out);
        fs::rename(format!("{}.part", self.path), format!("{}.json", self.path))?;
        fs::write(
            format!("{}.index", self.path),
            json!({"static":self.base,"offsets":self.offsets}).to_string(),
        )?;
        let record = json!({"created_at":std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_millis() as u64,"replay_bytes":end,"id":meta["match_id"],"status":"finished","metadata":meta,"result":result,"has_replay":true,"has_video":false,"created":std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_secs_f64()});
        fs::write(format!("{}.record", self.path), record.to_string())
    }
}

fn clips(id: &str, q: &V) -> Result<V, String> {
    use std::io::{BufReader, Seek, SeekFrom};
    let at = q["at"]
        .as_array()
        .filter(|a| (1..=12).contains(&a.len()))
        .ok_or("这场比赛没有留下可用的逐帧数据")?;
    let before = q["before"].as_f64().unwrap_or(1.5);
    let seconds = q["seconds"].as_f64().unwrap_or(5.);
    if !(0.0..=10.).contains(&before)
        || seconds <= 0.
        || seconds > 30.
        || !safe(id)
        || q["match_id"] != id
    {
        return Err("这场比赛已不在内存中，无法回放高光片段".into());
    }
    let path = format!("{}/{}", *ARCHIVE, id);
    let load = |ext: &str| -> Result<V, String> {
        serde_json::from_slice(&fs::read(format!("{path}.{ext}")).map_err(|e| e.to_string())?)
            .map_err(|e| e.to_string())
    };
    let index = load("index")?;
    let offsets = index["offsets"]
        .as_array()
        .filter(|o| o.len() > 1)
        .ok_or("这场比赛没有留下可用的逐帧数据")?;
    let mut stream =
        BufReader::new(fs::File::open(format!("{path}.json")).map_err(|e| e.to_string())?);
    let mut frames = vec![];
    let mut windows = vec![];
    for point in at {
        let time = point.as_f64().ok_or("无效时间")?;
        let start = (((time - before) / 0.05).round_ties_even() as usize).min(offsets.len() - 1);
        let count = ((seconds / 0.05).round_ties_even() as usize).clamp(1, offsets.len() - start);
        windows
            .push(json!({"start":frames.len(),"count":count,"time":time,"from":start as f64/20.}));
        for offset in &offsets[start..start + count] {
            stream
                .seek(SeekFrom::Start(offset.as_u64().ok_or("无效时间")?))
                .map_err(|e| e.to_string())?;
            frames.push(
                serde_json::Deserializer::from_reader(&mut stream)
                    .into_iter::<V>()
                    .next()
                    .ok_or("无效时间")?
                    .map_err(|e| e.to_string())?,
            );
        }
    }
    Ok(
        json!({"format":"rmuc-replay-v4","metadata":load("record")?["metadata"],"static":index["static"],"frames":frames,"windows":windows}),
    )
}
fn process(app: &Shared, path: &str, q: &V) -> Result<V, String> {
    let mut room = app.room.lock().unwrap();
    if path == "highlights" && !room.busy && q["match_id"] == room.id {
        let id = room.id.clone();
        drop(room);
        return clips(&id, q);
    }
    if path == "drive/start" && !room.lan {
        if room.busy {
            return Err("本局已开始，请等下一局".into());
        }
        let league = requested_map(q)?;
        if q["season"] != "2027"
            || !q["lineup"].is_object()
            || !q["slot"].is_u64()
            || !SIDES.contains(&q["team"].as_str().unwrap_or(""))
            || !playable(league, &q["slot"])
        {
            return Err("无效机位或型号".into());
        }
        room.ai_difficulty = initial_difficulty(league, q)?;
        room.league = league;
        room.matrix_armor = false;
        if q.get("armor_style").is_some() { room.choose_armor(q)?; }
        let mut public = json!({"team":q["team"],"slot":q["slot"],"model":q["lineup"][q["slot"].to_string()],"name":"本地玩家"});
        set_crew(&mut public, &q["crew"]);
        room.players = vec![Seat::new(public)];
        return room.begin(app, q);
    }
    if path == "drive/control" || path == "drive/input" {
        return room.command(
            q,
            if path == "drive/control" {
                "control"
            } else {
                "input"
            },
        );
    }
    if path == "commander" {
        let idx = room.find(q)?;
        let p = &room.players[idx];
        let seq = q["sequence"].as_u64().unwrap_or_default();
        if !room.busy
            || room.id != q["match_id"]
            || room.stage != 3
            || p.paused
            || p.team() != q["team"]
            || rules()["roles"][p.slot()] != "aerial"
            || p.sequence >= seq
            || !q["action"].is_object()
            || !q["action"]["radar_wave"].is_null()
            || !q["request_id"].is_string()
            || room.players.iter().any(|x| {
                x.team() == p.team() && x.public["slot"] == q["slot"] && x.slot() != p.slot()
            })
        {
            return Err("仅指挥手可向己方下达指令".into());
        }
        if room
            .orders
            .iter()
            .any(|o| o["team"] == q["team"] && o["slot"] == q["slot"])
        {
            return Err("上一条指挥指令尚未结算".into());
        }
        room.players[idx].sequence = seq;
        room.orders.push(json!({"team":q["team"],"slot":q["slot"],"request_id":q["request_id"],"action":q["action"]}));
        return Ok(json!({"ok":true,"request_id":q["request_id"],"queued":true,"receipt":null}));
    }
    lan_action(app, &mut room, path, q, false)
}
fn lan_action(app: &Shared, room: &mut Room, path: &str, q: &V, cloud: bool) -> Result<V, String> {
    if !room.lan {
        return Err("无效机位或型号".into());
    }
    if !room.busy {
        room.players.retain(|p| p.seen.elapsed().as_secs() < 45)
    }
    let mut i = if q["player_id"].is_null() {
        None
    } else {
        Some(room.find(q)?)
    };
    if let Some(k) = i {
        room.players[k].seen = Instant::now();
        if let Some(cache) = q["rig_cache"].as_array() {
            room.players[k].rig_cache = room.players.iter()
                .filter_map(|p| p.public["rig_id"].as_str())
                .filter(|id| cache.iter().take(32).any(|v| v.as_str() == Some(*id)))
                .map(str::to_owned).collect();
        }
    }
    if !room.busy && !room.dedicated && room.players.is_empty() && !room.cloud.has_creator() {
        room.matrix_armor = false;
        room.ai_difficulty = AiDifficulty::default();
        room.difficulty_revision = 0;
    }
    if path == "lan/state" {
        return Ok(room.lobby(i, !cloud));
    }
    if room.busy {
        return Err("本局已开始，请等下一局".into());
    }
    match path {
        "lan/join" => {
            let league = requested_map(q)?;
            if ((room.dedicated && !cloud) || !room.players.is_empty() || room.cloud.has_creator()) && league != room.league {
                return Err("房间赛制已更换，请刷新后重试".into());
            }
            let name = q["name"].as_str().unwrap_or("").trim();
            if name.is_empty()
                || !playable(league, &q["slot"])
                || name.chars().count() > 16
                || name.chars().any(char::is_control)
                || !legal(
                    q["team"].as_str().unwrap_or(""),
                    &q["slot"].to_string(),
                    &q["model"],
                )
            {
                return Err("无效机位或型号".into());
            }
            if room.players.iter().enumerate().any(|(j, p)| {
                Some(j) != i && p.public["team"] == q["team"] && p.public["slot"] == q["slot"]
            }) {
                return Err("机位已被占用".into());
            }
            let mut v = json!({"team":q["team"],"slot":q["slot"],"model":q["model"],"name":name});
            let rig = match &q["private_rig"] {
                V::Null if q.get("private_rig").is_none() => i.and_then(|k| {
                    let p = &room.players[k];
                    if p.public["model"] == q["model"] && p.public["team"] == q["team"] && p.public["slot"] == q["slot"] {
                        p.private_rig.clone()
                    } else { None }
                }),
                V::Null => None,
                V::String(s) if (!room.dedicated || cloud)
                    && rules()["roles"][q["slot"].to_string()] != "aerial"
                    && s.starts_with("H4sI") && s.len() <= 2_800_000
                    && s.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'+' | b'/' | b'=')) => {
                    let used: usize = room.players.iter().enumerate().filter(|(j,_)| Some(*j) != i)
                        .filter_map(|(_,p)| p.private_rig.as_ref().map(String::len)).sum();
                    if used + s.len() > 6_000_000 {
                        return Err("房间私人机体总量超过 6 MB，请简化网格".into());
                    }

                    Some(s.clone())
                }
                _ => return Err("私人机体数据无效或该机位不支持".into())
            };
            if let Some(blob) = &rig {
                v["private_armor"] = match i {
                    Some(k) if q.get("private_rig").is_none() => room.players[k].public["private_armor"].clone(),
                    _ => json!(Engine::inspect_private_armor(&q["private_armor"])?),
                };
                let mounts=match i {
                    Some(k) if q.get("private_rig").is_none()=>&room.players[k].public["private_mounts"],
                    _=>&q["private_mounts"],
                };
                if !mounts.is_null(){
                    Engine::inspect_private_mounts(mounts)?;
                    v["private_mounts"]=mounts.clone();
                }
                v["has_rig"] = json!(true);
                v["rig_bytes"] = json!(blob.len());
                v["rig_id"] = match i {
                    Some(k) if q.get("private_rig").is_none() => room.players[k].public["rig_id"].clone(),
                    _ => json!(uid()),
                };
            }
            set_crew(&mut v, &q["crew"]);
            if (q["model"] == 2771 || q["model"] == 305) && q["friction_wheels"] == 3 {
                v["friction_wheels"] = json!(3);
            }
            room.league = league;
            let k = match i {
                Some(k) => {
                    room.players[k].public = v;
                    room.players[k].ready = false;
                    k
                }
                None => {
                    room.players.push(Seat::new(v));
                    room.players.len() - 1
                }
            };
            room.players[k].private_rig = rig;
            room.players[k].rig_keys = 0;
            let mut result = room.lobby(Some(k), false);
            result["player_id"] = json!(room.players[k].token);
            return Ok(result);
        }
        "lan/armor" => {
            if cloud || room.dedicated || i != Some(0) {
                return Err("仅房主可以选择装甲板".into());
            }
            room.choose_armor(q)?;
        }
        "lan/difficulty" => {
            if cloud || room.dedicated || i != Some(0) {
                return Err("仅房主可以选择 AI 难度".into());
            }
            room.choose_difficulty(q)?;
        }
        "lan/ready" => {
            let k = i.ok_or("机位已释放")?;
            room.check_difficulty(q)?;
            let ready = q["ready"].as_bool().ok_or("驾驶指令格式错误")?;
            if ready && !room.rigs_synced(&room.players[k]) {
                return Err("私人机体尚未接收完成，请稍后准备".into());
            }
            room.players[k].ready = ready;
        }
        "lan/leave" => {
            room.players.remove(i.ok_or("机位已释放")?);
            i = None
        }
        "lan/start" if (!room.dedicated || cloud) && i == Some(0) => {
            room.check_difficulty(q)?;
            if room.players.iter().any(|p| !p.ready) {
                return Err("请等待所有玩家准备".into());
            }
            room.begin(app, &json!({"detailed_mechanisms":q["detailed_mechanisms"] == true}))?;
        }
        _ => return Err("仅房主可以开始比赛".into()),
    }
    Ok(room.lobby(i, false))
}
async fn api(State(app): State<Shared>, Path(path): Path<String>, Json(q): Json<V>) -> Response {
    reply(
        tokio::task::spawn_blocking(move || process(&app, &path, &q))
            .await
            .unwrap_or_else(|e| Err(e.to_string())),
    )
}
async fn info(State(app): State<Shared>, Path(path): Path<String>,
    axum::extract::Query(params): axum::extract::Query<std::collections::HashMap<String, String>>) -> Response {
    match path.as_str() {
        "health" => {
            let mut h = health();
            h["lan"] = json!(app.lan);
            h["local_discovery"] = json!(!app.lan);
            h["local_hosting"] = json!(!app.lan);
            Json(h).into_response()
        }
        "lan/room" if app.lan => Json(net::presence(&app)).into_response(),
        "lan/client" if app.lan => Json(net::client()).into_response(),
        "drive/models" | "custom-models" => Json(DATA[&path].clone()).into_response(),
        "court-preview" if params.get("map").is_some_and(|v| v == RMUL_MAP) => {
            reply(Engine::new_with_terrain(42, RMUL_SECONDS as f64, RMUL_MAP, None, None, true)
                .map(|e| json!({"frame":e.snapshot()})))
        }
        "court-preview" => Json(app.preview.clone()).into_response(),
        "matches" | "replays" if !app.lan => history::list(path == "replays").await,
        _ => StatusCode::NOT_FOUND.into_response(),
    }
}
fn safe(id: &str) -> bool {
    id.len() == 32 && id.bytes().all(|b| b.is_ascii_hexdigit())
}
async fn replay(
    State(a): State<Shared>,
    Path(id): Path<String>,
    req: axum::extract::Request,
) -> Response {
    if !a.lan && !safe(&id) {
        return history::media(id, false, req).await;
    }
    if !a.lan && safe(&id) {
        if let Ok(file) = tokio::fs::File::open(format!("{}/{id}.json", *ARCHIVE)).await {
            return (
                [("content-type", "application/json")],
                axum::body::Body::from_stream(tokio_util::io::ReaderStream::new(file)),
            )
                .into_response();
        }
    }
    StatusCode::NOT_FOUND.into_response()
}
async fn remove(State(a): State<Shared>, Path(id): Path<String>) -> Response {
    if !a.lan && safe(&id) && fs::remove_file(format!("{}/{id}.record", *ARCHIVE)).is_ok() {
        let _ = fs::remove_file(format!("{}/{id}.json", *ARCHIVE));
        let _ = fs::remove_file(format!("{}/{id}.index", *ARCHIVE));
        return Json(json!({"deleted":id})).into_response();
    }
    StatusCode::NOT_FOUND.into_response()
}
// A compact command carries complete levels, never changes relative to a
// preceding action. A lost ACK cannot repeat a purchase or leave fire held.
fn expand_input(binding: &V, fields: &[V]) -> Option<V> {
    if !(3..=5).contains(&fields.len()) || !binding.is_object() {
        return None;
    }
    let mut q = binding.clone();
    q["sequence"] = json!(fields[0].as_u64()?);
    q["tick"] = json!(fields[1].as_u64()?);
    q["action"] = match &fields[2] {
        V::Object(_) => fields[2].clone(),
        V::Array(a) if (6..=7).contains(&a.len()) => {
            if !a[..4].iter().all(V::is_number) || !a[4].is_boolean()
                || !(a[5].is_number() || a[5].is_null())
                || a.get(6).is_some_and(|v| !v.is_number()) {
                return None;
            }
            let heading = if a[5].is_null() { &a[2] } else { &a[5] };
            let mut action = json!({"move":[a[0],a[1]],"aim":a[2],"pitch":a[3],
                                    "fire":a[4],"heading":heading});
            if let Some(power) = a.get(6) { action["power"] = power.clone(); }
            action
        }
        _ => return None,
    };
    if let Some(assist) = fields.get(3).filter(|v| !v.is_null()) {
        q["assist"] = json!(assist.as_str()?);
    }
    if let Some(countdown) = fields.get(4) {
        q["countdown"] = json!(countdown.as_u64()?);
    }
    Some(q)
}

#[test]
fn compact_input_keeps_identity_precision_and_edges() {
    let binding = json!({"match_id":"test","player_id":"pilot","team":"red","slot":3});
    let raw = json!([8,51,[0.125,-0.5,1.123456789012345,-0.42,false,null,80],null,12]);
    let fields = raw.as_array().unwrap();
    assert!(expand_input(&V::Null, fields).is_none());
    let q = expand_input(&binding, fields).unwrap();
    assert_eq!(q, json!({"match_id":"test","player_id":"pilot","team":"red","slot":3,
        "sequence":8,"tick":51,"countdown":12,"action":{"move":[0.125,-0.5],
        "aim":1.123456789012345,"pitch":-0.42,"fire":false,"heading":1.123456789012345,"power":80}}));
    let order = json!([9,52,{"buy_ammo":10,"jump":1},"target"]);
    let q = expand_input(&binding, order.as_array().unwrap()).unwrap();
    assert_eq!(q["action"], order[2]);
    assert_eq!(q["assist"], "target");
    assert!(q.get("countdown").is_none());
    for bad in [json!([1]), json!([2,4,[0,0,1,1,0,null]]), json!([2,4,{},true])] {
        assert!(expand_input(&binding, bad.as_array().unwrap()).is_none());
    }
}

async fn input(mut ws: WebSocket, app: Shared, session: Option<String>) {
    let mut binding = V::Null;
    while let Some(Ok(msg)) = ws.recv().await {
        let Message::Text(data) = msg else { continue };
        let Ok(q) = serde_json::from_str::<V>(&data) else {
            break;
        };
        let compact = q.is_array();
        let q = if let Some(fields) = q.as_array() {
            let Some(full) = expand_input(&binding, fields) else { break };
            full
        } else { q };
        if session.as_ref().is_some_and(|id| {
            !app.room
                .lock()
                .unwrap()
                .players
                .iter()
                .any(|p| &p.session == id && q["player_id"] == p.token)
        }) {
            return;
        }
        let resp = match process(&app, "drive/input", &q) {
            Ok(_) if compact => q["sequence"].clone(),
            Ok(_) => {
                // Bind only after the session, seat, match, sequence and
                // tick checks succeed. Recheck all of them on every send.
                binding = json!({"match_id":q["match_id"],"player_id":q["player_id"],
                                 "team":q["team"],"slot":q["slot"]});
                json!({"sequence":q["sequence"],"status":200,"short":true,"levels":1})
            }
            Err(e) => json!({"sequence":q["sequence"],"status":409,"detail":e}),
        };
        if ws
            .send(Message::Text(resp.to_string().into()))
            .await
            .is_err()
        {
            break;
        }
    }
}
async fn stream(ws: WebSocket, app: Shared, mode: u8) {
    stream_user(ws, app, mode, None).await
}
// Count only acknowledgements for packets still in flight. A brief congestion
// spike must not leave a healthy 80-140 ms link in stop-and-wait for the match.
fn snapshot_window(window: &mut usize, quick: &mut usize, age: Duration, binary: bool) {
    // At 200 ms RTT, stop-and-wait can leave the next input referencing
    // a 400 ms old frame. Keep two compressed updates in flight on such
    // links, but still shed load if the queue continues to grow.
    let target = if age > Duration::from_millis(if binary { 240 } else { 150 }) {
        1
    } else if age < Duration::from_millis(75) {
        3
    } else {
        2
    };
    if target <= *window {
        *window = target;
        *quick = 0;
    } else {
        *quick += 1;
        // Restore one slot at a time. Give the extra packet a chance to
        // reveal queue growth before opening the third slot.
        if *quick >= if *window == 1 { 6 } else { 20 } {
            *window += 1;
            *quick = 0;
        }
    }
}

#[test]
fn snapshot_window_recovers_on_mobile_links() {
    let (mut window, mut quick) = (3, 0);
    for (ms, count, expected) in [
        (180, 1, 1), (110, 5, 1), (170, 1, 1), (110, 6, 2), (110, 30, 2),
        (55, 19, 2), (90, 1, 2), (55, 20, 3), (200, 1, 1),
    ] {
        for _ in 0..count {
            snapshot_window(&mut window, &mut quick, Duration::from_millis(ms), false);
        }
        assert_eq!(window, expected);
    }
}

#[test]
fn binary_snapshot_window_recovers_on_mobile_links() {
    let (mut window, mut quick) = (3, 0);
    for (ms, count, expected) in [(200, 1, 2), (245, 1, 1), (200, 6, 2), (65, 20, 3)] {
        for _ in 0..count {
            snapshot_window(&mut window, &mut quick, Duration::from_millis(ms), true);
        }
        assert_eq!(window, expected);
    }
}

fn driver_packet(
    app: &Shared, p: &Packet, auth: Option<&V>, previous: &mut Option<Arc<lan_delta::View>>,
    flow: bool, mobile: bool, binary: bool,
) -> Option<Message> {
    let mut patch = Vec::new();
    let recipient = p.receiving.iter()
        .find(|(token, _, _)| auth.is_none_or(|q| q["player_id"] == *token));
    let mut live = recipient
        .and_then(|(_, i, _)| p.player_views[*i].as_ref())
        .map(|v| if mobile {
            lan_delta::encode_wire(v, previous, binary.then_some(&mut patch), auth.is_some_and(|q| q["pose_version"] == 2))
        } else {
            lan_delta::encode_full(v, previous)
        })
        .or_else(|| {
            *previous = None;
            p.watch.as_ref().map(|v| v.full())
        })?;
    let mut setup = None;
    if let Some(q) = auth {
        let mut room = app.room.lock().unwrap();
        if room.id != p.id { return None; }
        if room.busy {
            let i = room.find(q).ok()?;
            room.players[i].seen = Instant::now();
            if room.stage == 3 && live.ends_with('}') && room.players.iter().any(|p| p.private_rig.is_some()) {
                let mut keys = json!({});
                for p in &room.players {
                    if p.private_rig.is_some() {
                        keys[format!("{}-{}",p.team(),p.slot())] = json!(p.rig_keys);
                    }
                }
                live.pop();
                live.push_str(&format!(r#","rig_keys":{keys}}}"#));
            }
            let seat = &room.players[i];
            if p.prematch {
                let count = room.players.iter().filter(|p| p.loaded).count();
                setup = Some((seat.profile.clone(), seat.skip, seat.confirmed, count, room.players.len()));
            }
        }
    }
    // Per-seat serialization must not hold up other drivers' input.
    if let Some((selection, skipped, confirmed, loaded, total)) = setup {
        let mut v: V = serde_json::from_str(&live).unwrap();
        let state = &mut v["state"];
        if state["prematch"].is_null() { return None; }
        state["prematch"]["selection"] = selection;
        state["prematch"]["skipped"] = json!(skipped);
        state["prematch"]["confirmed"] = json!(confirmed);
        if loaded < total {
            state["loading"] = json!({"loaded":loaded,"total":total});
        }
        live = v.to_string();
    }
    // Attach the sampled input to this recipient's envelope only.
    // Keep team projections and the delta baseline shared.
    if flow {
        if let Some((_, _, Some((sequence, tick)))) = recipient {
            if live.ends_with('}') {
                live.pop();
                live.push_str(&format!(r#","input_ack":{{"sequence":{sequence},"tick":{tick}}}}}"#));
            }
        }
    }
    Some(lan_delta::packet(live, patch))
}

async fn stream_user(mut ws: WebSocket, app: Shared, mode: u8, session: Option<String>) {
    let mut rx = app.tx.subscribe();
    let mut current = String::new();
    let auth = if app.lan && mode != 1 {
        let Ok(Some(Ok(Message::Text(raw)))) =
            tokio::time::timeout(Duration::from_secs(5), ws.recv()).await
        else {
            return;
        };
        let Ok(q) = serde_json::from_str::<V>(&raw) else {
            return;
        };
        if mode == 0 {
            let room = app.room.lock().unwrap();
            // A reconnecting seated player may still need the terminal snapshot.
            let Ok(i) = room.find(&q) else { return };
            if q["match_id"] != room.id || session.as_ref().is_some_and(|id| &room.players[i].session != id) {
                return;
            }
        }
        Some(q)
    } else {
        None
    };
    let _watch = if mode == 2 {
        let token = {
            let mut room = app.room.lock().unwrap();
            if room.busy && auth.as_ref().is_some_and(|q| q["match_id"] == room.id) {
                room.cloud.watch(session.as_deref())
            } else { None }
        };
        if token.is_none() {
            let _ = ws.send(Message::Close(Some(axum::extract::ws::CloseFrame {
                code: 1008, reason: "watch unavailable".into(),
            }))).await;
            return;
        }
        token
    } else { None };
    let mut flow = auth.as_ref().is_some_and(|q| q["flow"] == true);
    let local_driver = !app.lan && mode == 0;
    let mut local_flow = false;
    let mobile = flow && auth.as_ref().is_some_and(|q| q["mobile_delta"] == 1);
    let mut binary = mobile && auth.as_ref().is_some_and(|q| q["binary_delta"] == 1);
    let mut compact = auth.as_ref().is_some_and(|q| q["pose_version"] == 2);
    let mut previous = None;
    const WINDOW: usize = 3;
    let mut pending = std::collections::VecDeque::with_capacity(WINDOW);
    // Three delayed snapshots can consume the entire seven-tick input budget.
    // Coalesce at the sender until this particular receiver catches up again.
    let mut window = WINDOW;
    let mut quick_acks = 0;
    loop {
        let packet = rx.borrow_and_update().clone();
        if let Some(p) = packet {
            if auth.as_ref().is_some_and(|q| q["match_id"] != p.id) {
                return;
            }
            if p.id != current {
                current = p.id.clone();
                if ws
                    .send(Message::Text((*p.base).clone().into()))
                    .await
                    .is_err()
                {
                    return;
                }
            }
            let outgoing = match mode {
                1 => {
                    let Some(view) = &p.live else { return };
                    if binary {
                        lan_delta::spectator(view, &mut previous, compact)
                    } else {
                        Message::Text(view.full().into())
                    }
                }
                2 => {
                    let Some(view) = &p.watch else {
                        if rx.changed().await.is_err() { return; }
                        continue;
                    };
                    if binary {
                        lan_delta::spectator(view, &mut previous, compact)
                    } else {
                        Message::Text(lan_delta::encode_full(view, &mut previous).into())
                    }
                }
                _ => {
                    let Some(message) = driver_packet(&app, &p, auth.as_ref(), &mut previous, flow, mobile, binary) else {
                        return;
                    };
                    message
                }
            };
            if !matches!(
                tokio::time::timeout(Duration::from_secs(2), ws.send(outgoing))
                    .await,
                Ok(Ok(()))
            ) {
                return;
            }
            // During scene creation the local renderer can stop draining TCP.
            // Bound the queue only for clients that opted in. Keep every live tick.
            if flow || (local_flow && p.prematch) {
                pending.push_back((p.revision, Instant::now()));
            } else if local_flow {
                pending.clear();
            }
        }
        // A client acknowledges each snapshot. Consuming that acknowledgement
        // must not publish the same revision again and trigger another ACK.
        // A slow WebView can stall while loading the field. Keep at most
        // three snapshots in flight and coalesce updates in the watch channel.
        // Probe the socket without queuing more frames on a stalled renderer.
        let blocked_since = Instant::now();
        let probe = tokio::time::sleep(Duration::from_secs(5));
        tokio::pin!(probe);
        loop {
            tokio::select! {
                res = rx.changed(), if pending.len() < window => match res {
                    Ok(()) => break,
                    Err(_) => return,
                },
                _ = &mut probe, if pending.len() >= window => {
                    if !matches!(
                        tokio::time::timeout(Duration::from_secs(2), ws.send(Message::Ping(Default::default()))).await,
                        Ok(Ok(()))
                    ) {
                        return;
                    }
                    probe.as_mut().reset(tokio::time::Instant::now() + Duration::from_secs(5));
                    // Shader compilation can also block Android's Pong callback.
                    // Only extend the initial load while its socket is writable.
                    // Once loaded, the normal 45-second seat expiry still applies.
                    if let Some(q) = auth.as_ref() {
                        let mut room = app.room.lock().unwrap();
                        if !room.busy || q["match_id"] != room.id {
                            return;
                        }
                        if mode == 0 {
                            let Ok(i) = room.find(q) else { return };
                            if room.stage == 0 && !room.players[i].loaded
                                && blocked_since.elapsed() < Duration::from_secs(135)
                            {
                                room.players[i].seen = Instant::now();
                            }
                        }
                    }
                }
                msg = ws.recv() => match msg {
                    Some(Ok(Message::Text(body))) if flow || local_driver || mode == 1 => {
                        if let Ok(ack) = serde_json::from_str::<V>(&body) {
                            // Legacy host monitors never send a hello. Start with
                            // full frames until this viewer opts in explicitly.
                            if mode == 1 && ack["flow"] == true {
                                flow = true;
                                binary = ack["mobile_delta"] == 1 && ack["binary_delta"] == 1;
                                compact = ack["pose_version"] == 2;
                            }
                            if local_driver && ack["flow"] == true {
                                local_flow = true;
                            }
                            if let Some(seen) = ack["seen"].as_u64().or_else(|| ack.as_u64()) {
                                if let Some(i) = pending.iter().position(|&(rev, _)| rev == seen) {
                                    let age = pending[i].1.elapsed();
                                    snapshot_window(&mut window, &mut quick_acks, age, binary);
                                    pending.drain(..=i);
                                }
                            }
                        }
                    }
                    Some(Ok(Message::Ping(_) | Message::Pong(_) | Message::Text(_))) => {}
                    _ => return,
                },
            }
        }
    }
}
fn announce(role: &str, port: u16) {
    if std::env::args().any(|a| a == "--desktop") {
        println!("ARTINX {}", json!([role, port]));
    }
}
fn open_url(url: &str) -> std::io::Result<()> {
    let cmd = if cfg!(windows) {
        "explorer.exe"
    } else if cfg!(target_os = "macos") {
        "open"
    } else {
        "xdg-open"
    };
    std::process::Command::new(cmd).arg(url).spawn().map(|_| ())
}
#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
    let args = std::env::args().collect::<Vec<_>>();
    let opt = |s: &str| args.windows(2).find(|p| p[0] == s).map(|p| p[1].as_str());
    let open_cloud = args.iter().any(|a| a == "--cloud");
    if args.iter().any(|a| a == "--desktop") {
        std::thread::spawn(|| {
            use std::io::Read;
            let _ = std::io::stdin().read_to_end(&mut Vec::new());
            std::process::exit(0)
        });
    }
    let secure = args.iter().any(|a| a == "--room");
    let dedicated = secure || args.iter().any(|a| a == "--dedicated");
    let lan = dedicated || args.iter().any(|s| s == "--lan");
    let league = if dedicated && !secure {
        match opt("--map") {
            Some(map) => requested_map(&json!({"map":map}))?,
            None => false,
        }
    } else { false };
    let host: std::net::Ipv4Addr = if secure {
        std::env::var("ARTINX_ROOM_IP")?.parse()?
    } else if let Some(ip) = opt("--host") {
        ip.parse()?
    } else if dedicated {
        let addrs = net::addresses();
        if addrs.len() != 1 {
            return Err(format!("Select --host from {addrs:?}").into());
        }
        addrs[0]
    } else {
        "127.0.0.1".parse()?
    };
    if secure && (host.is_loopback() || host.is_unspecified() || host.is_multicast())
        || !secure && !host.is_loopback() && (!lan || !host.is_private())
    {
        return Err("LAN requires a private IPv4 address".into());
    }
    let root = opt("--dist").unwrap_or("frontend/dist");
    if !std::path::Path::new(root).join("index.html").is_file() {
        return Err("Missing frontend/dist/index.html".into());
    }
    let port = opt("--port")
        .unwrap_or(if dedicated { "62717" } else { "62716" })
        .parse::<u16>()?;
    let listener = match tokio::net::TcpListener::bind((host, port)).await {
        Ok(l) => l,
        Err(_) if !lan && opt("--port").is_none() => {
            tokio::net::TcpListener::bind((host, 0)).await?
        }
        Err(e) => return Err(e.into()),
    };
    let addr = listener.local_addr()?;
    let url = format!("{}://{addr}/", if secure { "https" } else { "http" });
    let app = Arc::new(App {
        directory: Default::default(),
        url: url.clone(),
        instance: Uuid::new_v4().as_u128() as u64,
        room: Mutex::new(Room {
            lan,
            dedicated,
            league,
            ..Room::default()
        }),
        tx: watch::channel(None).0,
        preview: json!({"frame":Engine::new_with_terrain(42,420.,"rmuc2027",None,None,true)?.snapshot()}),
        lan,
    });
    let open = if dedicated {
        panel::start(app.clone(), root, addr).await?
    } else {
        url.clone()
    };
    let mut router = Router::new();
    if !lan {
        if addr.ip().is_loopback() { router = rig_import::routes(router); }
        net::discover();
        router = browser::pages(router, root, "index.html");
        router = router.route("/api/local/{*path}", get(net::status).post(net::local))
    } else if !secure {
        net::advertise(app.clone(), host, addr.port())
    }
    let router = if secure {
        router.route(
            "/api/host/watch",
            get(
                |State(a): State<Shared>,
                 axum::Extension(login): axum::Extension<cloud::Login>,
                 ws: WebSocketUpgrade| async move {
                    ws.on_upgrade(move |s| cloud::guarded(Some(login), stream(s, a, 1)))
                },
            ),
        )
    } else {
        router
    };
    let router = router
        .route(
            "/api/lan/ping",
            get(
                |State(a): State<Shared>,
                 user: Option<axum::Extension<cloud::Login>>,
                 ws: WebSocketUpgrade| async move {
                    let login = user.map(|u| u.0);
                    let id = login.as_ref().map(|u| u.key.clone());
                    ws.max_message_size(512).on_upgrade(move |socket| {
                        cloud::guarded(login, ping::serve(socket, a, id))
                    })
                },
            ),
        )
        .route(
            "/api/lan/watch",
            get(
                |State(a): State<Shared>,
                 user: Option<axum::Extension<cloud::Login>>,
                 ws: WebSocketUpgrade| async move {
                    let login = user.map(|u| u.0);
                    let id = login.as_ref().map(|u| u.key.clone());
                    ws.on_upgrade(move |socket| {
                        cloud::guarded(login, stream_user(socket, a, 2, id))
                    })
                },
            ),
        )
        .route(
            "/api/drive/ws",
            get(
                |State(a): State<Shared>,
                 user: Option<axum::Extension<cloud::Login>>,
                 ws: WebSocketUpgrade| async move {
                    let login = user.map(|u| u.0);
                    let id = login.as_ref().map(|u| u.key.clone());
                    ws.max_message_size(600000).on_upgrade(move |socket| {
                        cloud::guarded(login, stream_user(socket, a, 0, id))
                    })
                },
            ),
        )
        .route(
            "/api/drive/input",
            get(
                |State(a): State<Shared>,
                 user: Option<axum::Extension<cloud::Login>>,
                 ws: WebSocketUpgrade| async move {
                    let login = user.map(|u| u.0);
                    let id = login.as_ref().map(|u| u.key.clone());
                    ws.max_message_size(600000)
                        .on_upgrade(move |socket| cloud::guarded(login, input(socket, a, id)))
                },
            )
            .post(|State(a): State<Shared>, Json(q): Json<V>| async move {
                reply(process(&a, "drive/input", &q))
            }),
        )
        .route("/api/replays/{id}", get(replay))
        .route("/api/matches/{id}", get(history::detail).delete(remove))
        .route("/api/matches/{id}/video", get(history::video))
        .route("/api/lan/join", axum::routing::post(
            |app: State<Shared>, body: Json<V>| async move {
                api(app, Path("lan/join".to_string()), body).await
            },
        ).layer(axum::extract::DefaultBodyLimit::max(2_850_000)))
        .route("/api/{*path}", get(info).post(api))
        .fallback_service(tower_http::services::ServeDir::new(root))
        .layer(axum::middleware::from_fn(
            move |req: axum::extract::Request, next: axum::middleware::Next| async move {
                if !secure && !net::valid(&req, addr, false) {
                    return StatusCode::FORBIDDEN.into_response();
                }
                next.run(req).await
            },
        ));
    if secure {
        return cloud::serve(listener, app, router).await;
    }
    let router = router.with_state(app.clone());
    if dedicated {
        println!("Host {open}");
    }
    println!("ARTINXSoul  {url}");
    announce("menu", addr.port());
    if (open_cloud || args.iter().any(|a| a == "--open")) && !args.iter().any(|a| a == "--no-open")
    {
        open_url(&if open_cloud {
            format!("{open}#multiplayer")
        } else {
            open
        })?;
    }
    axum::serve(listener, router).await?;
    Ok(())
}
