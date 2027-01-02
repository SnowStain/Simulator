import * as THREE from 'three';
import type {Frame,MatchEvent,TeamId} from './types';
import {LED_COLORS} from './teamMaterials';

import {dartTargets} from './matchNotices';
export {dartTargets};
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
type Flight={origin?:Point;position:Point;direction?:Point;target:DartTarget;fired:number;due:number;aim:number;error:[number,number]};
type SpentDart=Pick<Flight,'fired'|'target'|'position'>&{
  contact:number;quaternion:[number,number,number,number];opacity:number;
};
export type DartState={
  spent?:SpentDart[];
  phase:'closed'|'opening'|'open'|'closing'|'cooldown'|'disabled';
  gate:number;phase_left:number;remaining:number;credits:number;hits:number;
  target:DartTarget;can_switch:boolean;window:number;blocked_until:number;
  offset:number;settled:boolean;flights:Flight[];blind_until:number;
  blind_target?:DartTarget|null;pause_until:number;base_disabled_until:number;outpost_disabled_until:number;
};

// Display timeline only. The referee owns the gate, release and flight times.
// Sampling the match clock lets a pause, replay seek or camera switch recover
// the same load pose without a second client-side queue of fire commands.
export function dartLoad(d:DartState,time:number){
  if(!d.remaining)return 1;
  const f=d.flights?.at(-1);
  // An interception moves the round to spent before the tray has returned.
  // Keep animating on the original 2.2 s flight clock (darts2027.rs FLIGHT).
  let fired=f?.fired??-Infinity;
  for(const spent of d.spent??[])fired=Math.max(fired,spent.fired);
  if(!Number.isFinite(fired))return 1;
  const duration=f&&fired===f.fired&&f.due>fired?f.due-fired:2.2;
  return THREE.MathUtils.clamp((time-fired)/duration,0,1);
}

export type DartFeed=Pick<Flight,'fired'|'due'|'target'>&{
  decision?:MatchEvent;result?:'命中'|'脱靶'|'被拦截'|'未命中';detail?:string;
};

// Keep the same canvas for one game second after the referee's decision.
// A pause holds the still. A lost packet alone never counts as a hit.
export function dartFeeds(team:TeamId,flights:Flight[],events:MatchEvent[],time:number){
  const feeds:DartFeed[]=flights.slice();
  for(let i=events.length-1;i>=0;i--){
    const e=events[i];
    if(e.time==null||e.time>time)continue;
    if(time-e.time>=1)break;
    if(e.team!==team||(e.type!=='dart_hit'&&e.type!=='dart_miss')||e.fired==null||
       !e.target||!Object.hasOwn(dartTargets,e.target)||feeds.some(f=>f.fired===e.fired))continue;
    const hit=e.type==='dart_hit';
    const result=hit?'命中':e.drone?'被拦截':e.reason==='落点偏离'?'脱靶':'未命中';
    const detail=hit&&e.damage!=null?'−'+e.damage+' HP':result==='未命中'?e.reason:undefined;
    feeds.push({fired:e.fired,due:e.time,target:e.target as DartTarget,decision:e,result,detail});
  }
  return feeds.sort((a,b)=>a.fired-b.fired);
}

const axis=new THREE.Vector3(0,1,0),heading=new THREE.Vector3(),prior=new THREE.Vector3();
const currentRotation=new THREE.Quaternion(),previousRotation=new THREE.Quaternion();
function rotation([x,y,z,w]:SpentDart['quaternion'],out:THREE.Quaternion){
  return out.set(-x,-z,-y,w).normalize();
}

// The launcher and other shots share the carbon weave and paint. Each
// slot keeps its own transparent materials and restores the originals on reuse.
type Fade={parts:{mesh:THREE.Mesh;original:THREE.Material;copy:THREE.Material}[];copies:THREE.Material[];active:boolean};
const fades=new WeakMap<THREE.Object3D,Fade>();
function fadeFor(slot:THREE.Object3D){
  let fade=fades.get(slot);
  if(!fade){
    const parts:Fade['parts']=[],copies=new Map<THREE.Material,THREE.Material>();
    slot.traverse(mesh=>{
      if(!(mesh instanceof THREE.Mesh))return;
      const original=mesh.material;
      let copy=copies.get(original);
      if(!copy){
        copy=original.clone() as THREE.Material;
        copy.transparent=true;
        copy.depthWrite=false;
        copies.set(original,copy);
      }
      parts.push({mesh,original,copy});
    });
    fade={parts,copies:[...copies.values()],active:false};
    fades.set(slot,fade);
  }
  return fade;
}

// Every slot has the same geometry and shader variants. Compile one complete
// round against the live court lights, including the normally hidden fins and
// the transparent impact materials. Never change a live slot or render a
// dummy shot. The proxies borrow the actual geometry and material references.
export function dartShaderVariants(fleet:THREE.Group,renderer?:Pick<THREE.WebGLRenderer,'initTexture'>){
  const variants=new THREE.Group();
  const textures=new Set<THREE.Texture>();
  for(const {mesh,original,copy} of fadeFor(fleet.children[0]).parts){
    variants.add(new THREE.Mesh(mesh.geometry,[original,copy]));
    if(renderer&&original instanceof THREE.MeshStandardMaterial){
      if(original.map)textures.add(original.map);
      if(original.normalMap)textures.add(original.normalMap);
    }
  }
  // The rack and flights share the carbon weave. Compile alone leaves
  // texture allocation and mipmap generation until the first open gate.
  if(renderer)for(const texture of textures)renderer.initTexture(texture);
  return variants;
}

