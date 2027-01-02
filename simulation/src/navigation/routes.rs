//! Measured-field routing for the built-in controllers. Every edge is tested
//! against the actual chassis footprint. Only explicit links cross a step or roof.
use super::{Barrier, Input, Point, Samples};
use serde_json::{json, Value as V};
use std::f64::consts::{PI, TAU};

pub(super) type P = Point;
pub(super) fn n(v: &V) -> f64 {
    v.as_f64().unwrap_or(0.)
}
pub(super) fn yes(v: &V) -> bool {
    v == true
}
pub(super) fn list(v: &V) -> &[V] {
    v.as_array().map(Vec::as_slice).unwrap_or_default()
}
pub(super) fn xy(v: &V) -> P {
    [n(&v["x"]), n(&v["y"])]
}
pub(super) fn point(v: &V) -> P {
    [n(&v[0]), n(&v[1])]
}
pub(super) fn sub(a: P, b: P) -> P {
    [a[0] - b[0], a[1] - b[1]]
}
pub(super) fn plus(a: P, k: f64, b: P) -> P {
    [a[0] + k * b[0], a[1] + k * b[1]]
}
pub(super) fn dot(a: P, b: P) -> f64 {
    a[0] * b[0] + a[1] * b[1]
}
// Correct the rounding of both squares and their sum before normalizing
// the steering vector. A one-bit error propagates to the replay digest.
pub(super) fn len([x, y]: P) -> f64 {
    let (x, y) = if x.abs() >= y.abs() { (x, y) } else { (y, x) };
    let a = x * x;
    let b = y * y;
    let sum = a + b;
    let h = sum.sqrt();
    if h == 0. {
        return 0.;
    }
    let tail = (a - sum + b) + x.mul_add(x, -a) + y.mul_add(y, -b);
    h + (h.mul_add(-h, sum) + tail) / (2. * h)
}
pub(super) fn dist(a: P, b: P) -> f64 {
    len(sub(a, b))
}
pub(super) fn vel(r: &V) -> P {
    [n(&r["vx"]), n(&r["vy"])]
}
pub(super) fn wrap(a: f64) -> f64 {
    (a + PI).rem_euclid(TAU) - PI
}
pub(super) fn local(a: &V, team: &str, p: P) -> P {
    if team == "blue" {
        sub([n(&a["width"]), n(&a["height"])], p)
    } else {
        p
    }
}
pub(super) fn zone(a: &V, id: &str) -> P {
    xy(list(&a["zones"])
        .iter()
        .find(|z| z["id"] == id)
        .expect("zone in measured court"))
}
// The centre of the outpost is a solid column. Approach the wide edge
// facing the central card, with room for the heavy's collision radius.
pub(super) fn post_shop(a: &V, owner: &str) -> P {
    let mut p=point(&a["outposts"][owner]);
    p[1]+=if owner=="red" {-0.8} else {0.8};
    p
}
fn unit(a: P, b: P) -> P {
    let [x, y] = sub(b, a);
    let d = len([x, y]);
    [x / d, y / d]
}
fn cross(a: P, b: P) -> f64 {
    a[0] * b[1] - a[1] * b[0]
}
fn intersects(a: P, b: P, bounds: [P; 2]) -> bool {
    let (mut lo, mut hi) = (0.0_f64, 1.0_f64);
    for i in 0..2 {
        let [l, h] = bounds[i];
        let d = b[i] - a[i];
        if d == 0. {
            if a[i] < l || a[i] > h {
                return false;
            }
        } else {
            let (x, y) = ((l - a[i]) / d, (h - a[i]) / d);
            lo = lo.max(x.min(y));
            hi = hi.min(x.max(y));
        }
    }
    lo <= hi
}
const TURNS: [P; 16] = [
    [3.95, 6.05],
    [3.95, 8.95],
    [4.9, 5.75],
    [4.9, 9.25],
    [7.95, 5.8],
    [7.95, 9.25],
    [8.4, 10.5],
    [8.35, 11.8],
    [12.05, 13.55],
    [12.15, 11.85],
    [12.1, 10.45],
    [12.35, 4.8],
    [10.85, 6.0],
    [10.85, 9.5],
    [13.7, 4.85],
    [14.9, 4.85],
];
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub(super) enum Leg {
    Drop,
    DoglegDown,
    StepsDown,
    Road,
    Steps,
    Highland,
    FarRoof,
    Tunnel,
    Drive,
}
use Leg::*;
type Path = Vec<(P, Leg)>;

// Run-up distances are measured from the first vertical face.
const HIGH_RUN: f64 = 1.40;
const ROOF_RUN: f64 = 2.05;

// Pick a speed request that reaches the launch line on a two-tick AI
// decision. Fit to loaded-wheel runs: dv/dt ~ 3.2 * (request - 0.05 - v).
// Integrate that response to solve distance + clearance + push * final_v
// for each horizon. Recompute from measured velocity, never set it directly.
fn run_up_speed(lead: f64, speed: f64, nominal: f64, high: bool, artinx: bool) -> f64 {
    // Z crosses the kerb one tyre diameter past the apex (44 physics steps).
    // Small-jump offsets account for the different front overhangs.
    let (clearance, push, speeds) = if high {
        (0.122, 44. / 120., 1.42..=1.72)
    } else {
        (if artinx { 0.25 } else { 0.21 }, 0.20, 1.20..=1.60)
    };
    let mut correction: f64 = 0.;
    let mut best = f64::INFINITY;
    for i in 1..=5 {
        let time = i as f64 * (2. * rmuc_sim::DT);
        let response = 1. - (-3.2 * time).exp();
        let rate = time + (push - 1. / 3.2) * response;
        let change = (lead - clearance - speed * (push + time)) / rate;
        let delta = change + speed + 0.05 - nominal;
        if speeds.contains(&(speed + response * change)) && delta.abs() < best {
            best = delta.abs();
            correction = delta;
        }
    }
    nominal + correction.clamp(-0.25, 0.25)
}

// The straight sloping side of the central deck is split into equal
// colliders. Approach their midpoint along the inward wall normal.
fn highland_jump(a: &V, side: &str) -> Option<(P, P)> {
    let id = format!("central_{side}_kerb_upper");
    let walls: Vec<_> = list(&a["obstacles"]).iter().filter(|w| w["id"] == id).collect();
    let first = walls.first()?;
    let (s, c) = first["rotation"].as_f64()?.sin_cos();
    let axis = [-s, c];
    let mid = walls.iter().fold([0.; 2], |sum, w| {
        plus(sum, 1. / walls.len() as f64, plus(xy(w), 0.5, [n(&w["w"]), n(&w["h"])]))
    });
    let face = plus(mid, -0.5 * n(&first["h"]), axis);
    Some((plus(face, -HIGH_RUN, axis), plus(face, 1.1, axis)))
}

use rmuc_sim::uc_command::TunnelFit;
pub(super) fn tunnel_fit(r:&V, model:&V, rules:&V)->Option<TunnelFit>{
    rmuc_sim::uc_command::tunnel_fit(yes(&r["transform_allowed"]), model, rules)
}

pub(super) fn rm26(r: &V) -> bool {
    matches!(r["model_slot"].as_u64(), Some(2736 | 2737 | 2738 | 2775 | 2776))
}

// A commander marker replaces the AI's movement but normally retains the
// other commands. Override those too while the cradle is aligned for transit.
pub(super) fn transit_controls(r: &V, t: f64, out: &mut V) -> bool {
    if !rm26(r) || !yes(&out["transform"]) && n(&r["transform_progress"]) <= 1e-8 {
        return false;
    }
    out["transform"] = json!(yes(&out["transform"]));
    out["aim"] = out.get("heading").unwrap_or(&r["heading"]).clone();
    out["pitch"] = json!(0.);
    out["fire"] = json!(false);
    if r["role"] == "sentry" && t >= n(&r["posture_ready_at"]) {
        out["posture"] = json!("move");
        out["posture_enhanced"] = json!(false);
    }
    true
}

pub(super) struct Field {
    input: Input,
    walls: Vec<Barrier>,
    samples: Samples,
    bumps: Vec<[P; 2]>,
    links: Vec<(P, P, Leg)>,
    stair_lanes: Vec<(f64, [f64; 2])>,
    edges: Vec<Vec<(usize, f64, Leg)>>,
    approach: bool,
    approach_costs: Option<(P, bool, Vec<f64>)>,
    rack_exit: Option<P>,
    width: f64,
    radius: f64,
    pub tunnel: Option<TunnelFit>,
}

