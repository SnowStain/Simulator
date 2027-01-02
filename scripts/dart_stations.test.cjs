const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),ts=require('typescript');
const THREE=require(path.join(path.dirname(require.resolve('three')),'three.module.js'));
const {GLTFLoader}=require('three/examples/jsm/loaders/GLTFLoader.js');
function loadModule(file,imports){
  const source=fs.readFileSync(path.join(__dirname,'../frontend/src',file),'utf8');
  const context={exports:{},performance,require:name=>name==='three'?THREE:imports[name]};
  vm.runInNewContext(ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,context);
  return context.exports;
}
const team=loadModule('teamMaterials.ts',{});
const dartScene=loadModule('dartScene.ts',{'./teamMaterials':team,'./matchNotices':loadModule('matchNotices.ts',{})});
const {updateDartFlights,isGuidedDart,dartFeeds}=dartScene;
const utils='three/examples/jsm/utils/BufferGeometryUtils.js';
const guided=loadModule('guidedDart.ts',{[utils]:require(utils)});
const {BASE_STICKER,DETECTOR_STICKER,installBaseStickers,installBaseFinish}=loadModule('baseStickers.ts',{});
const {withSidePlates}=loadModule('sidePlate.ts',{'./sidePlate.json':{default:require('../frontend/src/sidePlate.json')}});
const {DartCamera}=loadModule('dartCamera.ts',{});
const {BASE_RECEIVER,restoreBaseCrown,bindDartDetector}=loadModule('baseCrown.ts',{'./teamMaterials':team});
const {DART_ASSET,STATION_ASSET,createDartStation,createDartFleet,removeStaticDartStations}=loadModule('dartStations.ts',{
  './teamMaterials':team,'./dartScene':dartScene,'./guidedDart':guided,'./dartLoader':loadModule('dartLoader.ts',{}),
});
const court=require('../config/rules.json').maps.rmuc2027;
async function load(url){
  const b=fs.readFileSync(path.join(__dirname,'../frontend/public',url));
  // Geometry-only loader for Node. Keep the shipped index buffers and transforms.
  const loader=new GLTFLoader();
  loader.register(parser=>({name:'skipTextures',beforeRoot(){
    for(const mat of parser.json.materials){delete mat.occlusionTexture;delete mat.pbrMetallicRoughness.baseColorTexture;}
  }}));
  return (await loader.parseAsync(b.buffer.slice(b.byteOffset,b.byteOffset+b.byteLength),'')).scene;
}


test('the lighter launcher keeps its mounting envelope and violet hardware separate from dart paint',async()=>{
  const model=await load(DART_ASSET);
  const violet=new THREE.Color('#784cf6').toArray().map(v=>Math.round(v*255)).join();
  for(const name of ['DartAssembly','DartCarriage']){
    const g=model.getObjectByName(name).geometry;
    assert.ok(g.index.array instanceof Uint16Array);
    const paint=new Set();
    const c=g.attributes.color;
    assert.equal(c.itemSize,4);
    for(const i of g.index.array){
      assert.ok(i<c.count);
      paint.add(c.array.subarray(i*4,i*4+3).join());
    }
    assert.ok(paint.has(violet)&&paint.has('12,16,19'));
    assert.ok(!paint.has('149,23,1')&&!paint.has('93,36,7'));
  }
  const body=model.getObjectByName('DartAssembly').geometry;
  // The loader updates XYZ triples directly, with no stride or normalization.
  for(const attr of [body.attributes.position,body.attributes.normal]){
    assert.ok(attr.isBufferAttribute&&attr.array instanceof Float32Array);
    assert.equal(attr.itemSize,3);
    assert.equal(attr.normalized,false);
    assert.equal(attr.count,43105);
  }
  // The original rack alone drew 40,734 triangles. Keep the extremities
  // and platform datum of that export even when re-baking its profiles.
  assert.ok(body.index.count/3<=24032);
  body.computeBoundingBox();
  assert.deepEqual([...body.boundingBox.min.toArray(),...body.boundingBox.max.toArray()].map(x=>Math.round(x*1e5)),
    [-57779,0,-27000,45000,82831,27150]);
});

test('the dart tip follows the flight, turns in the air and reaches the recorded impact',()=>{
  const fleet=new THREE.Group(),body=new THREE.Group();
  fleet.add(body);
  const frame=(flights,events=[])=>({court,darts:{red:{flights},blue:{flights:[]}},events});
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
    assert.ok(body.position.distanceTo(new THREE.Vector3(25-court.width/2,1.1,7.6-court.height/2))<1e-6);
    updateDartFlights(fleet,frame([]),end,1);
    assert.equal(body.visible,false);
  }
});

