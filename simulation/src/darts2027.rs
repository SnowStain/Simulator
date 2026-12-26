//! RMUC 2027 §5.7.3 and table 5-2. Times are game seconds. The target trajectory,
//! guidance, spread and closing speed are Arena approximations, not referee data.
use super::*;

const OPEN: f64 = 7.0;
const FIRE: f64 = 30.0;
const CLOSE: f64 = 7.0;
const WINDOW: f64 = 40.0;
const COOLDOWN: f64 = 15.0;
const FLIGHT: f64 = 2.2;
const DART_MASS_KG: f64 = 0.200;
const RANGE: f64 = 0.28;
const EPS: f64 = 1e-8;

#[derive(Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
enum Target {
    #[default]
    Outpost,
    Fixed,
    RandomFixed,
    RandomMoving,
    TerminalMoving,
}
impl Target {
    fn moving(self) -> bool {
        matches!(self, Self::RandomMoving | Self::TerminalMoving)
    }
}

#[derive(Clone, Serialize)]
struct Flight {
    target: Target,
    fired: f64,
    due: f64,
    aim: f64,
    error: [f64; 2],
}

// One game trajectory for rendering, interception and scoring. The end point
// is the guide lamp in the STEP export, before carriage motion and spread.
struct DartArc {
    start: [f64; 3],
    end: [f64; 3],
    lift: f64,
}

impl DartArc {
    fn point(&self, u: f64, lateral: f64, vertical: f64) -> [f64; 3] {
        let u = u.clamp(0., 1.);
        let v = 1. - u;
        [
            self.start[0] * v + self.end[0] * u,
            self.start[1] * v + (self.end[1] + lateral) * u,
            self.start[2] * v + (self.end[2] + vertical) * u + self.lift * u * v,
        ]
    }

    fn sample(&self, f: &Flight, time: f64, detector: f64) -> [f64; 3] {
        let u = ((time - f.fired) / FLIGHT).clamp(0., 1.);
        // Ease into tracking from the launch aim. Both moving modes follow
        // the actual carriage through their different relocation schedules.
        // Travel correction fractions calibrated on paired single shots.
        // Late relocation leaves less time to correct. Spread stays unchanged.
        let correction = match f.target {
            Target::RandomMoving => 0.891,
            Target::TerminalMoving => 0.7205,
            _ => 0.,
        };
        let blend = correction * u * u * (3. - 2. * u);
        let aim = f.aim + (detector - f.aim) * blend;
        self.point(u, aim + f.error[1], f.error[0])
    }

    fn descent(&self, altitude: f64) -> f64 {
        let b = self.lift + self.end[2] - self.start[2];
        let disc = b * b - 4. * self.lift * (altitude - self.start[2]);
        ((b + disc.max(0.).sqrt()) / (2. * self.lift)).clamp(0., 1.)
    }
}

#[derive(Default)]
pub(crate) struct Darts {
    disabled: bool,
    used: u8,
    fired: u8,
    hits: u8,
    fixed_hits: u8,
    base_hits: u8,
    start: f64,
    target: Target,
    switchable: bool,
    blocked: [f64; 2],
    pub(super) zone_off: [f64; 2],
    blind_until: f64,
    pause_until: f64,
    paused_rune: f64,
    paused_crossings: BTreeMap<String, (f64, f64)>,
    flights: Vec<Flight>,
    from: f64,
    to: f64,
    move_start: f64,
    arrived: f64,
    resume: f64,
}

impl Darts {
    fn credits(&self, now: f64) -> u8 {
        ((now >= 30.) as u8 + (now >= 240.) as u8).saturating_sub(self.used)
    }
    fn ready(&self) -> f64 {
        if self.used == 0 {
            0.
        } else {
            self.start + OPEN + FIRE + CLOSE + COOLDOWN
        }
    }
    fn phase(&self, now: f64) -> (&'static str, f64, f64) {
        let t = now - self.start;
        if self.disabled {
            ("disabled", 0., 0.)
        } else if self.used == 0 {
            ("closed", 0., 0.)
        } else if t < OPEN {
            ("opening", t / OPEN, OPEN - t)
        } else if t < OPEN + FIRE {
            ("open", 1., OPEN + FIRE - t)
        } else if t < OPEN + FIRE + CLOSE {
            (
                "closing",
                (OPEN + FIRE + CLOSE - t) / CLOSE,
                OPEN + FIRE + CLOSE - t,
            )
        } else if self.used == 1 && now < self.ready() {
            ("cooldown", 0., self.ready() - now)
        } else {
            ("closed", 0., 0.)
        }
    }
    fn window(&self, now: f64) -> f64 {
        if self.used == 0 || now < self.start + OPEN {
            0.
        } else {
            (self.start + OPEN + WINDOW - now).max(0.)
        }
    }
    fn detector(&self, now: f64) -> (f64, bool) {
        if self.used == 0
            || now >= self.start + OPEN + WINDOW
            || matches!(self.target, Target::Fixed | Target::Outpost)
        {
            return (0., true);
        }
        if self.target.moving() && (now < self.move_start || now >= self.resume) {
            return (RANGE * ((now - self.start) * 3.).sin(), false);
        }
        let p = ((now - self.move_start) / (self.arrived - self.move_start).max(EPS)).clamp(0., 1.);
        (
            self.from + (self.to - self.from) * p,
            now + EPS >= self.arrived,
        )
    }
    fn reposition(&mut self, now: f64, random: f64) {
        let previous = self.detector(now).0;
        self.move_start = now
            + if self.target == Target::TerminalMoving {
                1.2
            } else {
                0.
            };
        self.from = if self.target == Target::TerminalMoving {
            RANGE * ((self.move_start - self.start) * 3.).sin()
        } else {
            previous
        };
        self.to = RANGE * (2. * random - 1.);
        if (self.to - previous).abs() < 0.001 {
            self.to = if previous > 0. { -RANGE } else { RANGE };
        }
        self.arrived = self.move_start + 0.6;
        if self.resume <= now {
            self.resume = now + 10.;
        }
    }
}

