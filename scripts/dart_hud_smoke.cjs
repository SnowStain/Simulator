// node scripts/dart_hud_smoke.cjs after preparing the local player.
// One real opening, launch and impact on three independent loopback connections.
const path=require('node:path'),assert=require('node:assert/strict');
const {spawn}=require('node:child_process');
const {once}=require('node:events');
const {setTimeout:delay}=require('node:timers/promises');
const cwd=require('./test_directory.cjs')('uc-stock-loopback-');
const exe=path.resolve('player/target/release/artinx-player'+(process.platform==='win32'?'.exe':''));
const child=spawn(exe,['--dist',path.resolve('frontend/dist'),'--lan','--host','127.0.0.1','--port','0'],{
  cwd,env:{...process.env,RMUC_USER_DATA:cwd},windowsHide:true,stdio:['ignore','pipe','inherit']
});
const sockets=[];
const exit=once(child,'exit');

async function run(){
  const url=await Promise.race([
    once(child.stdout,'data').then(([d])=>String(d).trim().split(' ').pop()),
    exit.then(([code])=>{throw Error('player exited '+code);})
  ]);
  async function api(route,body){
    const res=await fetch(url+'api/'+route,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
    const value=await res.json();
    assert.equal(res.status,200,route+' '+(value.detail??res.statusText));
    return value;
  }
  const seats=[];
  for(const [team,slot,model] of [['red',6,2761],['blue',1,2711]]){
    const {player_id}=await api('lan/join',{team,slot,model,name:team});
    await api('lan/ready',{player_id,ready:true});
    seats.push({player_id,team,sequence:0});
  }
  const [red]=seats;
  const {match:{match_id}}=await api('lan/start',{player_id:red.player_id});
  const records={};
  for(const {team,player_id} of [...seats,{team:'watch'}]){
    const ws=new WebSocket(url.replace('http:','ws:')+'api/'+(player_id?'drive/ws':'lan/watch'));
    sockets.push(ws);
    const rec=records[team]={seen:new Set(),stages:new Set(),counts:new Set(),events:[]};
    ws.onopen=()=>ws.send(JSON.stringify({player_id,match_id,flow:true,compact:true}));
    ws.onmessage=e=>{
      const msg=JSON.parse(e.data);
      if(msg.type!=='snapshot')return;
      const s=rec.latest=msg.state;
      if(s.busy&&ws.readyState===WebSocket.OPEN)ws.send(JSON.stringify({seen:s.revision}));
      const d=s.frame?.darts?.red;
      if(d){rec.stages.add(d.phase);rec.counts.add(d.remaining);}
      for(const v of s.events??[]){
        if(v.team!=='red'||!v.type.startsWith('dart_')||rec.seen.has(v.id))continue;
        rec.seen.add(v.id);
        rec.events.push([v.type,v.id,v.tick,d.remaining]);
      }
    };
  }
  const feeds=Object.values(records);
  async function wait(predicate,timeout=35000){
    const until=Date.now()+timeout;
    while(Date.now()<until){
      if(predicate())return;
      await delay(50);
    }
    throw Error('timeout '+JSON.stringify(feeds.map(r=>[r.latest?.frame?.time,[...r.stages],r.events])));
  }
  async function control(command){
    for(const a of seats)await api('drive/control',{match_id,player_id:a.player_id,sequence:++a.sequence,command});
  }
  const order=action=>api('commander',{match_id,player_id:red.player_id,sequence:++red.sequence,
    team:'red',slot:8,request_id:crypto.randomUUID(),action});
  await wait(()=>feeds.every(r=>r.latest?.prematch?.lineup));
  await control('ready');
  await control('skip_prematch');
  await wait(()=>records.red.latest.prematch?.lineup===false);
  await control('confirm_profile');
  await wait(()=>records.red.latest.frame.darts?.red?.credits>0,120000);
  await order({dart_open:'random_moving'});
  await wait(()=>records.red.latest.frame.darts?.red?.phase==='open');
  await order({dart_fire:true});
  await wait(()=>feeds.every(r=>r.events.length>=3));
  for(const [name,r] of Object.entries(records)){
    console.log(name,JSON.stringify(r.events),[...r.counts],[...r.stages]);
    assert.deepEqual(r.events,records.red.events);
    assert.deepEqual([...r.counts],[4,3]);
    assert(r.stages.has('opening')&&r.stages.has('open'));
    assert.deepEqual(r.events.slice(0,2).map(e=>e[0]),['dart_open','dart_launch']);
    assert.equal(r.events[1][3],3);
    assert(['dart_hit','dart_miss'].includes(r.events[2][0]));
    if(r.events[2][0]==='dart_hit')assert.equal(r.latest.frame.darts.blue.blind_target,'random_moving');
  }
  await control('stop');
}
run().finally(async()=>{
  for(const ws of sockets)ws.close();
  child.kill();
  await exit;
}).catch(error=>{console.error(error);process.exitCode=1;});
