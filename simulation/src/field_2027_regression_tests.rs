//! Rule regressions for the 2027 field, RFID contacts and position control.
use super::*;

fn court() -> Engine {
    Engine::new(42, 420.0, "rmuc2027").unwrap()
}

fn robot(m: &Engine, id: &str) -> usize {
    m.robots.iter().position(|r| r.id == id).unwrap()
}

fn card(m: &Engine, id: &str) -> Zone {
    m.court.zones.iter().find(|z| z.id == id).unwrap().clone()
}

fn place_on_card(m: &mut Engine, i: usize, id: &str) {
    let z = card(m, id);
    let point = if z.polygon.is_empty() || point_in_polygon(z.x, z.y, &z.polygon) {
        [z.x, z.y]
    } else {
        let count = z.polygon.len() as f64;
        [z.polygon.iter().map(|p| p[0]).sum::<f64>() / count,
         z.polygon.iter().map(|p| p[1]).sum::<f64>() / count]
    };
    let surface = z.card_z_m.unwrap_or_else(|| height_at(&m.court, point[0], point[1]));
    let r = &mut m.robots[i];
    r.x = point[0];
    r.y = point[1];
    r.z = surface;
    r.quaternion = [0.0, 0.0, 0.0, 1.0];
}

fn intervention(team: &str, id: &str, action: Value) -> Value {
    json!({"team":team, "slot":7, "request_id":id, "action":action})
}

fn order(m: &mut Engine, id: &str, action: Value) -> Value {
    let mut actions = vec![Action::default(); m.robots.len()];
    m.commander_orders_2027(&[intervention("red", id, action)], &mut actions);
    let receipt = m.events.last().unwrap().clone();
    assert_eq!(receipt["request_id"], id);
    receipt
}

#[test]
fn commander_modes_are_per_team_locked() {
    let mut m = court();
    let red = robot(&m, "red-7");
    let blue = robot(&m, "blue-7");
    assert!(m.configure_sentries_2027(Some(&json!({"red":"manual"})),None).is_err());
    let modes = json!({"red":"semi_automatic"});
    m.configure_sentries_2027(Some(&modes), Some(&json!({"red":true}))).unwrap();
    let r = &m.robots[red];
    assert_eq!(r.sentry_mode, "semi_automatic");
    assert!(r.sentry_manual_confirmation);
    assert_eq!((r.hp, r.max_hp, r.max_heat, r.cooling_rate, r.power_limit, r.ammo), (200.0,200.0,100.0,10.0,90.0,300));
    let r = &m.robots[blue];
    assert_eq!(r.sentry_mode, "automatic");
    assert!(!r.sentry_manual_confirmation);
    assert_eq!((r.hp, r.max_heat, r.cooling_rate, r.power_limit, r.ammo), (400.0,260.0,30.0,150.0,300));
    m.advance(&json!({"red":{"7":{"sentry_mode":"automatic","posture":"attack"}}}));
    assert_eq!(m.robots[red].sentry_mode, "semi_automatic");
    assert_eq!(m.robots[red].power_limit, 30.0);
    assert!(m.configure_sentries_2027(None, None).is_err());

}

#[test]
fn commander_remote_ammo_is_atomic_even_on_odd_ticks_and_retries() {
    let mut m = court();
    let i = robot(&m,"red-7");
    m.tick = 201;
    m.teams.get_mut("red").unwrap().resources = 199.0;
    let buy = json!({"buy_ammo":{"remote":true,"amount":100}});
    let request = intervention("red","poor",buy.clone());
    m.advance(&json!({"commander":[request],"red":{"7":buy}}));
    let e = m.events.iter().find(|e| e["type"] == "commander_refused").unwrap();
    assert_eq!((e["fee"].as_f64(), e["cost"].as_f64()), (Some(0.0), Some(0.0)));
    assert!(m.robots[i].pending_ammo.is_empty());
    assert_eq!(m.teams["red"].resources,199.0);
    m.teams.get_mut("red").unwrap().resources = 400.0;
    let mut actions = vec![Action::default(); m.robots.len()];
    m.commander_orders_2027(&[request],&mut actions);
    assert_eq!(m.teams["red"].resources,400.0);
    let paid = intervention("red","paid",buy.clone());
    m.advance(&json!({"commander":[paid,paid],"red":{"7":buy}}));
    assert_eq!(m.robots[i].pending_ammo.len(),1);
    assert_eq!(m.teams["red"].purchased_17,100);
    assert_eq!(m.teams["red"].resources,200.0);
    let e = m.events.iter().find(|e| e["type"] == "commander_applied").unwrap();
    assert_eq!((e["fee"].as_f64(),e["cost"].as_f64()), (Some(50.0), Some(200.0)));
    m.advance(&json!({"commander":[paid]}));
    assert_eq!(m.teams["red"].resources,200.0);
    assert_eq!(m.events.iter().filter(|e| e["type"] == "commander_applied").count(),0);
}

