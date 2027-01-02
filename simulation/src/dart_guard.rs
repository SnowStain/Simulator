//! An onboard tracker gets timestamped sensor samples, never the launch
//! command, guidance error, detector rail position or a future dart pose.
use super::*;

type Point = [f64; 3];

#[derive(Clone, Default)]
pub(crate) struct DartGuard {
    pub(crate) goal: Point,
    pub(crate) look: f64,
    lens: Option<f64>,
    shutter: u64,
    samples: [(f64, Point); 10],
    count: usize,
    meeting: Option<(f64, Point)>,
}

impl DartGuard {
    // Same stabilized camera, aperture, resolution and exposure rate as
    // commandView.ts. Offset is measured at the airframe, not at the base.
    fn expose(&mut self, d: &Drone, now: f64) -> Option<f64> {
        let [x, y, z, w] = d.quaternion;
        let course = (2. * (x * y + w * z)).atan2(1. - 2. * (z * z + y * y));
        let yaw = self.lens.get_or_insert(course);
        let angle = course - *yaw;
        *yaw += (angle.sin().atan2(angle.cos()) * (1. - (-3. * DT).exp())).clamp(-1.4 * DT, 1.4 * DT);
        let exposure = (now * 15.).floor() as u64;
        if exposure == self.shutter {
            return None;
        }
        self.shutter = exposure;
        Some(*yaw)
    }

    // Opposing hangars both number their first aircraft 1. Independent camera
    // channels prevent simultaneous launches from sharing the same errors.
    fn channels(team: &str) -> u32 {
        if team == "blue" {
            25
        } else {
            21
        }
    }

    fn measure(
        d: &Drone,
        yaw: f64,
        tip: Point,
        ix: usize,
        seed: i64,
        tick: u64,
        channel: u32,
    ) -> Option<Point> {
        let (sy, cy) = yaw.sin_cos();
        let (sp, cp) = (-0.24_f64).sin_cos();
        let f = 54. / 39_f64.to_radians().tan();
        let [x, y, z] = [tip[0] - d.x, tip[1] - d.y, tip[2] - d.z];
        let along = x * cy + y * sy;
        let depth = along * cp + z * sp;
        // Apparent width of the front trigger, in pixels.
        if depth < 0.01 || 0.04510 * f / depth < [0.17, 0.155, 0.14, 0.125][ix] {
            return None;
        }
        let u = f * (y * cy - x * sy) / depth;
        let v = f * (z * cp - along * sp) / depth;
        if u.abs() > 96. || v.abs() > 54. {
            return None;
        }
        // Image centre fitting and range resolution. Errors perturb the
        // observation, never the dart, contact radius or result.
        let pixel = [1.4, 0.87, 0.53, 0.375][ix];
        let range = depth * (1. + d.sensor_error(seed, tick, channel) * pixel * 0.012);
        let across = (u + d.sensor_error(seed, tick, channel + 1) * pixel) * range / f;
        let up = (v + d.sensor_error(seed, tick, channel + 2) * pixel) * range / f;
        let forward = range * cp - up * sp;
        Some([d.x + forward * cy - across * sy, d.y + forward * sy + across * cy, d.z + range * sp + up * cp])
    }

    // Remove gravity, fit velocity and position over a rolling time window,
    // then restore gravity and solve for the descending crossing of a layer.
    fn predict(&mut self, now: f64, p: Point, gravity: f64, min: usize) -> Option<(Point, Point)> {
        if self.count > 0 {
            let (at, old) = self.samples[self.count - 1];
            let displacement = (p[0] - old[0]).hypot(p[1] - old[1]).hypot(p[2] - old[2]);
            if now - at > 0.16 || displacement > (now - at) * 22. + 0.6 {
                self.count = 0;
            }
        }
        if self.count == self.samples.len() {
            self.samples.rotate_left(1);
            self.count -= 1;
        }
        self.samples[self.count] = (now, p);
        self.count += 1;
        if self.count < min {
            return None;
        }
        let mut sum = [0.; 3];
        let mut product = [0.; 3];
        let (mut t, mut tt) = (0., 0.);
        for &(at, mut pos) in &self.samples[..self.count] {
            let dt = at - now;
            t += dt;
            tt += dt * dt;
            pos[2] += 0.5 * gravity * dt * dt;
            for j in 0..3 {
                sum[j] += pos[j];
                product[j] += dt * pos[j];
            }
        }
        let n = self.count as f64;
        let den = n * tt - t * t;
        if den < 1e-6 {
            return None;
        }
        let v: Point = std::array::from_fn(|j| (n * product[j] - sum[j] * t) / den);
        let fit = std::array::from_fn(|j| (sum[j] - v[j] * t) / n);
        (v[0].hypot(v[1]) >= 4.).then_some((fit, v))
    }