impl Field {
    pub fn new(a: &V, r: &V, tunnel: Option<TunnelFit>) -> Self {
        Self::build(a, r, false, tunnel)
    }
    pub fn approach(a: &V, r: &V) -> Self {
        Self::build(a, r, true, None)
    }
    fn build(a: &V, r: &V, approach: bool, tunnel: Option<TunnelFit>) -> Self {
        let radius = n(&r["radius"]);
        let margin = if approach { 0.36 } else { radius + 0.025 };
        let mut boxes = vec![];
        for w in list(&a["obstacles"])
            .iter()
            .filter(|w| {
                let id = w["id"].as_str().unwrap_or("");
                !id.contains("roof") || id.contains("_tunnel_roof")
            })
            .chain(list(&a["forbidden"]).iter().filter(|w| {
                matches!(
                    w["kind"].as_str(),
                    Some("base" | "pad" | "highway" | "dart_station")
                ) || !w["owner"].is_null() && w["owner"] != r["team"]
            }))
        {
            let (s, c) = n(&w["rotation"]).sin_cos();
            let (hw, hh) = (n(&w["w"]) / 2., n(&w["h"]) / 2.);
            boxes.push([
                n(&w["x"]) + hw,
                n(&w["y"]) + hh,
                hw + margin,
                hh + margin,
                c,
                s,
            ]);
        }
        for p in a["outposts"].as_object().unwrap().values() {
            let [x, y] = point(p);
            boxes.push([x, y, 0.34 + margin, 0.34 + margin, 1., 0.]);
        }
        let terrain = list(&a["terrain"]);
        let bumps = terrain
            .iter()
            .filter(|t| t["kind"] == "bumps")
            .map(|t| {
                let [x, y] = xy(t);
                [[x, x + n(&t["w"])], [y, y + n(&t["h"])]]
            })
            .collect();
        let mut nodes: Vec<P> = list(&a["navigation"]["nodes"]).iter().map(point).collect();
        let mut links = vec![];
        let mut stair_lanes = vec![];
        let mut turns = vec![];
        let mut rack_exit = None;
        if approach {
            // Public waypoints plus short detours around the wall ends at the rack.
            for &[cx, cy, w, h, c, s] in &boxes {
                if w > 2. {
                    continue;
                }
                for x in [-w - 0.04, w + 0.04] {
                    for y in [-h - 0.04, h + 0.04] {
                        let p = [cx + x * c - y * s, cy + x * s + y * c];
                        if p[0] > 0.37 && p[0] < 27.63 && p[1] > 0.37 && p[1] < 14.63 {
                            nodes.push(p);
                        }
                    }
                }
            }
        } else {
            // Reserve a turn one chassis diameter out from our pickup zone.
            // Keep it off the main graph so inbound routes stay unchanged.
            if r["role"] == "heavy" {
                if let Some(rack) = list(&a["field_geometry"]["fixtures"])
                    .iter()
                    .find(|f| f["kind"] == "resource" && f["team"] == r["team"])
                {
                    let team = r["team"].as_str().unwrap();
                    let center = zone(a, &format!("{team}_resource"));
                    rack_exit = Some(plus(center, -2. * radius, point(&rack["pick_dir"])));
                }
            }
            for side in ["red", "blue"] {
                let p = |x, y| local(a, side, [x, y]);
                nodes.extend(TURNS.map(|[x, y]| p(x, y)));
                let mut link = |x, y, k| {
                    links.push((x, y, k));
                    if k != Highland {
                        let back = match k {
                            Tunnel | FarRoof => k,
                            Steps if super::pilot::balance_pilot(&r["model_slot"]) => StepsDown,
                            Steps if r["model_slot"] == 2771 => DoglegDown,
                            _ => Drop,
                        };
                        links.push((y, x, back));
                    }
                };
                let jumper = super::pilot::balance_pilot(&r["model_slot"]);
                if jumper
                    || r["model_slot"] == 2771
                    || r["model_slot"] == 2711
                    || n(&r["step_climb_m"]) >= 0.2
                {
                    let y = if jumper { 7.72 } else { 7.08 };
                    link(p(8.13, y), p(10.76, y), Steps);
                    // The bottom tread flares out towards the deck. Use the
                    // narrow end of its measured polygon for parallel runs.
                    let id = format!("central_{side}_band");
                    if let Some(band) = terrain.iter().find(|v| v["id"] == id) {
                        let face = p(9.18, y)[0];
                        let mut limits = [f64::INFINITY, f64::NEG_INFINITY];
                        for [x, y] in list(&band["polygon"]).iter().map(point) {
                            if (x - face).abs() < 0.001 {
                                limits = [limits[0].min(y), limits[1].max(y)];
                            }
                        }
                        // Include the 305's outboard wheels and the residual
                        // heading error allowed by traverse before launch.
                        let margin = stair_span(r);
                        if limits[1] - limits[0] > 2. * margin {
                            stair_lanes.push((p(8.13, y)[0], [limits[0] + margin, limits[1] - margin]));
                        }
                    }
                    link(p(8.25, 11.82), p(8.25, 13.65), Road);
                }
                if jumper {
                    if let Some((start, end)) = highland_jump(a, side) {
                        link(start, end, Highland);
                    }
                }
                if tunnel.is_some() || jumper {
                    for (name, before, after) in [
                        ("road_tunnel", 0.93, 0.44),
                        ("near_tunnel", 1.75, 0.66),
                        ("far_tunnel", 1.65, 1.55),
                    ] {
                        let over = jumper && name == "far_tunnel";
                        if !over && tunnel.is_none() {
                            continue;
                        }
                        let start = zone(a, &format!("{side}_{name}_0"));
                        let end = zone(a, &format!("{side}_{name}_2"));
                        let axis = unit(start, end);
                        if over {
                            let id = format!("{side}_far_tunnel_roof");
                            let Some(roof) = list(&a["obstacles"]).iter().find(|w| w["id"] == id) else { continue };
                            let mid = [n(&roof["x"]) + n(&roof["w"]) / 2., start[1]];
                            let run = ROOF_RUN + n(&roof["w"]) / 2.;
                            link(plus(mid, -run, axis), plus(mid, run, axis), FarRoof);
                        } else {
                            link(plus(start, -before, axis), plus(end, after, axis), Tunnel);
                        }
                        if name == "far_tunnel" {
                            let ramp = if side == "red" {
                                "blue_trapezoid_23"
                            } else {
                                "red_trapezoid_23"
                            };
                            let tip = terrain.iter().find(|t| t["id"] == ramp).unwrap();
                            let x = local(a, side, point(&tip["ramp_end"]))[0];
                            turns.push(p(x + 2. * radius, local(a, side, end)[1]));
                        }
                    }
                }
            }
        }
        nodes.extend(links.iter().flat_map(|l| [l.0, l.1]));
        let mut unique = vec![];
        for p in nodes {
            if !unique.contains(&p) {
                unique.push(p);
            }
        }
        let input = Input {
            nodes: unique,
            boxes,
            margin,
            terrain: serde_json::from_value(a["terrain"].clone()).unwrap(),
            height: n(&a["height"]),
            slope: n(&a["floor_slope_deg"]).to_radians().tan(),
        };
        let walls = input.boxes.iter().copied().map(Barrier::new).collect();
        let mut f = Self {
            edges: vec![vec![]; input.nodes.len()],
            input,
            walls,
            samples: Samples::default(),
            bumps,
            links,
            stair_lanes,
            approach,
            approach_costs: None,
            rack_exit,
            width: n(&a["width"]),
            radius,
            tunnel,
        };
        // Static arcs cannot leave an inflated obstacle. Reject those
        // endpoints once, before the pairwise swept-footprint checks.
        let free: Vec<_> = f.input.nodes.iter().map(|&p| !f.inside(p)).collect();
        for i in 0..f.input.nodes.len() {
            if !free[i] {
                continue;
            }
            let p = f.input.nodes[i];
            for j in 0..i {
                let q = f.input.nodes[j];
                let delta = sub(p, q);
                if free[j] && dot(delta, delta) < 49. && f.clear(p, q, 0, true) {
                    f.connect(i, j);
                }
            }
        }
        for turn in turns {
            if f.inside(turn) {
                continue;
            }
            let i = f.input.nodes.len();
            f.input.nodes.push(turn);
            f.edges.push(vec![]);
            for j in 0..i {
                let p = f.input.nodes[j];
                if !f.inside(p)
                    && dist(turn, p) < 7.
                    && f.clear(turn, p, 0, true)
                    && f.clear(p, turn, 0, true)
                {
                    f.connect(i, j);
                }
            }
        }
        for &(x, y, k) in &f.links {
            let index = |p| f.input.nodes.iter().position(|&q| q == p).unwrap();
            f.edges[index(x)].push((
                index(y),
                dist(x, y) + if k == Tunnel { 1.5 } else { 0.8 },
                k,
            ));
        }
        f
    }
    fn connect(&mut self, i: usize, j: usize) {
        let cost = if self.approach {
            dist(self.input.nodes[i], self.input.nodes[j])
        } else {
            self.cost(self.input.nodes[i], self.input.nodes[j])
        };
        self.edges[i].push((j, cost, Drive));
        self.edges[j].push((i, cost, Drive));
    }
    fn cost(&self, a: P, b: P) -> f64 {
        dist(a, b)
            + if self.bumps.iter().any(|&bounds| intersects(a, b, bounds)) {
                45.
            } else {
                0.
            }
    }
    fn gap([x, y]: P, [cx, cy, w, h, c, s]: [f64; 6]) -> f64 {
        (((x - cx) * c + (y - cy) * s).abs() - w).max((-(x - cx) * s + (y - cy) * c).abs() - h)
    }
    fn inside(&self, p: P) -> bool {
        self.walls.iter().any(|w| Self::gap(p, w.wall) < 0.)
    }
    fn valid(&self, p: P) -> bool {
        let r = self.radius;
        r <= p[0]
            && p[0] <= self.width - r
            && r <= p[1]
            && p[1] <= self.input.height - r
            && !self.inside(p)
    }
    // Escape modes: 0 normal, 1 maintain clearance, 2 ignore containing walls.
    fn clear(&mut self, a: P, b: P, escape: u8, strict: bool) -> bool {
        for w in &self.walls {
            if !w.blocks(a, b) || (escape >= 3 && Self::gap(b, w.wall) < 0.) {
                continue;
            }
            let gap = Self::gap(a, w.wall);
            if escape == 0 || gap >= 0. {
                return false;
            }
            if matches!(escape, 1 | 3) && gap + self.input.margin > 0.01 {
                let mut wall = w.wall;
                wall[2] += gap - 0.01;
                wall[3] += gap - 0.01;
                if Barrier::new(wall).blocks(a, b) {
                    return false;
                }
            }
        }
        let [x, y] = sub(b, a);
        let d = len([x, y]);
        if strict {
            return self.samples.clear(&self.input, a, x, y, d);
        }
        let count = ((d / 0.2).ceil() as usize).max(1);
        let mut prev = self.samples.height(&self.input, a[0], a[1]);
        for i in 1..=count {
            let z = self.samples.height(
                &self.input,
                a[0] + x * i as f64 / count as f64,
                a[1] + y * i as f64 / count as f64,
            );
            if (z - prev).abs() > 0.13 {
                return false;
            }
            prev = z;
        }
        true
    }
    fn resume(&self, start: P, goal: P) -> Option<(Leg, P, P)> {
        self.links
            .iter()
            .filter_map(|&(a, b, k)| {
                let axis = unit(a, b);
                let delta = sub(start, a);
                let along = dot(delta, axis);
                // A respawn can leave the chassis off axis on the first
                // tread. Rejoin the measured strip instead of searching
                // for a flat route across a 20 cm step.
                let uphill=k==Steps && (1.05..1.85).contains(&along);
                if (matches!(k,StepsDown|Drop) || uphill) && dist(b,goal)<dist(a,goal)
                    && along>0.38 && along<dist(a,b)-0.38 && (start[1]-a[1]).abs()>=0.4 {
                    let foot=if uphill {a[0]}else{b[0]};
                    if let Some(&(_,lanes))=self.stair_lanes.iter().find(|(x,_)|*x==foot) {
                        let y=start[1].clamp(lanes[0],lanes[1]);
                        let end=[b[0],y];
                        if (start[1]-y).abs()<=0.5 && self.walls.iter().all(|w|!w.blocks(start,end)) {
                            return Some((dist(end,goal),k,[a[0],y],end));
                        }
                    }
                }
                (along > 0.38
                    && along < dist(a, b) - 0.38
                    && cross(delta, axis).abs() < if matches!(k, Tunnel | FarRoof) { 0.23 } else { 0.4 })
                .then_some((dist(b, goal), k, a, b))
            })
            .min_by(|a, b| a.partial_cmp(b).unwrap())
            .map(|(_, k, a, b)| (k, a, b))
    }
    pub fn route(
        &mut self,
        start: P,
        goal: P,
        avoid: Option<P>,
        snap: bool,
        traffic: Option<(&V, &[&V], bool)>,
    ) -> (f64, Path) {
        let valid = self.valid(goal);
        if valid
            && avoid.is_none()
            && self.clear(start, goal, 1, true)
            && self.cost(start, goal) < 45.
        {
            return (dist(start, goal), vec![(goal, Drive)]);
        }
        let end = self.input.nodes.len();
        let index = self
            .input
            .nodes
            .iter()
            .position(|p| *p == goal)
            .unwrap_or(end);
        let mut best = vec![f64::INFINITY; end + 1];
        let mut prev = vec![None; end + 1];
        let mut open = vec![];
        let mut order = vec![];
        let mut offer = |from: Option<usize>,
                         i: usize,
                         p: P,
                         mut cost: f64,
                         open: &mut Vec<(f64, f64, P, usize)>,
                         best: &mut Vec<f64>| {
            if avoid.is_some_and(|q| dist(q, p) < 0.65) {
                cost += 25.;
            }
            if cost < best[i] {
                if best[i].is_infinite() {
                    order.push(i);
                }
                best[i] = cost;
                prev[i] = from;
                open.push((cost + dist(p, goal), cost, p, i));
            }
        };
        for strict in [true, false] {
            for i in 0..end {
                let p = self.input.nodes[i];
                if !self.inside(p) && dist(start, p) <= 6.5 && self.clear(start, p, 1, strict) {
                    offer(None, i, p, self.cost(start, p), &mut open, &mut best);
                }
            }
            if !open.is_empty() {
                break;
            }
        }
        let mut found = None;
        while !open.is_empty() {
            let m = (0..open.len())
                .min_by(|&i, &j| open[i].partial_cmp(&open[j]).unwrap())
                .unwrap();
            let (_, cost, p, i) = open.swap_remove(m);
            if cost != best[i] {
                continue;
            }
            if i == index {
                found = Some(i);
                break;
            }
            if valid && dist(p, goal) <= 6.5 && self.clear(p, goal, 0, true) {
                offer(
                    Some(i),
                    index,
                    goal,
                    cost + self.cost(p, goal),
                    &mut open,
                    &mut best,
                );
            }
            for &(j, d, k) in &self.edges[i] {
                let q = self.input.nodes[j];
                let mut step = d;
                if k == Tunnel {
                    if avoid.is_some_and(|exit| dist(exit, q) < 0.65) {
                        step += 135.;
                    }
                    if let Some((r, near, stalled)) = traffic {
                        if occupied(r, p, q, near, true) {
                            step += if stalled { 25. } else { 6. };
                        }
                    }
                }
                offer(Some(i), j, q, cost + step, &mut open, &mut best);
            }
        }
        let point_at = |i: usize| self.input.nodes.get(i).copied().unwrap_or(goal);
        if snap && found.is_none() {
            found = order
                .into_iter()
                .min_by(|&i, &j| dist(point_at(i), goal).total_cmp(&dist(point_at(j), goal)));
        }
        let Some(i) = found else {
            return (f64::INFINITY, vec![]);
        };
        let mut path = vec![];
        let mut cursor = Some(i);
        while let Some(j) = cursor {
            let p = point_at(j);
            let k = prev[j]
                .and_then(|u| self.links.iter().find(|l| l.0 == point_at(u) && l.1 == p))
                .map_or(Drive, |l| l.2);
            path.push((p, k));
            cursor = prev[j];
        }
        path.reverse();
        (best[i], path)
    }
}
fn stair_span(r: &V) -> f64 {
    (0.5 * n(&r["chassis_size_m"][1])).max(0.24) + 0.04
}
fn occupied(r: &V, a: P, b: P, near: &[&V], tunnel: bool) -> bool {
    occupied_span(r, a, b, near, tunnel, n(&r["radius"]))
}
fn occupied_span(r: &V, a: P, b: P, near: &[&V], tunnel: bool, span: f64) -> bool {
    let axis = unit(a, b);
    near.iter().any(|m| {
        if r["id"] == m["id"] || m["role"] == "aerial" {
            return false;
        }
        let delta = sub(xy(m), a);
        let along = dot(delta, axis);
        along > (if tunnel { -0.35 } else { 0.18 })
            && along < dist(a, b) + 0.35
            && cross(delta, axis).abs() < span + n(&m["radius"])
            && (!yes(&m["alive"]) || dot(vel(m), axis) < 0.15)
    })
}

