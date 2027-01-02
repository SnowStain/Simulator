//! Per-side scout video. Reports are consumed by the commander only.
use super::*;

#[derive(Default)]
pub(super) struct Recon {
    bearings: BTreeMap<String, (f64, f64)>,
    reports: BTreeMap<String, Report>,
    // One confirmation deadline per uninterrupted camera/target encounter.
    exposure: BTreeMap<(u32, u32), (f64, f64)>,
}
struct Report {
    time: f64,
    advancing: bool,
    firing: bool,
    working: bool,
    retreating: bool,
}
impl Recon {
    pub fn sample(&mut self, e: &Engine, enemy: &str) {
        let now = e.time();
        self.reports.retain(|_, r| now - r.time < 1.5);
        self.bearings.retain(|_, (_, t)| now - *t < 0.5);
        self.exposure.retain(|_, (_, t)| now - *t <= 0.15);
        let Some(world) = &e.physics else { self.exposure.clear(); return };
        let Some((i, h)) = e.robots.iter().enumerate().find(|(_, r)| {
            r.team != enemy
                && r.role == "aerial"
                && r.alive
                && !r.red_card
                && !r.main_offline()
                && r.fpv_blocked_until <= now
        }) else {
            self.exposure.clear();
            return;
        };
        for (k, d) in h.drones.iter().enumerate() {
            if d.assignment.as_deref() != Some("scout")
                || d.state != "flying"
                || d.battery_wh <= 0.
                || d.grounded
                || d.approach.is_some()
                || d.launch_until > now
                || d.recover_until > now
            {
                continue;
            }
            // Match commandView.ts: body course, damped yaw, 78 degree vertical
            // aperture, 192x108 sensor and a fixed 0.24 rad downward tilt.
            let [x, y, z, w] = d.quaternion;
            let course = (2. * (x * y + w * z)).atan2(1. - 2. * (z * z + y * y));
            let (yaw, last) = self.bearings.entry(d.id.clone()).or_insert((course, now));
            let dt = (now - *last).max(0.);
            let angle = course - *yaw;
            *yaw += (angle.sin().atan2(angle.cos()) * (1. - (-3. * dt).exp()))
                .clamp(-1.4 * dt, 1.4 * dt);
            *last = now;
            let (sy, cy) = yaw.sin_cos();
            let (sp, cp) = (-0.24_f64).sin_cos();
            let fov = 39_f64.to_radians().tan();
            for (j, r) in e
                .robots
                .iter()
                .enumerate()
                .filter(|(_, r)| r.team == enemy && r.role != "aerial")
            {
                let points = Engine::sight_points(r);
                if !points.iter().any(|&p| {
                    let (dx, dy, dz) = (p[0] - d.x, p[1] - d.y, p[2] - d.z);
                    let along = dx * cy + dy * sy;
                    let depth = along * cp + dz * sp;
                    // At least two image pixels across a chassis.
                    depth > 0.01
                        && depth * 2. * fov * 2.
                            <= 108. * r.chassis_size_m[0].min(r.chassis_size_m[1])
                        && (dy * cy - dx * sy).abs() <= depth * fov * 192. / 108.
                        && (dz * cp - along * sp).abs() <= depth * fov
                        && world.drone_visible(i, k, j, [d.x, d.y, d.z], p)
                }) {
                    continue;
                }
                if let Some(skill) = d.air_skill {
                    let (ready, seen) = self.exposure.entry((d.index, r.slot)).or_insert_with(|| {
                        let ix = skill.air_index();
                        // More samples are needed to resolve a noisy track. Keep
                        // the uncertainty fixed over the entire visible segment.
                        let settle = [0.6, 0.35, 0.2, 0.1][ix];
                        let noise = d.sensor_error(e.seed, e.tick, r.slot)
                            * [4.0, 2.0, 1.39, 1.11][ix];
                        (now + settle + (2. - settle) * noise.powi(2), now)
                    });
                    *seen = now;
                    // A confirmation always uses this very sample. Losing the
                    // sightline before confirmation never reveals live state.
                    if now + 1e-8 < *ready { continue; }
                }
                let velocity = if enemy == "blue" { -r.vx } else { r.vx };
                self.reports.insert(
                    r.id.clone(),
                    Report {
                        time: now,
                        advancing: velocity > 0.75,
                        retreating: velocity < -0.75,
                        firing: now - r.last_shot_time < 0.6,
                        working: r.role == "heavy"
                            && (r.unit_pickup.is_some()
                                || matches!(r.arm_mode.as_str(), "pick" | "assembly")
                                || r.launcher == "installing"),
                    },
                );
            }
        }
        self.exposure.retain(|_, (_, t)| *t == now);
    }
    pub fn live(&self, id: &str, t: f64) -> bool {
        self.reports.get(id).is_some_and(|r| r.time == t)
    }
    pub fn advancing(&self, id: &str, t: f64) -> bool {
        self.reports
            .get(id)
            .is_some_and(|r| t - r.time < 1. && r.advancing)
    }
    pub fn working(&self, id: &str, t: f64) -> bool {
        self.reports.get(id).is_some_and(|r| t-r.time < 1. && r.working)
    }
    pub fn occupied(&self, id: &str, t: f64) -> bool {
        self.reports
            .get(id)
            .is_some_and(|r| t - r.time < 1. && (r.firing || r.working || r.retreating))
    }
    pub fn priority(&self, id: &str, t: f64, home: bool) -> f64 {
        let Some(r) = self.reports.get(id) else {
            return 0.;
        };
        let weight = if home && (r.advancing || r.firing) {
            2.5
        } else if !home && (r.working || r.retreating) {
            2.
        } else if r.firing {
            1.
        } else {
            0.
        };
        weight * (1. - (t - r.time) / 1.5)
    }
}

#[test]
fn graded_scout_requires_continuous_sight_before_reporting() {
    use crate::AiDifficulty::*;
    let mut e = Engine::new_with_terrain(42, 420., "rmuc2027", None, None, true).unwrap();
    e.apply_training_scenario(&serde_json::json!({"robots":{
        "blue-3":{"x":7.9,"y":5.75,"heading":3.14}
    }})).unwrap();
    let i = e.robots.iter().position(|r| r.id == "red-6").unwrap();
    let drone = &mut e.robots[i].drones[0];
    drone.state = "flying".into();
    drone.grounded = false;
    drone.quaternion = [0., 0., 0., 1.];
    drone.assignment = Some("scout".into());
    [drone.x, drone.y, drone.z] = [4.9, 5.75, 2.];
    for level in [Group, Top16, Top8, Final] {
        let mut reported = 0;
        e.robots[i].drones[0].air_skill = Some(level);
        for seed in 0..500 {
            e.seed = seed;
            let mut recon = Recon::default();
            for tick in (0..=40).step_by(2) {
                e.tick = tick;
                recon.sample(&e, "blue");
            }
            reported += usize::from(recon.live("blue-3", e.time()));
            e.robots[i].drones[0].grounded = true;
            e.tick += 2;
            recon.sample(&e, "blue");
            assert!(!recon.live("blue-3", e.time()));
            e.robots[i].drones[0].grounded = false;
            e.tick += 2;
            recon.sample(&e, "blue");
            assert!(!recon.live("blue-3", e.time()));
        }
        println!("{level:?} {reported}/500 confirmations within 2s");
        assert!(reported.abs_diff([125, 250, 360, 450][level.index()]) < 35);
    }
}
