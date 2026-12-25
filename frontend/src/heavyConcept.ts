import * as THREE from 'three';
import type {Frame,Robot,TeamId} from './types';
import {terrainHeight} from './terrain';
import {createTechCore} from './techCore';
import {coreGeometry} from './techCoreGeometry';

export const HEAVY_CONCEPT='/assets/robot-heavy-concept.glb';
// Model IDs in saved games stay unchanged. The server caches /assets for a year,
// so a new rig must not bind to the previous GLB's different jaw hierarchy.
export const robotAssetUrl=(url:string)=>url===HEAVY_CONCEPT?url+'?v=629c3b9e1f53':url;
const {PI,sin,cos,atan2,hypot}=Math;
const {clamp,lerp,degToRad}=THREE.MathUtils;
const X=new THREE.Vector3(1,0,0),Y=new THREE.Vector3(0,1,0),Z=new THREE.Vector3(0,0,1);
const turn=(angle:number)=>atan2(sin(angle),cos(angle));
const ease=(n:number,a=0,b=1)=>{
  const t=clamp((n-a)/(b-a),0,1);
  return t*t*t*(10+t*(-15+6*t));
};
// HTML joint frames in metres. The second link runs through the connector and input roll.
const BASE=.12,SHOULDER=.3473+.105,UPPER=.22,QC=.118,LOWER=QC+.09+.26;
export const MUZZLE=.304;
const FROM_BORE=.075,FLIP=new THREE.Quaternion().setFromAxisAngle(Y,PI);
// Fixed yoke, identical to the one baked by scripts/heavy_body.mjs.
const TOOL=new THREE.Quaternion().setFromEuler(new THREE.Euler(0,degToRad(50),degToRad(80),'YZX'));
const WRIST=new THREE.Vector3(-.16,-.16,-.13).applyQuaternion(TOOL.clone().invert());
// The six side rods and three cap keys share 120° rotational symmetry.
// Index the grasp while carrying to the core. Keep the opening frame unchanged.
const SEAT=new THREE.Quaternion().setFromAxisAngle(X,2*PI/3);
const AT_STATION=new THREE.Quaternion().setFromAxisAngle(X,PI);
const IN_HAND=new THREE.Quaternion().setFromAxisAngle(Y,-PI/2);
const REVERSE=new THREE.Quaternion().setFromAxisAngle(Z,PI);
const PARKED=new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().makeBasis(Y,Z.clone().negate(),X.clone().negate()));
const BAY=[new THREE.Vector3(-.17,.328,-.09),new THREE.Vector3(-.17,.328,.09)];
// In the GLB the jaw origins are ±14 mm at contact. The contoured shoes
// then touch the Ø60 waist and seat on its paired rails at ±30 degrees.
const CLOSED=(.014-.002)/.058,OPEN=.52;
let unitTemplate:THREE.Group|undefined;
// Same hollow Ø40 x 100 unit as the actual core. Local +X runs from the open
// end to the solid cap. The middle is gripped over two opposing Ø7 side rails.
export function heavyUnit(){
  if(!unitTemplate){
    const geometry=coreGeometry();
    unitTemplate=geometry.unit.clone(true);
    unitTemplate.name='HeavyEnergyUnit';
    unitTemplate.traverse(o=>{if(o instanceof THREE.Mesh){
      o.geometry=o.geometry.clone();o.material=o.material.clone();
    }});
    geometry.dispose();
  }
  return unitTemplate.clone(true);
}
const HOME=[0,75,-120,0,15,0].map(degToRad);
const mix=(a:number[],b:number[],t:number)=>Array.from({length:7},(_,i)=>{
  const v=a[i]??0,delta=(b[i]??0)-v;
  return v+(i===0||i===5?turn(delta):delta)*t;
});
const orientation=(yaw:number,pitch:number,roll=0)=>new THREE.Quaternion().setFromEuler(new THREE.Euler(roll,yaw,pitch,'YZX'));

// Retarget the simulated tool centre, not the linear lift and extension of the 2711 mast.
// First solve the elbow-up triangle to the wrist. Factor the remaining rotation as X-Z-X
// so that rolling the ore for a core never changes the position of the contact point.
export function solveHeavyArm(tip:THREE.Vector3,tool:THREE.Quaternion){
  const wrist=tip.clone().sub(WRIST.clone().applyQuaternion(tool));
  const dx=wrist.x-BASE,h=wrist.y-SHOULDER,r=hypot(dx,wrist.z);
  const distance=hypot(r,h);
  const shortestFold=UPPER*cos(PI/6)+Math.sqrt(Math.max(0,distance**2-(UPPER*.5)**2));
  const min=Math.max(.26,distance-UPPER);
  const nominal=clamp(LOWER,min,Math.max(min,shortestFold)),bearing=atan2(-wrist.z,dx);
  const direction=X.clone().applyQuaternion(tool);
  let yaw=bearing,shoulder=0,elbow=0,lower=nominal,best=Infinity;
  // The HTML arm permits both signs of elbow bend. A saturated wrist on
  // the elbow-up solution must not move the pads off the captured cylinder.
  function fit(length:number,sign:number,reverse=false){
    const y=reverse?turn(bearing+PI):bearing;
    const e=sign*Math.min(degToRad(150),Math.acos(clamp((distance**2-UPPER**2-length**2)/(2*UPPER*length),-1,1)));
    const angle=turn(atan2(h,reverse?-r:r)-atan2(length*sin(e),UPPER+length*cos(e)));
    const s=clamp(angle,degToRad(-80),PI);
    const dot=cos(s+e)*(direction.x*cos(y)-direction.z*sin(y))+direction.y*sin(s+e);
    const error=Math.abs(s-angle)+Math.max(0,cos(degToRad(100))-dot);
    if(error<best){
      best=error; yaw=y;shoulder=s;elbow=e;lower=length;
    }
    return error<1e-9;
  }
  if(!fit(nominal,-1)){
    // Prefer the same branch and the nearest length on the existing slide.
    for(const reverse of [false,true])for(const sign of [-1,1]){
      if(best<1e-9||fit(nominal,sign,reverse))continue;
      for(let i=1;i<=16;i++){
        if(fit(lerp(nominal,min,i/16),sign,reverse))break;
      }
    }
  }
  const relative=orientation(yaw,shoulder+elbow).invert().multiply(tool);
  const axis=X.clone().applyQuaternion(relative);
  let roll=atan2(axis.z,axis.y);
  if(roll>PI/2)roll-=PI;
  if(roll<-PI/2)roll+=PI;
  const pitch=clamp(atan2(axis.y*cos(roll)+axis.z*sin(roll),axis.x),-degToRad(100),degToRad(100));
  const last=new THREE.Quaternion().setFromAxisAngle(X,roll).multiply(new THREE.Quaternion().setFromAxisAngle(Z,pitch)).invert().multiply(relative);
  return [yaw,shoulder,elbow,roll,pitch,turn(2*atan2(last.x,last.w)),lower-LOWER];
}