#[derive(Default)]
pub(super) struct Nav {
    path: Path,
    goal: P,
    pub crossing: Option<(Leg, P, P)>,
    best: Option<f64>,
    since: f64,
    reverse: bool,
    jumped: Option<f64>,
    avoid: Option<(P, f64)>,
    blocked: Option<f64>,
    stair_wait: Option<f64>,
    sidestep: Option<P>,
    shifted_stair: bool,
    recheck: f64,
    back: P,
    until: f64,
    left: bool,
    approaching: bool,
    pub paired_attack: bool,
}
fn stop() -> V {
    json!({"move":[0.,0.]})
}
impl Nav {
    // Export only remaining waypoints, including the current crossing.
    pub fn preview(&self,goal:P)->Vec<P>{
        let mut points=vec![];
        if let Some(p)=self.sidestep {points.push(p);}
        if let Some((_,a,b))=self.crossing {points.push(if self.reverse {a}else{b});}
        if goal==self.goal {
            for &(p,_) in &self.path {
                if points.last()!=Some(&p){points.push(p);}
            }
        }
        if points.last()!=Some(&goal){points.push(goal);}
        points
    }
    pub fn committed(&self, t: f64) -> bool {
        self.approaching || t < self.until
    }
    pub fn avoid(&self, t: f64) -> Option<P> {
        self.avoid.filter(|x| t < x.1).map(|x| x.0)
    }
    fn enter(&mut self, link: (Leg, P, P), t: f64) {
        self.sidestep=None;
        self.shifted_stair=false;
        self.crossing = Some(link);
        self.since = t;
        self.best = Some(0.);
        self.reverse = false;
        self.jumped = None;
    }
    fn traverse(&mut self, r: &V, t: f64, fit: Option<TunnelFit>, near: &[&V]) -> Option<V> {
        let (k, a, b) = self.crossing?;
        let u = unit(a, b);
        let length = dist(a, b);
        let delta = sub(xy(r), a);
        let along = dot(delta, u);
        let drift = cross(u, delta);
        let gap = length - along;
        let grounded = yes(&r["grounded"]);
        let speed = dot(vel(r), u);
        if gap <= 0.08 && grounded {
            self.crossing = None;
            self.best = Some(0.);
            self.since = t;
            return None;
        }
        if along > self.best.unwrap_or(0.) + 0.08 {
            self.best = Some(along);
            self.since = t;
        }
        if !self.reverse && (t - self.since > 3.2 || drift.abs() > 0.55) {
            self.reverse = true;
            self.avoid = Some((b, t + 8.));
        }
        let folding = k == Tunnel && fit.is_some();
        // Do not give up the low posture while an obstruction still traps the
        // robot between portals. Back out along the same line before rerouting.
        if self.reverse && (along <= 0.05 || !folding && t - self.since > 7.) {
            self.crossing = None;
            self.path.clear();
            if folding {
                return Some(json!({"move":[0.,0.],"transform":false}));
            }
            return None;
        }
        let sign = if self.reverse { -1. } else { 1. };
        let balance = k == Tunnel && r["model_slot"] == 2735;
        let on_step=k==Steps && super::pilot::balance_pilot(&r["model_slot"]) && (1.05..1.85).contains(&along);
        let mut heading = u[1].atan2(u[0]);
        if k == DoglegDown {
            // On the second drop a nose-first 2771 pitches over its front
            // rollers. Use the omni drive to lower one side at a time.
            heading += std::f64::consts::FRAC_PI_2;
        } else if balance || k == FarRoof || on_step || k==StepsDown && drift.abs()>0.18 && along>0.63 {
            heading -= sign * drift.atan2(gap.max(0.5));
        }
        let error = wrap(heading - n(&r["heading"])).abs();
        let mut out = json!({"heading":heading,"power":200,"move":[0.,0.]});
        if k == Tunnel {
            out["transform"] = json!(true);
        }
        // On a step edge a heavy chassis can lose the traction needed to
        // turn in place. Keep steering while rolling off the edge.
        // A 2771 stopped astride the lip can lose yaw traction. Creep
        // sideways onto the tread while still steering to the side-on pose.
        let release_sentry=k==DoglegDown && !self.reverse && along>0.45 && t-self.since>=0.4;
        let rolling_drop = release_sentry || k == Drop && r["role"] == "heavy" && along >= 0.25
            || k==StepsDown && along>0.63 && error<PI/8.;
        // A loaded 2712 pitches against the riser and cannot scrub its
        // front tyres sideways. Keep the heading loop active while rolling.
        let rolling_step = matches!(k, Steps | Road) && (r["model_slot"] == 2712 || self.shifted_stair || on_step)
            && (self.reverse || error < PI / 8.) && along >= 0.25;
        if k == Tunnel && n(&r["transform_progress"]) < 0.999
            || !(self.reverse && k == Tunnel) && !rolling_drop && !rolling_step && (along < 0.25 || k != Tunnel) && error > 0.12 && grounded
        {
            return Some(out);
        }
        if folding {
            // Correct an off-centre approach before the front corners reach
            // the portal. Include the increased footprint at a residual yaw.
            if let Some(d) = fit {
                let width = d.width * error.cos().abs() + d.length * error.sin().abs();
                if !balance && !self.reverse && along < 0.25 && 2. * drift.abs() + width > d.passage {
                    let c = (-drift * 1.5).clamp(-0.22, 0.22);
                    out["move"] = json!([-u[1] * c, u[0] * c]);
                    return Some(out);
                }
            }
            // A stationary or slower vehicle can enter after route selection.
            // Leave braking distance in either direction without unfolding.
            let speed = (speed * sign).max(0.);
            let remaining = if self.reverse { along } else { gap };
            for m in near {
                if r["id"] == m["id"] || m["role"] == "aerial" {
                    continue;
                }
                let offset = sub(xy(m), xy(r));
                let ahead = sign * dot(offset, u);
                let span = n(&r["radius"]) + n(&m["radius"]);
                if ahead <= 0. || ahead > remaining + 0.35 || cross(offset, u).abs() >= span {
                    continue;
                }
                let lead = (dot(vel(m), u) * sign).max(0.);
                if ahead < span + (speed * speed - lead * lead).max(0.) / 6. + 0.08 {
                    out["brake"] = json!(true);
                    return Some(out);
                }
            }
        }
        let mut pace: f64 = if self.reverse {
            0.45
        } else if k == Tunnel {
            0.76
        } else if release_sentry && error>0.12 {
            0.25
        } else if k==Drop && self.shifted_stair {
            0.85
        } else if matches!(k, Drop | DoglegDown | StepsDown) {
            0.54
        } else {
            0.85
        };
        if k == StepsDown && !self.reverse {
            // Only the deck exit has a raised kerb. Land on the 0.8 m
            // band, then roll off its lower edge without another pulse.
            let lead = 0.63 - along;
            if self.jumped.is_none() && lead > 0. {
                if n(&r["transform_progress"]) > 0. {
                    out["transform"] = json!(false);
                    return Some(out);
                }
                pace = pace.min(1.55 / n(&r["speed_reference_mps"]));
                if lead <= speed * 0.30 && speed >= 0.8 && error < 0.12 && grounded
                    && yes(&r["powered"]) && n(&r["wheel_loads_n"][0]) > 0.
                    && n(&r["wheel_loads_n"][1]) > 0.
                {
                    out["jump"] = json!(0.25);
                    self.jumped = Some(t);
                }
            }
        }
        if matches!(k, Steps | Road | Highland | FarRoof) && !self.reverse {
            if super::pilot::balance_pilot(&r["model_slot"]) {
                if n(&r["transform_progress"]) > 0. {
                    out["transform"] = json!(false);
                    return Some(out);
                }
                // Approach on short legs. Holding climb here raises the hips
                // and consumes the stroke needed for a level running jump.
                let high = matches!(k, Highland | FarRoof);
                let artinx = r["model_slot"] == 305;
                // Enforce both front clearance and time to rise. The far
                // roof and road have their own lower, unobstructed lips.
                let (face, minimum, trigger) = match k {
                    Highland => (HIGH_RUN, (speed * 0.395).max(0.60), speed * 0.50),
                    Steps if artinx => (1.05, (0.26 + speed * 0.17).max(0.42), speed * 0.42),
                    Steps => (1.05, 0.42, speed * 0.40),
                    FarRoof => (ROOF_RUN, 0.55, speed * 0.46),
                    _ => (1.09, 0.37, speed * 0.39),
                };
                let lead = face - along;
                let mut target = if high { 1.8 } else if k == Steps { 1.60 } else { 1.55 };
                if matches!(k, Steps | Highland) && self.jumped.is_none() && lead > trigger && speed > 0.55 {
                    target = run_up_speed(lead, speed, target, high, artinx);
                }
                pace = pace.min(target / n(&r["speed_reference_mps"]));
                let speeds = if high { 1.35..=1.95 } else if k == Steps { 1.1..=1.6 } else { 1.1..=1.5 };
                if self.jumped.is_none() && speeds.contains(&speed)
                    && (minimum..=trigger).contains(&lead)
                    && error < 0.12 && grounded && yes(&r["powered"])
                    && n(&r["wheel_loads_n"][0]) > 0. && n(&r["wheel_loads_n"][1]) > 0.
                {
                    out["jump"] = json!(if high { 0.5 } else { 0.25 });
                    self.jumped = Some(t);
                } else if (high || k == Steps) && self.jumped.is_none() && lead < minimum && lead > 0. {
                    // Too close to clear the front plate. Back out for a fresh run.
                    self.reverse = true;
                    return Some(out);
                } else if !high && grounded
                    && ((k == Steps && lead <= -0.20 && lead > -0.80)
                        || (0.0..minimum).contains(&lead) && self.jumped.is_none_or(|at| t - at >= 0.95))
                {
                    // Settle 20 cm onto the tread before extending the legs
                    // for the upper lip. Recover a missed first jump in place.
                    out["climb"] = json!(1.);
                }
            } else {
                out["climb"] = json!(1.);
            }
        }
        if balance && !self.reverse {
            pace = pace.min((4. * gap.max(0.)).sqrt() / n(&r["speed_reference_mps"]));
            if speed > 0.45 && gap < speed * speed / 6. + 0.08 {
                return Some(out);
            }
        }
        let c = (-drift * 1.5).clamp(-0.22, 0.22);
        out["move"] = json!([u[0] * sign * pace - u[1] * c, u[1] * sign * pace + u[0] * c]);
        Some(out)
    }
    fn reroute(&mut self, r: &V, t: f64, near: &[&V]) -> bool {
        if let Some(w) = self.path.windows(2).find(|w| w[1].1 == Tunnel) {
            if occupied(r, w[0].0, w[1].0, near, true) {
                if t - *self.blocked.get_or_insert(t) >= 0.5 && t >= self.recheck {
                    self.recheck = t + 2.;
                    return true;
                }
                return false;
            }
        }
        self.blocked = None;
        false
    }
    // A wreck can be on the bottom tread after a respawn or after the
    // approach check. Strafe clear, then finish the crossing in the new
    // lane. Preserve the climb command for a return up the opposite stair.
    fn change_stair_lane(&mut self, f:&Field, r:&V, t:f64, near:&[&V])->Option<V> {
        let (kind,a,b)=self.crossing?;
        if !matches!(kind,Drop|Steps) || r["role"]!="heavy" || self.reverse || !yes(&r["grounded"]) {return None;}
        let start=xy(r);
        if self.sidestep.is_none() {
            let wait=if self.shifted_stair {1.25} else {0.4};
            if t-self.since<wait || (start[0]-b[0]).abs()<0.6 || (start[0]-a[0]).abs()<0.45 {return None;}
            let &(_,lanes)=f.stair_lanes.iter().find(|(x,_)|*x==b[0] || *x==a[0])?;
            let span=stair_span(r);
            let y=lanes.into_iter().filter(|&y| {
                let side=[start[0],y];
                let end=[b[0],y];
                (start[1]-y).abs()>0.25 && f.valid(side) && f.valid(end)
                    && !occupied_span(r,start,side,near,false,span)
                    && !occupied_span(r,side,end,near,false,span)
                    && f.walls.iter().all(|w| !w.blocks(start,side) && !w.blocks(side,end))
            }).max_by(|x,y|(x-start[1]).abs().total_cmp(&(y-start[1]).abs()))?;
            self.sidestep=Some([start[0],y]);
            self.since=t;
            self.path.clear();
        }
        let side=self.sidestep?;
        let error=side[1]-start[1];
        if error.abs()<0.07 || t-self.since>1.6 {
            self.sidestep=None;
            if error.abs()<0.15 {
                self.enter((kind,[a[0],side[1]],[b[0],side[1]]),t);
                self.shifted_stair=true;
            }
            return None;
        }
        let dx=(b[0]-a[0]).signum();
        Some(json!({"move":[0.,(error*1.6).clamp(-0.6,0.6)],"heading":0_f64.atan2(dx),"power":200}))
    }
    pub fn drive(&mut self, f: &mut Field, r: &V, goal: P, t: f64, near: &[&V]) -> V {
        self.approaching = false;
        if let Some(out)=self.change_stair_lane(f,r,t,near) {return out;}
        if let Some(out) = self.traverse(r, t, f.tunnel, near) {
            return out;
        }
        let start = xy(r);
        if dist(start, goal) <= 0.23 {
            *self = Self::default();
            return stop();
        }
        if t < self.until {
            return json!({"move":self.back});
        }
        let new = self.path.is_empty() || self.goal != goal;
        if new {
            self.blocked = None;
            self.stair_wait = None;
            if let Some(link) = f.resume(start, goal).filter(|link| self.avoid(t) != Some(link.2)) {
                self.enter(link, t);
                self.path.clear();
                return self.traverse(r, t, f.tunnel, near).unwrap_or_else(stop);
            }
        }
        let tunnel = f.tunnel.is_some();
        if new || tunnel && self.reroute(r, t, near) {
            let traffic = tunnel.then_some((r, near, t - self.blocked.unwrap_or(t) >= 2.4));
            let mut path = f.route(start, goal, self.avoid(t), false, traffic).1;
            // A balance escort leaving the outer post card has its own road
            // exit. Avoid joining the gun's queue at the lip of the steps.
            if self.paired_attack && new && self.avoid(t).is_none() {
                if let Some(&(end, StepsDown)) = path.iter().find(|(_,k)|*k==StepsDown) {
                    if let Some((_,lanes))=f.stair_lanes.iter().find(|(x,_)|*x==end[0]) {
                        if start[1]<lanes[0]-1. || start[1]>lanes[1]+1. {
                            let side=f.route(start,goal,Some(end),false,traffic).1;
                            if !side.is_empty(){path=side;}
                        }
                    }
                }
                if let Some(i)=path.iter().position(|(_,k)|*k==Drop).filter(|&i|i>0 && r["role"]=="heavy") {
                    let a=path[i-1].0;
                    let b=path[i].0;
                    if let Some(&(_,lanes))=f.stair_lanes.iter().find(|(x,_)|*x==b[0]) {
                        let low=if b[0]>a[0] {lanes[0]} else {lanes[1]};
                        let y=low-(b[0]-a[0]).signum()*(stair_span(r)-0.04);
                        let (p,q)=([a[0],y],[b[0],y]);
                        if f.valid(p) && f.valid(q) && f.clear(start,p,1,true)
                            && !occupied(r,p,q,near,false) && f.walls.iter().all(|w| !w.blocks(p,q)) {
                            path[i-1].0=p;
                            path[i].0=q;
                        }
                    }
                }
            }
            if path.is_empty() {
                // Reversing to yield can put the workbench between us and
                // every graph node. Rejoin only across a clear rack apron.
                let Some(turn) = f.rack_exit else { return stop() };
                if dist(start, turn) > 4. * f.radius || !f.valid(turn)
                    || !f.clear(start, turn, 1, true)
                {
                    return stop();
                }
                path = f.route(turn, goal, self.avoid(t), false, traffic).1;
                if path.is_empty() {
                    return stop();
                }
                path.insert(0, (turn, Drive));
            }
            if new || self.path.first() != path.first() {
                self.since = t;
                self.best = None;
            }
            self.goal = goal;
            self.path = path;
        }
        let speed = len(vel(r));
        while self.path.len() > 1 {
            let target = self.path[0].0;
            let (next, k) = self.path[1];
            let gap = dist(start, target);
            if k != Drive {
                self.approaching = matches!(k, Tunnel | Highland | FarRoof) && gap < 1.1;
                let stair = f.stair_lanes.iter()
                    .find(|(x, _)| *x == target[0] || *x == next[0]).map(|&(_, lanes)| lanes);
                if let Some(lanes) = stair {
                    // Keep the same run-up and the same jump/drop command.
                    // Only shift the two ends together, never cut diagonally
                    // through the riser or through a wall at either end.
                    let span = stair_span(r);
                    if gap < 0.85 && occupied_span(r, target, next, near, false, span) {
                        self.approaching = true;
                        // On descent the tread widens towards the deck. The
                        // chassis may roll off the bevel at the bottom, with
                        // its centre still inside the narrow edge. Keep the
                        // full footprint for climbs and for the jump landing.
                        let shoulder = (k==StepsDown || k==Drop && r["role"]=="heavy").then(|| {
                            let offset=if k==StepsDown {0.12} else {span-0.04};
                            [lanes[0]-offset,lanes[1]+offset]
                        });
                        let clearance=f.radius+0.06;
                        // A two-wheel run-up can drift while braking. Leave
                        // landing room inside the bevel when traffic allows.
                        let inset=(k==Steps && super::pilot::balance_pilot(&r["model_slot"]))
                            .then(||[lanes[0]+0.14,lanes[1]-0.14]);
                        let lane = inset.into_iter().flatten().chain(lanes).map(|y|(y,span))
                            .chain(shoulder.into_iter().flatten().map(|y|(y,clearance)))
                            .find_map(|(y,width)| {
                                let (a, b) = ([target[0], y], [next[0], y]);
                                let rejoin=self.path.get(2).is_some_and(|&(p, leg)| leg!=Drive || !f.clear(b,p,0,true));
                                (!occupied_span(r, a, b, near, false, width)
                                    && f.valid(a) && f.valid(b) && f.clear(start, a, 1, true)
                                    && f.walls.iter().all(|w| !w.blocks(a, b))
                                    && (!rejoin || f.clear(b,next,0,true) && !occupied(r,b,next,near,false)))
                                    .then_some((a, b, rejoin))
                            });
                        if let Some((a, b, rejoin)) = lane {
                            self.path[0].0 = a;
                            self.path[1].0 = b;
                            if rejoin {
                                self.path.insert(2,(next, Drive));
                            }
                            self.best = None;
                            self.stair_wait = None;
                            break;
                        }
                        // A teammate may only be crossing the exit laterally.
                        if t - *self.stair_wait.get_or_insert(t) >= 0.6 {
                            self.avoid = Some((next, t + 2.4));
                            self.path.clear();
                        }
                        return stop();
                    }
                    self.stair_wait = None;
                } else if gap < 0.85 && occupied(r, target, next, near, k == Tunnel) {
                    if k == Tunnel && t - *self.blocked.get_or_insert(t) >= 2.4 {
                        self.avoid = Some((next, t + 18.));
                        self.path.clear();
                        let back = unit(next, target);
                        let end = plus(start, 0.6, back);
                        if f.clear(start, end, 1, true) && !occupied(r, start, end, near, false) {
                            self.back = back.map(|v| v * 0.45);
                            self.until = t + 0.55;
                            return json!({"move":self.back});
                        }
                    } else if k != Tunnel {
                        self.avoid = Some((next, t + 6.));
                        self.path.clear();
                    }
                    return stop();
                }
                if gap > 0.14 || speed > 0.52 {
                    break;
                }
                self.path.remove(0);
                self.path[0].1 = Drive;
                self.enter((k, target, next), t);
                return self.traverse(r, t, f.tunnel, near).unwrap_or_else(stop);
            }
            if gap > 0.25 && !(gap < 1.1 && f.clear(start, next, 0, true)) {
                break;
            }
            self.path.remove(0);
            self.since = t;
            self.best = None;
        }
        let target = self.path[0].0;
        let [x, y] = sub(target, start);
        let d = len([x, y]);
        if d < self.best.unwrap_or(f64::INFINITY) - 0.14 {
            self.since = t;
            self.best = Some(d);
        }
        if t - self.since > 2.4 {
            let angle = y.atan2(x);
            let turn = if self.left { 2.35 } else { -2.35 };
            self.left = !self.left;
            self.avoid = Some((target, t + 6.));
            self.until = t + 0.55;
            self.back = [-0.4 * angle.cos(), -0.4 * angle.sin()];
            for side in [turn, -turn] {
                let (s, c) = (angle + side).sin_cos();
                if f.clear(start, plus(start, 0.6, [c, s]), f.inside(start) as u8, true) {
                    self.back = [0.45 * c, 0.45 * s];
                    break;
                }
            }
            self.path.clear();
            return json!({"move":self.back});
        }
        if d < 0.025 || speed > 0.45 && d < speed * speed / 6. + 0.08 {
            return stop();
        }
        let top = n(&r["speed_reference_mps"]);
        let precise = self.path.len() == 1 || self.path[1].1 != Drive;
        let pace = 0.83_f64
            .min(d * (if precise { 2.3 } else { 3. }) / top)
            .min((4. * d).sqrt() / top);
        let mut out = json!({"move":[pace*x/d,pace*y/d]});
        if n(&r["supercap_energy_j"]) > 250. && d > 0.7 {
            out["power"] = json!(200);
        }
        out
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn displaced_balance_can_rejoin_the_lower_tread() {
        use rmuc_sim::{Deployment, Engine};
        let e=Engine::new_with_terrain(42,420.,"rmuc2027",Some([
            ("red".into(),vec![Deployment{slot:4,model:305}]),
            ("blue".into(),vec![Deployment{slot:3,model:2735}]),
        ].into()),None,true).unwrap();
        let court=json!(e.court);
        for unit in &e.robots {
            let mut r=json!(unit);
            let start=local(&court,&unit.team,[9.79,6.60]);
            r["x"]=json!(start[0]);
            r["y"]=json!(start[1]);
            let mut field=Field::new(&court,&r,None);
            let mut nav=Nav::default();
            nav.drive(&mut field,&r,local(&court,&unit.team,[1.65,13.45]),268.,&[]);
            let (kind,_,end)=nav.crossing.unwrap();
            assert_eq!(kind,StepsDown);
            let end=local(&court,&unit.team,end);
            assert!(end[0]<9.18 && end[1]>6.64 && end[1]<8.06);
            // A car displaced on the upper tread must not be sent downhill
            // when it wants the outpost shop on this same deck.
            let upper=local(&court,&unit.team,[10.18,6.69]);
            assert!(!matches!(field.resume(upper,post_shop(&court,&unit.team)),Some((StepsDown,_,_))));
            let lip=local(&court,&unit.team,[9.3945,6.6364]);
            let goal=local(&court,&unit.team,[12.25,4.85]);
            let (kind,a,b)=field.resume(lip,goal).unwrap();
            assert_eq!(kind,Steps);
            assert_eq!(a[1],b[1]);
        }
    }

    #[test]
    fn balance_finishes_the_upper_step_from_an_offset_landing() {
        use super::super::Scheduler;
        use rmuc_sim::{Deployment,Engine};
        let teams=["red","blue"].map(|team|(team.into(),vec![Deployment{slot:3,model:305}]));
        let mut e=Engine::new_with_terrain(42,420.,"rmuc2027",Some(teams.into()),None,true).unwrap();
        let court=json!(e.court);
        let mut poses=json!({});
        for team in ["red","blue"] {
            let [x,y]=local(&court,team,[9.3945,6.6364]);
            poses[format!("{team}-3")]=json!({"x":x,"y":y,"heading":if team=="red"{0.}else{PI}});
        }
        e.apply_training_scenario(&json!({"robots":poses})).unwrap();
        let mut s=Scheduler::default();
        s.setup(&e,&json!({"interval":2,"seats":[],"orders":{}})).unwrap();
        let mut climbed=[false;2];
        for _ in 0..60 {
            let mut cmd=json!({"player_drive":true,"player_field":true});
            for team in ["red","blue"] {
                let goal=local(&court,team,[12.25,4.85]);
                let route=s.route(&e,&json!({"id":format!("{team}-3"),"goal":goal})).unwrap();
                cmd[team]["3"]=route["motion"].clone();
            }
            for _ in 0..2 {
                e.advance(&cmd);
                for i in 0..2 {
                    let r=&e.robots[i];
                    climbed[i]|=r.grounded && r.upright>0.97 && r.z>0.3 && local(&court,&r.team,[r.x,r.y])[0]>10.3;
                }
            }
            if climbed==[true,true] {
                println!("Both 305s cleared the offset landing at {} s",e.time());
                return;
            }
        }
        panic!("offset landing {climbed:?} {:?}",e.robots.iter().map(|r|[r.x,r.y,r.z]).collect::<Vec<_>>());
    }

    #[test]
    fn stair_obstruction_keeps_a_clear_parallel_crossing() {
        use rmuc_sim::{Deployment, Engine};
        let e = Engine::new_with_terrain(42, 420., "rmuc2027", Some([
            ("red".into(), vec![Deployment { slot: 3, model: 305 }, Deployment { slot: 4, model: 305 },
                                Deployment { slot: 7, model: 2773 }]),
            ("blue".into(), vec![Deployment { slot: 1, model: 2711 }, Deployment { slot: 7, model: 2771 }]),
        ].into()), None, true).unwrap();
        let court = json!(e.court);
        let robot = |id: &str, [x, y]: P| {
            let mut r = json!(e.robots.iter().find(|r| r.id == id).unwrap());
            r["x"] = json!(x);
            r["y"] = json!(y);
            r
        };
        // Recorded approaches at 239.5, 245.0 and 95.0 seconds. The sentry
        // on the blue stair is a wreck, the red sentry is holding the deck.
        for (id, start, guard, block, goal, k) in [
            ("red-3", [8.162, 8.044], "red-7", [10.702, 7.580], [10.76, 7.72], Steps),
            ("red-4", [8.378, 7.965], "red-7", [10.703, 7.579], [10.76, 7.72], Steps),
            ("blue-1", [16.809, 7.493], "blue-7", [18.529, 7.990], local(&court, "blue", [8.13, 7.08]), Drop),
        ] {
            let r = robot(id, start);
            let mut other = robot(guard, block);
            other["alive"] = json!(k == Steps);
            let mut field = Field::new(&court, &r, None);
            let mut nav = Nav::default();
            let action = nav.drive(&mut field, &r, goal, 1., &[&other]);
            assert!(nav.avoid(1.).is_none() && nav.path.len() >= 2, "{id} {:?}", nav.path);
            let (a, b) = (nav.path[0].0, nav.path[1].0);
            assert_eq!(nav.path[1].1, k);
            assert_eq!(a[1], b[1]);
            assert!((a[1] - block[1]).abs() >= stair_span(&r) + n(&other["radius"]), "{id} {a:?} {b:?}");
            assert!(len(point(&action["move"])) > 0.);
            let at_entry = robot(id, a);
            nav.drive(&mut field, &at_entry, goal, 2., &[&other]);
            assert_eq!(nav.crossing, Some((k, a, b)));

            // No lane fits beside a central obstruction. A short hold
            // must not blacklist the exit when this teammate moves away.
            other["y"] = json!(7.5);
            let mut waiting = Nav::default();
            assert_eq!(waiting.drive(&mut field, &r, goal, 3., &[&other]), stop());
            assert!(waiting.avoid(3.).is_none());
            let resumed = waiting.drive(&mut field, &r, goal, 3.2, &[]);
            assert!(len(point(&resumed["move"])) > 0.);
            assert_eq!(waiting.path[1].1, k);
            assert_eq!(waiting.path[1].0, goal);
        }
    }

    #[test]
    fn stair_obstruction_balance_climbs_beside_stationary_sentry() {
        use super::super::Scheduler;
        use rmuc_sim::{Deployment, Engine};
        let teams = ["red", "blue"].map(|team| (team.to_owned(), vec![
            Deployment { slot: 3, model: 305 }, Deployment { slot: 7, model: 2773 },
        ]));
        let mut e = Engine::new_with_terrain(42, 420., "rmuc2027", Some(teams.into()), None, true).unwrap();
        let mut poses = json!({});
        let court = json!(e.court);
        for team in ["red", "blue"] {
            for (slot, p, yaw) in [(3, [8.162, 8.044], 2.08), (7, [10.702, 7.580], -1.80)] {
                let [x,y] = local(&court, team, p);
                poses[format!("{team}-{slot}")] = json!({"x":x,"y":y,"heading":if team=="red" {yaw} else {wrap(PI+yaw)}});
            }
        }
        e.apply_training_scenario(&json!({"robots":poses})).unwrap();
        let mut scheduler = Scheduler::default();
        scheduler.setup(&e, &json!({"interval":2,"seats":[],"orders":{}})).unwrap();
        let mut jumps = [0; 2];
        let mut rises = [0; 2];
        for _ in 0..90 {
            let mut cmd = json!({"player_drive":true,"player_field":true});
            for team in ["red", "blue"] {
                let goal = local(&court, team, [11.40, 6.80]);
                let route = scheduler.route(&e, &json!({"id":format!("{team}-3"),"goal":goal})).unwrap();
                cmd[team]["3"] = route["motion"].clone();
                cmd[team]["7"] = json!({"move":[0.,0.],"brake":true});
            }
            for _ in 0..2 {
                e.advance(&cmd);
                for event in &e.events {
                    let i = match event["robot"].as_str() {
                        Some("red-3") => 0,
                        Some("blue-3") => 1,
                        _ => continue,
                    };
                    if event["type"] == "jump" && event["strength"] == 0.25 { jumps[i] += 1; }
                    if event["type"] == "step_climb" { rises[i] += 1; }
                }
                for r in &e.robots {
                    let p = local(&court, &r.team, [r.x, r.y]);
                    if r.slot == 3 {
                        assert!((6.4..8.5).contains(&p[1]), "{} detoured at {} {p:?}", r.id, e.time());
                    } else {
                        assert!(dist(p, [10.702, 7.580]) < 0.10, "{} pushed aside {p:?}", r.id);
                    }
                }
            }
            if e.robots.iter().filter(|r| r.slot==3).all(|r| {
                let p = local(&court, &r.team, [r.x, r.y]);
                r.grounded && r.upright > 0.97 && dist(p, [11.40, 6.80]) < 0.3
            }) {
                assert_eq!(jumps, [1, 1]);
                assert_eq!(rises, [1, 1]);
                println!("Both 305s passed the occupied stair in {} s", e.time());
                return;
            }
        }
        panic!("No crossing, jumps {jumps:?}, rises {rises:?}, positions {:?}",
            e.robots.iter().map(|r| (&r.id, r.x, r.y, r.z)).collect::<Vec<_>>());
    }

    #[test]
    fn loaded_heavy_can_route_out_of_resource_corner() {
        let e = rmuc_sim::Engine::new_with_terrain(42, 420., "rmuc2027", None, None, true).unwrap();
        let a = json!(e.court);
        for team in ["red", "blue"] {
            let heavy = e.robots.iter().find(|r| r.team == team && r.role == "heavy").unwrap();
            let mut r = json!(heavy);
            let mut f = Field::new(&a, &r, None);
            let goal = plus(
                zone(&a, &format!("{team}_assembly")),
                -0.10,
                point(&a["assembly_frames"][team]["x_axis"]),
            );
            // Recorded pickup, end of reverse and final resting position.
            // Keep the old exit in the avoidance list during the replan.
            for start in [[1.194, 14.345], [1.16785731, 14.37567205]] {
                let mut nav = Nav::default();
                let rack = local(&a, team, [1.39895377, 14.09792905]);
                r["x"] = json!(rack[0]);
                r["y"] = json!(rack[1]);
                nav.drive(&mut f, &r, goal, 105.2, &[]);
                nav.drive(&mut f, &r, goal, 107.7, &[]);
                assert!(nav.avoid(108.4).is_some());
                let p = local(&a, team, start);
                r["x"] = json!(p[0]);
                r["y"] = json!(p[1]);
                let action = nav.drive(&mut f, &r, goal, 108.4, &[]);
                let away = if team == "red" { 1. } else { -1. };
                assert!(point(&action["move"])[0] * away > 0., "{team} {p:?} {action}");
                assert_eq!(nav.path.last(), Some(&(goal, Drive)));
                assert!(f.clear(p, nav.path[0].0, 0, true));
            }
        }
    }

    #[test]
    fn jump_before_the_next_decision_would_be_too_close() {
        for model in [305, 2735] {
            for (leg, face, speed, lead, strength) in [
                (Highland, HIGH_RUN, 1.50, 0.74, 0.5),
                (Steps, 1.05, 1.35, 0.535, 0.25),
            ] {
                let mut nav = Nav::default();
                let link = (leg, [0., 0.], [face + 1., 0.]);
                let mut r = json!({"model_slot":model, "powered":true, "grounded":true,
                    "x":face-lead, "vx":speed, "speed_reference_mps":3.5, "wheel_loads_n":[100.,100.]});
                nav.enter(link, 0.);
                assert_eq!(nav.traverse(&r, 0., None, &[]).unwrap()["jump"], strength);

                // Miss this decision on one wheel. Recovering contact a tick
                // pair later must not turn a missed run into a late jump.
                nav.enter(link, 1.);
                r["wheel_loads_n"][1] = json!(0.);
                assert!(nav.traverse(&r, 1., None, &[]).unwrap()["jump"].is_null());
                r["wheel_loads_n"][1] = json!(100.);
                r["x"] = json!(face - lead + speed * 2. * rmuc_sim::DT);
                let late = nav.traverse(&r, 1.1, None, &[]).unwrap();
                assert!(nav.reverse && late["jump"].is_null() && late["climb"].is_null());
                assert!(n(&nav.traverse(&r, 1.2, None, &[]).unwrap()["move"][0]) < 0.);
            }
        }
    }

    #[test]
    fn jump_needs_both_tyres_and_fires_once_per_crossing() {
        for model in [305, 2735] {
            for (leg, face, speed, lead, strength) in [
                (Steps, 1.05, 1.35, if model == 305 { 0.52 } else { 0.45 }, 0.25),
                (Road, 1.09, 1.35, 0.45, 0.25),
                (Highland, HIGH_RUN, 1.55, 0.67, 0.5),
                (FarRoof, ROOF_RUN, 1.55, 0.60, 0.5),
            ] {
                let mut nav = Nav::default();
                nav.enter((leg, [0., 0.], [face + 1., 0.]), 0.);
                let mut r = json!({"model_slot":model, "grounded":true, "powered":true,
                    "vx":speed, "speed_reference_mps":3.5, "wheel_loads_n":[110.,0.]});
                let approach = nav.traverse(&r, 0., None, &[]).unwrap();
                assert!(approach["jump"].is_null() && approach["climb"].is_null());
                r["x"] = json!(face - lead);
                assert!(nav.traverse(&r, 0.1, None, &[]).unwrap()["jump"].is_null());
                r["wheel_loads_n"][1] = json!(110.);
                let takeoff = nav.traverse(&r, 0.2, None, &[]).unwrap();
                assert_eq!(takeoff["jump"], strength);
                assert!(takeoff["climb"].is_null() && takeoff["transform"].is_null());
                assert!(nav.traverse(&r, 0.3, None, &[]).unwrap()["jump"].is_null());
                r["x"] = json!(face + 0.35);
                assert_eq!(nav.traverse(&r, 0.7, None, &[]).unwrap()["climb"] == 1., leg == Steps);
                if leg != Road {
                    nav.enter((leg, [0., 0.], [face + 1., 0.]), 1.);
                    r["x"] = json!(face - 0.39);
                    let late = nav.traverse(&r, 1.1, None, &[]).unwrap();
                    assert!(nav.reverse && late["jump"].is_null() && late["climb"].is_null());
                }
                if leg == Steps && model == 305 {
                    nav.enter((leg, [0., 0.], [face + 1., 0.]), 2.);
                    r["x"] = json!(face - 0.45);
                    assert!(nav.traverse(&r, 2., None, &[]).unwrap()["jump"].is_null() && nav.reverse);
                }
            }
        }
    }

    #[test]
    #[cfg_attr(debug_assertions, ignore = "full measured-field physics, run with --release")]
    fn balance_jump_routes_reach_the_deck_on_both_sides() {
        use super::super::Scheduler;
        use rmuc_sim::{Deployment, Engine};

        // Use the measured terrain and the normal two-tick AI input hold.
        // Only the stairs have a second riser. A direct jump misses the
        // stair RFID cards, so check its actual landing on the deck.
        for (leg, start, goal) in [
            (StepsDown, Some([10.76, 7.72]), [8.13, 7.72]),
            (Steps, None, [10.76, 7.72]),
            (Steps, Some([6.32, 7.72]), [10.76, 7.72]),
            (Steps, Some([8.83, 7.72]), [10.76, 7.72]),
            (Highland, Some([8.4, 5.3]), [12.1, 4.65]),
            (Highland, None, [12.1, 4.65]),
            (FarRoof, Some([11.5, 14.43]), [16.35, 14.43]),
            (FarRoof, Some([16.65, 14.43]), [11.5, 14.43]),
        ] {
            for model in [305, 2735] {
                let teams = ["red", "blue"].map(|team| {
                    (team.to_owned(), vec![Deployment { slot: 4, model }])
                });
                let mut e = Engine::new_with_terrain(42, 420., "rmuc2027", Some(teams.into()), None, true).unwrap();
                // Resume 39 cm from the diagonal with no run-up. Back out
                // along the actual kerb normal before attempting the jump.
                let diagonal = (leg == Highland).then(|| highland_jump(&json!(e.court), "red").unwrap());
                let mut yaw = if leg == StepsDown { PI } else { 0. };
                let start = start.or_else(|| diagonal.map(|(a, b)| {
                    let u = unit(a, b);
                    yaw = u[1].atan2(u[0]);
                    plus(a, HIGH_RUN - 0.39, u)
                }));
                if let Some([x, y]) = start {
                    e.apply_training_scenario(&json!({"robots":{
                        "red-4":{"x":x,"y":y,"heading":yaw},
                        "blue-4":{"x":28.-x,"y":15.-y,"heading":wrap(PI+yaw)}
                    }})).unwrap();
                }
                let mut scheduler = Scheduler::default();
                scheduler.setup(&e, &json!({"interval":2,"seats":[],"orders":{}})).unwrap();
                let mut events = vec![];
                let targets = [goal, [28. - goal[0], 15. - goal[1]]];
                let mut band = [false;2];
                for _ in 0..90 {
                    let mut cmd = json!({"player_drive":true,"player_field":true});
                    for (team, target) in ["red", "blue"].into_iter().zip(targets) {
                        let route = scheduler.route(&e, &json!({"id":format!("{team}-4"),"goal":target})).unwrap();
                        if let Some((a,b)) = diagonal.filter(|_| route["motion"]["jump"].is_number()) {
                            let r = e.robots.iter().find(|r| r.team == team).unwrap();
                            let pos = if team == "red" { [r.x, r.y] } else { [28.-r.x, 15.-r.y] };
                            let lead = HIGH_RUN - dot(sub(pos, a), unit(a, b));
                            assert!(lead >= 0.62, "{model} {team} late diagonal jump at {lead}");
                        }
                        cmd[team]["4"] = route["motion"].clone();
                    }
                    for _ in 0..2 {
                        e.advance(&cmd);
                        if leg == StepsDown {
                            for r in &e.robots {
                                let i = usize::from(r.team == "blue");
                                let x = if i==0 {r.x} else {28.-r.x};
                                if r.grounded && (9.18..9.98).contains(&x) { band[i]=true; }
                                if e.events.iter().any(|ev| ev["robot"]==r.id && ev["type"]=="jump") {
                                    assert!(x>10.13, "{model} {} jumped too late at {x}", r.id);
                                }
                            }
                        }
                        events.extend(e.events.iter().filter(|ev| matches!(ev["type"].as_str(),
                            Some("jump" | "step_climb" | "terrain_buff"))).cloned());
                    }
                    if e.robots.iter().all(|r| r.grounded && r.upright > 0.97 &&
                        dist([r.x, r.y], targets[usize::from(r.team == "blue")]) < 0.3) {
                        break;
                    }
                }
                for r in &e.robots {
                    let target = targets[usize::from(r.team == "blue")];
                    let log: Vec<_> = events.iter().filter(|ev| ev["robot"] == r.id).collect();
                    let info = format!("{model} {} {leg:?} {target:?} at ({:.2},{:.2},{:.2}) {log:?}", r.id, r.x, r.y, r.z);
                    assert!(r.grounded && r.upright > 0.97 && dist([r.x, r.y], target) < 0.3, "{info}");
                    let jumps: Vec<_> = log.iter().filter(|ev| ev["type"] == "jump").map(|ev| n(&ev["strength"])).collect();
                    assert_eq!(jumps, [if matches!(leg, Steps | StepsDown) { 0.25 } else { 0.5 }], "{info}");
                    let rises: Vec<_> = log.iter().filter(|ev| ev["type"] == "step_climb").map(|ev| n(&ev["rise"])).collect();
                    if leg == StepsDown {
                        assert!(rises.is_empty() && band[usize::from(r.team=="blue")], "{info}");
                    } else if leg == Steps {
                        assert!(rises.len() == 1 && (rises[0] - 0.15).abs() < 0.001, "{info}");
                        assert!(log.iter().any(|ev| ev["kind"] == "highland"), "{info}");
                    } else {
                        assert!(rises.is_empty(), "{info}");
                        if leg == FarRoof {
                            assert!(log.iter().any(|ev| ev["kind"] == "tunnel_over"), "{info}");
                        } else {
                            assert!(r.z > 0.30, "{info}");
                        }
                    }
                }
            }
        }
    }

    #[test]
    fn tunnel_fit_uses_the_lowest_roof_and_full_width() {
        let config = rmuc_sim::config();
        let rules = &config.rulebook_2027;
        for id in [2736, 2737, 2738, 2775, 2776] {
            let r = json!({"model_slot":id,"transform_allowed":true});
            let mut d = config.robot_designs[&id.to_string()].clone();
            let fit = tunnel_fit(&r, &d, rules).unwrap();
            assert!(fit.clearance > 0. && fit.width < fit.passage);
            d["folded_height_m"] = json!(0.251);
            assert!(tunnel_fit(&r, &d, rules).is_none());
            d["folded_height_m"] = json!(0.25);
            d["extended_m"][1] = json!(0.801);
            assert!(tunnel_fit(&r, &d, rules).is_none());
            d["extended_m"][1] = json!(0.6);
            d["capabilities"]["tunnel"] = json!(false);
            assert!(tunnel_fit(&r, &d, rules).is_none());
        }
    }

    #[test]
    fn fold_center_yield_reverse_and_restore() {
        let config = rmuc_sim::config();
        for id in [2736, 2737, 2738, 2775, 2776] {
            let mut nav = Nav::default();
            let mut r = json!({"model_slot":id,"id":"red-3","x":0.,"y":0.,
                "transform_allowed":true,"transform_progress":0.9,"heading":0.,"radius":0.25,"grounded":true});
            let fit = tunnel_fit(&r, &config.robot_designs[&id.to_string()], &config.rulebook_2027);
            let dims = fit.unwrap();
            r["y"] = json!((dims.passage - dims.width) * 0.5 + 0.01);
            nav.enter((Tunnel, [0., 0.], [2.35, 0.]), 0.);
            let fold = nav.traverse(&r, 0., fit, &[]).unwrap();
            assert!(yes(&fold["transform"]));
            assert_eq!(point(&fold["move"]), [0.; 2]);
            r["transform_progress"] = json!(1.);
            let center = nav.traverse(&r, 1., fit, &[]).unwrap();
            assert_eq!(n(&center["move"][0]), 0.);
            assert!(n(&center["move"][1]) < 0.);
            r["y"] = json!(0.);
            r["x"] = json!(0.8);
            assert!(n(&nav.traverse(&r, 1.5, fit, &[]).unwrap()["move"][0]) > 0.);
            let front = json!({"id":"red-4","x":1.3,"y":0.,"radius":0.25});
            let wait = nav.traverse(&r, 1.6, fit, &[&front]).unwrap();
            assert!(yes(&wait["brake"]) && yes(&wait["transform"]));
            let retreat = nav.traverse(&r, 5., fit, &[&front]).unwrap();
            assert!(n(&retreat["move"][0]) < 0. && yes(&retreat["transform"]));
            let rear = json!({"id":"red-7","x":0.35,"y":0.,"radius":0.25});
            let stuck = nav.traverse(&r, 10., fit, &[&rear]).unwrap();
            assert!(yes(&stuck["transform"]) && yes(&stuck["brake"]));
            r["x"] = json!(0.02);
            let mut back = nav.traverse(&r, 11., fit, &[]).unwrap();
            assert!(nav.crossing.is_none() && back["transform"] == false);
            assert!(transit_controls(&r, 11., &mut back));
            assert_eq!(back["fire"], false);
        }
    }

    #[test]
    fn a_sentry_marker_cannot_inherit_attack_during_folding_or_recovery() {
        for id in [2775, 2776] {
            let mut r = json!({"model_slot":id,"role":"sentry","heading":1.1,"posture_ready_at":0.});
            for (p, request) in [(0.,true),(0.5,true),(1.,true),(1.,false),(0.2,false)] {
                r["transform_progress"] = json!(p);
                let mut cmd = json!({"fire":true,"pitch":0.4,"posture":"attack"});
                if request { cmd["transform"] = json!(true); }
                assert!(transit_controls(&r, 2., &mut cmd));
                assert_eq!(cmd["fire"], false);
                assert_eq!(cmd["transform"], request);
                assert_eq!(cmd["aim"], r["heading"]);
                assert_eq!(cmd["posture"], "move");
                assert_eq!(n(&cmd["pitch"]), 0.);
            }
            r["transform_progress"] = json!(0.);
            let mut restored = json!({"fire":true});
            assert!(!transit_controls(&r, 3., &mut restored));
            assert_eq!(restored, json!({"fire":true}));
        }
    }

    #[test]
    fn heavy_can_leave_step_edge_before_yaw_settles() {
        let mut nav = Nav::default();
        let a = [10.76, 7.08];
        let b = [8.13, 7.08];
        let mut r = json!({"role":"heavy","grounded":true,"heading":1.44,"x":10.76,"y":7.34});
        nav.enter((Drop, a, b), 0.);
        assert_eq!(point(&nav.traverse(&r, 0., None, &[]).unwrap()["move"]), [0.; 2]);
        r["x"] = json!(10.06);
        let action = nav.traverse(&r, 1., None, &[]).unwrap();
        assert!(point(&action["move"])[0] < 0.);
        assert_eq!(n(&action["heading"]), PI);
        nav.enter((Steps, b, a), 2.);
        assert_eq!(point(&nav.traverse(&r, 2., None, &[]).unwrap()["move"]), [0.; 2]);
    }
}

// A patrol is confined to the mark. Never use the global planner's reversing
// manoeuvre when a vehicle blocks this short leg.
#[derive(Default)]
pub(super) struct Patrol {
    line: Option<[P; 2]>,
    resume: u64,
    progress: u64,
    best: f64,
}
impl Field {
    pub(super) fn patrol_clear(&mut self, a: P, b: P) -> bool {
        let r = self.radius;
        r <= b[0]
            && b[0] <= self.width - r
            && r <= b[1]
            && b[1] <= self.input.height - r
            && self.cost(a, b) < 45.
            && self.clear(a, b, 0, true)
    }
    pub fn arrived(&mut self, r: &V, goal: P) -> bool {
        yes(&r["grounded"]) && dist(xy(r), goal) <= self.radius && self.clear(xy(r), goal, 1, false)
    }
}
impl Patrol {
    pub fn new(f: &mut Field, p: P, tick: u64) -> Self {
        let mut line = None;
        for i in 0..4 {
            let (s, c) = (i as f64 * PI / 4.).sin_cos();
            let a = plus(p, 0.9, [c, s]);
            let b = plus(p, -0.9, [c, s]);
            let safe_a = f.patrol_clear(p, a) && f.patrol_clear(a, p);
            let safe_b = f.patrol_clear(p, b) && f.patrol_clear(b, p);
            if safe_a && safe_b && f.patrol_clear(a, b) && f.patrol_clear(b, a) {
                line = Some([a, b]);
                break;
            }
            if line.is_none() && (safe_a || safe_b) {
                line = Some([if safe_a { a } else { b }, p]);
            }
        }
        Self {
            line,
            resume: tick + 7,
            progress: tick,
            best: f64::INFINITY,
        }
    }
    pub fn movement(&mut self, f: &mut Field, r: &V, tick: u64) -> V {
        let brake = json!({"move":[0.,0.],"brake":true});
        let Some(line) = &mut self.line else {
            return brake;
        };
        if tick < self.resume || !yes(&r["grounded"]) || !yes(&r["powered"]) {
            return brake;
        }
        let start = xy(r);
        let target = line[0];
        let d = dist(start, target);
        if d <= 0.16 {
            line.reverse();
            self.resume = tick + 7;
            self.best = f64::INFINITY;
            return brake;
        }
        if d < self.best - 0.06 {
            self.progress = tick;
            self.best = d;
        }
        if tick - self.progress >= 20 || !f.patrol_clear(start, target) {
            self.line = None;
            return brake;
        }
        let scale = 0.85_f64.min(d * 2.) / (d * n(&r["speed_reference_mps"]));
        json!({"move":sub(target,start).map(|x|x*scale),"brake":false})
    }
}

// Work backwards from a fixed rack or workbench once, then only test
// the start connectors as the carrier moves.
impl Field {
    fn approach_corner(&mut self, start: P, goal: P) -> Option<P> {
        for strict in [true, false] {
            for escape in [1, 2] {
                if self.clear(start, goal, escape + 2, strict) {
                    return Some(goal);
                }
                if !matches!(&self.approach_costs,Some((g,s,_)) if *g==goal&&*s==strict) {
                    let count = self.edges.len();
                    let mut costs = vec![f64::INFINITY; count];
                    let mut done = vec![false; count];
                    for (i, cost) in costs.iter_mut().enumerate() {
                        let p = self.input.nodes[i];
                        if self.clear(goal, p, 2, strict) {
                            *cost = dist(p, goal);
                        }
                    }
                    while let Some(i) = (0..count)
                        .filter(|&i| !done[i] && costs[i].is_finite())
                        .min_by(|&i, &j| costs[i].total_cmp(&costs[j]))
                    {
                        done[i] = true;
                        for &(j, d, _) in &self.edges[i] {
                            costs[j] = costs[j].min(costs[i] + d);
                        }
                    }
                    self.approach_costs = Some((goal, strict, costs));
                }
                let mut options: Vec<_> = self
                    .approach_costs
                    .as_ref()
                    .unwrap()
                    .2
                    .iter()
                    .enumerate()
                    .filter(|(_, d)| d.is_finite())
                    .map(|(i, &d)| (d + dist(start, self.input.nodes[i]), i, d))
                    .collect();
                options.sort_unstable_by(|x, y| x.partial_cmp(y).unwrap());
                let mut best = None;
                let mut limit = f64::INFINITY;
                let mut remaining = f64::INFINITY;
                for (cost, i, d) in options {
                    if cost > limit {
                        break;
                    }
                    let p = self.input.nodes[i];
                    if d >= remaining || !self.clear(start, p, escape, strict) {
                        continue;
                    }
                    if dist(start, p) >= 0.3 {
                        return Some(p);
                    }
                    if best.is_none() {
                        limit = cost + 0.6;
                    }
                    best = Some(p);
                    remaining = d;
                }
                if best.is_some() {
                    return best;
                }
                if !self.inside(start) {
                    break;
                }
            }
        }
        None
    }
    pub fn approach_move(&mut self, r: &V, goal: P, corner:&mut Option<P>) -> P {
        let start = xy(r);
        let speed = len(vel(r));
        if speed > 0.35 && dist(start, goal) < 0.35 + speed * speed / 6. {
            return [0.; 2];
        }
        let Some(p) = self.approach_corner(start, goal) else {
            return [0.; 2];
        };
        if p!=goal {*corner=Some(p);}
        let delta = sub(p, start);
        let d = len(delta);
        if d < 1e-6 {
            return [0.; 2];
        }
        let axis = delta.map(|x| x / d);
        for &bounds in &self.bumps {
            let [x, y] = start;
            let [[l, h], [b, t]] = bounds;
            let away = [x - x.clamp(l, h), y - y.clamp(b, t)];
            let gap = len(away);
            if gap == 0. {
                if p[0] < l || p[0] > h || p[1] < b || p[1] > t {
                    return axis;
                }
                break;
            }
            if intersects(start, plus(start, d.min(0.75), axis), bounds)
                && wrap(axis[1].atan2(axis[0]) - n(&r["heading"])).abs() > PI / 15.
            {
                if gap < self.radius {
                    return away.map(|x| x / gap * 0.6);
                }
                return axis.map(|x| x * 0.02);
            }
        }
        let scale = (d * 2. / n(&r["speed_reference_mps"])).min(1.);
        axis.map(|x| x * scale)
    }
    pub fn climbs(&mut self, p: P, m: P) -> bool {
        let d = len(m);
        if d < 0.05 {
            return false;
        }
        let q = plus(p, 0.55 / d, m);
        self.samples.height(&self.input, q[0], q[1]) - self.samples.height(&self.input, p[0], p[1])
            > 0.06
    }
}
