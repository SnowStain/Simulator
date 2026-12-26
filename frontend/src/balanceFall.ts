import * as T from 'three';
import type {Arena,RenderFeed,Robot} from './types';
import {BALANCE_CAD} from './rmCad';
import {poseLegs,type LegRig} from './robotRig';
import {terrainHeight} from './terrain';

const smooth=(x:number)=>x*x*(3-2*x);
const forward=new T.Vector3(1,0,0);
function attitude(r:Robot){
  const q=r.quaternion;
  return q?new T.Quaternion(-q[0],-q[2],-q[1],q[3]).normalize():new T.Quaternion().setFromAxisAngle(new T.Vector3(0,1,0),-r.heading);
}

// Freeze the sign on loss of power. The muzzle can be pointing anywhere.
function direction(r:Robot){
  const v=r.vx*Math.cos(r.heading)+r.vy*Math.sin(r.heading);
  const lean=-forward.clone().applyQuaternion(attitude(r)).y;
  return Math.abs(v)>.12?Math.sign(v):Math.abs(lean)>.025?Math.sign(lean):-1;
}

// Capture physical links before the renderer hides them behind joint batches.
// The batch's local vertices have no joint transforms until the vertex shader.
function bindSupports(asset:T.Object3D,wheels:T.Object3D[]){
  const parts:T.Mesh[]=[];
  asset.traverse(o=>{
    if(!(o instanceof T.Mesh)||o instanceof T.InstancedMesh||o.geometry.hasAttribute('aJoint'))return;
    if(!o.geometry.boundingBox)o.geometry.computeBoundingBox();
    parts.push(o);
  });
  const hull=parts.filter(o=>{
    for(let j:T.Object3D|null=o;j;j=j.parent)if(wheels.includes(j))return false;
    return true;
  });
  const box=new T.Box3(),nearby:Arena['terrain']=[];
  let last=0;
  function support(arena:Arena){
    asset.updateWorldMatrix(true,true);
    const dx=arena.width/2,dz=arena.height/2;
    const slope=Math.tan((arena.floor_slope_deg??(arena.name==='rmuc2026'?1.5:0))*Math.PI/180);
    let lift=-Infinity;
    // The same link usually supports consecutive poses. Check it first and
    // reject whole links whose lowest point cannot touch even the highest
    // ground in their footprint. Only actual vertices determine the lift.
    const start=last;
    for(let k=0;k<parts.length;k++){
      const index=(start+k)%parts.length,o=parts[index],g=o.geometry;
      // A shared LOD may have been prepared before the first bounds pass.
      if(!g.boundingBox)g.computeBoundingBox();
      box.copy(g.boundingBox!).applyMatrix4(o.matrixWorld);
      const left=box.min.x+dx-1e-8,right=box.max.x+dx+1e-8;
      const top=box.min.z+dz-1e-8,bottom=box.max.z+dz+1e-8;
      const floor=(slope>=0?dz-Math.max(0,box.min.z,-box.max.z):dz-Math.max(-box.min.z,box.max.z))*slope;
      let ceiling=floor;
      nearby.length=0;
      for(const t of arena.terrain){
        if(t.x>right||t.x+t.w<left||t.y>bottom||t.y+t.h<top)continue;
        nearby.push(t);
        if(t.plane_m){
          const [a,b,c]=t.plane_m;
          ceiling=Math.max(ceiling,a*(a>0?right:left)+b*(b>0?bottom:top)+c);
        }else if(t.profile_m){
          for(const row of t.profile_m)ceiling=Math.max(ceiling,floor+row[1]);
        }else ceiling=Math.max(ceiling,floor+Math.max(t.base_elevation??0,t.elevation+Math.max(0,t.bump_height??0)));
      }
      if(ceiling-box.min.y<=lift)continue;
      const p=g.attributes.position,m=o.matrixWorld.elements;
      for(let i=0;i<p.count;i++){
        const x=p.getX(i),y=p.getY(i),z=p.getZ(i);
        const h=m[1]*x+m[5]*y+m[9]*z+m[13];
        if(ceiling-h<=lift)continue;
        const u=m[0]*x+m[4]*y+m[8]*z+m[12]+dx,v=m[2]*x+m[6]*y+m[10]*z+m[14]+dz;
        const gap=terrainHeight(arena,u,v,nearby)-h;
        if(gap>lift){lift=gap;last=index;}
      }
    }
    return lift;
  }
  return {support,hull};
}

