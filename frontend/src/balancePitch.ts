import * as THREE from 'three';
import {lodKey} from './robotLod';

// balance.mjs builds the turntable bearing and both upright neck plates in
// the same graphite batch as the rear cover, electronics and camera bridge.
// parts.mjs merges the vertices but retains each part's index order. Keep
// exactly those three whole parts on yaw. A height cut would slice the cover
// where it overlaps the neck. Only split this precise authored topology.
export function bindBalancePitch(root:THREE.Object3D){
  const yaw=root.getObjectByName('Turret'),pitch=root.getObjectByName('GunPitch');
  const upper=root.getObjectByName('Turret_CAD');
  if(!yaw||!pitch||!upper||upper.parent!==yaw||pitch.parent!==yaw)return;
  const matte=upper.getObjectByName('Turret_CAD_1');
  if(!(matte instanceof THREE.Mesh)||lodKey(matte.geometry)!==1137899753)return;
  const source:THREE.BufferGeometry=matte.geometry;
  const index=source.index!;
  // Bearing [0,288), left and right uprights [288,600), [3072,3384).
  const fixed:number[]=[],moving:number[]=[];
  for(let i=0;i<index.count;i++){
    const neck=i<600||(i>=3072&&i<3384);
    (neck?fixed:moving).push(index.getX(i));
  }
  const part=(indices:number[])=>{
    const geometry=new THREE.BufferGeometry();
    for(const [name,attribute] of Object.entries(source.attributes))geometry.setAttribute(name,attribute);
    geometry.setIndex(indices);
    return geometry;
  };
  const neck=matte.clone(false);
  neck.name='BalanceNeck';
  neck.geometry=part(fixed);
  matte.geometry=part(moving);
  upper.add(neck);
  yaw.attach(neck);
  // Preserve the GLB's neutral pose and existing pivot. All rendering paths
  // now use the same GunPitch transform, including recoil and distant LOD.
  pitch.attach(upper);
}
