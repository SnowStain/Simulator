use super::*;

fn sample(side: &mut Side, shots: u64) {
    side.shots = shots;
    for i in 0..10 {
        side.hit([i as f64, 0.0]);
    }
}
fn ready() -> Engine {
    let mut m = Engine::new(42, 420.0, "rmuc2027").unwrap();
    m.armor_orders(&json!({"player_armor":"red"}));
    for side in &mut m.armor.as_mut().unwrap().sides {
        sample(side, 20);
    }
    m.tick = (60.0 / DT) as u64;
    m
}
fn order() -> Value {
    json!({"center_mm":[67,62],"use":1})
}

#[test]
fn cumulative_medians_and_independent_tenth_hits() {
    let mut a = Side::default();
    let mut b = Side::default();
    sample(&mut a, 20);
    assert_eq!(a.sigma, Some(2.5));
    assert_eq!(a.accuracy, Some(0.2));
    assert_eq!(a.fraction(&b), None);
    sample(&mut b, 40);
    assert_eq!(a.fraction(&b), Some(2.0 / 3.0));
    assert_eq!(b.fraction(&a), Some(1.0 / 9.0));
    a.shots = 80;
    for i in 10..19 {
        a.hit([i as f64, 0.0]);
    }
    assert_eq!(a.accuracy, Some(0.2));
    a.hit([19.0, 0.0]);
    assert_eq!(a.sigma, Some(5.0));
    assert_eq!(a.accuracy, Some(0.05));
    assert_eq!(b.accuracy, Some(0.1));
    assert_eq!(a.fraction(&b), Some(1.0 / 9.0));
}

#[test]
fn minute_gate_replay_and_undefined_accuracy() {
    let mut m = ready();
    let a = m.armor.as_mut().unwrap();
    assert_eq!(a.select(m.tick - 1, &order()), Err("no_opportunity"));
    assert_eq!(a.snapshot(2 * m.tick)["teams"]["red"]["available"], 2);
    for bad in [
        json!([136, 0]),
        json!([0, 126]),
        json!([-1, 5]),
        json!([0.5, 2]),
        json!([1]),
    ] {
        assert!(a.select(m.tick, &json!({"center_mm":bad,"use":1})).is_err());
    }
    a.sides[0] = Side::default();
    for _ in 0..9 {
        a.sides[0].hit([0.0; 2]);
    }
    assert_eq!(a.select(m.tick, &order()), Err("insufficient_hits"));
    a.sides[0].hit([0.0; 2]);
    assert_eq!(a.select(m.tick, &order()), Err("undefined_accuracy"));
    assert_eq!(a.sides[0].used, 0);
    a.sides[0] = Side::default();
    sample(&mut a.sides[0], 20);
    assert!(a.select(m.tick, &order()).is_ok());
    assert_eq!(a.select(2 * m.tick, &order()), Err("stale_use"));
    a.sides[1].shots = 50;
    for _ in 0..10 {
        a.sides[1].hit([0.0; 2]);
    }
    assert_eq!(a.sides[1].sigma, Some(0.0));
    assert_eq!(
        a.impact("red", 0, [67.0, 62.0], physics::SMALL_ARMOR_MM)
            .multiplier,
        1.0
    );
    let change = json!({"center_mm":[135,125],"use":2});
    assert_eq!(a.select(2 * m.tick, &change), Err("undefined_accuracy"));
    assert_eq!(a.sides[0].center, Some([67.0, 62.0]));
    sample(&mut a.sides[1], 60);
    assert_eq!(
        a.impact("red", 0, [67.0, 62.0], physics::SMALL_ARMOR_MM)
            .multiplier,
        0.5
    );
    assert!(a.select(2 * m.tick, &change).is_ok());
}

#[test]
fn boundary_and_per_plate_area() {
    let mut m = ready();
    let a = m.armor.as_mut().unwrap();
    a.select(m.tick, &json!({"center_mm":[0,0],"use":1}))
        .unwrap();
    for width in [135.0, 170.0, 230.0] {
        let size = [width, 125.0];
        let radius = (width * 125.0 * (1.0 / 3.0) / PI).sqrt();
        assert_eq!(a.impact("red", 0, [radius, 0.0], size).multiplier, 0.5);
        assert_eq!(
            a.impact("red", 0, [radius + 0.001, 0.0], size).multiplier,
            1.5
        );
        assert_eq!(a.impact("blue", 0, [0.0, 0.0], size).multiplier, 1.0);
    }
}

