const {test}=require('node:test'),assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const path=require('node:path');
const T=require(path.join(path.dirname(require.resolve('three')),'three.module.js'));
const {GLTFLoader}=require('three/examples/jsm/loaders/GLTFLoader.js');
const {attachRobotOcclusion,occlusionKey,readOcclusion}=require('../frontend/src/robotOcclusion.ts');
const {prepareRobotScene}=require('../frontend/src/customModels.ts');
const {cloneForTeam}=require('../frontend/src/teamMaterials.ts');
const {batchMatchJoints}=require('../frontend/src/matchBatches.ts');
const {bindRobotLod,preloadRobotLod}=require('../frontend/src/robotLod.ts');
const {models}=require('../player/catalog.json')['drive/models'];
const {mountMatrixArmor}=require('../frontend/src/matrixArmor.ts');
const {robotStrips}=require('../frontend/src/robotStrips.ts');
const {studioRobot}=require('../frontend/src/studioRobot.ts');
const links=readOcclusion(readFileSync('frontend/src/robotOcclusion.bin'));

test('AS4 instanced fittings retain real baked samples on the team copy',async()=>{
  const url=models[2764].asset;
  const {scene}=await new GLTFLoader().parseAsync(Uint8Array.from(readFileSync('frontend/public'+url)).buffer,'');
  const root=cloneForTeam(attachRobotOcclusion(prepareRobotScene(scene,url,false),links),'blue');
  const baked=new Set();
  root.traverse(o=>{
    if(!o.isInstancedMesh||o.material.name!=='AS4')return;
    const g=o.geometry,samples=links.get(occlusionKey(g));
    assert.equal(g.attributes.aOcclusion.count,g.attributes.position.count);
    if(samples&&samples===g.attributes.aOcclusion&&samples.array.some(v=>v!==0))baked.add(g);
  });
  assert.ok(baked.size>0);
});

for(const [id,counts] of [[2711,[91161]],[2712,[43656]],[2774,[756,5220,9408]]]){
  test('Welded armor is removed with its markings and stays removed across LODs '+id,async()=>{
    const url=models[id].asset;
    const {scene}=await new GLTFLoader().parseAsync(Uint8Array.from(readFileSync('frontend/public'+url)).buffer,'');
    const source=attachRobotOcclusion(prepareRobotScene(scene,url,false),links);
    const previous=globalThis.fetch;
    globalThis.fetch=async u=>new Response(readFileSync(u));
    try{assert.equal((await preloadRobotLod()).length,3);}finally{globalThis.fetch=previous;}
    for(const root of [studioRobot(source,'red'),cloneForTeam(source,'blue')]){
      const originals=new Map();
      root.traverse(o=>{if(o.isMesh)originals.set(o,o.geometry);});
      const strips=robotStrips(root,url),release=mountMatrixArmor(strips,id===2774?'7':'1');
      const cut=[...originals.keys()].filter(o=>o.geometry!==originals.get(o));
      assert.deepEqual(cut.map(o=>o.geometry.index.count),counts);
      const near=cut.map(o=>o.geometry);
      for(const g of near){
        const samples=links.get(occlusionKey(g));
        assert.ok(samples&&samples===g.attributes.aOcclusion);
      }
      if(id===2711){
        const side=strips.plates[1];
        assert.ok(new T.Vector3(0,0,-.0031).applyMatrix4(side.matrix).distanceTo(new T.Vector3(.049775,.227564,.266972))<1e-7);
        assert.ok(Math.abs(side.matrix.elements[9]-Math.sin(Math.PI/12))<1e-7);
      }
      const camera=new T.PerspectiveCamera(60,1,.05,100);
      const select=bindRobotLod(root,true,()=>'low');
      await Promise.resolve();
      const undo=batchMatchJoints(root,id===2712);
      const allowed=near.map(g=>new Set(g.index.array));
      for(const distance of [.25,4,45,.25]){
        select(camera,new T.Vector3(0,0,-distance),900,false);
        root.updateMatrixWorld(true);
        cut.forEach(({geometry:g},i)=>{
          assert.ok(g.index.array.every(v=>allowed[i].has(v)));
          assert.ok(g.attributes.aOcclusion===near[i].attributes.aOcclusion);
          if(id===2711)assert.ok(g.index.array.every(v=>v<49355));
        });
      }
      undo();select.reset();release();
      for(const [m,g] of originals)assert.ok(m.geometry===g);
    }
  },{timeout:60000});
}

