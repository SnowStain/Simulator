//! A fixed, surveyed base can be shelled from a preset firing line. This
//! controller has no access to live enemy poses, aim locks or shot outcomes.
use super::*;
use serde_json::{json, Value};

// Team-relative. Stay on the floor, clear of the outpost plinth and tunnel roof.
const GUN: [P; 2] = [[9.52, 10.48], [8.65, 11.07]];
const GUARD: [[P; 3]; 3] = [
    [[5.25, 10.15], [6.25, 9.10], [4.95, 11.4]],
    [[10.80, 9.35], [8.55, 11.77], [8.4, 9.12]],
    [[10.12, 10.35], [8.03, 11.62], [8.65, 10.14]],
];
// Inside the opposing outpost RFID polygon, off the rotating column.
const CUT: &[P] = &[[16.92, 4.18]];
// A new firing position needs a fresh zero. Use only our own recorded
// muzzle angles to refine the sight, never a future impact or hidden target.
struct Sight {
    error: P,
    reference: P,
    last: f64,
    shots: u8,
}
impl Sight {
    fn new(e: &Engine, r: &Robot) -> Self {
        // Reproducible initial mounting/lay error, independent of the
        // projectile RNG. Do not consume a spread draw while waiting.
        let phase = e.seed as f64 * 2.4 + e.tick as f64 + r.x + r.y;
        let magnitude = (0.42 + 0.18 * (phase * 1.7).sin()).to_radians();
        Self {
            error: [phase.cos() * magnitude, phase.sin() * magnitude],
            reference: [0.; 2],
            last: r.last_shot_time,
            shots: 0,
        }
    }

    fn correct(&mut self, e: &Engine, r: &Robot, solution: P) -> P {
        if self.shots < 4 && r.last_shot_time > self.last {
            self.last = r.last_shot_time;
            self.shots += 1;
            let reading = e
                .events
                .iter()
                .find(|v| v["type"] == "shot" && v["robot"] == r.id);
            for (i, key) in ["angle", "pitch"].into_iter().enumerate() {
                let delta = reading
                    .and_then(|s| s[key].as_f64())
                    .map(|v| v - self.reference[i])
                    .unwrap_or(self.error[i]);
                let residual = delta.sin().atan2(delta.cos());
                let limit = (0.15 * f64::from(4 - self.shots)).to_radians();
                self.error[i] = (self.error[i] - 0.45 * residual).clamp(-limit, limit);
            }
        }
        self.reference = solution;
        [solution[0] + self.error[0], solution[1] + self.error[1]]
    }
}

pub(super) struct Battery {
    pub(super) heavy: P,
    pub(super) ready: bool,
    station: usize,
    started: f64,
    arrived: Option<f64>,
    breaker: Option<u32>,
    guards: Vec<u32>,
    stage: usize,
    shielded: bool,
    sight: Option<Sight>,
}

