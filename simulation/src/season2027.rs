//! RMUC 2027 V1.1.0 referee rules (2026-12-30), preserving V1.0 armor. The 2026 rules stay in
//! `rulebook.rs`; shared physics, projectiles, vision and the rune motor are reused.
#[path = "radar2027.rs"]
pub(crate) mod radar2027;
use super::*;

#[path = "commander2027.rs"]
mod commander2027;
#[path = "darts2027.rs"]
pub(crate) mod darts2027;
#[path = "drone2027.rs"]
mod drone2027;

#[cfg(test)]
#[path = "combat_2027_regression_tests.rs"]
mod combat_2027_regression_tests;

// Figure 5-7, in the moving head frame. The unit grip is at half length.
const PIN_X: f64 = 0.169;
const PIN_Y: f64 = -0.208;
const Q_Y: f64 = 0.015;
pub(super) const GRIP_X: f64 = 0.075;

fn n(v: &Value, k: &str) -> f64 {
    v[k].as_f64().unwrap_or(0.0)
}
fn opponent(team: &str) -> &'static str {
    if team == "red" {
        "blue"
    } else {
        "red"
    }
}
fn active_until(value: f64, now: f64) -> bool {
    value > now + 1e-8
}
const POSTURES: [&str; 3] = ["attack", "defense", "move"];

/// One sensor event per physical plate. Multiple patches can overlap in time.
/// The pulse is a local sensor response, never a second rigid-body impulse.
pub(super) struct AerialImpact {
    target: &'static str,
    outpost: bool,
    face: usize,
    robot: usize,
    drone: usize,
    point: [f64; 3],
    start: f64,
    end: f64,
    surface_impulse: f64,
    peak_n: f64,
}

impl AerialImpact {
    // Approximate the compressed guard by its circular section. Only a disk
    // that fits inside both that section and the finite face contributes.
    fn patch_radius(plate: &structures::Plate, u: f64, v: f64, radius: f64, compression: f64) -> f64 {
        let section = (compression * (2. * radius - compression)).sqrt();
        let (w, h) = (plate.width / 2., plate.height / 2.);
        let mut lo = 0.;
        let mut hi = section.min(w).min(h);
        for _ in 0..24 {
            let r = (lo + hi) / 2.;
            let du = (u.abs() - w + r).max(0.);
            let dv = (v.abs() - h + r).max(0.);
            if du.hypot(dv) + r <= section { lo = r; } else { hi = r; }
        }
        lo
    }

    fn valid(&self, rules: &Value) -> bool {
        let ms = (self.end - self.start) * 1000.;
        ms >= n(rules, "min_contact_ms") - 1e-8 && ms <= n(rules, "max_contact_ms") + 1e-8
            && self.surface_impulse >= n(rules, "min_surface_impulse_n_s_mm2")
    }
}

/// One autonomous aerial robot of a 2027 aerial system.
#[derive(Clone, Serialize, Deserialize)]
pub struct Drone {
    pub id: String,
    pub index: u32,
    #[serde(default)]
    pub assignment: Option<String>,
    /// Set only by a host-generated order. Manual orders resume the normal autopilot.
    #[serde(skip)]
    pub(crate) air_skill: Option<crate::AiDifficulty>,
    #[serde(skip)]
    pub(crate) guard: Option<Box<darts2027::DartGuard>>,
    /// Physical distance from the deck to this lift, independent of flight altitude.
    #[serde(default)]
    pub lift_drop_m: f64,
    #[serde(skip)]
    pub(crate) is_as4: bool,
    #[serde(skip)]
    lift_progress: f64,
    /// Common spread, lock and camera timeline (seconds). Stored in each channel for replay.
    #[serde(default)]
    pub deck_time: f64,
    #[serde(default)]
    pub grip: f64,
    #[serde(skip)]
    pub(crate) released_at: Option<f64>,
    #[serde(skip)]
    pub(crate) captured_at: Option<f64>,
    /// docked (in the hangar), flying, down (resting outside, can relaunch) or disabled.
    pub state: String,
    pub x: f64,
    pub y: f64,
    pub z: f64,
    pub vx: f64,
    pub vy: f64,
    pub vz: f64,
    pub quaternion: [f64; 4],
    #[serde(default)]
    pub angular_velocity: [f64; 3],
    #[serde(default)]
    pub grounded: bool,
    #[serde(skip)]
    pub(crate) motor_thrust: f64,
    #[serde(skip)]
    pub(crate) shaft_rad_s:[f64;4],
    #[serde(skip)]
    pub(crate) commanded_accel: [f64; 3],
    #[serde(skip)]
    pub(crate) previous: [f64; 3],
    #[serde(skip)]
    pub(crate) escape: Option<[f64; 3]>,
    #[serde(skip)]
    pub(crate) departure: Option<[f64; 3]>,
    #[serde(skip)]
    run: Option<([f64; 3], f64)>,
    #[serde(skip)]
    pub(crate) rear_base: Option<&'static str>,
    pub battery_wh: f64,
    pub integrity: f64,
    pub strikes: u32,
    pub power_w: f64,
    pub dock: [f64; 3],
    #[serde(default)]
    pub recover_until: f64,
    #[serde(default)]
    pub last_strike: f64,
    #[serde(default)]
    pub launch_until: f64,
    #[serde(default)]
    pub land_at: f64,
    #[serde(default)]
    pub charge_until: f64,
    #[serde(default)]
    pub flight_phase: String,
    #[serde(default)]
    pub phase_until: f64,
    #[serde(skip)]
    pub(super) approach: Option<drone2027::Homeward>,
    #[serde(skip)]
    mission: drone2027::Mission,
}

pub(crate) const LIFT_STROKE: f64 = 0.108;
pub(crate) const AS4_STROKE: f64 = 0.094;

pub fn make_drones(team: &str, slot: u32, design: &Value, court: &Court) -> Vec<Drone> {
    let h = &court.hangars[team];
    let (hx, hy, hz) = (n(h, "x"), n(h, "y"), n(h, "z"));
    let drone = &design["drone"];
    let is_as4 = design["slot"].as_u64() == Some(2764);
    let stroke = if is_as4 { AS4_STROKE } else { LIFT_STROKE };
    let count = design["drone_count"].as_u64().unwrap_or(0) as usize;
    let (sin, cos) = n(h, "yaw").sin_cos();
    let half_yaw = (n(h,"yaw") - std::f64::consts::FRAC_PI_2) * 0.5;
    let offsets = [[-0.075, -0.075], [0.075, -0.075], [-0.075, 0.075], [0.075, 0.075]];
    (0..count.min(4))
        .map(|k| {
            // Local +Y faces away from the shaft, local +X follows the row of pads.
            let [x, y] = offsets[k];
            let deployed = if !is_as4 { x } else { x + (if x < 0. { -1. } else { 1. }) *
                (if k < 2 { 0.13735 } else { 0.07735 } + AS4_STROKE * (std::f64::consts::PI/24.).tan()) };
            let dock = [hx + deployed*sin + y*cos, hy - deployed*cos + y*sin,
                hz + design["chassis_size_m"][2].as_f64().unwrap() + 0.0442];
            Drone {
                id: format!("{team}-{slot}-d{}", k + 1),
                index: k as u32 + 1,
                assignment: None,
                air_skill: None,
                guard: None,
                is_as4, lift_progress: 0.,
                deck_time: 0., grip: if is_as4 { 1. } else { 0. }, released_at: None, captured_at: None,
                lift_drop_m: stroke,
                state: "docked".into(),
                x: hx + x*sin + y*cos,
                y: hy - x*cos + y*sin,
                z: dock[2] - stroke,
                vx: 0.0,
                vy: 0.0,
                vz: 0.0,
                quaternion: [0.,0.,half_yaw.sin(),half_yaw.cos()],
                angular_velocity: [0.; 3],
                grounded: true,
                motor_thrust: 0.,shaft_rad_s:[0.;4],
                commanded_accel: [0.; 3],
                previous: dock,
                escape: None,
                departure: None,
                run: None,
                rear_base: None,
                battery_wh: n(drone, "battery_wh"),
                integrity: n(drone, "impact_integrity"),
                strikes: 0,
                power_w: 0.0,
                dock,
                recover_until: 0.0,
                last_strike: -1000.0,
                launch_until: 0.0,
                land_at: 0.0,
                charge_until: 0.0,
                flight_phase: String::new(),
                phase_until: 0.0,
                approach: None,
                mission: Default::default(),
            }
        })
        .collect()
}

/// A control position (5.6.2): its original owner, who controls it and how firmly.
#[derive(Clone, Serialize, Deserialize, Default)]
pub struct PositionState {
    pub owner: String,
    pub kind: String,
    pub zones: Vec<String>,
    /// "full" or "temporary".
    pub control: String,
    pub controller: String,
    /// Seconds toward the pending transition (capture by the other team, or release).
    pub progress: f64,
    pub active: Vec<String>,
}

impl Robot {
    pub(super) fn initializing_launcher(&self) -> bool {
        self.launcher == "installing" && match self.design_slot() {
            2711 => self.launcher_progress >= 2.0 / 3.0,
            2712 => self.launcher_progress >= 6.0 / 11.0,
            _ => false,
        }
    }
}

impl Engine {
    // RMUC 2027 construction manual V1.1.0 §3.6.1. Positions in metres,
    // axes +X forward, +Y right, +Z upward. Last column is roll in radians.
    pub fn inspect_private_armor(data: &Value) -> Result<[[f64; 7]; 4], String> {
        let plates: [[f64; 7]; 4] = serde_json::from_value(data.clone())
            .map_err(|_| "S124 需要前、右、后、左四块固定装甲")?;
        let mut low = f64::INFINITY;
        let mut high = f64::NEG_INFINITY;
        for (i, &[x,y,z,nx,ny,nz,roll]) in plates.iter().enumerate() {
            let side = ["前","右","后","左"][i];
            let (s,c) = (i as f64 * std::f64::consts::FRAC_PI_2).sin_cos();
            if !plates[i].iter().all(|v| v.is_finite())
                || (nx.hypot(ny).hypot(nz)-1.).abs()>1e-6
                || (nz-15_f64.to_radians().sin()).abs()>1e-6
                || (ny*c-nx*s).atan2(nx*c+ny*s).abs().to_degrees()>5.+1e-8
                || roll.abs().to_degrees()>=5.-1e-9 {
                return Err(format!("S124 {side}装甲法向、朝向或边缘倾角不符"));
            }
            if x*c+y*s<=0. || (x*s-y*c).abs()>0.050000001 || x.hypot(y)>1. {
                return Err(format!("S125 {side}装甲位置或偏移超限"));
            }
            let edge = z - 0.065 * nx.hypot(ny) * roll.cos();
            let dz = 0.0705 * nx.hypot(ny) * roll.sin().abs();
            if edge-dz<=0. || edge+dz>0.400000001 {
                return Err(format!("S129 {side}装甲下缘须离地且不高于 400 mm"));
            }
            low = low.min(edge-dz);
            high = high.max(edge+dz);
        }
        if high-low>0.100000001 { return Err("S128 装甲下缘高度差超过 100 mm".into()); }
        let line = |a: usize,b: usize| (plates[a][0]-plates[b][0], plates[a][1]-plates[b][1]);
        let ((x,y),(u,v)) = (line(0,2),line(1,3));
        // Allow 0.01° for the precision of the exported assembly transforms.
        if (x*u+y*v).abs()>0.01_f64.to_radians().sin()*x.hypot(y)*u.hypot(v) {
            return Err("S125 前后与左右装甲中心连线须垂直".into());
        }
        Ok(plates)
    }

    pub fn configure_private_armor(&mut self, layouts: &Value) -> Result<(), String> {
        if layouts.is_null() { return Ok(()); }
        for (id,data) in layouts.as_object().ok_or("装甲数据无效")? {
            let r = self.robots.iter_mut().find(|r| r.id==*id && r.role!="aerial")
                .ok_or("装甲机位无效")?;
            r.private_armor=Some(Self::inspect_private_armor(data)?);
        }
        Ok(())
    }

    // 305 and 2771 have interchangeable heads. Keep the shared design unchanged
    // when opposite teams field the same chassis with different gimbals.
    pub fn configure_gimbals(&mut self, skins: &Value) {
        for r in &mut self.robots {
            let (key, id) = match r.design_slot() {
                2736 => {
                    let national = skins[&r.team]["2736"]["id"] == "taurus-national";
                    r.model_asset = if national { "/assets/rm27/Taurus3National.glb" } else { "/assets/rm27/Taurus3.glb" }.into();
                    r.muzzle_reach_m = if national { 0.164 } else { 0.20683 };
                    let stage = physics::folding_infantry::geometry_slot(r);
                    r.armor_hit_centers_m = Some(physics::folding_infantry::plates(stage, r.transform_progress));
                    r.muzzle_height_m = physics::folding_infantry::pose(stage, r.transform_progress)[3];
                    continue;
                }
                305 => ("305", "balance-three"),
                2771 => ("2771", "dogleg-three"),
                _ => continue,
            };
            let head = &skins[&r.team][key];
            r.friction_wheels = (head["id"] == id && head["friction_wheels"] == 3).then_some(3);
        }
    }

    pub(super) fn init_2027(&mut self) {
        let positions = self.court.positions.as_object().cloned().unwrap_or_default();
        for (id, p) in positions {
            let owner = p["owner"].as_str().unwrap_or("red").to_string();
            self.positions.insert(
                id,
                PositionState {
                    owner: owner.clone(),
                    kind: p["kind"].as_str().unwrap_or("").into(),
                    zones: p["zones"].as_array().map(|z| z.iter().filter_map(|v| v.as_str().map(String::from)).collect()).unwrap_or_default(),
                    control: "full".into(),
                    controller: owner,
                    progress: 0.0,
                    active: Vec::new(),
                },
            );
        }
        let units = self.rules["assembly"]["units_per_resource_station"].as_u64().unwrap_or(6) as u32;
        for team in ["red", "blue"] {
            let base = self.bases[team].max_hp;
            let t = self.teams.get_mut(team).unwrap();
            t.control = Some(0);
            t.base_lowest_hp = Some(base);
            t.max_base_gap = Some(0.0);
            t.max_control_gap = Some(0.0);
            t.energy_units_left = Some(units);
            t.launcher_unlock_s = Some(300.0);
        }
    }

    // ---- Attributes -------------------------------------------------------------------
    fn heavy_stage(&self, i: usize) -> usize {
        let r = &self.robots[i];
        if self.is_rmul() { return usize::from(r.launcher == "installed"); }
        let done = &self.teams[&r.team].completed_difficulties;
        if r.launcher == "installed" {
            3
        } else if done.contains(&2) {
            2
        } else if done.contains(&1) {
            1
        } else {
            0
        }
    }
    pub(super) fn apply_performance_2027(&mut self, i: usize, add_delta: bool) {
        let r = &self.robots[i];
        let old = r.max_hp;
        let level = (r.level.clamp(1, 10) - 1) as usize;
        let (hp, power, heat, cooling) = match r.role.as_str() {
            "heavy" => {
                let v = &self.rules["heavy"]["stages"][self.heavy_stage(i)];
                (n(v, "hp"), n(v, "power_w"), n(v, "max_heat"), n(v, "cooling"))
            }
            "infantry" => {
                let c = &self.rules["profiles"]["infantry_chassis"][&r.chassis_profile][level];
                let w = &self.rules["profiles"]["infantry_weapon"][&r.weapon_profile][level];
                (n(c, "hp"), n(c, "power_w"), n(w, "max_heat"), n(w, "cooling"))
            }
            "sentry" => {
                let v = &self.rules["sentry"][&r.sentry_mode];
                (n(v, "hp"), n(v, "power_w"), n(v, "max_heat"), n(v, "cooling"))
            }
            _ => (0.0, 0.0, 0.0, 0.0),
        };
        let r = &mut self.robots[i];
        r.max_hp = hp;
        r.power_limit = power;
        if physics::balance_model(2027, r.design_slot()) {
            r.speed_reference_mps = physics::balance_speed(power,&self.robot_models[&r.design_slot().to_string()]);
        }
        r.max_heat = heat;
        r.cooling_rate = cooling;
        if add_delta && r.alive {
            r.hp = (r.hp + (hp - old).max(0.0)).min(hp);
        } else if !r.profile_locked && r.alive {
            r.hp = hp;
        }
    }
    pub(super) fn select_profile_2027(&mut self, i: usize, rpc: &Value) {
        if self.tick != 0 || self.robots[i].role != "infantry" {
            return;
        }
        let Some(profile) = rpc.get("profile") else { return };
        let r = &mut self.robots[i];
        if let Some(s) = profile["chassis"].as_str().filter(|s| ["hp", "power"].contains(s)) {
            r.chassis_profile = s.into();
        }
        if let Some(s) = profile["weapon"].as_str().filter(|s| ["burst", "cooling"].contains(s)) {
            r.weapon_profile = s.into();
        }
        self.apply_performance_2027(i, false);
    }
    /// Logistics coefficient lambda = 1 - lost base HP / 20000 (table 5-19).
    pub(super) fn logistics(&self, team: &str) -> f64 {
        let b = &self.bases[team];
        (1.0 - (b.max_hp - b.hp).max(0.0) / n(&self.rules["logistics"], "base_loss_divisor_hp").max(1.0)).clamp(0.05, 1.0)
    }
    /// Table 5-19: robot interaction bandwidth is x·λ bytes per message.
    pub(super) fn interaction_bandwidth_bytes(&self, team: &str) -> u32 {
        let base = self.rules["logistics"]["interaction_bandwidth_bytes"]
            .as_f64()
            .filter(|bytes| *bytes > 0.0)
            .unwrap_or(512.0);
        (base * self.logistics(team)).floor() as u32
    }
    /// Table 5-19: the FPV picture keeps x·λ² pixels, i.e. each side scales by λ before the
    /// client upscales it bilinearly. Canvas UI is not part of the video feed and stays sharp.
    pub(super) fn fpv_video(&self, team: &str) -> Value {
        let lambda = self.logistics(team);
        let px = &self.rules["logistics"]["video_resolution_px"];
        let width = px.get(0).and_then(Value::as_f64).unwrap_or(1920.0);
        let height = px.get(1).and_then(Value::as_f64).unwrap_or(1080.0);
        json!({"width":(width * lambda).round() as u32,"height":(height * lambda).round() as u32,
            "pixels_scale":lambda * lambda})
    }
    /// Everything table 5-19 scales, resolved against this team's current base HP.
    pub(super) fn logistics_effects(&self, team: &str) -> Value {
        let lambda = self.logistics(team);
        json!({
            "respawn_time_scale": 1.0 / lambda,
            "supply_heal_scale": lambda,
            "remote_heal_scale": lambda,
            "interaction_bandwidth_scale": lambda,
            "interaction_bandwidth_bytes": self.interaction_bandwidth_bytes(team),
            "fpv_resolution": self.fpv_video(team),
        })
    }
    pub(super) fn gain_xp_2027(&mut self, i: usize, value: f64) {
        let r = &self.robots[i];
        if r.role != "infantry" || !r.alive || value <= 0.0 || r.level >= self.teams[&r.team].level_cap {
            return;
        }
        let team = r.team.clone();
        let cap = self.teams[&team].level_cap;
        let thresholds = self.rules["experience"]["thresholds"].as_array().unwrap().clone();
        let room = (thresholds[cap as usize - 1].as_f64().unwrap() - r.experience).max(0.0);
        let base_gain = value.min(room);
        let mut bonus = 0.0;
        if self.rune_enabled(&team) && self.runes[&team].mode == "small" {
            bonus = base_gain.min((room - base_gain).max(0.0)).min((1200.0 - self.teams[&team].small_bonus_xp).max(0.0));
            self.teams.get_mut(&team).unwrap().small_bonus_xp += bonus;
        }
        self.robots[i].experience += base_gain + bonus;
        let mut level = self.robots[i].level;
        while level < cap && self.robots[i].experience >= thresholds[level as usize].as_f64().unwrap() {
            level += 1;
        }
        if level != self.robots[i].level {
            self.robots[i].level = level;
            self.apply_performance_2027(i, true);
            self.event("level_up", json!({"robot":self.robots[i].id,"level":level,"team":team}));
        }
    }
    fn can_gain_xp_2027(&self, i: usize) -> bool {
        let r = &self.robots[i];
        r.role == "infantry" && r.alive && !r.red_card && r.level < self.teams[&r.team].level_cap
    }
    /// Table 5-14: only living infantry can receive unattributed XP. None denotes
    /// non-projectile damage; infantry cannot normally deal 42 mm damage.
    fn fallback_xp_recipients_2027(&self, team: &str, caliber: Option<&str>) -> Vec<usize> {
        if caliber == Some("42mm") {
            return Vec::new();
        }
        self.robots.iter().enumerate()
            .filter(|(i, r)| r.team == team && self.can_gain_xp_2027(*i))
            .map(|(i, _)| i).collect()
    }
    pub(super) fn award_damage_xp_2027(&mut self, source: Option<usize>, team: &str, xp: f64, caliber: Option<&str>) {
        if let Some(i) = source.filter(|i| self.robots[*i].team == team && self.can_gain_xp_2027(*i)) {
            self.gain_xp_2027(i, xp);
            return;
        }
        let recipients = self.fallback_xp_recipients_2027(team, caliber);
        if recipients.is_empty() {
            return;
        }
        let share = (xp / recipients.len() as f64 * 10.0).round() / 10.0;
        for i in recipients {
            self.gain_xp_2027(i, share);
        }
    }
    pub(super) fn award_kill_xp_2027(&mut self, source: Option<usize>, team: &str, victim_level: u32, caliber: Option<&str>) {
        let direct = source.filter(|i| self.robots[*i].team == team && self.can_gain_xp_2027(*i));
        let recipients = match direct {
            Some(i) => vec![i],
            None => self.fallback_xp_recipients_2027(team, caliber),
        };
        if recipients.is_empty() {
            return;
        }
        let killer_level = if let Some(i) = direct {
            self.xp_level(i)
        } else {
            let average = recipients.iter().map(|i| self.robots[*i].experience).sum::<f64>() / recipients.len() as f64;
            self.rules["experience"]["thresholds"].as_array().unwrap().iter()
                .take_while(|threshold| threshold.as_f64().unwrap() <= average).count().max(1) as u32
        };
        let gap = victim_level.saturating_sub(killer_level);
        let xp = n(&self.rules["experience"], "kill_base_xp") * victim_level as f64
            * (1.0 + n(&self.rules["experience"], "kill_level_gap_factor") * gap as f64);
        let share = if direct.is_some() { xp } else { (xp / recipients.len() as f64 * 10.0).round() / 10.0 };
        for i in recipients {
            self.gain_xp_2027(i, share);
        }
    }
    /// The level a robot counts as when killed (sentry counts as level 1).
    fn xp_level(&self, i: usize) -> u32 {
        if self.robots[i].role == "sentry" { 1 } else { self.robots[i].level.max(1) }
    }

