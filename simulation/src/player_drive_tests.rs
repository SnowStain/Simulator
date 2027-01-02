use super::*;

#[test]
fn player_held_trigger_stops_before_overheat_and_resumes() {
    let mut m = Engine::new_with_terrain(42, 420., "rmuc2027", None, None, true).unwrap();
    m.advance(&json!({"player_drive":true,"player_field":true}));
    let i = m.robots.iter().position(|r| r.team == "red" && r.role == "infantry").unwrap();
    let fire = json!({"red":{(m.robots[i].slot.to_string()):{"fire":true}}});
    m.robots[i].ammo = 50;
    m.robots[i].heat = m.robots[i].max_heat;
    m.advance(&fire);
    assert_eq!(m.robots[i].ammo, 50);
    for _ in 0..100 {
        m.advance(&fire);
        assert!(!m.robots[i].overheated);
    }
    assert!(m.robots[i].ammo < 50);
}

#[test]
fn player_strafe_brakes_the_old_course_without_snapping_or_losing_thrust() {
    for (model, side, legacy) in [(2733, -1., true), (2733, -1., false), (2734, 1., false), (2738, -1., false)] {
        let squad = vec![Deployment { slot: 4, model }];
        let teams = [("red".into(), squad.clone()), ("blue".into(), squad)].into();
        let mut m = Engine::new_with_terrain(42, 420., "rmuc2027", Some(teams), None, true).unwrap();
        m.court.terrain.clear();
        m.court.obstacles.clear();
        m.court.floor_slope_deg = 0.;
        m.apply_training_scenario(&json!({"robots":{"red-4":{"x":6.,"y":6.,"heading":0.}}})).unwrap();
        m.advance(&json!({"player_drive":true,"player_field":true,
            "red":{"4":{"profile":{"chassis":"power","weapon":"cooling"}}}}));
        for _ in 0..32 {
            m.advance(&json!({"red":{"4":{"heading":0.,"move":[0,0]}}}));
        }
        let drive = |x: f64, y: f64| {
            let mut action = json!({"heading":0.,"aim":0.,"power":60.,"move":[x,y]});
            if !legacy { action["direction_brake"] = json!(true); }
            json!({"red":{"4":action}})
        };
        for _ in 0..40 {
            m.advance(&drive(1., 0.));
            if m.robots[0].vx >= 2. { break; }
        }
        let r = &m.robots[0];
        assert!((2.0..2.1).contains(&r.vx));
        let start = r.x;
        for tick in 1..=20 {
            m.advance(&drive(0., side));
            let r = &m.robots[0];
            if tick == 1 { assert!(r.vx > 1. && r.vy * side > 0.); }
            if !legacy {
                let drift = r.x - start;
                assert!((0.0..0.5).contains(&drift), "{model} tick {tick}: drift {drift} m");
            }
            assert!(r.powered && r.motor_power_w <= 60.01, "{model}: {} W", r.motor_power_w);
        }
        let r = &m.robots[0];
        let drift = r.x - start;
        println!("{model} legacy={legacy} drift {drift:.3} m, vx {:.3}, vy {:.3}", r.vx, r.vy);
        if legacy {
            assert!((1.6..1.8).contains(&drift), "old replay changed: {drift}");
        } else {
            assert!(r.vx.abs() < 0.05 && r.vy * side > 1.);
        }
    }
}

fn rolling_balance(power: f64) -> Engine {
    let squad = vec![Deployment { slot: 4, model: 305 }];
    let lineups = [("red".into(), squad.clone()), ("blue".into(), squad)].into();
    let mut m = Engine::new_with_terrain(42, 420., "rmuc2027", Some(lineups), None, true).unwrap();
    m.advance(&json!({
        "player_drive":true, "player_field":true,
        "red":{"4":{"profile":{"chassis":"power","weapon":"cooling"}}}
    }));
    for _ in 0..32 {
        m.advance(&json!({"red":{"4":{"heading":0.,"aim":0.,"move":[0,0]}}}));
    }
    // Compare flicks at the original rolling entry speeds. The new full-stick
    // launch reaches top speed within this approach. A separate run below
    // tests a turn from full cruise, with enough room for the braking arc.
    // Assist raises available torque, not the referee speed reference.
    // At 60 W the 122 mm wheels top out below the 3.4 m/s entry.
    if power == 200. {
        m.robots[0].level = 5;
        m.apply_performance_2027(0, false);
        assert_eq!(m.robots[0].power_limit, 80.);
    }
    let entry = if power == 200. { 3.4 } else { 2.0 };
    for _ in 0..23 {
        if drive_balance(&mut m, 0., power).vx >= entry { break; }
    }
    assert_eq!(m.robots[0].id, "red-4");
    assert!(m.robots[0].vx > if power == 200. { 3.2 } else { 1.8 });
    m
}

fn drive_balance(m: &mut Engine, yaw: f64, power: f64) -> &Robot {
    m.advance(&json!({"red":{"4":{
        "move":[yaw.cos(), yaw.sin()], "heading":yaw, "aim":yaw, "power":power
    }}}));
    &m.robots[0]
}

fn check_balance_course(r: &Robot, yaw: f64) {
    let speed = r.vx.hypot(r.vy);
    let along = r.vx * yaw.cos() + r.vy * yaw.sin();
    assert!((r.heading - yaw).cos() > 12_f64.to_radians().cos(), "yaw {} vs {yaw}", r.heading);
    assert!(speed > 0.4 && along > speed * 15_f64.to_radians().cos(),
        "velocity ({}, {}) vs {yaw}", r.vx, r.vy);
}

#[test]
fn player_balance_flick_changes_the_path_while_holding_forward() {
    for (degrees, power, settle, limit) in [
        (-90_f64, 60., 14, 0.82), (90., 60., 14, 0.82),
        (180., 60., 20, 0.70), (-90., 200., 17, 1.65),
    ] {
        let mut m = rolling_balance(power);
        let start = m.robots[0].x;
        let yaw = degrees.to_radians();
        for tick in 1..=settle + 5 {
            let r = drive_balance(&mut m, yaw, power);
            assert!(r.x - start < limit, "{degrees} at {tick}: drift {}", r.x - start);
            if tick >= settle {
                check_balance_course(r, yaw);
            }
        }
    }
}

#[test]
fn player_balance_tracks_alternating_turns_without_releasing_forward() {
    let mut m = rolling_balance(60.);
    for degrees in [45_f64, -45., 45., -45., 0.] {
        let yaw = degrees.to_radians();
        for _ in 0..14 {
            drive_balance(&mut m, yaw, 60.);
        }
        check_balance_course(&m.robots[0], yaw);
    }
}

#[test]
fn player_dogleg_takes_a_real_riser() {
    take_riser("red-7","7",2771,false);
}

#[test]
fn player_heavy_takes_a_real_riser_with_either_tool() {
    take_riser("red-1","1",2711,false);
    take_riser("red-1","1",2711,true);
}

fn take_riser(id:&str,slot:&str,model:u32,fitted:bool) {
    let mut m=Engine::new(42,420.,"rmuc2027").unwrap();
    // Keep the same 290 mm approach clearance relative to the first tread.
    let tread=m.court.terrain.iter().find(|t|t.id=="red_high_point_south_step_2").unwrap();
    let edge=tread.y+tread.h;
    let i=m.robots.iter().position(|r|r.id==id).unwrap();
    let r=&mut m.robots[i];
    assert_eq!(r.model_slot,Some(model));
    if fitted {r.launcher="fitted".into();}
    assert_eq!(r.step_climb_m,0.);
    r.x=tread.x+tread.w/2.;
    r.y=edge+0.29;
    r.z=height_at(&m.court,r.x,r.y);
    r.heading=-std::f64::consts::FRAC_PI_2;
    r.quaternion=[0.,0.,(r.heading/2.).sin(),(r.heading/2.).cos()];
    m.physics=Some(physics::PhysicsWorld::new(&m.court,&m.robots,&config().robot_designs));
    m.advance(&json!({"player_drive":true,"player_field":true}));
    let mut triggered=false;
    let mut max_extension=0f64;
    let mut count=0;
    for tick in 0..38 {
        m.advance(&json!({"red":{(slot):{"climb":if tick<5 {1.0} else {0.0},"heading":-std::f64::consts::FRAC_PI_2}}}));
        let r=&m.robots[i];
        triggered|=m.events.iter().any(|e|e["type"]=="step_climb"&&e["robot"]==id);
        count+=m.events.iter().filter(|e|e["type"]=="step_climb"&&e["robot"]==id).count();
        max_extension=max_extension.max(r.suspension[0]-r.suspension[2]);
        if tick%3==0 {eprintln!("{} y {:.3} z {:.3} rear {:.3} front {:.3} pitch_q {:.3} active {}",tick,r.y,r.z,r.suspension[0],r.suspension[2],r.quaternion[1],triggered);}
    }
    assert!(triggered);
    assert!(max_extension>0.15);
    let r=&m.robots[i];
    assert_eq!(count,1);
    assert!(r.y<edge && r.z>0.16 && r.upright>0.98);
    assert!((r.suspension[0]-r.suspension[2]).abs()<0.07);
}

#[test]
fn heavy_climbs_all_four_player_terrain_risers() { heavy_stair_run(0.,2711); }
#[test]
fn dogleg_corrects_oblique_approach() { for model in [2711,2712,2771]{heavy_stair_run(0.22,model);} }
#[test]
fn dogleg_descends_oblique_stair() {
    for model in [2712,2771,2711]{descend_stair(model);}
}
fn stair_engine(model:u32)->(Engine,usize,String){
    let slot=if model==2771 {7}else{1};
    let teams=["red","blue"].map(|team|(team.to_owned(),vec![Deployment{slot,model}]));
    let m=Engine::new_with_terrain(42,420.,"rmuc2027",Some(teams.into()),None,true).unwrap();
    let i=m.robots.iter().position(|r|r.team=="red"&&r.model_slot==Some(model)).unwrap();
    (m,i,slot.to_string())
}
fn descend_stair(model:u32) {
    let (mut m,i,slot)=stair_engine(model);
    let r=&mut m.robots[i];
    r.x=1.42;
    r.y=3.55;
    r.z=height_at(&m.court,r.x,r.y);
    let yaw=std::f64::consts::FRAC_PI_2+0.22;
    r.heading=yaw;
    r.quaternion=[0.,0.,(yaw/2.).sin(),(yaw/2.).cos()];
    m.physics=Some(physics::PhysicsWorld::new(&m.court,&m.robots,&config().robot_designs));
    m.advance(&json!({"player_drive":true,"player_field":true}));
    for _ in 0..140 {
        let r=&m.robots[i];
        assert!(r.upright>0.9,"model={model} y={} up={}",r.y,r.upright);
        let walk=r.y<5.5;
        m.advance(&json!({"red":{(slot.as_str()):{"move":[0.,if walk {1.} else {0.}],"heading":yaw}}}));
    }
    let r=&m.robots[i];
    assert!(r.y>5.35 && (r.z-height_at(&m.court,r.x,r.y)).abs()<0.03 && r.upright>0.98 && r.grounded,"model={model} {} {} {} {}",r.x,r.y,r.z,r.upright);
}
fn heavy_stair_run(offset:f64,model:u32) {
    let (mut m,i,slot)=if offset==0. {
        let m=Engine::new_with_terrain(42,420.,"rmuc2027",None,None,true).unwrap();
        let i=m.robots.iter().position(|r|r.id=="red-1").unwrap();
        (m,i,"1".to_owned())
    }else{stair_engine(model)};
    let r=&mut m.robots[i];
    r.x=1.42;
    r.y=5.35;
    r.z=height_at(&m.court,r.x,r.y);
    let heading=-std::f64::consts::FRAC_PI_2+offset;
    r.heading=heading;
    r.quaternion=[0.,0.,(heading/2.).sin(),(heading/2.).cos()];
    m.physics=Some(physics::PhysicsWorld::new(&m.court,&m.robots,&config().robot_designs));
    m.advance(&json!({"player_drive":true,"player_field":true}));
    let mut rises=Vec::new();
    // South stair: three narrow treads and the final high point.
    for _ in 0..152 {
        let walk=m.robots[i].y>3.55;
        m.advance(&json!({"red":{(slot.as_str()):{"move":[0.,if walk {-1.} else {0.}],"climb":1.,"heading":heading}}}));
        for e in &m.events {
            if e["type"]=="step_climb" && e["robot"]==m.robots[i].id { rises.push(e["rise"].as_f64().unwrap()); }
        }
    }
    let r=&m.robots[i];
    assert_eq!(rises.len(),4,"model={model} y={} z={} yaw={}",r.y,r.z,r.heading);
    assert!(rises.iter().all(|rise|(rise-0.2).abs()<0.001));
    assert!(r.y<3.75 && r.z>0.8 && r.upright>0.98 && r.grounded);
    assert!(r.wheel_loads_n.iter().all(|&load|load>0.));
}