impl Side {
    pub(super) fn coordinate_support(
        &mut self,
        e: &Engine,
        team: &str,
        other: &str,
        bots: &[&Robot],
        mode: &str,
        local: impl Fn(P) -> P,
        reserved: &impl Fn(&Robot) -> bool,
    ) {
        let now = e.time();
        let old = self.battery.take();
        let Some(h) = bots.iter().copied().find(|r| {
            r.role == "heavy"
                && !r.red_card
                && matches!(r.design_slot(), 2711 | 2712)
                && matches!(r.launcher.as_str(), "installing" | "fitted" | "installed")
                && !r.launcher_fault
                && !r.heat_permanent_lock
                && !r.overspeed_permanent_lock
        }) else {
            return;
        };
        // If the firing position is still unusable after a full setup
        // window, release the escort and its budget for a ground attack.
        // No hidden enemy coordinates or projectile outcomes are queried.
        if mode=="auto" && (!self.must_finish || now < self.artillery_retry) { return; }
        if let Some(b)=old.as_ref() {
            let timeout=e.rules["rune"]["activation_timeout_s"].as_f64().unwrap();
            let blocked = now-b.started >= timeout+18.
                && now-h.last_shot_time >= timeout+12.
                && (!b.ready || e.structure_defense(other,false)>=1.)
                && e.runes[team].status!="activating";
            if blocked && h.alive && h.ammo>0 && !e.uc_blind(h) {
                self.artillery_retry=now+24.;
                self.commit_until=now+12.;
                return;
            }
        }
        let ours = e.bases[team].hp;
        let theirs = e.bases[other].hp;
        let price = &e.rules["economy"]["ammo"]["42mm"];
        let reload =
            e.teams[team].purchased_42 < price["team_purchase_cap"].as_u64().unwrap() as u32;
        let deficit = theirs - ours;
        let losing = deficit >= 600.
            || deficit >= 0.
                && (e.outposts[team].hp + 400. < e.outposts[other].hp
                    || e.teams[other].kills >= e.teams[team].kills + 3
                    || deficit > 0. && e.duration - now <= 65.);
        // HP deficit affects initial setup only. A base HP lead cannot
        // erase a control deficit or justify restarting the same mission.
        if mode != "auto"
            || !e.player_field
            || theirs <= 0.
            || now < e.rules["rune"]["small_until_s"].as_f64().unwrap()
            || old.is_none() && ((!losing && now+65.<e.duration) || self.captain.is_none() || !h.alive)
            || h.ammo == 0 && h.pending_ammo.is_empty() && !reload
        {
            return;
        }
        let heavy = pos(h);
        let mut b = old.unwrap_or_else(|| {
            let cost = |p: P| {
                distance(heavy, local(p)) * 0.2
                    + self
                        .tracks
                        .values()
                        .filter(|m| now - m.seen < 2.)
                        .map(|m| (5. - distance(m.predict(now), local(p))).max(0.) * (1. + m.hp))
                        .sum::<f64>()
            };
            Battery {
                heavy,
                ready: false,
                station: usize::from(cost(GUN[1]) < cost(GUN[0])),
                started: now,
                arrived: None,
                breaker: None,
                guards: vec![],
                stage: 0,
                shielded: false,
                sight: None,
            }
        });
        b.heavy = heavy;
        let gap = distance(heavy, local(GUN[b.station]));
        b.ready = h.alive
            && !h.weak
            && !h.tipped
            && !e.uc_blind(h)
            && h.launcher == "installed"
            && gap < 0.29
            && h.ammo > 0;
        if b.ready {
            b.arrived.get_or_insert(now);
        } else if gap > 1.5 || !h.alive {
            b.arrived = None;
            b.sight = None;
        }
        b.stage = if local(heavy)[0] < 6. && b.stage == 0 || !h.alive {
            0
        } else {
            1 + b.station
        };
        b.shielded = e.structure_defense(other, false) >= 1.;
        let available = |r: &&Robot| {
            r.alive
                && r.role != "heavy"
                && !r.weak
                && !r.tipped
                && !r.red_card
                && !r.main_offline()
                && !e.uc_blind(r)
                && !reserved(r)
        };
        let mut escorts: Vec<_> = bots.iter().copied().filter(available).collect();
        // Keep one escort even if the other car is already working the rune.
        // Once committed, hold the RFID card instead of reversing on first contact.
        b.breaker = if escorts.len() >= 2 && (b.shielded || b.breaker.is_some()) {
            escorts
                .iter()
                .min_by_key(|r| {
                    (
                        Some(r.slot) != b.breaker,
                        r.role != "infantry",
                        matches!(r.design_slot(), 305 | 2735),
                        (distance(pos(r), local(CUT[0])) * 10.) as u32,
                    )
                })
                .map(|r| r.slot)
        } else {
            None
        };
        escorts.retain(|r| Some(r.slot) != b.breaker);
        escorts.sort_by_key(|r| (r.role != "sentry", r.slot));
        b.guards = escorts.iter().map(|r| r.slot).collect();
        self.battery = Some(b);
    }
}

