//! Physical hardware: SI units, Z-up, six fixed substeps per tick in the game.
use super::*;
use rapier3d::na as nalgebra;
use rapier3d::na::{Quaternion, UnitQuaternion};
use rapier3d::prelude::*;

#[path = "private_mounts.rs"]
pub(crate) mod private_mounts;

pub const SUBSTEPS: usize = if cfg!(feature = "uc-review-40hz") { 2 } else { 6 };
pub const PHYSICS_HZ: usize = SUBSTEPS * 20;
pub const PHYSICS_DT: f64 = 1.0 / PHYSICS_HZ as f64;

impl Engine {
    pub fn mechanism_observation(&self, team:&str, slots:Option<&[u32]>) -> Value {
        let mut output=json!({});
        if let Some(world)=&self.physics {
            for (r,rig) in self.robots.iter().zip(&world.rigs) {
                if r.team==team && slots.is_none_or(|s|s.contains(&r.slot)) {
                    if let Some(state)=rig.telemetry(){ output[r.slot.to_string()]=state; }
                }
            }
        }
        output
    }
}
// Active carbon surfaces in robot-heavy-concept.glb, in chassis axes.
const H01_PLATES: [[f64; 3]; 4] = [
    [0.305247, 0., 0.267564], [0.049775, 0.266972, 0.227564],
    [-0.228697, 0., 0.172564], [0.049775, -0.266972, 0.227564],
];
// ArmorMount origins are the front skin of sidePlate.ts. GLB (X,Z,Y)
// in detector order (+X,+Y,-X,-Y). Both gimbals share the same chassis.
const DOGLEG_PLATES: [[f64; 3]; 4] = [
    [0.222803, -0.0002, 0.1794783], [0.01, 0.239348, 0.184568],
    [-0.247803, 0., 0.1364783], [0.01, -0.239348, 0.184568],
];
const OMNI_PLATES: [[f64; 3]; 4] = [
    [0.24867135, -0.00020111, 0.12920835], [0., 0.26432564, 0.12920835],
    [-0.27081788, -0.00013257, 0.12920835], [0., -0.26452564, 0.12920835],
];
// R4P folded assembly, relative to the chassis. Same pin poses as rmCad.ts.
const OMNI_TUNNEL_PITCH: f64 = -3_f64.to_radians();
const OMNI_TUNNEL_YAW: f64 = -34.70903170169262_f64.to_radians();
const OMNI_TUNNEL_TRAVEL: f64 = 97_f64.to_radians();
fn omni_indexing(r: &Robot, a: &Action) -> bool {
    r.design_slot() == 2733 && r.transform_allowed
        && (r.transform_progress > 0. || a.transform.unwrap_or(a.crouch))
}
const BALANCE_PLATES: [[f64; 3]; 4] = [
    [0.2483481, 0., 0.2694605], [0., 0.2808481, 0.2902808],
    [-0.2488481, 0., 0.2692808], [0., -0.2808481, 0.2902808],
];
fn dual_plates() -> [[f64; 3]; 4] {
    // DualPlate in scripts/dual_heavy/geometry.mjs sits 10 mm along the mount normal.
    let (s, c) = 15_f64.to_radians().sin_cos();
    let (d, z) = (0.286 + 0.010 * c, 0.202 + 0.010 * s);
    [[d,0.,z], [0.,d,z], [-d,0.,z], [0.,-d,z]]
}

pub(super) fn league_plates(model: u32) -> Option<[[f64; 3]; 4]> {
    match model {
        2711 => Some(H01_PLATES),
        2712 => Some(dual_plates()),
        2771 => Some(DOGLEG_PLATES),
        // A234.glb: +field Y is +Three Z (ArmorMount_3).
        2773 => Some([[0.264426,0.,0.102158],[-0.000033,0.270818,0.102158],
                      [-0.264426,0.,0.102158],[-0.000101,-0.248671,0.102158]]),
        2733 => Some(OMNI_PLATES),
        305 => Some(BALANCE_PLATES),
        _ => None,
    }
}
// Separate timing for the tracked and pneumatic stair mechanisms.
const CLIMB_CARRY_S: f64 = 1.30;
const CLIMB_COOLDOWN_S: f64 = 0.35;
const CLIMB_RISE_MPS: f64 = 0.6;
const CLIMB_FORWARD_MPS: f64 = 1.1;
const CLIMB_SERVO_GAIN: f64 = 0.6;
const CLIMB_SERVO_LIMIT: f64 = 5.0;
const CLIMB_UPRIGHT_GAIN: f64 = 10.0;
const CLIMB_UPRIGHT_DAMP: f64 = 1.0;
// DC-DC efficiency applies once, between stored energy and the motor bus.
// Motor-to-wheel conversion uses each chassis design's drive_efficiency.
const SUPERCAP_EFFICIENCY: f64 = 0.60;
const BALANCE_SUPERCAP_EFFICIENCY: f64 = 0.85;

/// Ground steering for the 2027 balance infantry, including stationary sight tracking.
/// Leave a little braking margin below the ideal stopping speed sqrt(2 a θ).
/// Taper the turn rate as the sight comes back across the nose during a flick,
/// then track the last few degrees without a minimum speed or a heading snap.
fn balance_follow_torque(error: f64, rate: f64, inertia: f64, limit: f64, sight: bool) -> f64 {
    let angle = error.abs();
    let stopping_rate = (2.0 * 0.925 * (limit / inertia) * angle).sqrt();
    let approach_rate = if sight {
        (8. * angle).clamp(3.6, 15.).min(18. * angle)
    } else {
        (4.5 * angle).max(2.9).min(16.0 * angle)
    };
    let target = stopping_rate.min(approach_rate).copysign(error);
    // Close the rate error in three 120 Hz samples, subject to the normal torque cap.
    (inertia * (target - rate) / (3.0 * PHYSICS_DT)).clamp(-limit, limit)
}

// A heading is sampled once per game tick and held through the six physics
// substeps. Estimate motion from successive commands, never from gun feedback.
#[derive(Clone, Copy, Default)]
struct HeavyFollow {
    heading: Option<f64>,
    age: f64,
    rate: f64,
    error: f64,
}

impl HeavyFollow {
    fn sample(&mut self, heading: f64, hull: f64) -> (f64, f64) {
        use std::f64::consts::{PI, TAU};
        if self.heading != Some(heading) {
            self.rate = self.heading.filter(|_| self.age <= 2. * DT + 1e-9).map_or(0., |last| {
                let delta = heading - last;
                delta.sin().atan2(delta.cos()) / self.age.max(DT)
            });
            self.age = 0.;
            self.heading = Some(heading);
        }
        // Tolerate one repeated sample during a sweep. On release the final
        // bearing stays absolute, with no backlog of revolutions to unwind.
        if self.age >= 2. * DT - 1e-9 { self.rate = 0.; }
        self.age += PHYSICS_DT;
        let delta = heading + self.rate * (self.age - DT) - hull;
        let mut error = (delta + PI).rem_euclid(TAU) - PI;
        // Preserve the direction when the moving reference laps a heavy
        // chassis. A stationary target always takes the shortest path.
        if error * self.rate < 0. && self.error * self.rate > 0. && (error - self.error).abs() > PI {
            error += TAU.copysign(self.rate);
        }
        self.error = error;
        (error, self.rate)
    }
}

// Resolve throttle and braking in the requested world direction. Negative
// work on the previous course cannot pay for new acceleration, and a turn
// must not weaken the brakes used to shed lateral or reverse velocity.
fn heavy_traction(
    d: &Value, mass: f64, desired: Vector<f64>, planar: Vector<f64>,
    grip: f64, authority: f64, watts: f64,
) -> (Vector<f64>, f64) {
    let axis = desired.normalize();
    let along = planar.dot(&axis);
    let excess = planar - axis * along.clamp(0., desired.norm());
    let brake = (-excess * (9. * mass)).cap_magnitude(n(d, "brake_force_max_n").min(grip));
    let efficiency = n(d, "drive_efficiency");
    let force = n(d, "motor_force_max_n");
    // Bound work even at launch using the end speed of one substep. A
    // fixed 0.55 m/s floor can leave less force than rolling resistance.
    // F * (v + F * dt / m) <= P, including when the wheels start from rest.
    let power = watts * efficiency;
    let v = along.max(0.);
    let end_speed = 0.5 * (v + (v * v + 4. * power * PHYSICS_DT / mass).sqrt());
    let available = (power / end_speed.max(1e-9)).min(force);
    let request = (desired.norm() - along) * mass * n(d, "velocity_gain_per_s");
    let thrust = request.clamp(0., available) * authority;
    let drive = (brake + axis * thrust).cap_magnitude(grip.min(force.max(brake.norm())));
    let load = drive.dot(&axis).max(0.) * along.max(0.) / efficiency;
    (drive, load)
}

#[path="folding_infantry.rs"]
pub(crate) mod folding_infantry;
#[path = "passive_balance.rs"]
mod passive_balance;
#[path="arm_contact.rs"]
mod arm_contact;
#[path = "arm_path.rs"]
mod arm_path;
use arm_contact::ArmState;
fn n(v: &Value, key: &str) -> f64 {
    v[key].as_f64().unwrap_or(0.0)
}
fn p3(a: &Value) -> Vector<f64> {
    vector![
        a[0].as_f64().unwrap(),
        a[1].as_f64().unwrap(),
        a[2].as_f64().unwrap()
    ]
}
fn q(r: &Robot) -> UnitQuaternion<f64> {
    UnitQuaternion::new_normalize(Quaternion::new(
        r.quaternion[3],
        r.quaternion[0],
        r.quaternion[1],
        r.quaternion[2],
    ))
}

pub(super) fn arm_direction(r: &Robot) -> [f64; 3] {
    arm_direction_for(r, false)
}

pub(super) fn arm_direction_for(r: &Robot, secondary: bool) -> [f64; 3] {
    let joints = if secondary { &r.arm2_joints } else { &r.arm_joints };
    let yaw = joints[0] + joints[3];
    let pitch = joints[4];
    let v = q(r) * vector![yaw.cos() * pitch.cos(), yaw.sin() * pitch.cos(), -pitch.sin()];
    [v.x, v.y, v.z]
}

/// The tool's +X feeds across the circular face. Its -Y is the bore-to-cap axis.
/// Resolve wrist roll in the actual (including chassis tilt) local boom frame.
pub(super) fn grip_roll(r: &Robot, feed: [f64;3], axis: [f64;3]) -> f64 {
    let local = q(r).inverse();
    let d = local * Vector::from(feed);
    let y = local * -Vector::from(axis);
    let yaw = d.y.atan2(d.x);
    let lateral = vector![-yaw.sin(),yaw.cos(),0.0];
    y.dot(&d.cross(&lateral)).atan2(y.dot(&lateral))
}

#[path = "assembly_grip.rs"]
pub(super) mod assembly_grip;

pub(super) fn reachable_grip(r:&Robot,arm:&Value,point:[f64;3],feed:[f64;3]) -> bool {
    let local=q(r).inverse();
    let at=Point::from(local*(Vector::from(point)-vector![r.x,r.y,r.z]));
    let joints=limit_arm_workspace(arm,arm_ik(arm,at,local*Vector::from(feed),0.,0.));
    (arm_points(arm,&joints)[3]-at).norm()<n(arm,"grasp_tolerance_m")
}

#[path="dogleg.rs"]
mod dogleg;
#[path="wheel_forces.rs"]
mod wheel_forces;
#[path="joint_motor.rs"]
mod joint_motor;
#[path="mechanisms.rs"]
mod mechanisms;
pub(crate) fn vehicle_kg(kg:f64)->f64{(kg*100.).round()/100.}
pub(crate) fn assembly_mass(r:&Robot,d:&Value)->(f64,f64){mechanisms::mass(r,d)}
#[cfg(test)]
#[path="mechanism_tests.rs"]
mod mechanism_tests;
#[path="drive_heat.rs"]
pub(crate) mod drive_heat;

#[path = "drone_dynamics.rs"]
mod drone_dynamics;

// Only lateral hull contacts get a sliding constraint. Keep the normal
// impulse, all tyre/field contacts, support loads and rescue joints intact.
struct PlayerContacts<'a>(&'a [ColliderHandle]);
impl PhysicsHooks for PlayerContacts<'_> {
    fn modify_solver_contacts(&self, ctx:&mut ContactModificationContext) {
        if ctx.normal.z.abs() < ctx.normal.x.hypot(ctx.normal.y)
            && self.0.contains(&ctx.collider1) && self.0.contains(&ctx.collider2) {
            for contact in ctx.solver_contacts.iter_mut() { contact.friction=0.0; }
        }
    }
}

// Rapier refreshes the narrow phase after moving the bodies. Short impacts
// can already have separated then, so capture impulses at solver writeback.
struct ContactImpulse {
    colliders: [ColliderHandle; 2],
    impulse: Vector<f64>,
    point: Point<f64>,
}

#[derive(Default)]
struct ImpulseLog(std::sync::Mutex<Vec<ContactImpulse>>);

impl EventHandler for ImpulseLog {
    fn handle_collision_event(&self, _: &RigidBodySet, _: &ColliderSet,
        _: CollisionEvent, _: Option<&ContactPair>) {}

    fn handle_contact_force_event(&self, _: Real, _: &RigidBodySet, _: &ColliderSet,
        pair: &ContactPair, _: Real) {
        if let Some(contact) = pair.manifolds.iter().flat_map(|m| &m.data.solver_contacts).next() {
            self.0.lock().unwrap().push(ContactImpulse {
                colliders: [pair.collider1, pair.collider2],
                impulse: pair.total_impulse(),
                point: contact.point,
            });
        }
    }
}

// Flat-ground calibration, specific to the two 2027 serial-leg infantry.
pub(super) const BALANCE_SPEED: f64 = 4.58;
// Full-stick acceleration uses the original 24 V / 12 A converter.
const BALANCE_LAUNCH_W: f64 = 195.;
const BALANCE_FULL_LIMIT_W: f64 = 80.;

// A fixed acceleration interval gives a kinetic-energy allowance proportional
// to the effective referee limit. The speed target therefore scales as sqrt(P).
// Only the controller follows this reference. Momentum is never overwritten.
pub(super) fn balance_speed(limit: f64, d: &Value) -> f64 {
    balance_reference(d) * (limit / BALANCE_FULL_LIMIT_W).clamp(0., 1.).sqrt()
}
pub(super) fn balance_reference(d: &Value) -> f64 {
    BALANCE_SPEED.min(9085. * std::f64::consts::TAU / 60. * (17./268.) * n(d,"wheel_radius_m"))
}
const BALANCE_SLEW: f64 = 26.;
const BALANCE_GAIN: f64 = 15.;
const BALANCE_CRUISE_W: f64 = 35.0;
const BALANCE_BURST_W: f64 = 100.0;
const BALANCE_SPIN: f64 = 12.0;
pub(super) fn balance_model(season: u32, model: u32) -> bool {
    season == 2027 && matches!(model, 305 | 2735)
}

// Measure the ledge from the same axle as the tyre casts and collider.
fn balance_axle_x(d: &Value) -> f64 {
    if d["slot"] == 2735 { folding_infantry::pose(2735, 0.)[4] } else { 0. }
}

fn balance_tread_half_width(d: &Value) -> f64 {
    if d["slot"] == 2735 { folding_infantry::ORIGIN_HALF_TREAD } else { n(d, "wheel_width_m") * 0.5 }
}

// At steady yaw the motor replaces the energy dissipated by Rapier damping.
// 60 W includes the 3 W idle draw. Inertia is read from the actual chassis.
fn spin_damping(inertia: f64, efficiency: f64) -> f64 {
    (60.0 - 3.0) * efficiency / (BALANCE_SPIN.powi(2) * inertia)
}

// Wheel work and active braking losses share the same converter. Sideways tyre
// scrub is passive and cannot pay for yaw or forward work.
fn motor_load(work: f64, efficiency: f64) -> f64 {
    work.max(0.) / efficiency + (-work).max(0.) * (1. - efficiency)
}

#[derive(Clone, Default)]
struct BalanceMeter {
    #[cfg(test)]
    cap_flow_j: [f64;2],
    #[cfg(test)]
    auxiliary_j: f64,
    samples: usize,
    motor_j: f64,
    supply_j: f64,
    referee_j: f64,
    referee_s: f64,
}
impl BalanceMeter {
    fn sample(&mut self, r: &mut Robot) {
        self.samples += 1;
        self.motor_j += r.motor_power_w * PHYSICS_DT;
        self.supply_j += r.power_w * PHYSICS_DT;
        self.referee_j += r.power_w * PHYSICS_DT;
        self.referee_s += PHYSICS_DT;
        if self.samples == 6 {
            r.motor_power_w = self.motor_j / DT;
            r.power_w = self.supply_j / DT;
            self.motor_j = 0.;
            self.supply_j = 0.;
            self.samples = 0;
        }
    }
}

#[path = "balance_legs.rs"]
mod balance_legs;
use balance_legs::{Ledge, Stroke};
#[path = "field_contact.rs"]
mod field_contact;

pub struct PhysicsWorld {
    // Player matches opt in at creation. SDK simulations retain full joint telemetry.
    pub(super) detailed_mechanisms: bool,
    heavy_follow: Vec<HeavyFollow>,
    balance_rise: Vec<bool>,
    released_hips: Vec<bool>,
    backing_off: Vec<f64>,
    control: Vec<balance_legs::Controller>,
    roll_pid: Vec<balance_legs::RollPid>,
    strokes: Vec<Stroke>,
    balance_meters: Vec<BalanceMeter>,
    dog_steps: Vec<Option<dogleg::Step>>,
    // Cache only player hulls, using exact joint states including tool presence.
    arm_shapes: Vec<Option<(ArmState,Option<ArmState>)>>,
    pipeline: PhysicsPipeline,
    parameters: IntegrationParameters,
    islands: IslandManager,
    broad: BroadPhaseMultiSap,
    narrow: NarrowPhase,
    pub bodies: RigidBodySet,
    pub colliders: ColliderSet,
    joints: ImpulseJointSet,
    multibody: MultibodyJointSet,
    ccd: CCDSolver,
    queries: QueryPipeline,
    base_covers: Vec<(String, ColliderHandle, usize)>,
    base_columns: Vec<ColliderHandle>,
    handles: Vec<RigidBodyHandle>,
    hulls: Vec<ColliderHandle>,
    rigs: Vec<mechanisms::Rig>,
    field_guards: Vec<Option<ColliderHandle>>,
    deck_contacts: Vec<Option<ColliderHandle>>,
    carriers: Vec<Option<RigidBodyHandle>>,
    designs: Vec<Value>,
    last: Vec<[f64; 3]>,
    /// Footprints (x0, y0, x1, y1) of humped road sections, where tyres need their radius.
    hump_areas: Vec<[f64; 4]>,
    // The room type arrives on the first command, after the fixed world is built.
    deck_handles: Vec<(ColliderHandle, usize)>,
    /// Drive force applied last substep, so a balancing chassis can ramp it instead of stepping.
    drive_last: Vec<Vector<f64>>,
    last_alive: Vec<bool>,
    impacts: BTreeMap<usize, Value>,
    arm_paths: Vec<[arm_path::Path; 2]>,
    grasps: Vec<Option<(usize, Point<f64>)>>,
    /// Robot each engineer has gripped since it was last righted.
    rescuing: Vec<Option<usize>>,
    arm_events: Vec<Value>,
    /// Wheel-legged leg command and jump timing.
    leg_cmd: Vec<f64>,
    jump_ready: Vec<f64>,
    // These timers belong only to the tracked and pneumatic mechanisms.
    climb_push_until: Vec<f64>,
    climb_ready: Vec<f64>,
    /// Serial-leg hip angle (see `Robot::hip_angle`) and self-righting state: when the robot
    /// was first seen upset, whether it is righting, since when, and the hip angle it ends
    /// on (decided once the floor lies in the legs' plane).
    hip_angle: Vec<f64>,
    upset_since: Vec<f64>,
    righting: Vec<bool>,
    righting_since: Vec<f64>,
    right_goal: Vec<Option<f64>>,
    /// +1 rolls the body the short way back into the legs' plane; a failed attempt (body
    /// braced against a step, say) flips it so the next one rolls over the other side.
    roll_sign: Vec<f64>,
    /// Rules season of the field (2027 drops chassis energy and adds aerial systems).
    season: u32,
    /// 2027 aerial robots, per robot index (empty unless that robot is a hangar).
    drone_bodies: Vec<Vec<RigidBodyHandle>>,
    lift_bodies: Vec<Vec<RigidBodyHandle>>,
    bay_bodies: Vec<Vec<RigidBodyHandle>>,
    rune_rotor: Option<(RigidBodyHandle, ColliderHandle)>,
}

/// What an engineer's arm is doing this tick; the engine derives it from rules state.
#[derive(Clone, Default)]
pub struct ArmGoal {
    pub mode: String,
    pub point: Option<[f64; 3]>,
    pub dir: Option<[f64; 3]>,
    pub roll: f64,
    pub grip: f64,
    pub target: Option<usize>,
    /// Direct joint targets (manual mode), clamped to the hardware limits.
    pub joints: Option<[f64; 7]>,
    /// Point and direction are in the robot frame instead of the world frame.
    pub local: bool,
    pub secondary: Option<Box<ArmGoal>>,
}

pub(crate) fn limit_arm_workspace(arm: &Value, mut joints: [f64;7]) -> [f64;7] {
    if let Some(half)=arm["workspace_half_m"].as_f64() {
        let base=p3(&arm["base_m"]);let yaw=joints[0]+joints[3];
        let tool=vector![yaw.cos()*joints[4].cos(),yaw.sin()*joints[4].cos(),0.0]*n(arm,"tool_length_m");
        let direction=[joints[0].cos(),joints[0].sin()];let mut maximum=arm_limit(arm,2).1;
        for k in 0..2 {let component=direction[k];if component.abs()>1e-8 {
            maximum=maximum.min(((if component>0.0 {half} else {-half})-base[k]-tool[k])/component);
        }}
        joints[2]=joints[2].min(maximum.max(arm_limit(arm,2).0));
    }
    joints
}

// Mining a unit and feeding a core are deliberate, slow arm jobs: the tool has to line up on a
// dispenser mouth or a socket, so the joints run at half the manual rate and the sequence takes
// twice as long as it did at its original speed. Manual control and a rescue grip keep full rate —
// those are the pilot's own hands.
const INTERACTION_ARM_RATE_SCALE: f64 = 0.375;

fn arm_rate_scale(mode: &str) -> f64 {
    if matches!(mode, "pick" | "assembly") {
        INTERACTION_ARM_RATE_SCALE
    } else {
        1.0
    }
}

#[cfg(test)]
mod arm_rate_tests {
    use super::arm_rate_scale;

    #[test]
    fn pickup_and_assembly_run_at_half_the_manual_joint_rate() {
        assert_eq!(arm_rate_scale("pick"), 0.375);
        assert_eq!(arm_rate_scale("assembly"), 0.375);
        assert_eq!(arm_rate_scale("manual"), 1.0);
        assert_eq!(arm_rate_scale("rescue"), 1.0);
    }
}

pub(crate) fn manual_arm_goal(cmd:&Value,r:&Robot,arm:&Value)->Option<ArmGoal>{
    let vector=|key:&str,len:usize|cmd[key].as_array().filter(|v|v.len()==len).and_then(|v|v.iter().map(|x|x.as_f64().filter(|x|x.is_finite())).collect::<Option<Vec<f64>>>());
    let mut g=ArmGoal::default();g.mode="manual".into();
    if cmd["stow"]==true {g.joints=Some(arm_stowed(arm));}
    else if let Some(q)=vector("joints",7) {g.joints=Some(std::array::from_fn(|k|q[k]));}
    else if let Some(p)=vector("tip",3) {
        g.local=cmd["frame"]=="robot";g.point=Some([p[0],p[1],p[2]]);
        let dir=vector("dir",3).unwrap_or_else(||if g.local {vec![1.0,0.0,0.0]} else {vec![r.heading.cos(),r.heading.sin(),0.0]});
        g.dir=Some([dir[0],dir[1],dir[2]]);g.roll=cmd["roll"].as_f64().unwrap_or(0.0);g.grip=cmd["grip"].as_f64().unwrap_or(0.0).clamp(0.0,1.0);
    } else {return None;} Some(g)
}

fn arm_vec(arm: &Value, key: &str) -> Vec<f64> {
    arm[key]
        .as_array()
        .map(|v| v.iter().map(|x| x.as_f64().unwrap_or(0.0)).collect())
        .unwrap_or_default()
}
pub fn arm_stowed(arm: &Value) -> [f64; 7] {
    let v = arm_vec(arm, "stowed");
    std::array::from_fn(|k| v.get(k).copied().unwrap_or(0.0))
}
fn arm_limit(arm: &Value, k: usize) -> (f64, f64) {
    let l = &arm["limits"][k];
    (l[0].as_f64().unwrap_or(-1e9), l[1].as_f64().unwrap_or(1e9))
}
/// Boom tail, shoulder, wrist and tool tip of the engineer arm in robot coordinates.
pub fn arm_points(arm: &Value, q: &[f64; 7]) -> [Point<f64>; 4] {
    let base = p3(&arm["base_m"]);
    let (c, s) = (q[0].cos(), q[0].sin());
    let shoulder = point![base.x, base.y, n(arm, "shoulder_rest_z_m") + q[1]];
    let wrist = shoulder + vector![c * q[2], s * q[2], 0.0];
    let tail = shoulder - vector![c, s, 0.0] * n(arm, "boom_tail_m");
    let yaw = q[0] + q[3];
    let tool = vector![yaw.cos() * q[4].cos(), yaw.sin() * q[4].cos(), -q[4].sin()];
    [
        tail,
        shoulder,
        wrist,
        wrist + tool * n(arm, "tool_length_m"),
    ]
}
/// Joint targets that put the tool tip at `tip` pointing along `dir` (robot frame).
pub fn arm_ik(arm: &Value, tip: Point<f64>, dir: Vector<f64>, roll: f64, grip: f64) -> [f64; 7] {
    let d = if dir.norm() > 1e-9 {
        dir.normalize()
    } else {
        vector![1.0, 0.0, 0.0]
    };
    let base = p3(&arm["base_m"]);
    let wrist = tip - d * n(arm, "tool_length_m");
    let (x, y) = (wrist.x - base.x, wrist.y - base.y);
    let slew = if x.hypot(y) > 1e-6 { y.atan2(x) } else { 0.0 };
    let horizontal = d.x.hypot(d.y);
    let heading = if horizontal > 1e-3 {
        d.y.atan2(d.x)
    } else {
        slew
    };
    let wrap = |a: f64| {
        (a + std::f64::consts::PI).rem_euclid(std::f64::consts::TAU) - std::f64::consts::PI
    };
    let q = [
        slew,
        wrist.z - n(arm, "shoulder_rest_z_m"),
        x.hypot(y),
        wrap(heading - slew),
        (-d.z).atan2(horizontal),
        wrap(roll),
        grip,
    ];
    std::array::from_fn(|k| {
        let (lo, hi) = arm_limit(arm, k);
        q[k].clamp(lo, hi)
    })
}