test('both guided targets stay filtered from launch to contact, all fixed targets stay in colour',async()=>{
  const [station,model]=await Promise.all([load(STATION_ASSET),load(DART_ASSET)]);
  for(const target of ['outpost','fixed','random_fixed'])assert.equal(isGuidedDart(target),false);
  for(const team of ['red','blue'])for(const target of Object.keys(dartScene.dartTargets)){
    const other=team==='red'?'blue':'red',filter=isGuidedDart(target)?'url(#green)':'';
    const feed=new DartCamera(team),fleet=new THREE.Group(),scene=new THREE.Scene();
    fleet.add(new THREE.Group(),new THREE.Group(),new THREE.Group());
    const views=[],copies=[],panels=[],filters=[];
    const canvas=()=>({
      width:640,height:400,
      getContext(){
        return {canvas:this,filter:'none',drawImage(...args){
          filters.push(this.filter);
          copies.push(args);
        }};
      }
    });
    const first=canvas(),second=canvas();
    const panel=(pitch,heading,mark)=>panels.push({pitch,heading,mark});
    const disconnect=feed.connect(37,first,filter,panel);
    feed.connect(37.2,second,filter,panel);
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
    const snapshot=(...flights)=>({court,time:38.25,events:[],darts:{
      [team]:{flights,blind_until:0,phase:'open'},[other]:{flights:[dart(37,-1)]}}});
    const up=snapshot(dart(37,1)),down=snapshot(dart(37,-1));
    let now=0;
    const draw=(frame,t,hangar={team})=>{
      updateDartFlights(fleet,frame,up,t,feed);
      feed.draw(gl,scene,frame,hangar,now+=1000/30);
      assert.ok(viewport.equals(original)&&scissor.equals(original)&&!test);
    };
    draw(snapshot({...dart(37,0),direction:[0,0,0]}),1);
    assert.equal(views.length,0);
    assert.ok(first.hidden&&second.hidden);
    const launch=snapshot(dart(37,1));
    launch.events.push({type:'dart_launch',time:37,team,target});
    launch.court={...court,...require('../config/player_terrain_2027.json')};
    const bay=createDartStation(team,station,model,court);
    const muzzle=bay.root.getObjectByName('DartRound1').getWorldPosition(new THREE.Vector3());
    launch.darts[team].flights[0].origin=[muzzle.x+court.width/2,muzzle.z+court.height/2,muzzle.y];
    updateDartFlights(fleet,launch,snapshot(),0,feed);
    feed.draw(gl,scene,launch,{team},now);
    assert.ok(views[0].position.distanceTo(muzzle)<1e-6);
    draw(down,.49);
    assert.equal(views.length,2);
    assert.ok(!first.hidden&&second.hidden);
    assert.ok(panels[0].pitch>panels[1].pitch&&panels[1].pitch>0);
    assert.deepEqual(filters,Array(2).fill(filter||'none'));
    views.length=copies.length=panels.length=filters.length=0;
    draw(down,.5);
    assert.equal(views.length,1);
    assert.equal(filters[0],filter||'none');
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
    assert.deepEqual(filters,Array(3).fill(filter||'none'));
    assert.equal(second.hidden,false);
    assert.ok(ray(views[1]).distanceTo(new THREE.Vector3(sign,-1,.2).normalize())<1e-6);
    assert.ok(panels[1].pitch<panels[2].pitch&&panels[2].pitch<0);
    assert.ok(Math.abs(panels[1].pitch-Math.atan2(-1,Math.hypot(sign,.2))*180/Math.PI)<1e-6);
    const decision={type:team==='red'?'dart_hit':'dart_miss',team,fired:37,x:14+sign*10,y:7,z:1};
    const impact=new THREE.Vector3(sign*10,1,-.5);
    feed.draw(gl,scene,snapshot(),{team},now);
    assert.ok(first.hidden&&second.hidden);
    assert.equal(views.length,3);
    // The frame carrying the decision was missed. The event log arrives
    // after the next display tick, even though both flights have gone.
    feed.finish({...decision,team:other});
    feed.finish({...decision,type:'dart_launch'});
    feed.draw(gl,scene,snapshot(),{team},now);
    assert.ok(first.hidden&&second.hidden);
    feed.finish(decision);
    feed.draw(gl,scene,snapshot(),{team},now);
    assert.equal(filters[3],filter||'none');
    assert.ok(!first.hidden&&second.hidden,'the event log restores only the confirmed result');
    assert.equal(views.length,4);
    assert.ok(views[3].position.clone().addScaledVector(ray(views[3]),.18).distanceTo(impact)<1e-6);
    feed.finish(decision);
    feed.draw(gl,scene,snapshot(),{team},now);
    assert.equal(views.length,4);
    views.pop();panels.pop();
    for(const status of [{team:other},{team,red_card:true},{team,fpv_blocked_until:39}])draw(down,1,status);
    down.darts[team].phase='disabled';
    draw(down,1);
    assert.ok(first.hidden&&second.hidden);
    assert.equal(views.length,3);
    assert.equal(panels.length,3);
    const end=snapshot();
    end.darts[team].blind_until=39;
    end.events.push(decision);
    feed.finish(decision);
    draw(end,.5);
    assert.equal(first.hidden,false);
    assert.ok(views[3].position.clone().addScaledVector(ray(views[3]),.18).distanceTo(impact)<1e-6);
    assert.ok(fleet.children[team==='red'?0:1].visible);
    draw(end,1);
    draw(snapshot(),1);
    assert.equal(views.length,4,'a finished feed holds a still without rendering the field again');
    disconnect();
    assert.equal(first.hidden,true);
    draw(snapshot(dart(37,-1)),1);
    assert.equal(views.length,4);
    gl.render=()=>{throw Error('interrupted exposure');};
    assert.throws(()=>draw(snapshot(dart(37.2,-.5)),1),/interrupted exposure/);
    assert.ok(viewport.equals(original)&&scissor.equals(original)&&!test);
  }
});