impl Battery {
    pub(super) fn assignment(&self, r: &Robot, danger: bool) -> (&'static str, &'static [P]) {
        if r.role == "heavy" {
            return ("artillery", &GUN[self.station..=self.station]);
        }
        if Some(r.slot) == self.breaker {
            return ("disrupt", CUT);
        }
        let i = self
            .guards
            .iter()
            .position(|s| *s == r.slot)
            .unwrap_or(2)
            .min(2);
        if danger && (i == 1 || i == 0 && self.guards.len()==1) {
            return ("base", &BASE[..1]);
        }
        ("escort", &GUARD[self.stage][i..=i])
    }
    pub(super) fn revive(&self, e: &Engine, team: &str) -> Option<u32> {
        let (i, h) = e
            .robots
            .iter()
            .enumerate()
            .find(|(_, r)| r.team == team && r.role == "heavy")?;
        let wait = (h.respawn_required - h.respawn_progress) / e.free_revive_rate_2027(i);
        let threshold = e.rules["respawn"]["instant_invulnerability_s"]
            .as_f64()
            .unwrap()
            + 3.;
        let reload = if h.ammo == 0 && h.pending_ammo.is_empty() {
            e.rules["economy"]["ammo"]["42mm"]["local_cost"]
                .as_f64()
                .unwrap()
        } else {
            0.
        };
        (!h.alive
            && crate::paid_revive_ready(e.time(), h.death_time)
            && wait > threshold
            && e.duration - e.time() > threshold
            && e.teams[team].resources >= e.instant_revive_price_2027(i) + reload)
            .then_some(h.slot)
    }
}

impl Commander {
    // Keep an idle activation in reserve until the cannon is approaching.
    // The operator can travel and aim in the meantime.
    pub fn rune_release(&self, e: &Engine, team: &str) -> bool {
        let Some(b) = &self.sides[usize::from(team == "blue")].battery else {
            return true;
        };
        let [x, y] = GUN[b.station];
        let goal = if team == "red" {
            [x, y]
        } else {
            [e.court.width - x, e.court.height - y]
        };
        e.duration - e.time() < 30. || b.ready || distance(b.heavy, goal) < 3.5
    }

    // Run at the physics input rate. Only touch an automated seat's own order.
    pub fn artillery_action(&mut self, e: &Engine, r: &Robot, a: &mut Value) {
        let Some(b) = &mut self.sides[usize::from(r.team == "blue")].battery else {
            return;
        };
        if !self.orders.contains_key(&r.id)
            || !r.alive
            || r.red_card
            || e.uc_blind(r)
            || !a.is_object()
        {
            return;
        }
        for k in ["buy_ammo", "remote_heal"] {
            a.as_object_mut().unwrap().remove(k);
        }
        if r.role != "heavy" || r.weak {
            return;
        }
        let now = e.time();
        let other = if r.team == "red" { "blue" } else { "red" };
        if b.ready
            && r.grounded
            && !r.tipped
            && r.upright > 0.96
            && r.hp >= 0.3 * r.max_hp
            && a.get("rescue").is_none()
        {
            let arrived = b.arrived.unwrap_or(now);
            let sight = b.sight.get_or_insert_with(|| Sight::new(e, r));
            if let Some(cmd) = lob(e, r, other, sight, |flight| {
                e.structure_defense(other, false) < 1.
                    && !wait_for_rune(e, r, arrived, flight)
            }) {
                *a = cmd;
            }
        }
        let Some(i) = e.robots.iter().position(|m| m.id == r.id) else {
            return;
        };
        let eco = &e.teams[&r.team];
        let p = &e.rules["economy"]["ammo"]["42mm"];
        let free = e.disengaged_2027(i);
        let heal = e.heal_cost_2027();
        let mut coins = eco.resources;
        if free
            && r.pending_heal.is_none()
            && r.hp < 0.72 * r.max_hp
            && coins >= heal
            && r.ammo > 0
            && e.duration - now > 6.
        {
            a["remote_heal"] = json!(true);
            coins -= heal;
        }
        if !r.pending_ammo.is_empty() {
            return;
        }
        let local = e.can_local_buy_2027(i, false);
        if !local && (!free || e.duration - now <= 6. || r.ammo >= 25) {
            return;
        }
        let (batch, cost) = if local {
            ("local_batch", "local_cost")
        } else {
            ("remote_batch", "remote_cost")
        };
        let batch = p[batch].as_u64().unwrap();
        let left = p["team_purchase_cap"]
            .as_u64()
            .unwrap()
            .saturating_sub(u64::from(eco.purchased_42));
        let amount = (left / batch).min((coins / p[cost].as_f64().unwrap()).floor() as u64) * batch;
        if amount > 0 {
            a["buy_ammo"] = json!({"amount":amount,"remote":!local});
        }
    }
}

