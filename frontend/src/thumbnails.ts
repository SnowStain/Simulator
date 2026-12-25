import * as THREE from 'three';
import {GLTFLoader} from 'three/examples/jsm/loaders/GLTFLoader.js';
import type {TeamId} from './types';
import {LED_COLORS,cloneForTeam} from './teamMaterials';
import {prepareRobotScene} from './customModels';
import {HEAVY_CONCEPT,robotAssetUrl} from './heavyConcept';
import {applyArmorNumber} from './robotRig';
import {finishHeavyLights} from './robotFinish';

// Studio renders of the robot GLBs for broadcast cards and the MVP screen, from one shared offscreen renderer.
const SIZES={card:[360,240],showcase:[1100,900]} as const;
export type ImageSize=keyof typeof SIZES;
const images=new Map<string,Promise<string>>(),models=new Map<string,Promise<THREE.Object3D>>(),loader=new GLTFLoader();
let renderer:THREE.WebGLRenderer|null=null,queue:Promise<unknown>=Promise.resolve();

const model=(url:string)=>{let m=models.get(url);if(!m){m=loader.loadAsync(robotAssetUrl(url)).then(g=>url===HEAVY_CONCEPT?finishHeavyLights(g.scene):prepareRobotScene(g.scene,url,g.animations.length>0));models.set(url,m);}return m;};

async function render(url:string,team:TeamId,size:ImageSize,slot?:number){
  const [w,h]=SIZES[size],source=await model(url);
  if(!renderer){renderer=new THREE.WebGLRenderer({antialias:true,alpha:true,preserveDrawingBuffer:true});renderer.toneMapping=THREE.ACESFilmicToneMapping;renderer.toneMappingExposure=1.25;renderer.outputColorSpace=THREE.SRGBColorSpace;}
  renderer.setPixelRatio(1);renderer.setSize(w,h,false);renderer.setClearColor(0x000000,0);
  const scene=new THREE.Scene(),robot=cloneForTeam(source,team);scene.add(robot);
  if(url===HEAVY_CONCEPT)robot.getObjectByName('HCLauncher')!.visible=false;
  scene.add(new THREE.HemisphereLight('#dfe9f2','#1a1d22',2.1));
  const key=new THREE.DirectionalLight('#ffffff',3.2);key.position.set(3,5,4);scene.add(key);
  const rim=new THREE.DirectionalLight(LED_COLORS[team],4);rim.position.set(-4,2.5,-3);scene.add(rim);
  const box=new THREE.Box3().setFromObject(robot),center=box.getCenter(new THREE.Vector3()),extent=box.getSize(new THREE.Vector3());
  const camera=new THREE.PerspectiveCamera(26,w/h,.01,50),radius=Math.max(extent.x,extent.y*1.15,extent.z)*.62;
  const distance=radius/Math.sin(THREE.MathUtils.degToRad(13))*(size==='card'?1.02:.94);
  camera.position.copy(center).add(new THREE.Vector3(.95,.55,.85).normalize().multiplyScalar(distance));camera.lookAt(center.x,center.y-extent.y*.04,center.z);
  const release=slot!==undefined&&robot.userData.whiteArmorDigits===true?applyArmorNumber(robot,String(slot)):undefined;
  try{
    renderer.render(scene,camera);
    return renderer.domElement.toDataURL('image/png');
  }finally{
    release?.();
    const materials=new Set<THREE.Material>();
    robot.traverse(o=>{if(o instanceof THREE.Mesh)(Array.isArray(o.material)?o.material:[o.material]).forEach(m=>materials.add(m));});
    materials.forEach(m=>m.dispose());
  }
}

export function robotImage(url:string,team:TeamId,size:ImageSize='card',slot?:number){
  const key=`${url}|${team}|${size}|${slot??''}`;let image=images.get(key);
  if(!image){
    image=queue.then(()=>render(url,team,size,slot));queue=image.catch(()=>undefined);images.set(key,image);image.catch(()=>images.delete(key));
  }
  return image;
}
