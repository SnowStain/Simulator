const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),ts=require('typescript');
const T=require(path.join(path.dirname(require.resolve('three')),'three.module.js'));
const deps={three:T};
function load(name){
  const scope={exports:{},Uint16Array,require:id=>deps[id]??require(id)};
  const source=fs.readFileSync(path.join(__dirname,'../frontend/src',name+'.ts'),'utf8');
  vm.runInNewContext(ts.transpileModule(source,{compilerOptions:{
    module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,
  }}).outputText,scope);
  return deps['./'+name]=scope.exports;
}
const {batchMobileHardware,batchMatchJoints}=load('matchBatches');
const {bindDriveMatrices,renderDriveFrame}=load('driveMatrices');

test('driver projection preserves visibility, layers, group order, casters and live graph ownership',()=>{
  const scene=new T.Scene(),cam=new T.PerspectiveCamera(),roots=scene.children;
  const arm=new T.Group(),joint=new T.Object3D(),pin=new T.Mesh(),lamp=new T.PointLight();
  const hidden=new T.Mesh(),ordered=new T.Group(),panel=new T.Mesh(),custom=new T.Group();
  arm.layers.set(2);pin.castShadow=true;hidden.layers.disableAll();ordered.renderOrder=4;
  custom.updateMatrixWorld=function(force){T.Group.prototype.updateMatrixWorld.call(this,force);};
  scene.add(arm,ordered,custom);arm.add(joint);joint.add(pin,hidden,lamp);ordered.add(panel);
  const restore=bindDriveMatrices(scene);
  const before=scene.onBeforeRender=function(){assert.equal(this.children,roots);};
  let seen,fail=false;
  const gl={xr:{enabled:false},render(s,c){
    s.updateMatrixWorld();s.onBeforeRender(this,s,c,null);
    seen=Array.from(s.children);
    assert.equal(pin.parent,joint);assert.equal(arm.parent,s);
    if(fail)throw Error('draw interrupted');
  }};
  function check(expected){
    renderDriveFrame(gl,scene,cam);
    assert.equal(scene.children,roots);assert.equal(scene.onBeforeRender,before);
    assert.equal(seen.length,expected.length);
    expected.forEach((o,i)=>assert.equal(seen[i],o));
  }
  check([pin,lamp,ordered,custom]);
  arm.visible=false;check([ordered,custom]);arm.visible=true;
  const extra=new T.Mesh();joint.add(extra);check([pin,lamp,extra,ordered,custom]);
  joint.remove(extra);ordered.renderOrder=0;check([pin,lamp,panel,custom]);
  cam.layers.set(2);check([]);
  const alternate=new T.Mesh();alternate.layers.set(2);custom.add(alternate);
  check([custom]);cam.layers.set(0);
  fail=true;assert.throws(()=>renderDriveFrame(gl,scene,cam),/draw interrupted/);
  assert.equal(scene.children,roots);assert.equal(scene.onBeforeRender,before);fail=false;
  check([pin,lamp,panel,custom]);
  gl.xr.enabled=true;check([arm,ordered,custom]);gl.xr.enabled=false;
  restore();check([arm,ordered,custom]);
});

test('driver projection keeps nested render order, LOD selection and shadow order across layer changes',()=>{
  const scene=new T.Scene(),camera=new T.PerspectiveCamera(),rig=new T.Group(),rack=new T.Group();
  const boom=new T.Mesh(),pin=new T.Mesh(),light=new T.PointLight(),lod=new T.LOD();
  const near=new T.Mesh(),far=new T.Mesh(),shield=new T.Mesh();
  scene.add(rig);rig.add(rack,light,shield);rack.add(boom,lod);boom.add(pin);
  lod.addLevel(near,0);lod.addLevel(far,10);
  boom.layers.set(1);shield.layers.set(1);
  for(const part of [pin,near,far,shield])part.castShadow=true;
  const restore=bindDriveMatrices(scene);
  function order(){
    const items=[],shadows=[];
    function visit(o,group){
      if(!o.visible)return;
      if(o.layers.test(camera.layers)){
        if(o.isGroup)group=o.renderOrder;
        if(o.isLOD)o.update(camera);
        if(o.isMesh||o.isLight)items.push([o.id,group]);
        if(o.isMesh&&o.castShadow)shadows.push(o.id);
      }
      for(const child of o.children)visit(child,group);
    }
    visit(scene,0);
    return {items,shadows};
  }
  let expected;
  const gl={xr:{enabled:false},render(s,c){
    s.updateMatrixWorld();s.onBeforeRender(this,s,c,null);
    assert.deepEqual(order(),expected);
  }};
  for(let i=0;i<32;i++){
    rig.renderOrder=i&1?3:0;rack.renderOrder=i&2?5:0;
    rack.visible=!(i&4);camera.layers.mask=i&8?3:1;
    camera.position.z=i&16?20:1;camera.updateMatrixWorld();
    scene.updateMatrixWorld();expected=order();
    near.visible=far.visible=false;
    renderDriveFrame(gl,scene,camera);
    assert.equal(pin.parent,boom);assert.equal(lod.parent,rack);
  }
  restore();
});

