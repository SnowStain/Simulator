//! Z-up quadrotor flight. The only kinematic constraint is a latched cradle.
use super::*;
use crate::season2027::Drone;

const G: f64 = 9.81;
const AIR: f64 = 1.225;
const MOTOR_TAU: f64 = 0.045;

// Rotor_0..3 in flight_cage.mjs, transformed from X upstage, Z right
// to the physics body's X forward, Y left. Keep collective on saturation.
fn mix_rotors(total: f64, maximum: f64, arm: f64, torque: Vector<f64>) -> ([f64;4], f64) {
    let mean = total * 0.25;
    let x = torque.x / (4. * arm);
    let y = torque.y / (4. * arm);
    let delta = [-x+y, x+y, x-y, -x-y];
    let mut scale = 1_f64;
    for d in delta {
        if d > 0. { scale = scale.min((maximum * 0.25 - mean) / d); }
        if d < 0. { scale = scale.min(-mean / d); }
    }
    (delta.map(|d| (mean + d * scale).max(0.)), scale)
}

#[test]
fn rotor_mix_conserves_collective_and_limits_each_propeller() {
    let (hover,_) = mix_rotors(2.,4.,0.03,Vector::zeros());
    assert_eq!(hover,[0.5;4]);
    for total in [0.,1.,2.,3.,4.] {
        let (f,k)=mix_rotors(total,4.,0.03,vector![0.12,-0.06,0.]);
        assert!((f.iter().sum::<f64>()-total).abs()<1e-10);
        assert!(f.iter().all(|x|(0.0..=1.0).contains(x)));
        assert!(((-f[0]+f[1]+f[2]-f[3])*0.03-k*0.12).abs()<1e-10);
        assert!(((f[0]+f[1]-f[2]-f[3])*0.03+k*0.06).abs()<1e-10);
    }
}

// Counter-rotating pairs share the remaining thrust headroom after tilt.
// Q/T = induced velocity / (efficiency * rotor speed), with estimated
// induced/tip speed ratio 0.1 pending a measured propeller curve.
fn mix_yaw(f:&mut [f64;4],max:f64,request:f64,blade:f64,eff:f64)->f64{
    let lever=blade*0.1/eff;
    let mut delta=request/(4.*lever);
    for (v,s) in f.iter().zip([1.,-1.,1.,-1.]){
        let room=if delta*s>0.{max/4.-v}else{*v};
        delta=delta.signum()*delta.abs().min(room.max(0.));
    }
    for (v,s) in f.iter_mut().zip([1.,-1.,1.,-1.]){*v+=s*delta;}
    4.*lever*delta
}

// Uniform box with the measured cage dimensions. Control uses the same inertia.
fn moments(mass: f64, radius: f64) -> Vector<f64> {
    let span=2.*(radius-0.003+0.0022);
    let roll=mass*(span.powi(2)+0.0884_f64.powi(2))/12.;
    vector![roll,roll,mass*span.powi(2)/6.]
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

fn air_rule(zone: &Value, team: &str) -> Option<&'static str> {
    match zone["kind"].as_str() {
        Some("supply") if forbidden_for(zone, team, 0) => Some("R61"),
        Some("dart_station") => Some("R67"),
        _ => None,
    }
}

// Limit only the inward component. Leave the other axis free to round
// the corner. Use the same stopping curve as seek, with room for banking.
fn protect_airspace(court: &Court, team: &str, p: Vector<f64>, wanted: &mut Vector<f64>, radius: f64) {
    let margin = radius + 0.18;
    let limit = |gap: f64| {
        let d = gap - margin;
        (2.6 * d).clamp(-1.0, (6.4 * d.max(0.)).sqrt())
    };
    wanted.x = wanted.x.max(-limit(p.x)).min(limit(court.width - p.x));
    wanted.y = wanted.y.max(-limit(p.y)).min(limit(court.height - p.y));
    for zone in &court.forbidden {
        if air_rule(zone, team).is_none() { continue; }
        let (x,y) = (n(zone,"x"), n(zone,"y"));
        let (w,h) = (n(zone,"w"), n(zone,"h"));
        let sx = (p.x - x - w*0.5).signum();
        let sy = (p.y - y - h*0.5).signum();
        let dx = (p.x - x - w*0.5).abs() - w*0.5;
        let dy = (p.y - y - h*0.5).abs() - h*0.5;
        // Already able to stop short on either axis, including a pass
        // parallel to the station or a dive towards a base receiver.
        if (dx >= margin && -sx*wanted.x <= limit(dx))
            || (dy >= margin && -sy*wanted.y <= limit(dy)) { continue; }
        if dx >= dy {
            wanted.x = sx * (sx*wanted.x).max(-limit(dx));
        } else {
            wanted.y = sy * (sy*wanted.y).max(-limit(dy));
        }
    }
}

