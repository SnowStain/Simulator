//! Per-airframe orders. A strategy streams steering updates at 10 Hz, but dispatch
//! is paid once per sortie or structure change, never once per steering sample.
use super::*;
#[path="as4.rs"]
mod as4;

// Clearance to the armor ring and speed at which recognition may begin.
const STANDOFF: f64 = 0.9;
const DASH_STANDOFF: f64 = 0.45;
const POSITION_TOLERANCE: f64 = 0.07;
const HOVER_SPEED: f64 = 0.35;
// Approach between the two rear cover hinges, then fan out under the rail.
const REAR_LANE: f64 = 0.105;

// Timed final approach to the assigned cradle. Join the pad from the same
// side as the strategy's gantry exit, clear of the upright beside the pad.
#[derive(Clone)]
pub(crate) struct Homeward {
    bypass: Option<[f64; 3]>,
    outside: Option<[f64; 3]>,
    climb_until: f64,
    via: [f64; 3],
    transit_z: f64,
    align: f64,
    descend: f64,
    charge_s: f64,
}

impl Drone {
    /// A stable estimate for one acquisition or approach. This sequence is
    /// independent of the physics RNG and of the number of controller calls.
    pub(crate) fn sensor_error(&self, seed: i64, sample_tick: u64, channel: u32) -> f64 {
        let mut x = (seed as u64).wrapping_mul(0x9e3779b97f4a7c15)
            ^ (sample_tick << 16) ^ ((self.index as u64) << 8) ^ u64::from(channel);
        x = (x ^ (x >> 30)).wrapping_mul(0xbf58476d1ce4e5b9);
        x = (x ^ (x >> 27)).wrapping_mul(0x94d049bb133111eb);
        ((x ^ (x >> 31)) >> 11) as f64 / (1u64 << 52) as f64 - 1.
    }

    pub(crate) fn rear_attack_heading(&self) -> Option<f64> {
        let Mission::OnStation { station, .. } = &self.mission else { return None };
        self.rear_base.filter(|&side| !station.site.outpost && station.site.side == side)
            .map(structures::base_yaw)
    }

    fn blocks_launch(&self, clear_by: f64) -> bool {
        // A grounded aircraft below the deck cannot use its retry slot.
        // Keep the physical deck-clearance check in both launch schedulers.
        self.approach.as_ref().is_some_and(|h| h.align <= clear_by
            && !(h.climb_until > 0. && self.grounded && self.z < self.dock[2] - LIFT_STROKE))
    }

    fn recall(&mut self, now: f64, court: &Court, team: &str, cfg: &Value) {
        let h = &court.hangars[team];
        let (x, y) = (n(h, "x"), n(h, "y"));
        let (dx, dy) = (x - n(&court.rune, "x"), y - n(&court.rune, "y"));
        let (lane_x,lane_y) = if self.is_as4 { (self.dock[0], self.dock[1]) } else { (self.x,self.y) };
        let side = if (lane_y - y) * dx - (lane_x - x) * dy < 0.0 { -1.0 } else { 1.0 };
        let offset = 0.6 * side / dx.hypot(dy).max(1e-9);
        let align = now + n(cfg, "return_s");
        let descend = align + n(cfg, "align_s");
        self.land_at = descend + n(cfg, "descent_s");
        self.mission = Mission::Idle;
        self.run = None;
        // Returning in a single plane can leave adjacent guards pressed
        // nose-to-nose over the wrong pads. Separate the approach heights
        // by more than a level guard's full height before converging.
        let transit_z = n(cfg, "ceiling_m") - 0.1;
        let lane = if self.is_as4 { transit_z - 0.10 * ((self.index-1)/2) as f64 }
            else { transit_z - 0.07 * (self.index-1) as f64 };
        // Scouts return from the opposite half. Cross midfield outside
        // the opposing deck and the rotating rune, on our hangar's side.
        let bypass = (self.assignment.as_deref() == Some("scout")
            && (self.x - x) * dx.signum() < -2.5).then_some([
                x - dx.signum() * (1.7 + 0.25 * (self.index-1) as f64),
                y + dy.signum() * (1.1 + 0.28 * (self.index-1) as f64),
                transit_z,
            ]);
        self.approach = Some(Homeward {
            outside: bypass.map(|_| [x + dx.signum()*0.85, y + dy.signum()*1.1, transit_z]),
            bypass,
            climb_until: 0.,
            via: [self.dock[0] - dy * offset, self.dock[1] + dx * offset, lane],
            transit_z,
            align,
            descend,
            charge_s: n(cfg, "charge_s"),
        });
    }

    // Return legs supply setpoints to the same controller as free flight. Only a
    // slow vehicle inside its own cradle may latch at the end of the descent.
    pub(crate) fn home_target(&self, now: f64) -> Option<[f64; 3]> {
        let h = self.approach.as_ref()?;
        if active_until(h.climb_until, now) {
            return Some([self.x, self.y, h.via[2]]);
        }
        if active_until(h.align, now) {
            return Some(h.bypass.or(h.outside).unwrap_or(h.via));
        }
        let smooth = |t: f64| {
            let u = t.clamp(0., 1.);
            u * u * (3. - 2. * u)
        };
        if active_until(h.descend, now) {
            // The holding lanes are too low to cross a neighbouring pad
            // during its descent. Climb outside the deck, traverse in the
            // middle half of alignment, then brake over our own platform.
            let phase = (now - h.align) / (h.descend - h.align);
            let across = smooth(2. * phase - 0.5);
            return Some([
                h.via[0] + (self.dock[0] - h.via[0]) * across,
                h.via[1] + (self.dock[1] - h.via[1]) * across,
                h.transit_z,
            ]);
        }
        let down = smooth((now - h.descend) / (self.land_at - h.descend));
        Some([self.dock[0], self.dock[1], h.transit_z + (self.dock[2] - if self.is_as4 { 0.004 } else { 0. } - h.transit_z) * down])
    }

    pub(crate) fn move_lift(&mut self, dt: f64, enabled: bool) {
        let rising = enabled && (self.launch_until > 0. || matches!(self.mission, Mission::Dispatch { .. }));
        let step = if rising { dt } else { -dt };
        self.lift_progress = (self.lift_progress + step / 2.2).clamp(0., 1.);
        let t = self.lift_progress;
        self.lift_drop_m = LIFT_STROKE * (1. - t*t*(3.-2.*t));
    }

    pub(crate) fn latch(&mut self, now: f64) {
        let h = self.approach.take().unwrap();
        self.charge_until = now + h.charge_s;
        self.state = "docked".into();
        self.land_at = 0.;
        self.launch_until = 0.;
        self.recover_until = 0.;
        self.escape = None;
        self.motor_thrust = 0.;
        self.commanded_accel = [0.; 3];
        self.power_w = 0.;
    }

    // A referee stop cancels the sortie without inflicting collision wear.
    pub(crate) fn stop_rotors(&mut self) {
        let integrity = self.integrity;
        self.disable();
        self.integrity = integrity;
        self.shaft_rad_s = [0.; 4];
        self.departure = None;
    }

