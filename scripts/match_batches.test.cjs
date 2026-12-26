const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),ts=require('typescript');
const T=require(path.join(path.dirname(require.resolve('three')),'three.module.js'));
const {GLTFLoader}=require('three/examples/jsm/loaders/GLTFLoader.js');
const deps={three:T};
function load(name,extra=''){
  const scope={Uint16Array,exports:{},require:id=>deps[id]??require(id)};
  const src=fs.readFileSync(path.join(__dirname,'../frontend/src',name),'utf8');
  vm.runInNewContext(ts.transpileModule(src+extra,{compilerOptions:{
    module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX,
  }}).outputText,scope);
  return scope.exports;
}
const {batchCoreMetal,batchStationUnits,batchDroneRotors,batchMatchJoints,batchMeasuredFloor,batchRuneLamps,batchSidePlates,sortMatchSurfaces,pickupGaugeTicks}=load('matchBatches.ts');
for(const name of ['teamMaterials','rigidMeshes','rmCad','serialInfantry','robotFinish'])deps['./'+name]=load(name+'.ts');
const {cloneForTeam}=deps['./teamMaterials'];
const {batchStaticStructure,batchFlyingBody}=deps['./rigidMeshes'];
async function model(name,prepare=s=>s){
  const bytes=fs.readFileSync(path.join(__dirname,'../frontend/public/assets',name));
  const loader=new GLTFLoader();
  loader.register(()=>({name:'geometryOnly',loadTexture:async()=>new T.Texture()}));
  const {scene}=await loader.parseAsync(Uint8Array.from(bytes).buffer,'');
  return cloneForTeam(prepare(scene),'red');
}
function uniform(mesh,key){
  const shader={uniforms:{},vertexShader:T.ShaderLib.standard.vertexShader,fragmentShader:T.ShaderLib.standard.fragmentShader};
  mesh.material.onBeforeCompile(shader);
  return shader.uniforms[key].value;
}
function indices(root){
  let count=0;
  root.traverseVisible(o=>{if(o.isMesh)count+=Math.min(o.geometry.index.count,o.geometry.drawRange.count);});
  return count;
}

test('pickup gauge keeps all twelve planar ticks in their original positions',()=>{
  const ticks=pickupGaugeTicks(),plane=new T.PlaneGeometry(.014,.12);
  assert.equal(ticks.index.count,12*plane.index.count);
  for(let i=0;i<12;i++){
    const angle=i*Math.PI/6;
    const pose=new T.Matrix4().makeRotationZ(angle+Math.PI/2).setPosition(Math.cos(angle)*1.1,Math.sin(angle)*1.1,0);
    for(let j=0;j<6;j++){
      const p=new T.Vector3().fromBufferAttribute(plane.attributes.position,plane.index.getX(j)).applyMatrix4(pose);
      const q=new T.Vector3().fromBufferAttribute(ticks.attributes.position,ticks.index.getX(6*i+j));
      assert.ok(p.distanceTo(q)<1e-6);
    }
  }
  plane.dispose();ticks.dispose();
});

test('opaque programs are grouped within their original layer and order only',()=>{
  const scene=new T.Scene(),programs=new Map();
  const items=[2,1,2,1].map((id,i)=>{
    const mesh=new T.Mesh();
    scene.add(mesh);programs.set(mesh.material,{currentProgram:{id}});
    return {id:i,material:mesh.material,groupOrder:0,renderOrder:0,z:i};
  });
  let compare;
  sortMatchSurfaces({properties:programs,setOpaqueSort:fn=>compare=fn},scene);
  assert.deepEqual(items.slice().sort(compare).map(o=>o.id),[1,3,0,2]);
  items[0].groupOrder=-1;
  items[2].renderOrder=-1;
  assert.deepEqual(items.slice().sort(compare).map(o=>o.id),[0,2,1,3]);
});

