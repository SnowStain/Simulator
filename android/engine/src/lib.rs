//! One engine and one reusable message buffer per dedicated Web Worker.
use rmuc_sim::Engine;
use serde_json::{json, Value};
use std::cell::RefCell;

#[path = "../../../simulation/src/player/intel.rs"]
#[allow(dead_code)]
mod intel;

struct Training {
    engine: Engine,
    guide: bool,
    rune: rmuc_sim::RunePlanner,
    commander: rmuc_sim::uc_command::Commander,
    court: Value,
    wave: Value,
    seat: Option<(String, u32)>,
    modes: Value,
}

thread_local! {
    static ENGINE: RefCell<Option<Training>> = const { RefCell::new(None) };
    static BYTES: RefCell<Vec<u8>> = const { RefCell::new(Vec::new()) };
}

#[no_mangle]
pub extern "C" fn prepare(len: usize) -> *mut u8 {
    BYTES.with(|bytes| {
        let mut buf = bytes.borrow_mut();
        buf.resize(len, 0);
        buf.as_mut_ptr()
    })
}

// Attach instructions only for the next policy sample. The worker consumes
// them before it posts a frame to the UI or saves a training replay.
fn orders(engine:&Engine, modes:&Value, busy:&Value, rune:&rmuc_sim::RunePlanner, commander:&mut rmuc_sim::uc_command::Commander, frame:&mut Value) {
    if engine.is_rmul() || engine.status=="finished" || engine.tick%2!=0 && !commander.needs_response(engine) {return;}
    commander.plan(engine,|r|modes[&r.team][r.slot.to_string()]=="ai",
        |r|busy[&r.id]==true || rune.goal(engine,&r.team,r.slot).is_some());
    let mut orders=serde_json::Map::new();
    for r in &engine.robots {
        if modes[&r.team][r.slot.to_string()]=="ai" && commander.orders.contains_key(&r.id) {
            let plates=engine.bot_plates(r);
            commander.select_local_target(engine,r,&plates);
            let mut order=json!(commander.orders[&r.id]);
            order["plates"]=plates;
            orders.insert(r.id.clone(),order);
        }
    }
    frame["uc_orders"]=Value::Object(orders);
}

