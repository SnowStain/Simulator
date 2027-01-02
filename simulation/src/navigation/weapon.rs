//! Ballistics for ground robots, including the offset 2712 launcher.
use super::routes::*;
use serde_json::{json, Value as V};
use std::f64::consts::PI;
type XYZ = [f64; 3];
fn xyz(v: &V) -> XYZ {
    [n(&v[0]), n(&v[1]), n(&v[2])]
}
fn rotate(q: &V, [a, b, c]: XYZ) -> XYZ {
    let [x, y, z] = xyz(q);
    let w = n(&q[3]);
    let (u, v, t) = (
        2. * (y * c - z * b),
        2. * (z * a - x * c),
        2. * (x * b - y * a),
    );
    [
        a + w * u + y * t - z * v,
        b + w * v + z * u - x * t,
        c + w * t + x * v - y * u,
    ]
}
// Only a measured plate can enter the ballistic solver. Apply motion
// compensation to that same face, never to an inferred chassis centre.
fn measurement<'a>(o:&'a V,id:&str)->Option<(&'a V,XYZ)> {
    let lock=o["plates"].get(id)?;
    Some((lock,xyz(&lock["point"])))
}
fn lead<'a>(o:&'a V,e:&V,flight:f64)->Option<(&'a V,XYZ)> {
    let (lock,[x,y,z])=measurement(o,e["id"].as_str()?)?;
    let [x,y]=plus([x,y],flight,vel(e));
    Some((lock,[x,y,z]))
}
pub(super) fn solve(r: &V, point: XYZ, speed: f64) -> (f64, f64, bool) {
    let (yaw,pitch,ok,_)=timed_solution(r,point,speed);
    (yaw,pitch,ok)
}
pub(super) fn timed_solution(r: &V, [x, y, z]: XYZ, speed: f64) -> (f64, f64, bool, f64) {
    let q = &r["quaternion"];
    let dual = !r["dual_launcher"].is_null();
    let single = r["model_slot"] == 2711;
    let balance_head = r["model_slot"] == 305 || r["model_slot"] == 2771;
    let (origin, base, reach) = if single {
        let [dx, dy, dz] = rotate(q, rmuc_sim::H01_PIVOT);
        (plus(xy(r), 1., [dx, dy]), n(&r["z"]) + dz, 0.)
    } else if dual {
        let [dx, dy, dz] = rotate(q, [0.117, 0., 0.373 + 0.250]);
        let pivot = plus(xy(r), 1., [dx, dy]);
        let [nx, ny, nz] = rotate(q, [0., 0., 1.]);
        let axis = sub([x, y], pivot);
        let az = if nz.abs() > 1e-8 {
            -dot(axis, [nx, ny]) / nz
        } else {
            0.
        };
        let k = 0.087 / len(axis).hypot(az).max(1e-8);
        (plus(pivot, k, axis), n(&r["z"]) + dz + az * k, 0.304)
    } else if balance_head {
        // Match physics::muzzle on the leaning chassis. The pivot translates
        // sideways too, even when the gimbal holds a fixed world direction.
        let [dx,dy,dz]=rotate(q,[0.,0.,n(&r["muzzle_height_m"])]);
        (plus(xy(r),1.,[dx,dy]),n(&r["z"])+dz,n(&r["muzzle_reach_m"]))
    } else {
        (
            xy(r),
            n(&r["z"]) + rotate(q, [0., 0., r["muzzle_height_m"].as_f64().unwrap_or(0.55)])[2],
            r["muzzle_reach_m"].as_f64().unwrap_or(0.3),
        )
    };
    let delta = sub([x, y], origin);
    let d = len(delta);
    let [u, v] = plus(delta, -d / speed, vel(r));
    let mut aim = v.atan2(u);
    let d = d.max(0.01);
    let inherited = dot(vel(r), delta.map(|x| x / d));
    let (radius, mass) = if r["role"] == "heavy" {
        (0.02125, 0.0445)
    } else {
        (0.0084, 0.0032)
    };
    let drag = 0.5 * 1.225 * 0.47 * PI * radius * radius / mass;
    let dt = 1. / rmuc_sim::PHYSICS_HZ as f64;
    let mut flight=0.;
    let [vx,vy]=vel(r);
    let lateral=(vy*delta[0]-vx*delta[1])/d;
    let mut reaches = |angle: f64| {
        let (s, c) = angle.sin_cos();
        let (forward, rise) = if single {
            rmuc_sim::h01_muzzle_offset(angle)
        } else {
            (reach * c + if dual { 0.090 * (-s).max(0.) } else { 0. }, reach * s)
        };
        // Cancel lateral carry over free flight only. The barrel itself
        // has no inherited velocity. Drag scales both horizontal axes alike.
        let correction=if balance_head {
            (-lateral*(1.-forward/d)/(speed*c)).clamp(-1.,1.).asin()
        }else{0.};
        if balance_head { aim=delta[1].atan2(delta[0])+correction; }
        let (mut x, mut h, mut vx, mut vz) = (
            forward*correction.cos(),
            base + rise,
            speed * c * correction.cos() + inherited,
            speed * s + n(&r["vz"]),
        );
        for tick in 0..rmuc_sim::PHYSICS_HZ * 9 / 2 {
            let v = vx.hypot(vz);
            let ax = -drag * v * vx;
            let az = -9.81 - drag * v * vz;
            let xn = x + vx * dt + 0.5 * ax * dt * dt;
            let hn = h + vz * dt + 0.5 * az * dt * dt;
            if xn >= d {
                flight=(tick as f64+(d-x).max(0.)/(xn-x).max(1e-8))*dt;
                return h + (hn - h) * (d - x) / (xn - x).max(1e-8) >= z;
            }
            x = xn;
            h = hn;
            vx += ax * dt;
            vz += az * dt;
            if vx <= 0. || h < base - 8. {
                break;
            }
        }
        false
    };
    let (mut low, mut high) = (if dual { -25_f64.to_radians() } else { -PI / 12. }, PI / 4.);
    if !reaches(high) {
        return (aim, high, false, 0.);
    }
    for _ in 0..13 {
        let mid = (low + high) / 2.;
        if reaches(mid) {
            high = mid;
        } else {
            low = mid;
        }
    }
    (aim, (low + high) / 2., true, flight)
}
pub(super) fn track(
    o: &V,
    r: &V,
    enemies: &[&V],
    focus: Option<&str>,
    goal: P,
    out: &mut V,
    speed: f64,
    other: &str,
    cap: f64,
    reserve: u32,
    crossfire_interval: Option<f64>,
    suppress: bool,
) -> bool {
    let team = r["team"].as_str().unwrap();
    let base = &o["bases"][other];
    let d = |e: &V| dist(xy(r), xy(e));
    let mut target = enemies.iter().copied()
        .find(|e| focus.is_some() && e["id"].as_str()==focus && d(e)<=9.5)
        .and_then(|e|lead(o,e,d(e)/speed));
    let structure = target.is_none();
    let on_base = r["role"]=="infantry" && structure && focus.is_some_and(|id|
        id.strip_suffix("_base")==Some(other) && list(&r["last_raw_zones"]).iter().any(|z|z==id));
    // Save the final sentry burst for a robot entering the card.
    // A tall outpost in the same lane can keep the low gun completely
    // outside the detector. Keep searching instead of acquiring a building.
    if !suppress && target.is_none() && (on_base && n(&r["ammo"])>0. || n(&r["ammo"]) > 18.
        && (r["role"]!="sentry" || n(&r["ammo"])>35. || n(&o["remaining"])<20.)
        && (r["role"] != "infantry" || n(&r["ammo"]) >= 30. || n(&o["remaining"]) < 30.)) {
        let p = &o["positions"][format!("{other}_outpost")];
        if focus==Some(format!("{other}_base").as_str()) && (p["controller"] != other || p["control"] != "full") && d(base) <= 9. {
            target = measurement(o,&format!("{other}_base"));
        }
        if target.is_none() {
            for side in [other, team] {
                let e = &o["outposts"][side];
                if focus==Some(format!("{side}_outpost").as_str()) && e["owner"] != team && n(&e["hp"]) > 0. && d(e) <= 7. {
                    target = measurement(o,&format!("{side}_outpost"));
                    if target.is_some() {break;}
                }
            }
        }
    }
    let Some((lock,p)) = target else {
        let [x, y] = sub(
            if dist(xy(r), goal) > 1. {
                goal
            } else {
                xy(base)
            },
            xy(r),
        );
        out["aim"] = json!(y.atan2(x));
        return false;
    };
    let (aim, pitch, reachable) = solve(r, p, speed);
    out["plate_lock"]=json!({"id":lock["id"],"face":lock["face"]});
    let progress = n(&r["transform_progress"]);
    let locked = [
        "weak",
        "overheated",
        "heat_permanent_lock",
        "overspeed_locked",
        "overspeed_permanent_lock",
        "launcher_fault",
        "red_card",
    ]
    .iter()
    .any(|&k| yes(&r[k]));
    let paced = if r["role"] == "infantry" {
        let remaining = n(&o["remaining"]);
        let seats = list(&o["robots"]).iter().filter(|m| m["role"] == "infantry" && !yes(&m["red_card"])).count().max(1);
        let rounds = n(&r["ammo"]) + reserve as f64 + (cap - n(&o["teams"][team]["purchased_17"])) / seats as f64;
        let interval = if remaining < 30. { 0. } else {
            (remaining / rounds.max(1.)).min(3.) * if structure { 1.25 } else { 0.65 }
        };
        let interval = if remaining >= 30. && n(&r["ammo"]) + reserve as f64 <= 15. { interval.max(1.2) } else { interval };
        let interval = if structure {interval} else {interval.min(crossfire_interval.unwrap_or(interval))};
        let priority = on_base || suppress && !structure && focus.is_some() && lock["id"].as_str()==focus;
        (priority || n(&o["time"]) - n(&r["last_shot_time"]) >= interval)
            && wrap(aim - n(&r["aim"])).abs() < 0.04
            && (pitch - n(&r["pitch"])).abs() < 0.035
    } else { true };
    let fire = paced && !(progress > 0. && progress < 1.)
        && !locked
        && (n(&r["ammo"]) > 0. || reserve>0)
        && n(&r["heat"]) + 20. <= n(&r["max_heat"])
        && reachable
        && wrap(aim - n(&r["aim"])).abs() < 0.085
        && (pitch - n(&r["pitch"])).abs() < 0.075
        && !yes(&out["transform"])
        && out.get("jump").is_none()
        && n(&r["upright"]) > 0.92;
    out["aim"] = json!(aim);
    out["pitch"] = json!(pitch);
    out["fire"] = json!(fire);
    true
}

