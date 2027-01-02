const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),ts=require('typescript');

function client(touch=false){
  let now=0;
  const sockets=[],timers=new Map(),posts=[];
  class Socket{
    static OPEN=1;
    readyState=1;
    sent=[];
    constructor(url){this.url=url;sockets.push(this);}
    send(s){this.sent.push(JSON.parse(s));}
    recv(body){this.onmessage({data:JSON.stringify(body)});}
    close(){if(this.readyState===3)return;this.readyState=3;this.onclose?.({code:1000});}
  }
  const window={setTimeout(fn,n){timers.set(fn,n);return fn;},clearTimeout(fn){timers.delete(fn);}};
  function module(name,imports){
    const source=fs.readFileSync(path.join(__dirname,'../frontend/src',name+'.ts'),'utf8');
    const code=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
    const context={exports:{},require:id=>id==='fflate'?require(id):imports[id],TextDecoder,AbortController,location:{protocol:'https:',host:'testserver'},
      window,WebSocket:Socket,performance:{now:()=>now},fetch:async(url,init)=>{
        if(url==='/api/drive/input')posts.push(JSON.parse(init.body));
        return {ok:true,json:async()=>({}),text:async()=>''};
      }};
    vm.runInNewContext(code,context);
    return context.exports;
  }
  const api=module('player/transport',{'../mobile/device':{touch},'../liveSnapshot':module('liveSnapshot'),'./network':module('player/network'),
    './privateRig':{roomRigs:new WeakMap()}});
  const seat={team:'red',slot:4},credentials={player_id:'private',match_id:'room'};
  const conn=api.localConnection(credentials,seat,{sequence:1,expired:()=>assert.fail('unexpected release')});
  const states=[],wireModels=[];
  conn.watch(s=>{states.push(s);wireModels.push(s.frame.robots[0].model_asset);s.frame.robots[0].model_asset='skin';},()=>{});
  const snapshot=(revision,frame,extra={},input_ack)=>sockets.findLast(s=>s.url.endsWith('/ws'))
    .recv({type:'snapshot',input_ack,state:{match_id:'room',busy:true,revision,frame,...extra}});
  function connect(){
    const ws=sockets.at(-1);
    ws.onopen();
    assert.equal(ws.url,'wss://testserver/api/drive/ws');
    assert.equal(ws.sent[0].compact,true);
    ws.recv({type:'static',state:{match_id:'room',frame:{court:{}}}});
    snapshot(1,{tick:1,dt:.05,status:'running',robots:[{hp:200,model_asset:'original'}]},{metadata:{season:'2027'}});
  }
  connect();
  const motion=x=>conn.input({...seat,action:{move:[x,0]}},()=>{});
  return {conn,sockets,posts,states,wireModels,timers,snapshot,connect,motion,seat,at:t=>{now=t;}};
}

test('input ACK timeout recovers independently of snapshots without replaying orders',async()=>{
  const {conn,sockets,posts,seat,motion,at,timers,snapshot}=client(true);
  await conn.control('ready');
  snapshot(2,{tick:2,status:'running',robots:[{hp:200}]});
  const first=sockets[1];
  const purchase=conn.input({...seat,action:{buy_ammo:true}});
  const failed=assert.rejects(purchase,/驾驶指令未确认/);
  at(900);
  [...timers].find(([,ms])=>ms===900)[0]();
  await failed;
  at(1899);snapshot(3,{tick:35,status:'running',robots:[{}]});await motion(1);
  assert.equal(sockets.length,2);
  assert.equal(posts.length,1);
  at(1900);
  const moved=motion(2),second=sockets[2];
  assert.equal(second.url,first.url);
  assert.equal(sockets[0].readyState,1);
  assert.equal(second.sent.length,1);
  assert.equal(second.sent[0].action.move[0],2);
  assert.ok(second.sent[0].sequence>posts[0].sequence);
  first.recv({sequence:first.sent[0].sequence,status:200});
  second.recv({sequence:second.sent[0].sequence,status:200});
  await moved;
  second.close();
  at(2900);snapshot(4,{tick:56,status:'running',robots:[{}]});
  const next=motion(3),third=sockets[3];
  third.recv({sequence:third.sent[0].sequence,status:200});
  await next;
  assert.equal(first.sent.length,1);
  conn.dispose();
  at(20000);await motion(4);
  assert.equal(sockets.length,4);
});

