//! Driving contact with the field. Keep the suspension, scoring surfaces,
//! sight rays and robot-to-robot collisions on the original articulated hull.
use super::*;

include!("field_envelopes.in");

// Ordinary bodies and ray queries use group 1. Only unparented field solids
// retain group 3. Apply the same mask during CCD and in the contact solver.
const FIELD_ONLY: InteractionGroups = InteractionGroups::new(Group::GROUP_2, Group::GROUP_3);

pub(super) fn ordinary() -> QueryFilter<'static> {
    QueryFilter::default().groups(InteractionGroups::default())
}

// Clip the profile against the measured supporting planes. Some directions
// are redundant after rounding to whole millimetres. Do not assume consecutive
// planes always intersect on the perimeter.
fn bumper(r: &Robot, planes: [[u16; 32]; 2], travel: f64, radius: f64) -> SharedShape {
    let [open, folded] = planes;
    let mut polygon = vec![[-1., -1.], [1., -1.], [1., 1.], [-1., 1.]];
    let mut clipped = Vec::with_capacity(open.len());
    for (i, &mm) in open.iter().enumerate() {
        let (s, c) = (std::f64::consts::TAU * i as f64 / open.len() as f64).sin_cos();
        let distance = (mm as f64 + travel * (folded[i] as f64 - mm as f64)) / 1000.;
        let inside = |p: [f64; 2]| distance - c * p[0] - s * p[1];
        let mut a = *polygon.last().unwrap();
        for &b in &polygon {
            let (u,v) = (inside(a),inside(b));
            if (u < 0.) != (v < 0.) {
                let t = u / (u-v);
                clipped.push([a[0]+t*(b[0]-a[0]), a[1]+t*(b[1]-a[1])]);
            }
            if v >= 0. { clipped.push(b); }
            a = b;
        }
        std::mem::swap(&mut polygon, &mut clipped);
        clipped.clear();
    }
    // Cover the wheel shoulders, keeping the lower arc free to compress
    // and roll over card surfaces. Never turn the footprint into a skid.
    let mut points: Vec<_> = polygon.iter().flat_map(|&[x,y]| {
        [point![x,y,radius*0.75], point![x,y,2.*radius]]
    }).collect();
    // The A234 has asymmetric left and right active faces. Enclose the
    // detector corners in addition to the GLB's protective frame.
    if r.design_slot() == 2773 {
        for face in 0..4 {
            let (center, _, right, up) = armor_axes(r, face);
            for side in [-1., 1.] {
                let tip = center + right * side * SMALL_ARMOR_MM[0]/2000. - up * SMALL_ARMOR_MM[1]/2000.;
                points.push(point![tip.x, tip.y, radius*0.75]);
                points.push(point![tip.x, tip.y, 2.*radius]);
            }
        }
    }
    SharedShape::convex_hull(&points).expect("nonempty wheel and armour footprint")
}

pub(super) fn guard(r: &Robot, d: &Value, progress: f64, hull: &Collider) -> Option<SharedShape> {
    let slot = n(d, "slot") as u32;
    let mut parts = Vec::new();
    if let Some(planes) = chassis_planes(slot) {
        // Follow the measured axle extension, including the nonlinear portion
        // of the four-bar stroke. Fixed axles retain the same profile.
        let travel = if planes[0] == planes[1] { 0. } else {
            let span = |p| {
                let row = folding_infantry::pose(folding_infantry::geometry_slot(r), p);
                row[5] - row[4]
            };
            ((span(progress) - span(0.)) / (span(1.) - span(0.))).clamp(0., 1.)
        };
        let radius = n(d, "wheel_radius_m");
        parts.push((Isometry::identity(), bumper(r, planes, travel, radius)));
        // The old top box floated above the chassis. A 20 mm plate could
        // pass straight through the gap. Fill to the centre of that box,
        // preserving its original top throughout the fold.
        let bottom = 1.5 * radius;
        let top = hull.shape().compute_local_aabb().maxs.z - 0.06;
        parts.push((
            Isometry::translation(0., 0., (bottom+top)*0.5),
            SharedShape::cuboid(0.09, 0.10, (top-bottom)*0.5),
        ));
    } else if slot == 2735 || slot == 305 {
        // A solid wheel-to-wheel prism would prop a balancing chassis up
        // during a jump. Keep these plates separate from the articulated legs.
        let plates = if slot == 305 { BALANCE_PLATES } else { folding_infantry::plates(slot, progress) };
        for (i, center) in plates.into_iter().enumerate() {
            let rotation = UnitQuaternion::from_euler_angles(0., -15_f64.to_radians(),
                i as f64 * std::f64::consts::FRAC_PI_2);
            // sidePlate.json: front skin at x=0, back of housing at -19 mm.
            let half = 0.0095;
            let pos = Vector::from(center) - rotation * Vector::x() * half;
            parts.push((
                Isometry::from_parts(pos.into(), rotation),
                SharedShape::cuboid(half, SMALL_ARMOR_MM[0]/2000., SMALL_ARMOR_MM[1]/2000.),
            ));
        }
    } else {
        return None;
    }
    Some(SharedShape::compound(parts))
}