    pub(crate) fn disable(&mut self) {
        self.assignment = None;
        self.state = "disabled".into();
        self.integrity = 0.;
        self.motor_thrust = 0.;
        self.commanded_accel = [0.; 3];
        self.power_w = 0.;
        self.mission = Mission::Idle;
        self.approach = None;
        self.run = None;
        self.escape = None;
        self.land_at = 0.;
        self.charge_until = 0.;
        self.launch_until = 0.;
        self.recover_until = 0.;
    }

    pub(crate) fn recover(&mut self, now: f64, cfg: &Value, normal: [f64; 3]) {
        if self.state != "flying" || active_until(self.recover_until, now) {
            return;
        }
        self.run = None;
        self.recover_until = now + n(cfg, "recovery_s");
        self.mission.repeat(self.recover_until, n(cfg, "wait_s"), n(cfg, "recognition_s"));
        self.set_escape(normal);
    }

    pub(crate) fn set_escape(&mut self, normal: [f64; 3]) {
        let pos = [self.x, self.y, self.z];
        self.escape = Some(std::array::from_fn(|j| pos[j] + DASH_STANDOFF * normal[j]));
    }

    pub(super) fn update_flight_phase(&mut self, now: f64) {
        let (phase, end) = if self.state == "disabled" || self.state == "down" {
            ("", 0.)
        } else if active_until(self.recover_until, now) {
            ("recover", self.recover_until)
        } else if let Some(h) = &self.approach {
            if active_until(h.align, now) {
                ("return", h.align)
            } else if active_until(h.descend, now) {
                ("align", h.descend)
            } else {
                ("descend", self.land_at)
            }
        } else if active_until(self.charge_until, now) {
            ("charge", self.charge_until)
        } else if active_until(self.launch_until, now) {
            ("launch", self.launch_until)
        } else {
            match &self.mission {
                Mission::Queued { .. } => ("queued", 0.),
                Mission::Dispatch { until, .. } => ("dispatch", *until),
                Mission::Positioning { until, .. } if active_until(*until, now) => ("position", *until),
                Mission::OnStation { recognize_at, .. } if active_until(*recognize_at, now) => {
                    ("wait", *recognize_at)
                }
                Mission::OnStation { ready_at, .. } if active_until(*ready_at, now) => ("recognize", *ready_at),
                _ => ("", 0.),
            }
        };
        if self.flight_phase != phase {
            self.flight_phase = phase.into();
        }
        self.phase_until = end;
    }
}

#[derive(Clone, Copy, PartialEq)]
struct Site {
    outpost: bool,
    side: &'static str,
}

#[derive(Clone)]
pub(super) struct Station {
    site: Site,
    point: [f64; 3],
}

#[derive(Clone, Default)]
pub(super) enum Mission {
    #[default]
    Idle,
    Queued {
        since: u64,
        order: Value,
    },
    Dispatch {
        until: f64,
        order: Value,
    },
    Returning {
        order: Value,
    },
    Positioning {
        until: f64,
        station: Option<Station>,
    },
    OnStation {
        station: Station,
        recognize_at: f64,
        ready_at: f64,
    },
}

#[cfg(test)]
impl Drone {
    pub(crate) fn ready_at_outpost(&mut self, side: &'static str, point: [f64; 3]) {
        [self.x, self.y, self.z] = point;
        self.state = "flying".into();
        self.mission = Mission::OnStation {
            station: Station { site: Site { outpost: true, side }, point },
            recognize_at: 0.0,
            ready_at: 0.0,
        };
    }
}

impl Mission {
    pub(super) fn ready_target(&self, now: f64) -> Option<(bool, &'static str)> {
        match self {
            Self::OnStation { station, ready_at, .. } if !active_until(*ready_at, now) => {
                Some((station.site.outpost, station.site.side))
            }
            _ => None,
        }
    }

    pub(super) fn repeat(&mut self, recovered: f64, wait: f64, recognition: f64) {
        if let Self::OnStation { recognize_at, ready_at, .. } = self {
            *recognize_at = recovered + wait;
            *ready_at = *recognize_at + recognition;
        }
    }
}

fn waypoint(cmd: &Value) -> Option<[f64; 3]> {
    let [x, y, z] = cmd["goto"].as_array()?.as_slice() else { return None };
    Some([x.as_f64()?, y.as_f64()?, z.as_f64()?])
}

fn returning(cmd: &Value) -> bool {
    cmd["dock"] == true || cmd["land"] == true
}

impl Site {
    // Measure from the armor ring, not the instantaneous face of a rotating plate.
    // Two plates of one outpost therefore share the same recovery cycle.
    fn station(self, engine: &Engine, b: &Base, d: &Drone, goal: Option<[f64; 3]>) -> Option<Station> {
        let (dx, dy) = (d.x - b.x, d.y - b.y);
        let distance = dx.hypot(dy);
        let plates = engine.field_plates_2027(b, self.outpost);
        let gap = |p: &structures::Plate, point: [f64; 3]| {
            let radius = (p.center[0] - b.x).hypot(p.center[1] - b.y);
            let r = (point[0] - b.x).hypot(point[1] - b.y);
            (r - radius).hypot(point[2] - p.center[2])
        };
        let pos = [d.x, d.y, d.z];
        let plate = plates.iter().min_by(|a, b| gap(a, pos).total_cmp(&gap(b, pos)))?;
        if gap(plate, pos) > STANDOFF + POSITION_TOLERANCE {
            return None;
        }
        let point = if let Some(g) = goal {
            if !plates.iter().any(|p| gap(p, g) <= STANDOFF + POSITION_TOLERANCE) {
                return None;
            }
            g
        } else {
            // A velocity-only order has no waypoint. Brake in front of the armor
            // so holding full forward cannot pin the drone to it before the dash.
            let radius = (plate.center[0] - b.x).hypot(plate.center[1] - b.y);
            let scale = (radius + DASH_STANDOFF) / distance.max(1e-9);
            [b.x + dx * scale, b.y + dy * scale, plate.center[2]]
        };
        Some(Station { site: self, point })
    }
}

impl Engine {
    pub(super) fn assign_flight(&mut self, i: usize, index: Option<u64>, mode: &str,
                                pilot: Option<crate::AiDifficulty>) -> Result<(),String> {
        let now = self.time();
        let r = &mut self.robots[i];
        if r.red_card || !r.alive {return Err("机库已停用".into());}
        let mut accepted = false;
        for d in &mut r.drones {
            if index.is_some_and(|k| k != d.index as u64) {continue;}
            if d.state == "disabled" || d.battery_wh <= 0. {
                if index.is_some() {return Err("该机已停用".into());}
                continue;
            }
            accepted = true;
            if d.air_skill != pilot || mode != "intercept" { d.guard = None; }
            d.air_skill = pilot;
            if d.assignment.as_deref() == Some(mode) {continue;}
            d.assignment = Some(mode.into());
            // A new task on a waiting aircraft keeps its place and lift position.
            if mode == "dock" || d.state != "docked" {
                d.mission = Mission::Idle;
            }
            d.run = None;
            if mode=="dock" && d.state=="flying" && d.approach.is_none() {
                d.recall(now, &self.court, &r.team, &self.sim["drone_flight"]);
            }
        }
        if !accepted {return Err("没有可用的指定机位".into());}
        if index.is_none() {r.drone_mode = mode.into();}
        Ok(())
    }