// A side entry is a translation in the circular face plane. Only after
// closure does the whole gripped unit move axially to clear the magnetic seat.
export function sideGrip(bore:THREE.Vector3,axis:THREE.Quaternion,gap=0,reverse=false){
  const centre=new THREE.Vector3(FROM_BORE,0,gap).applyQuaternion(axis).add(bore);
  const grip=axis.clone();
  if(reverse)grip.multiply(REVERSE);
  return solveHeavyArm(centre,grip.multiply(TOOL));
}
const BAY_POSES=BAY.map(p=>sideGrip(p,PARKED));
const BAY_CLEAR=BAY.map(p=>sideGrip(p,PARKED,.085));
const BAY_UP=BAY.map(p=>sideGrip(p.clone().addScaledVector(Y,.14),PARKED));
const REVERSE_UP=BAY.map(p=>sideGrip(p.clone().addScaledVector(Y,.14),PARKED,0,true));
const REVERSE_CLEAR=BAY.map(p=>sideGrip(p,PARKED,.085,true));
const CARRY=sideGrip(new THREE.Vector3(.55,.77,0),FLIP);
const REVERSE_CARRY=sideGrip(new THREE.Vector3(.55,.77,0),FLIP,0,true);
function wristFrame(angles:number[]){
  const [yaw,shoulder,elbow,roll,bend,last,travel=0]=angles;
  const q=orientation(yaw,shoulder+elbow,roll);
  const point=new THREE.Vector3(BASE,SHOULDER,0)
    .addScaledVector(X.clone().applyQuaternion(orientation(yaw,shoulder)),UPPER)
    .addScaledVector(X.clone().applyQuaternion(q),LOWER+travel);
  q.multiply(new THREE.Quaternion().setFromAxisAngle(Z,bend)).multiply(new THREE.Quaternion().setFromAxisAngle(X,last));
  return {point:point.add(WRIST.clone().applyQuaternion(q)),q};
}
function transfer(from:number[],to:number[],t:number,via?:THREE.Quaternion){
  if(t<=0)return from;
  if(t>=1)return to;
  // The short arc is defined at the centre of the held cylinder. Interpolating
  // the six motors separately can swing the load a metre beyond the storage bay.
  const u=t*t*(3-2*t),a=wristFrame(from),b=wristFrame(to);
  const centre=a.point.lerp(b.point,u);
  centre.y+=.16*sin(PI*u);
  if(via){
    const mid=via.clone().multiply(TOOL);
    return solveHeavyArm(centre,t<.5?a.q.slerp(mid,ease(t,0,.5)):mid.slerp(b.q,ease(t,.5,1)));
  }
  // A half turn has two equally short arcs. Keep the same winding when
  // small chassis roll changes the sign of the quaternion dot product.
  const relative=a.q.clone().invert().multiply(b.q);
  if(Math.abs(relative.w)<.05){
    const major=[relative.x,relative.y,relative.z].reduce((x,y)=>Math.abs(x)>Math.abs(y)?x:y);
    const mid=a.q.clone().multiply(new THREE.Quaternion(relative.x,relative.y,relative.z,0).normalize());
    if(major<0)mid.set(-mid.x,-mid.y,-mid.z,-mid.w);
    const half=new THREE.Quaternion(a.q.x+mid.x,a.q.y+mid.y,a.q.z+mid.z,a.q.w+mid.w).normalize();
    return solveHeavyArm(centre,u<.5?a.q.slerp(half,2*u):half.slerp(b.q,2*u-1));
  }
  return solveHeavyArm(centre,a.q.slerp(b.q,u));
}

// HTML exchange sequence, resampled to launcher_progress (including pause, cancel and seek).
const steps=[2.4,2.6,1.6,1.1,.9,1.8,2.2,1.8,.8,1,1.7,2,2.5];
const ends=steps.map((_,i)=>steps.slice(0,i+1).reduce((a,b)=>a+b,0));
export function exchangePhase(progress:number){
  const t=clamp(progress,0,1)*ends[12];
  const step=(i:number)=>ease(t,i===0?0:ends[i-1],ends[i]);
  return {
    release:step(4),retreat:step(5),across:step(6),approach:step(7),secure:step(9),
    lift:step(10),back:step(11),ready:step(12),align:step(0),lower:ease(t,ends[0],ends[2]),
  };
}
type Dock={forearm:THREE.Vector3;launcher:THREE.Vector3;rotation:THREE.Quaternion};
type Bench={kind:string;team:string;point:number[];yaw:number;size_m:number[];top_m:number};
function localDock(frame:Frame,robot:Robot,root:THREE.Object3D):Dock|null{
  const arena=frame.arena as Frame['arena']&{field_geometry?:{fixtures?:Bench[]}};
  const bench=arena.field_geometry?.fixtures?.find(f=>f.kind==='workbench'&&f.team===robot.team);
  if(!bench)return null;
  const {point:[x,y],yaw,size_m:[length,width],top_m}=bench;
  // Two slots along the field-facing edge of the 2027 bench. The deposited module stays
  // here as the chassis drives away. Recompute from the fixture even for a mid-replay seek.
  const height=terrainHeight(arena,x,y)+top_m+.14;
  const front=new THREE.Vector3(x+cos(yaw)*length/2-arena.width/2,height,y+sin(yaw)*length/2-arena.height/2);
  const side=new THREE.Vector3(-sin(yaw),0,cos(yaw)).multiplyScalar(width/4);
  const rotation=root.getWorldQuaternion(new THREE.Quaternion()).invert().multiply(new THREE.Quaternion().setFromAxisAngle(Y,PI-yaw));
  return {forearm:root.worldToLocal(front.clone().add(side)),launcher:root.worldToLocal(front.sub(side)),rotation};
}

