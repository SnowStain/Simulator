//! Per-physics-tick docking and collision avoidance. Enemy motion is frozen
//! at the last camera sample. Never use current hidden opponent telemetry.
use super::{routes::*, Wall};
use rmuc_sim::{height_at, Engine, Robot, DT};
use serde_json::{json, Value as V};
use std::{collections::HashMap, f64::consts::FRAC_PI_2};

#[derive(Clone, Copy)]
struct Body {
    p: P,
    v: P,
    z: f64,
    h: f64,
    r: f64,
}
impl From<&Robot> for Body {
    fn from(r: &Robot) -> Self {
        Self {
            p: [r.x, r.y],
            v: [r.vx, r.vy],
            z: r.z,
            h: r.chassis_size_m[2],
            r: r.radius,
        }
    }
}
fn bounds(w: &V) -> Wall {
    let (s, c) = n(&w["rotation"]).sin_cos();
    let x = n(&w["w"]) / 2.;
    let y = n(&w["h"]) / 2.;
    [n(&w["x"]) + x, n(&w["y"]) + y, x, y, c, s]
}
fn blocked([x, y]: P, [dx, dy]: P, r: f64, [cx, cy, w, h, c, s]: Wall) -> bool {
    let u = (x - cx) * c + (y - cy) * s;
    let v = (y - cy) * c - (x - cx) * s;
    let a = dx * c + dy * s;
    let b = dy * c - dx * s;
    if u.abs() < w + r && v.abs() < h + r {
        return (if u.abs() - w >= v.abs() - h {
            u * a
        } else {
            v * b
        }) < 0.;
    }
    let (mut lo, mut hi) = (0_f64, 1_f64);
    for (p, speed, half) in [(u, a, w + r), (v, b, h + r)] {
        if speed == 0. {
            if p.abs() >= half {
                return false;
            }
            continue;
        }
        let left = (-half - p) / speed;
        let right = (half - p) / speed;
        lo = lo.max(left.min(right));
        hi = hi.min(left.max(right));
        if lo >= hi {
            return false;
        }
    }
    true
}
#[derive(Default)]
pub(super) struct Traffic {
    walls: HashMap<String, Vec<Wall>>,
    tunnels: Vec<Wall>,
    seen: HashMap<String, (u64, Vec<Body>)>,
    aim: HashMap<String, (u64, V)>,
    resources: V,
}
impl Traffic {
    pub fn new(a: &V) -> Self {
        let mut t = Self::default();
        let mut walls = vec![];
        for w in list(&a["obstacles"]) {
            let id = w["id"].as_str().unwrap_or("");
            if id.contains("_tunnel_roof") {
                t.tunnels.push(bounds(w));
            } else if !id.contains("roof") {
                walls.push(bounds(w));
            }
        }
        for p in a["outposts"].as_object().unwrap().values() {
            let [x, y] = point(p);
            walls.push([x, y, 0.34, 0.34, 1., 0.]);
        }
        for side in ["red", "blue"] {
            let mut side_walls = walls.clone();
            side_walls.extend(
                list(&a["forbidden"])
                    .iter()
                    .filter(|w| {
                        matches!(
                            w["kind"].as_str(),
                            Some("base" | "pad" | "highway" | "dart_station")
                        ) || !w["owner"].is_null() && w["owner"] != side
                    })
                    .map(bounds),
            );
            t.walls.insert(side.into(), side_walls);
        }
        t
    }
    pub fn sample(&mut self, e: &Engine, id: &str, ids: &V) {
        let foes = e
            .robots
            .iter()
            .filter(|r| r.role != "aerial" && list(ids).iter().any(|v| *v == r.id))
            .map(Body::from)
            .collect();
        self.seen.insert(id.into(), (e.tick, foes));
    }
    pub fn resources(&mut self, frame: &V) {
        for team in ["red", "blue"] {
            let s = &frame["teams"][team];
            self.resources[team]["resource_units"] = s["resource_units"].clone();
            self.resources[team]["resource_target"] = s["resource_target"].clone();
        }
    }
    fn passable(&self, e: &Engine, r: &Robot, d: P) -> bool {
        let p = [r.x, r.y];
        let radius = r.radius;
        let a = &e.court;
        for (i, max) in [a.width, a.height].into_iter().enumerate() {
            let end = p[i] + d[i];
            if end < p[i].min(radius) || end > p[i].max(max - radius) {
                return false;
            }
        }
        if self.walls[&r.team]
            .iter()
            .chain(self.tunnels.iter().filter(|_| r.transform_progress < 0.99))
            .any(|&w| blocked(p, d, radius, w))
        {
            return false;
        }
        let length = len(d);
        let steps = (length / 0.2).ceil() as usize;
        for side in [0., 1., -1.] {
            let start = plus(p, side * radius / length, [-d[1], d[0]]);
            let mut last = height_at(a, start[0], start[1]);
            for k in 1..=steps {
                let [x, y] = plus(start, k as f64 / steps as f64, d);
                let h = height_at(a, x, y);
                if (h - last).abs() > 0.13 {
                    return false;
                }
                last = h;
            }
        }
        true
    }
    fn dock(&mut self, e: &Engine, r: &Robot, action: &mut V, manual: bool, model: &V) {
        let state = &self.resources[&r.team];
        let units = list(&state["resource_units"]);
        if units.is_empty()
            || !matches!(r.model_slot, Some(2711 | 2712))
            || r.weak
            || !r.last_raw_zones.contains(&format!("{}_resource", r.team))
            || ["rescue", "assembly", "arm", "arm2"]
                .iter()
                .any(|&k| action.get(k).is_some())
            || r.unit_pickup
                .as_ref()
                .is_some_and(|u| u.stage == "carrying")
        {
            return;
        }
        if manual {
            let aim = &action["aim"];
            let last = self.aim.insert(r.team.clone(), (e.tick, aim.clone()));
            if !yes(&action["pick_unit"])
                || list(&action["move"]).len() != 2
                || point(&action["move"]) != [0.; 2]
                || yes(&action["brake"])
                || yes(&action["fire"])
                || action.get("yaw_rate").is_some()
                || action["heading"] != *aim
                || last.is_some_and(|(tick, prev)| tick + 1 == e.tick && prev != *aim)
            {
                return;
            }
        } else if action.get("pick_unit").is_none() {
            return;
        }
        // At the side columns the exit lies directly ahead of a shoulder.
        // Leave enough distance for the fully retracted boom and tool.
        let reach: f64 = if r.dual_cargo.is_some() {
            let arm = &model["arm"];
            n(&arm["base_m"][0]) + n(&arm["limits"][2][0]) + n(&arm["tool_length_m"])
                + n(&arm["grasp_tolerance_m"]) / 2.
        } else if r.arm_count == 2 { 0.48 } else { 0.60 };
        let feed = point(&units[0]["feed"]);
        let h = feed[1].atan2(feed[0]);
        let center = units
            .iter()
            .fold([0.; 2], |p, u| plus(p, 1., point(&u["bore"])))
            .map(|v| v / units.len() as f64);
        let tolerance = n(&model["arm"]["grasp_tolerance_m"]);
        let mut stop = plus(center, -reach, feed);
        // Once the side columns are empty, put the centre pair on the
        // side of the empty bay. A straight return avoids crossing the deck.
        if let Some(cargo) = &r.dual_cargo {
            let right = [-feed[1], feed[0]];
            if cargo.bays[0].is_some() != cargo.bays[1].is_some()
                && units.iter().filter(|u| yes(&u["available"])).all(|u|
                    dot(sub(point(&u["bore"]), center), right).abs() < tolerance)
            {
                let direction = if cargo.bays[0].is_none() { 1. } else { -1. };
                stop = plus(stop, direction * tolerance * 1.5, right);
            }
        }
        let delta = sub(stop, [r.x, r.y]);
        if r.unit_pickup.is_none() && !units.iter().any(|u| yes(&u["available"])) {
            return;
        }
        action["heading"] = json!(h);
        action["brake"] = json!(true);
        action["move"] = json!([0., 0.]);
        action["pick_unit"] = json!(true);
        if r.unit_pickup.is_some() {
            return;
        }
        let margin = tolerance / 2.;
        let gap = len(delta);
        let response = DT + 1. / n(&model["velocity_gain_per_s"]);
        if dot(delta, [h.cos(), h.sin()]).abs() > margin || gap > tolerance {
            let pace = 0.6_f64
                .min(gap.max(tolerance) / response)
                .min(r.speed_reference_mps);
            let scale = pace / (gap * r.speed_reference_mps);
            action["move"] = json!(delta.map(|x| x * scale));
            action["brake"] = json!(false);
            action["pick_unit"] = json!(false);
        } else {
            action["pick_unit"] = json!(
                wrap(h - r.heading).abs() <= margin.atan2(reach)
                    && len([r.vx, r.vy]) * response <= margin
                    && !state["resource_target"].is_null()
            );
        }
    }
    pub fn apply(
        &mut self,
        e: &Engine,
        commands: &mut V,
        manual: &V,
        orders: &V,
        patrols: &V,
        interval: u64,
        commander: &rmuc_sim::uc_command::Commander,
    ) {
        for r in &e.robots {
            if r.role == "aerial" || !r.alive || !r.powered || r.deployed || !r.grounded {
                continue;
            }
            let team = r.team.as_str();
            let slot = r.slot.to_string();
            let Some(a) = commands[team].get_mut(&slot) else {
                continue;
            };
            let driven = manual[team].get(&slot).is_some() || orders[team].get(&slot).is_some();
            let patrol = list(patrols).iter().any(|v| *v == r.id);
            let model = &e.robot_models[&r.model_slot.unwrap_or(r.slot).to_string()];
            if r.role == "heavy" {
                self.dock(e, r, a, driven, model);
            }
            if driven && !patrol
                || yes(&a["brake"])
                || yes(&a["assembly_insert"])
                || ["rescue", "jump", "climb"].iter().any(|&k| n(&a[k]) != 0.)
            {
                continue;
            }
            let m = point(&a["move"]);
            if len(m) < 0.01 || list(&a["move"]).len() != 2 || m.iter().any(|x| x.abs() > 1.) {
                continue;
            }
            // Look one more decision ahead only in unrestricted AI driving.
            // A jump, docking pose, explicit heading or lane release must keep
            // its measured approach angle and the usual emergency brake.
            let anticipate = !driven && !patrol && !yes(&a["transform"])
                && !a["heading"].is_number() && e.ai_difficulty(team)==Some(rmuc_sim::AiDifficulty::Infinity)
                && commander.orders.get(&r.id).is_some_and(|o|o.refill_at.is_none()
                    && matches!(o.job,"push"|"capture"|"regroup"|"rally"|"screen"|"intercept"|
                        "recover_post"|"support"|"pin_low"|"pin_high"|"siege"|"raid"));
            if let Some(adjusted) = self.avoid(e, r, m, model, interval, commander, anticipate) {
                if patrol {
                    a["brake"] = json!(true);
                }
                a["move"] = if patrol || yes(&a["transform"]) {
                    json!([0., 0.])
                } else {
                    json!(adjusted)
                };
            }
        }
    }
    fn avoid(&self, e: &Engine, r: &Robot, m: P, model: &V, interval: u64,
             commander: &rmuc_sim::uc_command::Commander, anticipate: bool) -> Option<P> {
        let me = Body::from(r);
        let magnitude = len(m);
        let pace = magnitude.min(1.);
        let u = m.map(|x| x / magnitude);
        let target = pace * r.speed_reference_mps;
        let reaction = DT * interval as f64;
        let speed = len(me.v);
        let brake =
            (n(&model["brake_force_max_n"]) / r.mass_kg).min(9.81 * n(&model["tire_friction"]));
        let horizon = reaction + 1. / n(&model["velocity_gain_per_s"]) + speed / (2. * brake);
        let stop = speed * (reaction + speed / (2. * brake));
        let clearing = commander.clearing_lane(e, r);
        let ahead = if anticipate && !clearing && pace>0.35 {
            horizon + reaction.min(0.15)
        } else { horizon };
        let allies = e
            .robots
            .iter()
            .filter(|m| m.team == r.team && m.id != r.id && m.role != "aerial")
            // The sidestep is already clearance-checked. Braking both
            // chassis here would trap the pair in the lane.
            .filter(|m| !(clearing && m.slot == 1 && m.role == "heavy"))
            .map(|m| (Body::from(m), 0., r.role == "heavy" && commander.clearing_lane(e, m)));
        let foes = self
            .seen
            .get(&r.id)
            .filter(|(stamp, _)| e.tick - stamp < interval)
            .into_iter()
            .flat_map(|(stamp, foes)| foes.iter().map(move |&m| (m, (e.tick - stamp) as f64 * DT, false)));
        let mut risks = vec![];
        for (other, age, yielding) in allies.chain(foes) {
            if (other.z - me.z).abs() > other.h.max(me.h) {
                continue;
            }
            let delta = sub(plus(other.p, age, other.v), me.p);
            let gap = other.r + me.r;
            let d = len(delta);
            if d <= gap + ahead * (speed.max(target) + len(other.v)) {
                risks.push((delta, other.v, gap, d, yielding));
            }
        }
        if risks.is_empty() {
            return None;
        }
        let predict = |v: P, window: f64| {
            risks
                .iter()
                .filter_map(|&(p, velocity, gap, d, yielding)| {
                    let delta = sub(v, velocity);
                    let closing = dot(delta, p);
                    if closing <= 0. {
                        return None;
                    }
                    let t = window.min(closing / dot(delta, delta));
                    (len(plus(p, -t, delta)) < gap).then_some((t, p, gap, d, yielding))
                })
                .min_by(|a, b| a.0.total_cmp(&b.0))
        };
        let contact = |v| predict(v, horizon);
        let desired = u.map(|v| v * target);
        // Deflect by the smallest safe angle *before* entering the braking
        // envelope. Recheck all movers and the floor, with no camera lookups.
        if ahead>horizon && contact(me.v).is_none() && contact(desired).is_none() {
            if let Some((_,p,_,_,false)) = predict(desired,ahead) {
                let sign=if u[0]*p[1]-u[1]*p[0] <= 0. {1.} else {-1.};
                for turn in [0.18,0.36,0.54] {
                    for angle in [sign*turn,-sign*turn] {
                        let (s,c)=f64::sin_cos(angle);
                        let dir=[u[0]*c-u[1]*s,u[1]*c+u[0]*s];
                        if predict(dir.map(|x|x*target),ahead).is_none()
                            && self.passable(e,r,dir.map(|x|x*target*ahead)) {
                            return Some(dir.map(|x|pace*x));
                        }
                    }
                }
            }
            return None;
        }
        if speed > 0. {
            if let Some((_, p, gap, d, _)) = contact(me.v) {
                if d - gap <= stop {
                    if speed <= brake * DT
                        && d < gap
                        && dot(u, p) < 0.
                        && contact(desired).is_none()
                    {
                        return None;
                    }
                    return Some([0.; 2]);
                }
            }
        }
        let (_, p, gap, d, yielding) = contact(desired)?;
        if yielding {
            // Let the escort clear before advancing, without steering
            // the heavy into the same escape corridor.
            return Some([0.; 2]);
        }
        let angle = p[1].atan2(p[0]);
        let travel = speed.max(target.min(reaction * n(&model["motor_force_max_n"]) / r.mass_kg));
        let tangent = ((gap + reaction * travel) / d).min(1.).asin();
        let first = if u[0] * p[1] - u[1] * p[0] <= 0. {
            1.
        } else {
            -1.
        };
        for turn in [tangent, (tangent + FRAC_PI_2) / 2., FRAC_PI_2] {
            for sign in [first, -first] {
                let (b, a) = (angle + sign * turn).sin_cos();
                let axis = [a, b];
                if dot(axis, u) >= -1e-9
                    && contact(axis.map(|x| x * target)).is_none()
                    && self.passable(e, r, axis.map(|x| x * target * horizon))
                {
                    return Some(axis.map(|x| pace * x));
                }
            }
        }
        Some([0.; 2])
    }
}

