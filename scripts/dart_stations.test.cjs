const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),ts=require('typescript');
const THREE=require(path.join(path.dirname(require.resolve('three')),'three.module.js'));
const {GLTFLoader}=require('three/examples/jsm/loaders/GLTFLoader.js');
function loadModule(file,imports){
  const source=fs.readFileSync(path.join(__dirname,'../frontend/src',file),'utf8');
  const context={exports:{},require:name=>name==='three'?THREE:imports[name]};
  vm.runInNewContext(ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,context);
  return context.exports;
}
const team=loadModule('teamMaterials.ts',{});
const {updateDartFlights}=loadModule('dartScene.ts',{});
const {BASE_RECEIVER,restoreBaseCrown,bindDartDetector}=loadModule('baseCrown.ts',{'./teamMaterials':team});
const {DART_ASSET,STATION_ASSET,createDartStation,removeStaticDartStations}=loadModule('dartStations.ts',{'./teamMaterials':team});
const arena=require('../config/rules.json').maps.rmuc2027;
async function load(url){
  const b=fs.readFileSync(path.join(__dirname,'../frontend/public',url));
  // Geometry-only loader for Node. Keep the shipped index buffers and transforms.
  const loader=new GLTFLoader();
  loader.register(parser=>({name:'skipTextures',beforeRoot(){
    for(const mat of parser.json.materials){delete mat.occlusionTexture;delete mat.pbrMetallicRoughness.baseColorTexture;}
  }}));
  return (await loader.parseAsync(b.buffer.slice(b.byteOffset,b.byteOffset+b.byteLength),'')).scene;
}


test('the dart tip follows the flight, turns in the air and reaches the recorded impact',()=>{
  const fleet=new THREE.Group(),body=new THREE.Group();
  fleet.add(body);
  const frame=(flights,events=[])=>({arena,darts:{red:{flights},blue:{flights:[]}},events});
  const rising=frame([{fired:37,position:[2,1,2],direction:[1,0,1]}]);
  const falling=frame([{fired:37,position:[24,7,2],direction:[1,1,-1]}]);
  const heading=()=>new THREE.Vector3(0,1,0).applyQuaternion(body.quaternion);
  updateDartFlights(fleet,rising,null,1);
  assert.ok(body.visible&&heading().y>0);
  updateDartFlights(fleet,falling,rising,.5);
  assert.ok(Math.abs(heading().y)<1e-6&&heading().z>0);
  updateDartFlights(fleet,falling,rising,1);
  assert.ok(heading().y<0&&heading().z>0);
  for(const type of ['dart_hit','dart_miss']){
    const end=frame([],[{type,team:'red',fired:37,x:25,y:7.6,z:1.1}]);
    updateDartFlights(fleet,end,falling,1);
    assert.ok(body.visible&&heading().y<0);
    assert.ok(body.position.distanceTo(new THREE.Vector3(25-arena.width/2,1.1,7.6-arena.height/2))<1e-6);
    updateDartFlights(fleet,frame([]),end,1);
    assert.equal(body.visible,false);
  }
});

test('only the detector carriage follows the incoming dart offset in field coordinates',async()=>{
  const [source,field]=await Promise.all([load(BASE_RECEIVER),load('/assets/map-rmuc2027-terrain.glb')]);
  const frame=(red,blue)=>({darts:{red:{offset:red},blue:{offset:blue}}});
  const start=frame(-.28,.12),end=frame(.28,-.24);
  for(const side of ['red','blue']){
    const skin=team.cloneForTeam(field.getObjectByName('StepBase_'+side),side);
    skin.position.set(0,0,0);
    skin.rotation.set(0,side==='blue'?-Math.PI:0,0);
    restoreBaseCrown(new THREE.Group(),skin,source,side);
    const pose=bindDartDetector(skin,side);
    const position=name=>skin.getObjectByName(name).getWorldPosition(new THREE.Vector3());
    const moving=['DartReceiver','DartGuideLight','ReceiverSensorLights'];
    const fixed=['ReceiverRail','BaseUpperPlates','UpperPlateLights'];
    const rest=new Map([...moving,...fixed].map(name=>[name,position(name)]));
    function check(offset){
      for(const name of moving.concat(fixed)){
        const delta=position(name).sub(rest.get(name));
        const expected=new THREE.Vector3(0,0,moving.includes(name)?offset:0);
        assert.ok(delta.distanceTo(expected)<1e-6,side+' '+name+' '+delta.toArray());
      }
    }
    pose(start,null,0);check(side==='red'?.12:-.28);
    pose(end,start,.25);check(side==='red'?.03:-.14);
    pose(end,start,1.25);check(side==='red'?-.24:.28);
    pose(end,end,.5);check(side==='red'?-.24:.28);
    pose(frame(0,0),end,1);check(0);
    pose(start,null,1);pose({},start,0);check(0);
    assert.equal(source.getObjectByName('DartDetector').position.z,0);
  }
  assert.equal(bindDartDetector(new THREE.Group(),'red'),undefined);
});