function gunPose(yaw:number,pitch:number,height:number,reach:number){
  // Move the bearing on the deck during quick-change. Solve the two pitches backwards
  // from physics::muzzle so the muzzle ring and first projectile agree even at high pitch.
  const radius=.038,back=reach-MUZZLE-QC;
  const root=Math.acos(clamp((back*cos(pitch)-radius)/UPPER,-1,1));
  return {angles:[yaw,root,pitch-root,0,0,0],
    offset:new THREE.Vector3(radius*cos(yaw)-BASE,height+back*sin(pitch)-UPPER*sin(root)-SHOULDER,-radius*sin(yaw))};
}

function dockPose(point:THREE.Vector3,lift=0){
  const yaw=atan2(-point.z,point.x-BASE);
  const root=Math.asin(clamp((point.y+lift-SHOULDER)/UPPER,-1,1));
  return [yaw,root,-root,0,0,0];
}

type Pose={
  angles:number[];opening:number;held:boolean;bays:number;dock:Dock|null;seat?:THREE.Quaternion;measured?:boolean;reverse?:boolean;
  install:number;aim:number;pitch:number;height:number;reach:number;loaded:boolean;age:number;time:number;alive:boolean;
};

export function bindHeavyConcept(asset:THREE.Object3D,unit:THREE.Object3D){
  const get=(name:string)=>{
    const node=asset.getObjectByName(name);
    if(!node)throw Error('HeavyConcept GLB missing '+name);
    return node;
  };
  const list=(prefix:string,n:number)=>Array.from({length:n},(_,i)=>get(prefix+i));
  const root=get('HeavyConcept'),mount=get('HCMount'),yaw=get('HCYaw'),shoulder=get('HCRootPitch'),elbow=get('HCEndPitch');
  const pinion=get('HCPinion'),qc=get('HCConnector'),forearm=get('HCForearm'),input=get('HCInputRoll');
  const wrist=get('HCWristPitch'),tool=get('HCWristRoll'),pulley=get('HCPulley'),jaws=list('HCJaw',2);
  const launcher=get('HCLauncher'),round=get('HCRound'),spinners=list('HCSpin',3),locks=list('HCLock',6);
  const wheels=list('HCWheel',4),axes=spinners.map(s=>s.quaternion.clone()),spin=new THREE.Quaternion();
  const status=(qc.children.find(n=>n instanceof THREE.Mesh&&n.material.name==='HCStatus') as THREE.Mesh<THREE.BufferGeometry,THREE.MeshStandardMaterial>).material;
  const cargo=BAY.map(p=>{const item=unit.clone(true);item.position.copy(p);item.quaternion.copy(PARKED);root.add(item);return item;});
  // Parent the bore to the same rigid carriage as the two contact pads.
  const held=unit.clone(true);
  get('HCSideGrip').add(held);
  const extension=new THREE.Mesh(new THREE.BoxGeometry(1,.042,.058),new THREE.MeshStandardMaterial({color:0x414752,metalness:.65}));
  input.add(extension);
  const connectorPosition=new THREE.Vector3(),connectorRotation=new THREE.Quaternion();
  const qcMatrix=new THREE.Matrix4(),scale=new THREE.Vector3();
  function pose(state:Pose){
    const {dock,install,aim,pitch,height,reach,alive}=state;
    const phase=exchangePhase(install);
    const live=install===1&&alive;
    const fired=live&&state.age>=0&&state.age<.2;
    let angles=state.angles;
    mount.position.set(0,0,0);
    if(install>0){
      const gun=gunPose(aim,pitch,height,reach);
      if(dock&&install<1){
        const left=dockPose(dock.forearm),right=dockPose(dock.launcher);
        const aboveLeft=dockPose(dock.forearm,.11),aboveRight=dockPose(dock.launcher,.11);
        angles=mix(angles,aboveLeft,phase.align);
        angles=mix(angles,left,phase.lower);
        angles=mix(angles,aboveLeft,phase.retreat);
        angles=mix(angles,aboveRight,phase.across);
        angles=mix(angles,right,phase.approach);
        angles=mix(angles,dockPose(dock.launcher,.018),phase.lift);
        angles=mix(angles,aboveRight,phase.back);
        angles=mix(angles,gun.angles,phase.ready);
      }else if(install>=1)angles=gun.angles;
      mount.position.copy(gun.offset).multiplyScalar(phase.ready);
      // Recoil moves the coupled assembly together, without unseating the quick connector.
      if(fired)mount.position.addScaledVector(X.clone().applyQuaternion(orientation(aim,pitch)),-.015*sin(PI*ease(state.age,0,.2)));
    }
    yaw.rotation.y=angles[0];shoulder.rotation.z=angles[1];elbow.rotation.z=angles[2];
    pinion.rotation.z=-angles[2]*30/17;
    input.rotation.x=angles[3];wrist.rotation.z=angles[4];tool.rotation.x=angles[5];pulley.rotation.x=-2*angles[5];
    const travel=angles[6]??0;
    wrist.position.x=.26+travel;
    extension.visible=travel>0;
    extension.position.x=.244+travel*.5;
    extension.scale.x=.048+travel;
    const open=lerp(state.opening,.4,phase.align);
    jaws.forEach((jaw,i)=>jaw.position.y=(i?1:-1)*(.002+.058*clamp(open,0,1)));
    const unlocked=phase.release-phase.secure;
    locks.forEach((lock,i)=>{
      const radius=.06+.008*unlocked;
      lock.position.set(-.009,sin(i*PI/3)*radius,cos(i*PI/3)*radius);
    });
    status.emissive.setHex(unlocked<.02?2087369:unlocked>.98?16734766:16754483);
    status.emissiveIntensity=alive?(unlocked<.02?2:2.6):0;
    qc.updateWorldMatrix(true,false);
    qcMatrix.copy(root.matrixWorld).invert().multiply(qc.matrixWorld).decompose(connectorPosition,connectorRotation,scale);
    forearm.visible=!!dock||phase.release<1;
    launcher.visible=!!dock||phase.approach===1;
    forearm.position.copy(connectorPosition);forearm.quaternion.copy(connectorRotation);
    launcher.position.copy(connectorPosition);launcher.quaternion.copy(connectorRotation);
    if(dock){
      // At an off-centre stop the cradle meets the coupler. Only the cradle translates, never the simulated chassis.
      forearm.position.lerp(dock.forearm,phase.retreat);forearm.quaternion.slerp(dock.rotation,phase.retreat);
      launcher.position.lerp(dock.launcher,1-phase.approach);launcher.quaternion.slerp(dock.rotation,1-phase.approach);
    }
    held.visible=state.held&&alive&&install===0;
    held.position.set(.13,0,state.reverse?FROM_BORE:-FROM_BORE);
    held.quaternion.copy(IN_HAND);
    if(state.reverse)held.quaternion.multiply(REVERSE);
    if(state.seat)held.quaternion.multiply(state.seat.clone().invert());
    else if(state.measured)held.quaternion.multiply(AT_STATION);
    cargo.forEach((item,i)=>{
      item.visible=alive&&i<state.bays;
      item.quaternion.copy(PARKED);
      if(state.measured)item.quaternion.multiply(AT_STATION);
    });
    round.visible=live&&state.loaded&&(!fired||state.age>.12);
    round.position.x=.092-(fired?.06*(1-ease(state.age,.12,.2)):0);
    spin.setFromAxisAngle(Z,live?state.time*482*PI/30:0);
    spinners.forEach((s,i)=>s.quaternion.copy(axes[i]).multiply(spin));
  }
  return {root,mount,yaw,shoulder,forearm,launcher,tool,held,cargo,wheels,jaws,pose};
}
export type HeavyRig=ReturnType<typeof bindHeavyConcept>;

