const {test}=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),ts=require('typescript');
const THREE=require(path.join(path.dirname(require.resolve('three')),'three.module.js'));
const {GLTFLoader}=require('three/examples/jsm/loaders/GLTFLoader.js');
const deps={three:THREE};
for(const name of ['teamMaterials','rigidMeshes','rmCad','serialInfantry','robotFinish','robotRig']){
  // The GLTF loader creates RGBA16 buffers in the host realm. Use the same
  // constructor for material type checks as in the single-realm browser.
  const context={Uint16Array,exports:{},require:id=>deps[id]??require(id)};
  const code=fs.readFileSync(path.join(__dirname,'../frontend/src/'+name+'.ts'),'utf8');
  vm.runInNewContext(ts.transpileModule(code,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,context);
  deps['./'+name]=context.exports;
}
const {cloneForTeam,chassisLighting,robotFinishes}=deps['./teamMaterials'];
const {batchRigidMeshes,batchFlyingBody}=deps['./rigidMeshes'];
const {finishRobot,finishCadRobot}=deps['./robotFinish'];
const {OMNI_CAD,BALANCE_CAD}=deps['./rmCad'];
const assets=path.join(__dirname,'../frontend/public/assets');
function census(root){
  let meshes=0,triangles=0;
  root.traverse(o=>{if(o.isMesh){meshes++;triangles+=(o.geometry.index?.count??o.geometry.attributes.position.count)/3}});
  return {meshes,triangles};
}
const active=new Set(Object.values(require('../config/rules.json').robot_designs).map(model=>model.asset));
const models=fs.readdirSync(assets).filter(n=>/^(robot|drone)-.*\.glb$/.test(n));
models.push(BALANCE_CAD.slice('/assets/'.length));
for(const file of models){
  test('finite geometry, joints, materials and team isolation: '+file,async()=>{
    const b=fs.readFileSync(path.join(assets,file));
    const {scene}=await new GLTFLoader().parseAsync(b.buffer.slice(b.byteOffset,b.byteOffset+b.byteLength),'');
    const batch=file.startsWith('drone-')?batchFlyingBody:batchRigidMeshes;
    const url='/assets/'+file,cad=url===OMNI_CAD||url===BALANCE_CAD;
    const prepare=()=>cad?finishCadRobot(scene):finishRobot(scene,url,batch);
    const base=cad?scene:batch(scene),template=prepare();
    assert.equal(template,prepare());
    if(file==='robot-heavy-concept.glb'){
      assert.equal(template,base);
      const heavy=cloneForTeam(template,'blue'),status=heavy.getObjectByName('HCLauncher');
      assert.ok(status);
      const surfaces=new Set();
      heavy.traverse(o=>{
        if(!o.isMesh)return;
        const m=o.material;
        if(m.name==='RobotMatteGraphite'){
          assert.equal(m.customProgramCacheKey(),'rm27-cad-finish');
          assert.equal(o.geometry.attributes.color.count,o.geometry.attributes.position.count);
        }
        if(m.name==='MachinedAlloy')assert.equal(m.roughness,.39);
        surfaces.add(m.name);
      });
      for(const key of ['RobotMatteGraphite','MachinedAlloy','TeamGlow','HCStatus'])assert.ok(surfaces.has(key));
      assert.ok(census(template).triangles<81284,'heavy exceeds the dogleg close-up mesh');
      const {lamps}=chassisLighting(heavy);
      assert.ok(lamps.length);
      for(const {m} of lamps)assert.equal(m.toneMapped,false);
    }
    if(active.has(url)||file.startsWith('drone-'))assert.ok(robotFinishes.has(template));
    const before=census(base),after=census(template);
    assert.ok(after.meshes<=before.meshes+1);
    const serial=url===deps['./serialInfantry'].SERIAL_INFANTRY;
    assert.ok(after.triangles<=before.triangles+(serial?14000:1500));
    const red=cloneForTeam(template,'red'),blue=cloneForTeam(template,'blue');
    const a=new THREE.Box3().setFromObject(scene,true),bnds=new THREE.Box3().setFromObject(red,true);
    if(serial){
      assert.ok(bnds.max.x-bnds.min.x<=.5);
      assert.ok(bnds.max.z-bnds.min.z<.805);
      assert.ok(Math.abs(bnds.min.y-a.min.y)<1e-5);
      console.log({before,after,size:bnds.getSize(new THREE.Vector3()).toArray()});
    }else assert.ok(a.min.distanceTo(bnds.min)<1e-5&&a.max.distanceTo(bnds.max)<1e-5,file+' bounds '+a.min.toArray()+' '+bnds.min.toArray()+' '+a.max.toArray()+' '+bnds.max.toArray());
    scene.traverse(o=>{
      if(o.isMesh)assert.ok(!o.geometry.hasAttribute('aFinish'));
      else if(o.name)assert.ok(red.getObjectByName(o.name),file+' lost '+o.name);
    });
    red.traverse(o=>{
      if(!o.isMesh)return;
      const g=o.geometry;
      for(const key of ['position','normal'])assert.ok(g.attributes[key].array.every(Number.isFinite),file+' '+o.name+' '+key);
      g.computeBoundingBox();g.computeBoundingSphere();
      const values=[...g.boundingBox.min.toArray(),...g.boundingBox.max.toArray(),...g.boundingSphere.center.toArray(),g.boundingSphere.radius];
      assert.ok(values.every(Number.isFinite),file+' '+o.name+' invalid bounds');
      if(g.hasAttribute('aFinish')){
        assert.equal(g.attributes.aFinish.count,g.attributes.position.count);
        if(g.hasAttribute('aSurface'))assert.equal(o.material.customProgramCacheKey(),'robot-finish-batch');
      }
    });
    if(cad){
      assert.equal(template,scene);
      assert.equal(red.userData.whiteArmorDigits,true);
      const geometry=[],owned=[];
      scene.traverse(o=>{if(o.isMesh)geometry.push(o.geometry);});
      red.traverse(o=>{
        if(!o.isMesh)return;
        assert.equal(o.geometry,geometry[owned.length]);
        owned.push(o.material);
        if(o.material.name==='RobotMatteGraphite')assert.equal(o.material.customProgramCacheKey(),'rm27-cad-finish');
        if(o.material.name==='MachinedAlloy')assert.equal(o.material.roughness,.39);
      });
      assert.equal(geometry.length,owned.length);
      for(let i=0;i<4;i++){
        const mount=red.getObjectByName('ArmorMount_'+i);
        const number=mount.getObjectByName('ArmorNumber_'+i);
        const lamp=mount.getObjectByName('ArmorMount_'+i+'_LED');
        const panel=mount.getObjectByName('ArmorPlate_'+i+'_CAD');
        assert.ok(panel&&number);
        assert.equal(lamp.material.name,'TeamGlow');
        assert.equal(lamp.material.toneMapped,false);
        const pos=lamp.geometry.attributes.position;
        const sides=new Set();
        for(let k=0;k<pos.count;k++){
          const z=pos.getZ(k);
          assert.ok(Math.abs(z)>.05);
          sides.add(Math.sign(z));
        }
        assert.equal(sides.size,2);
      }
      assert.ok(chassisLighting(red).lamps.length);
      // A single HP diffuser, separate from the four pairs of side LEDs.
      const main=red.getObjectByName('LightBarMain');
      assert.equal(main.parent.name,url===OMNI_CAD?'Turret':'ArmorMount_2');
      const light=chassisLighting(red),other=chassisLighting(blue);
      const otherBar=blue.getObjectByName('LightBarMain');
      assert.notEqual(main.material,otherBar.material);
      assert.ok(!light.lamps.some(p=>p.m===main.material));
      const compile=mesh=>{
        const shader={uniforms:{},vertexShader:'#include <begin_vertex>',fragmentShader:'#include <opaque_fragment>'};
        mesh.material.onBeforeCompile(shader);
        assert.match(shader.fragmentShader,/barLevel/);
        return shader.uniforms.barLevel;
      };
      const level=compile(main),opponent=compile(otherBar);
      other.power(true,80,100);
      for(const [alive,hp,max,expected] of [[true,40,80,.5],[false,40,80,0],[true,10,80,.125],[true,90,80,1],[true,0,0,0],[true,80,80,1]]){
        light.power(alive,hp,max);
        assert.equal(level.value,expected);
        assert.equal(opponent.value,.8);
        assert.equal(main.material.emissiveIntensity>0,alive);
      }
    }else if(template===base)return;
    if(scene.getObjectByName('ArmorSticker'))assert.equal(red.userData.whiteArmorDigits,true,file);
    const r=chassisLighting(red),bl=chassisLighting(blue);
    assert.equal(r.lamps.length,bl.lamps.length);
    for(const {m} of r.lamps)assert.ok(m.emissive.r>m.emissive.b);
    for(const {m} of bl.lamps)assert.ok(m.emissive.b>m.emissive.r);
    r.power(false);for(const {m} of r.lamps)assert.equal(m.emissiveIntensity,0);
    for(const {m} of bl.lamps)assert.ok(m.emissiveIntensity>0);
    r.power(true);for(const {m,intensity} of r.lamps)assert.equal(m.emissiveIntensity,intensity);
    const parent=new THREE.Group(),owned=new Set();
    let disposed=0,shared=0;
    red.traverse(o=>{if(o.isMesh)owned.add(o.material);});
    owned.forEach(m=>m.addEventListener('dispose',()=>disposed++));
    blue.traverse(o=>{if(o.isMesh)o.geometry.addEventListener('dispose',()=>shared++);});
    parent.add(red);parent.remove(red);
    assert.equal(disposed,owned.size);assert.equal(shared,0);
  });
}

test('305 moves complete side mounts, keeps the front and rear, and clears the moving leg envelope',async()=>{
  const {SERIAL_INFANTRY:url,SERIAL_SIDE_MOUNT_M:offset,CARRIER_RADIUS_M:shaft}=deps['./serialInfantry'];
  const {legRig,poseLegs}=deps['./robotRig'];
  const b=fs.readFileSync(path.join(assets,path.basename(url)));
  const {scene}=await new GLTFLoader().parseAsync(b.buffer.slice(b.byteOffset,b.byteOffset+b.byteLength),'');
  const root=cloneForTeam(finishRobot(scene,url,batchRigidMeshes),'red');
  const rig=legRig(root),wheels=[0,1].map(i=>root.getObjectByName('Wheel_'+i));
  assert.equal(rig.kind,'serial');
  const hardware=require('../config/rules.json').robot_designs['305'];
  assert.equal(offset,hardware.armor_side_mount_m);
  const {leg_min_m:min,leg_nominal_m:nominal,leg_max_m:max}=hardware;
  let closest=Infinity;
  for(const i of [0,1,2,3]){
    const name='ArmorMount_'+i,old=scene.getObjectByName(name),mount=root.getObjectByName(name);
    assert.deepEqual(mount.quaternion.toArray(),old.quaternion.toArray());
    assert.equal(mount.position.y,old.position.y);
    assert.equal(mount.position.x,old.position.x);
    if(i%2===0)assert.equal(mount.position.z,old.position.z);
    else{
      const s=i===1?-1:1;
      assert.equal(mount.position.z,s*offset);
      const bounds=new THREE.Box3().setFromObject(old,true);
      const inside=(s===1?bounds.min.z:-bounds.max.z)+offset-Math.abs(old.position.z);
      // All leg and wheel motion in the original rig is about local Z.
      // Its lateral envelope therefore holds even between sampled angles.
      for(const part of [wheels[i===1?1:0],rig.thigh[i===1?1:0]]){
        const limit=new THREE.Box3().setFromObject(part,true);
        closest=Math.min(closest,inside-(s===1?limit.max.z:-limit.min.z));
      }
    }
  }
  assert.ok(closest>.003);
  const samples=[];
  for(const l of [min,nominal,max])for(let i=0;i<=72;i++)samples.push([l,Math.PI*i/36]);
  const end=new THREE.Vector3(),hub=new THREE.Vector3();
  const wheelBounds=new THREE.Box3().setFromObject(wheels[0],true);
  const stockWheel=new THREE.Box3().setFromObject(scene.getObjectByName('Wheel_0'),true);
  assert.ok(wheelBounds.max.z<=stockWheel.max.z+1e-6);
  const tyreRadius=wheelBounds.getSize(new THREE.Vector3()).y/2;
  let tyreGap=Infinity;
  for(const [length,hip] of samples){
    poseLegs(rig,[length,length],wheels,hip);
    root.updateMatrixWorld(true);
    for(const side of [0,1]){
      rig.shank[side].localToWorld(end.set(0,-hardware.leg_lower_m,0));
      wheels[side].getWorldPosition(hub);
      assert.ok(Math.hypot(hub.x-end.x,hub.y-end.y)<1e-5);
      tyreGap=Math.min(tyreGap,Math.hypot(hub.x,hub.y-hardware.hip_height_m)-tyreRadius-shaft);
    }
  }
  assert.ok(tyreGap>.009);
  console.log({closest,samples:samples.length,tyreGap});
});
