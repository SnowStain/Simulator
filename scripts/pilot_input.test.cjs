const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),ts=require('typescript');

// Exercise the same private cockpit functions without a renderer or room.
const source=fs.readFileSync(path.join(__dirname,'../frontend/src/pilot.tsx'),'utf8');
const code=ts.transpileModule(source+'\nexport {command,steeringCadence,SEND_MS,REFRESH_MS,serialJumpKey};',{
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

test('follow the gimbal at rest, turning, strafing and in reverse; spin and park remain independent',()=>{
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
    const stop=input(['KeyX','KeyA'],0,false,yaw);
    assert.equal(stop.heading,undefined);
    assert.equal(stop.yaw_rate,undefined);
    assert.equal(stop.brake,true);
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
  assert.equal(send({...motion,buy_ammo:{remote:false,amount:20}},undefined,false,150).canPipeline,false);
});
