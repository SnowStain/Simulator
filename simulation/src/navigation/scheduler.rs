//! Match-local scheduling. Observations and routes never cross match boundaries.
use super::traffic::Traffic;
use super::{ground::Ground, heavy::Heavy, routes::*};
use rmuc_sim::{Engine, DT};
use serde_json::{json, Value as V};
use std::collections::HashMap;
use std::time::{Duration, Instant};

enum Controller {
    Ground(Ground),
    Heavy(Box<Heavy>),
}
struct Seat {
    team: String,
    slot: u32,
    controller: Controller,
}
#[derive(Default)]
pub(crate) struct Scheduler {
    court: V,
    rules: V,
    approaches: HashMap<String, Field>,
    seats: Vec<Seat>,
    patrols: HashMap<String, Patrol>,
    fields: HashMap<(String, u64, u64, bool, bool), Field>,
    routes: HashMap<(String, bool), Nav>,
    traffic: Traffic,
    pub(crate) commander: rmuc_sim::uc_command::Commander,
    marked: std::collections::BTreeSet<String>,
    rune: rmuc_sim::RunePlanner,
    deadline: Option<Instant>,
    interval: u64,
    last: Option<u64>,
    vision: V,
    held: V,
    orders: V,
}
fn key(r: &V) -> (String, u64, u64, bool, bool) {
    (
        r["team"].as_str().unwrap().into(),
        r["model_slot"].as_u64().unwrap(),
        n(&r["radius"]).to_bits(),
        r["model_slot"] == 2771 || r["model_slot"] == 2711 || n(&r["step_climb_m"]) >= 0.2,
        yes(&r["transform_allowed"]),
    )
}
fn field_for(court: &V, r: &V, models: &std::collections::BTreeMap<String,V>, rules: &V) -> Field {
    let fit = models.get(&r["model_slot"].to_string())
        .and_then(|model| tunnel_fit(r, model, rules));
    Field::new(court, r, fit)
}
fn seat_view(e:&Engine,team:&str,slot:u32)->V {
    let mut o=e.observation_without_court(team,Some(&[slot]));
    let r=e.robots.iter().find(|a|a.team==team && a.slot==slot).unwrap();
    o["plates"]=e.bot_plates(r);
    o
}
impl Scheduler {
    pub fn setup(&mut self, e: &Engine, q: &V) -> Result<V, String> {
        let interval = q["interval"]
            .as_u64()
            .filter(|&v| v > 0)
            .ok_or("invalid policy interval")?;
        let court = json!(e.court);
        if e.season != 2027 || !yes(&court["field_geometry"]["player_terrain"]) {
            return Err("built-in controllers require 2027 player terrain".into());
        }
        let mut seats = vec![];
        for s in list(&q["seats"]) {
            let robot = e
                .robots
                .iter()
                .find(|r| s["team"] == r.team && s["slot"] == r.slot)
                .ok_or("unknown seat")?;
            let controller = match robot.role.as_str() {
                "sentry" | "infantry" if s["kind"] == "ground" => {
                    Controller::Ground(Ground::default())
                }
                "heavy" if s["kind"] == "heavy" => Controller::Heavy(Box::default()),
                _ => return Err("unsupported seat".into()),
            };
            seats.push(Seat {
                team: robot.team.clone(),
                slot: robot.slot,
                controller,
            });
        }
        let config = rmuc_sim::config();
        // League play has no assembly racks, highways, aerial orders or outposts.
        // Share the same small-court controller with the offline WASM player.
        if e.court.name == rmuc_sim::RMUL_MAP {
            *self = Self {
                // A purchase is a one-tick action. Holding it for the RMUC planning
                // interval would spend the human player's share of the first grant.
                interval: 1, court, seats, orders: q["orders"].clone(),
                held: json!({"red":{},"blue":{}}),
                ..Self::default()
            };
            return Ok(json!({"ready":true,"graph_ms":0}));
        }
        // Build independent graphs in bounded batches before the first live input.
        let build_start = Instant::now();
        let mut fields = HashMap::new();
        let mut approaches = HashMap::new();
        let robots: Vec<_> = seats
            .iter()
            .map(|s| {
                json!(e
                    .robots
                    .iter()
                    .find(|r| r.team == s.team && r.slot == s.slot)
                    .unwrap())
            })
            .collect();
        let mut tasks = Vec::new();
        for r in &robots {
            // 2712 uses the rack graph throughout. 2711 also needs a
            // step graph when the player drive engages after tick zero.
            if r["role"] == "heavy" {
                tasks.push((r, true));
            }
            if r["role"] != "heavy" || key(r).3 {
                tasks.push((r, false));
            }
        }
        let build = |(r, approach): (&V, bool)| {
            if approach {
                Field::approach(&court, r)
            } else {
                field_for(&court, r, &e.robot_models, &config.rulebook_2027)
            }
        };
        let workers = std::thread::available_parallelism().map_or(1, |n| n.get().min(8));
        for group in tasks.chunks(workers) {
            std::thread::scope(|scope| -> Result<(), String> {
                let jobs: Vec<_> = group[1..]
                    .iter()
                    .map(|&task| {
                        std::thread::Builder::new().spawn_scoped(scope, move || build(task))
                    })
                    .collect();
                let mut jobs = jobs.into_iter();
                for (index, &task) in group.iter().enumerate() {
                    let (r, approach) = task;
                    let graph = if index == 0 {
                        build(task)
                    } else if let Some(Ok(job)) = jobs.next() {
                        job.join().map_err(|_| "graph worker failed")?
                    } else {
                        build(task)
                    };
                    if approach {
                        approaches.insert(r["team"].as_str().unwrap().to_owned(), graph);
                    } else {
                        fields.insert(key(r), graph);
                    }
                }
                Ok(())
            })?;
        }
        *self = Self {
            interval,
            commander:rmuc_sim::uc_command::Commander::with_modes(e,&q["modes"]),
            traffic: Traffic::new(&court),
            court,
            rules: config.rulebook_2027,
            fields,
            approaches,
            seats,
            orders: q["orders"].clone(),
            held: json!({"red":{},"blue":{}}),
            ..Self::default()
        };
        Ok(json!({"ready":true,"graph_ms":build_start.elapsed().as_secs_f64()*1000.}))
    }
    fn decide(&mut self, e: &Engine, workers: usize) -> Result<(), String> {
        if self.interval == 0 {
            return Err("built-in scheduler not initialized".into());
        }
        let due = self.last != Some(e.tick)
            && (e.tick % self.interval == 0 || self.commander.needs_response(e));
        if e.court.name == rmuc_sim::RMUL_MAP {
            if due {
                for s in &self.seats {
                    self.held[&s.team][s.slot.to_string()] = e.league_action(&s.team, s.slot);
                }
                self.last = Some(e.tick);
            }
            return Ok(());
        }

        if due {
            // Sample independent cameras from a single immutable tick. Retain
            // ordering so each state transition uses its own observation.
            let sample = |s:&Seat|seat_view(e,&s.team,s.slot);
            let observe = |group: &[Seat]| {
                group
                    .iter()
                    .map(sample)
                    .collect::<Vec<_>>()
            };
            let views = if workers < 2 || self.seats.len() < 4 {
                observe(&self.seats)
            } else if rmuc_sim::DESKTOP_WORKERS {
                rmuc_sim::match_samples(&self.seats, sample)
            } else {
                std::thread::scope(|scope| {
                    let mut groups = self.seats.chunks(self.seats.len().div_ceil(workers));
                    let first = groups.next().unwrap();
                    let jobs: Vec<_> = groups
                        .map(|group| {
                            std::thread::Builder::new().spawn_scoped(scope, move || observe(group))
                        })
                        .collect();
                    let mut views = observe(first);
                    for job in jobs {
                        let Ok(job) = job else {
                            return observe(&self.seats);
                        };
                        views.extend(job.join().expect("observation thread"));
                    }
                    views
                })
            };
            self.commander.plan(e,
                |r| self.seats.iter().any(|s|s.team==r.team && s.slot==r.slot),
                |r| self.marked.contains(&r.id) || self.rune.goal(e,&r.team,r.slot).is_some()
                    || self.seats.iter().any(|s|s.team==r.team && s.slot==r.slot &&
                        matches!(&s.controller, Controller::Ground(g) if g.recovering())));

            for (seat, o) in self.seats.iter_mut().zip(views) {
                let team = seat.team.as_str();
                let slot = seat.slot.to_string();

                let r = list(&o["robots"])
                    .iter()
                    .find(|r| r["slot"] == seat.slot)
                    .ok_or("missing controlled robot")?;
                self.traffic
                    .sample(e, r["id"].as_str().unwrap(), &o["vision"][&slot]["enemies"]);
                self.vision[team][&slot] = o["vision"][&slot]["enemies"].clone();
                let field = if r["role"] != "heavy" || key(r).3 {
                    Some(
                        self.fields
                            .entry(key(r))
                            .or_insert_with(|| field_for(&self.court, r, &e.robot_models, &self.rules)),
                    )
                } else {
                    None
                };
                let design = &e.robot_models[&r["model_slot"].to_string()];
                let actual=e.robots.iter().find(|a|a.team==team && a.slot==seat.slot).unwrap();
                if let Some(stop)=self.commander.blind_action(e,actual) {
                    self.held[team][&slot]=stop;
                    continue;
                }
                self.commander.select_local_target(e,actual,&o["plates"]);
                self.held[team][&slot] = match &mut seat.controller {
                    Controller::Ground(g) => g.decide(
                        field.unwrap(),
                        &o,
                        r,
                        &self.court,
                        &self.rules,
                        design["muzzle_speed_mps"].as_f64().unwrap_or(25.),
                        self.rune.goal(e, team, seat.slot),
                        &self.commander.orders[r["id"].as_str().unwrap()],
                    ),
                    Controller::Heavy(h) => h.decide(
                        r,
                        &o,
                        &self.court,
                        design,
                        &self.rules,
                        field,
                        self.approaches.get_mut(team).unwrap(),
                        &self.commander.orders[r["id"].as_str().unwrap()],
                    ),
                };
                Engine::check_bot_trigger(&mut self.held[team][&slot]);
            }
            self.last = Some(e.tick);
        }
        Ok(())
    }

