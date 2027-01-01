const {test}=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path');
const T=require(path.join(path.dirname(require.resolve('three')),'three.module.js'));
const {GLTFLoader}=require('three/examples/jsm/loaders/GLTFLoader.js');
const {prepareRobotScene}=require('../frontend/src/customModels.ts');
const {cloneForTeam,chassisLighting}=require('../frontend/src/teamMaterials.ts');
const {bindFoldingOmni}=require('../frontend/src/foldingOmni.ts');
const {bindDualHeavy}=require('../frontend/src/dualHeavy.ts');
const old=JSON.parse(fs.readFileSync(path.join(__dirname,'../frontend/src/lightBarExports.json'),'utf8'));
const folder=path.join(__dirname,'../frontend/public/assets');
const rm26=JSON.parse(fs.readFileSync(path.join(__dirname,'../frontend/src/rm26Assets.json'),'utf8'));
const current={
  ...Object.fromEntries(Object.keys(rm26).map(url=>[url,['LI01',[0,0,0]]])),
  '/assets/rm27/NJUST.glb':['LI01',[0,0,0]],
  '/assets/rm27/NJUSTProvincial.glb':['LI01',[0,0,0]],
  '/assets/rm27/NJUSTRegional.glb':['LI01',[0,0,0]],
  '/assets/rm27/Taurus3National.glb':['LI01',[0,0,0]],
  '/assets/rm27/ORIGIN.glb':['LI01',[0,0,0]],
  '/assets/rm27/TDT.glb':['LI01',[0,0,0]],
  '/assets/rm27/A234.glb':['Turret',[-206.9286,116.4642,0]],
  '/assets/robot-2733-spec2027.glb':['Turret',[-181.774,241.72,-.00467]],
  '/assets/rm27/robot-2771-spec2027.glb':['Chassis',[-209.635,234.829,.439]],
  '/assets/rm27/robot-2771-three.glb':['Chassis',[-209.635,234.829,.439]],
  '/assets/rm27/balance.glb':['ArmorMount_2',[3.5,80,0]],
  '/assets/rm27/balance-three.glb':['ArmorMount_2',[3.5,80,0]],
  '/assets/robot-heavy-dual.glb':['DualBar',[21.5,6,0]],
};
const urls=fs.readdirSync(folder,{recursive:true}).map(f=>f.replaceAll('\\','/'))
  .filter(f=>f.endsWith('.glb')&&(f.startsWith('robot-')||f.startsWith('drone-')||f.startsWith('rm27/')))
  .map(f=>'/assets/'+f);