test('two dart feeds and the launcher share one scene update and restore automatic transforms',()=>{
  const {CommandView}=loadModule('commandView.ts',{});
  const view=new CommandView(),feed=new DartCamera('red'),scene=new THREE.Scene();
  const station=new THREE.Group();station.name='DartStation_red';scene.add(station);
  const flights=[{fired:37},{fired:37.2}];
  const frame={court,time:38,darts:{red:{gate:1,phase:'open',flights}}};
  const draw=()=>view.draw(gl,scene,frame,{team:'red'},1280,720,{mode:'launcher',dartCamera:feed});
  let updates=0,views=0;
  scene.updateMatrixWorld=function(force){updates++;THREE.Scene.prototype.updateMatrixWorld.call(this,force);};
  const gl={
    domElement:{width:640,height:400},getPixelRatio:()=>1,getViewport(){},getScissor(){},getScissorTest:()=>false,
    setScissorTest(){},setViewport(){},setScissor(){},toneMappingExposure:1,
    render(world){if(world.matrixWorldAutoUpdate)world.updateMatrixWorld();views++;},
  };
  for(const {fired} of flights){
    feed.connect(fired,{width:640,height:400,style:{},getContext(){return {canvas:this,drawImage(){}};}},'');
    feed.track(fired,new THREE.Vector3(),new THREE.Vector3(1,1,0));
  }
  draw();
  assert.equal(views,3);assert.equal(updates,1);
  assert.equal(scene.matrixWorldAutoUpdate,true);
  scene.matrixWorldAutoUpdate=false;
  draw();
  assert.equal(views,6);assert.equal(updates,1);
  assert.equal(scene.matrixWorldAutoUpdate,false);
  scene.matrixWorldAutoUpdate=true;
  gl.render=()=>{throw Error('interrupted exposure');};
  assert.throws(draw,/interrupted exposure/);
  assert.equal(scene.matrixWorldAutoUpdate,true);
});

test('staggered guided cameras sample at 30 Hz and retain the final filtered exposure',()=>{
  for(const hz of [30,60,75,120,144]){
    const scene=new THREE.Scene(),feed=new DartCamera('red'),team='red';
    const frame={court,time:38,darts:{red:{phase:'open',blind_until:0,flights:[{fired:37},{fired:37.2}]}}};
    const shots=[[],[]],panels=[[],[]];
    let now=0,renders=0;
    const gl={
      domElement:{width:640,height:400},getPixelRatio:()=>1,getViewport(){},getScissor(){},getScissorTest:()=>false,
      setScissorTest(){},setViewport(){},setScissor(){},render(){renders++;},
    };
    const tip=new THREE.Vector3(),axis=new THREE.Vector3(1,1,0);
    for(const i of [0,1]){
      const canvas={width:640,height:400,style:{},getContext(){return {canvas:this,drawImage(){
        assert.equal(canvas.style.filter,'url(#green)');
        shots[i].push(now);
      }};}};
      feed.connect(37+i*.2,canvas,'url(#green)',()=>panels[i].push(now));
    }
    const draw=()=>feed.draw(gl,scene,frame,{team},now);
    for(let tick=0;tick<=2*hz;tick++){
      now=tick*1000/hz;
      axis.y=1-tick/hz;
      if(tick<2*hz)feed.track(37,tip,axis);
      else frame.darts.red.flights.shift();
      if(tick>0)feed.track(37.2,tip,axis);
      draw();
    }
    for(const i of [0,1]){
      assert.equal(shots[i].length,60);
      assert.deepEqual(panels[i],shots[i]);
      shots[i].forEach((ms,n)=>{
        const delay=ms-i*1000/hz-n*1000/30;
        assert.ok(delay>=-.001&&delay<1000/hz+.001);
      });
    }
    assert.equal(renders,120);
    now+=1000/30;
    draw();
    const count=shots[1].length;
    feed.finish({team,type:'dart_hit',fired:37.2,x:14,y:7,z:1});
    now+=1;draw();
    assert.equal(shots[1].at(-1),now);
    now+=100;draw();
    assert.equal(shots[1].length,count+1);
  }
});

