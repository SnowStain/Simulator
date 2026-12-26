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
const dartScene=loadModule('dartScene.ts',{'./teamMaterials':team});
const {updateDartFlights,isGuidedDart}=dartScene;
const utils='three/examples/jsm/utils/BufferGeometryUtils.js';
const guided=loadModule('guidedDart.ts',{[utils]:require(utils)});
const {BASE_STICKER,DETECTOR_STICKER,installBaseStickers}=loadModule('baseStickers.ts',{});
const {withSidePlates}=loadModule('sidePlate.ts',{'./sidePlate.json':{default:require('../frontend/src/sidePlate.json')}});
const {DartCamera}=loadModule('dartCamera.ts',{});
const {BASE_RECEIVER,restoreBaseCrown,bindDartDetector}=loadModule('baseCrown.ts',{'./teamMaterials':team});
const {DART_ASSET,STATION_ASSET,createDartStation,createDartFleet,removeStaticDartStations}=loadModule('dartStations.ts',{
  './teamMaterials':team,'./dartScene':dartScene,'./guidedDart':guided,
});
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

test('only friendly guided darts transmit, from the interpolated apex along the actual nose axis',()=>{
  for(const target of ['outpost','fixed','random_fixed'])assert.equal(isGuidedDart(target),false);
  for(const [team,other,target] of [['red','blue','random_moving'],['blue','red','terminal_moving']]){
    const feed=new DartCamera(team),fleet=new THREE.Group(),scene=new THREE.Scene();
    fleet.add(new THREE.Group(),new THREE.Group(),new THREE.Group());
    const views=[],copies=[],panels=[];
    const canvas=()=>({
      width:640,height:400,
      getContext(){
        return {canvas:this,filter:'none',drawImage(...args){
          assert.equal(this.filter,'url(#green)');
          copies.push(args);
        }};
      }
    });
    const first=canvas(),second=canvas();
    const panel=(pitch,heading,mark)=>panels.push({pitch,heading,mark});
    const disconnect=feed.connect(37,first,'url(#green)',panel);
    feed.connect(37.2,second,'url(#green)',panel);
    const original=new THREE.Vector4(2,4,960,540),viewport=original.clone(),scissor=original.clone();
    let test=false;
    const gl={
      domElement:{width:960,height:540},getPixelRatio:()=>.75,
      getViewport:v=>v.copy(viewport),getScissor:v=>v.copy(scissor),getScissorTest:()=>test,
      setViewport:(v,...rest)=>v.isVector4?viewport.copy(v):viewport.set(v,...rest),
      setScissor:(v,...rest)=>v.isVector4?scissor.copy(v):scissor.set(v,...rest),
      setScissorTest:v=>{test=v;},
      render:(s,eye)=>{assert.equal(s,scene);assert.ok(test);views.push(eye.clone());}
    };
    const sign=team==='red'?1:-1;
    const dart=(fired,z)=>({fired,target,position:[14-sign*z,7,6],direction:[sign,.2,z]});
    // Both sides fired at the same time. The other dart is already descending.
    const snapshot=(...flights)=>({arena,time:38.25,events:[],darts:{
      [team]:{flights,blind_until:0,phase:'open'},[other]:{flights:[dart(37,-1)]}}});
    const up=snapshot(dart(37,1)),down=snapshot(dart(37,-1));
    const draw=(frame,t,hangar={team})=>{
      updateDartFlights(fleet,frame,up,t,feed);
      feed.draw(gl,scene,frame,hangar);
      assert.ok(viewport.equals(original)&&scissor.equals(original)&&!test);
    };
    draw(snapshot({...dart(37,0),direction:[0,0,0]}),1);
    draw(down,.49);
    assert.equal(views.length,0);
    assert.ok(first.hidden&&second.hidden);
    draw(down,.5);
    assert.equal(views.length,1);
    assert.equal(panels[0].pitch,0);
    assert.equal(panels[0].mark,null);
    assert.ok(Math.abs(panels[0].heading-Math.atan2(.2,sign)*180/Math.PI)<1e-6);
    assert.equal(first.hidden,false);
    assert.deepEqual(copies[0].slice(1),[0,140,640,400,0,0,640,400]);
    assert.ok(views[0].position.distanceTo(new THREE.Vector3(0,6,-.5))<1e-6);
    const ray=eye=>eye.getWorldDirection(new THREE.Vector3());
    assert.ok(ray(views[0]).distanceTo(new THREE.Vector3(sign,0,.2).normalize())<1e-6);
    draw(snapshot(dart(37,-1),dart(37.2,-.4)),1);
    assert.equal(views.length,3);
    assert.equal(second.hidden,false);
    assert.ok(ray(views[1]).distanceTo(new THREE.Vector3(sign,-1,.2).normalize())<1e-6);
    assert.ok(panels[1].pitch<panels[2].pitch&&panels[2].pitch<0);
    assert.ok(Math.abs(panels[1].pitch-Math.atan2(-1,Math.hypot(sign,.2))*180/Math.PI)<1e-6);
    for(const status of [{team:other},{team,red_card:true},{team,fpv_blocked_until:39}])draw(down,1,status);
    down.darts[team].blind_until=39;
    draw(down,1);
    assert.ok(first.hidden&&second.hidden);
    assert.equal(views.length,3);
    assert.equal(panels.length,3);
    for(const type of ['dart_hit','dart_miss']){
      const end=snapshot();
      end.events.push({type,team,fired:37,x:24,y:7,z:1});
      draw(end,1);
      assert.ok(first.hidden);
    }
    disconnect();
    draw(snapshot(dart(37,-1)),1);
    assert.equal(views.length,3);
    gl.render=()=>{throw Error('interrupted exposure');};
    assert.throws(()=>draw(snapshot(dart(37.2,-.5)),1),/interrupted exposure/);
    assert.ok(viewport.equals(original)&&scissor.equals(original)&&!test);
  }
});