const measured={'LightBarHousing':[31.07158,55.60377,285],'LightBarMain':[2,25.512178,243],'LightBarAux':[2,3.190599,257]};
const v=()=>new T.Vector3();
async function load(url){
  const b=fs.readFileSync(path.join(folder,'..',url));
  return new GLTFLoader().parseAsync(b.buffer.slice(b.byteOffset,b.byteOffset+b.length),'');
}
function near(a,b){
  assert.equal(a.length,b.length);
  for(const [i,n] of a.entries())assert.ok(Math.abs(n-b[i])<.001,JSON.stringify({a,b}));
}
// Project transformed vertices into orthonormal world axes. An axis-aligned
// world box hides scaling errors after yaw, elevation and folding.
function measure(mesh){
  const m=mesh.matrixWorld,axes=[0,1,2].map(i=>v().setFromMatrixColumn(m,i).normalize());
  for(let i=0;i<3;i++)assert.ok(Math.abs(axes[i].dot(axes[(i+1)%3]))<1e-6);
  const p=mesh.geometry.attributes.position,b=new T.Box3(),q=v(),local=v(),left=new T.Box3();
  for(let i=0;i<p.count;i++){
    q.fromBufferAttribute(p,i).applyMatrix4(m).multiplyScalar(1000);
    local.set(...axes.map(a=>a.dot(q)));b.expandByPoint(local);
    if(p.getZ(i)<0)left.expandByPoint(local);
  }
  near(b.getSize(q).toArray(),measured[mesh.name]);
  if(mesh.name==='LightBarAux')near(left.getSize(q).toArray(),[2,3.190599,49.069279]);
}
function visible(root,mesh,distance){
  const dir=v().set(1,0,0).transformDirection(mesh.matrixWorld);
  for(const z of [-.11,0,.11]){
    const from=mesh.localToWorld(v().set(0,0,z)).addScaledVector(dir,distance);
    const hit=new T.Raycaster(from,dir.clone().negate(),0,distance+.001).intersectObject(root,true)[0];
    assert.equal(hit?.object.name,mesh.name,mesh.parent.name+' at '+z+' behind '+hit?.object.name);
  }
}
test('LI01 world dimensions, support, team power and negative controls across both seasons',async()=>{
  let fitted=0;
  for(const url of urls){
    const {scene,animations}=await load(url);
    const template=prepareRobotScene(scene,url,!!animations.length);
    const mount=current[url]??old[url];
    if(!mount){
      // Avoid formatting a cyclic Three scene when an export gains a bar.
      assert.ok(template.getObjectByName('LightBarHousing')===undefined,url);
      continue;
    }
    assert.equal(template,prepareRobotScene(scene,url,!!animations.length));
    const red=cloneForTeam(template,'red'),blue=cloneForTeam(template,'blue');
    const main=red.getObjectByName('LightBarMain'),aux=red.getObjectByName('LightBarAux');
    assert.ok(main&&aux,url);
    assert.equal(main.parent.name,mount[0],url);
    if(current[url])near(main.position.toArray().map(x=>x*1000),mount[1]);
    else{
      const names={Turret:'Turret_TeamGlow',Chassis:'Chassis_TeamGlow',LightBar:'LightBar_TeamGlow'};
      const original=scene.getObjectByName(names[mount[0]]);
      const face=original.position.clone();face.x+=.002;
      near(main.position.toArray().map(x=>x*1000),face.toArray().map(x=>x*1000));
      assert.equal(main.parent.getObjectByName(names[mount[0]]),undefined);
    }
    red.updateMatrixWorld(true);
    for(const name of Object.keys(measured)){
      const parts=red.getObjectsByProperty('name',name);
      assert.equal(parts.length,1,url);
      assert.equal(parts[0].parent,main.parent);
      measure(parts[0]);
    }
    visible(red,main,current[url] ? .5 : .001);
    const state=chassisLighting(red),other=chassisLighting(blue);
    assert.notEqual(main.material,aux.material);
    for(const lamp of [main,aux]){
      const enemy=blue.getObjectByName(lamp.name);
      assert.notEqual(lamp.material,enemy.material);
      assert.ok(lamp.material.emissive.r>lamp.material.emissive.b);
      assert.ok(enemy.material.emissive.b>enemy.material.emissive.r);
      assert.equal(lamp.material.toneMapped,false);
    }
    assert.ok(!state.lamps.some(p=>p.m===main.material),url);
    const shader={uniforms:{},vertexShader:'#include <begin_vertex>',fragmentShader:'#include <opaque_fragment>'};
    main.material.onBeforeCompile(shader);
    assert.match(shader.fragmentShader,/fraction=\(vBarZ-barExtent.x\)\/barExtent.y/);
    const {x:left,y:span}=shader.uniforms.barExtent.value;
    near([left*1000,span*1000],[121.5,-243]);
    assert.notEqual(main.userData.li01Level,blue.getObjectByName('LightBarMain').userData.li01Level);
    const dual=mount[0]==='DualBar'?bindDualHeavy(red):null;
    const pigment=main.material.color.clone();
    other.power(true,50,100);
    for(const [alive,health] of [[true,100],[true,75],[true,50],[true,25],[true,0],[false,0],[true,100]]){
      state.power(alive,health,100);
      assert.equal(shader.uniforms.barLevel.value,health/100);
      const boundary=left+span*shader.uniforms.barLevel.value;
      near([boundary*1000],[121.5-243*health/100]);
      assert.equal(blue.getObjectByName('LightBarMain').userData.li01Level.value,.5);
      for(const lamp of [main,aux]){
        assert.equal(lamp.material.emissiveIntensity>0,alive);
        assert.ok(lamp.material.color.equals(alive?pigment:new T.Color().setScalar(.005)));
        assert.ok(blue.getObjectByName(lamp.name).material.emissiveIntensity>0);
      }
      if(dual){
        const robot={team:'red',alive,carried_units:0};
        dual.live({time:0,court:{width:28,height:15}},null,robot,robot,1,0,0,false);
        const glow=red.getObjectByName('DualGlow');
        assert.equal(glow.material.uniforms.energy.value>0,alive);
        assert.equal(glow.material.uniforms.barLevel,shader.uniforms.barLevel);
        near(glow.material.uniforms.halfSize.value.toArray().map(x=>x*2000),[243,25.512178]);
      }
    }
    // LI01 changes state even when power and HP remain unchanged. The
    // auxiliary identification, other chassis and HP mask are independent.
    const lit=main.material.emissive.clone(),auxLit=aux.material.emissive.clone();
    for(const active of [true,false,true]){
      state.power(true,40,100,active);
      const light=main.material.emissive;
      assert.equal(light.g>light.r&&light.g>light.b,active,url);
      assert.ok(aux.material.emissive.equals(auxLit),url);
      assert.equal(shader.uniforms.barLevel.value,.4);
      assert.equal(blue.getObjectByName('LightBarMain').userData.li01Level.value,.5);
    }
    state.power(false,40,100,true);
    assert.equal(main.material.emissiveIntensity,0);
    assert.equal(shader.uniforms.barLevel.value,0);
    state.power(true,80,100,true);
    assert.ok(main.material.emissive.g>main.material.emissive.r);
    state.power(true,80,100,false);
    assert.ok(main.material.color.equals(pigment));
    assert.ok(main.material.emissive.equals(lit));
    fitted++;
  }
  assert.equal(fitted,new Set([...Object.keys(current),...Object.keys(old)]).size);
});
test('LI01 stays rigid and visible through all folding sequences and a seek back',async()=>{
  for(const url of ['/assets/rm27/TDT.glb','/assets/rm27/A234.glb','/assets/robot-2733-spec2027.glb']){
    const {scene}=await load(url),rig=cloneForTeam(prepareRobotScene(scene,url,false),'blue');
    const fold=bindFoldingOmni(rig),turret=rig.getObjectByName('Turret'),pitch=rig.getObjectByName('GunPitch');
    const arm=rig.getObjectByName('FoldArm')??rig.getObjectByName('Roll'),main=rig.getObjectByName('LightBarMain');
    const local=main.matrix.clone(),angles=new Set();
    for(const t of [0,.1,.2,.35,.5,.65,.8,.9,1,.5,0]){
      turret.rotation.y=.45;pitch.rotation.z=0;
      fold(t);rig.updateMatrixWorld(true);
      angles.add(arm.name==='Roll'?arm.rotation.x:arm.rotation.z);
      assert.ok(main.matrix.equals(local));
      for(const name of Object.keys(measured))measure(rig.getObjectByName(name));
      visible(rig,main,.5);
    }
    assert.ok(angles.size>5);
  }
});
test('an imported carrier scale changes only the installation position',async()=>{
  const url='/assets/rm27/balance.glb',{scene}=await load(url);
  scene.getObjectByName('ArmorMount_2').scale.set(1.15,.85,1.35);
  const template=prepareRobotScene(scene,url,false);
  template.updateMatrixWorld(true);
  for(const name of Object.keys(measured))measure(template.getObjectByName(name));
});

