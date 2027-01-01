const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path');
const {Vector3,Matrix4,Raycaster}=require('three');
const {MeshBVH}=require('three-mesh-bvh');
const {GLTFLoader}=require('three/examples/jsm/loaders/GLTFLoader.js');
const {bindFoldingOmni,bindOmniInspection,omniGuide,omniFeedAngle,omniTransition,OMNI_CAD}=require('../frontend/src/rmCad.ts');
const model=require('../player/catalog.json')['drive/models'].models[2733];
async function load(fitted=false){
  const bytes=fs.readFileSync(path.join(__dirname,'../frontend/public',OMNI_CAD));
  let {scene}=await new GLTFLoader().parseAsync(Uint8Array.from(bytes).buffer,'');
  if(fitted){
    const {prepareRobotScene}=require('../frontend/src/customModels.ts');
    const {cloneForTeam}=require('../frontend/src/teamMaterials.ts');
    scene=cloneForTeam(prepareRobotScene(scene,OMNI_CAD,false),'red');
  }
  const get=name=>{const o=scene.getObjectByName(name);assert.ok(o,name);return o;};
  const arm=get('FoldArm'),pitch=get('GunPitch'),yaw=get('Turret'),fold=bindFoldingOmni(scene);
  return {scene,get,arm,pitch,yaw,fold};
}
const v=()=>new Vector3();
function surfaces(get,names){
  const list=[];
  for(const name of names)get(name).traverse(o=>{
    if(o.isMesh){
      const geom=o.geometry.clone();
      geom.computeBoundingBox();
      list.push({name,o,box:geom.boundingBox,bvh:new MeshBVH(geom),xf:new Matrix4()});
    }
  });
  return list;
}

test('2733 slews at full height before moving the arm in either direction',()=>{
  for(const yaw of [-.9,0,.9,2*Math.PI-.5])for(const pitch of model.pitch_limits_rad){
    const first=omniTransition(yaw,pitch,1,0);
    assert.deepEqual(first,{yaw,pitch,fold:0});
    let previous=0;
    for(let i=1;i<=100;i++){
      const pose=omniTransition(yaw,pitch,1,i/100);
      assert.ok(pose.fold>=previous);
      if(pose.fold>0){
        assert.ok(Math.abs(Math.sin((pose.yaw-34.70903170169262*Math.PI/180)/2))<1e-9);
        assert.equal(Math.abs(pose.pitch),0);
      }
      previous=pose.fold;
    }
    assert.ok(Math.abs(previous-1)<1e-9);
  }
});

test('2733 clears the four fitted plates, loaded wheels and frame throughout folding',async()=>{
  const {scene:rig,get,arm,pitch,yaw,fold}=await load(true);
  const wheelNames=[0,1,2,3].map(i=>'Wheel_'+i);
  const loaded=model.wheel_radius_m+model.suspension_static_compression_m;
  assert.ok(Number.isFinite(loaded));
  for(const w of wheelNames)get(w).position.y=loaded;
  const fixed=surfaces(get,['Chassis_CAD','OmniYawMotor','OmniYawBelt','OmniYawCover',...wheelNames,...[0,1,2,3].map(i=>'ArmorMount_'+i)]);
  const moving=surfaces(get,['GunPitch','FoldArm_CAD','PitchCrank','PitchCoupler','AntennaCarrier','AntennaLink']);
  for(const surface of fixed)surface.bvh.geometry.boundsTree=surface.bvh;
  const relative=new Matrix4();
  for(let i=0;i<=194;i++){
    yaw.rotation.y=i?-.8:34.70903170169262*Math.PI/180;
    pitch.rotation.z=i?model.pitch_limits_rad[i%2]:0;
    fold(i/194);rig.updateMatrixWorld(true);
    assert.ok(Math.abs(yaw.rotation.y-34.70903170169262*Math.PI/180)<1e-9);
    assert.ok(Math.abs(arm.rotation.z+i/194*97*Math.PI/180)<1e-9);
    for(const a of moving){
      a.xf.copy(a.o.matrixWorld).invert();
      for(const b of fixed){
        relative.multiplyMatrices(a.xf,b.o.matrixWorld);
        assert.ok(!a.bvh.intersectsGeometry(b.bvh.geometry,relative),[i,a.name,b.name].join(' '));
      }
    }
  }
});

