const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),ts=require('typescript');
const T=require(path.join(path.dirname(require.resolve('three')),'three.module.js'));
const {GLTFLoader}=require('three/examples/jsm/loaders/GLTFLoader.js');
const modules={three:T};
for(const name of ['terrain','teamMaterials','rigidMeshes','techCoreGeometry','techCore','heavyConcept']){
  const context={exports:{},require:id=>modules[id]??require(id)};
  const source=fs.readFileSync(path.join(__dirname,'../frontend/src',name+'.ts'),'utf8');
  vm.runInNewContext(ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,context);
  modules['./'+name]=context.exports;
}
const {HEAVY_CONCEPT,bindHeavyConcept,poseHeavyFrame,previewHeavy,heavyUnit,demoCore}=modules['./heavyConcept'];
async function load(url){
  const b=fs.readFileSync(path.join(__dirname,'../frontend/public',url));
  return (await new GLTFLoader().parseAsync(b.buffer.slice(b.byteOffset,b.byteOffset+b.byteLength),'')).scene;
}
test('the cached model URL identifies the actual shipped jaw rig',()=>{
  const {robotAssetUrl}=modules['./heavyConcept'];
  const data=fs.readFileSync(path.join(__dirname,'../frontend/public',HEAVY_CONCEPT));
  const revision=require('node:crypto').createHash('sha256').update(data).digest('hex').slice(0,12);
  assert.equal(robotAssetUrl(HEAVY_CONCEPT),HEAVY_CONCEPT+'?v='+revision);
  assert.equal(robotAssetUrl('/assets/robot-2711-spec2027.glb'),'/assets/robot-2711-spec2027.glb');
});
const source=load(HEAVY_CONCEPT);
async function makeRig(team='red'){
  const robot=await source;
  const asset=modules['./teamMaterials'].cloneForTeam(modules['./rigidMeshes'].batchRigidMeshes(robot),team);
  return bindHeavyConcept(asset,heavyUnit());
}
const v=(x=0,y=0,z=0)=>new T.Vector3(x,y,z);
const close=(a,b)=>assert.ok(a.distanceTo(b)<1e-5,JSON.stringify({actual:a,expected:b}));
const visibleUnits=rig=>[...rig.cargo,rig.held].filter(x=>x.visible).length;
const arena={width:28,height:15,terrain:[],field_geometry:{fixtures:[
  {kind:'workbench',team:'red',point:[.425,12.825],yaw:0,size_m:[.75,.45],top_m:.4},
  {kind:'workbench',team:'blue',point:[27.575,2.175],yaw:Math.PI,size_m:[.75,.45],top_m:.4}
]}};
function pose(rig,overrides={},core={},time=0){
  const r={model_slot:2711,team:'red',alive:true,x:0,y:0,z:0,heading:0,aim:0,pitch:0,ammo:2,
    launcher:'locked',carried_units:0,arm_mode:'stow',muzzle_height_m:.64,muzzle_reach_m:.3,...overrides};
  const frame={time,arena,assemblies:{[r.team]:core}};
  poseHeavyFrame(rig,frame,null,r,r,1,r.heading-r.aim,r.pitch,false);
}

test('HeavyConcept preview keeps one unit through grasp, bay, extraction and insertion',async()=>{
  const rig=await makeRig(),core=demoCore();
  assert.ok(new T.Box3().setFromObject(rig.root.getObjectByName('Chassis')).min.y>-.002);
  for(const [t,count] of [[0,0],[2.5,1],[3,1],[5.7,1],[7,1],[8.45,1],[10.45,1],[12,1],[12.45,1],[13.15,1],[17,0],[21,0],[24,0]]){
    previewHeavy(rig,t,true,core);
    assert.equal(visibleUnits(rig)+Number(core.unit.visible),count,'time '+t);
    if(core.unit.visible){
      for(const p of [v(),v(.075,.03),v(.075,-.03),v(.15)])close(rig.held.localToWorld(p.clone()),core.unit.localToWorld(p));
    }
  }
  core.dispose();
  assert.equal(rig.launcher.visible,false);
});

