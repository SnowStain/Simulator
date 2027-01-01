use super::*;
use rapier3d::na::{Quaternion, UnitQuaternion, Vector3};

fn rotation(r: &Robot) -> UnitQuaternion<f64> {
    let q = r.quaternion;
    UnitQuaternion::new_normalize(Quaternion::new(q[3], q[0], q[1], q[2]))
}

fn fixture(team: &str, slot: u32) -> (Engine, usize) {
    let mut m = Engine::new(42, 420.0, "rmuc2027").unwrap();
    let i = m
        .robots
        .iter()
        .position(|r| r.team == team && r.slot == slot)
        .unwrap();
    m.robots[i].x = 6.8;
    m.robots[i].y = 9.8;
    m.robots[i].z = height_at(&m.court, 6.8, 9.8);
    m.tick = 4000;
    for _ in 0..20 { m.advance(&json!({})); }
    assert!(!m.robot_invulnerable_2027(i));
    (m, i)
}

fn model_face(
    r: &Robot,
    face: usize,
    horizontal: f64,
    vertical: f64,
) -> (Vector3<f64>, Vector3<f64>) {
    let a = face as f64 * std::f64::consts::FRAC_PI_2;
    let tilt = 15.0_f64.to_radians();
    let normal = Vector3::new(a.cos() * tilt.cos(), a.sin() * tilt.cos(), tilt.sin());
    let mounts = &config().robot_designs[&r.design_slot().to_string()]["construction_inspection"]["armor_mounts"];
    let point = Vector3::from(serde_json::from_value::<[f64; 3]>(mounts[face]["center_m"].clone()).unwrap())
        + Vector3::new(-a.sin(), a.cos(), 0.0) * horizontal
        + Vector3::new(-a.cos() * tilt.sin(), -a.sin() * tilt.sin(), tilt.cos()) * vertical;
    (
        Vector3::new(r.x, r.y, r.z) + rotation(r) * point,
        rotation(r) * normal,
    )
}

fn queue_shot(
    m: &mut Engine,
    victim: usize,
    point: Vector3<f64>,
    normal: Vector3<f64>,
    heavy: bool,
) {
    let team = if m.robots[victim].team == "red" {
        "blue"
    } else {
        "red"
    };
    let slot = if heavy { 1 } else { 4 };
    let source = m
        .robots
        .iter()
        .position(|r| r.team == team && r.slot == slot)
        .unwrap();
    m.robots[source].last_shot_time = m.time();
    let origin = point + normal * 0.12;
    let velocity = -normal * if heavy { 12.0 } else { 25.0 };
    m.projectiles.push(Projectile {
        id: 999,
        source: m.robots[source].id.clone(),
        team: team.into(),
        role: if heavy {
            "hero".into()
        } else {
            "infantry".into()
        },
        x: origin.x,
        y: origin.y,
        z: origin.z,
        vx: velocity.x,
        vy: velocity.y,
        vz: velocity.z,
        remaining: 1.0,
        damage: if heavy { 200.0 } else { 20.0 },
        radius: if heavy { 0.02125 } else { 0.0084 },
        deployed: false,
    });
}

fn shoot(m: &mut Engine, victim: usize, point: Vector3<f64>, normal: Vector3<f64>, heavy: bool) {
    queue_shot(m, victim, point, normal, heavy);
    m.step(&json!({}));
}