impl PhysicsWorld {
    pub fn new(court: &Court, robots: &[Robot], designs: &BTreeMap<String, Value>) -> Self {
        let mut world = Self {
            heavy_follow: vec![HeavyFollow::default(); robots.len()],
            balance_rise: vec![false; robots.len()],
            released_hips: vec![false; robots.len()],
            backing_off: vec![0.; robots.len()],
            control: vec![balance_legs::Controller::default(); robots.len()],
            roll_pid: vec![balance_legs::RollPid::default(); robots.len()],
            strokes: vec![Stroke::Idle; robots.len()],
            pipeline: PhysicsPipeline::new(),
            balance_meters: vec![BalanceMeter::default(); robots.len()],
            dog_steps: vec![None;robots.len()],
            arm_shapes: Vec::new(),
            parameters: IntegrationParameters {
                dt: PHYSICS_DT,
                // Rapier's own default. Every extra CCD substep re-runs a shape cast against the
                // whole field for each fast body, and even at the 5 m/s infantry cap a robot covers
                // 4.2 cm per substep — far inside its own collision shape — so the extra passes
                // bought nothing but spikes: four substeps put the slowest tick at 139 ms
                // (p95 82 ms) against 63 ms (p95 17 ms) at one, with the whole engine suite green
                // either way.
                max_ccd_substeps: 1,
                ..Default::default()
            },
            islands: IslandManager::new(),
            broad: BroadPhaseMultiSap::new(),
            narrow: NarrowPhase::new(),
            bodies: RigidBodySet::new(),
            colliders: ColliderSet::new(),
            joints: ImpulseJointSet::new(),
            multibody: MultibodyJointSet::new(),
            ccd: CCDSolver::with_query_dispatcher(crate::swept_bounds::SweptBounds),
            queries: QueryPipeline::new(),
            base_covers: Vec::new(),
            base_columns: Vec::new(),
            handles: Vec::new(),
            hulls: Vec::new(),
            rigs: (0..robots.len()).map(|_| mechanisms::Rig::default()).collect(),
            detailed_mechanisms: true,
            field_guards: vec![None; robots.len()],
            deck_contacts: vec![None; robots.len()],
            carriers: Vec::new(),
            designs: Vec::new(),
            last: Vec::new(),
            hump_areas: Vec::new(),
            deck_handles: Vec::new(),
            drive_last: Vec::new(),
            last_alive: Vec::new(),
            impacts: BTreeMap::new(),
            arm_paths: vec![Default::default(); robots.len()],
            grasps: Vec::new(),
            rescuing: Vec::new(),
            arm_events: Vec::new(),
            leg_cmd: Vec::new(),
            jump_ready: Vec::new(),
            climb_push_until: Vec::new(),
            climb_ready: Vec::new(),
            hip_angle: Vec::new(),
            upset_since: Vec::new(),
            righting: Vec::new(),
            righting_since: Vec::new(),
            right_goal: Vec::new(),
            roll_sign: Vec::new(),
            season: court.season.parse().unwrap_or(2026),
            drone_bodies: Vec::new(),
            lift_bodies: vec![Vec::new(); robots.len()],
            bay_bodies: vec![Vec::new(); robots.len()],
            rune_rotor: None,
        };
        let (width, depth) = (court.width, court.height);
        for (a, b) in [(0.0, depth / 2.0), (depth / 2.0, depth)] {
            world.prism(
                &[[0.0, a], [width, a], [width, b], [0.0, b]],
                &[0.0; 4],
                -0.1,
                court,
            );
        }
        for (index, t) in court.terrain.iter().enumerate() {
            let points = if t.polygon.is_empty() {
                vec![
                    [t.x, t.y],
                    [t.x + t.w, t.y],
                    [t.x + t.w, t.y + t.h],
                    [t.x, t.y + t.h],
                ]
            } else {
                t.polygon.clone()
            };
            if t.kind == "bumps" {
                world.humps(t, court);
                world.hump_areas.push([t.x, t.y, t.x + t.w, t.y + t.h]);
            } else if t.edge_ramp_m > 0.0 {
                let cx = points.iter().map(|p| p[0]).sum::<f64>() / points.len() as f64;
                let cy = points.iter().map(|p| p[1]).sum::<f64>() / points.len() as f64;
                let apothem = (0..points.len())
                    .map(|i| {
                        let a = points[i];
                        let b = points[(i + 1) % points.len()];
                        ((cx - a[0]) * (b[1] - a[1]) - (cy - a[1]) * (b[0] - a[0])).abs()
                            / ((b[0] - a[0]).hypot(b[1] - a[1]))
                    })
                    .fold(f64::INFINITY, f64::min);
                let scale = (1.0 - t.edge_ramp_m / apothem).max(0.02);
                let inner: Vec<[f64; 2]> = points
                    .iter()
                    .map(|p| [cx + (p[0] - cx) * scale, cy + (p[1] - cy) * scale])
                    .collect();
                world.prism(
                    &inner,
                    &vec![t.elevation; inner.len()],
                    t.base_elevation,
                    court,
                );
                for i in 0..points.len() {
                    let next = (i + 1) % points.len();
                    world.prism(
                        &[points[i], points[next], inner[next], inner[i]],
                        &[t.base_elevation, t.base_elevation, t.elevation, t.elevation],
                        t.base_elevation - 0.01,
                        court,
                    );
                }
            } else {
                let z: Vec<f64> = points
                    .iter()
                    .map(|p| match t.plane_m {
                        Some([a,b,c]) => a*p[0] + b*p[1] + c
                            - p[1].min(court.height - p[1]) * court.floor_slope_deg.to_radians().tan(),
                        None => terrain_elevation(t, p[0], p[1]),
                    })
                    .collect();
                let handle = world.prism(&points, &z, -0.02, court);
                if t.plane_m.is_none() && court.name == "rmuc2027" && court.layout_revision == "chapter4-2027-v2"
                    && matches!(t.id.as_str(), "central_highland" | "central_red_band"
                        | "central_blue_band" | "central_red_rim" | "central_blue_rim")
                {
                    world.deck_handles.push((handle, index));
                }
            }
        }
        for w in &court.obstacles {
            let collider = ColliderBuilder::cuboid(w.w / 2.0, w.h / 2.0, w.height / 2.0)
                .translation(vector![
                    w.x + w.w / 2.0,
                    w.y + w.h / 2.0,
                    w.bottom + w.height / 2.0
                ])
                .rotation(vector![0.0, 0.0, w.rotation])
                .friction(0.75)
                .build();
            world.colliders.insert(collider);
        }
        // RMUL has measured 400 mm perimeter boards in court.obstacles.
        // Its supply zones have no base, armour cover or outpost solids.
        if court.name != RMUL_MAP {
            for (x, y, w, h) in [
                (-0.04, depth / 2.0, 0.08, depth),
                (width + 0.04, depth / 2.0, 0.08, depth),
                (width / 2.0, -0.04, width, 0.08),
                (width / 2.0, depth + 0.04, width, 0.08),
            ] {
                world.colliders.insert(
                    ColliderBuilder::cuboid(w / 2.0, h / 2.0, 1.25)
                        .translation(vector![x, y, 1.15])
                        .friction(0.5)
                        .build(),
                );
            }
            for (map, height, radius, datum, base) in [(&court.bases, 0.913, 0.16, 0.0, true), (&court.outposts, 1.23, 0.09, court.outpost_plinth_m, false)] {
                for p in map.values() {
                    let z = height_at(court, p[0], p[1]) - datum;
                    let handle = world.colliders.insert(
                        ColliderBuilder::cylinder(height / 2.0, radius)
                            .rotation(vector![std::f64::consts::FRAC_PI_2, 0.0, 0.0])
                            .translation(vector![p[0], p[1], z + height / 2.0])
                            .build(),
                    );
                    if base { world.base_columns.push(handle); }
                }
            }
            for (team, p) in &court.bases {
                let z = height_at(court, p[0], p[1]);
                for (index, w) in structures::cover_geometry(p[0],p[1],z,0.0,structures::base_yaw(team)).iter().enumerate() {
                    let handle = world.colliders.insert(ColliderBuilder::cuboid(w.w/2.0,w.h/2.0,w.height/2.0)
                        .translation(vector![w.x+w.w/2.0,w.y+w.h/2.0,w.bottom+w.height/2.0])
                        .rotation(vector![0.0,0.0,w.rotation]).build());
                    world.base_covers.push((team.clone(),handle,index));
                }
            }
        }
        // Robot and joint insertion order is stable and identical on every replay.
        for r in robots {
            let d = designs[&r.design_slot().to_string()].clone();
            let (bottom,top)=mechanisms::mass(r,&d);
            let mass = if world.season==2027{vehicle_kg(bottom+top)}else{n(&d,"mass_kg")};
            let com = p3(&d["com_m"]);
            let inertia = p3(&d["inertia_kgm2"]);
            if d["chassis_type"] == "hangar" {
                let yaw = n(&court.hangars[&r.team], "yaw") - std::f64::consts::FRAC_PI_2;
                let handle = world.bodies.insert(RigidBodyBuilder::fixed().translation(vector![r.x, r.y, r.z])
                    .rotation(Vector::z()*yaw).build());
                let drone = &d["drone"];
                let hull = world.add_lift_deck(handle, r, yaw, &d);
                let bodies = r.drones.iter().map(|dr| world.add_drone(dr, drone)).collect();
                world.handles.push(handle);
                world.hulls.push(hull);
                world.carriers.push(None);
                world.designs.push(d);
                world.last.push([r.x, r.y, r.z]);
                world.drive_last.push(Vector::zeros());
                world.last_alive.push(r.alive);
                world.grasps.push(None);
                world.rescuing.push(None);
                world.leg_cmd.push(0.0);
                world.jump_ready.push(0.0);
                world.climb_push_until.push(-1.0);
                world.climb_ready.push(0.0);
                world.hip_angle.push(0.0);
                world.upset_since.push(-1.0);
                world.righting.push(false);
                world.righting_since.push(0.0);
                world.right_goal.push(None);
                world.roll_sign.push(1.0);
                world.drone_bodies.push(bodies);
                continue;
            }
            let body = RigidBodyBuilder::dynamic()
                .translation(vector![r.x, r.y, r.z])
                .rotation(vector![0.0, 0.0, r.heading])
                .additional_mass_properties(MassProperties::new(
                    point![com.x, com.y, com.z],
                    mass,
                    inertia,
                ))
                .ccd_enabled(true)
                .can_sleep(false)
                .angular_damping(if balance_model(world.season, r.design_slot()) { spin_damping(inertia.z, n(&d, "drive_efficiency")) } else { 0.8 })
                .build();
            let handle = world.bodies.insert(body);
            let stowed = d["arm"].is_object().then(|| arm_stowed(&d["arm"]));
            let legs = (d["chassis_type"] == "wheel_legged").then(|| [n(&d, "leg_nominal_m"); 2]);
            let hull = world.colliders.insert_with_parent(
                Self::hull(&d, false, stowed, true, legs)
                    .density(0.0)
                    .active_events(ActiveEvents::CONTACT_FORCE_EVENTS)
                    .contact_force_event_threshold(3.0 / PHYSICS_DT)
                    .friction(0.55)
                    .restitution(n(&d, "contact_restitution"))
                    .build(),
                handle,
                &mut world.bodies,
            );
            let carrier = if r.role == "aerial" {
                let lane = &court.flight_lanes[&r.team];
                let rail = world.bodies.insert(
                    RigidBodyBuilder::kinematic_position_based()
                        .translation(vector![r.x, n(lane, "center_y"), 3.9])
                        .build(),
                );
                let joint = RopeJointBuilder::new(2.4)
                    .local_anchor2(point![0.0, 0.0, n(&d, "mast_top_z_m")])
                    .contacts_enabled(false);
                world.joints.insert(rail, handle, joint, true);
                Some(rail)
            } else {
                None
            };
            world.handles.push(handle);
            world.hulls.push(hull);
            world.carriers.push(carrier);
            world.designs.push(d);
            world.last.push([r.x, r.y, r.z]);
            world.drive_last.push(Vector::zeros());
            world.last_alive.push(r.alive);
            world.grasps.push(None);
            world.rescuing.push(None);
            world
                .leg_cmd
                .push(n(&world.designs[world.designs.len() - 1], "leg_nominal_m"));
            world.jump_ready.push(0.0);
            world.climb_push_until.push(-1.0);
            world.climb_ready.push(0.0);
            world.hip_angle.push(0.0);
            world.upset_since.push(-1.0);
            world.righting.push(false);
            world.righting_since.push(0.0);
            world.right_goal.push(None);
            world.roll_sign.push(1.0);
            world.drone_bodies.push(Vec::new());
        }
        if world.season == 2027 && world.drone_bodies.iter().any(|d| !d.is_empty()) {
            world.add_rune_rotor(court);
        }
        if world.season == 2027 {
            world.add_field_guards(robots);
            for (i,r) in robots.iter().enumerate(){
                let rig=mechanisms::Rig::attach(&mut world,i,r);
                world.rigs[i]=rig;
            }
        }
        world.queries.update(&world.colliders);
        if court.field_geometry["player_terrain"] == true {
            world.align_player_deck(court);
        }
        world
    }

    fn hull(
        d: &Value,
        crouched: bool,
        arm_q: Option<[f64; 7]>,
        tool: bool,
        legs: Option<[f64; 2]>,
    ) -> ColliderBuilder {
        let primary = arm_q.map(|q| ArmState::empty(q,tool));
        let secondary = (d["arm_count"]==2).then(||ArmState::empty(arm_stowed(&d["arm2"]),true));
        Self::hull_with_arms(d,crouched,primary,secondary,legs)
    }
    /// Wheel-legged hull: balancing body at the hip axle, gimbal on top, wheels at the leg
    /// ends, the legs turned `swing` about the hip axle (serial legs only).
    fn leg_hull(d: &Value, legs: Option<[f64; 2]>, swing: f64) -> ColliderBuilder {
        let size = p3(&d["chassis_size_m"]);
        let hip = n(d, "hip_height_m");
        let mut shapes = vec![
            (
                Isometry::translation(0.0, 0.0, hip),
                // Keep the coarse trunk behind the upper edge of its exposed armor.
                SharedShape::round_cuboid(size.x * 0.45, size.y * 0.42, size.z / 2.0, 0.012),
            ),
            (
                Isometry::translation(0.0, 0.0, n(d, "muzzle_z_m") - 0.07),
                SharedShape::cuboid(0.09, 0.10, 0.06),
            ),
        ];
        // Fixed to the deck. Catch either end on a missed jump and through a roll.
        if d["slot"] == 305 {
            for side in [-1., 1.] {
                for x in [-0.2575, 0.2575] {
                    shapes.push((Isometry::translation(x, side * 0.1355, 0.184), SharedShape::ball(0.015)));
                }
            }
            // Centre rollers also take load on a short jump. Combine adjacent
            // rollers on the same shaft into one contact across their width.
            for side in [-1., 1.] {
                for x in [-0.030, 0.030] {
                    shapes.push((Isometry::translation(x, side * 0.096, 0.152), SharedShape::capsule_y(0.013, 0.015)));
                }
                for (x, z) in [(0.11871, 0.16489), (0.15345, 0.16915)] {
                    shapes.push((Isometry::translation(x, side * 0.097, z), SharedShape::capsule_y(0.013, 0.015)));
                }
            }
            shapes.push((Isometry::translation(0., 0., 0.18), SharedShape::cuboid(0.09, 0.148, 0.01)));
            for x in [-0.248, 0.247] {
                shapes.push((Isometry::translation(x, 0., 0.212), SharedShape::capsule_y(0.058, 0.010)));
            }
        }
        let Some(legs) = legs else { return ColliderBuilder::compound(shapes); };
        // Sidewall guards are inset to leave static load to the tyre casts.
        for (side, leg) in [(-1.0, legs[0]), (1.0, legs[1])] {
            let y = side * n(d, "track_m") / 2.0;
            shapes.push((
                if swing == 0.0 {
                    Isometry::translation(0.0, y, hip - leg)
                } else {
                    Isometry::translation(-leg * swing.sin(), y, hip - leg * swing.cos())
                },
                if d["slot"] == 305 {
                    SharedShape::round_cylinder(balance_tread_half_width(d)-0.003,n(d,"wheel_radius_m")-0.006,0.003)
                } else { SharedShape::ball(n(d, "wheel_radius_m") * 0.6) },
            ));
        }
        ColliderBuilder::compound(shapes)
    }
    fn hull_with_arms(d: &Value,crouched:bool,arm_q:Option<ArmState>,arm2_q:Option<ArmState>,legs:Option<[f64;2]>) -> ColliderBuilder {
        if folding_infantry::sampled(n(d,"slot") as u32) {
            return folding_infantry::hull(n(d,"slot") as u32,n(d,"fold_progress"),None,0.);
        }
        if let Some(legs) = legs {
            return Self::leg_hull(d, Some(legs), 0.0);
        }
        let size = p3(&d["chassis_size_m"]);
        let mut shapes = Vec::new();
        // The chassis box's underside sits the design's ground clearance above the ground at
        // static ride; the body origin rides the static sag below it.
        let clearance = n(d, "ground_clearance_m") + n(d, "suspension_static_compression_m") + 0.012;
        let nose = match d["slot"].as_u64() {
            Some(2711) => Some(H01_PLATES[0][0]),
            Some(2712) => Some(dual_plates()[0][0]),
            _ => None,
        };
        if let Some(front) = nose {
            // Separate corner probes can straddle the short plinth and hook
            // behind it when turning. Keep one convex perimeter at the same
            // rear docking plane, side width, ground clearance and front skin.
            let radius = 0.018;
            let rear = -size.x * 0.42 - 0.012 + radius;
            let tilt = (90. - n(d, "armor_normal_to_up_deg")).to_radians();
            let skin = if d["slot"] == 2712 { front - 0.5 * n(d, "armor_height_m") * tilt.sin() } else { front };
            let half = (skin - radius - rear) / 2.;
            shapes.push((
                Isometry::translation(rear + half, 0., clearance + size.z / 2.),
                SharedShape::round_cuboid(half, size.y / 2., size.z / 2. - (radius - 0.012), radius),
            ));
        } else {
            shapes.push((
                Isometry::translation(0.0, 0.0, clearance + size.z / 2.0),
                SharedShape::round_cuboid(size.x * 0.42, size.y * 0.42, size.z / 2.0, 0.012),
            ));
        }
        if d["role"] == "aerial" {
            let count=d["rotor_count"].as_u64().unwrap_or(4);
            let centers=if count==6 {(0..6).map(|k| {let a=k as f64*std::f64::consts::TAU/6.0;[0.46*a.cos(),0.46*a.sin()]}).collect::<Vec<_>>()} else {vec![[-0.33,-0.33],[-0.33,0.33],[0.33,-0.33],[0.33,0.33]]};
            for [x,y] in centers {shapes.push((Isometry::translation(x,y,0.30),SharedShape::cylinder(0.08,n(d,"guard_radius_m"))));}
            // Cylinders in Rapier are Y-up; rotate the closed guard envelope to Z-up.
            for item in shapes.iter_mut().skip(1) {
                item.0.rotation =
                    UnitQuaternion::from_axis_angle(&Vector::x_axis(), std::f64::consts::FRAC_PI_2);
            }
            for y in [-0.11, 0.11] {
                shapes.push((
                    Isometry::translation(0.0, y, 0.018),
                    SharedShape::cuboid(0.14, 0.012, 0.018),
                ));
            }
        } else {
            let h = if d["transform_allowed"]==true {n(d,"muzzle_z_m")} else if crouched {
                0.205
            } else {
                n(d, "muzzle_z_m").max(0.40)
            };
            if d["role"] != "engineer" {
                shapes.push((
                    Isometry::translation(0.0, 0.0, if d["slot"]==2733 {
                        // The fixed light bar is higher than the pitch pivot when folded.
                        (h + 0.06515).max(n(d,"folded_height_m")) - 0.06
                    } else if d["slot"]==2774 {
                        tdt_height(n(d,"fold_progress")) - 0.06
                    } else if d["slot"]==2773 {
                        // Physical friction-wheel motor top is 29.90 mm above the upper pivot.
                        (h + 0.0299).max(n(d,"folded_height_m")) - 0.06
                    } else if d["transform_allowed"]==true {h+0.005} else {h-0.07}),
                    SharedShape::cuboid(0.09, 0.10, 0.06),
                ));
            }
            if nose.is_none() {
                for x in [-size.x / 2.0, size.x / 2.0] {
                    for y in [-size.y / 2.0, size.y / 2.0] {
                        shapes.push((Isometry::translation(x, y, clearance + 0.03), SharedShape::ball(0.018)));
                    }
                }
            }
        }
        let arms=[("arm",arm_q),("arm2",arm2_q)];
        for (name,state) in arms {if let Some(q) = state {
            // Lift mast, telescoping boom and wrist/tool follow the joint state, so the
            // arm collides where it is drawn. The tool is omitted while it grips a robot.
            let arm = &d[name];
            let base = p3(&arm["base_m"]);
            let mast = p3(&arm["mast_half_size_m"]);
            shapes.push((
                Isometry::translation(base.x, base.y, base.z + mast.z),
                SharedShape::cuboid(mast.x, mast.y, mast.z),
            ));
            q.append_to(arm,&mut shapes);
        }
        }
        ColliderBuilder::compound(shapes)
    }

    pub(super) fn enable_player_drive(&mut self, robots:&mut [Robot]) {
        self.arm_shapes.resize(robots.len(),None);
        for (i,r) in robots.iter_mut().enumerate() {
            let hull=&mut self.colliders[self.hulls[i]];
            hull.set_active_hooks(hull.active_hooks() | ActiveHooks::MODIFY_SOLVER_CONTACTS);
            if self.season==2027 && dogleg::geometry(r.model_slot).is_some() {
                r.step_climb_m=dogleg::RISER;
            }
            if self.season == 2027 {
                // Player mode uses the same CAD chassis on both fields.
                if let Some(plates)=league_plates(r.design_slot()) {
                    r.armor_hit_centers_m=Some(plates);
                }
                if r.model_slot==Some(2712) {r.rear_slide_m=Some(0.);}
            }
        }
    }

    // At 10 Hz the referee sees the same supply energy as the battery, excluding leg joints.
    pub(super) fn balance_supply(&mut self, i: usize) -> Option<f64> {
        let meter = &mut self.balance_meters[i];
        let elapsed = std::mem::take(&mut meter.referee_s);
        (elapsed > 0.).then(|| std::mem::take(&mut meter.referee_j) / elapsed)
    }

    #[cfg(test)]
    pub(super) fn cap_flow_j(&self, i: usize) -> [f64;2] {
        self.balance_meters[i].cap_flow_j
    }

    #[cfg(test)]
    pub(super) fn auxiliary_j(&self, i: usize) -> f64 {
        self.balance_meters[i].auxiliary_j
    }

    pub(super) fn start_live_clock(&mut self, elapsed: f64) {
        self.balance_meters.fill(BalanceMeter::default());
        for ready in &mut self.jump_ready { *ready -= elapsed; }
    }

    pub(super) fn align_player_deck(&mut self, court: &Court) {
        if self.deck_handles.is_empty() { return; }
        for (handle, index) in self.deck_handles.drain(..) {
            let t = &court.terrain[index];
            let ridge = court.height / 2.0;
            // These five simple outlines each cross the ridge twice. Share the
            // two new vertices between halves, with no wall along the crease.
            let mut p = Vec::with_capacity(t.polygon.len() + 2);
            for (i, &a) in t.polygon.iter().enumerate() {
                let b = t.polygon[(i + 1) % t.polygon.len()];
                p.push(a);
                if (a[1] - ridge) * (b[1] - ridge) < 0.0 {
                    let u = (ridge - a[1]) / (b[1] - a[1]);
                    p.push([a[0] + u * (b[0] - a[0]), ridge]);
                }
            }
            if p.len() != t.polygon.len() + 2 { continue; }
            let mut top = Vec::new();
            for sign in [-1.0, 1.0] {
                let ids: Vec<_> = (0..p.len()).filter(|&i| sign * (p[i][1] - ridge) >= 0.0).collect();
                let half: Vec<_> = ids.iter().map(|&i| p[i]).collect();
                top.extend(triangulate(&half).into_iter().map(|v| v.map(|i| ids[i as usize] as u32)));
            }
            let (vertices, indices) = Self::prism_mesh(&p, &vec![t.elevation; p.len()], -0.02, court, top);
            self.colliders[handle].set_shape(SharedShape::trimesh(vertices, indices).expect("field deck"));
        }
        self.queries.update(&self.colliders);
    }

    fn prism(&mut self, points: &[[f64; 2]], heights: &[f64], bottom: f64, court: &Court) -> ColliderHandle {
        let (vertices, indices) = Self::prism_mesh(points, heights, bottom, court, triangulate(points));
        self.colliders.insert(
            ColliderBuilder::trimesh(vertices, indices)
                .expect("valid field mesh")
                .friction(0.8)
                .restitution(0.02)
                .build(),
        )
    }

    fn prism_mesh(points: &[[f64; 2]], heights: &[f64], bottom: f64, court: &Court,
                  triangles: Vec<[u32; 3]>) -> (Vec<Point<f64>>, Vec<[u32; 3]>) {
        let count = points.len();
        let floor = |y: f64| y.min(court.height - y) * court.floor_slope_deg.to_radians().tan();
        let mut vertices: Vec<Point<f64>> = points
            .iter()
            .zip(heights)
            .map(|(p, z)| point![p[0], p[1], floor(p[1]) + z])
            .collect();
        vertices.extend(
            points
                .iter()
                .map(|p| point![p[0], p[1], floor(p[1]) + bottom]),
        );
        let mut indices = triangles.clone();
        indices.extend(triangles.iter().map(|t| {
            [
                t[2] + count as u32,
                t[1] + count as u32,
                t[0] + count as u32,
            ]
        }));
        for i in 0..count {
            let j = (i + 1) % count;
            indices.push([i as u32, (i + count) as u32, j as u32]);
            indices.push([j as u32, (i + count) as u32, (j + count) as u32]);
        }
        (vertices, indices)
    }

    /// One continuous mesh for a humped road section (top and both long sides down to its
    /// base), so neither wheels nor bodies catch on seams between strips.
    fn humps(&mut self, t: &Terrain, court: &Court) {
        let floor = |y: f64| y.min(court.height - y) * court.floor_slope_deg.to_radians().tan();
        let count = if t.profile_m.is_empty() {
            (t.w / t.bump_pitch * 16.0).round().max(1.0) as usize
        } else {
            t.profile_m.len() - 1
        };
        let (y0, y1) = (t.y, t.y + t.h);
        let mut vertices = Vec::new();
        for i in 0..=count {
            let x = t.profile_m.get(i).map(|p| p[0])
                .unwrap_or_else(|| t.x + t.w * i as f64 / count as f64);
            for y in [y0, y1] {
                vertices.push(point![x, y, floor(y) + terrain_elevation(t, x, y)]);
            }
            for y in [y0, y1] {
                vertices.push(point![x, y, floor(y) + t.base_elevation]);
            }
        }
        let mut indices = Vec::new();
        for i in 0..count as u32 {
            let (a, b) = (4 * i, 4 * i + 4);
            // Top (x0 y0, x1 y0, x1 y1, x0 y1), then the y0 and y1 sides.
            indices.push([a, b, b + 1]);
            indices.push([a, b + 1, a + 1]);
            indices.push([a + 2, b + 2, b]);
            indices.push([a + 2, b, a]);
            indices.push([a + 1, b + 1, b + 3]);
            indices.push([a + 1, b + 3, a + 3]);
        }
        self.colliders.insert(
            ColliderBuilder::trimesh_with_flags(vertices, indices, TriMeshFlags::FIX_INTERNAL_EDGES)
                .expect("valid hump mesh")
                .friction(0.8)
                .restitution(0.02)
                .build(),
        );
    }

    /// Probe the actual fixed faces at both tyre tracks. Reject a barrier in
    /// front of a platform, a ramp, a drop or a tread beyond the leg stroke.
    fn balance_ledge(&self, court: &Court, body: &RigidBody, d: &Value) -> Option<Ledge> {
        let pose = body.position();
        let hip = pose * point![balance_axle_x(d), 0., n(d, "hip_height_m")];
        let front = pose.rotation * Vector::x();
        let axis = vector![front.x, front.y, 0.].try_normalize(0.01)?;
        let side = vector![-axis.y, axis.x, 0.] * (n(d, "track_m") * 0.5);
        let speed = body.linvel().dot(&axis);
        let radius = n(d, "wheel_radius_m");
        let decel = (n(d,"brake_force_max_n") / body.mass()).min(n(d,"tire_friction") * 9.81);
        let reach = radius + 1. + speed.max(0.) * 0.3 + speed.max(0.).powi(2) / decel;
        let probe = |p: Point<f64>| {
            let ground = height_at(court, p.x, p.y);
            let ray = Ray::new(point![p.x, p.y, ground + 0.04], axis);
            let (_, hit) = self.queries.cast_ray_and_get_normal(
                &self.bodies, &self.colliders, &ray, reach + 0.26, true, QueryFilter::only_fixed(),
            )?;
            let dist = hit.time_of_impact;
            let a = ray.point_at(dist - 0.005);
            let b = ray.point_at(dist + 0.005);
            let top = height_at(court, b.x, b.y);
            let rise = top - height_at(court, a.x, a.y);
            (hit.normal.dot(&axis) < -0.5 && rise > 0.04 && rise <= n(d, "step_climb_m") + 0.01)
                .then_some((dist, top, rise))
        };
        let l = probe(hip + side)?;
        let r = probe(hip - side)?;
        if l.0.min(r.0) > reach || (l.0 - r.0).abs() > 0.26 || (l.1 - r.1).abs() > 0.03 {
            return None;
        }
        let next = hip + axis * (l.0.min(r.0) + 0.34);
        let behind = hip - axis * 0.34;
        Some(Ledge {
            gap: l.0.min(r.0),
            rise: l.2.max(r.2),
            stairs: height_at(court, next.x, next.y) > l.1.max(r.1) + 0.04
                || height_at(court, behind.x, behind.y) < l.1 - l.2 - 0.04,
        })
    }

