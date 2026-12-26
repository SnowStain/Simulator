const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),ts=require('typescript');

function client(){
  let now=0;
  const sockets=[],timers=new Map();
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
    const context={exports:{},require:id=>imports[id],AbortController,location:{protocol:'https:',host:'testserver'},
      window,WebSocket:Socket,performance:{now:()=>now},fetch:async()=>({ok:true,json:async()=>({})})};
    vm.runInNewContext(code,context);
    return context.exports;
  }
  const api=module('player/transport',{'../liveSnapshot':module('liveSnapshot'),'./network':module('player/network')});
  const seat={team:'red',slot:4},credentials={player_id:'private',match_id:'room'};
  const conn=api.localConnection(credentials,seat,{sequence:1,expired:()=>assert.fail('unexpected release')});
  const states=[];
  conn.watch(s=>{states.push(s);s.frame.robots[0].model_asset='skin';},()=>{});
  const snapshot=(revision,frame,extra={},input_ack)=>sockets.at(-2)?.url.endsWith('/ws')?
    sockets.at(-2).recv({type:'snapshot',input_ack,state:{match_id:'room',busy:true,revision,frame,...extra}}):
    sockets.at(-1).recv({type:'snapshot',input_ack,state:{match_id:'room',busy:true,revision,frame,...extra}});
  function connect(){
    const ws=sockets.at(-1);
    ws.onopen();
    assert.equal(ws.url,'wss://testserver/api/drive/ws');
    assert.equal(ws.sent[0].compact,true);
    ws.recv({type:'static',state:{match_id:'room',frame:{arena:{}}}});
    snapshot(1,{tick:1,dt:.05,status:'running',robots:[{hp:200,model_asset:'original'}]},{metadata:{season:'2027'}});
  }
  connect();
  const motion=x=>conn.input({...seat,action:{move:[x,0]}},()=>{});
  return {conn,sockets,states,timers,snapshot,connect,motion,seat,at:t=>{now=t;}};
}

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
  assert.ok(states.at(-1).frame.arena);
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
