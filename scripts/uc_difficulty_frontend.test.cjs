const {test}=require('node:test');
const assert=require('node:assert/strict');
const {createElement}=require('react');
const {renderToStaticMarkup}=require('react-dom/server');
const {Assembly}=require('../frontend/src/player/Assembly.tsx');
const {Rooms}=require('../frontend/src/player/Rooms.tsx');
const {DifficultyPicker}=require('../frontend/src/player/DifficultyPicker.tsx');
const {newPlan,formation,leagueCatalog,playerHardware}=require('../frontend/src/player/formation.ts');
const {aiLevels,difficultyName,savedDifficulty,rememberDifficulty}=require('../frontend/src/player/aiDifficulty.ts');
const {trainingSetup}=require('../frontend/src/mobile/training.ts');
const {deploy}=require('../frontend/src/player/transport.ts');
const raw=require('../player/catalog.json'),hardware=playerHardware(raw['drive/models']);
const catalog={...raw.health,...hardware,skins:hardware.builtin_skins};
const render=(component,props)=>renderToStaticMarkup(createElement(component,props));

test('UC solo and pure spectator difficulty agree with the offline worker and replay',()=>{
  assert.deepEqual([...aiLevels],['group','top16','top8','final','infinity']);
  assert.deepEqual(aiLevels.map(difficultyName),['国赛小组赛','16 强','8 强','决赛','无限']);
  const plan=newPlan(catalog);
  for(const difficulty of aiLevels)for(const spectate of [true,false]){
    const html=render(Assembly,{plan,catalog,team:'red',focus:3,pending:false,difficulty,spectate});
    assert.ok(html.includes('AI 难度 · '+difficultyName(difficulty)));
    const planData={...formation(plan,catalog,spectate),ai_difficulty:difficulty};
    const {metadata,init}=trainingSetup(planData,catalog);
    assert.equal(init.ai_difficulty,difficulty);
    assert.equal(metadata.ai_difficulty,difficulty);
    assert.equal(metadata.ai_difficulty_version,1);
    assert.equal(metadata.driver.spectate===true,spectate);
  }
  assert.equal(trainingSetup(formation(plan,catalog),catalog).init.ai_difficulty,'top16');
});

test('RMUL and test drive do not inherit UC difficulty',()=>{
  const league=leagueCatalog(catalog),plan=newPlan(league);
  assert.doesNotMatch(render(Assembly,{plan,catalog:league,team:'red',focus:3,pending:false,difficulty:'final'}),/ai-level-trigger/);
  for(const scenario of [{...formation(plan,league),ai_difficulty:'final'},
                         {...formation(newPlan(catalog),catalog),test_drive:true,ai_difficulty:'final'}]){
    const {init,metadata}=trainingSetup(scenario,catalog);
    assert.equal('ai_difficulty' in init,false);
    assert.equal('ai_difficulty' in metadata,false);
  }
});

test('only a legal solo preference is restored and room creation starts independently',()=>{
  const previous=globalThis.localStorage,store=new Map();
  try{
    globalThis.localStorage={getItem:k=>store.get(k),setItem:(k,v)=>store.set(k,v)};
    assert.equal(savedDifficulty(),'top16');
    rememberDifficulty('final');
    assert.equal(savedDifficulty(),'final');
    const html=render(Rooms,{supportsDifficulty:true,rooms:[{id:'a',name:'UC',ai_difficulty:'top8',league:false}]});
    assert.ok(html.includes('AI 8 强')&&html.includes('AI 难度 · 16 强'));
    store.set('soul.player.ai-difficulty.v1','invalid');
    assert.equal(savedDifficulty(),'top16');
    assert.equal(difficultyName(undefined),'未记录');
    assert.match(render(DifficultyPicker,{value:'group',disabled:true}),/disabled=""/);
    assert.match(render(DifficultyPicker,{disabled:false}),/需更新服务端/);
  }finally{if(previous===undefined)delete globalThis.localStorage;else globalThis.localStorage=previous;}
});

test('desktop sends the selected tier and refuses a silently downgraded start',async()=>{
  const original=globalThis.fetch,previousWindow=globalThis.window,calls=[];
  globalThis.window={clearTimeout};
  globalThis.fetch=async(path,request)=>{
    const body=JSON.parse(request.body);
    calls.push({path,body});
    return Response.json({match_id:'test',player_id:'test',ai_difficulty:body.ai_difficulty==='top8'?'top16':body.ai_difficulty});
  };
  try{
    const plan=formation(newPlan(catalog),catalog,true);
    const connection=await deploy({...plan,ai_difficulty:'final'});
    assert.equal(calls[0].body.ai_difficulty,'final');
    assert.equal(calls[0].body.spectate,true);
    connection.dispose();
    await assert.rejects(deploy({...plan,ai_difficulty:'top8'}),/服务端没有确认/);
    assert.equal(calls.at(-1).body.command,'stop');
  }finally{
    globalThis.fetch=original;
    if(previousWindow===undefined)delete globalThis.window;else globalThis.window=previousWindow;
  }
});