function handTarget(r:Robot){
  if(!r.arm_tip||!r.arm_joints)return HOME;
  const [x,y,z]=r.arm_tip,q=r.arm_joints,b=r.quaternion;
  const inverse=b?new THREE.Quaternion(b[0],b[2],b[1],b[3]).normalize():new THREE.Quaternion().setFromAxisAngle(Y,r.heading);
  const tip=new THREE.Vector3(x-r.x,z-r.z,y-r.y).applyQuaternion(inverse);
  return solveHeavyArm(tip,orientation(-q[0]-q[3],-q[4],-q[5]));
}

function bayApproach(index:number,t:number,reverse=false){
  if(t<.72)return transfer(HOME,(reverse?REVERSE_CLEAR:BAY_CLEAR)[index],t/.72);
  return sideGrip(BAY[index],PARKED,.085*(1-ease(t,.72,1)),reverse);
}
function liftBay(index:number,t:number){
  if(t<.28)return sideGrip(BAY[index].clone().addScaledVector(Y,.14*ease(t,0,.28)),PARKED);
  return transfer(BAY_UP[index],CARRY,(t-.28)/.72);
}
function stow(from:number[],index:number,t:number,reverse=false){
  if(t<.76)return transfer(from,(reverse?REVERSE_UP:BAY_UP)[index],t/.76);
  return sideGrip(BAY[index].clone().addScaledVector(Y,.14*(1-ease(t,.76,1))),PARKED,0,reverse);
}
// New player frames carry the exact chosen STEP instance. Older match files
// only contain the magnetic cup in field_geometry and the original point.
type StationUnit={instance:string;bore:number[];axis:number[];feed:number[];available:boolean};
type Pickup=NonNullable<Robot['unit_pickup']>&{instance?:string;withdrawn?:boolean};
const xyz=([x,y,z]:number[])=>new THREE.Vector3(x,z,y);
function pickupLocation(r:Robot,frame:Frame,p:Pickup,root:THREE.Object3D,units?:StationUnit[]){
  // Read the authored hub's actual staging cup, rather than treating the referee
  // pickup point just outside its end cap as the middle of the cylinder.
  const inverse=root.getWorldQuaternion(new THREE.Quaternion()).invert();
  const {point,direction}=p;
  const unit=p.instance==null?undefined:units?.find(u=>u.instance===p.instance);
  if(unit){
    const axis=xyz(unit.axis).normalize(),side=xyz(unit.feed).normalize().negate();
    const closing=side.clone().cross(axis).normalize();
    const basis=new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().makeBasis(axis,closing,side));
    // The live hull follows a Hermite curve and may advance beyond the last
    // snapshot. Resolve the static socket in that same displayed hull frame.
    const bore=root.worldToLocal(xyz(unit.bore).sub(new THREE.Vector3(frame.arena.width/2,0,frame.arena.height/2)));
    return {bore,axis:inverse.clone().multiply(basis),unit,up:Y.clone().applyQuaternion(inverse)};
  }
  const arena=frame.arena as Frame['arena']&{field_geometry?:{fixtures?:Bench[]}};
  const hub=arena.field_geometry?.fixtures?.find(f=>f.kind==='resource'&&f.team===r.team);
  const vector=new THREE.Vector3(direction[0],direction[2],direction[1]).normalize();
  const bore=new THREE.Vector3(hub?.point[0]??point[0],point[2],hub?.point[1]??point[1])
    .sub(new THREE.Vector3(arena.width/2,0,arena.height/2)).addScaledVector(vector,hub ? .12 : .16);
  const axis=inverse.clone().multiply(orientation(atan2(vector.z,-vector.x),0));
  return {bore:root.worldToLocal(bore),axis,unit,up:Y.clone().applyQuaternion(inverse)};
}
function liftOre(bore:THREE.Vector3,axis:THREE.Quaternion,t:number,up=Y,reverse=false,rack=false){
  const after=bore.clone().addScaledVector(X.clone().applyQuaternion(axis),.12*ease(t,0,.42));
  // Clear the other five caps before rising past the hub. The largest
  // outside radius in energyUnit() is 47.55 mm including the rim.
  if(rack)after.addScaledVector(Z.clone().applyQuaternion(axis),2*.04755*ease(t,.42,.64));
  after.addScaledVector(up,.18*ease(t,rack?.64:.42,1));
  return sideGrip(after,axis,0,reverse);
}
// Rotate about the feed axis to swap the fingers, never the unit. Use the
// seated pose for the decision throughout withdrawal, lift and stow.
function reverseGrip(bore:THREE.Vector3,axis:THREE.Quaternion){
  const target=bore.clone().addScaledVector(X.clone().applyQuaternion(axis),FROM_BORE);
  const primary=sideGrip(bore,axis);
  const error=wristFrame(primary).point.distanceTo(target);
  if(error<1e-6&&Math.abs(primary[4])<degToRad(100)-1e-6)return false;
  const alternate=sideGrip(bore,axis,0,true);
  const residual=wristFrame(alternate).point.distanceTo(target);
  return residual<error-1e-6||residual<1e-6&&Math.abs(alternate[4])<Math.abs(primary[4]);
}
function extractionProgress(p:Pickup,r:Robot,unit?:StationUnit){
  if(!r.arm_tip)return 0;
  if(!unit)return clamp((r.arm_tip[2]-p.point[2])/.18,0,1);
  const axis=xyz(unit.axis).normalize(),delta=xyz(r.arm_tip).sub(xyz(p.point));
  // pickup.rs switches to the vertical stroke within 45 mm of the exit.
  if(!p.withdrawn)return .42*clamp(delta.dot(axis)/(.12-.045),0,1);
  // Downward sockets change phase just short of the exit. Measure the
  // upward stroke from that switch, or the first lift sample jumps.
  const start=.12*axis.y-.045*Math.min(0,axis.y);
  const rise=clamp((delta.y-start)/(.18+.12*axis.y-start),0,1);
  const settle=rise>.5?clamp((p.progress-.5)*4,0,1):0;
  return .42+.58*(rise+settle)/2;
}