test('technology core rig preserves the lift and both rotary axes, removable units and indicator lenses',()=>{
  const {coreGeometry}=load('techCoreGeometry.ts');
  const {root,q,p,slide,unit,dispose}=coreGeometry();
  const housing=root.getObjectByName('CoreHousing'),metal=[];
  root.traverse(o=>{if(o.material===housing.material&&o.name!=='CoreEnergyUnit')metal.push(o);});
  const undo=batchCoreMetal(root);
  const batch=root.getObjectByName('JointBatch'),poses=uniform(batch,'uPose');
  assert.ok(metal.length>=7&&metal.every(o=>!o.visible));
  q.rotation.x=.73;p.rotation.z=1.2;slide.position.y=.21;
  root.updateMatrixWorld(true);
  let offset=0;
  for(const [i,mesh] of metal.entries()){
    const local=new T.Matrix4().fromArray(poses,i*16);
    const v=new T.Vector3().fromBufferAttribute(batch.geometry.attributes.position,offset).applyMatrix4(local);
    const expected=new T.Vector3().fromBufferAttribute(mesh.geometry.attributes.position,0).applyMatrix4(mesh.matrixWorld);
    assert.ok(v.distanceTo(expected)<1e-6);
    offset+=mesh.geometry.attributes.position.count;
  }
  assert.equal(offset,batch.geometry.index.count);
  assert.ok(root.getObjectByName('CoreMark').visible);
  assert.ok(unit.getObjectByName('CoreEnergyUnit').visible);
  const rack=new T.Group(),units=[unit.clone(),unit.clone(),unit.clone()];
  units.forEach((u,i)=>{u.position.x=i;rack.add(u);});
  const clear=batchStationUnits(rack),stock=rack.getObjectByName('StationUnits');
  assert.notEqual(stock.material,unit.getObjectByName('CoreEnergyUnit').material);
  assert.equal(stock.material.color,unit.getObjectByName('CoreEnergyUnit').material.color);
  units[1].visible=false;rack.updateMatrixWorld(true);
  assert.equal(stock.count,2);
  units[1].visible=true;rack.updateMatrixWorld(true);
  assert.equal(stock.count,3);
  clear();undo();dispose();
});

test('dual arms retain independent poses, unit and chest visibility, power and plate lights',async()=>{
  const file='robot-heavy-dual.glb';
  const root=await model(file,s=>deps['./robotFinish'].finishRobot(s,'/assets/'+file,deps['./rigidMeshes'].batchRigidMeshes));
  const lighting=deps['./teamMaterials'].chassisLighting(root);
  const switches=['LeftUnit','RightUnit','ChestModule'].map(n=>root.getObjectByName(n));
  const poses=mask=>{
    switches.forEach((o,i)=>o.visible=!!(mask&(1<<i)));
    root.getObjectByName('LeftJ1').rotation.z=mask*.09;
    root.getObjectByName('RightJ1').rotation.z=-mask*.12;
    root.updateMatrixWorld(true);
    return indices(root);
  };
  const expected=Array.from({length:8},(_,i)=>poses(i));
  const restore=batchMatchJoints(root,true);
  const batched=root.children.filter(o=>o.name==='JointBatch'&&o.geometry.hasAttribute('aSurface'));
  assert.ok(batched.length>0);
  const joint=batched[0],uniforms=uniform(joint,'uPose');
  assert.equal(poses(0),expected[0]);
  const original=uniforms.slice();
  for(let i=1;i<8;i++)assert.equal(poses(i),expected[i]);
  assert.ok(original.some((n,i)=>n!==uniforms[i]));
  const lamps=[];
  root.traverseVisible(o=>{if(o.name==='SideArmorLamps')lamps.push(o.material);});
  assert.equal(lamps.length,4);
  lighting.power(false);
  assert.ok(lamps.every(m=>m.emissiveIntensity===0));
  assert.equal(joint.material.color.r,.32);
  lighting.power(true);
  assert.ok(lamps.every(m=>m.emissiveIntensity>0));
  assert.equal(joint.material.color.r,1);
  restore();
  assert.equal(poses(0),expected[0]);
});