    // ---- Control positions ------------------------------------------------------------
    pub(super) fn controls(&self, position: &str, team: &str) -> bool {
        self.positions.get(position).map(|p| p.controller == team).unwrap_or(false)
    }
    fn fully_controls(&self, position: &str, team: &str) -> bool {
        self.positions.get(position).map(|p| p.controller == team && p.control == "full").unwrap_or(false)
    }
    /// Own fortress card works while the team does not control its own outpost position.
    pub(super) fn fortress_active(&self, team: &str) -> bool {
        !self.controls(&format!("{team}_outpost"), team)
    }
    fn enemy_fortress_allowed(&self, attacker: &str, owner: &str) -> bool {
        self.time() >= n(&self.rules["buffs"]["fortress"], "enemy_activation_after_s") - 1e-8
            && self.controls(&format!("{owner}_outpost"), attacker)
    }
    /// Control gates activation. After it starts, the hold follows card contact and the
    /// three-second retention window, independently of the base position.
    fn enemy_fortress_hold_ongoing(&self, i: usize, owner: &str) -> bool {
        let r = &self.robots[i];
        let retention = n(&self.rules["buffs"]["fortress"], "enemy_timer_retention_s");
        r.fortress_hold > 1e-9
            && self.time() - r.fortress_last_contact <= retention + 1e-8
            && !self.bases[owner].armor_open
    }
    fn update_positions(&mut self) {
        let capture = n(&self.rules["control"], "capture_s");
        let ids: Vec<String> = self.positions.keys().cloned().collect();
        for id in ids {
            let p = self.positions[&id].clone();
            // A team is active on a position while any of its robots activates one of its cards
            // (occupants already apply exclusivity, permissions and the 2 s release delay).
            let mut active = Vec::new();
            for team in ["red", "blue"] {
                let prefix = format!("{team}-");
                if p.zones.iter().any(|z| self.zones.get(z).map(|s| s.occupants.iter().any(|o| o.starts_with(&prefix))).unwrap_or(false)) {
                    active.push(team.to_string());
                }
            }
            let other = opponent(&p.controller);
            let holder_on = active.contains(&p.controller);
            let other_on = active.iter().any(|team| team == other);
            let s = self.positions.get_mut(&id).unwrap();
            s.active = active;
            // Table 5-22: both transitions require the challenger to activate a card.
            if holder_on && other_on { continue; }
            if !other_on {
                s.progress = (s.progress - DT).max(0.0);
                continue;
            }
            s.progress += DT;
            if s.progress >= capture - 1e-8 {
                if p.control == "full" {
                    self.set_position(&id, "temporary", other);
                } else if p.kind != "base" || other == p.owner {
                    self.set_position(&id, "full", other);
                }
            }
        }
    }

    // Settle the elapsed interval before applying captures at its end (§5.6.2).
    fn score_control_2027(&mut self) {
        const SECOND: u32 = (1.0 / DT) as u32;
        for (slot, (red, blue, rate)) in [
            ("red_outpost", "blue_outpost", "outpost_pair_rate_per_s"),
            ("red_base", "blue_base", "base_pair_rate_per_s"),
        ].into_iter().enumerate() {
            for team in ["red", "blue"] {
                let held = self.controls(red, team) && self.controls(blue, team);
                let t = self.teams.get_mut(team).unwrap();
                let ticks = &mut t.control_ticks[slot];
                *ticks = if held { *ticks + 1 } else { 0 };
                if *ticks == SECOND {
                    *ticks = 0;
                    *t.control.get_or_insert(0) += self.rules["control"][rate].as_u64().expect("integer control rate");
                }
            }
        }
    }
    fn set_position(&mut self, id: &str, control: &str, controller: &str) {
        let previous = self.positions[id].clone();
        {
            let s = self.positions.get_mut(id).unwrap();
            s.control = control.into();
            s.controller = controller.into();
            s.progress = 0.0;
        }
        // A full-control change while the outpost lies destroyed rebuilds it for the new holder.
        if previous.kind == "outpost" && control == "full" {
            let team = previous.owner.clone();
            if self.outposts[&team].hp <= 0.0 {
                let hp = n(&self.rules["structures"], "rebuilt_outpost_hp");
                let o = self.outposts.get_mut(&team).unwrap();
                o.hp = hp;
                o.max_hp = hp;
                o.owner = Some(controller.into());
                o.armor_hit_times = vec![-1000.0; 6];
                self.event("outpost_rebuilt", json!({"team":controller,"position":id,"hp":hp}));
            }
        }
        self.event("control_changed", json!({"position":id,"team":controller,"control":control,"previous":previous.controller,"previous_control":previous.control}));
    }
    pub(super) fn outpost_destroyed(&mut self, owner: &str) {
        let id = format!("{owner}_outpost");
        let Some(p) = self.positions.get(&id).cloned() else { return };
        if p.control == "full" {
            self.set_position(&id, "temporary", &p.controller);
        } else {
            self.set_position(&id, "full", &p.controller);
        }
    }

    // ---- Per-tick rules before physics ------------------------------------------------
    pub(super) fn before_step_2027(&mut self, actions: &mut [Action], commander: Option<&Value>) {
        self.update_referee_locks();
        let now = self.time();
        let second = self.tick / 20;
        let whole = self.tick % 20 == 0;
        if whole {
            let e = self.rules["economy"].clone();
            if second as f64 == n(&e, "initial_coin_time_s") {
                let coins = n(&e, "initial_coins");
                for t in self.teams.values_mut() {
                    t.resources += coins;
                }
                self.event("income", json!({"coins":coins,"reason":"initial"}));
            }
            for grant in e["periodic_schedule"].as_array().unwrap() {
                if second == grant["elapsed_s"].as_u64().unwrap() {
                    let coins = n(grant, "coins");
                    for t in self.teams.values_mut() {
                        t.resources += coins;
                    }
                    self.event("income", json!({"coins":coins,"reason":"schedule"}));
                }
            }
            if second == 90 {
                for r in self.runes.values_mut() {
                    r.small_chances += 1;
                }
            }
            if [180, 255, 330].contains(&second) {
                for r in self.runes.values_mut() {
                    r.large_chances += 1;
                }
            }
        }
        for t in self.teams.values_mut() {
            if t.tech_income > 0.0 && t.next_tech_income > 0.0 && now + 1e-8 >= t.next_tech_income {
                t.resources += t.tech_income;
                t.next_tech_income += 10.0;
            }
        }
        self.update_launcher_unlocks();
        if let Some(orders) = commander.and_then(Value::as_array) {
            self.commander_orders_2027(orders, actions);
        }
        self.direct_fleet(actions);
        for i in 0..self.robots.len() {
            if self.robots[i].red_card || self.robots[i].main_offline() {
                continue;
            }
            if self.tick == 0 {
                // advance() already selected and locked profiles before first-tick rulings.
                if !self.robots[i].profile_locked {
                    self.select_profile_2027(i, &actions[i].rpc);
                }
                self.robots[i].profile_locked = true;
            }
            let team = self.robots[i].team.clone();
            if self.robots[i].alive && self.robots[i].weak_until.map(|until| now + 1e-8 >= until).unwrap_or(false) {
                self.robots[i].weak = false;
                self.robots[i].weak_until = None;
            }
            let deliveries: Vec<u32> = self.robots[i].pending_ammo.iter().filter(|(due, _)| *due <= now + 1e-8).map(|(_, a)| *a).collect();
            for amount in deliveries {
                self.robots[i].ammo += amount;
                self.event("ammo_delivered", json!({"robot":self.robots[i].id,"amount":amount}));
            }
            self.robots[i].pending_ammo.retain(|(due, _)| *due > now + 1e-8);
            if self.robots[i].pending_heal.map(|due| due <= now + 1e-8).unwrap_or(false) {
                self.robots[i].pending_heal = None;
                if self.robots[i].alive {
                    let ratio = n(&self.rules["heal"], "remote_ratio") * self.logistics(&team);
                    let r = &mut self.robots[i];
                    r.hp = (r.hp + (r.max_hp * ratio).round()).min(r.max_hp);
                    self.event("remote_heal", json!({"robot":self.robots[i].id}));
                }
            }
            if self.robots[i].role == "aerial" {
                self.rules_rpc_2027(i, &actions[i].rpc);
                self.drone_orders(i, &mut actions[i].rpc);
                continue;
            }
            self.rules_rpc_2027(i, &actions[i].rpc);
            if self.tick % 2 == 0 {
                self.settle_heat_power_2027(i);
            }
            // Track the final world bearing, including any pilot assist. Leave
            // translation and intentional manual spin under the driver's control.
            let r = &self.robots[i];
            let a = &mut actions[i];
            if r.dual_launcher.is_some() && a.yaw_rate.is_none()
                && self.launcher_order_2027(i, a, now).0 && dual_launcher::DualLauncher::available(r, a)
            {
                a.heading = Some(a.aim.unwrap_or(r.aim));
            }
            if !self.robots[i].alive {
                let rate = self.free_revive_rate_2027(i);
                self.robots[i].respawn_progress += rate * DT;
                if self.robots[i].respawn_progress + 1e-8 >= self.robots[i].respawn_required {
                    if !self.robots[i].sentry_manual_confirmation || actions[i].rpc["confirm_revive"] == true {
                        self.respawn_2027(i, false);
                    } else {
                        self.robots[i].respawn_progress = self.robots[i].respawn_required;
                    }
                }
            } else if whole {
                let supply = self.contacted_zone_2027(i, "supply", Some(&team));
                let rate = self.supply_heal_rate(i);
                let outpost = !supply && self.on_controlled_outpost(i);
                let fraction = if supply { rate } else if outpost { rate * n(&self.rules["heal"], "outpost_ratio_of_supply") } else { 0.0 };
                if fraction > 0.0 && !self.robots[i].weak {
                    let r = &mut self.robots[i];
                    r.hp = (r.hp + (r.max_hp * fraction).round()).min(r.max_hp);
                }
            }
            // Sentry: 100 allowed rounds per elapsed minute, collected on its supply card.
            if self.robots[i].role == "sentry" && self.robots[i].alive && !self.robots[i].weak && self.contacted_zone_2027(i, "supply", Some(&team)) {
                let interval = n(&self.rules["sentry"]["supply_grant"], "interval_s").max(1.0);
                let due = (now / interval).floor() as u32;
                let taken = self.robots[i].supply_grants_taken;
                if due > taken {
                    let amount = (due - taken) * n(&self.rules["sentry"]["supply_grant"], "amount") as u32;
                    self.robots[i].ammo += amount;
                    self.robots[i].supply_grants_taken = due;
                    self.event("ammo_delivered", json!({"robot":self.robots[i].id,"amount":amount,"reason":"sentry_supply"}));
                }
            }
        }
        self.update_42_masks();
        self.update_rune_motor_2027();
    }
    /// Spend this tick's rules request.
    ///
    /// The bulk RPC (`rulebook_rpc_2027`) sweeps pickups, assembly state and sentry postures, and
    /// the rules sample those at 10 Hz. The *orders* it also carries — revive and remote heal —
    /// arrive on the sender's own tick and may never be repeated, so they are spent every tick: a
    /// one-shot order that happened to land on an unsampled tick used to be dropped outright,
    /// which is why a remote heal "sometimes did nothing". Purchases stay on the sampled path
    /// because a held order there must not be spent twice.
    fn rules_rpc_2027(&mut self, i: usize, rpc: &Value) {
        self.orders_rpc_2027(i, rpc);
        if self.tick % 2 == 0 {
            self.rulebook_rpc_2027(i, rpc);
        }
    }
    /// The one-shot half of the rules request: each order is guarded by its own state, so running
    /// it on every tick is idempotent and cannot charge a team twice.
    fn orders_rpc_2027(&mut self, i: usize, rpc: &Value) {
        let revive = rpc.get("revive").and_then(Value::as_bool) == Some(true);
        let heal = rpc.get("remote_heal").and_then(Value::as_bool) == Some(true);
        if !revive && !heal {
            return;
        }
        if self.robots[i].red_card || self.robots[i].role == "aerial" {
            return;
        }
        if revive && !self.robots[i].alive {
            if let Err(reason) = self.instant_revive_order_2027(i, 0.0) {
                self.event("revive_refused", json!({"robot":self.robots[i].id,"reason":reason}));
            }
        }
        if heal {
            if let Err(reason) = self.heal_order_2027(i, 0.0) {
                self.event("heal_refused", json!({"robot":self.robots[i].id,"reason":reason}));
            }
        }
    }

