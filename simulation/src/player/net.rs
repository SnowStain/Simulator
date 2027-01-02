//! Browser-side traffic stays on loopback. Only the fixed room endpoint
//! from the invitation can use the installed client certificate.
use super::*;
use futures_util::{SinkExt, StreamExt};
use hyper_util::rt::TokioIo;
use std::{net::SocketAddrV4, path::Path as FilePath};
use tokio_rustls::{
    rustls::{
        self,
        pki_types::{pem::PemObject, CertificateDer, PrivateKeyDer},
        RootCertStore,
    },
    TlsAcceptor, TlsConnector,
};
use tokio_tungstenite::tungstenite::{client::IntoClientRequest, Message as Remote};
type ResultNet<T> = Result<T, Box<dyn std::error::Error + Send + Sync>>;
const PROTOCOL: &str = "ARTINX-SOUL/1";
#[derive(Clone, Copy)]
enum Endpoint {
    Lan,
    Team(&'static FilePath),
    Public,
}
fn cloud_endpoint() -> Endpoint {
    for root in [FilePath::new("."), FilePath::new(".soul_data/cloud")] {
        if root.join("scripts/cloud-address.txt").is_file() {
            return Endpoint::Team(root);
        }
    }
    Endpoint::Public
}
// The portable game uses the Android player's HTTPS endpoint and trust anchor.
// Neither a URL from the UI nor a discovered LAN host can receive a room password.
#[cfg(windows)]
fn public_room() -> ResultNet<(SocketAddrV4, TlsConnector)> {
    let mut roots = RootCertStore::empty();
    roots.add(CertificateDer::from_pem_slice(include_bytes!(
        "../../../android/res/raw/artinx_room.crt"
    ))?)?;
    let cfg = rustls::ClientConfig::builder()
        .with_root_certificates(roots)
        .with_no_client_auth();
    Ok((
        "111.170.46.186:62719".parse()?,
        TlsConnector::from(Arc::new(cfg)),
    ))
}
#[cfg(not(windows))]
fn public_room() -> ResultNet<(SocketAddrV4, TlsConnector)> {
    Err("此版本未配置云房间".into())
}
#[derive(Debug)]
struct Admission(StatusCode);
impl std::fmt::Display for Admission {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "房间准入失败 ({})", self.0)
    }
}
impl std::error::Error for Admission {}

