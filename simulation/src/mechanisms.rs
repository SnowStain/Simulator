//! Moving contacts follow joint-local cells sampled from player assets.
//! Three's X,Z,Y permutation reverses rotation handedness in the bake.
use super::*;
use std::sync::OnceLock;
#[path = "articulation.rs"]
mod articulation;

#[derive(serde::Deserialize)]
struct Profile {
    chassis_kg: f64,
    gimbal_kg: f64,
    tree: Vec<articulation::Segment>,
    #[serde(default)]
    air_tree: Vec<articulation::Segment>,
    id: u32,
    alt: bool,
    head: Vec<[i32; 6]>,
    base: Vec<[i32; 6]>,
    link: Vec<[i32; 6]>,
    track: Vec<[[f64; 7]; 3]>,
    leg: Vec<f64>,
    rotors: Vec<[f64; 3]>,
}
fn profiles() -> &'static [Profile] {
    static TABLE: OnceLock<Vec<Profile>> = OnceLock::new();
    TABLE.get_or_init(|| {
        serde_json::from_str(include_str!("mechanical_profiles.json"))
            .expect("mechanical profile bake")
    })
}
pub(super) fn rotor_arm(slot: u32) -> f64 {
    let p = profiles()
        .iter()
        .find(|p| p.id == slot)
        .expect("hangar profile");
    p.rotors[0][0].abs()
}
fn profile(r: &Robot) -> Option<&'static Profile> {
    let alt = (matches!(r.design_slot(), 305 | 2771) && r.friction_wheels == Some(3))
        || (r.design_slot()==2736 && folding_infantry::geometry_slot(r)==2775);
    profiles()
        .iter()
        .find(|p| p.id == r.design_slot() && p.alt == alt)
}
fn cells(rows: &[[i32; 6]]) -> SharedShape {
    SharedShape::compound(
        rows.iter()
            .map(|b| {
                let lo = vector![b[0] as f64, b[1] as f64, b[2] as f64] * 0.0001;
                let hi = vector![b[3] as f64, b[4] as f64, b[5] as f64] * 0.0001;
                let e = ((hi - lo) * 0.5).map(|v| v.max(0.00005));
                (
                    Isometry::translation(
                        (hi.x + lo.x) * 0.5,
                        (hi.y + lo.y) * 0.5,
                        (hi.z + lo.z) * 0.5,
                    ),
                    SharedShape::cuboid(e.x, e.y, e.z),
                )
            })
            .collect(),
    )
}
fn frame(row: [f64; 7]) -> Isometry<f64> {
    Isometry::from_parts(
        vector![row[0], row[1], row[2]].into(),
        UnitQuaternion::new_normalize(Quaternion::new(row[6], row[3], row[4], row[5])),
    )
}
impl Profile {
    fn poses(&self, r: &Robot, progress: f64) -> [Isometry<f64>; 3] {
        let yaw = r.aim - r.heading;
        let pan = UnitQuaternion::from_axis_angle(&Vector::z_axis(), yaw);
        let pitch = UnitQuaternion::from_axis_angle(&Vector::y_axis(), -r.pitch);
        let body = Isometry::from_parts(vector![r.x, r.y, r.z].into(), q(r));
        if matches!(self.id, 2711 | 2712) {
            let (p, rot) = if let Some(m) = &r.dual_launcher {
                m.launcher_pose(r)
            } else {
                let rot = q(r) * pan * pitch;
                (
                    Vector::from(muzzle(r).0) - rot * vector![0.422, 0., 0.],
                    rot,
                )
            };
            return [body.inverse() * Isometry::from_parts(p.into(), rot); 3];
        }
        let t = progress.clamp(0., 1.) * (self.track.len() - 1) as f64;
        let j = t.floor() as usize;
        let mut poses: [Isometry<f64>; 3] = std::array::from_fn(|k| {
            let a = frame(self.track[j][k]);
            let b = frame(self.track[(j + 1).min(self.track.len() - 1)][k]);
            a.lerp_slerp(&b, t - j as f64)
        });
        let travel = if matches!(self.id, 2734 | 2735) {
            1. - progress
        } else if folding_infantry::sampled(self.id) {
            (1. - progress / folding_infantry::alignment()).clamp(0., 1.)
        } else {
            1.
        };
        let angle = if self.id == 2733 && progress > 0. {
            0.
        } else {
            yaw.sin().atan2(yaw.cos()) * travel
        };
        let major = match self.id {
            2774 => tdt_yaw(r, 1. - tdt_smooth(progress / 0.33)).0,
            2773 => UnitQuaternion::from_axis_angle(
                &Vector::z_axis(),
                angle - r.a234_trim_yaw.unwrap_or(0.) * (1. - 5. * progress).max(0.),
            ),
            2775 => UnitQuaternion::from_axis_angle(
                &Vector::z_axis(),
                angle
                    - r.taurus_trim_yaw
                        .unwrap_or(angle.sin() * std::f64::consts::PI / 18.),
            ),
            _ => UnitQuaternion::from_axis_angle(&Vector::z_axis(), angle),
        };
        let rest = poses[0];
        poses[0].rotation *= major;
        let spin = poses[0] * rest.inverse();
        poses[2] = spin * poses[2];
        poses[1] = spin * poses[1];
        if self.id == 2733 {
            poses[1].rotation = pan * pitch;
        } else {
            poses[1].rotation *=
                UnitQuaternion::from_axis_angle(&Vector::y_axis(), -r.pitch * travel);
        }
        if self.id == 2773 {
            let minor = r.a234_trim_yaw.unwrap_or(0.) * (1. - progress * 5.).max(0.);
            let pivot = poses[0] * Point::new(0.030, 0., 0.);
            let delta = Isometry::rotation_wrt_point(
                UnitQuaternion::from_axis_angle(&Vector::z_axis(), minor),
                pivot,
            );
            poses[1] = delta * poses[1];
            poses[2] = delta * poses[2];
        }
        if progress == r.transform_progress {
            let exact = if self.id == 2774 {
                Some(tdt_head(r))
            } else if folding_infantry::sampled(self.id) {
                Some(folding_infantry::contact_frame(r))
            } else {
                None
            };
            if let Some((pos, rot)) = exact {
                poses[1] = body.inverse() * Isometry::from_parts(pos.into(), rot);
            }
        }
        poses
    }
}