type CoreSeats=Partial<Record<TeamId,THREE.Object3D>>;
// Offline poses without a mounted arena use the same mechanism as the scene.
const coreSamplers:Partial<Record<TeamId,ReturnType<typeof createTechCore>>>={};
const indexes=[SEAT,new THREE.Quaternion(),SEAT.clone().invert()];
function readSeat(root:THREE.Object3D,team:TeamId,frame:Frame,previous:Frame|null,t:number,seats?:CoreSeats){
  let unit=seats?.[team];
  if(!unit){
    const rig=coreSamplers[team]??(coreSamplers[team]=createTechCore(team));
    rig.update(frame,previous,t);
    unit=rig.unit;
  }
  const axis=root.getWorldQuaternion(new THREE.Quaternion()).invert().multiply(unit.getWorldQuaternion(new THREE.Quaternion()));
  const point=root.worldToLocal(unit.getWorldPosition(new THREE.Vector3()));
  const centre=point.clone().addScaledVector(X.clone().applyQuaternion(axis),FROM_BORE);
  // Check the forward pose after joint limits. The three keyed orientations
  // let the fingers reach the same waist without changing the pin or chassis.
  let best=Infinity,index=SEAT;
  for(const rotation of indexes){
    const grip=axis.clone().multiply(rotation);
    const solved=wristFrame(sideGrip(point,grip));
    const error=solved.point.distanceToSquared(centre);
    if(error<best){best=error;index=rotation;}
    if(best<1e-12)break;
  }
  return {point,q:axis.multiply(index),index};
}
function betweenSeats(start:ReturnType<typeof readSeat>,end:ReturnType<typeof readSeat>,u:number,collect:boolean,bays:number){
  const before=sideGrip(start.point,start.q,.085*ease(u,.05,.22));
  if(collect){
    // The first unit stays on its pin. Pick the next occupied bay, including
    // the two-bay case when the first unit arrived in the gripper.
    const i=clamp(bays-1,0,1);
    const target=sideGrip(end.point.clone().addScaledVector(X.clone().applyQuaternion(end.q),.06*(1-ease(u,.88,1))),end.q);
    const angles=u<.4?transfer(before,BAY_CLEAR[i],(u-.14)/.26):
      u<.5?sideGrip(BAY[i],PARKED,.085*(1-ease(u,.4,.5))):
      u<.65?sideGrip(BAY[i].clone().addScaledVector(Y,.14*ease(u,.56,.65)),PARKED):
      transfer(BAY_UP[i],target,(u-.65)/.25);
    return {seat:u>=.65?end.index:undefined,angles,opening:lerp(CLOSED,OPEN,ease(u,0,.08)*(1-ease(u,.5,.56))),
      held:u>=.56,bays:u>=.56?bays-1:bays};
  }
  const after=sideGrip(end.point,end.q,.085*(1-ease(u,.78,.95)));
  return {seat:end.index,angles:transfer(before,after,(u-.18)/.64),opening:lerp(CLOSED,OPEN,ease(u,0,.08)*(1-ease(u,.92,1)))};
}