    pub fn plan(&mut self, e: &Engine, workers: usize) -> Result<V, String> {
        self.decide(e, workers)?;
        let due = self.last == Some(e.tick);
        Ok(
            json!({"due":due,"actions":self.held,"orders":self.orders,"vision":if due{&self.vision}else{&V::Null}}),
        )
    }

    // The host delivers new inputs only. The clock, held policy samples,
    // per-tick steering and final replay command are all owned here.
    pub fn step(&mut self, e: &mut Engine, workers: usize, q: &V) -> Result<(V, V), String> {
        let now = Instant::now();
        if let Some(speed) = q["speed"].as_f64() {
            if ![0.5, 1., 2., 4., 8.].contains(&speed) {
                return Err("unsupported playback speed".into());
            }
            let period = Duration::from_secs_f64(DT / speed);
            let start = self
                .deadline
                .filter(|&d| now.saturating_duration_since(d) < period)
                .unwrap_or(now);
            self.deadline = Some(start + period);
        } else {
            self.deadline = None;
        }
        self.decide(e, workers)?;
        let mut commands = q["commands"].clone();
        for team in ["red", "blue"] {
            let actions = commands[team]
                .as_object_mut()
                .ok_or("missing team commands")?;
            for (slot, action) in self.held[team].as_object().unwrap() {
                if !actions.contains_key(slot) {
                    actions.insert(slot.clone(), action.clone());
                }
            }
            if let Some(orders) = self.orders[team].as_object() {
                for (slot, order) in orders {
                    if !actions.contains_key(slot) {
                        actions.insert(slot.clone(), order.clone());
                    }
                }
            }
        }
        if e.court.name != rmuc_sim::RMUL_MAP {
            self.rune.apply_coordinated(e, &mut commands, &self.commander, |r, on_station| {
                let slot = r.slot.to_string();
                !e.uc_blind(r) && q["commands"][&r.team].get(&slot).is_none()
                    && q["manual"][&r.team].get(&slot).is_none()
                    && !self.marked.contains(&r.id)
                    && (on_station || !self.commander.orders.get(&r.id).is_some_and(|o|
                        o.job=="base" || matches!(o.job,"recover_post"|"intercept")
                            && e.positions.get(&format!("{}_outpost",r.team)).is_some_and(|p|p.controller!=r.team)))
                    && self.seats.iter().any(|s| s.team == r.team && s.slot == r.slot
                        && matches!(&s.controller, Controller::Ground(g) if
                            g.available_for_rune(e.time()) || on_station && g.can_hold_rune(e.time())))
            });
            let assists=self.commander.assists(e,&commands,|r|{
                let slot=r.slot.to_string();
                !e.uc_blind(r) && q["commands"][&r.team].get(&slot).is_none() && q["manual"][&r.team].get(&slot).is_none()
                    && !self.marked.contains(&r.id) && self.rune.goal(e,&r.team,r.slot).is_none()
                    && self.seats.iter().any(|s|s.team==r.team && s.slot==r.slot &&
                        match &s.controller { Controller::Ground(g)=>g.available_for_rune(e.time()),Controller::Heavy(_)=>true })
            });
            self.commander.yield_to_heavy(e, &mut commands, |r| {
                let slot = r.slot.to_string();
                q["commands"][&r.team].get(&slot).is_none() && q["manual"][&r.team].get(&slot).is_none()
                    && self.orders[&r.team].get(&slot).is_none() && !self.marked.contains(&r.id)
                    && self.rune.goal(e,&r.team,r.slot).is_none()
                    && self.seats.iter().any(|s| s.team == r.team && s.slot == r.slot
                        && matches!(&s.controller, Controller::Ground(g) if g.can_yield(e.time())))
            });
            self.traffic.apply(
                e,
                &mut commands,
                &q["manual"],
                &self.orders,
                &q["patrols"],
                self.interval,
                &self.commander,
            );
            for (i,action) in assists {
                let r=&e.robots[i];
                commands[&r.team][r.slot.to_string()]=action;
            }
            for seat in &self.seats {
                let r=e.robots.iter().find(|a|a.team==seat.team && a.slot==seat.slot).unwrap();
                let slot=r.slot.to_string();
                if q["commands"][&r.team].get(&slot).is_none() && q["manual"][&r.team].get(&slot).is_none() {
                    let action=&mut commands[&r.team][&slot];
                    self.commander.confirm_contact(e,r,action);
                    self.commander.artillery_action(e,r,action);
                    self.commander.post_action(e,r,action);
                    self.commander.boost_uphill(e,r,action);
                }
                if let Some(stop)=self.commander.blind_action(e,r) {
                    commands[&r.team][r.slot.to_string()]=stop;
                }
            }
            self.commander.reconcile_spending(e,&mut commands,|r|{
                let slot=r.slot.to_string();
                self.commander.orders.contains_key(&r.id)
                    && q["commands"][&r.team].get(&slot).is_none()
                    && q["manual"][&r.team].get(&slot).is_none()
            });
        }
        e.advance(&commands);
        let frame = e.dynamic_snapshot();
        self.traffic.resources(&frame);
        Ok((frame, commands))
    }

    // Called only for spectator snapshots. Controller waypoints are world
    // coordinates, not the list of all possible destinations in the order.
    pub fn watch_routes(&self,e:&Engine,markers:&std::collections::BTreeMap<String,(V,bool,Option<u64>)>)->V{
        let mut routes=json!({});
        if e.is_rmul(){return routes;}
        for s in &self.seats {
            let Some(r)=e.robots.iter().find(|r|r.team==s.team && r.slot==s.slot
                && r.alive && !r.red_card && r.role!="aerial") else {continue};
            let here=[r.x,r.y];
            let (job,points)=if e.uc_blind(r) {("blind",vec![here])}
            else if let Some((goal,_,_))=markers.get(&r.id) {
                let p=point(goal);
                ("patrol",self.routes.get(&(r.id.clone(),true)).map_or_else(||vec![p],|nav|nav.preview(p)))
            } else if let Some(p)=self.commander.assisting(e,r){("rescue",vec![p])}
            else{match &s.controller {
                Controller::Ground(g)=>g.preview(here),
                Controller::Heavy(h)=>h.preview(here),
            }};
            routes[&r.id]=json!({"job":job,"points":points});
        }
        routes
    }

