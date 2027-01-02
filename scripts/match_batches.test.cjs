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
const {inHandsetView,batchMobileHardware,batchCoreMetal,batchStationUnits,batchDroneRotors,batchMatchJoints,batchMeasuredFloor,batchSidePlates,sortMatchSurfaces,pickupGaugeTicks}=deps['./matchBatches']=load('matchBatches.ts');
deps['./collisionFlashes']=load('collisionFlashes.ts');
deps['./runeLights']=load('runeLights.ts');
const {batchRuneLamps}=load('runeDisplay.ts');
test('desktop camera cuts only rewrite colour indices while the light retains all active hardware',()=>{
  const scene=new T.Scene(),camera=new T.PerspectiveCamera(50,1,.1,30);
  const lens=new T.Frustum().setFromProjectionMatrix(camera.projectionMatrix);
  const parts=[-4,0,4].map(x=>{
    const m=new T.Mesh(new T.PlaneGeometry(.2,.2),new T.MeshStandardMaterial({name:'DetectorShell'}));
    m.position.set(x,0,-3);m.castShadow=true;scene.add(m);return m;
  });
  const restore=batchMobileHardware(scene,lens,new Set(),true,1024);
  scene.updateMatrixWorld();
  const batch=scene.getObjectByName('MobileHardware'),{drawRange,index}=batch.geometry;
  const depth=index.array.slice(0,18);
  assert.deepEqual(drawRange,{start:18,count:6});
  assert.equal(index.getX(drawRange.start),4);
  index.clearUpdateRanges();
  camera.position.x=4;camera.updateMatrixWorld();
  lens.setFromProjectionMatrix(camera.projectionMatrix.clone().multiply(camera.matrixWorldInverse));
  scene.updateMatrixWorld();
  assert.deepEqual(index.updateRanges,[{start:18,count:6}]);
  assert.equal(index.getX(drawRange.start),8);
  assert.deepEqual(index.array.slice(0,18),depth);
  parts[0].visible=false;
  scene.updateMatrixWorld();
  batch.onBeforeShadow();
  assert.deepEqual(drawRange,{start:0,count:12});
  assert.deepEqual(index.array.slice(0,12),depth.slice(6));
  batch.onAfterShadow();
  assert.deepEqual(drawRange,{start:18,count:6});
  restore();
});

test('warm static textures once across hidden meshes and leave dynamic maps alone',()=>{
  const scene=new T.Scene(),map=new T.Texture({width:4,height:4}),uploaded=[];
  map.needsUpdate=true;
  const material=new T.MeshStandardMaterial({normalMap:map,map,emissiveMap:new T.DataTexture(new Uint8Array(4),1,1)});
  material.emissiveMap.needsUpdate=true;
  const mesh=new T.Mesh(new T.PlaneGeometry(),[material,new T.MeshBasicMaterial({map})]);
  mesh.visible=false;scene.add(mesh);
  deps['./matchBatches'].warmMatchTextures({initTexture:t=>uploaded.push(t)},scene);
  assert.deepEqual(uploaded,[map]);
});

