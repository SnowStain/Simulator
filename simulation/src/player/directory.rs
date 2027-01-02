use super::*;

const LIMIT: usize = 10;

struct Member {
    seen: Instant,
    closed: watch::Sender<bool>,
}
impl Drop for Member {
    fn drop(&mut self) {
        self.closed.send_replace(true);
    }
}

struct Entry {
    id: String,
    name: String,
    code: Option<String>,
    owner: String,
    members: HashMap<String, Member>,
    app: Shared,
}
impl Entry {
    fn info(&self, key: &str) -> V {
        let r = self.app.room.lock().unwrap();
        let mut row = json!({"id":self.id,"name":self.name,"locked":self.code.is_some(),
            "busy":r.busy,"league":r.league,"players":r.players.len(),
            "watching":r.cloud.watching(),
            "reserved":r.players.is_empty() && !r.cloud.has_creator() && !r.busy});
        r.write_lobby_difficulty(&mut row);
        if key == self.owner {
            row["mine"] = json!(true);
            row["code"] = json!(self.code);
        }
        row
    }
    fn refresh(&mut self) -> bool {
        let mut r = self.app.room.lock().unwrap();
        if !r.busy {
            // Drivers switch from directory polling to the match socket until settlement.
            r.players.retain(|s| {
                let Some(member) = self.members.get_mut(&s.session) else { return false };
                member.seen = member.seen.max(s.seen);
                s.seen.elapsed().as_secs() < 45
            });
            r.cloud.desks.retain(|_, d| d.seen.elapsed().as_secs() < 45);
            self.members.retain(|_, m| m.seen.elapsed().as_secs() < 45);
        }
        if let Some(k) = r
            .cloud
            .creator
            .as_ref()
            .filter(|k| r.cloud.desks.contains_key(*k))
            .or_else(|| r.players.first().map(|s| &s.session))
        {
            self.owner = k.clone();
        } else if !self.members.contains_key(&self.owner) {
            return r.busy;
        }
        true
    }
    fn leave(&mut self, key: &str) {
        self.members.remove(key);
        let mut r = self.app.room.lock().unwrap();
        r.cloud.leave(key);
        if !r.busy {
            r.players.retain(|s| s.session != key);
        }
    }
}

