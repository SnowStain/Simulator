use super::*;

fn setup(difficulty: u32) -> (Engine, usize) {
    let mut m = Engine::new(42, 420.0, "rmuc2027").unwrap();
    let h = m.robots.iter().position(|r| r.id == "red-1").unwrap();
    let z = m.arena.zones.iter().find(|z| z.id == "red_assembly").unwrap();
    m.robots[h].x = z.x;
    m.robots[h].y = z.y;
    m.robots[h].z = height_at(&m.arena, z.x, z.y);
    m.robots[h].carried_units = 2;
    m.robots[h].upright = 1.0;
    m.robots[h].quaternion = [0.0, 0.0, 0.0, 1.0];
    m.tick = 3600;
    m.teams.get_mut("red").unwrap().completed_difficulties = (1..difficulty).collect();
    m.assembly_rpc_2027(h, &json!({"assembly":difficulty}));
    // An attempt opens by unloading the ore into the gripper; these tests drive the core itself, so
    // they start from the stage the pre-stage hands over to.
    assert!(m.assemblies["red"].stage == "unloading", "{}", m.assemblies["red"].stage);
    let s = m.assemblies.get_mut("red").unwrap();
    s.stage = "moving".into();
    s.unload_step = 0;
    s.unload_elapsed = 0.0;
    s.ready_at = 0.0;
    (m, h)
}

fn ready(m: &mut Engine) {
    let s = m.assemblies.get_mut("red").unwrap();
    s.stage = "inserting".into();
    s.ready_at = 0.0;
    s.current_pose = s.pose;
}

fn align(m: &mut Engine, h: usize, core: usize) {
    let (point, direction, roll) = m.core_goal_2027("red", core).unwrap();
    let r = &mut m.robots[h];
    let secondary = core == 1 && r.arm_count == 2;
    if secondary { r.arm2_tip = point; } else { r.arm_tip = point; }
    let joints = if secondary { &mut r.arm2_joints } else { &mut r.arm_joints };
    joints[0] = direction[1].atan2(direction[0]);
    joints[3] = 0.0;
    joints[4] = -direction[2].atan2(direction[0].hypot(direction[1]));
    joints[5] = roll;
}

#[test]
fn failed_retry_preserves_pose_and_rotation_until_success() {
    let (mut m, h) = setup(3);
    let s = m.assemblies["red"].clone();
    m.fail_assembly_2027("red", "test_failure");
    m.assembly_rpc_2027(h, &json!({"assembly":3}));
    assert_eq!(m.assemblies["red"].pose, s.pose);
    assert_eq!(m.assemblies["red"].target_rotation, s.target_rotation);
    m.complete_assembly_2027("red", h, 3);
    // A finished assembly leaves the core re-initialising, so the next order has to wait it out.
    m.assembly_rpc_2027(h, &json!({"assembly":3}));
    assert_eq!(m.assemblies["red"].stage, "complete");
    m.assemblies.get_mut("red").unwrap().repeat_ready_at = 0.0;
    m.assembly_rpc_2027(h, &json!({"assembly":3}));
    assert!(m.assemblies["red"].stage == "unloading", "{}", m.assemblies["red"].stage);
    assert_ne!(m.assemblies["red"].pose, s.pose);
}

#[test]
fn insert_requires_actual_tool_contact() {
    let (mut m, h) = setup(1);
    ready(&mut m);
    m.robots[h].arm_tip = [-10.0; 3];
    for _ in 0..30 { m.assembly_rpc_2027(h, &json!({"assembly_insert":true})); }
    assert_eq!(m.assemblies["red"].inserted, 0.0);
    assert_eq!(m.robots[h].carried_units, 2);
    align(&mut m, h, 0);
    m.assembly_rpc_2027(h, &json!({"assembly_insert":true}));
    assert!(m.assemblies["red"].inserted > 0.0);
    assert_eq!(m.robots[h].carried_units, 1);
}

#[test]
fn player_level_two_from_both_recorded_stops() {
    // Stationary player poses at 92 s (red) and 183 s (blue). The original
    // wrist hit its yaw stop, leaving 133.42 mm and 108.02 mm respectively.
    let stops = [
        ("red", 13.520378072130391, 6.776452544842344, 0.5774207126258625, 1.0658858522904933,
            [0.005753931881655777, -0.0202776054992918, -0.507863533432572, -0.8611796226063986]),
        ("blue", 14.64972901286156, 8.158874385707293, 0.5774221029136727, -2.8265867348527616,
            [-0.021422919715666087, -0.004687441007408518, 0.9873801604684412, -0.15684229378893128]),
    ];
    let lineups = stops.iter().map(|&(team, ..)| {
        (team.to_string(), vec![Deployment { slot: 1, model: 2711 }])
    }).collect();
    let mut m = Engine::new_with_terrain(42, 420.0, "rmuc2027", Some(lineups), None, true).unwrap();
    for (team, x, y, z, heading, quaternion) in stops {
        let r = m.robots.iter_mut().find(|r| r.team == team).unwrap();
        (r.x, r.y, r.z, r.heading, r.quaternion) = (x, y, z, heading, quaternion);
        r.carried_units = 1;
        m.teams.get_mut(team).unwrap().completed_difficulties = vec![1];
    }
    m.physics = Some(physics::PhysicsWorld::new(&m.arena, &m.robots, &config().robot_designs));
    m.player_field = true;
    m.tick = 1840;
    // Issue only the current panel step. No direct changes to the tip,
    // joint state, socket pose or insertion progress.
    for tick in 0..320 {
        let mut commands = json!({});
        for (team, _, _, _, heading, _) in stops {
            let s = &m.assemblies[team];
            let mut action = json!({"brake":true,"heading":heading});
            if tick == 0 {
                action["assembly"] = json!(2);
            } else if s.stage == "inserting" {
                let key = if s.step_times[0].is_none() { "assembly_insert" }
                    else if s.step_times[1].is_none() { "assembly_lift" }
                    else { "assembly_confirm" };
                action[key] = json!(true);
            }
            commands[team]["1"] = action;
        }
        m.advance(&commands);
        if stops.iter().all(|&(team, ..)| m.assemblies[team].stage == "complete") { break; }
    }
    for (team, ..) in stops {
        assert_eq!(m.assemblies[team].stage, "complete", "{team}: {}", m.assembly_snapshots()[team]);
        assert_eq!(m.teams[team].completed_difficulties, [1, 2]);
        assert_eq!(m.robots.iter().find(|r| r.team == team).unwrap().units_on_board(), 0);
    }
}

