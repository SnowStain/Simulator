//! A stalled driver requests one nearby helper. Only issue normal controls;
//! the chassis and the tool share the same collision hull as manual driving.
use super::*;
use serde_json::{json, Value};
#[path = "uc_yield.rs"]
mod passage;

#[derive(Default)]
pub(super) struct Assistance {
    attempts: BTreeMap<usize, (P, f64)>,
    pair: Option<(usize, usize, P, f64)>,
    retry: f64,
    lanes: [Option<passage::Lane>; 8],
}

fn available(e: &Engine, r: &Robot, a: &Value) -> bool {
    !e.uc_blind(r)
        && r.alive
        && r.powered
        && r.grounded
        && !r.tipped
        && !r.self_righting
        && !r.deployed
        && !r.weak
        && !r.red_card
        && r.transform_progress <= 1e-8
        && r.unit_pickup.is_none()
        && !r.gripper_unit()
        && r.carried_units == 0
        && (r.role != "heavy"
            || !matches!(
                e.assemblies[&r.team].stage.as_str(),
                "moving" | "unloading" | "inserting"
            ) && r.launcher != "installing")
        && a.is_object()
        && a["transform"] != true
        && a["pick_unit"] != true
        && a["install_launcher"] != true
        && a["rune_start"] != true
        && [
            "arm",
            "arm2",
            "assembly",
            "rescue",
            "rune_target",
            "jump",
            "climb",
        ]
        .iter()
        .all(|k| a.get(*k).is_none())
}

fn corridor(e: &Engine, i: usize, j: usize) -> bool {
    let (a, b) = (&e.robots[i], &e.robots[j]);
    let d = distance(pos(a), pos(b));
    if !(0.35..=5.).contains(&d) || (a.z - b.z).abs() > 0.16 {
        return false;
    }
    let (x, y) = ((b.x - a.x) / d, (b.y - a.y) / d);
    let Some(world) = &e.physics else {
        return false;
    };
    // Do not drive through a wall, or press the teammate harder into one.
    let at = |r: &Robot, k: f64| [r.x + k * x, r.y + k * y, r.z + 0.22];
    world.visible(i, j, at(a, 0.), at(b, 0.))
        && world.visible_point(j, at(b, 0.), at(b, b.radius + 0.48))
        && (1..=(d / 0.2).ceil() as usize + 2).all(|k| {
            let t = k as f64 * 0.2;
            (crate::height_at(&e.court, a.x + x * t, a.y + y * t) - a.z).abs() < 0.16
        })
}

fn driving(a: &Value) -> bool {
    let m = &a["move"];
    a["brake"] != true
        && !a["yaw_rate"].is_number()
        && m[0]
            .as_f64()
            .unwrap_or(0.)
            .hypot(m[1].as_f64().unwrap_or(0.))
            >= 0.3
}

