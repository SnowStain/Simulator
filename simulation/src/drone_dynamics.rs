//! Z-up quadrotor flight. The only kinematic constraint is a latched cradle.
use super::*;
use crate::season2027::Drone;

const G: f64 = 9.81;
const AIR: f64 = 1.225;
const MOTOR_TAU: f64 = 0.045;

// Uniform disc approximation with the same half-height as the guard used by
// the outpost contact solver. The control torques use these principal moments.
fn moments(mass: f64, radius: f64) -> Vector<f64> {
    let roll = mass * (3. * radius.powi(2) + (0.8 * radius).powi(2)) / 12.;
    vector![roll, roll, 0.5 * mass * radius.powi(2)]
}

fn point_command(cmd: &Value, key: &str) -> Option<Vector<f64>> {
    let [x, y, z] = cmd[key].as_array()?.as_slice() else {
        return None;
    };
    Some(vector![x.as_f64()?, y.as_f64()?, z.as_f64()?])
}

fn seek(delta: Vector<f64>, speed: f64, climb: f64) -> Vector<f64> {
    // Brake before the waypoint, keeping headroom for the attitude loop.
    let distance = delta.x.hypot(delta.y);
    let gain = 2.6_f64.min(speed.min((6.4 * distance).sqrt()) / distance.max(1e-6));
    vector![
        delta.x * gain,
        delta.y * gain,
        (delta.z * 2.8).clamp(-climb, climb)
    ]
}

// Bound the change in commanded acceleration, not the acceleration generated
// by contacts. The attitude and motor loops still determine the actual thrust.
fn slew_accel(prev: [f64; 3], error: Vector<f64>, tilt: f64) -> Vector<f64> {
    let mut a = Vector::from(prev);
    let mut planar = vector![error.x, error.y, 0.] * 5.4;
    planar *= (G * tilt.tan() / planar.norm().max(1e-8)).min(1.);
    let change = planar - vector![a.x, a.y, 0.];
    a += change * (54. * PHYSICS_DT / change.norm().max(1e-8)).min(1.);
    let climb = (error.z * 7.).clamp(-5., 5.);
    a.z += (climb - a.z).clamp(-36. * PHYSICS_DT, 36. * PHYSICS_DT);
    a
}

impl PhysicsWorld {
    // Local +X follows the shaft, +Y is arm zero at zero angle. One kinematic
    // compound gives the contact solver both the face velocity and the gaps
    // between arms. Dimensions in metres from RuneArm_0 in rune-rmuc2027.glb.
    pub(super) fn add_rune_rotor(&mut self, arena: &Arena) {
        let rune = &arena.rune;
        let arm = n(rune, "arm_radius_m");
        let face = n(rune, "face_offset_m");
        if arm <= 0. || face <= 0. {
            return;
        }
        let hub = vector![n(rune, "x"), n(rune, "y"), n(rune, "z")];
        let shaft = UnitQuaternion::from_axis_angle(&Vector::z_axis(), n(rune, "axis_yaw"));
        let rotor = self.bodies.insert(
            RigidBodyBuilder::kinematic_position_based()
                .position(Isometry::from_parts(hub.into(), shaft))
                .build(),
        );
        let across = UnitQuaternion::from_axis_angle(&Vector::z_axis(), std::f64::consts::FRAC_PI_2);
        let mut parts = vec![(
            Isometry::from_parts(Vector::zeros().into(), across),
            SharedShape::cylinder(face + 0.1765, 0.31),
        )];
        for k in 0..5 {
            let rot =
                UnitQuaternion::from_axis_angle(&Vector::x_axis(), std::f64::consts::TAU * k as f64 / 5.);
            for sign in [-1., 1.] {
                // Arm depth spans -53.9 to +11.5 mm from its lamp plane.
                let at = |r| (rot * vector![sign * (face - 0.0212), r, 0.]).into();
                parts.push((
                    Isometry::from_parts(at(arm), rot * across),
                    SharedShape::cylinder(0.0327, 0.207),
                ));
                parts.push((
                    Isometry::from_parts(at(arm * 0.5), rot),
                    SharedShape::cuboid(0.0327, arm * 0.5, 0.077),
                ));
            }
        }
        let shape = ColliderBuilder::compound(parts)
            .friction(0.55)
            .restitution(0.22)
            .build();
        let collider = self.colliders.insert_with_parent(shape, rotor, &mut self.bodies);
        self.rune_rotor = Some((rotor, collider));
    }

