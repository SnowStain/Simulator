//! Manual driving shares the native controller's trajectory solver.
use super::{routes::*, weapon::solve};
use rmuc_sim::Engine;
use serde_json::{json, Value as V};
use std::time::{Duration, Instant};

// Both serial-leg infantry use single-press jumps and the physics-clock
// landing controller. Keep input latching and pilot registration together.
pub(crate) fn balance_pilot(model: &V) -> bool {
    model == 305 || model == 2735
}

// Game-only SP25 observation adapter. The simulator already supplies world
// velocity and yaw rate, so no image detector or pose estimation is required.
#[derive(Default)]
struct PlateTrack {
    id:String,
    time:f64,
    motion:[f64;4],
    last_yaw:Option<f64>,
    planned:Option<usize>,
    immediate:bool,
}
impl PlateTrack {
    fn update(&mut self,id:&str,time:f64,motion:[f64;4]){
        let dt=time-self.time;
        if self.id!=id || !(0.0..=0.100001).contains(&dt) {
            *self=Self{id:id.into(),time,motion,..Self::default()};
        } else if dt>0. {
            let gain=1.-(-dt/rmuc_sim::DT).exp();
            for (v,m) in self.motion.iter_mut().zip(motion){*v+=gain*(m-*v);}
            self.time=time;
        }
    }
    fn predict(&self,p:[f64;3],center:[f64;3],flight:f64)->[f64;3] {
        let [vx,vy,vz,omega]=self.motion;
        let t=flight+if self.immediate {0.}else{rmuc_sim::DT};
        let (s,c)=(omega*t).sin_cos();
        let dx=p[0]-center[0];let dy=p[1]-center[1];
        [center[0]+vx*t+c*dx-s*dy,center[1]+vy*t+s*dx+c*dy,p[2]+vz*t]
    }
    // Signed incidence at impact. Negative is the incoming side for either spin direction.
    fn phase(&self,normal:f64,center:[f64;3],eye:[f64;2],flight:f64)->f64 {
        let [vx,vy,_,w]=self.motion;
        let t=flight+if self.immediate {0.}else{rmuc_sim::DT};
        let bearing=(eye[1]-center[1]-vy*t).atan2(eye[0]-center[0]-vx*t);
        wrap(normal+w*t-bearing).to_degrees()*w.signum()
    }
    fn incoming(&mut self,layout:&[([f64;3],f64);4],center:[f64;3],eye:[f64;2],flight:f64)->usize {
        // SP25 sim window [-55,20). Pre-position during the gap without firing.
        // A five-degree overlap prevents reversing the handoff on noisy frames.
        let phase=|i:usize|self.phase(layout[i].1,center,eye,flight);
        let bias=if self.planned.is_some(){27.5}else{25.};
        let face=(0..4).min_by(|&i,&j|{
            let cost=|k| (phase(k)+bias).abs()-if self.planned==Some(k){5.}else{0.};
            cost(i).total_cmp(&cost(j))
        }).unwrap();
        self.planned=Some(face);
        face
    }
    fn ready(&mut self,d:f64,aim:f64,yaw:f64)->bool{
        let tolerance=if d>2. {2_f64}else{3_f64}.to_radians();
        self.last_yaw.replace(yaw).is_some_and(|prev|
            wrap(prev-yaw).abs()<2.*tolerance && wrap(aim-prev).abs()<tolerance)
    }
}

