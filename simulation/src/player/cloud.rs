//! Public HTTPS entry and team mTLS entry for the same in-process Rust room.
//! All files and routes on public listeners are allowlisted. No local APIs.
use super::*;
#[path="directory.rs"]
mod directory;
pub(super) use directory::Directory;
use axum::{extract::Request, http::header, response::Html};
use std::{
    collections::{HashMap, VecDeque},
    net::{Ipv4Addr, SocketAddr},
    path::PathBuf,
};
use subtle::ConstantTimeEq;
use tower::ServiceExt;
use tower_http::services::ServeFile;
type Error = Box<dyn std::error::Error + Send + Sync>;

#[derive(Clone)]
pub(super) struct Login {
    pub(super) key: String,
    scope: String,
    end: Instant,
    revoke: watch::Sender<bool>,
    membership: Option<watch::Receiver<bool>>,
}
pub(super) async fn guarded<F: std::future::Future<Output = ()>>(login: Option<Login>, task: F) {
    if let Some(user) = login {
        let mut cancel = user.revoke.subscribe();
        if *cancel.borrow() {
            return;
        }
        let revoked=async move {
            if let Some(mut m)=user.membership {
                if !*m.borrow(){let _=m.changed().await;}
            }else{std::future::pending::<()>().await}
        };
        tokio::select! {_=revoked=>{},_=task=>{},_=cancel.changed()=>{},_=tokio::time::sleep_until(user.end.into())=>{}}
    } else {
        task.await
    }
}
#[derive(Default)]
struct Sessions {
    active: HashMap<String, Login>,
    failures: HashMap<(Ipv4Addr, bool), VecDeque<Instant>>,
}
struct Gateway {
    room: Shared,
    router: Router<Shared>,
    sessions: Mutex<Sessions>,
    host: Vec<String>,
    networks: Vec<(u32, u32)>,
    release: V,
    index: String,
    phone: String,
}
fn denied(code: StatusCode) -> Response {
    (
        code,
        Json(
            json!({"detail":if code==StatusCode::UNAUTHORIZED{"请重新登录"}else{"无权访问此入口"}}),
        ),
    )
        .into_response()
}
fn login_page(status: StatusCode) -> Response {
    let template = include_str!("host-login.html");
    let msg = match status {
        StatusCode::OK => "",
        StatusCode::TOO_MANY_REQUESTS => "尝试次数过多，请稍后再试",
        _ => "账号或密码不正确",
    };
    (status,[("content-security-policy","default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'")],
     Html(template.replace("@ERROR@",msg))).into_response()
}
fn cookie(req: &Request, scope: &str) -> String {
    req.headers()
        .get_all(header::COOKIE)
        .iter()
        .filter_map(|h| h.to_str().ok())
        .flat_map(|s| s.split(';'))
        .filter_map(|part| part.trim().split_once('='))
        .find(|(name, _)| *name == scope)
        .map(|(_, k)| k.to_string())
        .unwrap_or_default()
}
fn session(s: &Sessions, req: &Request, scope: &str) -> Option<Login> {
    s.active
        .get(&cookie(req, scope))
        .filter(|l| l.scope == scope && l.end > Instant::now())
        .cloned()
}
fn field(req: &Request, k: &str) -> String {
    req.headers()
        .get(k)
        .and_then(|h| h.to_str().ok())
        .unwrap_or_default()
        .to_string()
}
fn mobile(req: &Request) -> bool {
    let agent = field(req, "user-agent");
    field(req, "sec-ch-ua-mobile") == "?1"
        || ["Android", "Mobile", "iPhone", "iPad"]
            .iter()
            .any(|x| agent.contains(x))
}
async fn file(path: impl Into<PathBuf>, req: Request) -> Response {
    let path = path.into();
    if !path.is_file() || path.is_symlink() {
        return StatusCode::NOT_FOUND.into_response();
    }
    ServeFile::new(path)
        .oneshot(req)
        .await
        .unwrap()
        .into_response()
}
impl Gateway {
    async fn authenticate(
        &self,
        req: Request,
        peer: Ipv4Addr,
        scope: String,
        host: bool,
    ) -> Response {
        if field(&req, "content-type").split(';').next()
            != Some("application/x-www-form-urlencoded")
        {
            return denied(StatusCode::FORBIDDEN);
        }
        let Ok(bytes) = axum::body::to_bytes(req.into_body(), 2048).await else {
            return denied(StatusCode::BAD_REQUEST);
        };
        let fields: Vec<_> = form_urlencoded::parse(&bytes).collect();
        let expected = vec![("username", &self.host[0]), ("password", &self.host[1])];
        let mut state = self.sessions.lock().unwrap();
        let now = Instant::now();
        state
            .failures
            .retain(|_, q| q.back().is_some_and(|t| t.elapsed().as_secs() < 60));
        if state.failures.len() >= 2048 && !state.failures.contains_key(&(peer, host)) {
            return denied(StatusCode::TOO_MANY_REQUESTS);
        }
        let attempts = state.failures.entry((peer, host)).or_default();
        attempts.retain(|t| t.elapsed().as_secs() < 60);
        if attempts.len() >= 8 {
            return login_page(StatusCode::TOO_MANY_REQUESTS);
        }
        let mut ok = expected.len() == fields.len();
        for (k, v) in expected {
            let provided = fields
                .iter()
                .find(|(name, _)| *name == k)
                .map(|(_, s)| s.as_bytes())
                .unwrap_or_default();
            ok &= bool::from(Sha256::digest(v.as_bytes()).ct_eq(&Sha256::digest(provided)));
        }
        if !ok {
            attempts.push_back(now);
            return login_page(StatusCode::FORBIDDEN);
        }
        state.failures.remove(&(peer, host));
        drop(state);
        self.issue(scope, host)
    }
    fn issue(&self, scope: String, host: bool) -> Response {
        let now=Instant::now();
        let mut state=self.sessions.lock().unwrap();
        state.active.retain(|_, l| l.end > now);
        if state.active.len() >= 1024 {
            return denied(StatusCode::SERVICE_UNAVAILABLE);
        }
        let key = uid() + &uid();
        state.active.insert(
            key.clone(),
            Login {
                scope: scope.clone(),
                key: key.clone(),
                end: now + Duration::from_secs(8 * 3600),
                revoke: watch::channel(false).0,
                membership: None,
            },
        );
        (
            StatusCode::SEE_OTHER,
            [
                (
                    header::SET_COOKIE,
                    format!("{scope}={key}; Path=/; HttpOnly; Secure; SameSite=Strict"),
                ),
                (
                    header::LOCATION,
                    if host {
                        "/host".to_owned()
                    } else {
                        "/".to_owned()
                    },
                ),
            ],
        )
            .into_response()
    }
    async fn handle(
        &self,
        mut req: Request,
        addr: SocketAddr,
        web: bool,
        peer: Ipv4Addr,
    ) -> Response {
        let p = req.uri().path().to_owned();
        let path = p.as_str();
        let ws = req.headers().contains_key(header::UPGRADE);
        let get = req.method() == "GET" && !ws;
        let post = req.method() == "POST" && !ws;
        let site = web
            && (get || req.method() == "HEAD")
            && (path == "/soul" || path.starts_with("/soul/"));
        let no = || denied(StatusCode::FORBIDDEN);
        if field(&req, "host") != addr.to_string()
            || !get && !site && field(&req, "origin") != format!("https://{addr}")
        {
            return no();
        }
        // Old bookmarks never read files from the room server. Only redirect
        // known public packages. No caller-supplied URL or query is forwarded.
        if site {
            let target = match path {
                "/soul" | "/soul/" | "/soul/index.html" => "https://snowstain.github.io/Simulator/",
                "/soul/download/ARTINX-Soul.zip" => "https://github.com/SnowStain/Simulator/releases/latest/download/ARTINX-Soul.zip",
                "/soul/download/ARTINX-Soul-Online.exe" => "https://github.com/SnowStain/Simulator/releases/latest/download/ARTINX-Soul-Online.exe",
                "/soul/download/ARTINX-Soul-Online.app.zip" => "https://github.com/SnowStain/Simulator/releases/latest/download/ARTINX-Soul-Online.app.zip",
                "/soul/download/ARTINX-Soul-mobile.9.apk"
                | "/soul/download/ARTINX-Soul-mobile.10.apk" => "https://snowstain.github.io/Simulator/#download",
                _ => return StatusCode::NOT_FOUND.into_response(),
            };
            return axum::response::Redirect::temporary(target).into_response();
        }
        if web && get {
            match path {
                "/api/room/desktop/release.json" => {
                    return axum::response::Redirect::temporary(
                        "https://github.com/SnowStain/Simulator/releases/latest/download/desktop-release.json",
                    ).into_response()
                }
                "/api/room/android/release.json" => {
                    return axum::response::Redirect::temporary(
                        "https://github.com/SnowStain/Simulator/releases/latest/download/android-release.json",
                    ).into_response()
                }
                _ => {}
            }
        }
        let manager =
            matches!(path, "/host" | "/assets/referee.html") || path.starts_with("/api/host/");
        let host_scope = "__Host-artinx-desk";
        if manager
            && (!web
                || !self
                    .networks
                    .iter()
                    .any(|&(ip, mask)| u32::from(peer) & mask == ip))
        {
            return no();
        }
        let scope = if manager {
            host_scope.to_string()
        } else {
            format!("__Host-artinx-{}", addr.port())
        };
        if post && matches!(path, "/api/host/login" | "/api/room/access") {
            if !manager {return self.issue(scope, false);}
            return self.authenticate(req, peer, scope, manager).await;
        }
        if !web && get && path == "/api/lan/room" {
            return Json(net::presence(&self.room)).into_response();
        }
        let asset = web
            && get
            && !manager
            && (path.starts_with("/assets/")
                || path.starts_with("/phone/assets/")
                || path == "/favicon.svg");
        let login = {
            let s = self.sessions.lock().unwrap();
            session(&s, &req, &scope).or_else(|| {
                if asset {
                    session(&s, &req, host_scope)
                } else {
                    None
                }
            })
        };
        let Some(mut user) = login else {
            if web && get && path == "/" {
                let issued=self.issue(scope, false);
                let Some(cookie)=issued.headers().get(header::SET_COOKIE).cloned() else{return issued};
                let mut page=if mobile(&req) {Html(self.phone.clone()).into_response()}
                    else {Html(self.index.clone()).into_response()};
                page.headers_mut().insert(header::SET_COOKIE,cookie);
                page.headers_mut().insert(header::CACHE_CONTROL, "no-store".parse().unwrap());
                return page;
            }
            if web && get && manager {
                return login_page(StatusCode::OK);
            }
            return denied(if web {
                StatusCode::UNAUTHORIZED
            } else {
                StatusCode::FORBIDDEN
            });
        };
        if asset {
            if path == "/favicon.svg" {
                return file("frontend/dist/favicon.svg", req).await;
            }
            if let Some(n) = path.strip_prefix("/phone/assets/") {
                if !n
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b"._-".contains(&b))
                    || ![".css", ".js", ".bin"].iter().any(|s| n.ends_with(s))
                {
                    return no();
                }
                return file(format!("frontend/phone/assets/{n}"), req).await;
            }
            if self.release["files"].get(&path[1..]).is_none() || path.ends_with(".html") {
                return no();
            }
            return file(format!("frontend/dist{path}"), req).await;
        }
        if post && matches!(path, "/api/host/logout" | "/api/room/logout") {
            self.sessions.lock().unwrap().active.remove(&user.key);
            user.revoke.send_replace(true);
            self.room.directory.lock().unwrap().disconnect(&user.key);
            return (
                [(
                    header::SET_COOKIE,
                    format!("{scope}=; Path=/; Max-Age=0; Secure; HttpOnly; SameSite=Strict"),
                )],
                Json(json!({"ok":true})),
            )
                .into_response();
        }
        if manager {
            if get && matches!(path, "/host" | "/assets/referee.html") {
                return file(
                    if mobile(&req) {
                        "frontend/phone/assets/referee.html"
                    } else {
                        "frontend/dist/assets/referee.html"
                    },
                    req,
                )
                .await;
            }
            if get && path == "/api/host/state" {
                let mut status = panel::status(&self.room);
                status["url"] = json!(format!("https://{addr}/"));
                status["browser"] = json!(true);
                return Json(status).into_response();
            }
            if post
                && matches!(
                    path,
                    "/api/host/role" | "/api/host/start" | "/api/host/referee"
                )
            {
                let Ok(body) = read_json(req).await else {
                    return no();
                };
                return reply(panel::change(&self.room, &path[10..], body));
            }
            if !(ws && path == "/api/host/watch") {
                return no();
            }
        }
        if web && get {
            match path {
                "/" if mobile(&req) => return Html(self.phone.clone()).into_response(),
                "/" => return Html(self.index.clone()).into_response(),
                "/api/room/release" => return Json(self.release.clone()).into_response(),
                "/cloud-start.js" | "/cloud-cache.js" => {
                    return file(format!("scripts{path}"), req).await
                }
                "/api/health" => {
                    let mut h = health();
                    h["lan"] = json!(true);
                    h["cloud"] = json!(true);
                    return Json(h).into_response();
                }
                "/api/drive/models" | "/api/custom-models" => {
                    return Json(DATA[&path[5..]].clone()).into_response()
                }
                _ => {}
            }
        }
        if get && path == "/api/lan/client" {
            let mut cfg = net::client();
            cfg["health"]["cloud_client"] = json!(true);
            return Json(cfg).into_response();
        }
        if post
            && matches!(
                path,
                "/api/lan/state"
                    | "/api/lan/join"
                    | "/api/lan/leave"
                    | "/api/lan/ready"
                    | "/api/lan/armor"
                    | "/api/lan/difficulty"
                    | "/api/lan/start"
                    | "/api/lan/desk"
                    | "/api/lan/ruling"
            )
        {
            let Ok(q) = read_json(req).await else {
                return no();
            };
            return reply(self.room.directory.lock().unwrap().route(&self.room,&user.key,peer,&path[5..],&q));
        }
        if post
            && matches!(
                path,
                "/api/drive/input" | "/api/drive/control" | "/api/commander" | "/api/highlights"
            )
        {
            let Ok(q) = read_json(req).await else {
                return no();
            };
            let Some(app)=self.room.directory.lock().unwrap().access(&mut user) else{return no()};
            if path != "/api/highlights"
                && !app
                    .room
                    .lock()
                    .unwrap()
                    .players
                    .iter()
                    .any(|s| s.session == user.key && q["player_id"] == s.token)
            {
                return no();
            }
            return reply(process(&app, &path[5..], &q));
        }
        if ws
            && matches!(
                path,
                "/api/drive/ws" | "/api/drive/input" | "/api/lan/watch" | "/api/lan/ping" | "/api/host/watch"
            )
        {
            let app=if manager {panel::target(&self.room)} else {
                let Some(a)=self.room.directory.lock().unwrap().access(&mut user) else{return no()};
                a
            };
            req.extensions_mut().insert(user);
            return self.router.clone().with_state(app).oneshot(req).await.unwrap();
        }
        no()
    }
}
async fn read_json(req: Request) -> Result<V, ()> {
    if field(&req, "content-type").split(';').next() != Some("application/json") {
        return Err(());
    }
    let limit = if req.uri().path() == "/api/lan/join" { 2_850_000 } else { 8192 };
    let b = axum::body::to_bytes(req.into_body(), limit)
        .await
        .map_err(|_| ())?;
    serde_json::from_slice(&b).map_err(|_| ())
}
pub(super) async fn serve(
    listener: tokio::net::TcpListener,
    room: Shared,
    router: Router<Shared>,
) -> Result<(), Error> {
    let home = PathBuf::from(std::env::var("CREDENTIALS_DIRECTORY")?);
    let mut host = vec![];
    let mut networks = vec![];
    let mut release = V::Null;
    let mut index = String::new();
    let mut phone = String::new();
    let mut web_listener = None;
    if home.join("host").exists() {
        host = fs::read_to_string(home.join("host"))?
            .lines()
            .map(String::from)
            .collect();
        if host.len() != 2 || host.iter().any(String::is_empty) {
            return Err("Invalid management credentials".into());
        }
        for net in std::env::var("ARTINX_HOST_NETWORKS")?.split(',') {
            let (ip, n) = net.trim().split_once('/').ok_or("Expected IPv4 CIDR")?;
            let mask = u32::MAX
                .checked_shl(32u32.checked_sub(n.parse()?).ok_or("Invalid prefix")?)
                .unwrap_or(0);
            networks.push((u32::from(ip.parse::<Ipv4Addr>()?) & mask, mask));
        }
        release = serde_json::from_slice(&fs::read("frontend/dist/release.json")?)?;
        if release["build"] != net::build()? {
            return Err("Mismatched frontend".into());
        }
        release["phone"] = serde_json::from_slice(&fs::read("frontend/phone/release.json")?)?;
        let bootstrap = |html: String| html
            .replacen(
                "<script type=\"module\"",
                "<template id=\"game-resources\"><script type=\"module\"",
                1,
            )
            .replacen(
                "</head>",
                "</template><script defer src=\"/cloud-start.js\"></script></head>",
                1,
            );
        index = bootstrap(fs::read_to_string("frontend/dist/index.html")?);
        phone = bootstrap(fs::read_to_string("frontend/phone/index.html")?);
        web_listener =
            Some(tokio::net::TcpListener::bind((listener.local_addr()?.ip(), 62719)).await?);
    }
    let gate = Arc::new(Gateway {
        room,
        router,
        sessions: Mutex::default(),
        host,
        networks,
        release,
        index,
        phone,
    });
    let run = |listener: tokio::net::TcpListener, web: bool| {
        let gate = gate.clone();
        let home = home.clone();
        async move {
            let addr = listener.local_addr()?;
            let gateway = Router::new().fallback(
                move |axum::Extension(peer): axum::Extension<Ipv4Addr>, req: Request| {
                    let gate = gate.clone();
                    async move {
                        let mut res = gate.handle(req, addr, web, peer).await;
                        let h = res.headers_mut();
                        h.entry(header::CACHE_CONTROL)
                            .or_insert("no-store".parse().unwrap());
                        h.insert(header::X_CONTENT_TYPE_OPTIONS, "nosniff".parse().unwrap());
                        h.insert(header::X_FRAME_OPTIONS, "DENY".parse().unwrap());
                        res
                    }
                },
            );
            net::secure(listener, gateway, &home, web).await
        }
    };
    if let Some(other) = web_listener {
        tokio::try_join!(run(listener, false), run(other, true))?;
    } else {
        run(listener, false).await?
    }
    Ok(())
}