test('the commander retains only real friendly decisions, in firing order and on the match clock',()=>{
  const time=40,team='red',live={target:'fixed',fired:39,due:41.2};
  const event={team,target:'outpost',type:'dart_hit',fired:37.8,time};
  const events=[{...event,time:38,fired:35.8},event,{...event,team:'blue'},
    {...event,type:'dart_miss',reason:'落点偏离',fired:38,time:40.2},
    {...event,type:'dart_miss',drone:'blue-6-1',fired:38.2,time:40.3}];
  assert.deepEqual(dartFeeds(team,[],[],time),[]);
  const list=t=>dartFeeds(team,[live],events,t).map(f=>[f.fired,f.result]);
  assert.deepEqual(list(39.9),[[39,undefined]]);
  assert.deepEqual(list(40.5),[[37.8,'命中'],[38,'脱靶'],[38.2,'被拦截'],[39,undefined]]);
  assert.deepEqual(list(41),[[38,'脱靶'],[38.2,'被拦截'],[39,undefined]]);
  assert.deepEqual(list(41.5),[[39,undefined]]);
  assert.deepEqual(list(40),[[37.8,'命中'],[39,undefined]]);
  const results=dartFeeds(team,[],[{...event,damage:1250},
    {...event,fired:38,type:'dart_miss',reason:'检测窗口关闭'}],time);
  assert.deepEqual(Array.from(results,f=>[f.result,f.detail]),[['命中','−1250 HP'],['未命中','检测窗口关闭']]);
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
  let now=0;
  const draw=()=>{feed.draw(gl,scene,frame,{team:'red'},now+=1000/30);return reading.mark;};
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
  // Large field meshes use cached triangle bounds. Moving the same mesh
  // behind the sensors must clear the box without altering the draw range.
  const dense=new THREE.BoxGeometry(.4,.4,.4,16,16,16);
  for(const geometry of [dense,dense.toNonIndexed()]){
    cover.geometry=geometry;cover.visible=true;
    cover.rotation.set(.2,.3,.4);
    cover.position.copy(centre).lerp(origin,.5);
    assert.equal(draw(),null);
    assert.deepEqual(geometry.drawRange,{start:0,count:Infinity});
    cover.position.copy(centre).lerp(origin,-.5);
    assert.deepEqual(draw(),start);
    cover.position.copy(centre).lerp(origin,.5);
    assert.equal(draw(),null);
    geometry.setDrawRange(0,0);
    assert.deepEqual(draw(),start);
    assert.deepEqual(geometry.drawRange,{start:0,count:0});
    cover.visible=false;
  }
  assert.equal(canvas.hidden,false);
  carriage.position.z+=.24;
  const moved=draw();
  assert.ok(moved.x<start.x&&moved.y===start.y);
  feed.track(37,origin.clone().lerp(centre,.5),ray);
  assert.ok(draw().width>moved.width&&draw().height>moved.height);
  carriage.position.z+=20;assert.equal(draw(),null);
  carriage.position.z=0;base.position.set(5,5,0);assert.equal(draw(),null);
});

