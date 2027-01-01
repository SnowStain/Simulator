//! Released serial hips. The gas spring opens the knee, but cannot lock
//! the angle of the leg to the chassis. Rapier integrates the trunk.
use super::*;

struct Linkage {
    pivot: Point<f64>,
    axle_y: [f64; 2],
    radius: f64,
    swing: f64,
    span: f64,
}

impl Linkage {
    fn new(r: &Robot, d: &Value) -> Self {
        if r.design_slot() == 2735 {
            // Same deck pivot and fold samples as scripts/tunnel_trio/origin.mjs.
            let a = folding_infantry::pose(2735, r.transform_progress);
            let deck = Isometry::new(vector![0., 0., a[1]], Vector::y() * -a[2]);
            let pivot = deck * point![-0.014, 0., 0.010];
            let radius = n(d, "wheel_radius_m");
            let dx = pivot.x - a[4];
            let dz = pivot.z - radius;
            Self { pivot, axle_y: [-a[6], a[6]], radius, swing: dx.atan2(dz), span: dx.hypot(dz) }
        } else {
            let radius = n(d, "wheel_radius_m");
            Self {
                pivot: point![0., 0., n(d, "hip_height_m")],
                // Wheel_1 and Wheel_0 are not symmetric on the CAD chassis.
                axle_y: [-0.22355, 0.22235],
                radius,
                swing: 0.,
                span: n(d, "leg_nominal_m"),
            }
        }
    }
    fn hip(&self, body: &RigidBody, k: usize) -> Point<f64> {
        body.position() * point![self.pivot.x, self.axle_y[k], self.pivot.z]
    }
    fn arm(&self, angle: f64, length: f64) -> Vector<f64> {
        vector![-angle.sin(), 0., -angle.cos()] * length
    }
}

pub(super) fn release(r: &mut Robot, d: &Value) -> ColliderBuilder {
    if r.design_slot() == 2735 {
        // On the tunnel track the snapshot's live suspension reading is
        // relative to the standing pose. Start at the displayed wheel centres.
        let link = Linkage::new(r, d);
        let rest = n(d, "hip_height_m") - link.radius;
        for l in &mut r.legs {
            *l = link.span + (*l - rest) * (1. - r.transform_progress);
        }
        folding_infantry::released_origin(r.transform_progress)
    } else {
        PhysicsWorld::leg_hull(d, None, 0.)
    }
}

// Return to the standing coordinate frame without moving the physical deck
// or either hip. A frozen tunnel sample uses a different origin and pitch.
pub(super) fn unfold_frame(r: &mut Robot, d: &Value) {
    let a = folding_infantry::pose(2735, r.transform_progress);
    let standing = folding_infantry::pose(2735, 0.);
    let deck = q(r) * UnitQuaternion::from_axis_angle(&Vector::y_axis(), -a[2]);
    let shift = q(r) * Vector::z() * a[1] - deck * Vector::z() * standing[1];
    r.x += shift.x;
    r.y += shift.y;
    r.z += shift.z;
    r.hip_angle = Some(r.hip_angle.unwrap_or_default() + Linkage::new(r, d).swing + a[2]);
    let rot = deck.quaternion();
    r.quaternion = [rot.i, rot.j, rot.k, rot.w];
    r.upright = (deck * Vector::z()).z;
    r.transform_progress = 0.;
    r.crouched = false;
    r.armor_hit_centers_m = Some(folding_infantry::plates(2735, 0.));
    r.muzzle_height_m = standing[3];
}

// Only compression of a grounded linkage transmits a passive load. A free
// hip transmits no holding torque and spring work does not drain the battery.
pub(super) fn support(body: &mut RigidBody, court: &Court, r: &mut Robot, d: &Value) {
    let link = Linkage::new(r, d);
    let angle = link.swing + r.hip_angle.unwrap_or_default();
    let ratio = n(d, "leg_passive_ratio");
    if r.grounded && r.design_slot()==2735 {
        // Opposed caster pairs dissipate rocking through the passive
        // dampers. Project the two vertical velocities about the deck centre.
        let spin=body.rotation().inverse()*body.angvel();
        let damping=4.*n(d,"leg_damping_nspm")*ratio;
        let loss=vector![0.103_f64.powi(2)*spin.x,0.235_f64.powi(2)*spin.y,0.];
        body.add_torque(body.rotation()*loss*(-damping),true);
    }
    let axis = body.rotation() * vector![angle.sin(), 0., angle.cos()];
    r.wheel_loads_n = [0.; 4];
    for k in 0..2 {
        let hip = link.hip(body, k);
        let hub = hip - axis * r.legs[k];
        if axis.z <= 0. || hub.z - link.radius > height_at(court, hub.x, hub.y) + 1e-6 {
            continue;
        }
        let compression = (n(d, "leg_max_m") - r.legs[k]).max(0.);
        let speed = body.velocity_at_point(&hip).z * axis.z;
        let load = ratio * axis.z * (n(d, "leg_stiffness_npm") * compression
            - n(d, "leg_damping_nspm") * speed).max(0.);
        let v = body.velocity_at_point(&hip);
        let planar = vector![v.x,v.y,0.];
        // Resist back-driving at the rolling patch. Limit drag to avoid
        // changing velocity sign during a single physics step.
        let drag = (load*n(d,"coast_friction")).min(0.5*r.mass_kg*planar.norm()/PHYSICS_DT);
        let patch = hub - Vector::z()*link.radius;
        body.add_force_at_point(Vector::z() * load, hip, true);
        body.add_force_at_point(-planar.try_normalize(1e-8).unwrap_or_default()*drag, patch, true);
        r.wheel_loads_n[k] = load;
    }
    r.grounded = r.wheel_loads_n.iter().any(|&load| load > 0.);
}

