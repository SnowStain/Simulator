import {detectorLevel} from './teamMaterials';
import {heavyCamera,fitPitchYoke} from './heavyCamera';
import {bindCameraRoll} from './lobSight';
import {h01FiringShoulder,feedLengths,feedPoint,H01_BASE as BASE,H01_SHOULDER as SHOULDER,H01_UPPER as UPPER,H01_YAW,H01_BAY,heavyRound,hopperRounds} from './heavyFeed';
import * as THREE from 'three';
import taurusNational from './taurusNational.json';
import rm26Assets from './rm26Assets.json';
import type {Frame,Robot,TeamId} from './types';
import {terrainHeight} from './terrain';
import {createTechCore} from './techCore';
import {coreGeometry} from './techCoreGeometry';

export const HEAVY_CONCEPT='/assets/robot-heavy-concept.glb';
export const HEAVY_DUAL='/assets/robot-heavy-dual.glb';
// Keep saved model IDs stable and invalidate the year-long asset cache on rebuild.
const assetRevisions=new Map([
  ...Object.entries(rm26Assets),
  ...Object.entries(taurusNational),
  ['/assets/rm27/NJUST.glb','1366cb08fc65'],
  ['/assets/rm27/NJUSTProvincial.glb','b7d471c5122e'],
  ['/assets/rm27/NJUSTRegional.glb','67302f87602b'],
  ['/assets/rm27/ORIGIN.glb','9f5b68e83a4e'],
  ['/assets/map-rmuc2027-terrain.glb','48a74f04fb21'],
  ['/assets/drone-2761-spec2027.glb','570feb3fa36e'],
  ['/assets/drone-2764-spec2027.glb','570feb3fa36e'],
  [HEAVY_DUAL,'7b84ea5a94ef'],
  ['/assets/rm27/A234.glb','bf9835066911'],
  ['/assets/rm27/TDT.glb','d8ec99cf2f19'],
  [HEAVY_CONCEPT,'5689cc121d45'],
  ['/assets/rm27/balance.glb','c46bbb9b52c1'],
  ['/assets/rm27/balance-three.glb','e97ede369210'],
  ['/assets/robot-2711-spec2027.glb','589ab854e8fb'],
  ['/assets/robot-2712-spec2027.glb','ca4163ee8925'],
  ['/assets/robot-2733-spec2027.glb','924c8e233c45'],
  ['/assets/robot-2771-spec2027.glb','02fd94dc4c0c'],
  ['/assets/rm27/robot-2771-spec2027.glb','8ad540fc486c'],
  ['/assets/rm27/robot-2771-three.glb','62dca594dd55'],
]);
export function robotAssetUrl(url:string){
  const revision=assetRevisions.get(url);
  return revision?url+'?v='+revision:url;
}
const {PI,sin,cos,atan2,hypot}=Math;
const {clamp,lerp,degToRad}=THREE.MathUtils;
const X=new THREE.Vector3(1,0,0),Y=new THREE.Vector3(0,1,0),Z=new THREE.Vector3(0,0,1);
const turn=(angle:number)=>atan2(sin(angle),cos(angle));

// Peak speed and acceleration of a quarter turn over the rig's 320 ms
// handoff curve. Work in simulation seconds, independent of render FPS.
export function armServo(dual=false){
  const duration=.32,speed=.75*PI/duration,accel=3*PI/(duration*duration);
  let time=-Infinity,position:number[]=[],velocity:number[]=[];
  return (desired:number[],now:number,continuous:boolean,constrained=false,homeWrist=false,rack=false)=>{
    const dt=now-time;
    time=now;
    if(!continuous||dt<0||dt>.15||position.length!==desired.length){
      velocity=desired.map(()=>0);
      return position=desired.slice();
    }
    if(!dt)return position;
    const target=desired.slice();
    // The same YZX shoulder or XZX wrist can be written two ways.
    // Follow the nearer branch before applying joint acceleration limits.
    for(const j of dual?[0,4]:homeWrist?[]:[3]){
      const triple=target.slice(j,j+3);
      const alt=[triple[0]+PI,(j===0?PI:0)-triple[1],triple[2]+PI];
      const cost=(q:number[])=>q.reduce((n,x,k)=>n+turn(x-position[j+k])**2,0);
      if(cost(alt)<cost(triple))target.splice(j,3,...alt);
    }
    // Share the angular speed budget across the shoulder axes so a
    // diagonal reach cannot run three motors at full speed at once.
    const group=dual?3:2;
    const span=Math.hypot(...target.slice(0,group).map((x,i)=>turn(x-position[i])));
    const brakingSpeed=(distance:number)=>Math.sqrt(2*accel*distance+(accel*dt/2)**2)-accel*dt/2;
    position=target.map((x,i)=>{
      const error=turn(x-position[i]);
      // Dispenser extraction is already planned along the physical bore.
      if(rack&&dual&&constrained){
        velocity[i]=clamp(error/dt,-speed,speed);
        return position[i]+error;
      }
      const braking=brakingSpeed(Math.abs(error));
      const travel=homeWrist?speed*.55:speed;
      const cap=i<group&&span>0?travel*Math.abs(error)/span:travel;
      const wanted=Math.sign(error)*Math.min(cap,Math.abs(error)/dt,constrained&&Math.abs(error)<=speed*dt?speed:braking);
      velocity[i]+=clamp(wanted-velocity[i],-accel*dt,accel*dt);
      // Start braking before the elbow reserve, including a moving target.
      if(!dual&&i===2&&x<=-degToRad(4)&&position[i]<=-degToRad(4))
        velocity[i]=Math.min(velocity[i],(-degToRad(4)-position[i])/dt,brakingSpeed(-degToRad(4)-position[i]));
      return position[i]+velocity[i]*dt;
    });
    return position;
  };
}
const ease=(n:number,a=0,b=1)=>{
  const t=clamp((n-a)/(b-a),0,1);
  return t*t*t*(10+t*(-15+6*t));
};
// HTML joint frames in metres. The second link runs through the connector and input roll.
const QC=.118,LOWER=QC+.09+.26;
export const MUZZLE=.304;
export const HEAVY_BREECH=.092;
export const heavyFeedTravel=(age:number)=>age>=0&&age<.2?ease(age,.04,.2):1;
const FROM_BORE=.075,FLIP=new THREE.Quaternion().setFromAxisAngle(Y,PI);
// Clear a neighbouring cap and the open finger linkage before crossing a row.
export const RACK_CLEARANCE=2*.04755+.065;
// HTML An(): wrist pitch to roll is 35 mm, then 100 mm to the jaw centre.
const TCP=.100,WRIST=new THREE.Vector3(.035+TCP,0,0);
const TOOL=new THREE.Quaternion().setFromAxisAngle(Y,PI/2);
// The six side rods and three cap keys share 120° rotational symmetry.
// Index the grasp while carrying to the core. Keep the opening frame unchanged.
const SEAT=new THREE.Quaternion().setFromAxisAngle(X,2*PI/3);
const AT_STATION=new THREE.Quaternion().setFromAxisAngle(X,PI);
const IN_HAND=new THREE.Quaternion().setFromAxisAngle(Y,-PI/2);
const REVERSE=new THREE.Quaternion().setFromAxisAngle(Z,PI);
const PARKED=new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().makeBasis(Y,Z.clone().negate(),X.clone().negate()));
const BAY=[-1,1].map(s=>new THREE.Vector3(H01_BAY.x,H01_BAY.y,s*H01_BAY.z));
// In the GLB the jaw origins are ±14 mm at contact. The contoured shoes
// then touch the Ø60 waist and seat on its paired rails at ±30 degrees.
const CLOSED=(.014-.002)/.058,OPEN=.52;
// Project the feed onto the transverse plane on the sloping floor.
export function stationOrientation(axis:THREE.Vector3,feed:THREE.Vector3){
  const up=feed.clone().cross(axis).normalize();
  return new THREE.Quaternion().setFromRotationMatrix(
    new THREE.Matrix4().makeBasis(axis,up,axis.clone().cross(up)));
}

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
// Rotate beside the dispenser with the elbow folded. HOME and CARRY both
// sweep the fingers through the next row when turning back from a bay.
const COMPACT=[0,138,-147,0,12,0].map(degToRad);
const mix=(a:number[],b:number[],t:number)=>Array.from({length:6},(_,i)=>{
  const v=a[i]??0,delta=(b[i]??0)-v;
  return v+(i===0||i===5?turn(delta):delta)*t;
});
const orientation=(yaw:number,pitch:number,roll=0)=>new THREE.Quaternion().setFromEuler(new THREE.Euler(roll,yaw,pitch,'YZX'));

