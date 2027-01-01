const {test}=require('node:test'),assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const T=require('three');
const {GLTFLoader}=require('three/examples/jsm/loaders/GLTFLoader.js');
const {maps:{rmuc2027:court}}=require('../config/rules.json');
const {mapDetails}=require('../frontend/src/fieldDetails.tsx');
const {fieldParts}=require('../frontend/src/fieldBake.ts');
const {circuit,hallSkin}=require('../frontend/src/hallSkin.ts');
const {hallCues,setHallCues,gateStroke}=require('../frontend/src/hallCues.ts');
const {aisle,bindEntryOpenings,entryHeight,gateHalf,trackX}=require('../frontend/src/ucEntrance.ts');
const {batchMeasuredFloor}=require('../frontend/src/matchBatches.ts');
const {bindLensClearance}=require('../frontend/src/lensClearance.ts');
const {finalsFloor}=require('../frontend/src/finalsHall.ts');
const {Batch,HallRanges}=require('../frontend/src/hallBatch.ts');
const ground=entryHeight(court.height,court.floor_slope_deg);
const v=(...p)=>new T.Vector3(...p);

test('both sliding gates stay open across lineup, inspection, countdown and the ready handoff',()=>{
  const cues=hallCues(),ready={status:'ready',time:0},live={status:'running',time:0};
  const intro={stage:'self_check',duration:38,remaining:38,lineup:true};
  const step=(frame,stage,reduced=false,t=frame.time)=>{
    setHallCues(cues,frame,stage,undefined,reduced,Infinity,t);
    return cues.uGateTravel.value;
  };
  assert.equal(step(ready,intro),0);
  assert.ok(step(ready,{...intro,remaining:37.5})>0&&cues.uGateTravel.value<gateStroke);
  for(const stage of [{...intro,remaining:35},{...intro,lineup:false,duration:15,remaining:15},
    {stage:'countdown',duration:5,remaining:0},null])assert.equal(step(ready,stage),gateStroke);
  assert.equal(step(live,null),gateStroke);
  const mid=step(live,null,false,.45);
  assert.equal(mid,gateStroke/2);
  assert.equal(step(live,null,false,.45),mid);
  assert.equal(step({...live,time:.9},null),0);
  assert.equal(step({...live,time:245},null),0);
  assert.equal(step({...live,time:.45},null),mid);
  assert.equal(step({status:'finished',time:0},intro),0);
  assert.equal(step(ready,intro,true),gateStroke);
  assert.equal(step(live,null,true),0);
  assert.equal(step(ready,intro),0);
});

test('the 2027 net opens only at the end gates and unmount restores shared STEP geometry',async()=>{
  const loader=new GLTFLoader().register(()=>({name:'geometryOnly',loadTexture:async()=>new T.Texture()}));
  const bytes=readFileSync('frontend/public/assets/map-rmuc2027-terrain.glb');
  const {scene}=await loader.parseAsync(Uint8Array.from(bytes).buffer,'');
  const root=scene.clone(),part=root.getObjectByName('PerimeterAndApron'),original=part.geometry;
  const bake=fieldParts(root).key,restore=bindEntryOpenings(root);
  assert.notEqual(part.geometry,original);
  assert.equal(original.index.count-part.geometry.index.count,276*3);
  const unbatch=batchMeasuredFloor(root);
  const clearance=bindLensClearance(root,court.width,court.height);
  assert.ok(part.visible);
  part.onBeforeShadow();
  assert.equal(part.geometry.index.count-part.geometry.drawRange.count,3656*3,'only the thin wires use analytical coverage');
  assert.equal(part.geometry.drawRange.count,760*3,'posts, rails and apron still write depth');
  part.onAfterShadow();
  assert.equal(part.geometry.drawRange.count,Infinity);
  clearance.dispose();
  unbatch();
  assert.equal(scene.getObjectByName(part.name).geometry,original);
  assert.equal(fieldParts(root).key,bake);
  const mesh=new T.Mesh(part.geometry,new T.MeshBasicMaterial({side:T.DoubleSide}));
  for(const s of [-1,1]){
    for(let i=-5;i<=5;i++)for(let j=1;j<=7;j++){
      const ray=new T.Raycaster(v(s*14.98,j*.262+.158,i*.236),v(-s,0,0),0,1.74);
      assert.equal(ray.intersectObject(mesh).length,0);
    }
    assert.ok(new T.Raycaster(v(2,1.2,s*8),v(0,0,-s),0,1).intersectObject(mesh).length>0);
  }
  restore();assert.equal(part.geometry,original);
  mesh.material.dispose();
});

