//! Camera apertures are public simulator parameters; range and occlusion remain separate.
use super::*;
use rapier3d::na::{Quaternion, UnitQuaternion, Vector3};

fn inside_detector(local:Vector3<f64>)->bool {
    let edge=local.x*30_f64.to_radians().tan()+1e-9;
    local.x>0. && local.y.abs()<=edge && local.z.abs()<=edge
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
            && inside_detector(axis.inverse()*delta)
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

    /// Resolve the requested detector on the current tick, never a replacement
    /// chosen from the shooter's centre or a client-provided world position.
    pub fn assist_plate(&self, observer:&str, target:&str, face:usize)->Option<[f64;3]> {
        let world=self.physics.as_ref()?;
        let i=self.robots.iter().position(|r|r.id==observer)?;
        let r=&self.robots[i];
        if !r.alive || r.red_card {return None;}
        let (eye,axis)=physics::assist_lens(r)?;
        let other=self.robots.iter().position(|t|t.id==target);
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
            let normal=Vector3::from(plate.normal);
            let right=Vector3::z().cross(&normal).try_normalize(1e-8)?;
            (Vector3::from(plate.center),normal,right*plate.width,normal.cross(&right)*plate.height)
        };
        let d=point-eye;
        if d.dot(&normal)>=0. || !(0.05..=12.).contains(&d.x.hypot(d.y)) {return None;}
        if !inside_detector(axis.inverse()*d) {return None;}
        let clear=|from,to|match other {
            Some(j)=>world.visible(i,j,from,to),
            None=>world.visible_point(i,from,to),
        };
        if !clear(physics::muzzle(r).0,point.into()){return None;}
        let inverse=axis.inverse();
        let exposed=|u:f64,v:f64|{
            let q=point+right*u+up*v;
            inside_detector(inverse*(q-eye)) && clear(eye.into(),q.into())
        };
        let mut seen=0;
        for k in 0..16 {
            if exposed(((k%4) as f64-1.5)*0.25,((k/4) as f64-1.5)*0.25){seen+=1;}
            if seen>10{return Some(point.into());}
            if seen+15-k<6{return None;}
        }
        // Resolve partial cover using the same staggered grid as the lens.
        seen=0;
        for k in 0..100 {
            let (x,y)=(k/10,k%10);
            let u=((10*x+(3*x+y)%10) as f64+0.5)*0.01-0.5;
            let v=((10*y+(7*y+x)%10) as f64+0.5)*0.01-0.5;
            if exposed(u,v){seen+=1;}
            if seen>=50{return Some(point.into());}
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
