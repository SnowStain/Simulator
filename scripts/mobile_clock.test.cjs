const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),ts=require('typescript');

// Run the actual scheduler and worker together. Only the clock, Web APIs,
// referee and bot policy are simulated. No installed APK, WebGL or timers.
function compile(name){
  const file=path.join(__dirname,'../frontend/src/mobile',name+'.ts');
  const source=fs.readFileSync(file,'utf8').replaceAll('import.meta.', 'meta.');
  const code=ts.transpileModule(source,{fileName:file,compilerOptions:{
    module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022
  }}).outputText;
  const script=new vm.Script(code,{filename:file});
  return (globals={},imports={})=>{
    const context={...globals,exports:{},require:id=>imports[id]};
    script.runInNewContext(context);
    return context.exports;
  };
}
const clock=compile('trainingClock')(),local=compile('localMatch'),worker=compile('engine.worker');
const types=compile('../types')();

test('training clock retains the 50 ms grid across jitter, bounds catch-up and resets after a long stall',()=>{
  const c=new clock.TrainingClock(50);
  c.reset(100);
  assert.equal(c.take(149,3),0);
  assert.equal(c.take(164,3),1);
  assert.equal(c.delay(164),36);
  assert.equal(c.take(302,3),3);
  assert.equal(c.delay(302),48);
  assert.equal(c.take(5302,3),3);
  assert.equal(c.delay(5302),50);
  assert.equal(c.take(5302,3),0);
  c.reset(9000);
  assert.equal(c.delay(9000),50);
  assert.equal(c.take(9150,1),1);
  assert.equal(c.delay(9150),50);
});

async function setup({finishAt,errorAt,map=types.SEASON_MAPS['2027']}={}){
  const timers=new Map(),document={hidden:false},states=[],steps=[],decisions=[],batches=[];
  let now=0,serial=0,tick=0,sample=0,task,terminated=false;
  const window={
    setTimeout(fn,delay){timers.set(++serial,{fn,at:now+delay});return serial;},
    clearTimeout(id){timers.delete(id);}
  };
  const seat={team:'red',slot:map===types.RMUL_MAP?3:4};
  const robots=[{...seat,id:'red-'+seat.slot,role:'infantry',model_slot:305,aim:0,pitch:0},
    {team:'blue',slot:3,id:'blue-3',role:'infantry'}];
  const training={
    trainingSetup:()=>({init:{op:'init',map},metadata:{}}),
    trainingBot(frame,r,memory){
      assert.equal(r.id,'blue-3');
      assert.equal(memory.get(r.id)?.decisions??0,decisions.length);
      decisions.push({tick:frame.tick,events:frame.events.map(e=>e.tick)});
      // The worker also reads navigation state between bot decisions.
      memory.set(r.id,{decisions:decisions.length,nav:{crossing:null,committed:()=>false}});
      return {aim:frame.tick};
    }
  };
  // Match the engine's single resizable byte-buffer ABI, recording exactly
  // what the worker serialized rather than reading mutable command objects.
  let length;
  const buffer=new ArrayBuffer(65536);
  const wasm={
    memory:{buffer},prepare(n){length=n;return 0;},
    execute(){
      const request=JSON.parse(new TextDecoder().decode(new Uint8Array(buffer,0,length)));
      const reply={tick,dt:.05,status:'ready',robots,events:[]};
      if(request.op==='countdown_drive'){
        reply.countdown_distance=++sample===2?5.2:3;
      }else if(request.op==='step'){
        steps.push(request.commands);
        reply.tick=++tick;
        reply.status=tick===finishAt?'finished':'running';
        reply.events=[{tick,type:'hit'}];
        if(tick===errorAt)reply.error='referee failure';
      }else {
        assert.equal(request.op,'init');
        reply.court={name:request.map};
      }
      const bytes=new TextEncoder().encode(JSON.stringify(reply));
      new Uint8Array(buffer).set(bytes);
      return bytes.length;
    }
  };
  class Worker{
    constructor(){
      const self={postMessage:data=>this.onmessage({data:structuredClone(data)})};
      worker({self,TextEncoder,TextDecoder,meta:{env:{MODE:'phone'}},
        fetch:async()=>({ok:true,arrayBuffer:async()=>buffer}),
        WebAssembly:{instantiate:async()=>({instance:{exports:wasm}})}
      },{'./training':training,'../types':types});
      this.run=self.onmessage;
    }
    postMessage(data){
      batches.push(structuredClone(data));
      task=this.run({data:structuredClone(data)});
    }
    terminate(){terminated=true;}
  }
  const api=local({...window,window,Worker,URL,document,meta:{url:'https://localhost/training.html'},
    performance:{now:()=>now},crypto:{getRandomValues:a=>a},fetch:async()=>({json:async()=>({})})
  },{'./trainingClock':clock,'./training':training,'./device':{gameUrl:s=>s},'../types':types,
    '../player/privateArmor':{privateHardware:()=>({private_mounts:{},private_armor:{}})},
    '../pilotHud':{balanceInfantry:id=>id===305},'../intro':compile('../intro')()});
  const conn=await api.localMatch({...seat,modes:{red:{},blue:{3:'ai'}}},{});
  conn.watch(s=>states.push(s),v=>assert.equal(v,true));
  async function advance(ms){
    now+=ms;
    assert.ok(timers.size<=1,'only one wakeup may be pending');
    for(const [id,t] of timers){
      if(t.at>now)break;
      timers.delete(id);
      t.fn();
      await task;
      break;
    }
  }
  async function start(){
    for(const cmd of ['ready','skip_prematch','confirm_profile'])await conn.control(cmd);
    for(let i=0;i<33;i++)await advance(150);
    assert.equal(states.at(-1).prematch.sample,99);
    await advance(50);
    assert.equal(states.at(-1).prematch,null);
    assert.equal(steps.length,0);
  }
  return {document,states,steps,decisions,batches,timers,conn,advance,start,
    input:action=>conn.input({...seat,action}),terminated:()=>terminated};
}