// Time to observe a fall of shot and relay the next correction. Skilled
// crews can keep laying while a round is in flight. The referee still
// enforces trigger, heat and plate intervals, including on the first shot.
fn spotting_interval(e: &Engine, r: &Robot) -> f64 {
    e.ai_difficulty(&r.team).map_or(0., |d| [4.5, 3., 1.9, 1., 0.][d.index()])
}

// Hold only the opening shot. Expiry of a previous buff must not interrupt
// a salvo. Budget the unboosted volley before trusting a future activation.
fn wait_for_rune(e: &Engine, r: &Robot, arrived: f64, flight: f64) -> bool {
    let now = e.time();
    let rune = &e.runes[&r.team];
    let timeout = e.rules["rune"]["activation_timeout_s"].as_f64().unwrap();
    if rune.mode == "large" && e.rune_enabled(&r.team)
        || r.last_shot_time >= arrived || now - arrived >= timeout
        || !(rune.status == "activating" || rune.status == "idle" && rune.large_chances > 0)
    {
        return false;
    }
    let spec = &e.specs[&r.role];
    let rounds = f64::from(r.ammo);
    let interval = e.robot_models[&r.design_slot().to_string()]["trigger_interval_s"]
        .as_f64().unwrap_or(spec.cooldown)
        .max(e.rules["damage"]["armor_interval_42_s"].as_f64().unwrap())
        .max(spotting_interval(e, r));
    let feed = r.cooldown + (rounds - 1.).max(0.) * interval;
    let cooling = (r.cooling_rate * r.cooling_multiplier).max(r.cooling_rate + r.cooling_bonus);
    let heat = (r.heat + rounds * spec.heat_per_shot - r.max_heat).max(0.);
    // Never assume a faster cooldown or more damage from an unearned rune.
    let salvo = feed.max(heat / cooling.max(f64::EPSILON));
    e.duration - now > timeout + salvo + flight + crate::DT
}

