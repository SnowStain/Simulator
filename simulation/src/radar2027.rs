//! RMUC 2027 §§5.1.5, 5.2, 5.7.4. Only the game referee is simulated.
//! The example's 5 Hz sensor uses the optical centre on the existing deck.
//! Each station has its own seeded game token stream, independent of shooting.
use super::*;

#[derive(Default)]
struct Track {
    // Tenths avoid accumulating rounding errors at progress thresholds.
    p: i32,
    x: i32,
    missing: u32,
    report: Option<[f64; 2]>,
    measurement: Option<[f64; 2]>,
}
impl Track {
    fn sample(&mut self, error: f64) {
        self.x = if error < 0.8 {
            self.x.max(0) + 10
        } else if error < 1.6 {
            self.x.max(0) + 5
        } else {
            self.x.min(0) - 8
        };
        self.p = (self.p + self.x).clamp(0, 1500);
        self.missing = 0;
    }
    fn tick(&mut self, report: Option<[f64; 2]>, robot: &Robot, own: bool, offline: bool) {
        if let Some([x, y]) = report {
            self.report = report;
            self.sample(if offline {
                if own {
                    1.6
                } else {
                    0.0
                }
            } else {
                dist(x, y, robot.x, robot.y)
            });
        } else {
            self.missing += 1;
            if self.missing == 10 {
                self.sample(1.6);
                self.report = None;
            }
        }
    }
    fn vulnerability(&self) -> f64 {
        match self.p {
            1200.. => 0.20,
            1000.. => 0.15,
            _ => 0.0,
        }
    }
}

#[derive(Default)]
pub(crate) struct Radar {
    tracks: BTreeMap<String, Track>,
    pub(crate) offline: bool,
    pub(crate) sent_off: bool,
    pub(crate) spent: f64,
    exposed_ticks: u32,
    used: u32,
    until: f64,
    level: u32,
    token: String,
    stream: u64,
    automatic: bool,
}

pub(crate) fn stations(seed: i64) -> BTreeMap<String, Radar> {
    ["red", "blue"]
        .into_iter()
        .enumerate()
        .map(|(i, team)| {
            let mut station = Radar {
                level: 1,
                automatic: true,
                stream: (seed as u64).wrapping_mul(2).wrapping_add(i as u64),
                ..Default::default()
            };
            station.reset_token();
            (team.into(), station)
        })
        .collect()
}

impl Radar {
    pub(crate) fn online(&self) -> bool {
        !self.offline && !self.sent_off
    }
    fn reset_token(&mut self) {
        const SYMBOLS: &[u8] = b"0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";
        self.token = (0..6)
            .map(|_| {
                self.stream = self
                    .stream
                    .wrapping_mul(6364136223846793005)
                    .wrapping_add(1);
                SYMBOLS[((self.stream >> 32) as usize) % SYMBOLS.len()] as char
            })
            .collect();
    }
    fn credits(&self) -> u32 {
        (self.exposed_ticks / 1200).min(2) - self.used
    }
}

impl Engine {
    pub(crate) fn reset_radar_streak(&mut self, i: usize) {
        for s in self.radar.values_mut() {
            if let Some(t) = s.tracks.get_mut(&self.robots[i].id) {
                t.x = 0;
                t.missing = 0;
                t.measurement = None;
            }
        }
    }
    pub(crate) fn radar_vulnerability(&self, r: &Robot) -> f64 {
        let s = &self.radar[opponent(&r.team)];
        if !r.alive || r.role == "aerial" || s.level < self.radar[&r.team].level {
            return 0.0;
        }
        s.tracks.get(&r.id).map_or(0.0, Track::vulnerability)
            * if self.time() < s.until { 2.0 } else { 1.0 }
    }

    pub(crate) fn radar_order(
        &mut self,
        team: &str,
        kind: &str,
        value: &Value,
    ) -> Result<(f64, f64), String> {
        let now = self.time();
        let s = self.radar.get_mut(team).ok_or("雷达队伍无效")?;
        if !s.online() {
            return Err("雷达通信已断开".into());
        }
        match kind {
            "radar_auto" => s.automatic = value.as_bool().ok_or("自动模式无效")?,
            "radar_double" if value == true => {
                if now < s.until || s.credits() == 0 {
                    return Err("双倍易伤尚不可用".into());
                }
                s.used += 1;
                s.until = now + 30.0;
                self.event("radar_double", json!({"team":team,"until":now+30.0}));
            }
            "radar_wave" => {
                if s.level >= 3 || value.as_str() != Some(&s.token) {
                    return Err("干扰波已满级或本轮信息已更新".into());
                }
                s.level += 1;
                let level = s.level;
                s.reset_token();
                self.event("radar_wave", json!({"team":team,"level":level}));
            }
            _ => return Err("雷达指令无效".into()),
        }
        Ok((0.0, 0.0))
    }