test('an identity part follows its parent and accepts independent movement immediately',()=>{
  const root=new T.Group(),mount=new T.Group(),part=new T.Mesh();
  root.add(mount);mount.add(part);
  const standard=part.updateMatrixWorld;
  const undo=batchMatchJoints(root);
  mount.position.set(3,2,1);mount.rotation.z=.25;
  root.updateMatrixWorld(true);
  assert.ok(part.matrixWorld.equals(mount.matrixWorld));
  part.position.z=.84;mount.rotation.y=.6;
  root.updateMatrixWorld(true);
  assert.ok(part.matrixWorld.equals(mount.matrixWorld.clone().multiply(new T.Matrix4().makeTranslation(0,0,.84))));
  assert.equal(part.updateMatrixWorld,standard);
  undo();
});

test('floor batch preserves the measured UV atlas and all triangles',async()=>{
  const root=await model('map-rmuc2027-terrain.glb'),sections=[];
  root.traverse(o=>{if(o.material?.name==='MeasuredField')sections.push(o)});
  const restore=batchMeasuredFloor(root);
  const batch=root.getObjectByName('MeasuredFloorBatch');
  assert.equal(sections.length,11);
  assert.equal(batch.material,sections[0].material);
  assert.ok(sections.every(o=>!o.visible));
  assert.equal(batch.geometry.index.count,sections.reduce((n,o)=>n+o.geometry.index.count,0));
  assert.deepEqual([...batch.geometry.attributes.uv.array],sections.flatMap(o=>[...o.geometry.attributes.uv.array]));
  root.updateMatrixWorld(true);
  const initial=batch.matrixWorld.clone();
  root.updateMatrixWorld(true);
  assert.ok(initial.equals(batch.matrixWorld));
  root.position.x+=.75;
  root.updateMatrixWorld(true);
  assert.equal(batch.matrixWorld.elements[12],initial.elements[12]+.75);
  restore();
  assert.ok(!batch.parent&&sections.every(o=>o.visible));
});

test('each aircraft keeps four separately rotating blades with one draw',async()=>{
  for(const file of ['drone-2761-spec2027.glb','drone-2762-spec2027.glb','drone-2763-spec2027.glb']){
    const root=await model(file,s=>deps['./robotFinish'].finishRobot(s,'/assets/'+file,batchFlyingBody));
    const rotors=[0,1,2,3].map(i=>root.getObjectByName('Rotor_'+i));
    const restore=batchDroneRotors(root,rotors),batch=root.getObjectByName('RotorBatch');
    rotors.forEach((r,i)=>r.rotation.y=(i%2?1:-1)*.86);
    root.updateMatrixWorld(true);
    assert.equal(batch.count,4);
    for(const [i,rotor] of rotors.entries()){
      const mesh=rotor.children[0],pose=new T.Matrix4();
      batch.getMatrixAt(i,pose);
      for(let n=0;n<mesh.geometry.attributes.position.count;n++){
        const p=new T.Vector3().fromBufferAttribute(mesh.geometry.attributes.position,n).applyMatrix4(mesh.matrixWorld);
        const q=new T.Vector3().fromBufferAttribute(batch.geometry.attributes.position,n).applyMatrix4(pose).applyMatrix4(batch.matrixWorld);
        assert.ok(q.distanceTo(p)<1e-6);
      }
    }
    restore();
    assert.ok(rotors.every(r=>r.children[0].layers.mask===root.layers.mask));
  }
});