test('two in flight, latest continuous sample retained, edges bypass stale levels',async()=>{
  const {conn,sockets,motion,seat,at,snapshot,states}=client();
  await conn.control('ready');
  const ws=sockets[1];
  snapshot(2,{tick:2,status:'running',robots:[{hp:200}]});
  const sent=[motion(1),motion(2),motion(3),motion(4)];
  assert.deepEqual(ws.sent.map(p=>p.action.move[0]),[1,2]);
  at(35);
  ws.recv({sequence:ws.sent[0].sequence,status:200});
  assert.deepEqual(ws.sent.map(p=>p.action.move[0]),[1,2,4]);
  sent.push(motion(5),conn.input({...seat,action:{fire:true,jump:1}}),conn.input({...seat,action:{fire:false}}));
  assert.equal(ws.sent.length,5);
  assert.equal(ws.sent[3].action.jump,1);
  const sequence=ws.sent.at(-1).sequence;
  at(55);
  for(const p of ws.sent.slice(1))ws.recv({sequence:p.sequence,status:200});
  await Promise.all(sent);
  at(86);
  snapshot(3,{tick:3,robots:[{patch:{hp:185}}]},{base_revision:2},{sequence,tick:3});
  assert.equal(states.at(-1).frame.robots[0].hp,185);
  assert.equal(states.at(-1).frame.status,'running');
  assert.ok(states.at(-1).frame.court);
  at(92);
  const n=conn.network.read();
  assert.equal(n.inputSequence,sequence);
  assert.equal(n.appliedTick,3);
  assert.equal(n.appliedMs,51);
  assert.equal(n.rttMs,20);
  assert.equal(n.snapshotAgeMs,6);
  assert.equal(n.coalesced,2);
  assert.equal(n.deltaSnapshots,1);
  conn.dispose();
});

test('stalled open socket is replaced without waiting for TCP close and late frames are ignored',()=>{
  const {conn,sockets,states,timers,connect,snapshot}=client();
  const old=sockets[0],watch=[...timers.keys()][0];
  assert.equal(timers.get(watch),1200);
  timers.delete(watch);
  watch();
  assert.equal(conn.network.read().reconnects,1);
  assert.equal(old.readyState,3);
  old.recv({type:'snapshot',state:{busy:true,match_id:'room',frame:{tick:55}}});
  assert.equal(states.length,1);
  connect();
  assert.equal(states.length,2);
  snapshot(3,{tick:3,status:'running',robots:[{}]},{paused:true});
  assert.equal(timers.size,0);
  snapshot(4,{tick:4,status:'running',robots:[{}]});
  assert.equal(timers.size,1);
  conn.dispose();
  assert.equal(timers.size,0);
});

test('snapshot confirms only its exact sampled input and a late receipt still consumes its own slot',async()=>{
  const {conn,sockets,snapshot,motion,seat,at}=client(true);
  await conn.control('ready');
  snapshot(2,{tick:2,status:'running',robots:[{}]});
  const ws=sockets[1],a=motion(1);
  const b=conn.input({...seat,action:{jump:1}});
  const [first,second]=ws.sent;
  at(150);
  snapshot(3,{tick:5,status:'running',robots:[{}]}, {},{sequence:second.sequence,tick:5});
  await b;
  assert.equal(conn.network.read().appliedReceipts,1);
  const rejected=assert.rejects(a,/驾驶画面已过期/);
  at(450);
  ws.recv({sequence:first.sequence,status:409,detail:'驾驶画面已过期'});
  ws.recv({sequence:second.sequence,status:200});
  await rejected;
  assert.equal(ws.readyState,1);
  assert.equal(conn.network.read().staleInputs,1);
  assert.equal(conn.network.read().inputTimeouts,0);
  conn.dispose();
});

test('stale samples are discarded while releases stay ordered and the next frame resumes movement',async()=>{
  const {conn,sockets,snapshot,motion,seat,at}=client(true);
  await conn.control('ready');
  snapshot(2,{tick:2,status:'running',robots:[{}]});
  const ws=sockets[1];
  at(320);await motion(1);
  await conn.input({...seat,action:{move:[1,0]}},undefined,true);
  assert.equal(ws.sent.length,0);
  const release=conn.input({...seat,action:{fire:false}});
  ws.recv({sequence:ws.sent[0].sequence,status:200});await release;
  snapshot(3,{tick:9,status:'running',robots:[{}]});
  const next=motion(2);
  assert.equal(ws.sent[1].tick,9);
  ws.recv({sequence:ws.sent[1].sequence,status:200});await next;
  conn.dispose();
});

test('invalid baseline closes, reconnect restarts with static and full data',()=>{
  const {conn,sockets,states,timers,snapshot,connect}=client();
  snapshot(9,{tick:4,robots:[]},{base_revision:6});
  assert.equal(states.length,1);
  assert.equal(sockets[0].readyState,3);
  const reconnect=[...timers.keys()][0];
  reconnect();connect();
  assert.equal(states.length,2);
  assert.equal(conn.network.read().reconnects,1);
  conn.dispose();
});