test('2733 feed advances on the complete vehicle without changing part visibility',async()=>{
  const {scene,get,arm,pitch,fold,yaw}=await load();
  const parts=new Map();
  scene.traverse(o=>parts.set(o,o.visible));
  const view=bindOmniInspection(scene),rotor=get('OmniFeedRotor');
  const balls=get('OmniInspectionRounds'),point=new Matrix4();
  assert.equal(balls.count,0);
  const markers=balls.children[0];
  assert.equal(markers.instanceMatrix,balls.instanceMatrix);
  const guide=omniGuide(pitch.position.y);
  const before=rotor.position.clone();
  assert.equal(rotor.parent,yaw);
  assert.equal(get('OmniFeedStand').parent,yaw);
  assert.equal(get('OmniYawInput').parent,get('Chassis'));
  for(const name of ['OmniYawMotor','OmniYawBelt']){
    const part=get(name);
    assert.equal(part.parent,get('Chassis'));
    assert.ok(part.geometry.index.count>0);
  }
  const belt=get('OmniYawBelt').geometry;
  belt.computeBoundingBox();
  const {min,max}=belt.boundingBox;
  assert.ok(min.x<-.039&&max.x>.199&&min.z<-.039&&max.z>.057);
  assert.ok(min.y>.05794&&max.y<.06581);
  assert.ok(get('OmniYawInput').position.distanceTo(v().set(.159426915,.0578,.0175))<1e-7);
  assert.equal(get('OmniYawOutput').parent,yaw);
  assert.equal(get('GunPitch_CAD').parent,pitch);
  assert.equal(pitch.parent,arm);
  assert.ok(Math.abs(omniFeedAngle(9)-2*Math.PI)<1e-10);
  for(const phase of [0,.35,.95,.11,0]){
    view(true,false,phase);
    for(const [part,visible] of parts)assert.equal(part.visible,visible,part.name);
    assert.ok(balls.count>0);
    assert.equal(markers.count,balls.count);
    balls.getMatrixAt(0,point);
    assert.ok(v().setFromMatrixPosition(point).distanceTo(guide.point((phase*9%1)*guide.step,v()))<1e-7);
    assert.ok(Math.abs(rotor.rotation.y-2*Math.PI*phase)<1e-9);
    assert.ok(rotor.position.equals(before));
    yaw.rotation.y=phase*3;fold(phase);
    assert.equal(get('OmniYawInput').rotation.y,yaw.rotation.y);
    view(false,true,phase);
    assert.ok(get('Chassis_CAD').visible&&get('OmniFeedHousing').visible);
    assert.equal(balls.count,0);
    assert.equal(markers.count,0);
    assert.equal(rotor.rotation.y,omniFeedAngle(phase*4));
  }
});

test('2733 pointer grab locks to the joint, keeps other axes and can wrap the feed',async()=>{
  const {partHandles,partDrag}=require('../frontend/src/player/partDrag.ts');
  const {createStage}=require('../frontend/src/player/hangarView.ts');
  const {clipsFor}=require('../frontend/src/player/showMotion.ts');
  const {scene,get,arm}=await load();
  const stage=createStage(false,clipsFor(model)),{pose}=stage;
  const pick=partHandles(scene,stage.clips);
  const head=pick(get('GunPitch_CAD'),v());
  assert.equal(head.x.label,'云台偏航');
  assert.equal(head.y.label,'云台俯仰');
  assert.equal(pick(get('Chassis_CAD'),v()),undefined);
  assert.equal(pick(get('Wheel_0'),v()).x.label,'底盘行驶');
  const turn=partDrag(stage,head,400);
  turn(72,2);turn(0,100);
  assert.equal(pose.position,.5);
  assert.equal(pose.active,head.x);
  partDrag(stage,head,400)(-2,72);
  assert.equal(pose.position,-.5);
  const link=pick(get('PitchCoupler_CAD'),v());
  const fold=partDrag(stage,link,400);
  fold(0,200);assert.equal(pose.position,1);
  fold(0,-36);assert.equal(pose.position,.75);
  const feed=pick(get('OmniFeedHousing'),v());
  assert.equal(pick(get('FoldArm_CAD'),arm.localToWorld(v().set(0,.06,-.137))),feed);
  partDrag(stage,feed,400)(0,-180);
  assert.equal(pose.position,.25);
  assert.deepEqual(pose.clock.held,{'云台偏航':.5,'云台俯仰':-.5,'过洞收展':.75,'弹链传动':.25});
  assert.equal(pose.update(.5),false);
  assert.equal(stage.preset,'立体');
  pose.set(undefined,0,false);
  assert.deepEqual(pose.clock,{current:0,phase:0,action:''});
});