test('a rail outside the eye stays in the light and re-enters on the first camera or pose change',()=>{
  const scene=new T.Scene(),cam=new T.PerspectiveCamera(),lens=new T.Frustum();
  const g=new T.BoxGeometry(.1,8,.1);g.computeBoundingBox();
  const rail=new T.Mesh(g,new T.MeshStandardMaterial());
  rail.position.set(2,0,-2);rail.castShadow=true;scene.add(rail);
  const restore=bindDriveMatrices(scene,lens);
  const shadowMap={enabled:true,needsUpdate:false,autoUpdate:false,type:T.PCFShadowMap};
  let seen;
  const gl={xr:{enabled:false},shadowMap,render(s,c){
    s.updateMatrixWorld();s.onBeforeRender(this,s,c,null);seen=s.children.includes(rail);
  }};
  function draw(expected,right=1){
    lens.setFromProjectionMatrix(new T.Matrix4().makeOrthographic(-1,right,1,-1,.1,10));
    renderDriveFrame(gl,scene,cam);
    assert.equal(seen,expected);assert.equal(scene.children[0],rail);
  }
  draw(false);draw(true,2);draw(false);
  shadowMap.needsUpdate=true;draw(true);shadowMap.needsUpdate=false;
  shadowMap.autoUpdate=true;draw(true);
  rail.castShadow=false;rail.receiveShadow=true;draw(false);
  shadowMap.type=T.VSMShadowMap;draw(true);shadowMap.autoUpdate=false;
  rail.position.x=.99;draw(true);rail.position.x=2;draw(false);
  rail.material.displacementMap=new T.Texture();draw(true);rail.material.displacementMap=null;
  rail.material.onBeforeCompile=()=>{};draw(true);
  rail.material=new T.MeshStandardMaterial();draw(false);
  g.attributes.position.setUsage(T.DynamicDrawUsage);draw(true);
  g.attributes.position.setUsage(T.StaticDrawUsage);draw(false);
  g.attributes.position.needsUpdate=true;draw(true);
  rail.add(new T.Mesh());draw(true);
  restore();
});

test('shadow-only hardware returns with the latest pose after moving and hiding siblings',()=>{
  for(const casts of [true,false]){
    const scene=new T.Scene(),cam=new T.PerspectiveCamera(),lens=new T.Frustum(),mount=new T.Group();
    lens.setFromProjectionMatrix(new T.Matrix4().makeOrthographic(-1,1,1,-1,.1,10));
    scene.add(mount);
    const pieces=Array.from({length:4},()=>{
      const mesh=new T.Mesh(new T.BoxGeometry(.1,.1,.1),new T.MeshStandardMaterial({name:'TeamGlow'}));
      mesh.geometry.clearGroups();
      mesh.castShadow=casts;mount.add(mesh);return mesh;
    });
    const cleanup=batchMobileHardware(scene,lens,new Set(),true,1024),restore=bindDriveMatrices(scene,lens);
    const batch=scene.getObjectByName('MobileHardware');
    const gl={xr:{enabled:false},shadowMap:{enabled:true,needsUpdate:false},render(s,c){
      s.updateMatrixWorld();s.onBeforeRender(this,s,c,null);
      assert.equal(s.children.includes(batch),expected);
    }};
    let expected=false;
    mount.position.set(4,0,-2);renderDriveFrame(gl,scene,cam);
    gl.shadowMap.needsUpdate=true;expected=casts;renderDriveFrame(gl,scene,cam);
    mount.visible=false;expected=false;renderDriveFrame(gl,scene,cam);
    gl.shadowMap.needsUpdate=false;mount.visible=true;pieces[1].visible=false;
    mount.position.x=5;renderDriveFrame(gl,scene,cam);
    mount.position.x=.625;expected=true;renderDriveFrame(gl,scene,cam);
    assert.equal(batch.geometry.drawRange.count,108);
    assert.equal(batch.poses[12],.625);
    pieces[1].visible=true;renderDriveFrame(gl,scene,cam);assert.equal(batch.geometry.drawRange.count,144);
    restore();cleanup();
  }
});

