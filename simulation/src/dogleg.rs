//! Player-only 2771 support sequence. Distances in metres, Z up.
//! See scripts/cad_rm27/dogleg/README.md for the closed linkage branch.
//! The arena has 200 mm risers. This is not a rated mechanical limit.
use super::*;

pub(super) const RISER: f64 = 0.2;
pub(super) const FRONT: f64 = 0.155;
// Outer tangent at the top pulley: axle + 117.73 mm, pulley radius 21 mm,
// and the 4 mm belt. Both sides must reach the lip before lift.
const TRACK_END: f64 = FRONT + 0.11773 + 0.021 + 0.002;
pub(super) const REAR: f64 = 0.219143;
pub(super) const RADIUS: f64 = 0.0769871472225;
pub(super) const HALF_FRONT: f64 = 0.22505;
pub(super) const HALF_REAR: f64 = 0.23295;

#[derive(Clone,Copy)]
pub(super) struct Step {
    dir: Vector<f64>,
    edge: f64,
    bottom: f64,
    pub rise: f64,
    pub extension: f64,
    retracting: bool,
}

pub(super) fn braced(arena:&Arena,body:&RigidBody)->bool {
    let p=*body.translation();
    let dir=body.rotation()*Vector::x();
    let rear=p-dir*REAR;
    let front=p+dir*FRONT;
    let floor=height_at(arena,p.x,p.y);
    (p.z-floor).abs()<RADIUS && (height_at(arena,front.x,front.y)-floor).abs()<RADIUS
        && floor-height_at(arena,rear.x,rear.y)>RADIUS
}
pub(super) fn level(body:&mut RigidBody,mass:f64){
    let up=body.rotation()*Vector::z();
    let spin=*body.angvel();
    let torque=up.cross(&Vector::z())*(mass*CLIMB_UPRIGHT_GAIN)
        -vector![spin.x,spin.y,0.]*(mass*CLIMB_UPRIGHT_DAMP);
    body.add_torque(torque,true);
}
impl Step {
    // Both front tracks need the same hard lip. Probe in the actual body
    // direction, not the turret direction. A slope has no such discontinuity.
    pub fn probe(arena: &Arena, body: &RigidBody) -> Option<Self> {
        let forward=body.rotation()*Vector::x();
        let dir=vector![forward.x,forward.y,0.0].try_normalize(f64::EPSILON)?;
        let origin=*body.translation();
        let side=vector![-dir.y,dir.x,0.0];
        let trace=|offset:f64| {
            let sample=|s:f64| {
                let p=origin+dir*s+side*offset;
                let floor=p.y.min(arena.height-p.y).max(0.0)*arena.floor_slope_deg.to_radians().tan();
                height_at(arena,p.x,p.y)-floor
            };
            let (mut lo,mut hi)=(0.,TRACK_END);
            let low=sample(lo);
            if sample(hi)-low<=0.04 {return None;}
            for _ in 0..24 {
                let mid=(lo+hi)/2.;
                if sample(mid)-low>0.04 {hi=mid;}else{lo=mid;}
            }
            let rise=sample(hi)-sample(lo);
            if rise<=0.04 || rise>RISER+1e-7 || hi<FRONT {return None;}
            Some((hi,rise))
        };
        let (a,rise)=trace(-HALF_FRONT)?;
        let (b,other)=trace(HALF_FRONT)?;
        let (c,center)=trace(0.)?;
        if (rise-other).abs()>1e-7 || (rise-center).abs()>1e-7 || (a-b).abs()>RADIUS {return None;}
        Some(Self{dir,edge:origin.dot(&dir)+c,bottom:origin.z,rise,extension:0.,retracting:false})
    }
    // The carrier uses the same force-limited drive as the other stair
    // chassis. No teleport, no jump or timer-based success.
    pub fn advance(&mut self, body:&mut RigidBody, mass:f64)->bool {
        let com=body.center_of_mass().coords.dot(&self.dir)-self.edge;
        let p=body.translation();
        let front=p.dot(&self.dir)+FRONT-self.edge;
        let height=p.z-self.bottom;
        let velocity=*body.linvel();
        let raised=height>=self.rise-0.01;
        self.retracting |= raised && front>=RADIUS && com>=0.;
        if self.retracting {
            self.extension=approach(self.extension,0.,CLIMB_RISE_MPS*PHYSICS_DT);
        }else{
            self.extension=height.clamp(0.,self.rise);
        }
        let vz=((self.rise-height)*CLIMB_SERVO_GAIN/PHYSICS_DT).clamp(-CLIMB_RISE_MPS,CLIMB_RISE_MPS);
        let speed=if raised {
            ((REAR+RADIUS-com)/PHYSICS_DT).clamp(0.,CLIMB_FORWARD_MPS)
        }else{0.};
        let mut force=(self.dir*speed+Vector::z()*vz-velocity)*(mass*CLIMB_SERVO_GAIN/PHYSICS_DT);
        force.z+=mass*9.81;
        let limit=mass*9.81*CLIMB_SERVO_LIMIT;
        body.add_force(force.cap_magnitude(limit),true);
        level(body,mass);
        self.retracting && self.extension<=f64::EPSILON && raised
    }
}