    fn reachable(d: &Drone, design: &Value, t: f64, p: Point, gravity: f64) -> bool {
        // Allow time for banking. The full flight controller still has to
        // fly the route, respecting inertia, obstructions and forbidden zones.
        let dt = t - 0.12;
        if dt <= 0. || (d.z - p[2]).abs() > dt * n(design, "climb_mps") {
            return false;
        }
        let (dx, dy) = (p[0] - d.x, p[1] - d.y);
        let dist = dx.hypot(dy);
        let speed = n(design, "speed_reference_mps");
        let along = (dx * d.vx + dy * d.vy) / dist.max(1e-8);
        let accel = gravity * n(design, "tilt_limit_rad").tan();
        let ramp = ((speed - along) / accel).clamp(0., dt);
        dist <= (along + 0.5 * accel * ramp) * ramp + speed * (dt - ramp)
    }

    fn aim(&mut self, d: &Drone, design: &Value, now: f64, g: f64, layer: f64, p: Point, v: Point) {
        let disc = v[2] * v[2] + 2. * g * (p[2] - layer);
        if disc <= 0. {
            return;
        }
        let dt = (v[2] + disc.sqrt()) / g;
        let goal = [p[0] + v[0] * dt, p[1] + v[1] * dt, layer];
        // Ignore the spring-rail transition. It cannot provide a ballistic
        // fit until the tail is clear and the initial bend has settled.
        if dt > FLIGHT * 0.70 || !Self::reachable(d, design, dt, goal, g) {
            return;
        }
        self.meeting = Some((now + dt, goal));
    }
}