    /// Roll the full tread down the suspension axis. A wall brushing the
    /// sidewall is a hull contact, never a floor supporting the spring.
    fn tread_contact(
        &self, anchor: Point<f64>, axle: UnitQuaternion<f64>, radius: f64,
        half_width: f64, travel: f64,
    ) -> Option<(f64, Point<f64>, Vector<f64>)> {
        self.tread_hit(anchor, axle, radius, half_width, travel, None)
            .map(|(length, point, normal, _)| (length, point, normal))
    }

    fn tread_hit(
        &self, anchor: Point<f64>, axle: UnitQuaternion<f64>, radius: f64,
        half_width: f64, travel: f64, jumping_body: Option<RigidBodyHandle>,
    ) -> Option<(f64, Point<f64>, Vector<f64>, Option<RigidBodyHandle>)> {
        use rapier3d::parry::{query::ShapeCastOptions, shape::Cylinder};
        let down = axle * -Vector::z();
        let start = Isometry::from_parts(anchor.coords.into(), axle);
        let tyre = Cylinder::new(half_width, radius);
        let options = ShapeCastOptions::with_max_time_of_impact(travel);
        let filter = jumping_body.map_or_else(QueryFilter::only_fixed, |body|
            field_contact::ordinary().exclude_rigid_body(body).exclude_sensors());
        let (collider, hit) = self.queries.cast_shape(
            &self.bodies, &self.colliders, &start, &down, &tyre, options, filter,
        )?;
        if hit.time_of_impact <= 1e-6 || hit.normal1.z < 0.3 || hit.normal1.dot(&down) > -0.3 {
            return self.wheel_contact(anchor, axle, radius, travel)
                .filter(|(_, _, normal)| normal.z > 0.3 && normal.dot(&down) < -0.3)
                .map(|(l, p, n)| (l, p, n, None));
        }
        // On a plane the cylinder has a line of contact. Use its centre
        // instead of letting the solver alternate between the two shoulders.
        let hub = anchor + down * hit.time_of_impact;
        let lateral = axle * Vector::y();
        let normal = *hit.normal1;
        let patch = if normal.dot(&lateral).abs() < 1e-6 {
            hub - normal * radius
        } else { hit.witness1 };
        Some((hit.time_of_impact, patch, normal, self.colliders[collider].parent()))
    }

    /// Ground contact of one wheel, as (suspension length, contact point, ground normal).
    /// Over road bumps, smaller than the tyre, it is a circle in its rolling plane probed by
    /// rays fanned across its lower arc, so it rolls over the humps instead of dropping into
    /// the hollows like a point. The first contact sets the length.
    fn wheel_contact(
        &self,
        anchor: Point<f64>,
        axle: UnitQuaternion<f64>,
        radius: f64,
        travel: f64,
    ) -> Option<(f64, Point<f64>, Vector<f64>)> {
        let down = axle * vector![0.0, 0.0, -1.0];
        let roll = axle * vector![1.0, 0.0, 0.0];
        let mut best: Option<(f64, Point<f64>, Vector<f64>)> = None;
        let reach = radius + 0.05;
        let humped = self.hump_areas.iter().any(|a| {
            anchor.x > a[0] - reach && anchor.x < a[2] + reach && anchor.y > a[1] - reach && anchor.y < a[3] + reach
        });
        let fan = if humped { 4 } else { 0 };
        for k in -fan..=fan {
            let angle = k as f64 * 16f64.to_radians();
            let (offset, depth) = (radius * angle.sin(), radius * angle.cos());
            let ray = Ray::new(anchor + roll * offset, down);
            if let Some((_, hit)) = self.queries.cast_ray_and_get_normal(
                &self.bodies,
                &self.colliders,
                &ray,
                travel + depth,
                true,
                QueryFilter::only_fixed(),
            ) {
                let length = (hit.time_of_impact - depth).max(0.0);
                if best.is_none_or(|b| length < b.0) {
                    best = Some((length, ray.point_at(hit.time_of_impact), hit.normal));
                }
            }
        }
        best
    }