#[test]
fn player_flip_keeps_the_same_feed_line() {
    for grade in [3, 4] {
        let (mut m, _) = setup(grade);
        m.player_field = true;
        ready(&mut m);
        for side in 0..if grade == 4 { 2 } else { 1 } {
            let mut progress = m.assemblies["red"].core(side);
            progress.inserted = 0.1;
            progress.lifted = 0.1;
            m.assemblies.get_mut("red").unwrap().set_core(side, progress.clone());
            let (_, axis, _) = m.core_goal_2027("red", side).unwrap();
            for angle in (9..=90).step_by(9) {
                progress.flipped = angle as f64;
                m.assemblies.get_mut("red").unwrap().set_core(side, progress.clone());
                let (_, feed, _) = m.core_goal_2027("red", side).unwrap();
                assert_eq!(feed, axis, "grade {grade}, core {side}, flip {angle}");
            }
        }
    }
}

#[test]
fn wrist_roll_must_match_the_unit_during_confirmation() {
    let (mut m, h) = setup(3);
    ready(&mut m);
    let s = m.assemblies.get_mut("red").unwrap();
    s.inserted = 0.1; s.lifted = 0.1; s.flipped = 90.0; s.rotation = s.target_rotation;
    align(&mut m, h, 0);
    m.robots[h].arm_joints[5] += std::f64::consts::PI;
    for _ in 0..20 { m.assembly_rpc_2027(h, &json!({"assembly_confirm":true})); }
    assert!(!m.assemblies["red"].confirmed);
    align(&mut m, h, 0);
    m.tick += 21;
    for _ in 0..5 { m.assembly_rpc_2027(h, &json!({})); }
    m.assembly_rpc_2027(h, &json!({"assembly_confirm":true}));
    assert_eq!(m.assemblies["red"].stage, "complete");
}

#[test]
fn lower_difficulties_have_no_artificial_attempt_timeout() {
    for difficulty in 1..=3 {
        let (mut m, _) = setup(difficulty);
        ready(&mut m);
        m.assemblies.get_mut("red").unwrap().buffer_until = m.time();
        m.assembly_after_step_2027();
        assert_eq!(m.assemblies["red"].stage, "inserting");
    }
}

#[test]
fn level_four_clock_starts_on_arrival_and_expires_at_45_seconds() {
    for with_command in [false, true] {
        let (mut m, h) = setup(4);
        let snapshot = |m: &Engine| {
            let mut out = json!({});
            m.assembly_snapshot_2027("red", &mut out);
            out["attempt_remaining_s"].as_f64()
        };
        let keep_card = |m: &mut Engine| {
            m.assemblies.get_mut("red").unwrap().buffer_until = m.time();
        };
        // Simulate a delayed arrival. Time spent travelling cannot use up the attempt.
        m.tick += 1000;
        keep_card(&mut m);
        m.assembly_after_step_2027();
        assert_eq!(m.assemblies["red"].stage, "moving");
        assert_eq!(snapshot(&m), None);
        let s = m.assemblies.get_mut("red").unwrap();
        s.current_pose = s.pose;
        m.assembly_after_step_2027();
        assert_eq!(snapshot(&m), Some(45.0));
        m.tick += 899;
        keep_card(&mut m);
        m.assembly_after_step_2027();
        assert_eq!(m.assemblies["red"].stage, "inserting");
        assert!((snapshot(&m).unwrap() - 0.05).abs() < 1e-8);
        m.tick += 1;
        assert_eq!(snapshot(&m), Some(0.0));
        if with_command {
            align(&mut m, h, 0);
            m.assembly_rpc_2027(h, &json!({"assembly_insert":true}));
        } else {
            m.assembly_after_step_2027();
        }
        assert_eq!(m.assemblies["red"].stage, "failed");
        assert!(m.events.iter().any(|e| e["reason"] == "timeout"));
        assert_eq!(m.robots[h].carried_units, 2);
    }
}