#[test]
fn heavy_player_armor_hits_match_the_four_small_faces() {
    let mut m=Engine::new_with_terrain(42,420.,"rmuc2027",None,None,true).unwrap();
    m.advance(&json!({"player_drive":true,"player_field":true}));
    let r=m.robots.iter_mut().find(|r|r.id=="red-1").unwrap();
    r.quaternion=[0.,0.,0.,1.];
    let centers=r.armor_hit_centers_m.unwrap();
    assert!((centers[0][2]-centers[2][2]-0.095).abs()<1e-7);
    for (face,c) in centers.iter().enumerate() {
        let a=face as f64*std::f64::consts::FRAC_PI_2;
        let point=[r.x+c[0],r.y+c[1],r.z+c[2]];
        let hit=|offset:f64|physics::armor_hit(r,
            [point[0]+a.cos()*0.1-a.sin()*offset,point[1]+a.sin()*0.1+a.cos()*offset,point[2]],
            [-a.cos()*0.2,-a.sin()*0.2,0.],0.);
        assert_eq!(hit(0.067).unwrap().1,face);
        assert!(hit(0.068).is_none());
        let [u,v]=physics::armor_point_mm(r,face,point);
        assert!((u-67.5).abs()<1e-6 && (v-62.5).abs()<1e-6);
    }
}

#[test]
fn player_dogleg_mounts_the_measured_road_from_rest() {
    // Blue 7 against the straight edge of red_road. Collision stops the
    // chassis just short of the lip even when the player keeps driving.
    let mut m=Engine::new_with_terrain(42,420.,"rmuc2027",None,None,true).unwrap();
    let i=m.robots.iter().position(|r|r.id=="blue-7").unwrap();
    let r=&mut m.robots[i];
    assert_eq!(r.model_slot,Some(2771));
    let yaw=std::f64::consts::FRAC_PI_2;
    r.x=8.316;
    r.y=12.6133;
    r.z=height_at(&m.court,r.x,r.y);
    r.heading=yaw;
    r.aim=yaw;
    r.quaternion=[0.,0.,(yaw/2.).sin(),(yaw/2.).cos()];
    m.physics=Some(physics::PhysicsWorld::new(&m.court,&m.robots,&config().robot_designs));
    m.advance(&json!({"player_drive":true,"player_field":true}));
    let mut rises=Vec::new();
    for tick in 0..56 {
        let walk=m.robots[i].y<13.2;
        m.advance(&json!({"blue":{"7":{"move":[0.,if walk {1.} else {0.}],
            "heading":yaw,"aim":yaw,"climb":if tick>=15 {1.} else {0.}}}}));
        for e in &m.events {
            if e["type"]=="step_climb" && e["robot"]=="blue-7" {
                assert!(tick>=15);
                rises.push(e["rise"].as_f64().unwrap());
            }
        }
        if tick==14 {
            let r=&m.robots[i];
            assert!(r.grounded && r.y<12.91 && r.z<0.1);
        }
    }
    let r=&m.robots[i];
    assert_eq!(rises.len(),1,"y={} z={}",r.y,r.z);
    assert!((rises[0]-0.2).abs()<0.001);
    assert!(r.y>12.91 && r.z>0.2 && r.upright>0.98 && r.grounded,"y={} z={}",r.y,r.z);
}

// Reproduce with cargo test --manifest-path simulation/Cargo.toml --lib balance_power -- --nocapture
fn bench_speed(model:u32) -> f64 {
    match model {
        305 | 2735 => 9085. * 17. / 268. * std::f64::consts::TAU * 0.061 / 60.,
        _ => unreachable!(),
    }
}
fn balance_bench(model: u32) -> Engine {
    balance_bench_with_profile(model, "hp")
}
fn balance_bench_with_profile(model: u32, profile: &str) -> Engine {
    let squad = vec![Deployment { slot: 4, model }];
    let teams = [("red".into(), squad.clone()), ("blue".into(), squad)].into();
    let mut m = Engine::new_with_terrain(42, 420., "rmuc2027", Some(teams), None, true).unwrap();
    m.court.terrain.clear();
    m.court.obstacles.clear();
    m.court.floor_slope_deg = 0.;
    let r = &mut m.robots[0];
    assert_eq!(r.id, "red-4");
    r.x = 3.;
    r.y = 4.;
    r.z = 0.;
    r.heading = 0.;
    r.aim = 0.;
    r.quaternion = [0., 0., 0., 1.];
    m.physics = Some(physics::PhysicsWorld::new(
        &m.court,
        &m.robots,
        &config().robot_designs,
    ));
    m.select_profile_2027(
        0,
        &json!({"profile":{"chassis":profile,"weapon":"cooling"}}),
    );
    for _ in 0..20 {
        m.advance(
            &json!({"player_drive":true,"player_field":true,
            "red":{"4":{"move":[0.,0.],"heading":0.,"aim":0.}}}),
        );
    }
    m
}

#[test]
fn balance_power_cruise_braking_spin_and_depleted_assist() {
    for model in [305, 2735] {
        for mode in ["ordinary", "manual", "spin", "depleted", "reverse", "turn"] {
            let mut m = balance_bench(model);
            let spinning = matches!(mode, "spin" | "depleted");
            if mode == "depleted" {
                m.robots[0].supercap_energy_j = 0.;
            }
            if !spinning {
                m.robots[0].level = 8;
                m.apply_performance_2027(0, false);
            }
            let mut peak = 0_f64;
            let mut brake = 0_f64;
            let mut lateral = 0_f64;
            let mut speed = 0.;
            let mut before = 0.;
            let hold = if spinning {
                110
            } else if matches!(mode, "turn" | "reverse") {
                70
            } else {
                50
            };
            for tick in 0..hold + 28 {
                let r = &m.robots[0];
                let battery = r.battery_remaining_wh;
                let auxiliary = m.physics.as_ref().unwrap().auxiliary_j(0);
                let cap = r.supercap_energy_j;
                let mut action = json!({"move":[0.,0.],"aim":0.,"pitch":0.,"heading":0.});
                if spinning {
                    action = json!({"move":[0.,0.],"aim":0.,"pitch":0.,"yaw_rate":12.});
                } else if tick < hold {
                    let yaw = if mode == "turn" && tick >= hold - 30 {
                        std::f64::consts::FRAC_PI_2
                    } else {
                        0.
                    };
                    let sign = if mode == "reverse" && tick >= hold - 30 {
                        -1.
                    } else {
                        1.
                    };
                    action = json!({"move":[sign*yaw.cos(),sign*yaw.sin()],"aim":yaw,"heading":yaw,
                        "power":if mode=="manual"{200.}else{r.power_limit}});
                }
                m.advance(&json!({"red":{"4":action}}));
                let r = &m.robots[0];
                assert!(
                    r.powered && r.power_cutoff_until == 0.,
                    "{model} {mode} {tick}"
                );
                assert!(r.supercap_energy_j >= 0. && r.supercap_energy_j <= 1800.);
                assert!((cap - r.supercap_energy_j) / DT <= 24. * 12. + 1e-6);
                assert!(
                    r.power_w <= r.power_limit + 1e-6,
                    "{model} {mode} {tick} {}",
                    r.power_w
                );
                peak = peak.max(r.motor_power_w);
                if mode == "ordinary" && matches!(tick, 9 | 19 | 29 | 39) {
                    println!(
                        "{model} t={} speed={:.3} motor={:.2} supply={:.2} cap={:.2}",
                        (tick + 1) as f64 * DT,
                        r.vx,
                        r.motor_power_w,
                        r.power_w,
                        r.supercap_energy_j
                    );
                    if tick == 39 {
                        assert!((r.vx-bench_speed(model)).abs()<0.08);
                        // The two drives now have the same 122 mm tread and reduction.
                        // Net discharge includes charging again before the 2 s mark.
                        let draw = 1800. - r.supercap_energy_j;
                        assert!((124.0..129.).contains(&draw), "{model}: {draw} J");
                    }
                }
                if tick == 39 {
                    speed = r.vx;
                }
                if tick == hold - 21 {
                    before = r.supercap_energy_j;
                }
                if tick >= hold {
                    brake = brake.max(r.motor_power_w);
                }
                lateral = lateral.max((r.vy * r.heading.cos() - r.vx * r.heading.sin()).abs());
                if tick == hold - 1 {
                    let watts = (battery - r.battery_remaining_wh) * 3600. / DT;
                    println!("{model} {mode} 2s={speed:.2} cruise={:.3} yaw={:.3} motor={:.2} supply={:.2} battery={watts:.2} cap={:.2} dJ={:.2} peak={peak:.1}",
                        r.vx,r.angular_velocity[2],r.motor_power_w,r.power_w,r.supercap_energy_j,before-r.supercap_energy_j);
                    if mode == "ordinary" {
                        assert!((r.vx-bench_speed(model)).abs()<0.08 && speed > 3.);
                        assert!((r.motor_power_w - 35.).abs() < 1. && (r.power_w - r.motor_power_w - 35.).abs() < 1e-6);
                        // In addition to the 18 W holding load, positive suspension
                        // work and joint losses draw from the battery outside the bus.
                        let extra = (m.physics.as_ref().unwrap().auxiliary_j(0) - auxiliary) / DT;
                        assert!((18.-1e-6..19.).contains(&extra), "{model}: {extra} W");
                        assert!((watts - r.power_w - extra).abs() < 1e-6);
                        assert!((190.0..197.).contains(&peak) && r.supercap_energy_j > cap);
                    } else if mode == "manual" {
                        assert!(peak > 200. && speed > bench_speed(model)-0.58);
                    } else if mode == "spin" {
                        assert!((r.angular_velocity[2] - 12.).abs() < 0.1);
                        assert!((r.motor_power_w - 60.).abs() < 1.);
                        assert!(
                            (before - r.supercap_energy_j - (60. - r.power_limit) / 0.85).abs()
                                < 1.
                        );
                    } else if mode == "depleted" {
                        assert!(r.angular_velocity[2] > 9. && r.supercap_energy_j < 0.01);
                    } else if mode == "turn" {
                        println!(
                            "full-speed turn ending vx={} vy={} yaw={}",
                            r.vx, r.vy, r.heading
                        );
                        assert!(lateral > 0.1 && r.vy > 0.5);
                        check_balance_course(r, std::f64::consts::FRAC_PI_2);
                    } else {
                        assert!(r.vx < 0.);
                    }
                }
            }
            println!("{model} {mode} brake={brake:.1} lateral={lateral:.2}");
            if mode == "ordinary" {
                // Brake from the shared rotor-limited cruise speed.
                let expected = if model == 305 { 95.0..101. } else { 92.0..96. };
                assert!(expected.contains(&brake),"{model}: {brake}");
                assert!(m.robots[0].vx.abs() < 0.05);
            }
        }
    }
}