#[test]
fn infinity_turns_before_the_braking_horizon_on_open_floor() {
    use rmuc_sim::{uc_command::Commander, AiDifficulty, Deployment};
    for level in [AiDifficulty::Final,AiDifficulty::Infinity] {
        let mut e=Engine::new_with_terrain(42,420.,"rmuc2027",Some([
            ("red".into(),vec![Deployment{slot:3,model:2733},Deployment{slot:4,model:2733}]),
            ("blue".into(),vec![Deployment{slot:7,model:2771}]),
        ].into()),None,true).unwrap();
        e.set_ai_difficulty(level);
        let i=e.robots.iter().position(|r|r.id=="red-3").unwrap();
        let j=e.robots.iter().position(|r|r.id=="red-4").unwrap();
        let r=&e.robots[i];
        let reaction=2.*DT;
        let horizon=reaction+1./n(&e.robot_models["2733"]["velocity_gain_per_s"]);
        let d=r.radius+e.robots[j].radius+0.55*r.speed_reference_mps*(horizon+reaction*0.15);
        e.apply_training_scenario(&json!({"robots":{
            "red-3":{"x":4.9,"y":5.75,"heading":0.},
            "red-4":{"x":4.9+d,"y":5.75,"heading":0.}
        }})).unwrap();
        let mut c=Commander::default();
        c.plan(&e,|r|r.id=="red-3",|_|false);
        c.orders.get_mut("red-3").unwrap().job="push";
        let mut traffic=Traffic::new(&json!(e.court));
        let mut a=json!({"red":{"3":{"move":[0.55,0.]}}});
        traffic.apply(&e,&mut a,&V::Null,&V::Null,&V::Null,2,&c);
        let adjusted=point(&a["red"]["3"]["move"]);
        assert_eq!(adjusted[1]!=0.,level==AiDifficulty::Infinity,"{level:?} {adjusted:?}");
        assert!(adjusted[0]>0. && (len(adjusted)-0.55).abs()<1e-8);
    }
}

