const fs=require('node:fs'),cp=require('node:child_process'),path=require('node:path'),assert=require('node:assert/strict'),net=require('node:net');
const root=process.cwd(),dir=require('./test_directory.cjs')('tls-');
const ip=process.argv[2],openssl=process.argv[3]||'openssl';
const exe=path.resolve(process.env.CARGO_TARGET_DIR||'player/target','release/artinx-player.exe');
process.chdir(dir);
fs.mkdirSync("scripts");fs.mkdirSync("frontend");fs.symlinkSync(path.resolve(root,process.env.DRIVE_DIST||"frontend/dist"),"frontend/dist","junction");
const ssl=s=>cp.execFileSync(openssl,s.split(' '),{windowsHide:true,stdio:'pipe'});
for(const name of ['server','ca']) ssl('req -x509 -newkey rsa:2048 -nodes -keyout '+name+'.key -out '+name+'.crt -days 1 -subj /CN='+name+(name==='server'?' -addext subjectAltName=IP:'+ip+' -addext basicConstraints=critical,CA:FALSE':''));
ssl('req -newkey rsa:2048 -nodes -keyout client.key -out client.csr -subj /CN=test');
ssl('x509 -req -in client.csr -CA ca.crt -CAkey ca.key -CAcreateserial -days 1 -out client.crt');
fs.copyFileSync('ca.crt','players.crt');fs.copyFileSync('server.crt','scripts/server.crt');
const code='X+& '+require('node:crypto').randomBytes(12).toString('hex');
fs.writeFileSync("host","test\n"+code);
fs.symlinkSync(path.join(root,'frontend/phone'),'frontend/phone','junction');
for(const file of ['cloud-cache.js','cloud-start.js'])
 fs.copyFileSync(path.join(root,'scripts',file),'scripts/'+file);
function web(route,{cookie,form,body,headers={}}={}){
 return new Promise((resolve,reject)=>{
 const origin='https://'+ip+':62719';
 const data=form?new URLSearchParams(form).toString():body?JSON.stringify(body):null;
 const req=require('node:https').request(origin+route,{ca:fs.readFileSync('server.crt'),method:data?'POST':'GET',headers:{
  ...headers,...(cookie?{cookie}:{}),...(data?{origin,'content-type':form?'application/x-www-form-urlencoded':'application/json'}:{})}},r=>{
 const parts=[];r.on('data',d=>parts.push(d));r.on('end',()=>resolve({status:r.statusCode,
 location:r.headers.location,cookie:r.headers['set-cookie']?.[0].split(';')[0],value:Buffer.concat(parts).toString()}));
 });req.on('error',reject);req.end(data);
 })
}
fs.writeFileSync('room',code);fs.writeFileSync('room.artinx','ARTINX-ROOM-2\n'+fs.readFileSync('client.crt')+fs.readFileSync('client.key'));
let kids=[];
function start(args){const c=cp.spawn(exe,args,{stdio:['ignore','pipe','inherit'],windowsHide:true,env:{...process.env,RMUC_USER_DATA:dir,ARTINX_ROOM_IP:ip,CREDENTIALS_DIRECTORY:dir,ARTINX_HOST_NETWORKS:ip+"/32"}});kids.push(c);return c}
async function run(){
const port=await new Promise(resolve=>{const srv=net.createServer();srv.listen(0,ip,()=>{const p=srv.address().port;srv.close(()=>resolve(p))})});
fs.writeFileSync('scripts/cloud-address.txt','https://'+ip+':'+port+'/');
const server=start(['--room','--port',String(port)]);
const local=start(['--port','0']);
const url=await new Promise((resolve,reject)=>{local.once('exit',reject);local.stdout.once('data',d=>resolve(String(d).trim().split(' ').pop()))});
console.log(url);
const post=(url,data)=>fetch(url,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(data)});
const status=await(await fetch(url+'api/local/cloud')).json();console.log(status);assert(status.online);
const entry=await(await post(url+'api/local/cloud/connect',{})).json();assert(entry.port);
for (const link of ['/soul','/soul/','/soul/index.html']) {
 const redirect=await web(link);
 assert.equal(redirect.status,307);
 assert.equal(redirect.location,'https://snowstain.github.io/Simulator/');
}
for(const path of ['site.js','files.json','notices.txt','license.txt','download/room.artinx','download/other','2734.webp'])
 assert.equal((await web('/soul/'+path)).status,404);