    // The desktop host owns accepted manual sentry patrols.
    #[allow(dead_code)]
    pub fn set_marked<'a>(&mut self, ids: impl Iterator<Item = &'a String>) {
        self.marked = ids.cloned().collect();
    }

    // Publish first. Use the remaining frame time for the next camera
    // sample, never for speculative physics or manual input.
    pub fn wait(&mut self, e: &Engine, workers: usize) -> Result<(), String> {
        if let Some(deadline) = self.deadline {
            if e.status != "finished" && Instant::now() < deadline {
                self.decide(e, workers)?;
            }
            std::thread::sleep(deadline.saturating_duration_since(Instant::now()));
        }
        Ok(())
    }
    pub fn route(&mut self, e: &Engine, q: &V) -> Result<V, String> {
        let robot = e
            .robots
            .iter()
            .find(|r| q["id"] == r.id)
            .ok_or("unknown robot")?;
        if self.interval == 0 {
            return Err("built-in scheduler not initialized".into());
        }
        let r = json!(robot);
        let field = self
            .fields
            .entry(key(&r))
            .or_insert_with(|| field_for(&self.court, &r, &e.robot_models, &self.rules));
        let nav = self
            .routes
            .entry((robot.id.clone(), yes(&q["commander"])))
            .or_default();
        if yes(&q["reset"]) {
            *nav = Nav::default();
            if yes(&q["commander"]) {
                self.patrols.remove(&robot.id);
            }
        }
        let goal: P = serde_json::from_value(q["goal"].clone()).map_err(|e| e.to_string())?;
        if yes(&q["snap"]) {
            return Ok(
                json!({"goal":field.route(xy(&r),goal,None,true,None).1.last().map(|x|x.0)}),
            );
        }
        if yes(&q["commander"]) {
            if !self.patrols.contains_key(&robot.id)
                && yes(&q["reachable"])
                && nav.crossing.is_none()
                && field.arrived(&r, goal)
            {
                *nav = Nav::default();
                self.patrols
                    .insert(robot.id.clone(), Patrol::new(field, goal, e.tick));
            }
            if let Some(p) = self.patrols.get_mut(&robot.id) {
                let mut motion = p.movement(field, &r, e.tick);
                transit_controls(&r, e.time(), &mut motion);
                return Ok(json!({"patrol":true,"motion":motion}));
            }
        }
        let allies: Vec<_> = e
            .robots
            .iter()
            .filter(|m| m.team == robot.team)
            .map(|m| json!(m))
            .collect();
        let mut motion = nav.drive(
            field,
            &r,
            goal,
            e.time(),
            &allies.iter().collect::<Vec<_>>(),
        );
        transit_controls(&r, e.time(), &mut motion);
        Ok(json!({"motion":motion,"cross":nav.crossing.is_some()}))
    }
}

#[test]
fn expert_socket_adjusts_the_chassis_before_arming_the_column() {
    for (seed,team,other) in [(901,"red","blue"),(914,"blue","red")] {
        let mut e=Engine::new_with_terrain(seed,420.,"rmuc2027",Some([
            (team.into(),vec![rmuc_sim::Deployment{slot:1,model:2711}]),
            (other.into(),vec![rmuc_sim::Deployment{slot:7,model:2771}]),
        ].into()),None,true).unwrap().with_player_mechanisms(false);
        e.set_ai_difficulty(rmuc_sim::AiDifficulty::Infinity);
        let gun=format!("{team}-1");
        let [x,y]=local(&json!(e.court),team,[13.41,6.91]);
        let heading=std::f64::consts::FRAC_PI_4 * if team=="red" {-3.}else{1.};
        e.apply_training_scenario(&json!({"robots":{(&gun):{"x":x,"y":y,"heading":heading}}})).unwrap();
        e.advance(&json!({"player_drive":true,"player_field":true,"red":{},"blue":{}}));
        e.tick=2460;
        e.teams.get_mut(team).unwrap().completed_difficulties=vec![1,2];
        let i=e.robots.iter().position(|r|r.id==gun).unwrap();
        e.robots[i].carried_units=1;
        let mut s=Scheduler::default();
        s.setup(&e,&json!({"interval":2,"seats":[{"team":team,"kind":"heavy","slot":1}],"orders":{}})).unwrap();
        let q=json!({"commands":{"red":{},"blue":{}},"manual":{},"patrols":[]});
        for _ in 0..700 {
            s.step(&mut e,1,&q).unwrap();
            if e.teams[team].completed_difficulties.contains(&3) {break;}
        }
        let core=&e.assemblies[team];
        println!("{team} {seed} {} s {} P {} Q {}",e.time(),core.stage,core.flipped,core.rotation);
        assert!(e.teams[team].completed_difficulties.contains(&3));
        assert_eq!(e.robots[i].launcher,"unlocked");
    }
}

#[test]
fn blocked_first_tread_returns_to_workbench() {
    for (team,other,sign,offset) in [("red","blue",1.,false),("blue","red",-1.,false),("blue","red",-1.,true)] {
        let mut e=Engine::new_with_terrain(42,420.,"rmuc2027",Some([
            (team.into(),vec![rmuc_sim::Deployment{slot:1,model:2711}]),
            (other.into(),vec![rmuc_sim::Deployment{slot:7,model:2771}]),
        ].into()),None,true).unwrap().with_player_mechanisms(false);
        e.set_ai_difficulty(rmuc_sim::AiDifficulty::Infinity);
        let gun=format!("{team}-1");
        let block=format!("{other}-7");
        let pose=|x:f64,y:f64,h:f64|json!({"x":14.+sign*(x-14.),"y":7.5+sign*(y-7.5),
            "heading":if sign>0. {h} else {h+std::f64::consts::PI}});
        // 205.5 s. A disabled 2771 occupies the centre of the lower tread.
        e.apply_training_scenario(&json!({"robots":{
            (&gun):if offset {pose(9.6511,7.8717,0.)} else {pose(9.8415,7.0378,-3.0515)},
            (&block):if offset {pose(6.5,7.5,0.)} else {pose(9.3586,6.8905,0.2136)}
        }})).unwrap();
        e.advance(&json!({"player_drive":true,"player_field":true,"red":{},"blue":{}}));
        e.tick=4110;
        e.teams.get_mut(team).unwrap().completed_difficulties=vec![1,2,3];
        let i=e.robots.iter().position(|r|r.id==gun).unwrap();
        e.robots[i].launcher="unlocked".into();
        if offset {
            e.robots[i].weak=true;
            e.robots[i].hp=45.;
        }
        let dead=e.robots.iter_mut().find(|r|r.id==block).unwrap();
        dead.alive=false;
        dead.hp=0.;
        dead.death_time=205.5;
        dead.respawn_required=35.;
        let mut s=Scheduler::default();
        s.setup(&e,&json!({"interval":2,"seats":[{"team":team,"kind":"heavy","slot":1}],"orders":{}})).unwrap();
        let q=json!({"commands":{"red":{},"blue":{}},"manual":{},"patrols":[]});
        let mut clear=None;
        // Allow the complete 12-second 2711 installation after the drive.
        for k in 1..=640 {
            let (_,a)=s.step(&mut e,1,&q).unwrap();
            let r=&e.robots[i];
            if k%20==1 {println!("{gun} {k} {:.2} {:.2} {:.2} {} {}",r.x,r.y,r.z,r.launcher,a[team]["1"]["move"]);}
            if (r.x-14.)*sign < -5.3 && r.grounded {clear.get_or_insert(k);}
            if offset && clear.is_some() {println!("off axis clear {k}");break;}
            if r.launcher=="installed" {println!("{gun} down {clear:?} installed {k}");break;}
        }
        assert!(clear.is_some_and(|k|k<=100),"{gun} {clear:?}");
        if !offset {assert_eq!(e.robots[i].launcher,"installed");}
    }
}

