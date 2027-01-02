// Mesh samples from scripts/build_infantry.mjs. Metres in the simulation
// frame. Top, deck y (Three), deck pitch, trunnion height, rear and front
// axle x, half track, then the four moving armour centres in face order.
use super::*;
const INFANTRY_SAMPLES: usize = 151;
static POSES: [[[f64;19];INFANTRY_SAMPLES];2] = include!("infantry_envelope.in");
// VT03 positions relative to GunPitch, sampled with the same fold tracks.
static NJUST_EYE: [f64;3] = include!("njust_eye.in");
fn infantry_sample(progress:f64)->(usize,f64) {
    let u=progress.clamp(0.,1.)*(INFANTRY_SAMPLES-1) as f64;
    let i=(u as usize).min(INFANTRY_SAMPLES-2);
    (i,u-i as f64)
}
// RM26 also samples the longitudinal position of the folding pitch axis.
include!("rm26_envelope.in");
pub(crate) fn sampled(slot:u32)->bool {
    matches!(slot,2734|2735) || index(slot).is_some()
}
pub(crate) fn pose(slot:u32,p:f64)->[f64;20] {
    if let Some(model)=index(slot) {
        let rows=&ROWS[model];
        let u=p.clamp(0.,1.)*60.;
        let i=(u as usize).min(59);
        return std::array::from_fn(|j|rows[i][j]+(rows[i+1][j]-rows[i][j])*(u-i as f64));
    }
    let rows=&POSES[match slot {2734=>0,2735=>1,_=>unreachable!()}];
    let (i,t)=infantry_sample(p);
    std::array::from_fn(|j|if j==19 {0.} else {rows[i][j]+(rows[i+1][j]-rows[i][j])*t})
}
pub(super) const PLATE_COUNT: usize = 4;
pub(crate) fn plates(slot:u32,p:f64)->[[f64;3];PLATE_COUNT] {
    let sample=pose(slot,p);
    std::array::from_fn(|i|std::array::from_fn(|j|sample[7+i*3+j]))
}
const ORIGIN_HULL: (f64,f64,f64,f64) = (0.202,0.106,0.052,0.061);
// The 3.0 drive tread is 25 mm wide. The Ø34 front rollers have
// 14 mm of tread (the wider axle caps are not rolling surfaces).
pub(super) const ORIGIN_HALF_TREAD: f64 = 0.0125;
pub(super) const ROLLER_HALF_TREAD: f64 = 0.007;

