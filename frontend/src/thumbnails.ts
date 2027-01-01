import {robotStrips,studioStrips} from './robotStrips';
import {mountMatrixArmor} from './matrixArmor';
import {installFeedLight} from './feedLight';
import * as THREE from 'three';
import {GLTFLoader} from 'three/examples/jsm/loaders/GLTFLoader.js';
import type {TeamId} from './types';
import {cloneForTeam} from './teamMaterials';
import {isCustomAsset,prepareRobotScene} from './customModels';
import {HEAVY_CONCEPT,bindHeavyConcept,heavyUnit,previewHeavy,robotAssetUrl} from './heavyConcept';
import {applyArmorNumber} from './robotRig';
import {attachRobotOcclusion,preloadRobotOcclusion} from './robotOcclusion';
import atlas from './player/lineupArt.json';

// The picker atlas is cropped. Keep the original framing for HUD and broadcast cards.
// Server-rendered menu tests have no browser or Vite asset pipeline.
const cards:Record<string,string>=typeof window==='undefined'?{}:import.meta.glob<string>('./player/cards/*.png',{eager:true,import:'default'});

// Studio renders of the robot GLBs for broadcast cards and the MVP screen, from one shared offscreen renderer.
const SIZES={card:[360,240],showcase:[1100,900]} as const;
export type ImageSize=keyof typeof SIZES;
const images=new Map<string,Promise<string>>(),models=new Map<string,Promise<THREE.Object3D>>(),loader=new GLTFLoader();
let renderer:THREE.WebGLRenderer|null=null,queue:Promise<unknown>=Promise.resolve();

// The portrait renderer clones the fitted template, just like the live scene.
export function cachePortraitModel(url:string,source:THREE.Object3D){
  if(!models.has(url))models.set(url,Promise.resolve(source));
}

function model(url:string){
  let m=models.get(url);
  if(!m){
    m=Promise.all([loader.loadAsync(robotAssetUrl(url)),preloadRobotOcclusion()]).then(([g,links])=>{
      const template=prepareRobotScene(g.scene,url,g.animations.length>0);
      return attachRobotOcclusion(template,links);
    });
    models.set(url,m);
  }
  return m;
}

export async function renderPortrait(url:string,team:TeamId,size:ImageSize,slot?:number,matrix=false){
  const [w,h]=SIZES[size],source=await model(url);
  if(!renderer){renderer=new THREE.WebGLRenderer({antialias:true,alpha:true,preserveDrawingBuffer:true});renderer.toneMapping=THREE.ACESFilmicToneMapping;renderer.toneMappingExposure=1.08;renderer.outputColorSpace=THREE.SRGBColorSpace;}
  renderer.setPixelRatio(1);renderer.setSize(w,h,false);renderer.setClearColor(0x000000,0);
  const scene=new THREE.Scene(),robot=cloneForTeam(source,team);installFeedLight(robot);scene.add(robot);
  if(url===HEAVY_CONCEPT){
    const rig=bindHeavyConcept(robot,heavyUnit());
    previewHeavy(rig,0,false);
    for(let side=0;side<2;side++)rig.suspension(side,0,0);
  }
  scene.add(new THREE.HemisphereLight('#eff1ff','#aba29b',1.35));
  const key=new THREE.DirectionalLight('#ffffff',3.2);key.position.set(3,5,4);scene.add(key);
  const rim=new THREE.DirectionalLight('#d8e4ff',2.25);rim.position.set(-4,2.5,-3);scene.add(rim);
  const box=new THREE.Box3();
  if(url===HEAVY_CONCEPT){
    // Parked modules and empty cargo slots must not enlarge the portrait.
    robot.updateMatrixWorld(true);
    const bounds=new THREE.Box3();
    robot.traverseVisible(node=>{
      if(!(node instanceof THREE.Mesh))return;
      if(node instanceof THREE.InstancedMesh){
        if(!node.count)return;
        node.computeBoundingBox();
        bounds.copy(node.boundingBox!);
      }else{
        if(!node.geometry.boundingBox)node.geometry.computeBoundingBox();
        bounds.copy(node.geometry.boundingBox!);
      }
      box.union(bounds.applyMatrix4(node.matrixWorld));
    });
  }else box.setFromObject(robot);
  const center=box.getCenter(new THREE.Vector3()),extent=box.getSize(new THREE.Vector3());
  const camera=new THREE.PerspectiveCamera(26,w/h,.01,50),radius=Math.max(extent.x,extent.y*1.15,extent.z)*.62;
  const distance=radius/Math.sin(THREE.MathUtils.degToRad(13))*(size==='card'?1.02:.94);
  // Show the sentry's left armour and LI01 from the same angle as the track portrait.
  const view=url==='/assets/rm27/DreamChaser7.glb'
    ?new THREE.Vector3().setFromSphericalCoords(1,Math.PI/2-.135,2.35)
    :new THREE.Vector3(.95,.55,.85).normalize();
  camera.position.copy(center).add(view.multiplyScalar(distance));camera.lookAt(center.x,center.y-extent.y*.04,center.z);
  const panel=matrix&&!isCustomAsset(url)?mountMatrixArmor(robotStrips(robot,url),String(slot)):undefined;
  const release=panel??(slot!==undefined&&robot.userData.whiteArmorDigits===true?applyArmorNumber(robot,String(slot)):undefined);
  const clearLights=isCustomAsset(url)?undefined:studioStrips(scene,robot,url);
  try{
    renderer.render(scene,camera);
    return renderer.domElement.toDataURL('image/png');
  }finally{
    clearLights?.();release?.();
    const materials=new Set<THREE.Material>();
    robot.traverse(o=>{if(o instanceof THREE.Mesh)(Array.isArray(o.material)?o.material:[o.material]).forEach(m=>materials.add(m));});
    materials.forEach(m=>m.dispose());
  }
}

export function robotImage(url:string,team:TeamId,size:ImageSize='card',slot?:number,matrix=false){
  if(!matrix&&size==='card'&&slot!==undefined){
    const index=atlas.keys.indexOf([team,slot,url].join('|'));
    const card=cards['./player/cards/'+index+'.png'];
    if(card)return Promise.resolve(card);
  }
  const key=`${url}|${team}|${size}|${slot??''}|${matrix}`;let image=images.get(key);
  if(!image){
    image=queue.then(()=>renderPortrait(url,team,size,slot,matrix));queue=image.catch(()=>undefined);images.set(key,image);image.catch(()=>images.delete(key));
  }
  return image;
}
