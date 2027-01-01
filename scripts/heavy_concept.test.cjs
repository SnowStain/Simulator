const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),ts=require('typescript');
const T=require(path.join(path.dirname(require.resolve('three')),'three.module.js'));
const {GLTFLoader}=require('three/examples/jsm/loaders/GLTFLoader.js');
const modules={three:T,'./rm26Assets.json':{default:require('../frontend/src/rm26Assets.json')},'./speedModule.json':{default:require('../frontend/src/speedModule.json')}};
modules['./taurusNational.json']={default:require('../frontend/src/taurusNational.json')};
for(const name of ['terrain','teamMaterials','rigidMeshes','matchBatches','lightStrips','techCoreGeometry','techCore','heavyFeed','feedLight','lobSight','heavyCamera','heavyConcept','stockGripper','sm11','heavySpeedModule']){
  const context={exports:{},require:id=>modules[id]??require(id)};
  const source=fs.readFileSync(path.join(__dirname,'../frontend/src',name+'.ts'),'utf8');
  vm.runInNewContext(ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,context);
  modules['./'+name]=context.exports;
}
const {HEAVY_CONCEPT,bindHeavyConcept,poseHeavyFrame,previewHeavy,heavyUnit,demoCore}=modules['./heavyConcept'];
test('free arm travel accelerates, brakes and holds on pause across frame rates',()=>{
  for(const dual of [false,true])for(const fps of [30,60,120]){
    const drive=modules['./heavyConcept'].armServo(dual);
    const home=Array(dual?7:6).fill(0),target=home.slice();
    target[0]=Math.PI/2;
    drive(home,0,false);
    let last=0,velocity=0;
    for(let i=1;i<=fps;i++){
      const q=drive(target,i/fps,true),speed=(q[0]-last)*fps;
      assert.ok(Number.isFinite(speed)&&Math.abs(speed)<=.75*Math.PI/.32+1e-6);
      assert.ok(Math.abs(speed-velocity)*fps<=3*Math.PI/.32**2+1e-6);
      assert.equal(drive(target,i/fps,true)[0],q[0]);
      last=q[0];velocity=speed;
    }
    assert.ok(Math.abs(last-target[0])<1e-6&&Math.abs(velocity)<1e-6);
    assert.equal(drive(home,0,true)[0],0);
  }
});
test('pin acquisition and reversal respect joint limits at every display rate',()=>{
  for(const dual of [false,true])for(const fps of [30,60,120]){
    const drive=modules['./heavyConcept'].armServo(dual);
    const q=Array(dual?7:6).fill(0);
    drive(q,0,false);
    let last=0,v=0;
    for(let i=1;i<=2*fps;i++){
      q[0]=i<fps/4?1.4:-1.2;
      const x=drive(q,i/fps,true,true)[0],next=(x-last)*fps;
      assert.ok(Math.abs(next)<=.75*Math.PI/.32+1e-6);
      assert.ok(Math.abs(next-v)*fps<=3*Math.PI/.32**2+1e-6);
      last=x;v=next;
    }
    assert.ok(Math.abs(last+1.2)<1e-6);
  }
});
async function load(url){
  const b=fs.readFileSync(path.join(__dirname,'../frontend/public',url));
  return (await new GLTFLoader().parseAsync(b.buffer.slice(b.byteOffset,b.byteOffset+b.byteLength),'')).scene;
}
test('H01 roll plate seats on the motor and both cheeks throughout roll',async()=>{
  const asset=await load(HEAVY_CONCEPT);
  assert.ok(asset.getObjectByName('HCRollPlate')?.isMesh);
  const {forearm}=bindHeavyConcept(asset,heavyUnit());
  const input=forearm.getObjectByName('HCInputRoll'),plate=input.getObjectByName('HCRollPlate');
  const meshes=node=>node.children.filter(o=>o.isMesh&&o!==plate);
  assert.equal(plate.parent,input);
  for(let i=0;i<=36;i++){
    input.rotation.x=i*Math.PI/18;
    input.updateWorldMatrix(true,true);
    for(const side of [-1,1]){
      for(const [sign,z,parts] of [[-1,.016,meshes(input)],[-1,.022,meshes(input)],[1,.043,meshes(input)]]){
        const direction=new T.Vector3(sign,0,0).transformDirection(input.matrixWorld);
        const ray=new T.Raycaster(input.localToWorld(new T.Vector3(.006,0,side*z)),direction);
        const seat=ray.intersectObjects(parts,false)[0];
        const face=new T.Raycaster(ray.ray.at(.01,new T.Vector3()),direction.clone().negate()).intersectObject(plate)[0];
        assert.ok(face.point.distanceTo(seat.point)<.0001);
      }
    }
  }
});
test('cached ground model URLs identify the shipped rigs',()=>{
  const {robotAssetUrl}=modules['./heavyConcept'];
  const {models,builtin_skins}=require('../player/catalog.json')['drive/models'];
  const all=[...Object.values(models),...builtin_skins,...Object.values(require('../config/rules.json').robot_designs)];
  for(const url of new Set(all.filter(m=>m.role!=='aerial').map(m=>m.asset))){
    const data=fs.readFileSync(path.join(__dirname,'../frontend/public',url));
    const revision=require('node:crypto').createHash('sha256').update(data).digest('hex').slice(0,12);
    assert.equal(robotAssetUrl(url),url+'?v='+revision);
  }
});
const source=load(HEAVY_CONCEPT);
test('H01 shares opaque optics hardware while the glass and moving members stay independent',async()=>{
  const scene=new T.Scene(),lens=new T.Frustum().setFromProjectionMatrix(new T.OrthographicCamera(-2,2,2,-2,.1,8).projectionMatrix);
  const asset=modules['./teamMaterials'].cloneForTeam(await source,'red');
  bindHeavyConcept(asset,heavyUnit(),modules['./rigidMeshes'].batchStaticStructure);
  const move=modules['./lobSight'].bindLobSight(asset,true);
  asset.position.z=-4;scene.add(asset);
  const restore=modules['./matchBatches'].batchMobileHardware(scene,lens,new Set(),true,1024);
  const glass=asset.getObjectByName('SightFrontGlass'),frame=asset.getObjectByName('SightCellFrame');
  assert.equal(glass.layers.mask,1);
  const group=scene.children.find(x=>x.parts?.some(p=>p.mesh===frame));
  assert.ok(group);
  const i=group.parts.findIndex(p=>p.mesh===frame);
  assert.ok(group.parts.some(p=>p.mesh.name==='PitchYokeFrame'));
  const shader={...T.ShaderLib.standard,uniforms:{}};
  group.material.onBeforeCompile(shader);
  for(const progress of [0,.93,1,0]){
    move(progress);scene.updateMatrixWorld(true);
    assert.deepEqual([...shader.uniforms.uHardware.value.slice(i*16,i*16+16)],frame.matrixWorld.elements.map(Math.fround));
  }
  frame.parent.visible=false;scene.updateMatrixWorld(true);
  assert.equal(group.parts[i].shown,false);
  frame.parent.visible=true;scene.updateMatrixWorld(true);
  assert.equal(group.parts[i].shown,true);
  restore();assert.equal(frame.layers.mask,1);
});
async function makeRig(team='red'){
  const robot=await source;
  const asset=modules['./teamMaterials'].cloneForTeam(modules['./rigidMeshes'].batchRigidMeshes(robot),team);
  return bindHeavyConcept(asset,heavyUnit());
}
const v=(x=0,y=0,z=0)=>new T.Vector3(x,y,z);
const close=(a,b)=>assert.ok(a.distanceTo(b)<1e-5,JSON.stringify({actual:a,expected:b}));
const visibleUnits=rig=>[...rig.cargo,rig.held].filter(x=>x.visible).length;
test('both front seats on each heavy have a real post inside the open end, clear of the blind cap',async()=>{
  for(const [asset,x,y,z] of [[HEAVY_CONCEPT,.225,.342,.22],[modules['./heavyConcept'].HEAVY_DUAL,.198,.356,.108]]){
    const root=await load(asset);
    root.updateMatrixWorld(true);
    const fixed=root.getObjectByName('Chassis').children.filter(o=>o.isMesh);
    for(const sign of [-1,1]){
      const at=v(x,y,z*sign);
      const surface=(offset,dir)=>new T.Raycaster(at.clone().add(offset),dir,0,.13).intersectObjects(fixed,false)[0]?.point;
      for(let i=0;i<8;i++){
        const a=i*Math.PI/4,d=v(Math.cos(a),0,Math.sin(a));
        const top=r=>surface(d.clone().multiplyScalar(r).add(v(0,.11)),v(0,-1))?.y-y;
        assert.ok(Math.abs(top(.03))<.0001,'bearing face');
        const tapered=asset===HEAVY_CONCEPT;
        assert.ok(Math.abs(top(tapered?.005:.0135)-.098)<.001,'tip below the 100 mm blind end');
        for(const h of [.01,.05,.09]){
          const p=surface(d.clone().multiplyScalar(.026).add(v(0,h)),d.clone().negate());
          const r=p?.distanceTo(at.clone().add(v(0,h)));
          const radius=.018-(tapered?Math.max(0,h-.024)*.1:0);
          assert.ok(r>radius-.001&&r<radius+.0001,JSON.stringify({asset,sign,i,h,r}));
        }
      }
    }
  }
});
const court={width:28,height:15,terrain:[],field_geometry:{fixtures:[
  {kind:'workbench',team:'red',point:[.425,12.825],yaw:0,size_m:[.75,.45],top_m:.4},
  {kind:'workbench',team:'blue',point:[27.575,2.175],yaw:Math.PI,size_m:[.75,.45],top_m:.4}
]}};
function pose(rig,overrides={},core={},time=0){
  const r={model_slot:2711,team:'red',alive:true,x:0,y:0,z:0,heading:0,aim:0,pitch:0,ammo:2,
    launcher:'locked',carried_units:0,arm_mode:'stow',muzzle_height_m:.64,muzzle_reach_m:.3,...overrides};
  const frame={time,court,assemblies:{[r.team]:core}};
  poseHeavyFrame(rig,frame,null,r,r,1,r.heading-r.aim,r.pitch,false);
}

