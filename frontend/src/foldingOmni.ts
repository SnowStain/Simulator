import {bindA234Drive} from './a234';
import rm26Assets from './rm26Assets.json';
import {bindFoldingInfantry,type WheelGround} from './foldingInfantry';
import type {Object3D} from 'three';
import {bindTdtLoom,tdtAxes} from './tdt';
import {bindFoldingOmni as bindInfantry} from './rmCad';

// Scene and preview supply the total yaw and the absolute head elevation each frame.
// The two yaw axes are parallel but 30 mm apart. Counter-rotate the head on the 113 mm arm.
// This simulator clearance sequence is also used by physics::muzzle.
export function bindFoldingOmni(asset:Object3D,nationalTrim=false):(progress:number,legs?:number[],hip?:number,fine?:number,dead?:boolean,ground?:WheelGround)=>void {
  if(nationalTrim)return bindFoldingInfantry(asset,true);
  const model=asset.getObjectByName('Chassis')?.userData.rm27;
  if(model==='NJUST'||model==='ORIGIN'||Object.prototype.hasOwnProperty.call(rm26Assets,'/assets/rm27/'+model+'.glb'))return bindFoldingInfantry(asset);
  if(model==='TDT')return bindTdt(asset);
  if(model!=='A234')return bindInfantry(asset);
  const joint=(name:string)=>{
    const node=asset.getObjectByName(name);
    if(!node)throw new Error('Missing A234 joint '+name);
    return node;
  };
  const major=joint('Turret'),minor=joint('SmallYaw'),arm=joint('FoldArm'),head=joint('GunPitch');
  const drive=bindA234Drive(asset);
  return (progress,_legs,_hip,fine=0)=>{
    const lead=Math.min(1,progress*5);
    const total=major.rotation.y;
    minor.rotation.y=fine*(1-lead)-lead*Math.PI/18;
    drive?.(minor.rotation.y);
    major.rotation.y=total-minor.rotation.y;
    arm.rotation.z=-Math.max(0,(progress-.2)/.8)*78*Math.PI/180;
    head.rotation.z-=arm.rotation.z;
  };
}

// NEU TDT. The horizontal rear bay and radar ride the large yaw stage.
// F979 through F991, also used by tdt_roll / tdt_muzzle in physics.rs.
function bindTdt(asset:Object3D){
  const joint=(name:string)=>{
    const o=asset.getObjectByName(name);
    if(!o)throw new Error('Missing TDT joint '+name);
    return o;
  };
  const major=joint('Turret'),roll=joint('Roll'),trim=joint('TrimYaw'),head=joint('GunPitch');
  const drive=asset.getObjectByName('TdtPitchDrive'),output=asset.getObjectByName('TdtPitchOutput');
  const link=asset.getObjectByName('TdtPitchLink');
  const rollInput=asset.getObjectByName('TdtRollInput');
  const flex=bindTdtLoom(asset);
  return (p:number,_legs?:number[],_hip?:number,fine=0)=>{
    const axes=tdtAxes(major.rotation.y,head.rotation.z,p,fine);
    major.rotation.y=axes.major;
    trim.rotation.y=axes.trim;
    flex?.(axes.trim);
    roll.rotation.x=axes.roll;
    if(rollInput)rollInput.rotation.x=axes.roll*rollInput.userData.rollRatio;
    head.rotation.z=axes.pitch;
    if(drive)drive.rotation.z=axes.pitch;
    if(output)output.rotation.z=axes.pitch;
    if(link)link.rotation.z=-axes.pitch;
  };
}
