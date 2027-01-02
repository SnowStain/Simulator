const {test}=require('node:test');
const assert=require('node:assert/strict');
const {robotNotes}=require('../frontend/src/player/robotNotes.ts');
const {clipsFor,createPose,samplePose,shortcuts,travel,legMotion}=require('../frontend/src/player/showMotion.ts');
const catalog=require('../player/catalog.json')['drive/models'];
const ids=catalog.seasons['2027'].legal_models;
test('gallery controls compose and stop on independent releases',()=>{
  const {galleryMotion}=require('../frontend/src/player/galleryMotion.ts');
  for(const id of ids){
    const m=catalog.models[id];
    if(m.drone_count)continue;
    const motion=galleryMotion(m),s=motion.state;
    const tick=()=>motion.update('',0,.02,false);
    for(const [key,direction] of [['前进',[1,0]],['后退',[-1,0]],['左移',[0,1]],['右移',[0,-1]]]){
      motion.reset();motion.inputs.set(key,key);
      for(let i=0;i<55;i++)tick();
      assert.deepEqual([Math.sign(s.forward),Math.sign(s.side)],direction);
      const travel=s.forward+s.side+s.scrollX+s.scrollY;
      motion.inputs.clear();tick();
      assert.ok(Math.abs(s.forward+s.side+s.scrollX+s.scrollY)>Math.abs(travel));
      for(let i=0;i<15;i++)tick();
      assert.equal(Math.hypot(s.vx,s.vy),0);
    }
    motion.reset();
    for(const label of ['前进','小陀螺','自瞄','发射'])motion.inputs.set(label,label);
    tick();assert.equal(s.yaw,0);assert.equal(s.pitch,0);
    s.guidance={aim:.2,pitch:.1};
    for(let i=0;i<23;i++)tick();
    assert.ok(s.forward>0&&s.turn>0&&s.yaw>0&&s.fire>0&&s.fire<1);
    motion.inputs.delete('小陀螺');motion.inputs.delete('发射');
    const {turn,yaw,forward}=s;
    s.guidance={aim:.25,pitch:.1};tick();assert.equal(s.fire,Infinity);
    assert.ok(s.turn>turn&&s.yaw>yaw);
    for(let i=0;i<14;i++)tick();
    const coast=s.turn;
    for(let i=0;i<16;i++)tick();
    if(m.leg_type)assert.ok(Math.abs(Math.sin(s.turn))<1e-9);
    else assert.equal(coast,s.turn);
    assert.ok(s.forward+s.scrollX>forward);
    motion.inputs.clear();
    for(let i=0;i<16;i++)tick();
    const stop=[s.forward,s.side,s.turn,s.yaw,s.pitch,motion.wheel(0)];
    const heading=s.heading;
    for(let i=0;i<133;i++)tick();
    assert.equal(s.target,1);assert.notEqual(s.heading,heading);assert.equal(s.guidance,null);
    tick();tick();assert.ok(s.target>0&&s.target<1);
    for(let i=0;i<30;i++)tick();
    assert.equal(s.target+s.grid+s.spin,0);
    assert.deepEqual([s.forward,s.side,s.turn,s.yaw,s.pitch,motion.wheel(0)],stop);
  }
});
test('diagonal drive and spin ramp independently of frame rate and coast to rest',()=>{
  const {galleryMotion}=require('../frontend/src/player/galleryMotion.ts');
  for(const hz of [30,60,120]){
    const g=galleryMotion(catalog.models[2712]),s=g.state;
    const tick=()=>{
      const before=s.turn;
      g.update('',0,1/hz,true);
      return [Math.hypot(s.vx,s.vy),(s.turn-before)*hz];
    };
    for(const key of ['前进','左移','小陀螺'])g.inputs.set(key,key);
    let previous=[0,0];
    for(let i=0;i<hz;i++){
      const now=tick();
      now.forEach((v,j)=>assert.ok(i<hz/4?v>previous[j]:v>=previous[j]-1e-10));
      previous=now;
    }
    assert.ok(Math.abs(previous[0]-.56)<1e-9);
    g.inputs.clear();
    for(let i=0;i<hz/2;i++){
      const now=tick();
      now.forEach((v,j)=>assert.ok(i<hz/4?v>0&&v<previous[j]:v<=previous[j]+1e-10));
      previous=now;
    }
    assert.deepEqual(previous,[0,0]);
    assert.ok(Math.abs(s.turn-4.5*.9*1.9)<1e-9);
    assert.ok(Math.abs(Math.hypot(s.forward+s.scrollX,s.side+s.scrollY)-.56)<1e-9);
    g.inputs.set('W','前进');tick();g.reset();assert.deepEqual(tick(),[0,0]);
  }
});
test('aim release delay restarts on reacquisition at low frame rates',()=>{
  const {galleryMotion}=require('../frontend/src/player/galleryMotion.ts');
  const g=galleryMotion(catalog.models[305]);
  const tick=dt=>g.update('',0,dt,true);
  for(let i=0;i<2;i++){
    g.inputs.set('mouse2','自瞄');tick(.02);
    g.inputs.clear();tick(2.98);assert.equal(g.state.target,1);
  }
  tick(.03);assert.equal(g.state.target,0);
});
test('gallery spin matches normal Shift and the dual heavy tyres follow their circles',()=>{
  const {galleryMotion}=require('../frontend/src/player/galleryMotion.ts');
  for(const id of ids){
    const m=catalog.models[id];
    if(m.drone_count)continue;
    const g=galleryMotion(m);
    g.inputs.set('ShiftLeft','小陀螺');
    for(let i=0;i<20;i++)g.update('',0,1/60,false);
    const start=g.state.turn;
    for(let i=0;i<60;i++)g.update('',0,1/60,false);
    const rate=[305,2735].includes(m.slot)?12:Math.min(12,m.turret_yaw_rate_rad_s*.9*1.9);
    assert.ok(Math.abs(g.state.turn-start-rate)<1e-9,m.name);
    if(m.slot!==2712)continue;
    const glb=require('node:fs').readFileSync('frontend/public'+m.asset);
    const {nodes}=JSON.parse(glb.subarray(20,20+glb.readUInt32LE(12)));
    for(let i=0;i<4;i++){
      const [x,,z]=nodes.find(n=>n.name==='SteerModule_'+i).translation;
      const a=g.steer(i);
      assert.ok(Math.abs(x*Math.cos(a)-z*Math.sin(a))<1e-9);
      assert.equal(Math.sign(g.wheel(i)),Math.sign(z));
    }
  }
});
test('dual heavy steers at its configured rate before reversing the wheels',()=>{
  const m=catalog.models[2712];
  const motion=require('../frontend/src/player/galleryMotion.ts').galleryMotion(m);
  motion.inputs.set('KeyA','左移');
  motion.update('',0,.02,false);
  assert.equal(motion.steer(0),m.steer_rate_rad_s*.02);
  for(let i=0;i<20;i++)motion.update('',0,.02,false);
  const angle=motion.steer(0),roll=motion.wheel(0);
  assert.equal(angle,Math.PI/2);
  motion.inputs.clear();motion.inputs.set('KeyD','右移');
  motion.update('',0,.02,false);
  assert.equal(angle,motion.steer(0));assert.ok(roll<motion.wheel(0));
  for(let i=0;i<31;i++)motion.update('',0,.02,false);
  assert.equal(angle,motion.steer(0));assert.ok(roll>motion.wheel(0));
});
test('balance drive pivots on opposite wheels before rolling sideways',()=>{
  const {galleryMotion}=require('../frontend/src/player/galleryMotion.ts');
  for(const id of [305,2735])for(const sign of [1,-1]){
    const g=galleryMotion(catalog.models[id]);
    g.inputs.set('drive',sign===1?'左移':'右移');
    for(let i=0;i<10;i++)g.update('',0,.02,false);
    assert.equal(g.state.side,0);assert.equal(g.wheel(0),-g.wheel(1));
    for(let i=0;i<10;i++)g.update('',0,.02,false);
    assert.ok(g.state.side*sign>0);assert.equal(g.state.forward,0);
    assert.equal(g.state.turn,sign*Math.PI/2);
  }
});
test('one click commits a whole burst and repeated taps cannot bypass the second',()=>{
  const {galleryMotion}=require('../frontend/src/player/galleryMotion.ts');
  for(const id of ids){
    const model=catalog.models[id];
    if(model.drone_count)continue;
    const g=galleryMotion(model),times=[];
    const expected=model.role==='heavy'?[0]:[0,50,100,150,200];
    for(let ms=0;ms<=1250;ms+=10){
      if(ms===0||ms===80||ms===510||ms===990||ms===1000)g.pressFire();
      if(ms===700)g.reset();
      g.update('',0,.01,false);
      for(const age of g.launches)times.push(Math.round(ms-age*1000));
    }
    assert.deepEqual(times,[...expected,...expected.map(t=>1000+t)],model.name);
  }
});
test('held fire keeps the same cadence across frame rates and aim changes',()=>{
  const {galleryMotion}=require('../frontend/src/player/galleryMotion.ts');
  for(const id of [305,2711,2712,2774])for(const hz of [8,30,60,144]){
    const g=galleryMotion(catalog.models[id]),times=[];
    g.inputs.set('mouse0','发射');g.pressFire();
    for(let frame=0;frame<3*hz;frame++){
      if(frame===1)g.inputs.set('mouse2','自瞄');
      if(frame===hz+1)g.inputs.delete('mouse2');
      g.update('',0,1/hz,false);
      for(const age of g.launches)times.push(Math.round((frame/hz-age)*1000));
    }
    const shots=[2711,2712].includes(id)?[0]:[0,50,100,150,200];
    assert.deepEqual(times,[0,1000,2000].flatMap(start=>shots.map(t=>start+t)));
  }
});
test('five launches have independent positions even in one render step',()=>{
  const {galleryRounds}=require('../frontend/src/player/galleryRounds.ts');
  const {Group,Vector3}=require('three'),g=galleryRounds(.0084);
  const balls=Array.from({length:g.capacity},()=>new Group()),direction=new Vector3(1,0,0);
  for(let i=0;i<5;i++)g.fire(i*.05,{muzzle:new Vector3(0,1,0),direction},10,direction,new Vector3(),0,0);
  g.step(.01,[],balls);
  assert.equal(new Set(balls.filter(b=>b.visible).map(b=>b.position.x)).size,5);
});
test('spent rounds rebound at the contacted face and survive release',()=>{
  const {galleryRounds}=require('../frontend/src/player/galleryRounds.ts');
  const {Group,Vector3}=require('three');
  const p=new Group(),g=galleryRounds(.0084),balls=Array.from({length:g.capacity},()=>new Group());
  p.position.set(2,1,0);p.scale.setScalar(2);p.rotation.y=-Math.PI/2;
  const direction=new Vector3(1,0,0);
  g.fire(0,{muzzle:new Vector3(0,1,0),direction},25,direction,new Vector3(),0,0);
  g.step(.01,[p],balls);
  g.step(.04,[p],balls);assert.equal(g.hit,0);
  const x=balls[0].position.x;
  g.step(.02,[p],balls);
  assert.ok(Math.abs(balls[0].position.x-x+.35)<1e-6);
  for(let i=0;i<130;i++)g.step(.01,[p],balls);
  assert.equal(balls[0].visible,false);assert.equal(g.hit,-1);
});
test('terrain waits for the driver and permits reversing and another attempt',()=>{
  const {galleryMotion,isCourse}=require('../frontend/src/player/galleryMotion.ts');
  for(const id of ids){
    const model=catalog.models[id];
    const courses=clipsFor(model).map(c=>c.label).filter(isCourse);
    if([2711,2712].includes(id))courses.push('登阶');
    for(const name of courses){
      const g=galleryMotion(model),t=g.terrain.state,keys=g.inputs;
      const step=n=>{for(let i=0;i<n;i++)g.update(name,0,.01,false)};
      const press=key=>keys.set(key,key);
      step(400);assert.equal(t.x,-.82);assert.equal(g.state.forward,0);
      assert.equal(g.wheel(0),0);assert.equal(t.fold,0);
      press('前进');step(240);const blocked=t.x;
      assert.ok(blocked<0&&!t.done,id+' '+name+' ignores obstacle');
      keys.clear();step(220);assert.equal(t.x,blocked);
      press('后退');step(105);keys.clear();assert.ok(t.x<blocked);
      press('前进');
      if(t.tunnel){
        g.terrain.trigger();step(220);assert.ok(t.x>0);g.terrain.trigger();assert.ok(t.low);
      }else if(model.leg_type){
        while(t.x<-.51)step(1);
        g.terrain.trigger();
      }else{
        press('登阶');
        for(let i=0;i<300&&t.lift<.1;i++)step(1);
        assert.ok(t.lift>=.1&&t.lift<.2);
        keys.clear();
        const hold=[t.x,t.lift,t.rear];step(50);assert.deepEqual([t.x,t.lift,t.rear],hold);
        press('前进');press('登阶');
      }
      step(500);assert.ok(t.done,id+' '+name+' '+JSON.stringify(t));
      if(t.step){assert.equal(t.rear,0);if(!model.leg_type)assert.equal(t.lift,.2);}
      const exit=galleryMotion(model);
      exit.terrain.select(name);
      Object.assign(exit.terrain.state,t);
      exit.state.course=1;
      let finished=false;
      for(let i=0;i<500&&!finished;i++){
        const prior=exit.state.course;
        exit.update(name,0,.01,false);
        finished=exit.finishCourse(.01,false);
        assert.ok(exit.state.course<=prior);
      }
      assert.ok(finished);assert.equal(exit.terrain.state.kind,'');
      assert.equal(exit.state.course+exit.state.lift+exit.state.rear,0);
      const retry=galleryMotion(model);
      retry.terrain.select(name);retry.state.lift=.2;retry.state.rear=.17;retry.reset();
      assert.equal(retry.state.lift+retry.state.rear,0);
      keys.clear();press('后退');
      if(!t.tunnel&&!t.step){
        for(let i=0;i<150&&t.x>.51;i++)step(1);
        assert.ok(t.x<=.51&&g.state.vx<0);
        g.terrain.trigger();
      }
      step(620);assert.ok(t.x<0&&!t.done,id+' '+JSON.stringify(t));
    }
  }
});
test('sight needs a visible plate and stops steering on loss',()=>{
  const {galleryMotion}=require('../frontend/src/player/galleryMotion.ts');
  const {gallerySight}=require('../frontend/src/player/gallerySight.ts');
  const {Vector3}=require('three');
  const m=catalog.models[305],motion=galleryMotion(m),sight=gallerySight(0,m);
  const v=new Vector3(0,1,0),lens={vision:v,muzzle:v,visionForward:new Vector3(1,0,0),visionUp:v,base:new Vector3(),detectorReady:true};
  const acquire=([x,y,z])=>{
    const panel=new (require('three').Group)();
    panel.position.set(2*x,2*z,-2*y);panel.rotation.y=-Math.PI/2;
    return sight.acquire(lens,[panel],motion);
  };
  assert.ok(acquire([1,.2,.6]).aim>0);
  for(const point of [[1,1,.5],[-1,0,.5],[14,0,.5]])assert.equal(acquire(point),null);
  motion.terrain.select('过洞收展');
  lens.muzzle=new Vector3(0,.54,0);motion.state.scrollX=-.25;
  assert.equal(acquire([1,0,.27]),null);
  lens.detectorReady=false;assert.equal(acquire([1,.1,.5]),null);
});
test('gallery discrete actions reach their final frame and can run again',()=>{
  const {isCourse}=require('../frontend/src/player/galleryMotion.ts');
  for(const id of ids){
    const m=catalog.models[id];
    for(const clip of clipsFor(m)){
      if(isCourse(clip.label))continue;
      const pose=createPose();
      pose.play(clip,true);
      for(let i=0;i<800&&pose.playing;i++)pose.update(.02);
      assert.ok(!pose.playing&&pose.clock.phase>.999,id+' '+clip.label);
      pose.update(.1);assert.ok(pose.clock.phase>.999);
      pose.play(clip,true);assert.equal(pose.clock.phase,0);
    }
  }
});
test('drone guard contacts the base once and recoils before returning',()=>{
  const {contactTime,baseX,strikePose,deckTime}=require('../frontend/src/player/galleryFlight.ts');
  for(const id of [2761,2764]){
    const r=catalog.models[id].drone.radius_m;
    const x=t=>strikePose(t,.075,r).position;
    const t=contactTime;
    assert.ok(Math.abs(x(t)+r-baseX)<1e-8);
    for(let i=0;i<1200;i++)assert.ok(x(i/100)+r<=baseX+1e-8);
    assert.ok(Math.abs((x(t)-x(t+.0001))/(x(t)-x(t-.0001))-.35)<.001);
    assert.ok(Math.abs(x(t)-x(t+3)-.45)<1e-8);
    assert.ok(Math.abs(x(12)-x(0))<1e-8);assert.equal(deckTime(12),8);
  }
});

