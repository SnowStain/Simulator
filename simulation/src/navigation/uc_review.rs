//! Offline full-clock regression. No sleep, physics shortcuts or player files.
use super::{routes::*, Scheduler};
use rmuc_sim::{Deployment, Engine};
use serde_json::json;
use std::collections::BTreeMap;

#[derive(Default, serde::Serialize)]
struct Stats {
    home_ticks: u64,
    away_ticks: u64,
    occupied_ticks: [u64; 2],
    handovers: [u64; 2],
    retained_handovers: [u64; 2],
    pincer_ticks: u64,
    missions: BTreeMap<String, u64>,
    fortress_ticks: u64,
    large_runes: u32,
    interceptions: u32,
    scout_only_ticks: u64,
    lone_deep_ticks: u64,
    paired_deep_ticks: u64,
    paired_advance_ticks: u64,
    dart_times: Vec<f64>,
    dart_hits: u32,
    drone_hits: u32,
    rune_starts: u32,
    rune_finishes: u32,
    rifle_rounds: u32,
    dry_rifle_ticks: u64,
    live_rifle_ticks: u64,
    shared_target_ticks: u64,
    paid_revives: u32,
    free_revives: u32,
    rejected_revives: u32,
    infantry_base_damage:f64,
    heavy_base_damage:f64,
    heavy_outpost_damage:f64,
    heavy_revives:u32,
    base_card_ticks:u64,
    heavy_card_ticks:u64,
    joint_card_ticks:u64,
    joint_infantry_damage:f64,
    joint_heavy_damage:f64,
    rapid_reversals:usize,
    #[serde(skip)]
    goals:BTreeMap<String,(f64,f64,f64,String)>,
    hits: usize,
    damage: f64,
    crossfire: usize,
    crossings: BTreeMap<String, usize>,
    steps: usize,
    jumps: usize,
    #[serde(skip)]
    anchor: [Option<(String, u64)>; 2],
    #[serde(skip)]
    last_loss: [u64; 2],
    #[serde(skip)]
    recent: BTreeMap<String, BTreeMap<String, (u64, P)>>,
}
impl Stats {
    fn sample(&mut self, e: &Engine, team: &str, other: &str) {
        let active = e.robots.iter().filter(|r| r.team==team && r.role!="aerial"
            && r.alive && !r.weak && !r.tipped && !r.red_card);
        let depth = |x:f64| if team=="red" {x} else {e.court.width-x};
        for r in active.clone().filter(|r| r.role=="infantry") {
            self.live_rifle_ticks+=1;
            if r.ammo==0 {self.dry_rifle_ticks+=1;}
        }
        if active.clone().filter(|r|depth(r.x)>=14.).count()>=2 {
            self.paired_advance_ticks+=1;
        }
        if let Some(point)=active.clone().filter(|r|r.role=="infantry" && depth(r.x)>=19.)
            .max_by(|a,b|depth(a.x).total_cmp(&depth(b.x))) {
            if active.clone().any(|r|r.slot!=point.slot && depth(r.x)>=14.
                && (r.x-point.x).hypot(r.y-point.y)<=6.) {
                self.paired_deep_ticks+=1;
            } else { self.lone_deep_ticks+=1; }
        }
        if e.robots.iter().any(|r|r.team==team && e.zones[&format!("{team}_fortress")].occupants.contains(&r.id)) {
            self.fortress_ticks+=1;
        }
        for (i, side) in [team, other].into_iter().enumerate() {
            let p = &e.positions[&format!("{side}_outpost")];
            if p.controller != team {
                self.last_loss[i] = e.tick;
            }
            if p.controller == team && p.control == "full" {
                if i == 0 {
                    self.home_ticks += 1;
                } else {
                    self.away_ticks += 1;
                }
            }
            let mut on = e.robots.iter().filter(|r| {
                r.team == team
                    && r.alive
                    && !r.weak
                    && p.zones.iter().any(|z| e.zones[z].occupants.contains(&r.id))
            });
            if let Some(first) = on.next() {
                self.occupied_ticks[i] += 1;
                if let Some((id, tick)) = &mut self.anchor[i] {
                    if *id == first.id || on.any(|r| r.id == *id) {
                        *tick = e.tick;
                        continue;
                    }
                    if e.tick - *tick <= 100 {
                        self.handovers[i] += 1;
                        if self.last_loss[i] < *tick {
                            self.retained_handovers[i] += 1;
                        }
                    }
                }
                self.anchor[i] = Some((first.id.clone(), e.tick));
            }
        }
        for v in &e.events {
            if v["team"]==team && v["type"]=="respawn" {
                if v["instant"]==true {self.paid_revives+=1;}else{self.free_revives+=1;}
            }
            if v["type"]=="revive_refused" && e.robots.iter().any(|r|r.team==team && v["robot"]==r.id) {
                self.rejected_revives+=1;
                println!("UC_REFUSAL {} {} {} {} {:?}",e.tick,team,v["robot"],v["reason"],e.events);
            }
            if v["team"]==team && v["type"]=="dart_launch" {self.dart_times.push(e.time());}
            if v["team"]==team && v["type"]=="dart_hit" {self.dart_hits+=1;}
            if v["team"]==team && v["type"]=="drone_strike" && v["valid"]==true {self.drone_hits+=1;}
            if v["team"]==team && v["type"]=="rune_start" {self.rune_starts+=1;}
            if v["team"]==team && v["type"]=="rune_activated" {self.rune_finishes+=1;}
            if v["type"]=="ammo_purchase" && e.robots.iter().any(|r|r.team==team && r.role=="infantry" && v["robot"]==r.id) {
                self.rifle_rounds+=v["amount"].as_u64().unwrap() as u32;
            }
            if v["team"]==team && v["type"]=="rune_activated" && v["mode"]=="large" {self.large_runes+=1;}
            if v["team"]==other && v["type"]=="dart_miss" && v["drone"].is_string() {self.interceptions+=1;}
            if v["team"]==team && v["type"]=="base_hit" && e.robots.iter().any(|r|r.role=="infantry" && v["robot"]==r.id) {
                self.infantry_base_damage+=n(&v["damage"]);
            }
            if v["type"] == "hit" && v["team"] == team && n(&v["damage"]) > 0. {
                let Some(target) = e
                    .robots
                    .iter()
                    .find(|r| v["robot"] == r.id && r.team == other)
                else {
                    continue;
                };
                let Some(src) = e
                    .robots
                    .iter()
                    .find(|r| v["source"] == r.id && r.team == team)
                else {
                    continue;
                };
                self.hits += 1;
                self.damage += n(&v["damage"]);
                let d = [src.x - target.x, src.y - target.y];
                let hits = self.recent.entry(target.id.clone()).or_default();
                // Count disjoint pairs within two seconds, >=45 degrees at the victim.
                if hits.iter().any(|(id, (tick, a))| {
                    *id != src.id
                        && e.tick - *tick <= 40
                        && dot(*a, d) <= std::f64::consts::FRAC_1_SQRT_2 * len(*a) * len(d)
                }) {
                    self.crossfire += 1;
                    hits.clear();
                } else {
                    hits.insert(src.id.clone(), (e.tick, d));
                }
            } else if e
                .robots
                .iter()
                .any(|r| r.team == team && v["robot"] == r.id)
            {
                match v["type"].as_str() {
                    Some("jump") => self.jumps += 1,
                    Some("step_climb") => self.steps += 1,
                    Some("terrain_buff") => {
                        *self
                            .crossings
                            .entry(v["kind"].as_str().unwrap().into())
                            .or_default() += 1
                    }
                    _ => {}
                }
            }
        }
    }
}
const A: [u32; 5] = [2711, 2733, 305, 2761, 2771];
const B: [u32; 5] = [2712, 2736, 2737, 2761, 2774];
const C: [u32; 5] = [2711, 2735, 2734, 2761, 2775];
#[cfg(feature="uc-review")]
#[test]
#[ignore = "full Infinity mirror with a 2711 and two balance infantry"]
fn infinity_stair_match() {
    play_levels([2711,305,305,2764,2774],[2711,2735,2733,2761,2771],42,None,
        Some([rmuc_sim::AiDifficulty::Infinity;2]));
}

