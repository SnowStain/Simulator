//! Infantry and sentry pilot assist. The result is a commanded world bearing.
//! Actual slew, spread, ammunition, heat and projectile contacts stay in physics.
use super::*;
use rapier3d::na::Vector3;

impl Engine {
    pub(super) fn aim_rune(&self, i: usize, action: &mut Action) {
        let requested = action.fire;
        action.fire = false;
        let r = &self.robots[i];
        let rune = &self.runes[&r.team];
        let lock = &action.rpc["rune_target"];
        let Some(arm) = lock["arm"].as_u64().filter(|&arm| arm < 5) else {
            return;
        };
        let arm = arm as usize;
        if !["infantry", "sentry"].contains(&r.role.as_str())
            || !r.alive
            || r.red_card
            || r.weak
            || rune.status != "activating"
            || !rune.lit.contains(&arm)
            || lock["hit_deadline"].as_f64() != Some(rune.hit_deadline)
            || lock["pair_deadline"].as_f64() != Some(rune.pair_deadline)
            || !self.pilot_rune_visible(&r.id, arm)
        {
            return;
        }
        let design = &self.robot_models[&r.design_slot().to_string()];
        let speed = design["muzzle_speed_mps"]
            .as_f64()
            .unwrap_or(self.specs[&r.role].projectile_speed);
        let (origin, axis) = physics::muzzle(r);
        let velocity = Vector3::new(r.vx, r.vy, r.vz);
        let pivot = Vector3::from(origin) - Vector3::from(axis) * r.muzzle_reach_m
            + velocity * physics::PHYSICS_DT;
        let normal = self.court.rune["axis_yaw"].as_f64().unwrap();
        let sign = if r.team == "red" { 1.0 } else { -1.0 };
        let facing = Vector3::new(normal.cos() * sign, normal.sin() * sign, 0.0);
        let now = self.time();
        // Smooth, replayable detection drift in the target plane. Keep one
        // observation fixed throughout the flight-time solve.
        let phase = self.seed as f64 * 0.73 + i as f64 * 2.4 + arm as f64 * 1.7;
        let (side, up) = rune_detection_bias(phase, now);
        let bias = Vector3::new(-facing.y, facing.x, 0.0) * side + Vector3::z() * up
            + crate::vision::detector_error(r,Vector3::from(self.rune_target_points(&r.team)[arm]));
        // The published angle is already at the end of this tick. Predict
        // the moving face at the crossing time, including fractional ticks.
        let next = now + DT;
        let mut delta = Vector3::from(self.rune_target_points(&r.team)[arm]) + bias - pivot;
        if delta.dot(&facing) <= 0.0 {
            return;
        }
        let mut direction = delta.normalize();
        let mut flight = (delta.norm() - r.muzzle_reach_m) / speed;
        let mut miss = f64::INFINITY;
        for _ in 0..7 {
            if !(0.0..=2.0).contains(&flight) {
                return;
            }
            let angle = self.rune_angle
                + self.rune_direction * self.rune_motor_integral(next, now + flight);
            delta = Vector3::from(self.rune_points_at(&r.team, angle)[arm]) + bias - pivot;
            let mut point = direction * r.muzzle_reach_m;
            let mut v = direction * speed + velocity;
            let mut remaining = flight;
            while remaining > 0.0 {
                let dt = remaining.min(physics::PHYSICS_DT);
                let a = v * (-DRAG_17 * v.norm()) - Vector3::z() * 9.81;
                point += v * dt + a * (0.5 * dt * dt);
                v += a * dt;
                remaining -= dt;
            }
            let error = delta - point;
            miss = error.norm();
            if miss < 0.0005 {
                break;
            }
            let dt = error.dot(&direction) / v.dot(&direction).max(1.0);
            direction = (direction + (error - v * dt) / delta.norm()).normalize();
            flight += dt;
        }
        let yaw = direction.y.atan2(direction.x);
        action.aim = Some(yaw);
        action.pitch = direction.z.atan2(direction.x.hypot(direction.y));
        // The pilot owns the trigger. Judge arrival time and impact speed at
        // contact, just like a manual shot, even near the end of a light.
        action.fire = requested && miss < 0.03;
    }
}