#[test]
fn balance_power_external_overload_still_cuts_the_chassis_and_recovers() {
    for model in [305, 2735] {
        let mut m = balance_bench(model);
        for _ in 0..20 {
            m.advance(&json!({"red":{"4":{"move":[1.,0.],"heading":0.,"aim":0.}}}));
        }
        // Empty the previous metering interval, then inject a measured external
        // overload at the referee input rather than editing the cutoff deadline.
        let _ = m.physics.as_mut().unwrap().balance_supply(0);
        m.robots[0].buffer_energy_j = 1.;
        m.robots[0].power_w = m.robots[0].power_limit + 20.;
        let mut actions = vec![Action::default(); m.robots.len()];
        let now = m.time();
        m.before_step_2027(&mut actions, None);
        assert!((m.robots[0].power_cutoff_until - now - 5.).abs() < 1e-8);
        let standing = m.robots[0].z;
        let battery = m.robots[0].battery_remaining_wh;
        let mut worst = 1_f64;
        for tick in 0..140 {
            m.advance(&json!({"red":{"4":{"move":[0.,0.],"heading":0.,"aim":0.}}}));
            let r = &m.robots[0];
            if tick < 98 {
                assert!(!r.powered && r.motor_power_w == 0. && r.power_w == 0.);
                assert_eq!(r.battery_remaining_wh, battery);
                assert!(r.hip_angle.unwrap().abs() > 0.1);
                if tick >= 60 {
                    // A released serial hip can fold all the way onto the rollers
                    // while the deck itself stays close to level.
                    let support = if model == 305 { 0.152 - 0.015 } else {
                        physics::folding_infantry::pose(2735, 0.)[1] - 0.063 - 0.017
                    };
                    assert!((r.z + support).abs() < 0.003 && standing - r.z > 0.03);
                    assert!(r.grounded && r.hip_angle.unwrap() > 1.);
                    assert!(r.wheel_loads_n.iter().sum::<f64>() < 0.01);
                    assert!(r.vz.abs() < 0.01 && r.vx.abs() < 0.01);
                }
            }
            worst = worst.min(r.upright);
        }
        let r = &m.robots[0];
        println!("{model} cutoff min upright={worst} recovered={}", r.upright);
        // The narrow 305 roller spacing permits more rocking than ORIGIN.
        let rocking = if model == 305 { 0.96..0.98 } else { 0.99..0.999 };
        assert!(rocking.contains(&worst), "{model} {worst}");
        assert!(r.powered && r.grounded && r.upright > 0.99);
        assert_eq!(r.hip_angle, Some(0.));
        assert!((r.z - standing).abs() < 0.003);
    }
}

fn balance_at_ledge(model: u32, x: f64, y: f64, heading: f64) -> Engine {
    let squad = vec![Deployment { slot: 4, model }];
    let lineups = [("red".into(), squad.clone()), ("blue".into(), squad)].into();
    let mut m = Engine::new_with_terrain(42, 420., "rmuc2027", Some(lineups), None, true).unwrap();
    let r = &mut m.robots[0];
    assert_eq!(r.id, "red-4");
    r.x = x;
    r.y = y;
    r.z = height_at(&m.court, x, y);
    r.heading = heading;
    r.aim = heading;
    r.quaternion = [0., 0., (heading / 2.).sin(), (heading / 2.).cos()];
    m.physics = Some(physics::PhysicsWorld::new(&m.court, &m.robots, &config().robot_designs));
    m.advance(&json!({
        "player_drive":true, "player_field":true,
        "red":{"4":{"profile":{"chassis":"power","weapon":"cooling"}}}
    }));
    for _ in 0..16 { m.advance(&json!({})); }
    m
}

fn balance_step(m: &mut Engine, tick: usize, action: Action) {
    let now = m.time() + (tick + 1) as f64 * physics::PHYSICS_DT;
    m.physics.as_mut().unwrap().step(
        &m.court, &mut m.robots, &[action, Action::default()],
        &[physics::ArmGoal::default(), physics::ArmGoal::default()], now, &m.sim,
    );
}

#[test]
fn balance_roll_alternating_driving() {
    for model in [305, 2735] {
        let mut m = balance_bench(model);
        for _ in 0..12 { drive_balance(&mut m, 0., 60.); }
        let mut previous = 0.;
        let mut peak = 0_f64;
        let mut angle = 0_f64;
        let mut sum_sq = 0.;
        for (segment, degrees) in [0_f64, 30., -30., 30., -30., 0., 0.].into_iter().enumerate() {
            let yaw = degrees.to_radians();
            for tick in 0..60 {
                balance_step(&mut m, segment * 60 + tick, Action {
                    heading: Some(yaw), mv: [yaw.cos(), yaw.sin()], ..Default::default()
                });
                let r = &m.robots[0];
                let [x,y,z,w] = r.quaternion;
                let roll = (2. * (w*x+y*z)).asin().to_degrees();
                let rate = (roll - previous) / physics::PHYSICS_DT;
                if segment > 0 {
                    peak = peak.max(rate.abs());
                    angle = angle.max(roll.abs());
                    sum_sq += rate * rate;
                    assert!(r.wheel_loads_n[..2].iter().all(|v| *v > 0.));
                }
                previous = roll;
            }
        }
        let r = &m.robots[0];
        let (peak_limit, rms_limit) = if model == 305 { (87., 25.) } else { (45., 9.) };
        assert!(peak < peak_limit && (sum_sq / 360.).sqrt() < rms_limit, "{model}: {peak} deg/s");
        assert!(angle > 0.5 && previous.abs() < 0.1 && r.vx > 2.);
        println!("bank {model} peak={peak:.2}deg/s RMS={:.2}deg/s angle={angle:.2}deg final={previous:.3}deg speed={:.2}", (sum_sq / 360.).sqrt(),r.vx.hypot(r.vy));
    }
}

#[test]
fn balance_station_levels_split_support() {
    for model in [305,2735] {
        for side in [-1.,1.] {
            let mut m=balance_bench(model);
            let y=if side>0. {4.} else {3.};
            m.court.terrain.push(serde_json::from_value(json!({
                "x":2., "y":y, "w":2., "h":1., "kind":"platform",
                "elevation":0.024, "speed_multiplier":1.
            })).unwrap());
            let r=&mut m.robots[0];
            r.z+=0.024;
            let mut world=physics::PhysicsWorld::new(&m.court,&m.robots,&config().robot_designs);
            world.enable_player_drive(&mut m.robots);
            m.physics=Some(world);
            let mut worst=0_f64;
            for tick in 0..360 {
                balance_step(&mut m,tick,Action{heading:Some(0.),..Default::default()});
                let r=&m.robots[0];
                let [x,y,z,w]=r.quaternion;
                let roll=(2.*(w*x+y*z)).asin().to_degrees();
                if tick>=180 {
                    worst=worst.max(roll.abs());
                    assert!(r.wheel_loads_n[..2].iter().all(|load|*load>0.));
                    assert!((r.legs[0]-r.legs[1]-side*0.024).abs()<0.001);
                }
            }
            let r=&m.robots[0];
            println!("roll {model} side={side} worst={worst:.3}deg diff={:.2}mm loads={:?}",1000.*(r.legs[0]-r.legs[1]),r.wheel_loads_n);
            assert!(worst<0.08);
        }
    }
}

#[test]
fn balance_station_and_rolling_heading_response() {
    for model in [305,2735] {
        for moving in [false,true] {
            let mut m = balance_bench(model);
            if moving {
                for _ in 0..12 { drive_balance(&mut m,0.,60.); }
            }
            let goal = std::f64::consts::FRAC_PI_2;
            let mut last_outside = 0;
            let mut overshoot = 0_f64;
            let mut half = 0.;
            for tick in 1..=40 {
                let r = if moving {
                    drive_balance(&mut m,goal,60.)
                } else {
                    m.advance(&json!({"red":{"4":{"move":[0.,0.],"heading":goal,"aim":goal}}}));
                    &m.robots[0]
                };
                let error = (goal-r.heading).to_degrees();
                if error.abs()>3. { last_outside=tick; }
                if tick==10 { half=error; }
                overshoot=overshoot.max(-error);
                assert!(r.upright>0.97 && r.powered && r.power_w<=r.power_limit+1e-6);
            }
            println!("follow {model} moving={moving} 500ms={half:.2}deg settled={}ms overshoot={overshoot:.2}deg",(last_outside+1)*50);
            assert!(last_outside<14 && overshoot<3. && half.abs()<15.);
        }
    }
}

#[test]
fn balance_station_corrections_remain_local_and_release_on_drive() {
    for model in [305, 2735] {
        let mut m = balance_bench(model);
        let (x, y) = (m.robots[0].x, m.robots[0].y);
        let (mut low, mut high) = (0_f64, 0_f64);
        let mut peak=0_f64;
        for tick in 0..3600 {
            balance_step(&mut m, tick, Action { heading: Some(0.), ..Default::default() });
            let r = &m.robots[0];
            low = low.min(r.x - x);
            high = high.max(r.x - x);
            peak=peak.max(r.vx.abs());
            if tick<100 { assert!((r.x-x).abs()<0.001); }
            assert!(r.upright > 0.995 && (r.y - y).abs() < 0.003);
            assert!(r.wheel_loads_n[..2].iter().all(|&load| load > 0.));
            assert!(r.power_w <= r.power_limit + 1e-6);
        }
        println!("station {model}: {low:.5}..{high:.5} m, peak {peak:.3} m/s");
        assert!(low < -0.01 && high > 0.01 && (0.040..0.065).contains(&(high-low)));
        assert!(peak<0.15);
        for tick in 3600..3660 {
            balance_step(&mut m, tick, Action { mv: [1., 0.], ..Default::default() });
        }
        assert!(m.robots[0].x > x + 0.1);
    }
}

#[test]
fn balance_stationary_cutout_settles_on_rollers_then_rises() {
    for model in [305, 2735] {
        let mut m = balance_bench(model);
        let standing = m.robots[0].z;
        m.robots[0].power_cutoff_until = m.time() + 3.;
        for tick in 0..540 {
            balance_step(&mut m, tick, Action::default());
            let r = &m.robots[0];
            assert!(r.alive && r.z <= standing + 0.005);
            if (120..350).contains(&tick) {
                assert!(!r.powered && r.motor_power_w == 0. && r.grounded);
                assert!(r.hip_angle.unwrap().abs() > 1. && r.vz.abs() < 0.01);
                assert!(r.z < standing - 0.03);
                // Same residual damper tolerance as the unpowered death test.
                assert!(r.wheel_loads_n.iter().sum::<f64>() < 0.01);
            }
        }
        let r = &m.robots[0];
        assert!(r.powered && r.grounded && r.upright > 0.99 && !r.self_righting);
        assert!(r.hip_angle == Some(0.) && (r.z - standing).abs() < 0.003);
    }
}

#[test]
fn balance_recovers_after_side_roof_and_nose_impacts() {
    let s = 0.5_f64.sqrt();
    for model in [305, 2735] {
        for q in [[s,0.,0.,s], [0.,1.,0.,0.], [0.,s,0.,s]] {
            let mut m = balance_bench(model);
            m.robots[0].z = 0.62;
            m.robots[0].quaternion = q;
            let mut righted = false;
            for tick in 0..480 {
                balance_step(&mut m, tick, Action::default());
                let r = &m.robots[0];
                if tick < 12 { assert!(!r.self_righting); }
                righted |= r.self_righting;
            }
            let r = &m.robots[0];
            assert!(righted && !r.self_righting && r.upright > 0.99 && r.grounded, "{model} {q:?}");
            assert!(r.wheel_loads_n[..2].iter().all(|&load| load > 0.));
        }
    }
}

