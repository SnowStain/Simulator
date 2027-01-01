//! Player 2771, 2711 and 2712 support sequence. Distances in metres, Z up.
//! See scripts/cad_rm27/dogleg/README.md for the closed linkage branch.
//! The court has 200 mm risers. This is not a rated mechanical limit.
use super::*;

pub(super) const RISER: f64 = 0.2;
// The exported road is a fitted plane. At x=8.316 its 200 mm normal
// offset differs from the nominal height by 0.164 micrometres.
const PLANE_EPS_M: f64 = 1e-6;
pub(super) const FRONT: f64 = 0.155;
// Outer tangent at the top pulley: axle + 117.73 mm, pulley radius 21 mm,
// and the 4 mm belt. Both sides must reach the lip before lift.
const TRACK_END: f64 = FRONT + 0.11773 + 0.021 + 0.002;
pub(super) const REAR: f64 = 0.219143;
pub(super) const RADIUS: f64 = 0.0769871472225;
pub(super) const HALF_FRONT: f64 = 0.22505;
pub(super) const HALF_REAR: f64 = 0.23295;

#[derive(Clone,Copy)]
pub(super) struct Geometry {
    pub front:f64, pub rear:f64, pub radius:f64,
    pub half_front:f64, pub half_rear:f64,
    track_end:f64, half_belt:f64,
}

pub(super) fn geometry(slot:Option<u32>)->Option<Geometry> {
    match slot {
        Some(2771)=>Some(Geometry{front:FRONT,rear:REAR,radius:RADIUS,
            half_front:HALF_FRONT,half_rear:HALF_REAR,track_end:TRACK_END,half_belt:HALF_FRONT}),
        // 底盘2.3.SLDASM, origin midway between the two main axles.
        // The front belts are inboard of the Mecanum contact patches.
        Some(2711)=>Some(Geometry{front:0.180275,rear:0.180275,radius:0.076903,
            half_front:0.22395,half_rear:0.222925,track_end:0.341658,half_belt:0.18625}),
        // 2712: the front impact rail extends past the tyre tangent. Use
        // both steering centres and the leading face of the guard.
        Some(2712)=>Some(Geometry{front:0.18,rear:0.18,radius:0.085,
            half_front:0.22,half_rear:0.22,track_end:0.299,half_belt:0.22}),
        _=>None,
    }
}

#[derive(Clone,Copy)]
pub(super) struct Step {
    geometry:Geometry,
    dir: Vector<f64>,
    edge: f64,
    bottom: f64,
    pub rise: f64,
    pub extension: f64,
    retracting: bool,
}

// On descent the higher axle must support the chassis until it leaves
// the lip. The lower axle cannot take a spring load in mid-air.
pub(super) fn upper_axle(court:&Court,body:&RigidBody,g:Geometry)->Option<bool>{
    let p=*body.translation();
    let dir=body.rotation()*Vector::x();
    let front=p+dir*g.front;
    let rear=p-dir*g.rear;
    let a=height_at(court,front.x,front.y);
    let b=height_at(court,rear.x,rear.y);
    let drop=(a-b).abs();
    (drop>RISER*0.75 && drop<RISER*2.1 && (p.z-a.max(b)).abs()<g.radius).then_some(a>b)
}

pub(super) fn braced(court:&Court,body:&RigidBody,g:Geometry)->bool {
    let p=*body.translation();
    let dir=body.rotation()*Vector::x();
    let rear=p-dir*g.rear;
    let front=p+dir*g.front;
    let floor=height_at(court,p.x,p.y);
    (p.z-floor).abs()<g.radius && (height_at(court,front.x,front.y)-floor).abs()<g.radius
        && floor-height_at(court,rear.x,rear.y)>g.radius
}
// Positive transfer loads the front wheels. The rear linkage and front
// slides take opposite strokes, preserving total support on each side.
pub(super) fn pitch_transfer(body:&RigidBody, r:&Robot, stiffness:f64, travel:f64, drive:Vector<f64>)->f64 {
    let span=FRONT+REAR;
    let nose=(body.rotation()*Vector::x()).z;
    let rate=body.angvel().dot(&(body.rotation()*Vector::y()));
    let weight=r.mass_kg*9.81;
    let bias=weight*(REAR-FRONT)/(4.*span);
    // Remove chassis inclination from the axle readings to isolate terrain.
    let terrain=0.5*(r.suspension[2]+r.suspension[3]-r.suspension[0]-r.suspension[1])-span*nose;
    // Driving gains per kg, independent of the slower stair carrier.
    // Feed forward the current traction and rolling resistance moment at ground level.
    let thrust=drive.dot(&(body.rotation()*Vector::x()));
    let torque=r.mass_kg*(1.5*rate-40.*nose)-thrust*body.local_center_of_mass().z;
    let limit=stiffness*travel;
    (bias+0.5*stiffness*terrain+torque/(2.*span)).clamp(-limit,limit)
}