    pub(crate) fn turn_rune(&mut self, arena: &Arena, angle: f64) {
        if let Some((handle, _)) = self.rune_rotor {
            self.bodies[handle].set_next_kinematic_rotation(UnitQuaternion::from_euler_angles(
                angle,
                0.,
                n(&arena.rune, "axis_yaw"),
            ));
        }
    }

    pub(super) fn add_lift_deck(
        &mut self,
        handle: RigidBodyHandle,
        r: &Robot,
        yaw: f64,
        design: &Value,
    ) -> ColliderHandle {
        let size = p3(&design["chassis_size_m"]);
        let bottom = size.z - crate::season2027::LIFT_STROKE - 0.012;
        let wall = (size.z - bottom) / 2.;
        let mut shell = vec![(
            Isometry::translation(0., 0., bottom * 0.5),
            SharedShape::cuboid(size.x * 0.5, size.y * 0.5, bottom * 0.5),
        )];
        for c in [-0.149, 0., 0.149] {
            shell.push((
                Isometry::translation(c, 0., bottom + wall),
                SharedShape::cuboid(0.001, 0.15, wall),
            ));
            shell.push((
                Isometry::translation(0., c, bottom + wall),
                SharedShape::cuboid(0.15, 0.001, wall),
            ));
        }
        // Unfitted stations are blanked off on the two- and three-drone bays.
        for k in r.drones.len()..4 {
            shell.push((
                Isometry::translation(if k % 2 == 0 { -0.075 } else { 0.075 }, 0.075, size.z - 0.004),
                SharedShape::cuboid(0.073, 0.073, 0.004),
            ));
        }
        let hull = self.colliders.insert_with_parent(
            ColliderBuilder::compound(shell).friction(0.6).build(),
            handle,
            &mut self.bodies,
        );
        for dr in &r.drones {
            let pad = self.bodies.insert(
                RigidBodyBuilder::kinematic_position_based()
                    .translation(vector![dr.x, dr.y, r.z + size.z - dr.lift_drop_m - 0.004])
                    .rotation(Vector::z() * yaw)
                    .build(),
            );
            self.colliders.insert_with_parent(
                ColliderBuilder::cuboid(0.0725, 0.0725, 0.004)
                    .friction(0.7)
                    .build(),
                pad,
                &mut self.bodies,
            );
            self.lift_bodies[self.drone_bodies.len()].push(pad);
        }
        hull
    }

    pub(super) fn add_drone(&mut self, dr: &Drone, design: &Value) -> RigidBodyHandle {
        let mass = n(design, "mass_kg");
        let radius = n(design, "radius_m");
        let body = self.bodies.insert(
            RigidBodyBuilder::kinematic_position_based()
                .translation(vector![dr.x, dr.y, dr.z])
                .rotation(Vector::z() * (2. * dr.quaternion[2].atan2(dr.quaternion[3])))
                .ccd_enabled(true)
                .angular_damping(1.4)
                .additional_mass_properties(MassProperties::new(Point::origin(), mass, moments(mass, radius)))
                .build(),
        );
        // The bevel prevents the guard lip from catching on seams in the floor.
        let guard = ColliderBuilder::round_cylinder(0.26 * radius, 0.86 * radius, 0.14 * radius)
            .rotation(vector![std::f64::consts::FRAC_PI_2, 0., 0.])
            .density(0.)
            .friction(0.65)
            .restitution(0.35)
            .build();
        self.colliders.insert_with_parent(guard, body, &mut self.bodies);
        body
    }