#[test]
fn balance_running_high_jump_clears_the_diagonal_kerb() {
    // Midpoint and inward normal of the six measured central_red_kerb_upper sections.
    let yaw = 0.6109826535047725_f64;
    let (sy, cx) = yaw.sin_cos();
    let (x, y) = (11.18372364643413, 3.7760545539960786);
    for model in [305, 2735] {
        for (drive, lead) in [(0.53, 0.70), (1., 1.15), (1., 1.30)] {
            let mut m = balance_at_ledge(model, x - 3.2 * cx, y - 3.2 * sy, yaw);
            let mut pressed = false;
            let mut airborne = false;
            let mut cleared = false;
            let mut jumps = 0;
            for tick in 0..460 {
                let r = &m.robots[0];
                let along = (r.x - x) * cx + (r.y - y) * sy;
                let fire = !pressed && along >= -lead;
                if fire {
                    println!("{model} Z lead {:.3} m, speed {:.3} m/s", -along, r.vx * cx + r.vy * sy);
                    pressed = true;
                }
                if pressed && !r.grounded { airborne = true; }
                if airborne && along > 0.45 && r.grounded && r.upright > 0.97 {
                    cleared = true;
                }
                let mv = if along < 1.3 { [cx * drive, sy * drive] } else { [0.; 2] };
                balance_step(&mut m, tick, Action {
                    mv, heading: Some(yaw), aim: Some(yaw), jump: if fire { 0.5 } else { 0. },
                    ..Action::default()
                });
                jumps += m.physics.as_mut().unwrap().take_arm_events().iter()
                    .filter(|e| e["type"] == "jump").count();
            }
            let r = &m.robots[0];
            assert!(cleared && jumps == 1 && r.z > 0.30 && r.grounded && r.upright > 0.97,
                "{model} lead {lead} at ({:.3}, {:.3}, {:.3}) upright {:.3}", r.x, r.y, r.z, r.upright);
        }
    }
}

#[test]
fn balance_short_jump_can_kick_while_high_centred_and_back_off() {
    use rapier3d::na::{Quaternion, UnitQuaternion, Vector3};
    let yaw = std::f64::consts::FRAC_PI_2;
    for (model, retry) in [(305, false), (2735, false), (305, true), (2735, true)] {
        let mut m = balance_at_ledge(model, 8.316, 12.1, yaw);
        let mut jumps = 0;
        let mut airborne = false;
        for tick in 0..720 {
            let mut a = Action::default();
            if tick < 150 { a.mv = [0., 0.4]; }
            if tick == 50 { a.jump = 0.25; }
            if retry && tick == 360 { a.jump = 0.5; }
            // Compare one second of reverse driving, starting after the jump cycle.
            let reverse = if retry { 360 + 96 } else { 400 };
            if (reverse..reverse + 120).contains(&tick) {
                a.mv = [0., -0.4];
                a.heading = Some(yaw);
            }
            balance_step(&mut m, tick, a);
            jumps += m.physics.as_mut().unwrap().take_arm_events().iter()
                .filter(|e| e["type"] == "jump").count();
            let r = &m.robots[0];
            airborne |= tick > 50 && tick < 120 && !r.grounded;
            // Signed clearance to the solid corner, not just height at the
            // chassis origin. Include both sides through impact and reverse.
            let [i, j, k, w] = r.quaternion;
            let rot = UnitQuaternion::from_quaternion(Quaternion::new(w, i, j, k));
            let face = 12.91;
            let supports: &[[f64; 4]] = if model == 305 {
                &[[0.23057, 0.1265, 0.17455, 0.], [0.18772, 0.00715, 0.194, 0.],
                  [0.15345, 0.097, 0.16915, 0.015]]
            } else {
                &[[0.235, 0.103, 0.105, 0.017], [0.069685, 0.14266, 0.147085, 0.038865]]
            };
            for &[x, y, z, radius] in supports {
                for side in [-y, y] {
                    let p = rot * Vector3::new(x, side, z);
                    let dy = face - r.y - p.y;
                    let top = height_at(&m.court, r.x + p.x, (r.y + p.y).max(face + 1e-6));
                    let dz = r.z + p.z - top;
                    let gap = if dy > 0. && dz > 0. { dy.hypot(dz) } else { dy.max(dz) } - radius;
                    assert!(gap >= 0., "{model} step {tick} at {x} / {side}: {gap} m");
                }
            }
            if tick == 359 {
                assert!(r.y < 12.91 && r.upright < 0.95 && r.grounded);
                assert!(r.wheel_loads_n[..2].iter().sum::<f64>() < 0.8 * r.mass_kg * 9.81);
                if model == 305 {
                    for y in [-0.1355, 0.1355] {
                        let p = rot * Vector3::new(-0.2575, y, 0.184);
                        let gap = r.z + p.z - 0.015 - height_at(&m.court, r.x + p.x, r.y + p.y);
                        assert!(gap.abs() < 0.003, "roller clearance {gap} m");
                    }
                }
            }
        }
        let r = &m.robots[0];
        assert!(airborne && jumps == 1 + usize::from(retry) && r.y < 12.4 && r.upright > 0.99 && r.grounded, "{model} jumps={jumps} y={} up={} grounded={}", r.y, r.upright, r.grounded);
    }
}

#[test]
fn player_balance_tucks_before_rolling_over_the_road_lip() {
    // Approach the unguarded section of red_road, both at normal power
    // and boosted. Time the crossing from the tyre, not the X key.
    let yaw = std::f64::consts::FRAC_PI_2;
    for power in [60., 200.] {
        let mut m = balance_at_ledge(305, 8.316, 9.5, yaw);
        let lip = 12.91;
        let top = height_at(&m.court, 8.316, lip + 0.001);
        let mut takeoff = None;
        let mut loaded = None;
        let mut count = 0;
        let mut tucked = false;
        // At 20 Hz an entire minimum-length stroke can fall between two snapshots.
        for tick in 0..600 {
            let a = Action {
                mv: [0., if tick < 96 { 0. } else { 1. }],
                climb: 1., heading: Some(yaw), aim: Some(yaw), power: Some(power),
                ..Action::default()
            };
            balance_step(&mut m, tick, a);
            let events = m.physics.as_mut().unwrap().take_arm_events();
            let r = &m.robots[0];
            count += events.iter().filter(|e| e["type"] == "step_climb").count();
            assert!(events.iter().all(|e| e["type"] != "jump"));
            if tick == 95 {
                assert_eq!(count, 0);
                let weight = r.mass_kg * 9.81;
                let load = r.wheel_loads_n[..2].iter().sum::<f64>();
                assert!(r.grounded && (load - weight).abs() < weight * 0.01);
                assert!(r.legs.iter().all(|&l| (0.21..0.28).contains(&l)));
            }
            if tick >= 96 && count == 0 {
                assert!(r.legs.iter().all(|&l| l > 0.21), "early tuck: {:?}", r.legs);
            }
            let [x,y,z,w] = r.quaternion;
            let angle = r.hip_angle.unwrap();
            let mut over = true;
            for (i, side) in [-0.25, 0.25].iter().enumerate() {
                let a = -r.legs[i] * angle.sin();
                let b = 0.3 - r.legs[i] * angle.cos();
                let hub = r.y + 2.*(x*y+w*z)*a + (1.-2.*(x*x+z*z))*side + 2.*(y*z-w*x)*b;
                let h = r.z + 2.*(x*z-w*y)*a + 2.*(y*z+w*x)*side + (1.-2.*(x*x+y*y))*b;
                if hub < lip { over = false; }
                if hub > lip - 0.10 && hub < lip + 0.12 {
                    assert!((lip-hub).max(0.).hypot((h-top).max(0.)) >= 0.09,
                        "tyre cut the corner at tick {tick}: {hub} {h}");
                }
            }
            if events.iter().any(|e| e["type"] == "step_climb") {
                assert!(r.y < lip - 0.10 && r.vz > 0. && r.wheel_loads_n[..2].iter().all(|&v| v > 0.));
            }
            if count > 0 {
                if !r.grounded && r.wheel_loads_n[..2] == [0., 0.] {
                    takeoff.get_or_insert(tick);
                }
                assert!(r.upright > 0.97 && r.vy > -0.05);
                tucked |= r.legs.iter().all(|&l| l <= 0.14);
                if over && r.wheel_loads_n[..2].iter().all(|&v| v > 10.) {
                    loaded.get_or_insert(tick);
                }
            }
            if r.y > lip + 0.55 {
                assert!(r.vy > 1. && r.grounded);
                break;
            }
        }
        assert_eq!(count, 1);
        assert!(tucked && m.robots[0].y > lip + 0.55);
        assert!((1..=48).contains(&(loaded.unwrap() - takeoff.unwrap())));
    }
}

#[test]
fn player_balance_continues_up_four_narrow_treads() {
    let yaw = -std::f64::consts::FRAC_PI_2;
    let mut m = balance_at_ledge(305, 1.42, 5.8, yaw);
    let mut count = 0;
    for tick in 0..95 {
        m.advance(&json!({"red":{"4":{"move":[0., if tick<16 {0.} else {-1.}],
            "climb":1., "heading":yaw, "aim":yaw, "power":60.}}}));
        count += m.events.iter().filter(|e| e["type"] == "step_climb").count();
        let r = &m.robots[0];
        assert!(r.upright > 0.97, "step {tick} y {} z {} tilt {}",r.y,r.z,r.upright);
        if r.y < 3.55 { break; }
    }
    let r = &m.robots[0];
    assert_eq!(count, 4);
    assert!(r.y < 3.55 && r.z > 0.8 && r.grounded && r.vy < -0.8);
}

#[test]
fn origin_wheel_clearance_in_motion() {
    use rapier3d::na::{Quaternion, UnitQuaternion, Vector3};
    let mut m = balance_bench(2735);
    let mut worst: f64 = 0.;
    let mut gap: f64 = 0.;
    let mut samples = 0;
    for tick in 0..154 {
        let speed = if tick<20 {1.} else if tick<32 {-1.} else {0.};
        m.advance(&json!({"player_drive":true,"player_field":true,
            "red":{"4":{"move":[speed,0.],"heading":0.,"aim":0.,
                "transform":(90..122).contains(&tick),
                "jump":if tick==42 {0.5} else {0.}}}}));
        let r = &m.robots[0];
        let [x,y,z,w] = r.quaternion;
        let q = UnitQuaternion::new_normalize(Quaternion::new(w,x,y,z));
        let a = physics::folding_infantry::pose(2735, r.transform_progress);
        let spin = r.hip_angle.unwrap();
        for (i, side) in [-1.,1.].into_iter().enumerate() {
            let l = r.legs[i];
            let axle = if r.transform_progress == 0. {
                Vector3::new(a[4]-l*spin.sin(),side*a[6],0.178-l*spin.cos())
            } else {
                Vector3::new(a[4],side*a[6],0.061)
            };
            let h = r.z + (q * axle).z - 0.061;
            worst = worst.min(h);
            if r.wheel_loads_n[i]>10. && r.transform_progress==0. && r.vz.abs()<0.4 {
                gap = gap.max(h);
                samples+=1;
            }
        }
    }
    assert!(samples>100 && worst > -0.003 && gap<0.003,
        "min {worst} max {gap} samples {samples}");
}