    pub(crate) fn advance_radar(&mut self) {
        let now = self.time();
        let ground = self.arena.height / 2.0 * self.arena.floor_slope_deg.to_radians().tan();
        for team in ["red", "blue"] {
            let enemy = opponent(team);
            let blocked = self.radar[team].level < self.radar[enemy].level;
            let origin = [
                if team == "red" {
                    -1.035
                } else {
                    self.arena.width + 1.035
                },
                self.arena.height / 2.0,
                ground + 2.4 + 1.46,
            ];
            let s = self.radar.get_mut(team).unwrap();
            let scan = s.online() && (self.tick + 1) % 4 == 0;
            let mut exposed = false;
            for (i, r) in self.robots.iter().enumerate() {
                if r.role == "aerial" || !r.alive {
                    continue;
                }
                let own = r.team == team;
                let t = s.tracks.entry(r.id.clone()).or_default();
                // Count the elapsed interval at its starting state, once for the whole team.
                exposed |= !own && !blocked && t.p >= 1000;
                let visible = scan
                    && Self::sight_points(r).into_iter().any(|point| {
                        self.physics
                            .as_ref()
                            .unwrap()
                            .visible_point(i, origin, point)
                    });
                // A moving target can outrun the last completed 5 Hz measurement.
                // Bootstrap on acquisition and flush stale coordinates on loss.
                let report = if visible {
                    let point = [r.x, r.y];
                    Some(t.measurement.replace(point).unwrap_or(point))
                } else {
                    if scan || s.offline || s.sent_off {
                        t.measurement = None;
                    }
                    None
                };
                t.tick(report, r, own, self.locator_offline.contains(&r.id));
            }
            if exposed {
                s.exposed_ticks += 1;
            }
            if !s.online() {
                continue;
            }
            let double = !blocked
                && s.credits() > 0
                && now >= s.until
                && self.robots.iter().any(|r| {
                    r.alive && r.team == enemy && s.tracks.get(&r.id).is_some_and(|t| t.p >= 1000)
                });
            if double && s.automatic {
                let _ = self.radar_order(team, "radar_double", &json!(true));
            }
        }
        // Settle both exposure clocks before either new wave can affect the opponent.
        // In solo mode the radar submits its simulated report after a successful change.
        for team in ["red", "blue"] {
            if self.radar[team].online() && self.auto_armor(team) && self.radar[team].level < 3 {
                let report = json!(self.radar[team].token);
                let _ = self.radar_order(team, "radar_wave", &report);
            }
        }
    }