test('both base finishes follow local covers and receiver without touching lamps or loader materials',async()=>{
  const [source,field]=await Promise.all([load(BASE_RECEIVER),load('/assets/map-rmuc2027-terrain.glb')]);
  const grain={value:new THREE.Texture()};
  for(const side of ['red','blue']){
    const template=field.getObjectByName('StepBase_'+side);
    const skin=team.cloneForTeam(template,side);
    restoreBaseCrown(new THREE.Group(),skin,source,side);
    const before=new Map();
    skin.traverse(o=>{if(o.isMesh)before.set(o.material,o.material.onBeforeCompile);});
    const reset=installBaseFinish(skin,grain);
    let count=0;
    skin.traverse(o=>{
      if(!o.isMesh)return;
      const m=o.material;
      if(!['Step27_Mechanism','ReceiverMetal'].includes(m.name)){
        assert.equal(m.onBeforeCompile,before.get(m));return;
      }
      count++;
      const s={...THREE.ShaderLib.standard,uniforms:{}};
      m.onBeforeCompile(s);
      assert.equal(s.uniforms.uBaseGrain,grain);
      assert.equal(s.vertexShader.split('vBasePosition=position;').length,2);
      assert.ok(s.fragmentShader.includes('texture2D(uBaseGrain'));
    });
    assert.equal(count,7);
    assert.equal(template.getObjectByName('BaseHousing_'+side).material.onBeforeCompile,THREE.Material.prototype.onBeforeCompile);
    reset();
    for(const [material,fn] of before)assert.equal(material.onBeforeCompile,fn);
  }
  grain.value.dispose();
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
    for(let i=0;i<3;i++){
      const mount=asset.getObjectByName('LowerArmor_'+i);
      require('../frontend/src/matrixArmor.ts').alignLowerMount(mount,i);
      lower.add(mount);
    }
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
    lower.name='StepLowerArmour';
    const mask={value:1<<4};
    const release=require('../frontend/src/matrixArmor.ts').mountBaseMatrix(asset,mask);
    assert.equal(detector.visible,true);
    assert.ok(!bottom.visible&&!top.parent.visible);
    for(let i=0;i<6;i++){
      const plate=asset.getObjectByName('MatrixArmor'+i);
      assert.equal(plate.parent,i<3?lower:top.parent.parent);
      assert.equal(plate.userData.stepSolidId,4846161);
      const pos=new THREE.Vector3().setFromMatrixPosition(plate.matrix);
      const expectedRadius=[.299248555,.299248555,.299248555,.13426919,.1291256,.1291238];
      assert.ok(Math.abs(Math.hypot(pos.x,pos.z)-expectedRadius[i])<1e-5);
      const sticker=new THREE.Matrix4();
      (i<3?bottom:top).getMatrixAt(i<3?[0,2,1][i]:i-3,sticker);
      assert.ok(pos.distanceTo(new THREE.Vector3().setFromMatrixPosition(sticker))<1e-6);
      if(i<3){
        assert.ok(Math.abs(Math.hypot(pos.x,pos.z)-.29924855495773437)<1e-6);
        assert.ok(Math.abs(pos.y-(i===0?.348923713:.345814713))<1e-6);
        plate.updateMatrixWorld();
        assert.ok(Math.abs(new THREE.Box3().setFromObject(plate,true).min.y-(i===0?.281109:.278))<1e-6);
      }else assert.ok(Math.abs(pos.y-.8793045332)<1e-6);
      plate.onBeforeRender();
      assert.equal(plate.material.emissiveIntensity===0,i===4);
    }
    release();
    assert.ok(bottom.visible&&top.visible&&top.parent.visible&&detector.visible);
    dispose();
    assert.ok(!top.parent&&!bottom.parent&&!detector.parent);
  }
});

test('shader warmup borrows one round and its real fade materials without displaying a shot',async()=>{
  const fleet=createDartFleet(await load(DART_ASSET));
  const slot=fleet.children[0],meshes=[];
  slot.traverse(o=>{if(o.isMesh)meshes.push(o);});
  const textures=[];
  const variants=dartScene.dartShaderVariants(fleet,{initTexture:t=>textures.push(t)});
  const carbon=slot.getObjectByName('DartTailFins').material;
  assert.equal(textures.length,new Set(textures).size);
  assert.ok(textures.includes(carbon.map)&&textures.includes(carbon.normalMap));
  assert.ok(meshes.length>=3);
  assert.equal(variants.children.length,meshes.length);
  assert.ok(fleet.children.every(o=>!o.visible));
  const copies=new Set();
  for(const [i,mesh] of meshes.entries()){
    const proxy=variants.children[i],[solid,fade]=proxy.material;
    assert.equal(proxy.geometry,mesh.geometry);
    assert.equal(solid,mesh.material);
    assert.notEqual(fade,solid);
    assert.ok(fade.transparent&&!fade.depthWrite);
    assert.equal(fade.map,solid.map);
    assert.equal(fade.normalMap,solid.normalMap);
    copies.add(fade);
  }
  const second=dartScene.dartShaderVariants(fleet);
  second.children.forEach((o,i)=>assert.equal(o.material[1],variants.children[i].material[1]));
  let disposed=0;
  for(const material of copies)material.addEventListener('dispose',()=>disposed++);
  dartScene.disposeDartFades(fleet);
  assert.equal(disposed,copies.size);
  meshes.forEach((mesh,i)=>assert.equal(mesh.material,variants.children[i].material[0]));
});