    /// A successful order has exactly one debit. Both the price and the §5.7.2
    /// fee must be available before a delivery or a revival can be scheduled.
    fn charge_order_2027(&mut self, i: usize, total: f64) -> Result<(), String> {
        let t = self.teams.get_mut(&self.robots[i].team).unwrap();
        if t.resources < total {
            return Err(format!("金币不足：需 {total:.0}，现有 {:.0}", t.resources));
        }
        t.resources -= total;
        self.radar.get_mut(&self.robots[i].team).unwrap().spent += total;
        Ok(())
    }
    pub(super) fn free_revive_rate_2027(&self, i:usize)->f64 {
        let team=&self.robots[i].team;
        let fast=self.contacted_zone_2027(i,"supply",Some(team))
            || self.bases[team].hp<n(&self.rules["respawn"],"fast_when_base_hp_below");
        if fast {n(&self.rules["respawn"],"fast_progress_per_s")}else{1.}
    }
    pub(super) fn instant_revive_price_2027(&self, i: usize) -> f64 {
        (self.time() / 60.0).ceil() * 80.0 + self.xp_level(i) as f64 * 20.0
    }
    fn instant_revive_order_2027(&mut self, i: usize, fee: f64) -> Result<f64, String> {
        if self.robots[i].alive {
            return Err("哨兵尚未战亡".into());
        }
        if !paid_revive_ready(self.time(), self.robots[i].death_time) {
            return Err("阵亡满 2 秒后才能买活".into());
        }
        let total = self.instant_revive_price_2027(i) + fee;
        self.charge_order_2027(i, total)?;
        self.respawn_2027(i, true);
        Ok(total)
    }
    pub(super) fn heal_cost_2027(&self) -> f64 {
        50.0 + (self.time() / 60.0 * 20.0).ceil()
    }
    fn heal_order_2027(&mut self, i: usize, fee: f64) -> Result<f64, String> {
        let r = &self.robots[i];
        if !r.alive {
            return Err("已阵亡：无法兑换血量".into());
        }
        if r.pending_heal.is_some() {
            return Err("血量已在运送途中（6 秒送达）".into());
        }
        if !self.disengaged_2027(i) {
            return Err("远程补给需脱离交战 6 秒".into());
        }
        let now = self.time();
        let cost = self.heal_cost_2027();
        self.charge_order_2027(i, cost + fee)?;
        self.robots[i].pending_heal = Some(now + 6.0);
        self.event("remote_heal_ordered", json!({"robot":self.robots[i].id,"cost":cost,"due":now + 6.0}));
        Ok(cost + fee)
    }
    fn supply_heal_rate(&self, i: usize) -> f64 {
        let r = &self.robots[i];
        let h = &self.rules["heal"];
        let base = if self.time() >= n(h, "late_start_s") && self.disengaged_2027(i) {
            n(h, "late_disengaged_supply_ratio_per_s")
        } else {
            n(h, "supply_ratio_per_s")
        };
        base * self.logistics(&r.team)
    }
    fn on_controlled_outpost(&self, i: usize) -> bool {
        let r = &self.robots[i];
        ["red", "blue"].iter().any(|owner| {
            self.fully_controls(&format!("{owner}_outpost"), &r.team) && self.contacted_zone_2027(i, "outpost", Some(owner))
        })
    }
    pub(super) fn disengaged_2027(&self, i: usize) -> bool {
        let r = &self.robots[i];
        r.alive && self.time() - r.last_shot_time >= 6.0 - 1e-8 && self.time() - r.last_damage_time >= 6.0 - 1e-8
    }
    /// Posture effect values: (cooling multiplier, cooling ratio, power ratio, power multiplier,
    /// fixed power, defense, vulnerability, no heat).
    fn posture_effect(&self, r: &Robot) -> Option<&Value> {
        if r.role != "sentry" || r.posture.is_empty() {
            return None;
        }
        let k = POSTURES.iter().position(|p| *p == r.posture)?;
        let decay = n(&self.rules["sentry"]["posture"], "decay_after_s");
        let state = if r.posture_enhanced { "enhanced" } else if r.posture_time[k] > decay + 1e-8 { "decayed" } else { "normal" };
        Some(&self.rules["sentry"]["posture"][&r.posture][state])
    }
    /// Buffer energy ceiling (rulebook p.67): the power settlement drains into this reserve and a
    /// destroyed chassis is reset back to it.
    fn buffer_capacity_2027(&self) -> f64 {
        n(&self.rules["power"], "buffer_capacity_j")
    }
    pub(super) fn settle_heat_power_2027(&mut self, i: usize) {
        let now = self.time();
        let r = &self.robots[i];
        let capacity = self.buffer_capacity_2027();
        let p = self.posture_effect(r).unwrap_or(&Value::Null);
        let no_heat = p["no_heat"] == true;
        // Same-kind gains take the maximum; posture reductions multiply afterwards.
        let mut cooling = (r.cooling_rate * r.cooling_multiplier).max(r.cooling_rate + r.cooling_bonus);
        if p["cooling_ratio"].is_number() {
            cooling *= n(p, "cooling_ratio");
        }
        let actor = &mut self.robots[i];
        actor.heat = (actor.heat - cooling * 0.1).max(0.0);
        if no_heat {
            actor.heat = 0.0;
        }
        if actor.overheated && actor.heat <= 1e-8 && !actor.heat_permanent_lock {
            actor.overheated = false;
        }
        let clearing = actor.role == "heavy" && !actor.red_card
            && actor.assembly_clear_until.is_some_and(|until| active_until(until, now));
        if !actor.alive && !clearing {
            return;
        }
        let limit = actor.power_limit;
        actor.power_w = if active_until(actor.power_cutoff_until, now) { 0.0 } else { actor.power_w };
        let supply = if physics::balance_model(2027, actor.design_slot()) {
            self.physics.as_mut().and_then(|world| world.balance_supply(i)).unwrap_or(actor.power_w)
        } else {
            actor.power_w
        };
        actor.buffer_energy_j = (actor.buffer_energy_j - (supply - limit) * 0.1).clamp(0.0, capacity);
        if actor.buffer_energy_j <= 0.0 && supply > limit {
            actor.power_cutoff_until = now + 5.0;
            actor.power_w = 0.0;
        }
    }
    /// Effective chassis power limit for physics: base, revive boost, sentry posture.
    fn power_limit_2027(&self, i: usize) -> f64 {
        let r = &self.robots[i];
        let now = self.time();
        let base = match r.role.as_str() {
            "heavy" => n(&self.rules["heavy"]["stages"][self.heavy_stage(i)], "power_w"),
            "infantry" => n(&self.rules["profiles"]["infantry_chassis"][&r.chassis_profile][(r.level.clamp(1, 10) - 1) as usize], "power_w"),
            "sentry" => n(&self.rules["sentry"][&r.sentry_mode], "power_w"),
            _ => 0.0,
        };
        let mut multiplier = 1.0_f64;
        if active_until(r.power_boost_until, now) {
            multiplier = multiplier.max(n(&self.rules["respawn"], "instant_power_multiplier"));
        }
        let p = self.posture_effect(r).unwrap_or(&Value::Null);
        if p["power_multiplier"].is_number() {
            multiplier = multiplier.max(n(p, "power_multiplier"));
        }
        // The revive boost doubles the chassis ceiling but never past the absolute 200 W cap.
        let mut limit = (base * multiplier).min(n(&self.rules["power"], "absolute_cap_w"));
        if p["power_w"].is_number() {
            limit = n(p, "power_w");
        }
        if p["power_ratio"].is_number() {
            limit *= n(p, "power_ratio");
        }
        limit.round()
    }
    /// Rulebook p.74: bar length = 10 + (420 − remaining)/10 + 20 × paid revives, rounded, then
    /// stretched by the team's logistics factor λ. In a full-length match the elapsed time *is*
    /// 420 − remaining; shortened practice matches keep the elapsed value so the bar never grows
    /// past the match they are running.
    fn revive_bar_2027(&self, i: usize) -> f64 {
        let b = &self.rules["respawn"];
        let elapsed = self.time().max(0.0);
        (n(b, "progress_base")
            + elapsed / n(b, "elapsed_divisor")
            + n(b, "instant_purchase_progress_penalty") * self.robots[i].instant_revives as f64)
            .round()
            / self.logistics(&self.robots[i].team)
    }
    pub(super) fn respawn_2027(&mut self, i: usize, instant: bool) {
        self.reset_radar_streak(i);
        let now = self.time();
        let capacity = self.buffer_capacity_2027();
        let b = self.rules["respawn"].clone();
        let cost = if instant { self.instant_revive_price_2027(i) } else { 0.0 };
        let r = &mut self.robots[i];
        r.alive = true;
        r.dead_shots = 0;
        r.assembly_clear_until = None;
        // Local training can set a ground robot's maximum as low as 1 HP.
        r.hp = (r.max_hp * n(&b, if instant { "instant_hp_ratio" } else { "normal_hp_ratio" })).round().max(1.0);
        r.weak = true;
        r.weak_until = instant.then_some(now + n(&b, "instant_invulnerability_s"));
        r.invulnerable_until = now + if instant { n(&b, "instant_invulnerability_s") } else { n(&b, "normal_invulnerability_s") };
        r.invulnerable = true;
        r.shield = r.invulnerable_until - now;
        r.respawn_progress = 0.0;
        r.respawned_at = now;
        r.heat = 0.0;
        r.overheated = r.heat_permanent_lock;
        r.buffer_energy_j = capacity;
        r.zone_contacts.clear();
        r.crossing_buffs.clear();
        if instant {
            r.instant_revives += 1;
            r.power_boost_until = now + n(&b, "instant_power_duration_s");
        }
        self.event("respawn", json!({"robot":self.robots[i].id,"team":self.robots[i].team,"instant":instant,"weak":true,
            "cost":cost,"hp":self.robots[i].hp,"max_hp":self.robots[i].max_hp}));
    }
    fn rpc_error_2027(&mut self, i: usize, message: &str) {
        self.event("invalid_action", json!({"robot":self.robots[i].id,"reason":message}));
    }
    pub(super) fn can_local_buy_2027(&self, i: usize, by_commander: bool) -> bool {
        let r = &self.robots[i];
        !r.weak
            && ((self.base_buffs_enabled(&r.team) && self.contacted_zone_2027(i, "base", Some(&r.team)))
                || self.contacted_zone_2027(i, "supply", Some(&r.team))
                || (!by_commander && self.contacted_zone_2027(i, "high_point", Some(&r.team)))
                || ["red", "blue"].iter().any(|owner| self.fully_controls(&format!("{owner}_outpost"), &r.team)
                    && self.contacted_zone_2027(i, "outpost", Some(owner))))
    }
    /// The RFID receiver is mounted under the chassis at its design ground clearance.
    /// Construction manual 3.8.2 gives a 100 mm (+/-5%) effective detection distance.
    /// Explicit tunnel card planes prevent a robot on the roof detecting the card below it.
    fn card_receiver_2027(&self, i: usize) -> [f64; 3] {
        let r = &self.robots[i];
        let design = &self.robot_models[&r.design_slot().to_string()];
        // Use the moving chassis underside. The ECUST deck itself is
        // 116 mm up in balance but its 17 mm support rollers sit 63 mm
        // below its datum. Keep the receiver between their lower edges.
        let mount = if matches!(r.design_slot(),2734|2735|2738) {
            let pose=super::physics::folding_infantry::pose(r.design_slot(),r.transform_progress);
            pose[1] - match r.design_slot() {
                2735 => (0.063 + 0.017) * pose[2].cos(),
                // TCR4Leg FI02 bottom face: seat, standoff and reader thickness
                // below the moving deck (frontend/src/robotSignals.ts).
                2738 => 0.0735 + 0.001 + 0.0178,
                _ => 0.049,
            }
        } else {n(design, "ground_clearance_m")};
        let [qx, qy, qz, qw] = r.quaternion;
        [
            r.x + mount * 2.0 * (qx * qz + qw * qy),
            r.y + mount * 2.0 * (qy * qz - qw * qx),
            r.z + mount * (1.0 - 2.0 * (qx * qx + qy * qy)),
        ]
    }
    pub(super) fn card_contact_2027(&self, i: usize, zone: &Zone) -> bool {
        self.robots[i].role != "aerial" && !self.robots[i].main_offline() && self.card_contact_at_2027(self.card_receiver_2027(i), zone)
    }
    fn card_contact_at_2027(&self, receiver: [f64; 3], zone: &Zone) -> bool {
        let within = if zone.polygon.is_empty() {
            dist(receiver[0], receiver[1], zone.x, zone.y) <= zone.radius
        } else {
            point_in_polygon(receiver[0], receiver[1], &zone.polygon)
        };
        if !within {
            return false;
        }
        let card_z = zone.card_z_m.map(|z| {
            // Cards follow the tilted floor, including across their finite footprint.
            let slope = self.court.floor_slope_deg.to_radians().tan();
            let substrate = |y: f64| y.min(self.court.height - y).max(0.0) * slope;
            z + substrate(receiver[1]) - substrate(zone.y)
        }).unwrap_or_else(|| height_at(&self.court, receiver[0], receiver[1]));
        (receiver[2] - card_z).abs() <= 0.100 * 1.05 + 1e-8
    }
    pub(super) fn raw_zone_2027(&self, i: usize, kind: &str, owner: Option<&str>) -> bool {
        self.court.zones.iter().any(|z| {
            z.kind == kind
                && owner.map(|o| z.owner.as_deref() == Some(o)).unwrap_or(true)
                && self.card_contact_2027(i, z)
        })
    }
    pub(super) fn contacted_zone_2027(&self, i: usize, kind: &str, owner: Option<&str>) -> bool {
        let r = &self.robots[i];
        let release = n(&self.rules["buffs"], "release_delay_s");
        self.court.zones.iter().any(|z| {
            z.kind == kind
                && owner.map(|o| z.owner.as_deref() == Some(o)).unwrap_or(true)
                && (r.zone_contacts.get(&z.id).map(|t| if self.is_rmul() { self.time() - t < release - 1e-8 } else { self.time() - t <= release + 1e-8 }).unwrap_or(false)
                    || self.card_contact_2027(i, z))
        })
    }
    fn ammo_order_2027(&mut self, i: usize, order: &Value, commander_fee: Option<f64>) -> Result<f64, String> {
        let r = &self.robots[i];
        let kind = match r.role.as_str() {
            "heavy" if r.alive => "42mm",
            "infantry" | "sentry" if r.alive => "17mm",
            _ => return Err("该型号不能购买弹药".into()),
        };
        let remote = order["remote"].as_bool().unwrap_or(false);
        if remote && !self.disengaged_2027(i) {
            return Err("远程补给需脱离交战 6 秒".into());
        }
        if !remote && !self.can_local_buy_2027(i, commander_fee.is_some()) {
            return Err(if commander_fee.is_some() {
                "指挥手购弹需在本方基地、补给区或已完全控制的前哨站内"
            } else {
                "需在本方基地 / 补给区 / 制高点或已完全控制的前哨站内"
            }.into());
        }
        let v = &self.rules["economy"]["ammo"][kind];
        let batch = n(v, if remote { "remote_batch" } else { "local_batch" }) as u32;
        // Tables 5-8/5-9. An omitted amount buys one batch.
        let amount = match order.get("amount") {
            None => batch,
            Some(q) => q.as_u64().and_then(|q| u32::try_from(q).ok()).unwrap_or(0),
        };
        if !order.is_object() || amount == 0 || batch == 0 || amount % batch != 0 {
            return Err(format!("{} 弹每批 {} 发，请按整批兑换", kind, batch));
        }
        let purchased = if kind == "42mm" { self.teams[&r.team].purchased_42 } else { self.teams[&r.team].purchased_17 };
        let cap = n(v, "team_purchase_cap") as u32;
        if amount > cap.saturating_sub(purchased) {
            return Err(format!("本队 {} 弹购买量已达上限（{}/{}）", kind, purchased, cap));
        }
        let cost = (amount / batch) as f64 * n(v, if remote { "remote_cost" } else { "local_cost" });
        let total = cost + commander_fee.unwrap_or_default();
        self.charge_order_2027(i, total)?;
        let t = self.teams.get_mut(&self.robots[i].team).unwrap();
        if kind == "42mm" { t.purchased_42 += amount } else { t.purchased_17 += amount }
        if remote {
            let due = self.time() + 6.0;
            self.robots[i].pending_ammo.push((due, amount));
        } else {
            self.robots[i].ammo += amount;
        }
        self.event("ammo_purchase", json!({"robot":self.robots[i].id,"amount":amount,"cost":cost,"remote":remote}));
        Ok(total)
    }
    fn rulebook_rpc_2027(&mut self, i: usize, rpc: &Value) {
        let r = self.robots[i].clone();
        if r.red_card {
            return;
        }
        let team = r.team.clone();
        if r.role == "aerial" {
            if rpc.get("drones").is_some() && !rpc["drones"].is_object() {
                self.rpc_error_2027(i, "drones must map drone index to a command");
            }
            return;
        }
        if let Some(order) = rpc.get("buy_ammo") {
            if let Err(reason) = self.ammo_order_2027(i, order, None) {
                self.event("ammo_refused", json!({"robot":r.id,"reason":reason}));
            }
        }
        if r.role == "sentry" {
            self.posture_rpc(i, rpc);
        }
        if r.role == "heavy" && (r.initializing_launcher() || rpc["install_launcher"] == true) {
            self.install_launcher(i);
        } else if r.role == "heavy" && self.robots[i].launcher == "installing" {
            self.pause_launcher_install(i);
        }
        self.request_pickup(i, rpc);
        self.assembly_rpc_2027(i, rpc);
        if rpc.get("rune_start").and_then(Value::as_bool) == Some(true)
            && ["infantry", "sentry"].contains(&r.role.as_str())
            && r.alive
            && !r.weak
        {
            self.start_rune_2027(&team);
        }
    }
    fn posture_rpc(&mut self, i: usize, rpc: &Value) {
        if rpc.get("posture").is_none() && rpc.get("posture_enhanced").is_none() {
            return;
        }
        if rpc.get("posture").is_some() && !rpc["posture"].as_str().is_some_and(|p| POSTURES.contains(&p)) {
            self.rpc_error_2027(i, "posture must be attack, defense or move");
            return;
        }
        let _ = self.posture_order_2027(i, rpc, None);
    }
    fn posture_order_2027(&mut self, i: usize, rpc: &Value, commander_fee: Option<f64>) -> Result<f64, String> {
        let now = self.time();
        let r = &self.robots[i];
        let next = rpc["posture"].as_str().unwrap_or(&r.posture).to_owned();
        let k = POSTURES.iter().position(|p| *p == next).ok_or("姿态无效")?;
        let enhanced = rpc.get("posture_enhanced").and_then(Value::as_bool);
        let budget = n(&self.rules["sentry"]["posture"], "enhanced_budget_s");
        let available = r.posture_enhanced_time[k] < budget - 1e-8;
        if commander_fee.is_some() && enhanced == Some(true) && !available {
            return Err("该强化姿态本局时长已用完".into());
        }
        let next_enhanced = enhanced.unwrap_or(r.posture_enhanced && next == r.posture) && available;
        if !r.alive || (next == r.posture && next_enhanced == r.posture_enhanced) {
            return Err("当前无法切换或已处于该姿态".into());
        }
        if now + 1e-8 < r.posture_ready_at {
            return Err("姿态切换冷却中".into());
        }
        let fee = commander_fee.unwrap_or_default();
        self.charge_order_2027(i, fee)?;
        let actor = &mut self.robots[i];
        actor.posture = next.clone();
        actor.posture_enhanced = next_enhanced;
        actor.posture_ready_at = now + n(&self.rules["sentry"]["posture"], "switch_cooldown_s");
        self.event("posture", json!({"robot":self.robots[i].id,"team":self.robots[i].team,"posture":next,"enhanced":next_enhanced}));
        Ok(fee)
    }
    pub(super) fn workbench_docked(&self, i: usize) -> bool {
        let r = &self.robots[i];
        let tol = &self.sim["launcher_install"];
        self.court.zones.iter().any(|z| {
            z.kind == "workbench" && z.owner.as_deref() == Some(&r.team) && dist(r.x, r.y, z.x, z.y) <= n(tol, "dock_radius_m").max(z.radius)
        }) && r.vx.hypot(r.vy) <= n(tol, "max_speed_mps").max(0.01) + 1e-9
    }
    /// What an abandoned install falls back to: the team's unlock state, so cancelling early does not
    /// quietly hand out the rules' 42 mm unlock.
    fn launcher_idle_state(&self, i: usize) -> String {
        let team = self.robots[i].team.clone();
        let unlocked = self
            .teams
            .get(&team)
            .map(|t| {
                t.completed_difficulties.contains(&3)
                    || t.launcher_unlock_s.map_or(true, |s| self.time() + 1e-8 >= s)
            })
            .unwrap_or(true);
        if unlocked { "unlocked".into() } else { "locked".into() }
    }
    /// True once the team has earned the 42 mm: difficulty 3, or 300 - M/50 - 2N/3 seconds.
    fn launcher_unlocked(&self, team: &str) -> bool {
        self.teams
            .get(team)
            .map(|t| {
                t.completed_difficulties.contains(&3)
                    || t.launcher_unlock_s.map_or(true, |s| self.time() + 1e-8 >= s)
            })
            .unwrap_or(true)
    }
    pub(super) fn pause_launcher_install(&mut self, i: usize) {
        const ARM_RELEASED: f64 = 1.0 / 3.0;
        if self.robots[i].initializing_launcher() { return; }
        let idle = if self.is_rmul() { "unlocked".into() } else { self.launcher_idle_state(i) };
        let r = &mut self.robots[i];
        r.launcher = idle;
        r.launcher_progress = if r.design_slot() == 2711 && r.launcher_progress >= ARM_RELEASED {
            ARM_RELEASED
        } else {
            0.0
        };
    }
    pub(super) fn install_launcher(&mut self, i: usize) {
        let r = self.robots[i].clone();
        // Bolting the module on is allowed at any point in the match; whether it may *shoot* is what
        // the rules' unlock (difficulty 3 or 300 - M/50 - 2N/3 s) decides, in `fire_2027`.
        if !r.alive || r.weak || !["locked", "unlocked", "installing"].contains(&r.launcher.as_str()) {
            return;
        }
        if !r.initializing_launcher() && !self.workbench_docked(i) {
            if r.launcher == "installing" {
                self.pause_launcher_install(i);
            }
            return;
        }
        if let Some(cargo) = &mut self.robots[i].dual_cargo {
            if r.unit_pickup.is_some() || r.units_on_board() > 2 { return; }
            cargo.restow();
            self.robots[i].sync_bays();
        }
        let duration = self.robot_models[&r.design_slot().to_string()]["launcher_install_s"]
            .as_f64().unwrap_or(n(&self.sim["launcher_install"], "stationary_s")).max(0.5);
        let actor = &mut self.robots[i];
        actor.launcher = "installing".into();
        let sample = if actor.rmul.is_some() { DT } else { 0.1 };
        actor.launcher_progress = (actor.launcher_progress + sample / duration).min(1.0);
        // Snap the last sample of each installation stage to its exact boundary.
        if actor.design_slot() == 2711 {
            for boundary in [1.0 / 3.0, 2.0 / 3.0] {
                if (actor.launcher_progress - boundary).abs() < 1e-9 {
                    actor.launcher_progress = boundary;
                }
            }
        }
        if actor.design_slot() == 2712 && (actor.launcher_progress - 6.0 / 11.0).abs() < 1e-9 {
            actor.launcher_progress = 6.0 / 11.0;
        }
        if actor.launcher_progress >= 1.0 - 1e-9 {
            actor.launcher = "fitted".into();
            actor.launcher_progress = 1.0;
            self.event("launcher_fitted", json!({"robot":r.id,"team":r.team}));
            self.confirm_launcher_2027(i);
        }
    }
    // Mechanical fitting and referee confirmation are separate. An outage after
    // installation locks the barrel without granting another HP increase on reconnect.
    fn confirm_launcher_2027(&mut self, i: usize) {
        let r = &self.robots[i];
        if self.is_rmul() || r.launcher != "fitted" || !r.alive || r.main_offline()
            || r.speed_offline || !self.launcher_unlocked(&r.team) { return; }
        self.robots[i].launcher = "installed".into();
        self.apply_performance_2027(i, true);
        self.event("launcher_installed", json!({"robot":self.robots[i].id,"team":self.robots[i].team}));
    }
    fn update_launcher_unlocks(&mut self) {
        let now = self.time();
        for team in ["red", "blue"] {
            let other = opponent(team);
            let gap = self.bases[other].hp - self.bases[team].hp;
            let control_gap = self.teams[other].control.unwrap_or(0).saturating_sub(self.teams[team].control.unwrap_or(0)) as f64;
            let t = self.teams.get_mut(team).unwrap();
            let m = t.max_base_gap.unwrap_or(0.0).max(gap).max(0.0);
            let c = t.max_control_gap.unwrap_or(0.0).max(control_gap).max(0.0);
            t.max_base_gap = Some(m);
            t.max_control_gap = Some(c);
            t.launcher_unlock_s = Some(300.0 - m / 50.0 - 2.0 * c / 3.0);
            let low = t.base_lowest_hp.unwrap_or(f64::INFINITY).min(self.bases[team].hp);
            t.base_lowest_hp = Some(low);
            let unlocked = self.teams[team].completed_difficulties.contains(&3) || now + 1e-8 >= self.teams[team].launcher_unlock_s.unwrap();
            if unlocked {
                for k in 0..self.robots.len() {
                    if self.robots[k].team != team || self.robots[k].role != "heavy" { continue; }
                    if self.robots[k].launcher == "locked" {
                        self.robots[k].launcher = "unlocked".into();
                        self.event("launcher_unlocked", json!({"robot":self.robots[k].id,"team":team}));
                    }
                    self.confirm_launcher_2027(k);
                }
            }
        }
    }

