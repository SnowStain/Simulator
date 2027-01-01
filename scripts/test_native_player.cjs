const {spawn}=require('node:child_process'),fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const ext=process.platform==='win32'?'.exe':'';
const dir=process.argv[2];
const exe=path.resolve(dir||'player/target/release','artinx-player'+ext);
const dist=path.resolve(dir||'.','frontend/dist');
const verify=path.resolve('simulation/target/release/rmuc-sim'+ext);

// Use real published lineups so the smoke test cannot depend on retired designs.
const catalog=require('../player/catalog.json');
const season=catalog.health.seasons['2027'];
const ids=season.legal_models;
const roles=Object.values(season.roles);
const rounds=Math.max(...roles.map(role=>Math.ceil(
  ids.filter(id=>catalog['drive/models'].models[id].role===role).length /
  roles.filter(r=>r===role).length
)));
const roster=Array.from({length:rounds},(_,round)=>{
  const used={};
  return Object.fromEntries(Object.entries(season.roles).map(([slot,role])=>{
    const models=ids.filter(id=>catalog['drive/models'].models[id].role===role);
    const count=Object.values(season.roles).filter(r=>r===role).length;
    const offset=used[role]||0;
    used[role]=offset+1;
    return [slot,models[(round*count+offset)%models.length]];
  }));
});
assert.deepEqual(new Set(roster.flatMap(lineup=>Object.values(lineup))),new Set(ids));
async function test(lan,lineup,league=false){
const detailed=lan||lineup===roster[0];
const cwd=require('./test_directory.cjs')('test-player-');
const child=spawn(exe,['--dist',dist,'--port','0',...(lan?['--lan']:[])],{cwd,windowsHide:true,stdio:['ignore','pipe','inherit']});
try{
const url=await new Promise((resolve,reject)=>{child.once('exit',code=>reject(Error('exit '+code)));child.stdout.once('data',d=>resolve(String(d).trim().split(' ').pop()))});
console.log(url,lan);
const api=async(route,body,status=200)=>{const res=await fetch(url+'api/'+route,body?{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}:{});const value=await res.json();assert.equal(res.status,status,JSON.stringify(value).slice(0,230));return value};
assert.equal((await fetch(url)).status,200);
const h=await api('health');assert.equal(h.lan,lan);
assert.deepEqual(h.seasons['2027'].legal_models,ids);
const auth=[];
if(lan){
const catalog=await api('drive/models');
const infantry=Object.values(catalog.models).filter(m=>m.role==='infantry').map(m=>m.slot);
assert.deepEqual(infantry,[305,2733,2734,2735,2736,2737,2738]);
for(const model of [2775,2776]){
  const seat=await api('lan/join',{team:'blue',slot:7,model,name:'test'});
  assert.equal(seat.you.model,model);
  await api('lan/leave',{player_id:seat.player_id});
}
for(const slot of [3,4]) for(const model of infantry){
  const seat=await api('lan/join',{team:'red',slot,model,name:'test'});
  assert.equal(seat.you.model,model);
  await api('lan/leave',{player_id:seat.player_id});
}
for(const team of ['red','blue']){
const seat=await api('lan/join',{...(league?{map:'rmul2027'}:{}),team,slot:7,model:2771,name:team,friction_wheels:team==='red'?3:2});
const {player_id}=seat;
assert.equal(seat.you.friction_wheels??2,team==='red'?3:2);
await api('lan/ready',{player_id,ready:true});auth.push({player_id,team,slot:7,sequence:0});
}
await api('lan/start',{player_id:auth[1].player_id},409);
const [owner,guest]=auth.map(a=>({player_id:a.player_id}));
assert.equal((await api('lan/state',guest)).armor_style,'classic');
await api('lan/armor',{...guest,armor_style:'matrix'},409);
await api('lan/armor',{...owner,armor_style:'invalid'},409);
await api('lan/armor',{...owner,armor_style:'matrix'});
assert.equal((await api('lan/state',guest)).armor_style,'matrix');
const state=await api('lan/start',{...owner,detailed_mechanisms:detailed,armor_style:'classic'});
await api('lan/armor',{...owner,armor_style:'classic'},409);
for(const a of auth)a.match_id=state.match.match_id;
}else{
const data=await api('drive/start',{season:'2027',team:'blue',slot:7,lineup,blue_skins:{2771:'dogleg-three'},
  ...(detailed?{detailed_mechanisms:true}:{})});
auth.push({player_id:data.player_id,match_id:data.match_id,team:'blue',slot:7,sequence:0})
}
let latest;const ws=new WebSocket(url.replace('http:','ws:')+'api/drive/ws');
if(lan)ws.onopen=()=>ws.send(JSON.stringify({player_id:auth[0].player_id,match_id:auth[0].match_id,compact:true,flow:true}));
const localFlow=!lan&&lineup===roster[0];
if(localFlow)ws.onopen=()=>ws.send(JSON.stringify({flow:true}));
let acknowledged=0,duplicates=0,received=0,withhold=lan||localFlow;
function acknowledge(){
  if((lan||localFlow&&latest.prematch)&&latest.busy&&ws.readyState===WebSocket.OPEN){
    ws.send(JSON.stringify(lan?{seen:latest.revision}:latest.revision));
    acknowledged++;
  }
}
ws.onmessage=e=>{
  const data=JSON.parse(e.data);
  if(data.type!=='snapshot')return;
  if(lan&&latest?.revision===data.state.revision)duplicates++;
  latest=data.state;
  received++;
  if(!withhold)acknowledge();
};
const delay=()=>new Promise(resolve=>setTimeout(resolve,30));
async function wait(fn){for(let i=0;i<520;i++){if(latest&&fn(latest))return;await delay()}throw Error('timeout '+JSON.stringify(latest?.prematch)+' '+latest?.error)}
const control=async(command)=>{for(const a of auth){a.sequence++;await api('drive/control',{player_id:a.player_id,match_id:a.match_id,sequence:a.sequence,command})}};
await wait(s=>s.prematch?.lineup);
assert.equal(latest.metadata.armor_style,lan?'matrix':'classic');
if(lan){
  assert.equal(latest.metadata.map,league?'rmul2027':'rmuc2027');
  const inspect=(route,request)=>new Promise((resolve,reject)=>{
    const socket=new WebSocket(url.replace('http:','ws:')+'api/'+route);
    const timer=setTimeout(()=>{socket.close();reject(Error(route+' timeout'));},8000);
    socket.onopen=()=>socket.send(JSON.stringify(request));
    socket.onmessage=e=>{
      const data=JSON.parse(e.data);
      if(data.type!=='snapshot')return;
      clearTimeout(timer);socket.close();resolve(data.state.metadata.armor_style);
    };
  });
  const {match_id,player_id}=auth[1];
  assert.deepEqual(await Promise.all([inspect('drive/ws',{match_id,player_id}),inspect('lan/watch',{match_id})]),['matrix','matrix']);
}
// The league smoke check ends after both players and the observer have
// received the host's choice. Full replay checks below use the UC lineup.
if(league){ws.close();return;}
if(localFlow){
  // Simulate a blocked renderer for longer than the engine's write timeout.
  await new Promise(resolve=>setTimeout(resolve,3200));
  assert.equal(ws.readyState,WebSocket.OPEN);
  assert(received<=4,'At most one initial snapshot plus the three-frame window');
  const revision=latest.revision;
  withhold=false;
  acknowledge();
  await wait(s=>s.revision>revision+1);
}
if(lan){
  // Hold acknowledgements while the room advances, like a phone compiling its shaders.
  await new Promise(resolve=>setTimeout(resolve,1350));
  assert(received<=3,'A slow LAN receiver should not accumulate snapshots');
  const revision=latest.revision;
  acknowledge();
  await wait(s=>s.revision>revision);
  const afterSlowAck=received;
  await new Promise(resolve=>setTimeout(resolve,450));
  assert.equal(received,afterSlowAck,'A lagging receiver should have only one unacknowledged snapshot');
  withhold=false;
  acknowledge();
}
await control('ready');await control('skip_prematch');
await wait(s=>s.prematch?.lineup===false);await control('confirm_profile');
await wait(s=>s.frame.tick>=2);
assert.equal(latest.radar_side,auth[0].team);
assert(!Object.hasOwn(latest.frame.radar,lan?'blue':'red'));
if(latest.frame.adaptive_armor)assert.deepEqual(Object.keys(latest.frame.adaptive_armor.teams),[auth[0].team]);
for(const a of auth){
const q={...a,sequence:++a.sequence,tick:latest.frame.tick,action:{move:[1,0],fire:false}};
await api('drive/input',q);await api('drive/input',q,409)
}
// Keep one replay past drone takeoff. Its power enters both the drone
// and the aerial robot snapshots, checked exactly by the separate CLI.
const checkFlight=!lan&&[2761,2764].includes(lineup[6]);
await wait(s=>s.frame.tick>=(checkFlight?90:9));await control('pause');if(!lan)await wait(s=>s.paused);await control('resume');if(lan)auth.reverse();await control('stop');await wait(s=>!s.busy);ws.close();
if(lan){
  assert(acknowledged>1,'LAN stream must advance after acknowledgements');
  assert.equal(duplicates,0,'Acknowledging a snapshot must not repeat the same revision');
}
const file=path.join(cwd,'.soul_data/native',auth[0].match_id+'.json');
for(let i=0;i<60&&!fs.existsSync(file);i++)await delay();
const replay=JSON.parse(fs.readFileSync(file));assert(replay.actions.some(a=>a.blue['7'].move[0]===1));
assert.equal(replay.metadata.detailed_mechanisms,detailed);
assert.equal(replay.metadata.armor_style,lan?'matrix':'classic');
assert.equal(replay.frames.at(-1).robots.some(r=>r.mechanical_joints>0),detailed);
assert(replay.frames.at(-1).robots.every(r=>r.self_contacts===0));
if(checkFlight)assert(replay.frames.some(f=>f.robots.some(r=>r.id==='blue-6'&&r.drones.some(d=>d.state==='flying'&&d.power_w>0))));
for(const team of ['red','blue']){
  if(replay.frames[0].robots.find(r=>r.id===team+'-7').model_slot!==2771)continue;
  const three=team===(lan?'red':'blue');
  assert.equal(replay.metadata.skins[team]['2771'].id,three?'dogleg-three':'dogleg');
  assert.equal(replay.frames[0].robots.find(r=>r.id===team+'-7').friction_wheels??2,three?3:2);
}
assert.equal(replay.static.court.asset,'/assets/map-rmuc2027-terrain.glb');
assert.equal(replay.static.court.field_geometry.player_terrain,true);
if(!lan){
  assert.equal((await api('matches')).length,1);
  const actual=Object.fromEntries(replay.frames[0].robots.filter(r=>r.team==='blue').map(r=>[r.slot,r.model_slot]));
  assert.deepEqual(actual,lineup);
  console.log('Verified roster',actual);
}
const clips=await api('highlights',{match_id:auth[0].match_id,at:[0],seconds:0.1});
assert.deepEqual(clips.frames,replay.frames.slice(0,2));
console.log(require('node:child_process').execFileSync(verify,['--verify-replay',file],{encoding:'utf8',windowsHide:true}));
}finally{child.kill()}}
(async()=>{for(const lineup of roster)await test(false,lineup);await test(true);await test(true,undefined,true)})().catch(e=>{console.error(e);process.exitCode=1})