test('flights keep their launch colours, carbon fins and CAD nose axis through slot reuse',async()=>{
  const source=await load(DART_ASSET),fleet=createDartFleet(source);
  const shot={fired:30,position:[12,6,4],direction:[1,0,-1]};
  const frame=(red,blue)=>({court,darts:{red:{flights:red},blue:{flights:blue}},events:[]});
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

test('impact hands one shot to physics, then fades its entire model independently on replay',async()=>{
  const fleet=createDartFleet(await load(DART_ASSET));
  const frame=(flights,spent,events=[])=>({court,events,darts:{red:{flights,spent},blue:{flights:[]}}});
  const shot={fired:37,target:'random_moving',position:[24,7.5,2],direction:[1,0,-1]};
  const event={type:'dart_hit',team:'red',fired:37,time:39.2,x:25,y:7.5,z:1};
  const q=new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0,0,1),new THREE.Vector3(1,0,-1).normalize());
  const body={...shot,contact:39.2,position:[25,7.5,1],quaternion:q.toArray(),opacity:1};
  const approach=frame([shot],[]),contact=frame([],[body],[event]);
  const monitor={team:'red',finish(e,slot){assert.equal(e,event);assert.equal(slot,fleet.children[0]);}};
  updateDartFlights(fleet,contact,approach,1,monitor);
  const [first,second]=fleet.children;
  const visibleMeshes=slot=>{
    const parts=[];
    slot.traverseVisible(o=>{if(o.isMesh)parts.push(o);});
    return parts;
  };
  const opaque=visibleMeshes(first);
  assert.equal(opaque.length,4);
  assert.equal(fleet.children.filter(x=>x.visible).length,1);
  assert.ok(first.position.distanceTo(new THREE.Vector3(25-court.width/2,1,7.5-court.height/2))<1e-6);
  assert.ok(new THREE.Vector3(0,1,0).applyQuaternion(first.quaternion).distanceTo(new THREE.Vector3(1,-1,0).normalize())<1e-6);
  const rolling=frame([],[{...body,position:[25.4,7.7,.1],quaternion:[0,0,0,1],opacity:.5}]);
  updateDartFlights(fleet,rolling,contact,.5);
  const faded=visibleMeshes(first);
  assert.equal(faded.length,19);
  const triangles=meshes=>meshes.reduce((n,m)=>n+(m.geometry.index?.count??m.geometry.attributes.position.count)/3,0);
  assert.equal(triangles(opaque),triangles(faded));
  assert.ok(Math.abs(first.position.y-.55)<1e-6);
  assert.ok(Math.abs(first.quaternion.angleTo(new THREE.Quaternion())-3*Math.PI/8)<1e-6);
  const wing=slot=>slot.getObjectByName('GuidedCarbonWing').material;
  assert.equal(wing(first).opacity,.75);
  const simultaneous=frame([{...shot,fired:41}],rolling.darts.red.spent);
  updateDartFlights(fleet,simultaneous,rolling,1);
  assert.deepEqual(visibleMeshes(first),opaque);
  assert.equal(wing(first).opacity,1);
  assert.equal(wing(second).opacity,.5);
  assert.notEqual(wing(first),wing(second));
  second.getObjectByName('GuidedDart').traverse(o=>{
    if(o instanceof THREE.Mesh)assert.ok(o.material.transparent&&o.material.opacity===.5);
  });
  updateDartFlights(fleet,frame([],[]),simultaneous,1);
  assert.ok(fleet.children.every(x=>!x.visible));
  dartScene.disposeDartFades(fleet);
  assert.equal(wing(first),wing(second));
});

