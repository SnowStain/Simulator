//! Camera apertures are public simulator parameters; range and occlusion remain separate.
use super::*;
use rapier3d::na::{Quaternion, UnitQuaternion, Vector3};

#[test]
fn exchange_wall_blocks_sentry_armor_lock() {
    // UC replay, 59.35 s. The upper assembly remains in view over the divider.
    let teams=[("red".into(),vec![Deployment{slot:1,model:2711}]),
               ("blue".into(),vec![Deployment{slot:7,model:2775}])];
    let mut e=Engine::new_with_terrain(42,420.,"rmuc2027",Some(teams.into()),None,true).unwrap();
    e.physics.as_mut().unwrap().enable_player_drive(&mut e.robots);
    e.physics.as_mut().unwrap().align_player_deck(&e.court);
    let [t,r]=e.robots.as_mut_slice() else {panic!()};
    (t.x,t.y,t.z,t.heading,t.aim,t.pitch)=(13.405312,6.914897,0.577901,-2.356194,-1.148298,0.039379);
    t.quaternion=[-0.006843,0.000109,0.923864,-0.382659];
    (r.x,r.y,r.z,r.heading,r.aim,r.pitch)=(21.398952,7.582362,0.328387,-0.999637,3.206173,0.082790);
    r.quaternion=[-0.000213,0.000327,-0.479266,0.877670];
    assert!(e.visible(&e.robots[1],&e.robots[0]));
    for face in 0..4 {
        assert_eq!(e.assist_plate("blue-7","red-1",face),None,"face {face}");
    }
    let r=&e.robots[1];
    assert!(e.bot_plates(r).get("red-1").is_none());
    let held=json!({"aim":-3.077013,"pitch":0.083538,"fire":true,
        "plate_lock":{"id":"red-1","face":2}});
    let lost=e.normalize(&held,1);
    assert!(!lost.fire && lost.aim.is_none());
    e.robots[0].z+=0.8;
    let mut cmd=e.normalize(&held,1);
    assert!(cmd.fire);
    e.robots[0].z-=0.8;
    let mut actions=vec![Action::default(),cmd.clone()];
    e.fire_2027(&actions);
    assert!(e.projectiles.is_empty());
    e.robots[0].z+=0.8;
    assert!(e.bot_plates(&e.robots[1])["red-1"].is_object());
    e.fire_2027(&actions);
    assert_eq!(e.projectiles.len(),1);
    e.robots[0].z-=0.8;
    e.robots[1].cooldown=0.;
    cmd.rpc.as_object_mut().unwrap().remove("plate_lock");
    actions[1]=cmd;
    e.fire_2027(&actions);
    assert_eq!(e.projectiles.len(),2,"manual trigger is independent");
}

#[test]
fn bot_armor_requires_own_camera_on_all_ground_models() {
    for (slot,models) in [(1,&[2711,2712][..]),(3,&[305,2733,2734,2735,2736,2737,2738][..]),
                          (7,&[2771,2773,2774,2775,2776][..])] {
        for &model in models {
            let teams=[("red".into(),vec![Deployment{slot,model}]),
                       ("blue".into(),vec![Deployment{slot:3,model:2736}])];
            let mut e=Engine::new_with_terrain(42,420.,"rmuc2027",Some(teams.into()),None,true).unwrap();
            e.physics.as_mut().unwrap().enable_player_drive(&mut e.robots);
            let [r,t]=e.robots.as_mut_slice() else {panic!()};
            (r.x,r.y,r.z,r.heading,r.aim,r.pitch)=(6.,8.,3.,0.,0.,0.);
            r.quaternion=[0.,0.,0.,1.];
            if slot==1 {r.launcher="installed".into();}
            if let Some(mount)=&mut r.dual_launcher {mount.rise=1.; mount.yaw=0.; mount.pitch=0.;}
            (t.x,t.y,t.z,t.heading)=(11.,8.,3.,0.);
            t.quaternion=[0.,0.,0.,1.];
            let clear=|e:&Engine|e.bot_plates(&e.robots[0])["blue-3"]["face"].as_u64();
            assert_eq!(clear(&e),Some(2),"in view {model}");
            e.robots[1].y+=3.;
            assert_eq!(clear(&e),None,"outside detector {model}");
            e.robots[1].y-=3.;
            e.robots[1].z=0.;
            assert_eq!(clear(&e),None,"below detector {model}");
            e.robots[1].z=3.;
            assert_eq!(clear(&e),Some(2),"reacquired {model}");
        }
    }
}

