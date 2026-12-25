use super::*;

#[test]
fn player_dogleg_takes_a_real_riser() {
    let mut m=Engine::new(42,420.,"rmuc2027").unwrap();
    let i=m.robots.iter().position(|r|r.id=="red-7").unwrap();
    let r=&mut m.robots[i];
    assert_eq!(r.model_slot,Some(2771));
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
        m.advance(&json!({"red":{"7":{"climb":if tick<5 {1.0} else {0.0},"heading":-std::f64::consts::FRAC_PI_2}}}));
        let r=&m.robots[i];
        triggered|=m.events.iter().any(|e|e["type"]=="step_climb"&&e["robot"]=="red-7");
        count+=m.events.iter().filter(|e|e["type"]=="step_climb"&&e["robot"]=="red-7").count();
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