#[test]
fn origin_two_jump_heights_and_tunnel_interlock() {
    let mut m = balance_bench(2735);
    let start = m.robots[0].z;
    let mut peaks = Vec::new();
    for strength in [0.25, 0.5] {
        let mut peak: f64 = 0.;
        let mut jumps = 0;
        let mut airborne = false;
        for tick in 0..32 {
            m.advance(&json!({"red":{"4":{"jump":if tick==0 {strength} else {0.}}}}));
            let r = &m.robots[0];
            jumps += m.events.iter().filter(|e| e["type"]=="jump" && e["strength"]==strength).count();
            airborne |= !r.grounded;
            peak = peak.max(r.z-start);
        }
        let r = &m.robots[0];
        assert_eq!(jumps, 1);
        assert!(airborne && r.grounded && r.upright > 0.98 && (r.z-start).abs()<0.01);
        peaks.push(peak);
    }
    assert!(peaks[1] > peaks[0] && peaks[0] > 0., "rise: {peaks:?}");
    for target in [true, false] {
        for _ in 0..25 {
            m.advance(&json!({"red":{"4":{"transform":target,"jump":0.5,"climb":1.}}}));
            assert!(m.events.iter().all(|e| e["type"]!="jump" && e["type"]!="step_climb"));
        }
        assert!((m.robots[0].transform_progress-if target {1.} else {0.}).abs()<1e-8);
    }
    m.advance(&json!({"red":{"4":{"jump":0.5}}}));
    assert!(m.events.iter().any(|e| e["type"]=="jump"));
}

#[test]
fn origin_climbs_road_and_four_treads_under_power() {
    let yaw = std::f64::consts::FRAC_PI_2;
    for (x, y, direction, end, expected) in [(8.316, 9.5, 1., 13.46, 1), (1.42, 5.8, -1., 3.55, 4)] {
        let heading = direction*yaw;
        let mut m = balance_at_ledge(2735, x, y, heading);
        let mut climbs = 0;
        for tick in 0..120 {
            m.advance(&json!({"red":{"4":{"move":[0., if tick<16 {0.} else {direction}],
                "climb":1., "heading":heading, "aim":heading, "power":60.}}}));
            let r = &m.robots[0];
            climbs += m.events.iter().filter(|e| e["type"]=="step_climb" && e["robot"]=="red-4").count();
            assert!(m.events.iter().all(|e| e["type"]!="jump" && e["type"]!="invalid_action"));
            assert!(r.upright > 0.97, "tick {tick}, y {}, z {}",r.y,r.z);
            if (r.y-end)*direction > 0. { break; }
        }
        let r = &m.robots[0];
        assert_eq!(climbs, expected, "y {}, z {}, vy {}",r.y,r.z,r.vy);
        assert!((r.y-end)*direction > 0. && r.grounded && r.vy*direction > 0.,
            "y {}, z {}, vy {}, grounded {}",r.y,r.z,r.vy,r.grounded);
    }
}

#[test]
fn balance_two_second_meter() {
    for model in [305, 2735] {
        for (profile, level, limit) in [
            ("hp", 1, 45_f64),
            ("power", 1, 60.),
            ("power", 5, 80.),
            ("power", 10, 100.),
        ] {
            for (store, manual) in [(1800., false), (200., false), (0., false), (1800., true)] {
                let mut m = balance_bench_with_profile(model, profile);
                m.robots[0].level = level;
                m.apply_performance_2027(0, false);
                m.robots[0].supercap_energy_j = store;
                let (mut peak, mut supply, mut motor, mut at) = (0_f64, 0., 0., 0.);
                let [out0,in0]=m.physics.as_ref().unwrap().cap_flow_j(0);
                let initial = m.robots[0].battery_remaining_wh;
                for tick in 1..=60 {
                    let r = &m.robots[0];
                    let cap = r.supercap_energy_j;
                    let a = json!({"move":[1.,0.],"aim":0.,"heading":0.,"power":if manual {200.}else{r.power_limit}});
                    m.advance(&json!({"red":{"4":a}}));
                    let r = &m.robots[0];
                    peak = peak.max(r.motor_power_w);
                    supply += r.power_w * DT;
                    motor += r.motor_power_w * DT;
                    // Charging and discharge have different efficiencies. The
                    // sign can change within the six substeps of a single tick.
                    let [out_j,in_j]=m.physics.as_ref().unwrap().cap_flow_j(0);
                    let (loss,fed)=(out_j-out0,in_j-in0);
                    assert!((store-loss+fed-r.supercap_energy_j).abs()<1e-7);
                    if at == 0. && r.vx >= 0.98 * r.speed_reference_mps {
                        at = tick as f64 * DT;
                    }
                    assert_eq!(r.power_limit, limit);
                    assert!(r.powered && r.power_cutoff_until == 0. && r.power_w <= limit + 1e-6);
                    assert!(
                        r.supercap_energy_j >= 0.
                            && (cap - r.supercap_energy_j) <= 24. * 12. * DT + 1e-6
                    );
                    let target = bench_speed(model) * (limit / 80.).min(1.).sqrt();
                    assert!((r.speed_reference_mps - target).abs() < 1e-6);
                    assert!(r.vx <= target + 0.05);
                    assert!((motor - supply - 0.85 * loss + fed / 0.90).abs() < 1e-6,
                        "{model} {limit} {store} {manual} {tick}: {motor} {supply} {loss} {fed}");
                    if tick == 40 {
                        if store == 1800. {
                            assert!((target - r.vx).abs() < 0.05 && at > 0.);
                            if manual {
                                assert!(at < 1.85 && peak <= limit + 244.8 + 1e-6);
                            } else {
                                // 98% arrival, sampled at 20 Hz. Allow one sample either
                                // side of the 122 mm launch on the 195 W converter map.
                                assert!((at - 1.35).abs() <= DT + 1e-9, "{model} {limit} {at}");
                                let demand = 195. * (limit / 80.).min(1.);
                                assert!((peak - demand).abs() < 1e-6, "{model} {limit} {peak}");
                            }
                        } else if store == 0. {
                            // Empty capacitor: battery-only acceleration at each
                            // referee level. Check speed and the mechanical energy bound.
                            let expected = match limit as u32 {
                                45 => 2.06, 60 => 2.43, 80 => 2.85, 100 => 3.22,
                                _ => unreachable!(),
                            };
                            assert!((r.vx - expected).abs() < 0.03 && r.vx < target - 0.3,
                                "empty {model} {limit} {}", r.vx);
                            assert!(0.5 * r.mass_kg * r.vx * r.vx <= 0.8 * motor);
                        } else {
                            assert!(r.vx > 3.3_f64.min(target-0.05));
                        }
                    }
                    if tick == 60 && store == 1800. {
                        assert!((r.vx - target).abs() < 0.025);
                        if limit >= 80. {
                            assert!((r.motor_power_w - 35.).abs() < 1.);
                        }
                    }
                    if matches!(tick, 10 | 20 | 40 | 60) {
                        println!("two {model} {manual} {} {store} {tick} v={:.4} motor={:.2} supply={:.2} cap={:.2} peak={peak:.2} batJ={supply:.2} allJ={:.2} motorJ={motor:.2} out={loss:.2} in={fed:.2} at={at:.2}",
          r.power_limit,r.vx,r.motor_power_w,r.power_w,r.supercap_energy_j,(initial-r.battery_remaining_wh)*3600.);
                    }
                }
            }
        }
    }
}

#[test]
fn balance_effective_limit_changes_while_driving() {
    for model in [305, 2735] {
        for (boost, down) in [(true, 71), (true, 81), (false, 71)] {
            let mut m = balance_bench(model);
            let mut prev = 0_f64;
            for tick in 1..=down + 24 {
                if boost {
                    if tick == 41 {
                        m.robots[0].power_boost_until = m.time() + (down - 41) as f64 * DT;
                    }
                } else if tick == 41 || tick == down {
                    m.robots[0].level = if tick == 41 { 8 } else { 1 };
                    m.apply_performance_2027(0, false);
                }
                let request = if boost { 200. } else { m.robots[0].power_limit };
                m.advance(
                    &json!({"red":{"4":{"move":[1.,0.],"heading":0.,"aim":0.,"power":request}}}),
                );
                let r = &m.robots[0];
                assert!(r.powered && (r.vx - prev).abs() < 0.48);
                prev = r.vx;
                if tick == 40 || tick == down + 24 {
                    assert_eq!(r.power_limit, 45.);
                    assert!((r.vx - bench_speed(model)*0.75).abs() < 0.05);
                }
                if tick == 68 {
                    assert_eq!(r.power_limit, if boost { 90. } else { 80. });
                    assert!((r.vx - bench_speed(model)).abs() < 0.05);
                }
                if tick == down {
                    // Restoring 45 W lowers the reference immediately. Inertia
                    // keeps the actual wheel speed above the new target.
                    assert_eq!(r.power_limit, 45.);
                    assert!(
                        (r.speed_reference_mps - bench_speed(model)*0.75).abs() < 1e-6 && r.vx > bench_speed(model)-0.38,
                        "down {model} {boost} {} {} {}",
                        r.power_limit,
                        r.speed_reference_mps,
                        r.vx
                    );
                }
                if matches!(tick, 40 | 41 | 55 | 68)
                    || tick == down
                    || tick == down + 11
                    || tick == down + 24
                {
                    println!(
                        "shift {model} {boost} {tick} {} {} {} {}",
                        r.power_limit, r.speed_reference_mps, r.vx, r.x
                    );
                }
            }
        }
    }
}

#[test]
fn balance_half_throttle_stays_proportional_with_manual_assist() {
    for model in [305, 2735] {
        let mut m = balance_bench(model);
        for _ in 0..60 {
            m.advance(&json!({"red":{"4":{"move":[0.5,0.],"heading":0.,"aim":0.,"power":200.}}}));
        }
        let r = &m.robots[0];
        assert!(
            (r.vx - 0.5 * r.speed_reference_mps).abs() < 0.12,
            "{model} {}",
            r.vx
        );
    }
}

// Keep terrain, payload and referee state identical while changing the
// available supply. The low limits are local to this engine instance.
fn heavy_pad(model: u32, watts: f64) -> Engine {
    let squad = vec![Deployment { slot: 1, model }];
    let teams = [("red".into(), squad.clone()), ("blue".into(), squad)].into();
    let mut m = Engine::new_with_terrain(42, 420., "rmuc2027", Some(teams), None, true).unwrap();
    m.court.terrain.clear();
    m.court.obstacles.clear();
    m.court.floor_slope_deg = 0.;
    let r = &mut m.robots[0];
    assert_eq!(r.id, "red-1");
    (r.x, r.y, r.z, r.heading, r.aim) = (6., 6., 0., 0., 0.);
    r.quaternion = [0., 0., 0., 1.];
    m.physics = Some(physics::PhysicsWorld::new(&m.court, &m.robots, &config().robot_designs));
    m.rules["heavy"]["stages"][0]["power_w"] = json!(watts);
    m.advance(&json!({"player_drive":true, "player_field":true}));
    for _ in 0..20 {
        drive_heavy(&mut m, 0., 0., 0.);
    }
    assert_eq!(m.robots[0].power_limit, watts);
    m
}

fn drive_heavy(m: &mut Engine, yaw: f64, forward: f64, strafe: f64) -> &Robot {
    let yaw = yaw.rem_euclid(std::f64::consts::TAU);
    let (s, c) = yaw.sin_cos();
    let mut action = json!({"heading":yaw, "aim":yaw, "heavy_follow":true,
        "move":[c*forward-s*strafe,s*forward+c*strafe],"pitch":0.,"fire":false});
    if forward != 0. || strafe != 0. {
        action["power"] = json!(m.robots[0].power_limit);
    }
    m.advance(&json!({"red":{"1":action}}));
    let r = &m.robots[0];
    assert!(r.powered && r.power_cutoff_until == 0.);
    assert!(r.motor_power_w <= r.power_limit + 1e-7 && r.power_w <= r.power_limit + 1e-7,
        "{:?} at tick {}: motor {}, supply {}", r.model_slot, m.tick, r.motor_power_w, r.power_w);
    r
}

