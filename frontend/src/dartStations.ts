import * as THREE from 'three';
import {cloneForTeam} from './teamMaterials';
import type {Arena,Frame,Prematch,TeamId} from './types';

export const STATION_ASSET='/assets/dart-station-rmuc2027.glb';
export const DART_ASSET='/assets/dart-launcher.glb';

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
  const rounds=[1,2,3,4].map(i=>rack.getObjectByName('DartRound'+i)!);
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
    for(let i=0;i<rounds.length;i++)rounds[i].visible=i>=spent;
  }
  return {root,update};
}
