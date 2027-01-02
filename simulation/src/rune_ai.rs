//! One operator per side, with a nearby infantry able to take a separate lamp.
//! Only edit ordinary driver inputs. A replay needs no policy state.
use super::*;

#[derive(Default)]
pub struct RunePlanner {
    sides: [Plan; 2],
}

#[derive(Default)]
struct Plan {
    operator: Option<usize>,
    goal: [f64; 2],
    dispatched: f64,
    preparing: Option<f64>,
    requested: Option<f64>,
    blocked: Option<(usize, f64)>,
    blocked_station: Option<([f64; 2], f64)>,
    // Source and lamp of shots that may still register with the referee.
    pending: Vec<(usize, usize)>,
    support: Option<(usize, [f64; 2])>,
}

const HOLD_S: f64 = 2.;
const ARRIVAL_M: f64 = 0.30;

// Surveyed along the shaft on the 2027 player terrain, in metres from the hub.
const TRAPEZOID: f64 = 9.;
const FLOOR: f64 = 5.65;
const HIGHLAND: f64 = 3.5;

fn station(e: &Engine, team: &str, range: f64) -> [f64; 2] {
    let hub = &e.court.rune;
    let (s, c) = hub["axis_yaw"].as_f64().unwrap().sin_cos();
    let distance = if team == "red" { -range } else { range };
    [
        hub["x"].as_f64().unwrap() + distance * c,
        hub["y"].as_f64().unwrap() + distance * s,
    ]
}

impl RunePlanner {
    pub fn operator_slot(&self, e: &Engine, team: &str) -> Option<u32> {
        self.sides.iter().filter_map(|plan| plan.operator)
            .map(|i| &e.robots[i]).find(|r| r.team == team).map(|r| r.slot)
    }

    pub fn goal(&self, e: &Engine, team: &str, slot: u32) -> Option<[f64; 2]> {
        self.sides.iter().find_map(|plan| {
            let matches = |i: usize| e.robots[i].team == team && e.robots[i].slot == slot;
            if plan.operator.is_some_and(matches) { return Some(plan.goal); }
            plan.support.and_then(|(i, point)| matches(i).then_some(point))
        })
    }

    pub fn apply(&mut self, e: &Engine, commands: &mut Value, available: impl Fn(&Robot) -> bool) {
        self.apply_coordinated(e, commands, &Default::default(), |r, _| available(r));
    }

    // The second argument permits holding an existing firing position despite a
    // new strategic assignment. Manual input and physical limits still apply.
    pub fn apply_coordinated(&mut self, e: &Engine, commands: &mut Value, commander: &crate::uc_command::Commander, available: impl Fn(&Robot, bool) -> bool) {
        if !e.player_field || e.season != 2027 || e.is_rmul() {
            return;
        }
        for (side, team) in self.sides.iter_mut().zip(["red", "blue"]) {
            let actions = &mut commands[team];
            if !side.drive(e, team, actions, commander.rune_release(e,team), &available) {
                *side = Plan::default();
            }
        }
    }
}

