import * as THREE from 'three';
import type {Frame,TeamId} from './types';
import {LED_COLORS} from './teamMaterials';

export const dartTargets={
  outpost:'前哨站',fixed:'基地固定',random_fixed:'基地随机固定',
  random_moving:'基地随机移动',terminal_moving:'基地末端移动',
} as const;
export type DartTarget=keyof typeof dartTargets;
export const isGuidedDart=(target:DartTarget)=>target==='random_moving'||target==='terminal_moving';
export function selectDartModel(slot:THREE.Object3D,target:DartTarget){
  const name=isGuidedDart(target)?'GuidedDart':'FixedDart';
  let active:THREE.Object3D|undefined;
  for(const model of slot.children){
    if(model.name!=='GuidedDart'&&model.name!=='FixedDart')continue;
    model.visible=model.name===name;
    if(model.visible)active=model;
  }
  return active;
}
export type DartAction={dart_open:DartTarget}|{dart_switch:DartTarget}|{dart_fire:true};
type Point=[number,number,number];
type Flight={position:Point;direction?:Point;target:DartTarget;fired:number;due:number;aim:number;error:[number,number]};
export type DartState={
  phase:'closed'|'opening'|'open'|'closing'|'cooldown'|'disabled';
  gate:number;phase_left:number;remaining:number;credits:number;hits:number;
  target:DartTarget;can_switch:boolean;window:number;blocked_until:number;
  offset:number;settled:boolean;flights:Flight[];blind_until:number;
  pause_until:number;base_disabled_until:number;outpost_disabled_until:number;
};

const axis=new THREE.Vector3(0,1,0),heading=new THREE.Vector3(),prior=new THREE.Vector3();
export function updateDartFlights(fleet:THREE.Group,frame:Frame,previous:Frame|null,alpha:number,
  monitor?:import('./dartCamera').DartCamera){
  const t=THREE.MathUtils.clamp(alpha,0,1);
  let count=0;
  function pose(team:TeamId,target:DartTarget,point:Point,old?:Flight,direction?:Point){
    const body=fleet.children[count++];
    const model=selectDartModel(body,target);
    // Slots are reused when a shot lands, including across teams.
    const trigger=model?.getObjectByName('DartTrigger');
    if(trigger instanceof THREE.Mesh){
      trigger.material.color.set(LED_COLORS[team]);
      trigger.material.emissive.copy(trigger.material.color);
    }
    const [x,y,z]=point,[px,py,pz]=old?.position??point;
    body.visible=true;
    body.position.set(px+(x-px)*t-frame.arena.width/2,pz+(z-pz)*t,py+(y-py)*t-frame.arena.height/2);
    if(direction){
      heading.set(direction[0],direction[2],direction[1]);
      const d=old?.direction;
      if(d)heading.lerp(prior.set(d[0],d[2],d[1]),1-t);
    }else heading.set(x-px,z-pz,y-py);
    if(heading.lengthSq()>0)body.quaternion.setFromUnitVectors(axis,heading.normalize());
    else body.quaternion.identity();
    return body;
  }
  for(const team of ['red','blue'] as const){
    const was=previous?.darts?.[team].flights;
    for(const f of frame.darts?.[team].flights??[]){
      if(!f.position)continue;
      const tip=pose(team,f.target,f.position,was?.find(p=>p.fired===f.fired),f.direction);
      if(monitor?.team===team&&isGuidedDart(f.target))monitor.track(f.fired,tip.position,heading);
    }
    // Scoring removes the flight on the impact tick. Draw the last segment
    // to the recorded contact, even if the carriage has already moved again.
    if(was?.length)for(const e of frame.events){
      if(e.team!==team||(e.type!=='dart_hit'&&e.type!=='dart_miss')||e.x==null||e.y==null||e.z==null)continue;
      const old=was.find(p=>p.fired===e.fired);
      if(old)pose(team,old.target,[e.x,e.y,e.z],old);
    }
  }
  for(;count<fleet.children.length;count++)fleet.children[count].visible=false;
}