#[test]
fn heavy_both_wrists_stop_at_a_thin_wall_and_back_out() {
    for (model, hand) in [(2711,"arm"), (2712,"arm"), (2712,"arm2")] {
        let mut m = heavy_pad(model,50.);
        m.court.obstacles.push(Wall {
            x:6.51, y:5.5, w:0.003, h:1., height:0.4, bottom:0.3,
            rotation:0., kind:String::new(), id:String::new(), source_page:0,
        });
        m.physics=Some(physics::PhysicsWorld::new(&m.court,&m.robots,&config().robot_designs));
        let start = m.robots[0].x;
        let mut nearest: f64 = 1.;
        for tick in 0..55 {
            let target = if tick<32 {json!({"joints":[0.,0.18,0.45,0.,0.,0.,1.]})}
                else {json!({"stow":true})};
            m.advance(&json!({"player_field":true, "player_drive":true,
                "red":{"1":{"brake":true,"heading":0.,(hand):target}}}));
            let r=&m.robots[0];
            let tip=if hand=="arm" {r.arm_tip} else {r.arm2_tip};
            nearest=nearest.min(6.51-tip[0]);
            assert!((r.x-start).abs()<0.01,"{model} {hand} displaced {}",r.x-start);
        }
        assert!((0.016..0.022).contains(&nearest),"{model} {hand} gap {nearest}");
        let r=&m.robots[0];
        let after=if hand=="arm" {r.arm_joints} else {r.arm2_joints};
        assert_eq!(after,physics::arm_stowed(&config().robot_designs[&model.to_string()][hand]));
    }
}

#[test]
fn heavy_collects_from_player_station_with_arm_collision_enabled() {
    for model in [2711,2712] {
        let list=vec![Deployment{slot:1,model}];
        let teams=[("red".into(),list.clone()),("blue".into(),list)].into();
        let mut m=Engine::new_with_terrain(42,420.,"rmuc2027",Some(teams),None,true).unwrap();
        let station=m.court.field_geometry["fixtures"].as_array().unwrap().iter()
            .find(|s|s["kind"]=="resource" && s["team"]=="red").unwrap();
        let [dx,dy]=std::array::from_fn(|k|station["pick_dir"][k].as_f64().unwrap());
        let heading=dy.atan2(dx);
        let reach=if model==2712 {0.48} else {0.60};
        let r=&mut m.robots[0];
        r.x=station["pick_point"][0].as_f64().unwrap()-dx*reach;
        r.y=station["pick_point"][1].as_f64().unwrap()-dy*reach;
        r.z=height_at(&m.court,r.x,r.y);
        r.heading=heading;
        r.aim=heading;
        r.quaternion=[0.,0.,(heading/2.).sin(),(heading/2.).cos()];
        m.physics=Some(physics::PhysicsWorld::new(&m.court,&m.robots,&config().robot_designs));
        let mut lifted=false;
        for _ in 0..350 {
            m.advance(&json!({"player_field":true,"player_drive":true,
                "red":{"1":{"brake":true,"heading":heading,"pick_unit":true}}}));
            lifted |= m.robots[0].unit_pickup.as_ref().is_some_and(|p|p.held && p.instance.is_some());
            if m.robots[0].units_on_board()>0 && m.robots[0].unit_pickup.is_none(){break;}
        }
        let r=&m.robots[0];
        assert!(lifted && r.units_on_board()==1 && r.unit_pickup.is_none(),
            "{model} units {} stage {:?} tip {:?}",r.units_on_board(),r.unit_pickup.as_ref().map(|p|&p.stage),r.arm_tip);
    }
}

#[test]
fn heavy_follow_brakes_old_course_then_strafes_reverses_and_stops() {
    let quarter = std::f64::consts::FRAC_PI_2;
    for model in [2711, 2712] {
        for watts in [50., 8.] {
            let mut m = heavy_pad(model, watts);
            for _ in 0..30 { drive_heavy(&mut m, 0., 1., 0.); }
            let start = m.robots[0].x;
            assert!(m.robots[0].vx > if watts == 50. { 1.4 } else { 0.2 });
            for tick in 1..=44 {
                let r = drive_heavy(&mut m, quarter, 1., 0.);
                // Neither momentum nor orientation may snap to the new input.
                if tick == 1 { assert!(r.vx > 0. && r.heading.abs() < 0.04); }
                assert!(r.x - start < 0.45, "{model} {watts} W drift {}", r.x - start);
            }
            let r = &m.robots[0];
            assert!(r.vy > 0.2 && r.vx.abs() < 0.05 && (r.heading - quarter).abs() < 0.04);
            for _ in 0..24 { drive_heavy(&mut m, quarter, -1., 0.); }
            assert!(m.robots[0].vy < -0.2);
            for _ in 0..24 { drive_heavy(&mut m, quarter, 0., 1.); }
            assert!(m.robots[0].vx < -0.2 && m.robots[0].vy.abs() < 0.05);
            for _ in 0..20 { drive_heavy(&mut m, quarter, 0., 0.); }
            let r = &m.robots[0];
            assert!(r.vx.hypot(r.vy) < 0.01 && (r.heading - quarter).abs() < 0.02);
        }
    }
}

#[test]
fn heavy_follow_tracks_an_arc_and_does_not_reverse_when_the_sight_laps_it() {
    for model in [2711, 2712] {
        for watts in [50., 8.] {
            let mut m = heavy_pad(model, watts);
            let mut yaw = 0.;
            for tick in 1..=80 {
                yaw += DT * if watts == 50. { 1.5 } else { 0.8 };
                let r = drive_heavy(&mut m, yaw, 1., 0.);
                if tick > 35 {
                    let along = r.vx * yaw.cos() + r.vy * yaw.sin();
                    assert!((yaw - r.heading).cos() > 5_f64.to_radians().cos());
                    assert!(along > 0.1 && along > r.vx.hypot(r.vy) * 12_f64.to_radians().cos());
                }
            }
            // Keyboard ramp, fast mouse in the opposite direction, then a
            // turn whose command only changes on alternate game ticks.
            for (sign, period) in [(1., 1), (-1., 1), (1., 2)] {
                for tick in 1..=80 {
                    if tick % period == 0 {
                        yaw += if period == 2 { 0.27 } else if sign < 0. { -0.65 }
                            else { DT * 4.1 * (1. + (tick as f64 * DT / 0.7).min(1.)) };
                    }
                    let r = drive_heavy(&mut m, yaw, 0., 0.);
                    if tick > 26 {
                        assert!(sign * r.angular_velocity[2] > 0.1,
                            "{model} {watts} W at {tick}, rate {}", r.angular_velocity[2]);
                    }
                }
            }
            for _ in 0..80 { drive_heavy(&mut m, yaw, 0., 0.); }
            let r = &m.robots[0];
            assert!((yaw - r.heading).cos() > 1_f64.to_radians().cos());
            assert!(r.angular_velocity[2].abs() < 0.02);
        }
    }
}

#[test]
fn heavy_follow_leaves_free_spin_parking_and_dual_fire_unchanged() {
    let mut marked = heavy_pad(2712, 50.);
    let mut original = heavy_pad(2712, 50.);
    for m in [&mut original, &mut marked] {
        m.robots[0].launcher = "fitted".into();
        m.robots[0].ammo = 4;
    }
    for mut a in [
        json!({"aim":1., "move":[0.,0.]}),
        json!({"heading":1., "aim":0., "brake":false}),
        json!({"heading":1., "aim":0., "yaw_rate":-3.}),
        json!({"heading":0., "brake":true}),
        json!({"heading":0.5, "aim":1., "fire":true}),
    ] {
        let plain = json!({"red":{"1":a}});
        a["heavy_follow"] = json!(true);
        for _ in 0..32 {
            original.advance(&plain);
            marked.advance(&json!({"red":{"1":a}}));
        }
        assert_eq!(json!(original.robots[0]), json!(marked.robots[0]), "{a}");
    }
}

#[test]
fn heavy_follow_obeys_depleted_boost_and_power_cutoff() {
    for model in [2711, 2712] {
        let mut m = heavy_pad(model, 8.);
        m.robots[0].supercap_energy_j = 0.;
        let request = json!({"red":{"1":{"heavy_follow":true, "power":200.,
            "move":[0.,1.], "heading":1.5, "aim":1.5}}});
        for _ in 0..20 {
            m.advance(&request);
            let r = &m.robots[0];
            assert!(r.power_w <= 8. + 1e-7 && r.supercap_energy_j >= 0.);
        }
        let r = &m.robots[0];
        assert!(r.heading > 0.5 && r.heading < 1.5 && r.vy > 0.);
        m.robots[0].power_cutoff_until = m.time() + 0.5;
        for _ in 0..9 {
            m.advance(&request);
            assert!(!m.robots[0].powered && m.robots[0].motor_power_w == 0.);
        }
        for _ in 0..60 { m.advance(&request); }
        let r = &m.robots[0];
        assert!(r.powered && (r.heading - 1.5).abs() < 0.02);
    }
}

#[test]
fn balance_death_releases_hips_and_revives_without_a_jump() {
    use rapier3d::na::{Quaternion, UnitQuaternion, Vector3};
    for model in [305, 2735] {
        let design = &config().robot_designs[&model.to_string()];
        for (action, ticks) in [
            (json!({}), 0),
            (json!({"move":[1.,0.],"heading":0.,"aim":0.}), 14),
            (json!({"move":[-1.,0.],"heading":0.,"aim":0.}), 14),
            (json!({"yaw_rate":12.}), 14),
            (json!({"jump":0.5}), 6),
            (json!({"transform":true}), 7),
            (json!({"transform":true}), 25),
        ] {
            if model == 305 && action["transform"] == true { continue; }
            let mut m = balance_bench(model);
            let standing = m.robots[0].z;
            for _ in 0..ticks { m.advance(&json!({"red":{"4":action}})); }
            let fold = m.robots[0].transform_progress;
            let battery = m.robots[0].battery_remaining_wh;
            let vz = m.robots[0].vz;
            m.ground_death_2027(0);
            for tick in 0..30 {
                m.advance(&json!({}));
                let r = &m.robots[0];
                assert!(!r.alive && !r.powered && !r.self_righting);
                assert_eq!((r.motor_power_w, r.power_w, r.battery_remaining_wh), (0., 0., battery));
                assert_eq!(r.transform_progress, fold);
                if ticks == 0 { assert!(r.z <= standing + 0.001); }
                if tick == 0 && action["jump"] == 0.5 {
                    assert!(!r.grounded && (r.vz - vz + 9.81 * DT).abs() < 0.001);
                }
            }
            let r = &m.robots[0];
            assert!(r.grounded, "{model} {action} still airborne");
            assert_eq!(r.legs, [design["leg_max_m"].as_f64().unwrap(); 2]);
            // Check physical supports in world space, not the model origin.
            let [x,y,z,w] = r.quaternion;
            let rot = UnitQuaternion::new_normalize(Quaternion::new(w,x,y,z));
            let deck = physics::folding_infantry::pose(2735, fold);
            for side in [-1., 1.] {
                let gap = if model == 305 {
                    r.z + (rot * Vector3::new(side*0.030, 0.096, 0.152)).z - 0.015
                } else {
                    let caster = UnitQuaternion::from_axis_angle(&Vector3::y_axis(), -deck[2])
                        * Vector3::new(side*0.235, 0.103, -0.063);
                    r.z + (rot * (Vector3::z()*deck[1] + caster)).z - 0.017
                };
                assert!(gap.abs() < 0.003, "{model} {action} ticks={ticks} side={side} support gap {gap} z={} q={:?} spin={:?} fold={fold}",r.z,r.quaternion,r.angular_velocity);
            }
            // A moving 305 can rock between the two central roller shafts
            // after touchdown. Check contact above before waiting for rest.
            for _ in 0..30 { m.advance(&json!({})); }
            let r = &m.robots[0];
            assert!(r.grounded && r.vz.abs() < 0.01 && r.wheel_loads_n.iter().sum::<f64>() < 0.01,
                "{model} {action} residual velocity {} loads {:?}", r.vz, r.wheel_loads_n);
            m.respawn_2027(0, false);
            for _ in 0..25 {
                m.advance(&json!({}));
                assert!(m.robots[0].z < standing + 0.01,
                    "{model} {action} revival height {} above standing {standing}", m.robots[0].z);
            }
            let r = &m.robots[0];
            assert!(r.powered && r.grounded && r.upright > 0.99 && (r.z-standing).abs() < 0.003);
            assert_eq!(r.hip_angle, Some(0.));
        }
    }
}

