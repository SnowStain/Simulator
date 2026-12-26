//! Local training vs. rulebook decisions. Use the same channel as replay.
use super::*;

fn arena() -> Engine {
    Engine::new(42, 420.0, "rmuc2027").unwrap()
}

fn robot(m: &Engine, id: &str) -> usize {
    m.robots.iter().position(|r| r.id == id).unwrap()
}

fn apply(m: &mut Engine, commands: Value) {
    m.events.clear();
    m.process_referee_commands(Some(&commands));
}

fn reject(m: &mut Engine, commands: Value) {
    m.events.clear();
    let original = m.dynamic_snapshot();
    let history = m.referee_recent_events.clone();
    let locators = m.locator_offline.clone();
    let collected = m.collected.clone();
    let radar = m.radar_frame("blue");
    m.process_referee_commands(Some(&commands));
    assert_eq!(m.events.len(), 1, "{commands}");
    assert_eq!(m.events[0]["type"], "referee_error", "{commands}");
    m.events.clear();
    assert!(
        m.dynamic_snapshot() == original,
        "partial write: {commands}"
    );
    assert_eq!(m.referee_recent_events, history);
    assert_eq!(m.locator_offline, locators);
    assert_eq!(m.collected, collected);
    assert_eq!(m.radar_frame("blue"), radar);
}

#[test]
fn no_partial_write_even_after_cards_device_commands_and_damage_xp() {
    let mut m = arena();
    m.assemblies.get_mut("red").unwrap().stage = "inserting".into();
    reject(
        &mut m,
        json!([
            {"kind":"coins","team":"red","set":55},
            {"kind":"team_state","team":"blue","values":{"energy_units_left":3}},
            {"kind":"robot_state","robot":"red-3","values":{"hp":0}},
            {"kind":"robot_state","robot":"red-3","values":{"hp":20}},
            {"kind":"yellow_both"},
            {"kind":"yellow","robot":"red-7"},
            {"kind":"red","robot":"red-1"},
            {"kind":"radar_red","team":"blue"},
            {"kind":"dart_red","team":"blue"},
            {"kind":"locator_offline","robot":"red-3"},
            {"kind":"robot_state","robot":"red-1","values":{"hp":400}}
        ]),
    );
    reject(
        &mut m,
        json!([{"kind":"forfeit","team":"red"},{"kind":"yellow_both"}]),
    );
    reject(
        &mut m,
        json!([{"kind":"coins","team":"red","set":50},{"kind":"coins","team":"red","delta":-51}]),
    );
    reject(
        &mut m,
        json!([{"kind":"coins","team":"blue","set":65535},{"kind":"coins","team":"blue","delta":1}]),
    );
    reject(
        &mut m,
        json!([{"kind":"yellow","robot":"red-3"},{"kind":"robot_state","robot":"blue-4","values":{"max_hp":22,"hp":23}}]),
    );
    reject(
        &mut m,
        json!([{"kind":"robot_state","robot":"red-3","values":{"level":6}},{"kind":"team_state","team":"red","values":{"level_cap":7}}]),
    );
}