test('spectator hardware stays pickable in the original vehicle across camera cuts',()=>{
  const scene=new T.Scene(),camera=new T.PerspectiveCamera(64,1,.1,30);
  const lens=new T.Frustum().setFromProjectionMatrix(camera.projectionMatrix);
  const ray=new T.Raycaster(),group=new T.Group(),parts=[];
  scene.add(group);
  for(let i=0;i<3;i++){
    const pin=new T.Mesh(new T.PlaneGeometry(.2,.2),new T.MeshStandardMaterial({name:'DetectorShell'}));
    pin.position.set(i-.95,0,-3);pin.castShadow=true;
    group.add(pin);parts.push(pin);
  }
  const target=()=>{ray.setFromCamera(new T.Vector2(),camera);return ray.intersectObject(group)[0]?.object;};
  scene.updateMatrixWorld();
  assert.equal(target(),parts[1]);
  const previous=ray.layers.mask;
  const restore=batchMobileHardware(scene,lens,new Set(),true,1024,ray);
  scene.updateMatrixWorld();
  const batch=scene.getObjectByName('MobileHardware');
  assert.ok(batch.castShadow&&camera.layers.test(batch.layers));
  assert.ok(parts.every(m=>!camera.layers.test(m.layers)));
  assert.equal(target(),parts[1]);
  group.position.x=-1;scene.updateMatrixWorld();
  assert.equal(target(),parts[2]);
  ray.layers.enable(4);
  restore();
  assert.equal(ray.layers.mask,previous|(1<<4));
  assert.ok(parts.every(m=>m.layers.mask===1));
  assert.equal(target(),parts[2]);
});
test('UW01 cables follow independent mounts in one draw and retain their vertex colours',()=>{
  const scene=new T.Scene(),lens=new T.Frustum().setFromProjectionMatrix(new T.PerspectiveCamera(80,1,.1,30).projectionMatrix);
  const parts=Array.from({length:3},(_,i)=>{
    const g=new T.PlaneGeometry(.2,.2);
    g.setAttribute('color',new T.BufferAttribute(new Float32Array(g.attributes.position.count*3).fill(.25*(i+1)),3));
    const cable=new T.Mesh(g,new T.MeshStandardMaterial({vertexColors:true,metalness:.24,roughness:.56}));
    cable.name='UW01Cable';
    const joint=new T.Group();
    joint.add(cable);joint.position.set(i,0,-5);scene.add(joint);
    return cable;
  });
  const restore=batchMobileHardware(scene,lens,new Set());
  scene.updateMatrixWorld();
  const batch=scene.getObjectByName('MobileHardware');
  assert.equal(batch.geometry.drawRange.count,18);
  assert.deepEqual(parts.map((_,i)=>batch.geometry.attributes.color.getX(4*i)),[.25,.5,.75]);
  parts[0].parent.position.x=30;scene.updateMatrixWorld();
  assert.equal(batch.geometry.drawRange.count,12);
  restore();
  assert.ok(parts.every(m=>m.layers.mask===1));
});
test('UW01 mount keeps single-material cylinder caps and follows its pivot without merging multi-material parts',()=>{
  const scene=new T.Scene(),arm=new T.Group(),lens=new T.Frustum();
  arm.position.z=-4;scene.add(arm);
  lens.setFromProjectionMatrix(new T.PerspectiveCamera(80,1,.1,30).projectionMatrix);
  const pins=Array.from({length:4},(_,i)=>{
    const material=new T.MeshStandardMaterial({color:0x706680});
    const pin=new T.Mesh(new T.CylinderGeometry(.03,.03,.08,20),i===3?[material,material,material]:material);
    assert.ok(pin.geometry.groups.length>1);
    pin.userData.uw01Mount=true;
    pin.position.x=i*.1;arm.add(pin);return pin;
  });
  const restore=batchMobileHardware(scene,lens,new Set(),true);
  scene.updateMatrixWorld();
  const batch=scene.getObjectByName('MobileHardware');
  assert.equal(batch.geometry.drawRange.count,pins[0].geometry.index.count*3);
  assert.equal(pins[3].layers.mask,1);
  arm.rotation.z=.4;arm.position.x=.5;scene.updateMatrixWorld();
  for(let i=0;i<3;i++)assert.deepEqual([...batch.poses.slice(i*16,i*16+16)],pins[i].matrixWorld.elements.map(Math.fround));
  restore();
  assert.ok(pins.every(pin=>pin.layers.mask===1));
});
test('phone hardware shares a draw but tracks each mount, light, visibility and restoration',()=>{
  const scene=new T.Scene(),rig=new T.Group(),camera=new T.PerspectiveCamera(80,1,.1,30);
  scene.add(rig);
  rig.position.z=-5;
  const lens=new T.Frustum().setFromProjectionMatrix(camera.projectionMatrix);
  const parts=Array.from({length:5},()=>{
    const mesh=new T.Mesh(new T.BoxGeometry(.2,.2,.2),new T.MeshStandardMaterial({name:'TeamGlow',emissive:0xff0000}));
    mesh.geometry.clearGroups();rig.add(mesh);return mesh;
  });
  parts[3].material.onBeforeCompile=()=>{};
  parts[4].name='CADFan19A';
  const restore=batchMobileHardware(scene,lens,new Set(['CADFan19A']));
  scene.updateMatrixWorld();
  const batch=scene.getObjectByName('MobileHardware');
  assert.equal(batch.geometry.drawRange.count,108);
  assert.deepEqual(parts.map(m=>m.layers.mask),[0,0,0,1,1]);
  const shader={...T.ShaderLib.standard,uniforms:{}};
  batch.material.onBeforeCompile(shader);
  const {uHardware,uInk}=shader.uniforms;
  assert.equal(uHardware.value[14],-5);
  assert.equal(uInk.value[4],1);
  const version=batch.geometry.index.version;
  parts[0].position.x=1;parts[0].material.emissiveIntensity=0;
  scene.updateMatrixWorld();
  assert.equal(uHardware.value[12],1);
  assert.equal(uInk.value[4],0);
  assert.equal(batch.geometry.index.version,version);
  parts[0].position.x=30;parts[1].visible=false;
  scene.updateMatrixWorld();assert.equal(batch.geometry.drawRange.count,36);
  rig.visible=false;scene.updateMatrixWorld();assert.equal(batch.geometry.drawRange.count,0);
  restore();assert.ok(parts.every(m=>m.layers.mask===1));
  assert.equal(scene.getObjectByName('MobileHardware'),undefined);
});
test('camera turns upload only changed index spans and preserve uploads pending while offscreen',()=>{
  const scene=new T.Scene(),lens=new T.Frustum();
  const parts=Array.from({length:5},(_,i)=>{
    const mesh=new T.Mesh(new T.PlaneGeometry(.1,.1),new T.MeshStandardMaterial({name:'TeamGlow'}));
    mesh.position.set(i,0,-2);scene.add(mesh);return mesh;
  });
  const undo=batchMobileHardware(scene,lens,new Set());
  const batch=scene.getObjectByName('MobileHardware'),index=batch.geometry.index;
  const gpu=index.array.slice();
  function draw(left,right){
    lens.setFromProjectionMatrix(new T.Matrix4().makeOrthographic(left,right,1,-1,.1,10));
    scene.updateMatrixWorld();
    assert.equal(batch.visible,batch.geometry.drawRange.count>0);
  }
  function upload(ids){
    for(const {start,count} of index.updateRanges)gpu.set(index.array.subarray(start,start+count),start);
    index.clearUpdateRanges();
    assert.equal(batch.geometry.drawRange.count,ids.length*6);
    assert.deepEqual(Array.from(gpu.slice(0,ids.length*6)),
      ids.flatMap(i=>Array.from(parts[i].geometry.index.array,n=>4*i+n)));
  }
  draw(-1,5);upload([0,1,2,3,4]);
  const version=index.version;
  draw(-1,2.5);upload([0,1,2]);
  assert.equal(index.version,version);
  draw(-1,3.5);
  assert.deepEqual(index.updateRanges,[{start:18,count:6}]);
  parts[2].visible=false;draw(-1,3.5);
  assert.deepEqual(index.updateRanges,[{start:12,count:12}]);
  upload([0,1,3]);
  draw(6,7);upload([]);
  parts[2].visible=true;draw(-1,5);upload([0,1,2,3,4]);
  parts[0].material.emissive.setRGB(.5,0,0);scene.updateMatrixWorld();
  assert.equal(uniform(batch,'uInk')[4],.5);
  undo();
});