test('the X-wing model stays with its shot through retargeting, impact and team slot reuse',async()=>{
  const fleet=createDartFleet(await load(DART_ASSET));
  const shot=(target,fired)=>({fired,target,position:[14,7,4],direction:[1,0,-1]});
  const frame=(red,blue=[],events=[])=>({court,events,darts:{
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

test('the measured map loses only the baked wells and drives on the instance',async()=>{
  const url='/assets/map-rmuc2027-terrain.glb';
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
});

test('both hooks stay in the front slots until the carriage stops',async()=>{
  const [station,model]=await Promise.all([load(STATION_ASSET),load(DART_ASSET)]);
  for(const team of ['red','blue'])for(const target of ['fixed','terminal_moving']){
    const bay=createDartStation(team,station,model,court),fleet=createDartFleet(model);
    const sled=bay.root.getObjectByName('DartCarriage'),round=bay.root.getObjectByName('DartRound1');
    const axis=new THREE.Vector3(.755738,.480988,-.015097).normalize().applyQuaternion(bay.root.quaternion);
    const tip=round.getWorldPosition(new THREE.Vector3());
    const point=v=>[v.x+court.width/2,v.z+court.height/2,v.y];
    const flight={target,fired:43.5,due:45.7,origin:point(tip),position:point(tip.clone().addScaledVector(axis,.67)),direction:[axis.x,axis.z,axis.y]};
    const other=team==='red'?'blue':'red';
    const previous={time:43.5,darts:{[other]:{flights:[]},[team]:{remaining:2,target,gate:1,flights:[]}}};
    const frame={time:43.55,dt:.05,court,events:[{type:'dart_launch',team,time:43.5}],
      darts:{[other]:{flights:[]},[team]:{remaining:1,target,gate:1,flights:[flight]}}};
    bay.update(previous,null,1);
    const hooks=round.getObjectByName('DartHooks');
    assert.equal(hooks.geometry.index.count,36);
    const contact=(mesh,i)=>sled.worldToLocal(mesh.localToWorld(new THREE.Vector3().fromBufferAttribute(mesh.geometry.attributes.position,i)));
    const initial=[675,679].map(i=>contact(hooks,i));
    for(const t of [0,.2,.55,1]){
      bay.update(frame,previous,t);
      updateDartFlights(fleet,frame,previous,t);
      const active=fleet.children[0].getObjectByName(target==='fixed'?'FixedDart':'DartHooks');
      for(const [j,i] of [675,679].entries()){
        const change=contact(active,i).distanceTo(initial[j]);
        assert.ok(t===1?change>.25:change<1e-6);
      }
    }
  }
});

test('the raised feeder lowers only after launch, catches both hooks and refills without a jump',async()=>{
  const [station,model]=await Promise.all([load(STATION_ASSET),load(DART_ASSET)]);
  const authored=model.getObjectByName('DartAssembly').geometry.attributes.position;
  const point=(attr,i)=>new THREE.Vector3().fromBufferAttribute(attr,i);
  for(const team of ['red','blue'])for(const target of ['fixed','terminal_moving']){
    const {root,update}=createDartStation(team,station,model,court);
    const body=root.getObjectByName('DartAssembly'),sled=root.getObjectByName('DartCarriage');
    const [ready,feed,rear,front]=[1,4,3,2].map(i=>root.getObjectByName('DartRound'+i));
    const shot={target,fired:37,due:39.2,origin:[0,0,0],position:[1,0,0]};
    const frame=(progress,remaining=3,flights=[shot],spent=[])=>({
      dt:.05,time:37+progress*2.2,darts:{[team]:{phase:'open',gate:1,target,remaining,flights,spent}}
    });
    const sample=(...args)=>{update(frame(...args),null,1);root.updateMatrixWorld(true);};
    const tray=()=>point(body.geometry.attributes.position,23327);
    const fixed=()=>point(body.geometry.attributes.position,379);
    const hooks=round=>[675,679].map(i=>{
      const part=round.getObjectByName(target==='fixed'?'FixedDart':'DartHooks');
      return sled.worldToLocal(part.localToWorld(point(part.geometry.attributes.position,i)));
    });
    const opening=frame(-1,4,[]);
    Object.assign(opening.darts[team],{phase:'opening',gate:.6});
    update(opening,null,1);
    const high=tray(),top=feed.position.clone(),second=rear.position.clone();
    assert.ok(high.y>point(authored,23327).y+.14);
    assert.ok(top.clone().sub(second).distanceTo(second.clone().sub(front.position))<1e-6);
    sample(0,4,[]);
    assert.ok(tray().equals(high)&&feed.position.equals(top));
    const seated=sled.position.clone(),initial=hooks(ready);
    sample(.31);
    const pickup=sled.position.clone();
    assert.ok(pickup.x<seated.x&&pickup.y<seated.y);
    for(let i=31;i<=51;i++){
      sample(i/100);
      assert.ok(sled.position.distanceTo(pickup)<1e-6);
      assert.ok(feed.position.clone().sub(top).distanceTo(tray().sub(high))<1e-6);
      assert.ok(fixed().equals(point(authored,379)));
    }
    assert.ok(tray().distanceTo(point(authored,23327))<1e-6);
    const bottom=tray();
    for(let i=56;i<=100;i++){
      sample(i/100);
      assert.ok(!ready.visible&&feed.visible);
      hooks(feed).forEach((h,k)=>assert.ok(h.distanceTo(initial[k])<1e-6));
      if(i>=71)assert.ok(sled.position.distanceTo(seated)<1e-6);
    }
    assert.ok(tray().equals(high));
    assert.ok(feed.position.distanceTo(ready.position)<1e-6);
    assert.ok(rear.position.distanceTo(top)<1e-6&&front.position.distanceTo(second)<1e-6);
    sample(1,3,[]);
    assert.ok(ready.visible&&feed.visible&&rear.visible&&!front.visible);
    assert.ok(feed.position.distanceTo(top)<1e-6&&rear.position.distanceTo(second)<1e-6);
    // An early intercept and a replay seek must recover the intermediate pose.
    sample(.51,3,[],[{fired:shot.fired}]);
    assert.ok(tray().distanceTo(bottom)<1e-6&&sled.position.distanceTo(pickup)<1e-6);
    for(const left of [3,2,1,0])for(const time of [.1,.4,.6,.95]){
      sample(time,left);
      assert.equal([ready,feed,rear,front].filter(r=>r.visible).length,left);
      if(!left)assert.ok(tray().equals(high));
    }
    assert.notEqual(body.geometry.attributes.position,authored);
  }
});

test('open idle rack reuses transforms until a seek, target change or parent move',async()=>{
  const [station,model]=await Promise.all([load(STATION_ASSET),load(DART_ASSET)]);
  const bay=createDartStation('red',station,model,court);
  const sled=bay.root.getObjectByName('DartCarriage');
  const original=sled.updateMatrixWorld;
  let calls=0;
  sled.updateMatrixWorld=function(force){calls++;original.call(this,force);};
  function sample(remaining,target='fixed'){
    bay.update({time:260,darts:{red:{remaining,target,gate:1,flights:[]}}},null,1);
    bay.root.updateMatrixWorld(true);
  }
  sample(0);
  const empty=sled.matrixWorld.clone();
  for(let i=0;i<120;i++)sample(0);
  assert.equal(calls,1);
  sample(2);
  assert.ok(!empty.equals(sled.matrixWorld));
  sample(2,'terminal_moving');
  assert.equal(calls,3);
  bay.root.position.x+=1;
  sample(2,'terminal_moving');
  assert.equal(calls,4);
  const actual=sled.matrixWorld.clone();
  sled.updateWorldMatrix(true,false);
  assert.ok(actual.equals(sled.matrixWorld));
});

test('closed launchers and idle flights skip descendants and catch up on the first visible frame',async()=>{
  const [station,model]=await Promise.all([load(STATION_ASSET),load(DART_ASSET)]);
  const bay=createDartStation('red',station,model,court),fleet=createDartFleet(model);
  const rack=bay.root.getObjectByName('DartLauncher_red'),slot=fleet.children[0];
  const scene=new THREE.Scene();
  scene.add(bay.root,fleet);
  const check=(root,leaf)=>{
    let updates=0;
    const original=leaf.updateMatrixWorld;
    leaf.updateMatrixWorld=function(force){updates++;original.call(this,force);};
    for(let i=0;i<3;i++){
      root.visible=false;
      root.parent.position.x+=2;
      root.rotation.y+=.2;
      scene.updateMatrixWorld(true);
      assert.equal(updates,i);
      root.visible=true;
      scene.updateMatrixWorld();
      assert.equal(updates,i+1);
      const actual=leaf.matrixWorld.clone();
      leaf.updateWorldMatrix(true,false);
      assert.ok(actual.equals(leaf.matrixWorld));
    }
    leaf.updateMatrixWorld=original;
  };
  check(rack,rack.getObjectByName('DartCarriage'));
  check(slot,slot.getObjectByName('FixedDart'));
  check(slot.getObjectByName('GuidedDart'),slot.getObjectByName('DartHooks'));
});

test('STEP rails, painted launchers and ammunition follow independent team snapshots',async()=>{
  const [station,model]=await Promise.all([load(STATION_ASSET),load(DART_ASSET)]);
  const red=createDartStation('red',station,model,court),blue=createDartStation('blue',station,model,court);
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
    const sled=rack.getObjectByName('DartCarriage');
    assert.equal(body.geometry,model.getObjectByName('DartAssembly').geometry);
    assert.equal(sled.geometry,model.getObjectByName('DartCarriage').geometry);
    assert.ok(body.material.vertexColors&&body.geometry.attributes.color);
    const gate=bay.root.getObjectByName('StationGate'),rest=gate.position.clone();
    assert.ok(Math.abs(rest.length()-1.2)<1e-6);
    assert.ok(Math.abs(Math.atan2(rest.x,-rest.y)-Math.PI/12)<1e-6);
    assert.equal(rack.visible,false);
    const closed={darts:{red:{gate:0,remaining:4},blue:{gate:0,remaining:4}}};
    const open={darts:{...closed.darts,[side]:{gate:1,remaining:4}}};
    const shot={fired:43.5,due:45.7,position:[.7,0,0],origin:[0,0,0]};
    const firing={time:43.55,dt:.05,darts:{[side]:{remaining:1,gate:1,flights:[shot]}}};
    const ready={...open,time:43.5};
    bay.update(firing,ready,0);
    const rear=sled.position.clone();
    assert.ok(rear.x<0&&rear.y<0);
    bay.update(firing,ready,.25);
    assert.ok(Math.abs(sled.position.distanceTo(rear)-.175)<1e-6);
    bay.update(firing,ready,1);
    assert.ok(sled.position.length()<1e-6);
    bay.update(firing,ready,0);
    assert.ok(sled.position.equals(rear));
    bay.update(closed,null,1);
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
        if(i===1){
          assert.ok(round.position.distanceTo(new THREE.Vector3(-.1230888783651947,.4903774291074565,-.003130379611567984))<1e-6);
          assert.ok(fixed.getWorldQuaternion(new THREE.Quaternion()).angleTo(bay.root.quaternion.clone().multiply(original.quaternion))<1e-6);
        }else if(i===4){
          const a=rack.getObjectByName('DartRound3'),b=rack.getObjectByName('DartRound2');
          assert.ok(round.position.distanceTo(a.position.clone().multiplyScalar(2).sub(b.position))<1e-6);
        }else assert.ok(mounted.elements.every((v,k)=>Math.abs(v-original.matrixWorld.elements[k])<1e-6));
      }
    }
    for(let remaining=4;remaining>=0;remaining--){
      open.darts[side].remaining=remaining;
      bay.update(open,closed,1.25);
      assert.equal(gate.position.length(),0);
      assert.ok(rack.visible);
      const loadedRound=rack.getObjectByName('DartRound1');
      const count=()=>[1,2,3,4].filter(i=>rack.getObjectByName('DartRound'+i).visible).length;
      assert.equal(loadedRound.visible,remaining>0);
      assert.equal(count(),remaining);
      if(remaining<4){
        bay.update({darts:{[side]:{gate:1,remaining,flights:[{}]}}},open,1);
        assert.equal(loadedRound.visible,false);
        assert.equal(count(),remaining);
      }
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