test('both player maps lose only the baked wells and drives on the instance',async()=>{
  for(const url of ['/assets/map-rmuc2027-terrain.glb','/assets/map-rmuc2027-play.glb']){
    const source=await load(url),map=source.clone(true);
    const meshes=root=>{
      const names=[];
      root.traverse(node=>{if(node.isMesh)names.push(node.name);});
      return names;
    };
    const before=meshes(source);
    removeStaticDartStations(map);
    const after=meshes(map);
    assert.deepEqual(meshes(source),before);
    assert.deepEqual(before.filter(name=>!after.includes(name)).sort(),[
      'CADDartDrive19A','CADDartDrive19B','CADDartGuide19A','CADDartGuide19B',
      'CADDartMechanism19A','CADDartMechanism19B','CADDartWell18A','CADDartWell18B',
    ]);
  }
});

test('STEP rails, painted launchers and ammunition follow independent team snapshots',async()=>{
  const [station,model]=await Promise.all([load(STATION_ASSET),load(DART_ASSET)]);
  const red=createDartStation('red',station,model,arena),blue=createDartStation('blue',station,model,arena);
  const light=bay=>bay.root.getObjectByName('StationIndicators').material.emissive;
  assert.ok(!light(red).equals(light(blue)));
  for(const [side,bay,other] of [['red',red,blue],['blue',blue,red]]){
    const sign=side==='red'?1:-1;
    assert.ok(bay.root.position.distanceTo(new THREE.Vector3(-sign*13.293496,.22678,-sign*6.670947))<.0001);
    assert.ok(new THREE.Vector3(1,0,0).applyQuaternion(bay.root.quaternion).x*sign>.999);
    const rack=bay.root.getObjectByName('DartLauncher_'+side);
    const body=rack.getObjectByName('DartAssembly');
    assert.equal(body.geometry,model.getObjectByName('DartAssembly').geometry);
    assert.ok(body.material.vertexColors&&body.geometry.attributes.color);
    const gate=bay.root.getObjectByName('StationGate'),rest=gate.position.clone();
    assert.ok(Math.abs(rest.length()-1.2)<1e-6);
    assert.ok(Math.abs(Math.atan2(rest.x,-rest.y)-Math.PI/12)<1e-6);
    assert.equal(rack.visible,false);
    const closed={darts:{red:{gate:0,remaining:4},blue:{gate:0,remaining:4}}};
    const open={darts:{...closed.darts,[side]:{gate:1,remaining:4}}};
    bay.update(open,closed,.5);
    assert.ok(gate.position.distanceTo(rest.clone().multiplyScalar(.5))<1e-6);
    other.update(open,closed,1);
    assert.ok(other.root.getObjectByName('StationGate').position.equals(rest));
    for(let remaining=4;remaining>=0;remaining--){
      open.darts[side].remaining=remaining;
      bay.update(open,closed,1.25);
      assert.equal(gate.position.length(),0);
      assert.ok(rack.visible);
      for(let i=1;i<=4;i++)assert.equal(rack.getObjectByName('DartRound'+i).visible,i>4-remaining);
    }
    bay.update(closed,open,.75);
    assert.ok(gate.position.distanceTo(rest.clone().multiplyScalar(.75))<1e-6);
    bay.update(closed,null,1);
    assert.ok(!rack.visible&&gate.position.equals(rest));
    assert.equal(rack.getObjectByName('DartRound1').visible,true);
    for(const [lineup,remaining,lift] of [[true,3,0],[false,6,0],[false,5.5,.5],[false,4,1],[false,.25,.25],[false,0,0]]){
      bay.update(closed,null,1,{stage:'self_check',lineup,remaining});
      assert.ok(gate.position.distanceTo(rest.clone().multiplyScalar(1-lift))<1e-6);
    }
    bay.update({},null,1);
    assert.equal(rack.visible,false);
  }
  assert.equal(station.getObjectByName('StationGate').position.length(),0);
  assert.equal(model.getObjectByName('DartRound1').visible,true);
});