test('phone batches retain normalized vertex paint, neutral plain parts and live team tints',()=>{
  const scene=new T.Scene(),lens=new T.Frustum();
  const meshes=Array.from({length:5},(_,i)=>{
    const g=new T.PlaneGeometry(),m=new T.MeshStandardMaterial({name:'FieldStation',vertexColors:i!==1});
    const c=new T.BufferAttribute(new Uint8Array(12).fill(128),3,true);
    if(i===3)c.setUsage(T.DynamicDrawUsage);
    g.setAttribute('color',i===4?new T.BufferAttribute(new Float32Array(16),4):c);
    const part=new T.Mesh(g,m);scene.add(part);return part;
  });
  const restore=batchMobileHardware(scene,lens,new Set());
  const batch=scene.getObjectByName('MobileHardware');
  assert.deepEqual(meshes.map(m=>m.layers.mask),[0,0,0,1,1]);
  assert.ok(batch.material.vertexColors);
  const color=batch.geometry.attributes.color;
  assert.ok(Math.abs(color.getX(0)-128/255)<1e-6);
  assert.equal(color.getX(4),1);
  meshes[0].material.color.setRGB(.25,.5,.75);
  scene.updateMatrixWorld(true);
  assert.deepEqual(Array.from(uniform(batch,'uInk').slice(0,3)),[.25,.5,.75]);
  restore();
  assert.ok(meshes.every(m=>m.layers.mask===1));
});
for(const name of ['teamMaterials','rigidMeshes','rmCad','robotFinish'])deps['./'+name]=load(name+'.ts');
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
  assert.equal(poses.length,metal.length*16);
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
  const stable=stock.instanceMatrix.version;
  rack.updateMatrixWorld(true);
  assert.equal(stock.instanceMatrix.version,stable);
  units[2].visible=false;rack.updateMatrixWorld(true);
  assert.equal(stock.count,2);
  assert.equal(stock.instanceMatrix.version,stable);
  const radius=stock.boundingSphere.radius;
  units[2].visible=true;rack.updateMatrixWorld(true);
  assert.ok(stock.boundingSphere.radius>radius);
  assert.equal(stock.instanceMatrix.version,stable);
  units[1].position.y+=.00001;rack.updateMatrixWorld(true);
  assert.equal(stock.instanceMatrix.version,stable+1);
  assert.equal(stock.instanceMatrix.array[16+13],Math.fround(units[1].position.y));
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

test('identity groups update animated, newly attached and manually positioned descendants',()=>{
  const scene=new T.Scene(),mount=new T.Group(),pivot=new T.Object3D(),part=new T.Mesh();
  scene.add(mount);mount.add(pivot);pivot.add(part);
  const standard=mount.updateMatrixWorld;
  const undo=batchMobileHardware(scene,new T.Frustum(),new Set());
  assert.notEqual(mount.updateMatrixWorld,standard);
  scene.position.x=1;part.position.z=.7;
  scene.updateMatrixWorld();
  assert.deepEqual(part.matrixWorld.elements.slice(12,15),[1,0,.7]);
  const extra=new T.Mesh();
  pivot.add(extra);extra.position.x=3;
  pivot.matrixAutoUpdate=false;pivot.matrix.makeTranslation(0,2,0);
  scene.updateMatrixWorld();
  assert.equal(pivot.updateMatrixWorld,standard);
  assert.deepEqual(extra.matrixWorld.elements.slice(12,15),[4,2,0]);
  assert.deepEqual(part.matrixWorld.elements.slice(12,15),[1,2,.7]);
  undo();
  assert.equal(mount.updateMatrixWorld,standard);
});

