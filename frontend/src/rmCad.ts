import * as THREE from 'three';

export const BALANCE_CAD = '/assets/rm27/balance.glb';
export const OMNI_CAD = '/assets/robot-2733-spec2027.glb';

type XY = [number, number];
const angle = (a:XY,b:XY) => Math.atan2(b[1]-a[1],b[0]-a[0]);
const distance = (a:XY,b:XY) => Math.hypot(b[0]-a[0],b[1]-a[1]);
const turn = ([x,y]:XY,t:number):XY => [x*Math.cos(t)-y*Math.sin(t),x*Math.sin(t)+y*Math.cos(t)];

// Intersect the two pin circles, preserving the assembly side saved in the CAD.
function linkage(origin:THREE.Vector3,first:THREE.Object3D,second:THREE.Object3D,
                 a:XY,b:XY,c:XY,fromEnd=false){
  const r=distance(a,b),s=distance(b,c),ab=angle(a,b),bc=angle(b,c);
  const side=Math.sign(Math.sin(ab-angle(a,c)));
  return (u:XY,w:XY)=>{
    const d=distance(u,w),h=Math.acos(THREE.MathUtils.clamp((d*d+r*r-s*s)/(2*r*d),-1,1));
    const t=angle(u,w)+side*h;
    const v:XY=[u[0]+r*Math.cos(t),u[1]+r*Math.sin(t)];
    first.position.set(origin.x+u[0],origin.y+u[1],origin.z);
    first.rotation.z=t-ab;
    const anchor=fromEnd?w:v;
    second.position.set(origin.x+anchor[0],origin.y+anchor[1],origin.z);
    second.rotation.z=angle(v,w)-bc;
  };
}

export function bindFoldingOmni(asset:THREE.Object3D):(progress:number)=>void {
  if(asset.getObjectByName('Chassis')?.userData.rm27!=='omni')return ()=>{};
  const get=(name:string)=>{
    const node=asset.getObjectByName(name);
    if(!node)throw new Error('Missing RM27 joint '+name);
    return node;
  };
  const arm=get('FoldArm'),pitch=get('GunPitch'),gun=get('GunPitch_CAD');
  const [motor,crank,drive,carrier,joint,foot]=arm.userData.pins as XY[];
  const height=pitch.position.y;
  const driveOffset:XY=[drive[0],drive[1]-height];
  const pitchLink=linkage(arm.position,get('PitchCrank'),get('PitchCoupler'),motor,crank,drive);
  const antenna=linkage(arm.position,get('AntennaCarrier'),get('AntennaLink'),carrier,joint,foot,true);
  const upper:XY=[0,height],zero:XY=[0,0];
  const a=distance(motor,upper),b=distance(zero,driveOffset),reach=distance(motor,crank)+distance(crank,drive);
  // Tangency of the pitch crank and coupler is the last reachable forward angle.
  const maxRelative=angle(motor,upper)-angle(zero,driveOffset)-Math.acos((reach*reach-a*a-b*b)/(2*a*b));
  const travel:number=arm.userData.travel;
  return progress=>{
    const fold=-THREE.MathUtils.clamp(progress,0,1)*travel;
    arm.rotation.z=fold;
    // Existing controls keep writing the requested world pitch. Compensate at
    // the child mesh so calling this twice at one replay time is idempotent.
    const aim=Math.min(pitch.rotation.z,maxRelative+fold);
    gun.rotation.z=aim-pitch.rotation.z-fold;
    const upperNow=turn(upper,fold),lug=turn(driveOffset,aim);
    pitchLink(turn(motor,fold),[upperNow[0]+lug[0],upperNow[1]+lug[1]]);
    antenna(turn(carrier,fold),foot);
  };
}

