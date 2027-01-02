import {isLeague,SEASON_MAPS} from './types';
import {fillDoglegMagazine,fillFrontMagazine} from './doglegMagazine';
import rm26Assets from './rm26Assets.json';
import {wireUW01} from './uw01Cable';
import {installUW01} from './uw01';
import {prepareLightBar} from './refereeLightBar';
import {withSidePlates} from './sidePlate';
import {BALANCE_CAD,BALANCE_THREE,OMNI_CAD} from './rmCad';
import {bindBalancePitch,splitHeadRollers,install3508} from './balancePitch';
import * as THREE from 'three';
import {useGLTF} from '@react-three/drei';
import {robotAssetUrl} from './heavyConcept';
import {use,useMemo} from 'react';
import type {Frame,Metadata,RobotSkin,TeamId} from './types';
import {batchFlyingBody,batchRigidMeshes} from './rigidMeshes';
import {finishCadRobot,finishRobot} from './robotFinish';
import {robotFinishes} from './teamMaterials';
import {attachRobotOcclusion,preloadRobotOcclusion} from './robotOcclusion';
import {stockTool} from './stockGripper';
import {heavySpeedModule} from './heavySpeedModule';
import {installHik} from './hikCamera';

// Uploaded robot appearances. The asset URL carries the base model's stowed
// envelope and the mesh's forward axis, so any user GLB is turned to face +X, scaled into that envelope and
// stood on the floor; replays render the same way without the registry.
// Server assets carry the fit in the query; local previews (blob: URLs) carry it in the fragment.
export const isCustomAsset=(url:string)=>/[?#]fit=/.test(url);
const TURN:Record<string,number>={'+x':0,'-x':Math.PI,'+z':Math.PI/2,'-z':-Math.PI/2};
const fitted=new WeakMap<THREE.Object3D,Map<string,THREE.Object3D>>();
export function fitCustomModel(scene:THREE.Object3D,url:string){
  let cache=fitted.get(scene);if(!cache){cache=new Map();fitted.set(scene,cache);}
  const hit=cache.get(url);if(hit)return hit;
  const query=new URLSearchParams(url.match(/[?#](fit=.*)$/)?.[1]||''),fit=(query.get('fit')||'.6,.6,.5').split(',').map(Number),turn=TURN[query.get('fwd')||'+x']??0;
  const group=new THREE.Group(),inner=scene.clone(true);inner.rotation.y=turn;group.add(inner);group.updateMatrixWorld(true);
  let box=new THREE.Box3().setFromObject(inner);const size=box.getSize(new THREE.Vector3());
  const scale=Math.min(fit[0]/Math.max(1e-6,size.x),fit[1]/Math.max(1e-6,size.z),(fit[2]||.5)*1.6/Math.max(1e-6,size.y));
  inner.scale.multiplyScalar(Number.isFinite(scale)&&scale>0?scale:1);group.updateMatrixWorld(true);
  box=new THREE.Box3().setFromObject(inner);const center=box.getCenter(new THREE.Vector3());
  inner.position.x-=center.x;inner.position.z-=center.z;inner.position.y-=box.min.y;
  // A floor ring in the team's light colour (materials named Team* are tinted per team) keeps sides readable;
  // its notch marks the simulated forward direction, so uploaders can check the axis and viewers the heading.
  const radius=Math.max(fit[0],fit[1])*.62,glow=new THREE.MeshStandardMaterial({name:'TeamGlowRing',color:'#ffffff',emissive:'#ffffff',emissiveIntensity:1.6,side:THREE.DoubleSide});
  const ring=new THREE.Mesh(new THREE.RingGeometry(radius*.9,radius,48),glow);ring.rotation.x=-Math.PI/2;ring.position.y=.012;group.add(ring);
  const notch=new THREE.Shape([new THREE.Vector2(radius*1.28,0),new THREE.Vector2(radius*1.02,radius*.16),new THREE.Vector2(radius*1.02,-radius*.16)]);
  const arrow=new THREE.Mesh(new THREE.ShapeGeometry(notch),glow);arrow.rotation.x=-Math.PI/2;arrow.position.y=.013;group.add(arrow);
  cache.set(url,group);return group;
}
// useGLTF plus the fitting above for uploaded appearances.
// Drones are flown by the engine, not by their GLTF clips: a hangar of four is otherwise ~55 separate
// parts each (and as many draw calls, twice over with the shadow pass), so their rigid parts are
// merged per material — rotor subgroups keep their own node, so the spin still works.
const DRONE_ASSET=/^\/assets\/drone-/;
export function prepareRobotScene(scene:THREE.Object3D,url:string,animated:boolean){
  if(url===BALANCE_THREE)url=BALANCE_CAD;
  // Both heads use the same chassis, side plates and referee light mounting.
  if(url==='/assets/rm27/robot-2771-three.glb')url='/assets/rm27/robot-2771-spec2027.glb';
  if(!isCustomAsset(url)&&(url.startsWith('/assets/robot-')||url===BALANCE_CAD||url==='/assets/rm27/robot-2771-spec2027.glb'||url==='/assets/base-ch4.glb'||url==='/assets/outpost-ch4.glb'))scene=withSidePlates(scene);
  const robot=prepareLightBar(scene,url,rig=>finishScene(rig,url,animated));
  return installHik(wireUW01(installUW01(robot,url),url),url);
}
function finishScene(scene:THREE.Object3D,url:string,animated:boolean){
  if(url==='/assets/rm27/Taurus3National.glb'||scene.getObjectByName('Chassis')?.userData.rm27==='NJUST'||url==='/assets/rm27/ORIGIN.glb'||Object.prototype.hasOwnProperty.call(rm26Assets,url)){
    if(Object.prototype.hasOwnProperty.call(rm26Assets,url))fillFrontMagazine(scene);
    splitHeadRollers(scene);install3508(scene);
    scene.userData.whiteArmorDigits=true;
    return finishCadRobot(scene);
  }
  if(url==='/assets/rm27/robot-2771-spec2027.glb')fillDoglegMagazine(scene);
  if(url===BALANCE_CAD)bindBalancePitch(scene);
  if(url===BALANCE_CAD||url===OMNI_CAD||['dogleg','A234'].includes(scene.getObjectByName('Chassis')?.userData.rm27)){splitHeadRollers(scene);install3508(scene);}
  if(url===OMNI_CAD||url===BALANCE_CAD||scene.getObjectByName('Chassis')?.userData.rm27==='dogleg'||scene.getObjectByName('Chassis')?.userData.rm27==='A234'||scene.getObjectByName('Chassis')?.userData.rm27==='TDT')return finishCadRobot(scene);
  if(isCustomAsset(url))return fitCustomModel(scene,url);
  if(DRONE_ASSET.test(url))return finishRobot(scene,url,batchFlyingBody);
  if(!animated&&/^\/assets\/robot-/.test(url))return finishRobot(heavySpeedModule(stockTool(scene,url),url),url,batchRigidMeshes);
  return scene;
}
export function useRobotScene(url:string){
  const {scene,animations}=useGLTF(robotAssetUrl(url));
  const template=useMemo(()=>prepareRobotScene(scene,url,animations.length>0),[scene,animations,url]);
  return robotFinishes.has(template)?attachRobotOcclusion(template,use(preloadRobotOcclusion())):template;
}

export const skinFor=(metadata:Metadata|null|undefined,team:TeamId,model:number|undefined):RobotSkin|undefined=>model===undefined?undefined:metadata?.skins?.[team]?.[String(model)];
// Shows uploaded appearances in a frame: each robot keeps its simulated hardware and takes the chosen mesh.
export function applySkins<T extends Frame|null|undefined>(frame:T,metadata:Metadata|null|undefined):T{
  if(!frame)return frame;
  if(metadata&&(frame.court?.name===SEASON_MAPS['2027']||isLeague(frame)))frame.armor_style=metadata.armor_style==='matrix'?'matrix':'classic';
  if(!metadata?.skins)return frame;
  for(const r of frame.robots){const skin=skinFor(metadata,r.team,r.model_slot??r.slot);if(skin)r.model_asset=skin.asset;}
  return frame;
}