// Six revolute joints from the source HTML. The nearest pose at a hard stop
// stays there even if the requested point lies beyond the fixed links.
export function solveHeavyArm(tip:THREE.Vector3,tool:THREE.Quaternion){
  const wrist=tip.clone().sub(WRIST.clone().applyQuaternion(tool));
  const dx=wrist.x-BASE,h=wrist.y-SHOULDER,r=hypot(dx,wrist.z);
  const bearing=atan2(-wrist.z,dx);
  const bend=Math.min(degToRad(150),Math.acos(clamp((r*r+h*h-UPPER*UPPER-LOWER*LOWER)/(2*UPPER*LOWER),-1,1)));
  const limit=degToRad(100);
  let best=Infinity,result=HOME;
  // Keep the raised elbow throughout a transfer, including when the wrist
  // passes behind the shoulder. Reject solutions below the ore deck.
  const elbow=-bend;
  for(const reverse of [false,true]){
    const yaw=reverse?turn(bearing+PI):bearing;
    const shoulder=clamp(turn(atan2(h,reverse?-r:r)-atan2(LOWER*sin(elbow),UPPER+LOWER*cos(elbow))),degToRad(-80),PI);
    if(SHOULDER+UPPER*sin(shoulder)<BAY[0].y+.05)continue;
    const relative=orientation(yaw,shoulder+elbow).invert().multiply(tool);
    const axis=X.clone().applyQuaternion(relative);
    let roll=atan2(axis.z,axis.y);
    if(roll>PI/2)roll-=PI;
    if(roll<-PI/2)roll+=PI;
    const pitch=clamp(atan2(axis.y*cos(roll)+axis.z*sin(roll),axis.x),-limit,limit);
    const last=new THREE.Quaternion().setFromAxisAngle(X,roll).multiply(new THREE.Quaternion().setFromAxisAngle(Z,pitch)).invert().multiply(relative);
    const angles=[yaw,shoulder,elbow,roll,pitch,turn(2*atan2(last.x,last.w))];
    const solved=wristFrame(angles);
    const miss=solved.point.distanceToSquared(tip)+.01*(1-Math.abs(solved.q.dot(tool)));
    if(miss<best-1e-12){best=miss;result=angles;}
    if(best<1e-12)return result;
  }
  return result;
}

// A side entry is a translation in the circular face plane. Only after
// closure does the whole gripped unit move axially to clear the magnetic seat.
export function sideGrip(bore:THREE.Vector3,axis:THREE.Quaternion,gap=0,reverse=false){
  const centre=new THREE.Vector3(FROM_BORE,0,gap).applyQuaternion(axis).add(bore);
  const grip=axis.clone();
  if(reverse)grip.multiply(REVERSE);
  return solveHeavyArm(centre,grip.multiply(TOOL));
}
// Approach each socket from its outside edge. This keeps the elbow up and
// the fingers clear of the neighbouring unit, with a fixed 468 mm forearm.
const BAY_AXES=BAY.map(p=>PARKED.clone().multiply(new THREE.Quaternion().setFromAxisAngle(X,Math.sign(p.z)*degToRad(14))));
function bayGrip(index:number,lift=0,gap=0,reverse=false){
  const q=sideGrip(BAY[index].clone().addScaledVector(Y,lift),BAY_AXES[index],gap,reverse);
  // The two X-Z-X decompositions are equivalent. Keep the same branch
  // across the entire vertical motion, including the wrist singularity.
  if(q[4]<0){
    q[3]=turn(q[3]+PI);q[4]*=-1;q[5]=turn(q[5]+PI);
  }
  return q;
}
const BAY_POSES=BAY.map((_,i)=>bayGrip(i));
const BAY_CLEAR=BAY.map((_,i)=>bayGrip(i,0,.085));
const BAY_UP=BAY.map((_,i)=>bayGrip(i,.14));
const REVERSE_UP=BAY.map((_,i)=>bayGrip(i,.14,0,true));
const REVERSE_CLEAR=BAY.map((_,i)=>bayGrip(i,0,.085,true));
const CARRY=[28,95,-85,0,45,0].map(degToRad);
const REVERSE_CARRY=[...CARRY.slice(0,5),PI];
// Free moves interpolate joint angles so the elbow never changes branches
// while the wrist passes near the mast. Rest-to-rest quintic from the HTML.
const jointMove=(from:number[],to:number[],t:number)=>from.map((v,i)=>lerp(v,to[i],ease(t)));
export function wristFrame(angles:number[]){
  const [yaw,shoulder,elbow,roll,bend,last]=angles;
  const q=orientation(yaw,shoulder+elbow,roll);
  const point=new THREE.Vector3(BASE,SHOULDER,0)
    .addScaledVector(X.clone().applyQuaternion(orientation(yaw,shoulder)),UPPER)
    .addScaledVector(X.clone().applyQuaternion(q),LOWER);
  q.multiply(new THREE.Quaternion().setFromAxisAngle(Z,bend)).multiply(new THREE.Quaternion().setFromAxisAngle(X,last));
  return {point:point.add(WRIST.clone().applyQuaternion(q)),q};
}
export const HEAVY_INSTALL_SECONDS=9;
export function bindHeavyPower(asset:THREE.Object3D){
  const display=detectorLevel(asset);
  const wheels=[0,1,2].map(i=>asset.getObjectByName('HCSpin'+i)!);
  const axes=wheels.map(w=>w.quaternion.clone());
  const spin=new THREE.Quaternion(),omega=482*PI/30;
  let last=-Infinity,angle=0,speed=0;
  return (progress:number,time:number,powered:boolean,preview=false)=>{
    // Sweep the detector once after seating, then return the LEDs to heat.
    if(display&&(!powered||progress<1||preview))
      display.value=powered?ease(progress,.77,.82)-ease(progress,.845,.89):0;
    const next=powered?ease(progress,.83,.99):0;
    const dt=time-last;
    if(!powered||progress<=.83)angle=0;
    else if(preview&&progress<1){
      // Integral of the speed curve for reversible workshop playback.
      const u=clamp((progress-.83)/.16,0,1);
      angle=omega*HEAVY_INSTALL_SECONDS*(.16*u**4*(2.5-3*u+u*u)+Math.max(0,progress-.99));
    }else if(preview||dt<0||dt>.25)angle=omega*time*next;
    else angle+=omega*dt*(speed+next)/2;
    last=time;speed=next;
    spin.setFromAxisAngle(Z,angle);
    wheels.forEach((w,i)=>w.quaternion.copy(axes[i]).multiply(spin));
  };
}
// Absolute phase boundaries allow reversing an exchange or seeking in a replay.
export function exchangePhase(t:number){
  return {
    // Hold both interfaces still before lock travel and again before moving off.
    align:ease(t,0,.13),lower:ease(t,.13,.25),release:ease(t,.27,.32),
    retreat:ease(t,.34,.39),clear:ease(t,.39,.43),across:ease(t,.43,.57),
    descend:ease(t,.57,.61),approach:ease(t,.61,.68),secure:ease(t,.70,.75),
    lift:ease(t,.77,.85),back:ease(t,.85,.90),ready:ease(t,.90,1),
  };
}
type Dock={forearm:THREE.Vector3;launcher:THREE.Vector3;rotation:THREE.Quaternion};
type Bench={kind:string;team:string;point:number[];yaw:number;size_m:number[];top_m:number};
export function workbench(court:Frame['court'],team:Robot['team']):Bench|undefined{
  const geometry=(court as Frame['court']&{field_geometry?:{fixtures?:Bench[]}})?.field_geometry;
  const fixture=geometry?.fixtures?.find(f=>f.kind==='workbench'&&f.team===team);
  if(fixture)return fixture;
  // RMUL defines the tabletop as terrain. terrainHeight already includes its elevation.
  const table=court?.terrain?.find(t=>t.id===team+'_workbench');
  if(table)return {kind:'workbench',team,point:[table.x+table.w/2,table.y+table.h/2],
    yaw:team==='red'?PI/2:-PI/2,size_m:[table.h,table.w],top_m:0};
}
// The launcher saddle extends 12 mm behind its connector. Leave another
// 28 mm of tabletop behind the foot on both fields.
export const BENCH_INSET=.04;
function localDock(frame:Frame,robot:Robot,root:THREE.Object3D):Dock|null{
  const court=frame.court,bench=workbench(court,robot.team);
  if(!bench)return null;
  const {point:[x,y],yaw,size_m:[length,width],top_m}=bench;
  // Two slots along the field-facing edge of the 2027 bench. The deposited module stays
  // here as the chassis drives away. Recompute from the fixture even for a mid-replay seek.
  const height=terrainHeight(court,x,y)+top_m+.14;
  const front=new THREE.Vector3(x+cos(yaw)*(length/2-BENCH_INSET)-court.width/2,height,y+sin(yaw)*(length/2-BENCH_INSET)-court.height/2);
  const side=new THREE.Vector3(-sin(yaw),0,cos(yaw)).multiplyScalar(width/4);
  const rotation=root.getWorldQuaternion(new THREE.Quaternion()).invert().multiply(new THREE.Quaternion().setFromAxisAngle(Y,PI-yaw));
  return {forearm:root.worldToLocal(front.clone().add(side)),launcher:root.worldToLocal(front.sub(side)),rotation};
}

