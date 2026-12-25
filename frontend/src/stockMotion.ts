import * as THREE from 'three';
import {heavyUnit} from './heavyConcept';
import {stockClosure} from './stockGripper';
import {createTechCore} from './techCore';
import type {ArmHardware,Frame,Robot,TeamId} from './types';

const {clamp}=THREE.MathUtils;
const aboutY=new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0,1,0),Math.PI/2);
const samplers:Partial<Record<TeamId,ReturnType<typeof createTechCore>>>={};

export function bindStockArm(root:THREE.Object3D,prefix:string){
  const get=(name:string)=>root.getObjectByName(prefix+name)!;
  const slew=get('ArmSlew');if(!slew)return;
  const roll=get('ArmWristRoll');
  const held=heavyUnit();
  held.rotation.y=Math.PI/2;
  held.visible=false;
  held.name=prefix+'ClampedUnit';
  roll.add(held);
  return {slew,roll,held,lift:get('ArmLift'),reach:get('ArmReach'),stage:get('ArmMastStage'),
    yaw:get('ArmWristYaw'),pitch:get('ArmWristPitch'),jaws:[get('GripperJaw_0'),get('GripperJaw_1')]};
}
type Mast=NonNullable<ReturnType<typeof bindStockArm>>;

export function poseStockArm(m:Mast,hardware:ArmHardware,q:number[]){
  m.slew.position.set(hardware.base_m[0],hardware.base_m[2],hardware.base_m[1]);
  m.slew.rotation.y=-q[0];
  // The exported lift already includes the stowed extension.
  m.lift.position.y=hardware.shoulder_rest_z_m-hardware.base_m[2]+q[1];
  m.stage.position.y=q[1]/2;
  m.reach.position.x=q[2];
  m.yaw.rotation.y=-q[3];m.pitch.rotation.z=-q[4];m.roll.rotation.x=-q[5];
  m.held.position.set(hardware.tool_length_m,0,.075);
  stockClosure(m.jaws,q[6],hardware.jaw_travel_m);
}

// Sample the active pin at the render instant. Interpolate the contacts between
// physics samples only while the wrist is on the unit. Never move the pin or
// pull a distant or unselected arm onto it.
function contact(m:Mast,d:ArmHardware,unit:THREE.Object3D,q:number[]){
  const inverse=m.slew.parent!.getWorldQuaternion(new THREE.Quaternion()).invert();
  const axis=unit.getWorldQuaternion(new THREE.Quaternion());
  const at=m.slew.parent!.worldToLocal(unit.localToWorld(new THREE.Vector3(.075,0,0)));
  const wrist=inverse.multiply(axis).multiply(aboutY.clone().invert());
  at.addScaledVector(new THREE.Vector3(1,0,0).applyQuaternion(wrist),-d.tool_length_m);
  const dx=at.x-m.slew.position.x,dz=at.z-m.slew.position.z;
  const yaw=Math.atan2(dz,dx);
  const e=new THREE.Euler().setFromQuaternion(wrist,'YZX');
  const wrap=(a:number)=>Math.atan2(Math.sin(a),Math.cos(a));
  const goal=[yaw,at.y-d.shoulder_rest_z_m,Math.hypot(dx,dz),wrap(-e.y-yaw),-e.z,-e.x,0];
  if(goal.some((v,i)=>v<d.limits[i][0]||v>d.limits[i][1]))return;
  q.splice(0,7,...goal);
}

export function bindStockMotion(root:THREE.Object3D){
  const arms=['','Aux_'].map(prefix=>bindStockArm(root,prefix));
  const storage=[0,1].map(i=>{
    const node=root.getObjectByName('CarriedUnit_'+i)!;
    const item=heavyUnit();item.rotation.z=Math.PI/2;
    node.clear().add(item);node.visible=false;
    return node;
  });
  function pose(f:Frame,oldFrame:Frame|null,r:Robot,old:Robot,phase:number){
    const t=clamp(phase,0,1);
    const model=f.robot_models?.[String(r.model_slot??r.slot)];
    const core=f.assemblies?.[r.team],pick=r.unit_pickup;
    const working=core&&r.arm_mode==='assembly'&&['moving','inserting'].includes(core.stage);
    let out=0;
    for(const [i,m] of arms.entries()){
      const d=i===0?model?.arm:model?.arm2;
      const now=i===0?r.arm_joints:r.arm2_joints;
      const before=i===0?old.arm_joints:old.arm2_joints;
      if(!m||!d||!now)continue;
      const q=now.map((v,k)=>THREE.MathUtils.lerp(before?.[k]??v,v,t));
      const side=core?.difficulty===4?(r.arm_count===2?i:core.assembly_core??0):0;
      const c=side===0?core:core?.second;
      let carrying=!!(r.alive&&pick?.held&&(pick.arm??0)===i);
      if(working&&c&&(i===0||core.difficulty===4)){
        const target=core.cores[side];
        const near=target?.alignment?.position_error_m<=core.requirements.tip_tolerance_m;
        carrying=!c.inserted&&out<r.carried_units+(pick?.held&&!pick.from_bay?1:0);
        if(c.confirmed)q[6]=1;
        else if(core.stage==='inserting'&&near){
          const team:TeamId=side===0?r.team:r.team==='red'?'blue':'red';
          const sample=samplers[team]??(samplers[team]=createTechCore(team));
          sample.update(f,oldFrame,t);
          contact(m,d,sample.unit,q);
        }else if(c.inserted)q[6]=1;
      }
      if(carrying&&(pick?.from_bay||!pick))out++;
      m.held.visible=carrying;
      poseStockArm(m,d,q);
    }
    storage.forEach((node,i)=>{node.visible=i<r.carried_units-out;});
  }
  return {arms,storage,pose};
}