impl Commander {
    pub fn assisting(&self, e: &Engine, r: &Robot) -> Option<P> {
        let (i, j, _, _) = self.sides[usize::from(r.team == "blue")].assistance.pair?;
        (e.robots[i].id == r.id).then(|| pos(&e.robots[j]))
    }
    pub fn assists(
        &mut self,
        e: &Engine,
        cmd: &Value,
        free: impl Fn(&Robot) -> bool,
    ) -> Vec<(usize, Value)> {
        let mut result = vec![];
        if e.is_rmul() || e.season != 2027 {
            return result;
        }
        let now = e.time();
        for (side, team) in self.sides.iter_mut().zip(["red", "blue"]) {
            let s = &mut side.assistance;
            let action = |r: &Robot| &cmd[team][r.slot.to_string()];
            let eligible =
                |r: &Robot| r.team == team && r.role != "aerial" && available(e, r, action(r));
            let helper = |r: &Robot| {
                eligible(r)
                    && free(r)
                    && r.hp > 0.35 * r.max_hp
                    && self.orders.get(&r.id).is_some_and(|o| {
                        !matches!(
                            o.job,
                            "base" | "fortress" | "open" | "raid" | "breach" | "bypass" | "rally" | "artillery" | "demolish" | "disrupt" | "suppress" | "regroup"
                        ) && o.visible.is_empty()
                    })
            };
            if let Some((i, j, origin, start)) = s.pair {
                if !helper(&e.robots[i])
                    || !eligible(&e.robots[j])
                    || !driving(action(&e.robots[j]))
                    || now - start > 5.
                    || distance(origin, pos(&e.robots[j])) > 0.45
                    || !corridor(e, i, j)
                {
                    s.pair = None;
                    s.attempts.clear();
                    s.retry = now + 4.;
                }
            }
            if now < s.retry {
                continue;
            }
            if s.pair.is_none() {
                for (j, r) in e.robots.iter().enumerate().filter(|(_, r)| r.team == team) {
                    if !eligible(r) || !driving(action(r)) {
                        s.attempts.remove(&j);
                        continue;
                    }
                    let sample = s.attempts.entry(j).or_insert((pos(r), now));
                    if distance(sample.0, pos(r)) > 0.22 {
                        *sample = (pos(r), now);
                    }
                    if now - sample.1 < 2.5 {
                        continue;
                    }
                    let cost = |h: &Robot| {
                        distance(pos(h), pos(r)) - if h.arm_count > 0 { 2.5 } else { 0. }
                    };
                    if let Some((i, _)) = e
                        .robots
                        .iter()
                        .enumerate()
                        .filter(|(i, h)| *i != j && helper(h) && corridor(e, *i, j))
                        .min_by(|(_, a), (_, b)| cost(a).total_cmp(&cost(b)))
                    {
                        s.pair = Some((i, j, pos(r), now));
                        break;
                    }
                }
            }
            let Some((i, j, _, _)) = s.pair else { continue };
            let (h, r) = (&e.robots[i], &e.robots[j]);
            let d = distance(pos(h), pos(r));
            let dir = [(r.x - h.x) / d, (r.y - h.y) / d];
            let angle = dir[1].atan2(dir[0]);
            let mut order = json!({"heading":angle,"fire":false});
            let mut speed = if d > 1.55 { 1.8 } else { 0.75 };
            let workspace =
                e.robot_models[&h.design_slot().to_string()]["arm"]["workspace_half_m"].as_f64();
            if let Some(half) = workspace.filter(|_| h.arm_count > 0 && d <= 1.65) {
                let reach = half.min(0.78) - 0.02;
                let z = r.armor_center_z_m.clamp(0.22, 0.32);
                order["arm"] =
                    json!({"frame":"robot","tip":[reach,0.,z],"dir":[1.,0.,-0.55],"grip":0.});
                let tip = (h.arm_tip[0] - h.x) * dir[0] + (h.arm_tip[1] - h.y) * dir[1];
                if tip < reach - 0.08 || (angle - h.heading).cos() < 0.96 {
                    speed = 0.;
                }
            }
            order["move"] = json!(dir.map(|v| v * speed / h.speed_reference_mps.max(speed)));
            order["brake"] = json!(speed == 0.);
            result.push((i, order));
        }
        result
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::Deployment;

    #[test]
    fn stopped_wheels_need_drive_intent_and_an_actual_push() {
        for model in [2711, 2712, 2733] {
            let slot = if model == 2733 { 4 } else { 1 };
            let mut e = Engine::new_with_terrain(
                42,
                420.,
                "rmuc2027",
                Some(
                    [
                        (
                            "red".into(),
                            vec![
                                Deployment { slot, model },
                                Deployment {
                                    slot: 3,
                                    model: 2736,
                                },
                            ],
                        ),
                        (
                            "blue".into(),
                            vec![Deployment {
                                slot: 7,
                                model: 2771,
                            }],
                        ),
                    ]
                    .into(),
                ),
                None,
                true,
            )
            .unwrap();
            let id = format!("red-{slot}");
            e.apply_training_scenario(
                &json!({"robots":{(id.clone()):{"x":4.9,"y":5.75,"heading":0.},
                "red-3":{"x":6.35,"y":5.75,"heading":0.}}}),
            )
            .unwrap();
            let i = e.robots.iter().position(|r| r.id == id).unwrap();
            let j = e.robots.iter().position(|r| r.id == "red-3").unwrap();
            let mut c = Commander::default();
            e.advance(&json!({"player_drive":true,"player_field":true}));
            c.plan(&e, |r| r.id == id, |_| false);
            let mut cmd = json!({"red":{(slot.to_string()):{},"3":{"move":[0.,0.]}},"blue":{}});
            for _ in 0..60 {
                assert!(c.assists(&e, &cmd, |_| true).is_empty());
                e.advance(&cmd);
            }
            // The driver is asking to move, but the drive is blocked. Leave
            // the passive chassis to the normal tyre and contact solver.
            let mut request = cmd.clone();
            request["red"]["3"]["move"] = json!([1., 0.]);
            let origin = e.robots[j].x;
            assert!(corridor(&e, i, j));
            let mut extended = false;
            let mut released = false;
            for k in 0..160 {
                let orders = c.assists(&e, &request, |_| true);
                if k < 50 {
                    assert!(orders.is_empty());
                }
                if let Some((h, order)) = orders.first() {
                    assert_eq!(*h, i);
                    cmd["red"][slot.to_string()] = order.clone();
                } else {
                    cmd["red"][slot.to_string()] = json!({});
                    released |= extended;
                }
                e.advance(&cmd);
                let h = &e.robots[i];
                extended |= if model == 2733 {
                    h.x > 5.1
                } else {
                    h.arm_mode == "manual" && h.arm_tip[0] - h.x > 0.45
                };
            }
            println!(
                "helper {model} displaced teammate {:.3} m",
                e.robots[j].x - origin
            );
            assert!(
                extended && released && e.robots[j].x - origin > 0.35,
                "{model}"
            );
            e.robots[i].z += 0.25;
            assert!(!corridor(&e, i, j));
        }
    }
}
