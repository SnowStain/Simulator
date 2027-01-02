//! Detect stalled control fights independently of a unit's navigation goal.
use super::*;
use serde_json::{json, Value};

#[derive(Default)]
pub(super) struct Pressure {
    side: Option<bool>,
    hp: f64,
    progress: f64,
    changed: f64,
    committed: bool,
    idle_since: Option<f64>,
    press_until: f64,
}

impl Pressure {
    pub(super) fn assess(
        &mut self,
        e: &Engine,
        team: &str,
        other: &str,
        quiet: bool,
        outlook: policy::Outlook,
    ) -> (Option<bool>, bool) {
        let now = e.time();
        let tempo = e.ai_difficulty(team).map_or(1., |d| [1.55, 1.15, 0.85, 0.60, 0.27][d.index()]);
        let advanced = e
            .robots
            .iter()
            .filter(|r| {
                r.team == team
                    && r.role != "aerial"
                    && r.alive
                    && !r.weak
                    && if team == "red" {
                        r.x >= 14.
                    } else {
                        r.x <= 14.
                    }
            })
            .count();
        // A forecast for a normal opening cannot justify waiting at spawn.
        // Only inspect the line when an unopposed opening is overdue.
        let stalled_opening = quiet && advanced==0 && (6.0..12.).contains(&now)
            && e.robots.iter().filter(|r|r.team==team && r.role!="aerial" && r.alive)
                .all(|r| (if team=="red" {r.x} else {e.court.width-r.x}) <= BASE[0][0]);
        if !quiet || advanced >= 2 {
            self.idle_since = None;
        } else if stalled_opening || now - *self.idle_since.get_or_insert(now) >=
            tempo * if outlook.advance && !outlook.attrition {4.} else if team_tree::opportunity(e,team,other){6.}else{12.} {
            self.press_until = now + 14.;
            self.idle_since = None;
        }
        let press = quiet && now < self.press_until;
        let target = [true, false].into_iter().find(|&home| {
            let side = if home { team } else { other };
            let post = &e.outposts[side];
            post.hp > 0.
                && post.owner.as_deref().unwrap_or(side) == other
                && e.positions[&format!("{side}_outpost")].controller != team
        });
        let Some(home) = target else {
            self.side = None;
            self.committed = false;
            return (None, press);
        };
        let side = if home { team } else { other };
        let hp = e.outposts[side].hp;
        let progress = e.positions[&format!("{side}_outpost")].progress;
        if self.side != target {
            self.side = target;
            self.committed = false;
            self.changed = now;
            self.hp = hp;
            self.progress = progress;
        }
        // Only meaningful progress resets the timer. Repeatedly stepping
        // on and off the same card must not postpone relief indefinitely.
        if hp <= self.hp - 100. || progress > self.progress + 0.5 {
            self.changed = now;
            self.hp = hp;
            self.progress = self.progress.max(progress);
        }
        self.committed |= now - self.changed >= tempo * if home { 5. } else if outlook.post && !outlook.relief { 8. } else { 12. };
        (target.filter(|_| self.committed), press)
    }
}

