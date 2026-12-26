import * as THREE from 'three';
import {cloneForTeam,LED_COLORS} from './teamMaterials';
import {createGuidedDart} from './guidedDart';
import {selectDartModel} from './dartScene';
import type {Arena,Frame,Prematch,TeamId} from './types';

export const STATION_ASSET='/assets/dart-station-rmuc2027.glb';
export const DART_ASSET='/assets/dart-launcher.glb';

// Two-over, two-under twill. The small normal variation across each tow
// lets the weave catch the field lights. Mipmaps smooth it at match range.
function carbonFibre(){
  const size=128,ink=new Uint8Array(size*size*4),normal=new Uint8Array(ink.length);
  for(let y=0;y<size;y++)for(let x=0;x<size;x++){
    const u=(x+.5)*4/size,v=(y+.5)*4/size;
    const warp=(Math.floor(u)-Math.floor(v)+4)%4<2;
    const phase=((warp?u:v)%1)*Math.PI;
    const shade=Math.round(15+(warp?35:20)*Math.sin(phase)+3*Math.cos(phase*14));
    const slope=Math.round(17*Math.cos(phase)),i=4*(y*size+x);
    ink.set([shade,shade+2,shade+5,255],i);
    normal.set([128+(warp?slope:0),128+(warp?0:slope),255,255],i);
  }
  function tile(data:Uint8Array){
    const t=new THREE.DataTexture(data,size,size);
    t.wrapS=t.wrapT=THREE.RepeatWrapping;
    t.minFilter=THREE.LinearMipmapLinearFilter;t.magFilter=THREE.LinearFilter;
    t.generateMipmaps=true;t.anisotropy=4;t.needsUpdate=true;
    return t;
  }
  const map=tile(ink);
  map.colorSpace=THREE.SRGBColorSpace;
  return new THREE.MeshStandardMaterial({name:'DartCarbonFibre',map,normalMap:tile(normal),roughness:.47,metalness:.12});
}
const carbon=carbonFibre();

// The launcher packs trigger, airframe and fins into one indexed mesh.
// Split the authored linear RGBA8 colours without modifying the GLTF cache.
type RoundParts={body:THREE.BufferGeometry;trigger:THREE.BufferGeometry;fins:THREE.BufferGeometry};
const parts=new WeakMap<THREE.BufferGeometry,RoundParts>();
function finishRound(round:THREE.Mesh,team:TeamId){
  const source=round.geometry;
  let split=parts.get(source);
  if(!split){
    const c=source.attributes.color.array,ix=source.index!.array;
    const body:number[]=[],trigger:number[]=[],fins:number[]=[];
    for(let i=0;i<ix.length;i+=3){
      const j=ix[i]*4;
      const out=c[j]===2&&c[j+1]===2&&c[j+2]===4&&c[j+3]===255?trigger:
        c[j]===149&&c[j+1]===23&&c[j+2]===1&&c[j+3]===255?fins:body;
      out.push(ix[i],ix[i+1],ix[i+2]);
    }
    const part=(index:number[])=>{
      const g=new THREE.BufferGeometry();
      for(const key of Object.keys(source.attributes))g.setAttribute(key,source.attributes[key]);
      return g.setIndex(index);
    };
    split={body:part(body),trigger:part(trigger),fins:part(fins)};
    // The two crossed sheets lie at ±45° in YZ. Use signed span and
    // distance along the shaft so the fibres stay fixed to both sheets.
    const p=source.attributes.position,uv=new THREE.BufferAttribute(new Float32Array(2*p.count),2);
    for(const i of fins)uv.setXY(i,p.getX(i)/.009,p.getY(i)*Math.SQRT2/.009);
    split.fins.setAttribute('uv',uv);
    parts.set(source,split);
  }
  round.geometry=split.body;
  const led=new THREE.Mesh(split.trigger,new THREE.MeshStandardMaterial({
    color:LED_COLORS[team],emissive:LED_COLORS[team],emissiveIntensity:.56,
    metalness:.12,roughness:.44,toneMapped:false,
  }));
  led.name='DartTrigger';
  const tail=new THREE.Mesh(split.fins,carbon);
  tail.name='DartTailFins';
  round.add(led,tail);
  return led.material;
}