test('2733 shortcuts complete full cycles and allow scrubbing from the displayed frame',()=>{
  const {createPose,clipsFor,shortcuts}=require('../frontend/src/player/showMotion.ts');
  for(const clip of shortcuts(clipsFor(model))){
    const pose=createPose();
    pose.play(clip);
    for(let i=1;i<=clip.duration*60+15;i++){
      assert.ok(pose.update(1/60));
      const t=i/60/clip.duration;
      assert.ok(Math.abs(t-pose.clock.phase-Math.round(t-pose.clock.phase))<1e-7);
    }
    const at=pose.position;
    pose.drag(clip,at);
    assert.equal(pose.update(1),false);
    assert.equal(pose.position,at);
    assert.equal(pose.playing,false);
    pose.set(undefined,0,true);
    for(let i=0;i<60;i++)pose.update(1/60);
    assert.equal(pose.clock.action,'');
  }
});


test('2733 VT03 and adjacent MV-CS004 have separate unobstructed windows throughout folding',async()=>{
  const {scene,get,pitch,fold}=await load();
  const head=get('GunPitch_CAD'),ray=new Raycaster();
  for(const q of [...model.pitch_limits_rad,0])for(const t of [0,.5,1]){
    pitch.rotation.z=q;fold(t);scene.updateMatrixWorld(true);
    for(const [y,z,x] of [[41.1004,-8.325,149.5365],[41.65,-65,177.6128],[41.65,-57,177.6128],[41.65,-73,177.6128]]){
      ray.set(head.localToWorld(v().set(200,y,z).multiplyScalar(.001)),v().set(-1,0,0).transformDirection(head.matrixWorld));
      const hit=ray.intersectObject(scene)[0];
      assert.ok(hit&&Math.abs(200-hit.distance*1000-x)<.015,[q,t,z,hit?.object.name].join());
    }
  }
});

test('2733 round centres clear both elbows and cross the actual pitch bores',async()=>{
  const {scene,get,arm,pitch,fold}=await load();
  const guide=omniGuide(pitch.position.y);
  const solids=surfaces(get,['OmniFeedStand','FoldArm_CAD','GunPitch_CAD']);
  const p=v(),q=v(),min=.0084;
  for(const t of [0,.35,.7,1,.15]){
    pitch.rotation.z=.25*(1-t);fold(t);scene.updateMatrixWorld(true);
    for(const {o,bvh,xf} of solids){
      xf.copy(o.matrixWorld).invert().multiply(arm.matrixWorld);
      for(let i=0;i<=420;i++){
        const s=i/420*guide.length;
        guide.point(s,p);
        if(s+guide.step<=guide.length)assert.ok(guide.point(s+guide.step,q).distanceTo(p)>=2*min-1e-7);
        const hit=bvh.closestPointToPoint(p.applyMatrix4(xf),{},0,min);
        assert.ok(!hit||hit.distance>=min,o.name+' '+s+' '+hit?.distance);
      }
    }
  }
});

