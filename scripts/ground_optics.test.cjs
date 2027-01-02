const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path');
const T=require(path.join(path.dirname(require.resolve('three')),'three.module.js'));
const {GLTFLoader}=require('three/examples/jsm/loaders/GLTFLoader.js');
const {bindGroundOptics,groundNear,rideLens,visionObstacles}=require('../frontend/src/groundOptics.ts');
const {bindBalancePitch}=require('../frontend/src/balancePitch.ts');
const {bindBalanceFall}=require('../frontend/src/balanceFall.ts');
const {legRig,poseLegs}=require('../frontend/src/robotRig.ts');
const {bindFoldingOmni}=require('../frontend/src/foldingOmni.ts');
const {tdtOptics,tdtEye}=require('../frontend/src/tdt.ts');
const {sentryFine,sentryTrack}=require('../frontend/src/sentryYaw.ts');
const {bindHeavyConcept,heavyUnit,poseHeavyFrame}=require('../frontend/src/heavyConcept.ts');
const {robot_designs:designs}=require('../config/rules.json');
const v=(...xyz)=>new T.Vector3(...xyz);
async function load(url){
  const loader=new GLTFLoader();
  loader.register(()=>({name:'geometryOnly',loadTexture:async()=>new T.Texture()}));
  const bytes=fs.readFileSync(path.join(__dirname,'../frontend/public',url));
  const {scene}=await loader.parseAsync(Uint8Array.from(bytes).buffer,'');
  return scene;
}
function close(a,b,msg=''){
  assert.ok(a.distanceTo(b)<1e-6,msg+' '+a.toArray()+' vs '+b.toArray());
}
const attitudes=[[0,0,0],[.4,-.7,-.3],[1.64,.65,.14],[-2.8,-3,1.1],[0,0,0]];
test('armour sight follows each dedicated lens joint independently of VT03 and the lob scope',async()=>{
  for(const [slot,name,offset] of [
    [2733,'GunPitch_CAD',v(.1397,.033,-.065)],[2734,'OpticFrame',v(.031,-.001,0)],
    [2735,'OriginAimLens',v()],[2774,'GunPitch',v(.155,-.029,0)],
    ...[2736,2737,2738,2775,2776].map(slot=>[slot,'AimCamera',v()]),
    [2773,'OpticalCenter',v()]
  ]){
    const asset=await load(designs[slot].asset),lens=bindGroundOptics(asset),fold=bindFoldingOmni(asset);
    const node=asset.getObjectByName(name);
    for(const p of [0,.48,1]){
      asset.rotation.set(.21,-.15,.32);
      asset.getObjectByName('Turret').rotation.y=.3;
      asset.getObjectByName('GunPitch').rotation.z=.2;
      fold(p,undefined,undefined,.12);
      const pose=lens.sample(designs[slot],.3,.2);
      rideLens(new T.PerspectiveCamera(),pose,{yaw:2,pitch:.6},true);
      close(pose.vision,node.localToWorld(offset.clone()),String(slot));
      close(pose.visionForward,v(1,0,0).transformDirection(node.matrixWorld));
      close(pose.visionUp,v(0,1,0).transformDirection(node.matrixWorld));
      if(slot!==2773)assert.ok(pose.vision.distanceTo(pose.position)>.01);
    }
  }
});
test('only a visible intervening robot mesh masks the target ray',()=>{
  const box=new T.Mesh(new T.BoxGeometry(1,1,1),new T.MeshBasicMaterial());
  box.position.x=2;box.updateMatrixWorld();
  const target=new T.Group(),plate=new T.Mesh(new T.BoxGeometry(.02,.125,.135),box.material);
  const number=new T.Group();number.name='ArmorNumber_0';
  number.position.x=3.99;plate.position.x=4;
  target.add(number,plate);target.updateMatrixWorld();
  const rigs=new Map([['red-3',box],['blue-4',target]]);
  const blocked=visionObstacles(rigs,'red-3')({vision:v()},14,7.5);
  assert.ok(!blocked([18,7.5,0],'blue-4'));
  assert.ok(blocked([18,7.5,0],'blue-4',p=>p[0]>=18));
  target.add(box);
  assert.ok(blocked([18,7.5,0],'blue-4'));
  target.remove(box);
  rigs.set('red-4',box);
  assert.ok(blocked([18,7.5,0],'blue-4'));
  assert.ok(!blocked([15,7.5,0],'blue-4'));
  box.visible=false;
  assert.ok(!blocked([18,7.5,0],'blue-4'));
});
function check(pose,axis,offset=v()){
  const camera=new T.PerspectiveCamera();
  rideLens(camera,pose);
  close(camera.position,axis.localToWorld(offset),axis.name);
  close(camera.getWorldDirection(v()),v(1,0,0).transformDirection(axis.matrixWorld),'forward');
  close(camera.up,v(0,1,0).transformDirection(axis.matrixWorld),'up');
}
test('305 CAD neck and camera stay on the same rigid body across a fall, rise and backwards seek',async()=>{
  const url='/assets/rm27/balance.glb',asset=await load(url),root=new T.Group();
  root.add(asset);bindBalancePitch(asset);
  const get=n=>asset.getObjectByName(n),lens=bindGroundOptics(asset);
  const wheels=[get('Wheel_0'),get('Wheel_1')],legs=legRig(asset);
  const fall=bindBalanceFall(url,asset,legs,wheels);
  assert.ok(fall);assert.equal(get('BalanceNeck').parent,get('Turret'));
  assert.equal(get('Turret_CAD').parent,get('GunPitch'));
  const frame={time:0,court:{width:28,height:15,terrain:[],floor_slope_deg:0}};
  let old;
  for(const [i,angles] of attitudes.entries()){
    const r={alive:true,powered:i===0||i>2,self_righting:i===3,quaternion:[0,0,0,1]};
    root.position.set(1,.01,2);root.rotation.set(...angles);
    const q=root.quaternion.clone();
    get('Turret').rotation.y=i*.26;get('GunPitch').rotation.z=-.25+.16*i;
    poseLegs(legs,[.2,.2],wheels,.05*i);
    frame.time=i===4?0:i*.05;
    fall(root,{frame,previous:null,generation:'test'},r,old??r,1);
    assert.ok(q.angleTo(root.quaternion)<1e-6);
    assert.equal(get('GunPitch').rotation.z,-.25+.16*i);
    assert.ok(asset.position.length()<1e-8);
    check(lens.sample(r,0,0),get('GunPitch_CAD'),v(.123662,.0475504,0));
    old=r;
  }
});
for(const id of [2773,2774,2775])test('Dual yaw follows, reverses and seeks with a stable bore '+id,async()=>{
  const d=designs[id],asset=await load(d.asset),fold=bindFoldingOmni(asset),optic=bindGroundOptics(asset);
  const get=name=>asset.getObjectByName(name),turret=get('Turret'),head=get('GunPitch');
  const minor=get(id===2774?'TrimYaw':'SmallYaw'),limit=id===2774?.16:Math.PI/18;
  const at=seconds=>sentryTrack(id,seconds/5);
  assert.ok(at(.18).fine>.06);
  assert.ok(at(.74).fine>.1&&at(1.4).fine<.01&&at(1.56).fine<-.05);
  const sample=seconds=>{
    const {yaw,fine}=at(seconds);
    turret.rotation.y=yaw;head.rotation.z=.1;
    fold(0,undefined,undefined,fine);optic.steer(yaw,.1);
    assert.ok(Math.abs(minor.rotation.y)<=limit+1e-9);
    assert.ok(Math.abs(turret.rotation.y+minor.rotation.y-yaw)<1e-8);
    const pose=optic.sample(d,yaw,.1);
    close(pose.direction,v(Math.cos(yaw)*Math.cos(.1),Math.sin(.1),-Math.sin(yaw)*Math.cos(.1)));
    return pose.position.clone();
  };
  const saved=sample(1.56);
  for(let i=0;i<=100;i++)sample(i/20);
  close(saved,sample(1.56));
  const frame=(aim,fine)=>({model_slot:id,heading:0,aim,
    ...id===2773?{a234_trim_yaw:fine}:id===2775?{taurus_trim_yaw:fine}:{tdt_major_yaw:(aim-fine+2*Math.PI)%(2*Math.PI)}});
  const a=frame(2*Math.PI-.04,.1),b=frame(.03,-.06);
  assert.ok(Math.abs(sentryFine(a,b,.5)+.02)<1e-8);
  assert.ok(Math.abs(sentryFine(a,b,.2)-sentryFine(b,a,.8))<1e-8);
  turret.rotation.y=.4;head.rotation.z=0;fold(1,undefined,undefined,.12);
  assert.ok(Math.abs(minor.rotation.y+(id===2773?10:id===2775?0:13)*Math.PI/180)<1e-8);
});
for(const id of [2736,2775])test('Taurus gallery splits moving plate aim and keeps the aft bay on major yaw '+id,async()=>{
  const catalog=require('../player/catalog.json')['drive/models'];
  const {galleryMotion}=require('../frontend/src/player/galleryMotion.ts');
  const {galleryTarget}=require('../frontend/src/player/galleryTarget.ts');
  const {gallerySight}=require('../frontend/src/player/gallerySight.ts');
  const {displayScale}=require('../frontend/src/player/hangarView.ts');
  const {clipsFor}=require('../frontend/src/player/showMotion.ts');
  const {nationalTaurus}=require('../frontend/src/sentryYaw.ts');
  const m={...catalog.models[id]};
  const trim=model=>clipsFor(model).some(c=>c.label==='小轴微调');
  if(id===2736){
    assert.ok(!trim(m));
    m.asset=catalog.builtin_skins.find(s=>s.id==='taurus-national').asset;
  }
  assert.ok(trim(m));
  const asset=require('../frontend/src/customModels.ts').prepareRobotScene(await load(m.asset),m.asset,false);
  const root=new T.Group();root.add(asset);root.scale.setScalar(displayScale);
  const fold=bindFoldingOmni(asset,nationalTaurus(m)),optics=bindGroundOptics(asset);
  const major=asset.getObjectByName('Turret'),bay=asset.getObjectByName('AftBay');
  const minor=asset.getObjectByName(id===2736?'PitchMount':'SmallYaw'),head=asset.getObjectByName('GunPitch');
  assert.equal(bay.parent,major);assert.equal(minor.parent,major);
  const g=galleryMotion(m),s=g.state,sight=gallerySight(0,m),target=galleryTarget(true,m.muzzle_z_m+.035);
  g.inputs.set('mouse2','自瞄');
  let lo=0,hi=0,coarse=0;
  for(let i=0;i<300;i++){
    const old=s.fine;
    g.update('',0,1/60,false);
    major.rotation.y=s.yaw;head.rotation.z=s.pitch;
    fold(0,undefined,undefined,s.fine);optics.steer(s.yaw,s.pitch);
    const lens=optics.sample(sight.robot,s.yaw,s.pitch);
    close(lens.direction,v(Math.cos(s.yaw)*Math.cos(s.pitch),Math.sin(s.pitch),-Math.sin(s.yaw)*Math.cos(s.pitch)));
    assert.ok(Math.abs(minor.rotation.y)<=Math.PI/18+1e-9&&Math.abs(s.fine-old)<=1.5/60+1e-9);
    assert.ok(Math.abs(major.rotation.y+minor.rotation.y-s.yaw)<1e-8);
    lo=Math.min(lo,s.fine);hi=Math.max(hi,s.fine);coarse=Math.max(coarse,Math.abs(major.rotation.y));
    target.root.position.set(s.range*displayScale,0,-s.offset*displayScale);
    target.root.rotation.y=s.heading;
    s.guidance=sight.acquire(lens,target.panels,g);
  }
  assert.ok(lo<0&&hi>0&&coarse>0,JSON.stringify({lo,hi,coarse}));
  g.inputs.clear();const yaw=s.yaw;
  for(let i=0;i<180;i++)g.update('',0,1/60,false);
  assert.equal(s.fine,0);assert.equal(s.yaw,yaw);
  major.rotation.y=.5;fold(1,undefined,undefined,.12);
  assert.equal(minor.rotation.y,0);assert.equal(major.rotation.y,0);
  target.dispose();
});
test('TDT low sight is rigid on major yaw while trim and bore move independently',async()=>{
  const d=designs[2774],asset=await load(d.asset),root=new T.Group();
  root.add(asset);
  const get=n=>asset.getObjectByName(n),optic=bindGroundOptics(asset),fold=bindFoldingOmni(asset);
  const turret=get('Turret'),pitch=get('GunPitch'),aim=.48,major=.25;
  assert.ok(turret.getObjectByName('RearBay')&&turret.getObjectByName('Dome'));
  assert.equal(get('TdtSightYaw').parent,turret);
  const lensOffset=get('VT03').worldToLocal(get('OpticalCenter').getWorldPosition(v()));
  for(const h of [-6,-3.13,-1,0,.7,3.13,6,12])for(const t of [0,.12,.6,1])for(const p of [...d.pitch_limits_rad,0]){
    root.rotation.y=-h;turret.rotation.y=h-aim;pitch.rotation.z=p;
    fold(t,undefined,undefined,major-aim);optic.steer(h-aim,p);
    const r={heading:h,aim,tdt_major_yaw:major,pitch:p,transform_progress:t,muzzle_reach_m:d.muzzle_reach_m};
    const pose=optic.sample(r,h-aim,p),reference=tdtOptics(r);
    check(pose,get('OpticalCenter'));close(pose.position,reference.eye);
    close(pose.direction,reference.direction);close(pose.muzzle,reference.muzzle);
    assert.equal(get('TdtSightPitch').rotation.z,0);
    assert.equal(get('TdtSightYaw').rotation.y,0);
    close(pose.forward,v(1,0,0).transformDirection(turret.matrixWorld));
    check(pose,get('VT03'),lensOffset.clone());
    if(!t){
      // With world yaw held, a full chassis spin must not drag the eye around.
      close(pose.position,tdtEye.clone().applyAxisAngle(v(0,1,0),-major));
      close(v(1,0,0).transformDirection(turret.matrixWorld),v(Math.cos(major),0,Math.sin(major)));
      close(pose.direction,v(Math.cos(aim)*Math.cos(p),Math.sin(p),Math.sin(aim)*Math.cos(p)));
      assert.ok(Math.abs(get('TrimYaw').rotation.y-(major-aim))<1e-8);
    }
  }
});
test('TDT offsets turn about the bearing, including legacy assets and a moving, tilted chassis',async()=>{
  const d=designs[2774],scene=await load(d.asset);
  for(const mode of ['mounted','chassis','missing']){
    const asset=scene.clone(),get=n=>asset.getObjectByName(n),pan=get('TdtSightYaw'),turret=get('Turret');
    if(mode==='chassis')get('Chassis').attach(pan);
    if(mode==='missing')pan.removeFromParent();
    const lens=bindGroundOptics(asset),fold=bindFoldingOmni(asset);
    asset.rotation.set(.1,.32,-.15);
    asset.position.set(-3,.4,1.7);
    const center=turret.getWorldPosition(v()),up=v(0,1,0).applyQuaternion(asset.quaternion);
    const neutral=asset.localToWorld(tdtEye.clone()).sub(center);
    for(const yaw of [0,Math.PI/2,Math.PI,-Math.PI/2,2*Math.PI]){
      const fine=.19,total=yaw+fine;
      turret.rotation.y=total;get('GunPitch').rotation.z=.14;
      fold(0,undefined,undefined,fine);lens.steer(total,.14);
      const pose=lens.sample({},total,.14);
      close(turret.getWorldPosition(v()),center);
      close(pose.position,neutral.clone().applyAxisAngle(up,yaw).add(center));
      close(pose.forward,v(1,0,0).applyAxisAngle(v(0,1,0),yaw).applyQuaternion(asset.quaternion));
    }
  }
});
test('NJUST side VT03 and barrel HIK stay aligned throughout pitch and folding',async()=>{
  const d=designs[2734],asset=await load(d.asset),get=n=>asset.getObjectByName(n);
  const pitch=get('GunPitch'),eye=get('OpticalCenter'),fold=bindFoldingOmni(asset),optic=bindGroundOptics(asset);
  assert.equal(eye.parent.name,'VT03');
  assert.equal(eye.parent.parent,get('Sight'));
  assert.equal(get('Sight').parent,pitch);
  assert.equal(get('OpticFrame').parent,get('Shroud'));
  assert.equal(get('Shroud').parent,pitch);
  assert(!get('SightRear')&&!get('SightFront'));
  const [x,y,z]=JSON.parse(fs.readFileSync(path.join(__dirname,'../simulation/src/njust_eye.in'),'utf8'));
  assert(y<0);
  asset.position.set(1,.01,2);asset.rotation.set(...attitudes[1]);
  for(let i=0;i<=300;i++){
    const yaw=.4,pitchAngle=d.pitch_limits_rad[i%2];
    get('Turret').rotation.y=yaw;pitch.rotation.z=pitchAngle;fold(1-Math.abs(i-150)/150);
    const pose=optic.sample({muzzle_reach_m:d.muzzle_reach_m},yaw,pitchAngle);
    check(pose,eye);check(pose,pitch,v(x,z,y));
    close(pose.vision,pitch.localToWorld(v(.16872,0,.080)));
    close(pose.visionForward,pose.direction);
    close(pose.forward,pose.direction);
  }
});
test('serial legs use the 3.0 tread at full size on both sides and both 305 heads',async()=>{
  for(const [model,url] of [[305,designs[305].asset],[305,'/assets/rm27/balance-three.glb'],[2735,designs[2735].asset]]){
    const d=designs[model],asset=await load(url);
    asset.updateMatrixWorld(true);
    const hubs=['Wheel_0','Wheel_1'].map(name=>{
      const wheel=asset.getObjectByName(name),hub=wheel.getWorldPosition(new T.Vector3());
      let radius=0,width=0;
      wheel.traverse(part=>{
        if(!part.isMesh)return;
        const p=new T.Vector3(),points=part.geometry.attributes.position;
        for(let i=0;i<points.count;i++){
          p.fromBufferAttribute(points,i).applyMatrix4(part.matrixWorld).sub(hub);
          const r=Math.hypot(p.x,p.y);
          radius=Math.max(radius,r);
          if(r>.056)width=Math.max(width,2*Math.abs(p.z));
        }
      });
      assert.ok(Math.abs(radius-.061)<1e-6&&Math.abs(radius-d.wheel_radius_m)<1e-6,url+' '+radius);
      assert.ok(Math.abs(width-.025)<1e-6&&Math.abs(width-d.wheel_width_m)<1e-6,url+' '+width);
      return hub;
    });
    assert.ok(Math.abs(hubs[0].distanceTo(hubs[1])-d.track_m)<1e-6,url);
  }
});
test('serial leg contact culling preserves exact support on a sloped deck',async()=>{
  const {terrainHeight}=require('../frontend/src/terrain.ts');
  const court={width:28,height:15,floor_slope_deg:1.5,terrain:[
    {x:12,y:6,w:4,h:3,plane_m:[.01,-.02,.45],polygon:[[12,6],[16,6],[16,9],[12,9]]},
    {x:14.1,y:6,w:1,h:3,plane_m:[0,0,.8]},
  ]};
  for(const id of [305,2735]){
    const url=designs[id].asset,asset=await load(url),root=new T.Group();
    root.add(asset);
    const wheels=[0,1].map(i=>asset.getObjectByName('Wheel_'+i)),rig=legRig(asset);
    const fall=bindBalanceFall(url,asset,rig,wheels),fold=bindFoldingOmni(asset);
    const z=terrainHeight(court,14,7.5),point=new T.Vector3();
    for(const [time,angle] of [[0,1.5],[.1,2.7],[.2,3.14],[.3,1.5]]){
      root.position.set(0,z+.15,0);root.rotation.set(angle,.2,.1);
      if(id===305)poseLegs(rig,[.2,.17],wheels,.3);
      else fold(0,[.2,.17],.3);
      root.updateMatrixWorld(true);
      let lift=0;
      asset.traverse(m=>{
        if(!m.isMesh||m.isInstancedMesh||m.geometry.hasAttribute('aJoint'))return;
        const p=m.geometry.attributes.position;
        for(let i=0;i<p.count;i++){
          point.fromBufferAttribute(p,i).applyMatrix4(m.matrixWorld);
          if(point.y+lift>=z+.05)continue;
          const h=terrainHeight(court,point.x+14,point.z+7.5);
          const floor=h>.7?(7.5-Math.abs(point.z))*Math.tan(Math.PI/120):h;
          lift=Math.max(lift,floor-point.y);
        }
      });
      // Isolate the CAD contact pass before the powered caster recovery.
      const {x,y,w,z:qz}=root.quaternion;
      const r={alive:true,powered:true,self_righting:false,quaternion:[-x,-qz,-y,w]};
      fall(root,{frame:{time,court},generation:'slope'},r,r,1);
      assert.ok(lift>0&&Math.abs(root.position.y-z-.15-lift)<1e-6,[id,angle,lift,root.position.y-z-.15].join(' '));
    }
  }
});
test('ORIGIN gas springs stay extended throughout the tunnel track after death',async()=>{
  const d=designs[2735],asset=await load(d.asset),fold=bindFoldingOmni(asset);
  const cad=asset.getObjectByName('Robot'),data=cad.userData.originLeg;
  const hip=(typeof data==='string'?JSON.parse(data):data).hip_height_m;
  for(const progress of [0,.1,.5,1]){
    fold(progress,[d.leg_max_m,d.leg_max_m],0,undefined,true);
    for(const name of ['Wheel_0','Wheel_1']){
      const {x,y}=asset.getObjectByName(name).position;
      assert.ok(Math.abs(Math.hypot(x,hip-y)*cad.scale.x-d.leg_max_m)<1e-6);
    }
  }
});
test('released hips roll out without pushing the chassis above its support rollers',async()=>{
  const court={width:28,height:15,terrain:[],floor_slope_deg:0};
  for(const [model,url] of [[305,designs[305].asset],[305,'/assets/rm27/balance-three.glb'],[2735,designs[2735].asset]]){
    const asset=await load(url),root=new T.Group(),get=n=>asset.getObjectByName(n);
    root.add(asset);
    const wheels=[get('Wheel_0'),get('Wheel_1')],rig=legRig(asset);
    const fall=bindBalanceFall(url,asset,rig,wheels),fold=bindFoldingOmni(asset);
    const r={model_slot:model,alive:false,powered:false,quaternion:[0,0,0,1],grounded:true};
    const legs=[designs[model].leg_max_m,designs[model].leg_max_m];
    assert.ok(fall);
    for(const time of [0,.1,1.5,.1]){
      // A referee power cut leaves the robot alive with the same free hips.
      r.alive=time===1.5;
      // An extended knee with an interpolated hip angle must not become a jack.
      root.position.y=model===305?-.1382:-.0894;
      if(model===305)poseLegs(rig,legs,wheels,0);
      else fold(0,legs,0,undefined,true);
      const y=root.position.y;
      fall(root,{frame:{time,court},generation:'release'},r,r,1);
      assert.ok(root.position.y-y<.003,url);
      root.updateMatrixWorld(true);
      for(const wheel of wheels){
        assert.ok(wheel.getWorldPosition(v()).x<-.3,url);
        assert.ok(Math.abs(new T.Box3().setFromObject(wheel,true).min.y)<.001,url);
      }
      const base=get(model===305?'Chassis_CAD':'FrontLeftCaster');
      assert.ok(Math.abs(new T.Box3().setFromObject(base,true).min.y)<.001,url);
    }
  }
});
test('a 305 beside the assembly plinth stays on its rollers without scanning the CAD every frame',async()=>{
  const court={...require('../config/rules.json').maps.rmuc2027,...require('../config/player_terrain_2027.json')};
  const {terrainHeight}=require('../frontend/src/terrain.ts');
  const url='/assets/rm27/balance-three.glb',asset=await load(url),root=new T.Group();
  root.add(asset);
  const wheels=[0,1].map(i=>asset.getObjectByName('Wheel_'+i)),rig=legRig(asset);
  const fall=bindBalanceFall(url,asset,rig,wheels);
  // Blue 4 at 21.8 s. A corner of the side plate projects above the plinth
  // in plan view, but the caster shafts are still on the lower slope.
  const r={alive:false,powered:false,grounded:true,legs:[.35,.35],hip_angle:1.3060728431213124,
    x:15.503908588597763,y:6.215864976582177,z:.3246781893996636,
    quaternion:[-.004475898660877647,-.012352838391706101,.9414097730965186,-.33700892099944074]};
  const [x,y,z,w]=r.quaternion;
  root.quaternion.set(-x,-z,-y,w).normalize();
  const positions=asset.getObjectByName('Chassis_CAD_1').geometry.attributes.position;
  const getX=positions.getX;
  let reads=0;
  positions.getX=function(i){reads++;return getX.call(this,i)};
  for(const time of [21.8,21.85,21.8]){
    root.position.set(r.x-court.width/2,r.z,r.y-court.height/2);
    poseLegs(rig,r.legs,wheels,r.hip_angle);
    fall(root,{frame:{time,court},generation:'plinth'},r,r,1);
    assert.ok(Math.abs(root.position.y-r.z)<.003);
    for(const wheel of wheels){
      const p=wheel.getWorldPosition(v());
      assert.ok(Math.abs(p.y-designs[305].wheel_radius_m-terrainHeight(court,p.x+court.width/2,p.z+court.height/2))<.001);
    }
  }
  // Red 4, 228.25 s. Both a paused side fall and the active attempt to
  // stand up must avoid the vertex walk even after the vehicle is powered.
  const side={alive:true,powered:true,tipped:true,
    quaternion:[-.7578840178181638,.19147328671390915,.16419337413296398,-.6016563237443804]};
  const [qx,qy,qz,qw]=side.quaternion;
  root.quaternion.set(-qx,-qz,-qy,qw).normalize();
  for(const self_righting of [false,true]){
    root.position.set(12.368135162565899-court.width/2,.2883195038464281,2.2185619480412075-court.height/2);
    poseLegs(rig,[.12,.12],wheels,0);
    fall(root,{frame:{time:228.25,court},generation:'corner'}, {...side,self_righting},side,1);
    assert.ok(root.position.y>.38 && root.position.y<.41);
  }
  assert.equal(reads,0);
});
test('ORIGIN retains the displayed wheel position at power loss mid-fold and accepts free swing',async()=>{
  const d=designs[2735],asset=await load(d.asset),fold=bindFoldingOmni(asset);
  const wheel=asset.getObjectByName('Wheel_0'),old={alive:true,legs:[.125,.125]};
  for(const progress of [.1,.28,.5,1]){
    fold(progress,old.legs);
    const before=wheel.getWorldPosition(v());
    fold(progress,old.legs,0,undefined,true,{old,alpha:0});
    close(wheel.getWorldPosition(v()),before);
    const legs=[d.leg_max_m,d.leg_max_m];
    fold(progress,legs,0,undefined,true);
    const start=wheel.getWorldPosition(v());
    fold(progress,legs,.1,undefined,true);
    assert.ok(Math.abs(start.distanceTo(wheel.getWorldPosition(v()))-2*d.leg_max_m*Math.sin(.05))<1e-6);
    const stopped=wheel.getWorldPosition(v());
    fold(progress,legs,.1,undefined,true,{old:{alive:true,powered:false,legs},alpha:.5});
    close(wheel.getWorldPosition(v()),stopped);
  }
});
for(const [model_slot,url] of [[305,designs[305].asset],[305,'/assets/rm27/balance-three.glb'],[2733,designs[2733].asset]]){
  test('cockpit near plane preserves the lower SM01 shell '+url,async()=>{
    const asset=await load(url);
    if(model_slot===305)bindBalancePitch(asset);
    const camera=new T.PerspectiveCamera(64,16/9,groundNear({role:'infantry',model_slot}),160);
    rideLens(camera,bindGroundOptics(asset).sample({},0,0));
    camera.updateMatrixWorld();asset.updateMatrixWorld(true);
    const ray=new T.Raycaster();
    ray.setFromCamera(new T.Vector2(0,-.85),camera);
    const hit=ray.intersectObject(asset.getObjectByName('MuzzleSpeedModule'))[0];
    assert.ok(hit);
    const depth=-camera.worldToLocal(hit.point).z;
    assert.ok(depth>camera.near&&depth<.1,String(depth));
  });
}
test('ORIGIN keeps the first visible barrel surface from the reticle to the bottom of the phone view',async()=>{
  const asset=await load(designs[2735].asset),head=asset.getObjectByName('GunPitch');
  const lens=bindGroundOptics(asset),fold=bindFoldingOmni(asset);
  const camera=new T.PerspectiveCamera(64,1280/582,groundNear({role:'infantry',model_slot:2735}),160);
  assert.equal(groundNear({role:'sentry'}),.01);
  assert.equal(groundNear(),.1);
  for(const p of [0,.5,1,0])for(const angle of [0,...designs[2735].pitch_limits_rad]){
    head.rotation.z=angle;fold(p);asset.updateMatrixWorld(true);
    rideLens(camera,lens.sample({},0,angle));camera.updateMatrixWorld();
    const ray=new T.Raycaster();
    for(const y of [0,-.2,-.5,-.75,-.99]){
      ray.setFromCamera(new T.Vector2(0,y),camera);
      const hit=ray.intersectObject(head)[0];
      if(y===0){assert.equal(hit,undefined);continue;}
      assert.ok(hit);
      const depth=-hit.point.applyMatrix4(camera.matrixWorldInverse).z;
      assert.ok(depth>camera.near&&depth<.1,JSON.stringify({p,angle,y,depth}));
    }
  }
});
test('ORIGIN VT03 rides the roller deck and the pilot sees from its recessed glass',async()=>{
  const d=designs[2735],asset=await load(d.asset),get=n=>asset.getObjectByName(n);
  const head=get('GunPitch'),tx=get('VT03'),eye=get('OpticalCenter'),optic=bindGroundOptics(asset),fold=bindFoldingOmni(asset);
  assert.equal(tx.parent,get('OriginReceiver'));assert.equal(tx.parent.parent,head);assert.equal(eye.parent,tx);
  close(tx.position,v(-.0283525,.0205,0));close(eye.position,v(.073602,.0139504,0));
  const chassis=[];asset.traverse(o=>{if(o.isMesh&&!get('Turret').getObjectById(o.id))chassis.push(o)});
  for(const p of [0,.25,.5,.75,1])for(const angle of [0,...d.pitch_limits_rad]){
    for(let i=0;i<24;i++){
      const yaw=i*Math.PI/12;
      get('Turret').rotation.y=yaw;head.rotation.z=angle;fold(p);asset.updateMatrixWorld(true);
      const pose=optic.sample({},yaw,angle);
      check(pose,head,v(.1032495,.0344504,0));
      // Probe the glass clear of both the centre coating and the radial seams.
      const from=eye.localToWorld(v(.02,.00465,.001));
      const hit=new T.Raycaster(from,pose.forward.clone().negate(),0,.03).intersectObject(tx)[0];
      assert.ok(hit&&Math.abs(hit.distance-.02)<1e-6,JSON.stringify({p,angle,yaw,distance:hit?.distance}));
      assert.equal(new T.Raycaster(pose.position,pose.forward,.1,1).intersectObjects(chassis,false).length,0);
    }
  }
  const height=new T.Box3().setFromObject(asset,true).max.y;
  assert.ok(height<=d.folded_height_m&&d.folded_height_m-height<1e-6&&height<.25);
});
test('Folded and raised infantry and sentry shots use the lens in the posed rig',async()=>{
  for(const id of [2733,2734,2735,2771,2773]){
    const asset=await load(id===2771?'/assets/rm27/robot-2771-spec2027.glb':designs[id].asset),get=n=>asset.getObjectByName(n);
    const optic=bindGroundOptics(asset),fold=bindFoldingOmni(asset);
    for(const [i,angles] of attitudes.entries()){
      asset.rotation.set(...angles);get('Turret').rotation.y=.4;get('GunPitch').rotation.z=.1;
      fold([0,.35,.75,1,0][i]);
      const pose=optic.sample({},.4,.1);
      if(id===2734||id===2735)check(pose,get('OpticalCenter'));
      if(id===2733)check(pose,get('GunPitch_CAD'),v(.1495245,.0411004,-.008325));
      if(id===2771)check(pose,get('GunPitch_CAD'),v(.123662,.0475504,0));
      if(id===2773){
        const vt=get('VT03Inverted'),head=get('GunPitch');
        assert.equal(vt.parent,head);
        check(pose,head,v(.190117,.0072496,.0451285));
        vt.updateWorldMatrix(true,false);
        vt.geometry.computeBoundingBox();
        const {min,max}=vt.geometry.boundingBox;
        assert.ok(min.z>get('Bore').position.z);
        assert.ok(Math.abs(max.y-.0212)<1e-6&&Math.abs(min.y+.01635)<1e-6);
        const from=pose.position.clone().addScaledVector(pose.forward,.02);
        const hit=new T.Raycaster(from,pose.forward.clone().negate()).intersectObject(vt)[0];
        assert.ok(hit&&hit.point.distanceTo(pose.position)<.00002);
      }
    }
  }
});
test('heavy steering stops on the sight ray and horizon leveling preserves the lens',async()=>{
  const asset=await load('/assets/robot-heavy-concept.glb'),rig=bindHeavyConcept(asset,heavyUnit());
  const optics=bindGroundOptics(asset),cam=new T.PerspectiveCamera();
  const frame=time=>({time,court:{width:28,height:15,terrain:[]}});
  for(const launcher of ['locked','fitted'])for(const hz of [30,60,120]){
    const r={role:'heavy',alive:true,team:'red',model_slot:2711,x:0,y:0,z:0,arm_mode:'stow',
      launcher,ammo:1,carried_units:0,muzzle_height_m:.64,muzzle_reach_m:.3};
    for(let i=0;i<=hz;i++){
      const t=i/hz,yaw=Math.min(1.5,4.5*t)-1.5*t,pitch=.04*Math.sin(t*12);
      asset.rotation.set(.12*Math.sin(t*10),-1.5*t,0);
      poseHeavyFrame(rig,frame(t),i?frame(t-1/hz):null,r,r,1,yaw,pitch,true);
      const pose=optics.sample(r,yaw,pitch);
      const ray=v(Math.cos(pitch)*Math.cos(yaw),Math.sin(pitch),-Math.cos(pitch)*Math.sin(yaw)).applyQuaternion(asset.quaternion);
      rideLens(cam,pose,undefined,true);
      close(cam.position,pose.position);
      close(cam.getWorldDirection(v()),ray);
      assert.ok(Math.abs(v(1,0,0).applyQuaternion(cam.quaternion).y)<1e-6);
    }
  }
});
test('H01 keeps the forearm in view across grip, release and carry without slicing the roll tube',async()=>{
  const asset=await load('/assets/robot-heavy-concept.glb'),rig=bindHeavyConcept(asset,heavyUnit());
  const optics=bindGroundOptics(asset),end=asset.getObjectByName('HCEndPitch');
  const input=asset.getObjectByName('HCInputRoll');
  const r={role:'heavy',alive:true,team:'red',model_slot:2711,arm_mode:'stow',launcher:'locked',
    ammo:0,carried_units:0,x:1.22,y:13.85,z:.03,heading:Math.PI,arm_joints:[0,0,0,0,0,0,0]};
  const {instance,opening,axis}=require('../config/resource_units_2027.json').red[0];
  const unit={instance:String(instance),bore:opening,axis,feed:[-1,0,0],available:true};
  const frame={time:0,court:{width:28,height:15,terrain:[]},teams:{red:{resource_units:[unit]}}};
  const camera=new T.PerspectiveCamera(64,1.85,groundNear(r),160),ray=new T.Raycaster();
  const shown=o=>{for(;o;o=o.parent)if(!o.visible)return false;return true;};
  asset.position.set(r.x-14,r.z,r.y-7.5);asset.rotation.y=-r.heading;
  const draw=(robot,inside,yaw=0)=>{
    poseHeavyFrame(rig,frame,null,robot,robot,1,yaw,0,inside);
    asset.updateMatrixWorld(true);
    const pose=optics.sample(robot,yaw,0);
    check(pose,end,v(.113,.063,0));
    rideLens(camera,pose);camera.updateMatrixWorld(true);
    assert.equal(shown(input),true);
    assert.equal(shown(rig.jaws[0]),true);
    assert.equal(shown(rig.held),!!robot.unit_pickup?.held);
    assert.ok(rig.forearm.children.some(o=>o.isMesh&&shown(o)));
    assert.ok(shown(asset.getObjectByName('HCConnector')));
    return pose;
  };
  draw(r,true);
  ray.setFromCamera(new T.Vector2(0,0),camera);
  assert.ok(!ray.intersectObject(rig.forearm).some(h=>shown(h.object)));
  // The lower field sees the outside face, including the part that used
  // to be behind the 100 mm near plane.
  ray.setFromCamera(new T.Vector2(0,-.85),camera);
  const hit=ray.intersectObject(rig.forearm)[0];
  const depth=-camera.worldToLocal(hit.point).z;
  assert.ok(depth>camera.near&&depth<.1);
  const pickup={stage:'gripping',instance:unit.instance,held:false,point:opening,direction:unit.feed};
  draw({...r,arm_mode:'pick',unit_pickup:pickup},true);
  draw(r,true);
  // rulebook.rs assigns the retained third unit a local manual hold.
  const carry={...r,arm_mode:'manual',carried_units:2,unit_pickup:{...pickup,held:true,stage:'carrying'}};
  for(const yaw of [-1,0,1]){
    const pose=draw(carry,true,yaw);
    close(pose.forward,v(Math.cos(yaw),0,-Math.sin(yaw)).applyQuaternion(asset.quaternion));
  }
  draw(r,false);
});
test('H01 returns from the bay to the requested sight without snapping the VT03 or wrist',async()=>{
  const asset=await load('/assets/robot-heavy-concept.glb'),rig=bindHeavyConcept(asset,heavyUnit());
  const optics=bindGroundOptics(asset),end=asset.getObjectByName('HCEndPitch');
  const frame=time=>({time,court:{width:28,height:15,terrain:[]},assemblies:{red:time===0
    ?{stage:'unloading',operation_progress:.5,unload_step:1}:{stage:'idle'}}});
  const job={role:'heavy',alive:true,team:'red',model_slot:2711,x:0,y:0,z:0,arm_mode:'assembly',
    launcher:'locked',ammo:1,carried_units:1,last_raw_zones:['red_assembly']};
  const free={...job,arm_mode:'stow',carried_units:0};
  const angles=()=>[rig.yaw.rotation.y,rig.shoulder.rotation.z,end.rotation.z,
    asset.getObjectByName('HCInputRoll').rotation.x,asset.getObjectByName('HCWristPitch').rotation.z,rig.tool.rotation.x];
  for(const hz of [30,60,120]){
    poseHeavyFrame(rig,frame(0),null,job,job,1,0,0,true);
    let last=angles();
    const aim=last[0]+2.91;
    for(let i=1;i<=hz;i++){
      poseHeavyFrame(rig,frame(i/hz),frame((i-1)/hz),free,i===1?job:free,1,aim,0,true);
      const next=angles();
      for(const [j,a] of next.entries()){
        const d=a-last[j];
        assert.ok(Math.abs(Math.atan2(Math.sin(d),Math.cos(d)))*hz<=.75*Math.PI/.32+1e-6);
      }
      last=next;
      check(optics.sample(free,aim,0),end,v(.113,.063,0));
    }
    close(optics.sample(free,aim,0).forward,v(Math.cos(aim),0,-Math.sin(aim)));
  }
});
test('H01 lifts the VT03 clear of the fitted launcher; 2712 mast moves independently',async()=>{
  const asset=await load('/assets/robot-heavy-concept.glb'),rig=bindHeavyConcept(asset,heavyUnit());
  const quick=bindGroundOptics(asset);
  const mast=await load('/assets/robot-heavy-dual.glb'),optic=bindGroundOptics(mast);
  for(const [i,angles] of attitudes.entries()){
    asset.rotation.set(...angles);mast.rotation.set(...angles);
    const r={role:'heavy',alive:true,team:'red',model_slot:2711,x:0,y:0,z:0,arm_mode:'stow',
      launcher:i<2?'locked':'fitted',ammo:1,carried_units:0,muzzle_height_m:.64,muzzle_reach_m:.3};
    const yaw=.3*i,pitch=.15*i;
    poseHeavyFrame(rig,{time:0,court:{width:28,height:15,terrain:[]}},null,r,r,1,yaw,pitch,true);
    const view=quick.sample(r,yaw,pitch);
    check(view,asset.getObjectByName('HCEndPitch'),i<2?v(.113,.063,0):v(.121,.119,0));
    if(i>=2){
      assert.ok(rig.launcher.visible&&rig.mount.visible);
      asset.updateMatrixWorld(true);
      const camera=new T.PerspectiveCamera(64,1.85,groundNear(r),160),ray=new T.Raycaster();
      rideLens(camera,view);camera.updateMatrixWorld(true);
      // The upper friction wheel remains in the lower view. The sight
      // line and the area around the reticle clear the physical mesh.
      for(const x of [-.15,0,.15])for(const y of [-.25,0,.25]){
        ray.setFromCamera(new T.Vector2(x,y),camera);
        assert.equal(ray.intersectObject(rig.launcher).length,0);
      }
      ray.setFromCamera(new T.Vector2(0,-.75),camera);
      const hit=ray.intersectObject(rig.launcher)[0];
      assert.ok(hit&&-camera.worldToLocal(hit.point).z>camera.near);
    }
    const arm=mast.getObjectByName('LeftJ1'),waist=mast.getObjectByName('Waist');
    arm.rotation.x=i;waist.rotation.y=-i;
    optic.steer(yaw,pitch);
    const a=optic.sample(r,yaw,pitch);
    check(a,mast.getObjectByName('OpticalCenter'));
    const pos=a.position.clone(),forward=a.forward.clone();
    assert.equal(waist.rotation.y,-i);assert.equal(arm.rotation.x,i);
    arm.rotation.x+=.31;waist.rotation.y-=1;
    const b=optic.sample(r,yaw,pitch);
    close(pos,b.position);close(forward,b.forward);
    assert.equal(mast.getObjectByName('MastYaw').rotation.y,yaw);
    assert.equal(mast.getObjectByName('MastPitch').rotation.z,pitch);
  }
});