fn play(red: [u32; 5], blue: [u32; 5], seed: i64, script: Option<&str>) {
    play_levels(red,blue,seed,script,None);
}
fn play_levels(red: [u32; 5], blue: [u32; 5], seed: i64, script: Option<&str>, levels: Option<[rmuc_sim::AiDifficulty;2]>) {
    let start = std::time::Instant::now();
    let teams = [("red", red), ("blue", blue)].map(|(team, models)| {
        (
            team.into(),
            [1, 3, 4, 6, 7]
                .into_iter()
                .zip(models)
                .map(|(slot, model)| Deployment { slot, model })
                .collect(),
        )
    });
    let mut e =
        Engine::new_with_terrain(seed, 420., "rmuc2027", Some(teams.into()), None, true).unwrap();
    e.configure_sentries_2027(None, None).unwrap();
    #[cfg(feature="uc-review")]
    if let Some([a,b])=levels {
        // Match the single-player options default. The other fixtures retain
        // their original setting for the detailed mechanism solver.
        e=e.with_player_mechanisms(false);
        if a==b {e.set_ai_difficulty(a)} else {e.review_ai_pair(a,b)}
    }
    let seats:Vec<_>=e.robots.iter().filter(|r|r.role!="aerial").map(|r|
        json!({"team":r.team,"slot":r.slot,"kind":if r.role=="heavy" {"heavy"} else {"ground"}})).collect();
    let mut s = Scheduler::default();
    s.setup(&e, &json!({"interval":2,"seats":seats,"orders":{}}))
        .unwrap();
    let modes = json!({"red":{"6":"ai"},"blue":{"6":"ai"}});
    let mut stats = [Stats::default(), Stats::default()];
    // In the paired command run only the A lineup receives explicit orders.
    // Leave drone and dart automation identical in both runs.
    let mut switches = vec![];
    while e.status != "finished" {
        let mut q = json!({"commands":{"red":{},"blue":{}},"manual":{},"patrols":[]});
        if e.tick == 0 {
            q["commands"] = json!({"red":{},"blue":{},"player_drive":true,"player_field":true,
                "player_pickup_lift":true,"step_base_armor":true,"player_armor":"red"});
        }
        let switch = script.and_then(|team| {
            let mode = match e.tick {
                20 => "guard",
                1820 => "push",
                3620 => "pincer",
                6020 => "auto",
                _ => return None,
            };
            let request = format!("review-{team}-{}", e.tick);
            q["commands"]["commander"] = json!([{
                "team":team,"slot":6,"request_id":request,"action":{"tactic":mode}
            }]);
            Some((team, mode, request))
        });
        e.command_ai_hangars(&modes, &mut q["commands"], &s.commander);
        let (_, applied)=s.step(&mut e, 1, &q).unwrap();
        if e.tick%20==0 && std::env::var_os("UC_TRACE").is_some() {
            if std::env::var_os("UC_DRIVE_TRACE").is_some() {
                let routes=s.watch_routes(&e,&BTreeMap::new());
                for r in e.robots.iter().filter(|r|r.role!="aerial" && r.alive) {
                    let action=&applied[&r.team][r.slot.to_string()];
                    println!("UC_DRIVE {}",json!([e.time(),r.id,r.x,r.y,r.ammo,
                        s.commander.orders[&r.id].job,routes[&r.id],action["move"],action["brake"],
                        action["buy_ammo"],r.last_raw_zones,e.teams[&r.team].resources]));
                    let bank=&e.teams[&r.team];
                    if r.role=="heavy" {
                        let core=&e.assemblies[&r.team];
                        println!("UC_SERVICE {}",json!([e.time(),r.id,bank.completed_difficulties,
                            core.stage,core.difficulty,core.inserted_units,core.permanent_lock,
                            core.retry_at,r.arm_mode,r.carried_units,r.heading,r.launcher,
                            bank.purchased_17,bank.purchased_42,action]));
                    }
                }
            }
            println!("UC_SCORE {}",json!([seed,red,e.tick,e.teams["red"].control,e.teams["blue"].control]));
            for (team,other) in [("red","blue"), ("blue","red")] {
                let p=&e.positions[&format!("{other}_outpost")];
                let h=&e.positions[&format!("{team}_outpost")];
                let units:Vec<_>=e.robots.iter().filter(|r|r.team==team && r.role!="aerial").map(|r|{
                    let o=&s.commander.orders[&r.id];
                    let a=&applied[team][r.slot.to_string()];
                    json!([r.slot,o.job,r.x,r.y,r.hp,r.ammo,r.launcher,o.fire_target,a["fire"],o.points[0],r.last_shot_time,r.weak,e.uc_blind(r),r.carried_units])
                }).collect();
                println!("UC_TRACE {}",json!([seed,red,team,e.time(),e.bases[other].armor_open,p.controller,p.control,e.outposts[other].hp,h.controller,h.control,units,e.bases[team].hp,e.bases[other].hp]));
            }
        }
        if e.tick==20 {
            let routes=s.watch_routes(&e,&BTreeMap::new());
            assert_eq!(routes.as_object().unwrap().len(),8);
            assert!(routes.as_object().unwrap().values().all(|r|!r["points"].as_array().unwrap().is_empty()));
            println!("UC_ROUTES {routes}");
        }
        if let Some((team, mode, request)) = switch {
            assert!(e.events.iter().any(|v| v["type"] == "commander_applied"
                && v["team"] == team
                && v["kind"] == "tactic"
                && v["request_id"] == request
                && v["mode"] == mode));
            switches.push(json!({"team":team,"mode":mode,"time":e.time()}));
        }
        if let Some(team) = script.filter(|_| matches!(e.tick, 23 | 1823 | 3623 | 6023)) {
            let jobs: BTreeMap<_, _> = e
                .robots
                .iter()
                .filter(|r| r.team == team && r.role != "aerial")
                .map(|r| (r.id.as_str(), s.commander.orders[&r.id].job))
                .collect();
            switches.last_mut().unwrap()["jobs"] = json!(jobs);
        }
        // Measure what a spectator sees, including a seat switching to
        // supplies or rune work independently of the commander's order.
        if e.tick%2==1 {
            let routes=s.watch_routes(&e,&BTreeMap::new());
            for r in e.robots.iter().filter(|r|r.role=="infantry") {
                let side=&mut stats[usize::from(r.team=="blue")];
                let route=&routes[&r.id];
                let Some(goal)=list(&route["points"]).last() else{side.goals.remove(&r.id);continue};
                let x=if r.team=="red" {n(&goal[0])} else {e.court.width-n(&goal[0])};
                let job=route["job"].as_str().unwrap();
                let g=side.goals.entry(r.id.clone()).or_insert((x,0.,e.time(),job.to_owned()));
                let dx=x-g.0;
                if dx.abs()>=3. {
                    if dx*g.1<0. && e.time()-g.2<=2. {
                        side.rapid_reversals+=1;
                        println!("UC_REVERSE {} {} {:.2} {} {:.1} -> {} {:.1} ({:.2}s) order={}",
                            red[0],r.id,e.time(),g.3,g.0,job,x,e.time()-g.2,s.commander.orders[&r.id].job);
                    }
                    *g=(x,dx,e.time(),job.to_owned());
                }
            }
        }
        for (i, team) in ["red", "blue"].into_iter().enumerate() {
            for v in &e.events {
                if v["type"]=="base_hit" && v["robot"]==format!("{team}-1") {
                    stats[i].heavy_base_damage+=n(&v["damage"]);
                }
            }
            let enemies=if team=="red"{"blue"}else{"red"};
            let occupants=&e.zones[&format!("{enemies}_base")].occupants;
            if occupants.iter().any(|id|id.starts_with(team)){stats[i].base_card_ticks+=1;}
            if occupants.contains(&format!("{team}-1")) {
                stats[i].heavy_card_ticks+=1;
                let escorts=|| e.robots.iter().filter(|r|r.team==team && r.role=="infantry" && occupants.contains(&r.id));
                if escorts().next().is_some() {
                    stats[i].joint_card_ticks+=1;
                    for v in &e.events {
                        if v["type"]=="base_hit" && escorts().any(|r|v["robot"]==r.id) {
                            stats[i].joint_infantry_damage+=n(&v["damage"]);
                        }
                        if v["type"]=="base_hit" && v["robot"]==format!("{team}-1") {
                            stats[i].joint_heavy_damage+=n(&v["damage"]);
                        }
                    }
                }
            }
            for v in &e.events {
                if v["type"]=="outpost_hit" && v["robot"]==format!("{team}-1") {
                    stats[i].heavy_outpost_damage+=n(&v["damage"]);
                }
            }
            if let Some(r)=e.robots.iter().find(|r|r.team==team && r.role=="heavy"){
                stats[i].heavy_revives=r.instant_revives as u32;
            }
            let team_orders=||e.robots.iter().filter(|r|r.team==team && r.role!="aerial")
                .map(|r|&s.commander.orders[&r.id]);
            let mut targets=e.robots.iter().filter(|r|r.team==team && r.role=="infantry" && r.alive && r.ammo>0)
                .filter_map(|r|applied[team][r.slot.to_string()]["plate_lock"]["id"].as_str());
            if targets.next().zip(targets.next()).is_some_and(|(a,b)| a==b) {
                stats[i].shared_target_ticks+=1;
            }
            if let Some(id)=team_orders().find(|o|o.scout_focus).and_then(|o|o.focus.as_ref()) {
                if !team_orders().any(|o|o.visible.contains(id)) {stats[i].scout_only_ticks+=1;}
            }
            for r in e.robots.iter().filter(|r|r.team==team && r.role!="aerial" && r.alive) {
                let job=s.commander.orders[&r.id].job;
                *stats[i].missions.entry(job.into()).or_default()+=1;
            }
            let wings = s
                .commander
                .orders
                .iter()
                .filter(|(id, o)| {
                    matches!(o.job, "pin_low" | "pin_high")
                        && e.robots.iter().any(|r| r.id == **id && r.team == team)
                })
                .map(|(id, _)| id)
                .collect::<Vec<_>>();
            assert!(
                wings.len() <= 1,
                "{team} duplicate flank at tick {}: {wings:?}",
                e.tick
            );
            if e.robots.iter().any(|r| r.alive && wings.contains(&&r.id)) {
                stats[i].pincer_ticks += 1;
            }
        }
        if e.tick % 20 == 0 && std::env::var_os("UC_COLLECT").is_some() {
            let samples = [("red","blue"), ("blue","red")].map(|(team,other)| {
                json!([rmuc_sim::uc_command::policy_observations(&e,team,other),
                    e.bases[team].hp - e.bases[other].hp,
                    e.outposts[other].hp, e.outposts[team].hp,
                    e.teams[team].kills, e.teams[other].kills])
            });
            println!("UC_FRAME {}", json!([seed,red,blue,e.tick,samples]));
        }
        stats[0].sample(&e, "red", "blue");
        stats[1].sample(&e, "blue", "red");
        if e.tick % 1200 == 0 {
            println!(
                "progress {seed} {} {}s {:?}",
                red[1],
                e.time(),
                e.robots
                    .iter()
                    .filter(|r| r.role != "aerial")
                    .map(|r| format!("{} {:.1},{:.1} {:.0}hp {}", r.id, r.x, r.y, r.hp, r.ammo))
                    .collect::<Vec<_>>()
            );
        }
        assert!(e.tick <= 8400);
    }
    let sides = ["red", "blue"].map(
        |t| json!({"kills":e.teams[t].kills,"control":e.teams[t].control,"base":e.bases[t].hp}),
    );
    println!(
        "UC_RESULT {}",
        json!({"red":red,"blue":blue,"seed":seed,"levels":levels,"stats":stats,"sides":sides,"switches":switches,
        "winner":e.winner,"reason":e.reason,"ticks":e.tick,"physics_hz":rmuc_sim::PHYSICS_HZ,"wall_s":start.elapsed().as_secs_f64()})
    );
}
macro_rules! match_test {
    ($name:ident,$red:ident,$blue:ident,$seed:literal) => {
        #[test]
        #[ignore = "420s full RMUC match"]
        fn $name() {
            play($red, $blue, $seed, None);
        }
    };
}
// Lineups from the stalled 61-round gun match. Keep a separate
// seed for validation and use the same map mirrored for the return leg.
const D: [u32;5]=[2711,2733,2733,2764,2773];
const E: [u32;5]=[2712,305,305,2761,2771];
match_test!(post_de, D, E, 45);
match_test!(post_ed, E, D, 45);
// Keep both new combinations and seeds out of policy fitting.
const F: [u32;5]=[2712,2735,2737,2764,2773];
const G: [u32;5]=[2711,305,2736,2761,2775];
match_test!(unseen_fg, F, G, 101);
match_test!(unseen_gf, G, F, 101);
match_test!(unseen_fc, F, C, 102);
match_test!(unseen_cf, C, F, 102);
match_test!(round2_da, D, A, 103);
match_test!(round2_ad, A, D, 103);
match_test!(round2_eg, E, G, 104);
match_test!(round2_ge, G, E, 104);
// New rosters and seeds reserved for round two evaluation.
const H: [u32;5]=[2712,2734,305,2764,2774];
const I: [u32;5]=[2711,2737,2735,2761,2773];
const J: [u32;5]=[2712,2733,2736,2761,2775];
match_test!(holdout_hi, H, I, 201);
match_test!(holdout_ih, I, H, 201);
match_test!(holdout_jh, J, H, 202);
match_test!(holdout_hj, H, J, 202);
// Mixed mobility and two different gun/escort combinations, mirrored.
const K: [u32;5]=[2711,2738,305,2764,2775];
const L: [u32;5]=[2712,2735,2736,2761,2774];
match_test!(adaptive_kl, K, L, 301);
match_test!(adaptive_lk, L, K, 301);
const M: [u32;5]=[2712,2738,2734,2764,2771];
const N: [u32;5]=[2711,2736,2733,2761,2773];
const O: [u32;5]=[2711,305,2735,2764,2774];
const PAIRED: [u32;5]=[2712,2737,2738,2761,2775];
const Q: [u32;5]=[2711,2734,2737,2764,2773];
const R: [u32;5]=[2712,2736,305,2761,2771];