#[test]
fn empty_heavy_buys_on_the_captured_card() {
    for (team,other,model) in [("red","blue",2711),("blue","red",2712)] {
        let mut e=Engine::new_with_terrain(42,420.,"rmuc2027",Some([
            (team.into(),vec![rmuc_sim::Deployment{slot:1,model}]),
            (other.into(),vec![rmuc_sim::Deployment{slot:7,model:2771}])
        ].into()),None,true).unwrap().with_player_mechanisms(false);
        e.set_ai_difficulty(rmuc_sim::AiDifficulty::Infinity);
        let gun=format!("{team}-1");
        let card=format!("{other}_outpost");
        let [x,y]=local(&json!(e.court),team,[15.58,5.48]);
        e.apply_training_scenario(&json!({"robots":{(&gun):{"x":x,"y":y,"ammo":0}}})).unwrap();
        e.advance(&json!({"player_drive":true,"player_field":true,"red":{},"blue":{}}));
        e.tick=4750;
        let post=e.positions.get_mut(&card).unwrap();
        post.controller=team.into();
        post.control="full".into();
        e.outposts.get_mut(other).unwrap().owner=Some(team.into());
        e.teams.get_mut(team).unwrap().resources=1000.;
        e.teams.get_mut(team).unwrap().completed_difficulties=vec![1,2,3];
        let i=e.robots.iter().position(|r|r.id==gun).unwrap();
        e.robots[i].launcher="installed".into();
        let mut s=Scheduler::default();
        s.setup(&e,&json!({"interval":2,"seats":[{"team":team,"kind":"heavy","slot":1}],"orders":{}})).unwrap();
        let q=json!({"commands":{"red":{},"blue":{}},"manual":{},"patrols":[]});
        for k in 1..=120 {
            let (_,a)=s.step(&mut e,1,&q).unwrap();
            let r=&e.robots[i];
            assert_ne!(a[team]["1"]["buy_ammo"]["remote"],true);
            if r.ammo>0 {
                assert!(r.last_raw_zones.contains(&card));
                println!("{model} local refill at {k} ticks, {} rounds",r.ammo);
                break;
            }
            assert!(k<120,"{model} {:.2},{:.2} {:?}",r.x,r.y,s.watch_routes(&e,&Default::default())[&gun]);
        }
    }
}

#[test]
fn infantry_refills_at_captured_post_and_finishes_without_a_gun() {
    let mut e=Engine::new_with_terrain(42,420.,"rmuc2027",Some([
        ("red".into(),vec![rmuc_sim::Deployment{slot:4,model:305}]),
        ("blue".into(),vec![rmuc_sim::Deployment{slot:4,model:2733},rmuc_sim::Deployment{slot:7,model:2771}])
    ].into()),None,true).unwrap().with_player_mechanisms(false);
    e.set_ai_difficulty(rmuc_sim::AiDifficulty::Infinity);
    e.apply_training_scenario(&json!({"robots":{
        "red-4":{"x":15.5817,"y":5.4753,"heading":2.7063,"ammo":8},
        "blue-4":{"x":9.6624,"y":11.7403,"heading":1.4713,"ammo":41},
        "blue-7":{"x":9.2833,"y":6.8685,"heading":0.1495}
    }})).unwrap();
    e.advance(&json!({"player_drive":true,"player_field":true,"step_base_armor":true,"red":{},"blue":{}}));
    e.tick=4750;
    e.bases.get_mut("blue").unwrap().armor_open=true;
    let post=e.positions.get_mut("blue_outpost").unwrap();
    post.controller="red".into();
    post.control="full".into();
    e.outposts.get_mut("blue").unwrap().owner=Some("red".into());
    e.teams.get_mut("red").unwrap().resources=280.;
    e.teams.get_mut("red").unwrap().control=Some(94);
    // At 237.5 s the first opponent is only 3.85 s from a free revive.
    let returning=e.robots.iter_mut().find(|r|r.id=="blue-4").unwrap();
    returning.alive=false;
    returning.hp=0.;
    returning.death_time=169.625;
    returning.respawn_required=71.69609416800428;
    returning.respawn_progress=67.85;
    let dead=e.robots.iter_mut().find(|r|r.id=="blue-7").unwrap();
    dead.alive=false;
    dead.hp=0.;
    dead.death_time=237.5;
    dead.respawn_required=35.;
    let mut s=Scheduler::default();
    s.setup(&e,&json!({"interval":2,"seats":[{"team":"red","kind":"ground","slot":4}],"orders":{}})).unwrap();
    let q=json!({"commands":{"red":{},"blue":{}},"manual":{},"patrols":[]});
    let mut reload=None;
    let mut contact=false;
    for k in 1..=400 {
        let (_,a)=s.step(&mut e,1,&q).unwrap();
        let r=e.robots.iter().find(|r|r.id=="red-4").unwrap();
        if k%20==1 {println!("{k} {:.2} {:.2} {} {} {}",r.x,r.y,r.ammo,s.commander.orders["red-4"].job,s.watch_routes(&e,&Default::default())["red-4"]);}
        if a["red"]["4"]["buy_ammo"]["remote"]==false && r.ammo>8 && r.last_raw_zones.iter().any(|z|z=="blue_outpost") {reload.get_or_insert(k);}
        contact|=e.zones["blue_base"].occupants.iter().any(|id|id=="red-4");
        if contact && e.events.iter().any(|v|v["type"]=="base_hit" && v["robot"]=="red-4" && n(&v["damage"])>0.) {
            println!("post reload {reload:?} base hit {k}");
            assert!(e.robots.iter().any(|m|m.id=="blue-4" && m.alive));
            assert!(reload.is_some_and(|tick|tick<100));
            return;
        }
    }
    panic!("no base hit, reload {reload:?}, contact {contact}");
}

#[test]
fn siege_pair_leaves_a_blocked_deck_and_hits_together() {
    run_paired_siege(false);
}

#[test]
fn staggered_pair_holds_a_burst_until_both_enter() {
    run_paired_siege(true);
}

#[cfg(test)]
fn run_paired_siege(staggered:bool) {
    // Rebuild the 217 s approach in the seed 42 review with the two
    // stationary wrecks. Mirror it to exercise both downhill directions.
    for (team,other) in [("red","blue"),("blue","red")] {
        let mut e=Engine::new_with_terrain(42,420.,"rmuc2027",Some([
            (team.into(),vec![rmuc_sim::Deployment{slot:1,model:2711},rmuc_sim::Deployment{slot:4,model:305}]),
            (other.into(),vec![rmuc_sim::Deployment{slot:3,model:2735},rmuc_sim::Deployment{slot:7,model:2771}]),
        ].into()),None,true).unwrap().with_player_mechanisms(false);
        e.set_ai_difficulty(rmuc_sim::AiDifficulty::Infinity);
        let gun=format!("{team}-1");
        let wing=format!("{team}-4");
        let card=format!("{other}_base");
        let arena=json!(e.court);
        let pose=|x,y,ammo|{
            let [x,y]=local(&arena,team,[x,y]);
            json!({"x":x,"y":y,"ammo":ammo,"heading":if team=="red" {0.}else{std::f64::consts::PI}})
        };
        e.apply_training_scenario(&json!({"robots":{
            (&gun):if staggered {pose(14.65,5.2,8)}else{pose(16.9857,7.4279,11)},
            (&wing):if staggered {pose(16.65,5.3,16)}else{pose(17.1378,4.5208,33)},
            (format!("{other}-3")):pose(16.7472,6.3945,15),
            (format!("{other}-7")):pose(18.0724,7.8668,0)
        }})).unwrap();
        e.advance(&json!({"player_drive":true,"player_field":true,"step_base_armor":true,"red":{},"blue":{}}));
        e.tick=4340;
        e.bases.get_mut(other).unwrap().armor_open=true;
        let post=e.positions.get_mut(&format!("{other}_outpost")).unwrap();
        post.controller=team.into();
        post.control="full".into();
        e.outposts.get_mut(other).unwrap().owner=Some(team.into());
        e.teams.get_mut(team).unwrap().completed_difficulties=vec![1,2,3];
        e.teams.get_mut(team).unwrap().resources=1000.;
        if staggered {e.teams.get_mut(team).unwrap().resources=0.;}
        for r in &mut e.robots {
            if r.id==gun {
                r.launcher="installed".into();
                r.max_heat=300.;
                r.cooling_rate=100.;
            }
            if r.team==other {
                r.alive=false;
                r.hp=0.;
                r.death_time=217.;
                r.respawn_required=35.;
            }
        }
        let mut s=Scheduler::default();
        s.setup(&e,&json!({"interval":2,"seats":[{"team":team,"kind":"heavy","slot":1},
            {"team":team,"kind":"ground","slot":4}],"orders":{}})).unwrap();
        let q=json!({"commands":{"red":{},"blue":{}},"manual":{},"patrols":[]});
        if staggered {
            // A dry wallet and two short magazines used to trigger a solo
            // rush. Require both vehicles to stay at the post until funded.
            s.commander.plan(&e,|r|r.team==team,|_|false);
            assert_eq!(s.commander.orders[&gun].job,"cover");
            assert_eq!(s.commander.orders[&wing].job,"cover");
            e.teams.get_mut(team).unwrap().resources=1000.;
        }
        let mut together=0;
        let mut damage=[0.;2];
        let mut launched=false;
        for _ in 0..400 {
            let ammo = [&gun,&wing].map(|id|e.robots.iter().find(|r|&r.id==id).unwrap().ammo);
            s.step(&mut e,1,&q).unwrap();
            if !launched && s.commander.orders[&gun].job=="siege" {
                assert!(ammo[0]>=20 && ammo[1]>=100,"short launch {ammo:?}");
                launched=true;
            }
            let occupants=&e.zones[&card].occupants;
            if staggered && together==0 {
                assert!(e.robots.iter().filter(|r|r.team==team).all(|r|r.ammo>0),
                    "{team} ran dry before meeting at {}",e.time());
            }
            if occupants.contains(&gun) && occupants.contains(&wing) {
                together+=1;
                for hit in e.events.iter().filter(|v|v["type"]=="base_hit") {
                    for (i,id) in [&gun,&wing].into_iter().enumerate() {
                        if hit["robot"]==id.as_str() {damage[i]+=n(&hit["damage"]);}
                    }
                }
                if together>=20 && damage.iter().all(|d|*d>0.) {break;}
            }
        }
        println!("{team} joint ticks {together}, damage {damage:?}");
        assert!(launched && together>=20 && damage.iter().all(|d|*d>0.),"{team} {together} {damage:?}");
    }
}