#[test]
fn commander_semi_automatic_pays_base_price_and_uses_only_listed_local_cards() {
    let mut m = court();
    m.configure_sentries_2027(Some(&json!({"red":"semi_automatic"})),None).unwrap();
    let i = robot(&m,"red-7");
    m.teams.get_mut("red").unwrap().resources = 200.0;
    let buy = json!({"buy_ammo":{"remote":false,"amount":10}});
    place_on_card(&mut m,i,"red_high_point");
    // Teleporting at tick zero would retain the spawn card for its 2 s grace period.
    m.robots[i].zone_contacts.clear();
    assert!(m.raw_zone_2027(i,"high_point",Some("red")));
    assert_eq!(order(&mut m,"high",buy.clone())["type"],"commander_refused");
    m.rulebook_rpc_2027(i,&buy);
    assert_eq!(m.teams["red"].resources,190.0);
    place_on_card(&mut m,i,"red_supply");
    let local = order(&mut m,"local",buy);
    assert_eq!(local["cost"].as_f64(),Some(10.0));
    let e = order(&mut m,"remote",json!({"buy_ammo":{"remote":true,"amount":100}}));
    assert_eq!((e["fee"].as_f64(),e["cost"].as_f64()),(Some(0.0),Some(150.0)));
    assert_eq!(m.teams["red"].resources,30.0);
    assert_eq!(m.teams["red"].purchased_17,120);
}

#[test]
fn commander_charges_only_for_valid_markers_and_actual_posture_changes() {
    let mut m = court();
    let i = robot(&m,"red-7");
    m.teams.get_mut("red").unwrap().resources = 500.0;
    for (id,action) in [
        ("outside",json!({"marker":[-0.1,4]})),("mixed",json!({"marker":[3,4],"posture":"attack"})),
        ("debug",json!({"move":[1,0]})),("noop",json!({"posture":"move"})),
    ] {
        assert_eq!(order(&mut m,id,action)["type"],"commander_refused");
    }
    assert_eq!(order(&mut m,"point",json!({"marker":[4,7]}))["cost"].as_f64(),Some(50.0));
    assert_eq!(m.robots[i].commander_marker.as_ref().unwrap()["point"],json!([4,7]));
    assert_eq!(order(&mut m,"attack",json!({"posture":"attack","posture_enhanced":true}))["cost"].as_f64(),Some(50.0));
    assert_eq!(order(&mut m,"cooldown",json!({"posture":"move"}))["type"],"commander_refused");
    m.tick = 100;
    m.robots[i].posture_enhanced_time[1] = 15.0;
    assert_eq!(order(&mut m,"expired",json!({"posture":"defense","posture_enhanced":true}))["type"],"commander_refused");
    assert_eq!(m.robots[i].posture,"attack");
    m.posture_rpc(i,&json!({"posture":"move"}));
    assert_eq!(m.robots[i].posture,"move");
    assert_eq!(m.teams["red"].resources,400.0);
}

#[test]
fn commander_heal_and_instant_revive_buy_complete_orders_only() {
    let mut m = court();
    let i = robot(&m,"red-7");
    m.tick = 200;
    m.teams.get_mut("red").unwrap().resources = 103.0;
    assert_eq!(order(&mut m,"poor",json!({"remote_heal":true}))["type"],"commander_refused");
    assert!(m.robots[i].pending_heal.is_none());
    assert_eq!(m.teams["red"].resources,103.0);
    m.teams.get_mut("red").unwrap().resources = 254.0;
    assert_eq!(order(&mut m,"heal",json!({"remote_heal":true}))["cost"].as_f64(),Some(104.0));
    assert_eq!(m.robots[i].pending_heal,Some(16.0));
    assert_eq!(order(&mut m,"again",json!({"remote_heal":true}))["type"],"commander_refused");
    m.ground_death_2027(i);
    m.tick += 39;
    let early = order(&mut m,"early",json!({"revive":true}));
    assert_eq!(early["type"],"commander_refused");
    assert_eq!((early["cost"].as_f64(),early["fee"].as_f64()),(Some(0.0),Some(0.0)));
    assert!(!m.robots[i].alive);
    assert_eq!(m.teams["red"].resources,150.0);
    m.tick += 1;
    assert_eq!(order(&mut m,"revive",json!({"revive":true}))["cost"].as_f64(),Some(150.0));
    assert!(m.robots[i].alive);
    assert_eq!(m.teams["red"].resources,0.0);
    assert_eq!(m.robots[i].instant_revives,1);
}

#[test]
fn paid_revive_waits_two_match_seconds_after_each_death() {
    let mut m = court();
    let i = robot(&m, "red-3");
    m.teams.get_mut("red").unwrap().resources = 500.0;
    let buy = json!({"revive":true});
    for (death, count) in [(201, 0), (401, 1)] {
        m.tick = death;
        m.robots[i].hp = 0.0;
        m.ground_death_2027(i);
        let coins = m.teams["red"].resources;
        let spent = m.radar["red"].spent;
        for elapsed in [0, 39] {
            m.tick = death + elapsed;
            m.robots[i].respawn_progress = elapsed as f64 * DT * 4.0;
            m.rules_rpc_2027(i, &buy);
            assert_eq!(m.events.last().unwrap()["type"], "revive_refused");
            assert!(!m.robots[i].alive);
            assert_eq!(m.robots[i].instant_revives, count);
            assert_eq!(m.teams["red"].resources, coins);
            assert_eq!(m.radar["red"].spent, spent);
        }
        m.tick = death + 40;
        m.rules_rpc_2027(i, &buy);
        m.rules_rpc_2027(i, &buy);
        assert!(m.robots[i].alive);
        assert_eq!(m.robots[i].hp, m.robots[i].max_hp);
        assert_eq!(m.robots[i].instant_revives, count + 1);
        assert_eq!(m.teams["red"].resources, coins - 100.0);
        assert_eq!(m.radar["red"].spent, spent + 100.0);
    }
}