for(const id of [2711,2712])test('gallery end-effector keys drive the assembled linkage '+id,async()=>{
  const {galleryArm,directions,sections,sectionOf}=require('../frontend/src/player/galleryArm.ts');
  const {bindHeavyConcept,previewHeavy,heavyUnit,demoCore}=require('../frontend/src/heavyConcept.ts');
  const {bindDualHeavy}=require('../frontend/src/dualHeavy.ts');
  const {GLTFLoader}=require('three/examples/jsm/loaders/GLTFLoader.js');
  const {Vector3}=require('three');
  const model=catalog.models[id],control=galleryArm(model.asset);
  assert.deepEqual(new Set(clipsFor(model).map(c=>sectionOf(c.label))),new Set(sections));
  const bytes=require('node:fs').readFileSync(require('node:path').join(__dirname,'../frontend/public',model.asset));
  const root=(await new GLTFLoader().parseAsync(Uint8Array.from(bytes).buffer,'')).scene;
  const single=id===2711?bindHeavyConcept(root,heavyUnit()):null;
  const dual=single?null:bindDualHeavy(root,true),core=demoCore();
  control.section='机械臂';
  for(const key of Object.keys(directions)){
    control.reset();control.keys.add(key);
    for(let i=0;i<22;i++)assert.ok(control.update(.02));
    if(single)previewHeavy(single,0,false,core,undefined,-1,0,control.hands[0].angles);
    dual?.workshopPose(0,0);
    for(const h of control.hands){
      const arm=dual?.arms.find(a=>a.s===h.s);
      arm?.set(h.angles,.043);
      const p=arm?arm.tcp.getWorldPosition(new Vector3()):root.getObjectByName('HCSideGrip').localToWorld(new Vector3(.1,0,0));
      assert.ok(p.distanceTo(h.point)<1e-6);
      assert.ok(Math.abs(p.distanceTo(h.home)-.0968)<1e-6);
    }
    for(let i=0;i<200;i++){
      control.update(.02);
      for(const h of control.hands){
        const bend=dual?h.angles[3]:-h.angles[2];
        assert.ok(bend>=4*Math.PI/180&&bend<=176*Math.PI/180);
      }
    }
    assert.ok(control.limited);
    control.keys.clear();
    assert.equal(control.update(.05),false);
  }
  control.reset();control.side=dual?-1:0;control.keys.add('KeyW');
  for(let i=0;i<250;i++)control.update(.02);
  assert.ok(control.limited);
  control.keys.clear();control.keys.add('KeyS');
  assert.ok(control.update(.02));
  if(dual)assert.ok(control.hands.find(h=>h.s===1).point.equals(control.hands.find(h=>h.s===1).home));
  core.dispose();
});