    fn drone_station(&self, team: &str, d: &Drone, goal: Option<[f64; 3]>) -> Option<Station> {
        for side in ["red", "blue"] {
            let b = &self.outposts[side];
            if b.hp > 0.0 && b.owner.as_deref() != Some(team) {
                let site = Site { outpost: true, side };
                if let Some(station) = site.station(self, b, d, goal) {
                    return Some(station);
                }
            }
        }
        let side = opponent(team);
        let b = &self.bases[side];
        if b.hp > 0.0 {
            return Site { outpost: false, side }.station(self, b, d, goal);
        }
        None
    }

    // Single-player autopilot. Distinct bearings keep the approach corridors
    // apart. Continue a committed run only until contact or a missed pass.
    fn attack_order(&self, i: usize, k: usize) -> (Value, Option<([f64; 3], f64)>, Option<&'static str>) {
        let r = &self.robots[i];
        let d = &r.drones[k];
        let now = self.time();
        let enemy = opponent(&r.team);
        let home = opponent(enemy);
        let site = [enemy, home].into_iter().find(|side| {
            let o = &self.outposts[*side];
            o.hp > 0. && o.owner.as_deref() != Some(&r.team)
        });
        if site.is_none() && (self.bases[enemy].hp <= 0. || self.structure_defense(enemy, false) >= 1.) {
            return (json!({"dock":true}), None, None);
        }
        let outpost = site.is_some();
        let side = site.unwrap_or(enemy);
        let b = if outpost { &self.outposts[side] } else { &self.bases[side] };
        let plates = self.field_plates_2027(b, outpost);
        let plate = &plates[k % plates.len()];
        let spin = if outpost && !b.rotation_stopped {
            0.8 * std::f64::consts::PI * (now / 5.).min(1.) * self.rune_direction
        } else { 0. };
        let angle = plate.normal[1].atan2(plate.normal[0]);
        let bearing = if spin != 0. {
            // The dock layout determines the order of the lateral lanes.
            let axis = (r.y - b.y).atan2(r.x - b.x);
            let lane = (d.dock[1] - r.y) * axis.cos() - (d.dock[0] - r.x) * axis.sin();
            let rank = r.drones.iter().filter(|other| {
                (other.dock[1] - r.y) * axis.cos() - (other.dock[0] - r.x) * axis.sin() < lane
            }).count();
            axis + (rank as f64 - (r.drones.len()-1) as f64 * 0.5) * 0.72
        } else { angle };
        let (sin, cos) = bearing.sin_cos();
        let radial = (plate.center[0] - b.x).hypot(plate.center[1] - b.y);
        // The rear faces point up into the detector rail. Line up behind
        // the base, 10 mm above the low edge of each inclined panel.
        let rear = (!outpost && self.step_base_armor && plate.face > 3).then_some(side);
        let normal = if rear.is_some() { [-b.yaw.cos(), 0., 0.] }
            else if outpost { [cos, sin, 0.] }
            else if self.step_base_armor && plate.face >= 3 { [0.8*cos,0.8*sin,0.6] }
            else { plate.normal };
        let mut point = if outpost {
            [b.x + cos * radial, b.y + sin * radial, plate.center[2]]
        } else { plate.center };
        // Stagger aircraft sharing a fixed plate along its normal.
        let standoff = if rear.is_some() {
            point[1] = b.y + REAR_LANE * sin.signum();
            point[2] += 0.010 - plate.height * 0.5 * plate.normal[0].hypot(plate.normal[1]);
            STANDOFF
        } else { DASH_STANDOFF };
        let gap = if let Some(skill) = d.air_skill.filter(|_| spin != 0.) {
            // Separate lanes already cover a rotating outpost. A longer,
            // straight run-up builds enough normal speed for the 50 ms
            // contact rule. Keep these points inside the legal 0.9 m ring.
            [0.57, 0.62, 0.68, 0.75][skill.air_index()]
        } else {
            standoff + 0.3 * (k / plates.len()) as f64
        };
        for j in 0..3 { point[j] += gap * normal[j]; }
        let go = json!({"goto": point});
        if d.mission.ready_target(now) != Some((outpost, side)) || active_until(d.recover_until,now) {
            return (go, None, rear);
        }
        let hardware = &self.robot_models[&r.design_slot().to_string()]["drone"];
        let rear_steering = || {
            // Start the bank before the hinge so the guard clears it and
            // reaches the outer corner with a lateral velocity component.
            let lane = if (d.x - b.x).abs() < 0.80 { 0.220 } else { REAR_LANE };
            let dy = b.y + lane * sin.signum() - d.y;
            let speed = n(hardware, "speed_reference_mps");
            [b.yaw.cos() * 3.1 / speed, (5. * dy - 0.35 * d.vy) / speed,
                4. * (point[2] - d.z) / n(hardware, "climb_mps")]
        };
        if let Some((direction, until)) = d.run {
            if active_until(until,now) {
                let direction = if rear.is_some() { rear_steering() } else { direction };
                return (json!({"move":direction}), Some((direction,until)), rear);
            }
        }
        let distance = (d.x-point[0]).hypot(d.y-point[1]).hypot(d.z-point[2]);
        if distance > POSITION_TOLERANCE || d.vx.hypot(d.vy).hypot(d.vz) > HOVER_SPEED {
            return (go,None,rear);
        }
        let acceleration = 9.81 * n(hardware,"tilt_limit_rad").tan();
        // Lead by the acceleration-limited run plus the attitude loop's rise time.
        let lead = (2. * (gap - n(hardware,"radius_m")) / acceleration).sqrt() + 0.125;
        // A noisy estimate of the armour's motion needs a longer observation.
        // This delays only the AI's decision, never the referee's ready time.
        // Once a run starts its steering is held until contact or a missed pass.
        let mut phase_bias = 0.;
        let mut heading_bias = 0.;
        if let (Some(skill), Mission::OnStation { ready_at, recognize_at, .. }) = (d.air_skill, &d.mission) {
            let ix = skill.air_index();
            let stamp = (*ready_at / DT).round() as u64;
            let uncertainty = d.sensor_error(self.seed, stamp, 16) * [3.33, 1.82, 1.28, 1.087][ix];
            let integration = (ready_at - recognize_at) * (uncertainty.powi(2) - 1.).max(0.);
            if now + 1e-8 < ready_at + integration { return (go, None, rear); }
            phase_bias = d.sensor_error(self.seed, stamp, 17) * [0.39, 0.26, 0.15, 0.025][ix];
            heading_bias = d.sensor_error(self.seed, stamp, 18) * [0.24, 0.18, 0.12, 0.025][ix];
        }
        let error = angle + spin * lead - bearing + if spin == 0. { 0. } else { phase_bias };
        if error.sin().atan2(error.cos()).abs() > 0.13 { return (go,None,rear); }
        let mut direction = if rear.is_some() { rear_steering() } else { normal.map(|x| -x) };
        if heading_bias != 0. {
            let (s, c) = heading_bias.sin_cos();
            let [x, y, z] = direction;
            direction = [x*c - y*s, x*s + y*c, z];
        }
        (json!({"move":direction}), Some((direction,now + lead + 0.10)), rear)
    }

