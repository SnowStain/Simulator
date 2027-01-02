//! Seat-local combat reactions. Never read opponents beyond the camera observation.
use super::routes::*;
use serde_json::{json, Value as V};
use std::f64::consts::TAU;

#[derive(Default)]
pub(super) struct Defense {
    spin_until: f64,
    burst: Option<f64>,
    dueling: bool,
}

fn incoming(o: &V, r: &V) -> bool {
    list(&o["projectiles"]).iter().any(|p| {
        if p["team"] == r["team"] || n(&p["damage"]) <= 0. {
            return false;
        }
        let offset = sub(xy(p), xy(r));
        let v = sub(vel(p), vel(r));
        let dt = -dot(offset, v) / dot(v, v).max(1e-6);
        if !(0.0..=0.3).contains(&dt) || len(plus(offset, dt, v)) > n(&r["radius"]) {
            return false;
        }
        let z = n(&p["z"]) - n(&r["z"]) + dt * (n(&p["vz"]) - n(&r["vz"]) - 4.905 * dt);
        (0.0..=n(&r["chassis_size_m"][2]).max(n(&r["muzzle_height_m"]))).contains(&z)
    })
}

// Same control channel and chassis cap as pilotHud.chassisSpinRate.
pub(super) fn spin_command(model:&V,r:&V,out:&mut V,factor:f64,balance:bool) {
    let boost=n(&r["supercap_energy_j"])>250.;
    let base=if balance || boost {12.} else {(n(&model["turret_yaw_rate_rad_s"])*0.9*1.9).min(12.)};
    out.as_object_mut().unwrap().remove("heading");
    out["yaw_rate"]=json!(base*factor);
    if boost {
        out["power"]=json!(200);
        out["yaw_boost"]=json!(1);
    }
}

impl Defense {
    pub fn end_duel(&mut self) {
        self.dueling = false;
    }
    pub fn spin(&mut self, o: &V, r: &V, attacking: bool, out: &mut V) {
        let t = n(&o["time"]);
        // Referee penalties also update last_damage_time. Only armour impacts
        // and oncoming enemy rounds count here. A burst extends the window.
        for hit in list(&r["armor_hit_times"]) {
            if n(hit) > n(&r["death_time"]) {
                self.spin_until = self.spin_until.max(n(hit) + 1.6);
            }
        }
        if incoming(o, r) {
            self.spin_until = self.spin_until.max(t + 0.5);
        }
        let tdt = r["model_slot"] == 2774;
        if t >= self.spin_until && !(tdt && attacking) {
            self.burst = None;
            return;
        }
        // The chest launcher has only 0.08 rad of horizontal trim. Keep it
        // deployed but allow the chassis time to turn back and fire.
        if yes(&out["track_launcher"]) {
            let start = self.burst.get_or_insert(t);
            if t - *start >= 2.5 {
                *start = t;
            }
            if t - *start >= 0.5 {
                return;
            }
            out["fire"] = json!(false);
        }
        let model = &o["robot_models"][r["model_slot"].to_string()];
        let factor=if tdt {0.8+0.2*(TAU*t/2.4).sin()} else {1.};
        spin_command(model,r,out,factor,false);
    }

    pub fn separate(&mut self, f: &mut Field, r: &V, enemies: &[&V], t: f64, out: &mut V) -> bool {
        let here = xy(r);
        let range = if self.dueling || r["model_slot"] == 2774 {
            4.8
        } else {
            3.2
        };
        let nearest = enemies
            .iter()
            .map(|e| sub(here, xy(e)))
            .min_by(|a, b| len(*a).total_cmp(&len(*b)));
        let Some(delta) = nearest.filter(|d| len(*d) <= range) else {
            self.dueling = false;
            return false;
        };
        self.dueling = true;
        let d = len(delta);
        // Back out first, then circle at four metres. Reverse the strafe
        // periodically and try the opposite side first if a wall blocks us.
        let side = if ((t / 2.5).floor() + n(&r["slot"])) as u64 % 2 == 0 {
            1.
        } else {
            -1.
        };
        let radial = ((4. - d) * 0.6).clamp(-0.32, 0.9);
        let lateral = if r["model_slot"] == 2774 {
            0.55 * (TAU * t / 2.8).sin()
        } else {
            side * (0.55 - radial.max(0.) * 0.32)
        };
        let angle = delta[1].atan2(delta[0]);
        let bend = lateral.atan2(radial);
        let pace = radial.hypot(lateral);
        let mut movement = [0.; 2];
        for turn in [
            bend,
            -bend,
            0.,
            side * 1.4,
            -side * 1.4,
            side * 1.75,
            -side * 1.75,
        ] {
            let (y, x) = (angle + turn).sin_cos();
            let end = plus(here, 0.85, [x, y]);
            if f.patrol_clear(here, end) {
                movement = [x * pace, y * pace];
                break;
            }
        }
        out.as_object_mut().unwrap().remove("heading");
        out["move"] = json!(movement);
        if n(&r["supercap_energy_j"]) > 250. && d < 3.2 {
            out["power"] = json!(200);
        }
        true
    }
}

