//! Team orders for the 2027 university match. State belongs to one scheduler,
//! never to a replay or to a player's projected frame.
use super::{Engine, Robot};
use serde::Serialize;
use std::collections::BTreeMap;
#[path = "uc_assist.rs"]
mod assist;
#[path = "uc_traction.rs"]
mod traction;
#[path = "uc_counter.rs"]
mod counter;
#[path = "uc_post.rs"]
mod post;
#[path = "uc_local_tree.rs"]
mod local_tree;
#[path = "uc_team_tree.rs"]
mod team_tree;
#[path = "uc_policy.rs"]
mod policy;
pub use policy::observations as policy_observations;
#[path = "uc_formation.rs"]
mod formation;
#[path = "uc_decision.rs"]
mod decision;
#[path = "uc_artillery.rs"]
mod artillery;
#[path = "uc_clash.rs"]
mod clash;
#[path = "uc_revive.rs"]
mod revive;
#[path = "uc_recon.rs"]
mod recon;
#[path = "uc_tempo.rs"]
mod tempo;

type P = [f64; 2];
// Positions are in the team's attacking direction. Look points are world coordinates.
const HOME: &[P] = &[[10.8, 6.25], [10.8, 9.35], [10.8, 7.65]];
const AWAY: &[P] = &[[17.2, 5.65], [17.2, 8.75], [17.2, 7.15]];
const SCREEN: &[P] = &[[12.25, 4.85], [12.2, 10.3], [10.8, 7.5]];
const SUPPORT: &[P] = &[[15.35, 10.1], [16.1, 4.65], [13.85, 4.8]];
// Inside the mirrored enemy base RFID polygon, with two separate
// clear approaches. Cover clears the flank before entering the card.
const SIEGE: &[P] = &[[23.55,6.94],[23.55,8.04]];
// On first RFID contact, bring the cannon closer to the normal of the
// exposed plate. Keep the escort in its own lateral lane.
const GUN_CARD: &[P] = &[[23.05,7.416],[23.05,7.581]];
const GATE: &[P] = &[[19.85,5.45],[20.05,9.4]];
// The three spawn coordinates lie inside the home base card (table 5-21).
const BASE: &[P] = &[[3.85, 7.5], [3.2, 6.15], [3.2, 8.85]];
const FORTRESS: P = [6.571, 7.5];
const OPEN: &[P] = &[[21.429, 7.5]];
const MEMORY: f64 = 4.5;

#[derive(Serialize, Debug)]
pub struct Order {
    pub job: &'static str,
    pub points: &'static [P],
    pub focus: Option<String>,
    pub fire_target: Option<String>,
    /// Maximum pause between bursts on a jointly sighted combat target.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub crossfire_interval: Option<f64>,
    pub watch: Option<P>,
    pub visible: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub pursue: Option<String>,
    pub reserve: u32,
    pub save_for_heavy: bool,
    pub defer_reload: bool,
    /// A fully controlled outpost en route, in the same frame as points.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub refill_at: Option<P>,
    pub captain: Option<u32>,
    #[serde(skip)]
    pub scout_focus: bool,
}
#[derive(Default)]
pub struct Commander {
    sides: [Side; 2],
    pub orders: BTreeMap<String, Order>,
}
#[derive(Default)]
struct Side {
    tempo: tempo::Tempo,
    recon: recon::Recon,
    air_ai: Option<u32>,
    captain: Option<u32>,
    formation: formation::Formation,
    battery: Option<artillery::Battery>,
    clash: clash::Clash,
    counter: Option<counter::Threat>,
    pressure: post::Pressure,
    outlook: policy::Readout,
    artillery_retry: f64,
    defend_base_until:f64,
    last_mode:String,
    base_contested:bool,
    dart_window:bool,
    finisher: Option<(u32,usize)>,
    assault: Option<decision::Assault>,
    sortie: decision::Sortie,
    reload_deadline: Option<f64>,
    breach_until: f64,
    anchor: Option<(u32, f64)>,
    rear_watch: Option<(u32, f64)>,
    assistance: assist::Assistance,
    traction: BTreeMap<u32, traction::Attempt>,
    visible: BTreeMap<u32, Vec<String>>,
    tracks: BTreeMap<String, Track>,
    focus: Option<String>,
    lead: Option<u32>,
    relief: Option<(u32, f64)>,
    lead_until: f64,
    must_finish: bool,
    protect_lead: bool,
    post_pair: Option<(u32,u32)>,
    recapture: Option<u32>,
    progress: [decision::Progress; 2],
    flank: Option<Flank>,
    fort_guard: Option<u32>,
    fort_until: f64,
    raid_retry:f64,
    raid: Option<Raid>,
    regroup: Option<f64>,
    commit_until: f64,
}
#[derive(Clone, Copy)]
struct Flank {
    slot: u32,
    anchor: u32,
    job: &'static str,
    points: &'static [P],
    until: f64,
}
struct Raid {
    slot: u32,
    lane: usize,
    through: bool,
    until: f64,
}
struct Track {
    p: P,
    v: P,
    seen: f64,
    hp: f64,
}
fn pos(r: &Robot) -> P {
    [r.x, r.y]
}
fn distance(a: P, b: P) -> f64 {
    (a[0] - b[0]).hypot(a[1] - b[1])
}
impl Track {
    fn predict(&self, t: f64) -> P {
        // Cap both time and displacement. A lost target cannot coast through
        // half the court, and stale velocity gradually loses its influence.
        let age = t - self.seen;
        let dt = (age + 1.1)
            .min(1.8)
            .min(3. / self.v[0].hypot(self.v[1]).max(0.01))
            * (1. - age / MEMORY).clamp(0., 1.);
        [self.p[0] + self.v[0] * dt, self.p[1] + self.v[1] * dt]
    }
}
impl Commander {
    pub fn with_modes(e: &Engine, modes: &serde_json::Value) -> Self {
        let mut commander = Self::default();
        for (side, team) in commander.sides.iter_mut().zip(["red", "blue"]) {
            // The native host writes "player". Offline formations omit the
            // human seat. Only an explicitly automated hangar may lead there.
            side.air_ai = e
                .robots
                .iter()
                .find(|r| {
                    r.team == team
                        && r.role == "aerial"
                        && (modes.is_null() || modes[team][r.slot.to_string()] == "ai")
                })
                .map(|r| r.slot);
        }
        commander
    }

