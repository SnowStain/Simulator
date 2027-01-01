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
pub(super) fn target_point(r: &V, e: &V, origin: P, drone: bool, post: bool) -> XYZ {
    let [x, y] = origin;
    let z = n(&e["z"]);
    if drone {
        return [x, y, z];
    }
    let mut best = None;
    let mut score = |p: XYZ, normal: XYZ| {
        let d = [
            n(&r["x"]) - p[0],
            n(&r["y"]) - p[1],
            n(&r["z"]) + r["muzzle_height_m"].as_f64().unwrap_or(0.45) - p[2],
        ];
        let s = normal.iter().zip(d).map(|(u, v)| u * v).sum::<f64>()
            / d.iter().map(|u| u * u).sum::<f64>().sqrt().max(0.001);
        if best.is_none_or(|(old, _)| s > old) {
            best = Some((s, p));
        }
    };
    let plates: Vec<_> = list(&e["armor_plates"])
        .iter()
        .filter(|p| r["role"] == "heavy" || !yes(&p["heavy_only"]))
        .collect();
    let weak = yes(&e["armor_open"]) && !post && plates.iter().any(|p| yes(&p["weakspot"]));
    if !plates.is_empty() {
        for p in plates {
            if !weak || yes(&p["weakspot"]) {
                score(xyz(&p["center"]), xyz(&p["normal"]));
            }
        }
    } else if e["chassis_size_m"].is_array() && e["quaternion"].is_array() {
        let q = &e["quaternion"];
        for i in 0..4usize {
            let (ny, nx) = (i as f64 * PI / 2.).sin_cos();
            let mut d = n(&e["chassis_size_m"][i % 2]) / 2. - 0.032;
            let mut h = e["armor_center_z_m"].as_f64().unwrap_or(0.265);
            if i % 2 == 1 {
                h = e["armor_side_center_z_m"].as_f64().unwrap_or(h);
                if e["armor_side_hit_center_m"].is_array() {
                    [d, h] = point(&e["armor_side_hit_center_m"]);
                }
            }
            let center = &e["armor_hit_centers_m"][i];
            let [a, b, c] = rotate(
                q,
                if center.is_array() {
                    xyz(center)
                } else {
                    [nx * d, ny * d, h]
                },
            );
            let (s, k) = (PI / 12.).sin_cos();
            let n = &e["armor_hit_normals"][i];
            score([x + a, y + b, z + c], rotate(q, if n.is_array() { xyz(n) } else { [nx * k, ny * k, s] }));
        }
    }
    let h = if post {
        1.05
    } else if e.get("armor_open").is_some() {
        if yes(&e["armor_open"]) {
            0.225
        } else {
            1.043
        }
    } else {
        e["armor_center_z_m"].as_f64().unwrap_or(0.5)
    };
    best.map_or([x, y, z + h], |(_, p)| p)
}
pub(super) fn solve(r: &V, point: XYZ, speed: f64) -> (f64, f64, bool) {
    let (yaw,pitch,ok,_)=timed_solution(r,point,speed);
    (yaw,pitch,ok)
}
pub(super) fn timed_solution(r: &V, [x, y, z]: XYZ, speed: f64) -> (f64, f64, bool, f64) {
    let q = &r["quaternion"];
    let dual = !r["dual_launcher"].is_null();
    let single = r["model_slot"] == 2711;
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
    let aim = v.atan2(u);
    let d = d.max(0.01);
    let inherited = dot(vel(r), delta.map(|x| x / d));
    let (radius, mass) = if r["role"] == "heavy" {
        (0.02125, 0.0445)
    } else {
        (0.0084, 0.0032)
    };
    let drag = 0.5 * 1.225 * 0.47 * PI * radius * radius / mass;
    let dt = 1. / 120.;
    let mut flight=0.;
    let mut reaches = |angle: f64| {
        let (s, c) = angle.sin_cos();
        let (forward, rise) = if single {
            rmuc_sim::h01_muzzle_offset(angle)
        } else {
            (reach * c + if dual { 0.090 * (-s).max(0.) } else { 0. }, reach * s)
        };
        let (mut x, mut h, mut vx, mut vz) = (
            forward,
            base + rise,
            speed * c + inherited,
            speed * s + n(&r["vz"]),
        );
        for tick in 0..540 {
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
) -> bool {
    let team = r["team"].as_str().unwrap();
    let base = &o["bases"][other];
    let d = |e: &V| dist(xy(r), xy(e));
    let score = |e: &V| if d(e) <= 3.2 { d(e) } else {
        (d(e) + 2. * n(&e["hp"]) / n(&e["max_hp"])
            - if focus.is_some() && e["id"].as_str()==focus { 3. } else { 0. }).max(3.21)
    };
    let mut target = enemies
        .iter()
        .copied()
        .filter(|e| d(e) <= 9.5)
        .min_by(|x, y| score(x).total_cmp(&score(y)))
        .map(|e| target_point(r, e, plus(xy(e), d(e) / speed, vel(e)), false, false));
    if target.is_none() {
        target = list(&o["enemy_drones"])
            .iter()
            .find(|e| e["state"] == "flying" && len(vel(e)) < 2.5 && d(e) < 5.)
            .map(|e| target_point(r, e, xy(e), true, false));
    }
    let structure = target.is_none();
    // Save the final sentry burst for a robot entering the card.
    if target.is_none() && n(&r["ammo"]) > 18.
        && (r["role"]!="sentry" || n(&r["ammo"])>35. || n(&o["remaining"])<20.)
        && (r["role"] != "infantry" || n(&r["ammo"]) >= 30. || n(&o["remaining"]) < 30.) {
        let p = &o["positions"][format!("{other}_outpost")];
        if (p["controller"] != other || p["control"] != "full") && d(base) <= 9. {
            target = Some(target_point(r, base, xy(base), false, false));
        } else {
            for side in [other, team] {
                let e = &o["outposts"][side];
                if e["owner"] != team && n(&e["hp"]) > 0. && d(e) <= 7. {
                    target = Some(target_point(r, e, xy(e), false, true));
                    break;
                }
            }
        }
    }
    let Some(p) = target else {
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
        let rounds = n(&r["ammo"]) + (cap - n(&o["teams"][team]["purchased_17"])) / seats as f64;
        let interval = if remaining < 30. { 0. } else {
            (remaining / rounds.max(1.)).min(3.) * if structure { 1.25 } else { 0.65 }
        };
        let interval = if remaining >= 30. && n(&r["ammo"]) <= 15. { interval.max(1.2) } else { interval };
        n(&o["time"]) - n(&r["last_shot_time"]) >= interval
            && wrap(aim - n(&r["aim"])).abs() < 0.04
            && (pitch - n(&r["pitch"])).abs() < 0.035
    } else { true };
    let fire = paced && !(progress > 0. && progress < 1.)
        && !locked
        && n(&r["ammo"]) > 0.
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

pub(super) fn heavy(o: &V, r: &V, speed: f64, other: &str, vulnerable: bool, focus: Option<&str>, out: &mut V) {
    let d = |e: &V| dist(xy(r), xy(e));
    let mut targets: Vec<_> = list(&o["enemies"])
        .iter()
        .filter(|e| {
            yes(&e["alive"]) && yes(&e["targetable"]) && !yes(&e["invulnerable"]) && d(e) <= 12.
        })
        .collect();
    let score=|e:&V| if d(e)>3.2 && focus.is_some() && e["id"].as_str()==focus {
        (d(e)-3.).max(3.21)
    } else {d(e)};
    targets.sort_by(|a, b| {
        score(a).total_cmp(&score(b))
            .then(n(&a["hp"]).total_cmp(&n(&b["hp"])))
    });
    let mut solution = None;
    for e in targets {
        if solve(r, target_point(r, e, xy(e), false, false), speed).2 {
            solution = Some(solve(
                r,
                target_point(r, e, plus(xy(e), d(e) / speed, vel(e)), false, false),
                speed,
            ));
            break;
        }
    }
    if solution.is_none() {
        for side in [other, r["team"].as_str().unwrap()] {
            let e = &o["outposts"][side];
            if n(&e["hp"]) > 0. && e["owner"] != r["team"] {
                let s = solve(r, target_point(r, e, xy(e), false, true), speed);
                if s.2 {
                    solution = Some(s);
                }
                break;
            }
        }
    }
    if solution.is_none() && vulnerable {
        let e = &o["bases"][other];
        let s = solve(r, target_point(r, e, xy(e), false, false), speed);
        if s.2 {
            solution = Some(s);
        }
    }
    if let Some((aim, pitch, _)) = solution {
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
