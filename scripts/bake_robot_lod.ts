// bun scripts/bake_robot_lod.ts
// Generate alternate triangle indices, never alternate robots. All numbers,
// lights, materials, articulations and vertex buffers live on the actual GLB.
import {readFile,writeFile} from 'node:fs/promises';
import * as THREE from 'three';
import {GLTFLoader} from 'three/examples/jsm/loaders/GLTFLoader.js';
import {MeshoptSimplifier as opt} from 'meshoptimizer';
import {prepareRobotScene} from '../frontend/src/customModels';
import {lodError,farError,lodKey,readLevels,fieldDetailNodes,STEP_FIELD,STEP_OUTPOST} from '../frontend/src/robotLod';
import {BALANCE_CAD,OMNI_CAD} from '../frontend/src/rmCad';
import {HEAVY_CONCEPT,HEAVY_DUAL} from '../frontend/src/heavyConcept';

import {DART_ASSET,STATION_ASSET} from '../frontend/src/dartStations';
import {exterior} from './heavy_exterior';
import {plates,vt03Profiles} from './ground_parts.mjs';

await opt.ready;
opt.useExperimentalFeatures=true;

// Remove complete subpixel fasteners, including their split-normal faces.
// Keep every joint, and use the original batch if it is itself small.
function visibleParts(g:THREE.BufferGeometry,src:Uint32Array,error:number){
  const p=g.getAttribute('position');
  const weld=new Map<string,number>(),parent=new Uint32Array(p.count);
  for(let i=0;i<p.count;i++){
    const key=p.getX(i)+','+p.getY(i)+','+p.getZ(i);
    if(!weld.has(key))weld.set(key,i);
    parent[i]=weld.get(key)!;
  }
  const root=(i:number):number=>parent[i]===i?i:parent[i]=root(parent[i]);
  for(let i=0;i<src.length;i+=3){
    const v=root(src[i]);parent[root(src[i+1])]=v;parent[root(src[i+2])]=v;
  }
  const boxes=new Map<number,THREE.Box3>(),v=new THREE.Vector3();
  for(const i of src){
    const id=root(i);
    if(!boxes.has(id))boxes.set(id,new THREE.Box3());
    boxes.get(id)!.expandByPoint(v.fromBufferAttribute(p,i));
  }
  const keep=new Set<number>();
  for(const [id,b] of boxes){
    b.getSize(v);
    if(Math.max(v.x,v.y,v.z)>error*3.6)keep.add(id);
  }
  return keep.size?src.filter(i=>keep.has(root(i))):src;
}

// Remap the simplified plate profiles onto the same vertex buffers, keeping
// the normal on the nearest cut edge. Curves and bores otherwise lock the
// simplifier at full resolution even when the whole head is 20 pixels wide.
function remapProfiles(g:THREE.BufferGeometry,src:Uint32Array,full:THREE.BufferGeometry[],reduced:THREE.BufferGeometry[]){
  const position=g.getAttribute('position'),normal=g.getAttribute('normal');
  // Round through the GLB's float32 metre coordinates before quantising mm.
  const key=(p:THREE.Vector3)=>p.toArray().map(x=>Math.round(Math.fround(x*.001)*1e5)).join();
  const map=new Map<string,number[]>(),q=new THREE.Vector3(),v=q.clone();
  for(let i=0;i<position.count;i++){
    const k=key(q.fromBufferAttribute(position,i).multiplyScalar(1000));
    if(!map.has(k))map.set(k,[]);
    map.get(k)!.push(i);
  }
  const old=new Set<number>();
  for(const part of full){
    const p=part.attributes.position;
    for(let i=0;i<p.count;i++)for(const j of map.get(key(q.fromBufferAttribute(p,i)))!)old.add(j);
  }
  const kept=src.filter(i=>!old.has(i));
  if(src.length-kept.length!==full.reduce((n:number,p:THREE.BufferGeometry)=>n+p.index!.count,0))
    throw Error('Profile boundaries no longer isolated');
  const next:number[]=[];
  for(const part of reduced){
    const {position:p,normal:n}=part.attributes;
    for(const i of part.index.array){
      const ids=map.get(key(q.fromBufferAttribute(p,i)))!;
      q.fromBufferAttribute(n,i);
      let best=-Infinity,idx=-1;
      for(const j of ids){
        const dot=q.dot(v.fromBufferAttribute(normal,j));
        if(dot>best){best=dot;idx=j;}
      }
      next.push(idx);
    }
  }
  return {kept,next};
}