fn projectile(point: [f64; 3], normal: [f64; 3]) -> Projectile {
    Projectile {
        id: 1,
        team: "blue".into(),
        source: "blue-3".into(),
        role: "infantry".into(),
        x: point[0],
        y: point[1],
        z: point[2],
        vx: -25.0 * normal[0],
        vy: -25.0 * normal[1],
        vz: -25.0 * normal[2],
        remaining: 1.0,
        damage: 30.0,
        radius: 0.0084,
        deployed: false,
    }
}

#[test]
fn projectile_buffs_detection_and_tenth_hit_event_use_previous_circle() {
    let mut m = ready();
    m.armor.as_mut().unwrap().sides[1].median_mm=Some([67.0,62.0]);
    m.auto_armor("red");
    let i = m.robots.iter().position(|r| r.id == "red-3").unwrap();
    let r = &mut m.robots[i];
    r.quaternion = [0.0, 0.0, 0.0, 1.0];
    r.defense_buff = 0.2;
    let normal = physics::armor_normal(r, 0);
    let x = r.x + r.chassis_size_m[0] / 2.0 - r.armor_inset_m
        + r.armor_mount_offset_m
        + normal.x * r.armor_hit_face_offset_m;
    let y = r.y;
    let z = r.z + r.armor_center_z_m + normal.z * r.armor_hit_face_offset_m;
    let mut p = projectile([x, y, z], normal.into());
    let hp = r.hp;
    let a = &mut m.armor.as_mut().unwrap().sides[1];
    a.shots = 100;
    for _ in 0..9 {
        a.hit([67.5, 62.5]);
    }
    p.vx = 0.0;
    m.robot_hit_2027(i, &p, x, y, z);
    assert_eq!(m.robots[i].hp, hp);
    p.vx = -25.0 * normal.x;
    m.robot_hit_2027(i, &p, x, y, z);
    m.robot_hit_2027(i, &p, x, y, z);
    assert_eq!(m.robots[i].hp, hp - 12.0);
    let event = m.events.iter().find(|e| e["type"] == "hit").unwrap();
    assert_eq!(event["armor"]["multiplier"], 0.5);
    for (axis, expected) in [67.5, 62.5].into_iter().enumerate() {
        assert!((event["armor"]["point_mm"][axis].as_f64().unwrap() - expected).abs() < 1e-9);
    }
    let b = &m.armor.as_ref().unwrap().sides[1];
    assert_eq!(b.points.len(), 20);
    assert_eq!(b.sampled_shots, 100);
}

#[test]
fn base_outpost_and_rebuilt_ownership() {
    let mut m = ready();
    m.armor.as_mut().unwrap().sides[1].median_mm=Some([67.0,62.0]);
    m.auto_armor("red");
    m.bases.get_mut("red").unwrap().armor_open = true;
    m.positions.get_mut("red_outpost").unwrap().control = "temporary".into();
    for (team, outpost, face) in [
        ("red", true, 1),
        ("red", false, 0),
        ("red", false, 3),
        ("blue", true, 2),
    ] {
        if team == "blue" {
            m.outposts.get_mut("blue").unwrap().owner = Some("red".into());
        }
        let b = if outpost {
            &m.outposts[team]
        } else {
            &m.bases[team]
        };
        let plate = Engine::structure_plates_2027(b, outpost)
            .into_iter()
            .find(|p| p.face == face)
            .unwrap();
        let [x, y, z] = plate.center;
        let p = projectile(plate.center, plate.normal);
        let count = m.events.len();
        m.structure_hit_2027(team, outpost, &p, x, y, z);
        let event = &m.events[count];
        assert_eq!(event["armor"]["owner"], "red");
        assert_eq!(event["armor"]["face"], face);
        assert_eq!(event["armor"]["multiplier"], 0.5);
        assert_eq!(event["damage"], 15.0);
    }
}