#[test]
fn early_confirmation_locks_for_one_second_without_extending_on_retry() {
    for (depth, lift) in [(0.05, 0.0), (0.1, 0.05)] {
        let (mut m, h) = setup(2);
        ready(&mut m);
        let s = m.assemblies.get_mut("red").unwrap();
        s.inserted = depth;
        s.lifted = lift;
        align(&mut m, h, 0);
        assert_eq!(m.assembly_alignment_error_2027(h, 0), None);
        let confirm = json!({"assembly_confirm":true});
        m.assembly_rpc_2027(h, &confirm);
        let deadline = m.time() + 1.0;
        assert_eq!(m.assemblies["red"].retry_at, deadline);
        m.tick += 10;
        m.assembly_rpc_2027(h, &confirm);
        assert_eq!(m.assemblies["red"].retry_at, deadline);
        let s = m.assemblies.get_mut("red").unwrap();
        s.inserted = 0.1;
        s.lifted = 0.1;
        align(&mut m, h, 0);
        m.tick += 9;
        m.assembly_rpc_2027(h, &confirm);
        assert_eq!(m.assemblies["red"].stage, "inserting");
        m.tick += 1;
        m.assembly_rpc_2027(h, &confirm);
        assert_eq!(m.assemblies["red"].stage, "complete");
    }
}

#[test]
fn level_four_pair_deadline_runs_even_without_step_commands() {
    let (mut m, _) = setup(4);
    ready(&mut m);
    let now = m.time();
    let s = m.assemblies.get_mut("red").unwrap();
    s.ready_at = now; s.buffer_until = now; s.step_times[0] = Some(now - 5.1);
    m.assembly_after_step_2027();
    assert_eq!(m.assemblies["red"].stage, "failed");
    assert!(m.events.iter().any(|e| e["reason"] == "pair_window"));
}

#[test]
fn default_infantry_performance_is_hp_and_cooling() {
    let m = Engine::new(42, 420.0, "rmuc2027").unwrap();
    for r in m.robots.iter().filter(|r| r.role == "infantry") {
        assert_eq!((r.chassis_profile.as_str(), r.weapon_profile.as_str()), ("hp", "cooling"));
        assert_eq!((r.max_hp, r.power_limit, r.max_heat, r.cooling_rate), (200.0, 45.0, 40.0, 12.0));
    }
}

fn rune_shot(m: &mut Engine, team: &str, offset: f64) {
    let arm = m.runes[team].lit[0];
    let [x, y, z] = m.rune_target_points(team)[arm];
    let yaw = n(&m.arena.rune, "axis_yaw");
    let sign = if team == "red" { 1.0 } else { -1.0 };
    let p = Projectile {
        id: 1, source: format!("{team}-3"), team: team.into(), role: "infantry".into(),
        x: x - sign * yaw.cos() * 0.1, y: y - sign * yaw.sin() * 0.1, z: z + offset,
        vx: sign * yaw.cos() * 25.0, vy: sign * yaw.sin() * 25.0, vz: 0.0,
        remaining: 10.0, damage: 20.0, radius: 0.0084, deployed: false,
    };
    m.projectiles.push(p);
    m.micro_dt = physics::PHYSICS_DT;
    m.fly_projectiles();
}

#[test]
fn rune_player_field_both_faces_take_real_shots_and_small_buff_expires() {
    let mut m = Engine::new(42, 420.0, "rmuc2027").unwrap();
    m.advance(&json!({"player_drive":true, "player_field":true, "red":{"3":{"rune_start":true}}, "blue":{"7":{"rune_start":true}}}));
    for team in ["red", "blue"] {
        assert_eq!(m.runes[team].status, "activating");
        assert_eq!(m.runes[team].small_chances, 0);
        for expected in 1..=5 {
            rune_shot(&mut m, team, 0.0);
            assert_eq!(m.runes[team].hit_count, expected, "{team}");
        }
        assert_eq!(m.runes[team].defense, 0.25);
        assert_eq!(m.runes[team].active_until, m.time() + 45.0);
    }
    let i = m.robots.iter().position(|r| r.id == "red-3").unwrap();
    let before = m.robots[i].experience;
    m.gain_xp_2027(i, 100.0);
    assert_eq!(m.robots[i].experience, before + 200.0);
    m.tick += 901;
    m.update_rune_motor();
    assert_eq!(m.runes["red"].status, "idle");
    assert_eq!(m.runes["red"].defense, 0.0);
}

#[test]
fn rune_grants_accumulate_and_a_held_request_spends_one_chance() {
    let mut m = Engine::new(42, 420.0, "rmuc2027").unwrap();
    let request = json!({"rune_start":true});
    let red = m.robots.iter().position(|r| r.id == "red-3").unwrap();
    let heavy = m.robots.iter().position(|r| r.id == "red-1").unwrap();
    m.rulebook_rpc_2027(heavy, &request);
    m.robots[red].weak = true;
    m.rulebook_rpc_2027(red, &request);
    assert_eq!(m.runes["red"].small_chances, 1);
    m.robots[red].weak = false;
    for (second, small, large) in [(0, 1, 0), (90, 2, 0), (180, 2, 1), (255, 2, 2), (330, 2, 3)] {
        m.tick = second * 20;
        m.advance(&json!({}));
        assert_eq!((m.runes["red"].small_chances, m.runes["red"].large_chances), (small, large));
    }
    m.rulebook_rpc_2027(red, &request);
    m.rulebook_rpc_2027(red, &request);
    assert_eq!(m.runes["red"].large_chances, 2);
    assert_eq!(m.runes["red"].lit.len(), 2);
    assert_eq!(m.runes["blue"].large_chances, 3);
    rune_shot(&mut m, "red", 0.0);
    m.tick += 20;
    m.update_rune_motor();
    assert_eq!(m.runes["red"].rounds, 1);
    m.tick += 50;
    m.update_rune_motor();
    let r = &m.runes["red"];
    assert_eq!((r.rounds, r.hit_count, r.large_chances), (0, 0, 2));
    assert_eq!(r.status, "activating");
}

