const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),ts=require('typescript');

// Exercise the same private cockpit functions without a renderer or room.
const source=fs.readFileSync(path.join(__dirname,'../frontend/src/pilot.tsx'),'utf8');
const code=ts.transpileModule(source+'\nexport {command,steeringCadence,SEND_MS,REFRESH_MS,serialJumpKey,applyMouseMotion};',{
  fileName:'pilot.tsx',compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX},
}).outputText;
const scope={exports:{},require:id=>id.startsWith('.')?{}:require(id)};
vm.runInNewContext(code,scope);
const {command,steeringCadence,SEND_MS,REFRESH_MS}=scope.exports;
test('305 jumps on a single Z edge or Space, never from repeats or browser shortcuts',()=>{
  const {serialJumpKey}=scope.exports;
  assert.equal(serialJumpKey(305,{code:'KeyZ'}),'high');
  assert.equal(serialJumpKey(305,{code:'KeyZ',repeat:true}),undefined);
  assert.equal(serialJumpKey(305,{code:'KeyZ'}),'high');
  assert.equal(serialJumpKey(305,{code:'Space'}),'quick');
  assert.equal(serialJumpKey(305,{code:'Space',ctrlKey:true}),undefined);
  assert.equal(serialJumpKey(305,{code:'KeyZ',ctrlKey:true}),undefined);
  assert.equal(serialJumpKey(2733,{code:'KeyZ'}),undefined);
});
const input=(codes=[],spin=0,fire=false,yaw=0)=>command(yaw,0,new Set(codes),spin,{fire,boost:false,limit:65});

const {applyMouseMotion,YAW_SENSITIVITY,PITCH_SENSITIVITY}=scope.exports;
const motion=(movementX,movementY=0)=>({movementX,movementY});
test('a locked pointer spike cannot turn the sight, steering or movement, and the next sample still works',()=>{
  const aim={yaw:-.01,pitch:.1};
  const drive=()=>command(aim.yaw,aim.pitch,new Set(['KeyW']),0,{fire:false,boost:false,limit:65});
  const before=drive();
  for(const event of [motion(765),motion(-880,30),motion(748,26),motion(-356,-52),
    motion(1,765),motion(NaN),motion(0,Infinity)]){
    assert.equal(applyMouseMotion(aim,event,1),false);
    assert.deepEqual(drive(),before);
  }
  assert.ok(applyMouseMotion(aim,motion(7,-3),1));
  const after=drive();
  assert.ok(Math.abs(after.aim-(-.01+7*YAW_SENSITIVITY))<1e-12);
  assert.equal(after.heading,after.aim);
  assert.equal(after.pitch,.1+3*PITCH_SENSITIVITY);
});

test('a fast flick survives coalescing and a bad sample inside it is discarded exactly once',()=>{
  const flick=Array.from({length:15},()=>motion(-51,1));
  const batch={...motion(-765,15),getCoalescedEvents:()=>flick};
  for(const zoom of [1,1/2.5]){
    const aim={yaw:0,pitch:0};
    assert.ok(applyMouseMotion(aim,batch,zoom));
    assert.ok(Math.abs(aim.yaw+765*YAW_SENSITIVITY*zoom)<1e-12);
    assert.ok(Math.abs(aim.pitch+15*PITCH_SENSITIVITY*zoom)<1e-12);
    const withSpike={...motion(-17,41),getCoalescedEvents:()=>[...flick,motion(748,26)]};
    const repeated={yaw:0,pitch:0};
    assert.ok(applyMouseMotion(repeated,withSpike,zoom));
    assert.deepEqual(repeated,aim);
  }
});

test('empty coalesced input falls back to the event, pitch stops are applied in sample order',()=>{
  const aim={yaw:0,pitch:.78};
  assert.ok(applyMouseMotion(aim,{...motion(23),getCoalescedEvents:()=>[]},1));
  assert.equal(aim.yaw,23*YAW_SENSITIVITY);
  assert.ok(applyMouseMotion(aim,{...motion(0),getCoalescedEvents:()=>[motion(0,-10),motion(0,10)]},1));
  assert.equal(aim.pitch,.78-10*PITCH_SENSITIVITY);
});

