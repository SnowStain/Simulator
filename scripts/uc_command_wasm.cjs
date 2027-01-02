// Run after building the offline engine. Check the same JSON boundary as engine.worker.
const assert=require('node:assert/strict');
const fs=require('node:fs');
const {default_lineup,slots,map}=require('../player/catalog.json').health.seasons['2027'];
const binary=fs.readFileSync('android/engine/target/wasm32-unknown-unknown/release/soul_mobile.wasm');
const wasm=new WebAssembly.Instance(new WebAssembly.Module(binary)).exports;
function run(data){
  const bytes=Buffer.from(JSON.stringify(data)),ptr=wasm.prepare(bytes.length);
  new Uint8Array(wasm.memory.buffer,ptr,bytes.length).set(bytes);
  const n=wasm.execute(),address=wasm.prepare(n);
  const result=JSON.parse(Buffer.from(wasm.memory.buffer,address,n).toString());
  assert.equal(result.error,undefined,result.error);
  return result;
}
const lineup=slots.map(slot=>({slot,model:default_lineup[slot]}));
const bots=Object.fromEntries(slots.map(slot=>[slot,'ai']));
const init={op:'init',map,duration:420,seed:42,lineups:{red:lineup,blue:lineup},
  modes:{red:{...bots,6:'player'},blue:bots},driver:{team:'red',slot:6},skins:{}};
const start=run(init);
assert.equal(Object.keys(start.uc_orders).length,8);
for(const order of Object.values(start.uc_orders))assert.deepEqual(order.plates,{});
assert.equal(start.uc_orders['red-6'],undefined);
assert.ok([3,4].includes(start.uc_orders['red-7'].captain));
assert.equal(start.uc_orders['blue-3'].captain,6);
for(const ai_difficulty of ['group','top16','top8','final','infinity',{red:'infinity',blue:'group'},{red:'top16',blue:'top8'}]){
  const first=run({...init,ai_difficulty});
  assert.deepEqual(first.ai_difficulty,ai_difficulty);
  assert.equal(first.ai_difficulty_version,1);
  assert.equal(first.uc_orders['red-6'],undefined);
}
const omitted=structuredClone(init);
delete omitted.modes.red[6];
assert.equal(run(omitted).uc_orders['red-7'].captain,start.uc_orders['red-7'].captain);
run(init);
const step=commander=>run({op:'step',commands:{red:{},blue:{},player_drive:true,player_field:true,commander}});
// Issue real purchases. Empty infantry cannot form an assault pair.
for(let tick=0;tick<80;tick++){
  const red=tick===24?{3:{buy_ammo:{amount:50,remote:false}},4:{buy_ammo:{amount:50,remote:false}}}:{};
  run({op:'step',commands:{red,blue:{},player_drive:true,player_field:true}});
}
for(const tactic of ['guard','push','pincer','auto']){
  const result=step([{team:'red',slot:6,request_id:tactic,action:{tactic}}]);
  assert.ok(result.events.some(e=>e.type==='commander_applied'&&e.kind==='tactic'&&e.mode===tactic));
  assert.equal(result.tick%2,1);
  assert.ok(result.uc_orders?.['red-3'], 'accepted change must interrupt the held frame');
  if(tactic==='guard')assert.equal(result.uc_orders['red-1'].job,'recover_post');
  if(tactic==='push')assert.equal(result.uc_orders['red-3'].job,'push');
  const {uc_orders:orders,rune_goals}=step([]);
  const jobs=[orders['red-3'].job,orders['red-4'].job];
  if(tactic==='guard'){
    // The free sentry starts on the rune. An infantry takes the vacant guard post.
    assert.ok(rune_goals['red-7']);
    assert.deepEqual(jobs.sort(),['relieve','screen']);
    assert.equal(orders['red-1'].job,'recover_post');
  }
  if(tactic==='push')assert.deepEqual(jobs,['push','push']);
  console.log(tactic,jobs);
}
assert.deepEqual(run(init).uc_orders,start.uc_orders);

// Bun can load the actual TypeScript worker. Run a minute with four requests,
// checking the public frame separately from the internal planning boundary.
async function exerciseWorker(){
  let frame,watch=false;
  globalThis.self={postMessage:data=>{
    assert.ok(!data.error,data.error);
    assert.ok(!('uc_orders' in data));
    if(!watch)assert.ok(!('ai_routes' in data));
    frame=data;
  }};
  globalThis.fetch=async url=>{
    assert.ok(url.endsWith('soul_mobile.wasm'));
    return new Response(binary);
  };
  await import('../frontend/src/mobile/engine.worker.ts');
  await self.onmessage({data:{...init,ai_difficulty:process.argv.includes('--infinity')?'infinity':'final'}});
  const events={},receipts=[],sequence=['guard','push','pincer','auto'];
  let aimed=0;
  for(let tick=0;tick<1200;tick++){
    const commands={red:{},blue:{},player_drive:true};
    if(!tick)Object.assign(commands,{player_field:true,player_pickup_lift:true,step_base_armor:true,player_armor:'red'});
    if(tick%300===0)commands.commander=[{team:'red',slot:6,request_id:'team-'+tick,action:{tactic:sequence[tick/300]}}];
    await self.onmessage({data:{op:'step',commands}});
    assert.equal(frame.tick,tick+1);
    for(const side of [commands.red,commands.blue])for(const action of Object.values(side)){
      if(!action.fire)continue;
      assert.equal(typeof action.plate_lock?.id,'string');
      assert.ok(Number.isInteger(action.plate_lock.face));
      aimed++;
    }
    for(const e of frame.events){
      assert.notEqual(e.type,'invalid_action',JSON.stringify(e));
      events[e.type]=(events[e.type]||0)+1;
      if(e.kind!=='tactic')continue;
      assert.equal(e.type,'commander_applied');
      assert.equal(e.team,'red');
      receipts.push([e.request_id,e.mode]);
    }
  }
  console.log(frame.time,events,receipts,{aimed});
  assert.ok(aimed>0);
  assert.deepEqual(receipts,sequence.map((mode,i)=>['team-'+(300*i),mode]));
  assert.ok(events.hit>0);
  assert.ok(events.terrain_buff>0);
  watch=true;
  await self.onmessage({data:{...init,ai_difficulty:'group',driver:{...init.driver,spectate:true},modes:{red:bots,blue:bots}}});
  for(let tick=0;tick<30;tick++)await self.onmessage({data:{op:'step',commands:{red:{},blue:{},player_drive:true,player_field:true}}});
  assert.equal(Object.keys(frame.ai_routes).length,8);
  assert.ok(Object.values(frame.ai_routes).some(r=>r.points.length>1));
}
if(process.argv.includes('--worker'))exerciseWorker().catch(e=>{console.error(e);process.exitCode=1});