// TDT follows the route longitudinally. Blend in a perpendicular velocity
// only where the full chassis fits, falling back to the path on narrow decks.
pub(super) fn weave(f: &mut Field, r: &V, t: f64, out: &mut V) {
    let m = point(&out["move"]);
    let pace = len(m);
    if pace < 0.15 {
        return;
    }
    let swing = 0.85 * (TAU * t / 2.8).sin();
    for weight in [1., 0.5] {
        let side = swing * weight;
        let v = plus(m, side, [-m[1], m[0]]).map(|x| x / side.hypot(1.));
        if f.patrol_clear(xy(r), plus(xy(r), 1.2 / pace, v)) {
            out["move"] = json!(v);
            break;
        }
    }
}

#[derive(Default)]
pub(super) struct Search(Option<(f64, f64)>);
impl Search {
    pub fn sweep(&mut self, r: &V, t: f64, out: &mut V) {
        let (start, centre) = *self.0.get_or_insert((t, n(&r["aim"])));
        let elapsed = t - start;
        let dual = matches!(r["model_slot"].as_u64(), Some(2773 | 2774 | 2775));
        let fine_time = if dual {
            (elapsed - 0.4).max(0.)
        } else {
            elapsed
        };
        let trim = if dual {
            let a = 0.11 * (TAU * fine_time / 1.6).sin();
            out["scan_trim_yaw"] = json!(a);
            a
        } else {
            0.
        };
        out["aim"] = json!(centre + 2.4 * (TAU * elapsed / 6.4).sin() + trim);
        out["pitch"] = json!(0.09 * (TAU * fine_time / 1.2).sin());
        out["fire"] = json!(false);
    }
}

#[cfg(test)]
mod tests {
    use super::super::Scheduler;
    use super::*;
    use rmuc_sim::{Deployment, Engine};

    #[test]
    fn incoming_rounds_and_armour_hits_but_not_penalties_start_spin() {
        let mut state = Defense::default();
        let mut o = json!({"time":5.,"robot_models":{"2712":{"turret_yaw_rate_rad_s":4.5}}});
        let mut r = json!({"team":"red","model_slot":2712,"last_damage_time":5.,"radius":0.4,
            "chassis_size_m":[0.5,0.5,0.5],"armor_hit_times":[-1000.],"death_time":-1000.});
        let mut a = json!({});
        state.spin(&o, &r, false, &mut a);
        assert!(a.get("yaw_rate").is_none());
        o["projectiles"] = json!([{"team":"blue","damage":10.,"x":2.,"vx":-20.,"z":0.3}]);
        state.spin(&o, &r, false, &mut a);
        assert!(n(&a["yaw_rate"]) > 0.);
        o["projectiles"] = json!([]);
        r["armor_hit_times"] = json!([6.]);
        for (time, spin) in [(6., true), (6.6, false), (7.7, false)] {
            o["time"] = json!(time);
            let mut cmd = json!({"track_launcher":true,"fire":true});
            state.spin(&o, &r, false, &mut cmd);
            assert_eq!(cmd.get("yaw_rate").is_some(), spin);
            assert_eq!(cmd["fire"], !spin);
        }
    }