fn run(state: &mut Option<Training>, mut request: Value) -> Result<Value, String> {
    if request["op"] == "init" {
        let lineups = serde_json::from_value(request["lineups"].clone()).map_err(|e| e.to_string())?;
        let mut engine = Engine::new_for_round(
            request["seed"].as_i64().ok_or("seed must be i64")?,
            request["duration"].as_f64().ok_or("duration required")?,
            request["map"].as_str().ok_or("map required")?,
            Some(lineups), None, true, request.get("rmul_series"),
        )?.with_player_mechanisms(request["detailed_mechanisms"] == true);
        engine.configure_gimbals(&request["skins"]);
        engine.configure_private_armor(&request["private_armor"])?;
        engine.configure_private_mounts(&request["private_mounts"])?;
        engine.configure_sentries_2027(request.get("sentry_modes"), None)?;
        if !engine.is_rmul() && engine.season == 2027 && request["guide"] != true {
            if let Some(raw) = request.get("ai_difficulty") {
                engine.set_team_difficulty(rmuc_sim::TeamDifficulty::parse(raw)?);
            }
        }
        let mut frame = engine.snapshot();
        if let (Some(red),Some(blue)) = (engine.ai_difficulty("red"),engine.ai_difficulty("blue")) {
            frame["ai_difficulty"] = rmuc_sim::TeamDifficulty {red,blue}.value();
            frame["ai_difficulty_version"] = json!(rmuc_sim::AI_DIFFICULTY_VERSION);
        }
        let mut commander=rmuc_sim::uc_command::Commander::with_modes(&engine,&request["modes"]);
        let rune=Default::default();
        orders(&engine,&request["modes"],&Value::Null,&rune,&mut commander,&mut frame);
        let seat = request["driver"]["team"].as_str().zip(request["driver"]["slot"].as_u64())
            .map(|(team, slot)| (team.to_owned(), slot as u32));
        *state = Some(Training { engine, guide:request["guide"]==true, commander, rune, court: json!({"zones":frame["court"]["zones"]}), wave: Value::Null,
            seat, modes:request["modes"].take() });
        return Ok(frame);
    }
    let Training { engine, guide, commander, rune, court, wave, seat, modes } = state.as_mut().ok_or("engine not initialized")?;
    let busy = request["rune_busy"].take();
    match request["op"].as_str() {
        #[cfg(target_arch = "wasm32")]
        Some("checkpoint") if *guide => {
            engine.guide_checkpoint(request["scene"].as_str().ok_or("Missing scene")?, &request["scenario"])?;
        }
        Some("step") => {
            if engine.court.name == rmuc_sim::RMUL_MAP {
                for robot in &engine.robots {
                    let slot = robot.slot.to_string();
                    if modes[&robot.team][&slot] == "ai" {
                        request["commands"][&robot.team][&slot] = engine.league_action(&robot.team, robot.slot);
                    }
                }
            } else {
                for r in &engine.robots {
                    let slot=r.slot.to_string();
                    if r.role!="aerial" && modes[&r.team][&slot]=="ai"
                        && request["commands"][&r.team][&slot].is_object() {
                        Engine::check_bot_trigger(&mut request["commands"][&r.team][&slot]);
                    }
                }
                engine.command_ai_hangars(modes, &mut request["commands"], commander);
                rune.apply_coordinated(engine, &mut request["commands"], commander, |r,on_station| {
                    !engine.uc_blind(r) && modes[&r.team][r.slot.to_string()] == "ai" && busy[&r.id] != true
                        && (on_station || !commander.orders.get(&r.id)
                            .is_some_and(|o|matches!(o.job,"fortress"|"bypass"|"breach"|"raid"|"base"|"open"|"cover"|"siege"|"disrupt"|"suppress")))
                });
                for (i,action) in commander.assists(engine,&request["commands"],|r|
                    !engine.uc_blind(r) && modes[&r.team][r.slot.to_string()]=="ai" && busy[&r.id]!=true
                    && rune.goal(engine,&r.team,r.slot).is_none()) {
                    let r=&engine.robots[i];
                    request["commands"][&r.team][r.slot.to_string()]=action;
                }
                commander.yield_to_heavy(engine, &mut request["commands"], |r|
                    modes[&r.team][r.slot.to_string()] == "ai" && busy[&r.id] != true
                    && rune.goal(engine, &r.team, r.slot).is_none());
                for r in &engine.robots {
                    if modes[&r.team][r.slot.to_string()]=="ai" {
                        if let Some(action)=request["commands"][&r.team].get_mut(r.slot.to_string()) {
                            commander.confirm_contact(engine,r,action);
                            commander.artillery_action(engine,r,action);
                            commander.post_action(engine,r,action);
                            commander.boost_uphill(engine,r,action);
                        }
                        if let Some(stop)=commander.blind_action(engine,r) {
                            request["commands"][&r.team][r.slot.to_string()]=stop;
                        }
                    }
                }
                commander.reconcile_spending(engine,&mut request["commands"],|r|
                    r.role!="aerial" && modes[&r.team][r.slot.to_string()]=="ai");
            }
            engine.advance(&request["commands"]);
        }
        Some("countdown_drive") => {
            let distance = engine.countdown_drive(&request["commands"]);
            let mut frame = engine.dynamic_snapshot();
            frame["countdown_distance"] = json!(distance);
            return Ok(frame);
        }
        Some("finish") => engine.finish(None, "stopped"),
        _ => return Err("unknown op".into()),
    }
    let mut frame = engine.dynamic_snapshot();
    if request["op"]=="step" {orders(engine,modes,&busy,rune,commander,&mut frame);}
    let side = seat.as_ref().and_then(|(team, slot)| {
        engine.robots.iter().any(|r| r.team == *team && r.slot == *slot && !r.red_card)
            .then_some(team.as_str())
    });
    intel::project_frame(&mut frame, side, wave, court);
    // Private to the worker. Its normal terrain navigator drives to the
    // station and still owns folds, jumps and commander patrols.
    for robot in &engine.robots {
        if let Some(goal) = rune.goal(engine, &robot.team, robot.slot) {
            frame["rune_goals"][&robot.id] = json!(goal);
        }
    }
    Ok(frame)
}

#[no_mangle]
pub extern "C" fn execute() -> usize {
    BYTES.with(|bytes| {
        let mut buf = bytes.borrow_mut();
        let result = serde_json::from_slice(&buf)
            .map_err(|e| e.to_string())
            .and_then(|request| ENGINE.with(|cell| run(&mut cell.borrow_mut(), request)));
        buf.clear();
        serde_json::to_writer(&mut *buf, &result.unwrap_or_else(|error| json!({"error": error}))).unwrap();
        buf.len()
    })
}