#[derive(Default)]
pub(crate) struct Pilot {
    held: Option<(V, Instant)>,
    assist: Option<(String,usize)>,
    track: PlateTrack,
    jump: Option<V>,
    fire: bool,
    order: Option<(V, Instant)>,
    lob: Option<(f64, f64, Instant)>,
}
impl Pilot {
    pub fn send(&mut self, q: &V, model: &V) {
        let now = Instant::now();
        let mut action = q["action"].clone();
        let obj = action.as_object_mut().unwrap();
        if let Some(v) = obj.remove("buy_ammo") {
            self.order = Some((v, now))
        }
        if balance_pilot(model) && obj.get("jump").is_some_and(|v| n(v) > 0.) {
            self.jump = obj.remove("jump")
        }
        if model == 2712 || obj.contains_key("rune_target") {
            self.fire = false
        } else if action["fire"] == true
            && self
                .held
                .as_ref()
                .is_none_or(|(a, t)| a["fire"] != true || t.elapsed().as_millis() > 350)
        {
            self.fire = true
        }
        let face = action.as_object_mut().unwrap().remove("assist_face");
        self.assist = q["assist"].as_str().and_then(|id| {
            Some((id.to_owned(), usize::try_from(face?.as_u64()?).ok()?))
        });
        self.held = Some((action, now))
    }
    pub fn sample(&mut self, f: &V, r: &V, engine: &Engine, design: &V) -> (V, bool) {
        let speed = design["muzzle_speed_mps"].as_f64().unwrap_or(25.);
        let mut a =
            json!({"brake":true,"move":[0.,0.],"fire":false,"aim":r["aim"],"pitch":r["pitch"]});
        let active = self
            .held
            .as_ref()
            .is_some_and(|(_, t)| t.elapsed().as_millis() <= 350);
        if active {
            a = self.held.as_ref().unwrap().0.clone();
            if let Some(j) = self.jump.take() {
                a["jump"] = j
            }
            if std::mem::take(&mut self.fire) {
                a["fire"] = json!(true)
            }
            // Only the pilot's stand toggle may raise the dual mount.
            // A held trigger must neither deploy it nor defeat a fold request.
            if !r["dual_launcher"].is_null() && a["track_launcher"] != true {
                a["fire"] = json!(false);
            }
            if a["fire"] == true
                && !(r["posture"] == "attack" && yes(&r["posture_enhanced"]))
                && (r["launcher"] != "fitted" || !engine.is_rmul())
                && n(&r["heat"]) + if r["role"] == "heavy" { 100. } else { 10. }
                    > n(&r["max_heat"]) + 1e-8
            {
                a["fire"] = json!(false)
            }
            if let Some(lock) = a.get("rune_target") {
                let visible = lock["arm"].as_u64().is_some_and(|arm| {
                    arm < 5 && engine.pilot_rune_visible(r["id"].as_str().unwrap(), arm as usize)
                });
                if !visible {
                    a.as_object_mut().unwrap().remove("rune_target");
                    a["fire"] = json!(false);
                    // A later re-entry needs a fresh observation and click.
                    if let Some((held, _)) = &mut self.held {
                        held.as_object_mut().unwrap().remove("rune_target");
                        held["fire"] = json!(false);
                    }
                }
            }
            if let Some((id, face)) = &self.assist {
                if let Some(p) = engine.assist_plate(r["id"].as_str().unwrap(), id, *face) {
                    a["plate_lock"]=json!({"id":id,"face":face});
                    let [x,y]=xy(r);
                    let d=(p[0]-x).hypot(p[1]-y);
                    let target=engine.robots.iter().find(|t|t.id==*id);
                    let center=target.map_or(p,|t|[t.x,t.y,t.z]);
                    self.track.update(id,engine.time(),target.map_or([0.;4],|t|
                        [t.vx,t.vy,t.vz,t.angular_velocity[2]]));
                    // These mounts can fire on the very first physics step,
                    // which also advances the projectile. No extra frame of lead.
                    self.track.immediate=r["model_slot"]==305 || r["model_slot"]==2771;
                    // Iterate with the game's drag, barrel offset and inherited velocity.
                    let mut flight=d/speed;
                    let mut result=None;
                    let mut observed=p;
                    let mut planned_normal=None;
                    if let Some(t)=target.filter(|_|self.track.motion[3].abs()>2.) {
                        let layout=Engine::assist_layout(t);
                        // Seed from the common centre so plate offsets cannot alternate the choice.
                        let seed=self.track.predict(center,center,flight);
                        let (_,_,ok,dt)=super::weapon::timed_solution(r,[seed[0],seed[1],seed[2]+p[2]-center[2]],speed);
                        if ok {flight=dt;}
                        let index=self.track.incoming(&layout,center,[x,y],flight);
                        let datum=layout[*face].0;
                        observed=std::array::from_fn(|k|layout[index].0[k]+p[k]-datum[k]);
                        planned_normal=Some(layout[index].1);
                    } else {self.track.planned=None;}
                    for _ in 0..4 {
                        let point=self.track.predict(observed,center,flight);
                        let (yaw,pitch,ok,next)=super::weapon::timed_solution(r,point,speed);
                        if !ok {result=None;break;}
                        result=Some((yaw,pitch,point,next));
                        if (next-flight).abs()<0.001 {break;}
                        flight=next;
                    }
                    if let Some((yaw,pitch,point,dt))=result {
                        let window=planned_normal.is_none_or(|normal|{
                            let phase=self.track.phase(normal,center,[x,y],dt);
                            (-55.0..20.0).contains(&phase)
                                && engine.assist_path_clear(r["id"].as_str().unwrap(),id,point)
                        });
                        a["aim"]=json!(yaw);
                        a["pitch"]=json!(pitch);
                        if self.track.immediate {
                            a["assist_range"]=json!(d);
                        }
                        if !self.track.ready(d,n(&r["aim"]),yaw)||!window{a["fire"]=json!(false);}
                    }else{
                        self.track.last_yaw=None;
                        a["fire"]=json!(false);
                    }
                } else {
                    // A held packet cannot reacquire after the plate disappeared.
                    self.assist=None;
                    self.track=PlateTrack::default();
                    a["fire"]=json!(false);
                    if let Some((held,_))=&mut self.held {held["fire"]=json!(false);}
                }
            }else{self.track=PlateTrack::default();}
            if let Some(p) = a.as_object_mut().unwrap().remove("aim_point") {
                if let Ok(point) = serde_json::from_value::<[f64; 3]>(p) {
                    let (yaw, pitch, ok) = solve(r, point, speed);
                    if ok {
                        a["aim"] = json!(yaw);
                        a["pitch"] = json!(pitch);
                        if self.lob.is_none_or(|(y, p, _)| {
                            (yaw - y).abs() > 0.012 || (pitch - p).abs() > 0.012
                        }) {
                            let rate = design["turret_pitch_rate_rad_s"].as_f64().unwrap_or(2.5);
                            self.lob = Some((
                                yaw,
                                pitch,
                                Instant::now()
                                    + Duration::from_secs_f64(
                                        (pitch - n(&r["pitch"])).abs() / rate.max(0.2) + 0.12,
                                    ),
                            ))
                        }
                        if Instant::now() < self.lob.unwrap().2 {
                            a["fire"] = json!(false)
                        }
                    } else {
                        a["fire"] = json!(false);
                        // An unreachable lob cancels the shot, not the stand toggle.
                    }
                }
            }
        } else {
            self.track=PlateTrack::default();
            self.jump = None;
            self.fire = false;
        }
        if f["tick"].as_u64().unwrap_or(0) % 2 == 0 {
            if let Some((order, t)) = self.order.take() {
                if t.elapsed().as_secs_f64() < 2. {
                    a["buy_ammo"] = order
                }
            }
        }
        (a, active)
    }
}