    // ---- Buffs and zones --------------------------------------------------------------
    fn settle_fortress_holds_2027(&mut self, now: f64) {
        let f = &self.rules["buffs"]["fortress"];
        let retention = n(f, "enemy_timer_retention_s");
        let hold = n(f, "enemy_hold_to_open_base_s");
        for r in &mut self.robots {
            if now - r.fortress_last_contact > retention + 1e-8 {
                r.fortress_hold = 0.0;
            }
        }
        // P.107: the instant armor opens, every attacker loses the fortress
        // vulnerability. Resolve all holds before combining individual buffs.
        let mut openings = Vec::new();
        for zone in self.court.zones.iter().filter(|z| z.kind == "fortress") {
            let Some(owner) = zone.owner.as_deref() else { continue };
            let base = self.bases.get_mut(owner).unwrap();
            let occupants = &self.zones[&zone.id].occupants;
            if base.armor_open || occupants.is_empty() {
                continue;
            }
            for r in &mut self.robots {
                if r.team == owner || !occupants.contains(&r.id) {
                    continue;
                }
                let elapsed = (now - r.fortress_last_contact).max(0.0);
                if elapsed <= DT + 1e-8 {
                    r.fortress_hold += elapsed;
                }
                r.fortress_last_contact = now;
                if r.fortress_hold >= hold - 1e-8 {
                    base.armor_open = true;
                    openings.push(json!({"team":owner,"robot":r.id,"reason":"enemy_fortress"}));
                    break;
                }
            }
        }
        for payload in openings {
            self.event("base_armor_opened", payload);
        }
    }
    pub(super) fn update_buffs_2027(&mut self) {
        let now = self.time();
        let release = n(&self.rules["buffs"], "release_delay_s");
        let assembly_budget = n(&self.rules["buffs"], "assembly_invulnerability_budget_s");
        for i in 0..self.robots.len() {
            if self.robots[i].role == "aerial" || self.robots[i].main_offline() {
                self.robots[i].zone_contacts.clear();
                self.robots[i].last_raw_zones.clear();
                continue;
            }
            // Dead ground robots retain physical RFID contact for supply respawn speed,
            // but are excluded from card occupants and crossing rewards below.
            let receiver = self.card_receiver_2027(i);
            let cards: Vec<Zone> = self.court.zones.iter()
                .filter(|z| self.card_contact_at_2027(receiver, z)).cloned().collect();
            let raw: Vec<String> = cards.iter().map(|z| z.id.clone()).collect();
            // Detecting any other card interrupts a pending crossing, including a card
            // belonging to another crossing group. Check before awarding this frame.
            let interrupted: Vec<String> = self.robots[i].crossings.keys()
                .filter(|key| !key.contains(':') && cards.iter().any(|z| z.group.as_deref() != Some(key.as_str())))
                .cloned().collect();
            for group in interrupted {
                for key in [group.clone(), format!("{group}:order"), format!("{group}:path")] {
                    self.robots[i].crossings.remove(&key);
                }
            }
            for zone in &cards {
                let r = &mut self.robots[i];
                r.zone_contacts.insert(zone.id.clone(), now);
                if r.alive && !r.weak && !r.last_raw_zones.contains(&zone.id) {
                    if let (Some(group), Some(order)) = (&zone.group, zone.order) {
                        if cards.iter().all(|z| z.group.as_deref() == Some(group.as_str())) {
                            let kind = zone.crossing.as_deref().unwrap_or(&zone.kind);
                            self.process_crossing_2027(i, group, order, kind);
                        }
                    }
                    if zone.kind == "high_point" && zone.owner.as_deref() == Some(&self.robots[i].team)
                        && !self.robots[i].crossing_firsts.iter().any(|s| s == "high_point")
                    {
                        self.robots[i].crossing_firsts.push("high_point".into());
                        self.gain_xp_2027(i, n(&self.rules["experience"], "terrain_first_xp"));
                    }
                }
            }
            self.robots[i].last_raw_zones = raw;
            self.robots[i].zone_contacts.retain(|_, time| now - *time <= release + 1e-8);
            let r = &self.robots[i];
            if !r.alive || !r.weak || r.weak_until.map(|until| now + 1e-8 < until).unwrap_or(false) {
                continue;
            }
            let clears = (self.base_buffs_enabled(&r.team) && self.contacted_zone_2027(i, "base", Some(&r.team)))
                || self.contacted_zone_2027(i, "supply", Some(&r.team))
                || ["red", "blue"].iter().any(|o| self.fully_controls(&format!("{o}_outpost"), &r.team) && self.contacted_zone_2027(i, "outpost", Some(o)));
            if clears {
                let actor = &mut self.robots[i];
                actor.weak = false;
                actor.weak_until = None;
                // Respawn protection then ends, but not before 10 s after the respawn.
                let floor = (actor.respawned_at + n(&self.rules["respawn"], "weak_clear_invulnerability_min_s")).max(now);
                actor.invulnerable_until = actor.invulnerable_until.min(floor);
            }
        }
        // Both teams can activate the same central card. Fortress cards take one own robot.
        for z in &self.court.zones {
            let candidates: Vec<usize> = self.robots.iter().enumerate()
                .filter(|(_, r)| r.role != "aerial" && r.alive && !r.weak && r.zone_contacts.contains_key(&z.id))
                .map(|(i, _)| i).collect();
            let mut occupants: Vec<String> = Vec::new();
            let contested = candidates.iter().any(|i| self.robots[*i].team == "red") && candidates.iter().any(|i| self.robots[*i].team == "blue");
            let owner = if z.kind == "central" {
                Some(if contested { "neutral".into() } else {
                    candidates.first().map(|&i| self.robots[i].team.clone()).unwrap_or_else(|| "neutral".into())
                })
            } else { z.owner.clone() };
            for i in &candidates {
                let r = &self.robots[*i];
                let own = z.owner.as_deref() == Some(&r.team);
                let permitted = match z.kind.as_str() {
                    "supply" | "high_point" | "resource" | "workbench" => own,
                    "assembly" => own && r.role == "heavy",
                    "base" | "outpost" => true,
                    "fortress" => {
                        let o = z.owner.as_deref().unwrap_or("red");
                        if own { self.fortress_active(o) } else {
                            self.enemy_fortress_allowed(&r.team, o) || self.enemy_fortress_hold_ongoing(*i, o)
                        }
                    }
                    _ => true,
                };
                if permitted {
                    occupants.push(r.id.clone());
                }
            }
            if z.kind == "fortress" {
                if let Some(o) = &z.owner {
                    let mut own: Vec<String> = occupants.iter().filter(|id| id.starts_with(&format!("{o}-"))).cloned().collect();
                    own.sort();
                    // The first own robot keeps the card while it stays on it.
                    let previous = self.zones[&z.id].occupants.iter().find(|id| own.contains(id)).cloned();
                    let keep = previous.or_else(|| own.first().cloned());
                    occupants.retain(|id| !id.starts_with(&format!("{o}-")) || Some(id) == keep.as_ref());
                }
            }
            let state = self.zones.get_mut(&z.id).unwrap();
            state.owner = owner;
            state.progress = if occupants.is_empty() { 0.0 } else { 1.0 };
            state.contested = contested;
            state.occupants = occupants;
        }
        if self.micro_time > 0.0 {
            self.score_control_2027();
        }
        self.update_positions();
        self.settle_fortress_holds_2027(now);
        // Pp.109-110: finish this frame's posture time before publishing its effects.
        // The initial, pre-physics snapshot has zero elapsed time.
        if self.micro_time > 0.0 {
            let budget = n(&self.rules["sentry"]["posture"], "enhanced_budget_s");
            for r in self.robots.iter_mut().filter(|r| r.role == "sentry" && r.alive) {
                if let Some(k) = POSTURES.iter().position(|p| *p == r.posture) {
                    r.posture_time[k] += DT;
                    if r.posture_enhanced {
                        r.posture_enhanced_time[k] += DT;
                        if r.posture_enhanced_time[k] >= budget - 1e-8 {
                            r.posture_enhanced_time[k] = budget;
                            r.posture_enhanced = false;
                        }
                    }
                }
            }
        }
        // Compose each robot's buffs: same kinds take the maximum (5.6.4.1).
        for i in 0..self.robots.len() {
            self.robots[i].crossing_buffs.retain(|_, until| *until > now + 1e-8);
            let r = &self.robots[i];
            let team = &r.team;
            let mut spent = r.assembly_invulnerable_spent;
            let rune = &self.runes[team];
            let mut defense = self.teams[team].tech_defense;
            let (mut attack, mut cooling, mut extra, mut vuln) = (1.0_f64, 1.0_f64, 0.0_f64, self.radar_vulnerability(r));
            if self.rune_enabled(team) {
                defense = defense.max(rune.defense);
                attack = attack.max(rune.attack);
                cooling = cooling.max(rune.cooling);
            }
            if r.role == "heavy" && now < n(&self.rules["heavy"], "early_defense_until_s") && r.launcher != "installed" {
                defense = defense.max(n(&self.rules["heavy"], "early_defense"));
            }
            if self.crossing_enabled(r,false) && active_until(r.crossing_defense_until, now) {
                defense = defense.max(r.crossing_defense);
            }
            if self.crossing_enabled(r,true) && r.crossing_buffs.contains_key("tunnel_through") {
                cooling = cooling.max(n(&self.rules["buffs"]["crossings"]["tunnel_through"], "cooling_multiplier"));
            }
            if let Some(p) = self.posture_effect(r) {
                defense = defense.max(n(p, "defense"));
                vuln = vuln.max(n(p, "vulnerability"));
                if p["cooling_multiplier"].is_number() {
                    cooling = cooling.max(n(p, "cooling_multiplier"));
                }
            }
            if r.alive && !r.weak && r.role != "aerial" {
                for zone in &self.court.zones {
                    if !self.zones[&zone.id].occupants.contains(&r.id) {
                        continue;
                    }
                    let own = zone.owner.as_ref() == Some(team);
                    match zone.kind.as_str() {
                        "base" if own && self.base_buffs_enabled(team) => defense = defense.max(n(&self.rules["buffs"], "base_defense")),
                        "high_point" if own => defense = defense.max(n(&self.rules["buffs"], "high_point_defense")),
                        "central" => defense = defense.max(n(&self.rules["buffs"], "central_defense")),
                        "assembly" if self.assembly_active_for(team) => {
                            // §5.6.4.7 counts active time across visits, once per frame.
                            spent = (r.assembly_invulnerable_spent + DT).min(assembly_budget);
                        }
                        "fortress" => {
                            let o = zone.owner.as_deref().unwrap();
                            let f = &self.rules["buffs"]["fortress"];
                            if own {
                                defense = defense.max(n(f, "own_defense"));
                                let drop = (self.bases[team].max_hp - self.teams[team].base_lowest_hp.unwrap_or(self.bases[team].hp)).max(0.0);
                                extra = extra.max((drop / 80.0).floor().min(75.0));
                                let cap = (100.0 + (drop / 15.0).floor()).min(500.0) as u32;
                                let t = self.teams.get_mut(team).unwrap();
                                if cap > t.fortress_capacity {
                                    t.fortress_ammo += cap - t.fortress_capacity;
                                }
                                t.fortress_capacity = cap;
                                t.fortress_ammo = t.fortress_ammo.min(cap);
                            } else if !self.bases[o].armor_open {
                                vuln = vuln.max(n(f, "enemy_vulnerability"));
                            }
                        }
                        _ => {}
                    }
                }
            }
            let limit = if r.alive { self.power_limit_2027(i) } else { r.power_limit };
            self.robots[i].assembly_invulnerable_spent = spent;
            let inv = self.robot_invulnerable_2027(i);
            let actor = &mut self.robots[i];
            actor.attack_multiplier = attack;
            actor.defense_buff = defense;
            actor.vulnerability = vuln;
            actor.cooling_multiplier = cooling;
            actor.cooling_bonus = extra;
            actor.invulnerable = inv;
            actor.power_limit = limit;
            if physics::balance_model(2027, actor.design_slot()) {
                actor.speed_reference_mps = physics::balance_speed(limit,&self.robot_models[&actor.design_slot().to_string()]);
            }
            actor.shield = if inv { (actor.invulnerable_until - now).max(0.05) } else { 0.0 };
        }
    }
    pub(super) fn assembly_active_for(&self, team: &str) -> bool {
        ["unloading", "moving", "inserting"].contains(&self.assemblies[team].stage.as_str())
    }
    fn assembling_on_card_2027(&self, i: usize) -> bool {
        let r = &self.robots[i];
        r.role == "heavy" && self.assembly_active_for(&r.team)
            && self.contacted_zone_2027(i, "assembly", Some(&r.team))
    }
    pub(super) fn robot_invulnerable_2027(&self, i: usize) -> bool {
        let r = &self.robots[i];
        if !r.alive {
            return false;
        }
        if active_until(r.invulnerable_until, self.time()) {
            return true;
        }
        if self.is_rmul() {
            return r.role == "heavy" && r.launcher != "installed" && !r.rmul_offline()
                && self.contacted_zone_2027(i, "supply", Some(&r.team));
        }
        if r.role != "heavy" || r.weak {
            return false;
        }
        self.contacted_zone_2027(i, "supply", Some(&r.team))
            || (r.assembly_invulnerable_spent + 1e-8 < n(&self.rules["buffs"], "assembly_invulnerability_budget_s")
                && self.assembling_on_card_2027(i))
    }
    fn process_crossing_2027(&mut self, i: usize, group: &str, order: u32, kind: &str) {
        let now = self.time();
        let order_key = format!("{group}:order");
        let path_key = format!("{group}:path");
        let window = n(&self.rules["buffs"]["crossings"][if kind == "tunnel" { "tunnel_over" } else { kind }], "window_s");
        let previous = self.robots[i].crossings.get(group).copied();
        let previous_order = self.robots[i].crossings.get(&order_key).copied().map(|o| o as u32);
        let path = self.robots[i].crossings.get(&path_key).copied().unwrap_or(0.0) as u32;
        let fresh = previous.map(|t| now - t <= window + 1e-8).unwrap_or(false);
        let mut completed: Option<String> = None;
        if kind == "tunnel" {
            // Tunnel cards: 0 and 2 are the ends, 1 lies under the roof (table 5-27).
            if order == 1 {
                if fresh && matches!(previous_order, Some(0) | Some(2)) {
                    self.robots[i].crossings.insert(path_key.clone(), 1.0);
                }
                return;
            }
            if fresh && previous_order.is_some() && previous_order != Some(order) && previous_order != Some(1) {
                completed = Some(if path == 1 { "tunnel_through".into() } else { "tunnel_over".into() });
            } else if fresh && previous_order == Some(1) {
                completed = Some("tunnel_through".into());
            }
            if completed.is_none() {
                self.robots[i].crossings.insert(group.into(), now);
                self.robots[i].crossings.insert(order_key, order as f64);
                self.robots[i].crossings.insert(path_key, 0.0);
                return;
            }
        } else {
            let complete = fresh && previous_order == Some(0) && order == 1;
            if !complete {
                if order == 0 {
                    self.robots[i].crossings.insert(group.into(), now);
                    self.robots[i].crossings.insert(order_key, 0.0);
                }
                return;
            }
            if kind == "road" && active_until(self.robots[i].road_cooldown_until, now) {
                return;
            }
            completed = Some(kind.into());
        }
        let buff = completed.unwrap();
        for key in [group.to_string(), order_key, path_key] {
            self.robots[i].crossings.remove(&key);
        }
        let v = self.rules["buffs"]["crossings"][&buff].clone();
        let duration = n(&v, "duration_s");
        // §5.6.4.5: through-tunnel cooling can trigger a combination but its
        // 120 s clock never supplies a defense duration. Use original durations.
        let profiles = &self.rules["buffs"]["crossings"];
        let r = &mut self.robots[i];
        let mut defense_duration = if v["defense"].is_number() { duration } else { 0.0 };
        let mut combined = false;
        for (kind, until) in &r.crossing_buffs {
            if kind == &buff || !active_until(*until, now) { continue; }
            combined = true;
            if profiles[kind]["defense"].is_number() {
                defense_duration = defense_duration.max(n(&profiles[kind], "duration_s"));
            }
        }
        r.crossing_buffs.insert(buff.clone(), now + duration);
        if combined && defense_duration > 0.0 {
            r.crossing_defense = n(&self.rules["buffs"], "different_crossing_defense");
            r.crossing_defense_until = now + defense_duration;
        } else if v["defense"].is_number() {
            if !active_until(r.crossing_defense_until, now) {
                r.crossing_defense = n(&v, "defense");
            }
            r.crossing_defense_until = r.crossing_defense_until.max(now + duration);
        }
        if buff == "road" {
            r.road_cooldown_until = now + n(&v, "cooldown_s");
        }
        let first_kind = if buff.starts_with("tunnel") { "tunnel".to_string() } else { buff.clone() };
        if !r.crossing_firsts.contains(&first_kind) {
            r.crossing_firsts.push(first_kind);
            self.gain_xp_2027(i, n(&self.rules["experience"], "terrain_first_xp"));
        }
        self.event("terrain_buff", json!({"robot":self.robots[i].id,"kind":buff}));
    }