// IMX273 1440 x 1080, square 3.45 µm pixels. Pinhole model shared with hikOptics.ts.
fn pixel_slope(r:&Robot)->f64 {
    0.00345 / if r.role=="infantry" {6.} else {8.}
}
fn inside_detector(local:Vector3<f64>,slope:f64)->bool {
    let pitch=local.x*slope;
    local.x>0. && local.y.abs()<=720.*pitch+1e-9 && local.z.abs()<=540.*pitch+1e-9
}
fn sampled(local:Vector3<f64>,slope:f64)->Vector3<f64> {
    let pitch=local.x*slope;
    let pixel=|x:f64| (x/pitch).round()*pitch;
    Vector3::new(local.x,pixel(local.y),pixel(local.z))
}
pub(super) fn detector_error(r:&Robot,point:Vector3<f64>)->Vector3<f64>{
    let Some((eye,axis))=physics::assist_lens(r) else{return Vector3::zeros()};
    let d=axis.inverse()*(point-eye);
    if d.x<=0. {return Vector3::zeros();}
    axis*(sampled(d,pixel_slope(r))-d)
}

impl Engine {
    pub fn pilot_rune_visible(&self, observer:&str, arm:usize)->bool {
        if self.is_rmul() || arm>=5 {return false;}
        let Some(i)=self.robots.iter().position(|r|r.id==observer) else {return false;};
        let r=&self.robots[i];
        let rune=&self.runes[&r.team];
        if !r.alive || r.red_card || r.weak || rune.status!="activating"
            || rune.relight_at.is_some() || !rune.lit.contains(&arm) {return false;}
        let Some((eye,axis))=physics::assist_lens(r) else {return false;};
        let point=self.rune_target_points(&r.team)[arm];
        let delta=Vector3::from(point)-eye;
        let yaw=self.court.rune["axis_yaw"].as_f64().unwrap();
        let sign=if r.team=="red" {1.} else {-1.};
        sign*(delta.x*yaw.cos()+delta.y*yaw.sin())>0.
            && inside_detector(axis.inverse()*delta,pixel_slope(r))
            && self.physics.as_ref().is_some_and(|w|w.visible_point(i,eye.into(),point))
    }

    // Geometry for the rigid-body forecast. This alone never grants a lock.
    pub fn assist_layout(t:&Robot)->[([f64;3],f64);4] {
        let pose=Self::camera_rotation(t);
        std::array::from_fn(|face|{
            let (offset,normal,_,_)=physics::armor_axes(t,face);
            let axis=pose*normal;
            ((Vector3::new(t.x,t.y,t.z)+pose*offset).into(),axis.y.atan2(axis.x))
        })
    }

    pub fn assist_path_clear(&self,observer:&str,target:&str,point:[f64;3])->bool {
        let Some(i)=self.robots.iter().position(|r|r.id==observer) else{return false;};
        let Some(j)=self.robots.iter().position(|r|r.id==target) else{return false;};
        self.physics.as_ref().is_some_and(|w|w.visible(i,j,physics::muzzle(&self.robots[i]).0,point))
    }