    pub fn step(
        &mut self,
        court: &Court,
        robots: &mut [Robot],
        actions: &[Action],
        goals: &[ArmGoal],
        now: f64,
        sim: &Value,
    ) {
        // Engineer index, rescued robot, grasp point and gripper tip (world frame).
        let mut jump_reactions = Vec::new();
        let mut rescue_forces: Vec<(usize, usize, Point<f64>, Point<f64>)> = Vec::new();
        // 2026 routes depend on the original low-speed rolling threshold and
        // the order in which braking, lateral slip and force slew are applied.
        let legacy_drive = self.season == 2026;
        if !legacy_drive && self.detailed_mechanisms {
            mechanisms::solve_roster(&mut self.rigs, robots, &self.designs, &self.hip_angle, now);
        }
        for i in 0..robots.len() {
            if !legacy_drive && !self.detailed_mechanisms {
                mechanisms::update_mass(&mut robots[i], &self.designs[i]);
            }
            if self.designs[i]["chassis_type"] == "hangar" {
                self.drive_drones(i, court, &mut robots[i], &actions[i], now, sim);
                continue;
            }
            // Save the ID only while acquiring a grip, before borrowing the engineer.
            let rescue_id = goals[i].target
                .filter(|_| !robots[i].rescue_contact)
                .map(|j| robots[j].id.clone());
            let r = &mut robots[i];
            let d = &self.designs[i];
            let h = self.handles[i];
            let powered = !r.main_offline() && now >= r.power_cutoff_until && r.battery_remaining_wh > 0.;
            // Power loss releases both hips at the current velocity.
            // The passive tyre forces and the deck contacts stop the chassis.
            let release = balance_model(self.season, r.design_slot()) && (!r.alive || !powered);
            if let Some(c) = self.deck_contacts[i] {
                let fall = (-self.bodies[h].linvel().z * PHYSICS_DT).max(0.);
                self.bodies[h].set_soft_ccd_prediction(if !release && fall > self.parameters.prediction_distance() { fall } else { 0. });
                self.colliders[c].set_enabled(!release && !self.righting[i] && !self.balance_rise[i]
                    && r.transform_progress == 0.);
            }
            if self.released_hips[i] && !release {
                self.bodies[h].set_additional_solver_iterations(0);
                // A 305 can settle astride the narrow central lip with its rollers
                // embedded. Unfolding there pins both legs against the riser.
                if !self.last_alive[i] && r.model_slot == Some(305) && r.grounded && r.upright > 0.8 {
                    // At a deck edge the released rollers can settle below the
                    // top plane. With both knees at the stop the hips then
                    // cannot swing upright. Reseat only on a clear, level deck.
                    if court.name == RMUL_MAP && court.terrain.iter().any(|t|
                        matches!(t.id.as_str(), "red_deck" | "blue_deck") && contains(r.x, r.y, t)) {
                        let floor = height_at(court, r.x, r.y);
                        let lift = floor - (r.z + 0.137);
                        let (sin, cos) = r.heading.sin_cos();
                        let half_track = n(d, "track_m") / 2.;
                        let supported = [-half_track, half_track].into_iter().all(|side| {
                            (height_at(court, r.x - side*sin, r.y + side*cos) - floor).abs() < 0.002
                        });
                        if (0.004..0.137).contains(&lift) && supported
                            && self.queries.intersection_with_shape(&self.bodies, &self.colliders,
                                &Isometry::translation(r.x, r.y, floor + 0.42),
                                &Cuboid::new(vector![0.31, 0.31, 0.4]),
                                field_contact::ordinary().exclude_rigid_body(h)).is_none() {
                            r.z = floor - 0.137 + 0.004;
                            r.quaternion = [0., 0., (r.heading/2.).sin(), (r.heading/2.).cos()];
                            r.vz = 0.;
                        }
                    }
                    if let Some(rim) = court.terrain.iter().find(|t|
                        matches!(t.id.as_str(), "central_red_rim" | "central_blue_rim")
                        && contains(r.x,r.y,t)) {
                        let edge = if rim.x < court.width / 2. { rim.x } else { rim.x + rim.w };
                        let outward = (edge - court.width / 2.).signum();
                        // Clear the outer caster (257.5 x 135.5 mm, radius 15 mm).
                        let x = edge + outward * 0.33;
                        let z = height_at(court,x,r.y);
                        let clear = [-0.3,0.3].into_iter().all(|dx| [-0.3,0.3].into_iter()
                            .all(|dy| (height_at(court,x+dx,r.y+dy)-z).abs()<0.02));
                        if clear && z < height_at(court,r.x,r.y)
                            && self.queries.intersection_with_shape(&self.bodies,&self.colliders,
                                &Isometry::translation(x,r.y,z+0.42), &Cuboid::new(vector![0.31,0.31,0.4]),
                                field_contact::ordinary().exclude_rigid_body(h)).is_none() {
                            r.x = x;
                            r.z = z - 0.137 + 0.004;
                            r.quaternion = [0.,0.,(r.heading/2.).sin(),(r.heading/2.).cos()];
                            (r.vx,r.vy,r.vz) = (0.,0.,0.);
                        }
                    }
                }

                // In-place revival starts on the rollers, with wheels behind
                // the hips. Let the suspension lift before enabling rigid stops.
                if r.model_slot == Some(2735) && r.transform_progress > 0. {
                    passive_balance::unfold_frame(r, d);
                    let hull = folding_infantry::released_origin(0.).build();
                    self.colliders[self.hulls[i]].set_shape(hull.shared_shape().clone());
                }
                if let Some(handle) = self.field_guards[i] {
                    let shape = field_contact::guard(r, d, r.transform_progress, &self.colliders[self.hulls[i]]).unwrap();
                    self.colliders[handle].set_shape(shape);
                    self.colliders[handle].set_enabled(true);
                }
                self.balance_rise[i] = r.upright > 0.8 && r.grounded;
                // A timed outage can end during a tumble. Preserve the actual
                // joint angle until the powered hip has swung back underneath.
                self.hip_angle[i] = if self.balance_rise[i] { 0. } else { r.hip_angle.unwrap_or_default() };
                self.leg_cmd[i] = n(d, "leg_nominal_m");
            }
            // On its side the lower armour can be below the floor after
            // a collision. Keep the plate on the upper side of the floor mesh.
            if r.design_slot() == 305 && r.tipped && (r.z-self.last[i][2]).abs()>1e-7 {
                let slope = court.floor_slope_deg.to_radians().tan();
                let mut lift = 0_f64;
                if let Some(handle) = self.field_guards[i] {
                    let pose = Isometry::from_parts(Translation::new(r.x,r.y,r.z),q(r));
                    for (local, plate) in self.colliders[handle].shape().as_compound().unwrap().shapes() {
                        let bounds = plate.compute_aabb(&(pose * local));
                        let floor = bounds.mins.y.min(court.height - bounds.maxs.y)*slope;
                        lift = lift.max(floor - bounds.mins.z);
                    }
                }
                if lift > 0.01 {
                    r.z += lift;
                    r.vz = r.vz.max(0.);
                }
            }
            // Rule-driven respawns and developer fixtures are explicit teleports.
            if (vector![
                r.x - self.last[i][0],
                r.y - self.last[i][1],
                r.z - self.last[i][2]
            ])
            .norm()
                > 1e-7
                || (!self.last_alive[i] && r.alive)
            {
                self.bodies[h].set_position(
                    Isometry::from_parts(Translation::new(r.x, r.y, r.z), q(r)),
                    true,
                );
                self.bodies[h].set_linvel(vector![r.vx, r.vy, r.vz], true);
                self.bodies[h].set_angvel(Vector::zeros(), true);
                if !legacy_drive {
                    self.drive_last[i] = Vector::zeros();
                    self.heavy_follow[i] = HeavyFollow::default();
                }
                self.strokes[i] = Stroke::Idle;
                self.hip_angle[i] = 0.0;
                self.control[i] = Default::default();
                self.roll_pid[i] = Default::default();
                self.backing_off[i] = 0.;
                self.upset_since[i] = -1.0;
                self.righting[i] = false;
                self.roll_sign[i] = 1.0;
                if dogleg::geometry(r.model_slot).is_some() { self.dog_steps[i]=None; self.climb_push_until[i]=-1.; self.climb_ready[i]=0.; }
            }
            let wrap = |a: f64| {
                (a + std::f64::consts::PI).rem_euclid(std::f64::consts::TAU) - std::f64::consts::PI
            };
            let was_released = self.released_hips[i];
            self.released_hips[i] = release;
            r.wheel_work_w = [0.; 4];
            r.wheel_current_a = [0.; 4];
            r.leg_current_a=[0.;4];
            r.gimbal_current_a = [0.; 2];
            let mut joint_w = 0.;
            self.last_alive[i] = r.alive;
            self.bodies[h].reset_forces(true);
            self.bodies[h].reset_torques(true);
            let pose = *self.bodies[h].position();
            let velocity = *self.bodies[h].linvel();
            let angular = *self.bodies[h].angvel();
            let a = &actions[i];
            self.rigs[i].released(&mut self.colliders,release||self.balance_rise[i]||self.righting[i]);
            if release {
                if !was_released {
                    self.control[i].disengage();
                    self.backing_off[i] = 0.;
                    self.upset_since[i] = -1.;
                    self.balance_rise[i] = false;
                    // Resolve all four small casters together on the released deck.
                    if r.design_slot()==2735 {self.bodies[h].set_additional_solver_iterations(8);}
                    let hull = passive_balance::release(r, d);
                    self.colliders[self.hulls[i]].set_shape(hull.build().shared_shape().clone());
                    // The 305 keeps its rigid armour against risers throughout
                    // release, or it can be trapped inside the wall on revival.
                    // ORIGIN already carries plate proxies on its folding hull.
                    if r.design_slot() == 2735 {
                        if let Some(handle) = self.field_guards[i] {
                            self.colliders[handle].set_enabled(false);
                        }
                    }
                    self.strokes[i] = Stroke::Idle;
                    self.climb_push_until[i] = -1.;
                    self.righting[i] = false;
                    self.drive_last[i] = Vector::zeros();
                }
                r.powered = false;
                r.self_righting = false;
                r.cooldown = (r.cooldown - PHYSICS_DT).max(0.);
                r.power_w = 0.;
                r.motor_power_w = 0.;
                r.charging_power_w = 0.;
                if balance_model(self.season, r.design_slot()) {
                    self.balance_meters[i].sample(r);
                }
                passive_balance::support(&mut self.bodies[h], court, r, d);
                if r.upright < 0.9 && r.transform_progress == 0. {
                    let centres = std::array::from_fn(|k| vector![0., if k == 0 { -0.5 } else { 0.5 } * n(d,"track_m"), 0.]);
                    self.rigs[i].sync(&mut self.colliders, r, d, centres, r.hip_angle.unwrap_or_default());
                }
                continue;
            }
            // A destroyed heavy can drive and aim briefly to clear an assembly.
            // It remains dead for fire control, scoring and all other interactions.
            let clearing = r.role == "heavy"
                && !r.red_card
                && r.assembly_clear_until.is_some_and(|until| now + 1e-8 < until);
            let powered = (r.alive || clearing) && powered;
            let axes=(r.aim,r.pitch,r.tdt_major_yaw,r.a234_trim_yaw,r.taurus_trim_yaw);
            if !r.main_offline() && (r.role != "heavy" || r.alive || powered) {
                let world_yaw = a.aim.unwrap_or(r.aim);
                let previous_aim = r.aim;
                let desired = vector![
                    world_yaw.cos() * a.pitch.cos(),
                    world_yaw.sin() * a.pitch.cos(),
                    a.pitch.sin()
                ];
                let local = pose.rotation.inverse() * desired;
                let indexing = omni_indexing(r, a);
                let local_yaw = if indexing { OMNI_TUNNEL_YAW } else { local.y.atan2(local.x) };
                // The mount's own elevation stops: the 2027 heavy lifts its launcher to a steep lob angle,
                // so the clamp has to come from the design instead of a fixed 45°.
                let (pitch_lo, pitch_hi) = {
                    let stops = &d["pitch_limits_rad"];
                    (
                        stops[0].as_f64().unwrap_or(-0.261799),
                        stops[1].as_f64().unwrap_or(0.785398),
                    )
                };
                let local_pitch = local
                    .z
                    .atan2(local.x.hypot(local.y))
                    .clamp(pitch_lo, pitch_hi);
                let yaw_rate = n(d,"turret_yaw_rate_rad_s");
                let pitch_rate = n(d,"turret_pitch_rate_rad_s");
                let pitch_goal = if indexing { 0. } else { local_pitch };
                let model = r.design_slot();
                if self.season == 2027 && powered && model != 2711 {
                    use joint_motor::*;
                    // Multi-stage sights retain their own trim allocation below.
                    let yaw_motor = match model {
                        305 => J4310P,
                        2734 => MG4010E_I10,
                        2738 => GM6020,
                        2737 => J4310,
                        2712 | 2735 | 2771 | 2773 | 2774 | 2775 | 2776 => J4310,
                        _ => J4340P,
                    };
                    let pitch_motor = match model {
                        305 => J4310P,
                        2734 => MG4010E_I10,
                        _ => J4310,
                    };
                    let (vy,iy,wy) = yaw_motor.loaded(self.rigs[i].inertia[0]).step(wrap(local_yaw-r.aim+r.heading),yaw_rate,r.gimbal_velocity[0]);
                    let (vp,ip,wp) = pitch_motor.loaded(self.rigs[i].inertia[1]).step(pitch_goal-r.pitch,pitch_rate,r.gimbal_velocity[1]);
                    r.gimbal_velocity=[vy,vp];
                    r.gimbal_current_a=[iy,ip];
                    joint_w=wy+wp;
                    r.aim=r.heading+(r.aim-r.heading+vy*PHYSICS_DT).rem_euclid(std::f64::consts::TAU);
                    r.pitch=(r.pitch+vp*PHYSICS_DT).clamp(pitch_lo,pitch_hi);
                } else {
                    r.gimbal_velocity=[0.;2];
                    r.aim=r.heading+turn(r.aim-r.heading,local_yaw,yaw_rate*PHYSICS_DT);
                    r.pitch=approach(r.pitch,pitch_goal,pitch_rate*PHYSICS_DT);
                }
                // During search the policy drives the coarse sweep and a separate
                // small excursion. Keep total sight rate-limited and use the
                // same physical trim for the camera, muzzle and replay.
                let scan = a.rpc["scan_trim_yaw"].as_f64().filter(|_| !a.fire
                    && r.transform_progress <= 1e-8 && a.transform != Some(true));
                if r.design_slot() == 2775 {
                    let nominal = (r.aim - r.heading).sin() * 10_f64.to_radians();
                    if scan.is_some() || r.taurus_trim_yaw.is_some() {
                        let old = r.taurus_trim_yaw.unwrap_or((previous_aim - r.heading).sin() * 10_f64.to_radians());
                        let trim = approach(old, scan.unwrap_or(nominal).clamp(-10_f64.to_radians(), 10_f64.to_radians()), 1.5 * PHYSICS_DT);
                        r.taurus_trim_yaw = (scan.is_some() || (trim - nominal).abs() > 1e-8).then_some(trim);
                    }
                } else if matches!(r.design_slot(), 2773 | 2774) {
                    // Allocate the actual rate-limited change, including lock-on corrections.
                    // Chassis spin alone must not wind up the trim stage.
                    let a234 = r.design_slot() == 2773;
                    let main = if a234 {
                        previous_aim - r.a234_trim_yaw.unwrap_or(0.)
                    } else {
                        r.tdt_major_yaw.unwrap_or(previous_aim)
                    };
                    let trim = if let Some(offset) = scan {
                        let limit = if a234 { 10_f64.to_radians() } else { 0.16 };
                        approach((previous_aim-main).sin().atan2((previous_aim-main).cos()), offset.clamp(-limit, limit), 1.5 * PHYSICS_DT)
                    } else {
                        sentry_trim(r.aim - main, a234)
                    };
                    if a234 {
                        r.a234_trim_yaw = Some(trim);
                    } else {
                        r.tdt_major_yaw = Some((r.aim - trim).rem_euclid(std::f64::consts::TAU));
                    }
                }
            }
            self.rigs[i].blocked=axes!=(r.aim,r.pitch,r.tdt_major_yaw,r.a234_trim_yaw,r.taurus_trim_yaw)
                && !self.rigs[i].clear(self,i,r,r.transform_progress);
            if self.rigs[i].blocked {
                (r.aim,r.pitch,r.tdt_major_yaw,r.a234_trim_yaw,r.taurus_trim_yaw)=axes;
                r.gimbal_velocity=[0.;2];
            }
            r.cooldown = (r.cooldown - PHYSICS_DT).max(0.0);
            let old_arms = [r.arm_joints,r.arm2_joints];
            if r.arm_count > 0 && d["arm"].is_object() {
                let arm = &d["arm"];
                let goal = &goals[i];
                if self.rescuing[i] != goal.target {
                    self.rescuing[i] = None;
                }
                let mut target = arm_stowed(arm);
                let mut contact = false;
                let mut grasp_world = None;
                match goal.mode.as_str() {
                    "pick" | "assembly" | "manual" if r.alive => {
                        if let Some(q) = goal.joints {
                            target = std::array::from_fn(|k| {
                                let (lo, hi) = arm_limit(arm, k);
                                q[k].clamp(lo, hi)
                            });
                        } else if let (Some(p), Some(dir)) = (goal.point, goal.dir) {
                            let (p, dir) =
                                (point![p[0], p[1], p[2]], vector![dir[0], dir[1], dir[2]]);
                            target = if goal.local {
                                arm_ik(arm, p, dir, goal.roll, goal.grip)
                            } else {
                                arm_ik(
                                    arm,
                                    pose.inverse_transform_point(&p),
                                    pose.rotation.inverse() * dir,
                                    goal.roll,
                                    goal.grip,
                                )
                            };
                        }
                        self.grasps[i] = None;
                    }
                    "rescue" if r.alive => {
                        let j = goal.target.unwrap();
                        let tpose = *self.bodies[self.handles[j]].position();
                        let upright = (tpose.rotation * Vector::z()).z;
                        // A grip holds its point; otherwise re-plan, e.g. after the robot rolled away.
                        let kept = self.grasps[i].filter(|(k, _)| *k == j && r.rescue_contact);
                        let grasp = if upright >= n(arm, "rescue_upright_cos") && kept.is_none() {
                            None
                        } else {
                            kept.map(|(_, g)| g)
                                .or_else(|| self.choose_grasp(i, j, &pose))
                        };
                        self.grasps[i] = grasp.map(|g| (j, g));
                        if let Some(g) = grasp {
                            let world = tpose * g;
                            let local = pose.inverse_transform_point(&world);
                            // Approach horizontally from the mast, tilted toward the grasp height.
                            let base = p3(&arm["base_m"]);
                            let reach = vector![local.x - base.x, local.y - base.y, 0.0];
                            let height = local.z - n(arm, "shoulder_rest_z_m") - 0.25;
                            let dir = vector![reach.x, reach.y, height.min(0.0) * 0.8];
                            let tip_now = pose * arm_points(arm, &r.arm_joints)[3];
                            let error = (tip_now - world).norm();
                            // Closing needs the jaws on the edge; a closed grip then rides out
                            // tracking lag until the edge leaves the workspace.
                            contact = r.rescue_contact && error < 5.0 * n(arm, "grasp_tolerance_m")
                                || error < n(arm, "grasp_tolerance_m");
                            target = arm_ik(arm, local, dir, 0.0, if contact { 0.0 } else { 1.0 });
                            grasp_world = Some((j, world, tip_now));
                        }
                    }
                    _ => self.grasps[i] = None,
                }
                if contact && !r.rescue_contact {
                    self.rescuing[i] = goal.target;
                    self.arm_events.push(json!({"type":"rescue_grip","robot":r.id,"target":rescue_id}));
                }
                r.rescue_contact = contact;
                target=limit_arm_workspace(arm,target);
                let rate_scale = arm_rate_scale(&goal.mode);
                let mut rates = arm_vec(arm, "rates");
                if !legacy_drive && r.design_slot()==2711 {
                    rates[0]=joint_motor::J4340P.limit(rates[0]);
                    rates[4]=joint_motor::J4310.limit(rates[4]);
                    rates[5]=rates[5].min(joint_motor::rpm_rate(500.)/2.);
                }
                let from=ArmState::from_robot(r,0,goal.mode!="rescue");
                if r.arm_count==2 {arm_contact::park(arm,from,&mut target,r,0);}
                let path = &mut self.arm_paths[i][0];
                let target = path.waypoint(arm, from, &r.arm_mode, &goal.mode, target);
                let next = path.step(from.joints, target, &rates, rate_scale, &goal.mode);
                let next = path.bounded(arm, next);
                r.arm_joints = self.arm_motion(i, arm, from, next);
                self.arm_paths[i][0].observe(from.joints, r.arm_joints);
                if let (true, Some((j, world, tip))) =
                    (contact && r.arm_joints[6] < 0.35, grasp_world)
                {
                    rescue_forces.push((i, j, world, tip));
                }
                let points = arm_points(arm, &r.arm_joints);
                let tip = pose * points[3];
                r.arm_tip = [tip.x, tip.y, tip.z];
                r.arm_mode = if r.alive {
                    goal.mode.clone()
                } else {
                    "stow".into()
                };
                if r.arm_mode.is_empty() {
                    r.arm_mode = "stow".into();
                }
                let (lo, hi) = arm_limit(arm, 2);
                r.arm_extension = ((r.arm_joints[2] - lo) / (hi - lo)).clamp(0.0, 1.0);
                // About 2.4 kg of boom and wrist hang off the mast; carried units sit aft.
                let held_unit = r.unit_pickup.as_ref().is_some_and(|s| s.held);
                if !legacy_drive && powered && r.arm_count==1 {
                    joint_w += joint_motor::lift_work(arm,old_arms[0],r.arm_joints,2.4,
                        if held_unit {0.45} else {0.},pose.rotation);
                }
                // A fitted modular 42 mm launcher adds its own mass to the heavy robot.
                let base_mass=if legacy_drive{n(d,"mass_kg")}else{r.chassis_mass_kg+r.gimbal_mass_kg};
                // A unit the jaws borrowed out of a bay is at the tip, not in the bay, so it is
                // counted once and placed once.
                let bays = r.bays_stowed() as f64;
                let payload = 0.45 * (bays + if held_unit {1.0} else {0.0});
                let mass = if legacy_drive{base_mass+payload}else{vehicle_kg(base_mass+payload)};
                let mut com = p3(&d["com_m"]);
                let lever = (points[1].coords + points[2].coords) * 0.5;
                com.x = (0.45 * bays * -0.17 + if held_unit {0.45 * points[3].x} else {0.0} + 2.4 * lever.x) / mass;
                com.y = (if held_unit {0.45 * points[3].y} else {0.0} + 2.4 * lever.y) / mass;
                self.bodies[h].set_additional_mass_properties(
                    MassProperties::new(point![com.x, com.y, com.z], mass, p3(&d["inertia_kgm2"])),
                    true,
                );
                r.mass_kg = mass;
            }
            if r.arm_count==2 && d["arm2"].is_object() {
                let arm=&d["arm2"];let goal=goals[i].secondary.as_deref();
                let mut target=arm_stowed(arm);
                if r.alive {if let Some(goal)=goal {
                    if let Some(values)=goal.joints {target=std::array::from_fn(|k| {let(lo,hi)=arm_limit(arm,k);values[k].clamp(lo,hi)});}
                    else if let (Some(p),Some(dir))=(goal.point,goal.dir) {
                        let p=point![p[0],p[1],p[2]];let dir=vector![dir[0],dir[1],dir[2]];
                        target=arm_ik(arm,if goal.local {p} else {pose.inverse_transform_point(&p)},if goal.local {dir} else {pose.rotation.inverse()*dir},goal.roll,goal.grip);
                    }
                }}
                target=limit_arm_workspace(arm,target);
                let rate_scale=goal.map_or(1.0,|goal|arm_rate_scale(&goal.mode));
                let rates=arm_vec(arm,"rates");
                let from=ArmState::from_robot(r,1,true);
                arm_contact::park(arm,from,&mut target,r,1);
                let path = &mut self.arm_paths[i][1];
                let mode = goal.map_or("stow", |g| g.mode.as_str());
                let target = path.waypoint(arm, from, &r.arm2_mode, mode, target);
                let next = path.step(from.joints, target, &rates, rate_scale, mode);
                let next = path.bounded(arm, next);
                r.arm2_joints = self.arm_motion(i, arm, from, next);
                self.arm_paths[i][1].observe(from.joints, r.arm2_joints);
                let second=arm_points(arm,&r.arm2_joints);let first=arm_points(&d["arm"],&r.arm_joints);
                let tip=pose*second[3];r.arm2_tip=[tip.x,tip.y,tip.z];r.arm2_mode=if r.alive {goal.map(|g|g.mode.clone()).unwrap_or_else(||"stow".into())} else {"stow".into()};
                let held=r.unit_pickup.as_ref().filter(|s|s.held);

                let bays=r.bays_stowed() as f64;
                let occupied = |i:usize| r.dual_cargo.as_ref().is_some_and(|c| c.hands[i].is_some())
                    || held.is_some_and(|s| s.arm as usize == i);
                let left = if occupied(0) {0.45} else {0.0};
                let right = if occupied(1) {0.45} else {0.0};
                if !legacy_drive && powered {
                    joint_w += joint_motor::lift_work(&d["arm"],old_arms[0],r.arm_joints,1.8,left,pose.rotation)
                        + joint_motor::lift_work(arm,old_arms[1],r.arm2_joints,1.8,right,pose.rotation);
                }
                let mass=vehicle_kg(r.chassis_mass_kg+r.gimbal_mass_kg+0.45*bays+left+right);
                let moment=first[3].coords*left+second[3].coords*right;
                let lever=(first[1].coords+first[2].coords+second[1].coords+second[2].coords)*0.5*1.8;
                let mut com=p3(&d["com_m"]);com.x=(0.45*bays*-0.17+moment.x+lever.x)/mass;
                com.y=(moment.y+lever.y)/mass;
                self.bodies[h].set_additional_mass_properties(MassProperties::new(point![com.x,com.y,com.z],mass,p3(&d["inertia_kgm2"])),true);r.mass_kg=mass;
            }
            if r.arm_count>0 && d["arm"].is_object() {
                let key=(ArmState::from_robot(r,0,goals[i].mode!="rescue"),
                    (r.arm_count==2).then(||ArmState::from_robot(r,1,true)));
                if self.arm_shapes.is_empty() || self.arm_shapes[i]!=Some(key) {
                    let hull=Self::hull_with_arms(d,false,Some(key.0),key.1,None).build();
                    self.colliders[self.hulls[i]].set_shape(hull.shared_shape().clone());
                    if !self.arm_shapes.is_empty() {self.arm_shapes[i]=Some(key);}
                }
            }
            if r.role == "aerial" {
                let a = &actions[i];
                let pad = court.pads[&r.team];
                let lane = &court.flight_lanes[&r.team];
                let on_pad = dist(r.x, r.y, pad[0], pad[1]) < 0.7;
                let request = a.altitude.unwrap_or(if r.support_active {
                    1.85
                } else {
                    height_at(court, pad[0], pad[1])
                });
                let minimum = 1.5 + field_height(court, r.x, r.y, true);
                let target_z = if on_pad && request < 1.15 {
                    height_at(court, pad[0], pad[1])
                } else {
                    request.clamp(minimum.min(2.08), 2.08)
                };
                let mut desired = vector![
                    a.mv[0] * n(d, "speed_reference_mps"),
                    a.mv[1] * n(d, "speed_reference_mps"),
                    0.0
                ];
                if !r.support_active {
                    desired.x = (pad[0] - r.x).clamp(-1.2, 1.2);
                    desired.y = (pad[1] - r.y).clamp(-1.2, 1.2);
                }
                if r.x <= n(lane, "min_x") + 0.1 && desired.x < 0.0
                    || r.x >= n(lane, "max_x") - 0.1 && desired.x > 0.0
                {
                    desired.x = 0.0;
                }
                let mut force = vector![
                    (desired.x - velocity.x) * r.mass_kg * 2.0,
                    (desired.y - velocity.y) * r.mass_kg * 2.0,
                    r.mass_kg * (9.81 + 5.0 * (target_z - r.z) - 4.0 * velocity.z)
                ];
                let tilt = (if field_height(court, r.x, r.y, true) > 0.3 {
                    0.12
                } else {
                    n(d, "flight_tilt_limit_rad")
                })
                .tan();
                let horizontal = force.x.hypot(force.y);
                let maximum = force.z.max(0.0) * tilt;
                if horizontal > maximum {
                    force.x *= maximum / horizontal;
                    force.y *= maximum / horizontal;
                }
                let yaw = a.heading.unwrap_or(r.heading);
                force.z = force.z.max(0.1);
                let up = force.normalize();
                let forward_hint = vector![yaw.cos(), yaw.sin(), 0.0];
                let right = up.cross(&forward_hint).normalize();
                let forward = right.cross(&up).normalize();
                let desired_q = UnitQuaternion::from_rotation_matrix(
                    &nalgebra::Rotation3::from_matrix_unchecked(nalgebra::Matrix3::from_columns(
                        &[forward, right, up],
                    )),
                );
                let error = (desired_q * pose.rotation.inverse()).scaled_axis();
                let inertia = p3(&d["inertia_kgm2"]);
                let torque = (error * 18.0 - angular * 7.0).component_mul(&inertia);
                let thrust =
                    if !r.support_active && on_pad && r.z - height_at(court, r.x, r.y) < 0.08 {
                        0.0
                    } else {
                        force.norm().min(n(d, "thrust_max_n")).max(0.0)
                    };
                let lift = pose.rotation * vector![0.0, 0.0, thrust];
                self.bodies[h].add_force(lift, true);
                self.bodies[h].add_torque(torque, true);
                r.motor_power_w = (thrust.powf(1.5)
                    / (2.0 * 1.225 * d["rotor_count"].as_f64().unwrap_or(4.0) * std::f64::consts::PI * n(d, "rotor_radius_m").powi(2))
                        .sqrt()
                    / 0.72
                    + 18.0)
                    .min(n(d, "flight_power_max_w"));
                r.power_w = r.motor_power_w;
                r.battery_remaining_wh =
                    (r.battery_remaining_wh - r.motor_power_w * PHYSICS_DT / 3600.0).max(0.0);
                r.grounded = on_pad && r.z - height_at(court, r.x, r.y) < 0.08;
                let rail = self.carriers[i].unwrap();
                self.bodies[rail].set_next_kinematic_translation(vector![
                    r.x.clamp(n(lane, "min_x"), n(lane, "max_x")),
                    n(lane, "center_y"),
                    3.9
                ]);
                continue;
            }
            let a = &actions[i];
            let legged = d["chassis_type"] == "wheel_legged";
            r.powered = powered;
            let disabled = !powered || r.deployed;
            let tracked = dogleg::geometry(r.model_slot).filter(|_|r.step_climb_m>0.);
            let wheel_r = tracked.map_or_else(||n(d, "wheel_radius_m"),|g|g.radius);
            let (leg_min, leg_max) = (n(d, "leg_min_m"), n(d, "leg_max_m"));
            let mut push = None;
            // Serial legs have full-turn hip joints. A robot that comes to rest on its side,
            // nose or roof swings its legs round to the floor and turns itself back upright.
            let serial = legged && d["leg_type"] == "serial";
            let balance = serial && balance_model(self.season, r.design_slot());
            let rising = self.balance_rise[i];
            let balance_stance = r.design_slot() != 2735
                || (r.transform_progress == 0. && !a.transform.unwrap_or(a.crouch));
            let wrap_pi = |a: f64| (a + std::f64::consts::PI).rem_euclid(std::f64::consts::TAU) - std::f64::consts::PI;
            let down = pose.rotation.inverse() * vector![0.0, 0.0, -1.0];
            // A slow apex is not a foothold. Check the hull and armour too:
            // on the roof neither suspension ray can reach the floor.
            let braced_for_roll = serial && (self.righting[i] || -down.z < 0.8)
                && [Some(self.hulls[i]), self.field_guards[i]].into_iter().flatten()
                    .chain(self.rigs[i].supports()).any(|handle| {
                    self.narrow.contact_pairs_with(handle).any(|pair| {
                        let (other, sign) = if pair.collider1 == handle { (pair.collider2, -1.) }
                            else { (pair.collider1, 1.) };
                        pair.has_any_active_contact && self.colliders[other].parent().is_none()
                            && pair.total_impulse().z * sign > 0.
                    })
                });
            // Hip angle that points the legs at the floor, once the floor lies in their plane.
            let mut floor_angle = None;
            if serial {
                if !powered {
                    self.righting[i] = false;
                    self.upset_since[i] = -1.0;
                } else if self.righting[i] {
                    if now - self.righting_since[i] > 4.0 {
                        // Wedged (against a wall or a step, say): settle and try the other way.
                        self.righting[i] = false;
                        self.upset_since[i] = now;
                        self.roll_sign[i] = -self.roll_sign[i];
                    }
                } else if -down.z < 0.8 && (braced_for_roll || r.grounded)
                    && velocity.norm() < 0.5 && angular.norm() < 3.0 {
                    if self.upset_since[i] < 0.0 {
                        self.upset_since[i] = now;
                    }
                    if now - self.upset_since[i] >= n(d, "self_right_delay_s") {
                        self.righting[i] = true;
                        self.righting_since[i] = now;
                        self.right_goal[i] = None;
                        self.arm_events.push(json!({"type":"self_righting","robot":r.id}));
                    }
                } else {
                    self.upset_since[i] = -1.0;
                }
                let alpha = self.hip_angle[i];
                if down.x.hypot(down.z) > 0.35 {
                    floor_angle = Some(alpha + wrap_pi((-down.x).atan2(-down.z) - alpha));
                }
                let rest = (alpha / std::f64::consts::TAU).round() * std::f64::consts::TAU;
                let goal = if self.righting[i] {
                    if -down.z > 0. && floor_angle.is_some_and(|angle| (angle-rest).abs() < std::f64::consts::FRAC_PI_2) {
                        self.right_goal[i] = Some(rest);
                    }
                    if let (None, Some(target)) = (self.right_goal[i], floor_angle) {
                        // From the roof the body keeps turning the way the legs swung, so the
                        // hips finish a full revolution; otherwise it turns back the short way.
                        self.right_goal[i] = Some(if (target - rest).abs() > 2.4 {
                            rest + std::f64::consts::TAU * (target - rest).signum()
                        } else {
                            rest
                        });
                    }
                    floor_angle.unwrap_or(alpha)
                } else {
                    rest + if balance && powered && !rising && a.climb == 0. && a.jump == 0.
                        && self.strokes[i] == Stroke::Idle && -down.z > 0.9 {
                        self.control[i].hip
                    } else { 0. }
                };
                if powered {
                    let rate=n(d,"hip_speed_rad_s");
                    self.hip_angle[i] = approach(alpha, goal, if legacy_drive {rate} else {joint_motor::J8009.limit(rate)} * PHYSICS_DT);
                }
            }
            let righting = serial && self.righting[i];
            // Legs stay tucked until the body has rolled the floor close to their plane, so a leg
            // braced sideways cannot prop the body on its side.
            let planted_angle = down.y.abs() < if balance { 0.8 } else { 0.45 }
                && floor_angle.is_some_and(|f| (f - self.hip_angle[i]).abs() < 0.35);
            let can_actuate = balance && !disabled && !righting && !rising && -down.z > 0.8;
            if !can_actuate { self.strokes[i] = Stroke::Idle; }
            let prepare_step = can_actuate && balance_stance && a.climb > 0. && a.jump == 0. && a.yaw_rate.is_none();
            let approach_speed = velocity.x * r.heading.cos() + velocity.y * r.heading.sin();
            let forward_input = a.mv[0] * r.heading.cos() + a.mv[1] * r.heading.sin();
            let ledge = if prepare_step && forward_input > 0. && r.grounded && -down.z > 0.95 {
                self.balance_ledge(court, &self.bodies[h], d)
            } else { None };
            if legged {
                let loaded = r.wheel_loads_n[..2].iter().all(|load| *load > 0.);
                let tyre_share = r.wheel_loads_n[..2].iter().sum::<f64>() / (r.mass_kg * 9.81);
                let caught = down.x.abs() > n(d, "pitch_hold_rad").sin() && tyre_share < 0.8;
                // A missed ledge can carry the belly and unload the tyres.
                // Keep extending through the transfer back to the wheels,
                // until the driver lets go or the chassis starts rolling away.
                // A frontal impact can unload the tyres without a belly
                // landing. Only lift away from a supported end, never drive
                // up the wall while the stick is still held into it.
                let supported_end = caught && [Some(self.hulls[i]), self.deck_contacts[i]]
                    .into_iter().flatten().any(|handle| {
                        self.narrow.contact_pairs_with(handle).any(|pair| {
                            let (other, sign) = if pair.collider1 == handle { (pair.collider2, -1.) }
                                else { (pair.collider1, 1.) };
                            pair.has_any_active_contact && self.colliders[other].parent().is_none()
                                && pair.manifolds.iter().any(|m| m.data.normal.z * sign > 0.5
                                    && m.data.solver_contacts.iter().any(|c|
                                        (pose.inverse() * c.point).x * forward_input < 0.))
                        })
                    });
                let backing = can_actuate && balance_stance && a.climb == 0.
                    && a.leg_height.is_none() && self.strokes[i] == Stroke::Idle
                    && forward_input.abs() > 0.01 && approach_speed.abs() < 0.6
                    && (self.backing_off[i] * forward_input > 0. ||
                        (supported_end && r.grounded && forward_input * down.x > 0. && approach_speed.abs() < 0.35));
                self.backing_off[i] = if backing { forward_input } else { 0. };
                if can_actuate && balance_stance && self.strokes[i] == Stroke::Idle {
                    // Only the per-wheel casts below can transmit motor force.
                    if a.jump > 0. && now >= self.jump_ready[i] {
                        self.strokes[i] = Stroke::begin(d, a.jump);
                        self.jump_ready[i] = now + n(d, "jump_cooldown_s");
                        self.arm_events.push(json!({"type":"jump","robot":r.id,"strength":a.jump}));
                    } else if let Some(edge) = ledge.as_ref().filter(|_| loaded) {
                        if approach_speed > 0. && edge.gap <= edge.launch_gap(d, approach_speed) {
                            // With the 305 centre rollers the belly must clear
                            // the lip before both hubs cross it.
                            let pulse = if edge.stairs && r.design_slot()==305 {0.6} else {0.5};
                            let strength = pulse * (edge.rise / n(d,"step_climb_m")).min(1.);
                            self.strokes[i] = Stroke::step(d, strength);
                            self.arm_events.push(json!({"type":"step_climb","robot":r.id,"rise":edge.rise}));
                        }
                    }
                }
                let nominal = n(d, "leg_nominal_m");
                let wanted = if !powered {
                    // With no knee current the passive spring opens towards
                    // full travel, including while the wheels back-drive.
                    if balance { leg_max } else { leg_min }
                } else if rising {
                    nominal
                } else if righting {
                    if !planted_angle { leg_min }
                    else if -down.z < 0.82 {
                        // Reach past the knee or the inverted turret, then
                        // transfer support without launching off the deck.
                        let hip = pose * point![balance_axle_x(d),0.,n(d,"hip_height_m")];
                        let floor = height_at(court, hip.x, hip.y);
                        let sag = r.mass_kg * 9.81 / (2. * n(d,"leg_stiffness_npm"));
                        (hip.z - floor - wheel_r + sag).clamp(nominal, leg_max)
                    }
                    else { nominal }
                } else if r.design_slot()==2735 && r.transform_progress > 0. {
                    // At full fold the caster and tread planes coincide with
                    // the sampled CAD datum. Include the loaded spring sag.
                    let sag = r.mass_kg * 9.81 / (2. * n(d,"leg_stiffness_npm"));
                    let folded = n(d,"hip_height_m")-wheel_r+sag-self.parameters.prediction_distance();
                    nominal + (folded-nominal)*r.transform_progress
                } else if backing {
                    // Lift progressively instead of delivering a jump pulse.
                    (self.leg_cmd[i] + 0.5 * n(d, "leg_speed_mps") * PHYSICS_DT).min(leg_max)
                } else if prepare_step {
                    // Keep stroke in reserve to push off the lower tread.
                    let rest = (leg_max + nominal) * 0.5 + r.mass_kg * 9.81 / (4. * n(d,"leg_stiffness_npm"));
                    // On narrow treads ORIGIN's lower front edge reaches the next
                    // riser before the axle. Leave room for pitching under braking.
                    if r.design_slot() == 2735 && ledge.as_ref().is_some_and(|e| e.stairs) {
                        let reach = folding_infantry::plates(2735, 0.)[0][0] - balance_axle_x(d);
                        (rest + reach * n(d, "pitch_hold_rad").sin()).min(leg_max)
                    } else if r.design_slot() == 305 && ledge.as_ref().is_some_and(|e| e.stairs) {
                        // Clear the leading rollers while keeping 15 mm of
                        // commanded stroke in reserve for the next push.
                        (leg_max - 0.015).max(rest)
                    } else { rest }
                } else {
                    a.leg_height.filter(|_|balance_stance).unwrap_or(nominal).clamp(leg_min,leg_max)
                };
                if rising {
                    // The extended knee points aft. It is not the vertical
                    // compression reading used by the landing controller.
                    self.leg_cmd[i] = wanted;
                } else {
                    self.strokes[i].advance(&mut self.leg_cmd[i], d, r, velocity.z, wanted);
                    push = self.strokes[i].demand(d, r.mass_kg);
                }
            }
            let cycling = self.strokes[i] != Stroke::Idle;
            if let Some(geometry)=tracked {
                if disabled || now>=self.climb_push_until[i] { self.dog_steps[i]=None; }
                let pushing=r.model_slot==Some(2712) && a.mv[0]*r.heading.cos()+a.mv[1]*r.heading.sin()>0.1;
                if !disabled && (a.climb>0. || pushing) && r.grounded && now>=self.climb_ready[i] && self.dog_steps[i].is_none() {
                    if let Some(step)=dogleg::Step::probe(court,&self.bodies[h],geometry,self.parameters.prediction_distance()) {
                        self.climb_push_until[i]=now+CLIMB_CARRY_S;
                        self.climb_ready[i]=self.climb_push_until[i]+CLIMB_COOLDOWN_S;
                        self.dog_steps[i]=Some(step);
                        self.arm_events.push(json!({"type":"step_climb","robot":r.id,"rise":step.rise}));
                    }
                }
                if let Some(step)=self.dog_steps[i].as_mut() {
                    if step.advance(&mut self.bodies[h],r.mass_kg) {
                        self.dog_steps[i]=None;
                        self.climb_push_until[i]=now;
                        self.climb_ready[i]=now+CLIMB_COOLDOWN_S;
                    }
                }
            }
            // On the 300 mm treads the rear axle is still below the lip
            // when the nose meets the next riser. The front mechanism holds
            // the chassis level until the rear tyres can take load or the
            // driver backs off the lip. Don't start another lift on release.
            let upper_axle=tracked.filter(|_|!disabled && self.dog_steps[i].is_none())
                .and_then(|g|dogleg::upper_axle(court,&self.bodies[h],g))
                .filter(|&front_high|if front_high {forward_input < -0.1}else{forward_input>=0.});
            let braced=upper_axle.is_some() || (!disabled && self.dog_steps[i].is_none() && self.climb_push_until[i]>=0.
                && tracked.is_some_and(|g|dogleg::braced(court,&self.bodies[h],g)));
            if braced {dogleg::level(&mut self.bodies[h],r.mass_kg);}
            let dog_step=self.dog_steps[i];
            if r.model_slot==Some(2712) && tracked.is_some(){
                r.rear_slide_m=Some(dog_step.map_or(0.,|step|step.extension.min(dogleg::RISER)));
            }
            let stance=folding_infantry::sampled(r.design_slot())
                .then(||folding_infantry::pose(folding_infantry::geometry_slot(r),r.transform_progress));
            // Once on the rollers, derive the front load share from the two
            // lever arms about the standing drive axle. Use independent contacts
            // and velocities so the front pair can climb the tunnel ramp first.
            let front_share=if let Some(s)=stance.filter(|_|r.design_slot()==2735 && r.transform_progress>=0.25){
                ((-0.014-s[4])/(s[5]-s[4])).clamp(0.,1.)
            }else{0.};
            let wheels: &[(f64, f64)] = if legged && front_share==0. {
                &[(0.0, -1.0), (0.0, 1.0)]
            } else {
                &[(-1.0, -1.0), (-1.0, 1.0), (1.0, -1.0), (1.0, 1.0)]
            };
            let hip = if legged {
                n(d, "hip_height_m")
            } else {
                wheel_r + n(d, "suspension_rest_m")
            };
            let active_dogleg = r.model_slot==Some(2771) && tracked.is_some()
                && !disabled && dog_step.is_none() && !braced;
            let free = if active_dogleg {
                n(d,"suspension_rest_m")+r.mass_kg*9.81/(4.*n(d,"suspension_stiffness_npm"))
            } else { n(d, "suspension_free_length_m").max(n(d, "suspension_rest_m")) };
            let reach = if legged {
                self.leg_cmd[i] + wheel_r
            } else {
                // A fully extended spring cannot transmit damper force across
                // an air gap even if the travel stop is farther away.
                let travel = n(d, "suspension_rest_m") + n(d, "suspension_travel_m");
                wheel_r + if legacy_drive { travel } else { travel.min(free) }
            };
            let mut dog_anchors=[Point::origin();4];
            let mut normal_total = 0.0;
            // At most one patch per wheel fits in this fixed stack buffer.
            let mut patches = [(Point::origin(), Vector::zeros(), 0.0); 4];
            let mut patch_bodies = [None; 4];
            let mut patch_count = 0;
            let mut channels = [0usize; 4];
            let mut wheel_centres = [Vector::zeros(); 4];
            let mut leg_power = 0.0;
            let mut leg_speed = [0.; 2];
            let jumping_body = matches!(self.strokes[i], Stroke::Push { step: false, .. }).then_some(h);
            for (wheel, (x, y)) in wheels.iter().enumerate() {
                let roller=front_share>0. && wheel>=2;
                let local = point![
                    if let Some(s)=stance {if wheel<2 {s[4]} else {s[5]}} else if let Some(g)=tracked {if wheel<2 {-g.rear} else {g.front}} else {x * n(d, "wheelbase_m") / 2.0},
                    if roller {y*0.103} else if let Some(s)=stance.filter(|_|r.design_slot()!=2735) {y*s[6]} else if let Some(g)=tracked {y*if wheel<2 {g.half_rear} else {g.half_front}} else {y * n(d, "track_m") / 2.0},
                    hip
                ];
                let anchor = pose * local;
                wheel_centres[wheel] = vector![local.x, local.y, 0.];
                if active_dogleg { dog_anchors[wheel]=anchor; }
                // The tyre turns with its axle: steered on a swerve module, 45 degrees on omni.
                let yaw = if d["chassis_type"] == "swerve" {
                    r.steering_angles[wheel]
                } else if d["chassis_type"] == "omni" {
                    -x * y * std::f64::consts::FRAC_PI_4
                } else {
                    0.0
                };
                let axle = if serial {
                    pose.rotation * UnitQuaternion::from_axis_angle(&Vector::y_axis(), self.hip_angle[i])
                } else {
                    pose.rotation * UnitQuaternion::from_axis_angle(&Vector::z_axis(), yaw)
                };
                // While righting, a serial leg pushes only on floor-like surfaces: a hip below the
                // floor or inside a wall would otherwise find the underside or no normal at all.
                let extension=if wheel<2 { dog_step.map_or(0.,|s|s.extension) } else {0.};
                let radius=if roller {0.017} else {wheel_r};
                let travel = reach - radius + extension;
                let hit = if balance && !righting {
                    let half = if roller { folding_infantry::ROLLER_HALF_TREAD }
                        else { balance_tread_half_width(d) };
                    self.tread_hit(anchor, axle, radius, half, travel, jumping_body)
                } else { self.wheel_contact(anchor, axle, radius, travel).map(|(l,p,n)| (l,p,n,None)) }
                    .map(|(length,point,normal,other)|(if roller {length+radius-wheel_r} else {length},point,normal,other))
                    .filter(|(_, _, normal, _)| (!righting || normal.z > 0.3)
                        && (legacy_drive || (normal.z > 0. && normal.dot(&(axle * Vector::z())) > 0.)));
                if let Some((length, point, normal, other)) = hit {
                    let point_velocity = self.bodies[h].velocity_at_point(&anchor)
                        - other.map_or_else(Vector::zeros, |body| self.bodies[body].velocity_at_point(&point));
                    let support = if legged {
                        // Virtual leg spring toward the commanded length; limp legs only
                        // keep a weak passive stiffness down to their mechanical stop.
                        let ratio = if powered {
                            1.0
                        } else {
                            n(d, "leg_passive_ratio")
                        };
                        let mut elastic=n(d,"leg_stiffness_npm")*ratio*(self.leg_cmd[i]-length);
                        if powered && !roller && !cycling && !rising {
                            if let Some(lever)=self.rigs[i].lever(length){
                                // The gas spring and hard stop retain their passive response.
                                let passive=elastic*n(d,"leg_passive_ratio");
                                let limit=joint_motor::J8009.axial_limit(lever);
                                elastic=passive+(elastic-passive).clamp(-limit,limit);
                            }
                        }
                        let spring = elastic
                            - point_velocity.dot(&normal)
                                * n(d, "leg_damping_nspm")
                                * ratio.max(0.4);
                        // While the legs swing underneath, this cast measures
                        // vertical travel, not a knee pressed against its stop.
                        let stop = if rising { 0. } else { (leg_min - 0.01 - length).max(0.0) * 40000.0 };
                        let force = if righting {
                            // A leg swung onto the floor presses only as hard as its joint
                            // motors allow; there is no rigid stop behind it.
                            spring.clamp(0.0, r.mass_kg * 9.81 * 0.8)
                        } else {
                            // Each motor can only push through its own remaining stroke.
                            let motor = push.filter(|_| !roller && length < leg_max);
                            let load = if let Some((thrust, scale)) = motor {
                                let preload = n(d,"leg_stiffness_npm") * (leg_max - length)
                                    - point_velocity.dot(&normal) * n(d,"leg_damping_nspm");
                                thrust.max(preload) * scale
                            } else { spring.max(0.) };
                            load + stop
                        };
                        let limited = force.min(r.mass_kg * 9.81 * 3.0);
                        let work_force = if legacy_drive { force }
                            else { limited * if roller { front_share } else { 1. - front_share } };
                        let speed = point_velocity.dot(&normal);
                        if balance && wheel < 2 { leg_speed[wheel] = speed.max(0.); }
                        leg_power += if balance {
                            // Charge positive work at the loaded tyre. Damping sheds
                            // energy into heat when the chassis compresses the leg.
                            speed.max(0.) * work_force
                        } else { speed.abs() * work_force * 0.5 };
                        limited
                    } else {
                        // The spring's free length may exceed the hub's rest position (a soft
                        // spring that still rides at the design height).
                        let compression = (free + extension - length).max(0.0);
                        // When the rear pair is between treads, the two belts
                        // carry both axles' springs and dampers through the frame.
                        let load_share=if braced && (wheel>=2)==upper_axle.unwrap_or(true) && matches!(r.model_slot,Some(2711|2712)) {2.0} else {1.0};
                        (load_share*(compression * n(d, "suspension_stiffness_npm")
                            - point_velocity.dot(&normal) * n(d, "suspension_damping_nspm")))
                        .clamp(0.0, r.mass_kg * 9.81 * 2.0)
                    };
                    // A leg is a strut to the tyre patch: its load acts at the ground, which
                    // makes the balancing chassis an inverted pendulum.
                    let support=if roller {support*front_share}else{support*(1.-front_share)};
                    let at = if legged { point } else if braced { *self.bodies[h].center_of_mass() } else { anchor };
                    self.bodies[h].add_force_at_point(normal * support, at, true);
                    if let Some(body) = other {
                        jump_reactions.push((body, point, -normal * support));
                        patch_bodies[patch_count] = Some(body);
                    }
                    normal_total += support;
                    channels[patch_count] = wheel;
                    patches[patch_count] = (point, normal, support);
                    patch_count += 1;
                    r.suspension[wheel] = length;
                    r.wheel_loads_n[wheel] = support;
                    if legged && !roller && !rising {
                        // A leg reaches at most its commanded length; the ground may be farther.
                        r.legs[wheel] = length.min(self.leg_cmd[i]).max(leg_min - 0.01);
                    }
                } else {
                    r.suspension[wheel] = if dog_step.is_some()||braced{n(d,"suspension_rest_m")+extension}else{reach - wheel_r};
                    r.wheel_loads_n[wheel] = 0.0;
                    if legged && !roller && !rising {
                        r.legs[wheel] = self.leg_cmd[i];
                    }
                }
            }
            if legged && front_share==0. {
                r.suspension[2] = r.suspension[0];
                r.suspension[3] = r.suspension[1];
                r.wheel_loads_n[2] = 0.0;
                r.wheel_loads_n[3] = 0.0;
            }
            let feedback = can_actuate && balance_stance && !cycling && front_share == 0. && patch_count == 2 && patches[..2].iter().all(|p| p.2 > 0.);
            if feedback {
                let rate = (pose.rotation.inverse() * angular).x;
                // Bank into the turn only as far as both legs can travel.
                let mean = 0.5 * (r.legs[0] + r.legs[1]);
                let travel = (mean-leg_min).min(leg_max-mean).max(0.);
                let bank = (2.*travel/n(d,"track_m")).min(1.).asin();
                let target = if prepare_step { 0. } else { -(approach_speed*angular.z/9.81).atan().clamp(-bank,bank) };
                let roll = (-down.y).clamp(-1.,1.).asin();
                // N·m·s/rad. D acts on body rate, so a steering command
                // cannot kick the legs through a change of bank reference.
                let roll_d = if r.design_slot() == 2735 { 24. } else { 28. };
                let transfer = self.roll_pid[i].transfer(roll, target, roll_d * rate, r.legs,
                    n(d,"track_m"), [patches[0].2, patches[1].2]);
                let trim = balance_legs::height_trim(self.leg_cmd[i], r.legs, r.mass_kg * 9.81,
                    n(d, "leg_stiffness_npm"));
                for (wheel, shift) in [transfer, -transfer].into_iter().enumerate() {
                    let (point, normal, load) = &mut patches[wheel];
                    let delta = (trim + shift).clamp(-*load, 3. * r.mass_kg * 9.81 - *load);
                    *load += delta;
                    r.wheel_loads_n[wheel] = *load;
                    self.bodies[h].add_force_at_point(*normal * delta, *point, true);
                    leg_power += delta * leg_speed[wheel];
                }
                // Sum the corrected loads directly. Subtracting both preloads
                // from their sum can leave a negative residual at lift-off.
                normal_total = patches[0].2 + patches[1].2;
            } else {
                self.roll_pid[i] = Default::default();
            }
            let upright = (pose.rotation * vector![0.0, 0.0, 1.0]).z > 0.80;
            let contacts = &patches[..patch_count];
            // The legacy stair routine used nearby terrain as a support proxy.
            // In 2027 only tyre loads buy grip. Actual hull support is read
            // separately from the solver after the step.
            if legacy_drive && contacts.is_empty() && upright {
                let side = r.heading + std::f64::consts::FRAC_PI_2;
                let (fore, starboard) = (r.heading.cos(), r.heading.sin());
                let underneath = [
                    height_at(court, r.x + fore * 0.3, r.y + starboard * 0.3),
                    height_at(court, r.x - fore * 0.3, r.y - starboard * 0.3),
                    height_at(court, r.x + side.cos() * 0.2, r.y + side.sin() * 0.2),
                    height_at(court, r.x - side.cos() * 0.2, r.y - side.sin() * 0.2),
                ].into_iter().filter(|h| *h <= r.z + 0.05)
                    .fold(height_at(court, r.x, r.y), f64::max);
                if (r.z - underneath).abs() < 0.15 {
                    normal_total = r.mass_kg * 9.81;
                }
            }
            r.grounded = normal_total > 0. || (legacy_drive && !contacts.is_empty());
            if r.design_slot()==2735 && !rising {
                if r.transform_progress==0. {
                    // Leave the next substep's compression free during landing.
                    // A rigid wheel at the old extension would stop the chassis
                    // before the spring and damper can absorb the impact.
                    let compression = (-velocity.z * PHYSICS_DT).max(0.);
                    let guard = r.legs.map(|l| (l - compression).max(leg_min - 0.01));
                    let shape=folding_infantry::hull(2735,0.,Some(guard),self.hip_angle[i]).build();
                    self.colliders[self.hulls[i]].set_shape(shape.shared_shape().clone());
                }
            } else if legged && !rising {
                self.colliders[self.hulls[i]].set_shape(
                    Self::leg_hull(d, Some(r.legs.map(|l| (l-(-velocity.z*PHYSICS_DT).max(0.)).max(leg_min-0.01))), if serial { self.hip_angle[i] } else { 0.0 })
                        .build()
                        .shared_shape()
                        .clone(),
                );
            }
            let mut limit = r.power_limit;
            // 2026 chassis energy; 2027 robots carry their full effective limit (engine-set).
            if self.season == 2026 && (r.role == "hero" || r.role == "infantry") {
                if r.energy <= 0.0 {
                    limit = 35.0;
                } else if r.energy >= 25000.0 {
                    limit = (limit * 1.25).min(200.0);
                }
            }
            if self.season == 2026 && now < r.power_boost_until {
                limit = (limit * 2.0).min(200.0);
            }
            // Without an explicit budget the chassis keeps to its limit, except that the
            // supercap firmware backs the drive while the robot is on road bumps.
            let on_humps = self.hump_areas.iter().any(|h| {
                pose.translation.x > h[0] && pose.translation.x < h[2] && pose.translation.y > h[1] && pose.translation.y < h[3]
            });
            let balance_drive = balance_model(self.season, r.design_slot());
            let discharge_eff = if balance_drive {
                BALANCE_SUPERCAP_EFFICIENCY
            } else {
                SUPERCAP_EFFICIENCY
            };
            let supercap_useful = n(d, "voltage_v") * n(d, "supercap_max_current_a") * discharge_eff;
            let default_budget = if on_humps && r.supercap_energy_j > 100.0 {
                limit + supercap_useful
            } else {
                limit
            };
            let budget = if disabled {
                0.0
            } else {
                a.power.unwrap_or(default_budget).clamp(0.0, 200.0)
            };
            // Reduce boost smoothly as the store empties instead of alternating
            // a full-power step and a depleted step on each trickle charge.
            let assist = (r.supercap_energy_j * discharge_eff / 0.20).min(supercap_useful);
            let mut motor_budget = if balance_drive && !disabled {
                // Reserve the boost launch for the low driving stance. With the
                // legs raised, full boost can exceed the pitch motor's authority.
                let requested = if prepare_step { BALANCE_BURST_W } else { budget.max(BALANCE_BURST_W) };
                requested.min(limit + assist)
            } else { budget.min(
                limit
                    + if r.supercap_energy_j > 0.0 {
                        supercap_useful
                    } else {
                        0.0
                    },
            ) };
            let speed = if balance_drive { balance_speed(limit,d) } else { n(d, "speed_reference_mps") }
                * if r.crouched { 0.5 } else { 1.0 };
            let mut desired = if disabled || righting {
                Vector::zeros()
            } else {
                vector![a.mv[0] * speed, a.mv[1] * speed, 0.0]
            };
            if let Some(edge) = &ledge {
                desired = desired.cap_magnitude(edge.speed_limit(d));
            }
            let body_x = pose.rotation * Vector::x();
            let forward = {
                let f = vector![body_x.x, body_x.y, 0.0];
                if f.norm() > 1e-6 {
                    f.normalize()
                } else {
                    vector![r.heading.cos(), r.heading.sin(), 0.0]
                }
            };
            let side = vector![-forward.y, forward.x, 0.0];
            let planar = vector![velocity.x, velocity.y, 0.0];
            let v = planar.norm();
            let commanded = !righting && a.mv[0].hypot(a.mv[1]) >= 0.01;
            // Yaw goal: explicit heading; otherwise mecanum robots face their motion and a
            // two-wheeled chassis turns its wheels (forward or reverse) onto the motion.
            let mut yaw_goal = if righting { None } else { a.heading };
            if yaw_goal.is_none() && desired.norm() > 0.02 {
                let course = desired.y.atan2(desired.x);
                yaw_goal = Some(
                    if legged
                        && wrap(course + std::f64::consts::PI - r.heading).abs()
                            < wrap(course - r.heading).abs()
                    {
                        course + std::f64::consts::PI
                    } else {
                        course
                    },
                );
            }
            if legged {
                desired = forward * desired.dot(&forward);
            }
            let stair_goal=tracked.filter(|_|!disabled && !righting && a.yaw_rate.is_none())
                .and_then(|g|dog_step.map(|step|step.heading()).or_else(||{
                    let input=a.mv[0]*forward.x+a.mv[1]*forward.y;
                    if input.abs()<0.1 && a.climb<=0. {return None;}
                    dogleg::alignment(court,&self.bodies[h],g,if input<0. {-1.}else{1.})
                }));
            if let Some(angle)=stair_goal {
                yaw_goal=Some(angle);
                let axis=vector![angle.cos(),angle.sin(),0.];
                let limit=if wrap(angle-r.heading).abs()>0.015 {0.}else{1.};
                desired=axis*desired.dot(&axis).clamp(-limit,limit);
            }
            let heavy = a.heading.filter(|_| {
                self.season == 2027 && matches!(r.model_slot, Some(2711 | 2712))
                    && a.rpc["heavy_follow"] == true && a.yaw_rate.is_none()
                    && a.rpc.get("brake").is_none() && !(r.dual_launcher.is_some() && a.fire)
                    && stair_goal.is_none() && !disabled && dog_step.is_none() && a.climb == 0.
                    && normal_total >= 1. && upright
            }).map(|goal| self.heavy_follow[i].sample(goal, r.heading));
            if heavy.is_none() {
                self.heavy_follow[i] = HeavyFollow::default();
            }
            let mut swerve_yaw_factor=1.0;
            if d["chassis_type"]=="swerve" {
                let vx=desired.dot(&forward);let vy=desired.dot(&side);
                let yaw = if let Some((error, slew)) = heavy {
                    (slew + 3. * error).clamp(-3., 3.)
                } else {
                    a.yaw_rate.unwrap_or_else(||yaw_goal.map(|goal|(wrap(goal-r.heading)*3.0).clamp(-3.0,3.0)).unwrap_or(0.0))
                };
                let mut projected=Vector::zeros();let mut align=0.0;
                for (k,(sx,sy)) in [(-1.0,-1.0),(-1.0,1.0),(1.0,-1.0),(1.0,1.0)].iter().enumerate() {
                    let wheel=vector![vx-yaw*sy*n(d,"track_m")/2.0,vy+yaw*sx*n(d,"wheelbase_m")/2.0,0.0];
                    if wheel.norm()>0.01 {let mut target=wheel.y.atan2(wheel.x);if wrap(target-r.steering_angles[k]).abs()>std::f64::consts::FRAC_PI_2 {target+=std::f64::consts::PI;}
                        let mut rate=n(d,"steer_rate_rad_s");
                        if r.design_slot()==2712 { rate=rate.min(joint_motor::rpm_rate(320.)); }
                        r.steering_angles[k]+=wrap(target-r.steering_angles[k]).clamp(-rate*PHYSICS_DT,rate*PHYSICS_DT);
                    }
                    let axis=vector![r.steering_angles[k].cos(),r.steering_angles[k].sin(),0.0];projected+=axis*wheel.dot(&axis);
                    align+=if wheel.norm()>0.01 {wheel.normalize().dot(&axis).abs()} else {1.0};
                }
                projected/=4.0;
                // Misaligned modules limit available effort. Projecting the
                // entire twist into translation also steers the driver sideways.
                if heavy.is_none() { desired=forward*projected.x+side*projected.y; }
                swerve_yaw_factor=align/4.0;
            }
            let mut drive = if legged {
                forward
                    * ((desired - planar).dot(&forward) * r.mass_kg * n(d, "velocity_gain_per_s"))
            } else {
                (desired - planar) * r.mass_kg * n(d, "velocity_gain_per_s")
            };
            // Response scale: a balancing chassis answers its throttle more gently than a wheeled
            // one, and the rulebook-side requirement is a 30 % longer ramp in both directions. It
            // multiplies only the *commanded* force — acceleration here, braking below — so holding
            // a position on a slope keeps every newton it had.
            let response = if legged {
                d.get("drive_response_scale").and_then(Value::as_f64).unwrap_or(1.0)
            } else {
                1.0
            };
            drive *= response;
            if let Some(edge) = &ledge {
                // Keep regulating wheel speed on narrow treads. Release the
                // approach brake during a running takeoff at a single kerb.
                drive = if push.is_some() && !edge.stairs { Vector::zeros() } else {
                    (desired - planar).dot(&forward) * forward * r.mass_kg * BALANCE_GAIN
                };
            }
            let delta = (desired - planar).dot(&forward);
            let surge = balance_drive && !disabled && !righting && !r.crouched
                && !prepare_step && !cycling && front_share == 0.
                && !contacts.is_empty() && upright && a.yaw_rate.is_none()
                && desired.dot(&forward).abs() > 0.96 * speed
                && desired.dot(&planar) >= -0.05 && planar.dot(&side).abs() < 0.3;
            // C sends the maximum pilot command. A stale limit from a previous
            // grade must not be interpreted as manual assist after a downgrade.
            let manual = a.power.is_some_and(|w| w >= 200.);
            let slew_rate = if surge { BALANCE_SLEW } else { n(d, "drive_slew_mps2") };
            if surge {
                // Reserve full-stick acceleration for straight, loaded wheels.
                // Release torque before the speed target, using the distance
                // in velocity space required to slew the force back to zero.
                let automatic = BALANCE_LAUNCH_W * (limit / BALANCE_FULL_LIMIT_W).min(1.);
                let demand = if manual { limit + supercap_useful } else { automatic.max(limit) };
                motor_budget = demand.min(limit + assist);
                let release = (2. * slew_rate * delta.abs()).sqrt();
                drive = forward * (r.mass_kg * (delta * BALANCE_GAIN).clamp(-release, release));
            }
            // Do not keep driving into a vertical face caught by a free
            // roller. Allow motion tangent to it and immediate reverse.
            if let Some(handle) = self.deck_contacts[i].filter(|_| !prepare_step && !cycling) {
                for pair in self.narrow.contact_pairs_with(handle).filter(|p| p.has_any_active_contact) {
                    for manifold in &pair.manifolds {
                        let normal = manifold.data.normal * if pair.collider1 == handle { -1. } else { 1. };
                        if normal.z.abs() < 0.4 && !manifold.data.solver_contacts.is_empty() {
                            let inward = drive.dot(&normal).min(0.);
                            drive -= normal * inward;
                        }
                    }
                }
            }
            let magnitude = drive.norm();
            let local_force = pose.rotation.inverse() * drive;
            let lateral = local_force.y.abs() / magnitude.max(1e-9);
            let grip = normal_total
                * n(d, "tire_friction")
                * (1.0 - lateral * (1.0 - n(d, "lateral_friction_ratio")));
            let available = ((motor_budget - 3.0).max(0.0) * n(d, "drive_efficiency")
                / v.max(0.55))
            .min(n(d, "motor_force_max_n"))
            .min(grip);
            if magnitude > available && magnitude > 0.0 {
                drive *= available / magnitude;
            }
            // Turning costs forward speed: the wheels that generate the yaw couple also have to carry
            // the chassis, so a chassis that pivots while driving sheds speed in proportion to its
            // yaw rate. A design without the parameter is unaffected, which keeps every other model
            // exactly as it was; the heavy robot pays the most (its yaw torque is spent against a
            // long, heavy hull, so a turn genuinely bleeds a lot of ground speed).
            let turn_cost = n(d, "turn_speed_loss_per_rad_s");
            if turn_cost > 0.0 && v > 0.05 {
                let yaw_rate = angular.z.abs().min(12.0);
                drive *= 1.0 / (1.0 + turn_cost * yaw_rate);
            }
            let motion = if v > 1e-9 { planar / v } else { Vector::zeros() };
            // A two-wheel chassis cannot strafe. When less than half the requested
            // drive projects onto the correct end of the chassis, brake first.
            // Keep the regular controller for straight travel and small trim.
            let sight = a.aim.is_some() && a.climb == 0. && a.jump == 0.;
            let follow_error = a.heading
                .filter(|_| {
                    balance_drive && (commanded || sight && feedback) && !disabled
                        && !cycling && !contacts.is_empty() && upright
                        && a.yaw_rate.is_none() && !a.coast
                })
                .map(|goal| wrap(goal - r.heading))
                .filter(|e| e.abs() > 0.02 || angular.z.abs() > 0.1);
            // During a spin only the signed longitudinal command may slew.
            // Carrying a world-space force across headings powers the slip axis.
            let moving_spin = balance_drive && a.yaw_rate.is_some() && commanded
                && !disabled && upright && !cycling && front_share==0.;
            if moving_spin {
                // d/dt (v_requested · forward) = yaw_rate * v_requested · side.
                // Anticipate the reversal instead of chasing it a quarter turn late.
                let cross = a.mv[0]*side.x + a.mv[1]*side.y;
                let lead = cross * speed * angular.z * r.mass_kg;
                drive = forward * (drive.dot(&forward)+lead).clamp(-available,available);
            }
            let steering = (commanded && follow_error.is_some()) || moving_spin;
            let turning = commanded && follow_error.is_some_and(|error| {
                // At cruising speed start braking before the lateral force
                // required for a flick exceeds the tyre friction circle.
                error.abs() > std::f64::consts::FRAC_PI_3
                    || v * (4.5 * error.abs()) > n(d, "tire_friction") * 9.81 * 0.75
            });
            // On a requested reversal brake the wheels before asking for
            // positive work in the new direction. Do not crawl through a turn.
            let reversing = balance_drive && commanded && !cycling && a.yaw_rate.is_none()
                && desired.dot(&forward) * planar.dot(&forward) < -0.05;
            let braking = r.deployed || (!commanded && !a.coast) || turning || reversing;
            let tracking = feedback && !a.coast && !prepare_step && self.backing_off[i] == 0.
                && -down.z > 0.9 && normal_total > 0.8*r.mass_kg*9.81 && a.leg_height.is_none();
            let station = tracking && self.control[i].station(
                !commanded && a.yaw_rate.is_none() && angular.z.abs() < 0.10
                    && a.heading.is_none_or(|g| wrap(g-r.heading).abs()<0.05)
                    && contacts.iter().all(|(_,normal,_)| normal.z > 0.999),
                v,
            );
            let correction = if tracking {
                let delta = yaw_goal.map_or(0., |g|wrap(r.heading-g));
                let request = if braking { 0. } else { desired.dot(&forward) };
                self.control[i].step(r,d,request,if a.yaw_rate.is_some(){0.}else{delta},
                    angular.z-a.yaw_rate.unwrap_or_default())
            } else {
                self.control[i].disengage();
                Default::default()
            };
            let mut hold = Vector::zeros();
            let mut yaw_brake = 0.0;
            let inertia_z = p3(&d["inertia_kgm2"]).z;
            if !powered {
                // Unpowered: back-driven gearboxes and rollers give only Coulomb drag, so
                // the robot slides on; tyres still grip sideways on a two-wheeled chassis.
                let along = if legged {
                    forward * planar.dot(&forward)
                } else {
                    planar
                };
                let mut coast = Vector::zeros();
                let speed = along.norm();
                if legacy_drive && speed > 1e-4 {
                    let cap = r.mass_kg * speed / PHYSICS_DT;
                    coast = -along.normalize() * (n(d, "coast_friction") * normal_total).min(cap);
                } else if !legacy_drive && speed > 1e-9 {
                    let cap = r.mass_kg * speed / PHYSICS_DT;
                    coast = -along * ((n(d, "coast_friction") * normal_total).min(cap) / speed);
                }
                if legged {
                    let slip = planar.dot(&side);
                    coast -= side
                        * (slip * r.mass_kg * 8.0).clamp(
                            -normal_total * n(d, "tire_friction"),
                            normal_total * n(d, "tire_friction"),
                        );
                }
                drive = coast;
                if normal_total > 1.0 {
                    let scrub = n(d, "coast_friction") * normal_total * n(d, "track_m") * 0.5;
                    yaw_brake = -scrub * (angular.z / 0.2).tanh();
                }
            } else if braking {
                // Active brake: powered motors hold position and heading.
                if normal_total > 1.0 && a.heading.is_none() && a.yaw_rate.is_none() {
                    let reach = 0.5 * n(d, "wheelbase_m").hypot(n(d, "track_m"));
                    let limit = n(d, "tire_friction")
                        * n(d, "lateral_friction_ratio")
                        * normal_total
                        * reach;
                    yaw_brake = (-angular.z * inertia_z * 12.0).clamp(-limit, limit);
                }
                let normal = contacts
                    .iter()
                    .map(|(_, normal, support)| normal * (*support / normal_total.max(1e-9)))
                    .sum::<Vector<f64>>();
                // A ray that starts inside a wall reports no normal; it gives no slope to hold.
                if normal_total > 1.0 && normal.norm() > 1e-9 {
                    let normal = normal.normalize();
                    let gravity = vector![0.0, 0.0, -9.81];
                    hold = -(gravity - normal * gravity.dot(&normal)) * r.mass_kg;
                }
                let max = n(d, "brake_force_max_n").min(normal_total * n(d, "tire_friction"));
                if legacy_drive {
                    let mut brake = -planar * r.mass_kg * 9.0 * response;
                    let norm = brake.norm();
                    if norm > max {
                        brake *= max / norm;
                    }
                    drive = brake + hold;
                } else {
                    let mut decel = v * 9.0 * response;
                    // Only carry over the previous force opposing motion. A throttle command
                    // left in the ramp would keep doing positive work after the stick centres.
                    let jerk = if legged && !righting { n(d, "drive_slew_mps2") } else { 0.0 };
                    if jerk > 0.0 {
                        let step = jerk * PHYSICS_DT;
                        let previous = (-(self.drive_last[i] - hold).dot(&motion) / r.mass_kg).max(0.0);
                        decel = decel.clamp(previous - step, previous + step);
                        // Unwind the brake before zero speed. With acceleration decreasing
                        // by one step per substep, reserve the triangular velocity change
                        // a²/(2*jerk) plus half a substep for discrete integration.
                        let half = step * 0.5;
                        // Preserve a rolling turn when already travelling in
                        // the requested sense. Brake to zero for a reversal.
                        let excess = if turning && desired.dot(&planar) > 0.0 {
                            const CORNER_SPEED_MPS: f64 = 0.65;
                            (planar.dot(&forward).abs() - CORNER_SPEED_MPS).max(0.0)
                        } else {
                            v
                        };
                        let release = (2.0 * jerk * excess + half * half).sqrt() - half;
                        decel = decel.min(release);
                    }
                    drive = hold - motion * (r.mass_kg * decel).min(max);
                }
            } else if !commanded {
                // Powered coast on request: free wheels, rolling resistance only.
                drive = Vector::zeros();
            }
            if steering {
                // Only the wheel motors ramp. Side grip opposes slip in the
                // current wheel frame, never in the previous world direction.
                let previous = self.drive_last[i].dot(&forward);
                let slew = slew_rate * r.mass_kg * PHYSICS_DT;
                let along = if turning || reversing {
                    (drive - hold).dot(&forward)
                } else {
                    drive.dot(&forward).clamp(previous - slew, previous + slew)
                };
                let grip = normal_total * n(d, "tire_friction");
                let side_limit = (grip * grip - along * along).max(0.0).sqrt();
                let scrub = planar.dot(&side) * r.mass_kg * 16.0;
                drive = forward * along - side * scrub.clamp(-side_limit, side_limit) + hold;
            } else if legged && powered && (legacy_drive || !braking) {
                // The 2027 active brake already damps both axes.
                let slip = planar.dot(&side);
                drive -= side
                    * (slip * r.mass_kg * 8.0).clamp(
                        -normal_total * n(d, "tire_friction"),
                        normal_total * n(d, "tire_friction"),
                    );
            }
            // The 2026 controller slews the entire resultant force, including the brake.
            if legged && powered && !righting && !steering && (legacy_drive || (commanded && !braking)) {
                let slew = slew_rate * r.mass_kg * PHYSICS_DT;
                let step = drive - self.drive_last[i];
                if slew > 0.0 && step.norm() > slew {
                    drive = self.drive_last[i] + step * (slew / step.norm());
                }
            }
            if dog_step.is_some() { drive = Vector::zeros(); }
            // The supercapacitor feeds the drive and the yaw motors out of the same power budget
            // (manual p.49), so a chassis asking for more than its own limit can turn harder while
            // the capacitor is dumping. `yaw_boost` adds the pilot's own burst authority on top:
            // without either, the rated yaw torque caps the spin far below what the wheels allow.
            // Only a pilot's burst channel (`yaw_boost`) opens the extra yaw authority, so a
            // strategy that simply asks for a higher power budget keeps the rated yaw torque.
            let budget_boost = if a.yaw_boost > 0.0
                && motor_budget > limit + 1e-9
                && r.supercap_energy_j > 0.0
            {
                1.0 + ((motor_budget - limit) / limit.max(1.0)).min(1.0) * 1.4
            } else {
                1.0
            };
            let max_yaw = if legged {
                n(d, "yaw_torque_max_nm")
                    .min(n(d, "tire_friction") * normal_total * n(d, "track_m") * 0.5)
            } else {
                n(d, "yaw_torque_max_nm")
            } * budget_boost
                * (1.0 + 1.6 * a.yaw_boost);
            let mut load = 0.;
            let mut exchange_w = 0.;
            let torque = if disabled || righting || normal_total < 1.0 {
                0.0
            } else if let Some(rate) = a.yaw_rate {
                // A rotating projection of a fixed world speed V needs peak
                // longitudinal jerk V*w^2. Limit the request, never the body.
                let rate = if moving_spin && slew_rate>0. {
                    let feasible=(slew_rate/(speed*a.mv[0].hypot(a.mv[1])).max(1e-9)).sqrt();
                    rate.clamp(-feasible,feasible)
                } else {rate};
                let feedforward = if balance_drive { spin_damping(inertia_z, n(d, "drive_efficiency")) * rate } else { 0. };
                (inertia_z * (8.0 * (rate - angular.z) + feedforward)).clamp(-max_yaw, max_yaw)
            } else if let Some(error) = follow_error {
                balance_follow_torque(error, angular.z, inertia_z, max_yaw, sight)
            } else if let Some((error, slew)) = heavy {
                // Share the actual bus and keep 10% available to roll
                // during a hard turn. The converter cannot spend a full step
                // of boost if the store only has a fraction of that energy.
                let budget = motor_budget.min(limit + r.supercap_energy_j * discharge_eff / PHYSICS_DT);
                let watts = (budget - 3.).max(0.);
                let yaw_w = watts * if commanded { 0.9 } else { 1. };
                let mechanical = yaw_w * 0.75;
                let rated = max_yaw * swerve_yaw_factor;
                let cap = rated.min(mechanical / angular.z.abs().max(max_yaw * PHYSICS_DT / inertia_z));
                let damping = self.bodies[h].angular_damping();
                // Track the sight rate and leave enough torque to brake at the
                // requested angle. Damping alone can consume the whole budget.
                let stop = (2. * 0.925 * cap / inertia_z * error.abs()).sqrt();
                let correction = (n(d, "yaw_gain_per_s") * error).clamp(-stop, stop);
                let drag = inertia_z * damping * slew.abs();
                let target = if drag >= rated || drag * slew.abs() >= mechanical {
                    slew
                } else { slew + correction };
                let yaw = (inertia_z * ((target - angular.z) / DT + damping * angular.z))
                    .clamp(-cap, cap);
                load = 3. + (yaw * angular.z).abs() / 0.75;
                if commanded {
                    let cost = 1. + turn_cost * angular.z.abs().min(12.);
                    let (traction, draw) = heavy_traction(d, r.mass_kg, desired, planar,
                        grip, swerve_yaw_factor / cost, (budget - load).max(0.));
                    drive = traction;
                    load += draw;
                }
                yaw
            } else if let Some(goal) = yaw_goal {
                (wrap(goal - r.heading) * 18.0 - angular.z * 6.0).clamp(-max_yaw, max_yaw)
            } else if commanded || a.coast {
                0.0
            } else {
                (-angular.z * 6.0).clamp(-max_yaw, max_yaw)
            };
            let mut yaw_torque = if heavy.is_some() { torque } else { torque*swerve_yaw_factor + yaw_brake };
            if tracking {
                if station || !commanded && v < 0.05 && !a.heading.is_some_and(|g| wrap(g-r.heading).abs()>0.05) {
                    let trim = correction.drive.clamp(-available,available);
                    drive += forward * (trim-(drive-hold).dot(&forward));
                }
                // At speed the drive controller sets the traction and yaw
                // envelope. Apply LQR hold torque as the heading loop settles.
                if !commanded && a.yaw_rate.is_none() && yaw_goal.is_some() && angular.z.abs()<0.05 {
                    yaw_torque += correction.turn.clamp(-max_yaw,max_yaw) * (1.-angular.z.abs()/0.05);
                    yaw_torque = yaw_torque.clamp(-max_yaw,max_yaw);
                }
                let forward_force=drive.dot(&forward);
                let (delivered,turn)=self.control[i].mesh(d,forward_force,yaw_torque);
                drive+=forward*(delivered-forward_force);
                yaw_torque=turn;
            }
            let mut attitude_torque = Vector::zeros();
            let mut balance = 0.0;
            let mut hip_split = correction.differential;
            if legged && r.alive {
                let local_w = pose.rotation.inverse() * angular;
                let nose_up = body_x.z.clamp(-1.0, 1.0).asin();
                let body_y = pose.rotation * Vector::y();
                let roll = body_y.z.clamp(-1.0, 1.0).asin();
                let lying = nose_up.abs() > 0.8 && roll.abs() < 0.8;
                let target = correction.pitch-a.lean;
                // The envelope is a *lean*, not a world pitch: standing on the 70 mm road humps or a
                // ramp tilts the hull without the machine leaning at all, and measuring against the
                // horizon made the recovery term press the nose into every climb. The reference is
                // the ground the tyres are actually on.
                let ground = {
                    let mut sum = Vector::zeros();
                    for (_, normal, support) in contacts {
                        sum += normal * *support;
                    }
                    if sum.norm() > 1e-6 { sum.normalize() } else { Vector::z() }
                };
                let slope_pitch = (-(ground.dot(&forward))).clamp(-1.0, 1.0).asin();
                let lean = nose_up - slope_pitch;
                if righting && (braced_for_roll || normal_total > 0.) {
                    // Roll the floor into the legs' plane (the lower leg pushes off beside the
                    // body); with the legs planted the hip motors turn the body over the axle.
                    let cap = n(d, "self_right_roll_torque_max_nm");
                    let side_contact = balance_model(self.season, r.design_slot()) && down.y.abs() > 0.35;
                    let error = if side_contact {
                        down.y.atan2(-down.z)
                    } else { down.y.clamp(-1.0, 1.0).asin() };
                    let error = if side_contact || self.roll_sign[i] > 0.0 { error } else { error - std::f64::consts::PI.copysign(error) };
                    let rate = (3.0 * error).clamp(-3.0, 3.0);
                    let roll_torque = (25.0 * (rate - local_w.x)).clamp(-cap, cap);
                    if side_contact && angular.norm() < 2. {
                        // Push off a fixed side contact with the lower leg.
                        let mut away = Vector::zeros();
                        for handle in [Some(self.hulls[i]), self.field_guards[i]].into_iter().flatten()
                            .chain(self.rigs[i].supports()) {
                            for pair in self.narrow.contact_pairs_with(handle) {
                                let (other, sign) = if pair.collider1 == handle { (pair.collider2, -1.) }
                                    else { (pair.collider1, 1.) };
                                if pair.has_any_active_contact && self.colliders[other].parent().is_none() {
                                    for face in &pair.manifolds {
                                        if !face.data.solver_contacts.is_empty() && face.data.normal.z.abs() < 0.4 {
                                            away += face.data.normal * sign;
                                        } else if face.data.normal.z * sign > 0.4 {
                                            for contact in &face.data.solver_contacts {
                                                if contact.point.z > height_at(court, r.x,r.y)+wheel_r {
                                                    let mut offset = self.bodies[h].center_of_mass() - contact.point;
                                                    offset.z = 0.;
                                                    away += offset.try_normalize(0.01).unwrap_or_default();
                                                }
                                            }
                                        } else if face.data.normal.z * sign < -0.4 {
                                            // Unload a wheel caught under the deck before rolling.
                                            for contact in &face.data.solver_contacts {
                                                let mut offset = self.bodies[h].center_of_mass() - contact.point;
                                                offset.z = 0.;
                                                away += offset.try_normalize(0.01).unwrap_or_default();
                                            }
                                        }
                                    }
                                }
                            }
                        }
                        // A flat top face supplies no lateral normal. When
                        // straddling a lip, push toward the unloaded low side.
                        if away.norm_squared() < 1e-8 {
                            let side = pose.rotation * Vector::y();
                            let lateral = vector![side.x,side.y,0.].try_normalize(1e-6).unwrap_or_default();
                            let axle = lateral * (n(d,"track_m") * 0.5);
                            let dz = height_at(court,r.x+axle.x,r.y+axle.y)
                                -height_at(court,r.x-axle.x,r.y-axle.y);
                            if dz.abs() > wheel_r { away = -lateral * dz.signum(); }
                        }
                        away.z = 0.;
                        if let Some(dir) = away.try_normalize(1e-6) {
                            let push = ((n(d,"leg_speed_mps") - velocity.dot(&dir)) * r.mass_kg / PHYSICS_DT)
                                .clamp(0., cap / leg_min);
                            self.bodies[h].add_force(dir * push, true);
                            leg_power += push * velocity.dot(&dir).abs() / 0.75;
                        }
                    }
                    // On the roof the hull reacts the first hip torque. At
                    // that point the wheels can touch without carrying load.
                    let planted = planted_angle && !contacts.is_empty();
                    if side_contact {
                        // Keep rolling while pushing away from the wall.
                        // Damp pitch until the wheels can take over.
                        balance = (-12. * local_w.y).clamp(-cap,cap);
                    }
                    if let (Some(goal), Some(angle), true) = (self.right_goal[i], floor_angle, planted) {
                        let cap = n(d, "self_right_torque_max_nm");
                        let rate = (3.0 * (angle - goal)).clamp(-3.5, 3.5);
                        balance = (25.0 * (rate - local_w.y)).clamp(-cap, cap);
                    }
                    attitude_torque = pose.rotation * vector![roll_torque, balance, 0.0];
                    leg_power += (roll_torque * local_w.x).abs() / 0.75;
                    // On both wheels and calm: legs off their stops (or the body at rest, say
                    // with one wheel up on a kerb), so balancing takes over without a kick.
                    let settled = contacts.len() == 2 && contacts.iter().all(|p| p.2 > 0.)
                        && (r.legs[0] - r.legs[1]).abs() < 0.04
                        && (angular.norm() < 1.5 && r.legs.iter().all(|l| *l > leg_min) || angular.norm() < 0.3);
                    if let Some(goal) = self.right_goal[i].filter(|g| {
                        -down.z > 0.9 && planted && settled && (self.hip_angle[i] - g).abs() < 0.3
                    }) {
                        // Back on its wheels; whole hip turns leave the legs where they were.
                        self.righting[i] = false;
                        self.upset_since[i] = -1.0;
                        self.roll_sign[i] = 1.0;
                        self.hip_angle[i] -= goal;
                        self.arm_events.push(json!({"type":"self_righted","robot":r.id}));
                    }
                } else if powered && r.grounded && !lying && front_share==0. {
                    // Balance: wheel torque keeps the inverted pendulum at the lean target,
                    // limited by tyre friction at the hip height.
                    let cap = n(d, "balance_torque_max_nm")
                        .min(n(d, "tire_friction") * normal_total * n(d, "hip_height_m"));
                    // Increase damping outside the lean envelope. Recovery shares
                    // the pitch motor and its contact-limited torque budget.
                    let hold = n(d, "pitch_hold_rad").max(0.0);
                    let excess = lean - target;
                    // The envelope is only enforced on ground the chassis can actually read: both
                    // wheels down and the surface within a few degrees of level. On the fly-slope
                    // crest and the road humps the average of two contacts describes neither tyre,
                    // and a push computed from it left the hull leaning at the end of the run.
                    let outside = hold > 0.0 && contacts.len() >= 2 && ground.z > 0.985 && excess.abs() > hold;
                    let (kp, kd) = if feedback { balance_legs::pitch_scale(r.legs) } else { (1.,1.) };
                    let damping = kd * n(d, "balance_kd_nms_per_rad") * if outside { 3.0 } else { 1.0 };
                    balance = (correction.hip_torque + kp * n(d, "balance_kp_nm_per_rad") * (nose_up - target)
                        - damping * local_w.y)
                        .clamp(-cap, cap);
                    if outside {
                        let extra = ((excess.abs() - hold) * n(d, "pitch_recover_kp_nm_per_rad"))
                            .min(n(d, "stand_torque_max_nm"));
                        balance = (balance + extra.copysign(excess)).clamp(-cap, cap);
                    }
                    if tracking {
                        // Keep the common pitch demand first. A large differential
                        // request while spinning must not consume the whole budget
                        // of both hips and leave the deck without stabilization.
                        let mut room = f64::INFINITY;
                        for k in 0..2 {
                            if let Some(offset) = self.rigs[i].lever(r.legs[k]) {
                                let arm = balance_legs::jacobian(r.legs[k], offset, n(d,"leg_lower_m"));
                                room = room.min(balance_legs::hip_limit(arm, r.wheel_loads_n[k]));
                            }
                        }
                        balance = balance.clamp(-2. * room, 2. * room);
                        let spare = (room - 0.5 * balance.abs()).max(0.);
                        hip_split = hip_split.clamp(-spare, spare);
                    }
                    let level = if feedback { 0. } else { (-60.0 * roll - 6.0 * local_w.x).clamp(-25.0, 25.0) };
                    attitude_torque = pose.rotation * vector![level, balance, 0.0];
                } else if powered && lying && normal_total > 0. {
                    // Legs and wheels push off the floor to stand back up. This also catches a
                    // body pitched past ~46 degrees by a hard launch before it falls over.
                    let cap = n(d, "stand_torque_max_nm");
                    balance = (n(d, "balance_kp_nm_per_rad") * nose_up - 12.0 * local_w.y)
                        .clamp(-cap, cap);
                    attitude_torque = pose.rotation * vector![0.0, balance, 0.0];
                }
                leg_power += n(d, "leg_holding_power_w") * if powered { 1.0 } else { 0.0 };
            }
            // Reserve stabilising torque first. Even when disturbed, drive and
            // balance cannot independently spend the entire available power.
            // Limit commanded forces before applying them, never the meter.
            if balance_drive && !disabled {
                let eff = n(d, "drive_efficiency");
                let drag = |v: f64| r.mass_kg * 9.81 * n(d, "rolling_resistance")
                    + 0.5 * 1.225 * n(d, "drag_area_m2") * v * v;
                let cruise = balance_reference(d) - drag(balance_reference(d)) /
                    (r.mass_kg * BALANCE_GAIN);
                let loss = (BALANCE_CRUISE_W - 3.0 - drag(cruise) * cruise / eff).max(0.0);
                let along = planar.dot(&forward);
                let local_w = pose.rotation.inverse() * angular;
                let base = 3. + loss * along.abs() / cruise;
                let balance_w = (balance * local_w.y).abs() / eff;
                let reserve = (motor_budget - base).max(0.);
                if balance_w > reserve {
                    let limited = balance * reserve / balance_w;
                    attitude_torque += pose.rotation * vector![0., limited - balance, 0.];
                    balance = limited;
                }
                load = base + (balance * local_w.y).abs() / eff;
                let yaw_w = motor_load(yaw_torque * angular.z, eff);
                let drive_w = motor_load(drive.dot(&forward) * along, eff);
                let remaining = (motor_budget - load).max(0.);
                // During a moving spin reserve up to half the bus for traction.
                // Ordinary steering still takes priority. Side scrub is passive.
                let yaw_budget = if moving_spin {
                    // Left/right rolling speeds differ by track * yaw rate.
                    // Reserve the conversion loss of the counter-rotating wheel
                    // even when the axle centre is stationary.
                    let opposed = (angular.z.abs()*n(d,"track_m")*0.5-along.abs()).max(0.);
                    let exchange = drive.dot(&forward).abs()*0.5*opposed*(1./eff-eff);
                    remaining - (drive_w+exchange).min(remaining * 0.5)
                } else { remaining };
                if yaw_w > yaw_budget { yaw_torque *= yaw_budget / yaw_w; }
                let traction_w = (remaining - yaw_w.min(yaw_budget)).max(0.);
                if drive_w > traction_w {
                    drive -= forward * (drive.dot(&forward) * (1. - traction_w / drive_w));
                }
                load += motor_load(yaw_torque * angular.z, eff)
                    + motor_load(drive.dot(&forward) * along, eff);
            } else if !legacy_drive && !disabled && commanded && a.yaw_rate.is_some() {
                // Use the same electrical costs as the meter below. Only spend
                // capacitor energy that can actually be delivered this step.
                let budget = motor_budget.min(limit + r.supercap_energy_j * discharge_eff / PHYSICS_DT);
                let remaining = (budget - 3. - (balance * angular.y).abs() / 0.75).max(0.);
                let drive_w = drive.dot(&planar).max(0.) / n(d, "drive_efficiency");
                let yaw_w = (yaw_torque * angular.z).abs() / 0.75;
                let yaw_budget = remaining - drive_w.min(remaining * 0.5);
                if yaw_w > yaw_budget { yaw_torque *= yaw_budget / yaw_w; }
                let traction_w = remaining - yaw_w.min(yaw_budget);
                if drive_w > traction_w { drive *= traction_w / drive_w; }
            }
            // Rolling and gearbox friction share the momentum left in this substep.
            // Clipping their combined impulse avoids both low-speed creep and a sign
            // flip at rest. Grade compensation balances gravity independently.
            let resistance = n(d, "rolling_resistance") * normal_total
                + 0.5 * 1.225 * n(d, "drag_area_m2") * v * v;
            let roll_drag = if legacy_drive {
                if v > 0.01 { planar * (-resistance / v) } else { Vector::zeros() }
            } else {
                let remaining = r.mass_kg * v / PHYSICS_DT + (drive - hold).dot(&motion);
                -motion * resistance.min(remaining.max(0.0))
            };
            if active_dogleg && normal_total > 1. && -down.z > 0.5
                && r.wheel_loads_n.iter().any(|&load| load < 1.) {
                // When a diagonal unloads at a lip the four-contact transfer
                // cannot react. Use the carrier while the belts still bear load.
                dogleg::level(&mut self.bodies[h], r.mass_kg);
            }
            if active_dogleg && patch_count==4 {
                let transfer=dogleg::pitch_transfer(&self.bodies[h],r,n(d,"suspension_stiffness_npm"),n(d,"suspension_travel_m"),drive+roll_drag);
                for side in 0..2 {
                    // Never pull a tyre into the ground or borrow more than its load.
                    let shift=transfer.clamp(-patches[side+2].2,patches[side].2);
                    for (wheel,delta) in [(side,-shift),(side+2,shift)] {
                        let (_,normal,load)=&mut patches[wheel];
                        *load+=delta;
                        r.wheel_loads_n[wheel]=*load;
                        self.bodies[h].add_force_at_point(*normal*delta,dog_anchors[wheel],true);
                    }
                }
            }
            let contacts = &patches[..patch_count];
            if legacy_drive {
                for (point, normal, support) in contacts {
                    let share = if normal_total > 0. { support / normal_total } else { 0. };
                    let force = (drive + roll_drag) * share;
                    let tangent = force - normal * force.dot(normal);
                    self.bodies[h].add_force_at_point(tangent, *point, true);
                }
                self.bodies[h].add_torque(vector![0.0, 0.0, yaw_torque], true);
            } else {
                let differential = balance_drive && front_share==0.;
                let solve = |drive, yaw| wheel_forces::resolve(contacts, drive + roll_drag, yaw,
                    n(d, "tire_friction"), differential.then_some(forward));
                let mut wheels = solve(drive, yaw_torque);
                if !disabled {
                    let sample = |w: &wheel_forces::WheelForces| wheel_forces::shaft_work(contacts, channels, w,
                        roll_drag, planar, angular.z, self.bodies[h].center_of_mass(),
                        forward, differential, balance_drive, d, r.steering_angles, wheel_r);
                    let motors = sample(&wheels);
                    let eff = n(d,"drive_efficiency");
                    let positive = motors.watts.iter().map(|w|w.max(0.)).sum::<f64>();
                    let negative = motors.watts.iter().map(|w|(-w).max(0.)).sum::<f64>();
                    let work = if balance_drive {drive.dot(&forward)*planar.dot(&forward)} else {drive.dot(&planar)};
                    let linear = work*wheels.drive_scale;
                    let spin = wheels.yaw*angular.z;
                    // Avoid billing opposing drive and yaw twice. Reserve conversion
                    // losses before delivering motor forces, never clip the meter.
                    let billed = if linear*spin < 0. { linear.abs().min(spin.abs()) } else {0.};
                    exchange_w = (positive.min(negative)-billed).max(0.) * (1./eff-eff);
                    let mut scale = motors.scale;
                    for (k,a) in motors.amps.iter().enumerate() {
                        if a.abs()>1e-9 { scale=scale.min(20.*drive_heat::scale(r.winding_c[k])/a.abs()); }
                    }
                    if exchange_w > 0. {
                        let (fixed, variable) = if balance_drive {
                            (load-motor_load(work,eff)-motor_load(yaw_torque*angular.z,eff),
                             motor_load(linear,eff)+motor_load(spin,eff))
                        } else if heavy.is_some() {
                            (3.,spin.abs()/0.75+(load-3.-(yaw_torque*angular.z).abs()/0.75).max(0.)*wheels.drive_scale)
                        } else {
                            (3.+(balance*angular.y).abs()/0.75,linear.max(0.)/eff+spin.abs()/0.75)
                        };
                        let budget=motor_budget.min(limit+r.supercap_energy_j*discharge_eff/PHYSICS_DT);
                        scale=scale.min((budget-fixed).max(0.)/(variable+exchange_w));
                    }
                    if scale < 1. {
                        // Both endpoints lie in the tire friction circle. Keep
                        // passive rolling resistance even at zero motor current.
                        let passive=solve(Vector::zeros(),0.);
                        for (force,drag) in wheels.forces.iter_mut().zip(passive.forces) {
                            *force=*force*scale+drag*(1.-scale);
                        }
                        wheels.drive_scale*=scale;
                        wheels.yaw*=scale;
                        exchange_w*=scale;
                    }
                    r.wheel_work_w = motors.watts.map(|w|w*scale);
                    r.wheel_current_a = motors.amps.map(|a|a*scale);
                }
                for (k, ((point, _, _), force)) in contacts.iter().zip(wheels.forces).enumerate() {
                    self.bodies[h].add_force_at_point(force, *point, true);
                    if let Some(body) = patch_bodies[k] {
                        jump_reactions.push((body, *point, -force));
                    }
                }
                // Only delivered effort belongs in the slew history, power
                // meter and brake recovery. Retain idle and stabilisation costs.
                if balance_drive && !disabled {
                    let eff = n(d, "drive_efficiency");
                    let work = drive.dot(&forward) * planar.dot(&forward);
                    load -= motor_load(work, eff) * (1. - wheels.drive_scale)
                        + motor_load((yaw_torque - wheels.yaw) * angular.z, eff);
                } else if heavy.is_some() {
                    let draw = (yaw_torque * angular.z).abs() / 0.75;
                    load = 3. + (wheels.yaw * angular.z).abs() / 0.75
                        + (load - 3. - draw).max(0.) * wheels.drive_scale;
                }
                drive *= wheels.drive_scale;
                yaw_torque = wheels.yaw;
            }
            self.drive_last[i] = if powered { drive } else { Vector::zeros() };
            if legged && r.alive { self.bodies[h].add_torque(attitude_torque, true); }
            r.motor_power_w = if disabled {
                0.0
            } else if balance_drive || heavy.is_some() {
                load
            } else {
                3.0 + drive.dot(&planar).max(0.0) / n(d, "drive_efficiency")
                    + (if legacy_drive { torque } else { yaw_torque } * angular.z).abs() / 0.75
                    + (balance * angular.y).abs() / 0.75
            };
            r.motor_power_w += exchange_w;
            if !legacy_drive {joint_w+=drive_heat::tick(r,d);}
            // motor_load already charges the braking loss. Only recover longitudinal
            // work at supported tyres, excluding rolling resistance and side slip.
            let recovered = if balance_drive && !disabled && normal_total > 0. {
                let along = planar.dot(&forward);
                let brake = -drive.dot(&forward) * along;
                let kinetic = 0.5 * r.mass_kg * along * along;
                brake.max(0.).min(kinetic / PHYSICS_DT)
            } else { 0. };
            let bus = r.motor_power_w - recovered;
            let useful = (bus - limit).max(0.0);
            // A slip or hard stop can exceed the commanded drive budget. The
            // controller cannot borrow more than the converter can deliver in that step.
            let delivered = if balance_drive { useful.min(supercap_useful) } else { useful };
            let cap_out = (delivered / discharge_eff)
                .min(r.supercap_energy_j / PHYSICS_DT);
            r.supercap_energy_j = (r.supercap_energy_j - cap_out * PHYSICS_DT).max(0.0);
            let useful_supercap = cap_out * discharge_eff;
            // Brake energy takes priority over the 35 W battery charger.
            let room = (n(d, "supercap_nominal_j") - r.supercap_energy_j).max(0.) / PHYSICS_DT;
            let (regen, recharge) = if balance_drive {
                let input = (room / 0.9).min(n(d, "voltage_v") * n(d, "supercap_max_current_a"));
                let regen = (-bus).max(0.).min(input);
                let spare = (limit - bus.max(0.)).clamp(0., 35.);
                (regen, spare.min(input - regen))
            } else {
                (0., (limit - r.motor_power_w).clamp(0., 35.).min(room))
            };
            if !disabled {
                r.supercap_energy_j += (regen + recharge) * PHYSICS_DT * 0.9;
                #[cfg(test)]
                if balance_drive {
                    let flow=&mut self.balance_meters[i].cap_flow_j;
                    flow[0]+=cap_out*PHYSICS_DT;
                    flow[1]+=(regen+recharge)*PHYSICS_DT*0.9;
                }
            }
            r.power_w = if disabled {
                0.0
            } else {
                // Reported chassis power is what the battery supplies; the capacitor's losses are
                // not added to it.
                bus.max(0.) - useful_supercap + recharge
            };
            // Leg joint motors are not chassis power (construction manual p.49) but drain the battery.
            r.battery_remaining_wh = (r.battery_remaining_wh
                - (r.power_w + joint_w + if legged { leg_power } else { 0.0 }) * PHYSICS_DT / 3600.0)
                .max(0.0);
            if balance_drive {
                #[cfg(test)]
                {
                    // Record non-referee loads independently of the battery counter.
                    self.balance_meters[i].auxiliary_j += (joint_w + leg_power) * PHYSICS_DT;
                }
                self.balance_meters[i].sample(r);
            }
            r.charging_power_w = self.charge_power(court, r, d, &pose);
            if r.charging_power_w > 0.0 {
                r.supercap_energy_j = (r.supercap_energy_j + r.charging_power_w * PHYSICS_DT * 0.9)
                    .min(n(d, "supercap_nominal_j"));
            }
            if r.design_slot() == 7 && r.crouched != a.crouch {
                let proposed = Self::hull(d, a.crouch, None, true, None).build();
                let clear = a.crouch
                    || self
                        .queries
                        .intersection_with_shape(
                            &self.bodies,
                            &self.colliders,
                            &pose,
                            proposed.shape(),
                            field_contact::ordinary().exclude_rigid_body(h),
                        )
                        .is_none();
                if clear {
                    r.crouched = a.crouch;
                    self.colliders[self.hulls[i]].set_shape(proposed.shared_shape().clone());
                    let mut com = p3(&d["com_m"]);
                    if r.crouched {
                        com.z -= 0.035;
                    }
                    self.bodies[h].set_additional_mass_properties(
                        MassProperties::new(
                            point![com.x, com.y, com.z],
                            r.mass_kg,
                            p3(&d["inertia_kgm2"]),
                        ),
                        true,
                    );
                }
            }
            if r.transform_allowed && !rising {
                let target = if a.transform.unwrap_or(a.crouch) { 1.0 } else { 0.0 };
                // Align at full height. A ceiling can delay unlocking on the way up.
                let indexed = r.design_slot() != 2733 || r.transform_progress > 0. || {
                    let error = r.aim - r.heading - OMNI_TUNNEL_YAW;
                    error.sin().atan2(error.cos()).abs() < 1e-8 && r.pitch.abs() < 1e-8
                };
                // The collider already represents the last clear position. Only a
                // moving mast needs a new shape and a clearance query.
                if target != r.transform_progress && indexed && (r.design_slot()!=2735 ||
                    (r.grounded && !righting && !cycling)) {
                    let step = PHYSICS_DT / n(d, "transform_time_s").max(0.1);
                    let progress = approach(r.transform_progress, target, step);
                    let height = n(d, "muzzle_z_m");
                    let infantry=folding_infantry::sampled(r.design_slot());
                    let muzzle = if infantry {
                        folding_infantry::pose(folding_infantry::geometry_slot(r),progress)[3]
                    } else if r.design_slot() == 2733 {
                        0.20625 + 0.125 * (progress * OMNI_TUNNEL_TRAVEL).cos()
                    } else if r.design_slot() == 2773 {
                        0.1762 + 0.113 * a234_fold(progress).cos()
                    } else if r.design_slot() == 2774 {
                        0.186 + 0.176 * tdt_roll(progress).cos()
                    } else { height + (n(d, "folded_muzzle_z_m") - height) * progress };
                    let mut folded = d.clone();
                    if infantry { folded["slot"] = json!(folding_infantry::geometry_slot(r)); }
                    folded["muzzle_z_m"] = json!(muzzle);
                    if infantry || r.design_slot() == 2774 { folded["fold_progress"] = json!(progress); }
                    let proposed = Self::hull(&folded, false, None, true, None).build();
                    if let Ok(guard) = self.check_fold(i, r, progress, &proposed) {
                        if let Some((handle, shape)) = guard {
                            self.colliders[handle].set_shape(shape);
                        }
                        r.transform_progress = progress;
                        if infantry {
                            r.armor_hit_centers_m=Some(folding_infantry::plates(folding_infantry::geometry_slot(r),progress));
                        }
                        r.muzzle_height_m = muzzle;
                        r.crouched = progress > 0.999;
                        self.colliders[self.hulls[i]].set_shape(proposed.shared_shape().clone());
                    }
                }
                let max_pitch = if r.design_slot() == 2733 {
                    // Same crank/coupler tangency as bindFoldingOmni, not a new mechanical stop.
                    (106.54203206982079_f64.to_radians() - OMNI_TUNNEL_TRAVEL*r.transform_progress).min(0.785398)
                } else {0.785398+(0.139626-0.785398)*r.transform_progress};
                if r.design_slot() == 2733 && r.transform_progress > 0. {
                    r.pitch = OMNI_TUNNEL_PITCH * r.transform_progress;
                } else if folding_infantry::sampled(r.design_slot()) {
                    r.pitch=r.pitch.clamp(d["pitch_limits_rad"][0].as_f64().unwrap(),d["pitch_limits_rad"][1].as_f64().unwrap());
                } else if r.design_slot() == 2774 {
                    // Hold the gun at the lower stop while the head rolls over.
                    if r.transform_progress >= 0.33 { r.pitch = d["pitch_limits_rad"][0].as_f64().unwrap(); }
                } else if r.design_slot() == 2773 {
                    let upright = 1.0 - (r.transform_progress * 5.0).min(1.0);
                    r.pitch = r.pitch.clamp(-0.261799 * upright, 0.785398 * upright);
                } else {
                    r.pitch=r.pitch.clamp(-0.261799,max_pitch);
                }
            } else {
                r.muzzle_height_m=if r.crouched {0.185} else {n(d,"muzzle_z_m")};
            }
            let local_velocity = pose.rotation.inverse() * velocity;
            let local_angular = pose.rotation.inverse() * angular;
            for (wheel, (sx, sy)) in [(-1.0, -1.0), (-1.0, 1.0), (1.0, -1.0), (1.0, 1.0)]
                .iter()
                .enumerate()
            {
                let point = vector![
                    sx * n(d, "wheelbase_m") / 2.0,
                    sy * n(d, "track_m") / 2.0,
                    0.0
                ];
                if balance_drive && wheel >= 2 {
                    r.wheel_angular_velocity[wheel] = 0.;
                    continue;
                }
                let point = if legacy_drive { point } else { wheel_centres[wheel] };
                let v = local_velocity + local_angular.cross(&point);
                let rolling = if balance_drive {
                    v.x / wheel_r
                } else if d["chassis_type"]=="swerve" {
                    (v.x*r.steering_angles[wheel].cos()+v.y*r.steering_angles[wheel].sin())/wheel_r
                } else if d["chassis_type"]=="omni" {
                    let angle=-sx*sy*std::f64::consts::FRAC_PI_4;(v.x*angle.cos()+v.y*angle.sin())/wheel_r
                } else {(v.x-sx*sy*v.y)/wheel_r};
                r.wheel_angular_velocity[wheel]=if legacy_drive {rolling}
                    else {drive_heat::speed(r,d,wheel,rolling)};
            }
            if powered && serial {
                for k in 0..2{
                    if let Some(lever)=self.rigs[i].lever(r.legs[k]){
                        if balance_drive {
                            let arm = balance_legs::jacobian(r.legs[k], lever, n(d,"leg_lower_m"));
                            let split = if k == 0 { hip_split } else { -hip_split };
                            let currents = balance_legs::leg_currents(k == 0, arm, r.wheel_loads_n[k], 0.5 * balance + split);
                            r.leg_current_a[2*k..2*k+2].copy_from_slice(&currents);
                        } else {
                            let moment=r.wheel_loads_n[k]*lever*(1.-n(d,"leg_passive_ratio"));
                            let current=joint_motor::J8009.current(moment.min(40.));
                            r.leg_current_a[2*k]=current;
                            r.leg_current_a[2*k+1]=-current;
                        }
                    }
                }
            }
            // The vertical suspension cast alone can transfer the tyre onto a
            // sharp lip in one tick. Resolve the approaching sidewall first.
            if balance_drive && r.grounded && !cycling && !righting && !rising && -down.z > 0.8 {
                const RISER: f64 = 0.050;
                for k in 0..2 {
                    let body = &self.bodies[h];
                    let hub = pose * Point::from(wheel_centres[k] + Vector::z()*hip
                        - UnitQuaternion::from_axis_angle(&Vector::y_axis(), self.hip_angle[i])
                            * Vector::z() * r.legs[k]);
                    // A pitching deck can drive the tyre into a riser even
                    // while the centre of mass is already moving away.
                    let floor = height_at(court, hub.x, hub.y);
                    let low = hub.z - wheel_r <= floor + RISER;
                    let margin = if low { 0. } else { self.parameters.prediction_distance() };
                    let predicted = (if low { *body.linvel() } else { body.velocity_at_point(&hub) })
                        + body.user_force() * (PHYSICS_DT / body.mass());
                    let planar = vector![predicted.x, predicted.y, 0.];
                    let Some(dir) = planar.try_normalize(1e-6) else { continue };
                    let sample = if low { floor + RISER - 1e-6 } else { hub.z };
                    let ray = Ray::new(point![hub.x, hub.y, sample], dir);
                    let Some((_, hit)) = self.queries.cast_ray_and_get_normal(
                        &self.bodies, &self.colliders, &ray, wheel_r + margin + planar.norm()*PHYSICS_DT,
                        false, QueryFilter::only_fixed(),
                    ) else { continue };
                    if hit.normal.z.abs() > 0.05 || hit.normal.dot(&dir) >= 0. { continue; }
                    let normal = vector![hit.normal.x, hit.normal.y, 0.].normalize();
                    let gap = -hit.time_of_impact * dir.dot(&normal) - wheel_r - margin;
                    let gap = gap.max(0.);
                    let excess = -planar.dot(&normal) - gap / PHYSICS_DT;
                    if excess > 0. {
                        let impulse = normal * (body.mass() * excess);
                        self.bodies[h].apply_impulse(impulse, true);
                    }
                }
            }
            self.rigs[i].sync(&mut self.colliders,r,d,wheel_centres,self.hip_angle[i]);
            if self.detailed_mechanisms {
                self.rigs[i].apply(&mut self.colliders);
            }
        }
        // All bodies have now cleared their previous substep's forces.
        for (body, point, force) in jump_reactions {
            self.bodies[body].add_force_at_point(force, point, true);
        }
        for (i, j, grasp, tip) in rescue_forces {
            // Compliant wrist: the transmitted force fades as the tip lags the edge.
            let lag = ((tip - grasp).norm() - 0.08).max(0.0) / 0.17;
            let force = self.righting_force(i, j, grasp, robots[j].mass_kg) * (1.0 - lag).max(0.0);
            self.bodies[self.handles[j]].add_force_at_point(force, grasp, true);
            self.bodies[self.handles[i]].add_force_at_point(-force, tip, true);
        }
        let impacts = ImpulseLog::default();
        let mut solve_field = || self.pipeline.step(
            &vector![0.0, 0.0, -9.81],
            &self.parameters,
            &mut self.islands,
            &mut self.broad,
            &mut self.narrow,
            &mut self.bodies,
            &mut self.colliders,
            &mut self.joints,
            &mut self.multibody,
            &mut self.ccd,
            Some(&mut self.queries),
            &PlayerContacts(&self.hulls),
            &impacts,
        );
        // Rapier distributes the narrow phase across independent collider
        // pairs. Keep the original island grouping and ordered impulse log.
        #[cfg(all(not(target_arch = "wasm32"),feature = "desktop-mechanisms"))]
        if let Some(pool) = crate::desktop_pool().filter(|_| rayon::current_thread_index().is_none()) {
            pool.install(solve_field);
        } else {
            solve_field();
        }
        #[cfg(not(all(not(target_arch = "wasm32"),feature = "desktop-mechanisms")))]
        solve_field();
        let impacts = impacts.0.into_inner().unwrap();
        for hit in &impacts {
            let impulse = hit.impulse;
            if self.detailed_mechanisms {
                for (k,id) in hit.colliders.into_iter().enumerate(){
                    if let Some(h)=self.colliders[id].parent(){
                        if let Some(i)=self.handles.iter().position(|b|*b==h){
                            let local=self.bodies[h].position().inverse();
                            self.rigs[i].react(id,local.rotation*impulse*if k==0{1.}else{-1.},local*hit.point);
                        }
                    }
                }
            }
            if impulse.x.hypot(impulse.y) < 3.0 {
                continue;
            }
            let point = hit.point;
            for collider in hit.colliders {
                let Some(body) = self.colliders[collider].parent() else { continue };
                let Some(i) = self.handles.iter().position(|h| *h == body) else { continue };
                let magnitude = impulse.norm();
                if self.impacts.get(&i).is_some_and(|e| n(e, "impulse_n_s") >= magnitude) { continue; }
                self.impacts.insert(i,json!({"robot":robots[i].id,"x":point.x,"y":point.y,"z":point.z,"impulse_n_s":magnitude}));
            }
        }
        for (i, r) in robots.iter_mut().enumerate() {
            let h = self.handles[i];
            let pose = *self.bodies[h].position();
            let p = pose.translation.vector;
            // R58: the highway no-go area behind a fly slope admits a robot that ran the
            // 17 degree slope from its low end to the crest; it may stay there or drive out.
            match fly_slope_progress(court, p.x, p.y) {
                Some(s) if s < 0.25 && r.fly_pass == 0 => r.fly_pass = 1,
                Some(s) if s > 0.85 && r.fly_pass == 1 => r.fly_pass = 2,
                Some(_) => {}
                None => {
                    if !court.forbidden.iter().any(|z| {
                        z["kind"] == "highway" && in_zone_rect(z, p.x, p.y, 0.0)
                    }) {
                        r.fly_pass = 0;
                    }
                }
            }
            let illegal = r.role != "aerial"
                && court.forbidden.iter().any(|z| {
                    forbidden_for(z, &r.team, r.fly_pass) && in_zone_rect(z, p.x, p.y, 0.0)
                });
            if illegal {
                self.bodies[h]
                    .set_translation(vector![self.last[i][0], self.last[i][1], p.z], true);
                self.bodies[h].set_linvel(Vector::zeros(), true);
            }
            let body = &self.bodies[h];
            let p = body.translation();
            let v = body.linvel();
            let rot = body.rotation().quaternion();
            let (_, _, heading) = body.rotation().euler_angles();
            r.x = p.x;
            r.y = p.y;
            r.z = p.z;
            r.vx = v.x;
            r.vy = v.y;
            r.vz = v.z;
            let fallen = self.released_hips[i];
            if fallen || (r.role == "heavy" && !r.alive && !r.powered) || omni_indexing(r, &actions[i]) {
                // Locked and unpowered mounts keep their joint angle as the hull turns.
                r.aim += heading - r.heading;
            }
            r.heading = heading;
            r.quaternion = [rot.i, rot.j, rot.k, rot.w];
            r.angular_velocity = [body.angvel().x, body.angvel().y, body.angvel().z];
            r.upright = (body.rotation() * Vector::z()).z;
            r.tipped = r.role != "aerial" && r.upright < 0.5;
            if fallen || self.balance_rise[i] {
                let swinging = passive_balance::settle(body, court, r, &self.designs[i]);
                self.balance_rise[i] = !fallen && r.upright > 0.8 && swinging && !self.righting[i];
            }
            if fallen || (!legacy_drive && !r.grounded && r.role != "aerial" && r.upright > 0.80) {
                let hull = self.hulls[i];
                r.grounded |= self.narrow.contact_pairs_with(hull).any(|pair| {
                    let (other, sign) = if pair.collider1 == hull { (pair.collider2, -1.) }
                        else { (pair.collider1, 1.) };
                    pair.has_any_active_contact && self.colliders[other].parent().is_none()
                        && pair.total_impulse().z * sign > 0.
                });
            }
            if !fallen && !self.balance_rise[i] {
                if let Some(hip) = r.hip_angle.as_mut() {
                    *hip = self.hip_angle[i];
                }
            }
            r.self_righting = self.righting[i];
            // The force calculation used the *start* pose. Publish the actual
            // travel at the solved pose, including the very first touchdown.
            // Do not add another impulse or reach down past the leg command.
            if balance_model(self.season,r.design_slot()) && !fallen && !self.balance_rise[i] && r.upright>0.8
                && !r.self_righting && r.transform_progress==0. {
                let d=&self.designs[i];
                let radius=n(d,"wheel_radius_m");
                // A suspended wheel can be compressed into a vertical face
                // between the suspension query and the end of a contact step.
                // Back-drive the shared hip at the stop, then solve both knee
                // lengths again along the new axis. No chassis displacement.
                let mut swing = self.hip_angle[i];
                let mut axle = body.rotation()*UnitQuaternion::from_axis_angle(&Vector::y_axis(),swing);
                let travel=self.leg_cmd[i];
                let stop=n(d,"leg_min_m")-0.01;
                let anchors = [-1., 1.].map(|side| body.position() *
                    point![balance_axle_x(d),side*n(d,"track_m")/2.,n(d,"hip_height_m")]);
                let half = balance_tread_half_width(d);
                let front = body.rotation() * Vector::x();
                let check = front.z.abs() > n(d,"pitch_hold_rad").sin();
                for pass in 0..3 {
                    let mut yield_angle = 0_f64;
                    for (k, anchor) in anchors.into_iter().enumerate() {
                        let hit = self.tread_hit(anchor, axle, radius, half, travel,
                            matches!(self.strokes[i], Stroke::Push { step: false, .. }).then_some(h));
                        r.legs[k]=hit.map_or(travel,|(l,_,_,_)| l.clamp(stop,travel));
                        if !check || pass == 2 { continue; }
                        let hub = anchor - (axle * Vector::z()) * r.legs[k];
                        let dir = vector![front.x,front.y,0.].normalize() * front.z.signum();
                        let ray = Ray::new(hub, dir);
                        let Some((_, h)) = self.queries.cast_ray_and_get_normal(
                            &self.bodies, &self.colliders, &ray, radius + half, false, QueryFilter::only_fixed()
                        ) else { continue };
                        if h.normal.z.abs() > 0.05 || h.normal.dot(&dir) >= 0. { continue; }
                        let lateral = h.normal.dot(&(axle * Vector::y())).abs();
                        let extent = half * lateral + radius * (1. - lateral*lateral).max(0.).sqrt();
                        let overlap = extent + h.time_of_impact * h.normal.dot(&dir);
                        let lever = r.legs[k] * h.normal.dot(&(axle * Vector::x())).abs();
                        if overlap > 0. && lever > 0.5 * stop {
                            yield_angle = yield_angle.max((overlap + self.parameters.allowed_linear_error()) / lever);
                        }
                    }
                    if yield_angle == 0. { break; }
                    let limit = n(d,"hip_speed_rad_s") * PHYSICS_DT;
                    swing = self.hip_angle[i] + front.z.signum() * ((swing - self.hip_angle[i]).abs() + yield_angle).min(limit);
                    axle = body.rotation()*UnitQuaternion::from_axis_angle(&Vector::y_axis(),swing);
                }
                self.hip_angle[i] = swing;
                r.hip_angle = Some(swing);
            }
            if r.arm_count > 0 && self.designs[i]["arm"].is_object() {
                let tip = body.position() * arm_points(&self.designs[i]["arm"], &r.arm_joints)[3];
                r.arm_tip = [tip.x, tip.y, tip.z];
                if r.arm_count==2 {let tip=body.position()*arm_points(&self.designs[i]["arm2"],&r.arm2_joints)[3];r.arm2_tip=[tip.x,tip.y,tip.z];}
            }
            self.last[i] = [r.x, r.y, r.z];
        }
        self.read_drones(robots, now, sim, &impacts);
        for i in 0..robots.len() {
            let Some(j) = self.rescuing[i] else { continue };
            let body = &self.bodies[self.handles[j]];
            let level = (body.rotation() * Vector::z()).z;
            if level >= n(&self.designs[i]["arm"], "rescue_upright_cos")
                && body.angvel().norm() < 0.8
            {
                self.grasps[i] = None;
                self.rescuing[i] = None;
                robots[i].rescue_contact = false;
                self.arm_events
                    .push(json!({"type":"rescue_complete","robot":robots[i].id,"target":robots[j].id}));
            }
        }
    }

