use super::*;

// Mirror the panel's Unit and Side contracts (frontend/src/hostTypes.ts).
// The render stream still owns the detailed poses, optics and trajectories.
fn fields(value: &V, names: &[&str]) -> V {
    V::Object(names.iter().filter_map(|&k| value.get(k).map(|v| (k.to_owned(), v.clone()))).collect())
}

fn unit(robot: &V) -> V {
    let mut data = fields(robot, &[
        "id","team","slot","role","hp","max_hp","level","experience","ammo","heat","max_heat",
        "cooling_rate","buffer_energy_j","alive","weak","red_card","yellow_cards","powered",
        "fpv_blocked_until","power_cutoff_until","invulnerable_until","kills","damage",
        "offline_at","speed_offline","launcher_loss_percent","emergency_until",
    ]);
    if let Some(modules) = robot["rmul"].get("modules") {
        data["rmul"] = json!({"modules":modules});
    }
    if let Some(drones) = robot["drones"].as_array() {
        data["drones"] = V::Array(drones.iter().map(|x| x["state"].clone()).collect());
    }
    data
}

pub(super) fn summary(a: &Shared, r: &Room) -> V {
    let packet = a.tx.borrow().clone();
    let mut summary = V::Null;
    let mut remaining = V::Null;
    if let Some(view) = packet.as_ref().filter(|p| p.id == r.id).and_then(|p| p.live.as_ref()) {
        let state = &view.state;
        let f = &state["frame"];
        remaining = if r.stage < 3 {
            state["prematch"]["remaining"].clone()
        } else {
            f["remaining"].clone()
        };
        let mut teams = json!({});
        for t in SIDES {
            teams[t] = fields(&f["teams"][t], &[
                "control","resources","kills","level_cap","energy_units_left","fortress_ammo",
                "fortress_capacity","attack_damage",
            ]);
            teams[t]["base"] = f["bases"][t]["hp"].clone();
            teams[t]["outpost"] = f["outposts"][t]["hp"].clone();
            let level = teams[t]["level_cap"]
                .as_u64()
                .unwrap_or(1)
                .saturating_sub(1) as usize;
            teams[t]["max_experience"] =
                json!(rmuc_sim::config().rulebook_2027["experience"]["thresholds"][level]);
        }
        let robots = f["robots"].as_array().unwrap().iter().map(unit).collect::<Vec<_>>();
        summary = json!({"map":r.map(),"match_id":r.id,"tick":f["tick"],"time":f["time"],"winner":f["winner"],"reason":f["reason"],"teams":teams,"robots":robots,"log":r.log,"running":r.busy&&r.tick>0});
    }
    let mut seats = vec![];
    for team in SIDES {
        for s in r.slots() {
            let p = r
                .players
                .iter()
                .find(|p| p.team() == team && p.public["slot"] == *s);
            let m = p
                .map(|p| &p.public["model"])
                .unwrap_or(&rules()["default_lineup"][s.to_string()]);
            seats.push(json!({"team":team,"slot":s,"role":rules()["roles"][s.to_string()],"model":DATA["drive/models"]["models"][m.to_string()]["name"],"name":p.map(|p|&p.public["name"]),"ready":p.is_some_and(|p|p.ready),"loaded":p.is_some_and(|p|p.loaded),"left":false}));
        }
    }
    let stage = if !r.busy {
        "备战"
    } else if r.players.iter().any(|p| !p.loaded) {
        "等待场地加载"
    } else {
        ["阵容展示", "裁判系统自检", "开赛倒计时", "比赛中"][r.stage as usize]
    };
    let mut status = json!({"map":r.map(),"armor_style":r.armor_style(),"watching":r.cloud.watching(),"watch_limit":WATCH_LIMIT,"browser":a.url.starts_with("https://"),"thresholds":rmuc_sim::config().rulebook_2027["experience"]["thresholds"],"url":a.url,"stage":stage,"busy":r.busy,"seats":seats,"total":r.players.len(),"ready":r.players.iter().filter(|p|p.ready).count(),"remaining":remaining,"match":summary,"error":null});
    r.write_lobby_difficulty(&mut status);
    status
}
pub(super) fn target(a:&Shared)->Shared {
    a.directory.lock().unwrap().first().unwrap_or_else(||a.clone())
}
pub(super) fn status(a:&Shared)->V {
    let rooms=a.directory.lock().unwrap().overview();
    let room=target(a);
    let mut v=summary(&room,&room.room.lock().unwrap());
    v["rooms"]=json!(rooms);
    v
}
pub(super) fn change(a: &Shared, path: &str, q: V) -> Result<V, String> {
    if a.directory.lock().unwrap().overview().len()>1 {
        return Err("多房间同时开放，请在目标房间使用房主或裁判席操作".into());
    }
    let selected=target(a);
    let a=&selected;
    let mut r = a.room.lock().unwrap();
    match path {
        "difficulty" if r.dedicated && !a.url.starts_with("https://") => {
            r.choose_difficulty(&q)?;
            Ok(summary(a, &r))
        }
        "armor" if r.dedicated => {
            r.choose_armor(&q)?;
            Ok(summary(a, &r))
        }
        "map" => {
            if r.busy || !r.players.is_empty() {
                return Err("请在房间无人入座时切换比赛模式".into());
            }
            r.league = requested_map(&q)?;
            r.matrix_armor = false;
            r.ai_difficulty = TeamDifficulty::default();
            r.difficulty_revision = 0;
            Ok(summary(a, &r))
        }
        "role" => {
            r.grant = if q["role"] == "referee" {
                Some(uid() + &uid())
            } else {
                None
            };
            r.sequence = 0;
            Ok(json!({"grant":r.grant}))
        }
        "start" => {
            r.check_difficulty(&q)?;
            if r.players.is_empty() || r.players.iter().any(|p| !p.ready) {
                return Err("请等待所有玩家准备".into());
            }
            r.begin(a, &json!({"detailed_mechanisms":q["detailed_mechanisms"] == true}))?;
            Ok(summary(a, &r))
        }
        "referee" => {
            if r.grant.is_none()
                || r.grant.as_deref() != q["grant"].as_str()
                || !r.busy
                || r.tick == 0
                || q["match_id"] != r.id
                || !q["command"].is_object()
            {
                return Err("仅当前比赛正式进行时可操作".into());
            }
            let seq = q["sequence"].as_u64().unwrap_or(0);
            if seq <= r.sequence || r.log.last().is_some_and(|l| l["tick"].is_null()) {
                return Err("操作已提交，请核对裁判记录".into());
            }
            r.sequence = seq;
            rule(&mut r, &q)
        }
        _ => Err("驾驶指令格式错误".into()),
    }
}
pub(super) fn rule(r: &mut Room, q: &V) -> Result<V, String> {
    if !r.busy
        || r.tick == 0
        || q["match_id"] != r.id
        || !q["command"].is_object()
        || r.log.last().is_some_and(|v| v["tick"].is_null())
    {
        return Err("仅当前比赛正式进行时可操作".into());
    }
    let index = r.log.last().and_then(|v| v["index"].as_u64()).unwrap_or(0) + 1;
    if r.log.len() >= 30 {
        r.log.remove(0);
    }
    r.log
        .push(json!({"index":index,"command":q["command"],"tick":null,"events":[]}));
    Ok(json!({"queued":true,"index":index}))
}
pub async fn start(app: Shared, root: &str, addr: std::net::SocketAddr) -> std::io::Result<String> {
    let listener = tokio::net::TcpListener::bind(("127.0.0.1", addr.port())).await?;
    let local = listener.local_addr()?;
    let router = if browser::enabled() {
        browser::pages(Router::new(), root, "host.html")
    } else {
        Router::new().route_service(
            "/",
            tower_http::services::ServeFile::new(FilePath::new(root).join("host.html")),
        )
    };
    let router = router
        .route(
            "/api/host/state",
            get(
                |State(a): State<Shared>| async move { Json(status(&a)) },
            ),
        )
        .route(
            "/api/host/watch",
            get(|State(a): State<Shared>, ws: WebSocketUpgrade| async move {
                ws.on_upgrade(move |s| stream(s, target(&a), 1))
            }),
        )
        .route(
            "/api/host/{path}",
            axum::routing::post(
                |State(a): State<Shared>, Path(path): Path<String>, Json(q): Json<V>| async move {
                    reply(change(&a, &path, q))
                },
            ),
        )
        .fallback_service(tower_http::services::ServeDir::new(root))
        .layer(axum::middleware::from_fn(
            move |req: axum::extract::Request, next: axum::middleware::Next| async move {
                if !net::valid(&req, local, false) {
                    return StatusCode::FORBIDDEN.into_response();
                }
                next.run(req).await
            },
        ))
        .with_state(app);
    tokio::spawn(async move {
        let _ = axum::serve(listener, router).await;
    });
    Ok(format!("http://{local}/"))
}
use std::path::Path as FilePath;