test('sentry cockpit retains the rig and follows the optical frame through death and inversion',async()=>{
  for(const id of [2771,2773,2774,2775,2776]){
    const d=designs[id],asset=await load(d.asset),root=new T.Group();
    root.add(asset);
    const lens=bindGroundOptics(asset),fold=bindFoldingOmni(asset);
    const cam=new T.PerspectiveCamera(64,16/9,.01,160);
    const glass=asset.getObjectByName('VisionGlass');
    lens.cockpit(true);
    if(id===2771)assert.equal(glass.visible,false);
    fold(.6,undefined,undefined,0);lens.steer(0,0);
    rideLens(cam,lens.sample({...d,alive:true},0,0));
    const origin=cam.position.clone(),forward=cam.getWorldDirection(v()),up=cam.up.clone();
    for(const angle of [-.4,-Math.PI/2,-Math.PI,-2*Math.PI]){
      root.position.set(angle,.3,1);
      root.rotation.set(.23,.47,angle);
      rideLens(cam,lens.sample({...d,alive:false},0,0));
      close(cam.position,root.localToWorld(origin.clone()));
      close(cam.getWorldDirection(v()),forward.clone().applyQuaternion(root.quaternion));
      close(cam.up,up.clone().applyQuaternion(root.quaternion));
      for(const name of ['Chassis','Turret','GunPitch'])assert.ok(asset.getObjectByName(name).visible);
    }
    lens.cockpit(false);
    if(id===2771)assert.equal(glass.visible,true);
  }
});

