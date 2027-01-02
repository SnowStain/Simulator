//! RMUC 2027 §5.7.3 and table 5-2. Times are game seconds. The target trajectory,
//! guidance, spread and closing speed are Court approximations, not referee data.
use super::*;
use rapier3d::na::{Isometry3, UnitQuaternion, Vector3};
use rapier3d::prelude::{ColliderBuilder, ColliderHandle, RigidBodyBuilder, RigidBodyHandle, SharedShape};
#[path = "dart_guard.rs"]
mod guard;
pub(crate) use guard::DartGuard;

const OPEN: f64 = 7.0;
const FIRE: f64 = 30.0;
const CLOSE: f64 = 7.0;
const WINDOW: f64 = 40.0;
const COOLDOWN: f64 = 15.0;
const FLIGHT: f64 = 2.2;
const DART_MASS_KG: f64 = 0.200;
const SPENT_SECONDS: f64 = 10.;
// Rulebook fig. 4-13 and construction spec fig. 2-7, metres. The
// detector-plane footprint uses the trigger's full frontal envelope.
const HALF_PLATE: f64 = 0.140 / 2.;
const SIDE_LIMIT: f64 = HALF_PLATE - 0.04510 / 2.;
const SLOPE_LIMIT: f64 = HALF_PLATE - 0.04210 / 2.;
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

    // Half-spread in usable detector half-widths and the fraction of target
    // displacement the guidance loop can correct during a 2.2 s flight.
    fn guidance(self, pilot: Option<crate::AiDifficulty>) -> (f64, f64) {
        let Some(level) = pilot else {
            return (1.1, match self {
                Self::RandomMoving => 0.896559,
                Self::TerminalMoving => 0.7347545,
                _ => 0.,
            });
        };
        let i = level.air_index();
        match self {
            Self::Outpost => ([1.49, 1.24, 1.105, 1.055][i], 0.),
            Self::Fixed => ([1.291, 1.118, 1.054, 1.0][i], 0.),
            Self::RandomFixed => ([1.77, 1.35, 1.17, 1.085][i], 0.),
            Self::RandomMoving => ([1.50, 1.28, 1.14, 1.04][i], [0.579, 0.785, 0.870, 0.955][i]),
            Self::TerminalMoving => ([2.70, 1.58, 1.21, 1.10][i], [0.208, 0.608, 0.763, 0.854][i]),
        }
    }
}

#[derive(Clone, Serialize)]
struct Flight {
    target: Target,
    fired: f64,
    due: f64,
    aim: f64,
    error: [f64; 2],
    #[serde(skip)]
    correction: f64,
    #[serde(skip)]
    infrared: bool,
}

struct SpentDart {
    body: RigidBodyHandle,
    target: Target,
    fired: f64,
    contact: f64,
}

// The plate, trajectory and physics collider share the same STEP datum.
// The green lamp follows the same carriage but is below and forward of it.
struct DartArc {
    start: [f64; 3],
    axis: [f64; 3],
    end: [f64; 3],
    normal: Vector3<f64>,
    lift: f64,
}

impl DartArc {
    fn uphill(&self) -> Vector3<f64> {
        Vector3::new(-self.normal.z * self.normal.x.signum(), 0., self.normal.x.abs())
    }

    fn detects(&self, tip: [f64; 3], offset: f64, incoming: Vector3<f64>) -> bool {
        let delta = Vector3::from(tip) - Vector3::from(self.end) - Vector3::y() * offset;
        incoming.dot(&self.normal) < 0.
            && delta.dot(&self.normal).abs() <= EPS
            && delta.y.abs() <= SIDE_LIMIT + EPS
            && delta.dot(&self.uphill()).abs() <= SLOPE_LIMIT + EPS
    }

    fn point(&self, u: f64, lateral: f64, uphill: f64) -> [f64; 3] {
        let u = u.clamp(0., 1.);
        let v = 1. - u;
        let shift = self.uphill() * uphill;
        let air = [
            self.start[0] * v + (self.end[0] + shift.x) * u,
            self.start[1] * v + (self.end[1] + lateral) * u,
            self.start[2] * v + (self.end[2] + shift.z) * u + self.lift * u * v,
        ];
        // Stay on the spring rail until the tail clears its front edge
        // (0.518 m ahead plus 0.2164 m of shaft). Round up to a full tick
        // so snapshot interpolation stays axial until the fins are clear.
        let travel = (self.end[0] - self.start[0]) / self.axis[0];
        let clear = (0.735 / travel * FLIGHT / DT).ceil() * DT / FLIGHT;
        if u >= 0.25 { return air; }
        let t = ((u - clear) / (0.25 - clear)).clamp(0., 1.);
        let blend = t * t * (3. - 2. * t);
        std::array::from_fn(|i| {
            let rail = self.start[i] + self.axis[i] * travel * u;
            rail + (air[i] - rail) * blend
        })
    }