test('plate instances follow their own mounts and keep live LED materials and visibility',()=>{
  const root=new T.Group(),light=new T.MeshStandardMaterial(),shape=new T.BoxGeometry(.01,.04,.12);
  const lamps=[];
  for(let i=0;i<4;i++){
    const pivot=new T.Group(),lamp=new T.Mesh(shape,light);
    lamp.name='SideArmorLamps';
    lamp.position.x=.3;
    pivot.rotation.y=i*Math.PI/2;
    pivot.add(lamp);root.add(pivot);lamps.push(lamp);
  }
  const restore=batchSidePlates(root);
  const batch=root.getObjectByName('PlateBatch');
  assert.equal(batch.material,light);
  assert.ok(lamps.every(lamp=>lamp.visible&&!lamp.layers.mask));
  lamps[0].parent.visible=false;
  lamps[1].parent.position.y=.37;
  root.position.set(3,.4,2);root.updateMatrixWorld(true);
  assert.equal(batch.count,3);
  const first=new T.Matrix4();
  batch.getMatrixAt(0,first);
  const actual=new T.Vector3().setFromMatrixPosition(first).applyMatrix4(batch.matrixWorld);
  assert.ok(actual.distanceTo(lamps[1].getWorldPosition(new T.Vector3()))<1e-6);
  lamps[0].parent.visible=true;
  root.updateMatrixWorld(true);
  assert.equal(batch.count,4);
  restore();
  assert.ok(!batch.parent&&lamps.every(lamp=>lamp.layers.mask===root.layers.mask));
});

test('balance contacts use the posed CAD vertices before and after batching',async()=>{
  deps['./robotRig']=load('robotRig.ts');
  const {terrainHeight}=deps['./terrain']=load('terrain.ts');
  const {bindSupports,contactAngle}=load('balanceFall.ts','\nexport {bindSupports,contactAngle};');
  const asset=await model('rm27/balance.glb'),group=new T.Group();
  group.add(asset);
  const wheels=[0,1].map(i=>asset.getObjectByName('Wheel_'+i));
  const meshes=[];
  asset.traverse(o=>{if(o.isMesh)meshes.push(o)});
  const {support,hull}=bindSupports(asset,wheels);
  const arena={width:28,height:15,floor_slope_deg:1.5,terrain:[
    {x:13.65,y:7.1,w:.45,h:.74,elevation:.2,kind:'ramp',axis:'y',direction:1},
    {x:14.1,y:7.4,w:1,h:.42,elevation:.16,plane_m:[.06,.03,-.80]},
  ]};
  const restore=batchMatchJoints(asset);
  for(const tilt of [-1.03,.32,.94]){
    asset.getObjectByName('Turret').rotation.y=tilt*.5;
    asset.getObjectByName('GunPitch').rotation.z=-.25;
    asset.rotation.z=tilt;group.rotation.y=tilt+.45;
    group.position.set(tilt*.4,.2,0);
    const actual=support(arena),point=new T.Vector3();
    let expected=-Infinity;
    for(const o of meshes){
      const p=o.geometry.attributes.position;
      for(let i=0;i<p.count;i++){
        point.fromBufferAttribute(p,i).applyMatrix4(o.matrixWorld);
        expected=Math.max(expected,terrainHeight(arena,point.x+14,point.z+7.5)-point.y);
      }
    }
    assert.ok(Math.abs(actual-expected)<1e-7);
    const axle=wheels[0].position.clone().lerp(wheels[1].position,.5);
    for(const sign of [-1,1]){
      let angle=Math.PI/2;
      for(const o of hull){
        const local=asset.matrixWorld.clone().invert().multiply(o.matrixWorld),p=o.geometry.attributes.position;
        for(let i=0;i<p.count;i++){
          point.fromBufferAttribute(p,i).applyMatrix4(local).sub(axle);
          const x=sign*point.x;
          if(x>.08)angle=Math.min(angle,Math.atan2(point.y,x)+Math.asin(.08/Math.hypot(x,point.y)));
        }
      }
      assert.ok(Math.abs(contactAngle(asset,wheels,hull,sign,.08)+sign*angle)<1e-7);
    }
  }
  restore();
});