    pub(crate) fn radar_frame(&self, team: &str) -> Value {
        let s = &self.radar[team];
        let enemy = opponent(team);
        let other = &self.radar[enemy];
        let mut tracks = serde_json::Map::new();
        let mut wave = serde_json::Map::new();
        for r in &self.robots {
            let own = r.team == team;
            if !own && s.online() {
                wave.insert(r.id.clone(),json!({"x":r.x,"y":r.y,"hp":r.hp,"ammo":r.ammo,
                    "attack":r.attack_multiplier,"defense":r.defense_buff,"vulnerability":r.vulnerability,
                    "cooling":r.cooling_multiplier,"invulnerable":r.invulnerable}));
            }
            let Some(t) = s.tracks.get(&r.id) else {
                continue;
            };
            let marked = t.p >= if own { 500 } else { 1000 };
            let point = if marked { Some([r.x, r.y]) } else { t.report };
            tracks.insert(
                r.id.clone(),
                json!({"p":t.p as f64/10.0,"point":point,"marked":marked,
                "vulnerability":if own {0.0}else{self.radar_vulnerability(r)}}),
            );
        }
        let economy = &self.teams[enemy];
        let zones: Vec<_> = self
            .zones
            .iter()
            .filter(|(_, z)| {
                z.occupants
                    .iter()
                    .any(|id| self.robots.iter().any(|r| r.team == enemy && r.id == *id))
            })
            .map(|(id, _)| id)
            .collect();
        json!({"online":s.online(),"sent_off":s.sent_off,"automatic":s.automatic,
            "level":s.level,"blocked":s.level<other.level,"token":s.online().then_some(&s.token),
            "tracks":tracks,"double":s.credits(),"used":s.used,"until":s.until,
            "seconds":s.exposed_ticks.min(2400) as f64*DT,
            "wave":s.online().then(||json!({"robots":wave,"coins":economy.resources,
                "total":economy.resources+other.spent,"zones":zones,"hit":self.armor.as_ref().and_then(|a|a.incoming(enemy))}))})
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn game() -> Engine {
        Engine::new(42, 420.0, "rmuc2027").unwrap()
    }

    #[test]
    fn manual_table_529_and_interruption_example() {
        let m = game();
        let mut t = Track::default();
        for i in 1..=15 {
            t.sample(0.0);
            assert_eq!(t.p, 5 * i * (i + 1));
        }
        for p in [1192, 1176, 1152, 1120, 1080] {
            t.sample(1.6);
            assert_eq!(t.p, p);
        }
        for p in [1032, 976] {
            for _ in 0..10 {
                t.tick(None, &m.robots[0], false, false);
            }
            assert_eq!(t.p, p);
        }
        t.sample(0.79);
        assert_eq!(t.p, 986);
        t.sample(0.0);
        assert_eq!(t.p, 1006);
        assert_eq!(t.vulnerability(), 0.15);
        t.sample(0.8);
        assert_eq!(t.p, 1031);
        t.sample(1.59);
        assert_eq!(t.p, 1061);
        let r = &m.robots[0];
        t.tick(Some([r.x, r.y]), r, true, true);
        assert_eq!(t.p, 1053);
        t.tick(Some([0.0, 0.0]), r, false, true);
        assert_eq!(t.p, 1063);
    }

    #[test]
    fn thresholds_respawn_and_jamming() {
        let mut m = game();
        let i = m.robots.iter().position(|r| r.id == "blue-3").unwrap();
        for (id, p) in [("red-3", 500), ("blue-3", 1000)] {
            m.radar.get_mut("red").unwrap().tracks.insert(
                id.into(),
                Track {
                    p,
                    x: 45,
                    ..Default::default()
                },
            );
            assert_eq!(m.radar_frame("red")["tracks"][id]["marked"], true);
        }
        m.respawn_2027(i, false);
        assert_eq!(m.radar["red"].tracks["blue-3"].p, 1000);
        assert_eq!(m.radar["red"].tracks["blue-3"].x, 0);
        assert_eq!(m.radar_vulnerability(&m.robots[i]), 0.15);
        for team in ["blue", "red", "blue", "red"] {
            let token = json!(m.radar[team].token);
            m.radar_order(team, "radar_wave", &token).unwrap();
            assert!(m.radar_order(team, "radar_wave", &token).is_err());
            assert_eq!(
                m.radar_vulnerability(&m.robots[i]),
                if team == "blue" { 0.0 } else { 0.15 }
            );
        }
        assert!(m
            .radar_order("red", "radar_wave", &json!(m.radar["red"].token))
            .is_err());
    }

    #[test]
    fn multiple_targets_one_clock_two_bursts() {
        let mut m = game();
        let s = m.radar.get_mut("red").unwrap();
        s.automatic = false;
        s.exposed_ticks = 1199;
        for id in ["blue-3", "blue-4"] {
            s.tracks.insert(
                id.into(),
                Track {
                    p: 1500,
                    ..Default::default()
                },
            );
        }
        m.advance_radar();
        assert_eq!(m.radar["red"].exposed_ticks, 1200);
        m.radar_order("red", "radar_double", &json!(true)).unwrap();
        let r = m.robots.iter().find(|r| r.id == "blue-3").unwrap();
        assert_eq!(m.radar_vulnerability(r), 0.4);
        m.tick = 600;
        assert_eq!(m.radar_vulnerability(r), 0.2);
        m.radar.get_mut("red").unwrap().exposed_ticks = 2400;
        m.radar_order("red", "radar_double", &json!(true)).unwrap();
        m.tick = 3600;
        m.radar.get_mut("red").unwrap().exposed_ticks = 3600;
        assert!(m.radar_order("red", "radar_double", &json!(true)).is_err());
    }
}