#[test]
fn commander_manual_confirmation_preserves_default_and_distinguishes_strategy() {
    for (manual,by_commander) in [(false,false),(true,false),(true,true)] {
        let mut m = court();
        m.configure_sentries_2027(None,Some(&json!({"red":manual}))).unwrap();
        let i = robot(&m,"red-7");
        m.robots[i].alive = false;
        m.robots[i].respawn_progress = 9.99;
        m.robots[i].respawn_required = 10.0;
        m.teams.get_mut("red").unwrap().resources = 50.0;
        assert_eq!(order(&mut m,"early",json!({"confirm_revive":true}))["type"],"commander_refused");
        let mut actions = vec![Action::default();m.robots.len()];
        m.before_step_2027(&mut actions,None);
        assert_eq!(m.robots[i].alive,!manual);
        if manual {
            assert_eq!(m.robots[i].respawn_progress,10.0);
            if by_commander {
                assert_eq!(order(&mut m,"ok",json!({"confirm_revive":true}))["cost"].as_f64(),Some(50.0));
            } else {
                actions[i].rpc = json!({"confirm_revive":true});
                m.before_step_2027(&mut actions,None);
            }
        }
        assert!(m.robots[i].alive);
        assert_eq!(m.robots[i].instant_revives,0);
        assert_eq!(m.teams["red"].resources,if by_commander {0.0} else {50.0});
    }
}

#[test]
fn commander_same_tick_card_and_non_sentry_are_refused_without_charge() {
    let mut m = court();
    let i = robot(&m,"red-7");
    m.teams.get_mut("red").unwrap().resources = 200.0;
    let mut wrong = intervention("red","wrong",json!({"marker":[2,3]}));
    wrong["slot"] = json!(3);
    let mark = intervention("red","card",json!({"marker":[2,3]}));
    m.advance(&json!({"referee":[{"kind":"red","robot":"red-7"}],"commander":[wrong,mark]}));
    assert!(m.robots[i].red_card && m.robots[i].commander_marker.is_none());
    assert_eq!(m.teams["red"].resources,200.0);
    assert_eq!(m.events.iter().filter(|e| e["type"] == "commander_refused").count(),2);
}

#[test]
fn assembly_protection_counts_only_active_time_and_persists_across_visits() {
    let mut m = court();
    let heavy = robot(&m, "red-1");
    assert_eq!(m.robots[heavy].role, "heavy");
    place_on_card(&mut m, heavy, "red_assembly");
    m.update_buffs_2027();
    assert!(!m.robot_invulnerable_2027(heavy));
    assert_eq!(m.robots[heavy].assembly_invulnerable_spent, 0.0);
    m.robots[heavy].carried_units = 1;
    m.assembly_rpc_2027(heavy, &json!({"assembly":1}));
    m.update_buffs_2027();
    assert!(m.robot_invulnerable_2027(heavy));
    assert_eq!(m.robots[heavy].assembly_invulnerable_spent, DT);
    // The own card's two-second release delay also keeps the launcher disabled.
    place_on_card(&mut m, heavy, "blue_assembly");
    m.tick += 1;
    m.update_buffs_2027();
    assert!(m.robot_invulnerable_2027(heavy));
    assert_eq!(m.robots[heavy].assembly_invulnerable_spent, 2.0 * DT);
    m.tick += 41;
    m.update_buffs_2027();
    assert!(!m.robot_invulnerable_2027(heavy));
    assert_eq!(m.robots[heavy].assembly_invulnerable_spent, 2.0 * DT);
    place_on_card(&mut m, heavy, "red_assembly");
    m.update_buffs_2027();
    assert!((m.robots[heavy].assembly_invulnerable_spent - 3.0 * DT).abs() < 1e-8);
    m.robots[heavy].assembly_invulnerable_spent = 45.0 - DT;
    assert!(m.robot_invulnerable_2027(heavy));
    m.update_buffs_2027();
    assert_eq!(m.robots[heavy].assembly_invulnerable_spent, 45.0);
    assert!(!m.robot_invulnerable_2027(heavy));
    m.complete_assembly_2027("red", heavy, 1);
    assert_eq!(m.robots[heavy].assembly_invulnerable_spent, 0.0);
    assert!(!m.robot_invulnerable_2027(heavy));
    m.robots[heavy].assembly_invulnerable_spent = 12.0;
    m.complete_assembly_2027("red", heavy, 1);
    assert_eq!(m.robots[heavy].assembly_invulnerable_spent, 12.0);
    m.complete_assembly_2027("red", heavy, 2);
    assert_eq!(m.robots[heavy].assembly_invulnerable_spent, 0.0);
}

#[test]
fn assembly_disables_the_launcher_even_after_protection_runs_out() {
    let mut m = court();
    let h = robot(&m, "red-1");
    place_on_card(&mut m, h, "red_assembly");
    m.teams.get_mut("red").unwrap().completed_difficulties = vec![1, 2, 3];
    m.robots[h].launcher = "installed".into();
    m.robots[h].ammo = 10;
    m.robots[h].assembly_invulnerable_spent = 45.0;
    m.assemblies.get_mut("red").unwrap().stage = "inserting".into();
    let mut actions = vec![Action::default(); m.robots.len()];
    actions[h].fire = true;
    m.update_buffs_2027();
    assert!(!m.robots[h].invulnerable);
    m.fire_2027(&actions);
    assert_eq!(m.robots[h].ammo, 10);
    place_on_card(&mut m, h, "blue_assembly");
    m.tick = 40;
    m.fire_2027(&actions);
    assert_eq!(m.robots[h].ammo, 10);
    m.tick = 41;
    m.fire_2027(&actions);
    assert_eq!(m.robots[h].ammo, 9);
    place_on_card(&mut m, h, "red_supply");
    assert!(m.robot_invulnerable_2027(h));
}