    /// Force the gripper applies at the grasp point: it rolls the robot about the
    /// horizontal axis that brings its up vector back to vertical, at a limited rate.
    fn righting_force(&self, i: usize, j: usize, grasp: Point<f64>, mass: f64) -> Vector<f64> {
        let body = &self.bodies[self.handles[j]];
        let rotation = *body.rotation();
        let up = rotation * Vector::z();
        let mut axis = up.cross(&Vector::z());
        if axis.norm() < 0.05 {
            // Upside down: roll about the chassis length axis first.
            axis = rotation * Vector::x();
            axis.z = 0.0;
        }
        if axis.norm() < 1e-6 {
            return Vector::zeros();
        }
        let axis = axis.normalize();
        let tangent = axis.cross(&(grasp - body.center_of_mass()));
        let lever = tangent.norm();
        if lever < 0.04 {
            return Vector::zeros();
        }
        let d = &self.designs[j];
        let tilt = up.z.clamp(-1.0, 1.0).acos();
        let local = rotation.inverse() * axis;
        let inertia = local.component_mul(&local).dot(&p3(&d["inertia_kgm2"])) + mass * 0.06;
        let spin = body.angvel().dot(&axis);
        // Gravity holds the robot on its side until the centre of mass passes the wheel line.
        let gravity = mass
            * 9.81
            * (p3(&d["com_m"]).z * tilt.sin() - n(d, "track_m") * 0.5 * tilt.cos()).max(0.0);
        let torque = inertia * 9.0 * ((1.8 * tilt).min(1.0) - spin) + gravity;
        let limit = n(&self.designs[i]["arm"], "grip_force_max_n");
        tangent / lever * (torque / lever).clamp(-limit, limit)
    }