    #[test]
    fn sentry_scan_moves_the_coarse_axis_first_then_the_real_trim_and_pitch() {
        for model in [2771, 2773, 2774, 2775, 2776] {
            let teams =
                ["red", "blue"].map(|team| (team.to_owned(), vec![Deployment { slot: 7, model }]));
            let mut e =
                Engine::new_with_terrain(42, 420., "rmuc2027", Some(teams.into()), None, true)
                    .unwrap();
            let i = e.robots.iter().position(|r| r.team == "red").unwrap();
            let mut search = Search::default();
            for k in 0..=6 {
                let mut a = json!({});
                search.sweep(&json!(e.robots[i]), k as f64 / 10., &mut a);
                for _ in 0..2 {
                    e.advance(&json!({"red":{"7":a},"player_drive":true}));
                }
                let r = &e.robots[i];
                let trim = match model {
                    2773 => r.a234_trim_yaw.unwrap(),
                    2774 => wrap(r.aim - r.tdt_major_yaw.unwrap()),
                    2775 => r.taurus_trim_yaw.unwrap(),
                    _ => {
                        assert!(a.get("scan_trim_yaw").is_none());
                        continue;
                    }
                };
                if k == 3 {
                    assert!(trim.abs() < 1e-6 && r.aim.abs() > 0.4, "{model} {trim}");
                }
                if k == 6 {
                    assert!(
                        trim > 0.05 && trim <= 0.11 && r.pitch > 0.04,
                        "{model} {trim} {}",
                        r.pitch
                    );
                }
            }
        }
    }

    #[test]
    fn tdt_modulates_speed_and_weaves_without_reversing() {
        let e = Engine::new_with_terrain(42, 420., "rmuc2027", None, None, true).unwrap();
        let o = json!({"robot_models":rmuc_sim::config().robot_designs});
        let mut r = json!(e
            .robots
            .iter()
            .find(|r| r.team == "red" && r.slot == 7)
            .unwrap());
        r["model_slot"] = json!(2774);
        r["x"] = json!(4.9);
        r["y"] = json!(5.75);
        let mut f = Field::new(&json!(e.court), &r, None);
        let mut defense = Defense::default();
        let mut sample = |t: f64| {
            let mut obs = o.clone();
            obs["time"] = json!(t);
            let mut a = json!({"move":[0.8,0.]});
            weave(&mut f, &r, t, &mut a);
            defense.spin(&obs, &r, true, &mut a);
            assert!(n(&a["move"][0]) > 0.);
            a
        };
        assert!((n(&sample(0.6)["yaw_rate"]) - 12.0).abs() < 1e-8);
        assert!((n(&sample(1.8)["yaw_rate"]) - 7.2).abs() < 1e-8);
        assert!(n(&sample(0.7)["move"][1]) > 0. && n(&sample(2.1)["move"][1]) < 0.);
    }

    #[test]
    fn ground_duel_opens_distance_under_fire() {
        for (slot, model) in [(3, 2733), (7, 2774), (1, 2712)] {
            let teams =
                ["red", "blue"].map(|team| (team.to_owned(), vec![Deployment { slot, model }]));
            let mut e =
                Engine::new_with_terrain(42, 420., "rmuc2027", Some(teams.into()), None, true)
                    .unwrap();
            e.apply_training_scenario(&json!({"robots":{
                format!("red-{slot}"):{"x":4.9,"y":5.75,"heading":0.,"ammo":100},
                format!("blue-{slot}"):{"x":6.5,"y":5.75,"heading":3.14,"ammo":100}
            }}))
            .unwrap();
            let i = e.robots.iter().position(|r| r.team == "red").unwrap();
            let mut s = Scheduler::default();
            let kind = if slot == 1 { "heavy" } else { "ground" };
            s.setup(
                &e,
                &json!({"interval":2,"seats":[{"team":"red","slot":slot,"kind":kind}],"orders":{}}),
            )
            .unwrap();
            e.robots[i].armor_hit_times[0] = 0.;
            if slot == 1 {
                e.robots[i].launcher = "installed".into();
            }
            let q = json!({"commands":{"red":{},"blue":{},"player_drive":true},"manual":{},"patrols":[]});
            for tick in 0..20 {
                let (_, commands) = s.step(&mut e, 1, &q).unwrap();
                let a = &commands["red"][slot.to_string()];
                if tick == 0 {
                    assert!(
                        n(&a["yaw_rate"]) > 0. && n(&a["move"][0]) < 0.,
                        "{model} {a}"
                    );
                }
            }
            let r = &e.robots[i];
            let gap = (r.x - 6.5).hypot(r.y - 5.75);
            println!("{model} gap after one second {gap}, heading {}", r.heading);
            assert!(gap > 1.9, "{model} {gap}");
        }
    }
}