struct Upstream {
    addr: SocketAddrV4,
    tls: Option<TlsConnector>,
    cookie: String,
    config: V,
    dist: std::path::PathBuf,
}
// A checkout can be ahead of the live server. Only use an unpacked release
// from this project if its actual files reproduce the server's build ID.
// Keep the ordering and page set in sync with scripts/player_build.cjs.
fn verified_dist(root: &FilePath, expected: &str) -> Option<()> {
    let manifest: V = serde_json::from_slice(&fs::read(root.join("release.json")).ok()?).ok()?;
    if manifest["build"] != expected
        || fs::read_to_string(root.join("build.txt")).ok()?.trim() != expected
    {
        return None;
    }
    let files = manifest["files"].as_object()?;
    let mut names = vec!["client.html", "host.html", "assets/referee.html"];
    files.get("index.html")?;
    for name in files.keys() {
        if name != "index.html"
            && (!name.starts_with("assets/")
                || name.ends_with(".html")
                || name.split('/').any(|s| matches!(s, "" | "." | ".."))
                || name.contains([':', '\\']))
        {
            return None;
        }
        names.push(name);
    }
    names.sort_unstable();
    let mut hash = Sha256::new();
    for name in names {
        let data = fs::read(root.join(name)).ok()?;
        let digest = Sha256::digest(&data);
        if let Some(entry) = files.get(name) {
            if entry[0] != format!("{digest:x}") || entry[1] != data.len() {
                return None;
            }
        }
        hash.update(name);
        hash.update([0]);
        hash.update(digest);
    }
    (format!("{:x}", hash.finalize()) == expected).then_some(())
}
fn checkout_root(cwd: &FilePath) -> Option<&FilePath> {
    // Play-ARTINX-Soul.cmd starts Electron with the engine in the cached
    // app's resources/game. Never search arbitrary ancestors of an install.
    if cwd.ends_with("resources/game") {
        let app = cwd.parent()?.parent()?;
        let cache = app.parent()?;
        if cache.ends_with("build/electron-play") && app.join("ready").is_file() {
            let root = cache.parent()?.parent()?;
            return root.join("scripts/prepare_play.cjs").is_file().then_some(root);
        }
    }
    cwd.join("scripts/prepare_play.cjs").is_file().then_some(cwd)
}
async fn checkout_release(build: &str) -> Option<std::path::PathBuf> {
    let expected = build.to_owned();
    tokio::task::spawn_blocking(move || {
        let cwd = std::env::current_dir().ok()?;
        let root = checkout_root(&cwd)?;
        let version = env!("CARGO_PKG_VERSION");
        [
            root.join(format!("build/release-{version}/ARTINX-Soul/resources/game/frontend/dist")),
            root.join(format!("build/public-{version}/ARTINX-Soul/frontend/dist")),
        ].into_iter().find(|dir| verified_dist(dir, &expected).is_some())
    })
    .await
    .ok()?
}
trait Wire: tokio::io::AsyncRead + tokio::io::AsyncWrite + Unpin + Send {}
impl<T: tokio::io::AsyncRead + tokio::io::AsyncWrite + Unpin + Send> Wire for T {}
impl Upstream {
    fn origin(&self) -> String {
        format!(
            "{}://{}",
            if self.tls.is_some() { "https" } else { "http" },
            self.addr
        )
    }
    async fn dial(&self) -> ResultNet<Box<dyn Wire>> {
        let tcp = tokio::net::TcpStream::connect(self.addr).await?;
        tcp.set_nodelay(true)?;
        if let Some(tls) = &self.tls {
            Ok(Box::new(tls.connect((*self.addr.ip()).into(), tcp).await?))
        } else {
            Ok(Box::new(tcp))
        }
    }
    async fn http(
        &self,
        path: &str,
        body: Option<Vec<u8>>,
    ) -> ResultNet<(StatusCode, axum::http::HeaderMap, Vec<u8>)> {
        let (mut tx, connection) =
            hyper::client::conn::http1::handshake(TokioIo::new(self.dial().await?)).await?;
        tokio::spawn(async move {
            let _ = connection.await;
        });
        let mut r = hyper::Request::builder()
            .uri(path)
            .method(if body.is_some() { "POST" } else { "GET" })
            .header("host", self.addr.to_string())
            .header("origin", self.origin())
            .header("cookie", &self.cookie);
        if body.is_some() {
            r = r.header(
                "content-type",
                if path == "/api/room/access" {
                    "application/x-www-form-urlencoded"
                } else {
                    "application/json"
                },
            )
        }
        let res = tx
            .send_request(r.body(axum::body::Body::from(body.unwrap_or_default()))?)
            .await?;
        let (parts, b) = res.into_parts();
        Ok((
            parts.status,
            parts.headers,
            axum::body::to_bytes(axum::body::Body::new(b), 8 * 1024 * 1024)
                .await?
                .to_vec(),
        ))
    }
    async fn join(q: &V, endpoint: Endpoint) -> ResultNet<Self> {
        let public = matches!(endpoint, Endpoint::Public);
        let (addr, tls) = if let Endpoint::Team(root) = endpoint {
            let url = fs::read_to_string(root.join("scripts/cloud-address.txt"))?;
            let addr = url
                .trim()
                .strip_prefix("https://")
                .and_then(|x| x.strip_suffix('/'))
                .ok_or("地址无效")?
                .parse::<SocketAddrV4>()?;
            let invitation = fs::read(root.join("room.artinx"))?;
            if !invitation.starts_with(b"ARTINX-ROOM-2\n") {
                return Err("请更新队内联机包".into());
            }
            let mut roots = RootCertStore::empty();
            roots.add(CertificateDer::from_pem_file(
                root.join("scripts/server.crt"),
            )?)?;
            let cfg = rustls::ClientConfig::builder()
                .with_root_certificates(roots)
                .with_client_auth_cert(
                    vec![CertificateDer::from_pem_slice(&invitation)?],
                    PrivateKeyDer::from_pem_slice(&invitation)?,
                )?;
            (addr, Some(TlsConnector::from(Arc::new(cfg))))
        } else if public {
            let (addr, tls) = public_room()?;
            (addr, Some(tls))
        } else {
            let addr = q["url"]
                .as_str()
                .and_then(|u| u.strip_prefix("http://"))
                .and_then(|x| x.strip_suffix('/'))
                .ok_or("地址无效")?
                .parse::<SocketAddrV4>()?;
            if !addr.ip().is_private() {
                return Err("请填写局域网或训练私网的房间地址。".into());
            }
            (addr, None)
        };
        let mut dest = Self {
            addr,
            tls,
            cookie: String::new(),
            config: V::Null,
            dist: "frontend/dist".into(),
        };
        if dest.tls.is_some() && (public || !q.is_null()) {
            let encoded = Vec::new();
            let (status, h, _) = dest.http("/api/room/access", Some(encoded)).await?;
            if public
                && matches!(
                    status,
                    StatusCode::FORBIDDEN | StatusCode::TOO_MANY_REQUESTS
                )
            {
                return Err(Admission(status).into());
            }
            if status != StatusCode::SEE_OTHER {
                return Err("房间准入失败".into());
            }
            dest.cookie = h
                .get("set-cookie")
                .ok_or("未获得凭据")?
                .to_str()?
                .split(';')
                .next()
                .unwrap()
                .to_owned();
            if public
                && !dest
                    .cookie
                    .starts_with(&format!("__Host-artinx-{}=", addr.port()))
            {
                return Err("房间会话无效".into());
            }
        }
        // The HTTPS player service deliberately has no pre-login room listing.
        let mut room = V::Null;
        if !public {
            let (status, _, data) = dest.http("/api/lan/room", None).await?;
            room = serde_json::from_slice(&data)?;
            if status != 200
                || room["game"] != PROTOCOL
                || (!q["instance"].is_null() && q["instance"] != room["instance"])
            {
                return Err("房间已更换".into());
            }
            if matches!(endpoint, Endpoint::Team(_)) && q.is_null() {
                dest.config = json!({"room":room});
                return Ok(dest);
            }
        }
        let (status, _, data) = dest.http("/api/lan/client", None).await?;
        dest.config = serde_json::from_slice(&data)?;
        let cloud = !matches!(endpoint, Endpoint::Lan);
        let current = status == 200 && dest.config["build"] == build()?;
        let release = match dest.config["build"].as_str() {
            Some(id) if cloud && status == 200 && !current => checkout_release(id).await,
            _ => None,
        };
        let use_browser = public || release.is_some();
        if let Some(dist) = release {
            dest.dist = dist;
        } else if !current {
            if cloud {
                let _ = dest.http("/api/room/logout", Some(b"{}".to_vec())).await;
            }
            return Err(Admission(StatusCode::CONFLICT).into());
        }
        if use_browser {
            // Reuse the cloud lobby's existing logout and expiry flow.
            dest.config["health"]["cloud"] = json!(true);
            dest.config["health"]["cloud_client"] = json!(false);
        }
        dest.config["room"] = room;
        Ok(dest)
    }
}
pub(super) fn build() -> ResultNet<String> {
    Ok(fs::read_to_string("frontend/dist/build.txt")?
        .trim()
        .to_string())
}
async fn relay(mut ws: WebSocket, dest: Arc<Upstream>, path: String) -> ResultNet<()> {
    let mut req = format!("ws://{}/api/{}", dest.addr, path).into_client_request()?;
    req.headers_mut().insert("origin", dest.origin().parse()?);
    req.headers_mut().insert("cookie", dest.cookie.parse()?);
    let (mut other, _) = tokio_tungstenite::client_async(req, dest.dial().await?).await?;
    loop {
        tokio::select! {
        msg=ws.recv()=>match msg{Some(Ok(Message::Text(s)))=>other.send(Remote::Text(s.to_string().into())).await?,Some(Ok(Message::Ping(_)|Message::Pong(_)))=>(),_=>break},
        msg=other.next()=>match msg{
            Some(Ok(Remote::Text(s)))=>ws.send(Message::Text(s.to_string().into())).await?,
            Some(Ok(Remote::Binary(data)))=>ws.send(Message::Binary(data)).await?,
            Some(Ok(Remote::Ping(_)|Remote::Pong(_)))=>(),
            Some(Ok(Remote::Close(Some(frame))))=>{
                ws.send(Message::Close(Some(axum::extract::ws::CloseFrame {
                    code:frame.code.into(),reason:frame.reason.to_string().into(),
                }))).await?;
                break;
            }
            _=>break
        }
        }
    }
    Ok(())
}
async fn connect(q: V, endpoint: Endpoint, home: String) -> ResultNet<u16> {
    let mut upstream = tokio::time::timeout(Duration::from_secs(12), Upstream::join(&q, endpoint)).await??;
    upstream.config["health"]["local_proxy"] = json!(true);
    let dest = Arc::new(upstream);
    let public = dest.config["health"]["cloud"] == true && !matches!(endpoint, Endpoint::Lan);
    let listener = tokio::net::TcpListener::bind(("127.0.0.1", 0)).await?;
    let addr = listener.local_addr()?;
    let mut r = browser::pages(Router::new(), &dest.dist, "index.html");
    for path in ["drive/ws", "drive/input", "lan/watch", "lan/ping"] {
        r = r.route(
            &format!("/api/{path}"),
            get(
                move |State(d): State<Arc<Upstream>>, ws: WebSocketUpgrade| async move {
                    ws.max_message_size(600000).on_upgrade(move |s| async move {
                        let _ = relay(s, d, path.into()).await;
                    })
                },
            ),
        );
    }
    let (signed_out, mut shutdown) = watch::channel(false);
    let r = r
        .route(
            "/api/{*path}",
            get(
                |State(d): State<Arc<Upstream>>, Path(path): Path<String>| async move {
                    match path.as_str() {
                        "health" => Json(d.config["health"].clone()).into_response(),
                        "drive/models" => Json(d.config["models"].clone()).into_response(),
                        "custom-models" | "matches" => Json(json!([])).into_response(),
                        _ => StatusCode::NOT_FOUND.into_response(),
                    }
                },
            )
            .post(forward),
        )
        .route(
            "/api/lan/join",
            axum::routing::post(
                |d: State<Arc<Upstream>>, body: axum::body::Bytes| async move {
                    forward(d, Path("lan/join".to_string()), body).await
                },
            ).layer(axum::extract::DefaultBodyLimit::max(2_850_000)),
        )
        .route(
            "/api/drive/input",
            axum::routing::post(
                |State(d): State<Arc<Upstream>>, body: axum::body::Bytes| async move {
                    forward(State(d), Path("drive/input".to_string()), body).await
                },
            ),
        )
        .fallback_service(tower_http::services::ServeDir::new(dest.dist.clone()))
        .with_state(dest)
        .layer(axum::middleware::from_fn(
            move |req: axum::extract::Request, next: axum::middleware::Next| {
                let signed_out = signed_out.clone();
                let home = home.clone();
                async move {
                    if !valid(&req, addr, false) {
                        return StatusCode::FORBIDDEN.into_response();
                    }
                    if *signed_out.borrow() {
                        if req.method() == "GET" && req.uri().path() == "/" {
                            return axum::response::Redirect::to(&home).into_response();
                        }
                        return (
                            StatusCode::UNAUTHORIZED,
                            Json(json!({"detail":"请重新登录"})),
                        )
                            .into_response();
                    }
                    let logout = req.method() == "POST" && req.uri().path() == "/api/room/logout";
                    if !public && logout {
                        signed_out.send_replace(true);
                        return Json(json!({"ok":true})).into_response();
                    }
                    // The lobby reloads / after logout. A cached index would skip the
                    // redirect and try to load the previous, revoked room again.
                    let session_page = req.uri().path() == "/" || (public && req.uri().path().starts_with("/api/"));
                    let mut response = next.run(req).await;
                    if session_page {
                        response.headers_mut().insert(
                            axum::http::header::CACHE_CONTROL,
                            axum::http::HeaderValue::from_static("no-store"),
                        );
                    }
                    if public
                        && (response.status() == StatusCode::UNAUTHORIZED
                            || logout && response.status().is_success())
                    {
                        signed_out.send_replace(true);
                    }
                    response
                }
            },
        ));
    tokio::spawn(async move {
        let _ = axum::serve(listener, r)
            .with_graceful_shutdown(async move {
                // Logging out and a concurrent lobby poll can both reload /. Reject all
                // API calls immediately but allow home redirects until the poll times out.
                let _ = shutdown.wait_for(|ended| *ended).await;
                tokio::time::sleep(FORWARD_TIMEOUT).await;
            })
            .await;
        announce("closed", addr.port());
    });
    announce("player", addr.port());
    Ok(addr.port())
}
const FORWARD_TIMEOUT: Duration = Duration::from_secs(9);
async fn forward(
    State(d): State<Arc<Upstream>>,
    Path(path): Path<String>,
    body: axum::body::Bytes,
) -> Response {
    if !(path == "room/logout" && d.config["health"]["cloud"] == true)
        && !matches!(
            path.as_str(),
            "lan/join"
                | "lan/ready"
                | "lan/armor"
                | "lan/difficulty"
                | "lan/leave"
                | "lan/state"
                | "lan/start"
                | "lan/desk"
                | "lan/ruling"
                | "drive/input"
                | "drive/control"
                | "drive/armor"
                | "commander"
                | "highlights"
        )
    {
        return StatusCode::FORBIDDEN.into_response();
    }
    match tokio::time::timeout(
        FORWARD_TIMEOUT,
        d.http(&format!("/api/{path}"), Some(body.to_vec())),
    )
    .await
    {
        Ok(Ok((code, _, bytes))) => {
            (code, [("content-type", "application/json")], bytes).into_response()
        }
        _ => StatusCode::BAD_GATEWAY.into_response(),
    }
}
pub fn valid(req: &axum::extract::Request, addr: std::net::SocketAddr, tls: bool) -> bool {
    let h = req.headers();
    let host = h
        .get("host")
        .and_then(|v| v.to_str().ok())
        .unwrap_or_default();
    if host != addr.to_string()
        && !(addr.ip().is_loopback() && host == format!("localhost:{}", addr.port()))
    {
        return false;
    }
    if let Some(o) = h.get("origin") {
        return *o == format!("{}://{host}", if tls { "https" } else { "http" });
    }
    !tls && h
        .get("sec-fetch-site")
        .is_none_or(|v| v == "same-origin" || v == "none" || req.uri().path() == "/")
}
pub async fn local(
    State(app): State<Shared>,
    Path(path): Path<String>,
    Json(q): Json<V>,
) -> Response {
    if path == "hosting" {
        let Ok(ip) = q["ip"].as_str().unwrap_or("").parse::<std::net::Ipv4Addr>() else {
            return StatusCode::BAD_REQUEST.into_response();
        };
        if !addresses().contains(&ip) {
            return StatusCode::FORBIDDEN.into_response();
        }
        let Ok(exe) = std::env::current_exe() else {
            return StatusCode::INTERNAL_SERVER_ERROR.into_response();
        };
        let mut host = std::process::Command::new(exe);
        let Ok(league) = requested_map(&q) else {
            return StatusCode::BAD_REQUEST.into_response();
        };
        host.args(["--dedicated", "--host", &ip.to_string()]);
        if league {
            host.args(["--map", RMUL_MAP]);
        }
        if std::env::args().any(|arg| arg == "--desktop") {
            return super::desktop::host(host).await;
        }
        if browser::enabled() {
            host.arg("--exit-with-browser");
        }
        if host.spawn().is_ok() {
            for _ in 0..40 {
                if tokio::net::TcpStream::connect(("127.0.0.1", 62717))
                    .await
                    .is_ok()
                {
                    announce("host", 62717);
                    return Json(json!({"ok":true,"port":62717})).into_response();
                }
                tokio::time::sleep(Duration::from_millis(100)).await
            }
        }
        return StatusCode::SERVICE_UNAVAILABLE.into_response();
    }
    if !matches!(path.as_str(), "connect" | "cloud/connect") {
        return StatusCode::NOT_FOUND.into_response();
    }
    let endpoint = if path == "cloud/connect" {
        cloud_endpoint()
    } else {
        Endpoint::Lan
    };
    match connect(q, endpoint, app.url.clone()).await {
        Ok(port) => Json(json!({"port":port})).into_response(),
        Err(e) if matches!(endpoint, Endpoint::Public) => {
            let status = e
                .downcast_ref::<Admission>()
                .map_or(StatusCode::BAD_GATEWAY, |a| a.0);
            (status, Json(json!({"ok":false}))).into_response()
        }
        Err(_) => reply(Err(
            "未能连接房间，请检查玩家端口、网络和 HTTPS 证书。".into()
        )),
    }
}
pub fn addresses() -> Vec<std::net::Ipv4Addr> {
    let mut out = vec![];
    if let Ok(interfaces) = if_addrs::get_if_addrs() {
        for i in interfaces {
            if let std::net::IpAddr::V4(ip) = i.ip() {
                if ip.is_private() && !out.contains(&ip) {
                    out.push(ip)
                }
            }
        }
    }
    out
}
pub async fn status(Path(path): Path<String>) -> Response {
    match path.as_str() {
        "hosting" => {
            let running = tokio::net::TcpStream::connect(("127.0.0.1", 62717))
                .await
                .is_ok();
            Json(json!({"addresses":addresses(),"running":running})).into_response()
        }
        "rooms" => Json(json!({"available":true,"rooms":rooms()})).into_response(),
        "cloud" => {
            let endpoint = cloud_endpoint();
            if matches!(endpoint, Endpoint::Public) {
                return Json(json!({"enabled":cfg!(windows),"directory":true})).into_response();
            }
            let mut v = json!({"enabled":true,"online":false});
            if let Ok(Ok(d)) =
                tokio::time::timeout(Duration::from_secs(4), Upstream::join(&V::Null, endpoint))
                    .await
            {
                v = d.config["room"].clone();
                v["enabled"] = json!(true);
                v["online"] = json!(true);
            }
            Json(v).into_response()
        }
        _ => StatusCode::NOT_FOUND.into_response(),
    }
}
static ROOMS: LazyLock<Mutex<Vec<(Instant, V)>>> = LazyLock::new(Default::default);
fn rooms() -> V {
    let mut list = ROOMS.lock().unwrap();
    list.retain(|(t, _)| t.elapsed().as_millis() < 3500);
    json!(list.iter().map(|(_, v)| v).collect::<Vec<_>>())
}
pub fn discover() {
    std::thread::spawn(|| {
        let Ok(sock) = std::net::UdpSocket::bind(("0.0.0.0", 62718)) else {
            return;
        };
        let local = addresses();
        for ip in &local {
            let _ = sock.join_multicast_v4(&"239.255.27.27".parse().unwrap(), ip);
        }
        let mut buf = [0; 128];
        let n = PROTOCOL.len();
        while let Ok((len, from)) = sock.recv_from(&mut buf) {
            let std::net::IpAddr::V4(ip) = from.ip() else {
                continue;
            };
            if !ip.is_private() || !(n + 13..=n + 15).contains(&len) || &buf[..n] != PROTOCOL.as_bytes() {
                continue;
            }
            let port = u16::from_be_bytes([buf[n], buf[n + 1]]);
            let (used, capacity, flag) = (buf[n + 2], buf[n + 3], buf[n + 4]);
            if port == 0
                || used > capacity
                || !(1..=10).contains(&capacity)
                || flag > 3
                || flag & 2 != 0 && local.contains(&ip)
            {
                continue;
            }
            let instance = buf[n + 5..n + 13]
                .iter()
                .map(|b| format!("{b:02x}"))
                .collect::<String>();
            let mut row = json!({"instance":instance,"ip":ip,"port":port,"busy":flag&1!=0,"dedicated":flag&2!=0,"used":used,"capacity":capacity});
            if len >= n + 14 {
                let levels = [AiDifficulty::Group, AiDifficulty::Top16, AiDifficulty::Top8, AiDifficulty::Final, AiDifficulty::Infinity];
                let Some(&red) = levels.get(buf[n + 13] as usize) else { continue };
                let Some(&blue) = levels.get(buf[len - 1] as usize) else { continue };
                row["ai_difficulty"] = TeamDifficulty { red, blue }.value();
            }
            let mut list = ROOMS.lock().unwrap();
            if len == n + 13 {
                // The legacy datagram from the same host may arrive second.
                if let Some((_, old)) = list.iter().find(|(_, v)| {
                    v["instance"] == instance && v["capacity"] == capacity
                }) {
                    if let Some(level) = old.get("ai_difficulty") {
                        row["ai_difficulty"] = level.clone();
                    }
                }
            }
            list.retain(|(_, v)| v["instance"] != instance);
            if list.len() >= 64 {
                list.remove(0);
            }
            list.push((Instant::now(),row));
        }
    });
}
pub fn advertise(app: Shared, host: std::net::Ipv4Addr, port: u16) {
    std::thread::spawn(move || {
        let Ok(sock) = std::net::UdpSocket::bind((host, 0)) else {
            return;
        };
        loop {
            let mut data = PROTOCOL.as_bytes().to_vec();
            data.extend(port.to_be_bytes());
            let difficulty = {
                let r = app.room.lock().unwrap();
                data.extend([
                    r.players.len() as u8,
                    (SIDES.len() * r.slots().len()) as u8,
                    r.busy as u8 + 2 * r.dedicated as u8,
                ]);
                (!r.league).then_some(r.ai_difficulty)
            };
            data.extend(app.instance.to_be_bytes());
            let _ = sock.send_to(&data, ("239.255.27.27", 62718));
            // Keep the original packet for clients checking its exact length.
            if let Some(level) = difficulty {
                data.push(level.red.index() as u8);
                if level.red != level.blue { data.push(level.blue.index() as u8); }
                let _ = sock.send_to(&data, ("239.255.27.27", 62718));
            }
            std::thread::sleep(Duration::from_secs(1))
        }
    });
}
pub fn presence(app: &Shared) -> V {
    let r = app.room.lock().unwrap();
    let mut result = json!({"game":PROTOCOL,"instance":format!("{:016x}",app.instance),"used":r.players.len(),"capacity":SIDES.len() * r.slots().len(),"map":r.map(),"busy":r.busy,"dedicated":r.dedicated});
    r.write_lobby_difficulty(&mut result);
    result
}
pub fn client() -> V {
    let mut h = health();
    h["lan"] = json!(true);
    json!({"build":build().ok(),"health":h,"models":DATA["drive/models"],"local_static":false})
}
pub async fn secure(
    listener: tokio::net::TcpListener,
    router: Router,
    home: &FilePath,
    web: bool,
) -> ResultNet<()> {
    let builder = rustls::ServerConfig::builder();
    let builder = if web {
        builder.with_no_client_auth()
    } else {
        let mut roots = RootCertStore::empty();
        for cert in CertificateDer::pem_file_iter(home.join("players.crt"))? {
            roots.add(cert?)?;
        }
        builder.with_client_cert_verifier(
            rustls::server::WebPkiClientVerifier::builder(Arc::new(roots)).build()?,
        )
    };
    let cfg = builder.with_single_cert(
        CertificateDer::pem_file_iter(home.join("server.crt"))?.collect::<Result<Vec<_>, _>>()?,
        PrivateKeyDer::from_pem_file(home.join("server.key"))?,
    )?;
    let accept = TlsAcceptor::from(Arc::new(cfg));
    let limit = Arc::new(tokio::sync::Semaphore::new(128));
    loop {
        let (tcp, peer) = listener.accept().await?;
        let std::net::IpAddr::V4(ip) = peer.ip() else {
            continue;
        };
        tcp.set_nodelay(true)?;
        let Ok(guard) = limit.clone().try_acquire_owned() else {
            continue;
        };
        let accept = accept.clone();
        let service = hyper_util::service::TowerToHyperService::new(
            router.clone().layer(axum::Extension(ip)),
        );
        tokio::spawn(async move {
            let _guard = guard;
            if let Ok(Ok(stream)) =
                tokio::time::timeout(Duration::from_secs(6), accept.accept(tcp)).await
            {
                let _ = hyper::server::conn::http1::Builder::new()
                    .serve_connection(TokioIo::new(stream), service)
                    .with_upgrades()
                    .await;
            }
        });
    }
}