async function bake(tolerance:number){
  const bytes:Buffer[]=[],saved=new Map<number,Uint32Array>();
  for(const url of [BALANCE_CAD,OMNI_CAD,'/assets/rm27/robot-2771-spec2027.glb',HEAVY_CONCEPT,STEP_FIELD,STATION_ASSET,DART_ASSET,STEP_OUTPOST,'/assets/rune-ch4v2.glb','/assets/rune-rmuc2027.glb',HEAVY_DUAL]){
    const buf=await readFile('frontend/public'+url);
    const loader=new GLTFLoader();
    // Only index and vertex streams are read. Bun has no browser image decoder.
    if(url===STEP_FIELD)loader.register(()=>({name:'geometryOnly',loadTexture:async()=>new THREE.Texture()}));
    const gltf=await loader.parseAsync(Uint8Array.from(buf).buffer,'');
    const root=prepareRobotScene(gltf.scene,url,false);
    root.updateMatrixWorld(true);
    let before=0,after=0,interior=0;
    root.traverse(n=>{
      if(!(n instanceof THREE.Mesh)||Array.isArray(n.material))return;
      if(url===STEP_FIELD&&!fieldDetailNodes.has(n.name))return;
      // Simplify the opaque CAD surface of each joint separately. Keep
      // status lenses, plate lights and the two carried units independent.
      if(url===HEAVY_DUAL&&(!n.material.vertexColors||n.material.transparent))return;
      if(url==='/assets/rune-rmuc2027.glb'&&n.material.name!=='RuneCadMetal')return;
      if(url===STEP_OUTPOST&&n.material.name!=='OutpostGraphite')return;
      if(url==='/assets/rune-ch4v2.glb'&&n.material.name!=='RuneTargetRing'&&n.material.name!=='BrushedTitanium')return;
      const g=n.geometry,p=g.getAttribute('position');
      const src=g.index?Uint32Array.from(g.index.array):Uint32Array.from({length:p.count},(_,i)=>i);
      before+=src.length/3;
      const key=lodKey(g);
      if(key===undefined||n.material.name==='TeamGlow'){after+=src.length/3;return;}
      if(!saved.has(key)){
        // Keep metal rims behind the scoring plane at every distance.
        const error=(url==='/assets/rune-rmuc2027.glb'?lodError:tolerance)/n.matrixWorld.getMaxScaleOnAxis();
        // chapter4.py ScoreRing: 10 grooves extruded from x=.022 to .024.
        // At subpixel relief preserve all ten front rims, skip their side
        // and buried back faces. Never simplify the narrow rings away.
        let simplified:Uint32Array,optic:number[]|undefined;
        if(url==='/assets/rune-ch4v2.glb'&&n.material.name==='RuneTargetRing'){
          const face:number[]=[];
          for(let i=0;i<src.length;i+=3){
            if(Math.min(p.getX(src[i]),p.getX(src[i+1]),p.getX(src[i+2]))>.023)
              face.push(src[i],src[i+1],src[i+2]);
          }
          if(face.length!==10*40*2*3)throw Error('Unexpected scoring ring topology');
          simplified=Uint32Array.from(face);
        }else if(g.getAttribute('color')?.array instanceof Uint16Array){
          const sharedHead=url===BALANCE_CAD||url==='/assets/rm27/robot-2771-spec2027.glb';
          const pitch=n.parent?.name==='GunPitch_CAD';
          let shell=src;
          if((sharedHead||url===OMNI_CAD)&&pitch&&n.material.name==='RobotMatteGraphite'){
            const omni=url===OMNI_CAD;
            // A separate subpixel pass would discard the recessed lens.
            ({kept:shell,next:optic}=remapProfiles(g,src,vt03Profiles(omni),vt03Profiles(omni,error)));
          }
          shell=visibleParts(g,shell,error);
          if(sharedHead&&pitch&&n.material.name==='MachinedAlloy'){
            const {kept,next}=remapProfiles(g,shell,plates(),plates(error));
            shell=Uint32Array.from([...kept,...next]);
          }
          [simplified]=opt.simplify(shell,p.array,3,0,error,['ErrorAbsolute','Prune']);
        }else [simplified]=opt.simplify(src,p.array,3,0,error,['ErrorAbsolute','Prune']);
        let ix=simplified.length?simplified:src;
        if((url===HEAVY_CONCEPT||tolerance===farError||g.getAttribute('color')?.array instanceof Uint16Array)&&n.material.vertexColors&&!n.material.transparent){
          // At the far threshold sample at 1.5 points per pixel for the
          // four opaque ground rigs. Keep the silhouette error unchanged.
          const sample=g.getAttribute('color')?.array instanceof Uint16Array&&tolerance===farError?error*4/3:error;
          const shell=exterior(g,ix,sample);
          if(shell.length){interior+=(ix.length-shell.length)/3;ix=shell;}
        }
        if(optic&&simplified.length)ix=Uint32Array.from([...ix,...optic]);
        if(ix.length===0||ix.length>=src.length){after+=src.length/3;return;}
        if(ix.some(v=>v>=p.count))throw Error('Out-of-bounds robot index');
        saved.set(key,ix);
        const wide=ix.some(v=>v>65535),index=wide?ix:Uint16Array.from(ix);
        bytes.push(Buffer.from(new Uint32Array([key,+wide,index.length]).buffer),Buffer.from(index.buffer,index.byteOffset,index.byteLength));
        if(index.byteLength%4)bytes.push(Buffer.alloc(2));
      }
      after+=saved.get(key)!.length/3;
    });
    console.log(url,before,after,'interior/subpixel',interior);
  }
  const packed=Buffer.concat(bytes),decoded=readLevels(Uint8Array.from(packed).buffer);
  for(const [key,src] of saved){
    const copy=decoded.get(key);
    if(!copy||copy.length!==src.length||src.some((v,i)=>v!==copy[i]))throw Error('Index roundtrip failed');
  }
  console.log('Verified',decoded.size,'buffers in',packed.length,'bytes');
  return packed;
}
const mid=await bake(lodError),far=await bake(farError);
await writeFile('frontend/src/robotLod.bin',Buffer.concat([Buffer.from(new Uint32Array([mid.byteLength]).buffer),mid,far]));