test('hangar lights keep turning between cues and respect reduced motion',()=>{
  const cue=require('../frontend/src/player/hangarLightCue.ts').lightCue();
  for(let i=0;i<90;i++)cue.advance(.02,0,0,false);
  const turn=cue.turn;
  for(let i=0;i<1500;i++)cue.advance(.02,0,0,false);
  assert.ok(cue.running&&cue.energy===0&&cue.turn>turn);
  cue.advance(.02,1,0,false);
  assert.ok(cue.running&&cue.energy>0);
  cue.advance(.02,1,.5,false);
  assert.equal(cue.lift,1);
  cue.advance(.02,1,0,false);
  assert.ok(cue.seat<.05&&cue.lift===0);
  cue.advance(.02,1,1,true);
  assert.ok(!cue.running&&cue.energy===0);
});
test('ore operations finish once, remain inspectable and allow direct control',()=>{
  const {oreSteps}=require('../frontend/src/player/showMotion.ts');
  for(const [id,labels] of [[2711,['取矿','兑矿']],[2712,['双臂取矿','四级兑矿']]]){
    const clips=clipsFor(catalog.models[id]);
    assert.deepEqual(clips.slice(0,2).map(c=>c.label),labels);
    for(const clip of clips.slice(0,2)){
      const pose=createPose();
      pose.play(clip);
      for(let i=0;i<45;i++)pose.update(1/60);
      const hold=pose.position;
      pose.set(clip,hold,false);
      assert.equal(pose.update(.05),false);
      assert.equal(pose.position,hold);
      pose.play(clip);
      for(let i=0;i<700;i++)pose.update(1/60);
      assert.equal(pose.position,1);
      assert.equal(pose.update(.05),false);
      assert.equal(oreSteps[clip.label].at(-1)[1],clip.duration);
      pose.play(clip);assert.equal(pose.position,0);
    }
  }
});
for(const id of [305,2771])test('head exchange keeps the chassis and returns to the same pitch datum '+id,async()=>{
  const {GLTFLoader}=require('three/examples/jsm/loaders/GLTFLoader.js');
  const {prepareRobotScene}=require('../frontend/src/customModels.ts');
  const {cloneForTeam}=require('../frontend/src/teamMaterials.ts');
  const {bindHeadSwap}=require('../frontend/src/player/headSwap.ts');
  const {installFeedLight}=require('../frontend/src/feedLight.ts');
  const {gimbals}=require('../frontend/src/player/formation.ts');
  assert.equal(gimbals[2735],undefined);
  async function load(asset){
    const data=require('node:fs').readFileSync(require('node:path').join(__dirname,'../frontend/public',asset));
    const {scene}=await new GLTFLoader().parseAsync(Uint8Array.from(data).buffer,'');
    return cloneForTeam(prepareRobotScene(scene,asset,false),'blue');
  }
  const robot=await load(gimbals[id].base),alternate=await load(gimbals[id].alternate);
  installFeedLight(robot);
  const a=robot.getObjectByName('GunPitch'),b=alternate.getObjectByName('GunPitch');
  const wheel=robot.getObjectByName('Wheel_0'),rest=wheel.position.clone(),pivot=a.position.clone();
  const swap=bindHeadSwap(robot,alternate,false);
  swap.attach();
  a.rotation.z=.2;
  let separated=false,last=a.position.clone();
  for(let i=0;i<120;i++){
    const moving=swap.update(true,.016,false,i*.21);
    assert.ok(wheel.position.equals(rest));
    assert.ok(a.position.distanceTo(last)<.015);
    if(a.visible&&b.visible&&Math.abs(a.position.z-b.position.z)>.25)separated=true;
    assert.ok(a.visible||b.visible);
    last.copy(a.position);
    if(!moving)break;
  }
  assert.ok(separated&&!a.visible&&b.visible);
  assert.equal(a.parent,null);
  assert.ok(b.parent&&swap.muzzle);
  assert.ok(b.position.equals(pivot)&&b.quaternion.equals(a.quaternion));
  assert.equal(b.getObjectByName('GunPitch_CAD').userData.friction_wheels,3);
  assert.ok(b.getObjectByName('FeedFluorescence').visible);
  for(let i=0;i<30;i++)swap.update(false,.016,false,0);
  const mid=b.position.clone();
  swap.update(true,.016,false,0);
  assert.ok(mid.distanceTo(b.position)<.015);
  assert.equal(swap.update(false,0,true,0),false);
  assert.ok(a.visible&&!b.visible&&a.position.equals(pivot));
  assert.equal(b.parent,null);
  swap.detach();
  assert.equal(b.parent,null);
});
test('every playable robot has a sourced dossier and independently adjustable mechanisms',()=>{
  assert.deepEqual(Object.keys(robotNotes).map(Number),[...ids].sort((a,b)=>a-b));
  for(const id of ids){
    const model=catalog.models[id],clips=clipsFor(model);
    const [name,history,guide,source]=robotNotes[id];
    assert.ok(name&&history&&guide&&source[0]&&new URL(source[1]).protocol==='https:');
    assert.ok(clips.length>1);
    assert.equal(new Set(clips.map(c=>c.label)).size,clips.length);
    const pose=createPose(),clock={};
    assert.equal(shortcuts(clips).length,3);
    assert.equal(pose.clock.action,'');
    clips.forEach(clip=>{
      samplePose(clock,clip,.5);
      assert.equal(clock.action,clip.label);
      assert.equal(clock.phase,.5);
      assert.equal(clock.current,clip.at+clip.duration/2);
      const range=travel(clip);
      pose.set(clip,range.stop,true);
      for(let j=0;j<90;j++)pose.update(.02);
      const stopped={...pose.clock};
      assert.equal(pose.update(5),false);
      assert.deepEqual(pose.clock,stopped);
      pose.set(clip,range.min,false);
      pose.set(clip,range.stop,false);
      assert.deepEqual(pose.clock,stopped);
      for(let i=0;i<=100;i++){
        pose.set(clip,range.min+(1-range.min)*i/100,false);
        assert.ok(pose.clock.phase>=0&&pose.clock.phase<1);
        if(model.leg_type){
          const frame=legMotion(model,pose.clock);
          assert.ok(Object.values(frame).every(Number.isFinite));
          assert.ok(frame.length>=model.leg_min_m-1e-8&&frame.length<=model.leg_max_m+1e-8);
        }
      }
    });
    pose.set(undefined,0,false);
    assert.deepEqual(pose.clock,{current:0,action:'',phase:0});
  }
});