impl Plan {
    fn drive(
        &mut self,
        e: &Engine,
        team: &str,
        actions: &mut Value,
        release: bool,
        available: &impl Fn(&Robot, bool) -> bool,
    ) -> bool {
        let state = &e.runes[team];
        let now = e.time();
        let rules = &e.rules["rune"];
        let starting = state.status == "idle";
        if starting {
            let small = now < rules["small_until_s"].as_f64().unwrap();
            let chances = if small {
                state.small_chances
            } else {
                state.large_chances
            };
            if chances == 0 || e.duration - now < HOLD_S + if small { 5. } else { 8. } {
                return false;
            }
            if self.requested.is_some() {
                *self = Plan::default();
            }
        } else if state.status != "activating" || self.requested != Some(state.started) {
            // An activation initiated by a human stays with that human.
            return false;
        }
        let base = &e.positions[&format!("{team}_base")];
        if starting && (base.controller != team || base.active.iter().any(|s| s != team))
            || actions.as_object().is_some_and(|a| {
                a.values()
                    .any(|v| v["rune_start"] == true || v.get("rune_target").is_some())
            })
        {
            return false;
        }

        if let Some(i) = self.operator {
            if starting && now - self.dispatched > 20. {
                self.blocked = Some((i, now + 12.));
                // A replacement often picked the exact same obstructed lane.
                // Prefer another reachable station for one dispatch window.
                self.blocked_station = Some((self.goal, now + 20.));
                self.operator = None;
            }
        }
        self.pending.retain(|&(i, _)| e.projectiles.iter().any(|p| p.source == e.robots[i].id));
        let ready = |i: usize| {
            let r = &e.robots[i];
            let committed = !starting && self.operator == Some(i);
            r.team == team
                && matches!(r.role.as_str(), "infantry" | "sentry")
                && can_operate(e, r)
                && !self.blocked.is_some_and(|(j, until)| i == j && now < until)
                && (committed || r.hp >= r.max_hp * 0.35 && now - r.last_damage_time > 1.5)
                && r.ammo >= if starting { 12 } else { 1 }
                && (self.operator == Some(i) || r.grounded && r.transform_progress <= 1e-8)
                && available(r, committed || self.operator == Some(i) && self.preparing.is_some())
        };
        let needs_replacement = !self.operator.is_some_and(ready);
        let still_travelling = starting && self.preparing.is_none()
            && e.tick % 10 == 0 && self.operator.is_some_and(|i| {
                let r=&e.robots[i];
                dist(r.x,r.y,self.goal[0],self.goal[1])>3.
            });
        if needs_replacement || still_travelling {
            let blocked = self.blocked_station
                .filter(|(_, until)| now < *until)
                .map(|(point, _)| point);
            // A waiting gunner with a clear line can shoot from here. Do not
            // send a second robot across the map just to stand on a preset.
            let stationed = e.robots.iter().enumerate().find_map(|(i,r)| {
                (r.team == team && r.role == "infantry" && can_operate(e,r)
                    && !self.blocked.is_some_and(|(j, until)| i == j && now < until)
                    && r.ammo >= if starting { 12 } else { 1 }
                    && r.hp >= r.max_hp * 0.35 && now-r.last_damage_time>1.5
                    && available(r,true) && idle_in_lane(e,i,actions,true))
                    .then_some((i, [r.x,r.y]))
            });
            if needs_replacement || stationed.is_some() {
                let choice = stationed.or_else(|| (0..e.robots.len())
                    .filter(|&i| ready(i))
                    .filter_map(|i| choose_station(e, &e.robots[i], blocked).map(|(cost, goal)| (cost, i, goal)))
                    .min_by(|a, b| a.0.total_cmp(&b.0))
                    .map(|(_, i, goal)| (i, goal)));
                self.operator = choice.map(|(i, goal)| {
                    self.goal = goal;
                    i
                });
                self.dispatched = now;
                self.preparing = None;
            }
        }
        let previous_support = self.support.take();
        let Some(i) = self.operator else { return true };
        let r = &e.robots[i];
        let [gx, gy] = self.goal;
        let a = &mut actions[r.slot.to_string()];
        // Leave the trip (including any tunnel or ledge) to the seat's normal
        // navigator. Only take the trigger once stationary on the firing line.
        if dist(r.x, r.y, gx, gy) > ARRIVAL_M
            || !r.grounded
            || r.upright <= 0.95
            || r.transform_progress > 1e-8
            || starting && (a["transform"] == true || a.get("jump").is_some()
                || a.get("climb").is_some() || in_contact(e, r, a))
        {
            self.preparing = None;
            return true;
        }
        let mut order = face_hub(e, r, a);
        // The route follower stops within 23 cm. Trim the last few centimetres
        // here, especially on the near highland where lateral error matters most.
        if dist(r.x, r.y, gx, gy) > 0.09 {
            let scale = 2.5 / r.speed_reference_mps.max(1.);
            order["move"] = json!([(gx - r.x) * scale, (gy - r.y) * scale]);
            self.preparing = None;
            *a = order;
            return true;
        }
        let settled = r.vx.hypot(r.vy) < 0.2;
        if starting {
            if !release || !settled || !shooting_lane(e, i) {
                self.preparing = None;
            } else if now - *self.preparing.get_or_insert(now) >= HOLD_S
                && e.tick % 2 == 0
                && r.heat + 3. * e.specs[&r.role].heat_per_shot <= r.max_heat
            {
                self.requested = Some(now);
                order["rune_start"] = json!(true);
            }
        } else {
            self.aim(e, i, &mut order);
        }
        *a = order;
        // One shot per lamp. A second gun can finish a large pair, or cover
        // a lamp the operator cannot see. Never pull a moving or fighting unit.
        if !starting && (previous_support.is_some() || state.lit.iter().any(|arm| !self.reserved(*arm))) {
            for (j, mate) in e.robots.iter().enumerate() {
                let continuing = previous_support.is_some_and(|(k,_)| k==j);
                if i == j || mate.team != team || mate.role != "infantry"
                    || !continuing && state.lit.iter().all(|arm| self.reserved(*arm))
                    || !can_operate(e, mate) || !available(mate, true)
                    || !idle_in_lane(e, j, actions, false)
                {
                    continue;
                }
                let action = &mut actions[mate.slot.to_string()];
                let mut assist = face_hub(e, mate, action);
                self.aim(e, j, &mut assist);
                if continuing || state.lit.len()==2 || assist.get("rune_target").is_some() {
                    *action = assist;
                    self.support = Some((j, [mate.x, mate.y]));
                    break;
                }
            }
        }
        true
    }