test('packed CAD keeps exactly the caster indices and poses for the directional shadow',async()=>{
  const root=await model('robot-2733-spec2027.glb',deps['./robotFinish'].finishCadRobot);
  const sources=[];
  root.traverse(o=>{if(o.isMesh)sources.push(o);});
  const before=indices(root);
  const restore=batchMatchJoints(root);
  const casters=root.children.filter(o=>o.name==='JointBatch'&&o.castShadow);
  assert.ok(casters.length);
  const turret=root.getObjectByName('Turret');
  for(const show of [true,false,true]){
    turret.visible=show;
    turret.rotation.y+=.34;
    root.updateMatrixWorld(true);
    const count=indices(root);
    if(show)assert.equal(count,before);
    let shadow=0;
    for(const batch of casters){
      const shader={uniforms:{},vertexShader:T.ShaderLib.depth.vertexShader};
      batch.customDepthMaterial.onBeforeCompile(shader);
      assert.ok(shader.vertexShader.includes('uPose[int(aJoint)]'));
      assert.equal(shader.uniforms.uPose.value,uniform(batch,'uPose'));
      batch.onBeforeShadow();
      shadow+=batch.geometry.drawRange.count;
      batch.onAfterShadow();
    }
    assert.equal(indices(root),count);
    const expected=sources.filter(o=>!o.visible&&o.castShadow).reduce((sum,o)=>{
      for(let n=o.parent;n;n=n.parent)if(!n.visible)return sum;
      return sum+o.geometry.index.count;
    },0);
    assert.equal(shadow,expected);
  }
  restore();
  assert.equal(indices(root),before);
});

test('posed joint batches retain vertex positions, hide subtrees and switch LOD without replacing buffers',async()=>{
  const root=await model('rm27/balance.glb'),before=indices(root);
  const sources=[];
  root.traverse(o=>{if(o.isMesh)sources.push(o);});
  const restore=batchMatchJoints(root);
  root.rotation.set(.2,.3,-.1);
  root.position.set(11,1,-3);
  root.getObjectByName('LegL_Thigh').rotation.z=.39;
  root.getObjectByName('Turret').rotation.y=.84;
  root.updateMatrixWorld(true);
  assert.equal(indices(root),before);
  const batches=root.children.filter(o=>o.name==='JointBatch');
  assert.ok(batches.length>0);
  assert.ok(sources.filter(o=>!o.visible).length>=20);
  for(const batch of batches){
    const poses=uniform(batch,'uPose'),g=batch.geometry;
    const meshes=sources.filter(m=>!m.visible&&m.material.color===batch.material.color);
    let at=0;
    for(const [id,mesh] of meshes.entries()){
      assert.equal(mesh.castShadow,false);
      assert.equal(g.attributes.aJoint.getX(at),id);
      const transform=new T.Matrix4().fromArray(poses,id*16);
      const point=new T.Vector3().fromBufferAttribute(g.attributes.position,at).applyMatrix4(transform);
      assert.ok(g.boundingSphere.containsPoint(point));
      const expected=new T.Vector3().fromBufferAttribute(mesh.geometry.attributes.position,0).applyMatrix4(mesh.matrixWorld);
      assert.ok(point.applyMatrix4(batch.matrixWorld).distanceTo(expected)<1e-5);
      at+=mesh.geometry.attributes.position.count;
    }
    assert.equal(at,g.attributes.position.count);
  }
  const m=sources.find(o=>!o.visible),original=m.geometry,index=batches[0].geometry.index;
  m.geometry=original.clone().setIndex(Array.from(original.index.array.slice(0,3)));
  root.updateMatrixWorld();
  assert.equal(indices(root),before-original.index.count+3);
  assert.equal(batches[0].geometry.index,index);
  m.geometry=original;
  const turret=root.getObjectByName('Turret');
  turret.visible=false;
  root.updateMatrixWorld();
  const without=indices(root);
  assert.ok(without<before);
  restore();
  assert.equal(indices(root),without);
  turret.visible=true;
  assert.equal(indices(root),before);
  assert.ok(sources.every(m=>m.visible));
});