pub(super) fn level(body:&mut RigidBody,mass:f64){
    let up=body.rotation()*Vector::z();
    let spin=*body.angvel();
    let torque=up.cross(&Vector::z())*(mass*CLIMB_UPRIGHT_GAIN)
        -vector![spin.x,spin.y,0.]*(mass*CLIMB_UPRIGHT_DAMP);
    body.add_torque(torque,true);
}
// Fit the lip at both tracks, including drops and reverse travel. A third
// ray rejects corners and mixed treads. Distances are measured in the deck plane.
pub(super) fn alignment(court:&Court, body:&RigidBody, g:Geometry, sign:f64)->Option<f64>{
    let p=*body.translation();
    let f=body.rotation()*Vector::x();
    let dir=vector![f.x,f.y,0.].try_normalize(1e-6)?*sign;
    let side=vector![-dir.y,dir.x,0.];
    let slope=court.floor_slope_deg.to_radians().tan();
    let trace=|offset:f64|{
        let sample=|d:f64|{
            let q=p+dir*d+side*offset;
            height_at(court,q.x,q.y)-q.y.min(court.height-q.y).max(0.)*slope
        };
        let mut lo=0.;
        let h=sample(lo);
        for k in 1..=5 {
            let mut hi=k as f64*0.15;
            if (sample(hi)-h).abs()>0.04 {
                for _ in 0..12 {
                    let mid=(lo+hi)*0.5;
                    if (sample(mid)-h).abs()>0.04 {hi=mid;}else{lo=mid;}
                }
                let rise=sample(hi)-sample(lo);
                return ((rise.abs()-RISER).abs()<0.002).then_some((hi,rise));
            }
            lo=hi;
        }
        None
    };
    let (c,h)=trace(0.)?;
    let (a,l)=trace(-g.half_belt)?;
    let (b,r)=trace(g.half_belt)?;
    if l*h<=0. || r*h<=0. || (a+b-2.*c).abs()>0.004 {return None;}
    let correction=(a-b).atan2(2.*g.half_belt);
    (correction.abs()<std::f64::consts::FRAC_PI_4).then_some(f.y.atan2(f.x)+correction)
}
impl Step {
    pub fn heading(&self)->f64 {self.dir.y.atan2(self.dir.x)}