impl PhysicsWorld {
    pub(crate) fn seat_spawn_wheels(&mut self, court: &Court, robots: &mut [Robot]) {
        for (i,r) in robots.iter_mut().enumerate() {
            if !balance_model(self.season, r.design_slot()) { continue; }
            self.seat_training_wheels(court, i, r);
            self.bodies[self.handles[i]].set_translation(vector![r.x,r.y,r.z], true);
            self.last[i][2] = r.z;
        }
        self.bodies.propagate_modified_body_positions_to_colliders(&mut self.colliders);
        self.queries.update(&self.colliders);
    }

    // Training sets the chassis level before the first step. On a cross-slope
    // its uphill wheel can start *under* the mesh even at the leg stop.
    // Seat the tread from above before inserting the body. Never reposition
    // a moving robot or use a wall or a tunnel roof as a mounting surface.
    pub(crate) fn seat_training_wheels(&self, court: &Court, i: usize, r: &mut Robot) {
        if !balance_model(self.season, r.design_slot()) { return; }
        let d = &self.designs[i];
        let hip = n(d, "hip_height_m");
        let radius = n(d, "wheel_radius_m");
        let loaded = hip - radius;
        let yaw = UnitQuaternion::from_axis_angle(&Vector::z_axis(), r.heading);
        let nominal = n(d, "leg_nominal_m");
        r.z += (nominal - loaded).min(0.);
        let stop = n(d, "leg_min_m") - 0.01;
        let contacts = [-0.5, 0.5].map(|side| {
            let anchor = point![r.x, r.y, r.z]
                + yaw * vector![balance_axle_x(d), side * n(d, "track_m"), hip];
            self.tread_contact(anchor, yaw, radius, balance_tread_half_width(d), nominal + radius)
        });
        // Lower only as far as needed for the downhill tyre to touch.
        // Never lower the uphill leg through its mechanical stop.
        let mut lift = match contacts {
            [Some((a,_,_)), Some((b,_,_))] => (nominal-a.max(b)).min(0.).max(stop-a.min(b)),
            _ => 0.,
        };
        for (length, patch, _) in contacts.into_iter().flatten() {
            if length < stop
                && (height_at(court, patch.x, patch.y) - patch.z).abs() <= self.parameters.prediction_distance()
            {
                lift = lift.max(loaded - length);
            }
        }
        r.z += lift;
        // Publish the seated lengths on frame zero, before the first force update.
        r.legs = contacts.map(|hit| hit.map_or(nominal, |(length, _, _)| (length + lift).clamp(stop, nominal)));
    }