// Recompute from the measured barrel exit as the H01 linkage moves or the
// 2712 unfolds. Integrate the same gravity and drag as move_projectiles.
fn lob(e: &Engine, r: &Robot, other: &str, sight: &mut Sight, release: impl FnOnce(f64) -> bool) -> Option<Value> {
    let base = &e.bases[other];
    let [x, y, z] = e
        .field_plates_2027(base, false)
        .into_iter()
        .find(|p| p.face == 3)?
        .center;
    let ([mx, my, mz], axis) = crate::physics::muzzle(r);
    let dx = x - mx;
    let dy = y - my;
    let d = dx.hypot(dy);
    let speed = e.robot_models[&r.design_slot().to_string()]["muzzle_speed_mps"].as_f64()?;
    let dt = crate::physics::PHYSICS_DT;
    let drag = 0.5 * 1.225 * 0.47 * std::f64::consts::PI * 0.02125_f64.powi(2) / 0.0445;
    let along = (r.vx * dx + r.vy * dy) / d;
    let across = (r.vy * dx - r.vx * dy) / d;
    let mut lo = 0.;
    let mut hi = std::f64::consts::FRAC_PI_4;
    let mut aim = dy.atan2(dx);
    let mut flight = f64::INFINITY;
    for _ in 0..15 {
        let pitch = (lo + hi) * 0.5;
        let correction = (-across / (speed * pitch.cos())).clamp(-1., 1.).asin();
        aim = dy.atan2(dx) + correction;
        let (mut u, mut h, mut vx, mut vz) = (
            0.,
            mz,
            speed * pitch.cos() * correction.cos() + along,
            speed * pitch.sin() + r.vz,
        );
        let mut above = false;
        for step in 0..crate::PHYSICS_HZ * 5 / 2 {
            let k = drag * vx.hypot(vz);
            let ax = -k * vx;
            let az = -9.81 - k * vz;
            let du = (vx + 0.5 * ax * dt) * dt;
            let dh = (vz + 0.5 * az * dt) * dt;
            if u + du >= d {
                let fraction = (d - u) / du;
                flight = (step as f64 + fraction) * dt;
                above = h + dh * fraction >= z;
                break;
            }
            u += du;
            h += dh;
            vx += ax * dt;
            vz += az * dt;
        }
        if above {
            hi = pitch;
        } else {
            lo = pitch;
        }
    }
    let pitch = (lo + hi) * 0.5;
    let [aim, pitch] = sight.correct(e, r, [aim, pitch]);
    let desired = [
        aim.cos() * pitch.cos(),
        aim.sin() * pitch.cos(),
        pitch.sin(),
    ];
    let aligned = axis
        .iter()
        .zip(desired)
        .map(|(x, y)| (x - y).powi(2))
        .sum::<f64>()
        < 0.0018_f64.powi(2);
    let fire = aligned
        && r.vx.hypot(r.vy) < 0.09
        && r.vz.abs() < 0.1
        && r.ammo > 0
        && r.heat + e.specs[&r.role].heat_per_shot <= r.max_heat
        && !r.overheated
        && e.time() - r.last_shot_time >= e.rules["damage"]["armor_interval_42_s"].as_f64()?
        && e.time() - r.last_shot_time >= spotting_interval(e, r)
        && e.time() + flight < e.duration
        && release(flight);
    Some(
        json!({"move":[0.,0.],"brake":true,"heading":aim,"aim":aim,"pitch":pitch,
        "track_launcher":r.dual_launcher.is_some(),"fire":fire}),
    )
}

#[cfg(test)]
fn firing_line(model: u32, [x, y]: P, seed: i64) -> (Engine, usize) {
    let mut e = Engine::new_with_terrain(
        seed,
        420.,
        "rmuc2027",
        Some(
            [
                ("red".into(), vec![crate::Deployment { slot: 1, model }]),
                (
                    "blue".into(),
                    vec![crate::Deployment {
                        slot: 3,
                        model: 2736,
                    }],
                ),
            ]
            .into(),
        ),
        None,
        true,
    )
    .unwrap();
    e.apply_training_scenario(&json!({"robots":{"red-1":{"x":x,"y":y,"heading":0.,"ammo":30}}}))
        .unwrap();
    e.advance(
        &json!({"player_drive":true,"player_field":true,"step_base_armor":true,"red":{},"blue":{}}),
    );
    e.tick = 6800;
    let i = e.robots.iter().position(|r| r.id == "red-1").unwrap();
    e.robots[i].launcher = "installed".into();
    e.apply_performance_2027(i, true);
    e.teams
        .get_mut("red")
        .unwrap()
        .completed_difficulties
        .push(3);
    let post = e.positions.get_mut("blue_outpost").unwrap();
    post.control = "temporary".into();
    post.controller = "red".into();

    (e, i)
}