test('follow the gimbal at rest, turning, strafing and in reverse; spin and coast remain independent',()=>{
  for(const yaw of [0,Math.PI/2,-Math.PI/2,Math.PI*2+0.01,Math.PI*2-0.01]){
    for(const key of ['KeyW','KeyA','KeyS','KeyD']){
      const moving=input([key],0,false,yaw);
      assert.equal(moving.yaw_rate,undefined);
      assert.equal(moving.heading,moving.aim);
      assert.ok(Math.abs(Math.hypot(...moving.move)-1)<1e-8);
      const along=moving.move[0]*Math.cos(yaw)+moving.move[1]*Math.sin(yaw);
      assert.ok(Math.abs(along-(key==='KeyW'?1:key==='KeyS'?-1:0))<1e-8);
    }
    for(const keys of [[],['KeyW','KeyS']]){
      const park=input(keys,0,false,yaw);
      assert.equal(Math.hypot(...park.move),0);
      assert.equal(park.heading,park.aim);
      assert.equal(park.yaw_rate,undefined);
      assert.notEqual(park.brake,false);
    }
    const side=input(['KeyX','KeyA'],0,false,yaw);
    assert.equal(side.heading,side.aim);
    assert.equal(side.brake,undefined);
    assert.equal(side.climb,undefined);
    assert.ok(Math.abs(Math.hypot(...side.move)-1)<1e-8);
    const spinning=input([],1,false,yaw);
    assert.equal(spinning.yaw_rate,1);
    assert.equal(spinning.heading,undefined);
    assert.equal(input([],0,false,yaw).heading,spinning.aim);
  }
});

test('305 turns onto a lateral course only while strafing and restores the same nose for W and S',()=>{
  const action=(...keys)=>command(-Math.PI/2,0,new Set(keys),0,{fire:false,boost:false,limit:65,twoWheels:true});
  for(const keys of [['KeyA'],['KeyD'],['KeyW','KeyD'],['KeyS','KeyD']]){
    const a=action(...keys);
    const along=a.move[0]*Math.cos(a.heading)+a.move[1]*Math.sin(a.heading);
    assert.ok(Math.abs(along-(keys.includes('KeyS')?-1:1))<1e-8);
    assert.equal(action().heading,a.aim);
  }
  assert.equal(action('KeyW').heading,action('KeyS').heading);
  assert.equal(action().heading,action('KeyW').heading);
});

test('an outstanding refresh cannot stall a change or reject a newer press',()=>{
  const send=steeringCadence();
  send(input(),undefined,false,0).done();
  assert.equal(send(input(),undefined,false,SEND_MS),null);
  const refresh=send(input(),undefined,false,REFRESH_MS);
  assert.equal(refresh.refresh,true);
  assert.equal(send(input(),undefined,false,REFRESH_MS*2),null);
  const down=send(input(['KeyW']),undefined,true,REFRESH_MS*2+1);
  assert.equal(down.refresh,false);
  assert.equal(refresh.failed(),false);
  refresh.done();
  down.done();
  const up=send(input(),undefined,true,REFRESH_MS*2+2);
  assert.equal(up.refresh,false);
  up.done();
  assert.equal(send(input([],0,false,0.4),undefined,false,REFRESH_MS*2+3).refresh,false);
});

test('taps, trigger releases, orders and failed requests always use the ordered lane',()=>{
  const send=steeringCadence();
  const fire=input([],0,true);
  let t=0;
  for(const action of [input(),fire,input(),fire,input(),{...input(),buy_ammo:{remote:false,amount:20}},
    {...input(),buy_ammo:{remote:false,amount:20}},{...input(),jump:0.5},{...input(),jump:0.5}]){
    const packet=send(action,undefined,false,t++);
    assert.equal(packet.refresh,false);
    packet.done();
  }
  const rejected=send(input(),undefined,false,t++);
  assert.equal(rejected.failed(),true);
  rejected.done();
  assert.equal(send(input(),undefined,false,t++).refresh,false);
});