    fn reserved(&self, arm: usize) -> bool {
        self.pending.iter().any(|&(_, target)| target == arm)
    }

    fn aim(&mut self, e: &Engine, i: usize, order: &mut Value) {
        let r = &e.robots[i];
        let state = &e.runes[&r.team];
        let points = e.rune_target_points(&r.team);
        let Some(arm) = state.lit.iter().copied()
            .filter(|&k| !self.reserved(k) && e.pilot_rune_visible(&r.id, k))
            .min_by(|&a, &b| points[a][2].total_cmp(&points[b][2])) else { return };
        let deadline = if state.pair_deadline > 0. {state.pair_deadline} else {state.hit_deadline};
        let end = state.started + e.rules["rune"]["activation_timeout_s"].as_f64().unwrap();
        let [tx, ty, tz] = points[arm];
        let flight = dist(r.x, r.y, tx, ty).hypot(tz-r.z) / muzzle_speed(e, r) * 1.1 + DT;
        let fire = r.vx.hypot(r.vy) < 0.2 && e.time() + flight < deadline.min(end)
            && r.heat + e.specs[&r.role].heat_per_shot <= r.max_heat
            && !e.projectiles.iter().any(|p| p.source == r.id);
        if fire {
            self.pending.push((i,arm));
        }
        order["fire"] = json!(fire);
        order["rune_target"] = json!({"arm":arm,"hit_deadline":state.hit_deadline,
            "pair_deadline":state.pair_deadline,"last_shot_time":r.last_shot_time});
    }
}

fn can_operate(e:&Engine, r:&Robot) -> bool {
    r.alive && !r.red_card && !r.weak && r.powered && !r.tipped && !r.self_righting
        && r.ammo > 0 && !e.uc_blind(r) && !r.overheated && !r.heat_permanent_lock
        && !r.overspeed_locked && !r.overspeed_permanent_lock && !r.launcher_fault
        && r.commander_marker.is_none()
}

// A reported body without a hittable plate should not keep an idle gun
// waiting indefinitely. Preserve real target tracking and point-blank defence.
fn in_contact(e: &Engine, r: &Robot, a: &Value) -> bool {
    a["fire"] == true || a["plate_lock"].is_object() || e.robots.iter().any(|t| {
        t.team != r.team && t.alive && !t.red_card && !t.invulnerable && t.role != "aerial"
            && dist(r.x, r.y, t.x, t.y) <= 2. && e.visible(r, t)
    })
}

fn idle_in_lane(e:&Engine, i:usize, actions:&Value, primary:bool) -> bool {
    let r=&e.robots[i];
    let a=&actions[r.slot.to_string()];
    if !r.grounded || r.upright <= 0.95 || r.transform_progress > 1e-8
        || r.vx.hypot(r.vy)>=0.2 || a["transform"]==true
        || a.get("jump").is_some() || a.get("climb").is_some()
        || !a["move"].is_array() || a["move"][0].as_f64().unwrap_or(1.)
            .hypot(a["move"][1].as_f64().unwrap_or(1.)) > 0.05
    {
        return false;
    }
    let hub=&e.court.rune;
    let x=hub["x"].as_f64().unwrap()-r.x;
    let y=hub["y"].as_f64().unwrap()-r.y;
    let range=x.hypot(y);
    if range>TRAPEZOID+ARRIVAL_M {return false;}
    if primary {
        // A main gun needs a reliable full sweep. A helper may shoot from
        // either side of that line after checking the actual lamp and speed.
        let (s,c)=hub["axis_yaw"].as_f64().unwrap().sin_cos();
        if (y*c-x*s).abs()>range*2_f64.to_radians().sin() {return false;}
    }
    !in_contact(e,r,a) && shooting_lane(e,i)
}