#[test]
fn raw_input_types_targets_and_legacy_boundary() {
    let mut m = arena();
    let first = json!({"kind":"coins","team":"red","set":30});
    for v in [
        Value::Null,
        json!({}),
        json!(true),
        json!([]),
        json!(vec![first.clone(); 17]),
    ] {
        reject(&mut m, v);
    }
    for bad in [
        json!({"kind":"coins","team":"red","delta":0}),
        json!({"kind":"coins","team":"red","delta":-1,"set":1}),
        json!({"kind":"coins","team":"Red","set":1}),
        json!({"kind":"coins","team":"red","set":65536}),
        json!({"kind":"coins","team":"red","set":1.0}),
        json!({"kind":"red","robot":"red-3","set":0}),
        json!({"kind":"red","robot":"red-3","reason":"界".repeat(129)}),
        json!({"kind":"yellow_both","team":null}),
        json!({"kind":"robot_state","robot":"red-2","values":{"hp":5}}),
        json!({"kind":"robot_state","robot":"red-6","values":{"hp":5}}),
        json!({"kind":"robot_state","robot":"red-7","values":{"level":1}}),
        json!({"kind":"robot_state","robot":"red-1","values":{"experience":10}}),
        json!({"kind":"team_state","team":"blue","values":{"fortress_ammo":1}}),
        json!({"kind":"team_state","team":"blue","values":{"level_cap":0}}),
        json!({"kind":"team_state","team":"blue","values":{"level_cap":11}}),
        json!({"kind":"team_state","team":"blue","values":{"energy_units_left":7}}),
        json!({"kind":"locator_online","robot":"red-6"}),
    ] {
        reject(&mut m, json!([first, bad]));
    }
    for values in [
        json!({}),
        json!({"hp":null}),
        json!({"HP":3}),
        json!({"hp":-1}),
        json!({"hp":true}),
        json!({"weak":1}),
        json!({"weak":"false"}),
        json!({"max_hp":0}),
        json!({"ammo":65536}),
        json!({"level":2,"experience":550}),
        json!({"level":0}),
        json!({"experience":2201}),
        json!({"buffer_energy_j":61}),
        json!({"invulnerable_s":421}),
        json!({"heat":1.5}),
        json!({"red_card":false}),
        json!({"hp":0,"heat":1}),
    ] {
        reject(
            &mut m,
            json!([first,{"kind":"robot_state","robot":"red-3","values":values}]),
        );
    }
    let mut legacy = Engine::new(42, 420.0, "rmuc2026").unwrap();
    legacy.process_referee_commands(Some(&json!([first])));
    assert_eq!(legacy.events.last().unwrap()["type"], "referee_error");
}

#[test]
fn ordered_balance_edit_precedes_the_real_grant_once() {
    for (second, grant) in [(1, 800.0), (61, 100.0), (361, 300.0)] {
        let mut m = arena();
        m.tick = second * 20;
        let frame = m.step(&json!({"referee":[
            {"kind":"coins","team":"red","set":10,"reason":"补款"},
            {"kind":"coins","team":"red","delta":17},
            {"kind":"coins","team":"red","delta":-25},
            {"kind":"coins","team":"blue","set":0}
        ]}));
        for (idx, (old, new)) in [(0.0, 10.0), (10.0, 27.0), (27.0, 2.0), (0.0, 0.0)]
            .into_iter()
            .enumerate()
        {
            let event = &frame["events"][idx];
            assert_eq!(event["type"], "referee_adjustment");
            assert_eq!(event["command_index"], idx);
            assert_eq!(event["before"]["resources"], old);
            assert_eq!(event["after"]["resources"], new);
            assert_eq!(event["tick"], second * 20);
        }
        assert_eq!(m.events[0]["reason"], "补款");
        assert_eq!(m.events[4]["type"], "income");
        assert_eq!(m.teams["red"].resources, 2.0 + grant);
        assert_eq!(m.teams["blue"].resources, grant);
        m.advance(&json!({}));
        assert_eq!(m.teams["red"].resources, 2.0 + grant);
        assert_eq!(m.teams["red"].purchased_17, 0);
        assert_eq!(m.teams["red"].purchased_42, 0);
        assert_eq!(m.teams["red"].tech_income, 0.0);
        assert_eq!(m.teams["red"].kills, 0);
        assert_eq!(m.radar["red"].spent, 0.0);
    }
}