test('full stream can switch to deltas without leaking pilot model overrides into the baseline',()=>{
  const {conn,snapshot,states,sockets,wireModels}=client();
  snapshot(2,{tick:2,status:'running',robots:[{hp:175,model_asset:'unit'}]});
  snapshot(3,{tick:3,robots:[{patch:{hp:140}}]},{base_revision:2});
  snapshot(4,{tick:4,robots:[{patch:{hp:110}}]},{base_revision:3});
  assert.deepEqual(states.map(s=>s.frame.robots[0].hp),[200,175,140,110]);
  assert.deepEqual(wireModels,['original','unit','unit','unit']);
  assert.deepEqual(sockets[0].sent.slice(1).map(m=>m.seen),[1,2,3,4]);
  conn.dispose();
});

test('desktop and touch seats request deltas and recover with a new full stream',()=>{
  const desktop=client();
  assert.equal(desktop.sockets[0].sent[0].mobile_delta,1);
  desktop.conn.dispose();
  for(const [base_revision,robots] of [[99,[{patch:{}}]],[1,[]],[1,[{}]],[1,[{patch:null}]]]){
    const {conn,sockets,states,timers,snapshot,connect}=client(true);
    assert.equal(sockets[0].sent[0].mobile_delta,1);
    snapshot(2,{tick:2,robots},{base_revision});
    assert.equal(states.length,1);
    assert.equal(sockets[0].readyState,3);
    [...timers.keys()][0]();connect();
    assert.equal(sockets[2].sent[0].mobile_delta,undefined);
    assert.equal(states.at(-1).frame.robots[0].hp,200);
    conn.dispose();
  }
});

test('binary poses preserve the baseline and disable compression on a corrupt frame',()=>{
  const {conn,sockets,states,timers,connect,wireModels}=client(true);
  const stream=sockets[0];
  assert.equal(stream.sent[0].binary_delta,1);
  assert.equal(stream.binaryType,'arraybuffer');
  const header=Buffer.from(JSON.stringify({type:'snapshot',state:{match_id:'room',busy:true,
    revision:2,base_revision:1,frame:{tick:2,status:'running'}}}));
  // robots -> element 0 -> hp, then three nested terminators.
  const body=Buffer.concat([Buffer.alloc(4),header,Buffer.from([2,2,3]),Buffer.alloc(11)]);
  body.writeUInt32LE(header.length);
  body.writeDoubleLE(187.25,7+header.length);
  const wire=Buffer.concat([Buffer.alloc(4),require('node:zlib').deflateRawSync(body)]);
  wire.writeUInt32LE(body.length);
  stream.onmessage({data:Uint8Array.from(wire).buffer});
  assert.equal(states[1].frame.robots[0].hp,187.25);
  assert.equal(states[0].frame.robots[0].hp,200);
  assert.deepEqual(wireModels,['original','original']);
  wire.writeUInt32LE(0xffffffff);
  stream.onmessage({data:Uint8Array.from(wire).buffer});
  assert.equal(states.length,2);
  assert.equal(stream.readyState,3);
  [...timers.keys()][0]();connect();
  assert.equal(sockets[2].sent[0].binary_delta,undefined);
  assert.equal(sockets[2].sent[0].mobile_delta,1);
  conn.dispose();
});

test('mobile patches carry skipped events separately, retain radar changes and steer at the latest tick',async()=>{
  const {conn,sockets,states,snapshot,motion}=client(true);
  await conn.control('ready');
  const hit={type:'hit',tick:2},destroy={type:'destroy',tick:5};
  snapshot(5,{tick:5,events:[destroy],robots:[{patch:{hp:0,alive:false}}],radar:{red:{online:false}}},
    {base_revision:1,events:[hit,destroy]});
  assert.deepEqual(states.at(-1).events,[hit,destroy]);
  assert.deepEqual(states.at(-1).frame.events,[destroy]);
  assert.equal(states.at(-1).frame.radar.red.online,false);
  assert.equal(states.at(-1).metadata.season,'2027');
  snapshot(6,{tick:6,events:[],robots:[{replace:{id:'red-4',alive:true,hp:200}}],radar:{}},{base_revision:5,events:[]});
  assert.equal(states.at(-1).frame.robots[0].alive,true);
  assert.equal(states.at(-1).frame.radar.red,undefined);
  assert.equal(states[1].frame.robots[0].alive,false);
  const sent=motion(1),ws=sockets[1];
  assert.equal(ws.sent.at(-1).tick,6);
  ws.recv({sequence:ws.sent.at(-1).sequence,status:200});
  await sent;
  assert.deepEqual(sockets[0].sent.slice(1).map(m=>m.seen),[1,5,6]);
  conn.dispose();
});