#[test]
fn opt_in_only_at_start_and_only_2027() {
    for map in ["rmuc2026", "rmuc2027"] {
        let mut m = Engine::new(42, 420.0, map).unwrap();
        if map == "rmuc2026" {
            m.advance(&json!({"player_armor":"blue"}));
        } else {
            m.advance(&json!({}));
        }
        let frame = m.step(&json!({"player_armor":"red","armor_selection":order()}));
        assert!(frame.get("adaptive_armor").is_none());
    }
}

#[test]
fn tilted_robot_screen_coordinates_follow_all_four_faces() {
    use rapier3d::na::{UnitQuaternion, Vector3};
    let mut m = ready();
    let r = m.robots.iter_mut().find(|r| r.id == "red-3").unwrap();
    let rotation = UnitQuaternion::from_euler_angles(0.12, -0.23, 0.88);
    r.quaternion = rotation.coords.into();
    let tilt = 15f64.to_radians();
    for face in 0..4 {
        let (s, c) = (face as f64 * std::f64::consts::FRAC_PI_2).sin_cos();
        let out = Vector3::new(c * tilt.cos(), s * tilt.cos(), tilt.sin());
        let right = Vector3::new(s, -c, 0.);
        let up = Vector3::new(-c * tilt.sin(), -s * tilt.sin(), tilt.cos());
        let dist = r.chassis_size_m[face % 2] / 2.0 - r.armor_inset_m + r.armor_mount_offset_m;
        let height = if face % 2 == 0 {
            r.armor_center_z_m
        } else {
            r.armor_side_center_z_m.unwrap_or(r.armor_center_z_m)
        };
        let center = Vector3::new(dist * c, dist * s, height) + out * r.armor_hit_face_offset_m;
        let point = Vector3::new(r.x, r.y, r.z) + rotation * (center + right * 0.021 - up * 0.032);
        let normal = rotation * out;
        let (_, actual_face) =
            physics::armor_hit(r, (point + normal * 0.1).into(), (-normal * 0.2).into()).unwrap();
        assert_eq!(actual_face, face);
        let [x, y] = physics::armor_point_mm(r, face, point.into());
        assert!((x - 88.5).abs() < 1e-9 && (y - 30.5).abs() < 1e-9);
    }
}

#[test]
fn radar_selects_both_sides_without_pilot_input_and_preserves_spare_uses(){
    let mut m=ready();
    m.tick-=1;
    m.armor_orders(&json!({"armor_selection":order()}));
    assert!(m.armor.as_ref().unwrap().sides[0].center.is_none());
    m.advance_radar();
    for side in &m.armor.as_ref().unwrap().sides{
        assert_eq!(side.center,Some([5.0,0.0]));
        assert_eq!(side.selected_at,Some(60.0));
        assert_eq!(side.used,1);
    }
    for team in ["red","blue"] {
        assert_eq!(m.radar_frame(team)["level"],2);
        assert_eq!(m.radar_frame(team)["blocked"],false);
    }
    m.tick+=1200;
    m.advance_radar();
    assert_eq!(m.radar_frame("red")["level"],2);
    assert_eq!(m.armor.as_ref().unwrap().sides[0].used,1);
    m.armor.as_mut().unwrap().sides[1].median_mm=Some([180.0,80.0]);
    m.radar.get_mut("red").unwrap().offline=true;
    m.advance_radar();
    assert_eq!(m.radar_frame("red")["level"],2);
    assert_eq!(m.armor.as_ref().unwrap().sides[0].used,1);
    m.radar.get_mut("red").unwrap().offline=false;
    m.advance_radar();
    assert_eq!(m.armor.as_ref().unwrap().sides[0].center,Some([135.0,80.0]));
    assert_eq!(m.armor.as_ref().unwrap().sides[0].selected_at,Some(120.0));
    assert_eq!(m.armor.as_ref().unwrap().sides[1].used,1);
    assert_eq!(m.radar_frame("red")["level"],3);
    assert_eq!(m.radar_frame("blue")["blocked"],true);
    m.tick+=1200;
    m.armor.as_mut().unwrap().sides[1].median_mm=Some([40.0,60.0]);
    m.advance_radar();
    assert_eq!(m.armor.as_ref().unwrap().sides[0].used,3);
    assert_eq!(m.radar_frame("red")["level"],3);
    assert_eq!(m.events.iter().filter(|e|e["type"]=="radar_wave" && e["team"]=="red").count(),2);
}
