const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),ts=require('typescript');
const source=fs.readFileSync(path.join(__dirname,'../frontend/src/liveSnapshot.ts'),'utf8');
const code=ts.transpileModule(source,{fileName:'liveSnapshot.ts',compilerOptions:{
  module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX
}}).outputText;
const scope={exports:{},require:id=>id==='react'?require('react'):{}};
vm.runInNewContext(code,scope);
const {liveSnapshotFeed}=scope.exports;

function stream(){
  const marks=[];
  let feed={frame:null,generation:'initial',replay:false};
  const send=(tick,now,patch={},events=[])=>{
    const state={frame:{tick,dt:.05,status:'running'},match_id:'a',speed:1,paused:false,...patch};
    return feed=liveSnapshotFeed(feed,state,events,marks,now);
  };
  return {marks,send};
}

test('control echoes and reconnects retain the last distinct pose and its timestamp',()=>{
  const {marks,send}=stream();
  const first=send(10,100);
  const live=send(11,150,{},[{type:'hit'}]);
  for(const time of [155,167,180,194])assert.equal(send(11,time),live);
  assert.equal(live.events[0].type,'hit');
  const reconnected=send(11,195,{},[{type:'destroy'}]);
  assert.equal(reconnected.events[0].type,'destroy');
  assert.equal(reconnected.previous,first.frame);
  assert.equal(reconnected.received,150);
  assert.equal(marks.length,2);
  const skipped=send(13,250);
  assert.equal(skipped.previous,reconnected.frame);
  assert.equal(skipped.pace,50);
});

test('pause, speed changes, prematch and new matches start fresh pace windows',()=>{
  const {marks,send}=stream();
  assert.equal(send(0,0,{frame:{tick:0,dt:.05,status:'ready'}}).paused,true);
  assert.equal(marks.length,0);
  const first=send(1,100);
  send(2,150);
  const fast=send(2,175,{speed:2});
  assert.equal(fast.speed,2);
  assert.equal(fast.pace,25);
  assert.equal(fast.previous,first.frame);
  assert.equal(fast.received,150);
  assert.equal(send(2,200,{paused:true}).paused,true);
  assert.equal(marks.length,0);
  const resumed=send(2,5000);
  assert.equal(resumed.received,5000);
  assert.equal(resumed.previous,null);
  assert.equal(send(3,5050).previous,resumed.frame);
  assert.equal(send(4,5100).pace,50);
  const next=send(4,5200,{match_id:'b'});
  assert.equal(next.previous,null);
  assert.equal(next.received,5200);
  assert.equal(marks.length,1);
});