test('H01 bolts all four VT03 ears to the moving deck and the linkage to the fixed latch ring',async()=>{
  const end=(await source).getObjectByName('HCEndPitch').clone();
  end.position.setScalar(0);end.quaternion.identity();end.updateMatrixWorld(true);
  const qc=end.getObjectByName('HCConnector'),vt=end.getObjectByName('VT03');
  assert.equal(vt.parent.name,'HCCameraDeck');
  assert.equal(vt.parent.parent.parent,qc);
  const eye=vt.getObjectByName('OpticalCenter');
  assert.equal(eye.parent,vt);
  close(eye.getWorldPosition(v()),v(.113,.063,0));
  const fixed=qc.children.filter(o=>o.isMesh);
  const platform=vt.children.filter(o=>o.isMesh);
  // One fixed case on +Z. The opposite side is a passive bearing.
  const drive=qc.getObjectByName('HCCameraServo');
  const axis=drive.getWorldPosition(v());
  for(const side of [-1,1]){
    const probe=new T.Raycaster(axis.clone().add(v(0,-.0055,side*.080)),v(0,0,-side),0,.026);
    const cap=probe.intersectObjects(fixed,false)[0];
    if(side>0)assert.ok(cap&&Math.abs(cap.point.z-.0696)<.0008);
    else assert.equal(cap,undefined);
  }
  // Fig 3-40 through-hole pattern, referred to the unchanged optical origin.
  for(const [x,z] of [[.053603,.02525],[.103603,.02725]])for(const s of [-1,1]){
    const ray=new T.Raycaster(v(x,.060,s*z),v(0,-1,0));
    const head=ray.intersectObjects(platform,false)[0];
    assert.ok(head&&Math.abs(head.point.y-.05345)<.0008);
    // Probe the deck beside the screw.
    const underside=new T.Raycaster(v(x,.041,s*(z+.003)),v(0,1,0));
    const support=underside.intersectObjects(platform,false)[0];
    assert.ok(support&&Math.abs(support.point.y-.04505)<.0008);
  }
  for(const s of [-1,1]){
    const bolt=new T.Raycaster(v(.079,.035,s*.024),v(1),0,.009).intersectObjects(fixed,false)[0];
    assert.ok(bolt&&Math.abs(bolt.point.x-(qc.position.x-.03525))<.0008);
  }
  for(let i=0;i<3;i++){
    const a=i*2*Math.PI/3-Math.PI/2;
    close(end.getObjectByName('HCLock'+i).position,v(0,.046*Math.sin(a),.046*Math.cos(a)));
  }
});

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