    pub(super) fn drone_orders(&mut self, i: usize, rpc: &mut Value) {
        if !rpc.is_object() {
            *rpc = json!({});
        }
        if rpc.get("drones").is_some_and(|v| !v.is_object()) {
            rpc["drones"] = json!({});
        }
        let now = self.time();
        let cfg = &self.sim["drone_impact"];
        let (delay, travel) = (n(cfg, "command_delay_s"), n(cfg, "positioning_s"));
        let (wait, recognition) = (n(cfg, "wait_s"), n(cfg, "recognition_s"));
        let flight = &self.sim["drone_flight"];
        let home_s = n(flight, "return_s") + n(flight, "align_s") + n(flight, "descent_s");
        let team = self.robots[i].team.clone();
        for k in 0..self.robots[i].drones.len() {
            self.robots[i].drones[k].rear_base = None;
            let r = &self.robots[i];
            let d = &r.drones[k];
            if !r.alive || d.state == "disabled" || d.battery_wh <= 0.0 {
                continue;
            }
            let key = d.index.to_string();
            if let Some(h) = &d.approach {
                if h.bypass.is_none() && h.outside.is_some_and(|p| (d.x-p[0]).hypot(d.y-p[1]) < 0.55) {
                    self.robots[i].drones[k].approach.as_mut().unwrap().outside = None;
                    rpc["drones"][key] = Value::Null;
                    continue;
                }
            }
            if d.approach.as_ref().and_then(|h| h.bypass)
                .is_some_and(|p| (d.x-p[0]).hypot(d.y-p[1]) < 0.65) {
                self.robots[i].drones[k].approach.as_mut().unwrap().bypass = None;
                rpc["drones"][key] = Value::Null;
                continue;
            }
            // A missed capture must not keep sliding every other landing
            // forward forever. Allow settling, then climb clear and rejoin
            // behind the other reservations using the normal flight controller.
            if d.approach.is_some() && now >= d.land_at + 1.0 {
                let last = r.drones.iter().filter(|other| other.approach.is_some())
                    .map(|other| other.land_at).fold(0., f64::max);
                let d = &mut self.robots[i].drones[k];
                let h = d.approach.as_mut().unwrap();
                let restart = now.max(d.recover_until);
                h.bypass = None;
                h.outside = None;
                h.climb_until = restart + n(flight, "launch_s");
                h.descend = (restart + n(flight, "return_s") + n(flight, "align_s")).max(last);
                h.align = h.descend - n(flight, "align_s");
                d.land_at = h.descend + n(flight, "descent_s");
                rpc["drones"][key] = Value::Null;
                continue;
            }
            if d.approach.is_some() || active_until(d.charge_until, now) {
                rpc["drones"][key] = Value::Null;
                continue;
            }
            if d.state == "flying" && d.land_at > 0.0 && !active_until(d.land_at - home_s, now) {
                self.robots[i].drones[k].recall(now, &self.court, &team, flight);
                rpc["drones"][key] = Value::Null;
                continue;
            }
            if rpc["drones"][&key]["attack"] == true {
                let (order, run, rear) = self.attack_order(i, k);
                rpc["drones"][&key] = order;
                self.robots[i].drones[k].run = run;
                self.robots[i].drones[k].rear_base = rear;
            }
            let r = &self.robots[i];
            let d = &r.drones[k];
            let cmd = &rpc["drones"][&key];
            let goal = waypoint(cmd);
            let steering =
                cmd["launch"] == true || goal.is_some() || cmd["move"].as_array().is_some_and(|v| v.len() == 3);
            let recall = returning(cmd);
            let near = if matches!(d.mission, Mission::Positioning { .. } | Mission::OnStation { .. })
                && d.state == "flying"
                && d.assignment.as_deref().unwrap_or("attack") == "attack"
                && !recall
            {
                self.drone_station(&r.team, d, goal)
            } else {
                None
            };
            let d = &mut self.robots[i].drones[k];
            if active_until(d.recover_until, now) {
                if let Mission::OnStation { station, .. } = &d.mission {
                    rpc["drones"][key] = json!({"goto":station.point});
                } else {
                    rpc["drones"][key] = Value::Null;
                }
                continue;
            }
            if d.state != "flying" {
                if recall || !matches!(d.mission, Mission::Queued { .. } | Mission::Dispatch { .. }) {
                    d.mission = Mission::Idle;
                }
                if recall {
                    rpc["drones"][key] = Value::Null;
                    continue;
                }
            }
            // A recall cancels attack clearance. Returning to attack is a new order.
            let changed = match &d.mission {
                Mission::Dispatch { order, .. } | Mission::Returning { order } => {
                    (steering || recall)
                        && (returning(order) != recall
                            || (recall && (order["land"] == true) != (cmd["land"] == true)))
                }
                Mission::OnStation { station, .. } => near.as_ref().map(|s| s.site) != Some(station.site),
                Mission::Positioning { .. } => recall,
                Mission::Idle | Mission::Queued { .. } => false,
            };
            if changed {
                d.mission = Mission::Idle;
            }
            match &mut d.mission {
                Mission::Idle if steering && d.state == "docked" => {
                    d.mission = Mission::Queued { since: self.tick, order: cmd.clone() };
                    rpc["drones"][key] = Value::Null;
                }
                Mission::Queued { order, .. } => {
                    if steering {
                        *order = cmd.clone();
                    }
                    rpc["drones"][key] = Value::Null;
                }
                Mission::Idle if steering || recall => {
                    d.mission = Mission::Dispatch { until: now + delay, order: cmd.clone() };
                    rpc["drones"][key] = Value::Null;
                }
                Mission::Idle => {
                    if !cmd.is_null() {
                        rpc["drones"][key] = Value::Null;
                    }
                }
                Mission::Returning { order } => rpc["drones"][key] = order.clone(),
                Mission::Dispatch { until, order } => {
                    if steering || recall {
                        *order = cmd.clone();
                    }
                    if active_until(*until, now) {
                        rpc["drones"][key] = Value::Null;
                    } else {
                        let outgoing = order.take();
                        if outgoing["dock"] == true {
                            d.recall(now, &self.court, &team, flight);
                            rpc["drones"][key] = Value::Null;
                            continue;
                        }
                        let next = if outgoing["land"] == true {
                            Mission::Returning { order: outgoing.clone() }
                        } else {
                            if d.state != "flying" {
                                d.launch_until = now + n(flight, "launch_s");
                                d.land_at = now + n(flight, "sortie_s");
                            }
                            Mission::Positioning { until: now.max(d.launch_until) + travel, station: None }
                        };
                        rpc["drones"][key] = outgoing;
                        d.mission = next;
                    }
                }
                Mission::Positioning { until, station } => {
                    let Some(near) = near else {
                        *station = None;
                        continue;
                    };
                    // A moving plate may produce a different waypoint every policy
                    // tick. Settle at one approach point before tracking the plate.
                    if station.as_ref().map(|s| s.site) != Some(near.site) {
                        *station = Some(near);
                    }
                    let hold = station.as_ref().unwrap();
                    let [x, y, z] = hold.point;
                    rpc["drones"][key] = json!({"goto":hold.point});
                    if !active_until(*until, now)
                        && (d.x - x).hypot(d.y - y).hypot(d.z - z) <= POSITION_TOLERANCE
                        && d.vx.hypot(d.vy).hypot(d.vz) <= HOVER_SPEED
                    {
                        d.mission = Mission::OnStation {
                            station: hold.clone(),
                            recognize_at: now + wait,
                            ready_at: now + wait + recognition,
                        };
                    }
                }
                Mission::OnStation { station, recognize_at, ready_at } => {
                    if active_until(*recognize_at, now) || (active_until(*ready_at, now) && goal.is_none()) {
                        rpc["drones"][key] = json!({"goto":station.point});
                    }
                }
            }
        }
        if self.robots[i].alive && !self.robots[i].red_card {
            if self.robots[i].design_slot() == 2764 {
                self.robots[i].arbitrate_bays(now, delay, flight);
            } else {
                Self::schedule_deck(&mut self.robots[i], now, delay, flight);
            }
        }
    }