test('R4P crank, head and UW01 match the two assemblies and keep their pin distances',async()=>{
  const {scene,get,arm,pitch,yaw,fold}=await load();
  const head=get('GunPitch_CAD'),carrier=get('AntennaCarrier'),link=get('AntennaLink');
  const crank=get('PitchCrank'),rod=get('PitchCoupler'),lead=get('OmniVideoLead');
  assert.equal(lead.parent.parent,head);
  const [motor,joint,lug,B,C,A]=arm.userData.pins;
  const pt=(pair)=>v().set(...pair,0);
  const check=(a,b)=>assert.ok(a.distanceTo(b)<2e-7,[a.toArray(),b.toArray()].join(' vs '));
  const end=(obj,at,pin)=>pt(pin).sub(pt(at)).applyMatrix4(obj.matrix);
  const hinge=arm.position.clone(),height=pitch.position.y;
  const samples=[];
  for(const step of [...Array(195).keys(),...Array(195).keys()].map((n,i)=>i<195?n:194-n)){
    pitch.rotation.z=0;yaw.rotation.y=34.70903170169262*Math.PI/180;
    fold(step/194);scene.updateMatrixWorld(true);
    const upper=pitch.position.clone().applyMatrix4(arm.matrix);
    check(crank.position,pt(motor).applyMatrix4(arm.matrix));
    check(rod.position,end(crank,motor,joint));
    check(end(rod,joint,lug),pt(lug).sub(v().set(0,height,0)).applyAxisAngle(v().set(0,0,1),-3*Math.PI/180*step/194).add(upper));
    check(carrier.position,pt(B).applyMatrix4(arm.matrix));
    check(end(carrier,B,C),end(link,A,C));
    check(link.position,pt(A).add(hinge));
    assert.ok(Math.abs(carrier.rotation.z)<1e-7);
    const snapshot=[...head.matrixWorld.elements,...lead.matrixWorld.elements,...rod.matrixWorld.elements];
    if(samples[step])assert.deepEqual(snapshot,samples[step]);
    else samples[step]=snapshot;
    if(step===194){
      check(upper,v().set(.124268269,.191016332,0));
      check(carrier.position,v().set(.094169262,.172047986,0));
      check(rod.position,v().set(.092045289,.184590280,0));
      assert.ok(Math.abs(arm.rotation.z+head.rotation.z+3*Math.PI/180)<1e-8);
    }
  }
});

test('2733 pitch leaves the lower pair untouched and preserves pending uploads',async()=>{
  const {get,pitch,fold}=await load();
  const {position,normal}=get('OmniLinkHarness').geometry.attributes;
  fold(0);
  const split=2*37*8*3,lower=position.array.slice(0,split);
  for(const attr of [position,normal])attr.clearUpdateRanges();
  pitch.rotation.z=.1;fold(0);
  assert.deepEqual(position.array.subarray(0,split),lower);
  for(const attr of [position,normal]){
    assert.deepEqual(attr.updateRanges,[{start:split,count:attr.array.length-split}]);
  }
  fold(.2);
  for(const attr of [position,normal]){
    assert.deepEqual(attr.updateRanges,[{start:0,count:attr.array.length}]);
  }
});

test('2733 incremental cable bounds follow the complete vertex buffer after pitch and fold changes',async()=>{
  const {get,pitch,fold}=await load();
  const geometry=get('OmniLinkHarness').geometry;
  for(const [a,t] of [[0,0],[.13,0],[-.24,0],[.12,.3],[0,1],[0,.6],[0,0]]){
    pitch.rotation.z=a;fold(t);
    const bounds=geometry.boundingBox.clone(),sphere=geometry.boundingSphere.clone();
    geometry.computeBoundingBox();
    assert.ok(bounds.equals(geometry.boundingBox));
    assert.ok(sphere.equals(geometry.boundingBox.getBoundingSphere(sphere.clone())));
  }
});