test('a 2711 follows the simulated contact point and hands over a carried unit exactly once',async()=>{
  const rig=await makeRig();
  const robot={arm_joints:[0,0,0,0,0,0,0],arm_tip:[.62,13.85,.730113809804565],arm_mode:'pick',
    x:1.22,y:13.85,z:.03,heading:Math.PI,unit_pickup:{stage:'lifting',held:true,point:[.62,13.85,.730113809804565],direction:[-1,0,0]}};
  rig.root.parent.rotation.y=-Math.PI;
  rig.root.parent.position.set(-12.78,.03,6.35);
  const origin=v(.46-14,.730113809804565,6.35);
  pose(rig,{...robot,unit_pickup:{...robot.unit_pickup,stage:'approaching',progress:0,elapsed:1,held:false}});
  const entry=rig.held.localToWorld(v()).sub(origin);
  close(entry,v(0,0,.085));
  pose(rig,robot);
  close(rig.held.localToWorld(v()),origin);
  const feed=rig.root.getObjectByName('HCSideGrip');
  close(feed.localToWorld(v(.13)),rig.held.localToWorld(v(.075)));
  const touches=rig.jaws.map((jaw,i)=>{
    const sign=i?1:-1;
    const point=rig.held.worldToLocal(jaw.localToWorld(v(.13,sign*.016)));
    close(point,v(.075,sign*.030));
    const bounds=new T.Box3();
    jaw.traverse(m=>{
      if(!m.isMesh)return;
      const p=m.geometry.attributes.position;
      for(let j=0;j<p.count;j++){
        const u=rig.held.worldToLocal(m.localToWorld(v().fromBufferAttribute(p,j)));
        if(Math.abs(u.z)<.035)bounds.expandByPoint(u);
        assert.ok(Math.hypot(u.y,u.z)>.02999,'finger enters waist or bore');
      }
    });
    assert.ok(bounds.min.x>.035&&bounds.max.x<.110,'finger touches an end cap');
    return point;
  });
  assert.equal(Math.abs(touches[0].x-touches[1].x)<1e-6,true);
  pose(rig,{carried_units:1});
  assert.equal(visibleUnits(rig),1);
  assert.ok(rig.cargo[0].visible);
  const unload={...robot,arm_mode:'assembly',carried_units:1,unit_pickup:{stage:'carrying',held:true,from_bay:true}};
  pose(rig,unload,{stage:'unloading',operation_progress:.6});
  assert.ok(rig.held.visible);
  assert.equal(visibleUnits(rig),1);
  close(rig.held.localToWorld(v()),rig.cargo[0].localToWorld(v()));
  pose(rig,{...unload,unit_pickup:null,carried_units:0},{stage:'inserting'});
  assert.equal(visibleUnits(rig),0);
});

test('red and blue workbenches retain the detached module across cancellation and replay seeks',async()=>{
  for(const team of ['red','blue']){
    const rig=await makeRig(team);
    rig.root.parent.position.set(team==='red'?-12.78:12.78,.04,team==='red'?5.325:-5.325);
    rig.root.parent.rotation.y=team==='red'?Math.PI:0;
    pose(rig,{team,launcher:'installing',launcher_progress:.5});
    const arm=rig.forearm.getWorldPosition(v()),gun=rig.launcher.getWorldPosition(v());
    assert.ok(Math.abs(arm.distanceTo(gun)-.225)<1e-5);
    pose(rig,{team,launcher:'locked'});
    close(rig.forearm.getWorldPosition(v()),rig.root.getObjectByName('HCConnector').getWorldPosition(v()));
    close(rig.launcher.getWorldPosition(v()),gun);
    rig.root.parent.position.set(3,1,-2);
    rig.root.parent.rotation.y=.57;
    pose(rig,{team,launcher:'installed'});
    close(rig.forearm.getWorldPosition(v()),arm);
    close(rig.launcher.getWorldPosition(v()),rig.root.getObjectByName('HCConnector').getWorldPosition(v()));
  }
});