impl Engine {
    fn dart_arc(&self, team: &str, outpost: bool) -> DartArc {
        let id = format!("{team}_dart_station");
        let pad = self.arena.obstacles.iter().find(|w| w.id == id).expect("2027 dart station");
        let enemy = opponent(team);
        let b = if outpost { &self.outposts[enemy] } else { &self.bases[enemy] };
        // DartGuideLight bounding-box centres, local X/Y/Z in Three.js metres,
        // from outpost-rmuc2027.glb and base-crown-rmuc2027.glb respectively.
        let [x, height, side] = if outpost {
            [0.164932, 1.445561, -0.000104]
        } else {
            [0.091798, 1.041916, -0.000004]
        };
        let sign = if enemy == "red" { 1. } else { -1. };
        DartArc {
            start: [pad.x + pad.w/2., pad.y + pad.h/2., pad.bottom + pad.height],
            end: [b.x + sign * x, b.y + sign * side, b.z + height],
            lift: 0.5 * n(&self.sim, "gravity_mps2") * FLIGHT * FLIGHT,
        }
    }
    pub(super) fn direct_fleet(&self, actions: &mut [Action]) {
        let now = self.time();
        for (r, action) in self.robots.iter().zip(actions) {
            if r.drones.is_empty() || !r.alive || r.red_card || r.drones.iter().all(|d|d.assignment.is_none()) { continue; }
            let enemy = opponent(&r.team);
            let incoming = &self.darts[enemy];
            let ceiling = n(&self.sim["drone_flight"], "ceiling_m") - 0.1;
            let diameter = 2. * n(&self.robot_models[&r.design_slot().to_string()]["drone"], "radius_m");
            if !action.rpc.is_object() {action.rpc = json!({});}
            if !action.rpc["drones"].is_object() {action.rpc["drones"] = json!({});}
            let orders = &mut action.rpc["drones"];
            for (k, dr) in r.drones.iter().enumerate() {
                let Some(mode) = dr.assignment.as_deref() else {continue};
                let key = dr.index.to_string();
                if mode == "dock" || dr.state == "disabled" || dr.battery_wh <= 0. {
                    orders[key] = Value::Null;
                    continue;
                }
                if mode == "attack" {
                    orders[key] = json!({"attack":true});
                    continue;
                }
                let dest = if mode == "scout" {
                    // Stagger patrols around an ellipse confined to the opposing half.
                    let angle = std::f64::consts::TAU * (now/30. + k as f64/r.drones.len() as f64);
                    let cx = if enemy=="blue" { 0.75 } else { 0.25 };
                    [(cx + 0.18*angle.cos())*self.arena.width, (0.5 + 0.38*angle.sin())*self.arena.height, 2.0]
                } else {
                    // Cover separate points along the approach. Move across the
                    // line only on detection. A late order can miss a fast dart.
                    // The apex is out of reach. Space the guards down the
                    // descending branch, starting at the flight controller limit.
                    let altitude = ceiling - diameter * k as f64;
                    if let Some(p) = incoming.flights.iter().find_map(|f| {
                        let arc = self.dart_arc(enemy, f.target == Target::Outpost);
                        let t = f.fired + FLIGHT * arc.descent(altitude);
                        (t >= now).then(|| arc.sample(f, t, incoming.detector(now).0))
                    }) {
                        p
                    } else {
                        let arc = self.dart_arc(enemy, incoming.target == Target::Outpost);
                        let mut p = arc.point(arc.descent(altitude), incoming.detector(now).0, 0.);
                        p[1] += if k%2==0 { 0.6 } else { -0.6 };
                        p
                    }
                };
                orders[key] = json!({"goto":dest});
            }
        }
    }
    pub(crate) fn intercept_darts(&mut self) {
        use rapier3d::na::Vector3;
        let now = self.time();
        for team in ["red","blue"] {
            if self.darts[team].flights.is_empty() { continue; }
            // Orders only affect where the fleet flies. An actual collision
            // counts even in transit, during recovery or on the way home.
            let Some(i) = self.robots.iter().position(|r| r.team != team && !r.drones.is_empty()) else { continue };
            let design = &self.robot_models[&self.robots[i].design_slot().to_string()]["drone"];
            let radius = n(design,"radius_m");
            let mass = n(design, "mass_kg");
            for j in (0..self.darts[team].flights.len()).rev() {
                let f = &self.darts[team].flights[j];
                let arc = self.dart_arc(team, f.target == Target::Outpost);
                let d = &self.darts[team];
                let a = Vector3::from(arc.sample(f, now-self.micro_dt, d.detector(now-self.micro_dt).0));
                let b = Vector3::from(arc.sample(f, now, d.detector(now).0));
                // Sweep in the moving drone's frame. Pick the first surface
                // crossed, independent of the hangar's array order.
                let contact = self.robots[i].drones.iter().enumerate().filter_map(|(k,dr)| {
                    if dr.state != "flying" { return None; }
                    let prev = Vector3::from(dr.previous);
                    let offset = a - prev;
                    let motion = (b - a) - (Vector3::new(dr.x,dr.y,dr.z) - prev);
                    let c = offset.norm_squared() - radius * radius;
                    let dot = offset.dot(&motion);
                    let vv = motion.norm_squared();
                    let disc = dot * dot - vv * c;
                    let t = if c <= 0. { 0. } else if dot >= 0. || disc < 0. { return None; }
                        else { c / (-dot + disc.sqrt()) };
                    if t > 1. { return None; }
                    Some((k, t, offset + motion*t, motion / self.micro_dt))
                }).min_by(|a,b| a.1.total_cmp(&b.1));
                let Some((k,t,arm,relative)) = contact else {continue};
                let f = self.darts.get_mut(team).unwrap().flights.remove(j);
                // Exactly one seeded draw per consumed dart. No second
                // integrity roll for a surviving airframe.
                let lost = self.random() < 0.5;
                let cfg = &self.sim["drone_impact"];
                let drone = &mut self.robots[i].drones[k];
                let normal = (-arm).try_normalize(EPS).unwrap_or_else(Vector3::z);
                // Restitution along the contact normal. For tangential slip
                // include the rotational compliance of the guard (disc about Z)
                // and cap friction by the normal impulse.
                let closing = relative.dot(&normal).max(0.);
                let inv_mass = 1. / mass + 1. / DART_MASS_KG;
                let impulse = (1. + n(cfg, "restitution")) * closing / inv_mass;
                let slip = relative - normal * relative.dot(&normal);
                let tangent = slip / slip.norm().max(EPS);
                let friction = (slip.norm() / (inv_mass + 2. / mass)).min(0.65 * impulse);
                let delta = (normal * impulse + tangent * friction) / mass;
                drone.vx += delta.x;
                drone.vy += delta.y;
                drone.vz += delta.z;
                if lost { drone.disable(); } else { drone.recover(now, cfg, normal.into()); }
                if let Some(world) = self.physics.as_mut() {
                    world.drone_impulse(i, k, delta.into(), arm.into());
                }
                let id = drone.id.clone();
                let hit: [f64; 3] = (a + (b-a) * t).into();
                self.event("dart_miss",json!({"team":team,"target":f.target,"reason":"无人机拦截","drone":id,
                    "disabled":lost,"impulse_n_s":delta.norm() * mass,"position":hit,"fired":f.fired,"x":hit[0],"y":hit[1],"z":hit[2]}));
            }
        }
    }