#[test]
fn rune_large_single_and_double_finishes_shrink_only_the_scoring_face() {
    let mut m = Engine::new(42, 420.0, "rmuc2027").unwrap();
    m.tick = 3600;
    m.runes.get_mut("red").unwrap().large_chances = 3;
    m.start_rune_2027("red");
    let xp = |m: &Engine| m.robots.iter().filter(|r| r.team == "red" && r.role == "infantry")
        .map(|r| r.experience).sum::<f64>();
    let before = xp(&m);
    for _ in 0..5 {
        rune_shot(&mut m, "red", 0.0);
        assert_eq!(m.runes["red"].pair_deadline, m.time() + 1.0);
        m.tick += 20;
        m.update_rune_motor();
    }
    let r = &m.runes["red"];
    assert_eq!((r.hit_count, r.rounds, r.status.as_str()), (5, 5, "active"));
    assert_eq!((r.attack, r.defense, r.cooling, r.active_until-m.time()), (3.0, 0.5, 5.0, 30.0));
    assert_eq!(xp(&m)-before, 750.0);
    m.tick = 5100;
    m.update_rune_motor();
    m.start_rune_2027("red");
    assert_eq!(m.rune_snapshots()["red"]["min_ring"], 4.0);
    rune_shot(&mut m, "red", 0.120);
    assert_eq!(m.runes["red"].hit_count, 0);
    for _ in 0..10 {
        rune_shot(&mut m, "red", 0.100);
    }
    let r = &m.runes["red"];
    assert_eq!((r.hit_count, r.attack, r.defense, r.cooling, r.active_until-m.time()), (10, 1.5, 0.25, 2.0, 60.0));
    assert_eq!(m.rune_min_ring_2027("blue"), 1.0);
    m.tick = 6600;
    m.update_rune_motor();
    m.start_rune_2027("red");
    assert_eq!(m.rune_snapshots()["red"]["min_ring"], 7.0);
    rune_shot(&mut m, "red", 0.070);
    assert_eq!(m.runes["red"].hit_count, 0);
    rune_shot(&mut m, "red", 0.050);
    assert_eq!(m.runes["red"].hit_count, 1);
    m.tick += 400;
    m.update_rune_motor();
    assert_eq!(m.runes["red"].status, "idle");
    assert_eq!(m.runes["red"].hit_count, 0);
}

#[test]
fn rune_fifth_group_first_hit_before_deadline_earns_the_buff() {
    let mut m = Engine::new(42, 420.0, "rmuc2027").unwrap();
    m.tick = 3600;
    m.runes.get_mut("blue").unwrap().large_chances = 1;
    m.start_rune_2027("blue");
    m.tick += 390;
    m.update_rune_motor();
    for _ in 0..9 { rune_shot(&mut m, "blue", 0.0); }
    m.tick += 10;
    m.update_rune_motor();
    assert_eq!(m.runes["blue"].status, "active");
    assert_eq!(m.runes["blue"].active_until - m.time(), 50.0);
    assert_eq!(m.large_activations("blue"), 1);
}

#[test]
fn rune_has_rulebook_constant_and_reset_sine_motion() {
    let mut m = Engine::new(42, 420.0, "rmuc2027").unwrap();
    let constant = std::f64::consts::PI / 3.0;
    for t in [0.0, 40.0, 179.0, 200.0] {
        assert!((m.rune_motor_rates_2027(t).0 - constant).abs() < 1e-12);
        assert_eq!(m.rune_motor_rates_2027(t).1, 0.0);
    }
    m.tick = 3600;
    m.runes.get_mut("red").unwrap().large_chances = 2;
    m.start_rune_2027("red");
    let (a, w) = (m.rune_a, m.rune_omega);
    assert!((m.rune_motor_rates_2027(180.0).0 - (2.090 - a)).abs() < 1e-12);
    assert!((m.rune_motor_rates_2027(181.0).0 - (a*w.sin() + 2.090-a)).abs() < 1e-12);
    m.runes.get_mut("red").unwrap().status = "idle".into();
    assert!((m.rune_motor_rates_2027(181.0).0 - constant).abs() < 1e-12);
    m.tick = 3620;
    m.start_rune_2027("red");
    assert_ne!((m.rune_a,m.rune_omega), (a,w));
    assert!((m.rune_motor_rates_2027(181.0).0 - (2.090-m.rune_a)).abs() < 1e-12);
}

#[test]
fn a_tool_line_the_arm_cannot_hold_does_not_deadlock_the_flip() {
    // The heavy levers the unit up with the jaws; on a tilted core the wrist saturates and can no
    // longer match the required tool line. Grade 3 used to freeze there — the flip that would have
    // moved the goal waited for an alignment the arm could never reach. Only the tool's position is
    // gated now, so the flip still ripples through to completion.
    let (mut m, h) = setup(3);
    ready(&mut m);
    {
        let s = m.assemblies.get_mut("red").unwrap();
        s.inserted = 0.1;
        s.lifted = 0.1;
        s.flipped = 0.0;
    }
    align(&mut m, h, 0);
    let before = m.assemblies["red"].core(0).flipped;
    // Saturated wrist: the tip is still on the unit, the tool line is ~45° off the goal.
    m.robots[h].arm_joints[4] = -1.0;
    for _ in 0..6 {
        m.assembly_rpc_2027(h, &json!({"assembly_flip":true}));
    }
    let after = m.assemblies["red"].core(0).flipped;
    assert_eq!(before, 0.0);
    assert!(after > 0.0, "the flip stalled while the tool line was out of reach");
    // A tool that has left the core still blocks it.
    let (point, _, _) = m.core_goal_2027("red", 0).unwrap();
    m.robots[h].arm_tip = [point[0] + 0.5, point[1], point[2]];
    let held = m.assemblies["red"].core(0).flipped;
    m.assembly_rpc_2027(h, &json!({"assembly_flip":true}));
    assert_eq!(m.assemblies["red"].core(0).flipped, held, "the unit left the core");
}