#[test]
fn infantry_and_sentry_open_lane_for_either_heavy() {
    use rmuc_sim::{uc_command::Commander, Deployment};
    for (team, slot, model, heavy) in [
        ("red", 3, 305, 2711), ("blue", 4, 2733, 2712), ("red", 7, 2771, 2711),
    ] {
        let sign = if team == "red" { 1. } else { -1. };
        let other = if team == "red" { "blue" } else { "red" };
        let mut e = Engine::new_with_terrain(42, 420., "rmuc2027", Some([
            (team.into(), vec![Deployment{slot:1, model:heavy}, Deployment{slot, model}]),
            (other.into(), vec![Deployment{slot:7, model:2771}]),
        ].into()), None, true).unwrap();
        let leader = format!("{team}-1");
        let ally = format!("{team}-{slot}");
        let x = 14. - sign * 9.1;
        let y = 7.5 - sign * 1.75;
        let heading = if sign > 0. {0.} else {std::f64::consts::PI};
        e.apply_training_scenario(&json!({"robots":{
            (leader.clone()):{"x":x,"y":y,"heading":heading},
            (ally.clone()):{"x":x+sign*1.2,"y":y,"heading":heading}
        }})).unwrap();
        e.advance(&json!({"player_drive":true,"player_field":true}));
        let mut traffic = Traffic::new(&json!(e.court));
        let mut c = Commander::default();
        let base = json!({(team):{"1":{"move":[sign*0.35,0.]},(slot.to_string()):{
            "move":[0.,0.],"brake":true,"yaw_rate":4.,"aim":2.3
        }}});
        let i = e.robots.iter().position(|r| r.id == leader).unwrap();
        let j = e.robots.iter().position(|r| r.id == ally).unwrap();
        let check_hold = |e: &Engine, mut actions: V, free: bool| {
            let before = actions.clone();
            Commander::default().yield_to_heavy(e, &mut actions, |_| free);
            assert_eq!(actions, before);
        };
        check_hold(&e, base.clone(), false);
        let mut parked = base.clone();
        parked[team]["1"]["brake"] = true.into();
        check_hold(&e, parked, true);
        let mut reversing = base.clone();
        reversing[team]["1"]["move"] = json!([-sign,0.]);
        check_hold(&e, reversing, true);
        for op in ["rune_target", "rune_start", "jump", "rescue"] {
            let mut active = base.clone();
            active[team][slot.to_string()][op] = true.into();
            check_hold(&e, active, true);
        }
        if slot != 7 {
            let prior = e.robots[j].fpv_blocked_until;
            e.robots[j].fpv_blocked_until = e.time() + 1.;
            check_hold(&e, base.clone(), true);
            e.robots[j].fpv_blocked_until = prior;
        }
        let mut stepped = false;
        let mut passed = false;
        for _ in 0..60 {
            let mut actions = base.clone();
            c.yield_to_heavy(&e, &mut actions, |_| true);
            traffic.apply(&e, &mut actions, &V::Null, &V::Null, &V::Null, 2, &c);
            let a = &actions[team][slot.to_string()];
            if c.clearing_lane(&e, &e.robots[j]) {
                stepped |= n(&a["move"][1]).abs() > 0.1;
                assert!(a.get("yaw_rate").is_none());
                assert_eq!(a["aim"], 2.3);
            }
            e.advance(&actions);
            if sign*(e.robots[i].x - e.robots[j].x) > 0.25 {
                passed = true;
                break;
            }
        }
        assert!(stepped && passed, "{ally} stepped={stepped}, heavy ({:.2},{:.2}), ally ({:.2},{:.2})",
            e.robots[i].x, e.robots[i].y, e.robots[j].x, e.robots[j].y);
        let mut resumed = base.clone();
        c.yield_to_heavy(&e, &mut resumed, |_| true);
        assert_eq!(resumed, base);
    }
}
