const test=require('node:test');
const assert=require('node:assert/strict');
const {completedMatch,clipView,loadHighlights}=require('../frontend/src/player/postMatch.ts');
const {CLIP_PREROLL,CLIP_SECONDS,CLIP_SECOND_SHOT}=require('../frontend/src/highlights.ts');

test('only a natural terminal snapshot starts the player ceremony',()=>{
  const terminal={busy:true,frame:{status:'finished',winner:null,reason:null}};
  assert.equal(completedMatch(terminal,false),true);
  assert.equal(completedMatch({...terminal,busy:false},false),true);
  assert.equal(completedMatch(terminal,true),false);
  assert.equal(completedMatch({...terminal,error:'interrupted'},false),false);
  assert.equal(completedMatch({frame:{status:'finished',reason:'stopped'}},false),false);
  assert.equal(completedMatch({busy:false,frame:{status:'running'}},false),false);
  assert.equal(completedMatch(undefined,false),false);
});

test('reel follows the output then the recipient, including destroyed and missing units',()=>{
  const clip={star:'red-3',rival:'blue-4'},frame={robots:[{id:'blue-4',alive:true}]};
  assert.deepEqual(clipView(clip,frame,0),{selected:'red-3',mode:'follow',side:'output'});
  assert.deepEqual(clipView(clip,frame,CLIP_SECOND_SHOT),{selected:'blue-4',mode:'fpv',side:'input'});
  frame.robots[0].alive=false;
  assert.equal(clipView(clip,frame,CLIP_SECOND_SHOT).mode,'follow');
  assert.equal(clipView(clip,{robots:[]},CLIP_SECOND_SHOT).selected,'red-3');
  assert.equal(clipView({...clip,drone:'air'},frame,0).selected,'air');
  assert.equal(clipView({star:null},frame,0).mode,'orbit');
});

test('reads only the requested match windows, including a one-frame final beat',async()=>{
  const fetch=globalThis.fetch,signal=new AbortController().signal,clips=[{time:1},{time:5}];
  const data={metadata:{match_id:'local'},static:{dt:.05},frames:[{tick:1},{tick:2},{tick:100}],
    windows:[{start:0,count:2},{start:2,count:1}]};
  globalThis.fetch=async(url,options)=>{
    assert.equal(url,'/api/highlights');assert.equal(options.method,'POST');assert.equal(options.signal,signal);
    assert.deepEqual(JSON.parse(options.body),{match_id:'local',at:[1,5],before:CLIP_PREROLL,seconds:CLIP_SECONDS});
    return Response.json(data);
  };
  try{
    const windows=await loadHighlights('local',clips,signal);
    assert.deepEqual(windows.map(w=>w.map(f=>f.tick)),[[1,2],[100]]);
    assert.equal(windows[0][1].dt,.05);
    data.metadata.match_id='other';
    await assert.rejects(loadHighlights('local',clips,signal));
    data.metadata.match_id='local';data.windows[1].count=2;
    await assert.rejects(loadHighlights('local',clips,signal));
  }finally{globalThis.fetch=fetch;}
});