#[derive(Default)]
pub(crate) struct Directory {
    rooms: Vec<Entry>,
    failures: HashMap<Ipv4Addr, VecDeque<Instant>>,
}
fn title(q: &V) -> Result<String, String> {
    let name = q["name"].as_str().unwrap_or("").trim();
    if name.is_empty() || name.chars().count() > 24 || name.chars().any(char::is_control) {
        return Err("房间名需要 1 至 24 个字".into());
    }
    Ok(name.into())
}
impl Directory {
    fn code(&self) -> String {
        loop {
            let s = format!("{:06}", Uuid::new_v4().as_u128() % 1_000_000);
            if !self.rooms.iter().any(|e| e.code.as_ref() == Some(&s)) {
                return s;
            }
        }
    }
    fn find(&self, key: &str) -> Option<usize> {
        self.rooms.iter().position(|e| e.members.contains_key(key))
    }
    pub(super) fn disconnect(&mut self, key: &str) {
        if let Some(i) = self.find(key) {
            self.rooms[i].leave(key);
        }
        self.rooms.retain_mut(Entry::refresh);
    }
    pub(super) fn access(&self, user: &mut Login) -> Option<Shared> {
        let e = &self.rooms[self.find(&user.key)?];
        user.membership = Some(e.members[&user.key].closed.subscribe());
        Some(e.app.clone())
    }
    pub(super) fn route(
        &mut self,
        root: &Shared,
        key: &str,
        peer: Ipv4Addr,
        path: &str,
        q: &V,
    ) -> Result<V, String> {
        // Polling a seated player must not wait for the other nine simulations.
        if let Some(i) = self.find(key) {
            if !self.rooms[i].refresh() {
                self.rooms.remove(i);
            }
        } else {
            self.rooms.retain_mut(Entry::refresh);
        }
        let cmd = if path == "lan/state" {
            q["directory"].as_str().unwrap_or("")
        } else {
            ""
        };
        let current = self.find(key);
        if let Some(channel) = q.get("channel_id") {
            if !current.is_some_and(|i| channel == &self.rooms[i].id) {
                return Err("房间已切换，请刷新后重试".into());
            }
        }
        let now = Instant::now();
        let member = || Member {
            seen: now,
            closed: watch::channel(false).0,
        };
        match cmd {
            "create" if current.is_none() => {
                if self.rooms.len() >= LIMIT {
                    return Err("已达 10 间上限，请等待空房".into());
                }
                let league = requested_map(q)?;
                let app = Arc::new(App {
                    directory: Default::default(),
                    url: root.url.clone(),
                    instance: Uuid::new_v4().as_u128() as u64,
                    room: Mutex::new(Room {
                        lan: true,
                        dedicated: true,
                        league,
                        ai_difficulty: initial_difficulty(league, q)?,
                        ..Default::default()
                    }),
                    tx: watch::channel(None).0,
                    preview: V::Null,
                    lan: true,
                });
                self.rooms.push(Entry {
                    id: uid(),
                    name: title(q)?,
                    owner: key.into(),
                    code: (q["locked"] == true).then(|| self.code()),
                    app,
                    members: HashMap::from([(key.into(), member())]),
                });
            }
            "enter" if current.is_none() => {
                let e = self
                    .rooms
                    .iter_mut()
                    .find(|e| q["id"] == e.id)
                    .ok_or("房间已关闭")?;
                if let Some(code) = &e.code {
                    self.failures.retain(|_, v| {
                        v.retain(|t| t.elapsed().as_secs() < 60);
                        !v.is_empty()
                    });
                    let attempts = self.failures.entry(peer).or_default();
                    if attempts.len() >= 8 {
                        return Err("尝试过于频繁，请稍后再试".into());
                    }
                    if !bool::from(
                        code.as_bytes()
                            .ct_eq(q["code"].as_str().unwrap_or("").as_bytes()),
                    ) {
                        attempts.push_back(now);
                        return Err("邀请码不正确".into());
                    }
                }
                e.members.insert(key.into(), member());
            }
            "exit" | "edit" => {
                let i = current.ok_or("房间已关闭")?;
                if q["id"] != self.rooms[i].id {
                    return Err("房间已切换".into());
                }
                if cmd == "exit" {
                    {
                        let r = self.rooms[i].app.room.lock().unwrap();
                        if r.busy && r.players.iter().any(|s| s.session == key) {
                            return Err("请先结束驾驶".into());
                        }
                    }
                    self.disconnect(key);
                } else {
                    if self.rooms[i].owner != key {
                        return Err("仅房主可以修改房间".into());
                    }
                    let name = title(q)?;
                    let code = if q["locked"] == true {
                        Some(self.rooms[i].code.clone().unwrap_or_else(|| self.code()))
                    } else {
                        None
                    };
                    self.rooms[i].name = name;
                    self.rooms[i].code = code;
                }
            }
            "" => {}
            _ => return Err("请先返回房间列表".into()),
        }
        let Some(i) = self.find(key) else {
            if path != "lan/state" {
                return Err("请先选择房间".into());
            }
            return Ok(
                json!({"rooms":self.rooms.iter().map(|e|e.info("")).collect::<Vec<_>>(),"players":[],"busy":false}),
            );
        };
        let e = &mut self.rooms[i];
        e.members.get_mut(key).unwrap().seen = now;
        if key != e.owner
            && matches!(path, "lan/join" | "lan/desk")
            && e.info(key)["reserved"] == true
        {
            return Err("请等待房主选席".into());
        }
        let empty = json!({});
        let mut v = lobby(&e.app, key, path, if cmd.is_empty() { q } else { &empty })?;
        e.refresh();
        v["channel"] = e.info(key);
        Ok(v)
    }
    pub(crate) fn first(&self) -> Option<Shared> {
        self.rooms.first().map(|e| e.app.clone())
    }
    pub(crate) fn overview(&mut self) -> Vec<V> {
        self.rooms.retain_mut(Entry::refresh);
        self.rooms.iter().map(|e| e.info("")).collect()
    }
}