impl Engine {
    pub(super) fn scan_dart_approaches(&mut self) {
        let Some(world) = &self.physics else { return };
        let now = self.time();
        for i in 0..self.robots.len() {
            let r = &self.robots[i];
            if !r.alive
                || r.red_card
                || !r
                    .drones
                    .iter()
                    .any(|d| d.air_skill.is_some() && d.assignment.as_deref() == Some("intercept"))
            {
                continue;
            }
            let attacker = opponent(&r.team);
            let gate = &self.darts[attacker];
            let hardware = &self.robot_models[&r.design_slot().to_string()]["drone"];
            let g = n(&self.sim, "gravity_mps2");
            let ceiling = n(&self.sim["drone_flight"], "ceiling_m") - 0.1;
            let station =
                if gate.target == Target::Outpost { &self.outposts[&r.team] } else { &self.bases[&r.team] };
            // The open-gate notice identifies the protected structure. Stage
            // alongside the approach, off the line, facing the opposing gate.
            let start = self.dart_arc(attacker, false).start;
            let bearing = (start[1] - station.y).atan2(start[0] - station.x);
            let (s, c) = bearing.sin_cos();
            // The sensor sees only current airborne geometry, never a Flight.
            let mut tips = [[0.; 3]; 4];
            let count = gate.flights.len().min(tips.len());
            for (tip, f) in tips.iter_mut().zip(&gate.flights) {
                *tip =
                    self.dart_arc(attacker, f.target == Target::Outpost).sample(f, now, gate.detector(now).0);
            }
            let online = !r.main_offline() && r.fpv_blocked_until <= now;
            let channel = DartGuard::channels(&r.team);
            for (k, d) in self.robots[i].drones.iter_mut().enumerate() {
                let Some(skill) = d.air_skill.filter(|_| d.assignment.as_deref() == Some("intercept")) else {
                    continue;
                };
                let mut guard = d.guard.take().unwrap_or_default();
                let ix = skill.air_index();
                let z = ceiling - 0.07 - k as f64 * 0.18;
                let lane = if k % 2 == 0 { 0.42 } else { -0.42 };
                let home = [station.x + 1.15 * c - lane * s, station.y + 1.15 * s + lane * c, z];
                guard.look = (start[1] - d.y).atan2(start[0] - d.x);
                if !online
                    || d.state != "flying"
                    || d.grounded
                    || d.battery_wh <= 0.
                    || d.approach.is_some()
                    || d.launch_until > now
                    || d.recover_until > now
                    || !matches!(d.mission, drone2027::Mission::Positioning { .. })
                {
                    guard.meeting = None;
                    guard.count = 0;
                    guard.lens = None;
                } else if let Some(yaw) = guard.expose(d, now) {
                    for &tip in &tips[..count] {
                        let Some(p) = DartGuard::measure(d, yaw, tip, ix, self.seed, self.tick, channel)
                        else {
                            continue;
                        };
                        if !world.drone_sees_point(i, k, [d.x, d.y, d.z], tip) {
                            continue;
                        }
                        if let Some((pos, velocity)) = guard.predict(now, p, g, [8, 7, 6, 5][ix]) {
                            guard.aim(d, hardware, now, g, z, pos, velocity);
                        }
                        break;
                    }
                }
                guard.meeting = guard.meeting.filter(|(t, _)| now <= *t + 0.12);
                guard.goal = guard.meeting.map_or(home, |(_, p)| p);
                d.guard = Some(guard);
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::AiDifficulty::{self, *};

    fn arena(seed: i64, skill: AiDifficulty) -> Engine {
        let mut m = Engine::new_with_terrain(
            seed,
            420.,
            "rmuc2027",
            Some(
                [
                    ("red".into(), vec![crate::Deployment { slot: 6, model: 2764 }]),
                    ("blue".into(), vec![crate::Deployment { slot: 6, model: 2761 }]),
                ]
                .into(),
            ),
            None,
            true,
        )
        .unwrap();
        m.set_ai_difficulty(skill);
        m.advance(&json!({"player_drive":true,"player_field":true,"step_base_armor":true}));
        m
    }

    #[test]
    fn guard_rejects_occlusion_reverse_view_and_unreachable_meetings() {
        let e = arena(42, Final);
        let d = &e.robots[0].drones[0];
        let hardware = &e.robot_models[&e.robots[0].design_slot().to_string()]["drone"];
        let red = DartGuard::channels("red");
        assert!(DartGuard::measure(d, 0., [d.x - 7., d.y, d.z], 3, 42, 0, red).is_none());
        assert!(DartGuard::measure(d, 0., [d.x + 7., d.y, d.z + 7.], 3, 42, 0, red).is_none());
        let tip = [d.x + 7., d.y, d.z];
        let a = DartGuard::measure(d, 0., tip, 3, 42, 0, red).unwrap();
        let b = DartGuard::measure(d, 0., tip, 3, 42, 0, DartGuard::channels("blue")).unwrap();
        assert_ne!(a, b);
        assert_eq!(Some(a), DartGuard::measure(d, 0., tip, 3, 42, 0, red));
        let b = &e.bases["red"];
        let world = e.physics.as_ref().unwrap();
        assert!(!world.drone_sees_point(0, 0, [b.x - 0.6, b.y, b.z + 0.25], [b.x + 0.6, b.y, b.z + 0.25]));
        assert!(!DartGuard::reachable(d, hardware, 0.2, [d.x + 1., d.y, d.z], 9.81));
        let mut guard = DartGuard::default();
        for tick in 0..4 {
            assert!(guard.predict(tick as f64 * DT, [0.5 * tick as f64, 0., 1.], 9.81, 5).is_none());
        }
        assert!(guard.predict(1., [10., 0., 1.], 9.81, 5).is_none());
        assert_eq!(guard.count, 1);
    }

    #[derive(Default)]
    struct Trial {
        seen: usize,
        tracked: usize,
        caught: usize,
        hit: usize,
        missed: usize,
    }

    // One real take-off per side from the two different hangars. The isolated
    // sensor trial gives one aircraft per side time to deploy. The gate trial
    // instead runs the ordinary attack / scout / intercept rotation from spawn.
    fn trial(seed: i64, skill: AiDifficulty, target: &str, gate_only: bool, trace: bool, result: &mut Trial) {
        let mut e = arena(seed, skill);
        let modes = json!({"red":{"6":"ai"},"blue":{"6":"ai"}});
        let commander = Default::default();
        let fire = 740 + (seed as u64 * 19) % 80;
        if !gate_only {
            e.tick = 480;
            for i in 0..2 {
                e.assign_flight(i, Some(1), "intercept", Some(skill)).unwrap();
            }
        }
        let mut detected = [None; 2];
        let mut tracked = [None; 2];
        while e.tick < fire + 46 {
            for team in ["red", "blue"] {
                if e.tick == 600 {
                    e.dart_order(team, "dart_open", &json!(target)).unwrap();
                }
                if e.tick == fire {
                    e.dart_order(team, "dart_fire", &json!(true)).unwrap();
                }
            }
            let mut commands = json!({});
            if gate_only {
                e.command_ai_hangars(&modes, &mut commands, &commander);
                if let Some(a) = commands["commander"].as_array_mut() {
                    a.retain(|o| o["slot"] == 6);
                }
            }
            let now = e.time();
            e.advance(&commands);
            for r in &e.robots {
                let shooter = opponent(&r.team);
                let side = usize::from(shooter == "blue");
                for d in &r.drones {
                    let Some(g) = &d.guard else { continue };
                    if g.count > 0 {
                        detected[side].get_or_insert(now);
                    }
                    if g.meeting.is_some() {
                        tracked[side].get_or_insert(now);
                    }
                }
            }
            for v in &e.events {
                let side = usize::from(v["team"] == "blue");
                if v["type"] == "dart_hit" {
                    result.hit += 1;
                } else if v["type"] == "dart_miss" && v["drone"].is_string() {
                    result.caught += 1;
                } else if v["type"] == "dart_miss" {
                    result.missed += 1;
                } else {
                    continue;
                }
                if trace || seed < 2 || (v["drone"].is_string() && result.caught == 1) {
                    println!(
                        "{skill:?} {seed} {} launch={:.2} seen={:?} solution={:?} resolution={} {} {}",
                        v["team"],
                        fire as f64 * DT,
                        detected[side],
                        tracked[side],
                        v["time"],
                        v["type"],
                        v["reason"]
                    );
                }
            }
        }
        result.seen += detected.iter().flatten().count();
        result.tracked += tracked.iter().flatten().count();
    }

    #[test]
    #[ignore = "flight calibration, run independently with --release --ignored --nocapture"]
    fn graded_drone_interception_flights() {
        let count = std::env::var("UC_GUARD_SEEDS").ok().map(|v| v.parse().unwrap()).unwrap_or(200);
        let trace = std::env::var("UC_GUARD_TRACE").as_deref() == Ok("1");
        let gate = std::env::var("UC_GUARD_GATE").as_deref() != Ok("0");
        let target = std::env::var("UC_GUARD_TARGET").unwrap_or_else(|_| "fixed".into());
        std::thread::scope(|scope| {
            for skill in [Group, Top16, Top8, Final] {
                let target = &target;
                scope.spawn(move || {
                    let mut r = Trial::default();
                    std::thread::scope(|workers| {
                        let tasks: Vec<_> = (0..3).map(|offset| workers.spawn(move || {
                            let mut part = Trial::default();
                            for seed in (offset..count).step_by(3) {
                                trial(seed, skill, target, gate, trace, &mut part);
                            }
                            part
                        })).collect();
                        for task in tasks {
                            let part = task.join().unwrap();
                            r.seen += part.seen;
                            r.tracked += part.tracked;
                            r.caught += part.caught;
                            r.hit += part.hit;
                            r.missed += part.missed;
                        }
                    });
                    println!("{skill:?} {target} gate={gate} shots={} seen={} tracked={} intercepted={} hit={} missed={}",
                        count*2, r.seen, r.tracked, r.caught, r.hit, r.missed);
                    assert_eq!(r.caught + r.hit + r.missed, count as usize * 2);
                    assert!(r.seen >= r.tracked);
                });
            }
        });
    }
}