for(const file of ['ARTINX-Soul.zip','ARTINX-Soul-Online.exe','ARTINX-Soul-Online.app.zip'])
 assert.equal((await web('/soul/download/'+file)).location,'https://github.com/SnowStain/Simulator/releases/latest/download/'+file);
for(const platform of ['android','desktop'])
 assert.equal((await web('/api/room/'+platform+'/release.json')).location,'https://github.com/SnowStain/Simulator/releases/latest/download/'+platform+'-release.json');
assert.equal((await web('/api/lan/client')).status,401);
assert.equal((await web('/api/health')).status,401);
const guest=await web('/');
assert.equal(guest.status,200);assert(guest.value.includes('game-resources'));assert(guest.cookie);
const cookie=guest.cookie;
assert.equal((await web('/api/host/login',{form:{username:'test',password:'wrong'}})).status,403);
assert((await web('/',{cookie})).value.includes('game-resources'));
assert((await web('/',{cookie,headers:{'sec-ch-ua-mobile':'?1'}})).value.includes('/phone/assets/'));
const health=JSON.parse((await web('/api/health',{cookie})).value);
assert.equal(health.cloud,true);
assert.equal(health.ai_difficulty_version,1);
const config=JSON.parse((await web('/api/lan/client',{cookie})).value);
assert.equal(config.health.cloud_client,true);
assert.equal(config.health.ai_difficulty_version,1);
assert.equal(config.build,fs.readFileSync('frontend/dist/build.txt','utf8').trim());
assert.equal((await web('/api/local/hosting',{cookie})).status,403);
const deniedPanel=await web('/api/host/state',{cookie});
assert.equal(deniedPanel.value,fs.readFileSync(path.join(root,'simulation/src/player/host-login.html'),'utf8').replace('@ERROR@',''));
assert.equal((await web('/api/host/start',{cookie,body:{}})).status,401);
const manager=await web('/api/host/login',{form:{username:'test',password:code}});
assert.equal(manager.status,303);
assert.equal((await web('/api/host/state',{cookie:manager.cookie})).status,200);
const state=(cookie,body={})=>web('/api/lan/state',{cookie,body});
const users=await Promise.all(Array.from({length:11},async()=> (await web('/')).cookie));
const created=await Promise.all(users.map((user,i)=>state(user,{directory:'create',name:'Room '+i,locked:true})));
assert.equal(created.filter(r=>r.status===409).length,1);
const owners=created.flatMap((r,i)=>r.status===200?[{user:users[i],...JSON.parse(r.value).channel}]:[]);
assert.equal(owners.length,10);
assert.equal(new Set(owners.map(r=>r.code)).size,10);
const listed=JSON.parse((await state(cookie)).value).rooms;
assert.equal(listed.length,10);
assert(listed.every(r=>r.locked&&!('code' in r)));
const first=owners[0];
assert.match(first.code,/^\d{6}$/);
assert.equal((await state(cookie,{directory:'enter',id:first.id,code:'invalid'})).status,409);
assert.equal((await web('/api/lan/join',{cookie,body:{create:true,room_number:0}})).status,409);
assert.equal((await state(cookie,{directory:'enter',id:first.id,code:first.code})).status,200);
assert.equal((await state(cookie,{directory:'edit',id:first.id,name:'unauthorized'})).status,409);
assert.equal((await state(first.user,{directory:'edit',id:first.id,name:'renamed',locked:false})).status,200);
assert.equal(JSON.parse((await state(cookie)).value).channel.name,'renamed');
await state(cookie,{directory:'exit',id:first.id});
const seated=await Promise.all(owners.map(async ({user},i)=>{
 const r=await web('/api/lan/join',{cookie:user,body:{team:'blue',slot:7,model:2771,name:'pilot'+i,room_number:0,create:true}});
 assert.equal(r.status,200,r.value);return JSON.parse(r.value);
}));
const startTime=Date.now();
for(let pass=0;pass<10;pass++)await Promise.all(owners.map(async({user},i)=>{
 const r=JSON.parse((await state(user,{player_id:seated[i].player_id})).value);
 assert.equal(r.players.length,1);assert.equal(r.players[0].name,'pilot'+i);
}));
console.log('10 isolated rooms, 100 polls ms',Date.now()-startTime);
await Promise.all(owners.map(({user,id})=>state(user,{directory:'exit',id})));
assert.equal(JSON.parse((await state(cookie)).value).rooms.length,0);
if(process.argv.includes('--full-room')){
 const fullRoom=require('./test_full_room.cjs');
 const connect=async()=>{
   const r=await post(url+'api/local/cloud/connect',{});
   assert.equal(r.status,200);
   return 'http://127.0.0.1:'+(await r.json()).port+'/';
 };
 await fullRoom({connect,pid:server.pid});
 return;
}
assert.equal((await state(cookie,{directory:'create',name:'Training',ai_difficulty:'top4'})).status,409);
const room=JSON.parse((await state(cookie,{directory:'create',name:'Training',locked:true,ai_difficulty:'group'})).value).channel;
assert.equal(room.ai_difficulty,'group');
assert.equal(JSON.parse((await state(users[0])).value).rooms[0].ai_difficulty,'group');
const desk=await web('/api/lan/desk',{cookie,body:{role:'referee',room_number:0,create:true}});
assert.equal(JSON.parse(desk.value).creation.owner,true);
const bridge='http://127.0.0.1:' +entry.port+'/api/';
assert.equal((await fetch(bridge+'host/state')).status,404);
assert.equal((await post(bridge+'lan/state',{directory:'enter',id:room.id,code:room.code})).status,200);
const join=await(await post(bridge+'lan/join',{team:'blue',slot:7,model:2771,name:'test',room_number:1,create:false})).json();assert(join.player_id);assert(!join.players[0].host);
const armor={armor_style:'matrix',room_number:1};
assert.equal((await post(bridge+'lan/armor',{...armor,player_id:join.player_id})).status,409);
assert.equal((await web('/api/lan/armor',{cookie,body:{...armor,room_number:0}})).status,409);
assert.equal((await web('/api/lan/armor',{cookie,body:armor})).status,200);
assert.equal((await (await post(bridge+'lan/state',{player_id:join.player_id})).json()).armor_style,'matrix');
assert.equal((await post(bridge+'lan/ready',{player_id:join.player_id,ready:true})).status,200);
const panel='http://127.0.0.1:'+port+'/api/host/';
const level=process.argv.includes('--split')?{red:'final',blue:'top8'}:process.argv.includes('--infinity')?'infinity':'top8';
const difficulty={room_number:1,channel_id:room.id,difficulty_revision:0,ai_difficulty:level};
assert.equal((await post(bridge+'lan/difficulty',{...difficulty,player_id:join.player_id})).status,409);
assert.equal((await post(panel+'difficulty',difficulty)).status,409);
assert.equal((await web('/api/lan/difficulty',{cookie,body:{...difficulty,channel_id:first.id}})).status,409);
assert.equal((await web('/api/lan/difficulty',{cookie,body:{...difficulty,room_number:0}})).status,409);
const changed=JSON.parse((await web('/api/lan/difficulty',{cookie,body:difficulty})).value);
assert.equal(changed.difficulty_revision,1);
assert.equal(changed.players[0].ready,false);
assert.deepEqual(changed.channel.ai_difficulty,level);
assert.deepEqual(JSON.parse((await state(users[0])).value).rooms[0].ai_difficulty,level);
assert.equal((await post(bridge+'lan/ready',{player_id:join.player_id,ready:true,room_number:0,difficulty_revision:1})).status,409);
assert.equal((await post(bridge+'lan/ready',{player_id:join.player_id,ready:true,difficulty_revision:0})).status,409);
assert.equal((await post(bridge+'lan/ready',{player_id:join.player_id,ready:true,difficulty_revision:1})).status,200);
assert.equal((await post(bridge+'lan/start',{player_id:join.player_id})).status,409);
const startDesk={role:'start',room_number:1,create:false,difficulty_revision:1,channel_id:room.id};
assert.equal((await web('/api/lan/desk',{cookie,body:{...startDesk,difficulty_revision:0}})).status,409);
assert.equal((await web('/api/lan/desk',{cookie,body:startDesk})).status,200);
assert.equal((await fetch(panel+'state')).status,200);
const st=await(await post(bridge+'lan/state',{player_id:join.player_id})).json();assert(st.match);
const ws=new WebSocket(bridge.replace('http:','ws:')+'drive/ws');
ws.onopen=()=>ws.send(JSON.stringify({player_id:join.player_id,match_id:st.match.match_id,compact:true,flow:true}));
let last,sequence=0;
ws.onmessage=e=>{
 const message=JSON.parse(e.data);
 if(message.type!=='snapshot')return;
 last=message.state;
 if(last.busy)ws.send(JSON.stringify({seen:last.revision}));
};
async function waitFor(predicate,ms=8000){
 const end=Date.now()+ms;
 while(!last||!predicate(last)){
   if(Date.now()>end)throw Error('snapshot timeout '+last?.frame?.status);
   await new Promise(resolve=>setTimeout(resolve,50));
 }
}
await waitFor(()=>true);
assert.equal(last.metadata.armor_style,'matrix');
assert.deepEqual(last.metadata.ai_difficulty,level);
assert.equal(last.metadata.ai_difficulty_version,1);
assert.equal((await web('/api/lan/difficulty',{cookie,body:{...difficulty,difficulty_revision:1,ai_difficulty:'final'}})).status,409);
assert.equal((await web('/api/lan/armor',{cookie,body:{...armor,armor_style:'classic'}})).status,409);
assert.deepEqual(last.frame.player_seats,[['blue',7,null]]);
if(process.argv.includes('--settlement')){
 const match_id=st.match.match_id,player_id=join.player_id;
 const control=async command=>assert.equal((await post(bridge+'drive/control',{command,player_id,match_id,sequence:++sequence})).status,200);
 await control('ready');await control('skip_prematch');
 await waitFor(s=>s.prematch?.lineup===false);
 await control('confirm_profile');
 await waitFor(s=>!s.prematch&&s.frame.tick>0,12000);
 // The driver's socket stays active longer than the directory polling timeout.
 for(let i=0;i<5;i++){
   await new Promise(resolve=>setTimeout(resolve,9000));
   assert.equal(JSON.parse((await state(cookie)).value).channel.id,room.id);
 }
 const {creation}=JSON.parse((await state(cookie)).value);
 assert.equal((await web('/api/lan/ruling',{cookie,body:{grant:creation.grant,sequence:1,match_id,command:{kind:'forfeit',team:'blue'}}})).status,200);
 await waitFor(s=>!s.busy);
 assert.equal(last.frame.status,'finished');
 assert.equal(last.frame.winner,'red');
 const deskAfter=JSON.parse((await state(cookie)).value);
 assert.equal(deskAfter.channel.id,room.id);
 assert.equal(deskAfter.channel.code,room.code);
 assert.equal(deskAfter.creation.role,'referee');
 assert(deskAfter.creation.owner);
 const after=await (await post(bridge+'lan/state',{player_id})).json();
 assert.equal(after.channel.id,room.id);
 assert.equal(after.you.name,'test');
 assert.equal(after.players[0].ready,false);
 assert.deepEqual(after.ai_difficulty,level);
 assert.equal((await post(bridge+'lan/ready',{player_id,ready:true,difficulty_revision:1})).status,200);
 assert.equal((await web('/api/lan/desk',{cookie,body:startDesk})).status,200);
 const again=await (await post(bridge+'lan/state',{player_id})).json();
 assert.notEqual(again.match.match_id,match_id);
 console.log('Cloud settlement, retained invitation, host desk, driver and rematch OK');
}
ws.close();
assert.equal((await web('/api/room/logout',{cookie,body:{}})).status,200);assert.equal((await web('/api/health',{cookie})).status,401);console.log('mTLS, invitation, panel, lobby and WebSocket OK');
}
run().catch(e=>{console.error(e);process.exitCode=1}).finally(()=>kids.forEach(c=>c.kill()));