    // ---- Firing, hits and damage ------------------------------------------------------
    fn impact_damage_2027(&self, p: &Projectile) -> f64 {
        if self.is_rmul() { return p.damage; }
        p.damage * self.robots.iter().find(|r| r.id == p.source).map_or(1.0, |r| r.attack_multiplier)
    }
    // Table 5-8: death/offline/overfire state latches, but inactivity and
    // packet loss have independent release conditions evaluated on impact.
    fn update_42_masks(&mut self) {
        let now = self.time();
        let grace = n(&self.rules["damage"], "heavy_dead_42_mask_s");
        for h in self.robots.iter_mut().filter(|r| r.role == "heavy") {
            if h.alive && !h.main_offline() && h.ammo > 0 {
                h.masked_42 = false;
            } else if (!h.alive && now - h.death_time >= grace - 1e-9)
                || h.offline_at.is_some_and(|t| now - t >= grace - 1e-9) {
                h.masked_42 = true;
            }
        }
    }
    fn heavy_42_enabled(&self, team: &str) -> bool {
        let now = self.time();
        if self.is_rmul() { return self.heavy_enabled_rmul(team); }
        self.robots.iter().filter(|r| r.team == team && r.role == "heavy").any(|h| {
            !h.masked_42 && h.launcher_loss_percent < n(&self.rules["damage"], "launcher_loss_percent")
                && h.offline_at.is_none_or(|t| now - t < n(&self.rules["damage"], "heavy_dead_42_mask_s") - 1e-9)
                && now - h.last_shot_time < n(&self.rules["damage"], "heavy_idle_42_mask_s") - 1e-9
                && (h.alive || now - h.death_time < n(&self.rules["damage"], "heavy_dead_42_mask_s") - 1e-9)
        })
    }
    // Return the mount request separately from the round available to fire.
    // The dual mount can stay raised while waiting for the next reload.
    pub(super) fn launcher_order_2027(&self, i: usize, a: &Action, now: f64) -> (bool, Option<u32>) {
        let r = &self.robots[i];
        let tracking = r.dual_launcher.is_some() && a.rpc["track_launcher"] == true;
        if !(a.fire || tracking) || (r.cooldown > 1e-8 && r.dual_launcher.is_none()) { return (false, None); }
        // Fitting the module early does not bypass the difficulty 3 or timer unlock.
        let launcher_ready = r.role != "heavy"
            || ((r.launcher == "installed" || (self.is_rmul() && r.launcher == "fitted"))
                && self.launcher_unlocked(&r.team));
        if !r.alive || r.red_card || r.role == "aerial" || r.weak || !launcher_ready || r.main_offline() || r.launcher_fault
            || r.overspeed_permanent_lock || active_until(r.overspeed_lock_until, now) || r.overheated || r.heat_permanent_lock
            || (r.transform_allowed && r.transform_progress > 1e-8 && r.transform_progress < 1.0 - 1e-8)
            || self.assembling_on_card_2027(i) { return (false, None); }
        if !a.fire { return (tracking, None); }
        if self.is_rmul() { return (tracking || r.ammo > 0, (r.ammo > 0).then_some(0)); }
        // Zero reserve spends one onboard round. None never spends either source.
        let per_shot = if is_42(&r.role) { n(&self.rules["buffs"]["fortress"], "heavy_reserve_per_42mm") as u32 } else { 1 };
        if self.fortress_active(&r.team)
            && self.zones.get(&format!("{}_fortress", r.team)).is_some_and(|z| z.occupants.contains(&r.id))
            && self.teams[&r.team].fortress_ammo >= per_shot {
            (true, Some(per_shot))
        } else {
            (tracking || r.ammo > 0, (r.ammo > 0).then_some(0))
        }
    }
    pub(super) fn fire_2027(&mut self, actions: &[Action]) {
        let now = self.time();
        for i in 0..self.robots.len() {
            let r = &self.robots[i];
            let a = &actions[i];
            let (deploy, loaded) = self.launcher_order_2027(i, a, now);
            if let Some(mut mount) = r.dual_launcher {
                let design = &self.robot_models[&r.design_slot().to_string()];
                mount.step(r, a, design, deploy);
                self.robots[i].dual_launcher = Some(mount);
                // Emit at a published pose. That same frame drives the GLB,
                // the projectile, the muzzle flash and the audio event.
                if !mount.ready || (self.micro_time > 0. && self.micro_time + 1e-9 < DT) { continue; }
            }
            let r = &self.robots[i];
            let Some(reserve) = loaded else { continue };
            if !a.fire || r.cooldown > 1e-8 { continue; }
            // The camera, target or cover can move during the six physics steps.
            if let Some(lock)=a.rpc.get("plate_lock") {
                if !self.plate_lock_visible(r,lock) {continue;}
            }
            // RMUL §§3.3.1, 3.3.6 count every detected shot. In particular the
            // confirmation round consumes heat and is subject to speed checks.
            if self.is_rmul() && r.launcher == "fitted" {
                self.robots[i].launcher = "installed".into();
                self.apply_performance_2027(i, true);
                self.event("launcher_installed", json!({"robot":self.robots[i].id,"team":self.robots[i].team}));
            }
            let r = &self.robots[i];
            // A held input or a cached AI order can span multiple physics steps.
            // Recheck the live barrel at emission, before consuming any ammo.
            // Keep ordinary rulebook matches and their overheat penalties intact.
            let no_heat = self.posture_effect(r).is_some_and(|p| p["no_heat"] == true);
            if self.player_field && !no_heat
                && r.heat + self.specs[&r.role].heat_per_shot > r.max_heat {
                continue;
            }
            let heavy = is_42(&r.role);
            // While the legs pitch, the commanded world angle and actual bore
            // can diverge between player frames. Wait for the servo to catch
            // up within half a small plate before spending a round.
            if matches!(r.design_slot(),305|2771) {
                if let Some(range)=a.rpc["assist_range"].as_f64() {
                    let (_,actual)=physics::muzzle(r);
                    let yaw=a.aim.unwrap_or(r.aim);
                    let desired=[yaw.cos()*a.pitch.cos(),yaw.sin()*a.pitch.cos(),a.pitch.sin()];
                    let error=actual.iter().zip(desired).map(|(x,y)|(x-y).powi(2)).sum::<f64>();
                    if error*range*range>(physics::SMALL_ARMOR_MM[1]/2000.).powi(2) {continue;}
                }
            }
            if let Some(target) = a.rpc.get("rune_target") {
                // Check the physical muzzle after slew. Even a held input or
                // multiple physics substeps can spend a click only once.
                if target["last_shot_time"].as_f64() != Some(r.last_shot_time) {
                    continue;
                }
                let (_, actual) = physics::muzzle(r);
                let yaw = a.aim.unwrap_or(r.aim);
                let desired = [yaw.cos()*a.pitch.cos(), yaw.sin()*a.pitch.cos(), a.pitch.sin()];
                let error = actual.iter().zip(desired).map(|(x,y)| (x-y).powi(2)).sum::<f64>();
                if error > 0.002_f64.powi(2) {
                    continue;
                }
            }
            let r = r.clone();
            let design = &self.robot_models[&r.design_slot().to_string()];
            let spec = self.specs[&r.role].clone();
            let wheels = r.friction_wheels.or_else(|| design["friction_wheels"].as_u64()).unwrap_or(2);
            let speed = design["muzzle_speed_mps"].as_f64().unwrap_or(spec.projectile_speed);
            let caliber = if heavy { "42mm" } else { "17mm" };
            let limit = n(&self.rules["projectiles"][caliber], "muzzle_limit_mps");
            let penalty = self.overspeed_penalty_2027(heavy, speed, limit);
            if reserve > 0 {
                self.teams.get_mut(&r.team).unwrap().fortress_ammo -= reserve;
            } else {
                self.robots[i].ammo -= 1;
            }
            self.robots[i].cooldown = design["trigger_interval_s"].as_f64().filter(|v| *v > 0.0).unwrap_or(spec.cooldown);
            // H01 indexes a sixth of a turn per round (HCFeedDisk, M2006 P36).
            if r.design_slot()==2711 {
                self.robots[i].cooldown=self.robots[i].cooldown.max(60./(500.*6.));
            }
            // Minimum work replenished by the flywheels, independent of the
            // chassis meter. The round mass matches the impact solver.
            let mass=if heavy {0.0445} else {0.0032};
            let shot_j=0.5*mass*speed*speed;
            self.robots[i].battery_remaining_wh=(r.battery_remaining_wh-shot_j/3600.).max(0.);
            self.robots[i].last_shot_time = now;
            if !no_heat {
                self.robots[i].heat += spec.heat_per_shot;
                let q2 = r.max_heat + if heavy { 200.0 } else { 100.0 };
                if self.robots[i].heat > q2 || (self.is_rmul() && self.robots[i].heat == q2) {
                    self.robots[i].heat_permanent_lock = true;
                    self.robots[i].overheated = true;
                } else if self.robots[i].heat > r.max_heat {
                    self.robots[i].overheated = true;
                    self.event("overheat", json!({"robot":r.id,"heat":self.robots[i].heat,"limit":r.max_heat}));
                }
            }
            if r.role == "infantry" && !self.is_rmul() {
                self.gain_xp_2027(i, n(&self.rules["experience"], "shot_xp_17"));
            }
            let (origin, direction) = physics::muzzle(&r);
            let direction = self.dispersed_shot_direction(direction, if heavy { "hero" } else { "infantry" }, wheels);
            self.projectiles.push(Projectile {
                id: self.next_projectile,
                source: r.id.clone(),
                team: r.team.clone(),
                role: r.role.clone(),
                x: origin[0],
                y: origin[1],
                z: origin[2],
                vx: direction[0] * speed + r.vx,
                vy: direction[1] * speed + r.vy,
                vz: direction[2] * speed + r.vz,
                remaining: 40.0,
                damage: if self.is_rmul() { spec.damage * r.attack_multiplier } else { spec.damage },
                radius: if heavy { 0.02125 } else { 0.0084 },
                deployed: false,
            });
            if let Some(armor) = &mut self.armor {
                armor.shot(&r.team);
            }
            self.next_projectile += 1;
            if let Some(seconds) = penalty {
                self.record_overspeed(i, speed, seconds);
            }
            let mass = if !heavy { 0.0032 } else if self.is_rmul() { 0.041 } else { 0.0445 };
            if let Some(world) = self.physics.as_mut() {
                world.recoil(i, rapier3d::na::Vector3::new(-direction[0] * speed * mass, -direction[1] * speed * mass, -direction[2] * speed * mass),
                             rapier3d::na::Point3::new(origin[0], origin[1], origin[2]));
            }
            let angle = direction[1].atan2(direction[0]);
            let pitch = direction[2].atan2(direction[0].hypot(direction[1]));
            self.event("shot", json!({"robot":r.id,"team":r.team,"role":r.role,"x":origin[0],"y":origin[1],"z":origin[2],"muzzle_origin":true,"angle":angle,"pitch":pitch}));
        }
    }
    /// Table 5-3 (2027): 17 mm by excess; 42 mm locks 15 s up to 18 m/s, beyond that permanently.
    fn overspeed_penalty_2027(&self, heavy: bool, speed: f64, limit: f64) -> Option<f64> {
        if speed <= limit {
            return None;
        }
        if heavy {
            if self.is_rmul() {
                // RMUL table 3-9 has two relative thresholds for 42 mm.
                return Some(if speed <= 1.1 * limit { 15.0 } else if speed <= 1.2 * limit { 20.0 } else { f64::INFINITY });
            }
            return Some(if speed > 18.0 { f64::INFINITY } else { 15.0 });
        }
        let excess = speed - limit;
        Some(if excess < 5.0 { 15.0 } else if excess < 10.0 { 20.0 } else { f64::INFINITY })
    }
    pub(super) fn robot_hit_2027(&mut self, index: usize, p: &Projectile, x: f64, y: f64, z: f64) {
        let target = &self.robots[index];
        if !target.alive || target.main_offline() || target.role == "aerial" || self.robot_invulnerable_2027(index) || p.damage <= 0.0 {
            return;
        }
        let heavy = is_42(&p.role);
        if heavy && !self.heavy_42_enabled(&p.team) {
            return;
        }
        let face = physics::face_at_point(target, [x, y, z]);
        let normal = physics::armor_normal(target, face);
        let velocity = self.physics.as_ref().unwrap().velocity_at_point(index, [x, y, z]);
        let normal_speed = -((p.vx - velocity.x) * normal.x + (p.vy - velocity.y) * normal.y + (p.vz - velocity.z) * normal.z);
        let d = &self.rules["damage"];
        if normal_speed <= n(d, if heavy { "normal_speed_min_42_mps" } else { "normal_speed_min_17_mps" }) {
            return;
        }
        let interval = n(d, if heavy { "armor_interval_42_s" } else { "armor_interval_17_s" });
        if self.time() - target.armor_hit_times[face] < interval - 1e-8 {
            return;
        }
        let hit = self.armor.as_ref().map(|armor| armor.impact(&target.team, face,
            physics::armor_point_mm(target, face, [x, y, z]), physics::SMALL_ARMOR_MM));
        let raw = self.impact_damage_2027(p) * hit.as_ref().map_or(1.0, |h| h.multiplier);
        let amount = (raw * (1.0 - target.defense_buff + target.vulnerability)).round().max(0.0).min(target.hp);
        if amount <= 0.0 {
            return;
        }
        let source = self.robots.iter().position(|r| r.id == p.source);
        let victim_level = self.xp_level(index);
        let attacker = opponent(&target.team).to_string();
        let caliber = Some(if heavy { "42mm" } else { "17mm" });
        let now = self.time();
        let r = &mut self.robots[index];
        r.hp -= amount;
        r.last_damage_time = now;
        r.armor_hit_times[face] = now;
        self.record_damage_2027(source, &attacker, amount, n(&self.rules["experience"], "robot_damage_xp_per_hp"), caliber);
        // `source` names the shooter so the post-match reel can credit a burst to one chassis;
        // `robot` stays the victim, which is what the broadcast text reads.
        self.armor_event("hit", json!({"robot":self.robots[index].id,"source":p.source,"team":p.team,"x":x,"y":y,"z":z,"damage":amount}), hit);
        if self.robots[index].hp <= 0.0 {
            self.ground_death_2027(index);
            if let Some(source) = source.filter(|i| self.robots[*i].team == attacker) {
                self.robots[source].kills += 1;
            }
            self.teams.get_mut(&attacker).unwrap().kills += 1;
            if !self.is_rmul() { self.award_kill_xp_2027(source, &attacker, victim_level, caliber); }
            if self.robots[index].role == "heavy" && !self.is_rmul() {
                self.heavy_down(index);
            }
            self.event("destroy", json!({"robot":self.robots[index].id,"killer":p.source,"team":p.team,"x":x,"y":y,"z":z}));
        }
    }
    pub(super) fn ground_death_2027(&mut self, index: usize) {
        if self.is_rmul() { return self.death_rmul(index); }
        let now = self.time();
        let capacity = self.buffer_capacity_2027();
        // Rulebook p.74: the bar is 10 + (420 − remaining)/10 + 20 × paid revives, rounded.
        let respawn_required = self.revive_bar_2027(index);
        let r = &mut self.robots[index];
        r.alive = false;
        r.weak_until = None;
        r.death_time = now;
        // Death clears the shot heat and hands the chassis a full buffer.
        r.heat = 0.0;
        r.buffer_energy_j = capacity;
        r.vx = 0.0;
        r.vy = 0.0;
        r.crossing_buffs.clear();
        r.crossing_defense_until = 0.0;
        r.pending_heal = None;
        r.respawn_progress = 0.0;
        r.respawn_required = respawn_required;
        if r.unit_pickup.take().is_some() {
            self.event("unit_pickup_cancelled", json!({"robot":self.robots[index].id}));
        }
        self.release_hands(index);
    }
    fn record_damage_2027(&mut self, source: Option<usize>, team: &str, amount: f64, xp_rate: f64, caliber: Option<&str>) {
        if let Some(i) = source.filter(|i| self.robots[*i].team == team) {
            self.robots[i].damage += amount;
        }
        let t = self.teams.get_mut(team).unwrap();
        t.attack_damage += amount;
        t.score = t.attack_damage;
        if !self.is_rmul() { self.award_damage_xp_2027(source, team, amount * xp_rate, caliber); }
    }
    /// Base 100% defense while its outpost position is fully held by its own team; team
    /// assembly and rune defense apply to both structures.
    pub(super) fn structure_defense(&self, team: &str, outpost: bool) -> f64 {
        let holder = if outpost { self.outposts[team].owner.as_deref().unwrap_or(team) } else { team };
        let rune = &self.runes[holder];
        let mut defense = self.teams[holder].tech_defense.max(if self.rune_enabled(holder) { rune.defense } else { 0.0 });
        if !outpost && self.fully_controls(&format!("{team}_outpost"), team) {
            defense = defense.max(n(&self.rules["structures"], "base_defense_while_own_outpost_position_fully_controlled"));
        }
        defense
    }
    /// The structure's armor modules in 2027: the base's three upper modules plus, once
    /// opened, the three large ones; the outpost's three rotating middle modules.
    pub(super) fn structure_plates_2027(b: &Base, outpost: bool) -> Vec<structures::Plate> {
        structures::plates(b, outpost).into_iter().filter(|p| !(outpost && p.face >= 3)).collect()
    }
    pub(super) fn field_plates_2027(&self, b: &Base, outpost: bool) -> Vec<structures::Plate> {
        let mut plates = Self::structure_plates_2027(b, outpost);
        if outpost || !self.step_base_armor { return plates; }
        // Local XYZ in metres. STEP 4774249 front faces 4097438, 4119405,
        // 4141381. Only their centres and normals change. The receiver above
        // them is not an extra base damage surface (figs. 4-11 to 4-13).
        const UPPER: [([f64; 3], [f64; 3]); 3] = [
            ([0.1342691839,-0.0000397281,0.8793045332], [0.46174861411,-0.0000109029,0.88701083266]),
            ([-0.0619205588,0.1133099655,0.8793045332], [-0.23086486486,0.39989148143,0.88701083266]),
            ([-0.0619894016,-0.1132701824,0.8793045332], [-0.23088374924,-0.39988057853,0.88701083266]),
        ];
        let (s,c) = b.yaw.sin_cos();
        // STEP lower sockets. Both finishes share the matrix lens centre.
        for plate in plates.iter_mut().filter(|p| p.face < 3) {
            let a = b.yaw + plate.face as f64 * std::f64::consts::TAU / 3.0;
            let radius = 0.29924855495773437;
            let seat = if plate.face == 0 { 0.281109 } else { 0.278 };
            plate.center = [b.x + radius*a.cos(), b.y + radius*a.sin(), b.z + seat + 0.067814713];
        }
        for plate in plates.iter_mut().filter(|p| p.face >= 3) {
            let ([x,y,z],[nx,ny,nz]) = UPPER[plate.face-3];
            plate.center = [b.x+c*x-s*y, b.y+s*x+c*y, b.z+z];
            plate.normal = [c*nx-s*ny, s*nx+c*ny, nz];
            plate.heavy_only = false;
        }
        plates
    }
    pub(super) fn structure_hit_2027(&mut self, team: &str, outpost: bool, p: &Projectile, x: f64, y: f64, z: f64) {
        let heavy = is_42(&p.role);
        if p.damage <= 0.0 || (heavy && !self.heavy_42_enabled(&p.team)) {
            return;
        }
        let b = if outpost { &self.outposts[team] } else { &self.bases[team] };
        if b.hp <= 0.0 {
            return;
        }
        // Rebuilt outposts belong to their holder: own shots do not damage it.
        if outpost && b.owner.as_deref() == Some(p.team.as_str()) {
            return;
        }
        let plate = self.field_plates_2027(b, outpost).into_iter().find(|plate| {
            let (u, v, depth) = structures::coordinates(plate, [x, y, z]);
            depth.abs() < 0.003 && u.abs() <= plate.width / 2.0 && v.abs() <= plate.height / 2.0
        });
        let Some(plate) = plate else { return };
        let d = &self.rules["damage"];
        let normal_speed = -(p.vx * plate.normal[0] + p.vy * plate.normal[1] + p.vz * plate.normal[2]);
        if normal_speed <= n(d, if heavy { "normal_speed_min_42_mps" } else { "normal_speed_min_17_mps" }) {
            return;
        }
        let interval = n(d, if heavy { "armor_interval_42_s" } else { "armor_interval_17_s" });
        if self.time() - b.armor_hit_times[plate.face] < interval - 1e-8 {
            return;
        }
        let hit = self.armor.as_ref().map(|armor| {
            let (u, v, _) = structures::coordinates(&plate, [x, y, z]);
            let size = [plate.width * 1000.0, plate.height * 1000.0];
            armor.impact(b.owner.as_deref().unwrap_or(team), plate.face,
                [size[0] / 2.0 - u * 1000.0, v * 1000.0 + size[1] / 2.0], size)
        });
        let raw = self.impact_damage_2027(p) * hit.as_ref().map_or(1.0, |h| h.multiplier);
        let damage = (raw * (1.0 - self.structure_defense(team, outpost))).round().max(0.0);
        let source = self.robots.iter().position(|r| r.id == p.source);
        let attacker = p.team.clone();
        let actual = self.damage_structure_2027(team, outpost, Some(plate.face), damage, &attacker);
        if actual <= 0.0 {
            return;
        }
        let rate = n(&self.rules["experience"], if outpost { "outpost_damage_xp_per_hp" } else { "base_damage_xp_per_hp" });
        if let Some(i) = source {
            self.robots[i].damage += actual;
        }
        let xp = if outpost { actual * rate } else { (actual * rate).ceil() };
        self.award_damage_xp_2027(source, &attacker, xp, Some(if heavy { "42mm" } else { "17mm" }));
        self.armor_event(if outpost { "outpost_hit" } else { "base_hit" }, json!({"team":p.team,"robot":p.source,"target_team":team,"x":x,"y":y,"z":z,"damage":actual}), hit);
    }
    /// Applies structure damage and its consequences; returns the HP actually removed.
    fn damage_structure_2027(&mut self, team: &str, outpost: bool, projectile_face: Option<usize>, damage: f64, attacker: &str) -> f64 {
        let now = self.time();
        let b = if outpost { self.outposts.get_mut(team).unwrap() } else { self.bases.get_mut(team).unwrap() };
        let taken = damage.min(b.hp);
        if let Some(face) = projectile_face { b.armor_hit_times[face] = now; }
        if taken <= 0.0 {
            return 0.0;
        }
        b.hp -= taken;
        let destroyed = b.hp <= 0.0;
        if destroyed {
            b.ever_destroyed = true;
        }
        let t = self.teams.get_mut(attacker).unwrap();
        t.attack_damage += taken;
        t.score = t.attack_damage;
        if outpost && destroyed {
            self.event("outpost_destroyed", json!({"team":team,"by":attacker}));
            self.outpost_destroyed(team);
        }
        taken
    }