    // Both front tracks need the same hard lip. Probe in the actual body
    // direction, not the turret direction. A slope has no such discontinuity.
    pub fn probe(court: &Court, body: &RigidBody, g:Geometry, contact_gap:f64) -> Option<Self> {
        let forward=body.rotation()*Vector::x();
        let dir=vector![forward.x,forward.y,0.0].try_normalize(f64::EPSILON)?;
        let origin=*body.translation();
        let side=vector![-dir.y,dir.x,0.0];
        let trace=|offset:f64| {
            let sample=|s:f64| {
                let p=origin+dir*s+side*offset;
                let floor=p.y.min(court.height-p.y).max(0.0)*court.floor_slope_deg.to_radians().tan();
                height_at(court,p.x,p.y)-floor
            };
            // The hull can already be stopped by a predictive contact while
            // the belt is still just outside the edge. Use the solver's gap.
            let (mut lo,mut hi)=(0.,g.track_end+contact_gap);
            let low=sample(lo);
            if sample(hi)-low<=0.04 {return None;}
            for _ in 0..24 {
                let mid=(lo+hi)/2.;
                if sample(mid)-low>0.04 {hi=mid;}else{lo=mid;}
            }
            let rise=sample(hi)-sample(lo);
            // The terrain height excludes the rail standing on the RMUL lip.
            // A front support cannot land through that solid, even on auto-climb.
            if court.name == RMUL_MAP {
                let p = origin + side * offset;
                let landing = dir * (hi + g.radius);
                if court.obstacles.iter().any(|w| w.kind == "barrier"
                    && segment_box(p.x, p.y, landing.x, landing.y, w).is_some()
                    && w.bottom + w.height > low + RISER + PLANE_EPS_M) {
                    return None;
                }
            }
            // Player terrain planes are offset along the deck normal.
            // On the sloped field a 200 mm step has a slightly larger vertical rise.
            let normal_rise=rise*court.floor_slope_deg.to_radians().cos();
            if rise<=0.04 || normal_rise>RISER+PLANE_EPS_M || hi<g.front {return None;}
            Some((hi,rise))
        };
        let (a,rise)=trace(-g.half_belt)?;
        let (b,other)=trace(g.half_belt)?;
        let (c,center)=trace(0.)?;
        if (rise-other).abs()>PLANE_EPS_M || (rise-center).abs()>PLANE_EPS_M || (a-b).abs()>0.008 {return None;}
        Some(Self{geometry:g,dir,edge:origin.dot(&dir)+c,bottom:origin.z,rise,extension:0.,retracting:false})
    }
    // The carrier uses the same force-limited drive as the other stair
    // chassis. No teleport, no jump or timer-based success.
    pub fn advance(&mut self, body:&mut RigidBody, mass:f64)->bool {
        let com=body.center_of_mass().coords.dot(&self.dir)-self.edge;
        let p=body.translation();
        let front=p.dot(&self.dir)+self.geometry.front-self.edge;
        let height=p.z-self.bottom;
        let velocity=*body.linvel();
        let raised=height>=self.rise-0.01;
        self.retracting |= raised && front>=self.geometry.radius && com>=0.;
        if self.retracting {
            self.extension=approach(self.extension,0.,CLIMB_RISE_MPS*PHYSICS_DT);
        }else{
            self.extension=height.clamp(0.,self.rise);
        }
        let vz=((self.rise-height)*CLIMB_SERVO_GAIN/PHYSICS_DT).clamp(-CLIMB_RISE_MPS,CLIMB_RISE_MPS);
        let speed=if raised {
            ((self.geometry.rear+self.geometry.radius-com)/PHYSICS_DT).clamp(0.,CLIMB_FORWARD_MPS)
        }else{0.};
        let mut force=(self.dir*speed+Vector::z()*vz-velocity)*(mass*CLIMB_SERVO_GAIN/PHYSICS_DT);
        force.z+=mass*9.81;
        let limit=mass*9.81*CLIMB_SERVO_LIMIT;
        body.add_force(force.cap_magnitude(limit),true);
        level(body,mass);
        self.retracting && self.extension<=f64::EPSILON && raised
    }
}

#[test]
fn measured_lip_needs_both_tracks_within_contact_distance() {
    let mut m=Engine::new_with_terrain(42,420.,"rmuc2027",None,None,true).unwrap();
    let g=geometry(Some(2771)).unwrap();
    let gap=IntegrationParameters::default().prediction_distance();
    let reaches=|court:&Court, y:f64, yaw:f64| {
        let body=RigidBodyBuilder::dynamic()
            .translation(vector![8.316,y,height_at(court,8.316,y)])
            .rotation(vector![0.,0.,yaw]).build();
        Step::probe(court,&body,g,gap).is_some()
    };
    let yaw=std::f64::consts::FRAC_PI_2;
    // At this recorded position, the gap from belt to lip is 0.97 mm.
    assert!(reaches(&m.court,12.6133,yaw));
    assert!(!reaches(&m.court,12.6133-gap,yaw));
    assert!(!reaches(&m.court,12.6133,yaw+0.05));
    assert!(!reaches(&m.court,12.6133,-yaw));
    let road=m.court.terrain.iter_mut().find(|t|t.id=="red_road").unwrap();
    road.plane_m.as_mut().unwrap()[2]+=0.001;
    assert!(!reaches(&m.court,12.6133,yaw));
}