for(const id of [305,2733,2734,2735,2736,2737,2738,2771,2773,2774,2775,2776])test('prepared drives keep shaft centres during rotation '+id,async()=>{
  const {GLTFLoader}=require('three/examples/jsm/loaders/GLTFLoader.js');
  const {prepareRobotScene}=require('../frontend/src/customModels.ts');
  const {bindLauncherRollers}=require('../frontend/src/robotRig.ts');
  const {bindFoldingOmni}=require('../frontend/src/foldingOmni.ts');
  const {Vector3}=require('three');
  const count=root=>{
    let total=0;
    root.traverse(n=>{if(n.isMesh)total+=n.geometry.index?.count??n.geometry.attributes.position.count;});
    return total;
  };

    const url=catalog.models[id].asset;
    const data=require('node:fs').readFileSync(require('node:path').join(__dirname,'../frontend/public',url));
    const {scene}=await new GLTFLoader().parseAsync(Uint8Array.from(data).buffer,'');
    const before=count(scene.getObjectByName('GunPitch'));
    const root=prepareRobotScene(scene,url,false);
    const get=name=>{const node=root.getObjectByName(name);assert.ok(node,id+' '+name);return node;};
    // The original TDT pitch batch also held the old guard and objective.
    if(id===2774)assert.equal(count(get('GunPitch')),before-9648+count(get('HikCamera')));
    const drive=bindLauncherRollers(root);
    const wheels=id===2774?[0,1,2].map(i=>get('TdtFriction'+i))
      :id===2734?[get('DriveLeft'),get('DriveRight')]
      :id===2735?[get('OriginLeftRoller'),get('OriginRightRoller')]
      :[get('LeftRoller'),get('RightRoller')];
    const point=wheel=>wheel.localToWorld(new Vector3());
    if((id===2736||id===2775)&&root.getObjectByName('TaurusCameraPlate')){
      const parts=require('./rm26/taurusCad.json');
      const indices=(...ids)=>ids.reduce((n,id)=>n+Buffer.from(parts['head_'+id][2],'base64').length/2,0);
      for(const [i,wheel] of wheels.entries()){
        assert.ok(wheel.position.distanceTo(new Vector3(.066,0,i?.036:-.036))<1e-8);
        assert.equal(wheel.parent,get('GunPitch'));
        assert.equal(count(wheel),i?indices(42,43):indices(44,45));
      }
      assert.equal(count(get('Launcher3508Motors')),indices(41,110,92,93));
    }else if(id!==2774){
      const donor=require('../frontend/src/launcher3508.json');
      const verify=(mesh,ref)=>{
        for(const key of ['position','normal','color','index']){
          const a=(key==='index'?mesh.geometry.index:mesh.geometry.attributes[key]).array;
          assert.equal(Buffer.from(a.buffer,a.byteOffset,a.byteLength).toString('base64')===ref[key],true,id+' '+key);
        }
        for(const [k,v] of Object.entries(ref.material))assert.equal(mesh.material[k],v);
      };
      verify(wheels[0],donor.left);
      verify(wheels[1],donor.right);
      assert.ok(Math.abs(wheels[0].position.distanceTo(wheels[1].position)-.0735)<1e-8);
      const motor=get('Launcher3508Motors');
      verify(motor,donor.motors);
      if(id===305||id===2771){
        // Replace exactly the two stock wheel solids and both end covers.
        const original=2*912+1632,oldOptics=1416;
        assert.equal(count(get('GunPitch')),before-original-oldOptics+count(get('HikCamera'))+count(motor)+count(wheels[0])+count(wheels[1]));
      }
      for(const wheel of wheels){
        const p=wheel.geometry.attributes.position;
        const y=[],ring=[];
        for(let i=0;i<p.count;i++){
          const r=Math.hypot(p.getX(i),p.getZ(i));
          y.push(p.getY(i));
          if(r>.022)ring.push([r,p.getY(i)]);
        }
        assert.ok(Math.abs(Math.min(...y)+.0115)<.0005&&Math.abs(Math.max(...y)-.0319)<.0005);
        assert.ok(ring.length>0&&ring.every(([r,v])=>Math.abs(Math.abs(v)-.0105)<1e-7&&
          Math.min(Math.abs(r-.030),Math.abs(r-.023))<1e-7));
      }
    }
    const centres=wheels.map(point);
    for(const angle of [1.7,5,.2,0]){
      drive(angle);
      wheels.forEach((w,i)=>{
        assert.ok(point(w,i).distanceTo(centres[i])<1e-7);
        assert.equal(id===2774?w.rotation.z:w.rotation.y,angle*(id!==2774&&i?-1:1));
      });
    }
    if(id===2776){
      const fold=bindFoldingOmni(root),table=get('LiftTable'),top=table.position.y;
      for(const p of [1,.4,0]){
        fold(p);
        for(const name of ['LiftScrew','RearLiftScrew'])
          assert.ok(Math.abs(get(name).rotation.y/(2*Math.PI)-(table.position.y-top)*56/.132)<1e-6);
      }
    }
});