// Use the errors at both pins, in a fixed order even when the selected pin
// changes. A small tracking error during a lift or flip is still contact.
function pinFraction(core:Frame['assemblies'][TeamId]){
  const a=core?.cores?.[0]?.alignment?.position_error_m,b=core?.cores?.[1]?.alignment?.position_error_m;
  if(a==null||b==null||a+b===0)return;
  const tolerance=core.requirements?.tip_tolerance_m??0;
  if(a<=tolerance)return 0;
  if(b<=tolerance)return 1;
  return a/(a+b);
}
function coreContact(root:THREE.Object3D,frame:Frame,previous:Frame|null,r:Robot,t:number,seats?:CoreSeats){
  const core=frame.assemblies?.[r.team];
  if(!core||!frame.arena.assembly_frames||!r.alive||!(r.last_raw_zones??[]).includes(r.team+'_assembly'))return;
  const returning=['complete','failed'].includes(core.stage);
  if(!returning&&(!['moving','inserting','buffered'].includes(core.stage)||r.arm_mode!=='assembly'))return;
  const pair=core.difficulty===4&&core.second;
  const fraction=pair?pinFraction(core):undefined;
  const second=!!pair&&(core.assembly_core!=null?core.assembly_core===1:(fraction??0)>.5);
  const c=second?core.second:core;
  const old=previous?.assemblies?.[r.team];
  const time=lerp(previous?.time??frame.time,frame.time,t);
  const elapsed=core.stage==='complete'?5-lerp(old?.stage==='complete'?old.repeat_cooldown_s:5,core.repeat_cooldown_s,old?t:1):
    core.stage==='failed'?3-(core.recover_in_s??0):c.confirmed?time-(c.step_times?.[4]??time):0;
  if(returning&&elapsed>=.85)return;
  const opposite=r.team==='red'?'blue':'red';
  const seat=(other:boolean)=>readSeat(root,other?opposite:r.team,frame,previous,t,seats);
  const end=seat(second);
  // A successful operation moves the pin before the next physical arm
  // sample catches up. Never treat that residual as the start of a switch.
  const before=second?old?.second:old;
  const advancing=before&&old?.attempt===core.attempt&&(
    before.inserted!==c.inserted||before.lifted!==c.lifted||before.flipped!==c.flipped||before.rotation!==c.rotation);
  if(pair&&!advancing&&core.stage==='inserting'&&fraction!=null&&core.core_units>0){
    const prior=old?.stage==='inserting'&&old.attempt===core.attempt?pinFraction(old):undefined;
    const u=lerp(prior??fraction,fraction,t);
    const firstOnRight=core.second.inserted>0;
    if(core.core_units===1&&r.carried_units>0&&!r.unit_pickup?.held){
      // Older recordings have no assembly_core. Their first occupied pin
      // fixes the direction even before the tool crosses the midpoint.
      const travel=firstOnRight?1-u:u;
      if(travel>0||second!==firstOnRight){
        const other=seat(!second);
        return betweenSeats(firstOnRight===second?end:other,firstOnRight===second?other:end,travel,true,r.carried_units);
      }
    }else if(core.core_units===2&&u>0&&u<1){
      const other=seat(!second);
      return betweenSeats(second?other:end,second?end:other,u,false,r.carried_units);
    }
  }
  const {point,q,index}=end;
  const moving=core.stage==='moving';
  const progress=moving?lerp(old?.stage==='moving'?old.operation_progress:0,core.operation_progress,old?t:1):1;
  if(moving)point.addScaledVector(X.clone().applyQuaternion(q),.06*(1-ease(progress,.7,1)));
  const release=returning||c.confirmed;
  const angles=sideGrip(point,q,release ? .085*ease(elapsed,.16,.45) : 0);
  return {seat:index,angles:release?transfer(angles,HOME,(elapsed-.45)/.4):moving?transfer(CARRY,angles,(progress-.03)/.65):angles,
    opening:release?lerp(CLOSED,OPEN,ease(elapsed,0,.16)):CLOSED};
}
function workPose(r:Robot,frame:Frame,root:THREE.Object3D){
  const core=frame.assemblies?.[r.team],p=r.unit_pickup,q=r.arm_joints,arm=frame.robot_models?.[String(r.model_slot??r.slot)]?.arm;
  const units=(frame.teams?.[r.team] as {resource_units?:StationUnit[]}|undefined)?.resource_units;
  let angles=HOME,opening=OPEN,held=!!p?.held,bays=r.carried_units-(p?.from_bay&&held?1:0),reverse=false;
  if(core?.stage==='unloading'&&r.arm_mode==='assembly'){
    const t=core.operation_progress*3,index=clamp(r.carried_units-1,0,1);
    angles=t<1?bayApproach(index,t):t<=1.8?BAY_POSES[index]:liftBay(index,(t-1.8)/1.2);
    opening=lerp(OPEN,CLOSED,ease(t,1,1.65));
  }else if(p&&p.stage!=='carrying'){
    const {bore,axis,up,unit}=pickupLocation(r,frame,p,root,units);
    reverse=!!unit&&reverseGrip(bore,axis);
    if(p.stage==='approaching'){
      const gap=.085*(1-ease(p.progress,0,.235));
      angles=transfer(HOME,sideGrip(bore,axis,gap,reverse),clamp(p.elapsed,0,1));
    }else if(p.stage==='gripping'){
      angles=sideGrip(bore,axis,0,reverse);
      opening=lerp(CLOSED,OPEN,q?.[6]??0);
    }else if(p.stage==='lifting'){
      angles=liftOre(bore,axis,extractionProgress(p,r,unit),up,reverse,!!unit);
      opening=CLOSED;
    }else if(p.stage==='stowing'&&arm&&q){
      const index=clamp(bays,0,1);
      const travel=bore.y+.18*up.y+(unit?(FROM_BORE+.12)*X.clone().applyQuaternion(axis).y:0)-arm.shoulder_rest_z_m-arm.stowed[1];
      const t=clamp(1-(q[1]-arm.stowed[1])/Math.max(.01,travel),0,1);
      angles=stow(liftOre(bore,axis,1,up,reverse,!!unit),index,t,reverse);
      opening=lerp(CLOSED,OPEN,ease(p.progress,.75,.82));
      if(p.progress>=.82){
        held=false;bays++;
        angles=bayApproach(index,(1-p.progress)/.18,reverse);
      }
    }
  }else if(held){
    angles=CARRY;opening=CLOSED;
  }else if(r.arm_mode==='assembly'||r.arm_mode==='manual'||r.arm_mode==='rescue'){
    angles=handTarget(r);opening=lerp(0,OPEN,q?.[6]??0);
  }
  return {angles,opening,held,bays,measured:!!units,reverse};
}