#[derive(Default)]
pub(super) struct Rig {
    assembly: Option<Box<articulation::Assembly>>,
    aircraft: Vec<articulation::Assembly>,
    profile: Option<&'static Profile>,
    pub(super) moving: [Option<ColliderHandle>; 3],
    links: [Option<ColliderHandle>; 4],
    pub(super) wheels: [Option<ColliderHandle>; 4],
    pub(super) blocked: bool,
    pub(super) inertia: [f64; 2],
}
fn mount(
    set: &mut ColliderSet,
    bodies: &mut RigidBodySet,
    h: RigidBodyHandle,
    shape: SharedShape,
    local: Isometry<f64>,
    friction: f64,
) -> ColliderHandle {
    let c = ColliderBuilder::new(shape)
        .position(local)
        .density(0.)
        .friction(friction)
        .collision_groups(InteractionGroups::default())
        .active_events(ActiveEvents::CONTACT_FORCE_EVENTS)
        .contact_force_event_threshold(0.01 / PHYSICS_DT)
        .build();
    set.insert_with_parent(c, h, bodies)
}
fn installed(r: &Robot) -> bool {
    r.role != "heavy" || matches!(r.launcher.as_str(), "fitted" | "installed")
}
fn moving_groups() -> InteractionGroups {
    InteractionGroups::new(Group::GROUP_4, Group::GROUP_1 | Group::GROUP_4)
}
impl Rig {
    // Equivalent head mass distributed over occupied cells. Axes are the
    // turntable Z and the local pitch Y, including the parallel-axis term.
    fn inertia(p: &Profile) -> [f64; 2] {
        let mass = match p.id {
            2711 | 2712 => 3. * 0.120,
            2774 => 3. * 0.120 * (20_f64 / 35.).powi(2),
            305 | 2771 if p.alt => 3. * 0.120 * (20_f64 / 35.).powi(2),
            _ => 2. * 0.120,
        };
        let mut out = [0.; 2];
        let mut volume = 0.;
        let pivot = frame(p.track[0][0]).inverse() * frame(p.track[0][1]);
        for row in &p.head {
            let dims: [f64; 3] =
                std::array::from_fn(|i| (row[i + 3] - row[i]).max(1) as f64 * 0.0001);
            let pos = Point::new(
                (row[0] + row[3]) as f64,
                (row[1] + row[4]) as f64,
                (row[2] + row[5]) as f64,
            ) * 0.00005;
            // On split yaw mounts the fast trim axis runs through the head.
            let yaw = if matches!(p.id, 2773 | 2774 | 2775) {
                pos
            } else {
                pivot * pos
            };
            let [x, y, z] = dims;
            let v = x * y * z;
            volume += v;
            out[0] += v * (yaw.x * yaw.x + yaw.y * yaw.y + (x * x + y * y) / 12.);
            out[1] += v * (pos.x * pos.x + pos.z * pos.z + (x * x + z * z) / 12.);
        }
        out.map(|v| v * mass / volume)
    }
    // Virtual work for the two driven branches. Both motors see the
    // same knee moment with opposite signs for a pure axial load.
    pub(super) fn lever(&self, length: f64) -> Option<f64> {
        let p = self.profile?;
        if p.leg.is_empty() {
            return None;
        }
        let (a, b) = (p.leg[0], p.leg[1]);
        let l = length.clamp((a - b).abs() + 0.002, a + b - 0.002);
        let x = (a * a + l * l - b * b) / (2. * l);
        Some((a * a - x * x).max(0.).sqrt())
    }
    pub(super) fn attach(w: &mut PhysicsWorld, i: usize, r: &Robot) -> Self {
        let Some(p) = profile(r) else {
            return Self::default();
        };
        if !p.rotors.is_empty() {
            return Self::default();
        }
        let h = w.handles[i];
        let mut rig = Self {
            profile: Some(p),
            inertia: Self::inertia(p),
            ..Default::default()
        };
        let poses = p.poses(r, r.transform_progress);
        for (k, b) in [&p.base, &p.head, &p.link].into_iter().enumerate() {
            if b.is_empty() {
                continue;
            }
            let id = mount(&mut w.colliders, &mut w.bodies, h, cells(b), poses[k], 0.55);
            w.colliders[id].set_enabled(installed(r));
            rig.moving[k] = Some(id);
        }
        let d = &w.designs[i];
        let radius = n(d, "wheel_radius_m");
        let width = n(d, "wheel_width_m");
        let two = !p.leg.is_empty();
        for k in 0..if two { 2 } else { 4 } {
            let y = if k % 2 == 0 { -0.5 } else { 0.5 };
            let x = if k < 2 { -0.5 } else { 0.5 };
            let pos = Isometry::translation(x * n(d, "wheelbase_m"), y * n(d, "track_m"), radius);
            // Suspension carries the vertical load. Recess the sidewall by the
            // contact prediction margin so it cannot carry the car on level ground.
            let inset = w.parameters.prediction_distance().max(0.003);
            let tyre = SharedShape::round_cylinder(width * 0.5 - inset, radius - 2. * inset, inset);
            rig.wheels[k] = Some(mount(&mut w.colliders, &mut w.bodies, h, tyre, pos, 0.));
            if two {
                for j in 0..2 {
                    // The knee and return link extend past the shank pivot.
                    // Dimensions in the 305 CAD frame, scaled for ORIGIN.
                    let scale = p.leg[0] / 0.21;
                    let rad = 0.031 * scale;
                    let half = p.leg[j] * 0.5;
                    let (start, end) = if j == 0 { (-half, half) }
                        else { (-half - 0.046 * scale, half) };
                    let shape = SharedShape::capsule(point![0.,0.,start], point![0.,0.,end], rad);
                    rig.links[2 * k + j] =
                        Some(mount(&mut w.colliders, &mut w.bodies, h, shape, pos, 0.55));
                }
            }
        }
        // The field already uses swept tread casts plus the shoulder guard.
        // Keep sidewalls for robot contacts without a second ground constraint.
        for id in rig.wheels.iter().chain(&rig.links).flatten() {
            w.colliders[*id].set_collision_groups(moving_groups());
        }
        let centres = std::array::from_fn(|k| {
            vector![
                (if k < 2 { -0.5 } else { 0.5 }) * n(d, "wheelbase_m"),
                (if k % 2 == 0 { -0.5 } else { 0.5 }) * n(d, "track_m"),
                0.
            ]
        });
        rig.sync(&mut w.colliders, r, d, centres, 0.);
        rig
    }
    pub(super) fn clear(&self, world: &PhysicsWorld, i: usize, r: &Robot, progress: f64) -> bool {
        let Some(p) = self.profile else { return true };
        let folded = progress > 0.;
        if !installed(r) {
            return true;
        }
        let body = world.handles[i];
        let root = world.bodies[body].position();
        let next = p.poses(r, progress);
        for (k, id) in self.moving.iter().enumerate() {
            let Some(id) = id else { continue };
            let c = &world.colliders[*id];
            let start = *c.position_wrt_parent().unwrap();
            if start == next[k] {
                continue;
            }
            let old = root * start;
            let new = root * next[k];
            // Test just the moving part, excluding every collider on its own carrier.
            let mut blocked = false;
            world.queries.intersections_with_shape(
                &world.bodies,
                &world.colliders,
                &new,
                c.shape(),
                field_contact::ordinary()
                    .exclude_rigid_body(body)
                    .exclude_sensors(),
                |other| {
                    let wall = &world.colliders[other];
                    if !wall.is_enabled() || (folded && wall.parent().is_none()) {
                        return true;
                    }
                    let depth = |pose: &Isometry<f64>| {
                        rapier3d::parry::query::contact(
                            pose,
                            c.shape(),
                            wall.position(),
                            wall.shape(),
                            0.,
                        )
                        .ok()
                        .flatten()
                        .map_or(0., |hit| (-hit.dist).max(0.))
                    };
                    blocked = depth(&new) > depth(&old) + 1e-7;
                    !blocked
                },
            );
            if blocked {
                return false;
            }
        }
        true
    }
    pub(super) fn sync(
        &mut self,
        set: &mut ColliderSet,
        r: &Robot,
        d: &Value,
        centres: [Vector<f64>; 4],
        hip: f64,
    ) {
        let Some(mut p) = self.profile else { return };
        if matches!(p.id, 305 | 2771 | 2736) && p.alt != profile(r).unwrap().alt {
            p = profile(r).unwrap();
            self.profile = Some(p);
            self.inertia = Self::inertia(p);
            for (k, b) in [&p.base, &p.head, &p.link].into_iter().enumerate() {
                if let Some(id) = self.moving[k] {
                    set[id].set_shape(cells(b));
                }
            }
        }
        let poses = p.poses(r, r.transform_progress);
        for (k, id) in self.moving.iter().enumerate() {
            if let Some(id) = id {
                set[*id].set_enabled(installed(r));
                // Measured changing top and bumper replace the upright support
                // planes against field solids during the tunnel sequence.
                let groups = if r.transform_progress > 0.
                    || (!p.leg.is_empty() && r.upright >= 0.9 && (r.self_righting || !r.alive))
                {
                    moving_groups()
                } else {
                    InteractionGroups::default()
                };
                if set[*id].collision_groups() != groups {
                    set[*id].set_collision_groups(groups);
                }
                set[*id].set_position_wrt_parent(poses[k]);
            }
        }
        let radius = n(d, "wheel_radius_m");
        for (k, id) in self.wheels.iter().enumerate() {
            let Some(id) = id else { continue };
            let mut hub = centres[k];
            hub.z = radius;
            if p.leg.is_empty() {
                hub.z += n(d, "suspension_rest_m") - r.suspension[k];
            } else {
                let origin = vector![balance_axle_x(d), hub.y, n(d, "hip_height_m")];
                if r.transform_progress == 0. {
                    hub = origin - vector![hip.sin(), 0., hip.cos()] * r.legs[k];
                }
                let a = p.leg[0];
                let b = p.leg[1];
                let span = (hub - origin).norm();
                // bindFoldingInfantry already subtracts the CAD wheel offset
                // before poseLegs adds it back. The live span is axle to hip.
                let reach = span.clamp((a - b).abs() + 0.002, a + b - 0.002);
                let bend = ((a * a + reach * reach - b * b) / (2. * a * reach))
                    .clamp(-1., 1.)
                    .acos()
                    * p.leg[3];
                let angle = (origin.x - hub.x).atan2(origin.z - hub.z) + bend;
                let knee = origin - vector![angle.sin(), 0., angle.cos()] * a;
                for (j, (from, to)) in [(origin, knee), (knee, hub)].into_iter().enumerate() {
                    let delta = to - from;
                    let rot =
                        UnitQuaternion::from_axis_angle(&Vector::y_axis(), delta.x.atan2(delta.z));
                    let id = self.links[2 * k + j].unwrap();
                    let falling = r.transform_progress == 0. && r.upright < 0.9;
                    let groups = if falling { InteractionGroups::default() } else { moving_groups() };
                    if set[id].collision_groups() != groups { set[id].set_collision_groups(groups); }
                    if falling { set[id].set_enabled(true); }
                    let mut centre = (from + to) * 0.5;
                    if falling {
                        centre.y = (if k == 0 { -0.1753 } else { 0.1813 }) * (a / 0.21);
                    }
                    set[id].set_position_wrt_parent(Isometry::from_parts(
                        centre.into(),
                        rot,
                    ));
                }
            }
            let yaw = if d["chassis_type"] == "swerve" {
                r.steering_angles[k]
            } else if d["chassis_type"] == "omni" {
                (if k == 0 || k == 3 { -1. } else { 1. }) * std::f64::consts::FRAC_PI_4
            } else {
                0.
            };
            set[*id].set_position_wrt_parent(Isometry::new(hub, Vector::z() * yaw));
        }
    }
    pub(super) fn released(&self, set: &mut ColliderSet, active: bool) {
        if active {
            for id in self.moving.iter().flatten() {
                set[*id].set_enabled(false);
            }
        }
        for id in self.links.iter().chain(&self.wheels).flatten() {
            set[*id].set_enabled(!active);
        }
    }
    pub(super) fn supports(&self) -> impl Iterator<Item = ColliderHandle> + '_ {
        self.moving.iter().chain(&self.links).flatten().copied()
    }
    #[cfg(test)]
    pub(super) fn head_pose(&self, r: &Robot) -> Isometry<f64> {
        self.profile.unwrap().poses(r, r.transform_progress)[1]
    }
    #[cfg(test)]
    pub(super) fn count(&self) -> usize {
        self.moving
            .iter()
            .chain(&self.wheels)
            .chain(&self.links)
            .flatten()
            .count()
    }
}