// DartRound1 in dart-launcher.glb. Its bevel is sloped relative to the
// shaft, so align the centre of the front lip with the centre of the fins.
const tip=new THREE.Vector3(.11319704,-.02601793,-.00096889);
const finCentre=new THREE.Vector3(-.10115193,.00376418,.00094432);
const align=new THREE.Quaternion().setFromUnitVectors(tip.clone().sub(finCentre).normalize(),new THREE.Vector3(0,1,0));
function dartSlot(model:THREE.Mesh,team:TeamId){
  const slot=new THREE.Group();
  slot.name=model.name;
  model.name='FixedDart';
  const trigger=finishRound(model,team);
  model.quaternion.copy(align);
  model.position.copy(tip).negate().applyQuaternion(align);
  const guided=createGuidedDart(carbon,trigger);
  guided.visible=false;
  slot.add(model,guided);
  return slot;
}

export function createDartFleet(launcher:THREE.Object3D){
  const fleet=new THREE.Group();
  const round=launcher.getObjectByName('DartRound1') as THREE.Mesh;
  for(let i=0;i<8;i++){
    const slot=dartSlot(round.clone(),'red');
    slot.name='DartFlight'+i;
    slot.visible=false;
    fleet.add(slot);
  }
  return fleet;
}

// Both player field exports include these eight static meshes in the fully
// open pose. Detach them only from the field instance, never the GLTF cache.
export function removeStaticDartStations(map:THREE.Object3D){
  for(const name of [
    'CADDartWell18A','CADDartWell18B','CADDartGuide19A','CADDartGuide19B',
    'CADDartDrive19A','CADDartDrive19B','CADDartMechanism19A','CADDartMechanism19B',
  ])map.getObjectByName(name)?.removeFromParent();
}

// RMUC2027_V1.0.0.stp occurrences 28–33 and 42–47. The GLB origin is
// the sliding platform centre, 205 mm above the inclined floor.
const slideX=13.293496,slideZ=6.670947,slideHeight=.205;
const railAngle=15*Math.PI/180;
const closed=new THREE.Vector3(Math.sin(railAngle),-Math.cos(railAngle),0).multiplyScalar(1.2);

export function createDartStation(team:TeamId,station:THREE.Object3D,launcher:THREE.Object3D,arena:Pick<Arena,'height'|'floor_slope_deg'>){
  const sign=team==='red'?1:-1,slope=(arena.floor_slope_deg??0)*Math.PI/180;
  const root=cloneForTeam(station,team);
  root.name='DartStation_'+team;
  root.rotation.set(-slope,team==='red'?0:-Math.PI,0,'YXZ');
  root.position.set(-sign*slideX,(arena.height/2-slideZ)*Math.tan(slope)+slideHeight/Math.cos(slope),-sign*slideZ);
  const gate=root.getObjectByName('StationGate')!;
  const lights=root.getObjectByName('StationIndicators') as THREE.Mesh<THREE.BufferGeometry,THREE.MeshStandardMaterial>;
  lights.material.emissiveIntensity=1;
  lights.material.color.setScalar(0);
  lights.material.metalness=0;
  lights.material.roughness=1;
  const rack=cloneForTeam(launcher);
  rack.name='DartLauncher_'+team;
  root.add(rack);
  const rounds=[1,2,3,4].map(i=>{
    const model=rack.getObjectByName('DartRound'+i) as THREE.Mesh;
    const parent=model.parent!,orientation=model.quaternion.clone(),origin=model.position.clone();
    const slot=dartSlot(model,team);
    slot.quaternion.copy(orientation).multiply(align.clone().invert());
    slot.position.copy(tip).applyQuaternion(orientation).add(origin);
    parent.add(slot);
    return slot;
  });
  gate.position.copy(closed);
  rack.visible=false;
  function update(frame:Frame,previous:Frame|null,alpha:number,check?:Prematch|null){
    const state=frame.darts?.[team],target=state?.gate??0;
    // The lineup also reports self_check. Only cycle during the actual
    // inspection, without spending a match credit or carrying over on skip.
    const lift=check?.stage==='self_check'&&check.lineup===false
      ?Math.max(0,Math.min(1,6-check.remaining,check.remaining))
      :THREE.MathUtils.lerp(previous?.darts?.[team].gate??target,target,THREE.MathUtils.clamp(alpha,0,1));
    gate.position.copy(closed).multiplyScalar(1-lift);
    rack.visible=lift>0;
    const spent=rounds.length-(state?.remaining??rounds.length);
    for(let i=0;i<rounds.length;i++){
      rounds[i].visible=i>=spent;
      selectDartModel(rounds[i],state?.target??'outpost');
    }
  }
  return {root,update};
}