#[test]
fn a_red_card_ends_an_active_assembly_and_prevents_paid_revival() {
    let mut m = court();
    let h = robot(&m, "red-1");
    m.teams.get_mut("red").unwrap().resources = 500.0;
    let s = m.assemblies.get_mut("red").unwrap();
    s.stage = "inserting".into();
    s.core_units = 1;
    m.process_referee_commands(Some(&json!([{"kind":"red","robot":"red-1"}])));
    assert_eq!(m.assemblies["red"].stage, "failed");
    assert_eq!(m.assemblies["red"].fail_reason.as_deref(), Some("heavy_destroyed"));
    assert_eq!(m.assemblies["red"].recover_at, Some(15.0));
    assert_eq!(m.robots[h].assembly_clear_until, None);
    m.rules_rpc_2027(h, &json!({"revive":true}));
    assert!(m.robots[h].red_card && !m.robots[h].alive);
    assert_eq!(m.teams["red"].resources, 500.0);
}

#[test]
fn the_assembly_clearance_window_ends_on_timeout_revive_or_red_card() {
    for end in ["timeout", "revive", "red"] {
        let mut m = court();
        let h = robot(&m, "red-1");
        m.tick = 1200;
        m.robots[h].alive = false;
        m.heavy_down(h);
        assert_eq!(m.robots[h].assembly_clear_until, None);
        m.assemblies.get_mut("red").unwrap().stage = "unloading".into();
        m.heavy_down(h);
        assert_eq!(m.robots[h].assembly_clear_until, Some(75.0));
        assert_eq!(m.assemblies["red"].recover_at, None);
        let mut actions = vec![Action::default(); m.robots.len()];
        actions[h].fire = true;
        m.teams.get_mut("red").unwrap().completed_difficulties = vec![1, 2, 3];
        m.robots[h].launcher = "installed".into();
        m.robots[h].ammo = 10;
        m.fire_2027(&actions);
        assert_eq!(m.robots[h].ammo, 10);
        match end {
            "revive" => m.respawn_2027(h, true),
            "red" => m.process_referee_commands(Some(&json!([{"kind":"red","robot":"red-1"}]))),
            _ => {
                m.tick = 1499;
                m.after_step_2027();
                assert_eq!(m.robots[h].assembly_clear_until, Some(75.0));
                m.tick = 1500;
                m.after_step_2027();
            }
        }
        assert_eq!(m.robots[h].assembly_clear_until, None);
    }
}

#[test]
fn clearing_the_core_still_obeys_the_chassis_power_buffer() {
    let mut m = court();
    let h = robot(&m, "red-1");
    m.tick = 1200;
    m.robots[h].alive = false;
    m.assemblies.get_mut("red").unwrap().stage = "inserting".into();
    m.heavy_down(h);
    m.robots[h].buffer_energy_j = 1.0;
    m.robots[h].power_w = m.robots[h].power_limit + 20.0;
    m.settle_heat_power_2027(h);
    assert_eq!(m.robots[h].buffer_energy_j, 0.0);
    assert_eq!(m.robots[h].power_cutoff_until, 65.0);
    assert_eq!(m.robots[h].assembly_clear_until, Some(75.0));
}

#[test]
fn sentry_enhancement_expires_with_its_effect_on_the_same_frame() {
    let mut m = court();
    let i = robot(&m, "red-7");
    assert_eq!(m.robots[i].posture_time, [0.0; 3]);
    m.tick = 3700;
    // P.110 example 2. The 15 s enhanced move interval is part of total move time.
    m.robots[i].posture_time[2] = 185.0 - 2.0 * DT;
    m.robots[i].posture_enhanced_time[2] = 15.0 - 2.0 * DT;
    m.robots[i].posture_enhanced = true;
    m.advance(&json!({}));
    assert!(m.robots[i].posture_enhanced);
    assert_eq!(m.robots[i].power_limit, 200.0);
    m.advance(&json!({}));
    assert!(!m.robots[i].posture_enhanced);
    assert_eq!(m.robots[i].posture_enhanced_time[2], 15.0);
    assert_eq!(m.robots[i].power_limit, 120.0);
    m.posture_rpc(i, &json!({"posture":"move","posture_enhanced":true}));
    assert!(!m.robots[i].posture_enhanced);
    m.posture_rpc(i, &json!({"posture":"attack","posture_enhanced":true}));
    assert!(m.robots[i].posture_enhanced);
    assert_eq!(m.robots[i].posture_enhanced_time[0], 0.0);
}