#[test]
fn all_assembly_grades_accept_aligned_sequential_operations() {
    for difficulty in 1..=4 {
        let (mut m, h) = setup(difficulty);
        ready(&mut m);
        let now = m.time();
        m.assemblies.get_mut("red").unwrap().started = now;
        let mut next_core = 0;
        for _ in 0..300 {
            let core = if difficulty == 4 { next_core } else { 0 };
            align(&mut m, h, core);
            let rotate = m.assemblies["red"].core(core).target_rotation;
            m.assembly_rpc_2027(h, &json!({"assembly_core":core,"assembly_insert":true,
                "assembly_lift":true,"assembly_flip":true,"assembly_rotate":rotate,"assembly_confirm":true}));
            if m.assemblies["red"].stage == "complete" { break; }
            next_core = 1-next_core;
            m.tick += 2;
            m.assemblies.get_mut("red").unwrap().buffer_until = m.time();
            m.assembly_after_step_2027();
            assert_ne!(m.assemblies["red"].stage,"failed","grade {difficulty}");
        }
        assert_eq!(m.assemblies["red"].stage,"complete","grade {difficulty}");
        assert!(m.teams["red"].completed_difficulties.contains(&difficulty));
        assert_eq!(m.robots[h].carried_units, if difficulty == 4 {0} else {1});
    }
}

#[test]
fn four_real_units_reject_overflow_return_reload_and_recover_once() {
    for model in [2711, 2712, 2713] {
        let list = vec![Deployment { slot: 1, model }];
        let lineups = Some([("red".into(), list.clone()), ("blue".into(), list)].into());
        let mut m = Engine::new_with_lineups(42, 420.0, "rmuc2027", lineups).unwrap();
        let h = m.robots.iter().position(|r| r.id == "red-1").unwrap();
        assert_eq!(m.robots[h].unit_capacity(), if model == 2712 { 4 } else { 3 });
        if model != 2712 {
            assert!(m.robots[h].dual_cargo.is_none());
            continue;
        }
        let station = m.arena.field_geometry["fixtures"].as_array().unwrap().iter()
            .find(|f| f["kind"] == "resource" && f["team"] == "red").unwrap();
        let (point, dir) = (&station["pick_point"], &station["pick_dir"]);
        let (dx, dy) = (dir[0].as_f64().unwrap(), dir[1].as_f64().unwrap());
        let r = &mut m.robots[h];
        r.x = point[0].as_f64().unwrap() - dx * 0.48;
        r.y = point[1].as_f64().unwrap() - dy * 0.48;
        r.z = height_at(&m.arena, r.x, r.y);
        r.heading = dy.atan2(dx);
        r.aim = r.heading;
        r.quaternion = [0., 0., (r.heading / 2.).sin(), (r.heading / 2.).cos()];
        m.physics = Some(physics::PhysicsWorld::new(&m.arena, &m.robots, &config().robot_designs));
        let cmd = json!({"red":{"1":{"pick_unit":true,"brake":true,"heading":dy.atan2(dx)}}});
        for count in 1..=4 {
            for _ in 0..350 {
                m.advance(&cmd);
                if m.robots[h].units_on_board() == count { break; }
            }
            assert_eq!(m.robots[h].units_on_board(), count);
            assert_eq!(m.teams["red"].energy_units_left, Some(6-count));
        }
        for _ in 0..60 { m.advance(&cmd); }
        assert!(m.robots[h].unit_pickup.is_none());
        let cargo = m.robots[h].dual_cargo.clone().unwrap();
        assert_eq!(cargo.extension, 0.);
        assert_eq!(m.snapshot()["robots"][h]["dual_cargo"], json!(cargo));
        for id in [cargo.bays[0].unwrap(), cargo.hands[1].unwrap()] {
            for _ in 0..2 { m.request_pickup(h, &json!({"return_unit":id})); }
            assert_eq!(m.robots[h].units_on_board(), 3);
            assert_eq!(m.teams["red"].energy_units_left, Some(3));
            assert!(!m.collected["red"].contains(&id));
            assert!(m.robots[h].dual_cargo.as_ref().unwrap().next_arm().is_some());
            for _ in 0..350 {
                m.advance(&cmd);
                if m.robots[h].units_on_board() == 4 { break; }
            }
            assert_eq!(m.robots[h].units_on_board(), 4);
            assert_eq!(m.teams["red"].energy_units_left, Some(2));
        }
        let c = m.robots[h].dual_cargo.clone().unwrap();
        let mut ids = m.collected["red"].clone();
        ids.sort(); ids.dedup();
        assert_eq!(ids.len(), 4);
        assert!(c.hands.iter().chain(&c.bays).all(|id| ids.contains(&id.unwrap())));
        let z = m.arena.zones.iter().find(|z| z.id == "red_assembly").unwrap();
        let r = &mut m.robots[h];
        r.x=z.x; r.y=z.y; r.z=height_at(&m.arena,z.x,z.y);
        r.quaternion=[0.,0.,0.,1.]; r.upright=1.; r.vx=0.; r.vy=0.;
        m.tick=3600;
        m.teams.get_mut("red").unwrap().completed_difficulties=vec![1,2,3];
        m.assembly_rpc_2027(h, &json!({"assembly":4}));
        ready(&mut m);
        m.assemblies.get_mut("red").unwrap().started=m.time();
        for side in [1, 1, 0, 0] {
            align(&mut m, h, side);
            m.assembly_rpc_2027(h, &json!({"assembly_core":side,"assembly_insert":true}));
            assert_eq!(m.assemblies["red"].core_sources.unwrap()[side], c.hands[side]);
            assert_eq!(m.robots[h].units_on_board(), 2+side as u32);
        }
        assert_eq!(m.assemblies["red"].core_units, 2);
        align(&mut m, h, 1);
        m.assembly_rpc_2027(h, &json!({"assembly_core":1,"assembly_extract":true}));
        assert_eq!(m.robots[h].dual_cargo.as_ref().unwrap().hands, [None, c.hands[1]]);
        m.tick += 80;
        for _ in 0..2 { m.salvage_core_units("red"); }
        assert_eq!(m.teams["red"].energy_units_left, Some(3));
        assert!(!m.collected["red"].contains(&c.hands[0].unwrap()));
        m.ground_death_2027(h);
        assert_eq!(m.teams["red"].energy_units_left, Some(4));
        assert_eq!(m.robots[h].units_on_board(), 2);
        assert_eq!(m.robots[h].dual_cargo.as_ref().unwrap().bays, c.bays);
        assert!(c.bays.iter().all(|id| m.collected["red"].contains(&id.unwrap())));
    }
}