test('heavy arm clips isolate each shaft and retain both driven ratios',async()=>{
  const {bindHeavyConcept,previewHeavy,heavyUnit,demoCore}=require('../frontend/src/heavyConcept.ts');
  const {GLTFLoader}=require('three/examples/jsm/loaders/GLTFLoader.js');
  const bytes=require('node:fs').readFileSync(require('node:path').join(__dirname,'../frontend/public',catalog.models[2711].asset));
  const root=(await new GLTFLoader().parseAsync(Uint8Array.from(bytes).buffer,'')).scene;
  const rig=bindHeavyConcept(root,heavyUnit()),core=demoCore();
  const node=name=>root.getObjectByName(name);
  const state=()=>[rig.yaw.rotation.y,rig.shoulder.rotation.z,node('HCEndPitch').rotation.z,node('HCInputRoll').rotation.x,node('HCWristPitch').rotation.z,rig.tool.rotation.x,rig.jaws[0].position.y];
  for(let i=0;i<7;i++){
    previewHeavy(rig,0,true,core,undefined,i,0);
    const initial=state();
    previewHeavy(rig,0,true,core,undefined,i,1);
    state().forEach((v,j)=>assert.equal(Math.abs(v-initial[j])>1e-6,i===j,'axis '+i+' joint '+j));
    assert.equal(node('HCPinion').rotation.z,-state()[2]*30/17);
    assert.equal(node('HCPulley').rotation.x,-2*state()[5]);
  }
  core.dispose();
});