// Solve the massless linkage against the *new* hip height. Keep the wheel
// on its rolling arc as the knee opens, never lift the trunk to fit the leg.
pub(super) fn settle(body: &RigidBody, court: &Court, r: &mut Robot, d: &Value) -> bool {
    let link = Linkage::new(r, d);
    let up = body.rotation().inverse() * Vector::z();
    let plane = up.x.hypot(up.z);
    let old = link.swing + r.hip_angle.unwrap_or_default();
    let vertical = up.x.atan2(up.z);
    let vertical = old + (vertical-old).sin().atan2((vertical-old).cos());
    // Keep the existing unpowered extension rate. On impact, the descending
    // pivot also drives the free hinge at a tangential speed up to the drop
    // speed. A motor speed cap alone would fold the crank through the floor.
    let travel = n(d, "leg_speed_mps") * PHYSICS_DT;
    let drop_speed = (-body.linvel().z).max(0.);
    let radius = r.legs[0].max(r.legs[1]);
    let limit = (n(d, "hip_speed_rad_s") + drop_speed / radius) * PHYSICS_DT;
    let stop = n(d, "leg_min_m") - 0.01;
    let free = r.legs.map(|l| if r.powered {
        (l - travel).max(stop)
    } else {
        (l + 3. * travel).min(n(d, "leg_max_m"))
    });
    let mut swing = old;
    let mut lengths = free;
    if plane > 1e-6 {
        // Both hips share an angle. Resolve each knee independently on a
        // cross-slope. Re-evaluate the ground at the rolled wheel positions.
        for _ in 0..3 {
            let clear: [f64; 2] = std::array::from_fn(|k| {
                let hip = link.hip(body, k);
                let hub = hip + body.rotation() * link.arm(swing, lengths[k]);
                (hip.z - height_at(court, hub.x, hub.y)) / plane - link.radius
            });
            let contact = |drop: f64, l: f64| vertical + (drop / l).clamp(-1., 1.).acos();
            let target = contact(clear[0], free[0]).max(contact(clear[1], free[1]));
            // If an impact exhausts compression, the floor back-drives the
            // hinge faster than the free swing rate at the mechanical stop.
            let clearance = clear[0].min(clear[1]);
            // Near a side fall the projected vertical can reverse. A stop
            // behind the hip must not command another full turn each tick.
            let nearest = |a:f64| old + (a-old).sin().atan2((a-old).cos());
            swing = approach(old, nearest(target), limit);
            if clearance < stop && r.upright > 0.8 {
                swing = swing.max(nearest(contact(clearance, stop)));
            }
            let down = (swing - vertical).cos();
            for k in 0..2 {
                // At full extension cos(acos(x)) may put the hub a few
                // ulps below the floor. Keep the exact unloaded length
                // unless there is measurable compression along the leg.
                lengths[k] = if down > 1e-6 && clear[k] < free[k] * down - 1e-12 {
                    (clear[k] / down).clamp(stop, free[k])
                } else { free[k] };
            }
        }
    }
    for k in 0..2 {
        let roll = link.arm(swing, lengths[k]).x - link.arm(old, r.legs[k]).x;
        let speed = body.velocity_at_point(&link.hip(body, k)).dot(&(body.rotation() * Vector::x()));
        r.wheel_angular_velocity[k] = (speed + roll / PHYSICS_DT) / link.radius;
    }
    r.hip_angle = Some(swing - link.swing);
    r.legs = lengths;
    r.suspension = [lengths[0], lengths[1], lengths[0], lengths[1]];
    (swing - vertical).abs() > 1e-4
}