pub(super) fn heavy(o: &V, r: &V, speed: f64, other: &str, vulnerable: bool, focus: Option<&str>, suppress: bool, out: &mut V) {
    let d = |e: &V| dist(xy(r), xy(e));
    let targets=list(&o["enemies"]).iter().filter(|e|focus.is_some() && e["id"].as_str()==focus
        && yes(&e["alive"]) && yes(&e["targetable"]) && !yes(&e["invulnerable"]) && d(e)<=12.);
    let try_solve=|(lock,point)| {
        let (aim,pitch,ok)=solve(r,point,speed);
        ok.then_some((lock,aim,pitch))
    };
    let mut solution=targets.into_iter()
        .filter_map(|e|lead(o,e,d(e)/speed)).find_map(try_solve);
    if !suppress && solution.is_none() {
        solution=[other,r["team"].as_str().unwrap()].into_iter()
            .filter(|side|focus==Some(format!("{side}_outpost").as_str()))
            .filter_map(|side|measurement(o,&format!("{side}_outpost"))).find_map(try_solve);
    }
    if !suppress && solution.is_none() && vulnerable && focus==Some(format!("{other}_base").as_str()) {
        solution=measurement(o,&format!("{other}_base")).and_then(try_solve);
    }
    if let Some((lock,aim,pitch)) = solution {
        out["plate_lock"]=json!({"id":lock["id"],"face":lock["face"]});
        let locked = [
            "weak",
            "overheated",
            "heat_permanent_lock",
            "overspeed_locked",
            "overspeed_permanent_lock",
            "launcher_fault",
            "red_card",
        ]
        .iter()
        .any(|&k| yes(&r[k]));
        out["aim"] = json!(aim);
        out["pitch"] = json!(pitch);
        let tracking = !locked
            && r["launcher"] == "installed"
            && n(&r["ammo"]) > 0.;
        if tracking && !r["dual_launcher"].is_null() {
            // Hold the deployed pose while cooling or acquiring a new target.
            out["track_launcher"] = json!(true);
        }
        out["fire"] = json!(
            tracking
                && n(&r["heat"]) + 100. <= n(&r["max_heat"]) + 1e-8
                && wrap(aim - n(&r["aim"])).abs() < 0.08
                && (pitch - n(&r["pitch"])).abs() < 0.075
        );
    }
}