test('court renders no zone discs on desktop or handset',()=>{
  const scene=fs.readFileSync(path.join(__dirname,'../frontend/src/CourtScene.tsx'),'utf8');
  assert.doesNotMatch(scene,/floorPadBatch|<Zone\b|ZONE_TINTS/);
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

test('each aircraft casts from its airframe, shell and four separately rotating blades with one rotor draw',async()=>{
  for(const file of ['drone-2761-spec2027.glb','drone-2762-spec2027.glb','drone-2763-spec2027.glb','drone-2764-spec2027.glb']){
    const root=await model(file,s=>deps['./robotFinish'].finishRobot(s,'/assets/'+file,batchFlyingBody));
    const rotors=[0,1,2,3].map(i=>root.getObjectByName('Rotor_'+i));
    const restore=batchDroneRotors(root,rotors),batch=root.getObjectByName('RotorBatch');
    const shadows=[];
    root.traverse(o=>{if(o.castShadow)shadows.push(o.material.name);});
    assert.deepEqual(shadows.sort(),['CarbonPlate','MachinedAlloy','TeamPrimaryShell']);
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
    root.traverse(o=>assert.equal(o.castShadow,false));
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

test('stationary plate slots skip matrix work and follow visibility swaps and motion',()=>{
  const root=new T.Group(),shape=new T.BoxGeometry(.01,.04,.12),light=new T.MeshStandardMaterial();
  const lamps=[1,2,3].map(x=>{
    const lamp=new T.Mesh(shape,light);
    lamp.name='SideArmorLamps';lamp.position.x=x;root.add(lamp);
    return lamp;
  });
  const restore=batchSidePlates(root),batch=root.getObjectByName('PlateBatch');
  const update=()=>{
    root.updateMatrixWorld(true);
    const visible=lamps.filter(l=>l.visible);
    assert.equal(batch.count,visible.length);
    const inverse=batch.matrixWorld.clone().invert();
    visible.forEach((lamp,i)=>{
      const expected=new T.Matrix4().multiplyMatrices(inverse,lamp.matrixWorld);
      assert.deepEqual([...batch.instanceMatrix.array.slice(i*16,i*16+16)],expected.elements.map(Math.fround));
    });
  };
  lamps[0].visible=false;
  update();
  let inversions=0,products=0;
  batch.inverse.invert=function(){inversions++;return T.Matrix4.prototype.invert.call(this);};
  batch.relative.multiplyMatrices=function(a,b){products++;return T.Matrix4.prototype.multiplyMatrices.call(this,a,b);};
  update();
  assert.equal(products,0);
  lamps[2].position.x+=.00001;update();
  assert.equal(products,1);
  lamps[0].visible=true;lamps[1].visible=false;update();
  assert.equal(products,2);
  assert.equal(inversions,0);
  root.rotation.y=.32;update();
  assert.equal(inversions,1);
  lamps[1].visible=true;update();
  products=0;update();
  assert.equal(products,0);
  assert.equal(inversions,1);
  restore();
});

test('a mobile plate batch follows the driving lens without hiding referee lamps from lighting',()=>{
  const root=new T.Group(),shape=new T.BoxGeometry(.01,.04,.12),light=new T.MeshStandardMaterial();
  const lens=new T.Frustum(),camera=new T.PerspectiveCamera(60,1,.05,50);
  const lamps=[-1,1].map(z=>{
    const lamp=new T.Mesh(shape,light);
    lamp.name='SideArmorLamps';
    lamp.position.z=z;
    root.add(lamp);
    return lamp;
  });
  const restore=batchSidePlates(root,lens),batch=root.getObjectByName('PlateBatch');
  const pose=new T.Matrix4();
  const coarse=shape.clone();
  for(const z of [-1,1,-1]){
    for(const lamp of lamps)lamp.geometry=z>0?coarse:shape;
    camera.lookAt(0,0,z);
    camera.updateMatrixWorld();
    lens.setFromProjectionMatrix(camera.projectionMatrix.clone().multiply(camera.matrixWorldInverse));
    root.updateMatrixWorld(true);
    assert.equal(batch.count,1);
    assert.equal(batch.geometry,z>0?coarse:shape);
    batch.getMatrixAt(0,pose);
    assert.equal(pose.elements[14],z);
    assert.ok(lamps.every(o=>o.visible&&!o.layers.mask));
  }
  restore();
  assert.ok(lamps.every(o=>o.visible&&o.layers.mask===root.layers.mask));
});

test('shared plate streams keep separate instance bindings across detail changes and release only their copies',()=>{
  const shape=new T.BoxGeometry(.01,.04,.12),light=new T.MeshStandardMaterial();
  const lens=new T.Frustum().setFromProjectionMatrix(new T.Matrix4());
  const far=new T.BufferGeometry();
  for(const [name,attr] of Object.entries(shape.attributes))far.setAttribute(name,attr);
  far.setIndex([0,1,2]);
  const create=()=>{
    const root=new T.Group();
    const lamps=[-.3,.3].map(x=>{
      const lamp=new T.Mesh(shape,light);
      lamp.name='SideArmorLamps';lamp.position.x=x;root.add(lamp);
      return lamp;
    });
    const undo=batchSidePlates(root,lens);
    return {root,lamps,undo,batch:root.getObjectByName('PlateBatch')};
  };
  const first=create(),second=create(),copy=second.batch.geometry;
  assert.equal(first.batch.geometry,shape);
  assert.notEqual(copy,shape);
  assert.notEqual(copy.attributes.position,shape.attributes.position);
  assert.deepEqual(copy.attributes.position.array,shape.attributes.position.array);
  assert.equal(second.batch.material,light);
  for(const lamp of second.lamps)lamp.geometry=far;
  second.root.updateMatrixWorld(true);
  const distant=second.batch.geometry;
  assert.notEqual(distant,far);
  assert.deepEqual(distant.index.array,far.index.array);
  for(const src of [shape,far,shape]){
    for(const lamp of second.lamps)lamp.geometry=src;
    second.root.updateMatrixWorld(true);
    assert.equal(second.batch.geometry,src===shape?copy:distant);
    assert.equal(first.batch.geometry,shape);
    assert.equal(second.batch.count,2);
  }
  const disposed=[];
  for(const g of [shape,far,copy,distant])g.addEventListener('dispose',()=>disposed.push(g.id));
  second.undo();first.undo();
  assert.deepEqual(disposed,[copy.id,distant.id]);
  const again=create();
  assert.equal(again.batch.geometry,shape);
  again.undo();
});

test('tilt support matches vertex heights on seams, overlapping decks and slope reversals',()=>{
  deps['./allianceSuspension']=load('allianceSuspension.ts');
  deps['./robotRig']=load('robotRig.ts');
  const {terrainHeight}=deps['./terrain']=load('terrain.ts');
  const {bindSupports}=load('balanceFall.ts','\nexport {bindSupports};');
  const asset=new T.Group(),group=new T.Group();
  group.add(asset);
  for(const sign of [-1,1]){
    const part=new T.Mesh(new T.BoxGeometry(.4,.2,.26,12,8,10));
    part.position.x=.17*sign;asset.add(part);
  }
  const {rollSupport}=bindSupports(asset,[]);
  const deck={x:1,y:.7,w:.4,h:.8,plane_m:[.03,-.01,.04],polygon:[[1,.7],[1.4,.7],[1.4,1.5],[1,1.5]]};
  const lip={x:1.2,y:1,w:.3,h:.5,plane_m:[0,0,.8]};
  const ramp={kind:'ramp',axis:'x',x:.7,y:.8,w:.25,h:.4,elevation:.045};
  for(const terrain of [[],[deck,lip],[ramp,deck,lip]])for(const angle of [0,1.5,-1.5,undefined]){
    const court={width:2,height:2,name:'rmuc2026',floor_slope_deg:angle,terrain};
    const slope=Math.tan((angle??0)*Math.PI/180);
    for(const i of [-5,-2,-1,0,1,3,5,0]){
      group.position.set(i*.1,.061,i*.04);asset.rotation.set(.1*i,-.23*i,.21*i);
      const lift=rollSupport(court,group);
      // Legacy snapshots with no terrain and no explicit slope use
      // the floor at the chassis centre for all vertices in this pose.
      const base=terrainHeight(court,group.position.x+1,group.position.z+1);
      const flat=!terrain.length&&!slope,top=flat?base:base+Math.abs(slope)+.02;
      const v=new T.Vector3();let expected=0;
      for(const part of asset.children){
        const pos=part.geometry.attributes.position;
        for(let j=0;j<pos.count;j++){
          v.fromBufferAttribute(pos,j).applyMatrix4(part.matrixWorld);
          const h=flat?base:terrainHeight(court,v.x+1,v.z+1);
          expected=Math.max(expected,(h<=top?h:(1-Math.abs(v.z))*slope)-v.y);
        }
      }
      assert.ok(Math.abs(lift-expected)<1e-8,JSON.stringify({i,angle,terrain,lift,expected}));
    }
  }
});

test('balance contacts use the posed CAD vertices before and after batching',async()=>{
  deps['./allianceSuspension']=load('allianceSuspension.ts');
  deps['./robotRig']=load('robotRig.ts');
  const {terrainHeight}=deps['./terrain']=load('terrain.ts');
  const {bindSupports,contactAngle}=load('balanceFall.ts','\nexport {bindSupports,contactAngle};');
  const asset=await model('rm27/balance.glb'),group=new T.Group();
  group.add(asset);
  const wheels=[0,1].map(i=>asset.getObjectByName('Wheel_'+i));
  const meshes=[];
  asset.traverse(o=>{if(o.isMesh)meshes.push(o)});
  const {support,hull}=bindSupports(asset,wheels);
  const court={width:28,height:15,floor_slope_deg:1.5,terrain:[
    {x:13.65,y:7.1,w:.45,h:.74,elevation:.2,kind:'ramp',axis:'y',direction:1},
    {x:14.1,y:7.4,w:1,h:.42,elevation:.16,plane_m:[.06,.03,-.80]},
  ]};
  const restore=batchMatchJoints(asset);
  for(const tilt of [-1.03,.32,.94]){
    asset.getObjectByName('Turret').rotation.y=tilt*.5;
    asset.getObjectByName('GunPitch').rotation.z=-.25;
    asset.rotation.z=tilt;group.rotation.y=tilt+.45;
    group.position.set(tilt*.4,.2,0);
    const actual=support(court),point=new T.Vector3();
    let expected=-Infinity;
    for(const o of meshes){
      const p=o.geometry.attributes.position;
      for(let i=0;i<p.count;i++){
        point.fromBufferAttribute(p,i).applyMatrix4(o.matrixWorld);
        expected=Math.max(expected,terrainHeight(court,point.x+14,point.z+7.5)-point.y);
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

test('a mobile lens clips individual joints without removing their shadows',async()=>{
  const root=await model('robot-2733-spec2027.glb',deps['./robotFinish'].finishCadRobot);
  const lens=new T.Frustum(),m=new T.Matrix4();
  const restore=batchMatchJoints(root,false,lens);
  const batches=root.children.filter(o=>o.name==='JointBatch');
  assert.ok(batches.length);
  function view(x){
    lens.setFromProjectionMatrix(m.makeOrthographic(x-4,x+4,4,-4,-4,4));
    root.updateMatrixWorld(true);
    let main=0,shadow=0;
    for(const b of batches){
      const range=b.geometry.drawRange;
      main+=Math.min(range.count,b.geometry.index.count);
      if(!b.castShadow)continue;
      const {start,count}=range;
      b.onBeforeShadow();
      shadow+=range.count;
      b.onAfterShadow();
      assert.equal(range.start,start);
      assert.equal(range.count,count);
    }
    return {main,shadow};
  }
  const first=view(0);
  assert.ok(first.main>0&&first.shadow>0);
  assert.deepEqual(view(20),{main:0,shadow:first.shadow});
  assert.deepEqual(view(0),first);
  restore();
});

test('a clipped joint comes back with the current pose, sphere and LOD after the chassis stops',()=>{
  const root=new T.Group(),lens=new T.Frustum(),pivot=new T.Group();
  const material=new T.MeshStandardMaterial({name:'RobotMatteGraphite',vertexColors:true});
  root.add(pivot);
  const links=Array.from({length:4},(_,i)=>{
    const g=new T.PlaneGeometry(.1,.1);
    g.deleteAttribute('uv');
    g.setAttribute('color',new T.BufferAttribute(new Uint16Array(16),4,true));
    const m=new T.Mesh(g,material);
    m.position.set(i,0,-2);m.receiveShadow=true;pivot.add(m);return m;
  });
  const restore=batchMatchJoints(root,false,lens),batch=root.getObjectByName('JointBatch');
  const poses=uniform(batch,'uPose'),index=batch.geometry.index;
  function view(x){
    lens.setFromProjectionMatrix(new T.Matrix4().makeOrthographic(x-5,x+5,1,-1,.1,10));
    for(let i=0;i<3;i++)root.updateMatrixWorld();
  }
  view(0);const original=index.array.slice();
  view(-20);
  assert.equal(batch.geometry.drawRange.count,0);
  root.position.x=6;view(-20);
  const last=links[3],full=last.geometry;
  last.position.x=4;last.geometry=full.clone().setIndex([0,2,1]);view(-20);
  view(6);
  assert.equal(batch.geometry.drawRange.count,21);
  assert.equal(poses[3*16+12],4);
  assert.ok(batch.geometry.boundingSphere.containsPoint(last.position));
  index.clearUpdateRanges();
  last.geometry=full;view(6);
  assert.deepEqual(index.array,original);
  assert.deepEqual(index.updateRanges,[{start:18,count:6}]);
  pivot.visible=false;view(6);
  assert.equal(batch.geometry.drawRange.count,0);
  last.position.x=3;pivot.visible=true;view(6);
  assert.equal(poses[3*16+12],3);
  assert.equal(batch.geometry.drawRange.count,24);
  restore();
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
  const full=index.array.slice();
  m.geometry=original.clone().setIndex(Array.from(original.index.array.slice(0,3)));
  const simplified=m.geometry;
  root.updateMatrixWorld();
  assert.equal(indices(root),before-original.index.count+3);
  assert.equal(batches[0].geometry.index,index);
  const reduced=index.array.slice(0,batches[0].geometry.drawRange.count);
  for(const level of [original,simplified,original]){
    m.geometry=level;
    root.updateMatrixWorld();
    const expected=level===original?full:reduced;
    assert.equal(batches[0].geometry.drawRange.count,expected.length);
    assert.deepEqual(index.array.subarray(0,expected.length),expected);
  }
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

test('one STEP lamp draw covers all ten-ring plates, strips, rims and logo and follows the rotor LOD',async()=>{
  const root=batchStaticStructure(await model('rune-rmuc2027.glb')),rotor=root.getObjectByName('RuneRotor');
  const before=indices(root),lamps=[];
  rotor.traverse(o=>{if(o.isMesh&&o.material.name.startsWith('TeamRune'))lamps.push(o);});
  const display=batchRuneLamps(rotor,'#ff3b30'),batch=rotor.getObjectByName('RuneLamps');
  const after=indices(root);
  assert.equal(lamps.length,36);
  assert.ok(lamps.every(o=>!o.visible));
  assert.ok(rotor.getObjectByName('RuneMetalBatch'));
  assert.ok(after<before);
  const arm=rotor.getObjectByName('RuneStructure_0'),original=arm.geometry;
  const far=original.clone();
  far.setIndex(new T.BufferAttribute(original.index.array.slice(0,-3),1));
  arm.geometry=far;
  root.updateMatrixWorld(true);
  assert.equal(indices(root),after-3);
  arm.geometry=original;
  root.updateMatrixWorld(true);
  assert.equal(indices(root),after);
  far.dispose();
  const states=uniform(batch,'uStates'),ids=[0,4,3,2,1];
  const metal=rotor.getObjectByName('RuneMetalBatch');
  assert.notEqual(metal.material,arm.material);
  assert.equal(uniform(metal,'uStates'),states);
  assert.equal(uniform(metal,'uTeam'),uniform(batch,'uTeam'));
  const state={status:'activating',mode:'large',lit:[1,4],rounds:2};
  display.update(state,2.125,ids);
  assert.equal(uniform(batch,'uProgress'),.4);
  assert.equal(uniform(metal,'uProgress'),.4);
  assert.equal(uniform(batch,'uPhase'),.75);
  assert.equal(uniform(batch,'uLogo'),1);
  assert.deepEqual(Array.from(states,v=>v.x),[0,1,0,0,1]);
  display.update({...state,relight_at:2.35},2.2,ids);
  assert.equal(uniform(batch,'uProgress'),0);
  assert.ok(states.every(v=>v.length()===0));
  display.update({status:'active',active_until:49},10,ids);
  assert.ok(states.every(v=>v.z===1));
  display.update({status:'idle'},50,ids);
  assert.equal(uniform(batch,'uLogo'),0);
  assert.equal(uniform(metal,'uLogo'),0);
  assert.ok(states.every(v=>v.length()===0));
  display.update(state,2.125,ids);
  assert.equal(uniform(batch,'uPhase'),.75);
  rotor.rotation.x=.7;
  root.updateMatrixWorld(true);
  const {position,aPanel}=batch.geometry.attributes;
  for(let k=0;k<5;k++){
    const panel=rotor.getObjectByName('RuneTarget_'+k),center=new T.Vector3();
    panel.getWorldPosition(center);
    const radii=[],strips=[];
    for(let i=0;i<aPanel.count;i++){
      if(aPanel.getW(i)!==k)continue;
      const v=new T.Vector3().fromBufferAttribute(position,i).applyMatrix4(batch.matrixWorld);
      if(aPanel.getZ(i)===1)radii.push(v.distanceTo(center));
      if(aPanel.getZ(i)===2)strips.push(aPanel.getX(i));
    }
    assert.ok(Math.min(...radii)<1e-6&&Math.abs(Math.max(...radii)-.154)<1e-6);
    assert.ok(Math.abs(Math.min(...strips)-175)<1e-3&&Math.abs(Math.max(...strips)-505)<1e-3);
  }
  display.dispose();
  assert.ok(lamps.every(o=>o.visible));
  assert.equal(indices(root),before);
});

test('a slow frame shows the muzzle flash once and uploads only active particle data',()=>{
  for(const id of ['./types','./terrain','./ricochets','./world'])deps[id]={};
  deps['./player/options']={options:{effects:'high'}};
  deps['./collisionFlashes']=load('collisionFlashes.ts');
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

test('worker vertices match the original pool under load, delayed jobs, pauses and a replay seek',()=>{
  for(const id of ['./types','./terrain','./ricochets','./world'])deps[id]={};
  deps['./player/options']={options:{effects:'high'}};
  const {SpritePool}=load('effects.tsx','\nexport {SpritePool};');
  const {advanceSprites,transfers}=deps['./spriteVertices']=load('spriteVertices.ts');
  const {SpriteRenderer}=load('spriteRenderer.ts');
  let job,terminated=false;
  const worker={
    postMessage(data,transfer){
      assert.equal(job,undefined,'no second job while a frame is in flight');
      job=structuredClone(data,{transfer});
    },
    terminate(){terminated=true;},
    reply(){
      if(!job)return;
      advanceSprites(job);
      worker.onmessage({data:structuredClone(job,{transfer:transfers(job)})});
      job=undefined;
    }
  };
  const renderer=new SpriteRenderer(worker,24,32);
  const make=()=>[new SpritePool(24,1),new SpritePool(32,0)];
  let original=make(),actual=make();
  for(let i=0;i<90;i++){
    if(i===30){
      renderer.clear();
      original=make();actual=make();
    }
    if(i===65)worker.onerror({preventDefault(){}});
    if(i%7!==1)worker.reply();
    const dt=[.006,.012,.05,0,.008][i%5];
    for(const pair of [original,actual]){
      pair[0].write(new T.Vector3(i,2,3),.1,[1,0,0],[1,0,0],0,.5);
      if(i===30)continue;
      for(const pool of pair)for(let k=0;k<(i%4?3:22);k++){
        pool.add({p:new T.Vector3(i,.32,-k),v:new T.Vector3(.4,k*.24,.1),life:.01+k*.013,
          drag:k*.03,g:-.9,seed:.7,s0:.2,s1:.7,fadeIn:k%2?.12:0,c0:[1,.6,.2],c1:[.1,.2,.3]});
      }
    }
    const page=renderer.draw(dt,actual[0].items,actual[1].items);
    actual[0].append(page.glow);actual[1].append(page.smoke);
    for(let j=0;j<2;j++){
      original[j].step(dt);
      const data=pool=>{
        pool.commit();
        return [...pool.geometry.attributes.position.data.array.slice(0,pool.geometry.drawRange.count*9)];
      };
      assert.deepEqual(data(actual[j]),data(original[j]),'frame '+i+', pool '+j);
    }
  }
  assert.ok(terminated&&renderer.stats.used>0&&renderer.stats.late>0);
});

test('lit handset hardware keeps receivers separate and retains offscreen shadow casters',()=>{
  const scene=new T.Scene(),lens=new T.Frustum();
  const parts=Array.from({length:7},(_,i)=>{
    const m=new T.Mesh(new T.PlaneGeometry(),new T.MeshStandardMaterial({name:'TeamGlow'}));
    m.receiveShadow=i<3;m.castShadow=i===6;
    scene.add(m);return m;
  });
  const restore=batchMobileHardware(scene,lens,new Set(),true);
  const groups=scene.children.filter(m=>m.name==='MobileHardware');
  assert.deepEqual(groups.map(m=>m.receiveShadow),[true,false]);
  assert.equal(parts[6].layers.mask,1);
  scene.updateMatrixWorld();
  assert.deepEqual(groups.map(m=>m.geometry.drawRange.count),[18,18]);
  restore();
  assert.ok(parts.every(m=>m.layers.mask===1));
});

test('phone caster batch keeps off-camera depth, current poses and the original pass ranges',()=>{
  const scene=new T.Scene(),lens=new T.Frustum().setFromProjectionMatrix(new T.PerspectiveCamera(60,1,.1,30).projectionMatrix);
  const items=Array.from({length:6},(_,i)=>{
    const part=new T.Mesh(new T.PlaneGeometry(.25,.25),new T.MeshStandardMaterial({name:'Step27_Mechanism'}));
    part.position.set(i,0,-4);part.castShadow=true;part.receiveShadow=true;
    scene.add(part);return part;
  });
  items[4].customDepthMaterial=new T.MeshDepthMaterial();
  items[5].material.shadowSide=T.DoubleSide;
  const restore=batchMobileHardware(scene,lens,new Set(),true);
  scene.updateMatrixWorld();
  const b=scene.getObjectByName('MobileHardware');
  assert.ok(b.castShadow&&b.receiveShadow);
  assert.deepEqual(items.map(o=>o.layers.mask),[0,0,0,0,1,1]);
  const shader={uniforms:{},vertexShader:T.ShaderLib.depth.vertexShader};
  b.customDepthMaterial.onBeforeCompile(shader);
  assert.ok(shader.vertexShader.includes('uHardware[int(aPart)]'));
  const poses=shader.uniforms.uHardware.value;
  assert.equal(poses[3*16+12],3);
  function check(first,count){
    const {drawRange,index}=b.geometry;
    assert.equal(drawRange.start,first*6);assert.equal(drawRange.count,(count-first)*6);
    b.onBeforeShadow();
    assert.equal(drawRange.start,0);assert.equal(drawRange.count,count*6);
    if(first===1)assert.equal(index.getX(0),12);
    b.onAfterShadow();
    assert.equal(drawRange.start,first*6);assert.equal(drawRange.count,(count-first)*6);
  }
  check(1,4);
  items[3].position.x=-1;items[0].visible=false;scene.updateMatrixWorld();
  check(0,3);assert.equal(poses[3*16+12],-1);
  for(const item of items)item.position.x=20;
  scene.updateMatrixWorld();check(3,3);
  restore();assert.ok(items.every(o=>o.layers.mask===1));
});

test('handset frustum agrees with all eight corners including tilted and mirrored hardware',()=>{
  const camera=new T.PerspectiveCamera(67,1.5,.1,25);
  const lens=new T.Frustum().setFromProjectionMatrix(camera.projectionMatrix);
  const box=new T.Box3(new T.Vector3(-1,-.07,-.15),new T.Vector3(.35,.12,.22));
  const points=Array.from({length:8},(_,i)=>new T.Vector3(
    i&1?box.min.x:box.max.x,i&2?box.min.y:box.max.y,i&4?box.min.z:box.max.z));
  let tighter=0;
  const hint={plane:-1};
  for(let i=0;i<1000;i++){
    const matrix=new T.Matrix4().makeRotationFromEuler(new T.Euler(i*.47,i*.31,i*.93))
      .scale(new T.Vector3(i%2?2:-2,.5,1.2)).setPosition(4*Math.cos(i),3*Math.sin(i*.21),-5*Math.sin(i*.49));
    const corners=points.map(p=>p.clone().applyMatrix4(matrix));
    const inside=lens.planes.every(plane=>corners.some(p=>plane.distanceToPoint(p)>=-1e-6));
    assert.equal(inHandsetView(lens,box,matrix),inside);
    assert.equal(inHandsetView(lens,box,matrix,hint),inside);
    assert.equal(inHandsetView(lens,box,matrix,hint),inside);
    assert.equal(hint.plane<0,inside);
    if(!inside&&lens.intersectsBox(box.clone().applyMatrix4(matrix)))tighter++;
  }
  assert.ok(tighter>0);
});