#[test]
fn assist_rechecks_the_selected_face_and_releases_a_stale_packet() {
    let teams = ["red", "blue"].map(|team| (team.to_owned(), vec![rmuc_sim::Deployment { slot: 3, model: 2736 }]));
    let mut e = Engine::new_with_terrain(42, 420., "rmuc2027", Some(teams.into()), None, true).unwrap();
    let mut pilot = Pilot::default();
    let sample = |pilot:&mut Pilot, e:&Engine| {
        let f=e.dynamic_snapshot();
        let r=&f["robots"][0];
        pilot.sample(&f,r,e,&e.robot_models["2736"]).0
    };
    for (i,r) in e.robots.iter_mut().enumerate() {
        r.x=6.+i as f64*2.5;
        r.y=9.8;
        r.z=0.5;
        r.aim=0.;
        r.pitch=0.;
        r.heading=0.;
        r.quaternion=[0.,0.,0.,1.];
    }
    let q=json!({"assist":"blue-3","action":{"aim":1.,"pitch":0.,"assist_face":2}});
    pilot.send(&q,&json!(2736));
    let a=sample(&mut pilot,&e);
    assert!(n(&a["aim"]).abs()<0.01,"{a}");
    assert!(a.get("assist_face").is_none());
    assert!(e.assist_plate("red-3","blue-3",0).is_none());
    assert!(e.assist_plate("red-3","blue-3",4).is_none());
    e.robots[0].aim=0.7;
    assert_eq!(sample(&mut pilot,&e)["aim"],1.);
    e.robots[0].aim=0.;
    assert_eq!(sample(&mut pilot,&e)["aim"],1.);
    pilot.send(&q,&json!(2736));
    assert!(n(&sample(&mut pilot,&e)["aim"]).abs()<0.01);
    e.robots[0].fpv_blocked_until=1.;
    assert!(n(&sample(&mut pilot,&e)["aim"]).abs()<0.01);
    e.robots[0].overheated=true;
    assert!(n(&sample(&mut pilot,&e)["aim"]).abs()<0.01);
    e.robots[0].red_card=true;
    assert_eq!(sample(&mut pilot,&e)["aim"],1.);
    e.robots[0].red_card=false;
    e.robots[0].alive=false;
    assert!(e.assist_plate("red-3","blue-3",2).is_none());
}