test('one STEP rotor draw retains independent lamp colours, intensity and rotation',async()=>{
  const root=batchStaticStructure(await model('rune-rmuc2027.glb')),rotor=root.getObjectByName('RuneRotor');
  const before=indices(root),lamps=[];
  rotor.traverse(o=>{
    if(o.isMesh&&o.material.name.startsWith('TeamRune')){
      o.material=o.material.clone();
      lamps.push(o);
    }
  });
  const restore=batchRuneLamps(rotor),batch=rotor.getObjectByName('RuneLamps');
  assert.equal(lamps.length,36);
  assert.ok(lamps.every(o=>!o.visible));
  assert.equal(indices(root),before);
  const metal=rotor.getObjectByName('RuneMetalBatch'),plate=rotor.getObjectByName('RunePlateBatch');
  assert.ok(metal&&plate);
  const arm=rotor.getObjectByName('RuneStructure_0'),original=arm.geometry;
  const far=original.clone();
  far.setIndex(new T.BufferAttribute(original.index.array.slice(0,-3),1));
  arm.geometry=far;
  root.updateMatrixWorld(true);
  assert.equal(indices(root),before-3);
  arm.geometry=original;
  root.updateMatrixWorld(true);
  assert.equal(indices(root),before);
  far.dispose();
  const states=uniform(batch,'uLamps');
  lamps[3].material.color.setRGB(.1,.4,.7);
  lamps[3].material.emissiveIntensity=1.2;
  lamps[4].material.emissiveIntensity=0;
  batch.onBeforeRender();
  assert.deepEqual(states[3].toArray(),[.1,.4,.7,1.2]);
  assert.equal(states[4].w,0);
  rotor.rotation.x=.7;
  root.updateMatrixWorld(true);
  let first=0;
  for(const [k,lamp] of lamps.entries()){
    const expected=new T.Vector3().fromBufferAttribute(lamp.geometry.attributes.position,0).applyMatrix4(lamp.matrixWorld);
    const actual=new T.Vector3().fromBufferAttribute(batch.geometry.attributes.position,first).applyMatrix4(batch.matrixWorld);
    assert.ok(expected.distanceTo(actual)<1e-5);
    assert.equal(batch.geometry.attributes.aLamp.getX(first),k);
    first+=lamp.geometry.attributes.position.count;
  }
  restore();
  assert.ok(lamps.every(o=>o.visible));
  assert.equal(indices(root),before);
});

test('a slow frame shows the muzzle flash once and uploads only active particle data',()=>{
  for(const id of ['./types','./terrain','./ricochets','./world'])deps[id]={};
  const {SpritePool,SparkPool}=load('effects.tsx','\nexport {SpritePool,SparkPool};');
  const glow=new SpritePool(2,0),sparks=new SparkPool(2,1);
  const p=new T.Vector3(1,2,3),v=new T.Vector3(4,5,6);
  glow.add({p:p.clone(),life:.04});
  glow.step(.05);glow.commit();
  assert.equal(glow.geometry.drawRange.count,1);
  const {position,aAlpha}=glow.geometry.attributes;
  assert.equal(aAlpha.getX(0),1);
  assert.equal(position.data,aAlpha.data);
  assert.equal(position.data.updateRanges[0].count,9);
  glow.step(.01);glow.commit();
  assert.equal(glow.geometry.drawRange.count,0);
  assert.equal(position.data.version,1);
  sparks.write(p,v,.02,[1,.5,.25],.5);
  sparks.write(v,p,.04,[.2,.3,1],.75);
  sparks.commit();
  const {aStart,aEnd,aWidth,aColor}=sparks.geometry.attributes;
  assert.ok(aStart.data.isInstancedInterleavedBuffer);
  assert.equal(aStart.data,aWidth.data);
  assert.equal(aStart.data.updateRanges[0].count,22);
  assert.equal(aStart.getX(1),4);
  assert.equal(aEnd.getZ(1),3);
  assert.equal(aColor.getW(1),.75);
  assert.equal(sparks.geometry.instanceCount,2);
  sparks.commit();
  assert.equal(sparks.geometry.instanceCount,0);
});