#[test]
#[ignore = "full series with recoil, spread, structure collisions and referee scoring"]
fn survey_lob_accuracy() {
    for model in [2711, 2712] {
        let mut hits = [0; 2];
        let mut rounds = [0; 2];
        for seed in 1..=32 {
            let (mut e, i) = firing_line(model, GUN[0], seed);
            let mut sight = Sight::new(&e, &e.robots[i]);
            for (phase, count) in [4, 12].into_iter().enumerate() {
                let mut fired = 0;
                for _ in 0..600 {
                    let a = lob(&e, &e.robots[i], "blue", &mut sight, |_| fired < count).unwrap();
                    e.advance(&json!({"red":{"1":a},"blue":{}}));
                    for v in e.events.iter().filter(|v| v["robot"] == "red-1") {
                        if v["type"] == "shot" {
                            fired += 1;
                        }
                        if v["type"] == "base_hit" {
                            hits[phase] += 1;
                        }
                    }
                    if fired == count && e.projectiles.is_empty() {
                        break;
                    }
                }
                assert_eq!(fired, count);
                rounds[phase] += fired;
            }
        }
        println!("model {model} hits {hits:?} shots {rounds:?}");
        let rate = hits[1] as f64 / rounds[1] as f64;
        assert!((0.30..=0.50).contains(&rate));
        assert!(hits[0] * 3 < hits[1]);
    }
}

#[test]
fn spotting_uses_the_firing_side_and_does_not_delay_the_opening_shell() {
    use crate::AiDifficulty::*;
    for level in [Group, Top16, Top8, Final, Infinity] {
        let (mut e, i) = firing_line(2711, GUN[0], 42);
        e.tick = 0;
        e.set_team_difficulty(crate::TeamDifficulty { red: level, blue: Infinity });
        e.tick = 6800;
        let mut sight = Sight::new(&e, &e.robots[i]);
        let mut shots = vec![];
        for _ in 0..160 {
            let a = lob(&e, &e.robots[i], "blue", &mut sight, |_| true).unwrap();
            e.advance(&json!({"red":{"1":a},"blue":{}}));
            if e.events.iter().any(|v| v["type"]=="shot" && v["robot"]=="red-1") {
                shots.push(e.time());
            }
        }
        assert!(shots.len()>=2 && shots[0]<343., "{level:?} {shots:?}");
        let wait = [4.5, 3., 1.9, 1., 0.][level.index()];
        assert!(shots.windows(2).all(|pair|pair[1]-pair[0]+crate::DT>=wait),
            "{level:?} {shots:?}");
    }
}

#[test]
fn preset_lob_hits_upper_base_from_both_lanes() {
    let mut failed = vec![];
    for model in [2711, 2712] {
        for (lane, [x, y]) in GUN.into_iter().enumerate() {
            let (mut e, i) = firing_line(model, [x, y], 42);
            let mut sight = Sight::new(&e, &e.robots[i]);
            let mut defense = Commander::default();
            let mut countered = false;
            let mut damage = 0.;
            let mut shots = 0;
            for _ in 0..210 {
                let r = &e.robots[i];
                let a = lob(&e, r, "blue", &mut sight, |_| true).unwrap();
                e.advance(&json!({"red":{"1":a},"blue":{}}));
                if e.tick % 2 == 0 {
                    defense.plan(&e, |r| r.team == "blue", |_| false);
                    let order = &defense.orders["blue-3"];
                    countered |= order.job == "suppress"
                        && order.focus.as_deref() == Some("red-1")
                        && order.points[0][1] < 7.5;
                }
                for v in &e.events {
                    if v["type"] == "shot" && v["robot"] == "red-1" {
                        shots += 1;
                    }
                    if v["type"] == "base_hit" && v["robot"] == "red-1" {
                        damage += v["damage"].as_f64().unwrap();
                    }
                }
            }
            println!("lob {model} lane {lane}: shots {shots} damage {damage}");
            assert_eq!(sight.shots, 4);
            assert_eq!(sight.error, [0.; 2]);
            if damage <= 0. || !countered {
                failed.push((model, lane));
            }
        }
    }
    assert!(failed.is_empty(), "{failed:?}");
}