test('only a changed continuous level may leave the next input slot free',()=>{
  const send=steeringCadence();
  const motion=input(['KeyW']);
  assert.equal(send(motion,undefined,false,0).canPipeline,true);
  assert.equal(send(motion,undefined,false,REFRESH_MS).canPipeline,false);
  assert.equal(send(input(),undefined,true,110).canPipeline,false);
  assert.equal(send(input([],0,true),undefined,true,120).canPipeline,false);
  assert.equal(send(input(),'blue-3',false,130).canPipeline,false);
  assert.equal(send({...motion,jump:1},undefined,false,140).canPipeline,false);
  assert.equal(send({...motion,rune_start:true},undefined,false,145).canPipeline,false);
  assert.equal(send({...motion,buy_ammo:{remote:false,amount:20}},undefined,false,150).canPipeline,false);
});

test('X climbs under throttle and F never climbs, release keeps natural braking',()=>{
  const drive=(...keys)=>command(0,0,new Set(keys),0,{fire:false,boost:false,limit:65,climb:true});
  assert.equal(drive('KeyF','KeyW').climb,undefined);
  assert.equal(drive('KeyX','KeyW').climb,1);
  assert.equal(drive('KeyX','KeyW').move[0],1);
  assert.equal(drive('KeyX','KeyW').brake,undefined);
  assert.equal(drive('KeyX').move[0],0);
  assert.equal(drive().climb,undefined);
  assert.equal(drive().brake,undefined);
});

const runeSource=fs.readFileSync(path.join(__dirname,'../frontend/src/pilotRune.ts'),'utf8');
const runeScope={exports:{}};
vm.runInNewContext(ts.transpileModule(runeSource,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,runeScope);
const {RunePress,runeAvailability,runeWindow}=runeScope.exports;
const pilot={alive:true,role:'infantry',team:'red'};
const live=(time=0,overrides={})=>({status:'running',time,runes:{red:{status:'idle',small_chances:1,large_chances:0,...overrides}}});

test('F requires one uninterrupted two-second hold, survives keyup before sampling, ends on acknowledgment',()=>{
  const p=new RunePress();
  p.begin(0);
  assert.equal(p.sample(1999,live(),pilot),false);
  p.release(1999);
  assert.equal(p.sample(2000,live(),pilot),false);
  p.begin(2100);p.begin(3000);
  assert.equal(p.progress(3100),.5);
  p.release(4100);
  assert.equal(p.sample(4100,live(),pilot),true);
  assert.equal(p.sample(4150,live(),pilot),true);
  assert.equal(p.sample(4200,live(4,{status:'activating'}),pilot),false);
  assert.equal(p.sample(30000,live(30),pilot),false);
  p.begin(31000);p.clear();
  assert.equal(p.sample(34000,live(),pilot),false);
  p.begin(35000);
  assert.equal(p.sample(37000,live(),pilot),true);
  assert.equal(p.sample(39000,live(),pilot),false);
});
test('F obeys eligibility, independent chances and the stage change',()=>{
  for(const robot of [{role:'heavy'},{alive:false},{weak:true},{red_card:true}])
    assert.ok(runeAvailability(live(),{...pilot,...robot}));
  assert.equal(runeAvailability(live(),{...pilot,role:'sentry'}),null);
  assert.ok(runeAvailability(live(120,{status:'active'}),pilot));
  assert.ok(runeAvailability(live(179,{small_chances:0,large_chances:1}),pilot));
  assert.ok(runeAvailability(live(180),pilot));
  assert.equal(runeAvailability(live(180,{small_chances:0,large_chances:1}),pilot),null);
  const press=new RunePress();press.begin(0);
  assert.equal(press.sample(1000,live(),{...pilot,weak:true}),false);
  assert.equal(press.sample(2000,live(),pilot),false);
});
test('pair and first-hit clocks never exceed the overall 20 s window',()=>{
  const state={started:180,hit_deadline:182.5,pair_deadline:0};
  assert.equal(runeWindow(state,181).left,1.5);
  assert.equal(runeWindow({...state,pair_deadline:181.5},181).left,.5);
  assert.equal(runeWindow({...state,pair_deadline:200.5},199.75).left,.25);
});