#[test]
fn wipe_at_enemy_post_shoots_upper_armor_before_the_lower_panels_open() {
    let mut e=Engine::new_with_terrain(42,420.,"rmuc2027",Some([
        ("blue".into(),vec![rmuc_sim::Deployment{slot:1,model:2711},rmuc_sim::Deployment{slot:3,model:2735}]),
        ("red".into(),vec![rmuc_sim::Deployment{slot:3,model:305}])
    ].into()),None,true).unwrap();
    e.apply_training_scenario(&json!({"robots":{
        "blue-1":{"x":11.003,"y":9.672,"heading":-2.61,"ammo":9},
        "blue-3":{"x":12.373,"y":9.269,"heading":-2.96,"ammo":25},
        "red-3":{"x":3.2,"y":6.15,"heading":0.}
    }})).unwrap();
    e.advance(&json!({"player_drive":true,"player_field":true,"step_base_armor":true,"red":{},"blue":{}}));
    e.tick=7100;
    e.teams.get_mut("red").unwrap().control=Some(185);
    e.teams.get_mut("blue").unwrap().control=Some(37);
    let post=e.positions.get_mut("red_outpost").unwrap();
    post.controller="blue".into();
    post.control="full".into();
    e.outposts.get_mut("red").unwrap().owner=Some("blue".into());
    let dead=e.robots.iter_mut().find(|r|r.id=="red-3").unwrap();
    dead.alive=false;
    dead.hp=0.;
    dead.death_time=355.;
    dead.respawn_required=30.;
    let gun=e.robots.iter_mut().find(|r|r.id=="blue-1").unwrap();
    gun.launcher="installed".into();
    gun.max_heat=300.;
    gun.cooling_rate=100.;
    gun.aim=-1.352;
    gun.pitch=-0.154;
    let mut s=Scheduler::default();
    s.setup(&e,&json!({"interval":2,"seats":[
        {"team":"blue","kind":"heavy","slot":1},{"team":"blue","kind":"ground","slot":3}
    ],"orders":{}})).unwrap();
    let q=json!({"commands":{"red":{},"blue":{}},"manual":{},"patrols":[]});
    let mut locked=false;
    for k in 0..100 {
        let (_,cmd)=s.step(&mut e,1,&q).unwrap();
        let a=&cmd["blue"]["1"];
        if k==0 {
            assert_eq!(s.commander.orders["blue-1"].job,"siege");
            assert_eq!(s.commander.orders["blue-3"].job,"open");
        }
        let r=e.robots.iter().find(|r|r.id=="blue-1").unwrap();
        if a["fire"]==true && a["plate_lock"]["id"]=="red_base"
            && a["plate_lock"]["face"].as_u64().is_some_and(|face|face>=3)
            && r.last_raw_zones.iter().any(|z|z=="red_central" || z=="red_outpost") {
            locked=true;
        }
        if locked && e.events.iter().any(|v|v["type"]=="base_hit" && v["robot"]=="blue-1" && n(&v["damage"])>0.) {
            assert!(!e.bases["red"].armor_open);
            println!("Upper plate hit at {:.2} s from ({:.2},{:.2})",e.time(),r.x,r.y);
            return;
        }
    }
    panic!("No upper hit from the post, locked={locked}, orders={:?}",s.commander.orders);
}

#[test]
fn loaded_heavy_leaves_captured_post_for_enemy_base(){
    let mut e=Engine::new_with_terrain(42,420.,"rmuc2027",Some([
        ("blue".into(),vec![rmuc_sim::Deployment{slot:1,model:2712},rmuc_sim::Deployment{slot:4,model:305}]),
        ("red".into(),vec![rmuc_sim::Deployment{slot:3,model:2736}])
    ].into()),None,true).unwrap();
    e.apply_training_scenario(&json!({"robots":{
        "blue-1":{"x":10.79,"y":8.25,"heading":3.14,"ammo":61},
        "blue-4":{"x":11.79,"y":9.17,"heading":3.14,"ammo":93},
        "red-3":{"x":24.9,"y":5.75,"heading":0.}
    }})).unwrap();
    e.advance(&json!({"player_drive":true,"player_field":true,"step_base_armor":true,"red":{},"blue":{}}));
    e.tick=6200;
    e.bases.get_mut("red").unwrap().armor_open=true;
    let p=e.positions.get_mut("red_outpost").unwrap();
    p.controller="blue".into();
    p.control="full".into();
    e.outposts.get_mut("red").unwrap().owner=Some("blue".into());
    let i=e.robots.iter().position(|r|r.id=="blue-1").unwrap();
    e.robots[i].launcher="installed".into();
    // Match the installed gun in the 310 s replay, including stage-three heat.
    e.robots[i].max_heat=300.;
    e.robots[i].cooling_rate=100.;
    e.robots[i].max_hp=600.;
    e.robots[i].hp=431.;
    e.robots[i].power_limit=50.;
    e.teams.get_mut("blue").unwrap().completed_difficulties.push(3);
    let mut scheduler=Scheduler::default();
    scheduler.setup(&e,&json!({"interval":2,"seats":[
        {"team":"blue","kind":"heavy","slot":1},{"team":"blue","kind":"ground","slot":4}
    ],"orders":{}})).unwrap();
    let q=json!({"commands":{"red":{},"blue":{}},"manual":{},"patrols":[]});
    let mut damage=0.;
    let mut contact=0;
    let (mut joint,mut escort_damage)=(0,0.);
    for k in 0..400 {
        let (_,cmd)=scheduler.step(&mut e,1,&q).unwrap();
        if k==0 {assert_eq!(scheduler.commander.orders["blue-1"].job,"siege");}
        if e.zones["red_base"].occupants.iter().any(|id|id=="blue-1"){contact+=1;}
        if e.zones["red_base"].occupants.iter().any(|id|id=="blue-4")
            && e.zones["red_base"].occupants.iter().any(|id|id=="blue-1") {
            joint+=1;
            for v in &e.events {if v["type"]=="base_hit" && v["robot"]=="blue-4"{escort_damage+=n(&v["damage"]);}}
        }
        for v in &e.events {if v["type"]=="base_hit" && v["robot"]=="blue-1"{damage+=n(&v["damage"]);}}
        if k%100==0{println!("heavy {k} {:.2},{:.2} {}",e.robots[i].x,e.robots[i].y,cmd["blue"]["1"]);}
    }
    println!("heavy card {contact} frames damage {damage}");
    println!("joint card {joint} frames infantry damage {escort_damage}");
    assert!(contact>10 && damage>0.);
    assert!(joint>0 && escort_damage>0.);
}

