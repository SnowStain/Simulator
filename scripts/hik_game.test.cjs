const {test}=require('node:test'),assert=require('node:assert/strict');
const {readFileSync}=require('node:fs'),path=require('node:path');
const T=require(path.join(path.dirname(require.resolve('three')),'three.module.js'));
const {GLTFLoader}=require('three/examples/jsm/loaders/GLTFLoader.js');
const {models,builtin_skins}=require('../player/catalog.json')['drive/models'];
const {prepareRobotScene}=require('../frontend/src/customModels.ts');
const {cloneForTeam}=require('../frontend/src/teamMaterials.ts');
const {bindGroundOptics,visionObstacles}=require('../frontend/src/groundOptics.ts');
const {plateSight,measuredPoint}=require('../frontend/src/aiming.ts');
const {detectorFov}=require('../frontend/src/hikOptics.ts');
const {bindFoldingOmni}=require('../frontend/src/foldingOmni.ts');
const urls=new Map(Object.values(models).filter(m=>m.role!=='aerial').map(m=>[m.asset,m]));
for(const skin of builtin_skins)urls.set(skin.asset,models[skin.base_model]);
test('19 ground templates carry one physical detector, clear PMMA and a separate VT03',async()=>{
  assert.equal(urls.size,19);
  for(const [url,m] of urls){
    const {scene,animations}=await new GLTFLoader().parseAsync(Uint8Array.from(readFileSync('frontend/public'+url)).buffer,'');
    const ready=prepareRobotScene(scene,url,!!animations.length);
    const a=cloneForTeam(ready,'red'),get=name=>a.getObjectByName(name);
    const rig=get('HikCamera'),guard=get('HikAcrylic5mm'),optics=bindGroundOptics(a);
    for(const name of ['HikCamera','HikAcrylic5mm','HikCoating'])assert.equal(a.getObjectsByProperty('name',name).length,1,url);
    const axis=get('GunPitch')??get('HCLauncher');
    for(const angle of [0,.3,-.2]){
      axis.rotation.z=angle;
      a.updateMatrixWorld(true);
      const pose=optics.sample({...m,launcher:'fitted'},0,angle);
      assert.equal(pose.focalMm,m.role==='infantry'?6:8,url);
      assert.ok(pose.vision.distanceTo(rig.getWorldPosition(new T.Vector3()))<1e-8,url);
      assert.ok(pose.vision.distanceTo(pose.position)>.01,url);
      const forward=new T.Vector3(1,0,0).transformDirection(rig.matrixWorld);
      assert.ok(pose.visionForward.distanceTo(forward)<1e-8,url);
      for(const [y,z] of [[0,0],[8,0],[-8,0],[0,8],[0,-8]]){
        const p=rig.localToWorld(new T.Vector3(.001,y*.001,z*.001));
        const ray=new T.Raycaster(p,forward,0,.012),hits=ray.intersectObject(guard);
        assert.ok(hits.length>=2&&Math.abs(hits.at(-1).distance-hits[0].distance-.005)<1e-7,url);
        assert.ok(hits.every(h=>h.object.material.transparent&&!h.object.material.depthWrite));
        assert.ok(ray.intersectObject(a).every(h=>guard.getObjectById(h.object.id)),url);
      }
      const end=pose.vision.clone().addScaledVector(forward,.013);
      const center=[end.x,end.z,end.y];
      assert.equal(visionObstacles(new Map([['self',a]]),'self')(pose,0,0)(center,'other',undefined,center),false,url);
    }
    if(m.slot===2735){
      axis.rotation.z=0;
      bindFoldingOmni(a)(1);
      a.updateMatrixWorld(true);
      assert.ok(new T.Box3().setFromObject(a,true).max.y<.25);
      const gap=new T.Box3().setFromObject(get('VT03'),true).min.z-new T.Box3().setFromObject(rig,true).max.z;
      assert.ok(gap>0&&gap<.001);
    }
  }
},{timeout:60000});

test('IMX273 framing and observed bearing scale with focal length and depth',()=>{
  const court={width:28,height:15,terrain:[],obstacles:[]};
  for(const [focalMm,h,v] of [[6,44.979109884,34.49913739],[8,34.49913739,26.21823027]]){
    const pose={eye:[0,0,1],muzzle:[0,0,1],forward:[1,0,0],up:[0,0,1],focalMm};
    assert.ok(Math.abs(detectorFov(focalMm)-v)<1e-6);
    assert.ok(Math.abs(detectorFov(focalMm,1)-h)<1e-6);
    const sees=(y,z)=>plateSight(court,pose).consider('target',[10,y,1+z],[-1,0,0],0,0,.135,.125);
    for(const dir of [-1,1]){
      const x=dir*10*Math.tan(h*Math.PI/360),y=dir*10*Math.tan(v*Math.PI/360);
      assert.ok(sees(x*.999,y*.999));
      assert.ok(!sees(x*1.001,0)&&!sees(0,y*1.001));
    }
    for(const d of [2,5,10,12]){
      const pixel=d*.00345/focalMm;
      const p=measuredPoint(pose,[d,.51*pixel,1-.49*pixel]);
      assert.ok(Math.abs(p[1]-pixel)<1e-9&&Math.abs(p[2]-1)<1e-9);
    }
  }
});