test('fitted muzzle tracks the physics origin and the shot, wheels and rollers stop with match time',async()=>{
  const rig=await makeRig();
  for(const pitch of [-.2,0,.65,1.1])for(const aim of [-1.9,0,2.5]){
    pose(rig,{launcher:'fitted',aim,pitch});
    const dir=v(Math.cos(aim)*Math.cos(pitch),Math.sin(pitch),Math.sin(aim)*Math.cos(pitch));
    close(rig.launcher.localToWorld(v(.304)),v(0,.64).addScaledVector(dir,.3));
  }
  const firing={launcher:'installed',last_shot_time:1,wheel_angular_velocity:[4,-2,0,0]};
  const rotor=rig.root.getObjectByName('HCSpin0'),round=rig.root.getObjectByName('HCRound');
  const rest=rig.wheels.map(w=>w.rotation.z);
  pose(rig,firing,{},1.1);
  assert.equal(round.visible,false);
  assert.ok(rig.wheels[0].rotation.z<rest[0]&&rig.wheels[1].rotation.z>rest[1]);
  assert.equal(rig.wheels[2].rotation.z,rest[2]);
  const roll=rotor.quaternion.clone(),angle=rig.wheels[0].rotation.z;
  pose(rig,firing,{},1.1);
  assert.equal(angle,rig.wheels[0].rotation.z);
  assert.ok(roll.equals(rotor.quaternion));
  pose(rig,firing,{},1.3);
  assert.ok(round.visible);
  assert.ok(!roll.equals(rotor.quaternion));
  pose(rig,{...firing,ammo:0},{},1.5);
  assert.equal(round.visible,false);
});