test('a mount added during lighting uses the original graph until the next projection',()=>{
  const scene=new T.Scene(),cam=new T.PerspectiveCamera(),arm=new T.Group(),pin=new T.Mesh();
  scene.add(arm);
  const restore=bindDriveMatrices(scene),gl={xr:{enabled:false},render(s,c){
    s.updateMatrixWorld();s.onBeforeRender(this,s,c,null);
    assert.equal(s.children[0],expected);
  }};
  let expected=arm;
  scene.onBeforeRender=()=>{if(!pin.parent)arm.add(pin);};
  renderDriveFrame(gl,scene,cam);expected=pin;renderDriveFrame(gl,scene,cam);
  assert.equal(pin.parent,arm);restore();
});

function compare(node,parent=new T.Matrix4()){
  const local=node.matrixAutoUpdate?new T.Matrix4().compose(node.position,node.quaternion,node.scale):node.matrix;
  const world=node.matrixWorldAutoUpdate?parent.clone().multiply(local):node.matrixWorld;
  assert.ok(node.matrix.equals(local),node.name+' local');
  assert.ok(node.matrixWorld.equals(world),node.name+' world');
  for(const child of node.children)compare(child,world);
}

test('a moving chassis updates its descendants once, without recomposing unchanged mounts',()=>{
  const scene=new T.Scene(),chassis=new T.Group(),sensor=new T.Mesh(),mount=new T.Mesh();
  scene.add(chassis);chassis.add(sensor,mount);sensor.position.z=.7;
  const cleanup=batchMobileHardware(scene,new T.Frustum(),new Set());
  const original=scene.updateMatrixWorld,restore=bindDriveMatrices(scene);
  let composes=0,products=0;
  sensor.matrix.compose=function(...args){composes++;return T.Matrix4.prototype.compose.apply(this,args)};
  sensor.matrixWorld.multiplyMatrices=function(...args){products++;return T.Matrix4.prototype.multiplyMatrices.apply(this,args)};
  scene.updateMatrixWorld();
  composes=products=0;
  for(let i=0;i<10;i++)scene.updateMatrixWorld();
  assert.equal(composes,0);assert.equal(products,0);
  chassis.rotation.x=.15;
  scene.updateMatrixWorld();compare(scene);
  assert.equal(composes,0);assert.equal(products,1);
  chassis.position.y=.4;chassis.scale.x=-.7;
  mount.position.x=.0000000001;
  scene.updateMatrixWorld();compare(scene);
  assert.equal(composes,0);assert.equal(products,2);
  assert.equal(mount.updateMatrixWorld,T.Object3D.prototype.updateMatrixWorld);
  sensor.position.z=.701;
  scene.updateMatrixWorld();compare(scene);
  assert.equal(composes,1);assert.equal(products,3);
  restore();cleanup();
  assert.equal(scene.updateMatrixWorld,original);
});

test('explicit camera queries, hidden poses and a jump back to the previous pose all stay exact',()=>{
  const scene=new T.Scene(),turret=new T.Group(),barrel=new T.Group(),eye=new T.Group(),wheel=new T.Mesh();
  scene.add(turret,wheel);turret.add(barrel);barrel.add(eye);
  eye.position.x=.02;barrel.position.y=1;
  const cleanup=batchMobileHardware(scene,new T.Frustum(),new Set());
  const restore=bindDriveMatrices(scene);
  scene.updateMatrixWorld();
  const point=new T.Vector3();
  for(let i=0;i<60;i++){
    scene.position.y=i*.1;
    turret.visible=i%3===0;
    turret.rotation.y=Math.sin(i);
    barrel.position.y+=.004;
    eye.getWorldPosition(point);
    barrel.position.y-=.004;
    scene.updateMatrixWorld();compare(scene);
    if(i===30){
      turret.position.x=2;
      eye.getWorldPosition(point);
      turret.position.x=0;
      scene.updateMatrixWorld();compare(scene);
    }
  }
  scene.position.set(0,0,0);turret.rotation.set(0,0,0);
  scene.updateMatrixWorld(true);compare(scene);
  scene.updateMatrixWorld();compare(scene);
  restore();cleanup();
});