    pub(crate) fn dart_frame(&self) -> Value {
        let now = self.time();
        let mut result = json!({});
        for (team, d) in &self.darts {
            let (phase, gate, left) = d.phase(now);
            let (offset, settled) = d.detector(now);
            let flights: Vec<_> = d.flights.iter().map(|f| {
                let mut entry = json!(f);
                let arc = self.dart_arc(team, f.target == Target::Outpost);
                let position = arc.sample(f, now, offset);
                let before = now - physics::PHYSICS_DT;
                let prior = arc.sample(f, before, d.detector(before).0);
                let direction: [f64; 3] = std::array::from_fn(|i| position[i] - prior[i]);
                entry["position"] = json!(position);
                entry["direction"] = json!(direction);
                entry
            }).collect();
            result[team] = json!({"phase":phase,"gate":gate,"phase_left":left,"credits":d.credits(now),
                "remaining":4-d.fired,"hits":d.hits,"target":d.target,"can_switch":d.switchable && phase=="open",
                "window":d.window(now),"blocked_until":d.blocked[(d.target==Target::Outpost) as usize],
                "offset":offset,"settled":settled,"flights":flights,"blind_until":d.blind_until,
                "pause_until":d.pause_until,"base_disabled_until":d.zone_off[0],"outpost_disabled_until":d.zone_off[1]});
        }
        result
    }
    pub(crate) fn disable_darts(&mut self, team: &str) {
        if let Some(d) = self.darts.get_mut(team) {
            d.disabled = true;
        }
    }
    pub(super) fn dart_order(
        &mut self,
        team: &str,
        kind: &str,
        value: &Value,
    ) -> Result<(f64, f64), String> {
        let now = self.time();
        let d = self.darts.get(team).ok_or("队伍无效")?;
        let phase = d.phase(now).0;
        if d.disabled {
            return Err("飞镖系统已停用".into());
        }
        if d.fired >= 4 {
            return Err("飞镖已用完".into());
        }
        if kind == "dart_fire" {
            if phase != "open" || value != true {
                return Err("闸门未完全开启或发射时间已结束".into());
            }
            let aim = d.detector(now).0;
            let error = [(self.random() - 0.5) * 0.11, (self.random() - 0.5) * 0.11];
            let random = self.random();
            let d = self.darts.get_mut(team).unwrap();
            if d.target.moving() {
                d.reposition(now, random);
            }
            d.fired += 1;
            d.flights.push(Flight {
                target: d.target,
                fired: now,
                due: now + FLIGHT,
                aim,
                error,
            });
            let payload = json!({"team":team,"target":d.target,"remaining":4-d.fired});
            self.event("dart_launch", payload);
        } else {
            let target: Target =
                serde_json::from_value(value.clone()).map_err(|_| "飞镖目标无效")?;
            if kind == "dart_open" {
                if phase != "closed" || d.credits(now) == 0 {
                    return Err("闸门未就绪或没有开启机会".into());
                }
            } else if kind != "dart_switch"
                || phase != "open"
                || !d.switchable
                || target == Target::Outpost
            {
                return Err("仅命中前哨站后可在本次开启期间切换一次基地目标".into());
            }
            let random = self.random();
            let d = self.darts.get_mut(team).unwrap();
            if kind == "dart_open" {
                d.start = now;
                d.used += 1;
            }
            d.target = target;
            d.switchable = false;
            d.resume = 0.;
            d.move_start = now;
            d.arrived = now;
            d.from = 0.;
            d.to = 0.;
            if target == Target::RandomFixed {
                d.reposition(now, random);
            }
            self.event(kind, json!({"team":team,"target":target}));
        }
        Ok((0., 0.))
    }
    pub(crate) fn advance_darts(&mut self) {
        let now = self.time();
        for team in ["red", "blue"] {
            while self.darts[team]
                .flights
                .first()
                .is_some_and(|f| f.due <= now + EPS)
            {
                let f = self.darts.get_mut(team).unwrap().flights.remove(0);
                let d = &self.darts[team];
                let out = f.target == Target::Outpost;
                let enemy = opponent(team);
                let b = if out {
                    &self.outposts[enemy]
                } else {
                    &self.bases[enemy]
                };
                let (offset, settled) = if out { (0., true) } else { d.detector(now) };
                let arc = self.dart_arc(team, out);
                let impact = arc.sample(&f, f.due, offset);
                let miss = if d.window(now) <= 0. || now + EPS < d.blocked[out as usize] {
                    Some("检测窗口关闭")
                } else if b.hp <= 0. || (out && b.owner.as_deref() == Some(team)) {
                    Some("目标已失效")
                } else if !settled {
                    Some("检测模块移动中")
                } else if (impact[2] - arc.end[2]).abs() > 0.05 + EPS
                    || (impact[1] - arc.end[1] - offset).abs() > 0.05 + EPS
                {
                    Some("落点偏离")
                } else {
                    None
                };
                let mut event = json!({"team":team,"target":f.target,"fired":f.fired,
                    "x":impact[0],"y":impact[1],"z":impact[2]});
                if let Some(reason) = miss {
                    event["reason"] = json!(reason);
                    self.event("dart_miss", event);
                } else {
                    let (damage, blind) = self.dart_hit(team, f.target);
                    event["damage"] = json!(damage);
                    event["blind_s"] = json!(blind);
                    self.event("dart_hit", event);
                }
            }
        }
    }
    fn dart_hit(&mut self, team: &str, target: Target) -> (f64, f64) {
        let now = self.time();
        let enemy = opponent(team);
        let (damage, xp, ratio) = match target {
            Target::Outpost => (1000., 0., 0.),
            Target::Fixed => (200., 200., 0.),
            Target::RandomFixed => (300., 600., 0.),
            Target::RandomMoving => (800., 2500., 0.2),
            Target::TerminalMoving => (1250., 2500., 0.5),
        };
        let out = target == Target::Outpost;
        let random = self.random();
        let d = self.darts.get_mut(team).unwrap();
        d.hits += 1;
        d.blocked[out as usize] = now + 2.;
        if out && d.target == Target::Outpost {
            d.switchable = true;
        }
        if !out {
            d.base_hits += 1;
        }
        let open_armor = target.moving() || d.base_hits == 4;
        let blind = if target.moving() {
            // Publish the carriage at contact before it resumes its sweep.
            d.resume = now + DT;
            10.
        } else {
            d.fixed_hits += 1;
            [10., 5., 3., 2.][d.fixed_hits as usize - 1]
        };
        if target == Target::RandomFixed {
            d.reposition(now, random);
        }
        let victim = self.darts.get_mut(enemy).unwrap();
        victim.zone_off[out as usize] = now + 30.;
        victim.blind_until = victim.blind_until.max(now) + blind;
        if target == Target::RandomFixed {
            victim.pause_until = victim.blind_until;
            if self.runes[enemy].status == "active" {
                victim.paused_rune = self.runes[enemy].active_until;
            }
            for r in self.robots.iter().filter(|r| r.team == enemy) {
                victim.paused_crossings.insert(
                    r.id.clone(),
                    (
                        r.crossing_defense_until,
                        r.crossing_buffs
                            .get("tunnel_through")
                            .copied()
                            .unwrap_or_default(),
                    ),
                );
            }
        }
        if target.moving() {
            let rune = self.runes.get_mut(enemy).unwrap();
            if rune.status == "active" {
                rune.active_until = now;
                rune.status = "idle".into();
            }
            for r in self.robots.iter_mut().filter(|r| r.team == enemy) {
                r.crossing_buffs.clear();
                r.crossing_defense_until = 0.;
            }
        }
        let b = if out {
            self.outposts.get_mut(enemy).unwrap()
        } else {
            self.bases.get_mut(enemy).unwrap()
        };
        let taken = b.hp.min(damage);
        b.hp -= taken;
        let destroyed = b.hp <= 0.;
        b.ever_destroyed |= destroyed;
        if open_armor && !out && !b.armor_open {
            b.armor_open = true;
            self.event("base_armor_opened", json!({"team":enemy,"reason":"dart"}));
        }
        self.record_damage_2027(None, team, taken, 0., None);
        if out && destroyed {
            self.event("outpost_destroyed", json!({"team":enemy,"by":team}));
            self.outpost_destroyed(enemy);
        }
        let infantry: Vec<_> = self
            .robots
            .iter()
            .enumerate()
            .filter(|(_, r)| r.team == team && r.alive && r.role == "infantry")
            .map(|(i, _)| i)
            .collect();
        for &i in &infantry {
            self.gain_xp_2027(i, xp / infantry.len() as f64);
        }
        if ratio > 0. {
            for i in 0..self.robots.len() {
                let r = &mut self.robots[i];
                if r.team != enemy || !r.alive || r.role == "aerial" {
                    continue;
                }
                let loss = (r.max_hp * ratio).min(r.hp);
                r.hp -= loss;
                r.last_damage_time = now;
                let dead = r.hp <= 0.;
                self.record_damage_2027(None, team, loss, 0., None);
                if dead {
                    self.ground_death_2027(i);
                    if self.robots[i].role == "heavy" {
                        self.heavy_down(i);
                    }
                    self.teams.get_mut(team).unwrap().kills += 1;
                    self.event("destroy",json!({"robot":self.robots[i].id,"team":team,"killer":"dart","x":self.robots[i].x,"y":self.robots[i].y,"z":self.robots[i].z}));
                }
            }
        }
        (taken, blind)
    }
    pub(super) fn dart_zone_enabled(&self, z: &Zone) -> bool {
        if !matches!(z.kind.as_str(), "base" | "outpost") {
            return true;
        }
        z.owner
            .as_ref()
            .and_then(|o| self.darts.get(o))
            .is_none_or(|d| d.zone_off[(z.kind == "outpost") as usize] <= self.time())
    }
    pub(super) fn rune_enabled(&self, team: &str) -> bool {
        let r = &self.runes[team];
        let d = &self.darts[team];
        r.status == "active" && (self.time() >= d.pause_until || r.active_until != d.paused_rune)
    }
    pub(super) fn crossing_enabled(&self, r: &Robot, tunnel: bool) -> bool {
        let d = &self.darts[&r.team];
        if self.time() >= d.pause_until {
            return true;
        }
        d.paused_crossings.get(&r.id).is_none_or(|&(def, cool)| {
            if tunnel {
                r.crossing_buffs.get("tunnel_through") != Some(&cool)
            } else {
                r.crossing_defense_until != def
            }
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn game() -> Engine {
        Engine::new(42, 420., "rmuc2027").unwrap()
    }
    fn at(m: &mut Engine, secs: f64) {
        m.tick = (secs / DT).round() as u64;
    }
    fn open(m: &mut Engine, target: &str) {
        at(m, 30.);
        m.dart_order("red", "dart_open", &json!(target)).unwrap();
    }
    fn launch(m: &mut Engine, t: f64) {
        at(m, t);
        m.dart_order("red", "dart_fire", &json!(true)).unwrap();
        let d = m.darts.get_mut("red").unwrap();
        d.flights.last_mut().unwrap().error = [0., 0.];
    }
    #[test]
    fn dart_single_shot_accuracy_by_target() {
        let mut m = game();
        for (name, expected) in [
            ("fixed", 815), ("random_fixed", 815),
            ("random_moving", 650), ("terminal_moving", 400),
        ] {
            let mut hits = 0;
            for i in 0..1000 {
                m.events.clear();
                m.referee_recent_events.clear();
                m.rng = i;
                m.darts.insert("red".into(), Darts::default());
                m.darts.insert("blue".into(), Darts::default());
                m.bases.get_mut("blue").unwrap().hp = 5000.;
                open(&mut m, name);
                let t = 37. + (i % 600) as f64 * DT;
                at(&mut m, t);
                m.dart_order("red", "dart_fire", &json!(true)).unwrap();
                at(&mut m, t + FLIGHT);
                m.advance_darts();
                hits += m.darts["red"].hits as u32;
            }
            assert_eq!(hits, expected, "{name}");
            println!("{name} {hits}/1000");
        }
    }
    #[test]
    fn dart_arc_climbs_turns_and_finishes_at_the_guide_light() {
        for name in ["outpost", "fixed", "random_moving", "terminal_moving"] {
            let mut m = game();
            open(&mut m, name);
            launch(&mut m, 37.);
            let out = name == "outpost";
            let arc = m.dart_arc("red", out);
            let d = &m.darts["red"];
            let f = &d.flights[0];
            let point = |t| arc.sample(f, t, d.detector(t).0);
            assert_eq!(point(f.fired), arc.start);
            let mid = point(f.fired + FLIGHT/2.);
            assert!(mid[2] > 6. && mid[2] > point(f.due)[2]);
            if f.target.moving() {
                let t = f.fired + 1.9;
                let u = (t - f.fired) / FLIGHT;
                let original = arc.point(u, f.aim, 0.)[1];
                let locked = arc.point(u, d.detector(t).0, 0.)[1];
                assert!((point(t)[1]-locked).abs() < (original-locked).abs());
            }
            let contact = point(f.due);
            let b = if out { &m.outposts["blue"] } else { &m.bases["blue"] };
            assert!((contact[2] - b.z - if out { 1.445561 } else { 1.041916 }).abs() < EPS);
            let offset = d.detector(f.due).0;
            let miss = (contact[1] - arc.end[1] - offset).abs();
            if f.target.moving() {
                assert!(miss > 0. && miss < (f.aim-offset).abs());
            } else {
                assert!(miss < EPS);
            }
            for t in [37.05, 39.15] {
                at(&mut m, t);
                let frame = m.dart_frame();
                let dz = frame["red"]["flights"][0]["direction"][2].as_f64().unwrap();
                assert_eq!(dz > 0., t < 38.);
            }
            at(&mut m, 37. + FLIGHT);
            m.advance_darts();
            let kind = if miss <= 0.05 + EPS { "dart_hit" } else { "dart_miss" };
            let hit = m.events.iter().find(|e| e["type"] == kind).unwrap();
            assert!((m.darts["red"].detector(m.time()).0 - offset).abs() < EPS);
            for (key, value) in ["x","y","z"].into_iter().zip(contact) {
                assert!((hit[key].as_f64().unwrap() - value).abs() < EPS);
            }
        }
    }
    #[test]
    fn dart_mass_contact_draw_and_disabled_body() {
        use rapier3d::na::Vector3;
        let mut outcomes = [false; 2];
        for seed in 0..32 {
            let mut m = Engine::new(seed, 420., "rmuc2027").unwrap();
            open(&mut m, "fixed");
            launch(&mut m, 37.);
            at(&mut m, 39.1);
            m.micro_dt = physics::PHYSICS_DT;
            let i = m.robots.iter().position(|r| r.id == "blue-6").unwrap();
            let arc = m.dart_arc("red",false);
            let f = &m.darts["red"].flights[0];
            let b = Vector3::from(arc.sample(f, m.time(), 0.));
            let a = Vector3::from(arc.sample(f, m.time()-m.micro_dt, 0.));
            let velocity = (b-a)/m.micro_dt;
            let radius = n(&m.robot_models["2761"]["drone"],"radius_m");
            let mass = n(&m.robot_models["2761"]["drone"],"mass_kg");
            let dir = velocity.normalize();
            let offset = dir.cross(&Vector3::z()).normalize() * (0.3 * radius);
            let center = (a+b)*0.5 + dir * (radius*radius-offset.norm_squared()).sqrt() + offset;
            let d = &mut m.robots[i].drones[0];
            d.state = "flying".into();
            [d.x,d.y,d.z] = center.into();
            d.previous = center.into();
            d.land_at = 39.1 + n(&m.sim["drone_flight"], "sortie_s");
            d.power_w = 10.;
            m.physics.as_mut().unwrap().place_drone(i,0,center.into(),[0.;3]);
            let start = m.rng;
            let lost = m.random() < 0.5;
            let after = m.rng;
            m.rng = start;
            m.intercept_darts();
            m.intercept_darts();
            assert_eq!(m.rng, after);
            assert!(m.darts["red"].flights.is_empty());
            let event = m.events.iter().find(|e|e["type"]=="dart_miss").unwrap();
            assert_eq!(event["disabled"],lost);
            let hit = Vector3::new(n(event,"x"),n(event,"y"),n(event,"z"));
            assert!(((center-hit).norm()-radius).abs() < 1e-7);
            let normal = (center-hit).normalize();
            let expected = (1.+n(&m.sim["drone_impact"],"restitution")) * velocity.dot(&normal)
                * 0.200 / (mass+0.200);
            let d = &m.robots[i].drones[0];
            assert!((Vector3::new(d.vx,d.vy,d.vz).dot(&normal)-expected).abs()<1e-7);
            assert_eq!(d.state=="disabled",lost);
            outcomes[lost as usize] = true;
            if lost {
                assert_eq!((d.power_w,d.integrity,d.land_at),(0.,0.,0.));
                let commands = json!({"blue":{"6":{"drones":{"1":{"launch":true}}}}});
                m.advance(&commands);
                let d = &m.robots[i].drones[0];
                assert!(d.z<center.z && d.vz<0.);
                assert!(Vector3::from(d.angular_velocity).norm()>0.1, "{}", json!(d));
                for _ in 0..100 { m.advance(&commands); }
                let d = &m.robots[i].drones[0];
                assert_eq!(d.state,"disabled");
                assert!(d.grounded && d.z<center.z-0.5, "z={} grounded={}",d.z,d.grounded);
                assert!(d.vx.hypot(d.vy).hypot(d.vz)<0.1);
            } else {
                assert_eq!(d.recover_until, m.time()+n(&m.sim["drone_impact"],"recovery_s"));
                for _ in 0..90 { m.advance(&json!({})); }
                let d = &m.robots[i].drones[0];
                assert!(d.power_w>0. && d.state=="flying" && !d.grounded);
                assert!(d.quaternion[0].hypot(d.quaternion[1])<0.05, "{}",json!(d));
            }
            if outcomes==[true,true] { break; }
        }
        assert_eq!(outcomes,[true,true]);
    }
    #[test]
    fn dart_patrol_and_physical_interception() {
        let mut m = game();
        let i = m.robots.iter().position(|r| r.id == "blue-6").unwrap();
        let order = |id: &str, mode: &str| json!({"commander":[{"team":"blue","slot":6,"request_id":id,"action":{"drone_mode":mode}}]});
        m.step(&order("patrol","scout"));
        assert!(m.robots[i].drones.iter().all(|d|d.state=="docked"));
        for _ in 0..220 {m.step(&json!({}));}
        assert!(m.robots[i].drones.iter().any(|d|d.state=="flying" && d.x<m.arena.width/2.));
        // Start a fresh flight for the 37 s dart. The patrol above would
        // already be on its mandatory return by launch time.
        let mut m = game();
        at(&mut m, 20.);
        m.step(&order("cover","intercept"));
        for _ in 0..199 {m.advance(&json!({}));}
        open(&mut m,"fixed");
        for _ in 0..140 {m.step(&json!({}));}
        launch(&mut m,37.);
        let mut intercepted = false;
        for _ in 0..48 {
            m.step(&json!({}));
            intercepted |= m.events.iter().any(|e|e["type"]=="dart_miss" && e["drone"].is_string());
        }
        assert!(intercepted);
        assert_eq!(m.darts["red"].hits,0);
        m.step(&order("restore","attack"));
        assert_eq!(m.robots[i].drone_mode,"attack");
    }
    #[test]
    fn dart_gate_timing_cooldown_and_accumulated_chances() {
        let mut m = game();
        at(&mut m, 29.95);
        assert!(m.dart_order("red", "dart_open", &json!("fixed")).is_err());
        open(&mut m, "fixed");
        at(&mut m, 36.95);
        assert!(m.dart_order("red", "dart_fire", &json!(true)).is_err());
        launch(&mut m, 66.95);
        at(&mut m, 67.);
        assert!(m.dart_order("red", "dart_fire", &json!(true)).is_err());
        let hp = m.bases["blue"].hp;
        at(&mut m, 69.15);
        m.advance_darts();
        assert_eq!(m.bases["blue"].hp, hp - 200.);
        assert_eq!(m.dart_frame()["red"]["phase"], "closing");
        at(&mut m, 240.);
        assert_eq!(m.dart_frame()["blue"]["credits"], 2);
        m.dart_order("blue", "dart_open", &json!("outpost"))
            .unwrap();
        at(&mut m, 298.95);
        assert!(m.dart_order("blue", "dart_open", &json!("fixed")).is_err());
        at(&mut m, 299.);
        m.dart_order("blue", "dart_open", &json!("fixed")).unwrap();
        assert_eq!(m.dart_frame()["blue"]["credits"], 0);
    }
    #[test]
    fn dart_outpost_switch_per_target_lock_and_ammo() {
        let mut m = game();
        open(&mut m, "outpost");
        let hp = m.outposts["blue"].hp;
        assert!(m.dart_order("red", "dart_switch", &json!("fixed")).is_err());
        launch(&mut m, 37.);
        launch(&mut m, 37.05);
        at(&mut m, 39.2);
        m.advance_darts();
        m.dart_order("red", "dart_switch", &json!("fixed")).unwrap();
        assert!(m
            .dart_order("red", "dart_switch", &json!("random_fixed"))
            .is_err());
        at(&mut m, 39.25);
        m.advance_darts();
        assert_eq!(m.outposts["blue"].hp, hp - 1000.);
        assert_eq!(m.darts["red"].hits, 1);
        assert!(!m.dart_zone_enabled(
            m.arena
                .zones
                .iter()
                .find(|z| z.kind == "outpost" && z.owner.as_deref() == Some("blue"))
                .unwrap()
        ));
        launch(&mut m, 40.);
        launch(&mut m, 43.);
        assert!(m.dart_order("red", "dart_fire", &json!(true)).is_err());
    }
    #[test]
    fn dart_moving_targets_lock_only_after_relocation() {
        for (name, delay) in [("random_moving", 0.), ("terminal_moving", 1.2)] {
            let mut m = game();
            open(&mut m, name);
            launch(&mut m, 37.);
            let d = &m.darts["red"];
            assert!(!d.detector(37. + delay + 0.55).1);
            assert!(d.detector(37. + delay + 0.6).1);
            assert!(!d.detector(47.).1);
            at(&mut m, 77.);
            assert_eq!(m.dart_frame()["red"]["window"], 0.);
            assert_eq!(m.darts["red"].detector(77.), (0., true));
        }
    }
    #[test]
    fn dart_rewards_direct_damage_and_expiration() {
        let mut m = game();
        open(&mut m, "random_fixed");
        at(&mut m, 38.);
        let hp = m.bases["blue"].hp;
        let i = m
            .robots
            .iter()
            .position(|r| r.team == "blue" && r.role == "infantry")
            .unwrap();
        m.robots[i].crossing_defense_until = 60.;
        let rune = m.runes.get_mut("blue").unwrap();
        rune.status = "active".into();
        rune.active_until = 70.;
        m.dart_hit("red", Target::RandomFixed);
        assert_eq!(m.bases["blue"].hp, hp - 300.);
        assert!(!m.rune_enabled("blue") && !m.crossing_enabled(&m.robots[i], false));
        at(&mut m, 48.);
        assert!(m.rune_enabled("blue") && m.crossing_enabled(&m.robots[i], false));
        let before = m.robots[i].hp;
        m.dart_hit("red", Target::RandomMoving);
        assert!((m.robots[i].hp - (before - m.robots[i].max_hp * 0.2)).abs() < EPS);
        assert!(m.bases["blue"].armor_open);
        assert!(!m.rune_enabled("blue"));
        m.robots[i].hp = 1.;
        m.dart_hit("red", Target::TerminalMoving);
        assert!(!m.robots[i].alive && m.robots[i].respawn_required > 0.);
        assert_eq!(m.darts["blue"].blind_until, 68.);
        assert_eq!(m.bases["blue"].hp, hp - 2350.);
    }
    #[test]
    fn dart_commander_is_idempotent_and_referee_preempts_fire() {
        let mut m = game();
        at(&mut m, 30.);
        let order = json!({"commander":[{"team":"red","slot":8,"request_id":"a","action":{"dart_open":"fixed"}}]});
        m.advance(&order);
        m.advance(&order);
        assert_eq!(m.darts["red"].used, 1);
        at(&mut m, 37.);
        m.advance(&json!({"referee":[{"kind":"dart_offline","team":"red"}],"commander":[{"team":"red","slot":8,"request_id":"b","action":{"dart_fire":true}}]}));
        assert_eq!(m.dart_frame()["red"]["phase"], "disabled");
        assert_eq!(m.darts["red"].fired, 0);
        assert!(m.events.iter().any(|e| e["type"] == "commander_refused"));
    }
}