pub(super) fn hull(slot:u32,p:f64,legs:Option<[f64;2]>,hip:f64)->ColliderBuilder {
    chassis(slot,p,legs,hip,false)
}
pub(super) fn released_origin(p:f64)->ColliderBuilder {
    chassis(2735,p,None,0.,true)
}
fn chassis(slot:u32,p:f64,legs:Option<[f64;2]>,hip:f64,released:bool)->ColliderBuilder {
    let a=pose(slot,p);
    let origin=slot==2735;
    let (hx,hy,hz,rad)=if let Some(model)=index(slot) {
        let [x,y,z,r]=HULLS[model];
        (x,y,z,r)
    } else if origin {ORIGIN_HULL} else {(0.1565,0.1465,0.045,0.065)};
    let mut parts=vec![
        (Isometry::new(vector![0.,0.,a[1]],Vector::y()*-a[2]),SharedShape::cuboid(hx,hy,hz)),
        (Isometry::translation(0.,0.,a[0]-0.06),SharedShape::cuboid(0.09,0.10,0.06)),
    ];
    for (i,s) in [-1.,1.].into_iter().enumerate() {
        if released {
            // Both ends of the deck can land on their Ø34 casters. The large
            // wheels swing independently and must not become rigid stilts.
            for x in [-0.235, 0.235] {
                let centre=parts[0].0 * point![x, s*0.103, -0.063];
                parts.push((Isometry::from(Translation::from(centre.coords)), SharedShape::ball(0.017)));
            }
            continue;
        }
        let (x,z)=if origin && p==0. {
            let l=legs.map_or(0.178-rad,|v|v[i]);
            (a[4]-l*hip.sin(),0.178-l*hip.cos())
        } else {(a[4],rad)};
        if slot==2738 {
            // Wheel_0 and Wheel_2 are on +Z in the model. Each opposite
            // wheel is displaced by 1.05 mm along its axle in the assembly.
            for (axle,lateral) in [(a[4],if i==0 {-0.239695} else {0.238645}),
                                   (a[5],if i==0 {-0.238645} else {0.239695})] {
                parts.push((Isometry::translation(axle,lateral,rad),
                    SharedShape::ball(rad*0.6)));
            }
            continue;
        }
        let tyre = if origin {
            // Leave the last few millimetres for the spring. The sidewall
            // must still meet a vertical riser at close to the full radius.
            SharedShape::round_cylinder(ORIGIN_HALF_TREAD-0.003,rad-0.006,0.003)
        } else { SharedShape::ball(rad*0.6) };
        parts.push((Isometry::translation(x,s*a[6],z), tyre));
        if !origin {
            parts.push((Isometry::translation(a[5],s*a[6],rad), SharedShape::ball(rad*0.6)));
        } else {
            // The small tyre rolls via wheel_contact. The fixed side plates
            // are above it. A rigid tyre here would snag on the lip of the ramp.
            let z=a[1]+0.181*a[2].sin()-0.014*a[2].cos();
            parts.push((Isometry::translation(0.181,s*0.103,z),SharedShape::ball(0.017)));
        }
    }
    // Keep these last so recessed_contact can exclude just the driving
    // proxies when testing a projectile against the active detector.
    for [x,y,z] in plates(slot,p) {
        parts.push((Isometry::translation(x,y,z),SharedShape::ball(0.018)));
    }
    ColliderBuilder::compound(parts)
}
// The first portion of the animation aligns the head before the arm moves.
// LevelCarrier cancels ElevationLink so the local camera and bore share one orientation.
pub(super) fn alignment()->f64 { ALIGNMENT }
pub(super) fn contact_frame(r:&Robot)->(Vector<f64>,UnitQuaternion<f64>){
    if index(geometry_slot(r)).is_some(){head_frame(r)}
    else{let(p,rot,_,_)=infantry_frame(r);(p,rot)}
}
// The national infantry and Taurus7 have identical sampled poses (checked at bake time).
pub(crate) fn geometry_slot(r:&Robot)->u32 {
    if r.design_slot()==2736 && r.model_asset=="/assets/rm27/Taurus3National.glb" {2775} else {r.design_slot()}
}
fn head_frame(r:&Robot)->(Vector<f64>, UnitQuaternion<f64>) {
    let a=pose(geometry_slot(r),r.transform_progress);
    let yaw=r.aim-r.heading;
    let travel=(1.-r.transform_progress/ALIGNMENT).clamp(0.,1.);
    let total=yaw.sin().atan2(yaw.cos())*travel;
    let mount=q(r)*UnitQuaternion::from_axis_angle(&Vector::z_axis(),total);
    let model=index(geometry_slot(r)).unwrap();
    let (base,x)=(YAW_X[model],if r.design_slot()==2736 {0.} else {SMALL_YAW_X[model]});
    let mut pivot=vector![r.x,r.y,r.z]+q(r)*vector![base,0.,0.]+mount*vector![a[19]-base-x,0.,a[3]];
    if x!=0. {
        let coarse=total-r.taurus_trim_yaw.map_or(total.sin()*std::f64::consts::PI/18., |trim| trim*travel);
        pivot+=q(r)*UnitQuaternion::from_axis_angle(&Vector::z_axis(),coarse)*vector![x,0.,0.];
    }
    (pivot,mount*UnitQuaternion::from_axis_angle(&Vector::y_axis(),-r.pitch*travel))
}
// HIK lens centres in field axes (Three X,Z,Y), relative to the pitch axis.
pub(crate) fn assist_lens(r:&Robot)->(Vector<f64>,UnitQuaternion<f64>) {
    let slot=geometry_slot(r);
    if slot==2734 {
        let (pivot,head,_,_)=infantry_frame(r);
        return (pivot+head*vector![0.16872,0.080,0.],head);
    }
    if slot==2735 {
        let (pivot,head,_,_)=infantry_frame(r);
        return (pivot+head*vector![0.1454,-0.05365,0.03665],head);
    }
    let (pivot,head)=head_frame(r);
    let offset=match slot {
        2736=>vector![0.208,-0.0488,-0.001],
        2775=>vector![0.161,-0.075,0.001],
        2737|2738=>vector![0.190958,-0.077642,0.009],
        2776=>vector![0.159,-0.042,0.],
        _=>unreachable!(),
    };
    (pivot+head*offset,head)
}
pub(crate) fn eye(r:&Robot)->Option<[f64;3]> {
    if geometry_slot(r)==2735 {
        // ORIGIN VT03 glass, body centred 10.9 mm ahead of the roller axes.
        let (pivot,head,_,_)=infantry_frame(r);
        return Some((pivot+head*vector![0.1032495,0.,0.0344504]).into());
    }
    if geometry_slot(r)==2734 {
        let (pivot,head,_,_)=infantry_frame(r);
        let offset=Vector::from(NJUST_EYE);
        return Some((pivot+head*offset).into());
    }
    let [x,y,z,_]=OPTICS[index(geometry_slot(r))?];
    let (pivot,head)=head_frame(r);
    // Three world (x, y, z) maps to field (x, z, y), as in world.ts.
    Some((pivot+head*vector![x,z,y]).into())
}
pub(super) fn muzzle(r:&Robot)->([f64;3],[f64;3]){
    if let Some(i)=index(geometry_slot(r)) {
        let (pivot,head)=head_frame(r);
        return ((pivot+head*vector![r.muzzle_reach_m,0.,OPTICS[i][3]]).into(),(head*Vector::x()).into());
    }
    let (pivot,head,h,_)=infantry_frame(r);
    ((pivot+head*vector![r.muzzle_reach_m,0.,h]).into(),(head*Vector::x()).into())
}
fn infantry_frame(r:&Robot)->(Vector<f64>,UnitQuaternion<f64>,f64,UnitQuaternion<f64>) {
    let a=pose(geometry_slot(r),r.transform_progress);
    let (x,y,z,h)=if geometry_slot(r)==2735 {(0.00003,0.,0.1028,0.)} else {(0.00003,0.,0.12033,0.)};
    let yaw=r.aim-r.heading;
    let travel=1.-r.transform_progress;
    let mount=q(r)*UnitQuaternion::from_axis_angle(&Vector::y_axis(),-a[2])
        *UnitQuaternion::from_axis_angle(&Vector::z_axis(),yaw.sin().atan2(yaw.cos())*travel);
    let head=mount*UnitQuaternion::from_axis_angle(&Vector::y_axis(),-r.pitch*travel);
    let pivot=vector![r.x,r.y,r.z]+q(r)*vector![0.,0.,a[1]]+mount*vector![x,y,z];
    (pivot,head,h,mount)
}