test('attachments, camera-mode remount and custom subtree callbacks preserve native order',()=>{
  const scene=new T.Scene(),base=new T.Group(),rack=new T.Group(),part=new T.Mesh(),alt=new T.Group();
  scene.add(base,rack,alt);base.add(part);
  base.position.y=1;alt.position.y=5;
  const seen=[];
  rack.updateMatrixWorld=function(force){
    seen.push(part.matrixWorld.elements[13]);
    T.Group.prototype.updateMatrixWorld.call(this,force);
  };
  const standard=scene.updateMatrixWorld;
  for(let round=0;round<3;round++){
    const restore=bindDriveMatrices(scene);
    seen.length=0;
    base.add(part);
    scene.updateMatrixWorld();scene.updateMatrixWorld();
    base.position.y+=.5;scene.updateMatrixWorld();
    assert.deepEqual(seen,[1,1,1.5]);
    base.position.y=1;
    alt.add(part);scene.updateMatrixWorld();compare(scene);
    // The rack is visited before alt, so through this callback the new
    // parent takes effect only after the first render of the new layout.
    scene.updateMatrixWorld();
    assert.deepEqual(seen,[1,1,1.5,1.5,5]);
    const added=new T.Group();added.position.x=4;alt.add(added);
    scene.updateMatrixWorld();compare(scene);
    added.removeFromParent();
    scene.updateMatrixWorld();compare(scene);
    restore();
    assert.equal(scene.updateMatrixWorld,standard);
  }
});

test('manual matrices and replacing an update method keep child transforms and callbacks live',()=>{
  const scene=new T.Scene(),hub=new T.Group(),lamp=new T.Mesh();
  hub.add(lamp);scene.add(hub);
  const restore=bindDriveMatrices(scene);
  scene.updateMatrixWorld();scene.updateMatrixWorld();
  hub.matrixAutoUpdate=false;
  hub.matrix.makeTranslation(1,2,3);
  scene.updateMatrixWorld();compare(scene);
  hub.matrix.makeRotationY(.2);scene.updateMatrixWorld();compare(scene);
  hub.matrixAutoUpdate=true;
  hub.position.x=12;
  scene.updateMatrixWorld();compare(scene);
  const second=new T.Group();scene.add(second);
  scene.updateMatrixWorld();
  let runs=0;
  second.add(lamp);scene.updateMatrixWorld();
  second.updateMatrixWorld=function(force){runs++;this.rotation.y+=.1;T.Object3D.prototype.updateMatrixWorld.call(this,force);};
  lamp.position.y=1;
  scene.updateMatrixWorld();compare(scene);
  scene.updateMatrixWorld();compare(scene);
  scene.updateMatrixWorld();compare(scene);
  assert.equal(runs,3);
  lamp.matrixWorldAutoUpdate=false;lamp.matrixWorld.makeTranslation(-1,-2,4);
  scene.updateMatrixWorld();compare(scene);
  restore();
});

test('joint and hardware masks still reflect visibility, restored mounts and light-only casters',()=>{
  const scene=new T.Scene(),frame=new T.Group(),lens=new T.Frustum();
  const body=new T.MeshStandardMaterial({name:'RobotMatteGraphite',vertexColors:true});
  body.customProgramCacheKey=()=>'rm27-cad-finish';
  const led=new T.MeshStandardMaterial({name:'TeamGlow'});
  scene.add(frame);
  for(let i=0;i<4;i++){
    const carrier=new T.Group();
    carrier.position.set(i,0,-3);
    frame.add(carrier);
    const metal=new T.PlaneGeometry(.1,.1);
    metal.deleteAttribute('uv');
    metal.setAttribute('color',new T.BufferAttribute(new Uint16Array(16),4,true));
    const joint=new T.Mesh(metal,body),lamp=new T.Mesh(new T.PlaneGeometry(.1,.1),led);
    joint.castShadow=lamp.castShadow=true;joint.receiveShadow=lamp.receiveShadow=true;
    carrier.add(joint,lamp);
  }
  const unjoint=batchMatchJoints(frame,false,lens);
  const unbatch=batchMobileHardware(scene,lens,new Set(),true);
  const restore=bindDriveMatrices(scene);
  const joints=scene.getObjectByName('JointBatch'),hardware=scene.getObjectByName('MobileHardware');
  for(let i=0;i<8;i++){
    const mount=frame.children[1];
    mount.visible=i%3!==1;
    mount.position.y=.02*i;
    frame.position.y=.01*i;
    const right=i%2===0?1.5:5;
    lens.setFromProjectionMatrix(new T.Matrix4().makeOrthographic(-1,right,1,-1,.1,10));
    scene.updateMatrixWorld();
    for(const mesh of [joints,hardware]){
      const shown=mount.visible?0:1;
      const count=(right===5?4:2)-shown;
      assert.equal(mesh.geometry.drawRange.count,count*6);
      mesh.onBeforeShadow();
      assert.equal(mesh.geometry.drawRange.count,(4-shown)*6);
      mesh.onAfterShadow();
      assert.equal(mesh.geometry.drawRange.count,count*6);
    }
  }
  restore();unbatch();unjoint();
});