export function heavyWorking(r:Robot,frame:Frame){
  const core=frame.assemblies?.[r.team];
  return !!r.unit_pickup&&r.unit_pickup.stage!=='carrying'
    ||(r.last_raw_zones??[]).includes(r.team+'_assembly')&&['unloading','moving','inserting','buffered'].includes(core?.stage);
}

const fitted=(r:Robot)=>r.launcher==='fitted'||r.launcher==='installed';
const fitting=(r:Robot)=>fitted(r)?1:r.launcher==='installing'?r.launcher_progress??0:0;
// Only the transition from a gripped station unit back to that exact
// available socket counts as a cancellation. A bay deposit never qualifies.
export function returnedSocket(frame:Frame,old:Robot,r:Robot){
  const p=old.unit_pickup;
  if(!p?.held||!p.instance||p.from_bay||r.unit_pickup||!r.alive||r.carried_units!==old.carried_units)return;
  return frame.teams[r.team].resource_units?.find(u=>u.instance===p.instance&&u.available);
}
type Handoff={start:number;from:number[];reverse:boolean;instance:string;returning:boolean};
const handoffs=new WeakMap<HeavyRig,Handoff>();
export function poseHeavyFrame(rig:HeavyRig,frame:Frame,previous:Frame|null,r:Robot,old:Robot,alpha:number,aim:number,pitch:number,hidden:boolean,seats?:CoreSeats){
  const model=frame.robot_models?.[String(r.model_slot??r.slot)];
  const t=clamp(alpha,0,1),work=heavyWorking(r,frame);
  const state=workPose(r,frame,rig.root);
  const gripAngles=state.angles;
  const time=lerp(previous?.time??frame.time,frame.time,t);
  const pickup=r.unit_pickup,priorPickup=old.unit_pickup;
  const returned=previous&&returnedSocket(frame,old,r);
  const carrying=pickup?.stage==='carrying'&&!pickup.from_bay&&pickup.instance;
  const entering=carrying&&priorPickup?.stage==='lifting'&&priorPickup.instance===carrying;
  if(previous&&old!==r&&priorPickup?.instance&&(returned||entering)){
    const prior=workPose(old,previous,rig.root);
    let from=prior.angles;
    if(returned){
      const {bore,axis}=pickupLocation(old,previous,priorPickup,rig.root,[returned]);
      from=sideGrip(bore,axis,0,prior.reverse);
      const a=wristFrame(prior.angles),b=wristFrame(from);
      state.angles=solveHeavyArm(a.point.lerp(b.point,t),a.q.slerp(b.q,t));
      state.held=t<1;state.opening=CLOSED;state.reverse=prior.reverse;
    }
    handoffs.set(rig,{start:returned?frame.time:previous.time,from,reverse:prior.reverse,instance:priorPickup.instance,returning:!!returned});
  }else if(t<1&&previous&&old!==r){
    const prior=workPose(old,previous,rig.root);
    if(r.unit_pickup||old.unit_pickup||frame.assemblies?.[r.team]?.stage==='unloading'){
      // Equivalent X-Z-X wrist angles can differ by half a turn. Interpolate
      // the physical grip frame so the carried cylinder cannot swing free.
      const a=wristFrame(prior.angles),b=wristFrame(state.angles);
      state.angles=solveHeavyArm(a.point.lerp(b.point,t),a.q.slerp(b.q,t));
    }else state.angles=mix(prior.angles,state.angles,t);
    state.opening=lerp(prior.opening,state.opening,t);
  }
  const handoff=handoffs.get(rig);
  if(handoff&&!returned){
    const elapsed=time-handoff.start;
    if(elapsed<0||!r.alive||!previous||
       (handoff.returning?elapsed>=1||!!pickup||!['stow','pick'].includes(r.arm_mode??''):handoff.instance!==carrying)){
      handoffs.delete(rig);
    }else if(handoff.returning){
      // Open before backing away, then use the existing home trajectory.
      state.opening=lerp(CLOSED,OPEN,ease(elapsed,0,.16));
      const at=wristFrame(handoff.from);
      const side=Z.clone().applyQuaternion(at.q.clone().multiply(TOOL.clone().invert()));
      const clear=solveHeavyArm(at.point.addScaledVector(side,.085*ease(elapsed,.16,.45)),at.q);
      state.angles=transfer(clear,HOME,(elapsed-.45)/.55);
    }else{
      // Roll through the upright bay attitude to stay clear of wrist lock.
      state.reverse=handoff.reverse;
      const via=handoff.reverse?PARKED.clone().multiply(REVERSE):PARKED;
      state.angles=transfer(handoff.from,handoff.reverse?REVERSE_CARRY:CARRY,elapsed/.6,via);
    }
  }
  // Hold both reference frames through closure. The interpolated chassis
  // has already moved, even on the first frame of a new grip.
  if(r.unit_pickup?.stage==='gripping'&&old.unit_pickup?.stage==='approaching'){
    state.angles=gripAngles;
  }
  const core=frame.assemblies?.[r.team];
  if(core?.stage==='unloading'&&core.unload_step===1&&r.arm_mode==='assembly'){
    state.angles=BAY_POSES[clamp(r.carried_units-1,0,1)];
  }
  const contact=coreContact(rig.root,frame,previous,r,t,seats);
  if(contact)Object.assign(state,contact,{reverse:false});
  // The hardware still allows a later arm order after fitting. Give that operation the
  // tool, then restore the launcher. A cancelled installation returns immediately to idle.
  const install=(work||state.held||contact)&&fitted(r)?0:fitting(r)>0?lerp(fitting(old),fitting(r),t):0;
  rig.pose({...state,dock:localDock(frame,r,rig.root),install,aim,pitch,
    height:r.muzzle_height_m??model?.muzzle_z_m??.64,reach:r.muzzle_reach_m??.3,
    loaded:r.ammo>0,age:time-(r.last_shot_time??-Infinity),time,alive:r.alive});
  const inside=hidden&&!work&&!returned&&!handoffs.get(rig)?.returning&&r.launcher!=='installing';
  rig.mount.visible=!inside;
  if(inside)(install===1?rig.launcher:rig.forearm).visible=false;
  const elapsed=clamp(time-(rig.root.userData.wheelTime??time),0,.2);
  rig.root.userData.wheelTime=time;
  rig.wheels.forEach((wheel,i)=>{
    const speed=r.wheel_angular_velocity?.[i]??0;
    wheel.rotation.z-=lerp(old.wheel_angular_velocity?.[i]??speed,speed,t)*elapsed*(model?.wheel_radius_m??.085)/.076;
    if(r.suspension&&model)wheel.position.y=.07689+model.suspension_rest_m-lerp(old.suspension?.[i]??r.suspension[i],r.suspension[i],t);
  });
}