struct Desk {
    ping: ping::Samples,
    role: String,
    name: String,
    seen: Instant,
    grant: String,
    sequence: u64,
}
#[derive(Default)]
pub(super) struct Lobby {
    // A slot is reserved by an observer desk or occupied by a live socket.
    // Weak references release it on every exit path, including cancellation.
    streams: Vec<(Option<String>, std::sync::Weak<()>)>,
    number: u64,
    creator: Option<String>,
    open: bool,
    desks: HashMap<String, Desk>,
    queue: VecDeque<(String, Instant)>,
    claim: Option<(String, Instant)>,
}
impl Lobby {
    pub(super) fn has_creator(&self) -> bool { self.creator.is_some() }
    pub(super) fn note_ping(&mut self, id: &str, now: Instant, ms: u64) {
        if let Some(d) = self.desks.get_mut(id) {
            d.ping.push(now, ms);
        }
    }
    fn leave(&mut self, id: &str) {
        if self.creator.as_deref() == Some(id) {
            self.creator = None;
            self.open = false
        }
        self.desks.remove(id);
        self.queue.retain(|(k, _)| k != id);
    }
    pub(super) fn finish(&mut self) {
        self.creator = None;
        self.desks.clear();
        self.open = false;
    }
    fn tick(&mut self, free: bool) {
        self.queue.retain(|(k, t)| {
            t.elapsed().as_secs() < 45
                && !self
                    .claim
                    .as_ref()
                    .is_some_and(|(n, s)| k == n && s.elapsed().as_secs() >= 45)
        });
        let next = self.queue.front().filter(|_| free).map(|(k, _)| k);
        if self.claim.as_ref().map(|(k, _)| k) != next {
            self.claim = next.map(|k| (k.clone(), Instant::now()))
        }
    }
    pub(super) fn watching(&self) -> usize {
        let reserved = self.desks.values().filter(|d| d.role == "observer").count();
        reserved + self.streams.iter().filter(|(key, token)| {
            token.strong_count() > 0 && !self.reserved(key.as_deref())
        }).count()
    }
    fn reserved(&self, key: Option<&str>) -> bool {
        key.and_then(|id| self.desks.get(id)).is_some_and(|d| d.role == "observer")
    }
    pub(super) fn streaming(&self) -> bool {
        self.streams.iter().any(|(_, token)| token.strong_count() > 0)
    }
    pub(super) fn watch(&mut self, key: Option<&str>) -> Option<Arc<()>> {
        self.streams.retain(|(_, token)| token.strong_count() > 0);
        if key.is_some() && self.streams.iter().any(|(k, _)| k.as_deref() == key)
            || !self.reserved(key) && self.watching() >= WATCH_LIMIT
        {
            return None;
        }
        let token = Arc::new(());
        self.streams.push((key.map(str::to_owned), Arc::downgrade(&token)));
        Some(token)
    }
    fn referee(&self) -> Option<&Desk> {
        self.desks.values().find(|d| d.role == "referee")
    }
}
fn lobby(app: &Shared, id: &str, path: &str, q: &V) -> Result<V, String> {
    let mut lock = app.room.lock().unwrap();
    let r = &mut *lock;
    let now = Instant::now();
    if !r.busy {
        r.players.retain(|s| s.seen.elapsed().as_secs() < 45)
    }
    r.cloud.desks.retain(|_, d| d.seen.elapsed().as_secs() < 45);
    if r.cloud
        .creator
        .as_ref()
        .is_some_and(|c| !r.cloud.desks.contains_key(c))
    {
        r.cloud.creator = None;
        r.cloud.open = false;
    }
    if !r.busy && r.players.is_empty() && r.cloud.creator.is_none() {
        r.cloud.finish()
    }
    let mine = r.players.iter().position(|s| s.session == id);
    if !q["player_id"].is_null() && Some(r.find(q)?) != mine {
        return Err("机位已释放".into());
    }
    let mut request = q.clone();
    if !request.is_object() {
        return Err("请求格式错误".into());
    }
    if let Some(i) = mine {
        r.players[i].seen = now;
        request["player_id"] = json!(r.players[i].token);
    }
    if let Some(d) = r.cloud.desks.get_mut(id) {
        d.seen = now;
    }
    let owner = r
        .cloud
        .creator
        .as_deref()
        .map_or(mine == Some(0), |s| s == id);
    let free = !r.busy && r.players.is_empty() && r.cloud.creator.is_none();
    r.cloud.tick(free);
    if path == "lan/state" {
        if q["queue"] == false {
            r.cloud.queue.retain(|(k, _)| k != id)
        }
        if let Some((_, t)) = r.cloud.queue.iter_mut().find(|(k, _)| k == id) {
            *t = now
        } else if q["queue"] == true
            && mine.is_none()
            && !r.cloud.desks.contains_key(id)
            && (!free || !r.cloud.queue.is_empty())
        {
            r.cloud.queue.push_back((id.into(), now))
        }
    }
    let desk = path == "lan/desk";
    let role = q["role"].as_str().unwrap_or_default();
    let join = path == "lan/join" || desk && matches!(role, "observer" | "referee");
    let check_number = join || desk
        || matches!(path, "lan/ready" | "lan/start") && q.get("room_number").is_some();
    if check_number && q["room_number"] != r.cloud.number {
        return Err("房间已更换，请刷新后重试".into());
    }
    if join {
        if !free && requested_map(q)? != r.league {
            return Err("房间赛制已更换，请刷新后重试".into());
        }
        if q["create"] != free {
            return Err("房间已更换，请刷新后重试".into());
        }
        if free && r.cloud.queue.front().is_some_and(|(k, _)| k != id) {
            return Err("请等待排队创建".into());
        }
        if desk && mine.is_some() || !desk && r.cloud.desks.contains_key(id) {
            return Err("请先离开当前席位".into());
        }
    }
    if path == "lan/ruling" {
        let d = r
            .cloud
            .desks
            .get(id)
            .filter(|d| d.role == "referee" && q["grant"] == d.grant)
            .ok_or("裁判席已释放")?;
        let seq = q["sequence"].as_u64().ok_or("操作序号无效")?;
        if seq <= d.sequence {
            return Err("操作已提交".into());
        }
        let result = panel::rule(r, q)?;
        r.cloud.desks.get_mut(id).unwrap().sequence = seq;
        return Ok(result);
    }
    if free { r.matrix_armor = false; }
    let joined = if path == "lan/difficulty" {
        if !owner || free || q["room_number"] != r.cloud.number {
            return Err("仅当前房主可以选择 AI 难度".into());
        }
        r.choose_difficulty(q)?;
        None
    } else if path == "lan/armor" {
        if !owner || free || q["room_number"] != r.cloud.number {
            return Err("仅当前房主可以选择装甲板".into());
        }
        r.choose_armor(q)?;
        None
    } else if desk {
        match role {
            "leave" => r.cloud.leave(id),
            "start" if owner => {
                r.check_difficulty(q)?;
                if r.players.is_empty() || r.players.iter().any(|p| !p.ready) {
                    return Err("请等待所有玩家准备".into());
                }
                r.begin(app, &V::Null)?;
            }
            "open" | "close" if owner && !r.busy => r.cloud.open = role == "open",
            "referee" | "observer" => {
                if role == "referee" {
                    if !(free || owner || r.cloud.open)
                        || r.busy && !owner
                        || r.cloud.referee().is_some()
                    {
                        return Err("裁判席未开放或已有人".into());
                    }
                    r.cloud.open = false;
                } else if r.cloud.watching() >= WATCH_LIMIT {
                    return Err("观战席已满".into());
                }
                let name = q["name"].as_str().unwrap_or_default().trim();
                if name.chars().count() > 16 || name.chars().any(char::is_control) {
                    return Err("请输入有效昵称".into());
                }
                let name = if !name.is_empty() {
                    name
                } else if role == "observer" {
                    "观众"
                } else {
                    "裁判"
                };
                if free {
                    r.league = requested_map(q)?;
                    r.cloud.creator = Some(id.into());
                }
                r.cloud.desks.insert(
                    id.into(),
                    Desk {
                        ping: Default::default(),
                        role: role.into(),
                        name: name.into(),
                        seen: now,
                        grant: uid() + &uid(),
                        sequence: 0,
                    },
                );
            }
            _ => return Err("仅房主可以操作".into()),
        }
        None
    } else {
        if path == "lan/start" && !owner {
            return Err("仅房主可以开赛".into());
        }
        let info = lan_action(app, r, path, &request, true)?;
        if path == "lan/join" {
            let seat = r.find(&info)?;
            r.players[seat].session = id.into();
            Some(info["player_id"].clone())
        } else {
            None
        }
    };
    if join {
        r.cloud.queue.retain(|(k, _)| k != id);
        if free {
            r.cloud.number += 1
        }
    }
    let mine = r.players.iter().position(|s| s.session == id);
    let free = !r.busy && r.players.is_empty() && r.cloud.creator.is_none();
    if free {
        r.cloud.finish()
    }
    r.cloud.tick(free);
    let mut v = r.lobby(mine, path == "lan/state");
    v["dedicated"] = json!(false);
    if let Some(k) = joined {
        v["player_id"] = k
    }
    if r.cloud.creator.is_some() {
        for p in v["players"].as_array_mut().unwrap() {
            p["host"] = json!(false)
        }
    }
    let state = &r.cloud;
    let d = state.desks.get(id);
    v["desk_links"] = V::Array(state.desks.iter().map(|(key, desk)| {
        json!({"name":desk.name,"role":desk.role,"host":state.creator.as_ref()==Some(key),
               "ping":desk.ping.summary(now)})
    }).collect());
    let watching = state.watching();
    let pos = state
        .queue
        .iter()
        .position(|(k, _)| k == id)
        .map_or(0, |i| i + 1);
    v["watch_free"] = json!(WATCH_LIMIT - watching);
    v["creation"] = json!({"number":state.number,"free":free,"count":state.queue.len(),"position":pos,
        "seconds":state.claim.as_ref().map_or(0,|(_,t)|45u64.saturating_sub(t.elapsed().as_secs())),
        "creator":state.creator.as_ref().and_then(|k|state.desks.get(k)).map(|d|&d.name),
        "owner":state.creator.as_deref().map_or(mine==Some(0),|k|k==id),
        "role":d.map(|d|&d.role),"referee":state.referee().map(|d|&d.name),"referee_open":state.open,"watching":watching,"limit":WATCH_LIMIT});
    if let Some(d) = d.filter(|d| d.role == "referee" && r.busy) {
        v["creation"]["live"] = panel::summary(app, r)["match"].take();
        v["creation"]["grant"] = json!(d.grant);
        v["creation"]["sequence"] = json!(d.sequence);
    }
    Ok(v)
}
