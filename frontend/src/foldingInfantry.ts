import {bindInfantryPitch} from './infantryPitch';
import {Quaternion,Vector3,type Object3D} from 'three';
import {legRig,poseLegs} from './robotRig';
import {terrainHeight} from './terrain';
import type {Court,Robot} from './types';

export type WheelGround={court:Court;position:Vector3;rotation:Quaternion;old:Robot;now:Robot;alpha?:number};

// Chassis position is cubic between packets, leg lengths are linear. Resolve
// the small difference in the leg linkage, without moving the hull or camera.
// 3.0 tyre profile, from the axial section of the supplied solid.
const tread=[-60,-30,0,30,60].map(degrees=>{
  const a=degrees*Math.PI/180;
  return [Math.sin(a),Math.cos(a)];
});
const shoulders=[-.0125,-.00422,.00422,.0125];
function treadRise(ground:WheelGround,hub:Vector3,side:number,sample:Vector3){
  const {court,rotation,position,old,now}=ground;
  const up=1-2*(rotation.x**2+rotation.z**2);
  if(up<.8||now.self_righting)return 0;
  let rise=-Infinity;
  // Include the vertical support of the rotated tyre. At a lip the
  // lowest point moves between the fixed samples as the deck pitches.
  const forwardY=2*(rotation.x*rotation.y+rotation.z*rotation.w);
  const plane=Math.hypot(forwardY,up);
  for(let i=0;i<=tread.length;i++){
    const sn=i<tread.length?tread[i][0]:-forwardY/plane;
    const cs=i<tread.length?tread[i][1]:up/plane;
    for(const dz of shoulders){
      const radius=Math.abs(dz)>.01?.058:.061,dx=radius*sn,depth=radius*cs;
      sample.set(hub.x+dx,hub.y-depth,hub.z+dz).applyQuaternion(rotation).add(position);
      const surface=terrainHeight(court,sample.x+court.width/2,sample.z+court.height/2);
      const d=surface-sample.y;
      // An uncompressed first snapshot can put the axle below the chassis
      // ground datum. Still reject risers above both the axle and that datum.
      if(d<=depth||surface<=position.y)rise=Math.max(rise,d);
    }
  }
  // Never pull an airborne or tucked wheel down onto the next tread.
  const planted=(old.wheel_loads_n?.[side]??0)>0&&(now.wheel_loads_n?.[side]??0)>0;
  if(rise<0&&(!planted||rise<-.01))return 0;
  return rise/up;
}