#[test]
fn player_heavy_visible_plates_take_damage_through_the_projectile_sweep() {
    let mut failures = Vec::new();
    for model in [2711, 2712] {
        let squad = vec![Deployment { slot: 1, model }, Deployment { slot: 4, model: 305 }];
        let lineups = [("red".into(), squad.clone()), ("blue".into(), squad)].into();
        let mut m = Engine::new_with_terrain(42, 420., "rmuc2027", Some(lineups), None, true).unwrap();
        let i = m.robots.iter().position(|r| r.id == "red-1").unwrap();
        let r = &mut m.robots[i];
        r.x = 1.42;
        r.y = 5.35;
        r.heading = std::f64::consts::FRAC_PI_4;
        r.aim = r.heading;
        r.quaternion = [0., 0., (r.heading / 2.).sin(), (r.heading / 2.).cos()];
        r.z = height_at(&m.court, r.x, r.y);
        m.physics = Some(physics::PhysicsWorld::new(&m.court, &m.robots, &config().robot_designs));
        m.advance(&json!({"player_drive":true, "player_field":true}));
        m.tick = 4000;
        for _ in 0..10 { m.advance(&json!({})); }
        assert!(!m.robot_invulnerable_2027(i));
        assert_eq!(m.robots[i].defense_buff, 0.);
        // Probe the GLBs, independently of the detector and the vehicle collision shape.
        let tilt = 15_f64.to_radians();
        for face in 0..4 {
            let a = face as f64 * std::f64::consts::FRAC_PI_2;
            let out = Vector3::new(a.cos(), a.sin(), 0.);
            let normal = out * tilt.cos() + Vector3::z() * tilt.sin();
            let center = if model == 2711 {
                Vector3::from([
                    [0.305247, 0., 0.267564], [0.049775, 0.266972, 0.227564],
                    [-0.228697, 0., 0.172564], [0.049775, -0.266972, 0.227564],
                ][face])
            } else {
                out * 0.286 + Vector3::z() * 0.202 + normal * 0.010
            };
            for heavy in [false, true] {
                for (u, v, skew) in [(0., 0., 0.), (0.055, 0.052, 0.), (-0.055, -0.052, 0.),
                                     (0., 0., 0.5), (0., 0., -0.5), (0.075, 0., 0.)] {
                    let r = &mut m.robots[i];
                    r.hp = r.max_hp;
                    r.armor_hit_times.fill(-1000.);
                    let right = Vector3::new(-a.sin(), a.cos(), 0.);
                    let local = center + right * u
                        + (Vector3::z() * tilt.cos() - out * tilt.sin()) * v;
                    let point = Vector3::new(r.x, r.y, r.z) + rotation(r) * local;
                    let direction = rotation(r) * (normal + right * skew).normalize();
                    let hp = r.hp;
                    shoot(&mut m, i, point, direction, heavy);
                    let expected = if u > 0.0675 { 0. } else if heavy { 200. } else { 20. };
                    if hp - m.robots[i].hp != expected {
                        failures.push(format!("{model} face={face} heavy={heavy} ({u},{v},{skew}) damage={} expected={expected}", hp - m.robots[i].hp));
                    }
                    assert_eq!(m.events.iter().any(|e| e["type"] == "hit" && e["robot"] == "red-1"), hp > m.robots[i].hp);
                    m.projectiles.clear();
                }
            }
        }
    }
    assert!(failures.is_empty(), "{}", failures.join("\n"));
}

#[test]
fn hit_speed_uses_the_moving_armor_point_on_a_spinning_robot() {
    for (horizontal, speed, damage) in [(0.06, 12.4, 0.0), (-0.06, 11.6, 20.0)] {
        let (mut m, i) = fixture("blue", 3);
        let position = Vector3::new(m.robots[i].x, m.robots[i].y, m.robots[i].z);
        let body = m
            .physics
            .as_mut()
            .unwrap()
            .bodies
            .iter_mut()
            .find(|(_, b)| (b.translation() - position).norm() < 1e-6)
            .unwrap()
            .1;
        body.set_angvel(Vector3::new(0.0, 0.0, 12.0), true);
        m.robots[i].angular_velocity = [0.0, 0.0, 12.0];
        let hp = m.robots[i].hp;
        let (point, normal) = model_face(&m.robots[i], 0, horizontal, 0.0);
        queue_shot(&mut m, i, point, normal, false);
        let mut p = m.projectiles.pop().unwrap();
        p.vx = -normal.x * speed;
        p.vy = -normal.y * speed;
        p.vz = -normal.z * speed;
        m.robot_hit_2027(i, &p, point.x, point.y, point.z);
        assert_eq!(
            m.robots[i].hp,
            hp - damage,
            "rotating armor, horizontal={horizontal}, bullet speed={speed}"
        );
    }
}