// Stay on the rear branch and reserve the underside for the camera.
function gunPose(yaw:number,pitch:number){
  const root=h01FiringShoulder(pitch);
  return [yaw,root,pitch-root,0,0,0];
}

// 08B, 44 links. Both CAD sprockets have 25 teeth on 120 mm centres.
function yawChain(mount:THREE.Object3D){
  const radius=.0127/(2*sin(PI/25)),span=.12,arc=PI*radius,loop=2*(span+arc);
  const links=new THREE.InstancedMesh(new THREE.BoxGeometry(.014,.0014,.007),
    new THREE.MeshStandardMaterial({color:0xb6abbf,metalness:.6,roughness:.34}),88);
  const rollers=new THREE.InstancedMesh(new THREE.CylinderGeometry(.0035,.0035,.017,10),
    new THREE.MeshStandardMaterial({color:0x575663,metalness:.6,roughness:.37}),44);
  links.name='HCChainPlates';rollers.name='HCChainRollers';
  for(const part of [links,rollers]){
    part.frustumCulled=false;part.position.set(BASE,H01_YAW+.00994,0);mount.add(part);
  }
  function at(d:number,p:THREE.Vector3){
    d=(d%loop+loop)%loop;
    if(d<arc)return p.set(radius*sin(d/radius),0,radius*cos(d/radius));
    d-=arc;
    if(d<span)return p.set(-d,0,-radius);
    d-=span;
    if(d<arc)return p.set(-span-radius*sin(d/radius),0,-radius*cos(d/radius));
    return p.set(d-arc-span,0,radius);
  }
  // InstancedMesh initializes every matrix to identity. Each roller only
  // translates, and each plate turns about Y at a fixed lateral offset.
  const pins=rollers.instanceMatrix.array,plates=links.instanceMatrix.array;
  for(let i=0;i<44;i++){
    const h=i%2?.0081:.0064;
    plates[i*32+13]=-h;
    plates[i*32+29]=h;
  }
  const a=new THREE.Vector3(),b=a.clone();
  let previous=Infinity;
  return (angle:number)=>{
    if(!links.visible&&!rollers.visible)return;
    if(previous===angle)return;
    previous=angle;
    for(let i=0;i<44;i++){
      const d=loop*(i+angle*25/(2*PI))/44;
      at(d,a);at(d+loop/44,b);
      pins[i*16+12]=a.x;pins[i*16+14]=a.z;
      const yaw=atan2(a.z-b.z,b.x-a.x),c=cos(yaw),s=sin(yaw),k=i*32;
      plates[k]=plates[k+10]=plates[k+16]=plates[k+26]=c;
      plates[k+2]=plates[k+18]=-s;
      plates[k+8]=plates[k+24]=s;
      plates[k+12]=plates[k+28]=(a.x+b.x)/2;
      plates[k+14]=plates[k+30]=(a.z+b.z)/2;
    }
    rollers.instanceMatrix.needsUpdate=links.instanceMatrix.needsUpdate=true;
  };
}

function dockPose(point:THREE.Vector3,lift=0){
  const yaw=0;
  const root=Math.asin(clamp((point.y+lift-SHOULDER)/UPPER,-1,1));
  return [yaw,root,-root,0,0,0];
}

type Pose={
  lobLift?:number;
  release?:number;
  sightDriven?:boolean;
  continuous?:boolean;
  tracking?:boolean;
  armParked?:boolean;powerProgress?:number;
  angles:number[];opening:number;held:boolean;bays:number;dock:Dock|null;seat?:THREE.Quaternion;measured?:boolean;reverse?:boolean;
  install:number;powered?:boolean;preview?:boolean;aim:number;pitch:number;height:number;reach:number;ammo:number;age:number;time:number;alive:boolean;
};

// 底盘2.3 four-bar in the chassis side plane. A and D are fixed bearings,
// B and C are the two shank pins. The wheel lies on BC, 295.1 mm from B.
export function bindHeavySuspension(get:(name:string)=>THREE.Object3D,wheels:THREE.Object3D[]){
  const sides=[0,1].map(i=>({
    upper:get('HCThigh'+i),lower:get('HCShank'+i),drive:get('HCDrive'+i),
    tube:get('HCTube'+i),rod:get('HCRod'+i),rail:get('HCRail'+i),
  }));
  const a=sides[0].upper.position,d=sides[0].drive.position,f=sides[0].rod.position;
  const rearY=wheels[0].position.y,frontY=wheels[2].position.y;
  const b=sides[0].lower.position,c=sides[0].tube.position;
  const u0=atan2(b.y-a.y,b.x-a.x),v0=atan2(c.y-b.y,c.x-b.x);
  const t0=atan2(c.y-d.y,c.x-d.x),spring0=atan2(c.y-f.y,c.x-f.x);
  const ab=.133,bc=.0503,dc=.1633,bw=.2951;
  const ad=a.distanceTo(d),axis=atan2(a.y-d.y,a.x-d.x);
  const limit=axis-Math.acos((ad*ad+dc*dc-(ab+bc)**2)/(2*ad*dc));
  return (i:number,rear:number,front:number)=>{
    const leg=sides[i],wheel=wheels[i];
    wheels[i+2].position.y=leg.rail.position.y=frontY+front;
    // Follow the saved assembly branch up to the bearing circle tangency.
    let lo=limit,hi=axis;
    for(let j=0;j<23;j++){
      const t=(lo+hi)/2,cx=d.x+dc*cos(t),cy=d.y+dc*sin(t);
      const x=cx-a.x,y=cy-a.y,r=hypot(x,y);
      const u=atan2(y,x)+Math.acos(clamp((r*r+ab*ab-bc*bc)/(2*r*ab),-1,1));
      const bx=a.x+ab*cos(u),by=a.y+ab*sin(u),v=atan2(cy-by,cx-bx);
      const wy=by+bw*sin(v);
      if(wy<rearY+rear)lo=t;else hi=t;
      if(j!==22)continue;
      leg.upper.rotation.z=u-u0;
      leg.drive.rotation.z=t-t0;
      leg.lower.position.set(bx,by,0);leg.lower.rotation.z=v-v0;
      leg.tube.position.set(cx,cy,0);
      leg.tube.rotation.z=leg.rod.rotation.z=atan2(cy-f.y,cx-f.x)-spring0;
      wheel.position.set(bx+bw*cos(v),wy,wheel.position.z);
    }
  };
}

// HCInputRoll local X. The motor ends at 1.4 mm and the two cheek
// plates start at 10.8 mm. Keep the shaft bore open through the adapter.
export function fitForearmPlate(input:THREE.Object3D){
  if(input.getObjectByName('HCRollPlate'))return;
  const profile=new THREE.Shape();
  profile.moveTo(-.042,-.036);
  for(const [z,y] of [[.042,-.036],[.048,-.030],[.048,.030],[.042,.036],
    [-.042,.036],[-.048,.030],[-.048,-.030]])profile.lineTo(z,y);
  profile.closePath();
  const bore=new THREE.Path();
  bore.absarc(0,0,.014,0,2*Math.PI,true);
  profile.holes.push(bore);
  const geometry=new THREE.ExtrudeGeometry(profile,{depth:.0094,bevelEnabled:false,curveSegments:12});
  geometry.rotateY(Math.PI/2);
  const plate=new THREE.Mesh(geometry,new THREE.MeshStandardMaterial({color:0x535460,metalness:.48,roughness:.38}));
  plate.name='HCRollPlate';
  plate.position.x=.0014;
  input.add(plate);
}