test('a re-exported Blender module keeps its own HP and the original bracket',()=>{
  const {prepareLightBar}=require('../frontend/src/refereeLightBar.ts');
  const rig=new T.Group(),module=new T.Group(),light=new T.MeshStandardMaterial({name:'TeamGlow'});
  module.name='LI01';module.userData.li01Module=true;
  module.position.set(.014,.042,0);
  module.add(new T.Mesh(new T.BoxGeometry(),light));
  const bracket=new T.Mesh();bracket.name='LightBarBracket';
  const other=new T.Mesh(new T.BoxGeometry(),light);other.name='Indicator';
  rig.add(module,bracket,other);
  const url='/assets/robot-2761-spec2027.glb';
  const instance=prepareLightBar(rig,url,scene=>scene.clone(true));
  instance.updateMatrixWorld(true);
  assert.equal(module.children.length,1);
  assert.ok(instance.getObjectByName(bracket.name));
  assert.equal(instance.getObjectByName(other.name).material,light);
  const main=instance.getObjectByName('LightBarMain');
  assert.notEqual(main.material,light);
  near(main.getWorldPosition(v()).multiplyScalar(1000).toArray(),[14,42,0]);
  for(const name of Object.keys(measured))measure(instance.getObjectByName(name));
  chassisLighting(instance).power(true,25,100);
  assert.equal(main.userData.li01Level.value,.25);
});