test('three unrailed treads reach the centre seam, separate from the radar stair',()=>{
  const g=mapDetails(court).body;
  const mesh=new T.Mesh(g,new T.MeshBasicMaterial({side:T.DoubleSide}));
  for(const sign of [-1,1])for(const z of [-.9,0,.9]){
    for(let i=0;i<3;i++){
      const x=court.width/2+.06+.425+1.056-.376*(i+.5);
      const h=new T.Raycaster(v(sign*x,2,z),v(0,-1,0),0,3).intersectObject(mesh)[0].point.y;
      assert.ok(Math.abs(h-(aisle+(ground-aisle)*(i+1)/3))<.00001);
    }
    const gap=new T.Raycaster(v(sign*16,1.15,z),v(-sign,0,0),0,2.1);
    assert.equal(gap.intersectObject(mesh).length,0);
  }
  mesh.material.dispose();g.dispose();
});

test('four leaves stay in the opaque hall batch and fully clear the 2.58 m opening',()=>{
  const {geometry:g}=finalsFloor(ground),p=g.getAttribute('position'),id=g.getAttribute('circuit');
  assert.equal(g.groups.length,0);
  assert.ok(p.count<65536);
  const cues=hallCues(),mat=hallSkin(new T.Texture(),cues),shader={uniforms:{},vertexShader:'#include <begin_vertex>',fragmentShader:''};
  mat.onBeforeCompile(shader);
  assert.equal(shader.uniforms.uGateTravel,cues.uGateTravel);
  assert.ok(!mat.transparent&&mat.depthWrite);
  for(const end of [-1,1])for(const side of [-1,1]){
    const direction=side<0?circuit.gateMinus:circuit.gatePlus,z=[];
    for(let i=0;i<p.count;i++)if(id.getX(i)===direction&&Math.sign(p.getX(i))===end){
      assert.ok(Math.abs(Math.abs(p.getX(i))-trackX)<.09);
      z.push(p.getZ(i)*side);
    }
    assert.ok(z.length>0);
    assert.ok(Math.abs(Math.min(...z))<1e-6&&Math.abs(Math.max(...z)-gateHalf)<1e-6);
    assert.ok(Math.min(...z)+gateStroke>gateHalf);
    assert.ok(Math.max(...z)+gateStroke<2.68);
  }
  mat.map.dispose();mat.dispose();g.dispose();
});

test('a narrow lens keeps the entire travel of both leaves even with the closed mesh outside',()=>{
  const batch=new Batch(),ranges=new HallRanges();
  for(const channel of [circuit.gateMinus,circuit.gatePlus]){
    batch.channel=channel;
    batch.box(0,1,0,.02,.2,.02,0x808080);
    ranges.mark(batch);
  }
  const {geometry,clip}=ranges.finish(batch),mesh=new T.Mesh(geometry);
  const camera=new T.PerspectiveCamera(2,1,.01,10);
  const count=geometry.index.count/2;
  for(const side of [-1,1,-1]){
    for(const offset of [gateStroke,gateStroke/2,gateStroke+.5]){
      camera.position.set(1,1,side*offset);camera.lookAt(0,1,side*offset);camera.updateMatrixWorld();
      for(let repeat=0;repeat<2;repeat++){
        clip.call(mesh,null,null,camera);
        assert.equal(geometry.drawRange.count,offset>gateStroke?0:count);
        if(offset<=gateStroke)assert.equal(geometry.drawRange.start,side<0?0:count);
      }
    }
  }
  mesh.material.dispose();geometry.dispose();
});

test('the active camera trims the far ends independently, even across a second render pass',()=>{
  const {geometry,clip}=finalsFloor(ground),mesh=new T.Mesh(geometry);
  const camera=new T.PerspectiveCamera(58,16/9,.04,100);
  function range(x,y,z){
    camera.position.set(0,1,0);camera.lookAt(x,y,z);camera.updateMatrixWorld();
    clip.call(mesh,null,null,camera);
    return {...geometry.drawRange};
  }
  const red=range(-16,1,0),blue=range(16,1,0),centre=range(0,1,14);
  assert.equal(red.start,0);assert.ok(red.count<geometry.index.count);
  assert.ok(blue.start>0);assert.equal(blue.start+blue.count,geometry.index.count);
  assert.ok(centre.count<red.count&&centre.count<blue.count);
  assert.deepEqual(range(-16,1,0),red);
  mesh.material.dispose();geometry.dispose();
});