test('league countdown freezes driving, sends no base penalties and lets Rust control the other seats',async()=>{
  const {conn,states,batches,steps,advance,decisions,input}=await setup({map:types.RMUL_MAP});
  await conn.control('ready');
  // Two robots in this fixture. Both modes use the natural walk-on duration.
  assert.equal(states.at(-1).prematch.remaining,19.1);
  await advance(1000);
  assert.equal(states.at(-1).prematch.remaining,18.1);
  await conn.control('skip_prematch');
  const check=states.at(-1).prematch;
  assert.equal(check.remaining,15);
  assert.equal(check.profiles.infantry_chassis.hp.hp,350);
  assert.equal(check.profiles.infantry_weapon.cooling.max_heat,88);
  await conn.control('confirm_profile');
  assert.equal(states.at(-1).prematch.remaining,5);
  for(let i=0;i<33;i++)await advance(150);
  await input({move:[1,0],fire:true,buy_ammo:{remote:false,amount:10}});
  await advance(50);
  assert.equal(states.at(-1).prematch,null);
  assert.equal(batches.some(batch=>batch.op==='countdown_drive'),false);
  await advance(50);
  assert.equal(steps[0].red[3].fire,false);
  assert.equal(steps[0].red[3].buy_ammo,undefined);
  assert.equal(steps[0].referee,undefined);
  assert.equal(steps[0].step_base_armor,undefined);
  assert.equal(decisions.length,0);
  conn.dispose();
});

test('self-check and countdown stop at each boundary and retain an intermediate excursion',async()=>{
  const {conn,states,batches,steps,advance,decisions}=await setup();
  await conn.control('ready');
  assert.equal(states.at(-1).prematch.remaining,19.1);
  for(let i=0;i<19;i++)await advance(1000);
  assert.equal(states.at(-1).prematch.lineup,true);
  await advance(100);
  assert.equal(states.at(-1).prematch.lineup,false);
  assert.equal(states.at(-1).prematch.remaining,15);
  await conn.control('confirm_profile');
  await advance(150);
  assert.equal(states.at(-1).prematch.sample,3);
  assert.equal(states.at(-1).prematch.outside,true);
  for(let i=0;i<32;i++)await advance(150);
  await advance(150);
  assert.equal(states.at(-1).prematch,null);
  assert.equal(batches.at(-1).extraSteps,undefined);
  assert.equal(decisions.length,0);
  assert.equal(steps.length,0);
  await advance(150);
  assert.equal(steps[0].referee[0].robot,'red-4');
  assert.equal(steps[0].referee[0].kind,'red');
  assert.equal(steps.filter(c=>c.referee).length,1);
  conn.dispose();
});

