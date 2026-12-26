const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),ts=require('typescript');
const T=require(path.join(path.dirname(require.resolve('three')),'three.module.js'));
const {GLTFLoader}=require('three/examples/jsm/loaders/GLTFLoader.js');
const modules={three:T,'./speedModule.json':{default:require('../frontend/src/speedModule.json')}};
for(const name of ['terrain','teamMaterials','rigidMeshes','techCoreGeometry','techCore','heavyConcept','stockGripper','heavySpeedModule']){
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
test('cached ground model URLs identify the shipped rigs',()=>{
  const {robotAssetUrl}=modules['./heavyConcept'];
  for(const url of [HEAVY_CONCEPT,'/assets/rm27/balance.glb','/assets/robot-2733-spec2027.glb','/assets/rm27/robot-2771-spec2027.glb']){
    const data=fs.readFileSync(path.join(__dirname,'../frontend/public',url));
    const revision=require('node:crypto').createHash('sha256').update(data).digest('hex').slice(0,12);
    assert.equal(robotAssetUrl(url),url+'?v='+revision);
  }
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

test('heavy four-bar stays closed through a riser and its front rail follows the hub',async()=>{
  const rig=await makeRig(),node=key=>rig.root.getObjectByName(key);
  const original=rig.wheels.map(w=>w.position.clone());
  const xy=o=>o.position.clone().setZ(0);
  for(const i of [0,1]){
    const upper=node('HCThigh'+i),shank=node('HCShank'+i),drive=node('HCDrive'+i);
    const tube=node('HCTube'+i),rod=node('HCRod'+i),rail=node('HCRail'+i);
    const axis=xy(tube).sub(xy(rod)).normalize();
    const rest=xy(shank).sub(xy(upper)),crank=xy(tube).sub(xy(drive));
    for(const travel of [-.05,-.1,-.2,.02,0]){
      rig.suspension(i,travel,-travel*.1);
      const rear=rig.wheels[i],front=rig.wheels[i+2];
      close(xy(rail),xy(front));
      assert.ok(Math.abs(front.position.y-original[i+2].y+travel*.1)<1e-6);
      assert.ok(Math.abs(rear.position.y-original[i].y-travel)<1e-6);
      close(xy(tube).sub(xy(rod)).normalize(),axis.clone().applyQuaternion(rod.quaternion));
      close(xy(shank).sub(xy(upper)),rest.clone().applyQuaternion(upper.quaternion));
      close(xy(tube).sub(xy(drive)),crank.clone().applyQuaternion(drive.quaternion));
      close(xy(shank).lerp(xy(tube),295.1/50.3),xy(rear));
      close(rig.wheels[1-i].position,original[1-i]);
    }
    close(rig.wheels[i].position,original[i]);
  }
});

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

test('the six HTML axes keep their fixed lengths and joint rates throughout the ore preview',async()=>{
  const rig=await makeRig(),core=demoCore();
  const node=name=>rig.root.getObjectByName(name);
  const axes=['HCYaw','HCRootPitch','HCEndPitch','HCInputRoll','HCWristPitch','HCWristRoll'].map(node);
  const lengths=[.105,.22,.208,.26,.035],limits=[8,100*Math.PI/30,10,12,12,15];
  const ranges=[[-180,180],[-80,180],[-150,150],[-177.44,177.44],[-100,100],[-180,180]];
  const channels=['y','z','z','x','z','x'];
  const previous=[];
  for(let k=0;k<1400;k++){
    const t=k/100;
    previewHeavy(rig,t,true,core);
    const positions=axes.map(o=>o.getWorldPosition(v()));
    lengths.forEach((length,i)=>assert.ok(Math.abs(positions[i].distanceTo(positions[i+1])-length)<1e-7,
      'length '+i+' at '+t));
    const [l,r]=pads(rig),centre=l.lerp(r,.5);
    close(centre,axes[5].localToWorld(v(.1)));
    if(t>=10.45&&t<=13.15)close(centre,core.unit.localToWorld(v(.075)));
    if(t>=7.98&&t<=8.45)close(centre,rig.cargo[0].localToWorld(v(.075)));
    axes.forEach((joint,i)=>{
      const value=joint.rotation[channels[i]];
      const [lo,hi]=ranges[i],degrees=T.MathUtils.radToDeg(value);
      assert.ok(degrees>=lo-1e-6&&degrees<=hi+1e-6,'joint stop '+i+' at '+t);
      if(k)assert.ok(Math.abs(value-previous[i])<=limits[i]/100+1e-6,'axis '+i+' at '+t);
      previous[i]=value;
    });
  }
  const solution=modules['./heavyConcept'].solveHeavyArm(v(2,.4523,0),new T.Quaternion());
  assert.equal(solution.length,6);
  assert.equal(Math.abs(solution[2]),0);
  core.dispose();
});

test('the legacy approach stops at the joint limit and the unit stays rigid in the grip',async()=>{
  const rig=await makeRig();
  const robot={arm_joints:[0,0,0,0,0,0,0],arm_tip:[.62,13.85,.730113809804565],arm_mode:'pick',
    x:1.22,y:13.85,z:.03,heading:Math.PI,unit_pickup:{stage:'lifting',held:true,point:[.62,13.85,.730113809804565],direction:[-1,0,0]}};
  rig.root.parent.rotation.y=-Math.PI;
  rig.root.parent.position.set(-12.78,.03,6.35);
  const origin=v(.46-14,.730113809804565,6.35);
  pose(rig,{...robot,unit_pickup:{...robot.unit_pickup,stage:'approaching',progress:0,elapsed:1,held:false}});
  const entry=rig.held.localToWorld(v()).sub(origin);
  assert.ok(entry.distanceTo(v(0,0,.085))>.01);
  pose(rig,robot);
  const pitch=rig.root.getObjectByName('HCWristPitch').rotation.z;
  assert.ok(Math.abs(Math.abs(pitch)-T.MathUtils.degToRad(100))<1e-8);
  const residual=rig.held.localToWorld(v()).distanceTo(origin);
  assert.ok(residual>.001&&residual<.002);
  const feed=rig.root.getObjectByName('HCSideGrip');
  close(feed.localToWorld(v(.10)),rig.held.localToWorld(v(.075)));
  const touches=rig.jaws.map((jaw,i)=>{
    const sign=i?1:-1;
    const point=rig.held.worldToLocal(jaw.localToWorld(v(.10,sign*.016)));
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

test('quick-change launcher has one open detector and three independent tangential wheels',async()=>{
  const robot=await source;
  const {heavySpeedModule}=modules['./heavySpeedModule'];
  assert.equal(heavySpeedModule(robot,HEAVY_CONCEPT),robot);
  const rig=await makeRig(),gun=rig.launcher;
  pose(rig,{launcher:'installed'},{},1);
  const detectors=gun.getObjectsByProperty('name','MuzzleSpeedModule');
  assert.equal(detectors.length,1);
  const detector=detectors[0];
  const bounds=new T.Box3();
  detector.traverse(m=>{
    if(!m.isMesh)return;
    const p=m.geometry.attributes.position;
    for(let j=0;j<p.count;j++){
      const u=gun.worldToLocal(m.localToWorld(v().fromBufferAttribute(p,j)));
      bounds.expandByPoint(u);
      assert.ok(Math.hypot(u.y,u.z)>.02125,'housing crosses the projectile path');
    }
  });
  assert.ok(Math.abs(bounds.max.x-modules['./heavyConcept'].MUZZLE)<1e-5);
  const round=gun.getObjectByName('HCRound');
  const rotors=[0,1,2].map(i=>gun.getObjectByName('HCSpin'+i));
  const orientations=rotors.map(n=>n.quaternion.clone());
  const radial=rotors.map(n=>{
    assert.equal(n.parent,gun);
    const r=n.position.clone().sub(round.position).normalize();
    close(v(0,0,1).applyQuaternion(n.quaternion).cross(r.clone().negate()),v(1));
    return r;
  });
  pose(rig,{launcher:'installed'},{},1.025);
  rotors.forEach((n,i)=>{
    assert.ok(Math.abs(radial[i].dot(radial[(i+1)%3])+.5)<1e-5);
    assert.ok(!n.quaternion.equals(orientations[i]));
  });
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
const pads=rig=>rig.jaws.map((jaw,i)=>jaw.localToWorld(v(.10,i?.016:-.016)));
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
test('before insertion the pads and held unit show the measured gap to the pin',async()=>{
  const rig=await makeRig(),head=modules['./techCore'].createTechCore('red');
  const tip=[14.025133014765629,7.237913063068916,1.0971181916424488];
  const r={...armRobot,arm_tip:tip,unit_pickup:{stage:'carrying',held:true}};
  const f=sample(assembly(liftPose,{inserted:0,core_units:0,blocked_reason:'arm_out_of_reach'}),r);
  rig.root.parent.position.set(13.520378072130391-14,.5774207126258625,6.776452544842344-7.5);
  rig.root.parent.rotation.y=-1.0658858522904933;
  head.update(f,null,1);
  const target=head.unit.localToWorld(v(.075));
  const measured=v(tip[0]-14,tip[2],tip[1]-7.5);
  assert.ok(Math.abs(target.distanceTo(measured)-.1334152937719719)<1e-6);
  const next={...r,arm_tip:[target.x+14,target.z+7.5,target.y]};
  const arrived=sample(assembly(liftPose,{inserted:0,core_units:0}),next);
  for(const t of [0,.5,1]){
    poseHeavyFrame(rig,arrived,f,next,r,t,0,0,false,{red:head.unit});
    assert.equal(rig.held.visible,true);
    const [a,b]=pads(rig);
    close(a.lerp(b,.5),measured.clone().lerp(target,t));
    checkContact(rig,rig.held);
  }
  head.dispose();
});
test('both recorded level two stops keep the rigid jaws on the waist through insertion and lift',async()=>{
  // Same chassis samples as player_level_two_from_both_recorded_stops in Rust.
  for(const [team,x,y,z,q] of [
    ['red',13.520378072130391,6.776452544842344,.5774207126258625,
      [.005753931881655777,-.0202776054992918,-.507863533432572,-.8611796226063986]],
    ['blue',14.64972901286156,8.158874385707293,.5774221029136727,
      [-.021422919715666087,-.004687441007408518,.9873801604684412,-.15684229378893128]]
  ]){
    const rig=await makeRig(team),head=modules['./techCore'].createTechCore(team);
    const r={...armRobot,team,id:team+'-1',last_raw_zones:[team+'_assembly']};
    rig.root.parent.position.set(x-field.width/2,z,y-field.height/2);
    rig.root.parent.quaternion.set(-q[0],-q[2],-q[1],q[3]).normalize();
    for(let mm=0;mm<=200;mm++){
      const core=assembly(liftPose,{inserted:Math.min(mm,100)/1000,lifted:Math.max(0,mm-100)/1000});
      const f=sample(core,r);
      f.assemblies[team]=core;
      head.update(f,null,1);
      poseHeavyFrame(rig,f,null,r,r,1,0,0,false,{[team]:head.unit});
      checkContact(rig,head.unit);
    }
    head.dispose();
  }
});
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
    const {instance,opening,axis}=require('../config/resource_units_2027.json')[team][0];
    const unit={instance:String(instance),bore:opening,axis,feed:hub.pick_dir,available:true};
    const r={...armRobot,team,arm_mode:'pick',x:team==='red'?1.22:26.78,y:opening[1],z:.03,
      heading:team==='red'?Math.PI:0,arm_joints:[0,0,0,0,0,0,0],
      unit_pickup:{stage:'gripping',instance:unit.instance,point:opening,direction:hub.pick_dir,held:false}};
    const f=sample(assembly(liftPose,{stage:'idle'}),r);
    f.teams[team]={resource_units:[unit]};
    rig.root.parent.position.set(r.x-14+.025,.03,r.y-7.5-.035);
    rig.root.parent.rotation.y=-r.heading+.12;
    poseHeavyFrame(rig,f,null,r,r,1,0,0,false);
    const [a,b]=pads(rig);
    const [x,y,z]=opening.map((p,i)=>p+.075*axis[i]);
    close(a.lerp(b,.5),v(x-14,z,y-7.5));
  }
});