export function bindHeavyConcept(asset:THREE.Object3D,unit:THREE.Object3D,batchSaddle?:(saddle:THREE.Group)=>void){
  const get=(name:string)=>{
    const node=asset.getObjectByName(name);
    if(!node)throw Error('HeavyConcept GLB missing '+name);
    return node;
  };
  const list=(prefix:string,n:number)=>Array.from({length:n},(_,i)=>get(prefix+i));
  const root=get('HeavyConcept'),mount=get('HCMount'),yaw=get('HCYaw'),shoulder=get('HCRootPitch'),elbow=get('HCEndPitch');
  const follower=asset.getObjectByName('UW01Follower'),coupler=asset.getObjectByName('UW01Coupler');
  const pinion=get('HCPinion'),qc=get('HCConnector'),forearm=get('HCForearm'),input=get('HCInputRoll');
  fitForearmPlate(input);
  const wrist=get('HCWristPitch'),tool=get('HCWristRoll'),pulley=get('HCPulley'),jaws=list('HCJaw',2);
  const launcher=get('HCLauncher'),round=get('HCRound'),locks=list('HCLock',3);
  heavyCamera(launcher);
  fitPitchYoke(elbow);
  const cameraServo=get('HCCameraServo'),cameraFollower=get('HCCameraFollower'),cameraDeck=get('HCCameraDeck');
  const directTravel=atan2(4,3);
  const rollCamera=bindCameraRoll(qc,cameraServo,cameraFollower);
  const wheels=list('HCWheel',4),power=bindHeavyPower(asset);
  const drive=get('HCYawDrive'),chain=yawChain(mount),tray=get('HCFeedTray'),disk=get('HCFeedDisk');
  const guides=[yaw,shoulder,elbow];
  const {geometry,material}=heavyRound();
  round.traverse(o=>{if(o instanceof THREE.Mesh){o.geometry=geometry;o.material=material;}});
  const beads=new THREE.InstancedMesh(geometry,material,32+hopperRounds.length);
  beads.name='HCFeedRounds';
  // Three allocates instanceColor lazily. Precompile the loaded feed's
  // shader with the court, even when both magazines start empty.
  const shade=new THREE.Color();
  beads.setColorAt(0,shade);
  beads.count=0;
  beads.frustumCulled=false;
  root.add(beads);
  const matrices=guides.map(()=>new THREE.Matrix4());
  const local=new THREE.Matrix4(),sample=new THREE.Vector3(),translation=new THREE.Matrix4();
  const place=(p:THREE.Vector3,light=1)=>{
    beads.setColorAt(beads.count,shade.setScalar(light));
    beads.setMatrixAt(beads.count++,translation.makeTranslation(p.x,p.y,p.z));
  };
  function advanceFeed(engaged:boolean,ammo:number,age:number){
    beads.count=0;
    const travel=engaged?heavyFeedTravel(age):1;
    disk.rotation.y=travel*PI/3;
    if(!(ammo>0)||!beads.visible)return;
    // Keep reserve rounds visible while priming the chain. The chamber,
    // disk, chain and hopper share one ammunition count in replays too.
    const supply=Math.max(Math.floor(ammo/2),ammo-hopperRounds.length);
    const pockets=Math.min(6,engaged?Math.floor(supply/2):supply);
    for(let i=0;i<pockets;i++){
      const a=(i-travel)*PI/3;
      place(sample.set(tray.position.x+.049*(cos(a)-1),tray.position.y,tray.position.z+.049*sin(a)));
    }
    // Move one pocket per shot. Start at the breech and work backwards
    // so changing lift extension never changes the spacing at the coupler.
    let d=engaged?HEAVY_BREECH-.048*(2-travel):-.031;
    mount.updateMatrix();local.copy(mount.matrix);
    guides.forEach((g,i)=>{g.updateMatrix();matrices[i].copy(local.multiply(g.matrix));});
    for(let i=2;i>=0&&beads.count<supply;i--){
      d+=feedLengths[i];
      while(d>=0&&beads.count<supply){
        place(feedPoint(i,d,sample).applyMatrix4(matrices[i]));
        d-=.048;
      }
    }
    for(let y=H01_YAW+d;y>=tray.position.y+.045&&beads.count<supply;y-=.048)place(sample.set(tray.position.x,y,tray.position.z));
    const reserve=Math.min(ammo-beads.count,hopperRounds.length);
    // Diffuse occlusion under the hatch and behind the bulkhead. Keep
    // the feed and the exposed chamber round white and non-emissive.
    for(let i=0;i<reserve;i++){
      const p=hopperRounds[i];
      place(p,.31-.75*p.x+(p.y-.15));
    }
    beads.instanceColor!.needsUpdate=true;
    beads.instanceMatrix.needsUpdate=true;
  }
  const status=(qc.children.find(n=>n instanceof THREE.Mesh&&n.material.name==='HCStatus') as THREE.Mesh<THREE.BufferGeometry,THREE.MeshStandardMaterial>).material;
  const cargo=BAY.map((p,i)=>{const item=unit.clone(true);item.position.copy(p);item.quaternion.copy(BAY_AXES[i]);root.add(item);return item;});
  // Parent the bore to the same rigid carriage as the two contact pads.
  const held=unit.clone(true);
  get('HCSideGrip').add(held);
  const connectorPosition=new THREE.Vector3(),connectorRotation=new THREE.Quaternion();
  const qcMatrix=new THREE.Matrix4(),scale=new THREE.Vector3();
  const saddles=[.071,.03].map((x,i)=>{
    const saddle=new THREE.Group(),h=i?.081:.073;
    const foot=new THREE.Mesh(new THREE.BoxGeometry(.084,.009,.143),new THREE.MeshStandardMaterial({name:'HeavySaddle',color:0x485162}));
    foot.position.set(x,-.1355,0);saddle.add(foot);
    const block=new THREE.Mesh(new THREE.BoxGeometry(i?.021:.011,h-.009,.091),new THREE.MeshStandardMaterial({name:'HeavySaddle',color:0x997956}));
    block.position.set(x,-.14+(h+.009)/2,0);saddle.add(block);
    const toe=foot.clone(),pad=block.clone(),end=i?.143:.31,top=i?.088:.104;
    toe.position.x=end;pad.position.set(end,-.14+(top+.009)/2,0);
    pad.scale.set(.011/(i?.021:.011),(top-.009)/(h-.009),1);
    const base=new THREE.Mesh(new THREE.BoxGeometry(end-x,.006,.04),foot.material);
    base.position.set((end+x)/2,-.128,0);
    saddle.add(toe,pad,base);
    batchSaddle?.(saddle);
    root.add(saddle);return saddle;
  });
  const follow=armServo();
  function releaseStart(pose:number[]){
    const {point,q}=wristFrame(pose);
    // At full extension the wrist can be pitched across the pin. Project
    // its retreat into the waist plane before the car or housing moves.
    const pin=X.clone().applyQuaternion(held.quaternion).applyQuaternion(q);
    const back=X.clone().applyQuaternion(q).projectOnPlane(pin).normalize().negate();
    return {point,q,back};
  }
  let released:ReturnType<typeof releaseStart>|undefined;
  let lastPose:number[]|undefined,fixtureStart:number[]|undefined,lastPoseTime=-Infinity;
  let returningToSight=false;
  let detached=false,attached=false,previousInstall=0,seatedSince:number|undefined;
  function pose(state:Pose){
    const {dock,install,aim,pitch,alive}=state;
    root.position.setScalar(0);root.quaternion.identity();
    const phase=exchangePhase(install);
    // A seek reconstructs completed transfers. During playback only a
    // measured, seated connector can change which body carries the tool.
    const seek=!dock||!state.continuous||state.time<lastPoseTime||state.time-lastPoseTime>.15||
      install<previousInstall||(previousInstall<.25&&install>.34)||(previousInstall<.68&&install>.77);
    if(seek){
      detached=install>.34||state.powerProgress!==undefined&&install>=.32;attached=install>.77;
      seatedSince=undefined;
    }
    if(state.armParked){detached=true;attached=false;}
    previousInstall=install;
    // Raise the VT03 while both tools are parked. The deck pivots back
    // by the same angle so the lens stays parallel to the connector.
    // Roll only the camera sleeve after the launcher has locked.
    const lob=install===1&&alive?state.lobLift??0:0;
    cameraServo.rotation.z=-phase.across*directTravel-degToRad(104)*ease(lob,0,.25);
    cameraFollower.rotation.z=cameraServo.rotation.z;
    cameraDeck.rotation.z=-cameraServo.rotation.z;
    rollCamera(ease(lob,.25,.75));
    // The order changes the underlying work pose on the first fitting
    // tick. Start alignment at the last rendered joints, not the new order.
    if(!state.continuous||state.time<lastPoseTime||state.time-lastPoseTime>.15||!dock||install<=0||install>=1)
      fixtureStart=undefined;
    // Servo positions accumulate whole revolutions. The fixture interpolates
    // absolute angles, so discard old revolutions before the first blend.
    else fixtureStart??=lastPose?.map(x=>turn(x));
    const live=install===1&&alive;
    const fired=live&&state.age>=0&&state.age<.2;
    let angles=state.angles;
    mount.position.set(0,0,0);
    if(install>0){
      const gun=gunPose(aim,pitch);
      if(dock&&install<1){
        // Solve height and reach in the same level fixture frame. The parent
        // can pitch and roll on its suspension while the seats stay still.
        const slot=dock.forearm.clone().lerp(dock.launcher,phase.across)
          .applyQuaternion(dock.rotation.clone().invert());
        const height=.11*(1-phase.lower+phase.lift)+.054*(phase.clear-phase.descend);
        const seated=dockPose(slot),target=dockPose(slot,height);
        const extension=BASE+UPPER*cos(seated[1])+QC;
        const pull=.065*(phase.retreat-phase.approach+phase.back);
        // Move the rendered chassis in the fixture frame. The parked tools
        // use its inverse, keeping the bench stationary throughout the swap.
        const weight=phase.align*(1-phase.ready);
        root.quaternion.slerp(dock.rotation,weight);
        root.position.set(slot.x-extension-pull,slot.y-SHOULDER-UPPER*sin(seated[1]),slot.z)
          .applyQuaternion(dock.rotation).multiplyScalar(weight);
        angles=mix(mix(fixtureStart??angles,target,phase.align),gun,phase.ready);
      }else if(install>=1)angles=gun;
    }
    // Capture the last displayed tool frame once. Re-solving the moving
    // world pin as the chassis drives off can reverse the wrist at full reach.
    if(install>0||state.release==null||!state.continuous||state.time<lastPoseTime||state.time-lastPoseTime>.15)released=undefined;
    else if(lastPose){
      released??=releaseStart(lastPose);
      const {point,q,back}=released;
      const retreat=point.clone().addScaledVector(back,.12*ease(state.release,.07,.34));
      const clear=solveHeavyArm(retreat,q);
      angles=mix(clear,[clear[0],...COMPACT.slice(1)],ease(state.release,.34,.8));
    }
    // In live transfers reserve elbow travel at full extension. Compensate
    // the shoulder to keep the wrist on the same ray.
    if(state.continuous&&!install&&angles[2]>-degToRad(4)&&angles[2]<=0){
      const ray=(e:number)=>atan2(LOWER*sin(e),UPPER+LOWER*cos(e));
      angles=angles.slice();
      angles[1]+=ray(angles[2])-ray(-degToRad(4));
      angles[2]=-degToRad(4);
    }
    // The fixture sequence already interpolates joint angles. Servo lag
    // during release or pickup would separate the tool from its seat.
    // The sight rate limit starts at the requested bearing. After a job the
    // real arm can still be facing the bay. Drive back from the last physical
    // pose, including the original wrist branch, before handing control back.
    if(!state.continuous||install>0&&install<1||!alive||fired)returningToSight=false;
    if(!install&&alive&&!state.sightDriven)returningToSight=true;
    const returning=returningToSight&&!!state.sightDriven;
    // While driving past a head only vary the arm's reach. The camera
    // keeps its own yaw and pitch rates, including during the last fold.
    if(state.sightDriven&&!install&&!returning&&state.continuous&&lastPose){
      const dt=state.time-lastPoseTime;
      if(dt>=0&&dt<=.15){
        const limit=.75*PI/.32*dt;
        const shoulder=clamp(angles[1],lastPose[1]-limit,lastPose[1]+limit);
        angles[2]+=angles[1]-shoulder;
        angles[1]=shoulder;
      }
    }
    const target=angles;
    angles=follow(target,state.time,!!state.continuous&&(!state.sightDriven||returning)&&!(dock&&install>0&&install<1),!!state.tracking&&!returning,returning);
    if(returning&&angles.every((a,i)=>Math.abs(turn(a-target[i]))<1e-4))returningToSight=false;
    lastPose=angles;lastPoseTime=state.time;
    drive.rotation.y=angles[0];chain(angles[0]);
    yaw.rotation.y=angles[0];shoulder.rotation.z=angles[1];elbow.rotation.z=angles[2];
    if(follower&&coupler){
      follower.rotation.z=shoulder.rotation.z;
      coupler.rotation.z=-shoulder.rotation.z;
    }
    pinion.rotation.z=-angles[2]*30/17;
    input.rotation.x=angles[3];wrist.rotation.z=angles[4];tool.rotation.x=angles[5];pulley.rotation.x=-2*angles[5];
    round.visible=live&&state.ammo>0&&(!fired||state.age>.12);
    advanceFeed(live,alive?state.ammo-Number(round.visible):0,state.age);
    const open=lerp(state.opening,.4,phase.align);
    jaws.forEach((jaw,i)=>jaw.position.y=(i?1:-1)*(.002+.058*clamp(open,0,1)));
    let unlocked=state.armParked?1:phase.release-phase.secure;
    qc.updateWorldMatrix(true,false);
    qcMatrix.copy(root.matrixWorld).invert().multiply(qc.matrixWorld).decompose(connectorPosition,connectorRotation,scale);
    forearm.visible=!!dock||(!state.armParked&&phase.release<1);
    launcher.visible=!!dock||phase.approach===1;
    forearm.position.copy(connectorPosition);forearm.quaternion.copy(connectorRotation);
    launcher.position.copy(connectorPosition);launcher.quaternion.copy(connectorRotation);
    for(const saddle of saddles)saddle.visible=!!dock;
    if(dock){
      const inverse=root.quaternion.clone().invert();
      const park=(module:THREE.Object3D,slot:THREE.Vector3)=>{
        module.position.copy(slot).sub(root.position).applyQuaternion(inverse);
        module.quaternion.copy(inverse).multiply(dock.rotation);
      };
      park(saddles[0],dock.forearm);park(saddles[1],dock.launcher);
      if(!attached){
        const seat=saddles[detached?1:0],start=detached?.68:.25;
        const seated=install>=start&&connectorPosition.distanceToSquared(seat.position)<1e-10&&
          connectorRotation.angleTo(seat.quaternion)<1e-5;
        if(!seated)seatedSince=undefined;
        else seatedSince??=seek?start:install;
        // Require continuous contact for at least half the scheduled dwell.
        // A replay seek samples the known stationary interval directly.
        if(seatedSince===undefined||install-seatedSince<.01)unlocked=detached?1:0;
        else if(!detached&&phase.release===1){detached=true;seatedSince=undefined;}
        else if(detached&&phase.secure===1)attached=true;
      }
      if(detached)park(forearm,dock.forearm);
      if(!attached)park(launcher,dock.launcher);
    }
    locks.forEach((lock,i)=>{
      const radius=.046+.010*unlocked,a=i*2*PI/3-PI/2;
      lock.rotation.x=-a;
      lock.position.set(0,sin(a)*radius,cos(a)*radius);
    });
    status.emissive.setHex(unlocked<.02?2087369:unlocked>.98?16734766:16754483);
    status.emissiveIntensity=alive?(unlocked<.02?2:2.6):0;
    held.visible=state.held&&alive&&install===0;
    held.position.set(TCP,0,state.reverse?FROM_BORE:-FROM_BORE);
    held.quaternion.copy(IN_HAND);
    if(state.reverse)held.quaternion.multiply(REVERSE);
    if(state.seat){
      held.quaternion.multiply(state.seat.clone().invert());
      held.position.set(TCP,0,0).addScaledVector(X.clone().applyQuaternion(held.quaternion),-FROM_BORE);
    }
    else if(state.measured)held.quaternion.multiply(AT_STATION);
    cargo.forEach((item,i)=>{
      item.visible=alive&&i<state.bays;
      item.quaternion.copy(BAY_AXES[i]);
      if(state.measured)item.quaternion.multiply(AT_STATION);
    });
    round.position.x=HEAVY_BREECH-(fired?.048*(1-heavyFeedTravel(state.age)):0);
    power(state.powerProgress??install,state.time,alive&&state.powered!==false,state.preview);
  }
  const suspension=bindHeavySuspension(get,wheels);
  return {root,mount,yaw,shoulder,forearm,launcher,tool,held,cargo,wheels,jaws,pose,suspension};
}
export type HeavyRig=ReturnType<typeof bindHeavyConcept>;