fn face_hub(e:&Engine,r:&Robot,a:&Value)->Value {
    let hub = &e.court.rune;
    let x = hub["x"].as_f64().unwrap() - r.x;
    let y = hub["y"].as_f64().unwrap() - r.y;
    let z = hub["z"].as_f64().unwrap() - r.z - r.muzzle_height_m;
    let mut order = json!({"move":[0.,0.],"brake":true,"aim":y.atan2(x),"pitch":z.atan2(x.hypot(y)),"fire":false});
    if let Some(buy) = a.get("buy_ammo") {
        order["buy_ammo"] = buy.clone();
    }
    order
}

fn muzzle_speed(e: &Engine, r: &Robot) -> f64 {
    e.robot_models[&r.design_slot().to_string()]["muzzle_speed_mps"]
        .as_f64()
        .unwrap_or(e.specs[&r.role].projectile_speed)
}

fn choose_station(e: &Engine, r: &Robot, blocked: Option<[f64; 2]>) -> Option<(f64, [f64; 2])> {
    let on_highland = e.court.terrain.iter().any(|t| {
        matches!(t.id.as_str(), "central_highland" | "central_highland_south") && contains(r.x, r.y, t)
    });
    [HIGHLAND, FLOOR, TRAPEZOID]
        .into_iter()
        .filter_map(|range| {
            // Never route a unit up a ledge just to shorten the shot.
            if range == HIGHLAND && !on_highland {
                return None;
            }
            let [x, y] = station(e, &r.team, range);
            if !can_elevate(e, r, range, height_at(&e.court, x, y)) {
                return None;
            }
            if e.robots.iter().any(|m| {
                m.team == r.team
                    && m.id != r.id
                    && m.role != "aerial"
                    && dist(m.x, m.y, x, y) < r.radius + m.radius
            }) {
                return None;
            }
            let travel = dist(r.x, r.y, x, y);
            let retry = if blocked == Some([x, y]) { 12. } else { 0. };
            let cost = travel + retry + if r.role == "sentry" { 0. } else { 4. };
            Some((cost, [x, y]))
        })
        .min_by(|a, b| a.0.total_cmp(&b.0))
}

fn can_elevate(e: &Engine, r: &Robot, range: f64, floor: f64) -> bool {
    let hub = &e.court.rune;
    let d = range - hub["face_offset_m"].as_f64().unwrap();
    let h = hub["z"].as_f64().unwrap() + hub["arm_radius_m"].as_f64().unwrap() - floor - r.muzzle_height_m;
    // Include the top of the sweep and an allowance for drag and optical drift.
    let flight = d.hypot(h) / muzzle_speed(e, r) * 1.08;
    let pitch = (h + 0.055 + 4.905 * flight * flight).atan2(d);
    // Pitch stops are chassis-relative. The floor rises toward the shaft on
    // both sides. Sample the support plane across the actual wheel footprint.
    let [fx, fy] = station(e, &r.team, range - r.radius);
    let [bx, by] = station(e, &r.team, range + r.radius);
    let slope = (height_at(&e.court, fx, fy) - height_at(&e.court, bx, by)).atan2(2. * r.radius);
    pitch - slope
        <= e.robot_models[&r.design_slot().to_string()]["pitch_limits_rad"][1]
            .as_f64()
            .unwrap()
}

