//! Single-player infantry assist. The result is a commanded world bearing.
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
        if r.role != "infantry"
            || !r.alive
            || r.red_card
            || r.weak
            || rune.status != "activating"
            || !rune.lit.contains(&arm)
            || lock["hit_deadline"].as_f64() != Some(rune.hit_deadline)
            || lock["pair_deadline"].as_f64() != Some(rune.pair_deadline)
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
        let normal = self.arena.rune["axis_yaw"].as_f64().unwrap();
        let sign = if r.team == "red" { 1.0 } else { -1.0 };
        let facing = Vector3::new(normal.cos() * sign, normal.sin() * sign, 0.0);
        let now = self.time();
        // The rotor has already advanced this tick. During flight the collision
        // plane advances once per DT, while the projectile advances at 120 Hz.
        let next = now + DT;
        let mut delta = Vector3::from(self.rune_target_points(&r.team)[arm]) - pivot;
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
            let travel = (flight / DT).floor() * DT;
            let angle = self.rune_angle
                + self.rune_direction * self.rune_motor_integral(next, next + travel);
            delta = Vector3::from(self.rune_points_at(&r.team, angle)[arm]) - pivot;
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

// The 17 mm projectile in Engine::fly_projectiles.
const DRAG_17: f64 = 0.5 * 1.225 * 0.47 * std::f64::consts::PI * 0.0084 * 0.0084 / 0.0032;

#[cfg(test)]
mod tests {
    use super::*;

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
        for (team, large) in [("red", false), ("blue", true)] {
            let mut m = Engine::new_with_terrain(42, 420.0, "rmuc2027", None, None, true).unwrap();
            let key = format!("{team}-3");
            let i = m.robots.iter().position(|r| r.id == key).unwrap();
            m.robots[i].ammo = 50;
            m.advance(&json!({"player_drive":true,"player_field":true}));
            m.tick = if large { 3600 } else { 2 };
            m.advance(&json!({team:{"3":{"rune_start":true}}}));
            let r = &m.runes[team];
            let lock = json!({"arm":r.lit[0],"hit_deadline":r.hit_deadline,"pair_deadline":r.pair_deadline,
                              "last_shot_time":m.robots[i].last_shot_time});
            let mut shots = 0;
            let mut hits = 0;
            for tick in 0..30 {
                m.advance(&json!({team:{"3":{"rune_target":lock,"fire":tick>=10}}}));
                shots += m
                    .events
                    .iter()
                    .filter(|e| e["type"] == "shot" && e["robot"] == key)
                    .count();
                hits += m
                    .events
                    .iter()
                    .filter(|e| e["type"] == "rune_hit" && e["valid"] == true)
                    .count();
                if tick < 10 {
                    assert_eq!(shots, 0);
                }
            }
            assert_eq!(shots, 1, "{team}: exactly one shot per click");
            assert_eq!(m.robots[i].ammo, 49);
            assert_eq!(
                hits, 1,
                "{team}: shot must intersect the selected moving target"
            );
        }
    }
}