function opacityFor(slot:THREE.Object3D,opacity:number){
  const active=opacity<1;
  const fade=active?fadeFor(slot):fades.get(slot);
  if(!fade)return;
  if(active!==fade.active){
    for(const p of fade.parts)p.mesh.material=active?p.copy:p.original;
    // Restore each separately sorted wing for the transparent impact pass.
    const guided=slot.getObjectByName('GuidedDart');
    if(guided)for(const part of guided.children){
      if(part.name==='GuidedWing'||part.name==='GuidedFuselage')part.visible=active;
      if(part.name==='GuidedCarbonBatch'||part.name==='GuidedPaintBatch')part.visible=!active;
    }
    fade.active=active;
  }
  if(active)for(const material of fade.copies)material.opacity=opacity;
}

export function disposeDartFades(fleet:THREE.Group){
  for(const slot of fleet.children){
    const fade=fades.get(slot);
    if(!fade)continue;
    opacityFor(slot,1);
    for(const material of fade.copies)material.dispose();
    fades.delete(slot);
  }
}

export function updateDartFlights(fleet:THREE.Group,frame:Frame,previous:Frame|null,alpha:number,
  monitor?:import('./dartCamera').DartCamera){
  const t=THREE.MathUtils.clamp(alpha,0,1);
  let count=0;
  function pose(team:TeamId,target:DartTarget,point:Point,old?:Pick<Flight,'position'|'direction'>,direction?:Point,opacity=1){
    const body=fleet.children[count++];
    opacityFor(body,opacity);
    const model=selectDartModel(body,target);
    // Slots are reused when a shot lands, including across teams.
    const trigger=model?.getObjectByName('DartTrigger');
    if(trigger instanceof THREE.Mesh){
      trigger.material.color.set(LED_COLORS[team]);
      trigger.material.emissive.copy(trigger.material.color);
    }
    const [x,y,z]=point,[px,py,pz]=old?.position??point;
    body.visible=true;
    body.position.set(px+(x-px)*t-frame.court.width/2,pz+(z-pz)*t,py+(y-py)*t-frame.court.height/2);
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
      let old:Pick<Flight,'position'|'direction'>|undefined=was?.find(p=>p.fired===f.fired);
      // The first snapshot is already a step downrange. Use the launch
      // datum from Engine::dart_arc only on the actual launch tick.
      if(!old&&f.origin&&frame.events.some(e=>e.type==='dart_launch'&&e.team===team&&e.time===f.fired)){
        old={position:f.origin};
      }
      const tip=pose(team,f.target,f.position,old,f.direction);
      // Preserve the mounted roll at handoff. A direction vector alone
      // cannot keep the two hooks pointing down into the carriage slots.
      const seated=tip.userData.seated as THREE.Quaternion|undefined;
      if(seated&&f.origin){
        const distance=Math.hypot(tip.position.x+frame.court.width/2-f.origin[0],
          tip.position.z+frame.court.height/2-f.origin[1],tip.position.y-f.origin[2]);
        // Ease out of the launch roll after clearing the rail. Rapier
        // initializes the free body with this same nose-axis rotation.
        if(distance<2){
          const slope=(frame.court.floor_slope_deg??0)*Math.PI/180;
          const mount=new THREE.Quaternion().setFromEuler(new THREE.Euler(-slope,team==='red'?0:-Math.PI,0,'YXZ')).multiply(seated);
          const turn=new THREE.Quaternion().setFromUnitVectors(axis.clone().applyQuaternion(mount),heading);
          const free=tip.quaternion.clone();
          tip.quaternion.copy(mount).slerp(turn.multiply(mount),THREE.MathUtils.smoothstep(distance,.4105676308700983,.735));
          tip.quaternion.slerp(free,THREE.MathUtils.smoothstep(distance,.735,2));
        }
      }
      if(monitor?.team===team)monitor.track(f.fired,tip.position,heading);
    }
    const spent=frame.darts?.[team].spent;
    for(const dart of spent??[]){
      const old=previous?.darts?.[team].spent?.find(p=>p.fired===dart.fired);
      const flight=old?undefined:was?.find(p=>p.fired===dart.fired);
      const opacity=THREE.MathUtils.lerp(old?.opacity??(flight?1:dart.opacity),dart.opacity,t);
      const body=pose(team,dart.target,dart.position,old??flight,undefined,opacity);
      const end=rotation(dart.quaternion,currentRotation);
      if(old)body.quaternion.copy(rotation(old.quaternion,previousRotation)).slerp(end,t);
      else if(flight?.direction){
        const [x,y,z]=flight.direction;
        body.quaternion.setFromUnitVectors(axis,heading.set(x,z,y).normalize()).slerp(end,t);
      }else body.quaternion.copy(end);
      if(!old&&monitor?.team===team){
        const event=frame.events.find(e=>e.team===team&&e.fired===dart.fired&&(e.type==='dart_hit'||e.type==='dart_miss'));
        if(event)monitor.finish(event,body);
      }
    }
    // Replays recorded before the rigid body handoff only have a decision.
    if(was?.length)for(const e of frame.events){
      if(e.team!==team||(e.type!=='dart_hit'&&e.type!=='dart_miss')||e.x==null||e.y==null||e.z==null)continue;
      const old=was.find(p=>p.fired===e.fired);
      if(!old||spent?.some(d=>d.fired===e.fired))continue;
      const body=pose(team,old.target,[e.x,e.y,e.z],old);
      if(monitor?.team===team)monitor.finish(e,body);
    }
  }
  for(;count<fleet.children.length;count++)fleet.children[count].visible=false;
}