#[test]
fn tdt_detector_edges_follow_the_rotated_head() {
    let teams = ["red", "blue"].map(|team| (team.to_owned(), vec![rmuc_sim::Deployment { slot: 7, model: 2774 }]));
    let mut e = Engine::new_with_terrain(42, 420., "rmuc2027", Some(teams.into()), None, true).unwrap();
    for r in &mut e.robots {
        r.heading=0.;
        r.aim=std::f64::consts::FRAC_PI_2;
        r.tdt_major_yaw=Some(r.aim);
        r.pitch=0.;
        r.quaternion=[0.,0.,0.,1.];
        r.transform_progress=0.;
    }
    e.robots[0].x=6.;
    e.robots[0].y=8.;
    e.robots[0].z=3.;
    // TDT.glb: large yaw -> roll -> trim -> GunPitch -> HIK glass.
    let eye_y=8.-0.040+0.176+0.155;
    let eye_z=3.+0.078+0.056+0.052+0.076+0.1-0.029;
    let [x,y,z]=e.robots[1].armor_hit_centers_m.unwrap()[3];
    for (h,v,inside) in [(17.24_f64,13.10_f64,false),(17.24,0.,true),(-17.26,0.,false),(0.,13.12,false),(0.,-13.12,false)] {
        e.robots[1].x=6.+2.*h.to_radians().tan()-x;
        e.robots[1].y=eye_y+2.-y;
        e.robots[1].z=eye_z+2.*v.to_radians().tan()-z;
        assert_eq!(e.assist_plate("red-7","blue-7",3).is_some(),inside,"{h}, {v}");
    }
}

#[test]
fn dual_trigger_never_deploys_and_heat_guard_respects_stand_toggle() {
    let mut pilot = Pilot::default();
    let teams = ["red", "blue"].map(|team| (team.to_owned(), vec![rmuc_sim::Deployment { slot: 1, model: 2712 }]));
    let engine = rmuc_sim::Engine::new_with_terrain(42, 420., "rmuc2027", Some(teams.into()), None, true).unwrap();
    let design = &engine.robot_models["2712"];
    let robot = json!({"role":"heavy","launcher":"installed","heat":260.,"max_heat":300.,
        "dual_launcher":{"rise":1.,"yaw":0.,"pitch":0.1,"ready":true,"trigger":true}});
    for (stand, held, heat, fired) in [
        (false, true, 0., false), (true, false, 0., false),
        (true, true, 0., true), (true, true, 260., false),
        (true, false, 260., false), (false, true, 0., false),
    ] {
        let mut state = robot.clone();
        state["heat"] = json!(heat);
        let mut action = json!({"fire":held,"aim":1.,"pitch":0.1});
        if stand { action["track_launcher"] = json!(true); }
        pilot.send(&json!({"action":action}), &design["slot"]);
        let (a, active) = pilot.sample(&json!({"tick":1}), &state, &engine, design);
        assert!(active);
        assert_eq!(a["fire"], fired);
        assert_eq!(a["track_launcher"] == true, stand);
    }
}