    pub(super) fn drive_drones(
        &mut self,
        i: usize,
        arena: &Arena,
        r: &mut Robot,
        action: &Action,
        now: f64,
        sim: &Value,
    ) {
        let design = &self.designs[i]["drone"];
        let flight = &sim["drone_flight"];
        let (mass, radius) = (n(design, "mass_kg"), n(design, "radius_m"));
        let (speed, climb) = (n(design, "speed_reference_mps"), n(design, "climb_mps"));
        let (max_force, tilt) = (n(design, "thrust_max_n"), n(design, "tilt_limit_rad"));
        let disc = n(design, "rotor_count") * std::f64::consts::PI * n(design, "rotor_radius_m").powi(2);
        let ceiling = n(flight, "ceiling_m") - 0.1;
        for (k, dr) in r.drones.iter_mut().enumerate() {
            if dr.state == "docked" {
                dr.move_lift(PHYSICS_DT, r.alive && !r.red_card);
                let center = vector![dr.dock[0], dr.dock[1], dr.dock[2] - dr.lift_drop_m];
                self.bodies[self.lift_bodies[i][k]]
                    .set_next_kinematic_translation(center - Vector::z() * (0.4 * radius + 0.004));
                self.bodies[self.drone_bodies[i][k]].set_next_kinematic_translation(center);
            }
            let body = &mut self.bodies[self.drone_bodies[i][k]];
            let cmd = &action.rpc["drones"][dr.index.to_string()];
            let (p, v) = (*body.translation(), *body.linvel());
            dr.previous = p.into();
            body.reset_forces(false);
            body.reset_torques(false);
            let usable = dr.battery_wh > 0. && dr.integrity > 1e-9 && r.alive && !r.red_card;
            if dr.state == "docked" && dr.charge_until > 0. && r.alive && !r.red_card {
                let capacity = n(design, "battery_wh");
                let remaining = (dr.charge_until - now + PHYSICS_DT).max(PHYSICS_DT);
                dr.battery_wh += (capacity - dr.battery_wh) * PHYSICS_DT / remaining;
                if dr.charge_until <= now + 1e-8 {
                    dr.battery_wh = capacity;
                    dr.charge_until = 0.;
                }
                continue;
            }
            let goal = point_command(cmd, "goto");
            let stick = point_command(cmd, "move");
            let takeoff = usable
                && dr.lift_drop_m < 1e-6
                && (cmd["launch"] == true || goal.is_some() || stick.is_some());
            if dr.state == "docked" || dr.state == "down" {
                if takeoff {
                    body.set_body_type(RigidBodyType::Dynamic, true);
                    dr.state = "flying".into();
                    // The rotors spin up to weight support before releasing the pad.
                    dr.motor_thrust = mass * G;
                    dr.commanded_accel = [0.; 3];
                    dr.departure = if (Vector::from(dr.dock) - p).norm() < radius {
                        let axis = vector![r.x - n(&arena.rune, "x"), r.y - n(&arena.rune, "y"), 0.];
                        let side = vector![-axis.y, axis.x, 0.].normalize();
                        let dock = Vector::from(dr.dock);
                        let toward = goal.unwrap_or(dock) - vector![r.x, r.y, r.z];
                        let sign = if toward.dot(&side) < 0. { -1. } else { 1. };
                        Some((dock + side * (0.6 * sign)).into())
                    } else {
                        None
                    };
                } else if dr.state == "docked" {
                    continue;
                }
            }
            if dr.state == "flying" && !usable {
                if dr.integrity <= 1e-9 {
                    dr.disable();
                } else {
                    dr.state = "down".into();
                    dr.approach = None;
                    dr.land_at = 0.;
                }
            }
            // Air resistance remains after power loss. Leave contact, spin and
            // rest entirely to Rapier, including on slopes and moving chassis.
            let drag = -v * (0.5 * AIR * 1.1 * 0.6 * (2. * radius).powi(2) * v.norm());
            body.add_force(drag, false);
            if dr.state != "flying" {
                dr.motor_thrust = 0.;
                dr.power_w = 0.;
                continue;
            }
            let ground = field_height(arena, p.x, p.y, true);
            let remaining = dr.recover_until - now;
            let recovering = remaining > 0.;
            let elapsed = n(&sim["drone_impact"], "recovery_s") - remaining;
            let dock = Vector::from(dr.dock);
            let landing = cmd["land"] == true && !recovering;
            let mut wanted = if recovering && elapsed < 0.18 {
                // The first response is to level the craft, preserving the
                // outgoing velocity produced by the contact solver.
                v
            } else if recovering && (elapsed < 0.85 || goal.is_none()) {
                seek(Vector::from(dr.escape.unwrap_or(p.into())) - p, speed, climb)
            } else if let Some(home) = dr.home_target(now) {
                let capture = n(flight, "dock_radius_m").min(0.018);
                if now + 1e-8 >= dr.land_at
                    && (dock - p).norm() < capture
                    && v.norm() < n(flight, "dock_speed_mps")
                    && body.angvel().norm() < 1.
                    && (body.rotation() * Vector::z()).z > 0.99
                {
                    dr.latch(now);
                    body.set_body_type(RigidBodyType::KinematicPositionBased, true);
                    body.set_position(Isometry::new(dock, Vector::z() * r.heading), true);
                    body.set_linvel(Vector::zeros(), true);
                    body.set_angvel(Vector::zeros(), true);
                    continue;
                }
                seek(Vector::from(home) - p, speed, climb)
            } else if now < dr.launch_until {
                // Clear the roof vertically before moving sideways past the post.
                let t = 1. - (dr.launch_until - now) / n(flight, "launch_s");
                let mut target = if t > 0.45 {
                    dr.departure
                        .map(Vector::from)
                        .unwrap_or(Vector::from(dr.previous))
                } else if dr.departure.is_some() {
                    dock
                } else {
                    p
                };
                target.z = ceiling;
                seek(target - p, speed, climb)
            } else if landing {
                if dr.grounded && v.norm() < n(flight, "dock_speed_mps") {
                    dr.state = "down".into();
                    dr.motor_thrust = 0.;
                    dr.power_w = 0.;
                    continue;
                }
                vector![0., 0., -0.6]
            } else if let Some(mut target) = goal {
                // Stay above platforms until clear of the central gantry.
                if arena
                    .hangars
                    .as_object()
                    .unwrap()
                    .values()
                    .any(|h| (p.x - n(h, "x")).hypot(p.y - n(h, "y")) < 1.2)
                {
                    target.z = ceiling;
                }
                seek(target - p, speed, climb)
            } else if let Some(input) = stick {
                let scale = speed / input.x.hypot(input.y).max(1.);
                vector![input.x * scale, input.y * scale, input.z.clamp(-1., 1.) * climb]
            } else {
                Vector::zeros()
            };
            // Low-frequency station-keeping corrections. Use simulation time
            // and different phases for each craft, without sampling match RNG.
            if !landing && !recovering && dr.approach.is_none() && now >= dr.launch_until {
                let hold = (1. - wanted.norm().max(v.norm()) / 0.55).clamp(0., 1.);
                if hold > 0. {
                    let phase = dr.index as f64 * 2.4 + if r.team == "red" { 0. } else { 1.37 };
                    wanted += vector![
                        0.074 * (now * 2.9 + phase).sin(),
                        0.060 * (now * 3.7 - phase).cos(),
                        0.032 * (now * 2.3 + phase).sin()
                    ] * hold;
                }
            }
            if !landing {
                let floor = ground + n(flight, "floor_margin_m");
                wanted.z = wanted
                    .z
                    .max(3. * (floor - p.z))
                    .min(3. * (ceiling - p.z))
                    .clamp(-climb, climb);
            }
            let accel = slew_accel(dr.commanded_accel, wanted - v, tilt);
            dr.commanded_accel = accel.into();
            let mut force = (accel + Vector::z() * G) * mass - drag;
            force.z = force.z.max(0.15 * mass * G);
            let scale = (force.z * tilt.tan() / force.x.hypot(force.y).max(1e-8)).min(1.);
            force.x *= scale;
            force.y *= scale;

            // Body-rate PD in principal axes. A desired tilt produces torque,
            // never a lateral force until the rigid body has actually banked.
            let q = *body.rotation();
            let up = q * Vector::z();
            let local = q.inverse_transform_vector(&force.normalize());
            let axis = Vector::z().cross(&local);
            let angle = axis.norm().atan2(local.z);
            let error = if local.z < -0.9999 {
                Vector::x() * angle
            } else {
                axis * (angle / axis.norm().max(1e-8))
            };
            let rates = q.inverse_transform_vector(body.angvel());
            let forward = q * Vector::x();
            let yaw = forward.y.atan2(forward.x);
            let heading = if dr.approach.is_some() && (p - dock).norm() < 1. {
                r.heading
            } else if v.x.hypot(v.y) > 0.6 && !recovering {
                v.y.atan2(v.x)
            } else {
                yaw
            };
            let turn = (heading - yaw).sin().atan2((heading - yaw).cos());
            let desired_rates = vector![error.x * 24., error.y * 24., (turn * 4.).clamp(-3., 3.)];
            let torque = (desired_rates - rates).component_mul(&moments(mass, radius)) * 54.;
            let limit = max_force * radius * 0.26;
            body.add_torque(q * torque.map(|t| t.clamp(-limit, limit)), true);
            let collective = (force.z / up.z.max(tilt.cos())).min(max_force) * (up.z * 2.).clamp(0., 1.);
            dr.motor_thrust += (collective - dr.motor_thrust) * (1. - (-PHYSICS_DT / MOTOR_TAU).exp());
            body.add_force(up * dr.motor_thrust, true);
            dr.power_w = dr.motor_thrust.powf(1.5) / (2. * AIR * disc).sqrt() / n(design, "hover_efficiency")
                + n(design, "avionics_w");
            dr.battery_wh = (dr.battery_wh - dr.power_w * PHYSICS_DT / 3600.).max(0.);
        }
        r.motor_power_w = r.drones.iter().map(|d| d.power_w).sum();
        r.power_w = 0.;
    }