// Check the two real GLB shoes, independently of the hidden in-hand copy.
const field=require('../config/rules.json').maps.rmuc2027;
const pads=rig=>rig.jaws.map((jaw,i)=>jaw.localToWorld(v(.13,i?.016:-.016)));
function checkContact(rig,unit){
  const [a,b]=pads(rig).map(p=>unit.worldToLocal(p));
  close(a.clone().lerp(b,.5),v(.075));
  for(const p of [a,b]){
    assert.ok(Math.abs(p.x-.075)<1e-5);
    assert.ok(Math.abs(Math.hypot(p.y,p.z)-.03)<1e-5);
  }
}
const liftPose=[-.05280410748101803,.2283957756193499,.5081458935197085,-47.965738437356144,87.26684891126405,-38.93128555889441];
const pairPose=[-.03989146976568282,.18589585140709908,.6339742692527285,25.088433159120953,45.020134220504524,-43.603633192673044];
const armRobot={team:'red',id:'red-1',alive:true,model_slot:2711,arm_mode:'assembly',last_raw_zones:['red_assembly'],carried_units:0};
function assembly(pose,overrides={}){
  return {stage:'inserting',difficulty:2,attempt:1,current_pose:pose,pose,inserted:.1,rotation:0,target_rotation:0,core_units:1,...overrides};
}
function sample(core,r=armRobot){
  const idle=field.assembly_frames.blue.initial_pose;
  return {arena:field,time:0,robots:[r],teams:{red:{}},assemblies:{red:core,blue:assembly(idle,{stage:'idle',core_units:0,inserted:0})}};
}
test('tilted core keeps both pads on the waist through lift and chassis interpolation',async()=>{
  const rig=await makeRig(),head=modules['./techCore'].createTechCore('red');
  const old=sample(assembly(liftPose,{lifted:0})),next=sample(assembly(liftPose,{lifted:.1}));
  rig.root.parent.position.set(13.482540508546094-14,.551800030308546,6.992325559926785-7.5);
  const attitude=new T.Quaternion(-.031670737946457334,-.37748333360941816,.0337341448436508,.9248596134964026).normalize();
  for(const yaw of [0,135])for(let i=0;i<=20;i++){
    const t=i/20;
    rig.root.parent.quaternion.copy(attitude).premultiply(new T.Quaternion().setFromAxisAngle(v(0,1),yaw*Math.PI/180));
    head.update(next,old,t);
    poseHeavyFrame(rig,next,old,armRobot,armRobot,t,0,0,false,{red:head.unit});
    assert.equal(visibleUnits(rig),0);
    assert.ok(head.unit.visible);
    checkContact(rig,head.unit);
  }
  head.dispose();
});
test('level 4 follows the occupied pin through a flip even with a transient alignment error',async()=>{
  const rig=await makeRig(),head=modules['./techCore'].createTechCore('blue');
  rig.root.parent.position.set(13.265224312022797-14,.5531984609965226,7.171586721692486-7.5);
  rig.root.parent.quaternion.set(-.029536348784677202,-.3808915915410589,.0419240340567572,.9231963902454324).normalize();
  const pair=flipped=>sample(assembly(pairPose,{difficulty:4,assembly_core:1,core_units:2,flipped:90,lifted:.1,
    requirements:{tip_tolerance_m:.004},blocked_reason:'arm_out_of_reach',
    cores:[.18427050248980442,.011747286188579698].map(position_error_m=>({alignment:{position_error_m}})),
    second:{inserted:.1,lifted:.1,flipped,rotation:0,target_rotation:-5}}));
  const f=pair(9),previous=pair(0);
  for(const t of [0,.25,.5,.75,1]){
    head.update(f,previous,t);
    poseHeavyFrame(rig,f,previous,armRobot,armRobot,t,0,0,false,{blue:head.unit});
    assert.equal(visibleUnits(rig),0);
    assert.ok(head.unit.visible);
    checkContact(rig,head.unit);
  }
  head.dispose();
});
test('older level 4 frames take the remaining ore from its bay before second insertion',async()=>{
  const rig=await makeRig(),r={...armRobot,carried_units:1};
  rig.root.parent.position.set(-.518,.551,-.508);
  rig.root.parent.rotation.y=-Math.PI/4;
  const poseAt=u=>{
    const f=sample(assembly(pairPose,{difficulty:4,second:{inserted:0,rotation:0,target_rotation:0},
      cores:[u,1-u].map(d=>({alignment:{position_error_m:.35*d}}))}),r);
    poseHeavyFrame(rig,f,null,r,r,1,0,0,false);
    assert.equal(visibleUnits(rig),1);
  };
  poseAt(.5);
  assert.ok(rig.cargo[0].visible);
  const [a,b]=pads(rig);
  close(a.lerp(b,.5),rig.cargo[0].localToWorld(v(.075)));
  poseAt(.56);
  assert.ok(rig.held.visible);
  checkContact(rig,rig.cargo[0]);
  poseAt(1);
  assert.ok(rig.held.visible);
  checkContact(rig,rig.held);
});
test('resource pickup stays on the field socket as the displayed chassis moves',async()=>{
  for(const team of ['red','blue']){
    const rig=await makeRig(team),hub=field.field_geometry.fixtures.find(f=>f.team===team&&f.kind==='resource');
    const sign=team==='red'?1:-1;
    const r={...armRobot,team,arm_mode:'pick',x:team==='red'?1.22:26.78,y:hub.point[1],z:.03,
      heading:team==='red'?Math.PI:0,arm_joints:[0,0,0,0,0,0,0],
      unit_pickup:{stage:'gripping',point:[...hub.pick_point.slice(0,2),.730113809804565],direction:hub.pick_dir,held:false}};
    const f=sample(assembly(liftPose,{stage:'idle'}),r);
    rig.root.parent.position.set(r.x-14+.025,.03,r.y-7.5-.035);
    rig.root.parent.rotation.y=-r.heading+.12;
    poseHeavyFrame(rig,f,null,r,r,1,0,0,false);
    const [a,b]=pads(rig);
    close(a.lerp(b,.5),v(hub.point[0]-14-.045*sign,.730113809804565,r.y-7.5));
  }
});