#[test]
fn balance_gas_springs_and_jump() {
    for model in [305, 2735] {
        for strength in [0.25,0.5] {
            let mut m = balance_bench(model);
            let base = m.robots[0].z;
            let mut peak = 0.0_f64;
            for tick in 0..32 {
                m.advance(&json!({"red":{"4":{"jump":if tick==0 {strength} else {0.}}}}));
                peak = peak.max(m.robots[0].z - base);
            }
            println!("{model} strength {strength} rise {peak}");
            assert!(m.robots[0].grounded && m.robots[0].upright > 0.98);
            if strength == 0.5 {
                assert!((0.40..=0.42).contains(&peak), "{model} rise {peak}");
            } else {
                assert!((0.20..0.27).contains(&peak));
            }
            if model == 2735 && strength == 0.25 {
                for _ in 0..25 { m.advance(&json!({"red":{"4":{"transform":true}}})); }
                assert_eq!(m.robots[0].transform_progress, 1.);
            }
            m.ground_death_2027(0);
            for _ in 0..30 { m.advance(&json!({})); }
            let r = &m.robots[0];
            let max = config().robot_designs[&model.to_string()]["leg_max_m"].as_f64().unwrap();
            assert!(!r.alive);
            assert_eq!(r.legs, [max; 2]);
        }
    }
}

#[test]
fn dual_pneumatic_stair(){
    let squad=vec![Deployment{slot:1,model:2712}];
    let teams=[("red".into(),squad.clone()),("blue".into(),squad)].into();
    let mut m=Engine::new_with_terrain(42,420.,"rmuc2027",Some(teams),None,true).unwrap();
    let i=m.robots.iter().position(|r|r.id=="red-1").unwrap();
    let r=&mut m.robots[i];
    let heading=-std::f64::consts::FRAC_PI_2;
    (r.x,r.y,r.heading,r.aim)=(1.42,5.35,heading,heading);
    r.z=height_at(&m.court,r.x,r.y);
    r.quaternion=[0.,0.,(heading/2.).sin(),(heading/2.).cos()];
    m.physics=Some(physics::PhysicsWorld::new(&m.court,&m.robots,&config().robot_designs));
    m.advance(&json!({"player_drive":true,"player_field":true}));
    let mut rises=0;
    let mut peak=0f64;
    for tick in 0..200 {
        let walk=m.robots[i].y>3.55;
        m.advance(&json!({"red":{"1":{"move":[0.,if walk {-1.}else{0.}],"heading":heading,"aim":heading}}}));
        let r=&m.robots[i];
        let slide=r.rear_slide_m.unwrap();
        peak=peak.max(slide);
        let fired=m.events.iter().any(|e|e["type"]=="step_climb"&&e["robot"]=="red-1");
        if fired{rises+=1;}
        if tick%4==0||fired {eprintln!("{tick} y {:.3} z {:.3} slide {:.3} up {:.3} grounded {} rises {rises}",r.y,r.z,slide,r.upright,r.grounded);}
    }
    let r=&m.robots[i];
    assert_eq!(rises,4);
    assert!(peak>0.17 && r.rear_slide_m==Some(0.));
    assert!(r.z>0.8 && r.grounded && r.upright>0.98);
}

#[test]
fn player_dogleg_active_pitch() {
    let squad=vec![Deployment {slot:7,model:2771}];
    let lineups=[("red".into(),squad.clone()),("blue".into(),squad)].into();
    let mut m=Engine::new_with_terrain(42,420.,"rmuc2027",Some(lineups),None,true).unwrap();
    m.advance(&json!({"player_drive":true,"player_field":true}));
    for (drive,ticks) in [(0,36),(1,8),(0,35)] {
        let mut peak=0_f64;
        for _ in 0..ticks {
            m.advance(&json!({"red":{"7":{"heading":0.,"aim":0.,"move":[drive,0]}}}));
            let r=&m.robots[0];
            let [x,y,z,w]=r.quaternion;
            peak=peak.max((2.*(x*z-y*w)).asin().to_degrees().abs());
        }
        let r=&m.robots[0];
        let [x,y,z,w]=r.quaternion;
        let pitch=(2.*(x*z-y*w)).asin().to_degrees();
        eprintln!("{} drive={drive} peak={peak} pitch={pitch} v={} loads={:?} lengths={:?}",r.id,r.vx,r.wheel_loads_n,r.suspension);
        assert!(r.grounded && r.wheel_loads_n.iter().all(|&load|load>0.));
        if drive==0 {
            assert!(pitch.abs()<0.05 && r.vx.abs()<0.01);
            let [a,b,c,d]=r.wheel_loads_n;
            assert!(((a+b)*0.219143-(c+d)*0.155).abs()<0.1);
            assert!(r.suspension.iter().all(|s|(s-0.09).abs()<0.002));
        } else {
            assert!(r.vx>1. && peak<0.1);
            assert!(r.wheel_loads_n[0]+r.wheel_loads_n[1]>r.mass_kg*9.81/2.);
        }
        assert!(peak<0.2);
    }
}

#[test]
fn balance_power_stop_start() {
    for model in [305, 2735] {
        for level in [1, 8] {
            let mut m = balance_bench(model);
            m.robots[0].level = level;
            m.apply_performance_2027(0, false);
            // Drive 2.4 s and stop for 1.6 s, then repeat in reverse.
            let mut before_braking = 0.;
            for tick in 0..160 {
                let x = match tick {
                    0..=47 => 1.,
                    80..=127 => -1.,
                    _ => 0.,
                };
                m.advance(&json!({"red":{"4":{"move":[x,0.],"aim":0.,"heading":0.,"pitch":0.}}}));
                let r = &m.robots[0];
                assert!(r.powered && r.power_w <= r.power_limit + 1e-6);
                assert!((0.0..=1800.).contains(&r.supercap_energy_j));
                if tick % 80 == 47 {
                    assert!(x * r.vx > 0.98 * r.speed_reference_mps);
                    before_braking = r.supercap_energy_j;
                } else if tick % 80 == 79 {
                    assert!(r.vx.abs() < 0.05);
                    // Recovery must exceed what 35 W charging alone can supply.
                    let charging_only = before_braking + 35. * 1.6 * 0.9;
                    if charging_only < 1800. {
                        assert!(r.supercap_energy_j > charging_only);
                    } else {
                        assert_eq!(r.supercap_energy_j,1800.);
                    }
                    assert!(r.supercap_energy_j > 1700.);
                    println!("{model} {}W {tick} cap={:.2}", r.power_limit, r.supercap_energy_j);
                }
            }
        }
    }
}

#[test]
fn balance_jump_each_tyre_pushes_on_its_own_contact() {
    for model in [305, 2735] {
        for first in 0..2 {
            let mut m = balance_bench(model);
            let y = if first == 0 { 3. } else { 4. };
            m.court.terrain.push(serde_json::from_value(json!({
                "x":2., "y":y, "w":2., "h":1., "kind":"platform",
                "elevation":0.024, "speed_multiplier":1.
            })).unwrap());
            m.robots[0].z += 0.145;
            let mut world = physics::PhysicsWorld::new(&m.court, &m.robots, &config().robot_designs);
            world.enable_player_drive(&mut m.robots);
            m.physics = Some(world);
            let mut solo = false;
            let mut both = false;
            for tick in 0..16 {
                let vz = m.robots[0].vz;
                balance_step(&mut m, tick, Action {
                    jump: if tick == 1 { 0.5 } else { 0. }, ..Action::default()
                });
                let r = &m.robots[0];
                let loads = &r.wheel_loads_n[..2];
                let weight = r.mass_kg * 9.81;
                if tick == 0 { assert!(!r.grounded); }
                if loads[first] > weight && loads[1-first] == 0. {
                    solo = true;
                    assert!(r.vz > vz);
                    assert!(r.angular_velocity[0] * (first as f64 - 0.5) > 0.);
                }
                if solo && loads.iter().all(|load| *load > weight) {
                    both = true;
                    break;
                }
            }
            assert!(solo && both, "{model} first={first} solo={solo} both={both}");
        }
    }
}

#[test]
fn balance_jump_extends_during_free_fall_without_air_thrust() {
    for model in [305, 2735] {
        for strength in [0.25, 0.5] {
            let mut m = balance_bench(model);
            m.robots[0].z += 1.;
            let mut world = physics::PhysicsWorld::new(&m.court, &m.robots, &config().robot_designs);
            world.enable_player_drive(&mut m.robots);
            m.physics = Some(world);
            balance_step(&mut m, 0, Action::default());
            let start = m.robots[0].legs;
            let mut peak = start;
            let mut retraction = [0_f64; 2];
            for tick in 1..=30 {
                let vz = m.robots[0].vz;
                balance_step(&mut m, tick, Action {
                    jump: if tick == 1 { strength } else { 0. }, ..Action::default()
                });
                let r = &m.robots[0];
                assert!(!r.grounded && r.wheel_loads_n[..2] == [0., 0.]);
                assert!((r.vz - vz + physics::PHYSICS_DT * 9.81).abs() < 1e-5);
                for k in 0..2 {
                    peak[k] = peak[k].max(r.legs[k]);
                    retraction[k] = retraction[k].max(peak[k] - r.legs[k]);
                }
            }
            for k in 0..2 {
                assert!(peak[k] > start[k] + 0.03, "{model} {strength} {start:?} {peak:?}");
                assert!(retraction[k] > 0., "{model} {strength} {retraction:?}");
            }
        }
    }
}

#[test]
fn balance_jump_impulse_and_touchdown_follow_measured_loads() {
    let dt = physics::PHYSICS_DT;
    for model in [305, 2735] {
        for strength in [0.25, 0.5] {
            let mut m = balance_bench(model);
            let base = m.robots[0].z;
            let battery = m.robots[0].battery_remaining_wh;
            let mut airborne = false;
            let mut landing = None;
            let mut peak = 0_f64;
            let mut compression = 0_f64;
            let mut free_steps = 0;
            for tick in 0..180 {
                let r = &m.robots[0];
                let (vx, vy, vz) = (r.vx, r.vy, r.vz);
                // Try to accelerate, pitch and jump again during free flight.
                let mut a = Action::default();
                if tick == 0 {
                    a.jump = strength;
                } else if airborne && landing.is_none() && vz > 0. {
                    a.mv = [-1., 0.];
                    a.lean = 0.15;
                    a.jump = 0.5;
                }
                balance_step(&mut m, tick, a);
                let r = &m.robots[0];
                let load = r.wheel_loads_n[..2].iter().sum::<f64>();
                // On this flat floor the only vertical forces are weight and tyre reactions.
                let error = r.vz - vz - dt * (load / r.mass_kg - 9.81);
                assert!(error.abs() < 1e-5, "{model} step {tick} unexplained dv {error}");
                peak = peak.max(r.z - base);
                if load == 0. {
                    assert!(!r.grounded && landing.is_none(), "{model} lost support again at {tick}");
                    assert!((r.vx - vx).hypot(r.vy - vy) < 1e-6);
                    assert!(r.angular_velocity[1].abs() < 1e-4);
                    airborne = true;
                    free_steps += 1;
                } else if airborne {
                    if landing.is_none() {
                        assert!(vz < 0. && r.vz < 0. && r.vz > vz);
                        assert!(load > r.mass_kg * 9.81);
                    }
                    let first = *landing.get_or_insert(r.legs[0]);
                    compression = compression.max(first - r.legs[0]);
                }
            }
            let r = &m.robots[0];
            let spent = (battery - r.battery_remaining_wh) * 3600.;
            assert!(spent >= r.mass_kg * 9.81 * peak);
            assert!(free_steps > 10 && compression > 0.03 && r.grounded);
            assert!((r.z - base).abs() < 0.002 && r.vz.abs() < 0.01);
            println!("{model} strength {strength} peak {peak:.5} m, {free_steps} free steps");
        }
    }
}

