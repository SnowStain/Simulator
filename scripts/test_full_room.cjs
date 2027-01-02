'use strict';
// node scripts/test_full_room.cjs or node scripts/test_native_cloud.cjs <local IP> <openssl> --full-room
// --round runs to natural settlement. --render drives one seat in Edge. --meter uses Python psutil.
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const {spawn}=require('node:child_process'),{createInterface}=require('node:readline');
const {once}=require('node:events'),{setTimeout:delay}=require('node:timers/promises');
const ts=require('typescript'),decoder={};
const source=fs.readFileSync(path.join(__dirname,'../frontend/src/liveSnapshot.ts'),'utf8');
new Function('exports','require',ts.transpileModule(source,{compilerOptions:{
  module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText)(decoder,require);
const flags=new Set(process.argv.slice(2)),round=flags.has('--round'),render=flags.has('--render');
const rules=require('../player/catalog.json').health.seasons['2027'];
const map=flags.has('--uc')?rules.map:'rmul2027',slots=flags.has('--uc')?rules.slots:[1,3,7];
const capacity=slots.length*2;
async function api(url,route,body,status=200){
  const res=await fetch(url+'api/'+route,{method:'POST',headers:{'content-type':'application/json'},
    body:JSON.stringify(body),signal:AbortSignal.timeout(12000)});
  const data=await res.json();
  assert.equal(res.status,status,route+' '+(data.detail??res.status));
  return data;
}
function meter(pid){
  if(!flags.has('--meter'))return {read:async()=>null,close(){}};
  const p=spawn('python',['-u','-c',[
    'import psutil,sys,time,json','p=psutil.Process(int(sys.argv[1]))','for line in sys.stdin:',
    ' c=p.cpu_times();print(json.dumps([time.perf_counter(),c.user+c.system,p.memory_info().rss]))'
  ].join('\n'),String(pid)],{windowsHide:true,stdio:['pipe','pipe','inherit']});
  const lines=createInterface({input:p.stdout})[Symbol.asyncIterator]();
  let prev;
  return {async read(label){
    p.stdin.write('\n');
    const sample=JSON.parse((await lines.next()).value);
    if(prev)console.log(label,'CPU ms/s',Math.round(1000*(sample[1]-prev[1])/(sample[0]-prev[0])),
      'RSS MiB',Math.round(sample[2]/1048576));
    prev=sample;
  },close(){p.stdin.end();}};
}
async function fullRoom({host,url,connect,pid}){
  const cloud=!!connect,stats=meter(pid),sockets=[],views=[],errors=[];
  let browser,page,poll,match_id,grant,channel;
  const seats=[],audience=[];
  const endpoint=async()=>{
    const base=cloud?await connect():url;
    const peer={base,api:(route,data={},status)=>api(base,route,data,status)};
    if(channel)await peer.api('lan/state',{directory:'enter',id:channel.id,code:channel.code});
    return peer;
  };
  const open=(peer,route)=>{
    const ws=new WebSocket(peer.base.replace('http:','ws:')+'api/'+route);
    sockets.push(ws);ws.binaryType='arraybuffer';return ws;
  };
  async function wait(test,max=12000){
    const until=Date.now()+max;
    for(;;){
      if(errors.length)throw errors[0];
      if(await test())return;
      if(Date.now()>until)throw Error('Timeout '+test+' '+JSON.stringify(views.map(v=>[v.state?.frame.tick,v.state?.prematch?.stage,v.ws?.readyState])));
      await delay(20);
    }
  }
  const checks=[];
  function compare(a,b,label){
    const frames=new Map(),result={label,frames:0,original:0,optimized:0};
    checks.push(result);
    for(const peer of [a,b])peer.check=(s,bytes)=>{
      const other=frames.get(s.revision);
      if(other){
        assert.deepEqual(s.frame,other.frame,label+' revision '+s.revision);
        frames.delete(s.revision);
        result.frames++;
        result.original+=peer===a?bytes:other.bytes;
        result.optimized+=peer===b?bytes:other.bytes;
      }else frames.set(s.revision,{frame:s.frame,bytes});
      if(frames.size>20)frames.delete(frames.keys().next().value);
    };
  }
  function subscribe(peer){
    const {player_id,team,slot}=peer,drive=!!player_id;
    const ws=peer.ws=open(peer,peer.monitor?'host/watch':drive?'drive/ws':'lan/watch'),decode=decoder.snapshotDecoder(true,true,true);
    peer.state=null;peer.times=[];peer.bytes=0;peer.binary=0;
    ws.onopen=()=>ws.send(JSON.stringify(peer.full?{match_id}:{match_id,player_id,compact:drive,flow:true,
      mobile_delta:1,binary_delta:1,pose_version:peer.legacy?undefined:2}));
    ws.onmessage=({data})=>{
      if(peer.ws!==ws||ws.readyState!==1)return;
      try{
        const msg=decode(data);
        if(msg.type==='static'){assert.equal(msg.state.match_id,match_id);return;}
        assert.equal(msg.type,'snapshot');
        const s=msg.state;
        assert.equal(s.match_id,match_id);
        if(!peer.monitor)assert.equal(s.radar_side,drive?team:'watch');
        assert.equal(s.frame.robots.length,capacity);
        if(peer.state)assert(s.revision>peer.state.revision);
        if(s.input_ack){
          assert(drive&&s.input_ack.sequence>=peer.floor&&s.input_ack.sequence<peer.floor+100000);
          peer.ack=s.input_ack.sequence;
        }
        peer.state=s;
        if(!s.busy)ws.close();
        else if(peer.slow&&s.frame.tick>=80&&!peer.recovered){
          // Simulate one stalled decoder without holding up the other viewers.
          if(!peer.held){
            peer.held=true;
            setTimeout(()=>{
              if(ws.readyState!==1)return;
              peer.resumeAt=peer.state.frame.tick;
              peer.recovered=true;
              ws.send(JSON.stringify({seen:peer.state.revision}));
            },500);
          }
        }else{
          if(peer.recovered&&peer.resumeAt!==undefined){
            assert(s.frame.tick>peer.resumeAt+1);
            peer.resumeAt=undefined;
          }
          ws.send(JSON.stringify({seen:s.revision}));
        }
        if(!s.prematch&&s.busy){
          if(flags.has('--inspect-wire')&&s.frame.tick===90&&typeof data!=='string'&&(peer===seats[0]||peer===audience[0])){
            const buf=require('node:zlib').inflateRawSync(Buffer.from(data).subarray(4));
            const h=buf.readUInt32LE(),msg=JSON.parse(buf.subarray(4,4+h));
            console.log('header',h,'pose',buf.length-4-h,'zip',data.byteLength,
              Object.fromEntries(Object.entries(msg.state.frame).map(([k,v])=>[k,JSON.stringify(v).length])));
          }
          const received=performance.now(),gap=received-peer.times.at(-1);
          if(gap>=100){
            console.log('snapshot gap',new Date().toISOString(),drive?team+slot:peer.monitor?'host':'observer'+audience.indexOf(peer),
              peer.lastTick,'->',s.frame.tick,Math.round(gap),'ms');
          }
          peer.lastTick=s.frame.tick;
          peer.times.push(received);
          const bytes=typeof data==='string'?Buffer.byteLength(data):data.byteLength;
          peer.bytes+=bytes;
          peer.check?.(s,bytes);
          if(typeof data!=='string')peer.binary++;
          if(peer.input?.readyState===1){
            const tick=s.frame.tick,dir=team==='red'?1:-1;
            const action={move:[Math.floor(tick/60)%2?0:dir,0],fire:tick%40<20,aim:dir===1?0:Math.PI,pitch:0};
            peer.input.send(JSON.stringify({player_id,match_id,team,slot,sequence:++peer.sequence,tick,action}));
          }
        }
      }catch(e){errors.push(e);}
    };
  }
  try{
    const desk=await endpoint();
    if(cloud){
      ({channel}=await desk.api('lan/state',{directory:'create',name:map,map,locked:true}));
      await desk.api('lan/desk',{role:'referee',map,room_number:0,create:true});
    }else ({grant}=await api(host,'host/role',{role:'referee'}));
    const start=()=>cloud?desk.api('lan/desk',{role:'start',map,room_number:1,create:false,channel_id:channel.id}):api(host,'host/start',{});
    for(const team of ['red','blue'])for(const slot of slots){
      const p=await endpoint(),floor=(seats.length+1)*100000;
      const {player_id}=await p.api('lan/join',{team,slot,name:team+slot,map,model:rules.default_lineup[slot],room_number:1,create:false});
      assert(player_id);
      Object.assign(p,{player_id,team,slot,sequence:floor,floor});
      p.ready=()=>p.api('lan/ready',{player_id,ready:true});
      p.control=(command,profile)=>p.api('drive/control',{player_id,match_id,sequence:++p.sequence,command,profile});
      await p.ready();
      seats.push(p);
    }
    for(let i=0;i<4;i++)audience.push(await endpoint());
    if(cloud)await audience[0].api('lan/desk',{role:'observer',map,room_number:1,create:false});
    const ui=render?seats[1]:null,drivers=seats.filter(p=>p!==ui);
    const state=p=>p.api('lan/state',{player_id:p.player_id});
    await start();
    ({match_id}=(await state(seats[0])).match);
    if(cloud){
      grant=(await state(desk)).creation.grant;
      poll=setInterval(()=>Promise.all([desk,...audience].map(state)).catch(e=>errors.push(e)),4000);
    }
    if(flags.has('--compare')){
      for(const p of drivers.filter(p=>p.slot===1)){
        const legacy={...p,legacy:true};
        compare(legacy,p,p.team);
        subscribe(legacy);
      }
      audience[1].full=true;
      audience[2].slow=true;
      compare(audience[1],audience[0],'spectator');
      if(host){
        const original={base:host,monitor:true,full:true},updated={base:host,monitor:true};
        compare(original,updated,'host');
        subscribe(original);subscribe(updated);
      }
    }
    for(const p of drivers){
      views.push(p);subscribe(p);
      p.input=open(p,'drive/input');
      p.input.onmessage=({data})=>{
        const response=JSON.parse(data);
        if(response.status!==200)errors.push(Error(JSON.stringify(response)));
      };
    }
    for(const p of audience){
      views.push(p);subscribe(p);
      await wait(()=>p.state);
      const free=(await state(desk)).watch_free;
      assert.equal(free,3-audience.indexOf(p),'spectator counted twice or vacancy incorrect');
    }
    const excess=open(desk,'lan/watch');
    excess.onopen=()=>excess.send(JSON.stringify({match_id}));
    const [closed]=await once(excess,'close',{signal:AbortSignal.timeout(5000)});
    assert.equal(closed.code,1008);
    const returning=audience.at(-1);
    returning.ws.close();
    await wait(async()=>(await state(desk)).watch_free===1);
    subscribe(returning);
    await wait(()=>returning.state);
    assert.equal((await state(desk)).watch_free,0);
    console.log('Four spectator slots, full rejection and vacancy reuse OK');
    await wait(()=>drivers.every(p=>p.state?.prematch?.lineup));
    await stats.read('start');
    await delay(4000);
    await stats.read('lineup');
    for(const p of drivers){await p.control('ready');await p.control('skip_prematch');}
    if(ui){
      browser=await require('playwright').chromium.launch({channel:'msedge',headless:true,args:['--enable-gpu','--mute-audio','--no-proxy-server']});
      page=await browser.newPage({viewport:{width:1600,height:900},deviceScaleFactor:1});
      page.on('pageerror',e=>errors.push(e));
      page.setDefaultTimeout(40000);
      await page.addInitScript(id=>{
        localStorage.setItem('soul.player.options.v1',JSON.stringify({quality:'high',robotDetail:'high',effects:'high'}));
        sessionStorage.setItem('court.lan.seat.v1',id);
      },ui.player_id);
      await page.goto(ui.base);
      await page.getByRole('button',{name:'跳过展示',exact:true}).click();
    }
    await wait(()=>drivers.every(p=>p.state.prematch?.lineup===false));
    for(const p of drivers.filter(p=>rules.roles[p.slot]==='infantry')){
      p.profile=p.team==='red'?{chassis:'power',weapon:'burst'}:{chassis:'hp',weapon:'cooling'};
      await p.control('profile',p.profile);
    }
    await wait(()=>drivers.filter(p=>p.profile).every(p=>p.state.prematch?.selection?.weapon===p.profile.weapon));
    for(const p of drivers)await p.control('confirm_profile');
    if(ui)await page.locator('.drive-check .pilot-act-resume:enabled').click();
    await wait(()=>views.every(p=>p.state.frame.tick>=10),22000);
    const startTime=performance.now(),first=drivers[0].state.frame.tick;
    await stats.read('check');
    console.log('running',cloud?'cloud':'LAN',map,first,'referee bytes',Buffer.byteLength(JSON.stringify(cloud?(await state(desk)).creation.live:(await (await fetch(host+'api/host/state')).json()).match)));
    const cut=drivers.at(-1);
    cut.ws.close();
    await delay(700);
    subscribe(cut);
    await wait(()=>cut.state?.frame.tick>first&&cut.binary>0);
    console.log('rejoined',cut.team,cut.slot,cut.state.frame.tick);
    // Use the live clock for both RMUL and the longer RMUC match.
    const remaining=drivers[0].state.frame.remaining;
    if(round)assert(Number.isFinite(remaining)&&remaining>0);
    const deadline=round?performance.now()+(remaining+60)*1000:0;
    if(ui)await require('./room_render.cjs')(page,deadline,capacity);
    await wait(()=>views.every(p=>round?!p.state.busy:p.state.frame.tick>=260),round?deadline-performance.now():25000);
    await stats.read('playing');
    const tick=drivers[0].state.frame.tick,elapsed=performance.now()-startTime;
    console.log('tick',tick,'elapsed s',Math.round(elapsed)/1000,'Hz',((tick-first)*1000/elapsed).toFixed(2));
    for(const group of [drivers,audience]){
      const gaps=group.flatMap(p=>p.times.slice(1).map((t,i)=>t-p.times[i])).sort((a,b)=>a-b);
      console.log(group===drivers?'drivers':'watchers','p95/max ms',gaps[Math.floor(.95*gaps.length)].toFixed(1),gaps.at(-1).toFixed(1),
        'bytes/frame',Math.round(group.reduce((n,p)=>n+p.bytes,0)/group.reduce((n,p)=>n+p.times.length,0)));
    }
    assert(drivers.every(p=>p.binary>0&&(rules.roles[p.slot]==='aerial'||p.ack)));
    assert(audience.every(p=>p.full?p.binary===0:p.binary>0));
    if(flags.has('--compare'))assert(audience[2].recovered&&audience[2].resumeAt===undefined);
    for(const c of checks){
      assert(c.frames>200);
      console.log(c.label,c.frames,'identical frames, bytes/frame',Math.round(c.original/c.frames),'->',Math.round(c.optimized/c.frames));
    }
    if(!round){
      const ruling={grant,sequence:1,match_id,command:{kind:'forfeit',team:'blue'}};
      if(cloud)await desk.api('lan/ruling',ruling);else await api(host,'host/referee',ruling);
    }
    await wait(()=>views.every(p=>!p.state.busy));
    for(const p of views){
      assert.equal(p.state.frame.status,'finished');
      assert.equal(p.state.frame.winner,round?views[0].state.frame.winner:'red');
    }
    for(const p of seats){
      const s=await state(p);
      assert.equal(s.you.name,p.team+p.slot);
      assert.equal(s.players.length,capacity);
      assert(s.players.every(x=>!x.ready));
    }
    for(const p of seats)await p.ready();
    await start();
    const again=(await state(seats[0])).match.match_id;
    assert.notEqual(again,match_id);
    match_id=again;
    const fresh={...seats[0],input:null,check:null};
    subscribe(fresh);
    await wait(()=>fresh.state?.prematch?.lineup);
    assert.deepEqual(errors,[]);
    console.log('PASS',map,'referee, four spectators, reconnect, settlement and next round');
  }catch(e){
    if(page)console.log((await page.locator('body').innerText()).slice(-350));
    throw e;
  }finally{
    clearInterval(poll);
    stats.close();
    for(const ws of sockets)ws.close();
    await browser?.close();
  }
}
module.exports=fullRoom;
if(require.main===module)(async()=>{
  const cwd=require('./test_directory.cjs')('rmul-full-');
  const exe=path.resolve(process.env.CARGO_TARGET_DIR||'player/target','release',process.platform==='win32'?'artinx-player.exe':'artinx-player');
  const child=spawn(exe,['--dist',path.resolve(process.env.DRIVE_DIST||'frontend/dist'),'--dedicated','--host','127.0.0.2','--port','0','--map',map],
    {cwd,windowsHide:true,env:{...process.env,RMUC_USER_DATA:cwd},stdio:['ignore','pipe','inherit']});
  try{
    const lines=createInterface({input:child.stdout})[Symbol.asyncIterator]();
    const next=async()=>(await lines.next()).value.trim().split(' ').pop();
    await fullRoom({host:await next(),url:await next(),pid:child.pid});
  }finally{if(child.kill())await once(child,'exit');}
})().catch(e=>{console.error(e);process.exitCode=1;});