    // ---- Aerial system ----------------------------------------------------------------
    /// Restricted volumes include the airspace above the footprint.
    pub(super) fn check_air_zones(&mut self) {
        for i in 0..self.robots.len() {
            let r = &self.robots[i];
            if !r.alive || r.drones.is_empty() { continue; }
            if let Some(rule) = self.physics.as_ref().unwrap().air_violation(i, r, &self.court) {
                self.red_card(i, rule);
            }
        }
    }

    /// Close a plate event only after every contact force has fallen below 35 N.
    fn settle_drone_impacts(&mut self, now: f64) {
        let mut index = 0;
        while index < self.aerial_impacts.len() {
            if now <= self.aerial_impacts[index].end { index += 1; continue; }
            let hit = self.aerial_impacts.remove(index);
            let (i, k, owner, outpost) = (hit.robot, hit.drone, hit.target, hit.outpost);
            let team = self.robots[i].team.clone();
            let b = if outpost { &self.outposts[owner] } else { &self.bases[owner] };
            let valid = hit.valid(&self.rules["damage"]["aerial_impact_detection"])
                && b.hp > 0. && (!outpost || b.owner.as_deref() != Some(team.as_str()));
            let actual = if valid {
                let attack = if self.rune_enabled(&team) { self.runes[&team].attack } else { 1.0 };
                let damage = (n(&self.rules["damage"], "aerial_impact") * attack * (1. - self.structure_defense(owner, outpost))).round();
                // Projectile detection intervals and aerial impact events have separate clocks.
                let actual = self.damage_structure_2027(owner, outpost, None, damage, &team);
                let wear = if self.player_field { n(&self.sim["drone_impact"], "player_guard_wear") } else { 1.0 };
                let d = &mut self.robots[i].drones[k];
                d.strikes += 1;
                d.integrity -= wear;
                if d.integrity <= 1e-9 { d.disable(); }
                actual
            } else { 0. };
            let id = self.robots[i].drones[k].id.clone();
            if actual > 0. {
                self.robots[i].damage += actual;
                let rate = n(&self.rules["experience"], if outpost { "outpost_damage_xp_per_hp" } else { "base_damage_xp_per_hp" });
                let xp = if outpost { actual * rate } else { (actual * rate).ceil() };
                self.award_damage_xp_2027(None, &team, xp, None);
                let hangar = self.robots[i].id.clone();
                let [x,y,z] = hit.point;
                self.event(if outpost { "outpost_hit" } else { "base_hit" }, json!({"team":team,"robot":hangar,"target_team":owner,"x":x,"y":y,"z":z,"damage":actual,"drone":id}));
            }
            self.event("drone_strike", json!({"team":team,"drone":id,"target":if outpost {"outpost"} else {"base"},
                "target_team":owner,"face":hit.face,"valid":valid,"damage":actual,"peak_force_n":hit.peak_n,
                "contact_ms":(hit.end-hit.start)*1000.,"surface_impulse_n_s_mm2":hit.surface_impulse}));
        }
    }

    pub(super) fn drone_strikes(&mut self) {
        let now = self.time();
        self.settle_drone_impacts(now);
        let cfg = &self.sim["drone_impact"];
        let restitution = n(cfg, "restitution");
        let detector = &self.rules["damage"]["aerial_impact_detection"];
        let threshold = n(detector, "force_threshold_n");
        let min_radius_mm = n(detector, "min_patch_diameter_mm") / 2.;
        for i in 0..self.robots.len() {
            if self.robots[i].role != "aerial" || !self.robots[i].drones.iter().any(|dr| dr.state == "flying") {
                continue;
            }
            let team = self.robots[i].team.clone();
            let enemy = opponent(&team).to_string();
            let design = &self.robot_models[&self.robots[i].design_slot().to_string()];
            let mass = n(&design["drone"], "mass_kg");
            let radius = n(&design["drone"], "radius_m");
            for k in 0..self.robots[i].drones.len() {
                let dr = &self.robots[i].drones[k];
                if dr.state != "flying" || active_until(dr.recover_until, now) {
                    continue;
                }
                let Some((outpost, owner)) = dr.mission.ready_target(now) else { continue };
                let b = if outpost { &self.outposts[owner] } else { &self.bases[owner] };
                if b.hp <= 0.0 || (outpost && b.owner.as_deref() == Some(&team)) || (!outpost && owner != enemy) {
                    continue;
                }
                let dr = dr.clone();
                for plate in self.field_plates_2027(b, outpost) {
                    let pos = [dr.x, dr.y, dr.z];
                    let (u, v, depth) = structures::coordinates(&plate, pos);
                    if depth < 0. { continue; }
                    let (u, v, penetration, normal, contact) = if self.step_base_armor && !outpost && plate.face > 3 {
                        // The centre can project outside both edges while the
                        // leading rim presses the corner. Clip the patch there.
                        if depth > 2.*radius || u.abs() > plate.width/2. + 2.*radius
                            || v.abs() > plate.height/2. + 2.*radius { continue; }
                        let Some(hit) = self.physics.as_ref().and_then(|w| w.drone_plate_contact(i, k, pos, &plate))
                            else { continue };
                        let at = hit.point1.coords.into();
                        let (u, v, _) = structures::coordinates(&plate, at);
                        (u, v, -hit.dist, hit.normal1.into_inner().into(), at)
                    } else if depth >= radius || u.abs() > plate.width / 2. + radius || v.abs() > plate.height / 2. + radius {
                        continue;
                    } else { (u, v, radius - depth, plate.normal, plate.center) };
                    // The rotating outpost plate moves at omega x r.
                    let spin = if outpost && !b.rotation_stopped { 0.8 * std::f64::consts::PI * (now / 5.0).min(1.0) * self.rune_direction } else { 0.0 };
                    let (px, py) = (plate.center[0] - b.x, plate.center[1] - b.y);
                    let plate_v = [-spin * py, spin * px, 0.0];
                    let rel = [dr.vx - plate_v[0], dr.vy - plate_v[1], dr.vz - plate_v[2]];
                    let approach = -(rel[0] * normal[0] + rel[1] * normal[1] + rel[2] * normal[2]);
                    if approach <= 0. { continue; }
                    // The calibrated contact pulse is independent of how often the
                    // world is stepped. A coarser review must not spread the same
                    // impulse over a whole 25 ms frame and suppress valid strikes.
                    let dt = 1.0 / 120.0;
                    let peak_n = mass * approach * (1. + restitution) / dt;
                    if peak_n <= threshold { continue; }
                    let compression = penetration.min(approach * dt);
                    let patch_mm = 1000. * AerialImpact::patch_radius(&plate, u, v, radius, compression);
                    if patch_mm <= 0. { continue; }

                    // The peak is the mean over the impact pulse. The guard relaxes over
                    // its diameter divided by the normal speed lost to deformation.
                    // F(t) = F0 exp(-t/tau), patch area scales with compression (F/F0).
                    // Integrate F*A analytically until the force or disk falls below cut-off.
                    let tau = 2. * radius / (approach * (1. - restitution));
                    let ratio = threshold / peak_n;
                    let end = now + dt - tau * ratio.ln();
                    let surface_impulse = if patch_mm < min_radius_mm { 0. } else {
                        let cutoff = ratio.max((min_radius_mm / patch_mm).powi(2));
                        peak_n * std::f64::consts::PI * patch_mm.powi(2) * (dt + tau * (1. - cutoff * cutoff) / 2.)
                    };
                    if let Some(hit) = self.aerial_impacts.iter_mut().find(|h| h.target == owner && h.outpost == outpost && h.face == plate.face) {
                        hit.end = hit.end.max(end);
                        hit.peak_n = hit.peak_n.max(peak_n);
                        hit.surface_impulse += surface_impulse;
                    } else {
                        self.aerial_impacts.push(AerialImpact {
                            target: owner, outpost, face: plate.face, robot: i, drone: k,
                            point: [dr.x, dr.y, dr.z], start: now, end, surface_impulse, peak_n,
                        });
                    }
                    let d = &mut self.robots[i].drones[k];
                    let delta = normal.map(|x| x * (1. + restitution) * approach);
                    d.vx += delta[0];
                    d.vy += delta[1];
                    d.vz += delta[2];
                    d.recover(now, &self.sim["drone_impact"], normal);
                    d.last_strike = now;
                    if let Some(world) = self.physics.as_mut() {
                        // Apply the impulse at the contact offset on the guard.
                        let arm = [(contact[0]-dr.x).clamp(-radius,radius),
                                   (contact[1]-dr.y).clamp(-radius,radius),
                                   (contact[2]-dr.z).clamp(-0.4*radius,0.4*radius)];
                        world.drone_impulse(i, k, delta, arm);
                    }
                    break;
                }
            }
        }
    }
    /// A projectile striking a flying drone: momentum transfer and guard wear.
    pub(super) fn drone_hit(&mut self, robot: usize, drone: usize, p: &Projectile, hit: [f64; 3]) {
        let now = self.time();
        let heavy = is_42(&p.role);
        let mass = if heavy { 0.0445 } else { 0.0032 };
        let design = &self.robot_models[&self.robots[robot].design_slot().to_string()]["drone"];
        let d = &mut self.robots[robot].drones[drone];
        if d.state != "flying" && d.state != "down" { return; }
        let delta = [p.vx, p.vy, p.vz].map(|v| v * mass / n(design,"mass_kg"));
        let arm = [hit[0]-d.x, hit[1]-d.y, hit[2]-d.z];
        d.vx += delta[0];
        d.vy += delta[1];
        d.vz += delta[2];
        d.integrity -= n(&self.sim["drone_projectile_hits"], "17mm_integrity_wear");
        if d.integrity <= 1e-9 || (heavy && self.sim["drone_projectile_hits"]["42mm_knocks_down"] == true) {
            d.disable();
        } else {
            let speed = delta[0].hypot(delta[1]).hypot(delta[2]);
            if speed >= n(&self.sim["drone_impact"], "min_normal_speed_mps") {
                d.recover(now, &self.sim["drone_impact"], delta.map(|x| x/speed));
            }
        }
        let (id, state) = (d.id.clone(), d.state.clone());
        if let Some(world) = self.physics.as_mut() {
            world.drone_impulse(robot, drone, delta, arm);
        }
        self.event("drone_hit", json!({"drone":id,"team":p.team,"by":p.source,"state":state}));
    }

    // ---- Assembly (5.4.3) -------------------------------------------------------------
    pub(super) fn heavy_down(&mut self, i: usize) {
        let team = self.robots[i].team.clone();
        let assembling = self.assembly_active_for(&team);
        // §5.4.3, p.88. The chassis and gimbal have the same 15 seconds as
        // the core's recovery delay, including when the gripper still holds the unit.
        self.robots[i].assembly_clear_until = (assembling && !self.robots[i].red_card)
            .then(|| self.time() + n(&self.rules["assembly"], "card_absence_fail_s"));
        if assembling {
            self.fail_assembly_2027(&team, "heavy_destroyed");
        }
    }
    /// One answer per second per (team, difficulty, reason): the cockpit repeats an order it has not
    /// seen acknowledged, so an unthrottled reply would flood the event feed while the reason stands.
    fn refuse_assembly_2027(&mut self, team: &str, difficulty: u32, reason: &str, now: f64) {
        let key = format!("{difficulty}:{reason}");
        if let Some((previous, at)) = self.assembly_refused_at.get(team) {
            if previous == &key && now - at < 1.0 {
                return;
            }
        }
        self.assembly_refused_at.insert(team.to_string(), (key, now));
        self.event(
            "assembly_refused",
            json!({"team":team,"difficulty":difficulty,"reason":reason,"at":now}),
        );
    }

