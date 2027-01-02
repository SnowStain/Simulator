// Native player, real lobby APIs and recorded metadata. No shared game data.
const assert=require('node:assert/strict');
const {spawn}=require('node:child_process');
const {createInterface}=require('node:readline');
const path=require('node:path');
const {setTimeout:delay}=require('node:timers/promises');
const lineup=require('../player/catalog.json').health.seasons['2027'].default_lineup;
const exe=path.resolve(process.env.CARGO_TARGET_DIR||'player/target','release',process.platform==='win32'?'artinx-player.exe':'artinx-player');
const mixed={red:'infinity',blue:'top8'};
const bad=['top4','Top16',false,2,null,{group:null},['final'],{red:'group'},{blue:'final'},
  {...mixed,blue:'top4'},{...mixed,extra:1},[mixed.red,mixed.blue]];

async function serve(mode,check){
  const cwd=require('./test_directory.cjs')('difficulty-');
  const args=mode==='host'?['--dedicated','--host','127.0.0.2']:mode==='lan'?['--lan']:[];
  const child=spawn(exe,['--dist',path.resolve('frontend/dist'),'--port','0','--no-open',...args],{
    cwd,windowsHide:true,env:{...process.env,RMUC_USER_DATA:cwd},stdio:['ignore','pipe','inherit']});
  try{
    const lines=createInterface({input:child.stdout})[Symbol.asyncIterator]();
    const next=async()=>(await lines.next()).value.trim().split(' ').pop();
    const host=mode==='host'?await next():null,url=await next();
    async function api(route,body,status=200){
      const base=route.startsWith('host/')?host:url;
      const response=await fetch(base+'api/'+route,body?{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}:{});
      assert.equal(response.status,status,route);
      return response.json();
    }
    assert.equal((await api('health')).ai_difficulty_version,1);
    assert.equal((await api('health')).team_difficulty,true);
    await check(api,url);
    console.log(mode,'AI difficulty OK');
  }finally{
    if(child.kill())await new Promise(resolve=>child.once('exit',resolve));
  }
}

function level(state,value){
  assert.deepEqual(state.ai_difficulty,value);
  assert.equal(state.ai_difficulty_version,1);
}
async function solo(api){
  const config={team:'red',slot:7,season:'2027',lineup};
  for(const ai_difficulty of bad)await api('drive/start',{...config,ai_difficulty},409);
  for(const ai_difficulty of ['group','top16','top8','final','infinity',mixed,{red:'group',blue:'final'},undefined]){
    const expected=ai_difficulty??'top16';
    const result=await api('drive/start',{...config,ai_difficulty,spectate:ai_difficulty==='final'||ai_difficulty===mixed});
    level(result,expected);
    const {match_id,player_id}=result;
    await api('drive/control',{match_id,player_id,command:'stop',sequence:1});
    for(let n=0;n<100;n++){
      if((await api('matches')).some(m=>m.id===match_id))break;
      await delay(30);
    }
    level((await api('matches/'+match_id)).metadata,expected);
    level((await api('replays/'+match_id)).metadata,expected);
  }
}

function watch(url,match_id){
  return new Promise((resolve,reject)=>{
    const ws=new WebSocket(url.replace('http:','ws:')+'api/lan/watch');
    const timer=setTimeout(()=>{ws.close();reject(Error('watch timeout'));},5000);
    ws.onopen=()=>ws.send(JSON.stringify({match_id}));
    ws.onmessage=({data})=>{
      const packet=JSON.parse(data);
      if(packet.type!=='snapshot')return;
      clearTimeout(timer);
      ws.close();
      resolve(packet.state.metadata);
    };
  });
}
async function lan(api,url){
  const join=async team=>({player_id:(await api('lan/join',{team,name:team,slot:7,model:lineup[7]})).player_id});
  const host=await join('red'),guest=await join('blue');
  level(await api('lan/state',guest),'top16');
  const edit={ai_difficulty:'top8',difficulty_revision:0};
  await api('lan/difficulty',{...guest,...edit},409);
  await api('lan/difficulty',{...host,ai_difficulty:'group'},409);
  for(const ai_difficulty of bad)await api('lan/difficulty',{...host,...edit,ai_difficulty},409);
  for(const seat of [host,guest])await api('lan/ready',{...seat,ready:true});
  const changed=await api('lan/difficulty',{...host,...edit});
  assert.equal(changed.difficulty_revision,1);
  assert(changed.players.every(p=>!p.ready));
  level(await api('lan/room'),'top8');
  await api('lan/difficulty',{...host,...edit,ai_difficulty:'group'},409);
  await api('lan/ready',{...guest,ready:true,difficulty_revision:0},409);
  await api('lan/ready',{...guest,ready:true},409);
  for(const seat of [host,guest])await api('lan/ready',{...seat,ready:true,difficulty_revision:1});
  const same=await api('lan/difficulty',{...host,...edit,difficulty_revision:1});
  assert.equal(same.difficulty_revision,1);
  assert(same.players.every(p=>p.ready));
  await api('lan/start',{...host,difficulty_revision:0},409);
  await api('lan/leave',host);
  level(await api('lan/state',guest),'top8');
  const split=await api('lan/difficulty',{...guest,ai_difficulty:mixed,difficulty_revision:1});
  level(split,mixed);
  assert.equal(split.difficulty_revision,2);
  assert(split.players.every(p=>!p.ready));
  level(await api('lan/room'),mixed);
  await api('lan/ready',{...guest,ready:true,difficulty_revision:2});
  const {match}=await api('lan/start',{...guest,difficulty_revision:2,ai_difficulty:'group'});
  level(match,mixed);
  level((await api('lan/state',guest)).match,mixed);
  level(await watch(url,match.match_id),mixed);
  await api('lan/difficulty',{...guest,...edit,difficulty_revision:2},409);
}

async function dedicated(api){
  await api('host/map',{map:'rmul2027'});
  assert.equal((await api('lan/room')).ai_difficulty,undefined);
  const edit={ai_difficulty:mixed,difficulty_revision:0};
  await api('host/difficulty',edit,409);
  await api('host/map',{map:'rmuc2027'});
  const {player_id}=await api('lan/join',{team:'red',slot:7,model:lineup[7],name:'test'});
  await api('lan/difficulty',{...edit,player_id},409);
  await api('lan/ready',{player_id,ready:true});
  level(await api('host/difficulty',edit),mixed);
  assert.equal((await api('host/state')).ready,0);
  await api('lan/ready',{player_id,ready:true,difficulty_revision:1});
  await api('host/start',{difficulty_revision:0},409);
  level(await api('host/start',{difficulty_revision:1}),mixed);
  level((await api('lan/state',{player_id})).match,mixed);
  await api('host/difficulty',{...edit,difficulty_revision:1},409);
}
(async()=>{
  await serve('solo',solo);
  await serve('lan',lan);
  await serve('host',dedicated);
})().catch(error=>{console.error(error);process.exitCode=1});