// Same samples used for the simulation envelope in folding_infantry.rs.
// Keep the original CAD frame for the six driven links on each ORIGIN leg.
export function bindFoldingInfantry(asset:Object3D,nationalTrim=false){
  const joint=(name:string)=>{
    const o=asset.getObjectByName(name);
    if(!o)throw Error('Missing folding infantry joint '+name);
    return o;
  };
  const deck=joint('Chassis'),yaw=joint('Turret'),head=joint('GunPitch');
  const syncPitch=bindInfantryPitch(yaw,head);
  const level=asset.getObjectByName('UW01Level');
  const yawMotor=asset.getObjectByName('YawMotorPulley');
  const minor=nationalTrim?joint('PitchMount'):asset.getObjectByName('SmallYaw');
  const regional=asset.getObjectByName('TaurusComputer')&&asset.getObjectByName('UwbCoupler');
  const lift=regional?{arm:joint('ElevationLink'),crank:joint('TaurusLiftCrank'),rod:joint('TaurusLiftRod')}:null;
  const pitchCrank=asset.getObjectByName('TaurusPitchCrank');
  const pitchRod=pitchCrank?joint('TaurusPitchRod'):undefined;
  const tracks=(deck.userData.foldTracks as [string,number[]][]).map(([name,keys])=>({node:joint(name),keys}));
  // The exported DreamChaser thread pitch is 132 mm per 56 turns.
  const screw=asset.getObjectByName('LiftScrew'),rearScrew=asset.getObjectByName('RearLiftScrew');
  const table=screw?joint('LiftTable'):undefined;
  const top=tracks.find(track=>track.node===table)?.keys[1];
  const count=tracks[0].keys.length/7-1,delta=new Quaternion();
  const path=deck.userData.legPath as number[]|undefined;
  const cad=path?joint('Robot'):undefined;
  const data=cad?.userData.originLeg;
  const rig=cad?legRig(asset,data):null;
  const wheels=cad?[joint('Wheel_0'),joint('Wheel_1')]:[],lengths=[0,0];
  const angles=[0,0],hub=new Vector3(),sample=new Vector3();
  return (progress:number,legs?:number[],hip=0,fine?:number,dead=false,ground?:WheelGround)=>{
    const t=Math.max(0,Math.min(1,progress)),u=t*count,i=Math.min(count-1,Math.floor(u)),f=u-i;
    const k=i*7;
    for(const {node,keys} of tracks){
      node.position.set(keys[k]+(keys[k+7]-keys[k])*f,keys[k+1]+(keys[k+8]-keys[k+1])*f,keys[k+2]+(keys[k+9]-keys[k+2])*f);
      if(!node.name.startsWith('Wheel_'))node.quaternion.fromArray(keys,k+3).slerp(delta.fromArray(keys,k+10),f);
    }
    if(screw&&table&&top!==undefined){
      screw.rotation.y=(table.position.y-top)*56*2*Math.PI/.132;
      if(rearScrew)rearScrew.rotation.y=screw.rotation.y;
    }
    // Solve between samples too. Linear interpolation near the extended
    // dead centre would detach the connecting rod from its bearing.
    if(lift){
      const angle=lift.arm.rotation.z;
      const dx=.052-.0648207432*Math.sin(angle),dy=.0648207432*Math.cos(angle)-.0042;
      const r=.04,l=.03986785656,d=Math.hypot(dx,dy);
      const b=Math.atan2(dy,dx)+Math.acos(Math.min(1,(d*d+r*r-l*l)/(2*d*r)));
      lift.crank.rotation.z=b;
      lift.rod.position.set(r*Math.cos(b),r*Math.sin(b),0);
      lift.rod.rotation.z=Math.atan2(dy-lift.rod.position.y,dx-lift.rod.position.x);
    }
    const a=yaw.rotation.y;
    const travel=Math.max(0,1-t/(deck.userData.foldAlignment??1));
    yaw.rotation.y=Math.atan2(Math.sin(a),Math.cos(a))*travel;
    // Equal pitch diameters, open belt. Local +Z of the motor maps to +Y.
    if(yawMotor)yawMotor.rotation.z=yaw.rotation.y;
    // Level the ORIGIN receiver at the end of the bracket in deck coordinates.
    if(level)level.quaternion.copy(yaw.quaternion).invert().multiply(delta.copy(deck.quaternion).invert()).multiply(yaw.quaternion);
    head.rotation.z*=travel;
    syncPitch?.();
    // Upper parallelogram follows live aim. The lower four-bar uses foldTracks.
    if(pitchCrank&&pitchRod){
      pitchCrank.rotation.z=head.rotation.z;
      pitchRod.rotation.z=-head.rotation.z;
    }
    // The forward stage turns around its own, offset pivot. The two angles sum to aim.
    if(minor){
      minor.rotation.y=fine==null?Math.sin(yaw.rotation.y)*Math.PI/18:fine*travel;
      yaw.rotation.y-=minor.rotation.y;
    }
    if(path&&cad&&rig?.kind==='serial'){
      const j=i*2,span=path[j]+(path[j+2]-path[j])*f,swing=path[j+1]+(path[j+3]-path[j+1])*f;
      const rest=path[0]*cad.scale.x;
      for(let side=0;side<2;side++){
        const shift=legs?(legs[side]-rest)/cad.scale.x:0;
        // After release the snapshot contains actual reach and a free hip
        // offset from the stopped deck track, even when fully folded.
        let reach=dead&&legs?legs[side]/cad.scale.x:span+shift*(1-t);
        angles[side]=swing+hip*(dead?1:1-t);
        if(dead&&ground&&(ground.old.powered??ground.old.alive)&&ground.old.legs&&t>0){
          // Blend the last displayed axle, not its standing suspension reading.
          const previous=ground.old.legs[side];
          const shown=span*cad.scale.x+(previous-rest)*(1-t);
          reach+=(shown-previous)*(1-(ground.alpha??1))/cad.scale.x;
        }
        if(ground&&!dead&&legs){
          const dx=-reach*Math.sin(angles[side]),dy=-reach*Math.cos(angles[side]);
          hub.set(dx,rig.geometry.hip_height_m+dy,wheels[1-side].position.z)
            .multiplyScalar(cad.scale.x).add(cad.position).applyQuaternion(deck.quaternion).add(deck.position);
          const lift=treadRise(ground,hub,side,sample)/cad.scale.x;
          if(lift!==0){
            // Rotate the chassis vertical back into the folding deck frame.
            const x=dx+lift*Math.sin(deck.rotation.z),y=dy+lift*Math.cos(deck.rotation.z);
            reach=Math.hypot(x,y);
            angles[side]=Math.atan2(-x,-y);
          }
        }
        lengths[side]=reach-(rig.geometry.cadRadiusDelta??0);
      }
      poseLegs(rig,lengths,wheels,angles);
    }
  };
}