#[test]
fn artillery_hp_lead_does_not_restart_a_losing_control_race() {
    let mut e = Engine::new_with_terrain(42, 420., "rmuc2027", None, None, true).unwrap();
    e.advance(&json!({"player_drive":true,"player_field":true,"step_base_armor":true,"red":{},"blue":{}}));
    e.tick = 7200;
    e.teams.get_mut("blue").unwrap().control = Some(59);
    e.teams.get_mut("red").unwrap().control = Some(185);
    e.bases.get_mut("blue").unwrap().hp = 6494.;
    e.bases.get_mut("red").unwrap().hp = 5575.;
    e.positions.get_mut("red_outpost").unwrap().controller = "blue".into();
    let h = e.robots.iter_mut().find(|r| r.id == "blue-1").unwrap();
    h.launcher = "installed".into();
    h.ammo = 37;
    [h.x, h.y] = [e.court.width - GUN[0][0], e.court.height - GUN[0][1]];
    let mut c = Commander::with_modes(&e, &Value::Null);
    for tick in [7200, 7530, 7834] {
        e.tick = tick;
        c.plan(&e, |r| r.team == "blue", |_| false);
        assert_eq!(c.orders["blue-1"].job, "artillery");
        assert_eq!(c.sides[1].battery.as_ref().unwrap().arrived, Some(360.));
    }
}

#[test]
fn artillery_budget_keeps_time_for_cooling_and_last_impact() {
    let (mut e, i) = firing_line(2711, GUN[0], 42);
    let rune = e.runes.get_mut("red").unwrap();
    rune.mode = "large".into();
    rune.large_chances = 1;
    // Mirror the blue 2711 at 376.50 s. Even at zero heat, 37 rounds
    // require 34 s of unboosted cooling before the last launch.
    e.tick = 7530;
    e.robots[i].ammo = 37;
    let now = e.time();
    assert!(!wait_for_rune(&e, &e.robots[i], now, 1.4));
    e.robots[i].ammo = 5;
    assert!(wait_for_rune(&e, &e.robots[i], now, 1.4));
    e.runes.get_mut("red").unwrap().status = "active".into();
    assert!(!wait_for_rune(&e, &e.robots[i], now, 1.4));
    e.runes.get_mut("red").unwrap().status = "idle".into();
    e.robots[i].last_shot_time = now - 0.25;
    assert!(!wait_for_rune(&e, &e.robots[i], now - 0.5, 1.4));
    // At 23 s remaining the shot could leave after a full activation
    // window, but it could not reach the plate before the final whistle.
    e.tick = 7940;
    e.runes.get_mut("red").unwrap().status = "activating".into();
    assert!(!wait_for_rune(&e, &e.robots[i], e.time(), 1.4));
}

#[test]
fn artillery_fires_before_an_idle_rune_when_time_is_short() {
    for model in [2711, 2712] {
        let (mut e, i) = firing_line(model, GUN[0], 42);
        e.tick = 7530;
        e.robots[i].ammo = 37;
        e.runes.get_mut("red").unwrap().large_chances = 1;
        let arrived = e.time();
        let mut sight = Sight::new(&e, &e.robots[i]);
        for _ in 0..60 {
            let h = &e.robots[i];
            let a = lob(&e, h, "blue", &mut sight, |flight| {
                e.structure_defense("blue", false) < 1.
                    && !wait_for_rune(&e, h, arrived, flight)
            }).unwrap();
            e.advance(&json!({"red":{"1":a},"blue":{}}));
            if e.robots[i].ammo <= 35 { break; }
        }
        assert_eq!(e.runes["red"].status, "idle");
        assert!(e.robots[i].ammo <= 35, "model {model}");
    }
}