    // Private per-seat measurements. A contact or a team order is never a
    // measurement. Rank faces only after testing the actual detector.
    pub fn bot_plates(&self,r:&Robot)->Value {
        let mut result=json!({});
        let Some((eye,_))=physics::assist_lens(r) else{return result};
        let mut consider=|id:&str,faces:Vec<(usize,[f64;3],[f64;3],bool)>| {
            let mut best=None;
            for (face,center,normal,weak) in faces {
                let incidence=(eye-Vector3::from(center)).normalize().dot(&Vector3::from(normal));
                let score=(weak,incidence);
                if incidence<=0. || best.is_some_and(|old|old>=score){continue;}
                if let Some(point)=self.assist_plate(&r.id,id,face) {
                    result[id]=json!({"id":id,"face":face,"point":point});
                    best=Some(score);
                }
            }
        };
        for t in &self.robots {
            if t.team==r.team || !t.alive || t.red_card || t.invulnerable || t.role=="aerial" {continue;}
            let pose=Self::camera_rotation(t);
            let base=Vector3::new(t.x,t.y,t.z);
            consider(&t.id,(0..4).map(|face|{
                let (center,normal,_,_)=physics::armor_axes(t,face);
                (face,(base+pose*center).into(),(pose*normal).into(),false)
            }).collect());
        }
        if !self.is_rmul() {
            for (kind,buildings) in [("base",&self.bases),("outpost",&self.outposts)] {
                for (team,b) in buildings {
                    if b.hp<=0. || b.owner.as_deref().unwrap_or(team)==r.team {continue;}
                    let post=kind=="outpost";
                    consider(&format!("{team}_{kind}"),self.field_plates_2027(b,post).into_iter()
                        .filter(|p|!p.heavy_only || r.role=="heavy")
                        .map(|p|(p.face,p.center,p.normal,!post && b.armor_open && p.weakspot)).collect());
                }
            }
        }
        result
    }

    // Called on built-in UC ground orders only, before rune or manual input.
    pub fn check_bot_trigger(action:&mut Value) {
        if action["fire"]==true && !action["plate_lock"].is_object() {
            action["fire"]=json!(false);
        }
    }

    pub(super) fn plate_lock_visible(&self,r:&Robot,lock:&Value)->bool {
        lock["id"].as_str().zip(lock["face"].as_u64())
            .is_some_and(|(id,face)|self.assist_plate(&r.id,id,face as usize).is_some())
    }

    /// Resolve the requested detector on the current tick, never a replacement
    /// chosen from the shooter's centre or a client-provided world position.
    pub fn assist_plate(&self, observer:&str, target:&str, face:usize)->Option<[f64;3]> {
        let world=self.physics.as_ref()?;
        let i=self.robots.iter().position(|r|r.id==observer)?;
        let r=&self.robots[i];
        if !r.alive || r.red_card {return None;}
        let (eye,axis)=physics::assist_lens(r)?;
        let other=self.robots.iter().position(|t|t.id==target);
        let mut upper_base=None;
        let (point,normal,right,up)=if let Some(j)=other {
            let t=&self.robots[j];
            if face>=4 || t.team==r.team || !t.alive || t.red_card || t.role=="aerial" {return None;}
            let (center,normal,right,up)=physics::armor_axes(t,face);
            let pose=Self::camera_rotation(t);
            (Vector3::new(t.x,t.y,t.z)+pose*center,pose*normal,pose*right*0.135,pose*up*0.125)
        } else {
            if self.is_rmul(){return None;}
            let (team,kind)=target.split_once('_')?;
            let post=kind=="outpost";
            let b=match kind {"outpost"=>self.outposts.get(team)?, "base"=>self.bases.get(team)?, _=>return None};
            if b.hp<=0. || b.owner.as_deref().unwrap_or(team)==r.team {return None;}
            let plate=self.field_plates_2027(b,post).into_iter().find(|p|p.face==face)?;
            if !post && self.step_base_armor && plate.face>=3 { upper_base=Some(b); }
            let normal=Vector3::from(plate.normal);
            let right=Vector3::z().cross(&normal).try_normalize(1e-8)?;
            (Vector3::from(plate.center),normal,right*plate.width,normal.cross(&right)*plate.height)
        };
        let d=point-eye;
        if d.dot(&normal)>=0. || !(0.05..=12.).contains(&d.x.hypot(d.y)) {return None;}
        let slope=pixel_slope(r);
        let local=axis.inverse()*d;
        if !inside_detector(local,slope) {return None;}
        // Visibility uses the true surface. Only the measured bearing is
        // handed to the solver, including the displacement on spinning targets.
        let measured=eye+axis*sampled(local,slope);
        let clear=|from,to|match other {
            Some(j)=>world.visible(i,j,from,to),
            None=>world.visible_surface(i,from,to,upper_base),
        };
        if !clear(eye.into(),point.into()) || !clear(physics::muzzle(r).0,point.into()){return None;}
        let inverse=axis.inverse();
        let exposed=|u:f64,v:f64|{
            let q=point+right*u+up*v;
            inside_detector(inverse*(q-eye),slope) && clear(eye.into(),q.into())
        };
        let mut seen=0;
        for k in 0..16 {
            if exposed(((k%4) as f64-1.5)*0.25,((k/4) as f64-1.5)*0.25){seen+=1;}
            if seen>10{return Some(measured.into());}
            if seen+15-k<6{return None;}
        }
        // Resolve partial cover using the same staggered grid as the lens.
        seen=0;
        for k in 0..100 {
            let (x,y)=(k/10,k%10);
            let u=((10*x+(3*x+y)%10) as f64+0.5)*0.01-0.5;
            let v=((10*y+(7*y+x)%10) as f64+0.5)*0.01-0.5;
            if exposed(u,v){seen+=1;}
            if seen>=50{return Some(measured.into());}
            if seen+99-k<50{return None;}
        }
        None
    }