#[test]
fn stranded_balance_reclaims_the_home_card() {
    let mut e=Engine::new_with_terrain(306,420.,"rmuc2027",Some([
        ("red".into(),vec![rmuc_sim::Deployment{slot:4,model:305}]),
        ("blue".into(),vec![rmuc_sim::Deployment{slot:3,model:2736}])
    ].into()),None,true).unwrap();
    e.apply_training_scenario(&json!({"robots":{
        "red-4":{"x":11.97,"y":7.30,"heading":0.,"ammo":79},
        "blue-3":{"x":24.9,"y":5.75,"heading":0.}
    }})).unwrap();
    e.advance(&json!({"player_drive":true,"player_field":true,"red":{},"blue":{}}));
    e.tick=1920;
    let p=e.positions.get_mut("red_outpost").unwrap();
    p.controller="blue".into();
    p.control="temporary".into();
    let mut s=Scheduler::default();
    s.setup(&e,&json!({"interval":2,"seats":[{"team":"red","kind":"ground","slot":4}],"orders":{}})).unwrap();
    let q=json!({"commands":{"red":{},"blue":{}},"manual":{},"patrols":[]});
    for k in 0..240 {
        s.step(&mut e,1,&q).unwrap();
        if k==0 {assert_eq!(s.commander.orders["red-4"].job,"recover_post");}
        if e.positions["red_outpost"].controller=="red" {
            println!("reclaimed after {} ticks",k+1);
            return;
        }
    }
    panic!("red-4 did not reclaim in 12 seconds");
}

#[test]
fn assault_drives_off_high_ground_onto_base_and_scores(){
    let mut e=Engine::new_with_terrain(42,420.,"rmuc2027",Some([
        ("red".into(),vec![rmuc_sim::Deployment{slot:3,model:2735},rmuc_sim::Deployment{slot:4,model:2733}]),
        ("blue".into(),vec![rmuc_sim::Deployment{slot:3,model:2736}])
    ].into()),None,true).unwrap();
    e.apply_training_scenario(&json!({"robots":{
        "red-3":{"x":19.85,"y":5.45,"heading":0.,"ammo":100},
        "red-4":{"x":20.05,"y":9.4,"heading":0.,"ammo":100},
        "blue-3":{"x":4.9,"y":5.75,"heading":3.14}
    }})).unwrap();
    e.advance(&json!({"player_drive":true,"player_field":true,"step_base_armor":true,"red":{},"blue":{}}));
    e.tick=5000;
    e.bases.get_mut("blue").unwrap().armor_open=true;
    let p=e.positions.get_mut("blue_outpost").unwrap();
    p.controller="red".into();
    p.control="full".into();
    e.runes.get_mut("red").unwrap().large_chances=0;
    let mut scheduler=Scheduler::default();
    scheduler.setup(&e,&json!({"interval":2,"seats":[
        {"team":"red","kind":"ground","slot":3},{"team":"red","kind":"ground","slot":4}
    ],"orders":{}})).unwrap();
    let q=json!({"commands":{"red":{},"blue":{}},"manual":{},"patrols":[]});
    let mut contact=0;
    let mut damage=0.;
    for _ in 0..400 {
        let _=scheduler.step(&mut e,1,&q).unwrap();
        if e.zones["blue_base"].occupants.iter().any(|id|id=="red-3" || id=="red-4"){
            contact+=1;
            for v in &e.events {if v["type"]=="base_hit" && v["team"]=="red"{damage+=n(&v["damage"]);}}
        }
    }
    println!("card {contact} frames damage {damage}");
    assert!(contact>10 && damage>0.);
}

#[test]
fn counter_push_closes_on_reported_gun_and_hits_it() {
    let mut e=Engine::new_with_terrain(42,420.,"rmuc2027",Some([
        ("red".into(),vec![rmuc_sim::Deployment{slot:3,model:2733},rmuc_sim::Deployment{slot:4,model:2736}]),
        ("blue".into(),vec![rmuc_sim::Deployment{slot:1,model:2711}])
    ].into()),None,true).unwrap();
    e.apply_training_scenario(&json!({"robots":{
        "red-3":{"x":10.2,"y":5.65,"heading":0.,"ammo":100},
        "red-4":{"x":10.2,"y":7.15,"heading":0.,"ammo":100},
        "blue-1":{"x":18.48,"y":4.52,"heading":3.14,"ammo":30}
    }})).unwrap();
    e.advance(&json!({"player_drive":true,"player_field":true,"step_base_armor":true,"red":{},"blue":{}}));
    e.tick=6800;
    let heavy=e.robots.iter_mut().find(|r| r.id=="blue-1").unwrap();
    heavy.launcher="installed".into();
    let hp=heavy.hp;
    let base=&e.bases["red"];
    e.projectiles.push(rmuc_sim::Projectile{
        id:10000,source:"blue-1".into(),team:"blue".into(),role:"heavy".into(),
        x:base.x+3.,y:base.y-0.55,z:2.4,vx:-13.,vy:2.4,vz:-6.,
        remaining:1.,damage:100.,radius:0.02125,deployed:false,
    });
    let mut scheduler=Scheduler::default();
    scheduler.setup(&e,&json!({"interval":2,"seats":[
        {"team":"red","kind":"ground","slot":3},{"team":"red","kind":"ground","slot":4}
    ],"orders":{}})).unwrap();
    let q=json!({"commands":{"red":{},"blue":{}},"manual":{},"patrols":[]});
    // Inject the descending shot between samples. The very first
    // off-cycle observation must change both the order and the action.
    let shell=e.projectiles.pop().unwrap();
    scheduler.plan(&e,1).unwrap();
    assert_ne!(scheduler.commander.orders["red-3"].job,"suppress");
    e.tick+=1;
    e.projectiles.push(shell);
    assert!(scheduler.commander.needs_response(&e));
    let emergency=scheduler.plan(&e,1).unwrap();
    assert_eq!(emergency["due"],true);
    assert_eq!(scheduler.commander.orders["red-3"].job,"suppress");
    assert!(!scheduler.commander.needs_response(&e));
    let mut front=[0_f64;2];
    let mut shots=0;
    for _ in 0..200 {
        let (_,cmd)=scheduler.step(&mut e,1,&q).unwrap();
        for r in e.robots.iter().filter(|r|r.team=="red"){
            let index=(r.slot-3) as usize;
            front[index]=front[index].max(r.x);
            let a=&cmd["red"][r.slot.to_string()];
            if scheduler.commander.orders[&r.id].job=="suppress" {
                assert_ne!(a["plate_lock"]["id"],"blue_outpost");
            }
            if a["plate_lock"]["id"]=="blue-1" && a["fire"]==true {shots+=1;}
            if e.tick<6820 {
                assert_eq!(scheduler.commander.orders[&r.id].job,"suppress");
                assert!(a.get("rune_start").is_none());
            }
        }
        let heavy=e.robots.iter().find(|r|r.id=="blue-1").unwrap();
        if !heavy.alive {break;}
    }
    let damage=hp-e.robots.iter().find(|r|r.id=="blue-1").unwrap().hp;
    assert!(front.iter().all(|&x|x>12.) && shots>0 && damage>0.,
        "counter front {front:?}, firing frames {shots}, hp loss {damage}");
}