#[test]
fn sentry_yellow_overlaps_a_power_cutoff_while_screen_penalties_accumulate() {
    let mut m = court();
    let sentry = robot(&m, "red-7");
    let teammate = robot(&m, "red-3");
    m.robots[sentry].power_cutoff_until = 5.0;
    let card = json!([{"kind":"yellow","robot":"red-7"}]);
    m.process_referee_commands(Some(&card));
    assert_eq!(m.robots[sentry].power_cutoff_until, 5.0);
    assert_eq!(m.robots[sentry].fpv_blocked_until, 0.0);
    assert_eq!(m.robots[teammate].fpv_blocked_until, 2.0);
    m.tick = 20;
    m.process_referee_commands(Some(&json!([{"kind":"yellow","robot":"red-3"}])));
    assert_eq!(m.robots[teammate].fpv_blocked_until, 7.0);
    m.tick = 80;
    m.process_referee_commands(Some(&card));
    assert_eq!(m.robots[sentry].power_cutoff_until, 6.0);
    assert_eq!(m.robots[sentry].yellow_damage_ratio, 0.30);
    assert_eq!(m.robots[teammate].fpv_blocked_until, 9.0);
}

#[test]
fn ammo_uses_whole_batches_without_silent_clamping_or_partial_charges() {
    for (id, local, remote, cap) in [("red-3", 10, 100, 1000), ("red-1", 1, 10, 100)] {
        let mut m = court();
        let i = robot(&m, id);
        place_on_card(&mut m, i, "red_supply");
        m.teams.get_mut("red").unwrap().resources = 2000.0;
        let initial = m.robots[i].ammo;
        for quantity in [json!(0), json!(-1), json!(1.5), json!("10"), json!(cap + local), json!(u64::MAX)] {
            m.rulebook_rpc_2027(i, &json!({"buy_ammo":{"remote":false,"amount":quantity}}));
            assert_eq!(m.events.last().unwrap()["type"], "ammo_refused");
        }
        if local > 1 {
            m.rulebook_rpc_2027(i, &json!({"buy_ammo":{"remote":false,"amount":local + 1}}));
            assert_eq!(m.events.last().unwrap()["type"], "ammo_refused");
        }
        for quantity in [remote - 1, remote + 1] {
            m.rulebook_rpc_2027(i, &json!({"buy_ammo":{"remote":true,"amount":quantity}}));
            assert_eq!(m.events.last().unwrap()["type"], "ammo_refused");
        }
        assert_eq!(m.teams["red"].resources, 2000.0);
        assert_eq!(m.robots[i].ammo, initial);
        assert!(m.robots[i].pending_ammo.is_empty());
        m.rulebook_rpc_2027(i, &json!({"buy_ammo":{"remote":false}}));
        assert_eq!(m.robots[i].ammo, initial + local);
        m.rulebook_rpc_2027(i, &json!({"buy_ammo":{"remote":true,"amount":2 * remote}}));
        assert_eq!(m.robots[i].pending_ammo, vec![(6.0, 2 * remote)]);
        assert_eq!(m.teams["red"].resources, 1690.0);
        let mut actions = vec![Action::default(); m.robots.len()];
        m.tick = 119;
        m.before_step_2027(&mut actions, None);
        assert_eq!(m.robots[i].ammo, initial + local);
        m.tick = 120;
        m.before_step_2027(&mut actions, None);
        assert_eq!(m.robots[i].ammo, initial + local + 2 * remote);
        assert!(m.robots[i].pending_ammo.is_empty());
    }
}

#[test]
fn only_ground_robots_can_spend_coins_on_remote_health_or_revive() {
    let mut m = court();
    let aerial = robot(&m, "red-6");
    m.teams.get_mut("red").unwrap().resources = 500.0;
    m.rules_rpc_2027(aerial, &json!({"remote_heal":true}));
    assert!(m.robots[aerial].pending_heal.is_none());
    m.robots[aerial].alive = false;
    m.rules_rpc_2027(aerial, &json!({"revive":true}));
    assert!(!m.robots[aerial].alive);
    assert_eq!(m.teams["red"].resources, 500.0);
}

#[test]
fn fortress_contact_follows_all_five_v11_team_marks_and_their_gaps() {
    let mut m = court();
    let i = robot(&m, "red-3");
    for id in ["red_fortress", "blue_fortress"] {
        let z = card(&m, id);
        let paint = m.court.field_geometry["paint"].as_array().unwrap();
        let mut edges = 0;
        for line in paint.iter().filter(|line| line["team"] == id.split('_').next().unwrap() && line["width"] == 0.04) {
            let points: Vec<[f64; 2]> = serde_json::from_value(line["points"].clone()).unwrap();
            for pair in points.windows(2) {
                if z.polygon.contains(&pair[0]) && z.polygon.contains(&pair[1]) {
                    edges += 1;
                }
            }
        }
        assert_eq!(edges, 10);
        assert_eq!(z.polygon.len(), 15);
        place_on_card(&mut m, i, id);
        for (a, b) in z.polygon.iter().zip(z.polygon.iter().cycle().skip(1)) {
            let dx = (a[0] + b[0]) / 2.0 - z.x;
            let dy = (a[1] + b[1]) / 2.0 - z.y;
            for scale in [0.75, 0.99, 1.0, 1.01] {
                let (x, y) = (z.x + scale * dx, z.y + scale * dy);
                let r = &mut m.robots[i];
                r.x = x;
                r.y = y;
                r.z = height_at(&m.court, x, y);
                assert_eq!(m.card_contact_2027(i, &z), scale <= 1.0, "{id} at {x}, {y}");
            }
        }
    }
}

