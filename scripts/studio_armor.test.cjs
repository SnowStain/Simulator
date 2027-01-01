const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {GLTFLoader}=require('three/examples/jsm/loaders/GLTFLoader.js');
const {prepareRobotScene}=require('../frontend/src/customModels.ts');
const {attachRobotOcclusion,readOcclusion}=require('../frontend/src/robotOcclusion.ts');
const {studioRobot}=require('../frontend/src/studioRobot.ts');
const {models,builtin_skins}=require('../player/catalog.json')['drive/models'];
const links=readOcclusion(readFileSync('frontend/src/robotOcclusion.bin'));
const assets=new Set([...Object.values(models),...builtin_skins].map(m=>m.asset));

for(const asset of assets)test('studio film and digit alignment '+asset,async()=>{
  const {scene}=await new GLTFLoader().parseAsync(Uint8Array.from(readFileSync('frontend/public'+asset)).buffer,'');
  const template=attachRobotOcclusion(prepareRobotScene(scene,asset,false),links);
  const source=[];
  template.traverse(o=>{if(o.isMesh)source.push(o.geometry);});
  const studio=studioRobot(template,'red');
  let films=0;
  studio.traverse(o=>{
    if(!o.isMesh)return;
    const original=source.shift(),g=o.geometry;
    if(original===g)return;
    const {normal:n,position:p}=g.attributes;
    const a=original.attributes.normal;
    const directions=new Map();
    for(let i=0;i<n.count;i++){
      const k=[n.getX(i),n.getY(i),n.getZ(i)];
      if(k[0]===a.getX(i)&&k[1]===a.getY(i)&&k[2]===a.getZ(i))continue;
      assert.ok(k[0]*a.getX(i)+k[1]*a.getY(i)+k[2]*a.getZ(i)>.5);
      const key=k.join(',');
      directions.set(key,(directions.get(key)||0)+1);
    }
    for(const count of directions.values())assert.ok(count>=4);
    films+=directions.size;
    if(asset===models[2711].asset){
      const q=original.attributes.position;
      for(let i=0;i<p.count;i++){
        const displacement=Math.hypot(p.getX(i)-q.getX(i),p.getY(i)-q.getY(i),p.getZ(i)-q.getZ(i));
        assert.ok(displacement<.006,'H01 digit escaped its film at '+i);
        if(i<49355)assert.equal(displacement,0);
      }
      for(const d of [49362,49404,49446,49488]){
        const depth=i=>p.getX(i)*n.getX(d)+p.getY(i)*n.getY(d)+p.getZ(i)*n.getZ(d);
        for(let i=0;i<7;i++){
          assert.ok(Math.abs(depth(d+i)-depth(d))<1e-6);
          assert.ok(Math.abs(depth(d)-depth(d-7+i)-.001)<1e-6);
        }
      }
    }
  });
  assert.equal(films,[models[2761].asset,models[2764].asset].includes(asset)?0:4);
});