#[test]
fn plate_track_leads_and_requires_a_stable_trigger_window(){
    let mut t=PlateTrack::default();
    t.update("a",0.,[0.,2.,0.,0.]);
    let p=t.predict([4.8,0.,0.3],[5.,0.,0.],0.2);
    assert!((p[1]-0.5).abs()<1e-9);
    assert!(!t.ready(5.,0.,0.1));
    assert!(!t.ready(5.,0.,0.1));
    assert!(t.ready(5.,0.1,0.1));
    t.update("b",0.05,[0.;4]);
    assert!(!t.ready(5.,0.,0.));
    assert_eq!(t.predict(p,p,0.2),p);
}

#[test]
fn spin_forecast_hands_off_before_visibility_without_reversing_on_jitter(){
    for sign in [-1.,1.] {
        let mut track=PlateTrack::default();
        track.update("blue-3",0.,[0.,0.,0.,sign*6.]);
        let center=[5.,0.,0.];
        let layout=std::array::from_fn(|i|(center,(90.*i as f64-sign*10.).to_radians()));
        let next=if sign>0. {1}else{3};
        for (deg,expected) in [(18.,2),(21.,next),(18.,next),(22.,next),(76.,next)] {
            let flight=((deg+10.) as f64).to_radians()/6.-0.05;
            assert_eq!(track.incoming(&layout,center,[0.,0.],flight),expected);
        }
        track.update("blue-4",0.05,[0.;4]);
        assert_eq!(track.planned,None);
    }
}

#[test]
#[ignore = "full field, run with cargo test --release --bin rmuc-sim balance_head_drill -- --ignored --nocapture"]
fn balance_head_drill() {
    use rmuc_sim::Deployment;
    for detailed in [false,true] {
        for (model,slot,head) in [(305,3,"balance-three"),(2771,7,"dogleg-three")] {
            for three in [false,true] {
                for mode in ["static","forward","strafe","target"] {
                    let teams=[("red".into(),vec![Deployment{slot,model}]),
                               ("blue".into(),vec![Deployment{slot:3,model:2736}])];
                    let mut e=Engine::new_with_terrain(42,420.,"rmuc2027",Some(teams.into()),None,true).unwrap();
                    let key=model.to_string();
                    if three {
                        e.configure_gimbals(&json!({"red":{(key.clone()):{"id":head,"friction_wheels":3}}}));
                    }
                    let id=format!("red-{slot}");
                    e.apply_training_scenario(&json!({"robots":{
                        (id.clone()):{"x":3.,"y":2.,"heading":0.,"ammo":300},
                        "blue-3":{"x":8.,"y":2.,"heading":0.}
                    }})).unwrap();
                    e=e.with_player_mechanisms(detailed);
                    assert_eq!(e.robots[0].friction_wheels==Some(3),three);
                    let mut pilot=Pilot::default();
                    let (mut shots,mut hits)=(0,0);
                    // Half a second of settling and another half for rounds in flight.
                    for k in 0..105 {
                        let f=e.dynamic_snapshot();
                        let drive=|name:&str,v:f64| if mode!=name {0.}else if k%40<20 {v}else{-v};
                        pilot.send(&json!({"assist":"blue-3","action":{
                            "aim":0.,"pitch":0.,"assist_face":2,"fire":(10..95).contains(&k),
                            "move":[drive("forward",0.55),drive("strafe",0.45)],"brake":true
                        }}),&json!(model));
                        let a=pilot.sample(&f,&f["robots"][0],&e,&e.robot_models[&key]).0;
                        // Refill the training target only. Keep armour timing,
                        // heat, spread, movement and collision queries live.
                        e.robots[1].hp=e.robots[1].max_hp;
                        let old=e.robots[0].last_shot_time;
                        e.advance(&json!({"player_drive":true,"red":{(slot.to_string()):a},
                            "blue":{"3":{"move":[0.,drive("target",0.35)],"brake":true}}}));
                        if e.robots[0].last_shot_time!=old {shots+=1;}
                        if e.robots[1].hp<e.robots[1].max_hp {hits+=1;}
                    }
                    println!("{model} three={three} detailed={detailed} {mode} {hits}/{shots}");
                    assert!(shots>0&&hits>0);
                    if mode=="static" {assert_eq!(hits,shots);}
                    if detailed&&mode=="forward"&&model==305 {assert!(hits>=6);}
                    if detailed&&mode=="target"&&model==2771 {assert!(hits>=18);}
                }
            }
        }
    }
}