// Find first hull contact about the actual wheel axis for the loss-of-balance swing.
function contactAngle(asset:T.Object3D,wheels:T.Object3D[],hull:T.Mesh[],sign:number,radius:number){
  asset.updateWorldMatrix(true,true);
  const inv=asset.matrixWorld.clone().invert(),v=new T.Vector3();
  const axle=wheels[0].position.clone().lerp(wheels[1].position,.5);
  let angle=Math.PI/2,sin=1,cos=0;
  const m=new T.Matrix4();
  for(const o of hull){
    m.multiplyMatrices(inv,o.matrixWorld);
    const p=o.geometry.attributes.position;
    for(let i=0;i<p.count;i++){
      v.fromBufferAttribute(p,i).applyMatrix4(m).sub(axle);
      const x=sign*v.x;
      if(x<=radius||v.y*cos-x*sin>=-radius)continue;
      angle=Math.min(angle,Math.atan2(v.y,x)+Math.asin(radius/Math.hypot(x,v.y)));
      sin=Math.sin(angle);cos=Math.cos(angle);
    }
  }
  return -sign*angle;
}

export function bindBalanceFall(url:string,asset:T.Object3D,rig:LegRig|null,wheels:T.Object3D[]){
  const turret=asset.getObjectByName('Turret'),gun=asset.getObjectByName('GunPitch');
  if(url!==BALANCE_CAD||asset.getObjectByName('Chassis')?.userData.rm27!=='balance'||
    rig?.kind!=='serial'||wheels.length!==2||!turret||!gun)return null;
  const axis=new T.Vector3(0,1,0),pivot=new T.Vector3(),pos=new T.Vector3();
  const level=new T.Quaternion(),original=new T.Quaternion();
  const chassis=asset.getObjectByName('Chassis_CAD')!;
  const sole=new T.Box3().setFromObject(chassis,true).min.y;
  const radius=new T.Box3().setFromObject(wheels[0],true).getSize(new T.Vector3()).y/2;
  const {support,hull}=bindSupports(asset,wheels);
  const {hip_height_m:hip,cadRadiusDelta:delta=0}=rig.geometry;
  const lerp=T.MathUtils.lerp;
  const ease=(x:number)=>smooth(T.MathUtils.clamp(x,0,1));
  const powered=(r:Robot)=>r.alive&&r.powered!==false&&(!r.tipped||r.self_righting===true);
  let generation='',lastTime=-Infinity,on=true,startTime=0,angle=0,lastAngle=0;
  let saved:Robot|null=null,prior:Robot|null=null,wheelAngles:number[]=[],settled=false;
  let lengths=[0,0],swing=0,folded=0,minimum=0,maximum=0,riseLegs=[0,0],riseHip=0,riseAngle=0;
  const gunX=gun.position.x;
  const clear=()=>{asset.position.set(0,0,0);asset.quaternion.identity();};
  return (group:T.Group,feed:RenderFeed,r:Robot,old:Robot,alpha:number)=>{
    const frame=feed.frame!,arena=frame.arena;
    const reset=generation!==feed.generation||frame.time<lastTime||frame.time-lastTime>1;
    const span=feed.previous?Math.max(0,frame.time-feed.previous.time):0;
    const time=frame.time+(alpha-1)*span;
    generation=feed.generation;lastTime=frame.time;
    if(reset){clear();on=true;saved=null;prior=null;settled=false;}
    if(!r.quaternion)group.rotation.set(0,-r.heading,0);
    if(powered(r))prior=r;
    if(on!==powered(r)){
      on=powered(r);settled=false;startTime=time;
      if(!on){
        const source=powered(old)?old:prior??r;
        saved={...source,legs:source.legs?.slice()};
        wheelAngles=wheels.map(w=>w.rotation.z);
        original.copy(attitude(source));level.setFromAxisAngle(axis,-source.heading);
        pos.set(r.x-arena.width/2,r.z,r.y-arena.height/2);
        clear();
        const hardware=frame.robot_models?.[String(r.model_slot??r.slot)];
        // Historical frames without hardware retain the original 305 travel limits.
        minimum=hardware?.leg_min_m??.12;
        // With no motor torque the gas spring extends the linkage to its stop.
        // The shorter powered stroke is used only while tucking for recovery.
        maximum=hardware?.leg_max_m??.35;
        folded=Math.acos(T.MathUtils.clamp((hip-sole-radius)/(maximum+delta),-1,1));
        if(!saved.legs)saved.legs=wheels.map(w=>Math.hypot(w.position.x,hip-w.position.y)-delta);
        poseLegs(rig,saved.legs,wheels,saved.hip_angle??0);
        turret.rotation.y=source.heading-source.aim;gun.rotation.z=source.pitch;gun.position.x=gunX;
        angle=contactAngle(asset,wheels,hull,direction(source),radius);
        if(reset&&!powered(old))startTime=time-1;
      }else{
        riseLegs=lengths.slice();riseHip=swing;riseAngle=lastAngle;
      }
    }
    if(!saved)return;
    // Simulation time drives the whole cycle. A pause freezes the displayed phase.
    const elapsed=Math.max(0,time-startTime);
    const finish=ease((elapsed-.34)/.52);
    if(on&&elapsed>=.86){clear();saved=null;return;}
    if(!on){
      group.position.copy(pos);
      const tip=ease(elapsed/.38),land=ease((elapsed-.38)/.45);
      group.quaternion.copy(original).slerp(level,tip);
      turret.rotation.y=saved.heading-saved.aim;gun.rotation.z=saved.pitch;gun.position.x=gunX;
      wheels.forEach((w,i)=>w.rotation.z=wheelAngles[i]);
      if(settled){group.position.copy(pos);poseLegs(rig,lengths,wheels,swing);return;}
      if(!feed.paused||reset||elapsed===0){
        lastAngle=angle*tip*(1-land);
        swing=lerp(saved.hip_angle??0,folded,land);
        lengths=saved.legs!.map(l=>lerp(l,maximum,land));
      }
      settled=land===1&&!feed.paused;
    }else{
      // Never interpolate from the wreck to a new spawn point.
      if(!powered(old)){
        group.position.set(r.x-arena.width/2,r.z,r.y-arena.height/2);
        group.quaternion.copy(attitude(r));
        turret.rotation.y=r.heading-r.aim;gun.rotation.z=r.pitch;
      }
      level.setFromAxisAngle(axis,-r.heading);
      group.quaternion.slerp(level,1-finish);
      // Sweep both axles under the hips first, then release the live extension.
      if(!feed.paused||elapsed===0){
        const tuck=ease(elapsed/.34);
        lastAngle=riseAngle*(1-tuck);
        swing=riseHip*(1-tuck)+(r.hip_angle??0)*finish;
        lengths=riseLegs.map((l,i)=>lerp(lerp(l,minimum,tuck),r.legs?.[i]??minimum,finish));
      }
    }
    poseLegs(rig,lengths,wheels,swing);
    pivot.copy(wheels[0].position).lerp(wheels[1].position,.5);
    asset.rotation.z=lastAngle;
    asset.position.copy(pivot).applyQuaternion(asset.quaternion).negate().add(pivot);
    const lift=support(arena);
    group.position.y+=on&&lift<0?lift*(1-ease((finish-.88)/.12)):lift;
    if(settled)pos.copy(group.position);
  };
}