    pub fn design(&self, i: usize) -> &Value {
        &self.designs[i]
    }
    /// Developer fixtures and tests: put a flying aerial robot at a point with a velocity.
    pub fn place_drone(&mut self, robot: usize, drone: usize, at: [f64; 3], v: [f64; 3]) {
        let handle = self.drone_bodies[robot][drone];
        let body = &mut self.bodies[handle];
        let was_latched = !body.is_dynamic();
        body.set_body_type(RigidBodyType::Dynamic, true);
        body.set_translation(vector![at[0], at[1], at[2]], true);
        if was_latched {
            body.recompute_mass_properties_from_colliders(&self.colliders);
        }
        body.set_linvel(vector![v[0], v[1], v[2]], true);
    }
    pub(crate) fn remove_dart(&mut self, handle: RigidBodyHandle) {
        self.bodies.remove(handle, &mut self.islands, &mut self.colliders,
            &mut self.joints, &mut self.multibody, true);
    }

    pub fn take_arm_events(&mut self) -> Vec<Value> {
        std::mem::take(&mut self.arm_events)
    }

    /// Grasp point on the rescued robot's hull (its own frame): the reachable chassis
    /// edge that gives the most lifting leverage about the righting axis.
    fn choose_grasp(&self, i: usize, j: usize, engineer: &Isometry<f64>) -> Option<Point<f64>> {
        let arm = &self.designs[i]["arm"];
        let d = &self.designs[j];
        let body = &self.bodies[self.handles[j]];
        let pose = *body.position();
        let up = pose.rotation * Vector::z();
        let mut axis = up.cross(&Vector::z());
        if axis.norm() < 0.05 {
            axis = pose.rotation * Vector::x();
            axis.z = 0.0;
        }
        if axis.norm() < 1e-6 {
            return None;
        }
        let axis = axis.normalize();
        let size = p3(&d["chassis_size_m"]);
        // Grippable body box: low mecanum frame, or the wheel-legged body at hip height.
        let (hx, hy, low, high) = if d["chassis_type"] == "wheel_legged" {
            let hip = n(d, "hip_height_m");
            (
                size.x * 0.46 + 0.012,
                size.y * 0.42 + 0.012,
                hip - size.z / 2.0,
                hip + size.z / 2.0,
            )
        } else {
            (
                size.x * 0.42 + 0.012,
                size.y * 0.42 + 0.012,
                0.065,
                0.065 + size.z + 0.012,
            )
        };
        let base = p3(&arm["base_m"]);
        let (min_reach, max_reach) = arm_limit(arm, 2);
        let tool = n(arm, "tool_length_m");
        let mut best: Option<(f64, Point<f64>)> = None;
        let mast = engineer * point![base.x, base.y, base.z];
        let toward = vector![
            mast.x - body.center_of_mass().x,
            mast.y - body.center_of_mass().y,
            0.0
        ];
        let mut candidates = Vec::new();
        for z in [low, high] {
            for (x, y) in [
                (1.0, 0.0),
                (-1.0, 0.0),
                (0.0, 1.0),
                (0.0, -1.0),
                (1.0, 1.0),
                (1.0, -1.0),
                (-1.0, 1.0),
                (-1.0, -1.0),
            ] {
                candidates.push(point![x * hx, y * hy, z]);
            }
        }
        for c in candidates {
            let world = pose * c;
            // Only edges facing the engineer: the boom must not reach across the robot.
            let outward = vector![
                world.x - body.center_of_mass().x,
                world.y - body.center_of_mass().y,
                0.0
            ];
            if outward.dot(&toward) <= 0.02 * toward.norm() {
                continue;
            }
            let tangent = axis.cross(&(world - body.center_of_mass()));
            let lever = tangent.norm();
            if lever < 0.05 {
                continue;
            }
            let local = engineer.inverse_transform_point(&world);
            let reach = (local.x - base.x).hypot(local.y - base.y);
            if reach < min_reach + tool
                || reach > max_reach + tool * 0.75
                || !(0.1..=0.95).contains(&local.z)
            {
                continue;
            }
            // A reachable edge behind a wall is not a possible grip.
            let shoulder = engineer * arm_points(arm, &arm_stowed(arm))[1];
            if !self.visible(
                i,
                j,
                [shoulder.x, shoulder.y, shoulder.z],
                [world.x, world.y, world.z],
            ) {
                continue;
            }
            let lift = (tangent.z / lever).max(0.0);
            // Prefer edges that rise as the robot rolls back: the gripper lifts, not shoves.
            let score = lever * (0.15 + lift) - 0.3 * reach;
            if best.map(|(s, _)| score > s).unwrap_or(true) {
                best = Some((score, c));
            }
        }
        best.map(|(_, c)| c)
    }