    pub(super) fn assembly_rpc_2027(&mut self, i: usize, rpc: &Value) {
        if self.robots[i].role != "heavy" {
            return;
        }
        let r = self.robots[i].clone();
        let team = r.team.clone();
        let now = self.time();
        let in_zone = self.raw_zone(i, "assembly", Some(&team));
        if in_zone {
            self.assemblies.get_mut(&team).unwrap().buffer_until = now;
        }
        // A level order is read only on the ticks the rulebook runs, and the cockpit retries it until
        // the engine answers. Every refusal therefore has to answer: a silently dropped order is
        // indistinguishable from a dead button, which is exactly how the panel used to feel.
        let ordered = rpc.get("assembly").and_then(Value::as_u64).filter(|d| (1..=4).contains(d)).map(|d| d as u32);
        // The five-second reset holds both sockets even after rewards are credited.
        let state = &self.assemblies[&team];
        let other = &self.assemblies[opponent(&team)];
        if (state.stage=="complete" && now+1e-8 < state.repeat_ready_at)
            || (other.stage=="complete" && now+1e-8 < other.repeat_ready_at
                && (other.difficulty==4 || ordered==Some(4))) {
            if ordered.is_some() || ["assembly_insert", "assembly_lift", "assembly_flip", "assembly_rotate",
                    "assembly_confirm", "assembly_extract", "assembly_cancel"].iter().any(|k| rpc.get(*k).is_some()) {
                self.refuse_assembly_2027(&team, ordered.unwrap_or(state.difficulty), "busy", now);
            }
            return;
        }
        if !r.alive || r.weak || !in_zone {
            self.assemblies.get_mut(&team).unwrap().confirm_progress_s = 0.0;
            if let Some(d) = ordered {
                let reason = if !r.alive { "destroyed" } else if r.weak { "penalised" } else { "outside_zone" };
                self.refuse_assembly_2027(&team, d, reason, now);
            }
            return;
        }
        if let Some(d) = ordered {
            let d = d as u32;
            if r.dual_launcher.is_some_and(|gun| gun.rise > 0.) {
                self.refuse_assembly_2027(&team, d, "busy", now);
                return;
            }
            let s = self.assemblies[&team].clone();
            let completed = self.teams[&team].completed_difficulties.clone();
            // Rule 88: a unit already in the socket latches the grade — no switching until the core
            // has assembled or salvaged it. A finished assembly also leaves the core re-initialising.
            let core_free = s.core_units == 0;
            let reinit_ok = now + 1e-8 >= s.repeat_ready_at;
            let eligible = core_free && reinit_ok && ["idle", "complete", "failed"].contains(&s.stage.as_str());
            let unlocks = self.rules["assembly"]["unlock_times_s"].as_array().unwrap();
            let time_ok = now + 1e-8 >= unlocks[(d - 1) as usize].as_f64().unwrap();
            let prev_ok = d == 1 || completed.contains(&(d - 1));
            let once_ok = d != 4 || !completed.contains(&4);
            let stock = r.units_on_board() >= if d == 4 { 2 } else { 1 };
            let other = &self.assemblies[opponent(&team)];
            let other_active = ["unloading", "moving", "inserting"].contains(&other.stage.as_str());
            // Level 4 needs the other core: never while the other team is assembling, and a
            // level-4 attempt in progress bars the other team from starting at all.
            let priority_ok = !(other_active && (d == 4 || other.difficulty == 4));
            if eligible && time_ok && prev_ok && once_ok && stock && priority_ok {
                let attempt = s.attempt_by_difficulty.get(&d).copied().unwrap_or(0) + 1;
                let generation = s.successes_by_difficulty.get(&d).copied().unwrap_or(0) + 1;
                let mut rng = (self.seed as u64) ^ (generation as u64 * 0x9e3779b9) ^ (d as u64 * 0xbf58476d) ^ 0x2027;
                let mut sample = |low: f64, high: f64| {
                    rng ^= rng << 13;
                    rng ^= rng >> 7;
                    rng ^= rng << 17;
                    low + (high - low) * (rng >> 11) as f64 / (1u64 << 53) as f64
                };
                let ranges = &self.rules["assembly"]["pose_ranges"][if d == 1 { "1" } else { "2-4" }];
                let mut pose = [0.0; 6];
                for (k, key) in ["x", "y", "z", "theta", "phi", "alpha"].iter().enumerate() {
                    let (lo, hi) = (ranges[key][0].as_f64().unwrap(), ranges[key][1].as_f64().unwrap());
                    pose[k] = sample(lo, hi);
                }
                let range = n(&self.rules["assembly"], "rotation_range_deg");
                let target = if d >= 3 { sample(-range, range) } else { 0.0 };
                let target = (target / 5.0).round() * 5.0;
                let second_target = (sample(-range, range) / 5.0).round() * 5.0;
                // Table 5-10 defines an envelope, not a probability distribution.
                // On the player field keep oblique travel within one tip tolerance
                // over the whole grip travel. Standard matches keep the full envelope.
                // Position is set independently below. Q and the contact gates stay unchanged.
                if self.player_field && d >= 2 {
                    let rules = &self.rules["assembly"];
                    let insert = n(rules, "insert_depth_m");
                    // At P=90 and Q=0 the grip is 352 mm above E. Computing
                    // the budget from only the 100 mm lift misses the long lever.
                    let stroke = if d >= 3 { PIN_X - insert + GRIP_X - PIN_Y }
                        else { insert.max(n(rules, "lift_m")) };
                    let tolerance = n(self.assembly_difficulty(d), "tip_tolerance_m");
                    let cap = tolerance.atan2(stroke).to_degrees();
                    let neutral = &rules["initial_core_pose"];
                    for (k, key) in [(3, "theta"), (4, "phi"), (5, "alpha")] {
                        // Mirror the 45 degree yaw at the two pins. Phi is measured
                        // from vertical, so 60 degrees gives a 30 degree upward tilt.
                        if d == 4 && (k == 3 || k == 4) {
                            pose[k] = if k == 3 { 45.0 } else { 60.0 };
                            continue;
                        }
                        let zero = neutral[k].as_f64().unwrap();
                        let span = (ranges[key][0].as_f64().unwrap() - zero).abs()
                            .max((ranges[key][1].as_f64().unwrap() - zero).abs());
                        // Split the pin's angular budget between yaw and elevation.
                        // Roll is about the pin and changes only the lift direction.
                        let limit = if k == 5 { cap } else { cap * std::f64::consts::FRAC_1_SQRT_2 };
                        pose[k] = zero + (pose[k] - zero) * (limit / span).min(1.0);
                    }
                }
                if self.player_plinth_2027() {
                    // Table 5-10. The swept pin projects 41.20 mm past E at
                    // P=36 deg. Round out to the next mm at the plinth face.
                    // The upper stop is hardest to reach after the 352 mm flip.
                    let face = if d >= 3 { 0.042 } else { 0.001 };
                    pose[0] = ranges["x"][1].as_f64().unwrap() - face;
                    if d >= 3 { pose[2] = ranges["z"][0].as_f64().unwrap(); }
                    if d == 4 {
                        // Keep both pins symmetric about the middle of the card.
                        pose[1] = self.core_spacing_2027() * 0.5;
                    }
                }
                let state = self.assemblies.get_mut(&team).unwrap();
                state.difficulty = d;
                state.assembly_core = if d == 4 && r.arm_count == 2 { 2 } else { 0 };
                // The ore comes out of the robot before the core moves: unless the gripper already
                // holds one (a third unit carried in from the resource hub), the attempt opens with
                // the unload pre-stage. Everything below the stage name is already reset here.
                state.core_sources = None;
                let prepared = if let Some(cargo) = &mut self.robots[i].dual_cargo {
                    // The home pin uses the left arm. A lone right-hand unit can
                    // first be parked in a free bay for the left to retrieve.
                    if d != 4 && cargo.hands[0].is_none() && r.carried_units == 0 {
                        cargo.restow();
                    }
                    let ready = cargo.hands[0].is_some() && (d != 4 || cargo.hands[1].is_some());
                    self.robots[i].sync_bays();
                    ready
                } else { r.gripper_unit() || r.carried_units == 0 };
                state.stage = if prepared { "moving".into() } else { "unloading".into() };
                state.unload_step = 0;
                state.unload_elapsed = 0.0;
                state.ready_at = if state.stage == "moving" { now + n(&self.sim, "core_move_delay_s") } else { now };
                state.started = state.ready_at;
                state.inserted = 0.0;
                state.translated = 0.0;
                state.rotation = 0.0;
                state.target_rotation = target;
                state.inserted_units = 0;
                state.first_unit_at = 0.0;
                state.attempt = attempt;
                state.attempt_by_difficulty.insert(d, attempt);
                state.pose = pose;
                state.interrupted = false;
                state.confirm_progress_s = 0.0;
                state.retry_at = 0.0;
                state.lifted = 0.0;
                state.flipped = 0.0;
                state.confirmed = false;
                state.second = if d == 4 { Some(CoreProgress::new(second_target)) } else { None };
                state.step_times = Default::default();
                state.buffer_until = now;
                state.fail_reason = None;
                self.event("assembly_start", json!({"team":team,"difficulty":d,"pose":pose}));
            } else {
                let reason = if !core_free {
                    "core_loaded"
                } else if !eligible {
                    "busy"
                } else if !time_ok {
                    "locked"
                } else if !prev_ok {
                    "previous_level"
                } else if !once_ok {
                    "once"
                } else if !stock {
                    "no_unit"
                } else {
                    "priority"
                };
                self.refuse_assembly_2027(&team, d, reason, now);
            }
        }
        // The operator acknowledging a failed attempt is what lets the core salvage the unit now.
        if rpc.get("assembly_cancel").and_then(Value::as_bool) == Some(true) {
            let s = self.assemblies.get_mut(&team).unwrap();
            if s.stage == "failed" && s.core_units > 0 {
                s.recover_at = Some(now);
            }
            return;
        }
        let choice = self.assemblies[&team].selection(rpc, r.arm_count as u32);
        if matches!(self.assemblies[&team].stage.as_str(), "unloading" | "moving" | "inserting") {
            self.assemblies.get_mut(&team).unwrap().assembly_core = choice;
        }
        // P.88: pulling the unit back out of the socket fails the attempt immediately; the arm
        // has to be on the unit (the 10 N axial pull is far inside what the jaws can take).
        if rpc.get("assembly_extract").and_then(Value::as_bool) == Some(true) {
            let side = usize::from(choice == 1);
            self.extract_core_unit_2027(i, side);
            return;
        }
        let state = self.assemblies[&team].clone();
        if state.stage != "inserting" || now < state.ready_at || self.assembly_motion_blocked(i) {
            if self.assembly_motion_blocked(i) {
                self.assemblies.get_mut(&team).unwrap().confirm_progress_s = 0.0;
            }
            return;
        }
        if state.difficulty == 4 && now - state.started >= n(&self.rules["assembly"], "difficulty_4_time_limit_s") {
            self.fail_assembly_2027(&team, "timeout");
            return;
        }
        if self.assembly_pair_expired_2027(&state, now) {
            self.fail_assembly_2027(&team, "pair_window");
            return;
        }
        // Which core the arm works on: 0 = own, 1 = the borrowed core of a level-4 attempt,
        // 2 = both (a dual-arm heavy robot, one arm per core).
        let cores: Vec<usize> = if choice >= 2 && r.arm_count == 2 { vec![0, 1] } else { vec![choice.min(1) as usize] };
        for core in cores {
            if !self.assembly_core_step(i, core, rpc) {
                return;
            }
        }
    }
    /// One settlement of step commands on one core; false when the attempt ended.
    fn extract_core_unit_2027(&mut self, i: usize, core: usize) {
        let r = self.robots[i].clone();
        let team = r.team.clone();
        let mut progress = self.assemblies[&team].core(core);
        if self.assemblies[&team].stage != "inserting" || self.assemblies[&team].core_units == 0
            || progress.inserted <= 0.0 || progress.confirmed || self.assembly_alignment_error_2027(i, core).is_some() {
            return;
        }
        if let Some(cargo) = &r.dual_cargo {
            if cargo.hands[core].is_some() || self.assemblies[&team].core_sources.is_none_or(|ids| ids[core].is_none()) {
                return;
            }
        }
        progress.inserted = 0.0;
        let state = self.assemblies.get_mut(&team).unwrap();
        state.set_core(core, progress);
        state.core_units -= 1;
        if let Some(cargo) = &mut self.robots[i].dual_cargo {
            let source = state.core_sources.as_mut().unwrap()[core].take().unwrap();
            debug_assert!(cargo.hands[core].is_none());
            cargo.hands[core] = Some(source);
        } else if r.carried_units < 2 {
            self.robots[i].carried_units += 1;
        } else if let Some(left) = self.teams.get_mut(&team).unwrap().energy_units_left.as_mut() {
            *left += 1;
            if let Some(v)=self.collected.get_mut(&team) {v.pop();}
        }
        self.fail_assembly_2027(&team, "unit_extracted");
        self.event("assembly_unit_extracted", json!({"team":team,"robot":r.id,"core":core}));
    }
    fn assembly_core_step(&mut self, i: usize, core: usize, rpc: &Value) -> bool {
        let r = self.robots[i].clone();
        let team = r.team.clone();
        let now = self.time();
        let state = self.assemblies[&team].clone();
        let profile = self.assembly_difficulty(state.difficulty).clone();
        let tolerance = n(&profile, "rotation_tolerance_deg").max(n(&self.rules["assembly"], "rotation_tolerance_deg").min(5.0));
        let depth = n(&self.rules["assembly"], "insert_depth_m");
        let lift = n(&self.rules["assembly"], "lift_m");
        let flip = n(&self.rules["assembly"], "flip_deg");
        let steps = self.rules["assembly"]["steps"][state.difficulty.to_string()].clone();
        let needs = |k: u64| steps.as_array().map(|v| v.iter().any(|x| x.as_u64() == Some(k))).unwrap_or(false);
        let mut c = state.core(core);
        // §5.4.3: ignore retries during the one-second lock. A premature
        // confirmation is invalid even when the tool itself is aligned.
        let confirm = !c.confirmed && now + 1e-8 >= state.retry_at
            && rpc.get("assembly_confirm").and_then(Value::as_bool) == Some(true);
        let retry_at = now + n(&self.rules["assembly"], "confirm_retry_lock_s");
        // Each command must be backed by the actual tool at the current unit pose.
        // The IK controller follows progress; commands cannot move a virtual unit ahead of it.
        if self.assembly_alignment_error_2027(i, core).is_some() {
            c.confirm = 0.0;
            self.assemblies.get_mut(&team).unwrap().set_core(core, c);
            if confirm { self.assemblies.get_mut(&team).unwrap().retry_at = retry_at; }
            return true;
        }
        let mut done_step: Option<usize> = None;
        if c.inserted < depth - 1e-8 {
            if r.units_on_board() == 0 && c.inserted <= 1e-9 {
                if confirm { self.assemblies.get_mut(&team).unwrap().retry_at = retry_at; }
                return true;
            }
            if rpc.get("assembly_insert").and_then(Value::as_bool) == Some(true) {
                if c.inserted <= 1e-9 {
                    // The unit leaves the robot's storage for the core's pillar. A unit clamped in
                    // the gripper is already at the core, so it goes in before the stowed bays; when
                    // the jaws only borrowed it from a bay, that bay is settled here.
                    if let Some(cargo) = &mut self.robots[i].dual_cargo {
                        let Some(source) = cargo.hands[core].take() else { return true };
                        let state = self.assemblies.get_mut(&team).unwrap();
                        state.core_sources.get_or_insert([None; 2])[core] = Some(source);
                    } else if r.gripper_unit() {
                        if r.gripper_borrowed() {
                            self.robots[i].carried_units = self.robots[i].carried_units.saturating_sub(1);
                        }
                        self.robots[i].unit_pickup = None;
                    } else {
                        self.robots[i].carried_units -= 1;
                    }
                    // The core now holds a unit: the grade is latched until this attempt resolves.
                    let s = self.assemblies.get_mut(&team).unwrap();
                    s.core_units += 1;
                    s.fail_reason = None;
                    s.recover_at = None;
                }
                c.inserted = (c.inserted + n(&self.sim, "arm_insert_speed_mps") * 0.1).min(depth);
                if c.inserted >= depth - 1e-8 {
                    done_step = Some(0);
                }
            }
        } else if needs(3) && c.lifted < lift - 1e-8 {
            if rpc.get("assembly_lift").or(rpc.get("assembly_translate")).and_then(Value::as_bool) == Some(true) {
                c.lifted = (c.lifted + n(&self.sim, "arm_lift_speed_mps") * 0.1).min(lift);
                if c.lifted >= lift - 1e-8 {
                    done_step = Some(1);
                }
            }
        } else if needs(4) && c.flipped < flip - 1e-8 {
            if rpc.get("assembly_flip").and_then(Value::as_bool) == Some(true) {
                c.flipped = (c.flipped + n(&self.sim, "arm_flip_speed_deg_s") * 0.1).min(flip);
            }
        } else if needs(5) && (c.rotation - c.target_rotation).abs() > tolerance + 1e-8 {
            let angle = if core == 1 && r.arm_count == 2 {
                rpc.get("assembly_rotate2").or_else(|| rpc.get("assembly_rotate"))
            } else { rpc.get("assembly_rotate") };
            if let Some(angle) = angle.and_then(Value::as_f64).filter(|a| a.is_finite()) {
                let range = n(&self.rules["assembly"], "rotation_range_deg");
                c.rotation = approach(c.rotation, angle.clamp(-range, range), n(&self.sim, "arm_rotate_speed_deg_s") * 0.1);
            }
        } else if !c.confirmed {
            c.confirm += 0.1;
            let hold = if needs(5) { n(&profile, "confirm_hold_s") } else { 0.0 };
            if c.confirm >= hold - 1e-8 {
                if needs(5) && c.step_times[3].is_none() { c.step_times[3] = Some(now); }
                if confirm {
                    c.confirmed = true;
                    done_step = Some(4);
                }
            }
        }
        if confirm && !c.confirmed { self.assemblies.get_mut(&team).unwrap().retry_at = retry_at; }
        if let Some(step) = done_step {
            c.step_times[step] = Some(now);
        }
        let s = self.assemblies.get_mut(&team).unwrap();
        s.set_core(core, c.clone());
        // Level 4: each paired step must finish on both cores within 5 s (steps 1 and 4 exempt).
        if s.difficulty == 4 {
            let a = s.core(0);
            let b = s.core(1);
            if self.assembly_pair_expired_2027(&self.assemblies[&team], now) {
                self.fail_assembly_2027(&team, "pair_window");
                return false;
            }
            if a.confirmed && b.confirmed {
                self.complete_assembly_2027(&team, i, 4);
                return false;
            }
        } else if c.confirmed {
            self.complete_assembly_2027(&team, i, state.difficulty);
            return false;
        }
        true
    }
    fn assembly_pair_expired_2027(&self, s: &rulebook::AssemblyState, now: f64) -> bool {
        if s.difficulty != 4 { return false; }
        let window = n(&self.rules["assembly"], "difficulty_4_pair_window_s");
        let (a, b) = (s.core(0), s.core(1));
        [0usize, 1, 3, 4].iter().any(|&step| match (a.step_times[step], b.step_times[step]) {
            (Some(x), Some(y)) => (x - y).abs() > window + 1e-8,
            (Some(x), None) | (None, Some(x)) => now - x > window + 1e-8,
            _ => false,
        })
    }
    /// Public assembly state in 2027: the step each core is on, with what blocks it.
    pub(super) fn assembly_snapshot_2027(&self, team: &str, out: &mut Value) {
        let s = &self.assemblies[team];
        let a = &self.rules["assembly"];
        let profile = self.assembly_difficulty(s.difficulty).clone();
        let tolerance = n(&profile, "rotation_tolerance_deg").max(n(a, "rotation_tolerance_deg").min(5.0));
        let steps = a["steps"][s.difficulty.to_string()].clone();
        let needs = |k: u64| steps.as_array().map(|v| v.iter().any(|x| x.as_u64() == Some(k))).unwrap_or(false);
        let active = ["moving", "inserting"].contains(&s.stage.as_str());
        let heavy = self.robots.iter().enumerate().find(|(i, r)| {
            r.team == team && r.role == "heavy" && r.alive && !r.weak && self.raw_zone(*i, "assembly", Some(team))
        });
        let count = if s.difficulty == 4 { 2 } else { 1 };
        let mut cores = Vec::new();
        let mut first_open: Option<(String, f64)> = None;
        let mut done_steps = 0.0;
        let mut total_steps = 0.0;
        for core in 0..count {
            let c = s.core(core);
            let stages = [
                ("inserting", true, c.inserted / n(a, "insert_depth_m")),
                ("lifting", needs(3), c.lifted / n(a, "lift_m")),
                ("flipping", needs(4), c.flipped / n(a, "flip_deg")),
                ("rotating", needs(5), if (c.rotation - c.target_rotation).abs() <= tolerance + 1e-8 { 1.0 } else { 0.0 }),
                ("verifying", true, if c.confirmed { 1.0 } else { c.confirm / n(&profile, "confirm_hold_s").max(1e-9) }),
            ];
            let mut operation = ("complete".to_string(), 1.0);
            for (name, required, value) in stages {
                if !required {
                    continue;
                }
                total_steps += 1.0;
                let value = value.clamp(0.0, 1.0);
                if value >= 1.0 - 1e-8 {
                    done_steps += 1.0;
                } else if operation.0 == "complete" {
                    operation = (name.to_string(), value);
                    done_steps += value;
                }
            }
            if first_open.is_none() && operation.0 != "complete" {
                first_open = Some(operation.clone());
            }
            let alignment = heavy.and_then(|(i, _)| self.assembly_alignment_metrics_2027(i, core))
                .map(|(position, direction, _)| json!({"position_error_m":position,"direction_error_deg":direction}));
            let blocked = if !active || c.confirmed { None } else { match heavy {
                None => Some("heavy_absent"),
                Some((i, _)) if self.assembly_motion_blocked(i) => Some("chassis_unstable"),
                Some((i, _)) => self.assembly_alignment_error_2027(i, core),
            }};
            cores.push(json!({"core":core,"operation":operation.0,"operation_progress":operation.1,
                "blocked_reason":blocked, "step_times":c.step_times,
                "rotation":c.rotation,"target_rotation":c.target_rotation,"confirmed":c.confirmed,"alignment":alignment}));
        }
        let (operation, progress) = match s.stage.as_str() {
            "unloading" => {
                // "取矿反过来": the arm goes back to the magazine, clamps and brings the unit out.
                let (a, b, c) = (
                    n(&self.rules["assembly"], "unload_reach_s").max(0.05),
                    n(&self.rules["assembly"], "unload_clamp_s").max(0.05),
                    n(&self.rules["assembly"], "unload_extract_s").max(0.05),
                );
                let done = match s.unload_step {
                    0 => 0.0,
                    1 => a,
                    _ => a + b,
                };
                ("unloading".to_string(), ((done + s.unload_elapsed) / (a + b + c)).clamp(0.0, 1.0))
            }
            "moving" => ("positioning".to_string(), (1.0 - (s.ready_at - self.time()) / n(&self.sim, "core_move_delay_s").max(DT)).clamp(0.0, 1.0)),
            _ if active => first_open.clone().unwrap_or(("verifying".into(), 1.0)),
            "complete" => ("complete".into(), 1.0),
            "failed" => ("failed".into(), 0.0),
            _ => ("idle".into(), 0.0),
        };
        let blocked = cores.iter().enumerate()
            .filter(|(idx,_)| s.assembly_core==2 || *idx==s.assembly_core as usize)
            .find_map(|(_,core)|core["blocked_reason"].as_str());
        out["assembly_core"] = json!(s.assembly_core);
        if s.difficulty == 4 {
            out["core_spacing_m"] = json!(self.core_spacing_2027());
            let carriage = self.paired_carriage_2027(team);
            if carriage > 0. {
                out["pose"][0] = json!(s.pose[0]+carriage);
                out["current_pose"][0] = json!(s.current_pose[0]+carriage*(s.current_pose[3]/s.pose[3]).abs().min(1.));
            }
        }
        out["cores"] = json!(cores);
        out["operation"] = json!(operation);
        out["operation_progress"] = json!(progress);
        out["progress"] = json!(if s.stage == "complete" { 1.0 } else if active && total_steps > 0.0 { (done_steps / total_steps).clamp(0.0, 1.0) } else { 0.0 });
        out["blocked_reason"] = json!(blocked);
        out["core_units"] = json!(s.core_units);
        // The unload pre-stage is published so the cockpit can show "拿取能量单元" instead of an
        // idle panel between the order and the core moving.
        out["unloading"] = json!(s.stage == "unloading");
        out["unload_step"] = json!(s.unload_step);
        out["recover_in_s"] = json!(s.recover_at.map(|at| (at - self.time()).max(0.0)));
        out["difficulty_locked"] = json!(s.core_units > 0);
        out["repeat_cooldown_s"] = json!((s.repeat_ready_at - self.time()).max(0.0));
        out["requirements"] = profile.clone();
        out["steps"] = steps.clone();
        out["alignment"] = cores.get(usize::from(s.assembly_core == 1)).map(|c| c["alignment"].clone()).unwrap_or(Value::Null);
        out["attempt_remaining_s"] = if s.stage == "inserting" && s.difficulty == 4 {
            let limit = n(a, "difficulty_4_time_limit_s");
            json!((s.started + limit - self.time()).max(0.0))
        } else {
            Value::Null
        };
    }
    /// Whether the tool still holds the core. The tool's *line* is published but not gated: on a
    /// tilted core the wrist saturates while levering the unit up, and gating on it deadlocked grade 3
    /// at the flip — the step that would have moved the goal waited for an alignment the arm could
    /// never reach. Position and the unit's roll still have to match, which is what "still gripping the
    /// unit in the socket" means.
    fn assembly_alignment_error_2027(&self, i: usize, core: usize) -> Option<&'static str> {
        let r = &self.robots[i];
        let profile = self.assembly_difficulty(self.assemblies[&r.team].difficulty);
        let Some((position, _direction, roll)) = self.assembly_alignment_metrics_2027(i, core) else {
            return Some("arm_out_of_reach");
        };
        if position > n(profile, "tip_tolerance_m") {
            return Some("arm_out_of_reach");
        }
        if roll > n(profile, "tool_tolerance_deg") {
            return Some("arm_misaligned");
        }
        None
    }
    /// Expected tool point and direction on a core for its current step progress.
    fn core_angles_2027(&self, team:&str, core:usize) -> [f64;3] {
        let s=&self.assemblies[team];
        let [_,_,_,theta,phi,alpha]=s.current_pose;
        // Same right-handed basis as techCore.entry. Only orient the two mounts,
        // not the local P / Q actuators or the sampled rotation targets.
        if s.difficulty!=4 { [theta,phi,alpha] }
        else if core==0 { [-theta.abs(),phi,alpha] }
        else { [theta.abs(),phi,-alpha] }
    }
    pub(super) fn core_goal_2027(&self, team: &str, core: usize) -> Option<([f64; 3], [f64; 3], f64)> {
        let (entry, normal, _slide) = self.core_entry_2027(team, core)?;
        let s = &self.assemblies[team];
        let c = s.core(core);
        let depth = if s.stage == "moving" || self.time() < s.ready_at { -0.06 } else { c.inserted };
        // FIG 5-7. Use the exact CoreHead / CoreQ / CoreP / CoreLift / CoreUnit
        // hierarchy. E is the free end of the pin. The tool grips the side
        // rails halfway along the 150 mm unit (FIG 4-39), not the hole at E.
        // Coordinates within the head are outward, up, lateral in that order.
        let (sp, cp) = c.flipped.to_radians().sin_cos();
        let (sq, cq) = c.rotation.to_radians().sin_cos();
        let x = PIN_X - depth + GRIP_X;
        let y = PIN_Y + c.lifted;
        let lever = sp * x + cp * y - Q_Y;
        let relative = [cp * x - sp * y - PIN_X, Q_Y + cq * lever - PIN_Y, sq * lever];
        // Build the head basis in simulation XYZ. Use theta directly so that
        // the up and lateral axes stay well defined at a vertical pin.
        let frame = &self.court.assembly_frames[team];
        let [theta,phi,alpha]=self.core_angles_2027(team,core);
        let azimuth = frame["x_axis"][1].as_f64()?.atan2(frame["x_axis"][0].as_f64()?)
            + theta.to_radians();
        let (sa, ca) = azimuth.sin_cos();
        let (sf, cf) = phi.to_radians().sin_cos();
        let (sr, cr) = alpha.to_radians().sin_cos();
        let rotate = |[out, up, side]: [f64; 3]| {
            let vertical = cr * up - sr * side;
            let lateral = sr * up + cr * side;
            [
                normal[0] * out - ca * cf * vertical - sa * lateral,
                normal[1] * out - sa * cf * vertical + ca * lateral,
                normal[2] * out + sf * vertical,
            ]
        };
        let offset = rotate(relative);
        let point = std::array::from_fn(|i| entry[i] + offset[i]);
        if self.player_field {
            // All three keyed grasps share the same waist point and bore.
            // Drive and alignment both use the selected feed and its roll.
            let nominal = rotate([0.0,-sq,cq]);
            let axis = rotate([cp,cq*sp,sq*sp]);
            let heavy = self.robots.iter().find(|r| r.team==team && r.role=="heavy")?;
            // Grades 3 and 4 pivot about the feed line. Keep that grip
            // throughout the operation so P remains a pure wrist roll.
            if !matches!(s.difficulty, 1 | 2) {
                return Some((point, nominal, physics::grip_roll(heavy, nominal, axis)));
            }
            let arm = &self.robot_models[&heavy.model_slot.unwrap_or(heavy.slot).to_string()]["arm"];
            // Choose for contact, not for the temporary 60 mm approach offset.
            // Otherwise the wrist can have to re-index when insertion unlocks.
            let contact = if depth < 0.0 {
                std::array::from_fn(|k| point[k] + depth * normal[k])
            } else { point };
            let tolerance = n(self.assembly_difficulty(s.difficulty), "tip_tolerance_m");
            let feed = physics::assembly_grip::feed(heavy, arm, contact, nominal, axis, tolerance);
            return Some((point,feed,physics::grip_roll(heavy,feed,axis)));
        }
        let dir = rotate([-cp, -cq * sp, -sq * sp]);
        Some((point, dir, (alpha + c.rotation).to_radians()))
    }
    fn assembly_alignment_metrics_2027(&self, i: usize, core: usize) -> Option<(f64, f64, f64)> {
        let r = &self.robots[i];
        let (point, dir, roll) = self.core_goal_2027(&r.team, core)?;
        let secondary = core == 1 && r.arm_count == 2;
        let tip = if secondary { r.arm2_tip } else { r.arm_tip };
        let error = tip.iter().zip(point).map(|(a, b)| (a - b).powi(2)).sum::<f64>().sqrt();
        let error = if self.player_plinth_2027() && r.dual_cargo.is_some() {
            error.max(physics::assembly_grip::dual_reach_error(r, point, secondary))
        } else { error };
        let direction = physics::arm_direction_for(r, secondary);
        let length = dir.iter().map(|v| v * v).sum::<f64>().sqrt().max(1e-9);
        let cosine = direction.iter().zip(dir).map(|(a, b)| a * b / length).sum::<f64>().clamp(-1.0, 1.0);
        let actual_roll = if secondary { r.arm2_joints[5] } else { r.arm_joints[5] };
        let roll_error = (actual_roll - roll + std::f64::consts::PI).rem_euclid(std::f64::consts::TAU) - std::f64::consts::PI;
        Some((error, cosine.acos().to_degrees(), roll_error.abs().to_degrees()))
    }
    // The measured STEP plinth and the legacy court have different stops.
    pub(super) fn player_plinth_2027(&self) -> bool {
        self.player_field && self.court.field_geometry["player_terrain"] == true
    }
    // Offset the paired carriage by the forward projection of the grip
    // travel at P=90. E remains in the same local fixture coordinates.
    pub(super) fn paired_carriage_2027(&self, team: &str) -> f64 {
        let s = &self.assemblies[team];
        if !self.player_plinth_2027() || s.difficulty != 4 ||
            !self.robots.iter().any(|r| r.team == team && r.dual_cargo.is_some()) {
            return 0.;
        }
        let rules = &self.rules["assembly"];
        let rise = PIN_X - n(rules,"insert_depth_m") + GRIP_X - PIN_Y;
        let back = PIN_X + PIN_Y + n(rules,"lift_m");
        let (sin,cos) = (90.-s.pose[4]).to_radians().sin_cos();
        (rise*sin + back*cos) * s.pose[3].to_radians().cos()
    }
    fn core_spacing_2027(&self) -> f64 {
        if self.player_plinth_2027() { n(&self.rules["assembly"], "difficulty_4_borrowed_core_max_offset_m") }
        else { 0.35 }
    }
    /// Core entry for the home pin or the paired head at the same depth and height.
    pub(super) fn core_entry_2027(&self, team: &str, core: usize) -> Option<([f64; 3], [f64; 3], [f64; 3])> {
        let (entry, mut normal, mut slide) = self.core_entry(team)?;
        if self.assemblies[team].difficulty==4 {
            let frame=&self.court.assembly_frames[team];
            let [theta,phi,_]=self.core_angles_2027(team,core);
            let azimuth=frame["x_axis"][1].as_f64()?.atan2(frame["x_axis"][0].as_f64()?)+theta.to_radians();
            let (sa,ca)=azimuth.sin_cos();
            let (sf,cf)=phi.to_radians().sin_cos();
            normal=[sf*ca,sf*sa,cf];
            slide=[-sa,ca,0.0];
        }
        if core == 0 {
            return Some((entry, normal, slide));
        }
        let frame = &self.court.assembly_frames[team];
        let (yx, yy) = (frame["y_axis"][0].as_f64()?, frame["y_axis"][1].as_f64()?);
        let spacing = self.core_spacing_2027();
        Some(([entry[0] - spacing * yx, entry[1] - spacing * yy, entry[2]], normal, slide))
    }
    fn complete_assembly_2027(&mut self, team: &str, i: usize, difficulty: u32) {
        let now = self.time();
        let first = !self.teams[team].completed_difficulties.contains(&difficulty);
        let new_best = self.teams[team].completed_difficulties.iter().all(|&d| d < difficulty);
        let a = self.rules["assembly"].clone();
        let income = if first {
            n(&a["first_rewards"][difficulty as usize - 1], "income")
        } else {
            a["repeat_income_per_period"][difficulty as usize - 1].as_f64().unwrap_or(0.0)
        };
        {
            let t = self.teams.get_mut(team).unwrap();
            t.tech_income += income;
            if t.next_tech_income <= 0.0 {
                t.next_tech_income = now + 10.0;
            }
        }
        if first {
            let reward = a["first_rewards"][difficulty as usize - 1].clone();
            let t = self.teams.get_mut(team).unwrap();
            t.completed_difficulties.push(difficulty);
            if let Some(cap) = reward["level_cap"].as_u64() {
                t.level_cap = t.level_cap.max(cap as u32);
            }
            if let Some(defense) = reward["team_defense"].as_f64() {
                t.tech_defense = t.tech_defense.max(defense);
            }
            if let Some(level) = reward["heavy_level"].as_u64() {
                self.robots[i].level = self.robots[i].level.max(level as u32);
            }
            // A new best level refreshes the 45 s assembly invulnerability budget.
            for k in 0..self.robots.len() {
                if self.robots[k].team == team && self.robots[k].role == "heavy" {
                    if new_best {
                        self.robots[k].assembly_invulnerable_spent = 0.0;
                    }
                    self.apply_performance_2027(k, true);
                }
            }
        }
        let s = self.assemblies.get_mut(team).unwrap();
        s.stage = "complete".into();
        // The core re-initialises for a few seconds before it accepts the next unit.
        s.repeat_ready_at = now + n(&self.rules["assembly"], "core_reinit_s");
        s.core_units = 0;
        s.core_sources = None;
        s.recover_at = None;
        s.fail_reason = None;
        *s.successes_by_difficulty.entry(difficulty).or_default() += 1;
        self.event("assembly_success", json!({"team":team,"difficulty":difficulty,"first":first,"income_per_10s":self.teams[team].tech_income}));
    }
    pub(super) fn fail_assembly_2027(&mut self, team: &str, reason: &str) {
        let now = self.time();
        let rules = self.rules["assembly"].clone();
        // How long the core keeps the unit before salvaging it: at once when the operator already
        // lost contact (rule 88/89: 15 s off the card, then the core reclaims the unit), after the
        // operator's 15 s clearing window when the heavy was destroyed, and a short settle otherwise.
        let grace = match reason {
            "left_assembly_area" | "core_rotation" => 0.0,
            "heavy_destroyed" => n(&rules, "card_absence_fail_s"),
            _ => n(&rules, "salvage_delay_s"),
        };
        let s = self.assemblies.get_mut(team).unwrap();
        if !["unloading", "moving", "inserting"].contains(&s.stage.as_str()) {
            return;
        }
        s.stage = "failed".into();
        s.unload_step = 0;
        s.unload_elapsed = 0.0;
        // Keep both final poses until the remaining units have been recovered.
        if s.core_units == 0 {
            s.second = None;
        }
        s.fail_reason = Some(reason.into());
        s.recover_at = if s.core_units > 0 { Some(now + grace) } else { None };
        let difficulty = s.difficulty;
        self.event("assembly_failed", json!({"team":team,"difficulty":difficulty,"reason":reason}));
    }
    fn assembly_after_step_2027(&mut self) {
        let now = self.time();
        for team in ["red", "blue"] {
            self.salvage_core_units(team);
            let mut s = self.assemblies[team].clone();
            // The unload pre-stage runs on its own clock and holds the core still: the ore has to be
            // in the gripper before the socket starts moving. Its unit transfer happens at the end of
            // the clamp step, so it is the same `unit_pickup` carrier the rest of the game reads.
            if s.stage == "unloading" {
                let duration = match s.unload_step {
                    0 => n(&self.rules["assembly"], "unload_reach_s").max(0.05),
                    1 => n(&self.rules["assembly"], "unload_clamp_s").max(0.05),
                    _ => n(&self.rules["assembly"], "unload_extract_s").max(0.05),
                };
                if s.unload_elapsed + DT + 1e-8 >= duration {
                    if s.unload_step == 1 {
                        // Clamp finished: the unit leaves its bay and rides in the jaws. The bay count
                        // keeps including it (`from_bay`) so nothing else sees the robot suddenly
                        // empty: a strategy that only reads `carried_units` would otherwise turn
                        // around and drive back to the dispenser in the middle of the attempt. The
                        // bay is subtracted when the core actually takes the unit.
                        if let Some(i) = self.robots.iter().position(|r| r.team == team && r.role == "heavy") {
                            let (x, y, z, heading) = {
                                let r = &self.robots[i];
                                (r.x, r.y, r.z, r.heading)
                            };
                            if let Some(cargo) = &mut self.robots[i].dual_cargo {
                                cargo.unload(s.difficulty == 4);
                                self.robots[i].sync_bays();
                            } else if self.robots[i].unit_pickup.is_none() {
                                self.robots[i].unit_pickup = Some(pickup::PickupState {
                                    instance:None,withdrawn:false,
                                    stage: "carrying".into(),
                                    elapsed: 0.0,
                                    phase_elapsed: 0.0,
                                    progress: 1.0,
                                    point: [x, y, z + 0.7],
                                    direction: [heading.cos(), heading.sin(), 0.0],
                                    held: true,
                                    arm: 0,
                                    stall: 0.0,
                                    from_bay: true,
                                });
                            }
                        }
                    }
                    let state = self.assemblies.get_mut(team).unwrap();
                    if s.unload_step < 2 {
                        state.unload_step = s.unload_step + 1;
                        state.unload_elapsed = 0.0;
                    } else {
                        // The ore is out in front of the mast: only now does the core start moving.
                        state.stage = "moving".into();
                        state.ready_at = now + n(&self.sim, "core_move_delay_s");
                        state.started = state.ready_at;
                        state.unload_step = 0;
                        state.unload_elapsed = 0.0;
                    }
                } else {
                    self.assemblies.get_mut(team).unwrap().unload_elapsed = s.unload_elapsed + DT;
                }
                // Leaving the card during the unload still ends the attempt, exactly as it does while
                // the core is moving.
                if now - s.buffer_until >= n(&self.rules["assembly"], "card_absence_fail_s") {
                    self.fail_assembly_2027(team, "left_assembly_area");
                }
                continue;
            }
            if s.stage == "moving" && now >= s.ready_at
                && s.current_pose.iter().zip(s.pose).all(|(a,b)| (a-b).abs() <= 1e-6) {
                let state = self.assemblies.get_mut(team).unwrap();
                state.stage = "inserting".into();
                state.ready_at = now;
                state.started = now;
                s = state.clone();
            }
            if !["moving", "inserting"].contains(&s.stage.as_str()) {
                continue;
            }
            let limit = n(&self.rules["assembly"], "difficulty_4_time_limit_s");
            if s.stage == "inserting" && s.difficulty == 4 && now - s.started >= limit {
                self.fail_assembly_2027(team, "timeout");
            } else if self.assembly_pair_expired_2027(&s, now) {
                self.fail_assembly_2027(team, "pair_window");
            } else if now - s.buffer_until >= n(&self.rules["assembly"], "card_absence_fail_s") {
                self.fail_assembly_2027(team, "left_assembly_area");
            }
        }
    }

    // ---- Rune -------------------------------------------------------------------------
    fn start_rune_2027(&mut self, team: &str) {
        let was_activating = self.runes[team].status == "activating";
        self.start_rune(team);
        if !was_activating && self.runes[team].status == "activating" && self.runes[team].mode == "large" {
            // Both faces share a shaft: a new large activation resets its target function.
            self.rune_a = 0.780 + self.random() * (1.045 - 0.780);
            self.rune_omega = 1.884 + self.random() * (2.0 - 1.884);
            self.rune_phase[0] = self.time();
        }
    }
    pub(super) fn rune_motor_rates_2027(&self, now: f64) -> (f64, f64) {
        if !self.runes.values().any(|r| r.mode == "large" && r.status == "activating") {
            return (n(&self.rules["rune"], "small_speed_rad_s"), 0.0);
        }
        let phase = self.rune_omega * (now - self.rune_phase[0]);
        (self.rune_a * phase.sin() + 2.090 - self.rune_a,
         self.rune_a * self.rune_omega * phase.cos())
    }
    fn update_rune_motor_2027(&mut self) {
        self.update_rune_motor();
    }
    // Table 5-24 applies independently to each side, only on later attempts.
    pub(super) fn rune_min_ring_2027(&self, team: &str) -> f64 {
        let count = self.large_activations(team).min(2);
        if count == 0 { return 1.0; }
        self.rules["rune"]["large_rings_after_activations"][count.to_string()][0].as_f64().unwrap()
    }
    fn large_activations(&self, team: &str) -> u32 {
        self.rune_large_count.get(team).copied().unwrap_or(0)
    }

    // ---- After physics ----------------------------------------------------------------
    pub(super) fn after_step_2027(&mut self) {
        let frame_time = self.time();
        for drone in self.robots.iter_mut().flat_map(|r| &mut r.drones) {
            drone.update_flight_phase(frame_time);
        }
        self.update_referee_locks();
        let now = self.time();
        self.settle_equipment_2027();
        self.assembly_after_step_2027();
        self.update_launcher_unlocks();
        self.update_42_masks();
        for team in ["red", "blue"] {
            let stop = self.outposts[team].ever_destroyed || self.bases[opponent(team)].armor_open || now >= n(&self.rules["structures"], "outpost_stop_after_s");
            let outpost = self.outposts.get_mut(team).unwrap();
            if stop || outpost.rotation_stopped {
                if !outpost.rotation_stopped {
                    outpost.rotation_stopped = true;
                    outpost.rotation_stop_at = now;
                    outpost.rotation_stop_angle = outpost.rotation;
                }
                let fraction = ((now - outpost.rotation_stop_at) / 10.0).clamp(0.0, 1.0);
                let start = (outpost.rotation_stop_angle + std::f64::consts::PI).rem_euclid(std::f64::consts::TAU) - std::f64::consts::PI;
                outpost.rotation = (start * (1.0 - fraction)).rem_euclid(std::f64::consts::TAU);
            } else {
                outpost.rotation = (outpost.rotation + 0.8 * std::f64::consts::PI * (now / 5.0).min(1.0) * DT * self.rune_direction).rem_euclid(std::f64::consts::TAU);
            }
        }
        for i in 0..self.robots.len() {
            if self.robots[i].assembly_clear_until.is_some_and(|until| now + 1e-8 >= until) {
                self.robots[i].assembly_clear_until = None;
            }
            if self.robots[i].launcher == "installing" && !self.workbench_docked(i) {
                self.pause_launcher_install(i);
            }
        }
    }
    pub(super) fn check_winner_2027(&mut self) {
        let (red, blue) = (self.bases["red"].hp, self.bases["blue"].hp);
        if red <= 0.0 || blue <= 0.0 {
            let winner = if red == blue { None } else { Some(if red > blue { "red" } else { "blue" }.into()) };
            self.finish(winner, "base_destroyed");
            return;
        }
        if self.time() < self.duration {
            return;
        }
        let metric = |team: &str| {
            (
                self.teams[team].control.unwrap_or(0),
                self.teams[team].attack_damage,
                self.robots.iter().filter(|r| r.team == team && r.alive).map(|r| r.hp).sum::<f64>(),
            )
        };
        let winner = match metric("red").partial_cmp(&metric("blue")).unwrap() {
            std::cmp::Ordering::Greater => Some("red".into()),
            std::cmp::Ordering::Less => Some("blue".into()),
            _ => None,
        };
        self.finish(winner, "timeout");
    }
    pub(super) fn public_rule_summary_2027(&self) -> Value {
        json!({"season":"2027","source":self.rules["source"],"construction_source":self.rules["construction"]["source"],
            "physical_design_revision":"construction-2027-v1","physics_hz":physics::PHYSICS_HZ,"adaptations":self.rules["adaptations"],
            "match":self.rules["match"],"profile_defaults":self.rules["profiles"]["defaults"],
            "assembly":{"unlock_times_s":self.rules["assembly"]["unlock_times_s"]},
            "terrain_geometry":{
                "tunnel_passage_m":self.rules["terrain_geometry"]["tunnel_passage_m"],
                "tunnel_clearance_m":self.rules["terrain_geometry"]["tunnel_clearance_m"]
            },
            "logistics":self.rules["logistics"],"speed_limits":self.rules["speed_limits"],
            "sentry":self.rules["sentry"],"control":self.rules["control"],
            "radar_wave":self.rules["radar_wave"],"aerial":self.rules["aerial"],
            "full_rules_available":"sdk.rules(observation) or sdk.RULES_2027, sdk.DESIGNS and protected court.json"})
    }
    pub(super) fn position_snapshots(&self) -> Value {
        json!(self.positions)
    }
}

/// Step progress of one technology core.
#[derive(Clone, Serialize, Deserialize, Default)]
pub struct CoreProgress {
    pub inserted: f64,
    pub lifted: f64,
    pub flipped: f64,
    pub rotation: f64,
    pub target_rotation: f64,
    pub confirm: f64,
    pub confirmed: bool,
    /// Completion time of steps 2, 3, 4, 5 and 6.
    pub step_times: [Option<f64>; 5],
}
impl CoreProgress {
    pub fn new(target: f64) -> Self {
        Self { target_rotation: target, ..Default::default() }
    }
}

#[cfg(test)]
#[path = "field_2027_regression_tests.rs"]
mod field_2027_regression_tests;

#[cfg(test)]
#[path = "assembly_2027_regression_tests.rs"]
mod assembly_2027_regression_tests;