    // Apply on every physics frame after traffic, rescue, arm and rune inputs.
    // Only the last known contacts or recent armour hits justify spinning.
    pub fn blind_action(&self, e: &Engine, r: &Robot) -> Option<serde_json::Value> {
        if !e.uc_blind(r) {
            return None;
        }
        let side = &self.sides[usize::from(r.team == "blue")];
        let t = e.time();
        let danger = side
            .tracks
            .values()
            .any(|m| t - m.seen < 2. && distance(pos(r), m.p) < 6.)
            || r.armor_hit_times
                .iter()
                .any(|&hit| hit > r.death_time && t - hit < 2.);
        let mut a = serde_json::json!({"move":[0.,0.],"fire":false,"brake":true});
        if r.role != "heavy" && danger && !r.tipped && !r.self_righting && r.transform_progress <= 1e-8 {
            let boost = r.supercap_energy_j > 250.;
            let rate = e.robot_models[&r.design_slot().to_string()]["turret_yaw_rate_rad_s"]
                .as_f64()
                .unwrap();
            a["brake"] = false.into();
            a["yaw_rate"] = if boost || matches!(r.design_slot(), 305 | 2735) {
                12.
            } else {
                (rate * 0.9 * 1.9).min(12.)
            }
            .into();
            if boost {
                a["yaw_boost"] = 1.into();
                a["power"] = 200.into();
            }
        }
        Some(a)
    }

    // Wake only on a new alert. Idle frames reuse the previous orders.
    pub fn needs_response(&self,e:&Engine)->bool {
        if e.is_rmul() || e.season!=2027 {return false;}
        self.sides.iter().zip([("red","blue"),("blue","red")]).any(|(side,(team,other))|{
            let base=&e.positions[&format!("{team}_base")];
            let contested=base.controller!=team || base.active.iter().any(|s|s==other);
            side.last_mode!=e.uc_tactics.get(team).map(String::as_str).unwrap_or("auto")
                || contested && !side.base_contested
                || !side.dart_window && e.uc_dart_window(other)
                || side.counter.is_none() && counter::incoming(e,team,other).is_some()
        })
    }

    pub fn plan(
        &mut self,
        e: &Engine,
        available: impl Fn(&Robot) -> bool,
        reserved: impl Fn(&Robot) -> bool,
    ) {
        self.orders.clear();
        if e.is_rmul() || e.season != 2027 {
            return;
        }
        for (index, (team, other)) in [("red", "blue"), ("blue", "red")].into_iter().enumerate() {
            let side = &mut self.sides[index];
            let friends: Vec<_> = e.robots.iter().filter(|r| r.team == team).collect();
            let mut bots: Vec<_> = friends
                .iter()
                .copied()
                .filter(|r| r.role != "aerial" && available(r))
                .collect();
            let base=&e.positions[&format!("{team}_base")];
            side.base_contested=base.controller!=team || base.active.iter().any(|s|s==other);
            side.dart_window=e.uc_dart_window(other);
            side.last_mode.clear();
            side.last_mode.push_str(e.uc_tactics.get(team).map(String::as_str).unwrap_or("auto"));
            side.observe(e, &friends, other);
            bots.sort_by_key(|r| r.slot);
            let air = friends
                .iter()
                .copied()
                .find(|r| Some(r.slot) == side.air_ai && r.alive && !r.red_card);
            // Keep the acting captain through temporary jobs. If both infantry
            // are players, no ground bot is promoted and local roles continue.
            let captain = air.or_else(|| {
                bots.iter()
                    .copied()
                    .filter(|r| {
                        r.role == "infantry"
                            && r.alive
                            && !r.red_card
                            && !r.tipped
                            && !r.weak
                            && !r.main_offline()
                            && !e.uc_blind(r)
                    })
                    .min_by_key(|r| {
                        (
                            Some(r.slot) != side.captain,
                            reserved(r),
                            r.ammo == 0,
                            r.slot,
                        )
                    })
            });
            side.captain = captain.map(|r| r.slot);
            side.dispatch(e, team, other, &bots, &mut self.orders, &reserved);
            let urgent = side.last_mode != "auto" || side.base_contested || side.dart_window
                || side.counter.is_some() || side.must_finish || side.battery.is_some();
            side.tempo.relay(e, team, &bots, &mut self.orders, |r| urgent || reserved(r));
            for r in &bots {
                let Some(o)=self.orders.get_mut(&r.id) else {continue};
                o.fire_target=side.authorize(e,r,o,other);
            }
            if let Some(level)=e.ai_difficulty(team) {
                if side.battery.is_none() {self.plan_refills(e,team,&bots);}
                self.coordinate_bursts(e,level,&bots);
            }
        }
    }
}
impl Side {
    fn observe(&mut self, e: &Engine, friends: &[&Robot], other: &str) {
        let t = e.time();
        let team = if other == "blue" { "red" } else { "blue" };
        self.check_incoming(e, team, other);
        self.recon.sample(e, other);
        self.visible.clear();
        self.tracks.retain(|_, m| t - m.seen < MEMORY);
        for r in e
            .robots
            .iter()
            .filter(|r| r.team == other && r.role != "aerial")
        {
            // The same camera eligibility, aperture, range and occlusion as observation().
            let mut seen = false;
            for a in friends
                .iter()
                .filter(|a| !e.uc_blind(a) && e.camera_available(a) && e.visible(a, r))
            {
                self.visible.entry(a.slot).or_default().push(r.id.clone());
                seen = true;
            }
            let aerial = self.recon.live(&r.id, t);
            if !seen && !aerial {
                continue;
            }
            if r.role == "heavy" {
                self.observe_gun(e, team, r);
            }
            if !r.alive || r.invulnerable {
                self.tracks.remove(&r.id);
                continue;
            }
            let mut v = [r.vx, r.vy];
            if let Some(old) = self
                .tracks
                .get(&r.id)
                .filter(|m| !aerial && t - m.seen < 0.5)
            {
                for (x, last) in v.iter_mut().zip(old.v) {
                    *x = 0.65 * last + 0.35 * *x;
                }
            }
            self.tracks.insert(
                r.id.clone(),
                Track {
                    p: pos(r),
                    v,
                    seen: t,
                    hp: r.hp / r.max_hp,
                },
            );
        }
    }