pub(super) fn mass(r: &Robot, d: &Value) -> (f64, f64) {
    profile(r).map_or((n(d, "mass_kg"), 0.), |p| {
        (p.chassis_kg, if installed(r) { p.gimbal_kg } else { 0. })
    })
}

#[cfg(all(
    not(target_arch = "wasm32"),
    not(feature = "serial-mechanisms"),
    not(feature = "desktop-mechanisms")
))]
fn training_pool() -> Option<&'static rayon::ThreadPool> {
    static POOL: OnceLock<Option<rayon::ThreadPool>> = OnceLock::new();
    POOL.get_or_init(|| {
        let cpus = std::thread::available_parallelism().ok()?.get();
        if cpus < 4 {
            return None;
        }
        rayon::ThreadPoolBuilder::new()
            .num_threads((cpus / 2).min(8))
            .thread_name(|i| format!("mechanism-{i}"))
            .build()
            .ok()
    }).as_ref()
}

pub(super) fn update_mass(r: &mut Robot, d: &Value) {
    (r.chassis_mass_kg, r.gimbal_mass_kg) = mass(r, d);
    if r.role != "heavy" {
        r.mass_kg = vehicle_kg(r.chassis_mass_kg + r.gimbal_mass_kg);
    }
}

// Local articulation worlds have no shared colliders. Commit the whole roster
// before the shared field step, which remains in stable robot order. Inside a
// parallel RL rollout the outer pool already owns a whole match per job.
pub(super) fn solve_roster(
    rigs: &mut [Rig],
    robots: &mut [Robot],
    designs: &[Value],
    hips: &[f64],
    now: f64,
) {
    let solve = |(i, (rig, r)): (usize, (&mut Rig, &mut Robot))| {
        let d = &designs[i];
        update_mass(r, d);
        rig.solve(r, d, hips[i], now);
    };
    // Rapier itself dispatches island work in the desktop build. Keep even
    // small rosters inside the bounded pool instead of waking the global one.
    #[cfg(all(not(target_arch = "wasm32"), not(feature = "serial-mechanisms")))]
    if rayon::current_thread_index().is_none() {
        use rayon::prelude::*;
        #[cfg(feature = "desktop-mechanisms")]
        let pool = crate::desktop_pool();
        #[cfg(not(feature = "desktop-mechanisms"))]
        let pool = if robots.len() >= 4 { training_pool() } else { None };
        if let Some(pool) = pool {
            pool.install(|| {
                if robots.len() < 4 || pool.current_num_threads() == 1 {
                    rigs.iter_mut().zip(robots.iter_mut()).enumerate().for_each(solve);
                    return;
                }
                rigs.par_iter_mut()
                    .zip_eq(robots.par_iter_mut())
                    .enumerate()
                    .with_max_len(1)
                    .for_each(solve);
            });
            return;
        }
    }
    rigs.iter_mut().zip(robots).enumerate().for_each(solve);
}

