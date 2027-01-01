import * as T from 'three';
import type {Court,RenderFeed,Robot} from './types';
import {BALANCE_CAD,BALANCE_THREE} from './rmCad';
import {legRig,poseLegs,type LegRig} from './robotRig';
import {terrainHeight} from './terrain';

const smooth=(x:number)=>x*x*(3-2*x);
const forward=new T.Vector3(1,0,0);

// Keep the render indices untouched. Group spatial neighbours in a private
// contact buffer so that a single low point doesn't flag an entire CAD part.
type PatchBounds={xyz:Float32Array;bounds:Float32Array};
const patchCache=new WeakMap<T.BufferGeometry,PatchBounds>();
const patchSize=64;
function contactPatches(g:T.BufferGeometry){
  let cached=patchCache.get(g);
  if(cached)return cached;
  const src=g.attributes.position;
  const xyz=new Float32Array(src.count*3),bounds=new Float32Array(6*Math.ceil(src.count/patchSize));
  if(src.count>=512){
    const {min,max}=g.boundingBox!;
    const sx=15.99999/(max.x-min.x||1),sy=15.99999/(max.y-min.y||1),sz=15.99999/(max.z-min.z||1);
    const offsets=new Uint32Array(4096),cells=new Uint16Array(src.count);
    for(let i=0;i<src.count;i++){
      const cell=((src.getX(i)-min.x)*sx|0)|(((src.getY(i)-min.y)*sy|0)<<4)|(((src.getZ(i)-min.z)*sz|0)<<8);
      cells[i]=cell;offsets[cell]++;
    }
    for(let i=0,sum=0;i<offsets.length;i++){
      const count=offsets[i];offsets[i]=sum;sum+=count;
    }
    for(let i=0;i<src.count;i++){
      const k=3*offsets[cells[i]]++;
      xyz[k]=src.getX(i);xyz[k+1]=src.getY(i);xyz[k+2]=src.getZ(i);
    }
  }else for(let i=0;i<src.count;i++){
    xyz[3*i]=src.getX(i);xyz[3*i+1]=src.getY(i);xyz[3*i+2]=src.getZ(i);
  }
  for(let i=0;i<src.count;i++){
    const b=6*Math.floor(i/patchSize);
    for(let k=0;k<3;k++){
      const v=xyz[3*i+k];
      if(i%patchSize===0)bounds[b+k]=bounds[b+k+3]=v;
      else{bounds[b+k]=Math.min(bounds[b+k],v);bounds[b+k+3]=Math.max(bounds[b+k+3],v);}
    }
  }
  cached={xyz,bounds};patchCache.set(g,cached);return cached;
}