#[test]
fn njust_side_cameras_follow_pitch_both_ways() {
    let teams=["red","blue"].map(|team|(team.to_owned(),vec![Deployment{slot:3,model:2734}]));
    let m=Engine::new_with_terrain(42,420.,"rmuc2027",Some(teams.into()),None,true).unwrap();
    let mut r=m.robots[0].clone();
    r.pitch=0.;
    r.aim=r.heading;
    let base=vector![r.x,r.y,r.z];
    for fold in [0.,0.5,1.,0.5,0.] {
        r.transform_progress=fold;
        for angle in [-9.5_f64,0.,35.] {
            r.pitch=angle.to_radians();
            let rotation=q(&r)*UnitQuaternion::from_axis_angle(&Vector::y_axis(),-r.pitch*(1.-fold));
            let axis=base+q(&r)*vector![0.00003,0.,0.27533-0.070*fold];
            let (camera,direction)=assist_lens(&r);
            assert!((camera-axis-rotation*vector![0.16872,0.080,0.]).norm()<1e-8);
            assert!(direction.angle_to(&rotation)<1e-8);
            assert!((Vector::from(Engine::eye(&r))-axis-rotation*vector![0.1744295,-0.056,-0.0008496]).norm()<1e-8);
            assert!((Vector::from(sight_direction(&r))-rotation*Vector::x()).norm()<1e-8);
        }
    }
}