    pub(super) fn read_drones(&self, robots: &mut [Robot], now: f64, sim: &Value) {
        let impact = &sim["drone_impact"];
        for (i, r) in robots.iter_mut().enumerate() {
            for (k, dr) in r.drones.iter_mut().enumerate() {
                let body = &self.bodies[self.drone_bodies[i][k]];
                let before = vector![dr.vx, dr.vy, dr.vz];
                [dr.x, dr.y, dr.z] = (*body.translation()).into();
                [dr.vx, dr.vy, dr.vz] = (*body.linvel()).into();
                let q = body.rotation();
                dr.quaternion = [q.i, q.j, q.k, q.w];
                dr.angular_velocity = (*body.angvel()).into();
                dr.grounded = dr.state == "docked";
                let guard = body.colliders()[0];
                for pair in self.narrow.contact_pairs_with(guard) {
                    if !pair.has_any_active_contact {
                        continue;
                    }
                    let sign = if pair.collider1 == guard { -1. } else { 1. };
                    let (impulse, normal) = pair.max_impulse();
                    let outward = normal * sign;
                    dr.grounded |= pair.manifolds.iter().any(|m| m.data.normal.z * sign > 0.5);
                    if impulse >= n(impact, "min_impulse_n_s")
                        && (body.linvel() - before).norm() >= n(impact, "min_normal_speed_mps")
                    {
                        dr.recover(now, impact, outward.into());
                    }
                }
            }
        }
    }

    // Armor, projectile and dart contacts are swept separately from Rapier.
    // Transfer their change in momentum at the guard, including the moment arm.
    pub(crate) fn drone_impulse(&mut self, i: usize, k: usize, delta_v: [f64; 3], arm: [f64; 3]) {
        let body = &mut self.bodies[self.drone_bodies[i][k]];
        let point = Point::from(*body.translation() + Vector::from(arm));
        body.apply_impulse_at_point(Vector::from(delta_v) * body.mass(), point, true);
    }
}