// Contact solver snapshots are 3D. While rolling over, the interpolated
// gun, knee or tyre can enter the ground between two valid contacts.
function bindRollSupport(asset:T.Object3D,parts:T.Mesh[]){
  // Cache at rig binding so the first fall has no full-model vertex walk.
  const links=parts.map(mesh=>({mesh,...contactPatches(mesh.geometry)}));
  const box=new T.Box3(),nearby:Court['terrain']=[],planes:Court['terrain']=[];
  let last=0;
  return (court:Court,group:T.Group)=>{
    asset.updateWorldMatrix(true,true);
    const dy=court.height/2,dx=court.width/2;
    const slope=Math.tan((court.floor_slope_deg??0)*Math.PI/180);
    const base=terrainHeight(court,group.position.x+dx,group.position.z+dy);
    const flat=!court.terrain.length&&!slope;
    const top=flat?base:base+Math.abs(slope)+.02;
    let lift=0;
    const start=last;
    for(let i=0;i<links.length;i++){
      const index=(start+i)%links.length;
      const {mesh,xyz,bounds}=links[index];
      const m=mesh.matrixWorld.elements;
      box.copy(mesh.geometry.boundingBox!).applyMatrix4(mesh.matrixWorld);
      if(box.min.y+lift>=top)continue;
      const x=m[1],y=m[5],z=m[9];
      const ix=x<0?3:0,iy=y<0?4:1,iz=z<0?5:2;
      // Never project the top of an adjacent plinth onto a lower vehicle.
      // The whole link shares a conservative footprint. Reject disjoint
      // platforms once, keeping the original order and exact vertex tests.
      nearby.length=0;
      const left=box.min.x+dx-1e-7,right=box.max.x+dx+1e-7;
      const front=box.min.z+dy-1e-7,back=box.max.z+dy+1e-7;
      for(const t of court.terrain){
        if(t.x<=right&&t.x+t.w>=left&&t.y<=back&&t.y+t.h>=front)nearby.push(t);
      }
      // On the bare mat its highest point lies at the ridge or one of the
      // two ends. Retain the legacy implicit floor angle for older replays.
      const bare=!nearby.length&&(court.floor_slope_deg!=null||court.name!=='rmuc2026');
      const high=slope>=0?Math.min(dy,back,court.height-front):Math.min(front,court.height-back);
      // On ramps and decks bound the plane over the intersection, even
      // for polygons. Always run the original exact polygon test below.
      let upper=high*slope;
      planes.length=0;
      let planar=true;
      for(const t of nearby){
        if(!t.plane_m){upper=top;planar=false;break;}
        const [a,b,c]=t.plane_m;
        const tx=a>0?Math.min(right,t.x+t.w):Math.max(left,t.x);
        const ty=b>0?Math.min(back,t.y+t.h):Math.max(front,t.y);
        const lowX=a>0?Math.max(left,t.x):Math.min(right,t.x+t.w);
        const lowY=b>0?Math.max(front,t.y):Math.min(back,t.y+t.h);
        if(a*lowX+b*lowY+c-1e-7*(Math.abs(a)+Math.abs(b))>top)continue;
        planes.push(t);
        upper=Math.max(upper,a*tx+b*ty+c+1e-7*(Math.abs(a)+Math.abs(b)));
      }
      const implicit=court.floor_slope_deg==null&&court.name==='rmuc2026';
      const ceiling=(implicit?top:Math.min(top,upper+1e-8))-m[13];
      const before=lift;
      for(let b=0,j=0;b<bounds.length;b+=6,j+=3*patchSize){
        if(x*bounds[b+ix]+y*bounds[b+iy]+z*bounds[b+iz]+lift>=ceiling)continue;
        const end=Math.min(xyz.length,j+3*patchSize);
        for(let k=j;k<end;k+=3){
          const a=xyz[k],c=xyz[k+1],e=xyz[k+2],h=x*a+y*c+z*e;
          if(h+lift>=ceiling)continue;
          if(flat){lift=ceiling-h;continue;}
          const v=m[2]*a+m[6]*c+m[10]*e+m[14]+dy;
          const plane=Math.min(v,court.height-v)*slope;
          const u=m[0]*a+m[4]*c+m[8]*e+m[12]+dx;
          // Only a surface in (current support, top] can improve the
          // result. Keep all overlapping polygons for the final height
          // query, since a higher polygon can still mask a lower one.
          if(planar&&!implicit&&plane-h-m[13]<=lift){
            let possible=false;
            for(let j=0;j<planes.length;j++){
              const p=planes[j].plane_m!;
              const height=p[0]*u+p[1]*v+p[2];
              if(height<=top+1e-9&&height-h-m[13]>lift-1e-9){possible=true;break;}
            }
            if(!possible)continue;
          }
          const floor=bare||planar&&!planes.length&&!implicit?plane:terrainHeight(court,u,v,nearby);
          lift=Math.max(lift,(floor<=top?floor:plane)-h-m[13]);
        }
      }
      if(lift>before)last=index;
    }
    return lift;
  };
}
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
  const box=new T.Box3(),nearby:Court['terrain']=[];
  let last=0;
  function support(court:Court){
    asset.updateWorldMatrix(true,true);
    const dx=court.width/2,dz=court.height/2;
    const slope=Math.tan((court.floor_slope_deg??(court.name==='rmuc2026'?1.5:0))*Math.PI/180);
    let lift=-Infinity;
    // The same link usually supports consecutive poses. Check it first and
    // reject whole links whose lowest point cannot touch even the highest
    // ground in their footprint. Only actual vertices determine the lift.
    const start=last,links=parts;
    for(let k=0;k<links.length;k++){
      const index=(start+k)%links.length,o=links[index],g=o.geometry;
      // A shared LOD may have been prepared before the first bounds pass.
      if(!g.boundingBox)g.computeBoundingBox();
      box.copy(g.boundingBox!).applyMatrix4(o.matrixWorld);
      const left=box.min.x+dx-1e-8,right=box.max.x+dx+1e-8;
      const top=box.min.z+dz-1e-8,bottom=box.max.z+dz+1e-8;
      const floor=(slope>=0?dz-Math.max(0,box.min.z,-box.max.z):dz-Math.max(-box.min.z,box.max.z))*slope;
      let ceiling=floor;
      nearby.length=0;
      for(const t of court.terrain){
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
        const gap=terrainHeight(court,u,v,nearby)-h;
        if(gap>lift){lift=gap;last=index;}
      }
    }
    return lift;
  }
  return {support,hull,rollSupport:bindRollSupport(asset,parts)};
}

