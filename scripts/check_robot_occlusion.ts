// bun scripts/check_robot_occlusion.ts [http://127.0.0.1:PORT/]
// With a local player URL also check both release manifests and served bytes.
import * as T from 'three';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {GLTFLoader} from 'three/examples/jsm/loaders/GLTFLoader.js';
import {prepareRobotScene} from '../frontend/src/customModels';
import {cloneForTeam} from '../frontend/src/teamMaterials';
import {bindRobotLod,preloadRobotLod} from '../frontend/src/robotLod';
import {batchMatchJoints} from '../frontend/src/matchBatches';
import {HEAVY_DUAL} from '../frontend/src/heavyConcept';
import {readOcclusion,attachRobotOcclusion,occlusionKey} from '../frontend/src/robotOcclusion';
import {matrixBody} from '../frontend/src/armorChassis';
import catalog from '../player/catalog.json';

const file=readFileSync('frontend/src/robotOcclusion.bin'),links=readOcclusion(file);
const sha256=createHash('sha256').update(file).digest('hex');
const {models,builtin_skins}=catalog['drive/models'];
const vehicles=Object.values(models),urls=new Set([...vehicles,...builtin_skins].map(m=>m.asset));
for(const m of vehicles)if(m.role==='aerial')urls.add(m.asset.replace('/robot-','/drone-'));
const camera=new T.PerspectiveCamera(60,1,.05,100),pos=new T.Vector3();
const unused=new Set(links.keys());
const assets=[];
if((await preloadRobotLod()).length!==3)throw Error('Missing robot LOD streams');
for(const url of urls){
  const {scene,animations}=await new GLTFLoader().parseAsync(Uint8Array.from(readFileSync('frontend/public'+url)).buffer,'');
  const source=prepareRobotScene(scene,url,animations.length>0);
  attachRobotOcclusion(source,links);
  const root=cloneForTeam(source,'blue'),original=new Map<T.Mesh,T.BufferGeometry>();
  let surfaceVertices=0,coveredVertices=0,farSwaps=0;
  root.traverse(o=>{
    if(!(o instanceof T.Mesh))return;
    const g=o.geometry,v=g.attributes.aOcclusion;
    if(!v)return;
    if(o.material.name==='TeamGlow'||v.count!==g.attributes.position.count)throw Error('Invalid attachment '+url);
    original.set(o,g);
    surfaceVertices+=v.count;
    const key=occlusionKey(g);
    const body=matrixBody(g,key);
    if(body){
      const bodyKey=occlusionKey(body)!;
      if(!links.has(bodyKey)||links.get(bodyKey)!==body.attributes.aOcclusion)throw Error('Missing matrix chassis bake '+url);
      unused.delete(bodyKey);
    }
    if(key!==undefined&&links.get(key)===v){
      coveredVertices+=v.count;
      unused.delete(key);
    }
  });
  if(!coveredVertices)throw Error('No baked surfaces '+url);
  const select=bindRobotLod(root,true,()=>'high');
  await Promise.resolve();
  const restore=batchMatchJoints(root,url===HEAVY_DUAL);
  const batches=root.children.filter((o):o is T.Mesh=>o instanceof T.Mesh&&o.name==='JointBatch');
  const streams=batches.map(o=>o.geometry.attributes.aOcclusion);
  for(const d of [.25,45,.25]){
    select(camera,pos.set(0,0,-d),900,false);
    root.updateMatrixWorld(true);
    for(const [mesh,g] of original){
      if(mesh.geometry.attributes.aOcclusion!==g.attributes.aOcclusion)throw Error('Changed visibility '+url);
      if(mesh.geometry===g)continue;
      if(d!==45)throw Error('Failed to restore full mesh '+url);
      farSwaps++;
    }
    batches.forEach((b,i)=>{
      if(!streams[i]||b.geometry.attributes.aOcclusion!==streams[i])throw Error('Invalid joint stream '+url);
    });
  }
  restore();
  assets.push({url,surfaceVertices,coveredVertices,batches:batches.length,farSwaps});
}
if(!assets.some(a=>a.farSwaps))throw Error('No LOD transitions');

async function checkBuild(base:URL){
  if(base.protocol!=='http:'||base.hostname!=='127.0.0.1')throw Error('Use the local player URL');
  const manifest=JSON.parse(readFileSync('frontend/dist/release.json','utf8'));
  const served=await (await fetch(new URL('release.json',base))).json();
  const key=Object.keys(manifest.files).find(key=>manifest.files[key][0]===sha256);
  if(!key||manifest.files[key][1]!==file.length||served.build!==manifest.build||
    served.files[key][0]!==sha256||served.files[key][1]!==file.length)throw Error('Manifest mismatch');
  const response=await fetch(new URL(key,base));
  if(!response.ok||!file.equals(Buffer.from(await response.arrayBuffer())))throw Error('Download mismatch');
  return {build:manifest.build,key,status:response.status};
}
console.log(JSON.stringify({sha256,bytes:file.length,groups:links.size,
  uniqueVertices:[...links.values()].reduce((n,x)=>n+x.count,0),
  unusedKeys:[...unused],player:process.argv[2]?await checkBuild(new URL(process.argv[2])):undefined,assets},null,2));
// A partial refresh can retain old data. Keep the package report available
// for diagnosis, but require a clean full bake for the final release check.
if(unused.size){
  console.error('Stale baked links: '+[...unused].join(','));
  process.exitCode=1;
}