test('2733 cable lengths, clearance and repeatability through the full pitch and fold ranges',async()=>{
  const {scene,get,arm,pitch,fold}=await load();
  const pos=get('OmniLinkHarness').geometry.attributes.position;
  const solids=surfaces(get,['Turret_CAD','OmniFeedStand','FoldArm_CAD','GunPitch_CAD','PitchCrank_CAD','PitchCoupler_CAD',
    'Chassis_CAD','AntennaCarrier_CAD','AntennaLink_CAD','OmniFeedHousing','OmniFeedRotor']);
  const lengths=[.057,.057,.068,.068,.121,.121];
  assert.equal(pos.count,lengths.length*37*8);
  const upper=get('OmniCrossHarness'),lower=get('OmniBaseHarness');
  assert.equal(upper.parent,arm);
  assert.equal(lower.parent,get('Turret'));
  const bridges=[upper,lower].map(mesh=>{
    const g=mesh.geometry.clone();
    g.computeBoundingBox();
    assert.ok(g.boundingBox.min.z<-.08&&g.boundingBox.max.z>.07,mesh.name);
    g.boundsTree=new MeshBVH(g);
    return {mesh,g};
  });
  const relative=new Matrix4();
  const pitched=new Set(['GunPitch_CAD','PitchCrank_CAD','PitchCoupler_CAD']);
  const p=v(),q=v(),last=v(),[low,high]=model.pitch_limits_rad;
  fold(0);const neutral=pos.array.slice();
  for(let i=0;i<=8;i++)for(let j=0;j<=(i===4?194:24);j++){
    pitch.rotation.z=low+(high-low)*i/8;
    fold(j/(i===4?194:24));scene.updateMatrixWorld(true);
    for(const {xf,o} of solids)xf.copy(o.matrixWorld).invert().multiply(arm.matrixWorld);
    for(const {mesh,g} of bridges){
      for(const {name,o,bvh} of solids){
        // All other surfaces repeat the same relative pose at every pitch.
        if(i>0&&!pitched.has(name))continue;
        // End blocks and clips seat on these two supports.
        if(name===(mesh===upper?'FoldArm_CAD':'OmniFeedStand'))continue;
        relative.copy(o.matrixWorld).invert().multiply(mesh.matrixWorld);
        if(bvh.intersectsGeometry(g,relative))assert.fail(mesh.name+' '+name+' '+i+' '+j);
      }
    }
    relative.copy(upper.matrixWorld).invert().multiply(lower.matrixWorld);
    assert.ok(!bridges[0].g.boundsTree.intersectsGeometry(bridges[1].g,relative));
    for(let cable=0;cable<lengths.length;cable++){
      let length=0;
      for(let k=0;k<=36;k++){
        const id=(cable*37+k)*8;
        p.fromBufferAttribute(pos,id).add(q.fromBufferAttribute(pos,id+4)).multiplyScalar(.5);
        if(k)length+=p.distanceTo(last);
        last.copy(p);
        if(k<2||k>34)continue; // terminal contact
        const radius=p.distanceTo(q);
        for(const {bvh,box,xf,o} of solids){
          q.copy(p).applyMatrix4(xf);
          if(box.distanceToPoint(q)>radius)continue;
          const hit=bvh.closestPointToPoint(q,{},0,radius);
          if(hit&&hit.distance<radius)assert.fail('loop '+cable+' '+o.name+' '+k+' '+i+' '+j);
        }
      }
      assert.ok(Math.abs(length-lengths[cable])<.00002);
    }
  }
  pitch.rotation.z=0;fold(0);assert.deepEqual(pos.array,neutral);
});


test('2733 drive cover is solid by default and stays off while orbiting the inspection view',async()=>{
  const {createStage}=require('../frontend/src/player/hangarView.ts');
  const stage=createStage(false),{get}=await load();
  const cover=get('OmniYawCover');
  assert.ok(cover.visible&&!cover.material.transparent&&!stage.coverOff);
  stage.select('拆盖');
  assert.ok(stage.coverOff&&stage.pitch<-1&&stage.zoom>1);
  stage.orbit(30,60,480);
  assert.ok(stage.coverOff);
  stage.select('立体');
  assert.ok(!stage.coverOff&&stage.zoom===1);
});