// The split is available only in the offline review build. Each return leg
// exchanges sides with the same models, map and seed.
#[cfg(feature="uc-review")]
#[test]
#[ignore = "full 420 s tier comparison driven by scripts/uc_difficulty_review.py"]
fn difficulty_match() {
    let var=|key|std::env::var(key).unwrap();
    let levels=serde_json::from_str(&var("UC_LEVELS")).unwrap();
    let seed=var("UC_SEED").parse().unwrap();
    let index:usize=var("UC_ROSTER").parse().unwrap();
    let choices=[A,E,F,K,H,N,O,Q,L,PAIRED,C,G];
    let red=choices[index];
    let blue=if std::env::var_os("UC_MIXED").is_some() {choices[(index+1)%choices.len()]} else {red};
    play_levels(red,blue,seed,None,Some(levels));
}
match_test!(wave_mn, M, N, 302);
match_test!(wave_nm, N, M, 302);
match_test!(wave_op, O, PAIRED, 303);
match_test!(wave_po, PAIRED, O, 303);
match_test!(wave_qr, Q, R, 304);
match_test!(wave_rq, R, Q, 304);
match_test!(wave_no, N, O, 305);
match_test!(wave_on, O, N, 305);
match_test!(wave_rp, R, PAIRED, 306);
match_test!(wave_pr, PAIRED, R, 306);