impl Rig {
    fn solve(&mut self, r: &mut Robot, d: &Value, hip: f64, now: f64) {
        let Some(p) = profile(r) else { return };
        if p.tree.is_empty() {
            return;
        }
        if self
            .assembly
            .as_ref()
            .is_none_or(|a| !std::ptr::eq(a.tree, p.tree.as_slice()))
        {
            self.assembly = Some(Box::new(articulation::Assembly::new(&p.tree, d, r)));
            self.aircraft = (0..r.drones.len())
                .map(|_| articulation::Assembly::new(&p.air_tree, d, r))
                .collect();
        }
        let carrier = self.assembly.as_mut().unwrap();
        let aircraft = &mut self.aircraft;
        Self::advance_assemblies(carrier, aircraft, r, d, hip, now);
        r.mechanical_joints = carrier.joint_count();
        r.peak_flex_m = carrier.deflection;
        // Retain the existing snapshot field for clients and recordings.
        r.self_contacts = 0;
        for b in aircraft.iter() {
            r.mechanical_joints += b.joint_count();
            r.peak_flex_m = r.peak_flex_m.max(b.deflection);
        }
    }

    fn advance_assemblies(
        carrier: &mut articulation::Assembly,
        aircraft: &mut [articulation::Assembly],
        r: &Robot,
        d: &Value,
        hip: f64,
        now: f64,
    ) {
        // Each aircraft owns a separate solver. Dispatch only while flying,
        // and only from the desktop pool, never from a replay/rollout pool.
        #[cfg(all(
            not(target_arch = "wasm32"),
            feature = "desktop-mechanisms",
            not(feature = "serial-mechanisms")
        ))]
        if aircraft.len() > 1
            && r.drones.iter().any(|drone| drone.state == "flying")
            && crate::desktop_pool().is_some_and(|pool| {
                pool.current_num_threads() > 1 && pool.current_thread_index().is_some()
            })
        {
            use rayon::prelude::*;
            rayon::join(
                || carrier.advance(r, d, hip, now, 0),
                || {
                    aircraft.par_iter_mut().enumerate().for_each(|(j, b)| {
                        b.advance(r, d, hip, now, j);
                    });
                },
            );
            return;
        }
        carrier.advance(r, d, hip, now, 0);
        for (j, b) in aircraft.iter_mut().enumerate() {
            b.advance(r, d, hip, now, j);
        }
    }
    fn slots(&self) -> [Option<ColliderHandle>; 11] {
        std::array::from_fn(|i| match i {
            0..=2 => self.moving[i],
            3..=6 => self.wheels[i - 3],
            _ => self.links[i - 7],
        })
    }
    pub(super) fn apply(&self, set: &mut ColliderSet) {
        if let Some(a) = &self.assembly {
            for (k, id) in self.slots().into_iter().enumerate() {
                if let Some(id) = id {
                    let pos = *set[id].position_wrt_parent().unwrap();
                    set[id].set_position_wrt_parent(a.correct(k, pos));
                }
            }
        }
    }
    pub(super) fn react(&mut self, id: ColliderHandle, impulse: Vector<f64>, point: Point<f64>) {
        let k = self
            .slots()
            .iter()
            .position(|x| *x == Some(id))
            .unwrap_or(11);
        if let Some(a) = &mut self.assembly {
            a.react(k, impulse, point);
        }
    }
}

impl Rig {
    pub(super) fn lift_offset(&self, k: usize) -> Vector<f64> {
        self.assembly
            .as_ref()
            .map_or(Vector::zeros(), |a| a.displacement(false, k))
    }
    pub(super) fn rotor_offset(&self, k: usize, j: usize) -> Vector<f64> {
        self.aircraft
            .get(k)
            .map_or(Vector::zeros(), |a| a.displacement(true, j))
    }
    pub(super) fn telemetry(&self) -> Option<Value> {
        let carrier=self.assembly.as_ref()?.telemetry();
        let aircraft=self.aircraft.iter().map(|a|a.telemetry()).collect::<Vec<_>>();
        Some(json!({"carrier":carrier,"aircraft":aircraft}))
    }
    #[cfg(test)]
    pub(super) fn verify(&self) -> (f64, f64) {
        self.assembly.as_ref().unwrap().verify()
    }
}