    // A team-wide lookout may be beyond this vehicle's firing lane.
    // The commander alone chooses a local threat or an assigned structure.
    fn authorize(&self,e:&Engine,r:&Robot,o:&Order,other:&str)->Option<String>{
        if !r.alive || r.red_card || r.weak || e.uc_blind(r) || o.job=="artillery" {return None}
        if matches!(o.job,"demolish"|"suppress"){return o.focus.clone()}
        let goal=o.points.first().map(|p|if r.team=="red"{*p}else{[e.court.width-p[0],e.court.height-p[1]]}).unwrap_or(pos(r));
        let away=format!("{other}_outpost");
        let p=&e.positions[&away];
        let entering = o.job=="cover" && e.bases[other].armor_open && o.points.first().is_some_and(|p|SIEGE.contains(p));
        let opening=o.job=="open" && self.breach_until>e.time();
        if o.refill_at.is_some() || self.sortie.holding(r) || self.assault.as_ref().is_some_and(|a|a.conserve(r,o)) {
            // Keep local defence available, even when saving the last burst.
            return local_tree::choose(e,r,o,&self.tracks,goal);
        }
        if (matches!(o.job,"raid"|"siege") || entering || opening) && (p.controller!=other || p.control!="full") {
            return Some(format!("{other}_base"));
        }
        if let Some(id)=local_tree::choose(e,r,o,&self.tracks,goal){return Some(id)}
        let home=format!("{}_outpost",r.team);
        match o.job {
            "cover" if e.bases[other].armor_open && (p.controller!=other || p.control!="full")=>Some(format!("{other}_base")),
            "push"|"capture"|"breach"|"support"|"disrupt"|"hold"|"cover" if e.outposts[other].hp>0. && e.outposts[other].owner.as_deref()!=Some(&r.team)=>Some(away),
            "recover_post"|"intercept" if e.outposts[&r.team].owner.as_deref()==Some(other)=>Some(home),
            _=>None,
        }
    }

    fn unavailable(&self, e: &Engine, r: &Robot, paid: Option<u32>) -> Option<&'static str> {
        if r.red_card { Some("offline") }
        else if !r.alive {
            Some(if paid == Some(r.slot) { "revive_paid" }
                else if r.sentry_manual_confirmation && self.air_ai.is_some() { "revive_confirm" }
                else { "revive_free" })
        } else if e.uc_blind(r) { Some("blind") } else { None }
    }

    fn dispatch(
        &mut self,
        e: &Engine,
        team: &str,
        other: &str,
        bots: &[&Robot],
        orders: &mut BTreeMap<String, Order>,
        reserved: &impl Fn(&Robot) -> bool,
    ) {
        let mode = e.uc_tactics.get(team).map(String::as_str).unwrap_or("auto");
        if mode != "guard" && self.counter.is_some() {
            self.assault=None;
            self.sortie=decision::Sortie::default();
            self.counterattack(e, team, bots, orders);
            return;
        }
        let field = decision::Battlefield::assess(self, e, team, other, bots, mode, reserved);
        self.direct(field, orders);
    }
}