#[test]
fn uc_ground_objectives_settle_real_hits_and_reserve() {
    let mut failures=vec![];
    for (job, x, y) in [("raid",19.85,5.45),("raid",20.05,9.4),("fortress",6.571,7.5)] {
        let defend=job=="fortress";
        let mut e=Engine::new_with_terrain(42,420.,"rmuc2027",Some([
            ("red".into(),vec![rmuc_sim::Deployment{slot:3,model:2733}]),
            ("blue".into(),vec![rmuc_sim::Deployment{slot:3,model:2736}])
        ].into()),None,true).unwrap();
        e.apply_training_scenario(&json!({"robots":{
            "red-3":{"x":x,"y":y,"heading":0.,"ammo":if defend {0}else{100}},
            "blue-3":{"x":if defend {8.5}else{4.9},"y":if defend {7.5}else{5.75},"heading":3.14}
        }})).unwrap();
        let post=e.positions.get_mut(if defend {"red_outpost"} else {"blue_outpost"}).unwrap();
        post.control="temporary".into();
        post.controller=if defend {"blue"}else{"red"}.into();
        if !defend {e.bases.get_mut("blue").unwrap().armor_open=true;}
        let mut g=Ground::default();
        let court=json!(e.court);
        let rules=rmuc_sim::config().rulebook_2027;
        let model=&e.robot_models["2733"];
        let speed=model["muzzle_speed_mps"].as_f64().unwrap_or(25.);
        let mut f=field_for(&court,&json!(e.robots.iter().find(|r|r.team=="red").unwrap()),&e.robot_models,&rules);
        let mut c=rmuc_sim::uc_command::Commander::default();
        let mut damage=0.;
        let mut spent=0;
        for k in 0..100 {
            let view=seat_view(&e,"red",3);
            let r=&view["robots"][0];
            c.plan(&e,|r|r.team=="red",|_|false);
            let order=c.orders.get_mut("red-3").unwrap();
            if !defend {
                order.job=job;
                order.fire_target=Some("blue_base".into());
                order.points=if y<7.5 {&[[19.85,5.45]]} else {&[[20.05,9.4]]};
            }
            let a=g.decide(&mut f,&view,r,&court,&rules,speed,None,order);
            if k==40 {println!("state {job} {a} pos {:?} hp {} ammo {}",xy(r),r["hp"],r["ammo"]);}
            let reserve=e.teams["red"].fortress_ammo;
            e.advance(&json!({"player_drive":true,"player_field":true,"step_base_armor":true,"red":{"3":a},"blue":{}}));
            spent+=reserve.saturating_sub(e.teams["red"].fortress_ammo);
            for v in &e.events {
                if v["type"]=="base_hit" && v["robot"]=="red-3" {damage+=n(&v["damage"]);}
            }
        }
        println!("{job} {x} {y}: reserve used {spent}, damage {damage}");
        if !(if defend {spent>0} else {damage>0.}) {failures.push((job,x,y));}
    }
    assert!(failures.is_empty(),"{failures:?}");
}

#[test]
fn balance_holds_spin_until_an_opening_or_low_health() {
    for model in [305,2735] {
        for (own, enemy) in [(1.,1.),(1.,0.2),(0.2,0.2)] {
            let mut e=Engine::new_with_terrain(42,420.,"rmuc2027",Some([
                ("red".into(),vec![rmuc_sim::Deployment{slot:3,model}]),
                ("blue".into(),vec![rmuc_sim::Deployment{slot:3,model:2736}])
            ].into()),None,true).unwrap();
            e.apply_training_scenario(&json!({"robots":{
                "red-3":{"x":4.9,"y":5.75,"heading":0.,"ammo":100},
                "blue-3":{"x":7.9,"y":5.75,"heading":3.14,"ammo":100}
            }})).unwrap();
            for r in &mut e.robots {r.hp=r.max_hp*if r.team=="red"{own}else{enemy};}
            let mut s=Scheduler::default();
            s.setup(&e,&json!({"interval":2,"seats":[{"team":"red","slot":3,"kind":"ground"}],"orders":{}})).unwrap();
            let q=json!({"commands":{"red":{},"blue":{},"player_drive":true},"manual":{},"patrols":[]});
            let mut peak=0_f64;
            for k in 0..20 {
                let (_,cmd)=s.step(&mut e,1,&q).unwrap();
                let a=&cmd["red"]["3"];
                let r=e.robots.iter().find(|r|r.id=="red-3").unwrap();
                peak=peak.max(r.angular_velocity[2].abs());
                if k==0 {
                    println!("{model} hp={own}/{enemy} {a} {:?}",s.commander.orders);
                    if own<0.3 {
                        assert!(a.get("yaw_rate").is_none() && a["heading"].is_number() && len(point(&a["move"]))>0.);
                    } else if enemy<0.3 {
                        assert!(a.get("yaw_rate").is_none() && n(&a["move"][0])>0.5);
                    } else {
                        assert_eq!(a["yaw_boost"],1); assert_eq!(a["power"],200);
                        assert!(n(&a["yaw_rate"])==12. && point(&a["move"])==[0.,0.]);
                    }
                }
                if a.get("yaw_rate").is_some(){assert_eq!(point(&a["move"]),[0.,0.]);}
            }
            if enemy==1. {println!("balance {model} peak={peak:.2} rad/s");assert!(peak>1.,"{model} {peak}");}
        }
    }
}

#[test]
#[ignore = "runs a complete match"]
fn rune_ai_full_match() {
    let mut e = Engine::new_with_terrain(42, 420., "rmuc2027", None, None, true).unwrap();
    let seats: Vec<_> = e.robots.iter().filter(|r| r.role != "aerial").map(|r|
        json!({"team":r.team,"slot":r.slot,"kind":if r.role=="heavy" {"heavy"} else {"ground"}})).collect();
    let mut scheduler = Scheduler::default();
    scheduler.setup(&e, &json!({"interval":2,"seats":seats,"orders":{}})).unwrap();
    let modes = json!({"red":{"6":"ai"},"blue":{"6":"ai"}});
    let mut active = [[0;2];2];
    let mut max_angle = 0.0_f64;
    let yaw = n(&e.court.rune["axis_yaw"]);
    while e.status != "finished" {
        let mut q = json!({"commands":{"red":{},"blue":{}},"manual":{},"patrols":[]});
        if e.tick == 0 {
            q["commands"] = json!({"red":{},"blue":{},"player_drive":true,"player_field":true,
                "player_pickup_lift":true,"step_base_armor":true,"player_armor":"red"});
        }
        e.command_ai_hangars(&modes, &mut q["commands"], &scheduler.commander);
        let (_, actions) = scheduler.step(&mut e, 1, &q).unwrap();
        if e.tick%200==0 && e.time()>=180. {
            for r in e.robots.iter().filter(|r|matches!(r.role.as_str(),"infantry"|"sentry")) {
                if let Some(p)=scheduler.rune.goal(&e,&r.team,r.slot){
                    println!("station {} {} {:.1},{:.1} to {:.1},{:.1} ammo={} hp={} job={}",e.time(),r.id,r.x,r.y,p[0],p[1],r.ammo,r.hp,scheduler.commander.orders[&r.id].job);
                }
            }
        }
        for (index, team) in ["red","blue"].iter().enumerate() {
            let shooters = actions[*team].as_object().unwrap().iter().filter(|(_,a)|
                a["rune_start"] == true || a.get("rune_target").is_some()).collect::<Vec<_>>();
            let operator = scheduler.rune.operator_slot(&e,team);
            assert!(shooters.len() <= 2);
            assert!(shooters.iter().filter(|(_,a)| a["rune_start"]==true).count()<=1);
            if shooters.len()==2 {
                let (_,first)=shooters[0];
                let (_,second)=shooters[1];
                assert!(first.get("rune_target").is_some() && second.get("rune_target").is_some());
                if first["fire"]==true && second["fire"]==true {
                    assert_eq!(e.runes[*team].mode,"large");
                    assert_ne!(first["rune_target"]["arm"],second["rune_target"]["arm"]);
                }
            }
            for (slot,action) in &shooters {
                let r = e.robots.iter().find(|r|r.team==*team && r.slot.to_string()==**slot).unwrap();
                assert!(scheduler.rune.goal(&e,team,r.slot).is_some());
                if operator!=Some(r.slot) {
                    assert_eq!(r.role,"infantry");
                    assert_eq!(action["brake"],true);
                    assert_ne!(action["rune_start"],true);
                    continue;
                }
                let dx=n(&e.court.rune["x"])-r.x;
                let dy=n(&e.court.rune["y"])-r.y;
                let sign=if *team=="red" {1.} else {-1.};
                let angle=(dy*yaw.cos()-dx*yaw.sin()).abs().atan2(sign*(dx*yaw.cos()+dy*yaw.sin())).to_degrees();
                max_angle = max_angle.max(angle);
                assert!(angle<2.1, "{} {}°",r.id,angle);
                if action["rune_start"]==true {
                    println!("{} ({:.3},{:.3}) {:.2}°",r.id,r.x,r.y,angle);
                }
            }
            for event in e.events.iter().filter(|v| v["team"] == *team) {
                if event["type"] == "rune_activated" {
                    active[index][usize::from(event["mode"] == "large")] += 1;
                }
                if matches!(event["type"].as_str(),Some("rune_start"|"rune_reset"|"rune_timeout"|"rune_activated")) {
                    println!("{} {} {:?} {}", e.time(), team, shooters.first().map(|(s,_)|s), event);
                }
            }
        }
    }
    println!("{}s {active:?}, worst angle {max_angle:.3}°",e.time());
    assert!(active.iter().all(|side|side[0] > 0 && side[1] > 0));
}