impl Commander {
    // Both hosts use the same bore and plate observation. A map position can
    // orient the camera, but firing always requires a fresh plate measurement.
    pub fn post_action(&self, e: &Engine, r: &Robot, a: &mut Value) {
        if r.role != "heavy"
            || !a.is_object()
            || !r.alive
            || r.weak
            || r.tipped
            || e.uc_blind(r)
            || r.launcher != "installed"
            || r.ammo == 0
            || r.dual_launcher.is_some() && a["track_launcher"]==false
            || a.get("assembly").is_some()
            || a.get("rescue").is_some()
        {
            return;
        }
        let Some(o) = self.orders.get(&r.id) else {return;};
        if matches!(o.job,"siege"|"suppress") && r.dual_launcher.is_some()
            && !r.gripper_unit() && a["pick_unit"]!=true && a["_busy"]!=true
            && crate::dual_launcher::DualLauncher::available(r,&crate::Action::default()) {
            // With the mount folded the camera cannot acquire the plate.
            // Pre-position using the order only. Never infer a firing solution.
            if let Some([x,y])=o.watch {
                let lock=a["plate_lock"].is_object();
                let yaw=if lock {a["aim"].as_f64().unwrap_or(r.aim)}
                    else {(y-r.y).atan2(x-r.x)};
                a["track_launcher"]=json!(true);
                a["heading"]=json!(yaw);
                if !lock {
                    a["aim"]=json!(yaw);
                    a["fire"]=json!(false);
                }
            }
            return;
        }
        if o.job!="demolish" {return;}
        let Some(id) = o.fire_target.as_deref() else {
            return;
        };
        let side = if id == "red_outpost" { "red" } else { "blue" };
        let post = &e.outposts[side];
        if post.hp <= 0. || post.owner.as_deref().unwrap_or(side) == r.team {
            return;
        }
        let range = distance(pos(r), [post.x, post.y]);
        if range > 8. {
            return;
        }
        let plates = e.bot_plates(r);
        let lock = &plates[id];
        let [mx, my, mz] = crate::physics::muzzle(r).0;
        let speed = e.robot_models[&r.design_slot().to_string()]["muzzle_speed_mps"]
            .as_f64()
            .unwrap();
        let mut target = [post.x, post.y, post.z + 1.2];
        if lock.is_object() {
            let p = &lock["point"];
            let dx = p[0].as_f64().unwrap() - post.x;
            let dy = p[1].as_f64().unwrap() - post.y;
            let time = (range - 0.3).max(0.) / speed + crate::DT;
            let turn = if post.rotation_stopped {
                0.
            } else {
                0.8 * std::f64::consts::PI * e.rune_direction * time
            };
            let (s, c) = turn.sin_cos();
            target = [
                post.x + c * dx - s * dy,
                post.y + s * dx + c * dy,
                p[2].as_f64().unwrap(),
            ];
            a["plate_lock"] = json!({"id":id,"face":lock["face"]});
        } else {
            a.as_object_mut().unwrap().remove("plate_lock");
        }
        let dx = target[0] - mx;
        let dy = target[1] - my;
        let d = dx.hypot(dy);
        let yaw = dy.atan2(dx);
        let mut pitch = (target[2] - mz).atan2(d);
        for _ in 0..3 {
            let time = d / (speed * pitch.cos().max(0.5));
            pitch = (target[2] - mz + 4.905 * time * time).atan2(d);
        }
        a["aim"] = json!(yaw);
        a["pitch"] = json!(pitch);
        if r.dual_launcher.is_some() {
            a["track_launcher"] = json!(true);
            a["heading"] = json!(yaw);
        }
        let stop = lock.is_object() && (2.0..=5.5).contains(&range);
        if stop {
            a["brake"] = json!(true);
            a["move"] = json!([0., 0.]);
        }
        a["fire"] = json!(
            lock.is_object()
                && e.time() - r.last_shot_time >= e.ai_difficulty(&r.team)
                    .map_or(0., |d| [2.5, 1.4, 0., 0., 0.][d.index()])
                && r.vx.hypot(r.vy) < 0.18
                && !r.overheated
                && r.heat + e.specs[&r.role].heat_per_shot <= r.max_heat
                && (r.aim - yaw).cos() > 0.99875
                && (r.pitch - pitch).abs() < 0.055
                && e.time() - r.last_shot_time
                    >= e.rules["damage"]["armor_interval_42_s"].as_f64().unwrap()
        );
    }
}

#[test]
fn heavy_relief_uses_actual_rotating_plates() {
    let mut fails = vec![];
    for model in [2711, 2712] {
        for home in [false, true] {
            let mut e = Engine::new_with_terrain(
                42,
                420.,
                "rmuc2027",
                Some(
                    [
                        ("red".into(), vec![crate::Deployment { slot: 1, model }]),
                        (
                            "blue".into(),
                            vec![crate::Deployment {
                                slot: 3,
                                model: 2736,
                            }],
                        ),
                    ]
                    .into(),
                ),
                None,
                true,
            )
            .unwrap();
            let (x, y) = if home { (8., 10.1) } else { (14., 5.) };
            e.apply_training_scenario(
                &json!({"robots":{"red-1":{"x":x,"y":y,"heading":0.,"ammo":30}}}),
            )
            .unwrap();
            e.advance(&json!({"player_drive":true,"player_field":true,"step_base_armor":true,"red":{},"blue":{}}));
            let i = e.robots.iter().position(|r| r.id == "red-1").unwrap();
            e.robots[i].launcher = "installed".into();
            e.apply_performance_2027(i, true);
            e.teams
                .get_mut("red")
                .unwrap()
                .completed_difficulties
                .push(3);
            let side = if home { "red" } else { "blue" };
            e.outposts.get_mut(side).unwrap().owner = Some("blue".into());
            e.positions
                .get_mut(&format!("{side}_outpost"))
                .unwrap()
                .controller = "blue".into();
            let mut c = Commander::default();
            let plan = |e: &Engine, c: &mut Commander| c.plan(e, |r| r.team == "red", |_| false);
            e.tick = 2000;
            plan(&e, &mut c);
            e.tick += 260;
            let mut hits = 0;
            let mut shots = 0;
            for k in 0..240 {
                plan(&e, &mut c);
                if k == 0 {
                    assert_eq!(c.orders["red-1"].job, "demolish");
                }
                let mut a = json!({"brake":true});
                c.post_action(&e, &e.robots[i], &mut a);
                e.advance(&json!({"red":{"1":a},"blue":{}}));
                for v in &e.events {
                    if v["type"] == "outpost_hit" && v["target_team"] == side {
                        hits += 1;
                    }
                    if v["type"] == "shot" {
                        shots += 1;
                    }
                }
            }
            println!(
                "relief {model} {side} hits {hits}/{shots} hp {}",
                e.outposts[side].hp
            );
            if hits == 0 || e.outposts[side].hp > 0. {
                fails.push((model, home));
            }
        }
    }
    assert!(fails.is_empty(), "{fails:?}");
}