fn compare_fit(a: Option<TunnelFit>, b: Option<TunnelFit>, mixed: bool) -> std::cmp::Ordering {
    b.is_some().cmp(&a.is_some()).then_with(|| match (a, b) {
        (Some(x), Some(y)) if mixed => x
            .seconds
            .total_cmp(&y.seconds)
            .then_with(|| y.clearance.total_cmp(&x.clearance)),
        _ => std::cmp::Ordering::Equal,
    })
}
// The rules describe a range of lintel heights. Plan for the lowest one,
// using the width with the chassis aligned, including the side armour.
#[derive(Clone, Copy, Debug)]
pub struct TunnelFit {
    pub seconds: f64,
    pub clearance: f64,
    pub passage: f64,
    pub width: f64,
    pub length: f64,
}
pub fn tunnel_fit(
    allowed: bool,
    model: &serde_json::Value,
    rules: &serde_json::Value,
) -> Option<TunnelFit> {
    if !allowed || model["transform_allowed"] != true || model["capabilities"]["tunnel"] != true {
        return None;
    }
    let geometry = &rules["terrain_geometry"];
    let positive = |v: &serde_json::Value| v.as_f64().filter(|n| n.is_finite() && *n > 0.);
    let mut heights = geometry["tunnel_clearance_m"].as_array()?.iter();
    let mut roof = positive(heights.next()?)?;
    for h in heights {
        roof = roof.min(positive(h)?);
    }
    let passage = positive(&geometry["tunnel_passage_m"])?;
    let width = positive(&model["extended_m"][1])?;
    let length = positive(&model["extended_m"][0])?;
    let seconds = positive(&model["transform_time_s"])?;
    let clearance = roof - positive(&model["folded_height_m"])?;
    (clearance >= 0. && width <= passage).then_some(TunnelFit {
        seconds,
        clearance,
        passage,
        width,
        length,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn court() -> Engine {
        let mut e = Engine::new_with_terrain(42, 420., "rmuc2027", None, None, true).unwrap();
        for r in &mut e.robots {
            r.ammo = 100;
        }
        e
    }
    #[test]
    fn human_commander_delegates_to_one_ai_infantry_until_handoff() {
        let mut e = court();
        let mut c = Commander::with_modes(
            &e,
            &serde_json::json!({"red":{"6":"player"},"blue":{"6":"ai"}}),
        );
        c.plan(&e, |_| true, |_| false);
        assert_eq!(c.orders["blue-3"].captain, Some(6));
        assert_eq!(c.orders["red-7"].captain, Some(3));
        e.robots.iter_mut().find(|r| r.id == "red-3").unwrap().alive = false;
        c.plan(&e, |_| true, |_| false);
        assert_eq!(c.orders["red-7"].captain, Some(4));
        e.robots.iter_mut().find(|r| r.id == "red-3").unwrap().alive = true;
        c.plan(&e, |_| true, |_| false);
        assert_eq!(c.orders["red-7"].captain, Some(4));
        c.plan(&e, |r| r.role != "infantry", |_| false);
        assert_eq!(c.orders["red-7"].captain, None);
    }

    #[test]
    fn scout_alone_reports_an_advance_without_authorizing_fire() {
        let mut e = court();
        e.apply_training_scenario(&serde_json::json!({"robots":{
            "blue-3":{"x":7.9,"y":5.75,"heading":3.14}
        }}))
        .unwrap();
        for r in &mut e.robots {
            if r.role != "aerial" {
                r.fpv_blocked_until = 10.;
            }
            if r.id == "blue-3" {
                r.vx = -1.5;
            }
        }
        let i = e.robots.iter().position(|r| r.id == "red-6").unwrap();
        let d = &mut e.robots[i].drones[0];
        d.state = "flying".into();
        d.grounded = false;
        d.quaternion = [0., 0., 0., 1.];
        [d.x, d.y, d.z] = [4.9, 5.75, 2.];
        let mut c = Commander::with_modes(&e, &serde_json::json!({"red":{"6":"player"}}));
        let plan = |c: &mut Commander, e: &Engine| c.plan(e, |r| r.team == "red", |_| false);
        plan(&mut c, &e);
        assert!(c.orders["red-3"].focus.is_none());
        e.robots[i].drones[0].assignment = Some("scout".into());
        plan(&mut c, &e);
        assert!(c.sides[0].recon.advancing("blue-3", 0.));
        assert_eq!(c.orders["red-7"].job, "intercept");
        assert_eq!(c.orders["red-7"].points, &HOME[..1]);
        assert_eq!(c.orders["red-3"].watch, Some([7.9, 5.75]));
        assert!(c.orders.values().all(|o| o.visible.is_empty()));
        e.robots[i].drones[0].state = "disabled".into();
        e.tick = 92;
        plan(&mut c, &e);
        assert!(c.orders["red-3"].focus.is_none());
    }

    #[test]
    fn scout_sees_occupied_defender_and_opens_other_lane() {
        let mut e = court();
        e.apply_training_scenario(&serde_json::json!({"robots":{
            "blue-3":{"x":19.85,"y":5.45,"heading":0.}
        }}))
        .unwrap();
        for r in &mut e.robots {
            if r.team == "red" && r.role != "aerial" {
                r.aim = std::f64::consts::PI;
            }
            if r.id == "blue-3" {
                r.last_shot_time = 0.;
            }
        }
        let h = e.robots.iter_mut().find(|r| r.id == "red-6").unwrap();
        let d = &mut h.drones[0];
        d.state = "flying".into();
        d.grounded = false;
        d.quaternion = [0., 0., 0., 1.];
        [d.x, d.y, d.z] = [16., 5.45, 2.];
        let mut c = Commander::with_modes(&e, &serde_json::json!({"red":{"6":"ai"}}));
        c.plan(&e, |r| r.team == "red", |_| false);
        assert!(c.sides[0].raid.is_none());
        assert!(c
            .orders
            .values()
            .all(|o| !o.visible.iter().any(|id| id == "blue-3")));
        e.robots
            .iter_mut()
            .find(|r| r.id == "red-6")
            .unwrap()
            .drones[0]
            .assignment = Some("scout".into());
        c.plan(&e, |r| r.team == "red", |_| false);
        assert!(c.sides[0].recon.occupied("blue-3", 0.));
        assert!(c
            .orders
            .values()
            .any(|o| o.job == "bypass" && o.points == &SCREEN[1..2]));
    }

    #[test]
    fn balance_holds_home_and_frees_a_sentry_to_escort() {
        use crate::Deployment;
        let teams = ["red", "blue"].map(|team| {
            (
                team.to_owned(),
                vec![
                    Deployment {
                        slot: 3,
                        model: 2733,
                    },
                    Deployment {
                        slot: 4,
                        model: 305,
                    },
                    Deployment {
                        slot: 7,
                        model: 2771,
                    },
                ],
            )
        });
        let mut e =
            Engine::new_with_terrain(42, 420., "rmuc2027", Some(teams.into()), None, true).unwrap();
        for r in &mut e.robots {
            r.ammo = 100;
            r.x = 10.;
            r.y = 7.;
            r.angular_velocity[2] = 4.;
        }
        let mut side = Side::default();
        side.tracks.insert(
            "blue-3".into(),
            Track {
                p: [15., 7.],
                v: [0.; 2],
                seen: 0.,
                hp: 1.,
            },
        );
        side.visible.insert(4, vec!["blue-3".into()]);
        let bots = e
            .robots
            .iter()
            .filter(|r| r.team == "red")
            .collect::<Vec<_>>();
        let mut orders = BTreeMap::new();
        for _ in 0..2 {
            side.dispatch(&e, "red", "blue", &bots, &mut orders, &|_| false);
            assert_eq!(orders["red-7"].job, "push");
            assert!(orders["red-4"].points.iter().all(|p| p[0] < 14.));
            assert!(orders["red-3"].points[0][0] > 14.);
        }
    }
    #[test]
    fn focus_isolated_weak_target_then_switch_when_removed() {
        for x in [10., 18.] {
            let mut e = court();
            for r in e.robots.iter_mut().filter(|r| r.team == "red") {
                [r.x, r.y] = [x, 7.5];
            }
            let bots = e
                .robots
                .iter()
                .filter(|r| r.team == "red" && r.role != "aerial")
                .collect::<Vec<_>>();
            let mut side = Side::default();
            for (id, y, hp) in [
                ("blue-1", 6., 1.),
                ("blue-3", 6.8, 0.9),
                ("blue-4", 10., 0.22),
            ] {
                side.tracks.insert(
                    id.into(),
                    Track {
                        p: [x, y],
                        v: [0., 0.],
                        seen: 0.,
                        hp,
                    },
                );
            }
            let mut orders = BTreeMap::new();
            side.dispatch(&e, "red", "blue", &bots, &mut orders, &|_| false);
            assert!(orders
                .values()
                .all(|o| o.focus.as_deref() == Some("blue-4")));
            side.tracks.remove("blue-4");
            side.dispatch(&e, "red", "blue", &bots, &mut orders, &|_| false);
            assert!(orders
                .values()
                .all(|o| o.focus.as_deref() == Some("blue-3")));
        }
    }

    #[test]
    fn raid_uses_uncovered_side_then_breaks_defense_before_firing() {
        for team in ["red", "blue"] {
            let other = if team == "red" { "blue" } else { "red" };
            let mut e = court();
            let local = |[x, y]: P| {
                if team == "red" {
                    [x, y]
                } else {
                    [28. - x, 15. - y]
                }
            };
            for r in e.robots.iter_mut().filter(|r| r.team == team) {
                [r.x, r.y] = local([8., 6.]);
            }
            let mut side = Side::default();
            let mut orders = BTreeMap::new();
            let dispatch = |s: &mut Side, e: &Engine, o: &mut BTreeMap<String, Order>| {
                let bots = e
                    .robots
                    .iter()
                    .filter(|r| r.team == team && r.role != "aerial")
                    .collect::<Vec<_>>();
                s.dispatch(e, team, other, &bots, o, &|_| false);
            };
            for (k, p) in [[10., 5.], [6., 7.], [7., 8.]].into_iter().enumerate() {
                side.tracks.insert(
                    k.to_string(),
                    Track {
                        p: local(p),
                        v: [0.; 2],
                        seen: 0.,
                        hp: 1.,
                    },
                );
            }
            let post = format!("{other}_outpost");
            let away = e.positions.get_mut(&post).unwrap();
            away.controller = other.into();
            away.control = "full".into();
            dispatch(&mut side, &e, &mut orders);
            let mut runners = orders.iter().filter(|(_, v)| v.job == "bypass");
            let (id, run) = runners.next().unwrap();
            assert!(runners.next().is_none() && run.points[0][1] > 7.5);
            let id = id.clone();
            let r = e.robots.iter_mut().find(|r| r.id == id).unwrap();
            [r.x, r.y] = local(run.points[0]);
            dispatch(&mut side, &e, &mut orders);
            assert_eq!(orders[&id].job, "breach");
            e.positions.get_mut(&post).unwrap().control = "temporary".into();
            e.bases.get_mut(other).unwrap().armor_open = true;
            dispatch(&mut side, &e, &mut orders);
            // Open armour alone must never send a lone infantry into the base.
            assert_eq!(orders[&id].job, "breach");
            let partner = orders
                .iter()
                .find(|(_, o)| o.job == "push")
                .unwrap()
                .0
                .clone();
            for r in &mut e.robots {
                if r.id == id {
                    [r.x, r.y] = local([17.2, 8.75]);
                }
                if r.id == partner {
                    [r.x, r.y] = local([16.5, 7.15]);
                }
            }
            dispatch(&mut side, &e, &mut orders);
            assert_eq!(orders[&id].job, "raid");
            assert_eq!(orders[&partner].job, "cover");
            e.robots.iter_mut().find(|r| r.id == partner).unwrap().alive = false;
            dispatch(&mut side, &e, &mut orders);
            assert_eq!(orders[&id].job, "recover_post");
            assert!(orders[&id].points.iter().all(|p| p[0] < 14.));
            e.uc_tactics.insert(team.into(), "guard".into());
            dispatch(&mut side, &e, &mut orders);
            assert!(side.raid.is_none());
        }
    }

    #[test]
    fn pressure_cannot_split_a_waiting_pair_at_thirteen_metres() {
        let mut e=court();
        let mut side=Side::default();
        let mut orders=BTreeMap::new();
        for k in 0..80 {
            e.tick=k*2;
            for r in &mut e.robots {
                if r.team=="red" {
                    [r.x,r.y]=if r.slot==3 {[5.,7.]} else {[if k%2==0 {12.95}else{13.05},7.]};
                }
            }
            let bots:Vec<_>=e.robots.iter().filter(|r|r.team=="red" && r.role=="infantry").collect();
            side.dispatch(&e,"red","blue",&bots,&mut orders,&|_|false);
            for id in ["red-3","red-4"] {
                assert_eq!(orders[id].job,"regroup","tick {} {id}",e.tick);
                assert!(orders[id].points[0][0]<14.);
            }
        }
    }

    #[test]
    fn stowed_bays_do_not_block_a_siege_but_a_working_arm_does() {
        let lineups=Some([("red".into(),vec![crate::Deployment{slot:1,model:2712},crate::Deployment{slot:7,model:2774}]),
            ("blue".into(),vec![crate::Deployment{slot:3,model:2733}])].into());
        let mut e=Engine::new_with_terrain(202,420.,"rmuc2027",lineups,None,true).unwrap();
        e.advance(&serde_json::json!({"red":{},"blue":{},"player_field":true,"player_drive":true}));
        e.tick=8100;
        e.bases.get_mut("blue").unwrap().armor_open=true;
        let away=e.positions.get_mut("blue_outpost").unwrap();
        away.controller="blue".into();
        away.control="temporary".into();
        let i=e.robots.iter().position(|r|r.id=="red-1").unwrap();
        let ids=crate::resource_2027::seats("red");
        let h=&mut e.robots[i];
        h.dual_cargo.as_mut().unwrap().bays=[Some(ids[0].instance),Some(ids[1].instance)];
        h.sync_bays();
        h.launcher="installed".into();
        h.ammo=14;
        [h.x,h.y]=[10.8,9.1];
        let wing=e.robots.iter_mut().find(|r|r.id=="red-7").unwrap();
        [wing.x,wing.y]=[18.7,1.4];
        wing.ammo=191;
        let mut c=Commander::default();
        let plan=|c:&mut Commander,e:&Engine|c.plan(e,|r|r.team=="red",|_|false);
        plan(&mut c,&e);
        assert_eq!(c.orders["red-1"].job,"siege");
        let mut a=serde_json::json!({});
        c.post_action(&e,&e.robots[i],&mut a);
        assert_eq!(a["track_launcher"],true);
        let mut crossing=serde_json::json!({"heading":std::f64::consts::FRAC_PI_2,
            "track_launcher":false,"fire":false});
        let drive=crossing.clone();
        c.post_action(&e,&e.robots[i],&mut crossing);
        assert_eq!(crossing,drive);
        assert_eq!(a["fire"],false);
        assert_eq!(e.robots[i].carried_units,2);
        e.robots[i].dual_cargo.as_mut().unwrap().extension=0.1;
        plan(&mut c,&e);
        assert_ne!(c.orders["red-1"].job,"siege");
        let cargo=e.robots[i].dual_cargo.as_mut().unwrap();
        cargo.extension=0.;
        cargo.unload(false);
        plan(&mut c,&e);
        assert_ne!(c.orders["red-1"].job,"siege");
    }

    #[test]
    fn a_forward_wing_can_call_the_loaded_gun_from_home() {
        let mut e=court();
        e.bases.get_mut("blue").unwrap().armor_open=true;
        let away=e.positions.get_mut("blue_outpost").unwrap();
        away.controller="red".into();
        away.control="full".into();
        for r in &mut e.robots {
            if r.id=="red-1" {
                r.launcher="installed".into();
                r.ammo=14;
                r.x=10.8;
            } else if r.id=="red-4" {r.x=18.7;}
        }
        let mut side=Side::default();
        let mut orders=BTreeMap::new();
        let bots:Vec<_>=e.robots.iter().filter(|r|r.team=="red" && matches!(r.slot,1|4)).collect();
        side.dispatch(&e,"red","blue",&bots,&mut orders,&|_|false);
        assert_eq!(orders["red-1"].job,"siege");
        assert_eq!(orders["red-4"].job,"cover");
        assert_ne!(orders["red-1"].points,orders["red-4"].points);
    }

    #[test]
    fn siege_keeps_its_lane_until_protection_returns() {
        let mut e=court();
        let mut side=Side::default();
        let mut orders=BTreeMap::new();
        e.bases.get_mut("blue").unwrap().armor_open=true;
        for (k,(control,depth,ammo,expected)) in [
            ("full",14.,6,true),("temporary",12.,2,true),("full",12.,1,false)
        ].into_iter().enumerate() {
            let away=e.positions.get_mut("blue_outpost").unwrap();
            away.controller=if k==0 {"red"} else {"blue"}.into();
            away.control=control.into();
            for r in &mut e.robots {
                if r.id=="red-1" {
                    r.launcher="installed".into();
                    r.ammo=ammo;
                    r.x=depth;
                } else if r.id=="red-4" {r.x=14.;}
            }
            let bots:Vec<_>=e.robots.iter().filter(|r|r.team=="red" && matches!(r.slot,1|4)).collect();
            side.dispatch(&e,"red","blue",&bots,&mut orders,&|_|false);
            assert_eq!(side.finisher.is_some(),expected);
            if expected {assert_eq!(orders["red-1"].job,"siege");}
        }
    }

    #[test]
    fn a_split_pair_cannot_launch_by_oscillating_across_the_old_cutoff() {
        for team in ["red", "blue"] {
            let other = if team == "red" { "blue" } else { "red" };
            let mut e = court();
            let mut side = Side::default();
            let mut orders = BTreeMap::new();
            let local = |[x, y]: P| if team == "red" { [x, y] } else { [28.-x, 15.-y] };
            let mut plan = |tick, front, rear| {
                e.tick = tick;
                for r in &mut e.robots {
                    [r.x,r.y] = local(match r.slot {
                        3 => [front, 6.5],
                        4 => [rear, 6.5],
                        _ => HOME[1],
                    });
                }
                let bots: Vec<_> = e.robots.iter().filter(|r| r.team==team && r.role!="aerial").collect();
                // A valid pincer opportunity cannot take the wing out of regroup.
                side.tracks.insert("contact".into(), Track {
                    p:local([13.,7.5]), v:[0.;2], seen:e.time(), hp:1.,
                });
                side.dispatch(&e,team,other,&bots,&mut orders,&|_|false);
                [3,4].map(|slot| {
                    let order = &orders[&format!("{team}-{slot}")];
                    (order.job, order.points[0])
                })
            };
            let rally = plan(0,16.1,9.);
            assert!(rally.iter().all(|(job,p)| *job=="regroup" && p[0]<14.));
            for k in 1..100 {
                assert_eq!(plan(k*2, if k%2==0 {16.1} else {15.9}, 9.), rally);
            }
            assert_eq!(plan(200,12.,10.), rally);
            assert_eq!(plan(210,12.,10.), rally);
            let advance = plan(214,12.,10.);
            assert!(advance.iter().all(|(job,_)| *job!="regroup"));
            assert!(advance.iter().any(|(_,p)| p[0]>14.));
        }
    }

    #[test]
    fn a_contested_home_card_does_not_split_a_rune_rally() {
        let mut e = court();
        e.tick = 4000;
        e.runes.get_mut("red").unwrap().large_chances = 1;
        let mut side = Side::default();
        let mut orders = BTreeMap::new();
        for k in 0..30 {
            e.tick += 2;
            let home = e.positions.get_mut("red_outpost").unwrap();
            home.controller = "red".into();
            home.control = if k%2==0 {"full"} else {"temporary"}.into();
            let bots: Vec<_> = e.robots.iter().filter(|r| r.team=="red" && r.role!="aerial").collect();
            side.dispatch(&e,"red","blue",&bots,&mut orders,&|_|false);
            for id in ["red-3", "red-4"] {
                assert_eq!(orders[id].job,"rally");
                assert!(orders[id].points[0][0] < 14.);
            }
        }
    }

    #[test]
    fn fortress_has_one_defender_and_large_rune_releases_wave() {
        let mut e = court();
        e.tick = 4000;
        e.positions.get_mut("red_outpost").unwrap().controller = "blue".into();
        let mut c = Commander::default();
        let plan = |c: &mut Commander, e: &Engine| c.plan(e, |r| r.team == "red", |_| false);
        plan(&mut c, &e);
        assert_eq!(c.orders.values().filter(|o| o.job == "fortress").count(), 1);
        let defender = c
            .orders
            .iter()
            .find(|(_, o)| o.job == "fortress")
            .unwrap()
            .0
            .clone();
        e.zones
            .get_mut("red_fortress")
            .unwrap()
            .occupants
            .push(defender.clone());
        e.teams.get_mut("red").unwrap().fortress_ammo = 50;
        e.robots.iter_mut().find(|r| r.id == defender).unwrap().ammo = 0;
        plan(&mut c, &e);
        assert_eq!(c.orders[&defender].reserve, 50);
        assert_eq!(c.orders[&defender].job, "fortress");
        e.robots.iter_mut().find(|r| r.id == defender).unwrap().ammo = 100;
        let home = e.positions.get_mut("red_outpost").unwrap();
        home.controller = "red".into();
        home.control = "full".into();
        e.uc_tactics.insert("red".into(), "push".into());
        e.runes.get_mut("red").unwrap().large_chances = 1;
        plan(&mut c, &e);
        assert!(!c
            .orders
            .values()
            .any(|o| matches!(o.job, "fortress" | "push" | "siege")));
        assert!(c.orders.values().any(|o| o.job == "rally"));
        e.tick += 410;
        plan(&mut c, &e);
        assert!(!c.orders.values().any(|o| o.job == "rally"));
        let rune = e.runes.get_mut("red").unwrap();
        rune.status = "active".into();
        rune.mode = "large".into();
        rune.active_until = 250.;
        plan(&mut c, &e);
        assert!(c.orders.values().any(|o| matches!(o.job, "push" | "siege")));
    }

    #[test]
    fn only_camera_contacts_are_remembered_and_they_expire() {
        let mut e = court();
        e.apply_training_scenario(&serde_json::json!({"robots":{
            "red-3":{"x":4.9,"y":5.75,"heading":0.},
            "blue-3":{"x":6.5,"y":5.75,"heading":3.14}
        }}))
        .unwrap();
        for r in &mut e.robots {
            if r.id != "red-3" {
                r.fpv_blocked_until = 10.;
            }
            if r.id == "blue-3" {
                r.vx = 2.;
            }
        }
        let mut c = Commander::default();
        c.plan(&e, |_| true, |_| false);
        assert!(c.orders["red-3"].visible.iter().any(|id| id == "blue-3"));
        assert!(c.orders["red-4"].visible.is_empty());
        assert_eq!(c.orders["red-4"].focus.as_deref(), Some("blue-3"));
        assert!(c.orders["red-4"].watch.unwrap()[0] > 6.5);
        assert!(c.orders["blue-4"].focus.is_none());
        for r in &mut e.robots {
            r.fpv_blocked_until = 10.;
            if r.id == "blue-3" {
                r.x = 22.;
                r.alive = false;
            }
        }
        e.tick = 20;
        c.plan(&e, |_| true, |_| false);
        assert!(c.orders["red-3"].visible.is_empty());
        assert!(c.orders["red-4"].watch.unwrap()[0] < 10.);
        e.tick = 90;
        c.plan(&e, |_| true, |_| false);
        assert!(c.orders["red-4"].watch.is_none());
    }

    #[test]
    fn a_wing_flanks_opposite_the_guard_and_yields_to_relief() {
        for team in ["red", "blue"] {
            let other = if team == "red" { "blue" } else { "red" };
            let mut e = court();
            let local = |p: P| {
                if team == "red" {
                    p
                } else {
                    [e.court.width - p[0], e.court.height - p[1]]
                }
            };
            for r in e.robots.iter_mut().filter(|r| r.team == team) {
                [r.x, r.y] = local(match r.slot {
                    7 => HOME[1],
                    3 => AWAY[1],
                    _ => SCREEN[0],
                });
                r.weak = false;
                r.tipped = false;
            }
            let mut side = Side::default();
            side.tracks.insert(
                format!("{other}-3"),
                Track {
                    p: local([13., 7.5]),
                    v: [0., 0.],
                    hp: 0.6,
                    seen: 0.,
                },
            );
            let mut orders = BTreeMap::new();
            let bots = || {
                e.robots
                    .iter()
                    .filter(|r| r.team == team && r.role != "aerial")
                    .collect::<Vec<_>>()
            };
            side.dispatch(&e, team, other, &bots(), &mut orders, &|_| false);
            let flank = orders
                .values()
                .find(|o| o.job == "pin_low")
                .expect("wing opposite high guard");
            assert!(flank.points.iter().all(|p| p[1] < 7.5));
            assert!(orders
                .values()
                .any(|o| o.job == "capture" && o.focus == flank.focus));
            side.dispatch(&e, team, other, &bots(), &mut orders, &|r| r.slot == 7);
            assert!(orders
                .values()
                .all(|o| o.job != "pin_low" && o.job != "pin_high"));
            assert!(orders
                .iter()
                .any(|(id, o)| id != &format!("{team}-7") && o.job == "intercept"));
            e.uc_tactics.insert(team.into(), "pincer".into());
            let robots: Vec<_> = e
                .robots
                .iter()
                .filter(|r| r.team == team && r.role != "aerial")
                .collect();
            for busy in [3, 4] {
                side.dispatch(&e, team, other, &robots, &mut orders, &|r| r.slot == busy);
                let wings: Vec<_> = orders
                    .iter()
                    .filter(|(_, o)| matches!(o.job, "pin_low" | "pin_high"))
                    .collect();
                assert_eq!(wings.len(), 1);
                assert_eq!(wings[0].0, &format!("{team}-{}", 7 - busy));
                assert_eq!(wings[0].1.job, "pin_low");
            }
            side.dispatch(&e, team, other, &robots, &mut orders, &|r| r.slot != 3);
            assert!(orders
                .values()
                .all(|o| !matches!(o.job, "pin_low" | "pin_high")));
        }
    }

    #[test]
    fn only_the_command_seat_changes_its_team_plan() {
        let mut e = court();
        let send = |e: &mut Engine, slot: u32, mode: &str, id: &str| {
            e.advance(
                &serde_json::json!({"red":{},"blue":{},"commander":[{"team":"red","request_id":id,
                "slot":slot,"action":{"tactic":mode}}]}),
            );
        };
        send(&mut e, 7, "push", "sentry");
        send(&mut e, 6, "invalid", "unknown");
        assert!(e.uc_tactics.is_empty());
        send(&mut e, 6, "guard", "one");
        send(&mut e, 6, "push", "one");
        assert_eq!(e.uc_tactics["red"], "guard");
        assert!(!e.uc_tactics.contains_key("blue"));
        let mut c = Commander::default();
        c.plan(&e, |r| r.team == "red", |_| false);
        assert!(c.orders.values().any(|o| o.job == "relieve"));
        send(&mut e, 6, "push", "two");
        c.plan(&e, |r| r.team == "red", |_| false);
        assert!(c.orders.values().any(|o| o.job == "push"));
        c.plan(&e, |r| r.id == "red-4", |_| false);
        assert_eq!(c.orders.len(), 1);
        assert!(c.orders.contains_key("red-4"));
    }

    #[test]
    fn point_infantry_uses_fold_time_then_clearance_in_a_mixed_roster() {
        use crate::Deployment;
        for (third, fourth, point) in [
            // Both take 0.8 s. The 2736 now has the lower folded roof.
            (2736, 2737, 3),
            (2737, 2736, 4),
            (2738, 2737, 3),
            (2737, 2738, 4),
            (305, 2736, 4),
            (2736, 2736, 3),
            (2733, 2734, 3),
        ] {
            let teams = ["red", "blue"].map(|team| {
                (
                    team.to_owned(),
                    vec![
                        Deployment {
                            slot: 3,
                            model: third,
                        },
                        Deployment {
                            slot: 4,
                            model: fourth,
                        },
                    ],
                )
            });
            let mut e =
                Engine::new_with_terrain(42, 420., "rmuc2027", Some(teams.into()), None, true)
                    .unwrap();
            for r in &mut e.robots {
                r.ammo = 100;
            }
            let mut c = Commander::default();
            c.plan(&e, |_| true, |_| false);
            for team in ["red", "blue"] {
                assert_eq!(
                    c.orders[&format!("{team}-{point}")].job,
                    "capture",
                    "{third}/{fourth}"
                );
            }
        }
    }
}