// The workshop has no match feed. Reuse the same contact poses, connector and firing rig
// on a small demonstration bench. The projectile is shown in slow motion in this view only.
export const DEMO_STAGES=[{at:0,label:'取矿'},{at:7,label:'兑矿'},{at:14,label:'快换'},{at:20,label:'发射'}];
const demoBench={forearm:new THREE.Vector3(.42,.54,-.1125),launcher:new THREE.Vector3(.42,.54,.1125),rotation:new THREE.Quaternion()};
// Show the top station seat (STEP instance 4056221) on the demonstration
// pedestal, in a 2711 facing the red station. Match selection stays server-side.
const demoAxle=new THREE.Vector3(0,.999657325,-.0261769483).normalize();
const demoSide=X.clone().negate();
export const demoSeat={
  bore:new THREE.Vector3(.62,.635,0),
  axis:new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().makeBasis(demoAxle,demoSide.clone().cross(demoAxle),demoSide)),
};
export function demoCore(){
  const g=coreGeometry();
  g.head.position.set(.74,.878,0);g.head.quaternion.copy(FLIP);
  g.foot.visible=g.lower.visible=g.upper.visible=false;
  return g;
}
let previewSampler:ReturnType<typeof demoCore>|undefined;
export function previewHeavy(rig:HeavyRig,seconds:number,active:boolean,mechanism?:ReturnType<typeof demoCore>){
  const t=active?seconds%24:0,core=mechanism??(previewSampler??=demoCore());
  const {bore,axis:pickupAxis}=demoSeat;
  let angles=HOME,opening=OPEN;
  core.head.visible=t>=7&&t<14;
  core.unit.visible=t>=10.45&&t<13.7;
  if(t<9.65){core.slide.position.y=-.208;core.p.rotation.z=0;core.q.rotation.x=0;}
  if(t<1.9){
    const gap=.085*(1-ease(t,1,1.9));
    angles=transfer(HOME,sideGrip(bore,pickupAxis,gap),clamp(t,0,1));
  }else if(t<2.5){angles=sideGrip(bore,pickupAxis);opening=lerp(OPEN,CLOSED,ease(t,1.9,2.45));}
  else if(t<3.8){angles=liftOre(bore,pickupAxis,(t-2.5)/1.3);opening=CLOSED;}
  else if(t<5.7){angles=stow(liftOre(bore,pickupAxis,1),0,(t-3.8)/1.7);opening=lerp(CLOSED,OPEN,ease(t,5.5,5.7));}
  else if(t<7){angles=bayApproach(0,(7-t)/1.3);}
  else if(t<8.45){angles=bayApproach(0,(t-7)/.98);opening=lerp(OPEN,CLOSED,ease(t,8,8.45));}
  else if(t<9.65){angles=liftBay(0,(t-8.45)/1.2);opening=CLOSED;}
  else if(t<14){
    // Demonstrate the level-three motion only. Each hinge carries the next,
    // so the claw follows the same arcs as the unit around the actual P and Q.
    core.unit.position.x=.169+.06*(1-ease(t,10.12,10.45))-.1*ease(t,10.45,11.14);
    core.slide.position.y=-.208+.1*ease(t,11.14,11.7);
    core.p.rotation.z=PI/2*ease(t,11.7,12.45);
    core.q.rotation.x=degToRad(-70)*ease(t,12.45,13.15);
    core.head.updateMatrix();core.q.updateMatrix();core.p.updateMatrix();core.slide.updateMatrix();core.unit.updateMatrix();
    const m=core.head.matrix.clone().multiply(core.q.matrix).multiply(core.p.matrix).multiply(core.slide.matrix).multiply(core.unit.matrix);
    const point=new THREE.Vector3().setFromMatrixPosition(m),axis=new THREE.Quaternion().setFromRotationMatrix(m);
    const grip=sideGrip(point,axis.multiply(SEAT),.09*ease(t,13.52,13.78));
    angles=transfer(transfer(CARRY,grip,(t-9.65)/.47),HOME,(t-13.78)/.22);
    opening=lerp(CLOSED,OPEN,ease(t,13.35,13.53));
  }
  const age=t<20.5?Infinity:(t-20.5)%1.3,pitch=t<20?.1:.1+.13*Math.floor(Math.max(0,t-20.5)/1.3);
  rig.pose({angles,opening,seat:t>=9.65&&t<14?SEAT:undefined,held:(t>=2.5&&t<5.7)||(t>=8.45&&t<10.45),bays:t>=5.7&&t<8.45?1:0,
    dock:t>=14&&t<20?demoBench:null,install:clamp((t-14)/6,0,1),aim:0,pitch,height:.64,reach:.3,loaded:true,age,time:t,alive:true});
  return {t,age,pitch,stage:t>=20?3:t>=14?2:t>=7?1:0};
}