#[test]
fn fortress_opening_removes_only_its_vulnerability_for_every_attacker() {
    let mut m = court();
    let infantry = robot(&m, "red-3");
    let sentry = robot(&m, "red-7");
    m.tick = 4000;
    m.set_position("blue_outpost", "temporary", "red");
    place_on_card(&mut m, infantry, "blue_fortress");
    place_on_card(&mut m, sentry, "blue_fortress");
    m.update_buffs_2027();
    assert_eq!(m.robots[infantry].vulnerability, 1.0);
    assert_eq!(m.robots[sentry].vulnerability, 1.0);
    m.robots[sentry].fortress_hold = 10.0 - DT;
    m.tick += 1;
    m.update_buffs_2027();
    assert!(m.bases["blue"].armor_open);
    assert_eq!(m.robots[infantry].vulnerability, 0.0);
    assert_eq!(m.robots[sentry].vulnerability, 0.25);
    assert_eq!(m.events.iter().filter(|e| e["type"] == "base_armor_opened").count(), 1);
}

#[test]
fn temporary_position_progress_pauses_when_both_teams_activate() {
    let mut m = court();
    let blue = robot(&m, "blue-3");
    let red = robot(&m, "red-3");
    place_on_card(&mut m, blue, "red_outpost");
    place_on_card(&mut m, red, "red_central");
    let p = m.positions.get_mut("red_outpost").unwrap();
    p.control = "temporary".into();
    p.controller = "blue".into();
    p.progress = 2.0;
    m.update_buffs_2027();
    assert_eq!(m.positions["red_outpost"].active.len(), 2);
    assert_eq!(m.positions["red_outpost"].progress, 2.0);
}

#[test]
fn rebuilt_outpost_inherits_its_current_owners_buffs() {
    let mut m = court();
    m.outposts.get_mut("red").unwrap().hp = 0.0;
    m.set_position("red_outpost", "full", "blue");
    assert_eq!(m.outposts["red"].owner.as_deref(), Some("blue"));
    let rune = m.runes.get_mut("blue").unwrap();
    rune.status = "active".into();
    rune.defense = 0.5;
    assert_eq!(m.structure_defense("red", true), 0.5);
    m.runes.get_mut("blue").unwrap().status = "idle".into();
    m.teams.get_mut("blue").unwrap().tech_defense = 0.25;
    m.teams.get_mut("red").unwrap().tech_defense = 0.5;
    assert_eq!(m.structure_defense("red", true), 0.25);
}

#[test]
fn tunnel_time_window_covers_the_whole_crossing() {
    let mut m = court();
    let i = robot(&m, "red-3");
    for (tick, id) in [(0, "red_road_tunnel_0"), (50, "red_road_tunnel_1"), (100, "red_road_tunnel_2")] {
        m.tick = tick;
        place_on_card(&mut m, i, id);
        m.update_buffs_2027();
    }
    assert!(!m.robots[i].crossing_buffs.contains_key("tunnel_through"));
    assert!(!m.robots[i].crossing_buffs.contains_key("tunnel_over"));
}

#[test]
fn another_crossing_card_interrupts_the_road_on_the_default_map() {
    let mut m = court();
    let i = robot(&m, "red-3");
    for (tick, id) in [(0, "red_road_0"), (20, "red_road_tunnel_0"), (40, "red_road_1")] {
        m.tick = tick;
        place_on_card(&mut m, i, id);
        m.update_buffs_2027();
    }
    assert!(!m.robots[i].crossing_buffs.contains_key("road"));
}

#[test]
fn tunnel_floor_contact_and_roof_crossing_give_different_buffs() {
    for through in [true, false] {
        let mut m = court();
        let i = robot(&m, "red-3");
        for (tick, id) in [(0, "red_road_tunnel_0"), (20, "red_road_tunnel_1"), (40, "red_road_tunnel_2")] {
            m.tick = tick;
            place_on_card(&mut m, i, id);
            if id.ends_with("_1") && !through {
                let roof = m.court.obstacles.iter().find(|w| w.id == "red_road_tunnel_roof").unwrap();
                m.robots[i].z = roof.bottom + roof.height;
                assert!(!m.raw_zone_2027(i, "tunnel", None));
            }
            m.update_buffs_2027();
        }
        assert_eq!(m.robots[i].crossing_buffs.contains_key("tunnel_through"), through);
        assert_eq!(m.robots[i].crossing_buffs.contains_key("tunnel_over"), !through);
    }
}

#[test]
fn rfid_detection_uses_the_construction_manual_range() {
    let mut m = court();
    let i = robot(&m, "red-4");
    // The far tunnel's inner card has an explicit floor plane under its metal plate (the
    // road tunnel's inner card lies on the ramp and follows it).
    place_on_card(&mut m, i, "red_far_tunnel_1");
    let z = card(&m, "red_far_tunnel_1");
    let mount = n(&m.robot_models[&m.robots[i].design_slot().to_string()], "ground_clearance_m");
    m.robots[i].z = z.card_z_m.unwrap() - mount + 0.105;
    assert!(m.card_contact_2027(i, &z));
    m.robots[i].z += 0.0001;
    assert!(!m.card_contact_2027(i, &z));
}

#[test]
fn supply_invulnerability_keeps_the_two_second_release_delay() {
    let mut m = court();
    let i = robot(&m, "red-1");
    place_on_card(&mut m, i, "red_supply");
    m.update_buffs_2027();
    assert!(m.robot_invulnerable_2027(i));
    m.robots[i].x = 5.0;
    m.robots[i].y = 7.5;
    m.robots[i].z = height_at(&m.court, 5.0, 7.5);
    m.tick = 40;
    m.update_buffs_2027();
    assert!(m.contacted_zone_2027(i, "supply", Some("red")));
    assert!(m.robot_invulnerable_2027(i));
    m.tick = 41;
    m.update_buffs_2027();
    assert!(!m.contacted_zone_2027(i, "supply", Some("red")));
    assert!(!m.robot_invulnerable_2027(i));
}