#[test]
fn dual_arms_use_independent_physical_poses_and_target_rotations() {
    let list = vec![Deployment {slot:1, model:2712}];
    let lineups = Some([("red".to_string(), list.clone()), ("blue".to_string(), list)].into());
    let mut m = Engine::new_with_lineups(42,420.0,"rmuc2027",lineups).unwrap();
    let h = m.robots.iter().position(|r| r.id == "red-1").unwrap();
    let z = m.arena.zones.iter().find(|z| z.id == "red_assembly").unwrap();
    let r = &mut m.robots[h];
    r.x=z.x; r.y=z.y; r.z=height_at(&m.arena,z.x,z.y);
    r.quaternion=[0.0,0.0,0.0,1.0];r.upright=1.0;
    let ids = resource_2027::seats("red");
    r.dual_cargo.as_mut().unwrap().hands = [Some(ids[0].instance), Some(ids[1].instance)];
    m.tick=3600;
    m.teams.get_mut("red").unwrap().completed_difficulties=vec![1,2,3];
    m.assembly_rpc_2027(h,&json!({"assembly":4}));
    ready(&mut m);
    let now=m.time();
    m.assemblies.get_mut("red").unwrap().started=now;
    assert_ne!(m.assemblies["red"].target_rotation,m.assemblies["red"].core(1).target_rotation);
    align(&mut m,h,0);align(&mut m,h,1);
    m.robots[h].arm2_joints[5]+=std::f64::consts::PI;
    m.assembly_rpc_2027(h,&json!({"assembly_core":2,"assembly_insert":true}));
    assert!(m.assemblies["red"].inserted>0.0);
    assert_eq!(m.assemblies["red"].core(1).inserted,0.0);
    for _ in 0..200 {
        align(&mut m,h,0);align(&mut m,h,1);
        let a=m.assemblies["red"].core(0).target_rotation;
        let b=m.assemblies["red"].core(1).target_rotation;
        m.assembly_rpc_2027(h,&json!({"assembly_core":2,"assembly_insert":true,"assembly_lift":true,
            "assembly_flip":true,"assembly_rotate":a,"assembly_rotate2":b,"assembly_confirm":true}));
        if m.assemblies["red"].stage=="complete" {break;}
        m.tick+=2;
        m.assemblies.get_mut("red").unwrap().buffer_until=m.time();
        m.assembly_after_step_2027();
        assert_ne!(m.assemblies["red"].stage,"failed");
    }
    assert_eq!(m.assemblies["red"].stage,"complete");
}

#[test]
fn flip_rotates_the_tool_ninety_degrees_for_tilted_and_vertical_cores() {
    let (mut m, _) = setup(3);
    ready(&mut m);
    for phi in [0.0,30.0,60.0,90.0] {
        let s=m.assemblies.get_mut("red").unwrap();
        s.current_pose[4]=phi;s.flipped=0.0;
        let (_,before,_)=m.core_goal_2027("red",0).unwrap();
        m.assemblies.get_mut("red").unwrap().flipped=90.0;
        let (_,after,_)=m.core_goal_2027("red",0).unwrap();
        let length=after.iter().map(|v|v*v).sum::<f64>().sqrt();
        let dot=before.iter().zip(after).map(|(a,b)|a*b).sum::<f64>();
        assert!((length-1.0).abs()<1e-9,"phi {phi}");
        assert!(dot.abs()<1e-9,"phi {phi}");
    }
}

