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
import {HEAVY_CONCEPT} from '../frontend/src/heavyConcept';

import {DART_ASSET,STATION_ASSET} from '../frontend/src/dartStations';
import {exterior} from './heavy_exterior';

await opt.ready;
opt.useExperimentalFeatures=true;

async function bake(tolerance:number){
  const bytes:Buffer[]=[],saved=new Map<number,Uint32Array>();
  for(const url of [BALANCE_CAD,OMNI_CAD,'/assets/rm27/robot-2771-spec2027.glb',HEAVY_CONCEPT,STEP_FIELD,STATION_ASSET,DART_ASSET,STEP_OUTPOST,'/assets/rune-ch4v2.glb','/assets/rune-rmuc2027.glb']){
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
        let simplified:Uint32Array;
        if(url==='/assets/rune-ch4v2.glb'&&n.material.name==='RuneTargetRing'){
          const face:number[]=[];
          for(let i=0;i<src.length;i+=3){
            if(Math.min(p.getX(src[i]),p.getX(src[i+1]),p.getX(src[i+2]))>.023)
              face.push(src[i],src[i+1],src[i+2]);
          }
          if(face.length!==10*40*2*3)throw Error('Unexpected scoring ring topology');
          simplified=Uint32Array.from(face);
        }else [simplified]=opt.simplify(src,p.array,3,0,error,['ErrorAbsolute','Prune']);
        let ix=simplified.length?simplified:src;
        if((url===HEAVY_CONCEPT||tolerance===farError)&&n.material.vertexColors&&!n.material.transparent){
          const shell=exterior(g,ix,error);
          if(shell.length){interior+=(ix.length-shell.length)/3;ix=shell;}
        }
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