#[test]
fn destroyed_robots_keep_supply_contact_without_capturing_a_position() {
    let mut m = court();
    let i = robot(&m, "red-3");
    place_on_card(&mut m, i, "red_supply");
    m.robots[i].alive = false;
    m.tick = 100;
    m.update_buffs_2027();
    assert!(m.contacted_zone_2027(i, "supply", Some("red")));
    assert!(!m.zones["red_supply"].occupants.contains(&m.robots[i].id));
}

#[test]
fn a_card_cannot_end_the_three_second_instant_respawn_weakness_early() {
    let mut m = court();
    let i = robot(&m, "red-3");
    place_on_card(&mut m, i, "red_base");
    m.robots[i].weak = true;
    m.robots[i].weak_until = Some(3.0);
    m.tick = 20;
    m.update_buffs_2027();
    assert!(m.robots[i].weak);
}

#[test]
fn both_teams_get_central_defense_and_empty_positions_do_not_flip() {
    let mut m = court();
    let red = robot(&m, "red-3");
    let blue = robot(&m, "blue-3");
    m.tick = 60; // Expire the base card acquired at spawn.
    for i in [red, blue] { place_on_card(&mut m, i, "red_central"); }
    m.update_buffs_2027();
    assert_eq!(m.zones["red_central"].occupants.len(), 2);
    for i in [red, blue] { assert_eq!(m.robots[i].defense_buff, 0.25); }
    assert_eq!(m.positions["red_base"].zones, ["red_base"]);
    m.set_position("red_base","temporary","blue");
    m.zones.get_mut("red_base").unwrap().occupants.clear();
    m.zones.get_mut("red_fortress").unwrap().occupants = vec!["red-3".into()];
    for _ in 0..130 { m.update_positions(); }
    assert_eq!(m.positions["red_base"].controller,"blue");
    m.zones.get_mut("red_base").unwrap().occupants = vec!["red-3".into()];
    for _ in 0..50 { m.update_positions(); }
    m.zones.get_mut("red_base").unwrap().occupants.clear();
    for _ in 0..10 { m.update_positions(); }
    assert!((m.positions["red_base"].progress - 2.).abs() < 1e-8);
    m.zones.get_mut("red_base").unwrap().occupants = vec!["red-3".into()];
    for _ in 0..60 { m.update_positions(); }
    assert_eq!(m.positions["red_base"].controller,"red");
}

#[test]
fn stacked_defense_uses_original_defense_clock_in_either_order() {
    for (first, second, duration) in [("road","tunnel",5.), ("tunnel","road",5.), ("highland","road",30.)] {
        let mut m = court();
        let i = robot(&m, "red-3");
        for kind in [first,second] {
            let cards: &[u32] = if kind == "tunnel" { &[0,1,2] } else { &[0,1] };
            for &order in cards { m.process_crossing_2027(i,kind,order,kind); }
            m.tick += 40;
        }
        let r = &m.robots[i];
        assert_eq!(r.crossing_defense,0.5);
        assert_eq!(r.crossing_defense_until,2.+duration);
        if let Some(t) = r.crossing_buffs.get("tunnel_through") { assert!(*t >= 120.); }
    }
}

#[test]
fn launcher_sensor_and_independent_masks_at_impact() {
    let mut m = court();
    let i = robot(&m,"red-1");
    m.tick = 6000;
    m.robots[i].launcher = "fitted".into();
    m.robots[i].ammo = 5;
    let report = |m: &mut Engine, values: Value| {
        m.process_referee_commands(Some(&json!([{"kind":"robot_state","robot":"red-1","values":values}])));
        m.update_launcher_unlocks();
        m.update_42_masks();
    };
    report(&mut m,json!({"speed_offline":true}));
    assert_eq!(m.robots[i].max_hp,400.);
    report(&mut m,json!({"speed_offline":false}));
    assert_eq!(m.robots[i].max_hp,600.);
    assert_eq!(m.robots[i].ammo,5);
    m.robots[i].last_shot_time = m.time();
    report(&mut m,json!({"launcher_loss_percent":5}));
    assert!(!m.heavy_42_enabled("red"));
    report(&mut m,json!({"launcher_loss_percent":4.99}));
    assert!(m.heavy_42_enabled("red"));
    m.tick += 80;
    assert!(!m.heavy_42_enabled("red"));
    m.robots[i].last_shot_time = m.time();
    report(&mut m,json!({"main_offline":true}));
    m.tick += 60;
    m.update_42_masks();
    assert!(!m.heavy_42_enabled("red"));
    report(&mut m,json!({"main_offline":false,"ammo":0}));
    assert!(!m.heavy_42_enabled("red"));
    report(&mut m,json!({"ammo":1}));
    assert!(m.heavy_42_enabled("red"));
}

#[test]
fn forfeit_preserves_live_results_and_settles_pre_match_separately() {
    for tick in [0, 2400] {
        let mut m = court();
        m.tick = tick;
        m.bases.get_mut("red").unwrap().hp = 4300.;
        m.teams.get_mut("blue").unwrap().attack_damage = 234.;
        m.process_referee_commands(Some(&json!([{"kind":"forfeit","team":"red"}])));
        assert_eq!(m.winner.as_deref(),Some("blue"));
        assert_eq!(m.bases["red"].hp,if tick==0 {10000.} else {4300.});
        assert_eq!(m.teams["blue"].attack_damage,if tick==0 {0.} else {234.});
        assert_eq!(m.teams["blue"].control,Some(if tick==0 {1680} else {0}));
        assert_eq!(m.time(), if tick==0 {420.} else {120.});
    }
}