    fn charge_power(&self, court: &Court, r: &Robot, d: &Value, pose: &Isometry<f64>) -> f64 {
        if d["charge_receiver"] != true {
            return 0.0;
        }
        let dock = &court.charging_docks[&r.team];
        if dock.is_null() {
            return 0.0;
        }
        let tx = &dock["transmitter"];
        let target = point![
            tx[0].as_f64().unwrap(),
            tx[1].as_f64().unwrap(),
            tx[2].as_f64().unwrap()
                + height_at(court, tx[0].as_f64().unwrap(), tx[1].as_f64().unwrap())
        ];
        let size = p3(&d["chassis_size_m"]);
        let rx = pose * point![size.x / 2.0, 0.0, 0.16];
        let normal = pose.rotation * vector![1.0, 0.0, 0.0];
        let dock_normal = p3(&dock["normal"]);
        let target = target + dock_normal * 0.24;
        if (rx - target).norm() <= 0.03
            && normal.dot(&dock_normal) < -0.98
            && r.vx.hypot(r.vy) < 0.08
        {
            100.0
        } else {
            0.0
        }
    }

    pub fn recoil(&mut self, index: usize, impulse: Vector<f64>, point: Point<f64>) {
        self.bodies[self.handles[index]].apply_impulse_at_point(impulse, point, true);
    }
    pub fn velocity_at_point(&self, index: usize, point: [f64; 3]) -> Vector<f64> {
        self.bodies[self.handles[index]].velocity_at_point(&point![point[0], point[1], point[2]])
    }
    pub fn take_impacts(&mut self) -> Vec<Value> {
        std::mem::take(&mut self.impacts).into_values().collect()
    }
    pub fn refresh_velocities(&self, robots: &mut [Robot]) {
        for (i, r) in robots.iter_mut().enumerate() {
            let b = &self.bodies[self.handles[i]];
            r.vx = b.linvel().x;
            r.vy = b.linvel().y;
            r.vz = b.linvel().z;
            r.angular_velocity = [b.angvel().x, b.angvel().y, b.angvel().z];
        }
    }
    // The rune has a dedicated scoring and visibility test. Its flight
    // collision shape must not absorb the ray before a lamp is tested.
    fn sight_filter(&self) -> QueryFilter<'_> {
        let mut filter = field_contact::ordinary();
        filter.exclude_collider = self.rune_rotor.map(|(_, handle)| handle);
        filter
    }
    pub fn visible(&self, observer: usize, target: usize, origin: [f64; 3], end: [f64; 3]) -> bool {
        self.visible_from(self.handles[observer],target,origin,end)
    }
    pub(crate) fn drone_visible(&self, hangar:usize, channel:usize, target:usize, origin:[f64;3], end:[f64;3])->bool {
        self.visible_from(self.drone_bodies[hangar][channel],target,origin,end)
    }
    pub(crate) fn drone_sees_point(&self, hangar: usize, channel: usize, origin: [f64; 3], end: [f64; 3]) -> bool {
        let ray = Ray::new(point![origin[0], origin[1], origin[2]],
            vector![end[0] - origin[0], end[1] - origin[1], end[2] - origin[2]]);
        self.queries.cast_ray(&self.bodies, &self.colliders, &ray, 1., true,
            field_contact::ordinary().exclude_rigid_body(self.drone_bodies[hangar][channel]))
            .is_none_or(|(_, t)| t >= 1. - 1e-7)
    }
    fn visible_from(&self, observer:RigidBodyHandle, target:usize, origin:[f64;3], end:[f64;3])->bool {
        let ray = Ray::new(
            point![origin[0], origin[1], origin[2]],
            vector![end[0] - origin[0], end[1] - origin[1], end[2] - origin[2]],
        );
        match self.queries.cast_ray(
            &self.bodies,
            &self.colliders,
            &ray,
            1.0,
            true,
            self.sight_filter().exclude_rigid_body(observer),
        ) {
            Some((h, _)) => self.colliders[h].parent() == Some(self.handles[target]),
            None => true,
        }
    }
    pub fn visible_point(&self, observer: usize, origin: [f64; 3], end: [f64; 3]) -> bool {
        self.visible_surface(observer, origin, end, None)
    }
    pub(super) fn visible_surface(&self, observer: usize, origin: [f64; 3], end: [f64; 3],
                                  upper_base: Option<&Base>) -> bool {
        // The measured upper plates sit inside the legacy chassis-blocking
        // cylinder. As with field_contact, test the actual plate instead.
        // Ignore only this target's column, not the shells or other cover.
        let column = upper_base.and_then(|b| self.base_columns.iter().copied().find(|&h| {
            let p = self.colliders[h].translation();
            p.x == b.x && p.y == b.y
        }));
        let accept = |h: ColliderHandle, _: &Collider| Some(h) != column;
        let mut filter = self.sight_filter().exclude_rigid_body(self.handles[observer]);
        if column.is_some() { filter = filter.predicate(&accept); }
        let ray = Ray::new(
            point![origin[0], origin[1], origin[2]],
            vector![end[0] - origin[0], end[1] - origin[1], end[2] - origin[2]],
        );
        self.queries
            .cast_ray(
                &self.bodies,
                &self.colliders,
                &ray,
                1.0,
                true,
                filter,
            )
            .map(|(_, toi)| toi >= 1.0 - 1e-7)
            .unwrap_or(true)
    }
    pub fn update_base_covers(&mut self, bases: &BTreeMap<String, Base>) {
        for (team, handle, index) in &self.base_covers {
            let w = structures::covers(&bases[team])[*index].clone();
            self.colliders[*handle].set_position(Isometry::new(
                vector![w.x+w.w/2.0,w.y+w.h/2.0,w.bottom+w.height/2.0], vector![0.0,0.0,w.rotation]));
        }
        self.queries.update(&self.colliders);
    }
    // The measured field, walls and moving base covers use the same colliders
    // as the chassis. Sweep the ball against them, including edges and corners.
    // Robot hulls remain centre-ray blockers behind the finite scoring plates.
    pub(super) fn field_contact(&self, origin: [f64; 3], delta: [f64; 3], radius: f64,
        measured_base: bool) -> Option<(f64, [f64; 3])> {
        use rapier3d::parry::query::ShapeCastOptions;
        let field = |h: ColliderHandle, c: &Collider| c.parent().is_none()
            && !(measured_base && self.base_columns.contains(&h));
        let (_, hit) = self.queries.cast_shape(
            &self.bodies, &self.colliders,
            &Isometry::translation(origin[0], origin[1], origin[2]), &Vector::from(delta),
            &Ball::new(radius), ShapeCastOptions::with_max_time_of_impact(1.),
            QueryFilter::only_fixed().predicate(&field),
        )?;
        Some((hit.time_of_impact, (*hit.normal1).into()))
    }
    pub fn projectile_contact(&self, robots: &[Robot], source: usize, origin: [f64; 3], delta: [f64; 3],
                              measured_base: bool, armor_radius: f64) -> Option<(f64, [f64; 3])> {
        // Aerial robots are resolved by the engine (they are pushed, not walls).
        let predicate = |h: ColliderHandle, c: &Collider| {
            !(measured_base && self.base_columns.contains(&h))
                && c.parent().map(|p| !self.drone_bodies.iter().any(|group| group.contains(&p))).unwrap_or(self.season != 2027)
        };
        let mut filter = self.sight_filter().predicate(&predicate);
        if let Some(handle) = self.handles.get(source) {
            filter = filter.exclude_rigid_body(*handle);
        }
        let ray = Ray::new(Point::from(origin), Vector::from(delta));
        let (handle, hit) = self.queries.cast_ray_and_get_normal(
            &self.bodies, &self.colliders, &ray, 1., true, filter,
        )?;
        let recessed = |h| {
            let r = &robots[self.hulls.iter().position(|&id| id == h)?];
            let model = r.design_slot();
            (r.private_armor.is_some() || r.armor_hit_centers_m.is_some() && (matches!(model, 2711 | 2712 | 2771)
                || folding_infantry::sampled(model))).then_some(r)
        };
        if recessed(handle).is_none() {
            return Some((hit.time_of_impact, hit.normal.into()));
        }
        // Some plates sit inside the driving proxy. Refine only a
        // projectile stopped by that proxy, retaining any intervening cover.
        let mut first: Option<(f64, [f64; 3])> = None;
        self.queries.intersections_with_ray(
            &self.bodies, &self.colliders, &ray, 1., true, filter, |h, hit| {
                let contact = if let Some(r) = recessed(h) {
                    recessed_contact(r, &self.colliders[h], &ray, hit, armor_radius)
                } else { Some(hit) };
                if let Some(c) = contact {
                    if first.is_none_or(|(t, _)| c.time_of_impact < t) {
                        first = Some((c.time_of_impact, c.normal.into()));
                    }
                }
                true
            },
        );
        first
    }
}