#[test]
fn first_tick_profile_then_level_then_explicit_values() {
    let mut m = arena();
    let i = robot(&m, "red-3");
    m.advance(&json!({"red":{"3":{"profile":{"chassis":"power","weapon":"burst"}}},"referee":[
        {"kind":"team_state","team":"red","values":{"level_cap":10}},
        {"kind":"robot_state","robot":"red-3","values":{"level":10,"hp":333,"max_hp":444,"max_heat":550,"cooling_rate":15,"weak":true}}
    ]}));
    m.advance(&json!({}));
    let r = &m.robots[i];
    assert_eq!(
        (&*r.chassis_profile, &*r.weapon_profile),
        ("power", "burst")
    );
    assert_eq!(
        (r.hp, r.max_hp, r.max_heat, r.cooling_rate),
        (333., 444., 550., 15.)
    );
    assert!(r.weak);
    assert_eq!((r.level, r.experience), (10, 5000.));
    assert_eq!(
        r.power_limit,
        m.rules["profiles"]["infantry_chassis"]["power"][9]["power_w"]
            .as_f64()
            .unwrap()
    );
    apply(
        &mut m,
        json!([{"kind":"team_state","team":"red","values":{"level_cap":2}}]),
    );
    let r = &m.robots[i];
    assert_eq!((r.level, r.experience), (2, 550.));
    assert_eq!(
        r.max_hp,
        m.rules["profiles"]["infantry_chassis"]["power"][1]["hp"]
            .as_f64()
            .unwrap()
    );
    assert_eq!(r.hp, r.max_hp);
    assert_eq!(
        r.max_heat,
        m.rules["profiles"]["infantry_weapon"]["burst"][1]["max_heat"]
            .as_f64()
            .unwrap()
    );
    assert_eq!(m.teams["blue"].level_cap, 5);
    apply(
        &mut m,
        json!([{"kind":"robot_state","robot":"red-3","values":{"experience":549,"weak":false,"hp":50}}]),
    );
    assert_eq!(m.robots[i].level, 1);
    let old = m.robots[i].max_hp;
    m.gain_xp_2027(i, 1.);
    assert_eq!(m.robots[i].level, 2);
    assert_eq!(m.robots[i].hp, 50. + m.robots[i].max_hp - old);
    assert!(!m.robots[i].weak);
}

#[test]
fn death_revive_and_cards_keep_distinct_accounting() {
    let mut m = arena();
    let i = robot(&m, "red-3");
    let j = robot(&m, "blue-4");
    m.tick = 100;
    m.robots[i].heat = 30.;
    m.robots[i].buffer_energy_j = 1.;
    m.robots[i].pending_heal = Some(7.);
    apply(
        &mut m,
        json!([{"kind":"robot_state","robot":"red-3","values":{"hp":0}}]),
    );
    let r = &m.robots[i];
    assert_eq!(
        (r.heat, r.buffer_energy_j, r.respawn_required),
        (0., 60., 11.)
    );
    assert!(!r.alive && r.pending_heal.is_none());
    assert_eq!(
        (
            m.teams["blue"].attack_damage,
            m.teams["blue"].kills,
            m.robots[j].experience
        ),
        (0., 0, 0.)
    );
    reject(
        &mut m,
        json!([{"kind":"robot_state","robot":"red-3","values":{"invulnerable_s":5}}]),
    );
    apply(
        &mut m,
        json!([{"kind":"robot_state","robot":"red-3","values":{"hp":72}}]),
    );
    let r = &m.robots[i];
    assert!(r.weak && r.alive && r.invulnerable);
    assert_eq!((r.hp, r.respawn_progress, r.instant_revives), (72., 0., 0));
    assert_eq!(m.teams["red"].resources, 0.);
    apply(
        &mut m,
        json!([{"kind":"robot_state","robot":"red-3","values":{"max_hp":1,"hp":0}}]),
    );
    m.robots[i].respawn_progress = m.robots[i].respawn_required;
    m.advance(&json!({}));
    assert!(m.robots[i].alive);
    assert_eq!(m.robots[i].hp, 1.);
    apply(
        &mut m,
        json!([{"kind":"yellow","robot":"red-3"},{"kind":"yellow","robot":"red-3"},
        {"kind":"yellow","robot":"red-3"},{"kind":"coins","team":"red","set":100}]),
    );
    assert!(m.robots[i].red_card && !m.robots[i].alive);
    assert_eq!(m.robots[i].yellow_cards, 3);
    assert!(m.robots[j].experience > 0.);
    assert_eq!(
        m.events.iter().filter(|e| e["type"] == "red_card").count(),
        1
    );
    reject(
        &mut m,
        json!([{"kind":"robot_state","robot":"red-3","values":{"hp":1}}]),
    );
}