for(const url of [catalog.models[2712].asset,catalog.builtin_skins.find(s=>s.id==='balance-three').asset,catalog.builtin_skins.find(s=>s.id==='dogleg-three').asset]){
  test('all three roller shafts return to the exported pose '+url,async()=>{
    const {GLTFLoader}=require('three/examples/jsm/loaders/GLTFLoader.js');
    const {prepareRobotScene}=require('../frontend/src/customModels.ts');
    const {bindLauncherRollers}=require('../frontend/src/robotRig.ts');
    const bytes=require('node:fs').readFileSync(require('node:path').join(__dirname,'../frontend/public',url));
    const {scene}=await new GLTFLoader().parseAsync(Uint8Array.from(bytes).buffer,'');
    const root=prepareRobotScene(scene,url,false);
    const shafts=[0,1,2].map(i=>root.getObjectByName((url===catalog.models[2712].asset?'HCSpin':'DoglegRoller')+i));
    const rest=shafts.map(o=>o.quaternion.clone());
    const drive=bindLauncherRollers(root);
    drive(1.2);
    shafts.forEach((o,i)=>assert.ok(Math.abs(rest[i].angleTo(o.quaternion)-1.2)<1e-5));
    drive(0);
    shafts.forEach((o,i)=>assert.ok(o.quaternion.equals(rest[i])));
  });
}