// Rapier already resolves the rigid deck against walls. Correct only the
// small caster penetration left by the solver and snapshot interpolation.
// A high tread beside the armour is not a floor under the entire robot.
function bindCasterSupport(deck:T.Object3D,origin:boolean){
  const radius=origin?.017:.015,centres:T.Vector3[]=[],p=new T.Vector3();
  const plates:T.Vector3[]=[];
  if(origin){
    for(const name of ['FrontLeftCaster','FrontRightCaster','RearLeftCaster','RearRightCaster']){
      centres.push(deck.getObjectByName(name)!.position);
    }
  }else{
    // Side falls rest on the rigid armour. Capture the contact corners in
    // deck coordinates before the render batches hide the source meshes.
    for(const name of ['ArmorMount_0','ArmorMount_1','ArmorMount_2','ArmorMount_3']){
      const mount=deck.getObjectByName(name)!;
      mount.updateMatrix();
      for(const y of [-.0625,.0625])for(const z of [-.0675,.0675]){
        plates.push(new T.Vector3(0,y,z).applyMatrix4(mount.matrix));
      }
    }
    // Same roller shafts as PhysicsWorld::leg_hull with the hips released.
    for(const side of [-1,1]){
      for(const x of [-.03,.03])centres.push(new T.Vector3(x,.152,side*.096));
      for(const x of [-.2575,.2575])centres.push(new T.Vector3(x,.184,side*.1355));
      centres.push(new T.Vector3(.11871,.16489,side*.097),new T.Vector3(.15345,.16915,side*.097));
    }
  }
  return (court:Court,sideFall=false)=>{
    deck.updateWorldMatrix(true,false);
    let lift=0;
    for(const centre of centres){
      p.copy(centre).applyMatrix4(deck.matrixWorld);
      const floor=terrainHeight(court,p.x+court.width/2,p.z+court.height/2);
      if(floor<=p.y)lift=Math.max(lift,floor+radius-p.y);
    }
    if(sideFall){
      // Project only onto the continuous field floor. Rapier handles the
      // vertical faces and elevated decks, including the tunnel entrance.
      const slope=Math.tan((court.floor_slope_deg??0)*Math.PI/180);
      for(const corner of plates){
        p.copy(corner).applyMatrix4(deck.matrixWorld);
        lift=Math.max(lift,(court.height/2-Math.abs(p.z))*slope-p.y);
      }
    }
    return lift;
  };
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

export function bindBalanceFall(url:string,asset:T.Object3D,legs:LegRig|null,wheels:T.Object3D[]){
  const turret=asset.getObjectByName('Turret'),gun=asset.getObjectByName('GunPitch');
  const model=asset.getObjectByName('Chassis')?.userData.rm27;
  const origin=model==='ORIGIN';
  if(!origin&&((url!==BALANCE_CAD&&url!==BALANCE_THREE)||model!=='balance'))return null;
  const rig=origin?legRig(asset,asset.getObjectByName('Robot')?.userData.originLeg):legs;
  if(rig?.kind!=='serial'||wheels.length!==2||!turret||!gun)return null;
  const axis=new T.Vector3(0,1,0),pivot=new T.Vector3(),pos=new T.Vector3();
  const level=new T.Quaternion(),original=new T.Quaternion();
  const chassis=asset.getObjectByName('Chassis_CAD')!;
  const sole=origin?0:new T.Box3().setFromObject(chassis,true).min.y;
  const radius=wheels[0].userData.driveTyre?.diameter_mm/2000 ||
    new T.Box3().setFromObject(wheels[0],true).getSize(new T.Vector3()).y/2;
  const {support,hull,rollSupport}=bindSupports(asset,wheels);
  const casterSupport=bindCasterSupport(asset.getObjectByName('Chassis')!,origin);
  const {hip_height_m:hip,cadRadiusDelta:delta=0}=rig.geometry;
  const releasedLengths=[0,0],angles=[0,0],hub=new T.Vector3();
  const lerp=T.MathUtils.lerp;
  const ease=(x:number)=>smooth(T.MathUtils.clamp(x,0,1));
  const powered=(r:Robot)=>r.alive&&r.powered!==false&&(!r.tipped||r.self_righting===true);
  let generation='',lastTime=-Infinity,on=true,startTime=0,angle=0,lastAngle=0;
  let saved:Robot|null=null,prior:Robot|null=null,wheelAngles:number[]=[],settled=false;
  let lengths=[0,0],swing=0,folded=0,minimum=0,maximum=0,riseLegs=[0,0],riseHip=0,riseAngle=0;
  const gunX=gun.position.x;
  const clear=()=>{asset.position.set(0,0,0);asset.quaternion.identity();};
  return (group:T.Group,feed:RenderFeed,r:Robot,old:Robot,alpha:number)=>{
    const frame=feed.frame!,court=frame.court;
    const reset=generation!==feed.generation||frame.time<lastTime||frame.time-lastTime>1;
    const span=feed.previous?Math.max(0,frame.time-feed.previous.time):0;
    const time=frame.time+(alpha-1)*span;
    generation=feed.generation;lastTime=frame.time;
    if(reset){clear();on=true;saved=null;prior=null;settled=false;}
    const tilted=group.quaternion.x**2+group.quaternion.z**2>.005;
    if((!r.alive||r.powered===false)&&r.quaternion){
      // Only the rigid parts can move the body. Linear interpolation of
      // stroke and hip angle between two contacts cuts across the rolling
      // arc. Resolve that error at the free hip, including the folded deck.
      const lift=casterSupport(court);
      if(origin)wheels[0].parent!.updateWorldMatrix(false,false);
      group.position.y+=lift;
      for(let k=0;k<2;k++){
        const wheel=wheels[1-k],{x,y,z}=wheel.position;
        const matrix=wheel.parent!.matrixWorld,m=matrix.elements;
        const reach=Math.hypot(x,hip-y),scale=Math.hypot(m[1],m[5]);
        releasedLengths[k]=reach-delta;
        const angle=Math.atan2(-x,hip-y);
        angles[k]=angle;
        if(scale<1e-6||reach<1e-6)continue;
        hub.copy(wheel.position).applyMatrix4(matrix);
        const floor=terrainHeight(court,hub.x+court.width/2,hub.z+court.height/2);
        const gap=hub.y+lift-floor-radius;
        // Older 305 snapshots included a 40 mm extension along the leg.
        const allowance=origin?0:.04*Math.abs(m[1]*Math.sin(angle)+m[5]*Math.cos(angle));
        if(gap>=0&&(!r.grounded||gap>.01+allowance))continue;
        const drop=m[5]*hip+m[9]*z+m[13]+lift-floor-radius;
        const vertical=Math.atan2(m[1],m[5]);
        angles[k]=vertical+Math.acos(T.MathUtils.clamp(drop/(reach*scale),-1,1));
      }
      poseLegs(rig,releasedLengths,wheels,angles);
      if(tilted)group.position.y+=rollSupport(court,group);
      return;
    }
    if(r.quaternion&&(tilted||r.self_righting||old.self_righting)){
      group.position.y+=rollSupport(court,group);
    }
    if(origin)return;
    if(r.quaternion){
      // Live physics and current replays already contain the entire tip and
      // recovery. A second wheel-pivot animation froze the head, discarded
      // roll and snapped back to the advancing simulation on power return.
      // Keep the interpolated chassis, neck, gun and legs in one transform.
      // Only resolve CAD penetration, translating the whole robot together.
      if(saved){clear();saved=null;on=true;}
      if(!powered(r)||!powered(old)||r.self_righting||old.self_righting){
        group.position.y+=casterSupport(court,true);
      }
      return;
    }
    // Early recordings without a rigid-body orientation need the visual swing.
    group.rotation.set(0,-r.heading,0);
    if(powered(r))prior=r;
    if(on!==powered(r)){
      on=powered(r);settled=false;startTime=time;
      if(!on){
        const source=powered(old)?old:prior??r;
        saved={...source,legs:source.legs?.slice()};
        wheelAngles=wheels.map(w=>w.rotation.z);
        original.copy(attitude(source));level.setFromAxisAngle(axis,-source.heading);
        pos.set(r.x-court.width/2,r.z,r.y-court.height/2);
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
        group.position.set(r.x-court.width/2,r.z,r.y-court.height/2);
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
    const lift=support(court);
    group.position.y+=on&&lift<0?lift*(1-ease((finish-.88)/.12)):lift;
    if(settled)pos.copy(group.position);
  };
}