// Work in shaft coordinates. Route around the swept volume of BOTH disks
// including their gap. A flight below the swept tips needs no diversion.
fn around_rune(court: &Court, p: Vector<f64>, goal: Vector<f64>, radius: f64) -> Vector<f64> {
    let rune = &court.rune;
    let arm = n(rune,"arm_radius_m");
    let face = n(rune,"face_offset_m");
    if arm <= 0. || face <= 0. { return goal; }
    let hub = vector![n(rune,"x"), n(rune,"y"), n(rune,"z")];
    let reach = arm + 0.207 + radius + 0.08;
    if p.z.max(goal.z) < hub.z - reach || p.z.min(goal.z) > hub.z + reach { return goal; }
    let (s,c) = n(rune,"axis_yaw").sin_cos();
    let axes = [vector![c,s,0.], vector![-s,c,0.]];
    let dz = (hub.z-p.z.max(goal.z)).max(p.z.min(goal.z)-hub.z).max(0.);
    let span = (reach*reach-dz*dz).max(0.).sqrt();
    // The motor extends past the arms only at the hub.
    let depth = if dz < 0.31 + radius + 0.08 { 0.1765 } else { 0.0115 };
    let mut half = [face + depth + radius + 0.08, span];
    let from = axes.map(|a| a.dot(&(p-hub)));
    let to = axes.map(|a| a.dot(&(goal-hub)));
    // The decks flank the rotor tips. A through flight must take the
    // outside lane, while approaches to a cradle still use the inner lane.
    if to[0].abs()>half[0] && from[0]*to[0]<=0. {
        for h in court.hangars.as_object().unwrap().values() {
            let deck = vector![n(h,"x"),n(h,"y"),hub.z];
            if (p-deck).xy().norm()<0.78 { continue; }
            if axes[1].dot(&(deck-hub))*from[1]<0. { continue; }
            half[1] = half[1].max(axes[1].dot(&(deck-hub)).abs()+0.72);
        }
    }
    let mut enter = 0.0_f64;
    let mut exit = 1.0_f64;
    let mut side = usize::from(from[1].abs()-half[1] > from[0].abs()-half[0]);
    for j in 0..2 {
        let delta = to[j]-from[j];
        if delta.abs()<1e-8 {
            if from[j].abs()>=half[j] { return goal; }
            continue;
        }
        let a = (-half[j]-from[j])/delta;
        let b = (half[j]-from[j])/delta;
        if a.min(b)>enter { enter=a.min(b); side=j; }
        exit=exit.min(a.max(b));
    }
    if enter>=exit { return goal; }
    let tangent = 1-side;
    let mut next = from;
    next[side] = from[side].signum()*(half[side]+0.18);
    // If the requested point lies inside, hold on the near side.
    next[tangent] = if exit>=1. { to[tangent] } else if to[tangent].abs()>half[tangent] {
        to[tangent].signum()*(half[tangent]+0.24)
    } else {
        (from[tangent]+enter*(to[tangent]-from[tangent])).signum()*(half[tangent]+0.24)
    };
    let mut via = hub + axes[0]*next[0] + axes[1]*next[1];
    via.z = goal.z;
    via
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
    pub(super) fn add_rune_rotor(&mut self, court: &Court) {
        let rune = &court.rune;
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

    pub(crate) fn turn_rune(&mut self, court: &Court, angle: f64) {
        if let Some((handle, _)) = self.rune_rotor {
            self.bodies[handle].set_next_kinematic_rotation(UnitQuaternion::from_euler_angles(
                angle,
                0.,
                n(&court.rune, "axis_yaw"),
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
        if r.design_slot() == 2764 {
            return self.add_as4_deck(handle,r,yaw,design);
        }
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

    fn add_as4_deck(
        &mut self,
        handle: RigidBodyHandle,
        r: &Robot,
        yaw: f64,
        design: &Value,
    ) -> ColliderHandle {
        let size = p3(&design["chassis_size_m"]);
        let hull = self.colliders.insert_with_parent(
            ColliderBuilder::cuboid(0.149,0.149,0.022)
                .translation(vector![0.,0.,0.022]).friction(0.6).build(),
            handle, &mut self.bodies,
        );
        for dr in &r.drones {
            let bay = self.bodies.insert(RigidBodyBuilder::kinematic_position_based()
                .translation(vector![dr.x, dr.y, r.z]).rotation(Vector::z()*yaw).build());
            for offset in [-0.073,0.073] {
                self.colliders.insert_with_parent(
                    ColliderBuilder::cuboid(0.073,0.001,0.077)
                        .translation(vector![0.,offset,0.121]).build(), bay, &mut self.bodies);
            }
            self.bay_bodies[self.drone_bodies.len()].push(bay);
            let pad = self.bodies.insert(
                RigidBodyBuilder::kinematic_position_based()
                    .translation(vector![dr.x, dr.y, r.z + size.z - dr.lift_drop_m - 0.004])
                    .rotation(Vector::z() * yaw)
                    .build(),
            );
            self.colliders.insert_with_parent(
                ColliderBuilder::cuboid(0.071, 0.071, 0.004)
                    .restitution_combine_rule(CoefficientCombineRule::Min)
                    .friction(0.7)
                    .build(),
                pad,
                &mut self.bodies,
            );
            self.lift_bodies[self.drone_bodies.len()].push(pad);
        }
        hull
    }

    pub(crate) fn drone_half_extents(&self, i: usize, k: usize) -> [f64; 3] {
        let guard = self.bodies[self.drone_bodies[i][k]].colliders()[0];
        self.colliders[guard].compute_aabb().half_extents().into()
    }

    // At the exposed edge the impact normal is set by the banked guard.
    // Use the finite face itself, with no added thickness or hit margin.
    pub(crate) fn drone_plate_contact(
        &self, i: usize, k: usize, p: [f64; 3], plate: &structures::Plate,
    ) -> Option<rapier3d::parry::query::Contact> {
        let guard = &self.colliders[self.bodies[self.drone_bodies[i][k]].colliders()[0]];
        let mut guard_pose = *guard.position();
        guard_pose.translation.vector = Vector::from(p);
        let n = Vector::from(plate.normal);
        let u = vector![-n.y, n.x, 0.].normalize();
        let rotation = UnitQuaternion::from_matrix(&nalgebra::Matrix3::from_columns(&[u, n.cross(&u), n]));
        let pose = Isometry::from_parts(Vector::from(plate.center).into(), rotation);
        let face = Cuboid::new(vector![plate.width / 2., plate.height / 2., 0.]);
        rapier3d::parry::query::contact(&pose, &face, &guard_pose, guard.shape(), 0.)
            .expect("cuboid and rounded guard contact")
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
        // flight_cage.mjs corner pads, 4.4 mm across, at +/-42 mm.
        let span=0.5*n(design,"size_m")-0.003;
        let guard = ColliderBuilder::round_cuboid(span,span,0.042,0.0022)
            .density(0.)
            .active_events(ActiveEvents::CONTACT_FORCE_EVENTS)
            .friction(0.65)
            .restitution(0.35)
            .build();
        self.colliders.insert_with_parent(guard, body, &mut self.bodies);
        body
    }

    pub(super) fn drive_drones(
        &mut self,
        i: usize,
        court: &Court,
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
        let yaw = n(&court.hangars[&r.team], "yaw") - std::f64::consts::FRAC_PI_2;
        let along = vector![yaw.cos(),yaw.sin(),0.];
        let out = vector![-yaw.sin(),yaw.cos(),0.];
        let slope = (std::f64::consts::PI/24.).tan();
        let enabled = r.alive && !r.red_card;
        let arm=mechanisms::rotor_arm(r.design_slot());
        let opening = r.design_slot()==2764 && r.drones.iter().any(Drone::wants_open);
        for (k, dr) in r.drones.iter_mut().enumerate() {
            let offset=self.rigs[i].lift_offset(k);
            let dz=Vector::z()*offset.z;
            dr.shaft_rad_s=[0.;4];
            let side = along * if k%2==0 { -1. } else { 1. };
            if dr.is_as4 {
                if enabled {
                    dr.deck_time = (dr.deck_time + if opening { PHYSICS_DT } else { -PHYSICS_DT }).clamp(0.,2.85);
                }
                dr.move_rail(now,enabled);
                let travel = if k<2 {0.13735} else {0.07735};
                let home = Vector::from(dr.dock) - side*((1.-dr.spread())*travel);
                let center = home + dz - (side*slope+Vector::z())*dr.lift_drop_m;
                self.bodies[self.bay_bodies[i][k]].set_next_kinematic_translation(
                    home-side*(crate::season2027::AS4_STROKE*slope)-Vector::z()*(dr.dock[2]-r.z));
                self.bodies[self.lift_bodies[i][k]]
                    .set_next_kinematic_translation(center - Vector::z() * (0.0442 + 0.004));
                if dr.state == "docked" {
                    self.bodies[self.drone_bodies[i][k]].set_next_kinematic_translation(center);
                }
            } else if dr.state == "docked" {
                dr.move_lift(PHYSICS_DT, r.alive && !r.red_card);
                let center = dz+vector![dr.dock[0], dr.dock[1], dr.dock[2] - dr.lift_drop_m];
                self.bodies[self.lift_bodies[i][k]]
                    .set_next_kinematic_translation(center - Vector::z() * (0.0442 + 0.004));
                self.bodies[self.drone_bodies[i][k]].set_next_kinematic_translation(center);
            }
            let body = &mut self.bodies[self.drone_bodies[i][k]];
            let cmd = &action.rpc["drones"][dr.index.to_string()];
            let (p, mut v) = (*body.translation(), *body.linvel());
            dr.previous = p.into();
            body.reset_forces(false);
            body.reset_torques(false);
            let usable = dr.battery_wh > 0. && dr.integrity > 1e-9 && r.alive && !r.red_card;
            if dr.state == "docked" && dr.charge_until > 0. && r.alive && !r.red_card {
                if dr.captured_at.is_some() { continue; }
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
                && (if dr.is_as4 {
                    dr.state=="down" || (dr.deck_time>=2.82 && dr.grip<=1e-6 && dr.lift_drop_m.abs()<1e-6)
                } else { dr.lift_drop_m < 1e-6 })
                && (cmd["launch"] == true || goal.is_some() || stick.is_some());
            if dr.state == "docked" || dr.state == "down" {
                if takeoff {
                    let from_rail = dr.state == "docked";
                    body.set_body_type(RigidBodyType::Dynamic, true);
                    dr.state = "flying".into();
                    dr.motor_thrust = mass * G;
                    dr.commanded_accel = [0.; 3];
                    dr.departure = if from_rail && dr.is_as4 {
                        // At the end of the constrained stroke transfer its tangent velocity once.
                        v = (Vector::z()+side*slope)*1.3;
                        body.set_linvel(v,true);
                        dr.released_at = Some(now-PHYSICS_DT);
                        let row = if k < 2 {0.} else {0.32};
                        Some((Vector::from(dr.dock) + side*0.60 + out*row).into())
                    } else if !dr.is_as4 && (Vector::from(dr.dock) - p).norm() < radius {
                        let axis = vector![r.x - n(&court.rune, "x"), r.y - n(&court.rune, "y"), 0.];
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
            let ground = field_height(court, p.x, p.y, true);
            let remaining = dr.recover_until - now;
            let recovering = remaining > 0.;
            let elapsed = n(&sim["drone_impact"], "recovery_s") - remaining;
            let dock = Vector::from(dr.dock);
            let landing = cmd["land"] == true && !recovering;
            // On a crossing to a rear station or back to the hangar, clear
            // the full receiver before descending. This is a velocity command
            // through the attitude controller, not a position correction.
            let navigate = |mut target: Vector<f64>| {
                // The final cradle approach already has reserved lanes and
                // deadlines. Do not divert it around its own platform.
                if dr.approach.is_none() || (target-dock).xy().norm()>1.0 {
                    target = around_rune(court, p, target, radius);
                }
                if dr.approach.is_none() && dr.assignment.as_deref()!=Some("attack") {
                    return seek(target-p,speed,climb);
                }
                for (side,base) in &court.bases {
                    let dx = p.x-base[0];
                    let tx = target.x-base[0];
                    // Keep transit altitude until across, even when the final
                    // waypoint is below the receiver and still far away.
                    let crossing = dr.rear_base == Some(side.as_str()) && dx*tx<0.;
                    if !crossing && (dx.abs()>2. || (p.y-base[1]).abs()>1.2) { continue; }
                    if dx*tx>0. && dx.abs()>0.21 { continue; }
                    let clearance = height_at(court,base[0],base[1])+1.45;
                    target.z = target.z.max(clearance);
                    if p.z<clearance-0.12 && dx.abs()<0.65 && dx*tx<0. {
                        target.x=p.x;
                        target.y=p.y;
                    }
                }
                seek(target-p, speed, climb)
            };
            let mut wanted = if recovering && elapsed < 0.18 {
                // The first response is to level the craft, preserving the
                // outgoing velocity produced by the contact solver.
                v
            } else if recovering && (elapsed < 0.85 || goal.is_none()) {
                seek(Vector::from(dr.escape.unwrap_or(p.into())) - p, speed, climb)
            } else if let Some(home) = dr.home_target(now) {
                let capture = n(flight, "dock_radius_m").min(if dr.is_as4 {0.002} else {0.018});
                let positioned = if dr.is_as4 {
                    (dock.x-p.x).hypot(dock.y-p.y)<capture && (dock.z-p.z).abs()<0.0015
                        && (body.rotation()*Vector::x()).dot(&along)>0.9998 && dr.grounded
                        && v.norm()<0.08
                } else { (dock-p).norm()<capture };
                if now+1e-8 >= dr.land_at && positioned && v.norm()<n(flight,"dock_speed_mps")
                    && body.angvel().norm()<1. && (body.rotation()*Vector::z()).z>0.99
                {
                    if dr.is_as4 { dr.capture_as4(now); } else { dr.latch(now); }
                    body.set_body_type(RigidBodyType::KinematicPositionBased,true);
                    let seat_yaw = if dr.is_as4 { yaw } else { r.heading };
                    body.set_position(Isometry::new(dock,Vector::z()*seat_yaw),true);
                    body.set_linvel(Vector::zeros(), true);
                    body.set_angvel(Vector::zeros(), true);
                    continue;
                }
                navigate(Vector::from(home))
            } else if now < dr.launch_until {
                // Clear the roof vertically before moving sideways past the post.
                let t = 1. - (dr.launch_until - now) / n(flight, "launch_s");
                let mut target = if t > (if dr.is_as4 {0.23} else {0.45}) {
                    dr.departure
                        .map(Vector::from)
                        .unwrap_or(Vector::from(dr.previous))
                } else if dr.departure.is_some() {
                    if dr.is_as4 { dock + side * 0.085 } else { dock }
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
                if court
                    .hangars
                    .as_object()
                    .unwrap()
                    .values()
                    .any(|h| (p.x - n(h, "x")).hypot(p.y - n(h, "y")) < 1.2)
                {
                    target.z = ceiling;
                }
                navigate(target)
            } else if let Some(input) = stick {
                let scale = speed / input.x.hypot(input.y).max(1.);
                let velocity = vector![input.x * scale, input.y * scale, input.z.clamp(-1., 1.) * climb];
                let via = around_rune(court, p, p+velocity, radius);
                if via == p+velocity { velocity } else { seek(via-p,velocity.xy().norm(),climb) }
            } else {
                Vector::zeros()
            };
            // Low-frequency station-keeping corrections. Use simulation time
            // and different phases for each craft, without sampling match RNG.
            // Finish yaw alignment while recognizing the plate. Hold the
            // attack line without adding the idle hover oscillation.
            let attack_heading = dr.rear_attack_heading().filter(|_| !recovering);
            if !landing && !recovering && dr.approach.is_none() && now >= dr.launch_until && attack_heading.is_none() {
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
            protect_airspace(court, &r.team, p, &mut wanted, radius);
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
            let heading = if dr.is_as4 && (dr.approach.is_some() || now < dr.launch_until) {
                along.y.atan2(along.x)
            } else if dr.approach.is_some() && (p-dock).norm()<1. {
                r.heading
            } else if let Some(heading) = attack_heading {
                heading
            } else if let Some(guard) = dr.guard.as_ref().filter(|_| goal.is_some() && dr.approach.is_none()
                && !recovering && now >= dr.launch_until) {
                // Turn through the same yaw-rate controller as a normal approach.
                guard.look
            } else if v.x.hypot(v.y) > 0.6 && !recovering {
                v.y.atan2(v.x)
            } else {
                yaw
            };
            let turn = (heading - yaw).sin().atan2((heading - yaw).cos());
            let desired_rates = vector![error.x * 24., error.y * 24., (turn * 4.).clamp(-3., 3.)];
            let torque = (desired_rates - rates).component_mul(&moments(mass, radius)) * 54.;
            let limit = max_force * radius * 0.26;
            // Zero collective also removes all differential roll/pitch authority
            // in mix_rotors. Keep thrust available to right a tumbling aircraft.
            let collective = (force.z / up.z.max(tilt.cos())).min(max_force) * (up.z * 2.).clamp(0.25, 1.);
            dr.motor_thrust += (collective - dr.motor_thrust) * (1. - (-PHYSICS_DT / MOTOR_TAU).exp());
            let blade = n(design,"rotor_radius_m");

            let mut delivered = torque.map(|t| t.clamp(-limit,limit));
            let (mut rotors, scale) = mix_rotors(dr.motor_thrust,max_force,arm,delivered);
            delivered.x *= scale;
            delivered.y *= scale;
            delivered.z=mix_yaw(&mut rotors,max_force,delivered.z,blade,n(design,"hover_efficiency"));
            dr.shaft_rad_s=std::array::from_fn(|k| (if k%2==0{1.}else{-1.})*(rotors[k].max(0.)*2./(AIR*disc)).sqrt()/(0.1*blade));
            for (j,f) in rotors.iter().enumerate(){
                delivered+=self.rigs[i].rotor_offset(k,j).cross(&(Vector::z()* *f));
            }
            body.add_torque(q * delivered, true);
            body.add_force(up * dr.motor_thrust, true);
            // Thrust is nonnegative. Evaluate T^(3/2) with the same IEEE operations
            // in the player and replay verifier, independent of the linked pow().
            // Each rotor has one quarter of the total disc area.
            let induced = 2. * rotors.iter().map(|t| t*t.sqrt()).sum::<f64>();
            dr.power_w = induced / (2. * AIR * disc).sqrt() / n(design, "hover_efficiency")
                + n(design, "avionics_w");
            dr.battery_wh = (dr.battery_wh - dr.power_w * PHYSICS_DT / 3600.).max(0.);
        }
        r.motor_power_w = r.drones.iter().map(|d| d.power_w).sum();
        r.power_w = 0.;
    }

    // R61 / R67: intersect the real guard, including tilt and bevel, with the
    // vertical prism above each restricted footprint on every physics step.
    pub(crate) fn air_violation(&self, i: usize, r: &Robot, court: &Court) -> Option<&'static str> {
        for (k, dr) in r.drones.iter().enumerate() {
            if dr.state == "docked" || dr.state == "disabled" { continue; }
            let body = &self.bodies[self.drone_bodies[i][k]];
            let guard = &self.colliders[body.colliders()[0]];
            let bounds = guard.compute_aabb();
            if bounds.mins.x < 0. || bounds.mins.y < 0.
                || bounds.maxs.x > court.width || bounds.maxs.y > court.height {
                return Some("R51");
            }
            for zone in &court.forbidden {
                let Some(rule) = air_rule(zone, &r.team) else { continue };
                let (x,y,w,h) = (n(zone,"x"),n(zone,"y"),n(zone,"w"),n(zone,"h"));
                if bounds.maxs.x < x || bounds.mins.x > x+w || bounds.maxs.y < y || bounds.mins.y > y+h { continue; }
                let wall = Cuboid::new(vector![w/2., h/2., bounds.half_extents().z]);
                let pose = Isometry::translation(x+w/2., y+h/2., bounds.center().z);
                if rapier3d::parry::query::intersection_test(guard.position(),guard.shape(),&pose,&wall).unwrap() {
                    return Some(rule);
                }
            }
        }
        None
    }

    pub(super) fn read_drones(&self, robots: &mut [Robot], now: f64, sim: &Value, hits: &[ContactImpulse]) {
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
                    dr.grounded |= pair.manifolds.iter().any(|m| m.data.normal.z * sign > 0.5);
                }
                for hit in hits {
                    let outward = if hit.colliders[0] == guard { -hit.impulse }
                        else if hit.colliders[1] == guard { hit.impulse } else { continue };
                    let impulse = outward.norm();
                    if impulse <= 0. || impulse < n(impact, "min_impulse_n_s") { continue; }
                    let normal = outward / impulse;
                    if (body.linvel() - before).dot(&normal) >= n(impact, "min_normal_speed_mps") {
                        dr.recover(now, impact, normal.into());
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