    fn schedule_deck(r: &mut Robot, now: f64, delay: f64, flight: &Value) {
        // Reserve one final descent at a time, including a simultaneous recall.
        // A late arrival holds the next aircraft above its own descent path.
        let mut inbound = [0usize; 4];
        let mut count = 0;
        for (k, d) in r.drones.iter().enumerate() {
            if d.approach.is_some() {
                inbound[count] = k;
                count += 1;
            }
        }
        inbound[..count].sort_by(|&a, &b| r.drones[a].land_at.total_cmp(&r.drones[b].land_at));
        let mut available = 0_f64;
        for &k in &inbound[..count] {
            let d = &mut r.drones[k];
            let h = d.approach.as_mut().unwrap();
            let hold = (available - h.descend).max(0.);
            h.align += hold;
            h.descend += hold;
            d.land_at += hold;
            available = d.land_at.max(now + DT);
        }

        // A platform starts only after the previous climb has actually cleared
        // the deck. Give arrivals priority over a new dispatch and climb.
        let clear_by = now + delay + n(flight, "launch_s");
        if r.drones.iter().any(|d| {
            (d.state == "docked" && (matches!(d.mission, Mission::Dispatch { .. }) || d.lift_progress > 1e-6))
                || (d.state == "flying" && (active_until(d.launch_until, now)
                    || d.blocks_launch(clear_by)
                    || ((d.x - r.x).hypot(d.y - r.y) < 0.34 && d.z >= r.z)))
        }) {
            return;
        }
        let next = r.drones.iter_mut().filter_map(|d| {
            if let Mission::Queued { since, .. } = d.mission {
                Some(((since, d.index), d))
            } else { None }
        }).min_by_key(|(key, _)| *key);
        if let Some((_, d)) = next {
            if let Mission::Queued { order, .. } = &mut d.mission {
                d.mission = Mission::Dispatch { until: now + delay, order: order.take() };
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    #[ignore = "aircrew calibration: run with --release --ignored"]
    fn graded_drone_sorties_both_hangars() {
        use crate::AiDifficulty::*;
        let mut ratios = [0.; 4];
        for pilot in [Group, Top16, Top8, Final] {
            let mut hits = 0;
            let mut sorties = 0;
            for seed in 0..8 {
                let mut m = Engine::new_with_terrain(seed, 420., "rmuc2027", Some([
                    ("red".into(), vec![crate::Deployment {slot:6,model:2764}]),
                    ("blue".into(), vec![crate::Deployment {slot:6,model:2761}]),
                ].into()), None, true).unwrap();
                m.set_ai_difficulty(pilot);
                for team in ["red", "blue"] { m.disable_darts(team); }
                let modes = json!({"red":{"6":"ai"},"blue":{"6":"ai"}});
                let mut launched = std::collections::BTreeSet::new();
                let controller = Default::default();
                for tick in 0..1080 {
                    let mut cmd = if tick == 0 {
                        json!({"player_drive":true,"player_field":true,"step_base_armor":true})
                    } else { json!({}) };
                    m.command_ai_hangars(&modes, &mut cmd, &controller);
                    m.advance(&cmd);
                    for drone in m.robots.iter().flat_map(|r| &r.drones) {
                        if drone.state == "flying" && drone.assignment.as_deref()==Some("attack") {
                            launched.insert(drone.id.clone());
                        }
                    }
                }
                sorties += launched.len();
                hits += m.robots.iter().flat_map(|r| &r.drones)
                    .filter(|d| launched.contains(&d.id) && d.strikes > 0).count();
            }
            println!("{pilot:?} {hits}/{sorties} sorties with valid contact");
            assert!(sorties > 0);
            ratios[pilot.index()] = hits as f64 / sorties as f64;
        }
        assert!(ratios.windows(2).all(|w| w[0] < w[1]), "{ratios:?}");
    }

    fn order(m: &mut Engine, i: usize, tick: u64, cmd: Value) -> Value {
        m.tick = tick;
        let mut rpc = json!({"drones":{"1":cmd}});
        m.drone_orders(i, &mut rpc);
        rpc["drones"]["1"].take()
    }

    #[test]
    fn drone_escapes_base_receiver_and_rail_on_both_teams() {
        for (team, id, sign) in [("blue","red-6",-1.),("red","blue-6",1.)] {
            let mut m = Engine::new_with_lineups(42,420.,"rmuc2027",Some([
                ("red".into(), vec![crate::Deployment {slot:6,model:2764}]),
                ("blue".into(), vec![crate::Deployment {slot:6,model:2761}]),
            ].into())).unwrap();
            m.advance(&json!({"player_field":true,"step_base_armor":true}));
            let i = m.robots.iter().position(|r| r.id==id).unwrap();
            let b = &m.bases[team];
            let (x,y,z) = (b.x,b.y,b.z);
            // Embedded at the green lens, drifting against the rail end,
            // incoming at cruise speed and descending on the carriage.
            let cases = [
                ([x+sign*0.09,y,z+1.04], [0.;3]),
                ([x+sign*0.12,y+0.39,z+1.03], [-0.1*sign,0.,0.]),
                ([x+sign*0.31,y-0.34,z+1.04], [-6.*sign,0.,0.]),
                ([x,y,z+1.30], [0.,0.,-2.]),
            ];
            for (k,(at,v)) in cases.into_iter().enumerate() {
                let d = &mut m.robots[i].drones[k];
                d.state="flying".into();
                [d.x,d.y,d.z]=at;
                [d.vx,d.vy,d.vz]=v;
                d.land_at=60.;
                m.physics.as_mut().unwrap().place_drone(i,k,at,v);
            }
            for tick in 0..30 {
                m.advance(&json!({}));
                for (k,d) in m.robots[i].drones.iter().enumerate() {
                    let half = m.physics.as_ref().unwrap().drone_half_extents(i,k);
                    let front = (d.x-x)*sign-half[0];
                    let bottom = d.z-z-half[2];
                    let separation = if k==3 {bottom-1.1815} else {front-if k==0 {0.1035} else {0.066}};
                    assert!(separation>=-1e-6, "{team} {tick} {k} {front} {bottom}");
                    if tick==29 {
                        assert!(separation>0.18,"{team} {k} still pinned: {separation}");
                        assert_eq!(d.state,"flying");
                        assert_eq!(d.strikes,0);
                    }
                }
            }
        }
    }

    #[test]
    fn drone_rear_base_launch_from_both_hangars() {
        let mut m = Engine::new_with_lineups(42,80.,"rmuc2027",Some([
            ("red".into(), vec![crate::Deployment {slot:6,model:2764}]),
            ("blue".into(), vec![crate::Deployment {slot:6,model:2761}]),
        ].into())).unwrap();
        m.advance(&json!({"player_field":true,"step_base_armor":true}));
        for team in ["blue","red"] {
            m.outposts.get_mut(team).unwrap().hp=0.;
            m.positions.get_mut(&format!("{team}_outpost")).unwrap().controller=opponent(team).into();
        }
        let mut hits = [[0; 2]; 2];
        for tick in 0..740 {
            let mut cmd=json!({});
            if tick==0 {
                cmd["commander"]=json!(["red","blue"].map(|team| json!({
                    "team":team,"slot":6,"request_id":team,"action":{"drone_mode":"attack"}
                })));
            }
            m.advance(&cmd);
            for (i, r) in m.robots.iter().enumerate() {
                for (lane, d) in r.drones[1..=2].iter().enumerate() {
                    for e in m.events.iter().filter(|e| e["type"] == "drone_strike" && e["drone"] == d.id) {
                        assert_eq!(e["target_team"], opponent(&r.team));
                        assert_eq!(e["face"], lane + 4);
                        assert_eq!(e["valid"], true, "{e}");
                        assert_eq!(e["damage"], 200.);
                        hits[i][lane] += 1;
                    }
                }
            }
        }
        for team in hits {
            assert!(team.iter().all(|&n| n > 0), "{hits:?}");
        }
    }

    #[test]
    fn drone_rear_base_level_dash_hits_twice() {
        for (team, id, sign) in [("blue","red-6",-1.),("red","blue-6",1.)] {
            let mut m = Engine::new_with_lineups(42,80.,"rmuc2027",Some([
                ("red".into(), vec![crate::Deployment {slot:6,model:2764}]),
                ("blue".into(), vec![crate::Deployment {slot:6,model:2761}]),
            ].into())).unwrap();
            m.advance(&json!({"player_field":true,"step_base_armor":true}));
            m.outposts.get_mut(team).unwrap().hp=0.;
            m.positions.get_mut(&format!("{team}_outpost")).unwrap().controller=opponent(team).into();
            // Cover both the closed and the fully opened shell.
            m.bases.get_mut(team).unwrap().armor_open = team == "red";
            let i=m.robots.iter().position(|r|r.id==id).unwrap();
            let b=&m.bases[team];
            let (x,y,z)=(b.x,b.y,b.z);
            for k in 1..=2 {
                let at=[x+sign*2.5,y+sign*(1.5-k as f64)*1.2,z+1.55];
                let d=&mut m.robots[i].drones[k];
                d.state="flying".into();
                d.land_at=60.;
                d.assignment=Some("attack".into());
                d.mission=Mission::Positioning{until:0.,station:None};
                [d.x,d.y,d.z]=at;
                m.physics.as_mut().unwrap().place_drone(i,k,at,[0.;3]);
            }
            let before = b.hp;
            for _ in 0..340 {
                m.advance(&json!({}));
                for d in &m.robots[i].drones[1..=2] {
                    assert_eq!(d.state, "flying");
                    if d.run.is_some() {
                        assert!((0.83..0.89).contains(&(d.z - z)), "{} z={}", d.id, d.z - z);
                        assert!(d.vz.abs() < 0.15);
                    }
                }
            }
            for d in &m.robots[i].drones[1..=2] {
                assert_eq!(d.strikes, 2, "{}", d.id);
                assert!((d.x - x) * sign < -0.6, "{} stuck after rebound", d.id);
            }
            assert_eq!(before - m.bases[team].hp, 800.);
        }
    }

    #[test]
    fn drone_base_sortie_clears_receiver_after_attack() {
        let mut m = Engine::new_with_lineups(42,80.,"rmuc2027",Some([
            ("red".into(), vec![crate::Deployment {slot:6,model:2764}]),
            ("blue".into(), vec![crate::Deployment {slot:6,model:2761}]),
        ].into())).unwrap();
        m.advance(&json!({"player_field":true,"step_base_armor":true}));
        m.outposts.get_mut("blue").unwrap().hp=0.;
        m.positions.get_mut("blue_outpost").unwrap().controller="red".into();
        let i=m.robots.iter().position(|r|r.id=="red-6").unwrap();
        let b=&m.bases["blue"];
        let (x,y,z)=(b.x,b.y,b.z);
        for k in 0..4 {
            let at=[x-2.5,y+(k as f64-1.5)*0.45,z+1.55];
            let d=&mut m.robots[i].drones[k];
            d.state="flying".into();
            d.land_at=60.;
            d.assignment=Some("attack".into());
            d.mission=Mission::Positioning{until:0.,station:None};
            [d.x,d.y,d.z]=at;
            m.physics.as_mut().unwrap().place_drone(i,k,at,[0.;3]);
        }
        for tick in 0..250 {
            if tick==170 { m.assign_flight(i,None,"dock",None).unwrap(); }
            m.advance(&json!({}));
            for d in &m.robots[i].drones {
                assert_eq!(d.state, "flying");
                if tick==90 {
                    assert!((d.x-x).hypot(d.y-y)>0.3, "hover inside receiver: {}",d.index);
                }
            }
        }
        for d in &m.robots[i].drones { assert!(x-d.x>2.,"{} pinned",d.index); }
    }

    #[test]
    fn drone_rebounds_from_either_rotating_rune_face_and_recovers() {
        use rapier3d::na::Vector3;
        for (team, side) in [("blue", 1.), ("red", -1.)] {
            let mut m = Engine::new(42, 420., "rmuc2027").unwrap();
            let i = m.robots.iter().position(|r| r.id == "red-6").unwrap();
            let yaw = n(&m.court.rune, "axis_yaw");
            let outward = Vector3::new(yaw.cos(), yaw.sin(), 0.) * side;
            let plate = Vector3::from(m.rune_target_points(team)[4]);
            let origin = plate + outward * 0.19;
            let velocity = outward * -4.;
            let d = &mut m.robots[i].drones[0];
            d.state = "flying".into();
            [d.x, d.y, d.z] = origin.into();
            [d.vx, d.vy, d.vz] = velocity.into();
            d.land_at = 40.;
            m.physics.as_mut().unwrap().place_drone(i, 0, origin.into(), velocity.into());
            let mut rebound = false;
            for _ in 0..5 {
                m.advance(&json!({}));
                let d = &m.robots[i].drones[0];
                let separation = (Vector3::new(d.x, d.y, d.z) - plate).dot(&outward);
                assert!(separation > 0., "{team} crossed the rotating plate");
                rebound |= d.recover_until > m.time() && Vector3::new(d.vx,d.vy,d.vz).dot(&outward) > 0.;
            }
            assert!(rebound, "{team} did not bounce away");
            for _ in 0..65 {m.advance(&json!({}));}
            let d = &m.robots[i].drones[0];
            assert_eq!(d.state, "flying");
            assert!(d.recover_until < m.time() && d.quaternion[0].hypot(d.quaternion[1]) < 0.08);
        }
    }

    #[test]
    fn drone_late_arrival_starts_wait_only_after_settling_and_recall_cancels_it() {
        let mut m = Engine::new(42, 420.0, "rmuc2027").unwrap();
        let i = m.robots.iter().position(|r| r.id == "red-6").unwrap();
        let plate = Engine::structure_plates_2027(&m.outposts["blue"], true)[0];
        let hold = [
            plate.center[0] + DASH_STANDOFF * plate.normal[0],
            plate.center[1] + DASH_STANDOFF * plate.normal[1],
            plate.center[2],
        ];
        let go = json!({"goto":hold});
        assert!(order(&mut m, i, 0, go.clone()).is_null());
        assert_eq!(order(&mut m, i, 60, Value::Null), go);
        m.robots[i].drones[0].state = "flying".into();
        assert_eq!(order(&mut m, i, 200, go.clone()), go);
        assert!(matches!(m.robots[i].drones[0].mission, Mission::Positioning { .. }));
        let d = &mut m.robots[i].drones[0];
        [d.x, d.y, d.z] = hold;
        d.vx = 2.0;
        assert_eq!(order(&mut m, i, 220, go.clone()), go);
        m.robots[i].drones[0].vx = 0.0;
        let tracking = json!({"goto":[hold[0], hold[1] + 0.1, hold[2]]});
        assert_eq!(order(&mut m, i, 240, tracking.clone()), go);
        assert_eq!(order(&mut m, i, 279, tracking.clone()), go);
        assert_eq!(order(&mut m, i, 280, tracking.clone()), tracking);
        assert!(m.robots[i].drones[0].mission.ready_target(15.99).is_none());
        assert_eq!(m.robots[i].drones[0].mission.ready_target(16.0), Some((true, "blue")));
        let dock = json!({"dock":true});
        assert!(order(&mut m, i, 300, dock.clone()).is_null());
        assert!(m.robots[i].drones[0].mission.ready_target(16.0).is_none());
        assert!(order(&mut m, i, 359, dock.clone()).is_null());
        assert!(order(&mut m, i, 360, Value::Null).is_null());
        assert!(m.robots[i].drones[0].approach.is_some());
        assert!(order(&mut m, i, 361, go).is_null());
    }

    #[test]
    fn drone_dispatch_position_wait_recognize_and_repeat() {
        let mut m = Engine::new(42, 420.0, "rmuc2027").unwrap();
        let i = m.robots.iter().position(|r| r.id == "red-6").unwrap();
        let launch = json!({"launch":true});
        assert!(order(&mut m, i, 0, launch.clone()).is_null());
        assert!(order(&mut m, i, 59, launch.clone()).is_null());
        assert_eq!(order(&mut m, i, 60, Value::Null), launch);
        let plate = Engine::structure_plates_2027(&m.outposts["blue"], true)[0];
        let [x, y, z] = plate.center;
        let [nx, ny, _] = plate.normal;
        let hold = [x + nx * DASH_STANDOFF, y + ny * DASH_STANDOFF, z];
        let d = &mut m.robots[i].drones[0];
        d.state = "flying".into();
        [d.x, d.y, d.z] = hold;
        let go = json!({"goto":hold});
        let dash = json!({"move":[-nx,-ny,0.0]});
        assert_eq!(order(&mut m, i, 219, go.clone()), go);
        assert!(matches!(m.robots[i].drones[0].mission, Mission::Positioning { .. }));
        assert_eq!(order(&mut m, i, 220, dash.clone()), go);
        assert!(matches!(
            m.robots[i].drones[0].mission,
            Mission::OnStation { recognize_at: 13.0, ready_at: 15.0, .. }
        ));
        for tick in [259, 260, 299] {
            assert_eq!(order(&mut m, i, tick, dash.clone()), go);
        }
        assert_eq!(order(&mut m, i, 300, dash.clone()), dash);
        let d = &mut m.robots[i].drones[0];
        [d.x, d.y, d.z] = [x + nx * 0.03, y + ny * 0.03, z];
        [d.vx, d.vy] = [-nx * 3.0, -ny * 3.0];
        m.drone_strikes();
        assert_eq!(m.robots[i].drones[0].strikes, 0);
        m.settle_drone_impacts(m.time() + 0.1);
        assert_eq!(m.robots[i].drones[0].strikes, 1);
        assert_eq!(m.robots[i].drones[0].recover_until, 18.0);
        for tick in [301, 359, 360, 399, 400, 439] {
            assert_eq!(order(&mut m, i, tick, dash.clone()), go);
            let d = &mut m.robots[i].drones[0];
            [d.vx, d.vy] = [-nx * 3.0, -ny * 3.0];
            m.drone_strikes();
            assert_eq!(m.robots[i].drones[0].strikes, 1);
        }
        assert_eq!(order(&mut m, i, 440, dash.clone()), dash);
        m.drone_strikes();
        m.settle_drone_impacts(m.time() + 0.1);
        assert_eq!(m.robots[i].drones[0].strikes, 2);
        let base = Engine::structure_plates_2027(&m.bases["blue"], false)[0];
        let change = json!({"goto":base.center});
        assert!(order(&mut m, i, 500, change.clone()).is_null());
        assert!(order(&mut m, i, 559, change.clone()).is_null());
        // The new order would become executable at 28 s, exactly the return
        // deadline. The flight clock takes precedence over that dispatch.
        assert!(order(&mut m, i, 560, change).is_null());
        let d = &m.robots[i].drones[0];
        assert!(d.approach.is_some());
        assert_eq!(d.land_at, 43.0);
    }

    #[test]
    fn drone_switch_between_structures_repeats_dispatch_and_positioning() {
        let mut m = Engine::new(42, 420.0, "rmuc2027").unwrap();
        let i = m.robots.iter().position(|r| r.id == "red-6").unwrap();
        let p = Engine::structure_plates_2027(&m.outposts["blue"], true)[0];
        m.robots[i].drones[0].ready_at_outpost("blue", p.center);
        let base = Engine::structure_plates_2027(&m.bases["blue"], false)[0];
        let change = json!({"goto":base.center});
        assert!(order(&mut m, i, 300, change.clone()).is_null());
        assert!(order(&mut m, i, 359, change.clone()).is_null());
        assert_eq!(order(&mut m, i, 360, change.clone()), change);
        assert!(matches!(m.robots[i].drones[0].mission, Mission::Positioning { until: 23.0, .. }));
    }
}

#[test]
fn as4_simultaneous_release_and_recovery() {
    let mut m = Engine::new_with_lineups(42,65.,"rmuc2027",
        Some(["red","blue"].map(|team| (team.to_string(),vec![crate::Deployment {slot:6,model:2764}])).into())).unwrap();

    for tick in 0..1060 {
        let mut order=json!({});
        if tick==0 || tick==150 {
            for team in ["red","blue"] {
                for k in 1..=4 { order[team]["6"]["drones"][k.to_string()] =
                    if tick==0 {json!({"launch":true})} else {json!({"dock":true})}; }
            }
        }
        m.step(&order);
        for r in &m.robots {
            let d=&r.drones;
            assert_eq!(d.len(),4);
            if tick==59 { assert!(d.iter().all(|x|x.state=="docked" && x.lift_drop_m.abs()<1e-6)); }
            if tick==60 { assert!(d.iter().all(|x|x.state=="flying" && x.vz>1.15 && x.vx.hypot(x.vy)>0.12)); }
            if tick==1059 { assert!(d.iter().all(|x|x.state=="docked" && x.deck_time==0. && x.grip==1. && x.lift_drop_m==AS4_STROKE)); }
        }
    }
}

#[test]
fn mixed_hangars_follow_their_own_dispatch_and_landing_rules() {
    let mut game = Engine::new_with_lineups(42, 75., "rmuc2027", Some([
        ("red".into(), vec![crate::Deployment { slot: 6, model: 2761 }]),
        ("blue".into(), vec![crate::Deployment { slot: 6, model: 2764 }]),
    ].into())).unwrap();
    let mut launched = [0; 2];
    let mut launch_ticks = [vec![],vec![]];
    let mut recovered = [0;2];
    for tick in 0..1350 {
        let mut cmd=json!({});
        if tick==0 || tick==490 {
            let mode=if tick==0 {"scout"} else {"dock"};
            cmd["commander"]=json!(["red","blue"].map(|team| json!({
                "team":team,"slot":6,"request_id":format!("{team}-{tick}"),"action":{"drone_mode":mode}
            })));
        }
        game.advance(&cmd);
        for r in &game.robots {
            let i=usize::from(r.design_slot()==2764);
            assert!(r.mechanical_joints>=24&&r.peak_flex_m.is_finite());
            assert_eq!(r.self_contacts, 0, "hangar {} at step {tick}", r.design_slot());
            if tick==120{eprintln!("JOINT {} {} {:.6} {}",r.design_slot(),r.mechanical_joints,r.peak_flex_m,r.self_contacts);}
            let flying=r.drones.iter().filter(|d|d.state=="flying").count();
            if tick < 490 && flying>launched[i] {
                launch_ticks[i].push(tick);
                if i==0 { assert_eq!(flying,launched[i]+1); } else { assert_eq!(flying,4); }
                launched[i]=flying;
            }
            if i==0 { assert!(r.drones.iter().all(|d|d.deck_time==0. && !d.is_as4)); }
            if tick>=490 {
                recovered[i]=r.drones.iter().filter(|d|d.state=="docked" && d.deck_time==0.
                    && (d.lift_drop_m-if i==0 {LIFT_STROKE} else {AS4_STROKE}).abs()<1e-7).count();
            }
        }
    }
    eprintln!("2761 / 2764 departure ticks: {launch_ticks:?}, stowed: {recovered:?}");
    assert_eq!(launched,[4,4]);
    assert_eq!(launch_ticks[1],vec![60]);
    assert_eq!(recovered,[4,4]);
}

#[cfg(test)]
#[test]
fn scout_auto_return() {
    for model in [2764, 2761] {
        check_scout_cycles(model);
    }
}

#[cfg(test)]
fn check_scout_cycles(model: u32) {
    let mut game = Engine::new_with_lineups(42, 200., "rmuc2027",
        Some(["red","blue"].map(|team| (team.to_string(),vec![crate::Deployment {slot:6,model}])).into())).unwrap();
    let mut returned = [[false;4];2];
    let mut relaunched = [[0;4];2];
    for tick in 0..3800 {
        let mut cmd=json!({});
        if tick==0 {
            cmd["commander"]=json!(["red","blue"].map(|team| json!({
                "team":team,"slot":6,"request_id":team,"action":{"drone_mode":"scout"}
            })));
        }
        game.advance(&cmd);
        if tick<700 {continue;}
        for (i,r) in game.robots.iter().enumerate() {
            for (k,d) in r.drones.iter().enumerate() {
                returned[i][k] |= d.state=="docked" && d.charge_until>0.;
                if returned[i][k] && d.state=="flying" {
                    relaunched[i][k] += 1;
                    returned[i][k] = false;
                }
            }
        }
    }
    assert!(relaunched.iter().flatten().all(|&n| n>=2), "{model} {relaunched:?}");
}

#[cfg(test)]
#[test]
fn drone_missed_touchdown_rejoins_after_other_bays() {
    let mut game = Engine::new_with_lineups(42, 90., "rmuc2027", Some([
        ("red".into(), vec![crate::Deployment {slot:6,model:2764}]),
        ("blue".into(), vec![crate::Deployment {slot:6,model:2761}]),
    ].into())).unwrap();
    let mut displaced = [false;2];
    let mut landed = [Vec::new(),Vec::new()];
    for tick in 0..1500 {
        let mut cmd=json!({});
        if tick==0 || tick==490 {
            let mode=if tick==0 {"scout"} else {"dock"};
            cmd["commander"]=json!(["red","blue"].map(|team| json!({
                "team":team,"slot":6,"request_id":format!("{team}-{tick}"),"action":{"drone_mode":mode}
            })));
        }
        game.advance(&cmd);
        if tick<490 {continue;}
        for (i,r) in game.robots.iter().enumerate() {
            let d=&r.drones[0];
            if !displaced[i] && d.approach.is_some() && d.land_at-game.time() <= DT {
                let [x,y,z]=d.dock;
                game.physics.as_mut().unwrap().place_drone(i,0,[x+0.028,y,z],[0.;3]);
                displaced[i]=true;
            }
            for d in &r.drones {
                if d.state=="docked" && !landed[i].contains(&d.index) {
                    landed[i].push(d.index);
                }
            }
        }
    }
    assert_eq!(displaced,[true,true]);
    assert_eq!(landed[0],vec![2,3,4,1]);
    assert_eq!(landed[1].len(),4);
}