test('single-arm workbench exchange rides the quick-change VT03 with the body visible',async()=>{
  const asset=await load('/assets/robot-heavy-concept.glb'),body=new T.Group();
  body.add(asset);
  const rig=bindHeavyConcept(asset,heavyUnit()),lens=bindGroundOptics(asset);
  for(const court of [require('../config/rules.json').maps.rmuc2027,require('../config/rmul2027.json')]){
    const dock=court.zones.find(z=>z.id==='red_workbench');
    body.position.set(dock.x-court.width/2,0,dock.y-court.height/2);
    for(const progress of [0,.25,.4,.6,.75,.8,.95,1,.5]){
      const r={role:'heavy',alive:true,team:'red',model_slot:2711,arm_mode:'stow',launcher:'installing',
        launcher_progress:progress,ammo:0,carried_units:0,muzzle_height_m:.64,muzzle_reach_m:.3};
      poseHeavyFrame(rig,{time:6*progress,court},null,r,r,1,0,0,true);
      check(lens.sample(r,0,0),asset.getObjectByName('OpticalCenter'));
      assert.ok(asset.visible&&rig.mount.visible&&rig.launcher.visible&&rig.forearm.visible);
    }
  }
});

test('both heavy sights seat on the 3x ray and clear the 11 m ground target',async()=>{
  const {bindLobSight,sightSlope}=require('../frontend/src/lobSight.ts');
  const {lobScope}=require('../frontend/src/scope.ts');
  const {trainingAim}=require('../frontend/src/mobile/training.ts');
  const {bindDualHeavy}=require('../frontend/src/dualHeavy.ts');
  assert.equal(lobScope.zoom,3);
  for(const single of [true,false]){
    const asset=await load(single?'/assets/robot-heavy-concept.glb':'/assets/robot-heavy-dual.glb');
    const rig=single?bindHeavyConcept(asset,heavyUnit()):bindDualHeavy(asset);
    const optics=bindGroundOptics(asset),move=bindLobSight(asset,single),get=name=>asset.getObjectByName(name);
    const r={role:'heavy',alive:true,team:'red',model_slot:single?2711:2712,x:0,y:0,z:0,vx:0,vy:0,vz:0,
      arm_mode:'stow',launcher:'fitted',ammo:1,carried_units:0,muzzle_height_m:.64,muzzle_reach_m:.3};
    if(!single){
      close(get('MastYaw').position,v(-.222,.89,.06));
      r.dual_launcher={rise:1,ready:true,yaw:0,pitch:0};
    }
    const frame={time:0,court:{width:28,height:15,terrain:[]}};
    const {pitch}=trainingAim(frame,r,[11,0,0]);
    const cam=new T.PerspectiveCamera(64,1.85,groundNear(r),160),ray=new T.Raycaster();
    const glass=['SightFrontGlass'];
    for(const t of [0,.25,.5,.75,1,.5,0]){
      if(single)poseHeavyFrame(rig,frame,null,r,r,1,0,pitch,true,undefined,t);
      else {r.dual_launcher.pitch=pitch;rig.live(frame,null,r,r,1,0,-.07,true);}
      const view=optics.sample(r,0,pitch),scope={yaw:0,pitch:Math.atan2(-view.position.y,11-view.position.x)};
      move(t,scope);asset.updateMatrixWorld(true);optics.sample(r,0,pitch);
      const launcher=get('HCLauncher');
      close(view.vision,launcher.localToWorld(v(.282,-.055,0)));
      close(view.visionForward,v(1,0,0).transformDirection(launcher.matrixWorld));
      close(view.visionUp,v(0,1,0).transformDirection(launcher.matrixWorld));
      if(single){
        if(t===1)close(v(1,0,0).transformDirection(get('OpticalCenter').matrixWorld),v(1,0,0));
        assert.ok(Math.abs(get('SightFrontGlass').getWorldPosition(v()).distanceTo(view.position)-.048)<1e-6);
        close(get('HCCameraFollower').localToWorld(v(-.06,-.02,0)),get('HCCameraDeck').localToWorld(v(.024,.024,0)));
      }
      if(t===0)assert.ok(get('OpticalCenter').worldToLocal(get('SightFrontGlass').getWorldPosition(v())).y>.04);
      if(t!==1)continue;
      rideLens(cam,view,scope,true);cam.updateMatrixWorld(true);
      const solids=[];
      asset.traverseVisible(o=>{if(o.isMesh&&!glass.includes(o.name))solids.push(o);});
      for(const key of glass){
        const p=cam.worldToLocal(get(key).getWorldPosition(v()));
        assert.ok(Math.hypot(p.x,p.y)<1e-6&&-p.z>cam.near);
      }
      const detector=get('HeavyAimLens');
      assert.equal(view.detectorReady,true);
      close(view.muzzle,detector.localToWorld(v(22,55,0)));
      for(const y of [-1,0,1])for(const z of [-1,0,1]){
        const dir=v(1,y/Math.sqrt(3),z/Math.sqrt(3)).transformDirection(detector.matrixWorld);
        ray.set(view.vision,dir);
        assert.ok(!ray.intersectObjects(solids,false)
          .some(h=>h.distance>1e-6&&h.distance<.04),'camera hood blocks '+[r.model_slot,y,z]);
      }
      assert.equal(optics.sample({...r,launcher:'installing'},0,pitch).detectorReady,false);
      const radius=sightSlope/lobScope.zoom/Math.tan(cam.fov*Math.PI/360);
      for(let i=-3;i<=3;i++)for(let j=-3;j<=3;j++)if(i*i+j*j<=9){
        ray.setFromCamera(new T.Vector2(i*radius/3/cam.aspect,j*radius/3),cam);
        assert.ok(!ray.intersectObjects(solids,false).some(h=>-cam.worldToLocal(h.point).z>cam.near),
          r.model_slot+' blocked at '+[i,j]);
      }
    }
  }
});