#[test]
fn heat_locks_and_timed_overrides_follow_normal_settlement() {
    let mut m = arena();
    let i = robot(&m, "red-4");
    m.tick = 21;
    m.advance(
        &json!({"referee":[{"kind":"robot_state","robot":"red-4","values":{
        "ammo":85,"heat":51,"max_heat":50,"cooling_rate":10,"buffer_energy_j":13,
        "power_cutoff_s":2,"fpv_blocked_s":3,"invulnerable_s":4}}]}),
    );
    let r = &m.robots[i];
    assert_eq!((r.ammo, r.heat, r.buffer_energy_j), (85, 51., 13.));
    assert!(r.overheated && !r.heat_permanent_lock && !r.powered && r.invulnerable);
    assert_eq!(
        (
            r.power_cutoff_until,
            r.fpv_blocked_until,
            r.invulnerable_until
        ),
        (3.05, 4.05, 5.05)
    );
    m.advance(&json!({}));
    assert_eq!(m.robots[i].heat, 50.);
    assert!(m.robots[i].overheated);
    apply(
        &mut m,
        json!([{"kind":"robot_state","robot":"red-4","values":{"heat":0}}]),
    );
    assert!(!m.robots[i].overheated);
    apply(
        &mut m,
        json!([{"kind":"robot_state","robot":"red-4","values":{"heat":150}},
        {"kind":"robot_state","robot":"red-4","values":{"heat":0}}]),
    );
    assert!(m.robots[i].overheated && m.robots[i].heat_permanent_lock);
    m.tick = 102;
    m.advance(&json!({}));
    assert!(m.robots[i].powered && !m.robots[i].invulnerable);
}

#[test]
fn physical_stock_and_heavy_clearance() {
    let mut m = arena();
    let i = robot(&m, "red-1");
    m.teams.get_mut("red").unwrap().fortress_capacity = 100;
    for units in [3, 5, 0, 6] {
        let frame = m.step(
            &json!({"player_field":true,"referee":[{"kind":"team_state","team":"red",
            "values":{"energy_units_left":units,"fortress_ammo":60}}]}),
        );
        let team = &frame["teams"]["red"];
        assert_eq!(team["energy_units_left"], units);
        assert_eq!(team["fortress_ammo"], 60);
        let seats = team["resource_units"].as_array().unwrap();
        assert_eq!(
            seats.iter().filter(|s| s["available"] == true).count(),
            units
        );
    }
    let s = m.assemblies.get_mut("red").unwrap();
    s.stage = "inserting".into();
    s.core_units = 1;
    m.robots[i].carried_units = 1;
    reject(
        &mut m,
        json!([{"kind":"team_state","team":"red","values":{"energy_units_left":5}}]),
    );
    apply(
        &mut m,
        json!([{"kind":"team_state","team":"red","values":{"energy_units_left":4}},
        {"kind":"robot_state","robot":"red-1","values":{"hp":0}}]),
    );
    assert_eq!(m.assemblies["red"].stage, "failed");
    assert_eq!(m.robots[i].assembly_clear_until, Some(m.time() + 15.));
    apply(
        &mut m,
        json!([{"kind":"robot_state","robot":"red-1","values":{"hp":123}}]),
    );
    assert_eq!(m.robots[i].assembly_clear_until, None);
    assert_eq!(m.robots[i].hp, 123.);
}