test('short steering starts on a positive ACK and retains releases and orders',async()=>{
  const {conn,sockets,seat,snapshot}=client();
  await conn.control('ready');
  snapshot(2,{tick:2,status:'running',robots:[{hp:200}]});
  const input=sockets[1];
  const first=conn.input({...seat,action:{fire:true}});
  assert.equal(input.sent[0].team,'red');
  input.recv({status:200,sequence:input.sent[0].sequence,short:true});
  await first;
  const stop=conn.input({...seat,action:{fire:false,move:[0,0]}});
  const [seq,tick,action]=input.sent[1];
  assert.equal(tick,2);
  assert.deepEqual(action,{fire:false,move:[0,0]});
  input.recv(seq);
  await stop;
  const old=conn.input({...seat,action:{jump:1}});
  input.recv({sequence:input.sent[2][0],status:409});
  await assert.rejects(old,{status:409});
  conn.dispose();
});

test('negotiated levels omit repeated headings without changing precision or losing an order',async()=>{
  const {conn,sockets,seat,snapshot}=client(true);
  await conn.control('ready');
  snapshot(2,{tick:2,status:'running',robots:[{hp:200}]});
  const input=sockets[1],aim=1.123456789012345;
  const action={move:[.125,-.5],aim,pitch:-.42,fire:false,heading:aim,power:80};
  const full=conn.input({...seat,action});
  input.recv({status:200,sequence:input.sent[0].sequence,short:true,levels:1});
  await full;
  const next=conn.input({...seat,action});
  const [seq,tick,packed]=input.sent[1];
  assert.equal(tick,2);
  assert.deepEqual(packed,[.125,-.5,aim,-.42,false,null,80]);
  assert.ok(JSON.stringify(input.sent[1]).length<JSON.stringify(input.sent[0]).length/2);
  input.recv(seq);
  await next;
  const order={...action,jump:1};
  const send=conn.input({...seat,action:order,assist:'target'});
  assert.deepEqual(input.sent[2].slice(2),[order,'target']);
  input.recv(input.sent[2][0]);
  await send;
  conn.dispose();
});

test('ordered binary updates follow a replacement with different fields and preserve previous samples',()=>{
  const {conn,sockets,states,wireModels}=client(true);
  const number=n=>{const b=Buffer.alloc(8);b.writeDoubleLE(n);return b;};
  function update(revision,...changes){
    const header=Buffer.from(JSON.stringify({type:'snapshot',state:{match_id:'room',busy:true,
      revision,base_revision:revision-1,frame:{tick:revision,status:'running'}}}));
    const body=Buffer.concat([Buffer.alloc(4),header,Buffer.from([2]),...changes,Buffer.alloc(2)]);
    body.writeUInt32LE(header.length);
    const packet=Buffer.concat([Buffer.alloc(4),require('node:zlib').deflateRawSync(body)]);
    packet.writeUInt32LE(body.length);
    sockets[0].onmessage({data:Uint8Array.from(packet).buffer});
  }
  for(const tick of [2,3])update(tick,Buffer.from([2,3]),number(200-tick),Buffer.alloc(1));
  const replacement=Buffer.from(JSON.stringify({model_asset:'unit',hp:150,alive:true}));
  update(4,Buffer.from([1,replacement.length]),replacement);
  for(const tick of [5,6])update(tick,Buffer.from([2,11]),number(150-tick),Buffer.alloc(1));
  assert.deepEqual(states.map(s=>s.frame.robots[0].hp),[200,198,197,150,145,144]);
  assert.deepEqual(wireModels,['original','original','original','unit','unit','unit']);
  assert.equal(states.at(-1).frame.robots[0].alive,true);
  conn.dispose();
});

test('binary v2 carries exact low bytes and rejects a truncated numeric patch',()=>{
  for(const touch of [false,true]){
    const {conn,sockets,states}=client(touch);
    const stream=sockets[0];
    assert.equal(stream.sent[0].pose_version,2);
    function send(revision,width,low){
      const header=Buffer.from(JSON.stringify({type:'snapshot',state:{match_id:'room',busy:true,
        revision,base_revision:revision-1,frame:{tick:revision,status:'running'}}}));
      const raw=Buffer.concat([Buffer.alloc(4),header,Buffer.from([2,2,width]),low,Buffer.alloc(3)]);
      raw.writeUInt32LE(header.length);
      const packet=Buffer.concat([Buffer.alloc(4),require('node:zlib').deflateRawSync(raw)]);
      packet.writeUInt32LE(raw.length);
      stream.onmessage({data:Uint8Array.from(packet).buffer});
    }
    const value=Buffer.alloc(8);
    value.writeDoubleLE(200);
    for(const width of [5,6,7]){
      for(let i=0;i<width;i++)value[i]=(i+1)*width;
      send(width-3,width,value.subarray(0,width));
      assert.equal(states.at(-1).frame.robots[0].hp,value.readDoubleLE());
      assert.equal(states[0].frame.robots[0].hp,200);
    }
    send(5,7,Buffer.alloc(1));
    assert.equal(stream.readyState,3);
    assert.equal(states.length,4);
    conn.dispose();
  }
});