test('H01 VT03 rolls under the connector, stays level and sees flat arc targets',async()=>{
  const {bindLobSight,sightSlope}=require('../frontend/src/lobSight.ts');
  const {lobScope}=require('../frontend/src/scope.ts');
  const {trainingAim}=require('../frontend/src/mobile/training.ts');
  const asset=await load('/assets/robot-heavy-concept.glb'),rig=bindHeavyConcept(asset,heavyUnit());
  const optics=bindGroundOptics(asset),move=bindLobSight(asset,true),get=name=>asset.getObjectByName(name);
  const r={role:'heavy',alive:true,team:'red',model_slot:2711,x:0,y:0,z:0,vx:0,vy:0,vz:0,
    arm_mode:'stow',launcher:'fitted',ammo:1,carried_units:0,muzzle_height_m:.64,muzzle_reach_m:.3};
  const f={time:0,court:{width:28,height:15,terrain:[]}};
  function pose(pitch,t=1){
    poseHeavyFrame(rig,f,null,r,r,1,0,pitch,true,undefined,t);
    return optics.sample(r,0,pitch);
  }
  const roll=get('CameraRoll'),qc=get('HCConnector'),eye=get('OpticalCenter');
  const {MeshBVH}=require('three-mesh-bvh');
  const {feedPoint,feedLengths}=require('../frontend/src/heavyFeed.ts');
  const upper=get('HCRootPitch'),elbow=get('HCEndPitch');
  const yoke=get('PitchYokeFrame'),cover=get('PitchBearingCoverFrame');
  assert.equal(yoke.parent.parent,elbow);
  assert.equal(cover.parent.parent,upper);
  assert.equal(get('HCLock0').parent,qc);
  const arm=upper.children.filter(o=>o.isMesh);
  const moving=[yoke];
  roll.traverse(o=>{if(o.isMesh)moving.push(o);});
  for(const o of [...arm,...moving,cover]){
    o.geometry=o.geometry.clone();
    o.geometry.boundsTree=new MeshBVH(o.geometry);
    o.geometry.computeBoundingBox();
  }
  const bounds=new T.Box3(),other=new T.Box3(),matrix=new T.Matrix4();
  function checkSwing(){
    for(const fixed of arm){
      bounds.copy(fixed.geometry.boundingBox).applyMatrix4(fixed.matrixWorld);
      for(const part of moving){
        if(!bounds.intersectsBox(other.copy(part.geometry.boundingBox).applyMatrix4(part.matrixWorld)))continue;
        matrix.copy(fixed.matrixWorld).invert().multiply(part.matrixWorld);
        assert.ok(!fixed.geometry.boundsTree.intersectsGeometry(part.geometry,matrix),part.name+' hits '+fixed.name);
      }
    }
  }
  const swung=v(.055,.083,0).add(v(-.052,.036,0).applyAxisAngle(v(0,0,1),-104*Math.PI/180));
  for(let i=0;i<=120;i++){
    const t=1-Math.abs(i-60)/60;
    pose(Math.PI/4,t);move(t,{yaw:0,pitch:0});asset.updateMatrixWorld(true);
    const view=optics.sample(r,0,Math.PI/4),a=roll.rotation.x;
    if(t===0)close(qc.worldToLocal(view.position.clone()),v(.003,.119,0));
    if(t>=.25)close(qc.worldToLocal(view.position.clone()),swung.clone().applyAxisAngle(v(1,0,0),a));
    if(t===1)assert.equal(a,Math.PI);
    assert.ok(v(0,1,0).applyQuaternion(view.rotation).y>.69);
  }
  for(let degrees=-15;degrees<=45;degrees+=3){
    for(const t of [0,.25,.4,.5,.6,.68,.75,.875,1]){
      pose(degrees*Math.PI/180,t);
      move(t,{yaw:0,pitch:0});asset.updateMatrixWorld(true);checkSwing();
    }
    const view=optics.sample(r,0,degrees*Math.PI/180);
    for(const part of [yoke,cover])for(const [i,axis] of [[1,upper],[2,elbow]]){
      matrix.copy(part.matrixWorld).invert().multiply(axis.matrixWorld);
      for(let j=0;j<=80;j++){
        const p=feedPoint(i,feedLengths[i]*j/80).applyMatrix4(matrix);
        assert.ok(part.geometry.boundsTree.closestPointToPoint(p).distance>21.25,part.name+' blocks feed');
      }
    }
    close(qc.worldToLocal(view.position.clone()),v(swung.x,-swung.y,0));
    close(v(1,0,0).transformDirection(eye.matrixWorld),v(1,0,0));
  }
  const camera=new T.PerspectiveCamera(64,1.85,groundNear(r),160),ray=new T.Raycaster();
  const rad=sightSlope/lobScope.zoom/Math.tan(camera.fov*Math.PI/360);
  for(const d of [3,5,8,11,14,16,18,19,20,20.5]){
    const {pitch}=trainingAim(f,r,[d,0,0]),view=pose(pitch);
    const scope={yaw:0,pitch:Math.atan2(-view.position.y,d-view.position.x)};
    move(1,scope);asset.updateMatrixWorld(true);optics.sample(r,0,pitch);
    close(v(1,0,0).transformDirection(get('OpticalCenter').matrixWorld),v(1,0,0));
    rideLens(camera,view,scope,true);camera.updateMatrixWorld(true);
    const parts=[];
    asset.traverseVisible(o=>{if(o.isMesh&&o.name!=='SightFrontGlass')parts.push(o);});
    for(let i=0;i<=16;i++){
      const a=i*Math.PI/8,radius=i?rad:0;
      ray.setFromCamera(new T.Vector2(radius*Math.sin(a)/camera.aspect,radius*Math.cos(a)),camera);
      const hit=ray.intersectObjects(parts,false).find(h=>-camera.worldToLocal(h.point).z>camera.near);
      assert.ok(!hit,d+' m: '+hit?.object.name);
    }
  }
});
test('vision samples the plate surface through a moving intervening mesh, including a held lock',()=>{
  const {lockTarget}=require('../frontend/src/aiming.ts');
  const panel=new T.Group(),label=new T.Group();
  label.name='ArmorNumber_0';label.position.set(4,.3,0);panel.add(label);panel.updateMatrixWorld();
  const wall=new T.Mesh(new T.BoxGeometry(.0001,.3,.2),new T.MeshBasicMaterial());
  const rigs=new Map([['blue-4',panel],['red-4',wall]]);
  const target={id:'blue-4',slot:4,team:'blue',alive:true,role:'infantry',x:4.218,y:0,z:0,
    quaternion:[0,0,0,1],chassis_size_m:[.5,.5,.5],armor_center_z_m:.3};
  const court={width:28,height:15,terrain:[],obstacles:[]};
  const block=visionObstacles(rigs,'red-3');
  // The box includes its edge. Exactly half coverage here blocks the centre
  // ray, unlike the open boundary in aiming.test.cjs. Both checks must pass.
  for(const [cover,expected] of [[0,true],[.49,true],[.4999,true],[.5,false],[.51,false],[1,false],[0,true]]){
    wall.position.set(2,.3,-.1+(cover-.5)*.135/2);wall.updateMatrixWorld();
    const lens={eye:[0,0,.3],muzzle:[0,0,.3],forward:[1,0,0],up:[0,0,1],
      blocked:block({vision:v(0,.3,0)},0,0)};
    const center=[4,0,.3];
    assert.equal(lens.blocked(center,target.id,()=>true,center,0,0,0),cover>=.5,'centre ray '+cover);
    const hit=lockTarget({alive:true,team:'red'},[target],court,lens,{},target.id);
    assert.equal(!!hit,expected,'covered '+cover);
  }
});
test('offline fire control leads the plate, releases on reset and never fires on acquisition',()=>{
  const {LocalPlateTrack}=require('../frontend/src/mobile/training.ts');
  const t=new LocalPlateTrack(),target={id:'blue-4',x:5,y:0,z:0,vx:0,vy:2,vz:0};
  const r={role:'infantry',aim:0,pitch:0,x:0,y:0,z:0,vx:0,vy:0,vz:0};
  const sample=time=>t.sample({time,robots:[target]},r,target.id,[4.8,0,.3]);
  const first=sample(0);
  assert.ok(first.aim>.08&&!first.ready);
  r.aim=first.aim;
  assert.ok(sample(.05).ready);
  t.reset();
  assert.ok(!sample(.1).ready);
  assert.ok(!sample(.25).ready);
});
test('the pilot arm masks the sensor while the cover glass stays clear',()=>{
  const {lockTarget}=require('../frontend/src/aiming.ts');
  const rig=new T.Group(),arm=new T.Mesh(new T.BoxGeometry(.025,.2,.2),new T.MeshBasicMaterial());
  arm.position.set(.21,.3,0);rig.add(arm);rig.updateMatrixWorld();
  const rigs=new Map([['red-3',rig],['blue-4',new T.Group()]]);
  const target={id:'blue-4',slot:4,team:'blue',alive:true,role:'infantry',x:4.218,y:0,z:0,
    quaternion:[0,0,0,1],chassis_size_m:[.5,.5,.5],armor_center_z_m:.3};
  const court={width:28,height:15,terrain:[],obstacles:[]};
  const block=visionObstacles(rigs,'red-3');
  const lock=()=>lockTarget({alive:true,team:'red'},[target],court,
    {eye:[0,0,.3],muzzle:[0,0,.3],forward:[1,0,0],up:[0,0,1],hasRig:id=>rigs.has(id),
      blocked:block({vision:v(0,.3,0),visionForward:v(1,0,0)},0,0)}, {},target.id);
  assert.equal(lock(),null);
  arm.position.x=.0009;arm.scale.x=.004;rig.updateMatrixWorld();
  assert.equal(lock()?.id,target.id);
  rigs.delete(target.id);
  assert.equal(lock(),null);
});