#[test]
fn body_hits_and_friendly_fire_do_not_deduct_hp() {
    for slot in [1, 3, 4, 7] {
        let (mut m, i) = fixture("blue", slot);
        let r = &m.robots[i];
        let body_z = if r.design_slot() == 305 {
            0.30
        } else {
            0.065 + r.chassis_size_m[2] / 2.0
        };
        let normal = rotation(r) * Vector3::new(1.0, 1.0, 0.0).normalize();
        let center = Vector3::new(r.x, r.y, r.z) + rotation(r) * Vector3::new(0.0, 0.0, body_z);
        let hp = r.hp;
        queue_shot(&mut m, i, center, normal, false);
        let p = m.projectiles.last_mut().unwrap();
        let origin = center + normal * 0.6;
        p.x = origin.x;
        p.y = origin.y;
        p.z = origin.z;
        m.step(&json!({}));
        assert_eq!(m.robots[i].hp, hp, "body shot at slot {slot}");
        assert!(m.projectiles.is_empty());
    }
    let (mut m, i) = fixture("blue", 3);
    let hp = m.robots[i].hp;
    let (point, normal) = model_face(&m.robots[i], 0, 0.0, 0.0);
    queue_shot(&mut m, i, point, normal, false);
    let p = m.projectiles.last_mut().unwrap();
    p.team = "blue".into();
    p.source = "blue-4".into();
    m.step(&json!({}));
    assert_eq!(m.robots[i].hp, hp);
    assert!(m.projectiles.is_empty());
}

#[test]
fn rebounds_use_the_surface_normal_and_do_not_reenter_scoring() {
    let (mut m, i) = fixture("blue", 3);
    let (point, normal) = model_face(&m.robots[i], 0, 0.0, 0.0);
    shoot(&mut m, i, point, normal, false);
    let hits: Vec<_> = m.events.iter().filter(|e| e["type"] == "impact").collect();
    assert_eq!(hits.len(), 1);
    let velocity = &hits[0]["rebound"];
    let out = Vector3::new(velocity["vx"].as_f64().unwrap(), velocity["vy"].as_f64().unwrap(),
                           velocity["vz"].as_f64().unwrap());
    assert!(out.dot(&normal) > 0.0 && out.norm() < 25.0);
    let hp = m.robots[i].hp;
    assert!(hp < m.robots[i].max_hp && m.projectiles.is_empty());
    m.step(&json!({}));
    assert_eq!(m.robots[i].hp, hp);
    assert!(m.events.iter().all(|e| e["type"] != "impact"));

    let floor = height_at(&m.court, 6.8, 8.8);
    shoot(&mut m, i, Vector3::new(6.8, 8.8, floor), Vector3::z(), false);
    let ground = m.events.iter().find(|e| e["type"] == "impact").unwrap();
    assert!(ground["rebound"]["vz"].as_f64().unwrap() > 0.0);
    assert!(m.projectiles.is_empty());
}

#[test]
fn oblique_wall_rebound_preserves_tangent_and_loses_energy() {
    let mut w = fixture("blue", 3).0.court.obstacles[0].clone();
    w.rotation = std::f64::consts::FRAC_PI_4;
    let (s, c) = w.rotation.sin_cos();
    let x = w.x + w.w / 2.0 - c * (w.w / 2.0 + 0.1);
    let y = w.y + w.h / 2.0 - s * (w.w / 2.0 + 0.1);
    let (_, n) = segment_box_3d_rot(x, y, w.bottom + w.height / 2.0, 0.0084, c, s, 0.0, &w, c, s).unwrap();
    let v = rebound_velocity([10.0*c, 10.0*s, 2.0], n).unwrap();
    assert!((v[0]*c + v[1]*s + 3.5).abs() < 1e-9);
    assert!((v[2] - 1.2).abs() < 1e-9);
    assert!(rebound_velocity(v, n).is_none());
    assert!(rebound_velocity(v, [0.0; 3]).is_none());
}