// Check the team's face, incidence, elevation and obstruction before spending
// a chance. The existing rune assist and contact solver decide each real shot.
fn shooting_lane(e: &Engine, i: usize) -> bool {
    let r = &e.robots[i];
    let hub = &e.court.rune;
    let x = hub["x"].as_f64().unwrap();
    let y = hub["y"].as_f64().unwrap();
    let z = hub["z"].as_f64().unwrap();
    let sign = if r.team == "red" { 1. } else { -1. };
    let (s, c) = hub["axis_yaw"].as_f64().unwrap().sin_cos();
    let offset = sign * hub["face_offset_m"].as_f64().unwrap();
    let face = [x - offset * c, y - offset * s, z];
    let d = dist(r.x, r.y, face[0], face[1]);
    let normal = sign * ((face[0] - r.x) * c + (face[1] - r.y) * s);
    let h = z + hub["arm_radius_m"].as_f64().unwrap() - r.z - r.muzzle_height_m;
    let speed = muzzle_speed(e, r);
    let radius = hub["arm_radius_m"].as_f64().unwrap();
    d <= e.effective_vision(r)
        && can_elevate(e, r, dist(x, y, r.x, r.y), r.z)
        && speed * normal / d.hypot(h) * 0.85
            > e.rules["damage"]["rune_normal_speed_min_17_mps"]
                .as_f64()
                .unwrap()
        && [-radius, 0., radius].iter().all(|dz| {
            e.physics
                .as_ref()
                .unwrap()
                .visible_point(i, Engine::eye(r), [face[0], face[1], z + dz])
        })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn game() -> Engine {
        let seats = vec![
            Deployment { slot: 3, model: 2733 },
            Deployment { slot: 7, model: 2771 },
        ];
        let teams = [("red".into(), seats.clone()), ("blue".into(), seats)].into();
        let mut e = Engine::new_with_terrain(42, 420., "rmuc2027", Some(teams), None, true).unwrap();
        let [rx, ry] = station(&e, "red", TRAPEZOID);
        let [bx, by] = station(&e, "blue", TRAPEZOID);
        e.apply_training_scenario(&json!({"robots":{
            "red-7":{"x":rx,"y":ry},"blue-3":{"x":bx,"y":by,"ammo":50}
        }}))
        .unwrap();
        e.advance(&json!({"player_drive":true,"player_field":true}));
        e
    }

    #[test]
    fn a_stalled_rune_approach_prefers_another_station() {
        let e = game();
        let r = e.robots.iter().find(|r| r.id == "red-7").unwrap();
        let (_, first) = choose_station(&e, r, None).unwrap();
        assert_eq!(first, station(&e, "red", TRAPEZOID));
        let (_, retry) = choose_station(&e, r, Some(first)).unwrap();
        assert_ne!(retry, first);
    }

    #[test]
    fn automatic_sentry_and_infantry_finish_both_rotors_by_contact() {
        for large in [false, true] {
            let mut e = game();
            if large {
                e.tick = 3600;
            }
            let mut ai = RunePlanner::default();
            let mut starts = [0; 2];
            let mut hits = [0; 2];
            let mut shots = [0; 2];
            for r in &mut e.robots {
                if r.role == "infantry" {
                    r.ammo = 50;
                }
            }
            for _ in 0..460 {
                let mut commands = json!({"red":{},"blue":{}});
                ai.apply(&e, &mut commands, |r| r.team == "red" || r.slot == 3);
                for (side, team) in ["red", "blue"].iter().enumerate() {
                    let slot = if side == 0 { "7" } else { "3" };
                    let action = &commands[*team][slot];
                    if action["rune_start"] == true {
                        assert!(e.time() >= HOLD_S);
                        starts[side] += 1;
                    }
                    if let Some(target) = action.get("rune_target") {
                        assert!(e.runes[*team]
                            .lit
                            .contains(&(target["arm"].as_u64().unwrap() as usize)));
                    }
                    if action["fire"] == true {
                        assert!(!e.projectiles.iter().any(|p| p.team == *team));
                    }
                }
                e.advance(&commands);
                for v in &e.events {
                    let side = usize::from(v["team"] == "blue");
                    if v["type"] == "shot" {
                        shots[side] += 1;
                    }
                    if v["type"] == "rune_hit" && v["valid"] == true {
                        assert_eq!(v["robot"], if side == 0 { "red-7" } else { "blue-3" });
                        hits[side] += 1;
                    }
                    assert_ne!(v["type"], "rune_reset", "{v}");
                }
                if e.runes.values().all(|s| s.status == "active") {
                    break;
                }
            }
            println!("large={large}: shots {shots:?}, hits {hits:?}");
            assert_eq!(starts, [1, 1]);
            assert!(e
                .runes
                .values()
                .all(|s| s.status == "active" && (s.mode == "large") == large));
            assert!(hits.iter().all(|&n| n >= if large { 6 } else { 5 }));
            for (fired, hit) in shots.into_iter().zip(hits) {
                assert!((hit..=hit + 3).contains(&fired));
            }
        }
    }

    #[test]
    fn all_uc_mounts_can_clear_a_full_sweep_from_their_selected_station() {
        for model in [
            305, 2733, 2734, 2735, 2736, 2737, 2738, 2771, 2773, 2774, 2775, 2776,
        ] {
            let slot = if model >= 2771 { 7 } else { 3 };
            let seats = vec![Deployment { slot, model }];
            let teams = [("red".into(), seats.clone()), ("blue".into(), seats)].into();
            let mut e = Engine::new_with_terrain(42, 420., "rmuc2027", Some(teams), None, true).unwrap();
            let mut poses = json!({});
            for (r, range) in e.robots.iter().zip([HIGHLAND, FLOOR]) {
                let [x, y] = station(&e, &r.team, range);
                let mut probe = r.clone();
                probe.x = x;
                probe.y = y;
                let (_, [x, y]) =
                    choose_station(&e, &probe, None).unwrap_or_else(|| panic!("no reachable station for {model}"));
                poses[&r.id] = json!({"x":x,"y":y,"ammo":50});
            }
            println!("{model} {poses}");
            e.apply_training_scenario(&json!({"robots":poses})).unwrap();
            e.advance(&json!({"player_drive":true,"player_field":true}));
            let mut ai = RunePlanner::default();
            for _ in 0..460 {
                let mut commands = json!({"red":{},"blue":{}});
                ai.apply(&e, &mut commands, |_| true);
                e.advance(&commands);
                if e.runes.values().all(|s| s.status == "active") {
                    break;
                }
            }
            for team in ["red", "blue"] {
                assert_eq!(e.runes[team].status, "active", "{team} {model}");
            }
        }
    }

    #[test]
    fn a_committed_gunner_finishes_despite_damage_and_a_new_home_order() {
        for large in [false, true] {
            let mut e = game();
            if large { e.tick = 3600; }
            let mut ai = RunePlanner::default();
            let cmd = crate::uc_command::Commander::default();
            let mut interrupted = false;
            for _ in 0..450 {
                let taken = e.runes["blue"].hit_count > 0;
                let mut orders = json!({"red":{},"blue":{"3":{"move":[0.,0.],"fire":false}}});
                if taken {
                    interrupted = true;
                    let t = e.time();
                    let gun = e.robots.iter_mut().find(|r|r.id=="blue-3").unwrap();
                    gun.last_damage_time = t;
                    gun.hp = gun.max_hp * 0.25;
                    e.positions.get_mut("blue_base").unwrap().active=vec!["red".into()];
                    orders["blue"]["3"]=json!({"move":[1.,0.],"fire":true,"aim":0.});
                }
                ai.apply_coordinated(&e,&mut orders,&cmd,|r,on_station|r.id=="blue-3" && (!taken || on_station));
                if taken {
                    assert_eq!(orders["blue"]["3"]["brake"],true);
                    assert!(ai.goal(&e,"blue",3).is_some());
                }
                e.advance(&orders);
                if e.runes["blue"].status=="active" {break;}
            }
            assert!(interrupted);
            assert_eq!(e.runes["blue"].status,"active");
            let mut done=json!({"red":{},"blue":{}});
            ai.apply(&e,&mut done,|_|true);
            assert!(ai.goal(&e,"blue",3).is_none());
        }
    }

    #[test]
    fn an_idle_infantry_shares_large_lamps_without_double_tapping() {
        paired_gunners(true);
    }

    #[test]
    fn an_idle_infantry_holds_fire_while_a_single_lamp_is_already_covered() {
        paired_gunners(false);
    }

    fn paired_gunners(large: bool) {
        let seats = vec![Deployment{slot:3,model:2733},Deployment{slot:7,model:2771}];
        let teams = [("red".into(), seats.clone()),("blue".into(), seats)].into();
        let mut e = Engine::new_with_terrain(42,420.,"rmuc2027",Some(teams),None,true).unwrap();
        let [x,y] = station(&e,"red",TRAPEZOID);
        let yaw = e.court.rune["axis_yaw"].as_f64().unwrap();
        let (s,c)=yaw.sin_cos();
        let [hx,hy]=station(&e,"red",0.);
        let (ix,iy)=(x-1.05*s,y+1.05*c);
        let look=(hy-iy).atan2(hx-ix);
        e.apply_training_scenario(&json!({"robots":{
            "red-7":{"x":x,"y":y,"aim":yaw,"ammo":100},
            "red-3":{"x":ix,"y":iy,"aim":look,"ammo":100}
        }})).unwrap();
        e.advance(&json!({"player_drive":true,"player_field":true}));
        if large { e.tick=3600; }
        let mut ai=RunePlanner::default();
        let mut contributors=std::collections::HashSet::new();
        let mut double=false;
        let mut shots=0;
        for _ in 0..450 {
            let active=e.runes["red"].status=="activating";
            let gun=e.robots.iter().find(|r|r.id=="red-3").unwrap();
            let mut orders=json!({"red":{"3":face_hub(&e,gun,&Value::Null)},"blue":{}});
            ai.apply(&e,&mut orders,|r|r.id=="red-7" || active && r.id=="red-3");
            if orders["red"]["3"]["fire"]==true && orders["red"]["7"]["fire"]==true {
                assert!(large);
                double=true;
                assert_ne!(orders["red"]["3"]["rune_target"]["arm"],orders["red"]["7"]["rune_target"]["arm"]);
            }
            if !large && (orders["red"]["3"]["fire"]==true || orders["red"]["7"]["fire"]==true) {
                assert!(!e.projectiles.iter().any(|p|p.team=="red"));
            }
            e.advance(&orders);
            for event in &e.events {
                assert_ne!(event["type"],"rune_reset","{event}");
                if event["type"]=="shot" && event["team"]=="red" {shots+=1;}
                if event["type"]=="rune_hit" && event["valid"]==true {
                    contributors.insert(event["robot"].as_str().unwrap().to_string());
                }
            }
            if e.runes["red"].status=="active" {break;}
        }
        assert_eq!(e.runes["red"].status,"active");
        if large {
            assert!(double && contributors.len()==2,"double={double}, hits={contributors:?}");
        } else {
            assert_eq!(shots,5);
            assert!(!double);
        }
    }

    #[test]
    fn stationary_eligible_infantry_can_start_but_a_masked_or_manual_seat_cannot() {
        let mut e = game();
        let mut ai = RunePlanner::default();
        let cmd = crate::uc_command::Commander::default();
        let idle=json!({"red":{},"blue":{"3":{"move":[0.,0.],"fire":false}}});
        let mut orders=idle.clone();
        ai.apply_coordinated(&e,&mut orders,&cmd,|r,on_station|r.id=="blue-3" && on_station);
        assert!(ai.goal(&e,"blue",3).is_some());
        let i=e.robots.iter().position(|r|r.id=="blue-3").unwrap();
        e.robots[i].fpv_blocked_until=e.time()+1.;
        orders=idle.clone();
        ai.apply_coordinated(&e,&mut orders,&cmd,|r,_|r.id=="blue-3");
        assert_eq!(orders,idle);
        assert!(ai.goal(&e,"blue",3).is_none());
        e.robots[i].fpv_blocked_until=0.;
        ai.apply_coordinated(&e,&mut orders,&cmd,|_,_|false);
        assert_eq!(orders,idle);
        assert!(ai.goal(&e,"blue",3).is_none());
    }

    #[test]
    fn player_start_and_existing_target_take_priority() {
        let mut e = game();
        let mut ai = RunePlanner::default();
        for _ in 0..43 {
            let mut commands = json!({"red":{},"blue":{}});
            ai.apply(&e, &mut commands, |r| r.id == "red-7");
            e.advance(&commands);
        }
        assert_eq!(e.runes["red"].status, "activating");
        let mut cmd = json!({"red":{"3":{"rune_target":{}}},"blue":{"3":{"rune_start":true}}});
        let original = cmd.clone();
        ai.apply(&e, &mut cmd, |r| r.role == "sentry");
        assert_eq!(cmd, original);
        e.advance(&cmd);
        assert_eq!(e.runes["blue"].status, "activating");
        let mut cmd = json!({"red":{},"blue":{}});
        ai.apply(&e, &mut cmd, |_| true);
        assert_eq!(cmd, json!({"red":{},"blue":{}}));
    }
}