test('link visibility distinguishes split normals and rejects incomplete streams',()=>{
  const g=new T.BoxGeometry(),key=occlusionKey(g);
  assert.notEqual(key,undefined);
  g.attributes.normal.setX(0,-1);
  assert.notEqual(occlusionKey(g),key);
  assert.throws(()=>readOcclusion(require('fflate').deflateSync(new Uint8Array(8))));
  let open=0,cavity=0,side=0;
  for(const attr of links.values()){
    const a=attr.array;
    for(let i=0;i<a.length;i+=4){
      if(a[i+3]<0||a[i+3]>64)assert.fail('invalid occlusion weight');
      if(!a[i+3])open++;
      if(a[i+3]>40)cavity++;
      if(Math.abs(a[i])+Math.abs(a[i+1])+Math.abs(a[i+2])>4)side++;
    }
  }
  assert.ok(open&&cavity&&side);
});

for(const id of [2733,2712,2774])test('baked visibility survives team cloning, joint batching and near/far/near '+id,async()=>{
  const url=models[id].asset;
  const {scene}=await new GLTFLoader().parseAsync(Uint8Array.from(readFileSync('frontend/public'+url)).buffer,'');
  const template=prepareRobotScene(scene,url,false);
  // Another model can already have attached samples to shared hardware.
  // Keep the unbaked comparison local without mutating those shared buffers.
  const unbaked=new Map();
  template.traverse(o=>{
    if(!o.isMesh||!o.geometry.hasAttribute('aOcclusion'))return;
    const g=o.geometry;
    if(!unbaked.has(g))unbaked.set(g,g.clone().deleteAttribute('aOcclusion'));
    o.geometry=unbaked.get(g);
  });
  const plain=cloneForTeam(template,'red');
  const before=batchMatchJoints(plain,id===2712);
  const batchCount=o=>o.children.filter(c=>c.name==='JointBatch').length;
  const originalCount=batchCount(plain);
  before();
  attachRobotOcclusion(template,links);
  const red=cloneForTeam(template,'red'),blue=cloneForTeam(template,'blue'),studio=cloneForTeam(template,'blue',true);
  const casters=root=>{let n=0;root.traverse(o=>{if(o.isMesh&&o.castShadow)n++;});return n;};
  assert.equal(casters(red),casters(plain));
  assert.ok(casters(studio)>casters(red));
  const previous=globalThis.fetch;
  globalThis.fetch=async url=>new Response(readFileSync(url));
  try{assert.equal((await preloadRobotLod()).length,3);}finally{globalThis.fetch=previous;}
  const original=new Map(),shared=new Set();
  blue.traverse(o=>{if(o.isMesh)shared.add(o.geometry);});
  red.traverse(o=>{
    if(!o.isMesh)return;
    const g=o.geometry,attr=g.attributes.aOcclusion;
    if(o.material.name==='TeamGlow')assert.equal(attr,undefined);
    if(!attr)return;
    assert.ok(shared.has(g));
    assert.equal(attr.count,g.attributes.position.count);
    if(attr.array.some(v=>v!==0))original.set(o,g);
  });
  assert.ok(original.size>0);
  const camera=new T.PerspectiveCamera(60,1,.05,100),pos=new T.Vector3();
  const select=bindRobotLod(red,true,()=>'high');
  await Promise.resolve();
  const undo=batchMatchJoints(red,id===2712);
  assert.equal(batchCount(red),originalCount);
  const batches=red.children.filter(o=>o.name==='JointBatch');
  if(id!==2774)assert.ok(batches.length);
  const streams=batches.map(b=>b.geometry.attributes.aOcclusion);
  for(const b of batches){
    assert.equal(b.geometry.attributes.aOcclusion.count,b.geometry.attributes.position.count);
    const shader={uniforms:{},...T.ShaderLib.standard};
    b.material.onBeforeCompile(shader);
    assert.ok(shader.vertexShader.includes('#define ROBOT_JOINT'));
    assert.ok(shader.vertexShader.includes('linkToView*axes'));
    assert.ok(shader.fragmentShader.includes('robotDirect'));
  }
  for(const distance of [.25,45,.25]){
    select(camera,pos.set(0,0,-distance),900,false);
    red.updateMatrixWorld(true);
    let changed=0;
    for(const [mesh,g] of original){
      assert.equal(mesh.geometry.attributes.aOcclusion,g.attributes.aOcclusion);
      if(mesh.geometry!==g)changed++;
    }
    assert.equal(changed>0,distance===45);
    batches.forEach((b,i)=>assert.equal(b.geometry.attributes.aOcclusion,streams[i]));
  }
  undo();
},{timeout:60000});