#[test]
fn support_caps_and_columns_use_different_contact_normals() {
    let (t, top) = segment_cylinder([0.05, 0.0, 1.1], 0.01, 0.0, 0.0, -0.2,
                                   0.0, 0.0, 0.1, 0.0, 1.0).unwrap();
    assert!((t - 0.45).abs() < 1e-9);
    assert_eq!(top, [0.0, 0.0, 1.0]);
    let (_, side) = segment_cylinder([0.2, 0.0, 0.5], 0.01, -0.2, 0.0, 0.0,
                                    0.0, 0.0, 0.1, 0.0, 1.0).unwrap();
    assert!(side[0] > 0.0 && side[1] == 0.0 && side[2] == 0.0);
}

#[test]
fn repeated_impacts_do_not_fill_the_referee_history() {
    let (mut m, _) = fixture("blue", 3);
    m.referee_recent_events.clear();
    for _ in 0..100 {
        m.event("impact", json!({"team":"blue","radius":0.0084}));
    }
    m.event("yellow_card", json!({"team":"blue","robot":"blue-3"}));
    assert_eq!(m.referee_recent_events.len(), 1);
    assert_eq!(m.referee_recent_events[0]["type"], "yellow_card");
    assert_eq!(m.events.iter().filter(|e| e["type"] == "impact").count(), 100);
}

#[test]
fn a_wall_in_front_of_the_armor_blocks_damage() {
    let (mut m, i) = fixture("blue", 3);
    let (point, normal) = model_face(&m.robots[i], 2, 0.0, 0.0);
    let mut wall = m.court.obstacles[0].clone();
    wall.x = point.x + 0.03;
    wall.y = point.y - 0.2;
    wall.w = 0.025;
    wall.h = 0.4;
    wall.bottom = 0.0;
    wall.height = 2.0;
    wall.rotation = 0.0;
    m.court.obstacles.push(wall);
    m.physics = Some(physics::PhysicsWorld::new(
        &m.court,
        &m.robots,
        &config().robot_designs,
    ));
    let hp = m.robots[i].hp;
    shoot(&mut m, i, point, normal, false);
    assert_eq!(m.robots[i].hp, hp);
    assert!(m.projectiles.is_empty());
}

#[test]
fn runtime_settings_change_actual_shot_spread_and_preserve_other_defaults() {
    let settings = json!({"projectile_spread_half_angle_deg.17mm":0.0});
    let mut m = Engine::new_with_settings(42, 5.0, "rmuc2027", None, Some(settings)).unwrap();
    let axis = [1.0,0.0,0.0];
    for _ in 0..20 { assert_eq!(m.dispersed_shot_direction(axis,"infantry", 2),axis); }
    assert_eq!(m.snapshot()["simulation_assumptions"]["projectile_spread_half_angle_deg"]["42mm"],json!(0.3));
    for value in [json!(-1),json!(100),json!(true),json!("0")] {
        assert!(Engine::new_with_settings(42,5.0,"rmuc2027",None,
            Some(json!({"projectile_spread_half_angle_deg.17mm":value}))).is_err());
    }
}