#[test]
fn comeback_reserves_resources_and_waits_for_the_card_and_rune() {
    let mut e = Engine::new_with_terrain(42, 420., "rmuc2027", None, None, true).unwrap();
    e.advance(
        &json!({"player_field":true,"player_drive":true,"step_base_armor":true,"red":{},"blue":{}}),
    );
    e.tick = 6800;
    let i = e.robots.iter().position(|r| r.id == "red-1").unwrap();
    let h = &mut e.robots[i];
    h.launcher = "installed".into();
    h.ammo = 9;
    h.last_damage_time = 0.;
    h.last_shot_time = 0.;
    [h.x, h.y] = GUN[0];
    e.apply_performance_2027(i, true);
    e.teams.get_mut("red").unwrap().resources = 450.;
    e.teams.get_mut("blue").unwrap().control=Some(120);
    e.bases.get_mut("red").unwrap().hp = 7000.;
    let p = e.positions.get_mut("blue_outpost").unwrap();
    p.controller = "blue".into();
    p.control = "full".into();
    let mut c = Commander::with_modes(&e, &Value::Null);
    let plan = |c: &mut Commander, e: &Engine| c.plan(e, |r| r.team == "red", |_| false);
    plan(&mut c, &e);
    assert_eq!(c.orders["red-1"].job, "artillery");
    assert!(c.orders["red-3"].save_for_heavy && c.orders["red-4"].save_for_heavy);
    assert!(!c.orders["red-1"].save_for_heavy);
    assert_eq!(c.orders.values().filter(|o| o.job == "escort").count(), 2);
    assert_eq!(c.orders.values().filter(|o| o.job == "disrupt").count(), 1);
    let mut a = json!({"fire":true});
    c.artillery_action(&e, &e.robots[i], &mut a);
    assert_eq!(a["fire"], false);
    assert_eq!(a["buy_ammo"], json!({"amount":30,"remote":true}));
    let mut other = json!({"buy_ammo":{"amount":10},"remote_heal":true});
    let r = e.robots.iter().find(|r| r.id == "red-3").unwrap();
    c.artillery_action(&e, r, &mut other);
    assert_eq!(other, json!({}));
    e.positions.get_mut("blue_outpost").unwrap().control = "temporary".into();
    e.runes.get_mut("red").unwrap().large_chances = 1;
    plan(&mut c, &e);
    assert!(c.rune_release(&e, "red"));
    e.uc_tactics.insert("red".into(), "guard".into());
    plan(&mut c, &e);
    assert!(c.sides[0].battery.is_none());
    e.uc_tactics.insert("red".into(), "auto".into());
    c.plan(&e, |r| r.role != "heavy", |_| false);
    assert!(c.sides[0].battery.is_none());
}


#[test]
fn stalled_battery_releases_escort_and_budget() {
    let mut e=Engine::new_with_terrain(42,420.,"rmuc2027",None,None,true).unwrap();
    e.advance(&json!({"player_field":true,"player_drive":true,"step_base_armor":true,"red":{},"blue":{}}));
    e.tick=6000;
    e.teams.get_mut("blue").unwrap().control=Some(160);
    let h=e.robots.iter_mut().find(|r|r.id=="red-1").unwrap();
    h.launcher="installed".into();
    h.ammo=30;
    h.last_shot_time=0.;
    e.bases.get_mut("red").unwrap().hp=7000.;
    let mut c=Commander::with_modes(&e,&Value::Null);
    let plan=|c:&mut Commander,e:&Engine|c.plan(e,|r|r.team=="red", |_|false);
    plan(&mut c,&e);
    assert_eq!(c.orders["red-1"].job,"artillery");
    e.tick+=1200;
    plan(&mut c,&e);
    assert!(c.sides[0].artillery_retry>e.time());
    e.tick+=20;
    plan(&mut c,&e);
    assert!(c.orders.values().all(|o|!o.save_for_heavy && o.job!="artillery"));
}
