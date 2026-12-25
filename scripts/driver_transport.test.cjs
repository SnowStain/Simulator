const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),ts=require('typescript');
const source=fs.readFileSync(path.join(__dirname,'../frontend/src/player/transport.ts'),'utf8');
const code=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;

async function drive(){
  let stream,accept,online;
  const posts=[],timers=new Set();
  class Socket{
    static OPEN=1;
    readyState=1;
    sent=[];
    constructor(url){this.url=url;stream=this;}
    send(message){this.sent.push(JSON.parse(message));}
    reply(sequence,status=200,detail=''){this.onmessage({data:JSON.stringify({sequence,status,detail})});}
    close(){this.readyState=3;this.onclose();}
  }
  const scope={exports:{},AbortController,WebSocket:Socket,location:{protocol:'http:',host:'localhost'},
    window:{setTimeout(fn){timers.add(fn);return fn;},clearTimeout(fn){timers.delete(fn);}},
    fetch:async(path,init)=>{posts.push([path,JSON.parse(init.body)]);return {ok:true,json:async()=>({}),text:async()=>''};},
    require:()=>({subscribeSnapshots(path,a,b){accept=a;online=b;return ()=>{};}})};
  vm.runInNewContext(code,scope);
  const seat={team:'red',slot:3},connection=scope.exports.localConnection({match_id:'m',player_id:'p'},seat);
  connection.watch(()=>{},()=>{});
  await connection.control('ready');
  const snapshot=(tick,paused=false)=>accept({match_id:'m',busy:true,paused,frame:{tick,status:'running'}});
  snapshot(1);online(true);
  const input=(action,ordered)=>connection.input({...seat,action},ordered);
  return {connection,stream,input,posts,timers,snapshot,online};
}

test('a release follows one unacknowledged turn in order and shares sequence with pause',async()=>{
  const {connection,stream,input,posts,timers,snapshot}=await drive();
  let slots=0;
  const down=input({move:[1,0]},()=>slots++);
  snapshot(2);
  const up=input({move:[0,0]},()=>slots++);
  assert.equal(slots,1);
  assert.deepEqual(stream.sent.map(v=>[v.sequence,v.tick,v.action.move]),[[2,1,[1,0]],[3,2,[0,0]]]);
  stream.reply(2);stream.reply(3);
  await Promise.all([down,up]);
  assert.equal(timers.size,0);
  const late=input({fire:true});
  await connection.control('pause');
  stream.reply(4,409,'驾驶指令已过期');
  await late;
  await input({fire:true});
  assert.equal(stream.sent.length,3);
  assert.equal(posts.at(-1)[1].sequence,5);
  connection.dispose();
});

test('a failed receipt never replays the order, and the next input can fall back to POST',async()=>{
  for(const failure of ['close','timeout','mismatch']){
    const {connection,stream,input,posts,timers}=await drive();
    const order=input({buy_ammo:{remote:false,amount:20}});
    if(failure==='close')stream.close();
    if(failure==='timeout')[...timers][0]();
    if(failure==='mismatch')stream.reply(99);
    await assert.rejects(order,/未确认/);
    assert.equal(timers.size,0);
    await input({fire:false},()=>assert.fail('POST must wait for its response'));
    assert.equal(stream.sent.length,1);
    assert.equal(posts.length,2);
    assert.deepEqual(posts[1][1].action,{fire:false});
    assert.equal(posts[1][1].sequence,3);
    connection.dispose();
  }
});

test('a stale shot returns the original reason and disconnect stops steering',async()=>{
  const {connection,stream,input,online,posts}=await drive();
  const press=input({jump:1});
  stream.reply(2,409,'驾驶画面已过期');
  await assert.rejects(press,e=>e.status===409&&e.message==='驾驶画面已过期');
  online(false);
  await input({fire:true});
  assert.equal(posts.length,1);
  assert.equal(stream.sent.length,1);
  connection.dispose();
});