#[test]
#[ignore = "isolated commander timing"]
fn command_timing() {
    let mut e=Engine::new_with_terrain(42,420.,"rmuc2027",None,None,true).unwrap();
    #[cfg(feature="uc-review")]
    if let Ok(level) = std::env::var("UC_TIMING_LEVEL") {
        e.set_ai_difficulty(serde_json::from_value(json!(level)).unwrap());
    }
    for r in &mut e.robots {
        r.ammo=100;
        if r.role=="infantry" { r.x=if r.team=="red" {16.} else {12.}; }
    }
    let mut samples=Vec::new();
    for round in 0..31 {
        let mut c=rmuc_sim::uc_command::Commander::default();
        let start=std::time::Instant::now();
        for i in 0..1000 {
            e.tick=2*i;
            c.plan(&e, |_|true, |_|false);
            std::hint::black_box(&c.orders);
        }
        if round>0 { samples.push(start.elapsed().as_nanos()/1000); }
    }
    samples.sort_unstable();
    println!("UC_PLAN_NS median={} p95={}",samples[15],samples[28]);
}
match_test!(ab, A, B, 42);
match_test!(ba, B, A, 42);
match_test!(ac, A, C, 43);
match_test!(ca, C, A, 43);
match_test!(bc, B, C, 44);
match_test!(cb, C, B, 44);

#[test]
#[ignore = "paired 420s RMUC match with tactical orders"]
fn ab_orders() {
    play(A, B, 42, Some("red"));
}
#[test]
#[ignore = "paired 420s RMUC match with tactical orders"]
fn ba_orders() {
    play(B, A, 42, Some("blue"));
}