#[test]
fn level_four_grip_follows_both_pivots_in_each_teams_head_frame() {
    let (mut m, _) = setup(4);
    for team in ["red", "blue"] {
        let s = m.assemblies.get_mut(team).unwrap();
        s.current_pose = [0.0, 0.2, 0.6, 0.0, 90.0, 0.0];
        s.stage = "inserting".into();
        s.ready_at = 0.0;
        for side in [0, 1] {
            let (e, normal, tangent) = m.core_entry_2027(team, side).unwrap();
            for (p, q, expected) in [
                (0., 0., [-0.025, 0., 0.100]),
                (90., 0., [-0.061, 0., 0.352]),
                (90., 90., [-0.061, 0.129, 0.223]),
                (90., -90., [-0.061, -0.129, 0.223]),
            ] {
                let mut c = m.assemblies[team].core(side);
                c.inserted = 0.100;
                c.lifted = 0.100;
                c.flipped = p;
                c.rotation = q;
                m.assemblies.get_mut(team).unwrap().set_core(side, c);
                let (point, _, _) = m.core_goal_2027(team, side).unwrap();
                for k in 0..3 {
                    let target = e[k] + normal[k]*expected[0] + tangent[k]*expected[1]
                        + if k == 2 { expected[2] } else { 0.0 };
                    assert!((point[k]-target).abs()<1e-9, "{team} {side} {p} {q} {k}");
                }
            }
        }
    }
}

#[test]
fn borrowed_unit_stays_in_its_own_pose_until_salvage() {
    let (mut m, _) = setup(4);
    ready(&mut m);
    let s = m.assemblies.get_mut("red").unwrap();
    s.second.as_mut().unwrap().inserted = 0.1;
    s.second.as_mut().unwrap().rotation = 35.0;
    s.core_units = 1;
    let pose = s.current_pose;
    m.fail_assembly_2027("red", "pair_window");
    m.arm_goals(&vec![Action::default(); m.robots.len()]);
    let state = &m.assemblies["red"];
    assert_eq!(state.current_pose, pose);
    assert_eq!(state.core(1).inserted, 0.1);
    assert_eq!(state.core(1).rotation, 35.);
    m.tick = (state.recover_at.unwrap()/DT).ceil() as _;
    m.salvage_core_units("red");
    assert_eq!(m.assemblies["red"].core_units, 0);
    assert!(m.assemblies["red"].second.is_none());
}

#[test]
fn player_pose_bias_preserves_both_seeded_q_targets_and_legal_positions() {
    let mut m = Engine::new_with_terrain(42, 420., "rmuc2027", None, None, true).unwrap();
    let h = m.robots.iter().position(|r| r.id == "red-1").unwrap();
    let z = m.arena.zones.iter().find(|z| z.id == "red_assembly").unwrap();
    let r = &mut m.robots[h];
    r.x=z.x; r.y=z.y; r.z=height_at(&m.arena,z.x,z.y);
    r.carried_units=2;
    m.tick=3600;
    m.teams.get_mut("red").unwrap().completed_difficulties=vec![1,2,3];
    let mut draw = |seed: i64, grade: u32, player: bool| {
        m.seed = seed;
        m.player_field = player;
        m.assemblies.insert("red".into(), rulebook::AssemblyState::new());
        m.assembly_rpc_2027(h, &json!({"assembly":grade}));
        let s = &m.assemblies["red"];
        assert_eq!(s.stage, "unloading");
        let draw = (s.pose, s.target_rotation, s.second.as_ref().map(|c|c.target_rotation));
        m.events.clear();
        draw
    };
    for grade in 1..=4 {
        let mut before = Vec::new();
        let mut after = Vec::new();
        let deviation = |p: [f64;6]| (p[3].to_radians().cos()*p[4].to_radians().sin()).acos().to_degrees();
        for i in 0..512_i64 {
            // Spread seeds across the full integer word, not just adjacent low bits.
            let seed = 42_i64.wrapping_add(i.wrapping_mul(0x9e3779b97f4a7c15_u64 as i64));
            let original = draw(seed, grade, false);
            let result = draw(seed, grade, true);
            assert_eq!(result, draw(seed, grade, true));
            assert!((-0.1..=0.).contains(&result.0[0]));
            assert!((0.1..=0.3).contains(&result.0[1]));
            assert!((0.5..=0.7).contains(&result.0[2]));
            if grade==4 { assert_eq!(result.0[1], 0.2); }
            assert_eq!((result.1,result.2), (original.1,original.2));
            assert_eq!(result.2.is_some(), grade==4);
            if grade==1 { assert_eq!(&original.0[3..], &result.0[3..]); }
            assert!(result.0[3].abs() <= original.0[3].abs());
            assert!((original.0[4]..=90.).contains(&result.0[4]));
            assert!(result.0[5].abs() <= original.0[5].abs());
            if seed==42 {
                println!("seed42 grade={grade} before={original:?} after={result:?}");
            }
            before.push(deviation(original.0));
            after.push(deviation(result.0));
        }
        before.sort_by(f64::total_cmp);
        after.sort_by(f64::total_cmp);
        let summary = |v: &[f64]| (v.iter().sum::<f64>()/v.len() as f64,v[v.len()*95/100],v[v.len()-1]);
        println!("pose grade={grade} count=512 mean/p95/max {:?} -> {:?}", summary(&before),summary(&after));
        if grade>1 {
            assert!(after[511]<before[511]);
            assert!(after[0]<after[511]);
        }
    }
}