#[test]
fn balance_stairs_have_four_unpowered_flights() {
    let yaw = -std::f64::consts::FRAC_PI_2;
    for model in [305, 2735] {
        let mut m = balance_at_ledge(model, 1.42, 5.8, yaw);
        let mut flights = 0;
        let mut free_steps = 0;
        for tick in 0..570 {
            let r = &m.robots[0];
            let (vx, vy, vz) = (r.vx, r.vy, r.vz);
            balance_step(&mut m, tick, Action {
                mv: [0., if tick < 96 { 0. } else { -1. }],
                climb: 1., heading: Some(yaw), aim: Some(yaw), power: Some(200.),
                ..Action::default()
            });
            let r = &m.robots[0];
            if !r.grounded {
                assert!(tick >= 96 && r.wheel_loads_n == [0.; 4]);
                assert!((r.vz - vz + 9.81 * physics::PHYSICS_DT).abs() < 1e-5);
                assert!((r.vx - vx).hypot(r.vy - vy) < 1e-5);
                free_steps += 1;
            } else if free_steps > 0 {
                assert!(free_steps > 10 && r.wheel_loads_n[..2].iter().any(|&f| f > 0.));
                free_steps = 0;
                flights += 1;
            }
            if r.y < 3.55 { break; }
        }
        let r = &m.robots[0];
        assert_eq!(flights, 4);
        assert!(r.y < 3.55 && r.z > 0.8 && r.grounded && r.upright > 0.97);
    }
}

#[test]
fn balance_rights_from_both_sides_at_the_road_lip() {
    for (sign,y) in [(1.,10.44),(-1_f64,12.38),(1.,12.76)] {
        let mut m=balance_at_ledge(305,8.316,12.66,0.);
        if y<11. {
            m.court.obstacles.push(Wall {
                x:7.,y:10.5,w:4.,h:0.1,height:0.4,bottom:0.,
                rotation:0.,kind:String::new(),id:String::new(),source_page:0,
            });
            m.physics=Some(physics::PhysicsWorld::new(&m.court,&m.robots,&config().robot_designs));
        }
        let r=&mut m.robots[0];
        r.x=8.316;
        r.y=y;
        r.z=height_at(&m.court,r.x,r.y)+0.34;
        r.vx=0.;r.vy=0.;r.vz=0.;
        r.quaternion=[sign*0.5f64.sqrt(),0.,0.,0.5f64.sqrt()];
        let mut started=false;
        for k in 0..480 {
            balance_step(&mut m,k,Action::default());
            let r=&m.robots[0];
            started |= r.self_righting;
        }
        let r=&m.robots[0];
        assert!(started && !r.self_righting && r.upright>0.95 && r.grounded, "{sign} {y}: {} {}", r.upright,r.y);
        assert!(r.wheel_loads_n[..2].iter().all(|&load|load>0.));
        // Turn away from the wall and drive into open space.
        let start = r.y;
        for k in 480..720 {
            balance_step(&mut m, k, Action {
                mv: [0., -1.], heading: Some(-std::f64::consts::FRAC_PI_2),
                ..Default::default()
            });
        }
        let r = &m.robots[0];
        assert!(r.y < start - 0.5 && !r.tipped, "{sign} {y}: {start} -> {}", r.y);
    }
}

#[test]
fn sentry_stays_upright_on_diagonal_road_exit() {
    let squad=vec![Deployment{slot:7,model:2771}];
    let mut m=Engine::new_with_terrain(42,420.,"rmuc2027",Some([("red".into(),squad.clone()),("blue".into(),squad)].into()),None,true).unwrap();
    m.advance(&json!({"player_drive":true,"player_field":true}));
    let r=&mut m.robots[0];
    // Recorded 2771 approach to the road exit, followed by sustained diagonal input.
    r.x=12.121473;r.y=3.367545;r.z=0.388534;
    r.vx=-2.286268;r.vy=-0.655387;r.vz=-0.017507;
    r.heading=-2.777114;
    r.quaternion=[0.003866,-0.019003,0.983257,-0.181191];
    for k in 0..240 {
        balance_step(&mut m,k,Action{mv:[-0.96,-0.28],heading:Some(-3.03),..Default::default()});
        let r=&m.robots[0];
        assert!(r.upright>0.9,"tick {k}: {}",r.upright);
    }
    assert!(m.robots[0].x<10. && m.robots[0].grounded);
}

#[test]
fn spin_then_drive_all_ground_models() {
    for model in [305,2735,2711,2712,2733,2734,2736,2737,2738,2771,2773,2774,2775,2776] {
        let slot = match model { 2711 | 2712 => 1, 2771..=2776 => 7, _ => 4 };
        let squad = vec![Deployment { slot, model }];
        let teams = [("red".into(), squad.clone()), ("blue".into(), squad)].into();
        let mut m = Engine::new_with_terrain(42, 420., "rmuc2027", Some(teams), None, true).unwrap();
        m.court.terrain.clear();
        m.court.obstacles.clear();
        m.court.floor_slope_deg = 0.;
        let r = &mut m.robots[0];
        (r.x, r.y, r.z, r.heading, r.aim) = (3., 4., 0., 0., 0.);
        r.quaternion = [0., 0., 0., 1.];
        m.physics = Some(physics::PhysicsWorld::new(&m.court, &m.robots, &config().robot_designs));
        let rate = if matches!(model, 305 | 2735) { 12. } else {
            (config().robot_designs[&model.to_string()]["turret_yaw_rate_rad_s"].as_f64().unwrap() * 1.71).min(12.)
        };
        m.advance(&json!({"player_drive":true,"player_field":true}));
        let limit = m.robots[0].power_limit;
        for tick in 0..60 {
            m.robots[0].supercap_energy_j = 0.;
            let action = if tick < 20 { json!({"heading":0.}) } else { json!({"yaw_rate":rate}) };
            m.advance(&json!({"red":{slot.to_string():action}}));
        }
        let x = m.robots[0].x;
        let before = m.robots[0].angular_velocity[2];
        let mut peak = 0_f64;
        let mut simultaneous=0;
        for tick in 0..40 {
            m.robots[0].supercap_energy_j = 0.;
            m.advance(&json!({"red":{slot.to_string():{"move":[1.,0.],"aim":0.,"power":limit,"yaw_rate":rate}}}));
            peak = peak.max(m.robots[0].power_w);
            if matches!(model,305|2735) {
                let r=&m.robots[0];
                let [left,right,_,_]=r.wheel_angular_velocity;
                if r.angular_velocity[2].abs()>1. && r.vx.hypot(r.vy)>0.1
                    && (left+right).abs()>0.1 && (left-right).abs()>0.1 {simultaneous+=1;}
                if tick%10==9 {
                    println!("{model} tick {tick} dx {:.3} v {:.3} yaw {:.3} wheels {:.2} {:.2} W {:.2}",
                        r.x-x,r.vx.hypot(r.vy),r.angular_velocity[2],left,right,r.power_w);
                }
            }
        }
        if matches!(model,305|2735) {assert!(simultaneous>0);}
        let r = &m.robots[0];
        println!("{model} dx {:.3} spin {before:.2} -> {:.2} power {peak:.1}/{limit}", r.x-x, r.angular_velocity[2]);
        assert!(r.x - x > 0.5 && r.angular_velocity[2] > 1., "{model}");
        assert!(peak <= limit + 1e-6 && r.power_cutoff_until == 0., "{model}");
    }
}

#[test]
fn heavy_reverses_from_core_wall() {
    for model in [2711, 2712] {
        for angle in [0_f64, -15., 15.] {
            let list = vec![Deployment { slot: 1, model }];
            let teams = [("red".into(), list.clone()), ("blue".into(), list)].into();
            let mut m = Engine::new_with_terrain(42, 420., "rmuc2027", Some(teams), None, true).unwrap();
            // Approach the short face under the red core, between the old corner probes.
            let wall = m.court.terrain.iter().find(|t| t.id == "assembly_plinth_43655").unwrap();
            let [a, b] = [wall.polygon[2], wall.polygon[3]];
            let (x, y) = ((a[0] + b[0]) / 2., (a[1] + b[1]) / 2.);
            let normal = (a[0] - b[0]).atan2(b[1] - a[1]);
            let (ny, nx) = normal.sin_cos();
            let yaw = normal + angle.to_radians();
            let (s, c) = yaw.sin_cos();
            let r = &mut m.robots[0];
            r.x = x - c * 0.85;
            r.y = y - s * 0.85;
            r.z = height_at(&m.court, r.x, r.y);
            r.heading = yaw;
            r.aim = yaw;
            r.quaternion = [0., 0., (yaw / 2.).sin(), (yaw / 2.).cos()];
            let front = r.chassis_size_m[0] / 2.;
            m.physics = Some(physics::PhysicsWorld::new(&m.court, &m.robots, &config().robot_designs));
            m.advance(&json!({"player_drive":true,"player_field":true}));
            let mut nearest = f64::INFINITY;
            let mut gap = 0.;
            for tick in 0..55 {
                let throttle = if tick < 8 { 0. } else if tick < 32 { 1. } else { -1. };
                let r = drive_heavy(&mut m, yaw, throttle, 0.);
                gap = (x - r.x) * nx + (y - r.y) * ny - front * (r.heading - normal).cos();
                nearest = nearest.min(gap);
                if tick >= 32 && gap > 0.45 { break; }
            }
            eprintln!("{model} at {angle} deg: closest {nearest:.4} m, reversed to {gap:.4} m");
            assert!((0.0..0.12).contains(&nearest), "{model} {angle}: {nearest}");
            assert!(gap > 0.45, "{model} {angle}: stuck at {gap}");
        }
    }
}

#[test]
fn heavy_turns_out_of_rear_dock() {
    for model in [2711, 2712] {
        let list = vec![Deployment { slot: 1, model }];
        let teams = [("red".into(), list.clone()), ("blue".into(), list)].into();
        let mut m = Engine::new_with_terrain(42, 420., "rmuc2027", Some(teams), None, true).unwrap();
        // Rear dock after grade three, then turn the chassis before backing away.
        let r = &mut m.robots[0];
        r.x = 13.447743753535457;
        r.y = 6.891612619840716;
        r.z = 0.5782456701599646;
        r.heading = -2.3550836912084083;
        r.quaternion = [-0.008231948678016804, -0.0003937985983787965,
            0.9236437722062449, -0.3831634925305969];
        let start = r.x + r.y;
        m.physics = Some(physics::PhysicsWorld::new(&m.court, &m.robots, &config().robot_designs));
        m.advance(&json!({"player_drive":true,"player_field":true}));
        for yaw in [3.9269908169872414, 4.12837230801556, 4.128374967003694,
            4.221100629777656, 4.323256649768666, 4.824513014391634,
            5.617467725179019, 6.103304228125207] {
            for _ in 0..5 { drive_heavy(&mut m, yaw, 0., 0.); }
        }
        let mut gap = 0.;
        for _ in 0..20 {
            let r = drive_heavy(&mut m, 0.6776257414200009, -1., 0.);
            gap = (start - r.x - r.y) / std::f64::consts::SQRT_2;
            if gap > 0.5 { break; }
        }
        eprintln!("{model} rear exit {gap}");
        assert!(gap > 0.5, "{model} stuck after turning at the rear dock: {gap}");
    }
}