test('the box tracks the opposing armour and sensor pair independently of the green lamp',async()=>{
  const scene=new THREE.Scene(),feed=new DartCamera('red');
  const base=await load(BASE_RECEIVER),own=base.clone();
  own.name='StepBase_red';base.name='StepBase_blue';
  scene.add(own,base);
  const light=base.getObjectByName('DartGuideLight'),carriage=base.getObjectByName('DartDetector');
  const sensors=base.getObjectByName('ReceiverSensorLights');
  own.position.z=3;
  const centre=new THREE.Box3().setFromObject(sensors,true).getCenter(new THREE.Vector3());
  const origin=new THREE.Vector3(2,2,0).add(centre),ray=centre.clone().sub(origin).normalize();
  let reading,camera;
  const canvas={width:640,height:400,getContext(){return {canvas:this,filter:'none',drawImage(){}};}};
  feed.connect(37,canvas,'url(#green)',(pitch,heading,mark)=>{reading={pitch,heading,mark};});
  feed.track(37,origin,ray);
  const gl={
    domElement:canvas,getPixelRatio:()=>1,getViewport(){},getScissor(){},getScissorTest:()=>false,
    setScissorTest(){},setViewport(){},setScissor(){},render(s,eye){s.updateMatrixWorld();eye.updateMatrixWorld();camera=eye;},
  };
  const frame={time:38.5,darts:{red:{phase:'open',blind_until:0,flights:[{fired:37}]}}};
  const draw=()=>{feed.draw(gl,scene,frame,{team:'red'});return reading.mark;};
  const start=draw();
  assert.equal(reading.heading,180);
  assert.ok(Math.abs(start.x-.5)<.001&&Math.abs(start.y-.5)<.005);
  const lamp=new THREE.Box3().setFromObject(light,true).getCenter(new THREE.Vector3()).project(camera);
  assert.ok(start.y+start.height/2<(1-lamp.y)/2);
  light.position.z+=.2;
  assert.deepEqual(draw(),start);
  sensors.visible=false;assert.equal(draw(),null);sensors.visible=true;
  const cover=new THREE.Mesh(new THREE.BoxGeometry(.3,.3,.3),new THREE.MeshBasicMaterial());
  cover.position.copy(centre).lerp(origin,.5);
  scene.add(cover);assert.equal(draw(),null);cover.visible=false;
  assert.equal(canvas.hidden,false);
  carriage.position.z+=.24;
  const moved=draw();
  assert.ok(moved.x<start.x&&moved.y===start.y);
  feed.track(37,origin.clone().lerp(centre,.5),ray);
  assert.ok(draw().width>moved.width&&draw().height>moved.height);
  carriage.position.z+=20;assert.equal(draw(),null);
  carriage.position.z=0;base.position.set(5,5,0);assert.equal(draw(),null);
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

test('each base has six fixed small stickers, plus the moving four-hole detector sticker',async()=>{
  for(const [url,w,h] of [[BASE_STICKER,767,667],[DETECTOR_STICKER,570,529]]){
    const png=fs.readFileSync(path.join(__dirname,'../frontend/public',url));
    assert.deepEqual([png.readUInt32BE(16),png.readUInt32BE(20)],[w,h]);
  }
  const [model,crown]=await Promise.all([load('/assets/base-ch4.glb'),load(BASE_RECEIVER)]);
  for(const side of ['red','blue']){
    const asset=team.cloneForTeam(withSidePlates(model),side),lower=new THREE.Group();
    for(let i=0;i<3;i++)lower.add(asset.getObjectByName('LowerArmor_'+i));
    asset.add(lower,crown.clone());
    const map=new THREE.Texture(),special=new THREE.Texture();
    const dispose=installBaseStickers(asset,map,special);
    const top=asset.getObjectByName('BaseUpperPlates').getObjectByName('BaseSmallArmorStickers');
    const bottom=lower.getObjectByName('BaseSmallArmorStickers');
    const detector=asset.getObjectByName('DartArmorSticker');
    assert.equal(top.count,3);assert.equal(bottom.count,3);
    assert.equal(top.material.map,map);assert.equal(bottom.material.map,map);
    assert.equal(detector.material.map,special);
    assert.equal(detector.parent.name,'DartReceiver');
    const centre=new THREE.Vector3(),normal=new THREE.Vector3(),m=new THREE.Matrix4();
    for(const batch of [top,bottom])for(let i=0;i<3;i++){
      batch.getMatrixAt(i,m);centre.setFromMatrixPosition(m);
      normal.set(0,0,1).transformDirection(m);
      assert.ok(normal.x*centre.x+normal.z*centre.z>0);
      assert.ok(new THREE.Vector3(0,1,0).transformDirection(m).y>0);
      if(batch===bottom)assert.ok(centre.distanceTo(lower.children[i].position)<1e-6);
      else assert.ok(Math.abs(centre.y-.8793045332)<1e-6);
    }
    lower.visible=false;
    const visible=[];asset.traverseVisible(n=>{if(n.isInstancedMesh)visible.push(n);});
    assert.deepEqual(visible,[top]);
    dispose();
    assert.ok(!top.parent&&!bottom.parent&&!detector.parent);
  }
});

test('flights keep their launch colours, carbon fins and CAD nose axis through slot reuse',async()=>{
  const source=await load(DART_ASSET),fleet=createDartFleet(source);
  const shot={fired:30,position:[12,6,4],direction:[1,0,-1]};
  const frame=(red,blue)=>({arena,darts:{red:{flights:red},blue:{flights:blue}},events:[]});
  const both=frame([shot],[shot]);
  updateDartFlights(fleet,both,null,1);
  const first=fleet.children[0],other=fleet.children[1];
  const head=slot=>slot.getObjectByName('DartTrigger').material;
  assert.equal(head(first).emissive.getHexString(),'ff3b30');
  assert.equal(head(other).emissive.getHexString(),'2f8cff');
  const body=first.children[0],tail=first.getObjectByName('DartTailFins');
  assert.equal(tail.material.name,'DartCarbonFibre');
  assert.ok(tail.material.map&&tail.material.normalMap&&tail.geometry.getAttribute('uv'));
  assert.equal(tail.geometry,other.getObjectByName('DartTailFins').geometry);
  assert.equal(body.geometry.index.count+tail.geometry.index.count+first.getObjectByName('DartTrigger').geometry.index.count,
    source.getObjectByName('DartRound1').geometry.index.count);
  const fins=new THREE.Box3(),pos=tail.geometry.attributes.position;
  for(const i of tail.geometry.index.array)fins.expandByPoint(new THREE.Vector3().fromBufferAttribute(pos,i));
  const centre=fins.getCenter(new THREE.Vector3()).applyQuaternion(body.quaternion).add(body.position);
  assert.ok(centre.normalize().distanceTo(new THREE.Vector3(0,-1,0))<1e-6);
  updateDartFlights(fleet,frame([],[shot]),both,1);
  assert.equal(head(first).emissive.getHexString(),'2f8cff');
  assert.equal(other.visible,false);
  assert.equal(source.getObjectByName('DartTrigger'),undefined);
});

test('the X-wing model stays with its shot through retargeting, impact and team slot reuse',async()=>{
  const fleet=createDartFleet(await load(DART_ASSET));
  const shot=(target,fired)=>({fired,target,position:[14,7,4],direction:[1,0,-1]});
  const frame=(red,blue=[],events=[])=>({arena,events,darts:{
    red:{target:'fixed',flights:red},blue:{target:'terminal_moving',flights:blue},
  }});
  const first=frame([shot('random_moving',30),shot('outpost',31)],[shot('fixed',31),shot('terminal_moving',32)]);
  const check=(i,guided,colour)=>{
    const slot=fleet.children[i],x=slot.getObjectByName('GuidedDart'),fixed=slot.getObjectByName('FixedDart');
    assert.equal(slot.visible,true);
    assert.equal(x.visible,guided);
    assert.equal(fixed.visible,!guided);
    assert.equal((guided?x:fixed).getObjectByName('DartTrigger').material.emissive.getHexString(),colour);
    return x;
  };
  updateDartFlights(fleet,first,null,1);
  const red=check(0,true,'ff3b30');
  check(1,false,'ff3b30');check(2,false,'2f8cff');
  const blue=check(3,true,'2f8cff');
  for(const x of [red,blue]){
    const wings=x.children.filter(node=>node.name==='GuidedWing');
    assert.equal(wings.length,4);
    const hinges=new Set();
    wings.forEach((wing,i)=>{
      const angle=(2*i+1)*Math.PI/4;
      const direction=new THREE.Vector3(1,0,0).applyQuaternion(wing.quaternion);
      assert.ok(direction.distanceTo(new THREE.Vector3(Math.cos(angle),0,-Math.sin(angle)))<1e-6);
      const rudder=wing.getObjectByName('TailRudder');
      assert.equal(rudder.parent,wing);
      assert.ok(rudder.getObjectByName('RudderSkin'));
      hinges.add(rudder);
      for(const name of ['GuidedCarbonWing','RudderCarbon']){
        const mesh=wing.getObjectByName(name);
        assert.equal(mesh.material.name,'DartCarbonFibre');
        assert.ok(mesh.material.map&&mesh.material.normalMap&&mesh.geometry.getAttribute('uv'));
      }
    });
    assert.equal(hinges.size,4);
  }
  const impact=frame([shot('random_fixed',33)],[],[{type:'dart_hit',team:'red',fired:30,x:25,y:7,z:1}]);
  updateDartFlights(fleet,impact,first,.5);
  check(0,false,'ff3b30');check(1,true,'ff3b30');
  updateDartFlights(fleet,frame([],[shot('terminal_moving',35)]),impact,1);
  check(0,true,'2f8cff');
  assert.equal(fleet.children[1].visible,false);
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
    for(let i=1;i<=4;i++){
      const round=rack.getObjectByName('DartRound'+i);
      assert.ok(round.getObjectByName('DartTrigger').material.emissive.equals(new THREE.Color(team.LED_COLORS[side])));
      assert.equal(round.getObjectByName('DartTailFins').material.name,'DartCarbonFibre');
    }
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
    for(const target of ['random_moving','terminal_moving','outpost','fixed','random_fixed']){
      open.darts[side].target=target;
      bay.update(open,closed,1);
      for(let i=1;i<=4;i++){
        const round=rack.getObjectByName('DartRound'+i);
        const x=round.getObjectByName('GuidedDart'),fixed=round.getObjectByName('FixedDart');
        assert.equal(x.visible,isGuidedDart(target));
        assert.equal(fixed.visible,!x.visible);
        assert.ok(x.getObjectByName('DartTrigger').material.emissive.equals(new THREE.Color(team.LED_COLORS[side])));
        const original=model.getObjectByName('DartRound'+i);
        fixed.updateWorldMatrix(true,false);
        original.updateWorldMatrix(true,false);
        const mounted=rack.matrixWorld.clone().invert().multiply(fixed.matrixWorld);
        assert.ok(mounted.elements.every((v,k)=>Math.abs(v-original.matrixWorld.elements[k])<1e-6));
      }
    }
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