    pub(super) fn camera_rotation(r: &Robot) -> UnitQuaternion<f64> {
        let q=r.quaternion;
        UnitQuaternion::new_normalize(Quaternion::new(q[3],q[0],q[1],q[2]))
    }
    fn aperture(&self,r:&Robot)->(f64,f64){
        if r.role=="aerial" {return (360.0,180.0);}
        let v=&self.sim["ground_camera_fov_deg"];
        (v["horizontal"].as_f64().unwrap_or(100.0).clamp(1.0,179.0),
         v["vertical"].as_f64().unwrap_or(70.0).clamp(1.0,179.0))
    }
    pub(super) fn camera_metadata(&self,r:&Robot)->Value{
        let (horizontal,vertical)=self.aperture(r);
        let direction=r.private_mounts.as_ref().and_then(|m|m.video(r))
            .map(|(_,axis)| (axis*Vector3::x()).into()).unwrap_or_else(||physics::sight_direction(r));
        json!({"origin":Self::eye(r),"direction":direction,
            "horizontal_fov_deg":horizontal,"vertical_fov_deg":vertical})
    }
    pub(super) fn point_in_camera(&self,r:&Robot,point:[f64;3])->bool{
        if r.role=="aerial" {return true;}
        let (eye,forward,body_up)=match r.private_mounts.as_ref().and_then(|m|m.video(r)){
            Some((eye,axis))=>(eye,axis*Vector3::x(),axis*Vector3::z()),
            None=>(Vector3::from(Self::eye(r)),Vector3::from(physics::sight_direction(r)).normalize(),Self::camera_rotation(r)*Vector3::z()),
        };
        let mut right=forward.cross(&body_up);
        if right.norm_squared()<1e-12 {
            let reference=if forward.z.abs()<0.9 {Vector3::z()}else{Vector3::y()};
            right=forward.cross(&reference);
        }
        let right=right.normalize();let up=right.cross(&forward);
        let offset=Vector3::from(point)-eye;
        let depth=offset.dot(&forward);
        if depth<=1e-9 {return false;}
        let (horizontal,vertical)=self.aperture(r);
        offset.dot(&right).abs()<=depth*(horizontal.to_radians()/2.0).tan()+1e-9
            && offset.dot(&up).abs()<=depth*(vertical.to_radians()/2.0).tan()+1e-9
    }
}
