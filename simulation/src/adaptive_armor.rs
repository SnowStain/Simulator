//! RMUC 2027 §5.2. Each radar selects from the distribution of incoming shots.
//! Accuracy is sampled separately every ten valid impacts, after scoring that hit.
use super::*;
use std::f64::consts::PI;

type Point = [f64; 2];

#[derive(Default)]
struct Side {
    shots: u64,
    points: Vec<Point>,
    sampled_shots: u64,
    sigma: Option<f64>,
    median_mm: Option<Point>,
    selected_at: Option<f64>,
    accuracy: Option<f64>,
    center: Option<Point>,
    used: u64,
    incoming: Option<Value>,
}

fn median(mut v: Vec<f64>) -> f64 {
    v.sort_unstable_by(f64::total_cmp);
    (v[(v.len() - 1) / 2] + v[v.len() / 2]) / 2.0
}

impl Side {
    fn hit(&mut self, point: Point) {
        self.points.push(point);
        if self.points.len() % 10 != 0 {
            return;
        }
        let axis = |i: usize| median(self.points.iter().map(|p| p[i]).collect());
        let (x, y) = (axis(0), axis(1));
        let sigma = median(
            self.points
                .iter()
                .map(|p| (p[0] - x).hypot(p[1] - y))
                .collect(),
        );
        self.sigma = Some(sigma);
        self.median_mm = Some([x, y]);
        self.sampled_shots = self.shots;
        self.accuracy = if self.shots > 0 && sigma > 0.0 {
            Some(self.points.len() as f64 / self.shots as f64 / sigma).filter(|a| a.is_finite())
        } else {
            None
        };
    }
    fn fraction(&self, other: &Self) -> Option<f64> {
        let (a, b) = (self.accuracy?, other.accuracy?);
        // Equivalent to rho²/(2+rho²), with bounded operands.
        let (a, b) = (a / a.max(b), b / a.max(b));
        Some(a * a / (2.0 * b * b + a * a))
    }
}

pub(super) struct Armor {
    pilot: String,
    sides: [Side; 2],
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Selection {
    center_mm: [u64; 2],
    #[serde(rename = "use")]
    serial: u64,
}

fn idx(team: &str) -> usize {
    usize::from(team == "blue")
}
fn earned(tick: u64) -> u64 {
    tick / (60.0 / DT) as u64
}

impl Armor {
    pub(super) fn incoming(&self, team: &str) -> Option<&Value> {
        self.sides[idx(team)].incoming.as_ref()
    }
    pub(super) fn shot(&mut self, team: &str) {
        self.sides[idx(team)].shots += 1;
    }
    pub(super) fn snapshot(&self, tick: u64) -> Value {
        let side = |i: usize| {
            let s = &self.sides[i];
            json!({"shots":s.shots,"hits":s.points.len(),"sampled_shots":s.sampled_shots,
                   "sigma_mm":s.sigma,"accuracy":s.accuracy,"fraction":s.fraction(&self.sides[1-i]),
                   "center_mm":s.center,"selected_at":s.selected_at,"used":s.used,"available":earned(tick)-s.used,
                   "incoming":s.incoming})
        };
        json!({"pilot":self.pilot,"size_mm":physics::SMALL_ARMOR_MM,"teams":{"red":side(0),"blue":side(1)}})
    }
    #[cfg(test)]
    fn select(&mut self, tick: u64, v: &Value) -> Result<(), &'static str> {
        self.select_for(idx(&self.pilot), tick, v)
    }
    fn select_for(&mut self, i: usize, tick: u64, v: &Value) -> Result<(), &'static str> {
        let req: Selection = serde_json::from_value(v.clone()).map_err(|_| "invalid_selection")?;
        let center = req.center_mm.map(|c| c as f64);
        if center
            .iter()
            .zip(physics::SMALL_ARMOR_MM)
            .any(|(x, limit)| *x > limit)
        {
            return Err("outside_plate");
        }
        let s = &self.sides[i];
        if req.serial != s.used + 1 {
            return Err("stale_use");
        }
        if s.used >= earned(tick) {
            return Err("no_opportunity");
        }
        if s.points.len() < 10 {
            return Err("insufficient_hits");
        }
        if s.fraction(&self.sides[1 - i]).is_none() {
            return Err("undefined_accuracy");
        }
        self.sides[i].center = Some(center);
        self.sides[i].used += 1;
        self.sides[i].selected_at = Some(tick as f64 * DT);
        Ok(())
    }
    pub(super) fn impact(&self, owner: &str, face: usize, point: Point, size: Point) -> Impact {
        let i = idx(owner);
        let side = &self.sides[i];
        let circle = side.center.zip(side.fraction(&self.sides[1 - i]));
        let radius = circle.map(|(_, f)| (size[0] * size[1] * f / PI).sqrt());
        let (region, multiplier) = match side.center.zip(radius) {
            None => ("default", 1.0),
            Some(([x, y], r)) if (point[0] - x).hypot(point[1] - y) <= r => ("reinforced", 0.5),
            Some(_) => ("unreinforced", 1.5),
        };
        Impact {
            point,
            multiplier,
            detail: json!({"owner":owner,"face":face,"point_mm":point,
            "size_mm":size,"center_mm":side.center,"radius_mm":radius,"region":region,"multiplier":multiplier}),
        }
    }
}

pub(super) struct Impact {
    point: Point,
    pub multiplier: f64,
    detail: Value,
}

impl Engine {
    pub(super) fn armor_orders(&mut self, commands: &Value) {
        if self.tick == 0 && self.armor.is_none() {
            if let Some(team @ ("red" | "blue")) = commands["player_armor"].as_str() {
                self.armor = Some(Armor {
                    pilot: team.into(),
                    sides: Default::default(),
                });
            }
        }
    }
    pub(super) fn auto_armor(&mut self, team: &str) -> bool {
        let tick = self.tick + 1;
        let Some(armor) = self.armor.as_mut() else {
            return false;
        };
        let i = idx(team);
        let side = &armor.sides[i];
        if side.used >= earned(tick) || side.points.len() < 10 {
            return false;
        }
        let Some(incoming) = armor.sides[1 - i].median_mm else {
            return false;
        };
        let point = [0, 1].map(|k| incoming[k].round().clamp(0.0, physics::SMALL_ARMOR_MM[k]));
        if side.center == Some(point) {
            return false;
        }
        let selection = json!({"center_mm":point.map(|x|x as u64),"use":side.used+1});
        if armor.select_for(i, tick, &selection).is_ok() {
            self.event(
                "armor_selected",
                json!({"team":team,"selection":selection,"source":"radar"}),
            );
            return true;
        }
        false
    }
    // Only successful projectile detections enter the sample. Keep the exact circle
    // used at impact even when this shot triggers an accuracy update.
    pub(super) fn armor_event(&mut self, kind: &str, mut event: Value, hit: Option<Impact>) {
        if let (Some(armor), Some(hit)) = (&mut self.armor, hit) {
            let i = idx(event["team"].as_str().unwrap());
            armor.sides[i].hit(hit.point);
            armor.sides[1 - i].incoming =
                Some(json!({"tick":self.tick,"kind":kind,"robot":event["robot"],
                "damage":event["damage"],"armor":hit.detail}));
            event["armor"] = hit.detail;
        }
        self.event(kind, event);
    }
}

#[cfg(test)]
#[path = "adaptive_armor_tests.rs"]
mod tests;
