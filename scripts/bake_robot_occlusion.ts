// bun scripts/bake_robot_occlusion.ts
// Bake the same posed-link templates used by the viewer, never a whole
// assembled vehicle. A wheel or an arm must not leave a shadow on its parent.
import {readFile,writeFile} from 'node:fs/promises';
import {deflateSync} from 'fflate';
import * as T from 'three';
import {GLTFLoader} from 'three/examples/jsm/loaders/GLTFLoader.js';
import {availableParallelism} from 'node:os';
import catalog from '../player/catalog.json';
import {prepareRobotScene} from '../frontend/src/customModels';
import {robotSurface} from '../frontend/src/robotFinish';
import {occlusionKey} from '../frontend/src/robotOcclusion';
import {matrixBody} from '../frontend/src/armorChassis';
import {mountMatrixArmor} from '../frontend/src/matrixArmor';
import {robotStrips} from '../frontend/src/robotStrips';

const {models,builtin_skins}=catalog['drive/models'];
const vehicles=Object.values(models);
const urls=new Set([...vehicles,...builtin_skins].map(model=>model.asset));
for(const model of vehicles)if(model.role==='aerial')urls.add(model.asset.replace('/robot-','/drone-'));
const seen=new Map<number,number>(),results=new Map<number,Buffer>();
const jobs:{parts:{key:number,position:T.TypedArray,normal:T.TypedArray,index?:T.TypedArray,needed:boolean}[],scale:number,cost:number}[]=[];
for(const url of urls){
  const data=await readFile('frontend/public'+url);
  const {scene,parser,animations}=await new GLTFLoader().parseAsync(Uint8Array.from(data).buffer,'');
  const primitives=new Map<T.BufferGeometry,number>();
  scene.traverse(o=>{
    if(!(o instanceof T.Mesh))return;
    const mesh=parser.associations.get(o)?.meshes;
    if(mesh!==undefined)primitives.set(o.geometry,mesh);
  });
  const root=prepareRobotScene(scene,url,animations.length>0);
  root.updateMatrixWorld(true);
  const groups=new Map<T.Object3D,T.Mesh[][]>();
  root.traverse(o=>{
    if(!(o instanceof T.Mesh)||!robotSurface(o))return;
    // Only join material primitives of the very same exported GLTF mesh.
    // Split, generated and re-batched geometry gets its own local volume.
    const parent=o.parent!,id=primitives.get(o.geometry),list=groups.get(parent)??[];
    const peers=id===undefined?undefined:list.find(([m])=>primitives.get(m.geometry)===id&&m.matrix.equals(o.matrix));
    if(peers)peers.push(o);else list.push([o]);
    groups.set(parent,list);
  });
  let count=0;
  // Only welded shells change a link's occlusion. Keep both index streams
  // and trace the new housing in the same rigid frame as its chassis.
  const variants=new Map<T.Mesh,T.BufferGeometry>();
  for(const list of groups.values())for(const group of list)for(const m of group){
    const body=matrixBody(m.geometry,occlusionKey(m.geometry));
    if(body)variants.set(m,body);
  }
  if(variants.size){
    const strips=robotStrips(root,url),release=mountMatrixArmor(strips,'4');
    if(!release)throw Error('Missing matrix armor '+url);
    root.updateMatrixWorld(true);
    for(const [mesh,body] of variants){
      const key=occlusionKey(body)!,{position,normal}=body.attributes;
      if(seen.has(key))continue;
      seen.set(key,position.count);
      const inverse=mesh.matrixWorld.clone().invert();
      const blockers=[...variants.keys(),...strips.plates].filter(o=>o!==mesh).map(o=>{
        const g=o.geometry.clone().applyMatrix4(new T.Matrix4().multiplyMatrices(inverse,o.matrixWorld));
        return {key:0,needed:false,position:g.attributes.position.array,normal:g.attributes.normal.array,index:g.index?.array};
      });
      jobs.push({parts:[{key,needed:true,position:position.array,normal:normal.array,index:body.index!.array},...blockers],
        scale:mesh.matrixWorld.getMaxScaleOnAxis(),cost:position.array.length});
      count+=position.count;
    }
    release();
  }
  for(const list of groups.values())for(const group of list){
    const parts=group.map(({geometry:g})=>{
      const key=occlusionKey(g),{position,normal}=g.attributes;
      if(key===undefined)throw Error('Unsupported surface '+url);
      const needed=!seen.has(key);
      if(!needed&&seen.get(key)!==position.count)throw Error('Geometry key collision '+url);
      seen.set(key,position.count);
      if(needed)count+=position.count;
      return {key,needed,position:position.array,normal:normal.array,index:g.index?.array};
    });
    const cost=parts.reduce((n,p)=>p.needed?n+p.position.length: n,0);
    if(cost)jobs.push({parts,scale:group[0].matrixWorld.getMaxScaleOnAxis(),cost});
  }
  console.log(url,count);
}

// Run the largest links first. Assemble the file in catalogue order, not
// completion order, so varying the worker count cannot change the bake.
jobs.sort((a,b)=>a.cost-b.cost);
const total=jobs.length;
let completed=0;
async function run(){
  const worker=new Worker(new URL('./robot_occlusion_worker.ts',import.meta.url));
  try{
    while(jobs.length){
      const job=jobs.pop()!;
      const arrays=await new Promise<(Int8Array|null)[]>((resolve,reject)=>{
        worker.onmessage=e=>resolve(e.data);
        worker.onerror=e=>reject(Error(e.message));
        worker.postMessage(job);
      });
      arrays.forEach((data,i)=>{
        if(data?.some(v=>v!==0))results.set(job.parts[i].key,Buffer.from(data.buffer));
      });
      if(++completed%50===0||completed===total)console.log(completed,'/',total);
    }
  }finally{worker.terminate();}
}
await Promise.all(Array.from({length:Math.min(8,availableParallelism())},run));
const chunks:Buffer[]=[];
for(const [key,count] of seen){
  const bytes=results.get(key);
  if(bytes)chunks.push(Buffer.from(new Uint32Array([key,count]).buffer),bytes);
}
const file=deflateSync(Buffer.concat(chunks),{level:9});
await writeFile('frontend/src/robotOcclusion.bin',file);
console.log(chunks.length/2,'links,',file.byteLength,'bytes');
