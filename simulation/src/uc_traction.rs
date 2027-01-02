//! Last-mile drive assistance shared by the native host and offline UC.
use super::*;
use serde_json::Value;

#[derive(Default)]
pub(super) struct Attempt {
    tick: u64,
    direction: P,
    slow_since: Option<f64>,
    until: f64,
}

fn uphill(e: &Engine, r: &Robot, [x, y]: P) -> bool {
    // Look at both axles and just beyond the front wheels. Sampling only the
    // centre misses a step once the front axle is already over the lip.
    let z = |d: f64| crate::height_at(&e.court, r.x + x * d, r.y + y * d);
    let reach = r.radius.clamp(0.22, 0.48);
    let back = z(-reach);
    let here = z(0.);
    let front = z(reach);
    let ahead = z(reach + 0.20);
    // Ignore normal floor drainage and high walls.
    let rise = (front - back).max(ahead - here).max(here - back);
    (0.035..=0.26).contains(&rise) && ahead >= here - 0.025
}

impl Commander {
    // Run on final movement after avoidance, rune and artillery overrides.
    // Request the pilot's C input without modifying steering or wheel limits.
    pub fn boost_uphill(&mut self, e: &Engine, r: &Robot, a: &mut Value) {
        let history = &mut self.sides[usize::from(r.team == "blue")].traction;
        let x = a["move"][0].as_f64().unwrap_or(0.);
        let y = a["move"][1].as_f64().unwrap_or(0.);
        let rate = x.hypot(y);
        if rate < 0.12
            || !r.alive
            || r.red_card
            || !r.powered
            || !r.grounded
            || r.tipped
            || r.self_righting
            || r.deployed
            || r.supercap_energy_j <= 0.
            || e.uc_blind(r)
            || a["brake"] == true
            || a["pick_unit"] == true
            || a["install_launcher"] == true
            || a["assembly_insert"] == true
            || a.get("assembly").is_some()
            || a.get("rescue").is_some()
            || a["transform"] == true
            || r.transform_progress > 0.
            || a["jump"].as_f64().unwrap_or(0.) > 0.
        {
            history.remove(&r.slot);
            return;
        }
        let dir = [x / rate, y / rate];
        // Don't spend the last climbing reserve on the approach. Use the
        // existing capacitor input to bring the slower gun up to the wing.
        if r.role=="heavy" && r.supercap_energy_j>240. && rate>0.5
            && e.ai_difficulty(&r.team)==Some(crate::AiDifficulty::Infinity)
            && self.orders.get(&r.id).is_some_and(|o|o.job=="siege"
                && o.points.first().is_some_and(|p|distance(decision::to_local(e,&r.team,pos(r)),*p)>2.)) {
            a["power"]=200.into();
        }
        let now = e.time();
        let s = history.entry(r.slot).or_default();
        if e.tick > s.tick + 1 || dir[0] * s.direction[0] + dir[1] * s.direction[1] < 0.7 {
            *s = Attempt::default();
        }
        s.tick = e.tick;
        s.direction = dir;
        if now >= s.until {
            let progress = r.vx * dir[0] + r.vy * dir[1];
            let wanted = rate * r.speed_reference_mps;
            if progress >= (0.5 * wanted).min(0.85) || !uphill(e, r, dir) {
                s.slow_since = None;
                return;
            }
            if now - *s.slow_since.get_or_insert(now) + 1e-8 < 0.15 {
                return;
            }
            s.until = now + 0.55;
            s.slow_since = None;
        }
        a["power"] = 200.into();
    }
}

#[test]
fn all_tiers_preserve_full_and_partial_drive_input() {
    use crate::AiDifficulty::*;
    let mut e = Engine::new_with_terrain(42,420.,"rmuc2027",None,None,true).unwrap();
    for grade in [Group,Top16,Top8,Final,Infinity] {
        e.set_ai_difficulty(grade);
        let mut c = Commander::default();
        c.plan(&e, |_|true, |_|false);
        for id in ["red-1","red-3","red-4","red-7","blue-1","blue-3","blue-4","blue-7"] {
            let i=e.source_index[id];
            let r=&mut e.robots[i];
            r.x=5.;
            r.y=6.;
            r.grounded=true;
            r.powered=true;
            r.supercap_energy_j=200.;
            let o=c.orders.get_mut(id).unwrap();
            o.job="push";
            o.refill_at=None;
            for movement in [[0.,-1.],[0.6,0.8],[-0.45,0.]] {
                let mut a=serde_json::json!({"move":movement});
                c.boost_uphill(&e,&e.robots[i],&mut a);
                assert_eq!(a["move"],serde_json::json!(movement),"{grade:?} {id}");
            }
        }
    }
}

#[test]
fn low_charge_boosts_only_after_stalling_uphill() {
    use serde_json::json;
    let mut e = Engine::new_with_terrain(42, 420., "rmuc2027", None, None, true).unwrap();
    for (id, sign) in [("red-3", 1.), ("blue-3", -1.)] {
        let i = e.robots.iter().position(|r| r.id == id).unwrap();
        for (x, y, dx, dy, climb) in [
            (5., 4.75, 0., -1., true),
            (8.9, 7.45, 1., 0., true),
            (5., 6., 0., -1., false),
            (5., 4.4, 0., 1., false),
        ] {
            let mut c = Commander::default();
            let r = &mut e.robots[i];
            r.x = if sign > 0. { x } else { 28. - x };
            r.y = if sign > 0. { y } else { 15. - y };
            r.grounded = true;
            r.powered = true;
            r.supercap_energy_j = 120.;
            r.vx = 0.;
            r.vy = 0.;
            let motion = json!({"move":[dx*sign,dy*sign]});
            for tick in 0..=6 {
                e.tick = tick;
                let mut a = motion.clone();
                c.boost_uphill(&e, &e.robots[i], &mut a);
                assert_eq!(
                    a["power"] == 200,
                    climb && e.time() + 1e-8 >= 0.15,
                    "{id} {x} {y} {tick}"
                );
                assert_eq!(a["move"], motion["move"]);
            }
            let mut brake = motion.clone();
            brake["brake"] = true.into();
            c.boost_uphill(&e, &e.robots[i], &mut brake);
            assert!(brake.get("power").is_none());
            e.robots[i].vx = dx * sign * 2.;
            e.robots[i].vy = dy * sign * 2.;
            for tick in 7..15 {
                e.tick = tick;
                let mut a = motion.clone();
                c.boost_uphill(&e, &e.robots[i], &mut a);
                assert!(a.get("power").is_none());
            }
        }
    }
}