    pub(super) fn add_field_guards(&mut self, robots: &[Robot]) {
        for (_, c) in self.colliders.iter_mut() {
            if c.parent().is_some() {
                c.set_collision_groups(InteractionGroups::default());
            } else {
                let groups=c.collision_groups();
                c.set_collision_groups(InteractionGroups::new(groups.memberships,groups.filter-Group::GROUP_4));
            }
        }
        for (i,r) in robots.iter().enumerate() {
            if balance_model(self.season, r.design_slot()) {
                // Geometry fixed to the deck. Use a separate field contact so
                // free rollers carry normal load without braking the tread.
                let mut parts = Vec::new();
                if r.design_slot() == 2735 {
                    let deck = folding_infantry::pose(2735, 0.);
                    let base = Isometry::new(vector![0., 0., deck[1]], Vector::y() * -deck[2]);
                    // The front J8009 cases extend below the central deck.
                    for side in [-1., 1.] {
                        parts.push((Isometry::translation(0.069685, side * 0.1304, 0.147085),
                            SharedShape::capsule_y(0.0319, 0.038865)));
                    }
                    for x in [-0.235, 0.235] {
                        for y in [-0.103, 0.103] {
                            parts.push((base * Isometry::translation(x, y, -0.063),
                                SharedShape::capsule_y(folding_infantry::ROLLER_HALF_TREAD, 0.017)));
                        }
                    }
                } else {
                    // 305 forward roller bracket and lower plate in the CAD frame.
                    for y in [-0.097, 0.097] {
                        parts.push((Isometry::translation(0.15345, y, 0.16915), SharedShape::capsule_y(0.013, 0.015)));
                    }
                    for y in [-0.1265, 0.1265] {
                        parts.push((Isometry::translation(0.23057, y, 0.18955), SharedShape::ball(0.015)));
                    }
                    parts.push((Isometry::translation(0.202, 0., 0.202), SharedShape::cuboid(0.030, 0.075, 0.008)));
                }
                let deck = ColliderBuilder::compound(parts)
                    .density(0.).collision_groups(FIELD_ONLY)
                    .friction(0.).friction_combine_rule(CoefficientCombineRule::Min)
                    // Keep a predictive margin on these field contacts only.
                    // The tread and vertical suspension retain their exact radii.
                    .contact_skin(0.004).build();
                self.deck_contacts[i] = Some(self.colliders.insert_with_parent(
                    deck, self.handles[i], &mut self.bodies,
                ));
            }
            let hull = &self.colliders[self.hulls[i]];
            let Some(shape) = guard(r, &self.designs[i], r.transform_progress, hull) else { continue };
            // A fast impact can occur between the field query and solver
            // writeback. Predict one tick of travel without widening the roof.
            if !balance_model(self.season, r.design_slot()) {
                self.bodies[self.handles[i]].set_soft_ccd_prediction(r.speed_reference_mps * PHYSICS_DT);
            }
            let collider = ColliderBuilder::new(shape)
                .density(0.)
                .contact_skin(self.parameters.prediction_distance())
                .collision_groups(FIELD_ONLY)
                .friction(hull.friction())
                .restitution(hull.restitution())
                .active_events(hull.active_events())
                .contact_force_event_threshold(hull.contact_force_event_threshold())
                .build();
            self.field_guards[i] = Some(self.colliders.insert_with_parent(
                collider, self.handles[i], &mut self.bodies,
            ));
        }
    }

    // Both hulls must clear the same step before moving either of them.
    pub(super) fn check_fold(&self, i: usize, r: &Robot, progress: f64, hull: &Collider)
        -> Result<Option<(ColliderHandle, SharedShape)>, ()>
    {
        let body = self.handles[i];
        let pose = self.bodies[body].position();
        if !self.rigs[i].clear(self,i,r,progress){return Err(());}
        if (folding_infantry::sampled(r.design_slot()) || progress < r.transform_progress)
            && self.queries.intersection_with_shape(
                &self.bodies, &self.colliders, pose, hull.shape(),
                ordinary().exclude_rigid_body(body),
            ).is_some() {
            return Err(());
        }
        let Some(handle) = self.field_guards[i] else { return Ok(None) };
        let shape = guard(r, &self.designs[i], progress, hull).unwrap();
        let current = &self.colliders[handle];
        let mut blocked = false;
        self.queries.intersections_with_shape(
            &self.bodies, &self.colliders, pose, shape.as_ref(),
            QueryFilter::only_fixed().groups(FIELD_ONLY), |other| {
                let wall = &self.colliders[other];
                let depth = |s: &dyn Shape| {
                    rapier3d::parry::query::contact(pose, s, wall.position(), wall.shape(), 0.)
                        .ok().flatten().map_or(0., |c| (-c.dist).max(0.))
                };
                // A resting contact must not prevent withdrawal.
                blocked = depth(shape.as_ref()) > depth(current.shape()) + 1e-8;
                !blocked
            },
        );
        if blocked { Err(()) } else { Ok(Some((handle, shape))) }
    }
}