test('H01 display export keeps all four tyres on the ground at rest',async()=>{
  const rig=await makeRig();
  rig.root.updateMatrixWorld(true);
  assert.equal(rig.wheels.length,4);
  for(const wheel of rig.wheels){
    const y=new T.Box3().setFromObject(wheel,true).min.y;
    assert.ok(Math.abs(y)<1e-6, wheel.name+' contact height '+y);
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

test('the six H01 axes keep their fixed lengths and joint rates throughout the ore preview',async()=>{
  const rig=await makeRig(),core=demoCore();
  const node=name=>rig.root.getObjectByName(name);
  const axes=['HCYaw','HCRootPitch','HCEndPitch','HCInputRoll','HCWristPitch','HCWristRoll'].map(node);
  const lengths=[.105,.30,.208,.26,.035],limits=[8,100*Math.PI/30,10,12,12,15];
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
  const solution=modules['./heavyConcept'].solveHeavyArm(v(2,.39647455,0),new T.Quaternion());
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
  assert.ok(entry.distanceTo(v(0,0,.085))<.0051);
  pose(rig,robot);
  const pitch=rig.root.getObjectByName('HCWristPitch').rotation.z;
  assert.ok(Math.abs(Math.abs(pitch)-T.MathUtils.degToRad(100))<1e-8);
  const residual=rig.held.localToWorld(v()).distanceTo(origin);
  assert.ok(residual<.00003);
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

test('both saddles and the parked launcher fit inside all four tabletops',async()=>{
  for(const map of [require('../config/rules.json').maps.rmuc2027,require('../config/rmul2027.json')]){
    for(const team of ['red','blue']){
      const rig=await makeRig(team),bench=[...map.obstacles,...map.terrain].find(o=>o.id===team+'_workbench');
      const saddles=rig.root.children.filter(c=>c.children.some(x=>x.material?.name==='HeavySaddle'));
      assert.equal(saddles.length,2);
      const r={team,model_slot:2711,alive:true,launcher:'locked',arm_mode:'stow',carried_units:0,ammo:0};
      rig.root.parent.rotation.y=.63;
      for(const progress of [0,.5,1]){
        r.launcher=progress===1?'installed':progress?'installing':'locked';
        r.launcher_progress=progress;
        poseHeavyFrame(rig,{court:map,time:progress*9},null,r,r,1,0,0,false);
        rig.root.updateWorldMatrix(true,true);
        for(const part of progress===1?saddles:[...saddles,rig.launcher]){
          const box=new T.Box3().setFromObject(part,true);
          for(const a of [box.min,box.max])for(const b of [box.min,box.max]){
            const x=a.x+map.width/2-bench.x,y=b.z+map.height/2-bench.y;
            assert.ok(x>=0&&x<=bench.w&&y>=0&&y<=bench.h);
            if(bench.polygon)assert.ok(Math.min(x,bench.w-x)+Math.min(y,bench.h-y)>=.05);
          }
        }
      }
    }
  }
});

test('H01 holds both interfaces stationary through lock travel on a rocking chassis',async()=>{
  for(const team of ['red','blue']){
    const rig=await makeRig(team),body=rig.root.parent,qc=rig.root.getObjectByName('HCConnector');
    const seats=rig.root.children.filter(c=>c.children.some(x=>x.material?.name==='HeavySaddle'));
    const sign=team==='red'?1:-1;
    body.position.set(-12.78*sign,.04,5.325*sign);
    const robot=p=>({team,model_slot:2711,alive:true,arm_mode:'stow',carried_units:0,ammo:0,
      launcher:'installing',launcher_progress:p});
    for(const [start,end,index,part] of [[250,340,0,rig.forearm],[680,770,1,rig.launcher]]){
      let fixed;
      for(let i=start-10;i<=end;i++){
        body.rotation.set(.1*Math.cos(i/13),team==='red'?Math.PI:0,.03*Math.sin(i/8));
        const time=i*.009;
        poseHeavyFrame(rig,{court,time},{court,time:time-.009},robot(i/1000),robot((i-1)/1000),1,0,0,false);
        if(i<start)continue;
        fixed??=seats[index].getWorldPosition(v());
        for(const node of [part,qc]){
          close(node.getWorldPosition(v()),fixed);
          assert.ok(node.getWorldQuaternion(new T.Quaternion()).angleTo(seats[index].getWorldQuaternion(new T.Quaternion()))<1e-5);
        }
      }
    }
  }
});

test('H01 refuses release and pickup when the coupling is off its seat',async()=>{
  const rig=await makeRig(),qc=rig.root.getObjectByName('HCConnector'),lock=rig.root.getObjectByName('HCLock0');
  for(const p of [.32,.75]){
    for(const fault of [qc.position,qc.rotation]){
      const x=fault.x;
      fault.x+=.002;
      pose(rig,{launcher:'installing',launcher_progress:p});
      assert.ok(Math.abs(lock.position.length()-(p===.32?.046:.056))<1e-6);
      close(rig.forearm.getWorldPosition(v()),p===.32?qc.getWorldPosition(v()):v(-13.24,.54,5.4375));
      close(rig.launcher.getWorldPosition(v()),v(-13.24,.54,5.2125));
      fault.x=x;
    }
  }
});

test('single arm stays on its saddle during a pause and the head travels during initialization',async()=>{
  const rig=await makeRig(),body=rig.root.parent;
  const frame={court,time:10,robot_models:require('../config/rules.json').robot_designs};
  const show=(launcher,launcher_progress)=>{
    const r={team:'red',model_slot:2711,alive:true,arm_mode:'stow',carried_units:0,ammo:0,launcher,launcher_progress};
    poseHeavyFrame(rig,frame,null,r,r,1,0,0,false);
  };
  show('locked',1/3);
  const parked=rig.forearm.getWorldPosition(v());
  body.position.x+=2;
  show('locked',1/3);
  close(rig.forearm.getWorldPosition(v()),parked);
  close(rig.root.position,v());
  show('installing',2/3);
  const mounted=rig.launcher.getWorldPosition(v());
  body.position.x+=2;
  show('installing',.8);
  close(rig.launcher.getWorldPosition(v()),mounted.add(v(2,0,0)));
  close(rig.forearm.getWorldPosition(v()),parked);
});

test('single arm slides continuously between 10 Hz workbench updates',async()=>{
  const rig=await makeRig(),rules=require('../config/rules.json');
  const frame=tick=>({court:rules.maps.rmuc2027,time:tick*.05,dt:.05,tick,robot_models:rules.robot_designs});
  const robot=tick=>({team:'red',model_slot:2711,alive:true,arm_mode:'stow',carried_units:0,ammo:0,
    launcher:'installing',launcher_progress:Math.ceil(tick/2)/120});
  rig.root.parent.position.set(-12.78,.04,5.325);
  rig.root.parent.rotation.y=Math.PI;
  let last;
  for(let tick=99;tick<=104;tick++)for(let j=1;j<=3;j++){
    poseHeavyFrame(rig,frame(tick),frame(tick-1),robot(tick),robot(tick-1),j/3,0,0,false);
    const point=rig.root.getWorldPosition(v());
    // The 225 mm slide now occupies 4 * .14 / .68 seconds of the head stage.
    if(last)assert.ok(point.distanceTo(last)>.002&&point.distanceTo(last)<.009,String(point.distanceTo(last)));
    last=point;
  }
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

test('both heavy rigs have a continuous open sleeve from fork tips to detector',async()=>{
  for(const url of [HEAVY_CONCEPT,modules['./heavyConcept'].HEAVY_DUAL]){
    const gun=(await load(url)).getObjectByName('HCLauncher');
    gun.removeFromParent();
    gun.position.setScalar(0);
    gun.quaternion.identity();
    gun.updateMatrixWorld(true);
    // Probe both broadened shoulders of all six stationary plates, excluding the tyres.
    const fixed=gun.children.filter(n=>n.isMesh);
    for(let j=0;j<3;j++){
      const wheel=gun.getObjectByName('HCSpin'+j);
      for(const side of [-1,1])for(const x of [-.016,.016]){
        const start=wheel.localToWorld(v(x,.014,side*.015));
        const dir=v(0,0,side).transformDirection(wheel.matrixWorld);
        // The assembled motor end puts the two 4 mm cheeks at ±23.6 mm.
        const inner=new T.Raycaster(start,dir,0,.014).intersectObjects(fixed,false)[0];
        const outside=wheel.localToWorld(v(x,.014,side*.031));
        const outer=new T.Raycaster(outside,dir.clone().negate(),0,.008).intersectObjects(fixed,false)[0];
        assert.ok(inner&&outer,JSON.stringify({url,j,side,x}));
        assert.ok(Math.abs(.015+inner.distance-.0236)<.0001,'inner plate datum');
        assert.ok(Math.abs(outer.point.distanceTo(inner.point)-.004)<.0001,'plate thickness');
      }
    }
    for(let mm=49.5;mm<137;mm++){
      for(let i=0;i<3;i++){
        const a=(2*i+1)*Math.PI/3;
        const ray=new T.Raycaster(v(mm/1000),v(0,Math.cos(a),Math.sin(a)));
        const hit=ray.intersectObjects(fixed,false)[0];
        assert.ok(hit && hit.distance>.02125 && hit.distance<.027,JSON.stringify({url,mm,i,bore:hit?.distance}));
      }
    }
    for(let mm=137.5;mm<185;mm++){
      for(let i=0;i<6;i++){
        const a=i*Math.PI/3;
        const ray=new T.Raycaster(v(mm/1000),v(0,Math.cos(a),Math.sin(a)));
        const hit=ray.intersectObject(gun)[0];
        assert.ok(hit && hit.distance>.02125 && hit.distance<.027,JSON.stringify({url,mm,i,bore:hit?.distance}));
      }
    }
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
    const root=Math.min(155*Math.PI/180,120*Math.PI/180+pitch);
    const arm=v(Math.cos(aim)*Math.cos(root),Math.sin(root),Math.sin(aim)*Math.cos(root));
    close(rig.launcher.localToWorld(v(.304)),v(-.006925217205,.39647455).addScaledVector(arm,.3).addScaledVector(dir,.422));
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
  return {court:field,time:0,robots:[r],teams:{red:{}},assemblies:{red:core,blue:assembly(idle,{stage:'idle',core_units:0,inserted:0})}};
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
test('level 3 explicit arm orders keep the seated grip during interpolation',async()=>{
  const rig=await makeRig(),head=modules['./techCore'].createTechCore('red');
  const r={...armRobot,arm_mode:'manual'};
  const sampleAt=flipped=>sample(assembly(liftPose,{difficulty:3,lifted:.1,flipped,
    requirements:{tip_tolerance_m:.015},cores:[{alignment:{position_error_m:0}}]}),r);
  const old=sampleAt(18),next=sampleAt(27);
  rig.root.parent.position.set(13.482540508546094-14,.551800030308546,6.992325559926785-7.5);
  rig.root.parent.quaternion.set(-.031670737946457334,-.37748333360941816,.0337341448436508,.9248596134964026).normalize();
  for(const t of [0,.5,1]){
    head.update(next,old,t);
    poseHeavyFrame(rig,next,old,r,r,t,0,0,false,{red:head.unit});
    checkContact(rig,head.unit);
  }
  head.dispose();
});
test('a seated H01 keeps the pin during the one-tick P error and releases before driving away',async()=>{
  const rig=await makeRig(),head=modules['./techCore'].createTechCore('red');
  const manual={...armRobot,arm_mode:'manual'};
  const at=(time,error,done=false)=>({...sample(assembly(liftPose,{difficulty:3,lifted:.1,
    stage:done?'complete':'inserting',repeat_cooldown_s:done?5-time+.2:0,
    requirements:{tip_tolerance_m:.015},cores:[{alignment:{position_error_m:error}}]}),manual),time});
  for(const hz of [30,60,120]){
    const chassis=rig.root.parent;
    chassis.position.set(13.482540508546094-14,.551800030308546,6.992325559926785-7.5);
    chassis.quaternion.set(-.031670737946457334,-.37748333360941816,.0337341448436508,.9248596134964026).normalize();
    let previous=null,last=null;
    for(let i=0;i<=hz;i++){
      const time=i/hz,done=time>.2;
      // The sample at the start of each 9 degree P stroke reports 28 mm.
      const frame=at(time,time>.04&&time<.16 ? .028 : 0,done);
      const r=done?{...manual,arm_mode:'stow'}:manual;
      if(done)chassis.position.x-=1/hz;
      head.update(frame,previous,1);
      poseHeavyFrame(rig,frame,previous,r,manual,1,0,0,false,{red:head.unit});
      if(!done)checkContact(rig,head.unit);
      const [a,b]=pads(rig),local=chassis.worldToLocal(a.lerp(b,.5));
      if(last&&time<=.26)close(local,last);
      if(last&&done)assert.ok(local.distanceTo(last)*hz<3.5,'release jump at '+time);
      previous=frame;last=local;
    }
  }
  head.dispose();
});
test('a stopped H01 stays folded while aiming past the resetting housing',async()=>{
  const rig=await makeRig(),head=modules['./techCore'].createTechCore('red');
  const r={...armRobot,arm_mode:'stow'};
  const frame=sample(assembly(liftPose,{stage:'complete',repeat_cooldown_s:2.1}),r);
  const chassis=rig.root.parent,elbow=rig.root.getObjectByName('HCEndPitch');
  // Pin centre in the chassis frame during the discharge stroke.
  head.unit.position.set(.551-.075,.407,-.855);
  const aim=1.3,pitch=.08;
  poseHeavyFrame(rig,frame,null,r,r,1,aim,pitch,false,{red:head.unit});
  const [a,b]=pads(rig),centre=chassis.worldToLocal(a.lerp(b,.5));
  assert.ok(Math.hypot(centre.x,centre.z)<.45);
  assert.ok(Math.abs(rig.shoulder.rotation.z+elbow.rotation.z-pitch)<1e-6);
  assert.ok(Math.abs(rig.yaw.rotation.y-aim)<1e-6);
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

test('H01 magazine, disk, chain and chamber draw from the same remaining stock',async()=>{
  const rig=await makeRig(),beads=rig.root.getObjectByName('HCFeedRounds');
  const round=rig.root.getObjectByName('HCRound'),m=new T.Matrix4();
  const {hopperRounds,H01_HOPPER:h,H01_ROUND_RADIUS:r}=modules['./heavyFeed'];
  assert.equal(2*r,.042);
  assert.ok(beads.isInstancedMesh&&beads.geometry.index.count/3<=288);
  // The empty feed must already expose the same shader inputs as a full one.
  const colors=beads.instanceColor;
  assert.equal(beads.count,0);
  assert.equal(colors?.count,beads.instanceMatrix.count);
  assert.equal(beads.geometry,round.children[0].geometry);
  assert.equal(beads.material,round.children[0].material);
  assert.ok(beads.material.transparent&&beads.material.opacity>0&&beads.material.opacity<1);
  const map=beads.material.normalMap;
  assert.ok(map.generateMipmaps&&map.image.data.some((v,i)=>i%4===0&&v<110));
  for(const launcher of ['locked','installed'])for(const ammo of [0,1,2,10,30,50,100,0]){
    for(const age of [.01,.1,.15,1]){
      pose(rig,{launcher,ammo,last_shot_time:1},{},1+age);
      assert.equal(beads.instanceColor,colors);
      const displayed=beads.count+Number(round.visible);
      if(ammo<=30)assert.equal(displayed,ammo);
      else assert.ok(displayed<=ammo&&displayed>=hopperRounds.length+6);
      let reserve=0;
      for(let i=0;i<beads.count;i++){
        beads.getMatrixAt(i,m);
        const p=v().setFromMatrixPosition(m);
        if(p.x<h.x||p.x>h.x+h.length||p.y<h.y||p.y>.23)continue;
        close(p,hopperRounds[reserve++]);
      }
      if(ammo>=10)assert.ok(reserve>0);
      if(ammo>=50)assert.equal(reserve,hopperRounds.length);
    }
  }
  for(const [i,p] of hopperRounds.entries()){
    const height=p.y-h.y;
    assert.ok(height>=r-1e-6&&Math.abs(p.z)+r<=h.halfWidth&&p.x-r>=h.x&&p.x+r<=h.x+h.length);
    assert.ok(Math.hypot(p.x-modules['./heavyFeed'].H01_PICKUP_X,p.z)>.023);
    if(height>r+.001)assert.equal(hopperRounds.slice(0,i).filter(q=>q.y<p.y-.02&&q.distanceTo(p)<.043).length,2);
  }
  pose(rig,{alive:false,ammo:100});
  assert.equal(beads.count,0);
});

test('H01 feed joins both pitch bearings and keeps white rounds behind the tool face',async()=>{
  const rig=await makeRig(),core=demoCore(),get=name=>rig.root.getObjectByName(name);
  const {feedPoint,feedLengths,H01_ROUND_RADIUS}=modules['./heavyFeed'];
  const axes=['HCYaw','HCRootPitch','HCEndPitch'].map(get);
  const beads=get('HCFeedRounds'),round=get('HCRound'),matrix=new T.Matrix4();
  for(const m of [beads.material,round.children[0].material]){
    assert.equal(m.color.getHex(),0xffffff);
    assert.equal(m.emissive.getHex(),0);
  }
  for(let k=0;k<480;k++){
    const t=k/20;
    previewHeavy(rig,t,true,core);
    rig.root.updateMatrixWorld(true);
    for(let i=0;i<3;i++){
      const end=feedPoint(i,feedLengths[i]).applyMatrix4(axes[i].matrixWorld);
      close(end,i<2?feedPoint(i+1,0).applyMatrix4(axes[i+1].matrixWorld):get('HCConnector').getWorldPosition(v()));
    }
    const inlet=get('HCFeedTray').getWorldPosition(v());
    const base=axes[0].getWorldPosition(v());
    assert.ok(Math.hypot(inlet.x-base.x,inlet.z-base.z)<1e-6);
    assert.ok(beads.count>6&&beads.count<=beads.instanceMatrix.count);
    const points=[];
    for(let i=0;i<beads.count;i++){
      beads.getMatrixAt(i,matrix);
      const p=v().setFromMatrixPosition(matrix);
      for(const q of points)assert.ok(p.distanceTo(q)>=2*H01_ROUND_RADIUS-1e-6,'round overlap at '+t);
      points.push(p);
    }
    if(t<20)assert.ok(get('HCConnector').worldToLocal(points[6].applyMatrix4(beads.matrixWorld)).x<-H01_ROUND_RADIUS);
  }
});

test('H01 keeps both seats fixed and closes three radial jaws only at coaxial contact',async()=>{
  const rig=await makeRig(),core=demoCore(),qc=rig.root.getObjectByName('HCConnector');
  const eye=qc.getObjectByName('OpticalCenter');
  const deck=qc.getObjectByName('HCCameraDeck'),front=qc.getObjectByName('HCCameraFollower');
  const servo=qc.getObjectByName('HCCameraServo');
  assert.equal(deck.parent,servo);
  assert.equal(servo.parent,qc.getObjectByName('CameraRoll'));
  assert.equal(front.parent,servo.parent);
  assert.equal(qc.getObjectsByProperty('name','HCCameraServo').length,1);
  const locks=[0,1,2].map(i=>rig.root.getObjectByName('HCLock'+i));
  assert.equal(rig.root.getObjectByName('HCLock3'),undefined);
  for(let k=0;k<=600;k++){
    const t=k/600;
    previewHeavy(rig,14+6*t,true,core);
    const end=qc.getWorldPosition(v());
    const lens=qc.worldToLocal(eye.getWorldPosition(v()));
    assert.equal(servo.rotation.z,front.rotation.z);
    assert.equal(deck.rotation.z,-servo.rotation.z);
    if(t<=.43)close(lens,v(-.005,.063,0));
    if(t>=.57)close(lens,v(.003,.119,0));
    if(k===300)close(lens,v(.055-.140/Math.sqrt(5),.083+.020/Math.sqrt(5),0));
    // The passenger pivot and its pin must agree even halfway through
    // the arc, and the lens must remain level in the tool frame.
    close(front.localToWorld(v(-.060,-.020,0)),deck.localToWorld(v(.024,.024,0)));
    close(v(1).transformDirection(eye.matrixWorld),v(1).transformDirection(qc.matrixWorld));
    if(t>=.33&&t<1)close(rig.forearm.getWorldPosition(v()),v(.42,.54,-.1125));
    if(t<=.76)close(rig.launcher.getWorldPosition(v()),v(.42,.54,.1125));
    if((t>=.27&&t<=.33)||(t>=.69&&t<=.76)){
      const z=t<.5?-.1125:.1125;
      close(end,v(.42,.54,z));
      close(qc.getWorldDirection(v()),v(0,0,1));
      assert.ok(Math.abs(rig.root.position.z-z)<1e-6);
    }
    for(let i=0;i<3;i++)assert.ok(Math.abs(locks[i].position.angleTo(locks[(i+1)%3].position)-2*Math.PI/3)<1e-6);
    if(t>=.39&&t<=.62)assert.ok(end.x<.36);
  }
  core.dispose();
});

test('H01 seats the connector before lock travel, detector sweep and three-wheel run-up',async()=>{
  const asset=modules['./teamMaterials'].cloneForTeam(await source,'red');
  const rig=bindHeavyConcept(asset,heavyUnit());
  const display=modules['./teamMaterials'].detectorLevel(asset);
  const locks=[0,1,2].map(i=>asset.getObjectByName('HCLock'+i));
  const wheels=[0,1,2].map(i=>asset.getObjectByName('HCSpin'+i));
  const rest=wheels.map(w=>w.quaternion.clone());
  const step=p=>pose(rig,{launcher:'installing',launcher_progress:p}, {},p*9);
  for(const p of [.69,.725,.76]){
    step(p);
    close(rig.launcher.getWorldPosition(v()),asset.getObjectByName('HCConnector').getWorldPosition(v()));
    for(const lock of locks)assert.ok(Math.abs(lock.position.length()-(p===.69?.056:p===.76?.046:.051))<1e-6);
    assert.equal(display.value,0);
  }
  step(.82);
  assert.equal(display.value,1);
  wheels.forEach((w,i)=>assert.ok(w.quaternion.angleTo(rest[i])<1e-6));
  for(let k=83;k<=96;k++)step(k/100);
  assert.equal(display.value,0);
  wheels.forEach((w,i)=>assert.ok(w.quaternion.angleTo(rest[i])>.01));
  pose(rig,{launcher:'locked'}, {},9);
  wheels.forEach((w,i)=>assert.ok(w.quaternion.angleTo(rest[i])<1e-6));
});
test('H01 rear DM8009P housings share the fixed chassis mesh around both crank axes',async()=>{
  const asset=await load(HEAVY_CONCEPT),frame=asset.getObjectByName('Chassis');
  for(const side of [0,1]){
    const {x,y}=asset.getObjectByName('HCDrive'+side).position;
    const sectors=new Set();
    for(const mesh of frame.children.filter(n=>n.isMesh)){
      const p=mesh.geometry.attributes.position;
      for(let i=0;i<p.count;i++){
        const z=p.getZ(i)*(side?1:-1),dx=p.getX(i)-x,dy=p.getY(i)-y;
        if(z>.113&&z<.149&&Math.abs(Math.hypot(dx,dy)-.049)<.001)
          sectors.add(Math.floor((Math.atan2(dy,dx)+Math.PI)*8/Math.PI)%16);
      }
    }
    assert.equal(sectors.size,16);
  }
});