#[test]
fn safety_stop_deadline_and_air_red_card_stop_the_entire_fleet() {
    for (started, tick, red) in [(true,100,false),(true,101,true),(false,0,true)] {
        let mut m = court();
        let i = robot(&m,"red-6");
        if started {
            m.process_referee_commands(Some(&json!([{"kind":"air_emergency","robot":"red-6"}])));
        }
        m.tick = tick;
        m.settle_equipment_2027();
        if !m.robots[i].red_card {
            m.process_referee_commands(Some(&json!([{"kind":"air_stop","robot":"red-6"}])));
        }
        assert_eq!(m.robots[i].red_card, red);
        assert!(m.robots[i].drones.iter().all(|d| d.state=="disabled" && d.motor_thrust==0.));
    }
}

#[test]
fn drone_airspace_brakes_at_both_stations_enemy_supply_and_sidelines() {
    for (start, direction, stop) in [
        ([18., 2., 2.2], 1., 24.49),
        ([9., 0.8, 2.2], -1., 2.3),
        ([19., 14.2, 2.2], 1., 25.7),
        ([20., 10., 2.2], 1., 28.),
        ([8., 13., 2.2], -1., 0.), // own supply is open
    ] {
        let mut m = Engine::new_with_lineups(42, 60., "rmuc2027",
            Some(["red","blue"].map(|team| (team.to_string(),vec![crate::Deployment {slot:6,model:2761}])).into())).unwrap();
        let i = robot(&m,"red-6");
        let d = &mut m.robots[i].drones[0];
        d.state = "flying".into();
        [d.x,d.y,d.z] = start;
        d.land_at = 40.;
        m.physics.as_mut().unwrap().place_drone(i,0,start,[0.;3]);
        let cmd = json!({"red":{"6":{"drones":{"1":{"move":[direction,0.,0.]}}}}});
        for _ in 0..180 {
            m.advance(&cmd);
            assert!(!m.robots[i].red_card, "{start:?} {:?}", m.events);
        }
        let d = &m.robots[i].drones[0];
        assert!((0.07..0.55).contains(&((stop-d.x)*direction)), "{start:?} {} {} {}", d.x,d.y,d.z);
    }
}

#[test]
fn drone_routes_past_both_rune_faces() {
    for side in [-1.,1.] {
        let mut m = Engine::new_with_lineups(42, 60., "rmuc2027",
            Some(["red","blue"].map(|team| (team.to_string(),vec![crate::Deployment {slot:6,model:2761}])).into())).unwrap();
        let i = robot(&m,"red-6");
        let rune = &m.court.rune;
        let (x,y) = (n(rune,"x"),n(rune,"y"));
        let (s,c) = n(rune,"axis_yaw").sin_cos();
        let start = [x-4.*side*c,y-4.*side*s,2.2];
        let goal = [x+4.*side*c,y+4.*side*s,2.2];
        let d = &mut m.robots[i].drones[0];
        d.state = "flying".into();
        [d.x,d.y,d.z] = start;
        d.land_at = 40.;
        m.physics.as_mut().unwrap().place_drone(i,0,start,[0.;3]);
        let cmd = json!({"red":{"6":{"drones":{"1":{"goto":goal}}}}});
        for tick in 0..220 {
            m.advance(&cmd);
            let d = &m.robots[i].drones[0];
            let axial = (d.x-x)*c+(d.y-y)*s;
            let lateral = (d.y-y)*c-(d.x-x)*s;
            assert!(axial.abs()>0.60 || lateral.abs()>0.98, "{tick} {axial} {lateral}");
        }
        let d = &m.robots[i].drones[0];
        assert!((d.x-goal[0]).hypot(d.y-goal[1])<0.2, "{side} {} {}",d.x,d.y);
    }
}

#[test]
fn drone_guard_over_sideline_or_inside_dart_station_is_a_red_card() {
    for (id, x, y, rule) in [
        ("blue-6", 0.01, 5., "R51"),
        ("red-6", 27.99, 5., "R51"),
        ("blue-6", 1., 1., "R67"),
        ("red-6", 27., 14., "R67"),
        ("blue-6", 2., 13., "R61"),
    ] {
        let mut m = court();
        let i = robot(&m,id);
        m.robots[i].drones[0].state = "flying".into();
        m.physics.as_mut().unwrap().place_drone(i,0,[x,y,2.2],[0.;3]);
        m.advance(&json!({}));
        assert!(m.robots[i].red_card, "{id} {rule} {x} {y}");
        assert!(m.events.iter().any(|e| e["reason"]==rule), "{:?}",m.events);
    }
}

#[test]
fn drone_guard_touching_an_enemy_supply_prism_is_a_red_card() {
    let mut m = court();
    let i = robot(&m,"red-6");
    m.robots[i].drones[0].state = "flying".into();
    for (x,y,illegal) in [(1.,13.,false),(24.,2.,false),(24.48,2.,true)] {
        m.physics.as_mut().unwrap().place_drone(i,0,[x,y,2.],[0.;3]);
        m.advance(&json!({}));
        assert_eq!(m.robots[i].red_card,illegal);
    }
}
