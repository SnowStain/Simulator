use super::*;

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
    let i=m.robots.iter().position(|r|r.id==id).unwrap();
    let r=&mut m.robots[i];
    assert_eq!(r.model_slot,Some(model));
    if fitted {r.launcher="fitted".into();}
    assert_eq!(r.step_climb_m,0.);
    r.x=1.42;
    r.y=5.11;
    r.z=height_at(&m.arena,r.x,r.y);
    r.heading=-std::f64::consts::FRAC_PI_2;
    r.quaternion=[0.,0.,(r.heading/2.).sin(),(r.heading/2.).cos()];
    m.physics=Some(physics::PhysicsWorld::new(&m.arena,&m.robots,&config().robot_designs));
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
    assert!(r.y<4.82 && r.z>0.16 && r.upright>0.98);
    assert!((r.suspension[0]-r.suspension[2]).abs()<0.07);
}

#[test]
fn heavy_climbs_all_four_player_terrain_risers() {
    let mut m=Engine::new_with_terrain(42,420.,"rmuc2027",None,None,true).unwrap();
    let i=m.robots.iter().position(|r|r.id=="red-1").unwrap();
    let r=&mut m.robots[i];
    r.x=1.42;
    r.y=5.35;
    r.z=height_at(&m.arena,r.x,r.y);
    let heading=-std::f64::consts::FRAC_PI_2;
    r.heading=heading;
    r.quaternion=[0.,0.,(heading/2.).sin(),(heading/2.).cos()];
    m.physics=Some(physics::PhysicsWorld::new(&m.arena,&m.robots,&config().robot_designs));
    m.advance(&json!({"player_drive":true,"player_field":true}));
    let mut rises=Vec::new();
    // South stair: three narrow treads and the final high point.
    for _ in 0..152 {
        let walk=m.robots[i].y>3.55;
        m.advance(&json!({"red":{"1":{"move":[0.,if walk {-1.} else {0.}],"climb":1.,"heading":heading}}}));
        for e in &m.events {
            if e["type"]=="step_climb" && e["robot"]=="red-1" { rises.push(e["rise"].as_f64().unwrap()); }
        }
    }
    let r=&m.robots[i];
    assert_eq!(rises.len(),4);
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
            [-a.cos()*0.2,-a.sin()*0.2,0.]);
        assert_eq!(hit(0.067).unwrap().1,face);
        assert!(hit(0.068).is_none());
        let [u,v]=physics::armor_point_mm(r,face,point);
        assert!((u-67.5).abs()<1e-6 && (v-62.5).abs()<1e-6);
    }
}