fn recessed_contact(r: &Robot, hull: &Collider, ray: &Ray, mut hit: RayIntersection, radius: f64) -> Option<RayIntersection> {
    let local = ray.inverse_transform_by(hull.position());
    // The continuous H01 hull surrounds both side plates and the rear plate.
    let faces = if r.design_slot() == 2711 { 1..4 } else { 0..4 };
    let Some((t, face)) = local_armor_hit(r, local.origin.coords, local.dir, radius, f64::INFINITY, faces)
        else { return Some(hit) };
    if t < hit.time_of_impact { return Some(hit); }
    let (_, normal, _, _) = armor_axes(r, face);
    let approach = local.dir.dot(&normal);
    // The backing 3 mm behind the active surface also stops friendly fire.
    // t may lie beyond this substep. Never absorb a shot one step too early.
    hit.time_of_impact = t - 0.003 / approach;
    hit.normal = hull.position() * normal;
    let mut best = (hit.time_of_impact <= 1.).then_some(hit);
    // On sampled rigs only the last four driving spheres stand in for
    // plates. On heavies and the dogleg only the first (coarse trunk) overlaps.
    // Keep all other solids, including wheels, turret and arm links.
    let Some(compound) = hull.shape().as_compound() else { return best };
    let parts = compound.shapes();
    let blockers = if folding_infantry::sampled(r.design_slot()) {
        &parts[..parts.len() - folding_infantry::PLATE_COUNT]
    } else {
        &parts[1..]
    };
    for (pose, part) in blockers {
        if let Some(block) = part.cast_ray_and_get_normal(pose, &local, best.map_or(1., |b| b.time_of_impact), true) {
            best = Some(block.transform_by(hull.position()));
        }
    }
    best
}

fn triangulate(points: &[[f64; 2]]) -> Vec<[u32; 3]> {
    let area = (0..points.len())
        .map(|i| {
            let a = points[i];
            let b = points[(i + 1) % points.len()];
            a[0] * b[1] - b[0] * a[1]
        })
        .sum::<f64>();
    let mut ids: Vec<usize> = (0..points.len()).collect();
    if area < 0.0 {
        ids.reverse();
    }
    let mut triangles = Vec::new();
    let cross = |a: [f64; 2], b: [f64; 2], c: [f64; 2]| {
        (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])
    };
    while ids.len() > 3 {
        let mut ear = None;
        for i in 0..ids.len() {
            let a = ids[(i + ids.len() - 1) % ids.len()];
            let b = ids[i];
            let c = ids[(i + 1) % ids.len()];
            if cross(points[a], points[b], points[c]) <= 1e-10 {
                continue;
            }
            let inside = ids.iter().any(|&j| {
                j != a
                    && j != b
                    && j != c
                    && cross(points[a], points[b], points[j]) >= -1e-9
                    && cross(points[b], points[c], points[j]) >= -1e-9
                    && cross(points[c], points[a], points[j]) >= -1e-9
            });
            if !inside {
                ear = Some((i, [a as u32, b as u32, c as u32]));
                break;
            }
        }
        let (i, t) = ear.expect("simple non-self-intersecting field polygon");
        triangles.push(t);
        ids.remove(i);
    }
    if ids.len() == 3 {
        triangles.push([ids[0] as u32, ids[1] as u32, ids[2] as u32]);
    }
    triangles
}

pub(super) const SMALL_ARMOR_MM: [f64; 2] = [135.0, 125.0];

pub(super) fn armor_axes(r: &Robot, face: usize) -> (Vector<f64>, Vector<f64>, Vector<f64>, Vector<f64>) {
    if let Some(plates) = &r.private_armor {
        let [x,y,z,nx,ny,nz,roll] = plates[face];
        let normal = vector![nx,ny,nz].normalize();
        let horizontal = vector![-ny,nx,0.].normalize();
        let right = horizontal*roll.cos() + normal.cross(&horizontal)*roll.sin();
        return (vector![x,y,z],normal,right,normal.cross(&right));
    }
    let model = r.design_slot();
    let mut tilt = 15.0_f64.to_radians();
    let mut a = face as f64 * std::f64::consts::FRAC_PI_2;
    if model == 2773 && r.armor_hit_centers_m == league_plates(model) {
        // A234.glb ArmorMount local +X in chassis coordinates, in detector order.
        tilt = 0.266229118_f64.asin();
        a += [0., 0.000524934, 0., -0.000027776][face];
    }
    let (nx, ny) = (a.cos(), a.sin());
    let normal = vector![nx * tilt.cos(), ny * tilt.cos(), tilt.sin()];
    let distance = r.chassis_size_m[face % 2] / 2.0 - r.armor_inset_m + r.armor_mount_offset_m;
    let z = if face % 2 == 1 {
        r.armor_side_center_z_m.unwrap_or(r.armor_center_z_m)
    } else {
        r.armor_center_z_m
    };
    let center = match (r.armor_hit_centers_m, face % 2, r.armor_side_hit_center_m) {
        (Some(centers), _, _) => Vector::from(centers[face]),
        (_, 1, Some([reach, height])) => vector![nx * reach, ny * reach, height],
        _ => vector![nx * distance, ny * distance, z] + normal * r.armor_hit_face_offset_m,
    };
    let right = vector![-ny, nx, 0.0];
    let up = vector![-nx * tilt.sin(), -ny * tilt.sin(), tilt.cos()];
    if r.rmul.is_some() && model == 2735 && r.transform_progress > 0. {
        // ORIGIN: the end plates follow the deck. Each side carrier adds
        // its own rotation (scripts/tunnel_trio/origin.mjs) about Three +Z.
        let p = r.transform_progress;
        let angle = folding_infantry::pose(model, p)[2] - if face % 2 == 1 { 0.09 * p } else { 0. };
        let deck = UnitQuaternion::from_axis_angle(&Vector::y_axis(), -angle);
        return (center, deck * normal, deck * right, deck * up);
    }
    (center, normal, right, up)
}

pub(super) fn armor_point_mm(r: &Robot, face: usize, point: [f64; 3]) -> [f64; 2] {
    let (center, _, right, up) = armor_axes(r, face);
    let offset = q(r).inverse() * vector![point[0] - r.x, point[1] - r.y, point[2] - r.z] - center;
    // CourtScene maps (x,y,z) to (x,z,y), reversing handedness. Facing the plate,
    // increasing detector x on the player's screen points along negative sweep u.
    [SMALL_ARMOR_MM[0] / 2.0 - offset.dot(&right) * 1000.0,
     offset.dot(&up) * 1000.0 + SMALL_ARMOR_MM[1] / 2.0]
}

pub fn armor_hit(r: &Robot, origin: [f64; 3], delta: [f64; 3], radius: f64) -> Option<(f64, usize)> {
    if r.role == "aerial" {
        return None;
    }
    let rotation = q(r);
    let inverse = rotation.inverse();
    let p = inverse * vector![origin[0] - r.x, origin[1] - r.y, origin[2] - r.z];
    let v = inverse * vector![delta[0], delta[1], delta[2]];
    local_armor_hit(r, p, v, radius, 1., 0..4)
}

fn local_armor_hit(r: &Robot, p: Vector<f64>, v: Vector<f64>, radius: f64,
                   limit: f64, faces: std::ops::Range<usize>) -> Option<(f64, usize)> {
    let mut best = None;
    let width = if r.role == "hero" { 0.23 } else { SMALL_ARMOR_MM[0] / 1000.0 };
    // Figure 3-16: 111 × 96 mm active octagon, 101 × 86 mm between chamfers.
    let (hw, hh) = if r.private_armor.is_some() { (0.0555,0.048) }
        else { (width / 2., SMALL_ARMOR_MM[1] / 2000.) };
    for face in faces {
        let (center, normal, right, up) = armor_axes(r, face);
        let approach = v.dot(&normal);
        if approach >= -1e-10 {
            continue;
        }
        let plane = (center - p).dot(&normal) / approach;
        let mut t = (plane + radius / approach).max(0.);
        if plane < 0. || t > limit {
            continue;
        }
        let offset = p + v * t - center;
        let horizontal = offset.dot(&right);
        let vertical = offset.dot(&up);
        if r.private_armor.is_some() && horizontal.abs()+vertical.abs()>hw+hh-0.005
            || horizontal.abs() > hw || vertical.abs() > hh {
            if radius == 0. { continue; }
            // Sweep the sphere against the finite rectangle. Only the rim
            // needs a rounded shape cast. Stop at the plane to exclude backs.
            let end = plane.min(limit);
            let du = v.dot(&right);
            let dv = v.dot(&up);
            if horizontal.abs() > hw + radius + du.abs() * (end - t)
                || vertical.abs() > hh + radius + dv.abs() * (end - t) { continue; }
            let ray = Ray::new(point![horizontal, vertical, offset.dot(&normal)], vector![du, dv, approach]);
            if r.private_armor.is_some() {
                // Sweep the sphere against each edge segment, including its endpoints.
                let vertices = [(hw-0.005,hh),(hw,hh-0.005),(hw,-hh+0.005),(hw-0.005,-hh),
                    (-hw+0.005,-hh),(-hw,-hh+0.005),(-hw,hh-0.005),(-hw+0.005,hh)];
                let vertex = |i: usize| point![vertices[i%8].0,vertices[i%8].1,0.];
                let Some(dt) = (0..8).filter_map(|i|
                    Capsule::new(vertex(i),vertex(i+1),radius).cast_local_ray(&ray,end-t,true)
                ).min_by(f64::total_cmp) else { continue };
                t += dt;
            } else {
            let rim = rapier3d::parry::shape::RoundCuboid {
                inner_shape: Cuboid::new(vector![hw, hh, 0.]), border_radius: radius,
            };
            let Some(dt) = rim.cast_local_ray(&ray, end - t, true) else { continue };
            t += dt;
            }
        }
        if best.map(|(time, _)| t < time).unwrap_or(true) {
            best = Some((t, face));
        }
    }
    best
}

pub fn armor_normal(r: &Robot, face: usize) -> Vector<f64> {
    q(r) * armor_axes(r, face).1
}
pub fn face_at_point(r: &Robot, point: [f64; 3]) -> usize {
    let local = q(r).inverse() * vector![point[0] - r.x, point[1] - r.y, point[2] - r.z];
    (local.y.atan2(local.x).rem_euclid(std::f64::consts::TAU) / std::f64::consts::FRAC_PI_2).round()
        as usize
        % 4
}

// TDT. F979–991 roll keyframes and mesh envelope, in SI units.
// 0.4 s at 120 Hz. The first third includes the complete head travel before it parks.
fn tdt_smooth(p: f64) -> f64 {
    let t = p.clamp(0.,1.);
    t*t*(3.-2.*t)
}
fn tdt_roll(progress: f64) -> f64 {
    let knots = [0.,0.23,0.44,0.55,0.67,0.78,1.];
    let u = progress*6.;
    let j = (u as usize).min(5);
    // The rig rolls towards -Z in Three. Engine (x,y,z) = Three (x,z,y),
    // so this axial rotation has the opposite sign. Keep the bore on GunPitch.
    std::f64::consts::FRAC_PI_2 * tdt_smooth(knots[j]+(knots[j+1]-knots[j])*(u-j as f64))
}
fn tdt_height(progress: f64) -> f64 {
    const HEIGHT: [f64;49] = include!("tdt_envelope.in");
    HEIGHT[((progress*48.).round() as usize).min(48)]
}
// Simulation tuning shared with the five-second gallery motion. The large
// stage closes the pointing error with a 200 ms time constant, immediately
// taking any travel beyond the small stage's working arc. Fold poses come last.
fn sentry_trim(error: f64, a234: bool) -> f64 {
    let limit = if a234 { 10_f64.to_radians() } else { 0.16 };
    (error.sin().atan2(error.cos()) * (-PHYSICS_DT / 0.2).exp()).clamp(-limit, limit)
}
fn tdt_yaw(r:&Robot, track:f64) -> (UnitQuaternion<f64>, f64) {
    let a = r.aim-r.heading;
    let yaw = a.sin().atan2(a.cos());
    let residual = r.aim - r.tdt_major_yaw.unwrap_or(r.aim);
    let fine = residual.sin().atan2(residual.cos());
    let major = UnitQuaternion::from_axis_angle(&Vector::z_axis(),(yaw-fine)*track);
    (major, fine)
}
pub(super) fn tdt_eye(r:&Robot) -> [f64;3] {
    // Match frontend/src/tdt.ts in field axes. The VT03 is rigid on major yaw.
    let (major, _) = tdt_yaw(r, 1.-tdt_smooth(r.transform_progress/0.33));
    let offset = vector![0.0565, -0.220, 0.207];
    (vector![r.x,r.y,r.z] + q(r)*major*offset).into()
}
fn tdt_head(r:&Robot) -> (Vector<f64>,UnitQuaternion<f64>) {
    let p = r.transform_progress;
    let d = std::f64::consts::PI/180.;
    let track = 1.-tdt_smooth(p/0.33);
    let (major, fine) = tdt_yaw(r, track);
    let roll = UnitQuaternion::from_axis_angle(&Vector::x_axis(),tdt_roll(p));
    let trim = UnitQuaternion::from_axis_angle(&Vector::z_axis(),fine*track+13.*d*tdt_smooth((p-0.22)/0.68));
    let elevation = -10.*d+(r.pitch.clamp(-10.*d,35.*d)+10.*d)*track;
    let head = q(r)*major*roll*trim*UnitQuaternion::from_axis_angle(&Vector::y_axis(),-elevation);
    let pivot = vector![r.x,r.y,r.z] + q(r)*vector![0.,0.,0.186]
        + q(r)*major*roll*vector![0.136,0.,0.176];
    (pivot,head)
}
fn tdt_muzzle(r:&Robot) -> ([f64;3],[f64;3]) {
    let (pivot,head)=tdt_head(r);
    ((pivot+head*vector![r.muzzle_reach_m,0.,0.010]).into(),(head*Vector::x()).into())
}

// Posed optical datums from groundOptics.ts. The camera used for armour
// detection can be mounted on a different joint from the video transmitter.
pub(super) fn assist_lens(r:&Robot)->Option<(Vector<f64>,UnitQuaternion<f64>)> {
    let slot=r.design_slot();
    if matches!(slot,2711|2712)&&!matches!(r.launcher.as_str(),"installed"|"fitted"){return None;}
    if let Some(pose)=r.private_mounts.as_ref().and_then(|m|m.aim(r)){return Some(pose);}
    if folding_infantry::sampled(slot) {return Some(folding_infantry::assist_lens(r));}
    let base=vector![r.x,r.y,r.z];
    let body=q(r);
    let yaw=r.aim-r.heading;
    let pan=body*UnitQuaternion::from_axis_angle(&Vector::z_axis(),yaw);
    let head=pan*UnitQuaternion::from_axis_angle(&Vector::y_axis(),-r.pitch);
    let eye=match slot {
        2774=>{
            let (pivot,axis)=tdt_head(r);
            return Some((pivot+axis*vector![0.155,0.,-0.029],axis));
        }
        2733=>{
            let x=0.0002+0.125*(r.transform_progress*OMNI_TUNNEL_TRAVEL).sin();
            base+pan*vector![x,0.,r.muzzle_height_m]+head*vector![0.181613,-0.06477,0.04165]
        }
        305|2771=>{
            let height=if slot==305 {0.4775} else {0.4775-0.044712852777499965};
            base+pan*vector![-0.003,-0.00017,height]+head*vector![0.0644,0.,0.101]
        }
        2773=>{
            let lead=(5.*r.transform_progress).min(1.);
            let minor=r.a234_trim_yaw.unwrap_or_default()*(1.-lead)+10_f64.to_radians()*lead;
            let major=body*UnitQuaternion::from_axis_angle(&Vector::z_axis(),yaw-minor);
            base+body*vector![0.0001,0.,0.]+major*vector![0.030,0.,0.]
                +pan*vector![0.113*a234_fold(r.transform_progress).sin(),0.,r.muzzle_height_m]
                +head*vector![0.20618,-0.0629,0.0037]
        }
        2711 | 2712 => {
            if !matches!(r.launcher.as_str(), "installed" | "fitted") {return None;}
            let (origin, rotation) = if slot == 2712 {
                r.dual_launcher.as_ref()?.launcher_pose(r)
            } else {
                (Vector::from(muzzle(r).0) - head * vector![0.304,0.,0.], head)
            };
            // HCLauncher local lens centre, see heavyCamera.ts (+Y up in Three).
            return Some((origin + rotation * vector![0.282,0.,-0.055], rotation));
        }
        _=>return None,
    };
    Some((eye,head))
}

// A234 test sequence. First move the side feed clear of the lidar bracket,
// then swing the arm forward while the upper joint keeps the barrel level.
fn a234_fold(progress: f64) -> f64 {
    78_f64.to_radians() * ((progress - 0.2) / 0.8).clamp(0.0, 1.0)
}

pub(super) fn sight_direction(r: &Robot) -> [f64; 3] {
    if folding_infantry::sampled(r.design_slot()) {return folding_infantry::muzzle(r).1;}
    let yaw = r.aim - r.heading;
    if r.design_slot()==2774 {
        return (q(r)*vector![yaw.cos(), yaw.sin(), 0.]).into();
    }
    let local = vector![
        yaw.cos() * r.pitch.cos(),
        yaw.sin() * r.pitch.cos(),
        r.pitch.sin()
    ];
    (q(r) * local).into()
}

// H01 shoulder datum, upper link, and connector + SM11. Keep the same
// rearward arm solution in the posed model and the ballistic search.
pub const H01_PIVOT: [f64; 3] = [-0.006925217205, 0., 0.39647455];
pub fn h01_muzzle_offset(pitch: f64) -> (f64, f64) {
    let root = (120_f64.to_radians() + pitch).min(155_f64.to_radians());
    (0.300 * root.cos() + 0.422 * pitch.cos(), 0.300 * root.sin() + 0.422 * pitch.sin())
}

pub fn muzzle(r: &Robot) -> ([f64; 3], [f64; 3]) {
    if let Some(out)=r.private_mounts.as_ref().and_then(|m|m.muzzle(r)){return out;}
    if folding_infantry::sampled(r.design_slot()) {return folding_infantry::muzzle(r);}
    if r.design_slot() == 2774 { return tdt_muzzle(r); }
    if let Some(mount) = &r.dual_launcher {
        return mount.muzzle(r);
    }
    let yaw = r.aim - r.heading;
    let direction = Vector::from(sight_direction(r));
    let pivot = q(r) * vector![0.0, 0.0, r.muzzle_height_m];
    let origin = if r.design_slot() == 2711 {
        let (reach, rise) = h01_muzzle_offset(r.pitch);
        vector![r.x,r.y,r.z] + q(r) * (Vector::from(H01_PIVOT)
            + vector![reach * yaw.cos(), reach * yaw.sin(), rise])
    } else if r.design_slot() == 2733 {
        // The SM01 outlet centre is 219.326 mm forward of the pitch axis and 8.867 mm off-axis.
        let reach = 0.0002 + 0.125 * (r.transform_progress * OMNI_TUNNEL_TRAVEL).sin();
        let offset = vector![reach*yaw.cos()+0.008866534*yaw.sin(), reach*yaw.sin()-0.008866534*yaw.cos(), r.muzzle_height_m];
        vector![r.x,r.y,r.z]+q(r)*offset+direction*(r.muzzle_reach_m-0.0002)
    } else if r.design_slot() == 2773 {
        let lead = (5.0 * r.transform_progress).min(1.0);
        let minor = r.a234_trim_yaw.unwrap_or_default() * (1.0-lead) + 10_f64.to_radians()*lead;
        let major = yaw - minor;
        let reach = 0.113 * a234_fold(r.transform_progress).sin() + 0.00005 * r.pitch.sin();
        let offset = vector![
            0.0001 + 0.030*major.cos() + reach*yaw.cos() - 0.0139*yaw.sin(),
            0.030*major.sin() + reach*yaw.sin() + 0.0139*yaw.cos(),
            r.muzzle_height_m - 0.00005 * r.pitch.cos()
        ];
        vector![r.x,r.y,r.z] + q(r)*offset + direction*r.muzzle_reach_m
    } else { vector![r.x, r.y, r.z] + pivot + direction * r.muzzle_reach_m };
    (
        [origin.x, origin.y, origin.z],
        [direction.x, direction.y, direction.z],
    )
}

#[test]
fn rmul_field_solids_and_clearances() {
    let conf = config();
    let court = &conf.maps[RMUL_MAP];
    let world = PhysicsWorld::new(court, &[], &conf.robot_designs);
    assert!(world.base_columns.is_empty() && world.base_covers.is_empty());
    assert!(world.rune_rotor.is_none());
    for mirror in [false, true] {
        let cast = |x, y, z, dx: f64, dz| {
            let start = if mirror { [12.0 - x, 8.0 - y, z] } else { [x, y, z] };
            world.field_contact(start, [if mirror { -dx } else { dx }, 0.0, dz], 0., false)
                .map(|(t, _)| t)
        };
        for (x, y, z) in [
            (0.375, 0.225, 0.4), (1.25, 1.0, 0.003), (1.9, 4.1, 0.0),
            (3.5, 3.2, 0.2012), (2.6, 3.2, 0.2), (4.4, 3.2, 0.4),
            (3.5, 0.54, 0.27), (3.5, 0.03, 0.24), (3.5, 1.05, 0.24), (6.0, 4.0, 0.01),
        ] {
            let actual = 0.8 - cast(x, y, 0.8, 0.0, -1.0).unwrap();
            assert!((actual - z).abs() < 1e-7, "RMUL ({x},{y}) {actual} != {z}");
        }
        // Shots clear the passage under the plate and at a height above it.
        assert!(cast(2.4, 0.54, 0.249, 2.2, 0.0).is_none());
        assert!(cast(2.4, 0.54, 0.271, 2.2, 0.0).is_none());
        assert!((cast(2.4, 0.54, 0.26, 2.2, 0.0).unwrap() * 2.2 - 0.925).abs() < 1e-7);
        assert!((cast(3.5, 0.54, 0.1, 0.0, 1.0).unwrap() - 0.15).abs() < 1e-7);
        assert!((cast(0.5, 3.2, 0.18, -1.0, 0.0).unwrap() - 0.5).abs() < 1e-7);
        assert!(cast(0.5, 3.2, 0.41, -1.0, 0.0).is_none());
    }
}

#[test]
fn player_deck_rays_at_tick_1201() {
    let conf = config();
    let court = &conf.maps["rmuc2027"];
    let mut world = PhysicsWorld::new(court, &[], &conf.robot_designs);
    assert_eq!(world.deck_handles.len(), 5);
    let hit = |w: &PhysicsWorld, x, y| {
        let ray = Ray::new(point![x, y, 0.6], vector![0.0, 0.0, -1.0]);
        0.6 - w.queries.cast_ray(&w.bodies, &w.colliders, &ray, 1.0, true,
            QueryFilter::only_fixed()).unwrap().1
    };
    let probes = [(17.060797884915, 7.685925994963, 0.4299112045665),
                  (17.404772330352, 7.960274511851, 0.4338399249562)];
    for (x, y, z) in probes { assert!((hit(&world, x, y) - z).abs() < 1e-7); }
    world.align_player_deck(court);
    for (x, y, _) in probes {
        for (px, py) in [(x, y), (28.0-x, 15.0-y), (x, 7.5)] {
            assert!((hit(&world, px, py) - height_at(court, px, py)).abs() < 1e-7);
        }
    }
}

#[test]
fn player_drive_tests_hulls_slide_but_still_collide() {
    // Same real 2771 pair, same closing and tangential speeds, only
    // change the player contact model. Keep tyres clear of the floor.
    for player in [false,true] {
        let mut m=Engine::new(42,420.,"rmuc2027").unwrap();
        let mut robots:Vec<_>=m.robots.drain(..).filter(|r|r.slot==7).collect();
        assert_eq!(robots.len(),2);
        for (i,r) in robots.iter_mut().enumerate() {
            r.x=14.;r.y=7.+i as f64*0.58;r.z=3.;
            r.heading=0.;r.quaternion=[0.,0.,0.,1.];
        }
        let mut w=PhysicsWorld::new(&m.court,&robots,&config().robot_designs);
        if player { w.enable_player_drive(&mut robots); }
        let a=w.handles[0];let b=w.handles[1];
        w.bodies[a].set_linvel(vector![1.,1.,0.],true);
        w.bodies[b].set_linvel(vector![0.,-1.,0.],true);
        let mut active=false;
        for _ in 0..3 {
            w.pipeline.step(&Vector::zeros(),&w.parameters,&mut w.islands,&mut w.broad,&mut w.narrow,
                &mut w.bodies,&mut w.colliders,&mut w.joints,&mut w.multibody,&mut w.ccd,
                Some(&mut w.queries),&PlayerContacts(&w.hulls),&());
            for pair in w.narrow.contact_pairs() {
                if !w.hulls.contains(&pair.collider1)||!w.hulls.contains(&pair.collider2){continue;}
                for face in &pair.manifolds {
                    for c in &face.data.solver_contacts {
                        active=true;
                        assert_eq!(c.friction==0.,player);
                    }
                }
            }
        }
        eprintln!("player {player} contact {active} velocity {:?}", w.bodies[b].linvel());
        assert!(active && w.bodies[b].linvel().y > -1.);
    }
}
#[cfg(test)]
#[path = "player_terrain_tests.rs"]
mod player_terrain_tests;
#[cfg(test)]
#[path = "contact_tests.rs"]
mod contact_tests;