#[test]
fn matrix_vehicle_windows_receive_small_rounds() {
    // Window centres in the neutral chassis frame, sampled from mountMatrixArmor.
    let mut failures=Vec::new();
    for (model,plates) in [
        (305, [[0.251342, 0., 0.270263], [0., 0.283842, 0.291083], [-0.251842, 0., 0.270083], [0., -0.283842, 0.291083]]),
        (2711, [[0.308241, 0., 0.268366], [0.049775, 0.269966, 0.228366], [-0.231691, 0., 0.173366], [0.049775, -0.269966, 0.228366]]),
        (2712, [[0.298654, 0., 0.205391], [0., 0.298654, 0.205391], [-0.298654, 0., 0.205391], [0., -0.298654, 0.205391]]),
        (2733, [[0.251666, -0.000201, 0.130011], [0., 0.26732, 0.130011], [-0.273812, -0.000133, 0.130011], [0., -0.26752, 0.130011]]),
        (2734, [[0.202688, 0., 0.154132], [0., 0.192688, 0.154132], [-0.202688, 0., 0.154132], [0., -0.192688, 0.154132]]),
        (2735, [[0.227688, 0., 0.168132], [-0.014, 0.250097, 0.169132], [-0.227688, 0., 0.168132], [-0.014, -0.251157, 0.169132]]),
        (2736, [[0.246588, 0., 0.090032], [0., 0.284088, 0.099032], [-0.265088, 0., 0.090032], [0., -0.284088, 0.101032]]),
        (2737, [[0.266688, 0., 0.099132], [0., 0.266688, 0.099132], [-0.266688, 0., 0.099132], [0., -0.266688, 0.099132]]),
        (2738, [[0.289068, 0., 0.172697], [0., 0.278778, 0.172697], [-0.289068, 0., 0.172697], [0., -0.278778, 0.172697]]),
        (2771, [[0.225797, -0.0002, 0.180281], [0.01, 0.242342, 0.18537], [-0.250797, 0., 0.137281], [0.01, -0.242342, 0.18537]]),
        (2773, [[0.267414, 0., 0.102984], [-3.4e-05, 0.273806, 0.102984], [-0.267414, 0., 0.102984], [-0.000101, -0.251659, 0.102984]]),
        (2774, [[0.288688, 0., 0.108132], [0., 0.262688, 0.111132], [-0.288688, 0., 0.109132], [0., -0.262688, 0.111132]]),
        (2775, [[0.278688, 0., 0.114132], [0., 0.274688, 0.114132], [-0.278688, 0., 0.114132], [0., -0.274688, 0.114132]]),
        (2776, [[0.281688, 0., 0.087132], [0., 0.271688, 0.121132], [-0.281688, 0., 0.109132], [0., -0.271688, 0.121132]]),
    ] {
        let slot=match model {2711|2712=>1,2771..=2776=>7,_=>3};
        let squad=vec![Deployment{slot,model},Deployment{slot:4,model:305}];
        let lineups=[("red".into(),squad.clone()),("blue".into(),squad)].into();
        let mut m=Engine::new_with_terrain(42,420.,"rmuc2027",Some(lineups),None,true).unwrap();
        let i=m.robots.iter().position(|r|r.team=="red"&&r.slot==slot).unwrap();
        let r=&mut m.robots[i];
        r.x=6.8; r.y=9.8; r.z=height_at(&m.court,r.x,r.y);
        r.heading=0.; r.quaternion=[0.,0.,0.,1.]; r.zone_contacts.clear();
        let mut world=physics::PhysicsWorld::new(&m.court,&m.robots,&config().robot_designs);
        world.enable_player_drive(&mut m.robots);
        m.physics=Some(world);
        m.micro_dt=physics::PHYSICS_DT;
        m.tick=4000;
        assert!(!m.robot_invulnerable_2027(i));
        for (face,center) in plates.into_iter().enumerate(){
            let (c,n,right,up)=physics::armor_axes(&m.robots[i],face);
            let error=(c-Vector3::from(center)).norm()*1000.;
            // Matrix skin sits 3.1 mm above the original detector.
            assert!(error<3.2,"{model} face {face} gap {error} mm");
            for (u,v) in [(0.,0.),(0.045,0.04),(-0.045,-0.04),(0.045,-0.04),(-0.045,0.04)] {
                let r=&mut m.robots[i];
                r.hp=r.max_hp;
                r.armor_hit_times.fill(-1000.);
                let hp=r.hp;
                let p=Vector3::new(r.x,r.y,r.z)+Vector3::from(center)+right*u+up*v;
                queue_shot(&mut m,i,p,n,false);
                for _ in 0..3 {m.fly_projectiles(0.,0.);}
                if m.robots[i].hp>=hp {failures.push(format!("{model} face {face} ({u},{v}) gap {error:.1} mm"));}
                m.projectiles.clear();
            }
        }
    }
    assert!(failures.is_empty(),"{failures:?}");
}