// Vary tracking speed without increasing the per-axis error limit.
fn rune_detection_bias(phase: f64, now: f64) -> (f64, f64) {
    let x = phase + now * 4.1 + 0.40 * (now * 16.7 + phase).sin();
    let y = phase * 1.3 + now * 5.3 + 0.40 * (now * 18.9 - phase).cos();
    (0.055 * x.sin(), 0.055 * y.cos())
}

// The 17 mm projectile in Engine::fly_projectiles.
const DRAG_17: f64 = 0.5 * 1.225 * 0.47 * std::f64::consts::PI * 0.0084 * 0.0084 / 0.0032;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rune_tracking_varies_between_ticks_within_detection_limits() {
        let mut travel = 0.0;
        for arm in 0..5 {
            let phase = 42.0 * 0.73 + arm as f64 * 1.7;
            let mut prev = rune_detection_bias(phase, 0.0);
            for tick in 1..=400 {
                let (x, y) = rune_detection_bias(phase, tick as f64 * DT);
                assert!(x.abs() <= 0.055 && y.abs() <= 0.055);
                travel += (x - prev.0).hypot(y - prev.1);
                prev = (x, y);
            }
        }
        let mean_step = travel / 2000.0;
        assert!((0.015..0.020).contains(&mean_step), "{mean_step}");
    }

    #[test]
    fn unseen_lit_arm_cannot_steer_or_fire_even_with_a_current_lock() {
        let mut m = Engine::new_with_terrain(42, 420., "rmuc2027", None, None, true).unwrap();
        m.advance(&json!({"player_drive":true,"player_field":true}));
        m.advance(&json!({}));
        m.advance(&json!({"red":{"4":{"rune_start":true}}}));
        let i = m.robots.iter().position(|r| r.id == "red-4").unwrap();
        let state = &m.runes["red"];
        let arm = state.lit[0];
        let [x,y,z] = m.rune_target_points("red")[arm];
        let r = &mut m.robots[i];
        r.aim = (y-r.y).atan2(x-r.x);
        r.pitch = (z-r.z-r.muzzle_height_m).atan2((x-r.x).hypot(y-r.y));
        let request = Action {
            rpc: json!({"rune_target":{"arm":arm,"hit_deadline":state.hit_deadline,
                "pair_deadline":state.pair_deadline}}),
            fire: true,
            ..Action::default()
        };
        let mut seen = request.clone();
        m.aim_rune(i, &mut seen);
        assert!(seen.aim.is_some());
        m.robots[i].aim += std::f64::consts::PI;
        let mut lost = request;
        m.aim_rune(i, &mut lost);
        assert_eq!(lost.aim, None);
        assert!(!lost.fire);
    }

    #[test]
    fn rune_late_click_fires_once_and_cannot_transfer_to_the_next_light() {
        let mut m = Engine::new_with_terrain(42, 420.0, "rmuc2027", None, None, true).unwrap();
        let i = m.robots.iter().position(|r| r.id == "red-4").unwrap();
        m.robots[i].ammo = 10;
        m.advance(&json!({"player_drive":true,"player_field":true}));
        m.advance(&json!({}));
        m.advance(&json!({"red":{"4":{"rune_start":true}}}));
        let r = &m.runes["red"];
        let lock = json!({"arm":r.lit[0],"hit_deadline":r.hit_deadline,"pair_deadline":r.pair_deadline,
                          "last_shot_time":m.robots[i].last_shot_time});
        let deadline = r.hit_deadline;
        while m.time() < deadline - 0.2 {
            m.advance(&json!({"red":{"4":{"rune_target":lock,"fire":false}}}));
        }
        assert_eq!(m.robots[i].ammo, 10);
        for _ in 0..10 {
            m.advance(&json!({"red":{"4":{"rune_target":lock,"fire":true}}}));
        }
        assert_eq!(m.robots[i].ammo, 9);
        assert_ne!(m.runes["red"].hit_deadline, deadline);
    }

    #[test]
    fn rune_tracking_slews_without_firing_then_one_click_hits_each_rotor_mode() {
        let mut distances = Vec::new();
        for (team, large, slot, model) in [
            ("red", false, 3, 2733), ("blue", true, 3, 2733),
            ("red", false, 3, 2735), ("blue", true, 3, 2735),
            ("red", false, 7, 2771), ("blue", true, 7, 2773),
            ("red", false, 7, 2773), ("blue", true, 7, 2771),
        ] {
            let mut m = if model == 2733 {
                Engine::new_with_terrain(42, 420.0, "rmuc2027", None, None, true).unwrap()
            } else {
                let list = vec![Deployment { slot, model }];
                let teams = [("red".into(),list.clone()), ("blue".into(),list)].into();
                Engine::new_with_terrain(42, 420.0, "rmuc2027", Some(teams), None, true).unwrap()
            };
            let key = format!("{team}-{slot}");
            let id = slot.to_string();
            let i = m.robots.iter().position(|r| r.id == key).unwrap();
            assert_eq!(m.robots[i].model_slot, Some(model));
            if model == 2735 {
                let stops = &m.robot_models["2735"]["pitch_limits_rad"];
                assert_eq!(stops[0].as_f64().unwrap(), -9.5 * std::f64::consts::PI / 180.);
                assert_eq!(stops[1].as_f64().unwrap(), 35. * std::f64::consts::PI / 180.);
            }
            m.robots[i].ammo = 50;
            m.advance(&json!({"player_drive":true,"player_field":true}));
            m.tick = if large { 3600 } else { 2 };
            m.advance(&json!({team:{(id.clone()):{"rune_start":true}}}));
            let r = &m.runes[team];
            if model == 2735 && !large {
                // Stress the old 24-degree stop with an elevated test target.
                // Keep the large rune at its normal field height.
                m.court.rune["z"] = json!(m.court.rune["z"].as_f64().unwrap() + 1.0);
                m.rune_angle = std::f64::consts::FRAC_PI_2
                    - r.lit[0] as f64 * std::f64::consts::TAU / 5.0
                    - m.rune_direction * m.rune_motor_integral(m.time(), m.time() + 16.0 * DT);
                // The raised lamp is outside the 6 mm sensor at neutral pitch.
                // Require an operator slew before requesting this high lock.
                assert!(!m.pilot_rune_visible(&key,r.lit[0]));
                m.robots[i].pitch=15_f64.to_radians();
                assert!(m.pilot_rune_visible(&key,r.lit[0]));
            }
            let lock = json!({"arm":r.lit[0],"hit_deadline":r.hit_deadline,"pair_deadline":r.pair_deadline,
                              "last_shot_time":m.robots[i].last_shot_time});
            let mut shots = 0;
            let mut hits = 0;
            for tick in 0..30 {
                m.advance(&json!({team:{(id.clone()):{"rune_target":lock,"fire":tick>=10}}}));
                if model == 2735 && !large && tick == 10 {
                    let pitch = m.robots[i].pitch.to_degrees();
                    assert!(pitch > 24.0 && pitch <= 30.0, "{team} ORIGIN pitch {pitch}");
                }
                shots += m
                    .events
                    .iter()
                    .filter(|e| e["type"] == "shot" && e["robot"] == key)
                    .count();
                for event in m
                    .events
                    .iter()
                    .filter(|e| e["type"] == "rune_hit" && e["valid"] == true
                        && e["robot"] == key && e["arm"] == lock["arm"])
                {
                    hits += 1;
                    if model != 2735 {
                        distances.push(event["distance_m"].as_f64().unwrap());
                    }
                }
                if tick < 10 {
                    assert_eq!(shots, 0);
                }
            }
            assert_eq!(shots, 1, "{team} {model}: exactly one shot per click");
            assert_eq!(m.robots[i].ammo, 49);
            assert_eq!(
                hits, 1,
                "{team} {model}: shot must intersect the selected moving target"
            );
        }
        // Perfect recognition averaged 54 mm across these fixed shots.
        let mean = distances.iter().sum::<f64>() / distances.len() as f64;
        assert!(mean > 0.060, "rune assist too accurate: {distances:?}");
    }
}