    fn sample(&self, f: &Flight, time: f64, detector: f64) -> [f64; 3] {
        let u = ((time - f.fired) / FLIGHT).clamp(0., 1.);
        // Ease into tracking from the launch aim. Both moving modes follow
        // the actual carriage through their different relocation schedules.
        // Preserve the paired-shot calibration in usable plate widths.
        // Late relocation leaves less time to correct.
        let blend = f.correction * u * u * (3. - 2. * u);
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
    base_disabled_until: f64,
    blind_until: f64,
    blind_target: Option<Target>,
    pause_until: f64,
    paused_rune: f64,
    paused_crossings: BTreeMap<String, (f64, f64)>,
    flights: Vec<Flight>,
    spent: Vec<SpentDart>,
    carriage: Option<ColliderHandle>,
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
    pub(crate) fn detector(&self, now: f64) -> (f64, bool) {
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
        // The marked rear stop sets the slide travel (410.568 mm). The tip
        // sits above it with the two hooks centred in the carriage slots.
        let slope = self.court.floor_slope_deg.to_radians();
        let (sin, cos) = slope.sin_cos();
        let (x, y, z) = (-0.1230888783651947, 0.4903774291074565, -0.003130379611567984);
        let side_sign = if team == "red" { 1. } else { -1. };
        let start = [
            self.court.width / 2. + side_sign * (x - 13.293496),
            self.court.height / 2. + side_sign * (z * cos - y * sin - 6.670947),
            (self.court.height / 2. - 6.670947) * slope.tan() + 0.205 / cos + y * cos + z * sin,
        ];
        let enemy = opponent(team);
        let b = if outpost { &self.outposts[enemy] } else { &self.bases[enemy] };
        // FixedSteel front face on the outpost and DartArmorSticker on
        // the base (local Three.js X/Y/Z, in metres).
        let [x, height, side] = if outpost {
            [0.073894, 1.525158, -0.000104]
        } else {
            [0.00075446, 1.12131897, 0.]
        };
        let sign = if enemy == "red" { 1. } else { -1. };
        // Longitudinal edge of the lower slide in DartAssembly (GLB metres).
        let (dx, dy, dz) = (0.320901 + 0.434837, 0.720238 - 0.239250, -0.002403 - 0.012694);
        let axis = Vector3::new(side_sign * dx, side_sign * (dz * cos - dy * sin), dy * cos + dz * sin).normalize();
        DartArc {
            start,
            axis: axis.into(),
            end: [b.x + sign * x, b.y + sign * side, b.z + height],
            normal: Vector3::new(sign * 0.46174568, 0., 0.8870124).normalize(),
            lift: 0.5 * n(&self.sim, "gravity_mps2") * FLIGHT * FLIGHT,
        }
    }
    pub(crate) fn install_dart_plates(&mut self) {
        for team in ["red", "blue"] {
            for out in [false, true] {
                let arc = self.dart_arc(team, out);
                // Depth is a collision proxy behind the measured front plane.
                let half_depth = 0.014;
                let plate = ColliderBuilder::cuboid(HALF_PLATE, HALF_PLATE, half_depth)
                    .rotation(Vector3::y() * arc.normal.x.atan2(arc.normal.z))
                    .translation(Vector3::from(arc.end) - arc.normal * half_depth)
                    .restitution(n(&self.sim["drone_impact"], "restitution"));
                let handle = self.physics.as_mut().unwrap().colliders.insert(plate);
                if !out { self.darts.get_mut(team).unwrap().carriage = Some(handle); }
            }
        }
    }

    // Local +Z points forward. Keep the origin at the nose, as in the
    // renderer. Rapier computes the centre of mass from the whole shape.
    fn drop_dart(&mut self, team: &str, f: &Flight, tip: [f64; 3], incoming: Vector3<f64>,
                 velocity: Vector3<f64>) {
        let contact = self.time();
        let world = self.physics.as_mut().unwrap();
        let rotation = UnitQuaternion::rotation_between(&Vector3::z(), &incoming).unwrap_or_default();
        let body = world.bodies.insert(RigidBodyBuilder::dynamic()
            .position(Isometry3::from_parts(Vector3::from(tip).into(), rotation))
            .linvel(velocity).ccd_enabled(true));
        // DartRound1 and GuidedDart share the 237.4 mm nose-to-tail length.
        let mut parts = vec![
            (Isometry3::translation(0., 0., -0.02255), SharedShape::ball(0.02255)),
            (Isometry3::translation(0., 0., -0.128), SharedShape::capsule_z(0.096, 0.0134)),
        ];
        let (span, front) = if f.target.moving() { (0.079, 0.096) } else { (0.0816, 0.1892) };
        for angle in [1., 3.] {
            let pose = Isometry3::new(Vector3::new(0., 0., -(0.2374 + front) / 2.),
                Vector3::z() * (angle * std::f64::consts::FRAC_PI_4));
            parts.push((pose, SharedShape::cuboid(span, 0.0012, (0.2374 - front) / 2.)));
        }
        world.colliders.insert_with_parent(ColliderBuilder::compound(parts)
            .collision_groups(rapier3d::prelude::InteractionGroups::default())
            .mass(DART_MASS_KG).friction(0.65), body, &mut world.bodies);
        self.darts.get_mut(team).unwrap().spent.push(SpentDart {body, target:f.target, fired:f.fired, contact});
    }

    pub(super) fn direct_fleet(&mut self, actions: &mut [Action]) {
        self.scan_dart_approaches();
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
                    if k == 0 && dr.air_skill.is_some() {
                        // The reserve scans the home approaches, leaving the
                        // forward scout free to keep reporting enemy movement.
                        [(1.-cx + 0.07*angle.cos())*self.court.width,
                            (0.5 + 0.16*angle.sin())*self.court.height, 2.0]
                    } else {
                        [(cx + 0.18*angle.cos())*self.court.width, (0.5 + 0.38*angle.sin())*self.court.height, 2.0]
                    }
                } else if dr.air_skill.is_some() {
                    let Some(guard) = &dr.guard else { continue };
                    guard.goal
                } else {
                    // Legacy player autopilot. Cover separate points along the approach. Move across the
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
                let incoming = (b-a) / self.micro_dt;
                self.drop_dart(team, &f, hit, incoming, incoming - delta * (mass / DART_MASS_KG));
                self.event("dart_miss",json!({"team":team,"target":f.target,"reason":"无人机拦截","drone":id,
                    "disabled":lost,"impulse_n_s":delta.norm() * mass,"position":hit,"fired":f.fired,"x":hit[0],"y":hit[1],"z":hit[2]}));
            }
        }
    }

    /// Mirror the pilot's ground video interruptions. The autonomous sentry
    /// has its own onboard controller. A permanent barrel lock has no mask.
    pub fn uc_blind(&self,r:&Robot)->bool {
        self.season==2027 && !self.is_rmul() && r.alive && !r.red_card
            && matches!(r.slot,1|3|4) && (self.darts[&r.team].blind_until>self.time()
                || r.fpv_blocked_until>self.time() || r.overheated && !r.heat_permanent_lock)
    }

    pub(crate) fn uc_dart_window(&self, enemy: &str) -> bool {
        self.darts[enemy].blind_until > self.time()
    }

    fn ai_dart_target(&self, team: &str) -> Target {
        let enemy = opponent(team);
        let base = &self.bases[enemy];
        let now = self.time();
        let remaining = self.duration - now;
        // Choose before opening. A base target cannot be changed mid-window.
        if base.hp <= 200. {
            Target::Fixed
        } else if base.hp <= 300. {
            Target::RandomFixed
        } else if base.hp > 800. && (base.hp <= 1250. || remaining < 45.
            || self.bases[team].hp + 800. < base.hp) {
            Target::TerminalMoving
        } else if base.hp <= 800. || self.rune_enabled(enemy)
            || (!base.armor_open && (now >= 240. || self.controls(&format!("{enemy}_outpost"),team))) {
            Target::RandomMoving
        } else {
            Target::RandomFixed
        }
    }

    /// Put AI orders on the same one-shot channel as a human commander.
    /// Only the host and offline worker call this, never the replay reader.
    pub fn command_ai_hangars(&self, modes: &Value, commands: &mut Value, commander:&crate::uc_command::Commander) {
        if self.season != 2027 || self.is_rmul() { return; }
        // Strip provenance from input before adding any authoritative orders.
        // In particular the offline worker accepts pre-populated human orders.
        if let Some(orders) = commands.get_mut("commander").and_then(Value::as_array_mut) {
            for order in orders {
                if let Some(obj) = order.as_object_mut() { obj.remove("ai_hangar"); }
            }
        }
        let now = self.time();
        for r in &self.robots {
            if r.role != "aerial" || !r.alive || r.red_card || modes[&r.team][r.slot.to_string()] != "ai" {
                continue;
            }
            let team = &r.team;
            let skill = self.ai_difficulty(team).map(crate::AiDifficulty::air_index);
            let mut submit = |slot: u32, action: Value| {
                if commands.get("commander").is_none() { commands["commander"] = json!([]); }
                let Some(orders) = commands["commander"].as_array_mut() else { return };
                if orders.iter().any(|o| o["team"] == *team && o["slot"] == slot) { return; }
                let mut order = json!({"team":team,"slot":slot,"request_id":format!("cpu-{team}-{slot}-{}",self.tick),"action":action});
                if skill.is_some() { order["ai_hangar"] = json!(true); }
                orders.push(order);
            };
            let incoming = &self.darts[opponent(team)];
            let response = skill.map_or(0., |i| [3.0, 1.8, 0.9, 0.4][i]);
            let alert = !incoming.flights.is_empty() || incoming.fired < 4
                && now + EPS >= incoming.start + response
                && matches!(incoming.phase(now).0, "opening" | "open");
            let usable = |d: &&season2027::Drone| d.state != "disabled" && d.battery_wh > 0.;
            // The first strike group is already due home at the first gate.
            // Stagger its departure so a fresh aircraft can cover the descent.
            if let Some(i) = skill.filter(|_| alert) {
                // Leave a scout on the full deck. Small groups protect a
                // single point, seasoned crews layer the descent corridor.
                let fleet = r.drones.iter().filter(usable);
                let count = fleet.clone().count();
                let guards = [1, 2, 3, 3][i].min(count);
                for (rank, d) in fleet.enumerate() {
                    let task = if rank < guards { "intercept" }
                        else if rank == guards { "scout" } else { "attack" };
                    if d.assignment.as_deref() != Some(task) {
                        submit(r.slot, json!({"drone_order":{"index":d.index,"mode":task}}));
                        break;
                    }
                }
            } else if alert || r.drone_mode=="intercept" {
                let mission = if alert { "intercept" } else { "attack" };
                let mut fleet = r.drones.iter().filter(usable);
                if r.drone_mode != mission && fleet.clone().next().is_some() {
                    submit(r.slot, json!({"drone_mode":mission}));
                } else if alert {
                    // On a full four-seat hangar keep the lowest guard on
                    // reconnaissance. A low interception over the base can
                    // knock that airframe across the end line (R51).
                    let scout = fleet.clone().nth(3).map(|d| d.index);
                    if let Some(d) = fleet.find(|d| {
                        let task = if Some(d.index)==scout {"scout"} else {"intercept"};
                        d.assignment.as_deref()!=Some(task)
                    }) {
                        let task = if Some(d.index)==scout {"scout"} else {"intercept"};
                        submit(r.slot,json!({"drone_order":{"index":d.index,"mode":task}}));
                    }
                }
            } else {
                let fleet=r.drones.iter().filter(usable);
                let count=fleet.clone().count();
                let scout=if count>1 {fleet.clone().nth(1).map(|d|d.index)} else {None};
                // The 3 s dispatch delay is longer than a dart flight.
                // Keep a home patrol while a gate credit can be used.
                let screen = skill.is_some() && count >= 3 && !incoming.disabled && incoming.fired < 4
                    && (incoming.credits(now + 12.) > 0 || matches!(incoming.phase(now).0, "opening" | "open"));
                for d in fleet.skip(usize::from(now<18. && count>1)) {
                    let mission=if Some(d.index)==scout || screen && d.index==1 {"scout"}else{"attack"};
                    if d.assignment.as_deref()!=Some(mission) {
                        submit(r.slot,json!({"drone_order":{"index":d.index,"mode":mission}}));
                        break;
                    }
                }
            }
            let d = &self.darts[team];
            if d.disabled || d.fired>=4 {continue;}
            let call=commander.fire_support(team);
            let (phase,_,left)=d.phase(now);
            // Budget two rounds per opening, including a delayed first gate.
            // Vary the reserve deadline without consuming match physics RNG.
            let window=if phase=="open" {d.used} else {d.used+1};
            if d.fired>=2*window {continue;}
            let release=if window==1 {30.} else {240.};
            let variation=(self.seed.wrapping_mul(31).wrapping_add(if team=="red" {17}else{43})
                .wrapping_add(23*window as i64)).rem_euclid(41) as f64;
            let enemy=opponent(team);
            let hp=self.bases[enemy].hp;
            let emergency=hp<=300. || self.duration-now<=26.;
            let rapid=self.ai_difficulty(team)==Some(crate::AiDifficulty::Infinity);
            let counter=(self.runes[enemy].mode=="large" || rapid) && self.rune_enabled(enemy);
            // An advanced crew can answer a gate alert before the ground
            // line makes contact. Use the same detector delay as the guards.
            let respond=rapid && (alert || call.prepare && call.forming);
            let support=call.engaged || call.strike || emergency || counter || respond;
            // At the lower levels confirm contact before committing the gate.
            // A coordinated crew starts the seven-second opening on approach.
            let contact = if skill == Some(0) { call.engaged } else { call.forming };
            let approach = match skill {
                Some(0) => call.strike,
                Some(1) => call.strike || call.prepare && call.forming,
                _ => call.prepare || call.strike,
            };
            let due=now>=release+55.+variation;
            // A successful moving shot blinds for ten seconds. Give the ground
            // line time to exploit that hit before committing a second round.
            // A miss has no such delay. Leave room to finish before gate closure.
            let chaining=d.fired%2==1 && d.target.moving()
                && self.darts[enemy].blind_until>now+FLIGHT
                && left>4.8 && self.duration-now>FLIGHT+1. && !counter
                && hp>if d.target==Target::TerminalMoving {1250.} else {800.};
            // Wait for the first incoming dart to resolve. Time our impact
            // for restored video so the assault pair can exploit all ten seconds.
            // Don't forfeit a launch, a rune cancellation or a finishing shot.
            let regroup=rapid && !emergency && !counter && hp>1250.
                && left>if d.fired%2==0 {10.}else{4.8}
                && (d.blind_until>now+FLIGHT || alert && !incoming.flights.is_empty());
            match phase {
                "closed" if d.credits(now)>0 && (emergency || due || counter || contact || respond
                    || now>=release+2.+variation*0.24 && approach) => {
                    let mut target=self.ai_dart_target(team);
                    // The choice is latched for this gate. Preserve the cheap
                    // finishing shots, then prefer a reliable rune cancellation.
                    if hp>1250. && (counter || call.forming || respond || rapid && call.engaged) {
                        target=if !counter && call.terminal && (!rapid || call.strike) {Target::TerminalMoving}
                               else {Target::RandomMoving};
                    } else if (call.prepare || call.strike) && target==Target::RandomFixed && hp>800. {
                        target=Target::RandomMoving;
                    }
                    // Lower-confidence crews favour a dependable moving shot
                    // unless a terminal strike is the only single-hit finish.
                    if hp > 1250. && !emergency && !counter {
                        if skill == Some(0) && !call.engaged && !call.strike {
                            target = Target::RandomFixed;
                        } else if matches!(skill, Some(0 | 1)) && target == Target::TerminalMoving {
                            target = Target::RandomMoving;
                        }
                    }
                    submit(8,json!({"dart_open":target}));
                }
                "open" if !chaining && !regroup && d.flights.is_empty() && now>=d.blocked[(d.target==Target::Outpost) as usize]
                    && (support || left<=if d.fired%2==0 {10.}else{4.8}
                        || due && left<=if d.fired%2==0 {24.}else{16.}) =>
                    submit(8,json!({"dart_fire":true})),
                _ => {}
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
                entry["origin"] = json!(arc.start);
                entry["position"] = json!(position);
                entry["direction"] = json!(direction);
                entry
            }).collect();
            let spent: Vec<_> = d.spent.iter().map(|s| {
                let body = &self.physics.as_ref().unwrap().bodies[s.body];
                let p = body.translation();
                let q = body.rotation();
                json!({"fired":s.fired, "target":s.target, "contact":s.contact,
                    "position":[p.x,p.y,p.z], "quaternion":[q.i,q.j,q.k,q.w],
                    "opacity":(1. - (now - s.contact) / SPENT_SECONDS).clamp(0., 1.)})
            }).collect();
            result[team] = json!({"phase":phase,"gate":gate,"phase_left":left,"credits":d.credits(now),
                "remaining":4-d.fired,"hits":d.hits,"target":d.target,"can_switch":d.switchable && phase=="open",
                "window":d.window(now),"blocked_until":d.blocked[(d.target==Target::Outpost) as usize],
                "offset":offset,"settled":settled,"flights":flights,"spent":spent,"blind_until":d.blind_until,
                "blind_target":d.blind_target.filter(|_| d.blind_until > now),
                "pause_until":d.pause_until,"base_disabled_until":d.base_disabled_until,"outpost_disabled_until":0.0});
        }
        result
    }
    pub(crate) fn disable_darts(&mut self, team: &str) {
        if let Some(d) = self.darts.get_mut(team) {
            d.disabled = true;
        }
    }
    #[cfg(test)]
    fn dart_order(&mut self, team: &str, kind: &str, value: &Value) -> Result<(f64, f64), String> {
        self.dart_order_with_pilot(team, kind, value, None)
    }
    pub(super) fn dart_order_with_pilot(
        &mut self,
        team: &str,
        kind: &str,
        value: &Value,
        pilot: Option<crate::AiDifficulty>,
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
            let (spread, correction) = d.target.guidance(pilot);
            let error = [(self.random() - 0.5) * (2. * spread) * SLOPE_LIMIT,
                         (self.random() - 0.5) * (2. * spread) * SIDE_LIMIT];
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
                correction,
                infrared: true,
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
            let d = self.darts.get_mut(team).unwrap();
            let world = self.physics.as_mut().unwrap();
            // A rebuilt test field can omit the detector colliders.
            if let Some(plate) = d.carriage.and_then(|h| world.colliders.get_mut(h)) {
                let rail_y = self.bases[opponent(team)].y + d.detector(now).0;
                let mut p = *plate.translation();
                if p.y != rail_y {
                    p.y = rail_y;
                    plate.set_translation(p);
                }
            }
            d.spent.retain(|s| {
                if now + EPS < s.contact + SPENT_SECONDS { return true; }
                world.remove_dart(s.body);
                false
            });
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
                let before = f.due - physics::PHYSICS_DT;
                let prior = arc.sample(&f, before, if out { 0. } else { d.detector(before).0 });
                let incoming = (Vector3::from(impact) - Vector3::from(prior)) / physics::PHYSICS_DT;
                // S88: every successfully launched round has an active trigger.
                let miss = if d.window(now) <= 0. || now + EPS < d.blocked[out as usize] {
                    Some("检测窗口关闭")
                } else if b.hp <= 0. || (out && b.owner.as_deref() == Some(team)) {
                    Some("目标已失效")
                } else if !settled {
                    Some("检测模块移动中")
                } else if !f.infrared {
                    Some("未检测到红外信号")
                } else if !arc.detects(impact, offset, incoming) {
                    Some("落点偏离")
                } else {
                    None
                };
                self.drop_dart(team, &f, impact, incoming, incoming);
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
        if !out { victim.base_disabled_until = now + 30.; }
        victim.blind_until = victim.blind_until.max(now) + blind;
        victim.blind_target = Some(target);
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
    // §5.7.3 suspends only the original owner's base benefits, not RFID activation.
    pub(super) fn base_buffs_enabled(&self, team: &str) -> bool {
        self.darts.get(team).is_none_or(|d| d.base_disabled_until <= self.time())
    }
    pub(crate) fn rune_enabled(&self, team: &str) -> bool {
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
    fn blind_ground_seats_stop_but_sentry_and_permanent_lock_keep_control() {
        let mut m=game();
        at(&mut m,50.);
        let c=crate::uc_command::Commander::default();
        m.dart_hit("blue",Target::Fixed);
        for slot in [1,3,4,7] {
            let i=m.robots.iter().position(|r|r.team=="red"&&r.slot==slot).unwrap();
            let masked=|e:&Engine|c.blind_action(e,&e.robots[i]);
            if slot==7 {assert!(masked(&m).is_none());continue;}
            let stop=masked(&m).unwrap();
            assert_eq!(stop,json!({"fire":false,"brake":true,"move":[0.,0.]}));
            m.robots[i].armor_hit_times[0]=49.8;
            if slot==1 {assert_eq!(masked(&m).unwrap(),stop);continue;}
            let spin=masked(&m).unwrap();
            assert!(spin["yaw_rate"].as_f64().unwrap()>0.);
            assert_eq!(spin["move"],json!([0.,0.]));
        }
        at(&mut m,61.);
        let i=m.robots.iter().position(|r|r.id=="red-1").unwrap();
        assert!(!m.uc_blind(&m.robots[i]));
        m.robots[i].overheated=true;
        assert!(m.uc_blind(&m.robots[i]));
        m.robots[i].heat_permanent_lock=true;
        assert!(!m.uc_blind(&m.robots[i]));
        m.robots[i].fpv_blocked_until=65.;
        assert!(m.uc_blind(&m.robots[i]));
    }
    #[test]
    fn infinity_synchronizes_impact_with_video_recovery_but_counters_a_rune_now() {
        let mut m=game();
        m.set_ai_difficulty(crate::AiDifficulty::Infinity);
        open(&mut m,"random_moving");
        m.dart_order("blue","dart_open",&json!("random_moving")).unwrap();
        let fire=|e:&Engine| {
            let mut cmd=json!({});
            e.command_ai_hangars(&json!({"red":{"6":"ai"}}),&mut cmd,&Default::default());
            cmd["commander"].as_array().is_some_and(|rows|
                rows.iter().any(|row|row["slot"]==8 && row["action"]["dart_fire"]==true))
        };
        at(&mut m,38.);
        m.dart_hit("blue",Target::RandomMoving);
        assert!(!fire(&m));
        let rune=m.runes.get_mut("blue").unwrap();
        rune.status="active".into();
        rune.mode="small".into();
        rune.active_until=60.;
        assert!(fire(&m));
        m.runes.get_mut("blue").unwrap().status="idle".into();
        at(&mut m,48.-FLIGHT-0.1);
        assert!(!fire(&m));
        at(&mut m,48.-FLIGHT+0.1);
        assert!(fire(&m));
    }
    #[test]
    fn ai_clash_counters_large_rune_and_spaces_the_followup() {
        let mut m = game();
        let commands = |e: &Engine| {
            let mut cmd = json!({});
            e.command_ai_hangars(&json!({"red":{"6":"ai"}}), &mut cmd, &Default::default());
            cmd["commander"].as_array().and_then(|rows| rows.iter()
                .find(|row| row["slot"] == 8)).map(|v|v["action"].clone())
        };
        at(&mut m, 190.);
        let rune = m.runes.get_mut("blue").unwrap();
        rune.status = "active".into();
        rune.active_until = 240.;
        rune.mode = "large".into();
        m.bases.get_mut("red").unwrap().hp = 5000.;
        assert_eq!(commands(&m), Some(json!({"dart_open":"random_moving"})));
        m.dart_order("red", "dart_open", &json!("random_moving")).unwrap();
        at(&mut m, 197.);
        assert_eq!(commands(&m), Some(json!({"dart_fire":true})));
        m.dart_order("red", "dart_fire", &json!(true)).unwrap();
        // Replay a hit. The other dart tests cover flight and receiver geometry.
        m.darts.get_mut("red").unwrap().flights.clear();
        at(&mut m, 199.2);
        m.dart_hit("red", Target::RandomMoving);
        assert!(!m.rune_enabled("blue"));
        // Even with a late-game launch request, wait until the second dart
        // would arrive at the end of the previous blind interval.
        m.duration = 225.;
        at(&mut m, 206.9);
        assert_eq!(commands(&m), None);
        at(&mut m, 207.1);
        assert_eq!(commands(&m), Some(json!({"dart_fire":true})));
    }
    #[test]
    fn ai_gate_targets_and_live_interception() {
        let mut m = game();
        for (hp, target) in [(200., Target::Fixed), (300., Target::RandomFixed),
            (700., Target::RandomMoving), (1100., Target::TerminalMoving)] {
            m.bases.get_mut("blue").unwrap().hp = hp;
            assert!(m.ai_dart_target("red") == target);
        }
        let mut m = game();
        let modes = json!({"red":{"6":"player"},"blue":{"6":"ai"}});
        let mut caught = false;
        for tick in 0..1360 {
            if tick == 600 { open(&mut m, "fixed"); }
            if tick == 740 || tick == 840 { launch(&mut m, tick as f64 * DT); }
            let mut cmd = json!({});
            m.command_ai_hangars(&modes, &mut cmd, &Default::default());
            m.advance(&cmd);
            caught |= m.events.iter().any(|v|v["type"]=="dart_miss" && v["team"]=="red" && v["drone"].is_string());
            let hangar = m.robots.iter().find(|r| r.id=="blue-6").unwrap();
            if tick == 600 { assert_eq!(hangar.drone_mode, "intercept"); }
            if tick == 1350 { assert_eq!(hangar.drone_mode, "attack"); }
        }
        assert!(caught);
    }
    #[test]
    fn ai_hangar_flies_and_uses_both_gate_windows_without_taking_a_player_seat() {
        let mut m = game();
        let modes = json!({"red":{"6":"ai"},"blue":{"6":"player"}});
        let step = |m: &mut Engine| {
            let mut command = json!({});
            m.command_ai_hangars(&modes, &mut command, &Default::default());
            m.advance(&command);
        };
        for _ in 0..220 { step(&mut m); }
        let fleet = |team:&str| m.robots.iter().find(|r| r.role=="aerial" && r.team==team).unwrap();
        assert!(fleet("red").drones.iter().any(|d| d.state=="flying"));
        assert!(fleet("blue").drones.iter().all(|d| d.assignment.is_none()));
        for (start, fired) in [(30.,2),(240.,4)] {
            at(&mut m,start);
            step(&mut m);
            assert_eq!(m.dart_frame()["red"]["phase"],"closed");
            // Without a ground offensive both windows still have a deadline.
            at(&mut m,start+96.);
            step(&mut m);
            assert_eq!(m.dart_frame()["red"]["phase"],"opening");
            for _ in 0..720 { step(&mut m); }
            assert_eq!(m.darts["red"].fired, fired);
            assert_eq!(m.darts["blue"].used, 0);
        }
        let mut idle = json!({});
        m.command_ai_hangars(&json!({"red":{"6":"idle"},"blue":{"6":"off"}}), &mut idle, &Default::default());
        assert_eq!(idle, json!({}));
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
                let carriage = m.darts["red"].carriage;
                m.darts.insert("red".into(), Darts { carriage, ..Default::default() });
                m.darts.insert("blue".into(), Darts::default());
                m.bases.get_mut("blue").unwrap().hp = 5000.;
                open(&mut m, name);
                let t = 37. + (i % 600) as f64 * DT;
                at(&mut m, t);
                m.dart_order("red", "dart_fire", &json!(true)).unwrap();
                at(&mut m, t + FLIGHT);
                m.advance_darts();
                hits += m.darts["red"].hits as u32;
                at(&mut m, t + FLIGHT + SPENT_SECONDS);
                m.advance_darts();
            }
            assert_eq!(hits, expected, "{name}");
            println!("{name} {hits}/1000");
        }
    }
    #[test]
    fn graded_dart_calibration_both_sides() {
        use crate::AiDifficulty::*;
        // Exercise the real receiver, settled state, sampled trajectory and
        // infrared contact. Do not infer a hit just from the sampled errors.
        let mut m = game();
        for (target, expected) in [
            ("fixed", [60., 80., 90., 100.]),
            ("random_fixed", [32., 55., 73., 85.]),
            ("random_moving", [20., 40., 60., 85.]),
            ("terminal_moving", [6., 20., 40., 60.]),
        ] {
            for pilot in [Group, Top16, Top8, Final] {
                let mut hits = [0; 2];
                for i in 0..10000 {
                    m.events.clear();
                    m.referee_recent_events.clear();
                    m.rng = i;
                    let color = (i % 2) as usize;
                    let team = ["red", "blue"][color];
                    for side in ["red", "blue"] {
                        let carriage = m.darts[side].carriage;
                        *m.darts.get_mut(side).unwrap() = Darts { carriage, ..Default::default() };
                        m.bases.get_mut(side).unwrap().hp = 5000.;
                    }
                    at(&mut m, 30.);
                    m.dart_order(team, "dart_open", &json!(target)).unwrap();
                    let t = 37. + (i % 600) as f64 * DT;
                    at(&mut m, t);
                    m.dart_order_with_pilot(team, "dart_fire", &json!(true), Some(pilot)).unwrap();
                    at(&mut m, t + FLIGHT);
                    m.advance_darts();
                    hits[color] += m.darts[team].hits as u32;
                    at(&mut m, t + FLIGHT + SPENT_SECONDS);
                    m.advance_darts();
                }
                let actual = f64::from(hits.iter().sum::<u32>()) / 100.;
                println!("{pilot:?} {target} {hits:?} of 5000 per side = {actual}%");
                assert!((actual - expected[pilot.index()]).abs() <= 2.);
                if target == "fixed" && pilot == Final { assert_eq!(hits, [5000, 5000]); }
            }
        }
    }

    #[test]
    fn graded_hangar_orders_preserve_human_launch_and_intercept_timing() {
        use crate::AiDifficulty::*;
        for pilot in [Group, Top16, Top8, Final] {
            let mut m = game();
            m.set_ai_difficulty(pilot);
            let modes = json!({"red":{"6":"player"},"blue":{"6":"ai"}});
            open(&mut m, "terminal_moving");
            let at_alert = 30. + [3., 1.8, 0.9, 0.4][pilot.index()];
            for (when, should_cover) in [(at_alert - DT, false), (at_alert, true)] {
                at(&mut m, when);
                let mut cmd = json!({});
                m.command_ai_hangars(&modes, &mut cmd, &Default::default());
                let cover = cmd["commander"].as_array().unwrap().iter().any(|order|
                    order["team"] == "blue" && order["ai_hangar"] == true
                    && order["action"]["drone_order"]["mode"] == "intercept");
                assert_eq!(cover, should_cover);
            }
            // Reusing the CPU request format and sending the private marker
            // must never give a human a different guidance loop.
            at(&mut m, 37.);
            let mut cmd = json!({"commander":[{"team":"red","slot":8,"request_id":"cpu-red-8-740",
                "ai_hangar":true,"action":{"dart_fire":true}}]});
            m.command_ai_hangars(&modes, &mut cmd, &Default::default());
            m.advance(&cmd);
            assert_eq!(m.darts["red"].flights[0].correction, 0.7347545);
            let drone = &m.robots.iter().find(|r| r.id=="blue-6").unwrap().drones[0];
            assert_eq!(drone.air_skill, Some(pilot));
            // The same gate in a hosted AI seat instead uses the locked tier.
            let mut m = game();
            m.set_ai_difficulty(pilot);
            open(&mut m, "terminal_moving");
            at(&mut m, 60.);
            let mut cmd = json!({});
            m.command_ai_hangars(&json!({"red":{"6":"ai"}}), &mut cmd, &Default::default());
            m.advance(&cmd);
            assert_eq!(m.darts["red"].flights[0].correction, Target::TerminalMoving.guidance(Some(pilot)).1);
        }
    }
    #[test]
    fn spring_rail_precedes_free_flight() {
        let m = game();
        for team in ["red", "blue"] {
            for out in [true, false] {
                let arc = m.dart_arc(team, out);
                assert!((arc.start[2] - 0.717).abs() < 0.002);
                let axis = Vector3::from(arc.axis);
                for u in [0.01, DT / FLIGHT, 2. * DT / FLIGHT] {
                    let d = Vector3::from(arc.point(u, 0.4, -0.03)) - Vector3::from(arc.start);
                    assert!(d.dot(&axis) > 0. && d.cross(&axis).norm() < 1e-10);
                }
                assert!(arc.point(0.5, 0., 0.)[2] > arc.start[2]);
                assert_eq!(arc.point(1., 0., 0.), arc.end);
            }
        }
    }
    #[test]
    fn dart_arc_climbs_turns_and_finishes_on_the_sloped_plate() {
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
            assert!((contact[2] - b.z - if out { 1.525158 } else { 1.12131897 }).abs() < EPS);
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
            let kind = if miss <= SIDE_LIMIT + EPS { "dart_hit" } else { "dart_miss" };
            let hit = m.events.iter().find(|e| e["type"] == kind).unwrap();
            assert!((m.darts["red"].detector(m.time()).0 - offset).abs() < EPS);
            for (key, value) in ["x","y","z"].into_iter().zip(contact) {
                assert!((hit[key].as_f64().unwrap() - value).abs() < EPS);
            }
        }
    }
    #[test]
    fn dart_trigger_must_fit_the_tilted_face_and_emit_infrared() {
        let mut m = game();
        for team in ["red", "blue"] {
            for out in [false, true] {
                let arc = m.dart_arc(team, out);
                let sign = arc.normal.x.signum();
                let b = if out { &m.outposts[opponent(team)] } else { &m.bases[opponent(team)] };
                let lamp = if out {
                    [b.x + sign*0.164932, b.y - sign*0.000104, b.z + 1.445561]
                } else {
                    [b.x + sign*0.091798, b.y - sign*0.000004, b.z + 1.041916]
                };
                let incoming = -arc.normal;
                assert!(!arc.detects(lamp, 0., incoming));
                assert!(!arc.detects(arc.end, 0., -incoming));
                let offset = if out { 0. } else { 0.24 };
                let fits = |y, h| arc.detects(arc.point(1., offset+y, h), offset, incoming);
                assert!(fits(SIDE_LIMIT, -SLOPE_LIMIT));
                assert!(!fits(-SIDE_LIMIT-0.0001, 0.));
                assert!(!fits(0., SLOPE_LIMIT+0.0001));
            }
        }
        open(&mut m, "fixed");
        launch(&mut m, 37.);
        m.darts.get_mut("red").unwrap().flights[0].infrared = false;
        at(&mut m, 39.2);
        m.advance_darts();
        assert_eq!(m.darts["red"].hits, 0);
        assert_eq!(m.darts["red"].spent.len(), 1);
    }

    #[test]
    fn dart_bounces_falls_and_expires_without_scoring_twice() {
        for target in ["fixed", "outpost", "random_moving"] {
            let mut m = game();
            open(&mut m, target);
            launch(&mut m, 37.);
            at(&mut m, 39.2);
            m.advance_darts();
            let d = &m.darts["red"];
            assert!(d.flights.is_empty());
            assert_eq!(d.hits, 1);
            let h = d.spent[0].body;
            let body = &m.physics.as_ref().unwrap().bodies[h];
            assert!((body.mass() - DART_MASS_KG).abs() < EPS);
            let collider = body.colliders()[0];
            let start = *body.translation();
            let normal = m.dart_arc("red", target == "outpost").normal;
            assert!(body.linvel().dot(&normal) < 0.);
            for k in 1..=60 {
                m.advance(&json!({}));
                let body = &m.physics.as_ref().unwrap().bodies[h];
                let p = body.translation();
                if k == 1 { assert!(body.linvel().dot(&normal) > 0., "{target} {:?}",body.linvel()); }
                assert!(p.z > -0.01);
            }
            let rest = &m.physics.as_ref().unwrap().bodies[h];
            assert!(rest.translation().z < start.z - 0.5);
            assert!(rest.linvel().norm() < 0.1, "{target} {:?}",rest.linvel());
            at(&mut m, 44.2);
            assert_eq!(m.dart_frame()["red"]["spent"][0]["opacity"], 0.5);
            at(&mut m, 49.2);
            m.advance_darts();
            assert_eq!(m.darts["red"].hits, 1);
            assert!(m.darts["red"].spent.is_empty());
            let world = m.physics.as_ref().unwrap();
            assert!(!world.bodies.contains(h) && !world.colliders.contains(collider));
        }
    }

    #[test]
    fn dart_mass_contact_draw_and_disabled_body() {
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
            let design = &m.robot_models[&m.robots[i].design_slot().to_string()]["drone"];
            let radius = n(design,"radius_m");
            let mass = n(design,"mass_kg");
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
                assert!(d.vx.hypot(d.vy).hypot(d.vz)<0.1, "{}",json!(d));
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
        assert!(m.robots[i].drones.iter().any(|d|d.state=="flying" && d.x<m.court.width/2.));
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
        assert!(m.base_buffs_enabled("blue"));
        assert_eq!(m.darts["blue"].base_disabled_until, 0.);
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
        assert!(!m.base_buffs_enabled("blue") && m.base_buffs_enabled("red"));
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
        assert_eq!(m.dart_frame()["blue"]["blind_target"], "terminal_moving");
        assert!(m.dart_frame()["red"]["blind_target"].is_null());
        assert_eq!(m.bases["blue"].hp, hp - 2350.);
        assert!(m.teams["red"].attack_damage > 2350.);
        assert_eq!(m.teams["blue"].attack_damage, 0.);
        at(&mut m,77.95);
        assert!(m.dart_frame()["blue"]["blind_target"].is_null());
        assert!(!m.base_buffs_enabled("blue"));
        at(&mut m,78.);
        assert!(m.base_buffs_enabled("blue"));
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