test('three physics steps return one snapshot with ordered events, fresh AI and no replay of edges',async()=>{
  const {conn,states,steps,advance,decisions,input,start}=await setup();
  await start();
  await input({move:[1,0],fire:true,jump:1,buy_ammo:{remote:true}});
  await input({move:[1,0],fire:false});
  const order={team:'red',slot:8,request_id:'dart-1',action:{dart_open:'fixed'}};
  conn.commandEnvelope.submit(order);
  assert.throws(()=>conn.commandEnvelope.submit(order));
  const before=states.length;
  await advance(150);
  assert.equal(states.length,before+1);
  assert.equal(states.at(-1).frame.tick,3);
  assert.deepEqual(states.at(-1).events.map(e=>e.tick),[1,2,3]);
  const actions=steps.map(c=>c.red[4]);
  assert.deepEqual(actions.map(a=>a.move),[[1,0],[1,0],[1,0]]);
  assert.deepEqual(actions.map(a=>a.fire),[true,false,false]);
  assert.deepEqual(actions.map(a=>a.jump),[1,undefined,undefined]);
  assert.deepEqual(actions.map(a=>a.buy_ammo),[{remote:true},undefined,undefined]);
  assert.deepEqual(steps.map(c=>c.commander),[[order],undefined,undefined]);
  assert.deepEqual(steps.map(c=>c.blue[3].aim),[0,0,2]);
  await advance(150);
  assert.deepEqual(steps.map(c=>c.blue[3].aim),[0,0,2,2,4,4]);
  assert.deepEqual(decisions.map(d=>d.tick),[0,2,4]);
  assert.deepEqual(decisions.map(d=>Array.from(d.events)),[[],[2],[4]]);
  assert.deepEqual(states.at(-1).events.map(e=>e.tick),[4,5,6]);
  conn.dispose();
});

test('an order queued on an odd tick cannot starve under successive two-step deadlines',async()=>{
  const {conn,steps,advance,input,start}=await setup();
  await start();
  await advance(50);
  await input({fire:false,buy_ammo:{remote:false,amount:10}});
  for(let i=0;i<4;i++)await advance(100);
  const orders=steps.flatMap((s,i)=>s.red[4].buy_ammo?[i]:[]);
  assert.deepEqual(orders,[2]);
  conn.dispose();
});

test('pause clears held input, hidden and foreground stalls cannot replay elapsed seconds',async()=>{
  const {conn,document,advance,steps,start,input,timers}=await setup();
  await start();
  await input({move:[1,0],fire:true,jump:1,buy_ammo:{remote:true}});
  await conn.control('pause');
  await advance(10000);
  assert.equal(steps.length,0);
  await conn.control('resume');
  await advance(49);
  assert.equal(steps.length,0);
  await advance(1);
  assert.equal(steps[0].red[4].brake,true);
  assert.equal(steps[0].red[4].fire,false);
  assert.equal(steps[0].red[4].buy_ammo,undefined);
  assert.equal(steps[0].red[4].jump,undefined);
  document.hidden=true;
  await advance(5000);
  document.hidden=false;
  assert.equal(steps.length,1);
  await advance(50);
  assert.equal(steps.length,2);
  await input({move:[1,0],fire:true});
  await advance(5000);
  assert.equal(steps.length,5);
  assert.equal(steps.at(-1).red[4].fire,false);
  await advance(49);
  assert.equal(steps.length,5);
  conn.dispose();
  assert.equal(timers.size,0);
});

test('a finish or error during a batch terminates the worker before the remaining step',async()=>{
  for(const config of [{finishAt:2},{errorAt:2}]){
    const {steps,start,advance,states,terminated,timers}=await setup(config);
    await start();
    await advance(150);
    assert.equal(steps.length,2);
    assert.equal(states.at(-1).busy,false);
    assert.equal(states.at(-1).frame.status,'finished');
    assert.equal(states.at(-1).error,config.errorAt?'referee failure':null);
    assert.equal(terminated(),true);
    assert.equal(timers.size,0);
  }
});