const feedModels=ids.map(id=>catalog.models[id]);
feedModels.push({role:'sentry',asset:catalog.builtin_skins.find(s=>s.id==='dogleg-three').asset});
for(const {asset,role} of feedModels)test('17 mm fluorescence follows the pitch axis '+asset,async()=>{
  const {GLTFLoader}=require('three/examples/jsm/loaders/GLTFLoader.js');
  const {prepareRobotScene}=require('../frontend/src/customModels.ts');
  const {installFeedLight}=require('../frontend/src/feedLight.ts');
  const {Vector3}=require('three');
  const bytes=require('node:fs').readFileSync(require('node:path').join(__dirname,'../frontend/public',asset));
  const {scene}=await new GLTFLoader().parseAsync(Uint8Array.from(bytes).buffer,'');
  const root=prepareRobotScene(scene,asset,false);
  const light=installFeedLight(root);
  if(role!=='infantry'&&role!=='sentry'){assert.equal(light,undefined,asset);return;}
  assert.ok(light,asset);
  const pitch=root.getObjectByName('GunPitch'),muzzle=pitch.getObjectByName('MuzzleSpeedModule');
  const omni=asset===catalog.models[2733].asset;
  assert.equal(light.parent,omni?pitch.getObjectByName('GunPitch_CAD'):pitch);
  const fold=omni?require('../frontend/src/rmCad.ts').bindFoldingOmni(root):undefined;
  assert.ok(light.material.depthTest&&!light.material.depthWrite);
  light.geometry.computeBoundingBox();
  for(const angle of [-.4,0,.65]){
    pitch.rotation.z=angle;
    fold?.(Math.abs(angle));
    const end=light.localToWorld(new Vector3(light.geometry.boundingBox.max.x,0,0));
    assert.ok(end.distanceTo(muzzle.getWorldPosition(new Vector3()))<.001,asset);
    const centre=light.worldToLocal(muzzle.getWorldPosition(new Vector3()));
    assert.ok(centre.x>.09&&Math.hypot(centre.y,centre.z)<1e-6,asset);
  }
});
test('both drag axes orbit a fixed point, including at each pole and at 3x',()=>{
  const {createStage,orbitCamera}=require('../frontend/src/player/hangarView.ts');
  const {Vector3,PerspectiveCamera}=require('three');
  for(const air of [true,false])for(const zoom of [1,3]){
    const stage=createStage(air),camera=new PerspectiveCamera(33,1,.05,45);
    camera.zoom=zoom;camera.updateProjectionMatrix();
    const pivot=new Vector3(.18,.7,-.23);
    for(const [dx,dy] of [[0,90],[80,0],[10,4000],[0,-4000],[0,9000]]){
      const {pitch,yaw}=stage;
      stage.orbit(dx,dy,410);
      if(dx)assert.notEqual(stage.yaw,yaw);
      if(dy)assert.notEqual(stage.pitch,pitch);
      orbitCamera(camera,pivot,4,stage.yaw,stage.pitch);
      camera.updateMatrixWorld();
      assert.ok(Math.abs(camera.position.distanceTo(pivot)-4)<1e-8);
      const projected=pivot.clone().project(camera);
      assert.ok(Math.hypot(projected.x,projected.y)<1e-8);
      assert.ok(Math.abs(stage.pitch)<Math.PI/2);
    }
  }
});
