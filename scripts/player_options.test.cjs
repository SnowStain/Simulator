const {test}=require('node:test'),assert=require('node:assert/strict');
const {defaults,assign,saveOptions,decodeOptions,driveCode,keyLabel,tr}=require('../frontend/src/player/options.ts');
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),ts=require('typescript');
const React=require('react'),{renderToStaticMarkup}=require('react-dom/server');
function compile(file){
  return ts.transpileModule(fs.readFileSync(path.join(__dirname,'../frontend/src/player',file),'utf8'),{
    fileName:file,compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX}
  }).outputText;
}
const prefCode=compile('options.ts'),settingsCode=compile('Settings.tsx');
function session(touch,stored=new Map(),fullscreenEnabled=!touch){
  const localStorage={
    getItem:k=>stored.get(k)??null,
    setItem:(k,v)=>stored.set(k,v)
  };
  const prefs={exports:{},localStorage,require:id=>id==='../mobile/device'?{touch}:require(id)};
  vm.runInNewContext(prefCode,prefs);
  const ui={exports:{},document:{fullscreenEnabled},require:id=>id==='./options'?prefs.exports:prefs.require(id)};
  vm.runInNewContext(settingsCode,ui);
  const render=()=>renderToStaticMarkup(React.createElement(ui.exports.Settings,{sound:true,effects:.8,hud:1}));
  return {...prefs.exports,render};
}
test('handsets share desktop defaults and retain independent saved preferences',()=>{
  const values=p=>[p.quality,p.robotDetail,p.effects];
  assert.deepEqual(values(session(true).options),['balanced','high','high']);
  assert.deepEqual(values(session(false).options),['balanced','high','high']);
  const saved=new Map([['soul.player.options.v1',JSON.stringify({quality:'high',language:'ja',keys:defaults})]]);
  const phone=session(true,saved);
  assert.deepEqual(values(phone.options),['high','high','high']);
  assert.equal(phone.options.language,'ja');
  assert.deepEqual(values(phone.decodeOptions({quality:'balanced',robotDetail:'medium',effects:'medium'})),['balanced','high','medium']);
  assert.deepEqual(values(phone.decodeOptions({robotDetail:'high',effects:0.8})),['balanced','high','high']);
  assert.deepEqual(values(phone.decodeOptions({quality:'performance',robotDetail:'low',effects:'low'})),['performance','low','low']);
  for(const robotDetail of phone.robotDetails)for(const effects of phone.effectLevels){
    assert.equal(phone.saveOptions({...phone.options,robotDetail,effects}),true);
    assert.deepEqual(values(session(true,saved).options),['high',robotDetail,effects]);
  }
});
test('graphics menu exposes the two persisted choices and their effect on gameplay cues',()=>{
  const saved=new Map(),phone=session(true,saved);
  const html=phone.render();
  assert.match(html,/aria-label="机器人细节"/);
  assert.match(html,/aria-label="战斗特效"/);
  assert.match(html,/装甲灯/);
  assert.match(html,/弹道与命中提示/);
  assert.equal(html.match(/精简<\/button>/g).length,2);
  assert.doesNotMatch(html,/进入全屏/);
  assert.match(html,/全屏 · 系统控制/);
  assert.match(session(true,new Map(),true).render(),/进入全屏/);
  assert.match(session(false).render(),/进入全屏/);
  phone.saveOptions({...phone.options,robotDetail:'high',effects:'medium',language:'en'});
  const en=session(true,saved).render();
  assert.match(en,/aria-label="Robot detail"/);
  assert.match(en,/aria-pressed="true">[^]*?<\/svg>Full<\/button>/);
  assert.match(en,/aria-label="Combat effects"/);
  assert.match(en,/aria-pressed="true">[^]*?<\/svg>Medium<\/button>/);
});
test('detailed mechanisms require explicit opt-in, persist, and warn before starting',()=>{
  for(const value of [undefined,null,false,'true',1])assert.equal(decodeOptions({detailedMechanisms:value}).detailedMechanisms,false);
  const saved=new Map(),ui=session(false,saved);
  assert.match(ui.render(),/开启物理模拟/);
  assert.match(ui.render(),/role="switch"[^>]+aria-checked="false"/);
  assert.match(ui.render(),/物理模拟非常不稳定/);
  ui.saveOptions({...ui.options,detailedMechanisms:true});
  const after=session(false,saved);
  assert.match(after.render(),/role="switch"[^>]+aria-checked="true"/);
  after.saveOptions({...after.options,detailedMechanisms:false});
  assert.equal(session(false,saved).options.detailedMechanisms,false);
});
test('invalid preferences and duplicate keys fall back independently',()=>{
  const prefs=decodeOptions({language:'ja',quality:'invalid',keys:{...defaults,KeyW:'KeyA'}});
  assert.equal(prefs.language,'ja');
  assert.equal(prefs.quality,'balanced');
  assert.deepEqual(prefs.keys,defaults);
  assert.equal(assign(defaults,'KeyW','KeyP'),defaults);
});
test('physical keys swap or unbind, touch actions remain logical',()=>{
  const keys=assign(assign(defaults,'KeyW','KeyS'),'KeyA','KeyB');
  saveOptions({keys,quality:'high',language:'en'});
  try{
    const key=code=>driveCode({isTrusted:true,code});
    assert.equal(key('KeyW'),'KeyS');
    assert.equal(key('KeyS'),'KeyW');
    assert.equal(key('KeyB'),'KeyA');
    assert.equal(key('KeyA'),'');
    assert.equal(key('KeyP'),'KeyP');
    assert.equal(driveCode({isTrusted:false,code:'KeyA'}),'KeyA');
    assert.equal(keyLabel('KeyA'),'B');
    assert.equal(tr('一','二','three','四'),'three');
  }finally{saveOptions(decodeOptions(null));}
});
test('both Shift keys swap with boost, persist, and stop spinning when unbound',()=>{
  const stored=new Map(),ui=session(false,stored);
  const keys=ui.assign(ui.defaults,'KeyC','ShiftLeft');
  assert.equal(keys.ShiftLeft,'KeyC');
  ui.saveOptions({...ui.options,keys});
  const game=session(false,stored);
  const press=code=>game.driveCode({isTrusted:true,code});
  assert.equal(game.keyLabel('KeyC'),'Shift');
  assert.equal(game.keyLabel('ShiftLeft'),'C');
  assert.equal(press('KeyC'),'ShiftLeft');
  for(const code of ['ShiftLeft','ShiftRight'])assert.equal(press(code),'KeyC');
  assert.equal(game.driveCode({isTrusted:false,code:'ShiftLeft'}),'ShiftLeft');
  // Moving boost from Shift to B leaves spin on physical C and frees both Shift keys.
  game.saveOptions({...game.options,keys:game.assign(keys,'KeyC','KeyB')});
  assert.equal(press('KeyC'),'ShiftLeft');
  assert.equal(press('KeyB'),'KeyC');
  for(const code of ['ShiftLeft','ShiftRight'])assert.equal(press(code),'');
  game.saveOptions({...game.options,keys:game.defaults});
  for(const code of ['ShiftLeft','ShiftRight'])assert.equal(press(code),'ShiftLeft');
});
test('an older tab saving v1 cannot erase migrated bindings',()=>{
  const legacy='soul.player.options.v1';
  const stored=new Map([[legacy,JSON.stringify({quality:'high',keys:{KeyW:'KeyB'}})]]);
  const game=session(false,stored);
  game.saveOptions({...game.options,keys:game.assign(game.options.keys,'KeyC','ShiftLeft')});
  stored.set(legacy,JSON.stringify({quality:'balanced',keys:{KeyW:'KeyG'}}));
  const {options}=session(false,stored);
  assert.equal(options.quality,'high');
  assert.equal(options.keys.KeyW,'KeyB');
  assert.equal(options.keys.KeyC,'ShiftLeft');
  assert.equal(options.keys.ShiftLeft,'KeyC');
});
test('tabs apply settings and key swaps to the latest saved layout',()=>{
  const stored=new Map(),first=session(false,stored),second=session(false,stored);
  first.saveOptions({keys:first.assign(first.options.keys,'KeyC','ShiftLeft')});
  second.saveOptions({quality:'performance'});
  assert.equal(session(false,stored).options.keys.KeyC,'ShiftLeft');
  first.saveOptions(current=>({keys:first.assign(current.keys,'KeyW','KeyB')}));
  second.saveOptions(current=>({keys:second.assign(current.keys,'KeyI','KeyC')}));
  const {options}=session(false,stored);
  assert.equal(options.quality,'performance');
  assert.equal(options.keys.KeyW,'KeyB');
  assert.equal(options.keys.KeyC,'ShiftLeft');
  assert.equal(options.keys.KeyI,'KeyC');
  assert.equal(options.keys.ShiftLeft,'KeyI');
});
test('old driving layouts keep custom keys and gain the new default actions',()=>{
  const keys={KeyW:'KeyB',KeyS:'KeyS',KeyA:'KeyA',KeyD:'KeyD',KeyC:'KeyC',KeyX:'KeyX',Space:'Space',
    KeyZ:'KeyZ',KeyF:'KeyF',KeyQ:'KeyQ',KeyE:'KeyE',KeyU:'KeyU',KeyO:'KeyO',KeyH:'KeyH'};
  const prefs=decodeOptions({keys});
  assert.equal(prefs.keys.KeyW,'KeyB');
  for(const code of ['ShiftLeft','KeyI','KeyJ','KeyR','KeyY','ArrowUp','ArrowDown','ArrowLeft','ArrowRight']){
    assert.equal(prefs.keys[code],code);
    const swapped=assign(prefs.keys,code,'KeyB');
    assert.equal(swapped.KeyW,code);
    assert.equal(swapped[code],'KeyB');
  }
});