#[test]
fn single_arm_can_visit_both_player_pins_with_panel_steps() {
    for team in ["red","blue"] {
        let list = vec![Deployment { slot: 1, model: 2711 }];
        let lineups = Some([("red".into(), list.clone()), ("blue".into(), list)].into());
        let mut m = Engine::new_with_terrain(42, 420., "rmuc2027", lineups, None, true).unwrap();
        let h=m.robots.iter().position(|r|r.team==team).unwrap();
        let zone=m.arena.zones.iter().find(|z|z.id==format!("{team}_assembly")).unwrap();
        let r=&mut m.robots[h];
        let heading=if team=="red" {std::f64::consts::FRAC_PI_2} else {-std::f64::consts::FRAC_PI_2};
        r.x=zone.x; r.y=zone.y; r.z=height_at(&m.arena,r.x,r.y);
        r.quaternion=[0.,0.,(heading/2.).sin(),(heading/2.).cos()];
        r.heading=heading;
        r.carried_units=2;
        m.teams.get_mut(team).unwrap().completed_difficulties=vec![1,2,3];
        m.physics=Some(physics::PhysicsWorld::new(&m.arena,&m.robots,&config().robot_designs));
        m.player_field=true;
        m.tick=4000;
        for tick in 0..1100 {
            let mut action=json!({"heading":heading,"brake":true});
            let s=&m.assemblies[team];
            if tick==20 {action["assembly"]=json!(4);}
            if s.stage=="inserting" {
                let (a,b)=(s.core(0),s.core(1));
                let side=if a.inserted<0.095-1e-8 {0}
                    else if b.inserted<0.1-1e-8 || b.lifted<0.05 {1}
                    else if a.lifted<0.1-1e-8 {0}
                    else if b.flipped<81. {1}
                    else {usize::from(a.confirmed)};
                let c=s.core(side);
                action["assembly_core"]=json!(side);
                if c.inserted<0.1-1e-8 {action["assembly_insert"]=json!(true);}
                else if c.lifted<0.1-1e-8 {action["assembly_lift"]=json!(true);}
                else if c.flipped<90. {action["assembly_flip"]=json!(true);}
                else if c.step_times[3].is_none() {action["assembly_rotate"]=json!(c.target_rotation);}
                else {action["assembly_confirm"]=json!(true);}
            }
            if s.stage=="complete" || s.stage=="failed" {break;}
            m.advance(&json!({(team):{"1":action}}));
        }
        let s=&m.assemblies[team];
        assert_eq!(s.stage,"complete","{team}: {}",m.assembly_snapshots()[team]);
        assert_eq!(m.assembly_snapshots()[team]["core_spacing_m"],0.4);
        let (home,_,_)=m.core_entry_2027(team,0).unwrap();
        let (other,_,_)=m.core_entry_2027(team,1).unwrap();
        assert!(((home[0]-other[0]).hypot(home[1]-other[1])-0.4).abs()<1e-9);
        assert_eq!(home[2],other[2]);
        for step in [0,1,3,4] {
            let (a,b)=(s.step_times[step].unwrap(),s.core(1).step_times[step].unwrap());
            assert!((a-b).abs() <= 5. && a.max(b) - s.started < 45.);
        }
    }
}

#[test]
fn player_dual_arm_can_turn_positive_q_at_lift_stop() {
    // Seed 7, red at the plinth. At Q=+6 degrees the old controller kept
    // asking the lift to move past its stop and the tip stayed 23.5 mm low.
    let list = vec![Deployment { slot: 1, model: 2712 }];
    let lineups = Some([("red".to_string(), list.clone()), ("blue".to_string(), list)].into());
    let mut m = Engine::new_with_terrain(7, 420.0, "rmuc2027", lineups, None, true).unwrap();
    let h = m.robots.iter().position(|r| r.id == "red-1").unwrap();
    let r = &mut m.robots[h];
    let heading = std::f64::consts::FRAC_PI_2;
    (r.x, r.y, r.z, r.heading) = (13.522781012629414, 6.625295991537119, 0.5779418158807083, heading);
    r.quaternion = [0.008263995887219404, -0.013526519309855125, -0.7069773923368146, -0.7070584886499659];
    let ids = resource_2027::seats("red");
    r.dual_cargo.as_mut().unwrap().bays = [Some(ids[0].instance), Some(ids[1].instance)];
    r.sync_bays();
    m.teams.get_mut("red").unwrap().completed_difficulties = vec![1, 2];
    m.physics = Some(physics::PhysicsWorld::new(&m.arena, &m.robots, &config().robot_designs));
    m.player_field = true;
    m.tick = 3200;
    // The entire operation up to and through the previous stall uses only
    // the selected panel step, without ever setting joint angles or the tip.
    for tick in 0..500 {
        let s = &m.assemblies["red"];
        let mut action = json!({"brake":true, "heading":heading});
        if tick == 0 {
            action["assembly"] = json!(3);
        } else if s.stage == "inserting" {
            if s.step_times[0].is_none() { action["assembly_insert"] = json!(true); }
            else if s.step_times[1].is_none() { action["assembly_lift"] = json!(true); }
            else if s.flipped < 90.0 { action["assembly_flip"] = json!(true); }
            else { action["assembly_rotate"] = json!(s.target_rotation); }
        }
        m.advance(&json!({"red":{"1":action}}));
        if m.assemblies["red"].rotation > 6.0 { break; }
    }
    assert_eq!(m.assemblies["red"].target_rotation, 55.0);
    assert!(m.assemblies["red"].rotation > 6.0, "{}", m.assembly_snapshots()["red"]);
    assert_eq!(m.robots[h].units_on_board(), 1);
}