function handTarget(r:Robot){
  if(!r.arm_tip||!r.arm_joints)return HOME;
  const [x,y,z]=r.arm_tip,q=r.arm_joints,b=r.quaternion;
  const inverse=b?new THREE.Quaternion(b[0],b[2],b[1],b[3]).normalize():new THREE.Quaternion().setFromAxisAngle(Y,r.heading);
  const tip=new THREE.Vector3(x-r.x,z-r.z,y-r.y).applyQuaternion(inverse);
  return solveHeavyArm(tip,orientation(-q[0]-q[3],-q[4],-q[5]));
}

function bayApproach(index:number,t:number,reverse=false,rest=HOME){
  const clear=(reverse?REVERSE_CLEAR:BAY_CLEAR)[index];
  const ready=index===0?CARRY:[-CARRY[0],...CARRY.slice(1)];
  if(t<.28)return jointMove(rest,ready,t/.28);
  if(t<.74)return jointMove(ready,clear,(t-.28)/.46);
  return bayGrip(index,0,.085*(1-ease(t,.74,1)),reverse);
}
function liftBay(index:number,t:number){
  if(t<.28)return bayGrip(index,.14*ease(t,0,.28));
  return jointMove(BAY_UP[index],CARRY,(t-.28)/.72);
}
function stow(from:number[],index:number,t:number,reverse=false){
  const above=(reverse?REVERSE_UP:BAY_UP)[index];
  return t<.76?jointMove(from,above,t/.76):bayGrip(index,.14*(1-ease(t,.76,1)),0,reverse);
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
    const bore=root.worldToLocal(xyz(unit.bore).sub(new THREE.Vector3(frame.court.width/2,0,frame.court.height/2)));
    return {bore,axis:inverse.clone().multiply(basis),unit,up:Y.clone().applyQuaternion(inverse)};
  }
  const court=frame.court as Frame['court']&{field_geometry?:{fixtures?:Bench[]}};
  const hub=court.field_geometry?.fixtures?.find(f=>f.kind==='resource'&&f.team===r.team);
  const vector=new THREE.Vector3(direction[0],direction[2],direction[1]).normalize();
  const bore=new THREE.Vector3(hub?.point[0]??point[0],point[2],hub?.point[1]??point[1])
    .sub(new THREE.Vector3(court.width/2,0,court.height/2)).addScaledVector(vector,hub ? .12 : .16);
  const axis=inverse.clone().multiply(orientation(atan2(vector.z,-vector.x),0));
  return {bore:root.worldToLocal(bore),axis,unit,up:Y.clone().applyQuaternion(inverse)};
}
function liftOre(bore:THREE.Vector3,axis:THREE.Quaternion,t:number,up=Y,reverse=false,rack=false){
  const after=bore.clone().addScaledVector(X.clone().applyQuaternion(axis),.12*ease(t,0,.42));
  // Clear the other five caps before rising past the hub. The largest
  // outside radius in energyUnit() is 47.55 mm including the rim.
  if(rack)after.addScaledVector(Z.clone().applyQuaternion(axis),RACK_CLEARANCE*ease(t,.42,.64));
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
// Offline poses without a mounted court use the same mechanism as the scene.
const coreSamplers:Partial<Record<TeamId,ReturnType<typeof createTechCore>>>={};
const indexes=[new THREE.Quaternion(),SEAT,SEAT.clone().invert()];
function readSeat(root:THREE.Object3D,team:TeamId,frame:Frame,previous:Frame|null,t:number,seats?:CoreSeats,tip?:THREE.Vector3,approach?:number){
  let unit=seats?.[team];
  if(!unit){
    const rig=coreSamplers[team]??(coreSamplers[team]=createTechCore(team));
    rig.update(frame,previous,t);
    unit=rig.unit;
  }
  const axis=root.getWorldQuaternion(new THREE.Quaternion()).invert().multiply(unit.getWorldQuaternion(new THREE.Quaternion()));
  const offset=X.clone().applyQuaternion(axis).multiplyScalar(FROM_BORE);
  const point=tip&&approach==null?root.worldToLocal(tip).sub(offset):root.worldToLocal(unit.getWorldPosition(new THREE.Vector3()));
  if(approach!=null)point.addScaledVector(offset,approach/FROM_BORE);
  const centre=point.clone().add(offset);
  // Project the raised forearm into the pin's transverse plane. During P
  // and Q motion the wrist can follow this continuous azimuth instead of
  // jumping to the next 120 degree key when the old one hits a joint stop.
  const radial=centre.clone().sub(new THREE.Vector3(BASE,SHOULDER+UPPER*.55,0)).applyQuaternion(axis.clone().invert());
  // A small offset keeps the two roll axes apart as the pin goes vertical.
  const azimuth=new THREE.Quaternion().setFromAxisAngle(X,atan2(radial.y,-radial.z)+.22);
  // Check the forward pose after joint limits. The three keyed orientations
  // let the fingers reach the same waist without changing the pin or chassis.
  let best=Infinity,index=indexes[0];
  for(const rotation of [azimuth,...indexes]){
    const grip=axis.clone().multiply(rotation);
    const joints=sideGrip(point,grip);
    const solved=wristFrame(joints);
    const error=solved.point.distanceToSquared(centre);
    if(error<best){best=error;index=rotation;}
    if(best<1e-12&&joints[2]<=-degToRad(5))break;
    if(rotation===azimuth&&joints[2]>-degToRad(5)){best=Infinity;break;}
  }
  // At the top of P the nominal wrist can be beyond the elbow stop.
  // Pitch around the closed pads, keeping the same bore, centre and rail pair.
  // Recheck forward kinematics including the actual six joint stops.
  if(best>1e-12){
    const reach=Math.sqrt(UPPER**2+LOWER**2+2*UPPER*LOWER*cos(degToRad(5))),tool=WRIST.x;
    const toGrip=centre.clone().sub(new THREE.Vector3(BASE,SHOULDER,0));
    const projection=(toGrip.lengthSq()+tool*tool-reach*reach)/(2*tool);
    for(const rotation of [azimuth,...indexes]){
      const local=toGrip.clone().applyQuaternion(axis.clone().multiply(rotation).multiply(TOOL).invert());
      const direction=atan2(-local.z,local.x);
      const slack=Math.acos(clamp(projection/Math.max(1e-9,hypot(local.x,local.z)),-1,1));
      const tilt=direction-clamp(direction,-slack,slack);
      const adjusted=rotation.clone().multiply(new THREE.Quaternion().setFromAxisAngle(Y,tilt));
      const q=axis.clone().multiply(adjusted);
      const base=centre.clone().addScaledVector(X.clone().applyQuaternion(q),-FROM_BORE);
      const error=wristFrame(sideGrip(base,q)).point.distanceToSquared(centre);
      if(error<best){best=error;index=adjusted;}
      if(best<1e-12)break;
    }
  }
  const q=axis.multiply(index);
  return {point:centre.addScaledVector(X.clone().applyQuaternion(q),-FROM_BORE),q,index};
}
function betweenSeats(start:ReturnType<typeof readSeat>,end:ReturnType<typeof readSeat>,u:number,collect:boolean,bays:number){
  const before=sideGrip(start.point,start.q,.085*ease(u,.05,.22));
  if(collect){
    // The first unit stays on its pin. Pick the next occupied bay, including
    // the two-bay case when the first unit arrived in the gripper.
    const i=clamp(bays-1,0,1);
    const target=sideGrip(end.point.clone().addScaledVector(X.clone().applyQuaternion(end.q),.06*(1-ease(u,.88,1))),end.q);
    const angles=u<.4?jointMove(before,BAY_CLEAR[i],(u-.14)/.26):
      u<.5?jointMove(BAY_CLEAR[i],BAY_POSES[i],(u-.4)/.1):
      u<.65?bayGrip(i,.14*ease(u,.56,.65)):
      jointMove(BAY_UP[i],target,(u-.65)/.25);
    return {seat:u>=.65?end.index:undefined,angles,opening:lerp(CLOSED,OPEN,ease(u,0,.08)*(1-ease(u,.5,.56))),
      held:u>=.56,bays:u>=.56?bays-1:bays};
  }
  const after=sideGrip(end.point,end.q,.085*(1-ease(u,.78,.95)));
  return {seat:end.index,angles:jointMove(before,after,(u-.18)/.64),opening:lerp(CLOSED,OPEN,ease(u,0,.08)*(1-ease(u,.92,1)))};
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
function coreContact(root:THREE.Object3D,frame:Frame,previous:Frame|null,r:Robot,priorRobot:Robot,t:number,seats?:CoreSeats){
  const core=frame.assemblies?.[r.team];
  if(!core||!frame.court.assembly_frames||!r.alive||!(r.last_raw_zones??[]).includes(r.team+'_assembly'))return;
  const returning=['complete','failed'].includes(core.stage);
  // The alignment sample lags each P command. Once inserted, the pin
  // still owns the unit during that tick, including manual level-three flips.
  const tracking=r.arm_mode==='manual'&&core.difficulty===3&&core.stage==='inserting'&&core.inserted>0;
  if(!returning&&!tracking&&(!['moving','inserting','buffered'].includes(core.stage)||r.arm_mode!=='assembly'))return;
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
  // Keep the measured world tip for recordings without pin alignment.
  let tip:THREE.Vector3|undefined;
  if(!pair&&!c.inserted&&r.arm_tip&&(core.stage==='moving'||core.stage==='inserting')){
    const from=previous&&old?.attempt===core.attempt&&old?.difficulty===core.difficulty&&priorRobot.arm_mode==='assembly'?priorRobot.arm_tip:undefined;
    tip=xyz(from??r.arm_tip).lerp(xyz(r.arm_tip),t)
      .sub(new THREE.Vector3(frame.court.width/2,0,frame.court.height/2));
  }
  // Route the carried unit to the free end of the pin. The simulated arm
  // is telescopic and its lateral sweep can pass behind the housing. Use
  // its measured alignment to close the last axial gap on the fixed links.
  const error=core.cores?.[0]?.alignment?.position_error_m;
  const previousError=old?.cores?.[0]?.alignment?.position_error_m;
  const tolerance=core.requirements?.tip_tolerance_m;
  const approach=tip&&error!=null&&tolerance!=null ? .16*ease(lerp(previousError??error,error,t),tolerance,tolerance+.28) : undefined;
  const end=tip?readSeat(root,r.team,frame,previous,t,seats,tip,approach):seat(second);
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
  if(moving&&!tip)point.addScaledVector(X.clone().applyQuaternion(q),.06*(1-ease(progress,.7,1)));
  const release=returning||c.confirmed;
  const angles=sideGrip(point,q,release ? .12*ease(elapsed,.07,.34) : 0);
  return {seat:index,release:release?elapsed:undefined,
    angles:release?mix(angles,[angles[0],...COMPACT.slice(1)],ease(elapsed,.34,.8)):moving?jointMove(CARRY,angles,(progress-.03)/.65):angles,
    opening:release?lerp(CLOSED,OPEN,ease(elapsed,0,.07)):CLOSED};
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
      const gap=(unit?RACK_CLEARANCE:.085)*(1-ease(p.progress,0,.235));
      angles=jointMove(unit?COMPACT:HOME,sideGrip(bore,axis,gap,reverse),clamp(p.elapsed/(unit ? .65 : 1),0,1));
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
        const clear=(reverse?REVERSE_CLEAR:BAY_CLEAR)[index];
        angles=unit?(p.progress<.87?bayGrip(index,0,.085*ease(p.progress,.82,.87),reverse):
          mix(clear,COMPACT,ease(p.progress,.87,1))):bayApproach(index,(1-p.progress)/.18,reverse);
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
function fitting(r:Robot,frame:Frame){
  if(fitted(r))return 1;
  if(r.launcher!=='installing')return 0;
  const progress=r.launcher_progress??0;
  // RMUC samples the order on even ticks, then publishes tick + 1. Spread
  // that 100 ms step over both 50 ms frames. RMUL advances every tick.
  if(frame.court.name==='rmuc2027'&&frame.tick%2===1){
    const duration=frame.robot_models?.[String(r.model_slot??r.slot)]?.launcher_install_s;
    if(duration&&frame.dt>0)return Math.max(0,progress-frame.dt/Math.max(.5,duration));
  }
  return progress;
}
// Only the transition from a gripped station unit back to that exact
// available socket counts as a cancellation. A bay deposit never qualifies.
export function returnedSocket(frame:Frame,old:Robot,r:Robot){
  const p=old.unit_pickup;
  if(!p?.held||!p.instance||p.from_bay||r.unit_pickup||!r.alive||r.carried_units!==old.carried_units)return;
  return frame.teams[r.team].resource_units?.find(u=>u.instance===p.instance&&u.available);
}
type Handoff={start:number;from:number[];reverse:boolean;instance:string;returning:boolean};
const handoffs=new WeakMap<HeavyRig,Handoff>();
export function poseHeavyFrame(rig:HeavyRig,frame:Frame,previous:Frame|null,r:Robot,old:Robot,alpha:number,aim:number,pitch:number,_hidden:boolean,seats?:CoreSeats,lobLift=0){
  rig.root.position.setScalar(0);rig.root.quaternion.identity();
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
      state.angles=jointMove(clear,HOME,(elapsed-.45)/.55);
    }else{
      // Keep the grasp attached while returning to the raised carry pose.
      state.reverse=handoff.reverse;
      state.angles=jointMove(handoff.from,handoff.reverse?REVERSE_CARRY:CARRY,elapsed/.6);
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
  const contact=coreContact(rig.root,frame,previous,r,old,t,seats);
  if(contact)Object.assign(state,contact,{reverse:false});
  // The hardware still allows a later arm order after fitting. Give that operation the
  // tool, then restore the launcher. Older recordings use the original 9 s timeline.
  const progress=fitting(r,frame);
  const staged=model?.launcher_install_s===12||model?.launcher_install_s===15;
  const paused=staged&&!fitted(r)&&r.launcher!=='installing'&&(r.launcher_progress??0)>=1/3;
  const prior=staged&&old.launcher!=='installing'&&!fitted(old)?old.launcher_progress??0:fitting(old,previous??frame);
  const timeline=(work||state.held||contact)&&fitted(r)?0:progress>0?lerp(prior,progress,t):0;
  // Finish the physical exchange after the first two stages. The detector and wheels then run independently.
  const install=!staged?timeline:timeline<1/3?.32*timeline*3:Math.min(1,.32+.68*(timeline*3-1));
  const powerProgress=staged?clamp(.77+.23*(timeline*3-2),0,1):undefined;
  // After the lift the third unit stays in the jaws. Keeping CARRY's fixed
  // 28 degree yaw here would make a chassis following the VT03 turn forever.
  const transfer=handoffs.get(rig);
  const carried=pickup?.stage==='carrying'&&state.held&&!pickup.from_bay;
  const freeSight=!install&&!work&&!contact&&(!pickup||carried)&&r.alive&&
    (!transfer||!transfer.returning&&time-transfer.start>=.6)&&
    (r.arm_mode==='stow'||r.arm_mode==='pick'||carried&&r.arm_mode==='manual');
  if(freeSight){
    // A stopped chassis can put the free sight ray straight through the
    // occupied pin. Keep the elbow back as the head resets, compensating
    // the shoulder at the end pitch so the requested sight stays level.
    const rest=carried?CARRY[1]:HOME[1];
    let shoulder=rest;
    if(seats&&frame.court.assembly_frames){
      for(const pin of Object.values(seats)){
        if(!pin)continue;
        const centre=rig.root.worldToLocal(pin.localToWorld(new THREE.Vector3(FROM_BORE,0,0)));
        // Include the 169 mm from the pin end to the housing when the
        // head tips down and the pin swings away from the robot.
        const guard=UPPER+LOWER+WRIST.x+.169;
        const near=1-ease(hypot(centre.x,centre.z),guard,guard+.2);
        const compact=Math.min(COMPACT[1],pitch+degToRad(150));
        shoulder=Math.max(shoulder,lerp(rest,compact,near));
      }
    }
    // Keep the empty fingers below the sight line at the original rest
    // inclination while the elbow follows the pilot's elevation.
    const wrist=carried?CARRY[4]:HOME[1]+HOME[2]+HOME[4];
    state.angles=[aim,shoulder,pitch-shoulder,HOME[3],wrist,state.reverse?PI:HOME[5]];
  }
  rig.pose({...state,lobLift,armParked:paused,powerProgress,sightDriven:freeSight||install===1&&r.alive,continuous:!!previous&&frame.time>previous.time,tracking:!!contact||pickup?.stage==='gripping'||install>0,dock:localDock(frame,r,rig.root),install,aim,pitch,
    height:r.muzzle_height_m??model?.muzzle_z_m??.64,reach:r.muzzle_reach_m??.3,
    ammo:r.ammo,age:time-(r.last_shot_time??-Infinity),time,alive:r.alive,powered:r.powered});
  const elapsed=clamp(time-(rig.root.userData.wheelTime??time),0,.2);
  rig.root.userData.wheelTime=time;
  rig.wheels.forEach((wheel,i)=>{
    const speed=r.wheel_angular_velocity?.[i]??0;
    wheel.rotation.z-=lerp(old.wheel_angular_velocity?.[i]??speed,speed,t)*elapsed*(model?.wheel_radius_m??.085)/.076903;
  });
  const travel=(i:number)=>r.suspension&&model?
    model.suspension_rest_m-lerp(old.suspension?.[i]??r.suspension[i],r.suspension[i],t):0;
  for(let i=0;i<2;i++)rig.suspension(i,travel(i),travel(i+2));
}

// The workshop has no match feed. Reuse the same contact poses, connector and firing rig
// on a small demonstration bench. The projectile is shown in slow motion in this view only.
export const DEMO_STAGES=[{at:0,label:'取矿'},{at:7,label:'兑矿'},{at:14,label:'快换'},{at:20,label:'发射'}];
export const HEAVY_FIRE_DURATION=4;
export const HEAVY_DEMO_FLIGHT=.48;
export function heavyDemoShot(seconds:number){
  const sinceFirst=seconds-.5;
  if(sinceFirst<0)return {age:Infinity,pitch:.1};
  const age=sinceFirst%1.3,index=Math.floor(sinceFirst/1.3);
  // Finish changing elevation between shots, keeping the bore still in flight.
  const lift=index<2?ease(age,HEAVY_DEMO_FLIGHT,1.3-.2):0;
  return {age,pitch:.1+.13*(index+lift)};
}
export function poseHeavyShot(shot:THREE.Mesh,launcher:THREE.Object3D,frame:THREE.Object3D,age:number){
  shot.visible=age>=0&&age<HEAVY_DEMO_FLIGHT;
  if(!shot.visible)return;
  // Both rigs use the same launcher. Only the demonstration runs at 1/10 speed.
  const flight=age/10;
  shot.position.set(MUZZLE+15.6*flight,0,0);
  frame.worldToLocal(launcher.localToWorld(shot.position));
  shot.position.y-=4.905*flight*flight;
}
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
  // The fixture is on the reachable side of the six-axis arm throughout
  // insertion, lift, the full 90° flip and the final Q rotation.
  // Solve both straight-wrist crossings for zero lateral offset. Otherwise
  // a tiny discrepancy at zero pitch makes roll change branches mid-flip.
  g.head.position.set(.700,.8075005741263246,.15016877679295287);
  g.head.quaternion.setFromAxisAngle(Y,PI-degToRad(37.5));
  g.foot.visible=g.lower.visible=g.upper.visible=false;
  // A fixed saddle supports the lower V of the hangar housing. Match the
  // 283 mm tip, 30° edges and -40..35 mm shell in techCoreGeometry.
  const post=new THREE.MeshStandardMaterial({color:0x324654,metalness:.7,roughness:.45});
  const trim=new THREE.MeshStandardMaterial({color:0x5c656f,metalness:.6,roughness:.4});
  const height=g.head.position.y,top=.283+.03,leg=height-top-.018;
  const support=new THREE.Mesh(new THREE.BoxGeometry(.075,leg,.092),post);
  support.position.set(-.0025,-top-leg/2,0);
  const saddle=new THREE.Shape(),edge=.03+.046*Math.tan(PI/6);
  saddle.moveTo(-.046,0);saddle.lineTo(.046,0);saddle.lineTo(.046,edge);
  saddle.lineTo(0,.03);saddle.lineTo(-.046,edge);saddle.closePath();
  const cap=new THREE.Mesh(new THREE.ExtrudeGeometry(saddle,{depth:.075,bevelEnabled:false}),trim);
  cap.rotation.y=PI/2;
  cap.position.set(-.04,-top,0);
  const base=new THREE.Mesh(new THREE.CylinderGeometry(.073,.08,.018,32),trim);
  base.position.set(-.0025,-height+.009,0);
  g.head.add(support,cap,base);
  const dispose=g.dispose;
  g.dispose=()=>{dispose();post.dispose();trim.dispose();};
  return g;
}
let previewSampler:ReturnType<typeof demoCore>|undefined;
export function previewHeavy(rig:HeavyRig,seconds:number,active:boolean,mechanism?:ReturnType<typeof demoCore>,axis?:{yaw:number;pitch:number;spinTime:number;lobLift?:number;age?:number},joint=-1,cycle=0,manual?:number[]){
  const t=active?seconds%24:0,core=mechanism??(previewSampler??=demoCore());
  const {bore,axis:pickupAxis}=demoSeat;
  let angles=HOME,opening=OPEN;
  core.head.visible=t>=7&&t<14;
  core.unit.visible=t>=10.45&&t<13.7;
  if(t<9.65){core.slide.position.y=-.208;core.p.rotation.z=0;core.q.rotation.x=0;}
  if(t<1.9){
    const gap=.065*(1-ease(t,1,1.9));
    const entry=sideGrip(bore,pickupAxis,gap);
    angles=active?jointMove([degToRad(28),...entry.slice(1)],entry,t):HOME;
  }else if(t<2.5){angles=sideGrip(bore,pickupAxis);opening=lerp(OPEN,CLOSED,ease(t,1.9,2.45));}
  else if(t<3.8){angles=liftOre(bore,pickupAxis,(t-2.5)/1.3);opening=CLOSED;}
  else if(t<5.7){angles=stow(liftOre(bore,pickupAxis,1),0,(t-3.8)/1.7);opening=lerp(CLOSED,OPEN,ease(t,5.5,5.7));}
  else if(t<7){angles=bayApproach(0,(7-t)/1.3,false,CARRY);}
  else if(t<8.45){angles=bayApproach(0,(t-7)/.98,false,CARRY);opening=lerp(OPEN,CLOSED,ease(t,8,8.45));}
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
    const grip=sideGrip(point,axis.multiply(SEAT),.09*ease(t,13.33,13.55));
    angles=jointMove(jointMove(CARRY,grip,(t-9.65)/.47),HOME,(t-13.55)/.45);
    opening=lerp(CLOSED,OPEN,ease(t,13.16,13.33));
  }
  if(joint>=0){
    // Use the pickup pose as a common datum. The gears and belt retain
    // the ratios of the live rig while one input moves at a time.
    angles=sideGrip(bore,pickupAxis);
    if(joint===6)opening=lerp(OPEN,CLOSED,cycle);
    else angles[joint]=lerp(angles[joint],joint===0?degToRad(28):joint===3?bayGrip(0)[3]:HOME[joint],cycle*.5);
  }
  const {age,pitch}=axis?{age:axis.age??Infinity,pitch:axis.pitch}:heavyDemoShot(t-20);
  rig.pose({angles:manual??angles,opening,seat:t>=9.65&&t<14?SEAT:undefined,held:(t>=2.5&&t<5.7)||(t>=8.45&&t<10.45),bays:t>=5.7&&t<8.45?1:0,
    preview:true,dock:t>=14&&t<20?demoBench:null,install:clamp((t-14)/6,0,1),lobLift:axis?.lobLift,aim:axis?.yaw??0,pitch,height:.64,reach:.3,ammo:100,age,time:axis?.spinTime??t,alive:true});
  if(active&&!axis)rig.wheels.forEach((wheel,i)=>{
    wheel.rotation.z=-(rig.root.position.x+([1,-1,-1,1][i])*rig.root.position.z)/.076903;
  });
  return {t,age,pitch,stage:t>=20?3:t>=14?2:t>=7?1:0};
}
