//! Briefly clear the commanded lane of a moving heavy, including when reversing.
//! Shared native/offline processing, after formation and rune assignments.
use super::*;

#[derive(Clone, Copy)]
pub(super) struct Lane {
    since: u64,
    last: u64,
    axis: P,
    sign: f64,
}

fn move_vector(a: &Value) -> P {
    [a["move"][0].as_f64().unwrap_or(0.), a["move"][1].as_f64().unwrap_or(0.)]
}

// Test the central and outer wheel tracks before starting a sidestep. Reject
// walls, occupied exits, forbidden zones and drops, even during a close pass.
fn room(e: &Engine, i: usize, axis: P, length: f64) -> bool {
    let r = &e.robots[i];
    let Some(world) = &e.physics else { return false };
    let a = &e.court;
    let edge = r.radius;
    let x = r.x + axis[0] * length;
    let y = r.y + axis[1] * length;
    if x < edge
        || x > a.width - edge
        || y < edge
        || y > a.height - edge
        || a.forbidden.iter().any(|z| {
            crate::forbidden_for(z, &r.team, r.fly_pass)
                && crate::in_zone_rect(z, x, y, edge)
                && !crate::in_zone_rect(z, r.x, r.y, edge)
        })
    {
        return false;
    }
    for offset in [0., -edge * 0.85, edge * 0.85] {
        let (sx, sy) = (r.x - offset * axis[1], r.y + offset * axis[0]);
        let z = r.z + 0.19;
        let travel = length + if offset == 0. { edge } else { edge * 0.53 };
        if !world.visible_point(i, [sx, sy, z], [sx + axis[0] * travel, sy + axis[1] * travel, z]) {
            return false;
        }
        let mut last = crate::height_at(a, sx, sy);
        let steps = (travel / 0.18).ceil() as usize;
        for step in 1..=steps {
            let t = travel * step as f64 / steps as f64;
            let height = crate::height_at(a, sx + axis[0] * t, sy + axis[1] * t);
            if (height - last).abs() > 0.13 {
                return false;
            }
            last = height;
        }
    }
    true
}

impl Commander {
    pub fn clearing_lane(&self, e: &Engine, r: &Robot) -> bool {
        self.sides[usize::from(r.team == "blue")]
            .assistance
            .lanes
            .get(r.slot as usize)
            .is_some_and(|lane| lane.is_some_and(|l| l.last == e.tick))
    }

    pub fn yield_to_heavy(&mut self, e: &Engine, commands: &mut Value, free: impl Fn(&Robot) -> bool) {
        if e.is_rmul() || e.season != 2027 {
            return;
        }
        for (j, h) in e.robots.iter().enumerate().filter(|(_, h)| {
            h.slot == 1
                && h.role == "heavy"
                && h.alive
                && h.powered
                && h.grounded
                && !h.red_card
                && !h.tipped
                && !h.self_righting
                && !h.deployed
                && !e.uc_blind(h)
        }) {
            let state = &mut self.sides[usize::from(h.team == "blue")].assistance;
            if state.pair.is_some_and(|(helper, _, _, _)| helper == j) {
                continue;
            }
            let drive = &commands[&h.team]["1"];
            let [x, y] = move_vector(drive);
            let pace = x.hypot(y);
            if pace < 0.12
                || drive["brake"] == true
                || drive["pick_unit"] == true
                || drive["install_launcher"] == true
                || drive["assembly_insert"] == true
                || drive.get("rescue").is_some()
                || drive.get("assembly").is_some()
            {
                continue;
            }
            let axis = [x / pace, y / pace];
            let side = [-axis[1], axis[0]];
            let speed = h.vx.hypot(h.vy);
            let lookahead = (0.7 + speed * 0.4).min(1.7);
            for (i, r) in e.robots.iter().enumerate().filter(|(_, r)| {
                r.team == h.team
                    && matches!(r.slot, 3 | 4 | 7)
                    && matches!(r.role.as_str(), "infantry" | "sentry")
            }) {
                let [dx, dy] = [r.x - h.x, r.y - h.y];
                let ahead = dx * axis[0] + dy * axis[1];
                let extent = h.radius + r.radius;
                if ahead < 0.1 || ahead > extent + lookahead || (r.z - h.z).abs() > 0.24 {
                    continue;
                }
                let lateral = dx * side[0] + dy * side[1];
                let gap = extent + 0.10;
                let drift = r.vx * side[0] + r.vy * side[1];
                if lateral.abs() >= gap && (lateral + drift * 0.28).abs() >= gap
                    || (ahead > extent + 0.25 && r.vx * axis[0] + r.vy * axis[1] > speed + 0.5)
                    || state.pair.is_some_and(|(helper, stuck, _, _)| helper == i || stuck == i)
                    || !free(r)
                {
                    continue;
                }
                let Some(action) = commands[&r.team].get_mut(r.slot.to_string()) else { continue };
                if !available(e, r, action) || action["assembly_insert"] == true {
                    continue;
                }
                let Some(world) = &e.physics else { continue };
                if !world.visible(j, i, [h.x, h.y, h.z + 0.2], [r.x, r.y, r.z + 0.2]) {
                    continue;
                }
                let memory = &mut state.lanes[r.slot as usize];
                // Do not keep a teammate sidestepping if the heavy itself
                // cannot progress. Let its normal recovery planner take over.
                let previous = memory.filter(|l| l.axis[0] * axis[0] + l.axis[1] * axis[1] > 0.8);
                if previous.is_some_and(|l| {
                    l.last >= l.since + 23 && (24..44).contains(&e.tick.saturating_sub(l.since))
                }) {
                    continue;
                }
                let active = previous.filter(|l| l.last + 2 >= e.tick);
                let [mx, my] = move_vector(action);
                let wished = mx * side[0] + my * side[1];
                let first = active.map_or_else(
                    || {
                        if lateral.abs() > 0.07 {
                            lateral.signum()
                        } else if wished.abs() > 0.1 {
                            wished.signum()
                        } else if r.slot == 4 {
                            -1.
                        } else {
                            1.
                        }
                    },
                    |l| l.sign,
                );
                for sign in [first, -first] {
                    // Never cross an approaching chassis to reach the other side.
                    if lateral * sign < -0.15 && ahead < extent + 0.5 {
                        continue;
                    }
                    let step = (gap - lateral * sign).clamp(0.18, 1.15);
                    let direction = side.map(|x| x * sign);
                    if !room(e, i, direction, step) {
                        continue;
                    }
                    let pace = (step * 3.5).clamp(0.75, 2.1) / r.speed_reference_mps.max(2.1);
                    action["move"] = json!(direction.map(|x| x * pace));
                    action["brake"] = false.into();
                    action["heading"] = direction[1].atan2(direction[0]).into();
                    action.as_object_mut().unwrap().remove("yaw_rate");
                    *memory =
                        Some(Lane { since: active.map_or(e.tick, |l| l.since), last: e.tick, axis, sign });
                    break;
                }
            }
        }
    }
}