#[test]
fn paid_revive_is_not_requested_until_two_seconds_after_death() {
    let mut e = Engine::new_with_terrain(42, 420., "rmuc2027", None, None, true).unwrap();
    let mut seats = Vec::new();
    for r in e.robots.iter_mut().filter(|r| r.team == "red" && r.role != "aerial") {
        seats.push(json!({"team":r.team,"slot":r.slot,"kind":if r.role=="heavy" {"heavy"} else {"ground"}}));
        r.alive = false;
        r.death_time = 120.;
        r.respawn_required = 22.;
        r.ammo = 30;
        r.last_raw_zones.clear();
    }
    e.teams.get_mut("red").unwrap().resources = 800.;
    let mut scheduler = Scheduler::default();
    scheduler.setup(&e, &json!({"interval":2,"seats":seats,"orders":{}})).unwrap();
    for (tick, ready) in [(2400, false), (2438, false), (2440, true)] {
        e.tick = tick;
        let plan = scheduler.plan(&e, 1).unwrap();
        let paid:Vec<_>=["1","3","4","7"].into_iter()
            .filter(|slot|plan["actions"]["red"][*slot]["revive"]==true).collect();
        assert_eq!(paid.len(),usize::from(ready),"tick {tick}: {paid:?}");
        if ready {
            assert!(matches!(paid[0],"3"|"4"));
            e.advance(&plan["actions"]);
            assert_eq!(e.robots.iter().filter(|r|r.team=="red" && r.instant_revives>0).count(),1);
            assert!(e.teams["red"].resources<800.);
            e.tick+=1;
            let again=scheduler.plan(&e,1).unwrap();
            assert!(!again["actions"]["red"].as_object().unwrap().values().any(|a|a["revive"]==true));
        }
    }
}

#[test]
#[ignore = "runs a complete match"]
fn ammo_economy_full_match() {
    let mut e = Engine::new_with_terrain(42, 420., "rmuc2027", None, None, true).unwrap();
    let seats: Vec<_> = e.robots.iter().filter(|r| r.role != "aerial").map(|r|
        json!({"team":r.team,"slot":r.slot,"kind":if r.role=="heavy" {"heavy"} else {"ground"}})).collect();
    let mut scheduler = Scheduler::default();
    scheduler.setup(&e, &json!({"interval":2,"seats":seats,"orders":{}})).unwrap();
    let q = json!({"commands":{"red":{},"blue":{},"player_drive":true},"manual":{},"patrols":[]});
    let mut purchases = [0_u64; 2];
    while e.status != "finished" {
        let (frame, actions) = scheduler.step(&mut e, 1, &q).unwrap();
        for event in list(&frame["events"]) {
            if event["type"] == "ammo_purchase" && e.robots.iter().any(|r| r.role == "infantry" && event["robot"] == r.id) {
                purchases[usize::from(yes(&event["remote"]))] += event["amount"].as_u64().unwrap();
            }
        }
        for r in &e.robots {
            if r.role == "sentry" {
                assert!(actions[&r.team][r.slot.to_string()].get("buy_ammo").is_none());
            }
        }
        if e.tick % 1200 == 0 || e.status == "finished" {
            println!("{}s local/remote {purchases:?} red {} blue {} {:?}", e.time(), e.teams["red"].purchased_17, e.teams["blue"].purchased_17,
                e.robots.iter().filter(|r| r.role=="infantry" || r.role=="sentry")
                    .map(|r| (&r.id,r.ammo,r.instant_revives,r.last_shot_time)).collect::<Vec<_>>());
            if e.time() <= 300. {
                assert!(e.teams.values().all(|team| team.purchased_17 < 1000));
            }
        }
    }
}

// CPU wall time of the actual scheduler and simulation, excluding pacing and rendering.
#[cfg(test)]
fn measured_field(tick_limit: u64) {
    let mut e = Engine::new_with_terrain(42, 420., "rmuc2027", None, None, true).unwrap();
    let seats:Vec<_>=e.robots.iter().filter(|r|r.role!="aerial").map(|r|
        json!({"team":r.team,"slot":r.slot,"kind":if r.role=="heavy"{"heavy"}else{"ground"}})).collect();
    let mut scheduler = Scheduler::default();
    scheduler
        .setup(&e, &json!({"interval":2,"seats":seats,"orders":{}}))
        .unwrap();
    let modes = json!({"red":{"6":"ai"},"blue":{"6":"ai"}});
    let workers = std::thread::available_parallelism().map_or(1, |n| (n.get() / 2).clamp(1, 3));
    let roster: Vec<_> = e.robots.iter().map(|r| (&r.id, r.design_slot())).collect();
    println!("FIELD seed=42 workers={workers} roster={roster:?}");
    let mut times = Vec::new();
    let mut peaks = vec![0.; e.robots.len()];
    let mut joints = vec![0; e.robots.len()];
    let started = Instant::now();
    while e.status != "finished" && e.tick < tick_limit {
        let t = Instant::now();
        let mut q = json!({"commands":{"red":{},"blue":{}},"manual":{},"patrols":[]});
        if e.tick == 0 {
            q["commands"] = json!({"red":{},"blue":{},"player_drive":true,"player_field":true,
            "player_pickup_lift":true,"step_base_armor":true,"player_armor":"red"});
        }
        e.command_ai_hangars(&modes, &mut q["commands"], &scheduler.commander);
        let before = e.tick;
        let result = scheduler.step(&mut e, workers, &q).unwrap();
        std::hint::black_box(&result);
        drop(result);
        times.push(t.elapsed().as_secs_f64() * 1000.);
        assert_eq!(e.tick, before + 1);
        for (i, r) in e.robots.iter().enumerate() {
            assert!(
                [r.x, r.y, r.z, r.vx, r.vy, r.vz, r.mass_kg, r.peak_flex_m]
                    .iter()
                    .chain(r.quaternion.iter())
                    .chain(r.angular_velocity.iter())
                    .all(|v| v.is_finite()),
                "{} tick {}",
                r.id,
                e.tick
            );
            assert_eq!(r.self_contacts, 0);
            assert!(r.mechanical_joints > 0, "{}", r.id);
            for d in &r.drones {
                assert!([d.x, d.y, d.z, d.vx, d.vy, d.vz]
                    .iter()
                    .chain(d.quaternion.iter())
                    .all(|v| v.is_finite()));
            }
            peaks[i] = f64::max(peaks[i], r.peak_flex_m);
            joints[i] = joints[i].max(r.mechanical_joints);
        }
        if e.tick == 1 || e.tick % 400 == 0 {
            println!(
                "PROGRESS tick={} seconds={:.2} wall={:.3}",
                e.tick,
                e.time(),
                started.elapsed().as_secs_f64()
            );
        }
    }
    let elapsed = started.elapsed().as_secs_f64();
    times.sort_by(f64::total_cmp);
    let quantile = |p: usize| times[((times.len() * p).div_ceil(100)) - 1];
    println!("RESULT tick={} status={} winner={:?} seconds={:.3} wall={:.3} factor={:.4} mean_ms={:.4} p50={:.4} p95={:.4} p99={:.4} max={:.4} over_budget={}",e.tick,e.status,e.winner,e.time(),elapsed,e.time()/elapsed,elapsed*1000./times.len() as f64,quantile(50),quantile(95),quantile(99),quantile(100),times.iter().filter(|&&t|t>DT*1000.).count());
    println!("JOINTS {joints:?} FLEX {peaks:?}");
    for team in ["red", "blue"] {
        let s = &e.teams[team];
        println!(
            "TEAM {team} kills={} damage={:.2} score={:.2}",
            s.kills, s.attack_damage, s.score
        );
    }
    if tick_limit == u64::MAX {
        assert_eq!(e.status, "finished");
    }
}
#[test]
#[ignore = "unpaced full roster timing"]
fn mechanical_field_opening() {
    measured_field(200)
}
#[test]
#[ignore = "full RMUC 2027 match with both AI rosters"]
fn mechanical_field_match() {
    measured_field(u64::MAX)
}
