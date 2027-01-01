const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm'),ts=require('typescript');
const code=ts.transpileModule(fs.readFileSync('frontend/src/broadcast.tsx','utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX}}).outputText;
const killCode=ts.transpileModule(fs.readFileSync('frontend/src/killAnnouncements.ts','utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
const killScope={exports:{}};vm.runInNewContext(killCode,killScope);
const alertCode=ts.transpileModule(fs.readFileSync('frontend/src/fortressAlert.ts','utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
const alertScope={exports:{}};vm.runInNewContext(alertCode,{exports:alertScope.exports,require:()=>({pointInPolygon:()=>false})});
const buffsCode=ts.transpileModule(fs.readFileSync('frontend/src/buffs.ts','utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
const buffsScope={exports:{}};
const identityScope={exports:{}};vm.runInNewContext(ts.transpileModule(fs.readFileSync('frontend/src/strategyIdentity.ts','utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,identityScope);
const imports={'./KillAnnouncement':{},'./player/Identity':{},'./InputStrip':{},'./mobile/device':{touch:false},'./radarIntel':{},'./player/AdaptiveArmor':{},'./player/adaptiveArmor.css':{},'./MiniMap':{},'./strategyIdentity':identityScope.exports,'./types':{},'./matchStats':{TEAM_LABEL:{red:'红方',blue:'蓝方'},TEAMS:['red','blue'],other:(t)=>t==='red'?'blue':'red'},'./media':{},'./broadcast.css':{},'./killAnnouncements':killScope.exports,'./agentLogos':{},'./agents':{},'./fortressAlert':alertScope.exports,'./buffs':buffsScope.exports,'./BuffChips':{BuffChips:()=>null}};
const runeScope={exports:{}};
const typesScope={exports:{}};
vm.runInNewContext(ts.transpileModule(fs.readFileSync('frontend/src/types.ts','utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,typesScope);
imports['./types']=typesScope.exports;
vm.runInNewContext(buffsCode,{exports:buffsScope.exports,require:name=>imports[name]});
imports['./ControlScore']={};
imports['./LeagueHud']={};
vm.runInNewContext(ts.transpileModule(fs.readFileSync('frontend/src/pilotRune.ts','utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,runeScope);
imports['./pilotRune']=runeScope.exports;
const scope={exports:{},performance,require:name=>name in imports?imports[name]:require(name)};vm.runInNewContext(code,scope);
const {BroadcastDirector}=scope.exports;
test('a trade keeps each driver’s own kill on the ribbon, while spectators see the latest event',()=>{
 const d=new BroadcastDirector();
 const kill={type:'destroy',tick:12,killer:'red-3',robot:'blue-4'};
 const death={type:'destroy',tick:12,killer:'blue-4',robot:'red-3'};
 d.events([kill,death],null);
 const now=performance.now();
 assert.equal(d.headline(now,'red-3').item.victim,'blue-4');
 assert.equal(d.headline(now,'blue-4').item.victim,'red-3');
 assert.equal(d.headline(now).item.victim,'red-3');
 d.events([{...death,tick:13}],null);
 assert.equal(d.headline(performance.now(),'red-3').item.victim,'red-3');
});
test('broadcast cards skip motion but refresh health, equipment, assignments, counters and visible effects',()=>{
 const r={id:'red-1',team:'red',slot:1,role:'heavy',hp:500,max_hp:500,alive:true,ammo:8,level:1,x:0,y:0};
 const a={r,assemblies:[1,0,0,0],metadata:{},selected:false,operator:false,buffs:[],onSelect:()=>{}};
 const next={...a,r:{...r,x:8,y:5},assemblies:a.assemblies.slice(),buffs:[]};
 assert.equal(scope.sameCard(a,next),true);
 for(const change of [{hp:450},{max_hp:560},{level:2},{ammo:7},{alive:false},{launcher:'installed'},
   {id:'blue-1'},{role:'hero'},{profile:'melee'},{respawn_progress:1},{posture:'attack'},{posture_enhanced:true}]){
   assert.equal(scope.sameCard(a,{...next,r:{...next.r,...change}}),false);
 }
 for(const change of [{operator:true},{hidden:true},{assemblies:[1,0,1,0]},{metadata:{}},{selected:true},
   {buffs:[{kind:'defense',text:'25%',title:'防御增益'}]},{image:'photo'},{onSelect:()=>{}}]){
   assert.equal(scope.sameCard(a,{...next,...change}),false);
 }
 const fleet=(state,integrity,x)=>({...a,r:{...r,role:'aerial',drones:[{state,integrity,x}]}});
 assert.equal(scope.sameCard(fleet('flying',3,2),fleet('flying',3,5)),true);
 assert.equal(scope.sameCard(fleet('flying',3,2),fleet('flying',2,5)),false);
 assert.equal(scope.sameCard(fleet('flying',3,2),fleet('disabled',3,5)),false);
});
test('compact HUD keeps only radio intel for opponents and live ally magazines, stars and buffs',()=>{
 const React=require('react'),{renderToStaticMarkup}=require('react-dom/server');
 const cardImports={...imports,'./agents':{robotAgent:()=>null},'./matchStats':{...imports['./matchStats'],robotName:r=>r.role},
   './BuffChips':{BuffChips:({chips})=>React.createElement('span',null,chips.map(c=>c.text).join())}};
 const hud={exports:{},performance,require:name=>name in cardImports?cardImports[name]:require(name)};
 vm.runInNewContext(code,hud);
 const data={id:'blue-3',team:'blue',slot:3,role:'infantry',hp:9567,max_hp:9999,level:7527,ammo:8341,alive:true};
 const render=(r,extra)=>renderToStaticMarkup(React.createElement(hud.RobotCard,{
   compact:true,operator:true,selected:false,r,metadata:null,assemblies:[1,0,1,0],buffs:[],...extra}));
 const radio={contact:()=>({hp:123,ammo:246}),exposure:()=>.4};
 const marked=render(data,{hidden:true,radar:radio});
 assert.match(marked,/123/);
 assert.match(marked,/246/);
 assert.match(marked,/易伤 40%/);
 assert.doesNotMatch(marked,/9567|8341|7527|bc-card-art/);
 assert.doesNotMatch(render(data,{hidden:true}),/123|246|9567|8341|7527/);
 const ally=render(data,{buffs:[{kind:'defense',text:'25%',title:'防御增益'}]});
 assert.match(ally,/8341/);
 assert.match(ally,/25%/);
 assert.equal(render({...data,role:'heavy'},{}).match(/class="on"/g).length,2);
 assert.match(render({...data,role:'heavy',launcher:'installed'},{}),/8341/);
 assert.match(render({...data,role:'sentry',posture:'defense',posture_enhanced:true},{}),/防御·强化/);
});
test('driver replay names follow the team even when the player takes a blue seat',()=>{
 for(const team of ['red','blue']){
  const metadata={driver:{team},teams:{red:{display_name:'对方队伍'},blue:{display_name:'玩家队伍'}}};
  assert.equal(scope.exports.teamName(metadata,'red'),'ARTINX');
  assert.equal(scope.exports.teamName(metadata,'blue'),'BRTINX');
 }
});
test('broadcast team headings normalize names recorded in older replays',()=>{
 const metadata={teams:{red:{name:'claude_opus55_xhigh_2027_team',display_name:'赛事基线 2027'}}};
 assert.equal(scope.exports.teamName(metadata,'red'),'基线策略 2027');
});
test('paid revival announces the full-health purchase and its exact coin cost once',()=>{
 const director=new BroadcastDirector(),event={type:'respawn',id:'paid-1',tick:40,team:'red',robot:'red-3',instant:true,cost:120,hp:150,max_hp:150};
 director.events([event],null);director.events([event],null);const toasts=director.active('toast');assert.equal(toasts.length,1);
 assert.match(toasts[0].title,/红方 3号满血复活/);assert.ok(toasts[0].chips.includes('花费 120 金币'));assert.equal(toasts[0].icon,'revive');
});
test('first person filters by robot before clipping the feed and leaves the broadcast intact',()=>{
 const director=new BroadcastDirector();
 director.events([
   {type:'assembly_success',tick:1,team:'blue',difficulty:2},
   {type:'rune_start',tick:2,team:'blue'},
   {type:'rune_activated',tick:3,team:'red'},
   {type:'respawn',tick:4,team:'blue',robot:'blue-3',instant:true},
   {type:'respawn',tick:4,team:'blue',robot:'blue-4',instant:true},
   {type:'destroy',tick:5,killer:'blue-3',robot:'red-4'},
   {type:'destroy',tick:6,killer:'red-3',robot:'blue-3'},
   {type:'destroy',tick:7,killer:'red-3',robot:'blue-4'}
 ],null);
 const now=performance.now();
 assert.equal(director.active('banner',now,'blue-3').length,0);
 assert.equal(director.active('toast',now,'blue-3').length,1);
 assert.equal(director.active('toast',now,'blue-3')[0].robot,'blue-3');
 assert.equal(director.active('kill',now,'blue-3').length,2);
 assert.equal(director.active('toast',now,'red-3').length,0);
 assert.equal(director.active('toast',now).length,4);
 assert.equal(director.active('banner',now).length,1);
 assert.equal(director.active('kill',now).length,3);
});
test('first person shows the current side’s rune clock and buff, and only personal rebuilds',()=>{
 const React=require('react'),{renderToStaticMarkup}=require('react-dom/server');
 const frame={time:260,runes:{
   red:{status:'active',mode:'small',active_until:271},
   blue:{status:'activating',mode:'large',started:255,rounds:2,pair_deadline:260.5,hit_deadline:262}},
   outposts:{red:{hp:0,rebuild:{robot:'red-1',required:10,elapsed:2}}}};
 const render=fpv=>renderToStaticMarkup(['red','blue'].map(team=>React.createElement(scope.Tickers,{key:team,frame,team,fpv})));
 const blue=render({team:'blue',id:'blue-3'}),red=render({team:'red',id:'red-3'});
 assert.match(blue,/蓝方.*大能量机关 · 3\/5 组 · 补射.*0\.5s/);
 assert.doesNotMatch(blue,/红方|防御加成|重建中/);
 assert.match(red,/红方.*防御加成.*11s/);
 assert.doesNotMatch(red,/蓝方|补射|重建中/);
 assert.match(render({team:'red',id:'red-1'}),/前哨站重建中/);
 assert.match(render(),/防御加成.*前哨站重建中.*大能量机关/);
 frame.runes.blue.relight_at=260.2;
 assert.match(render({team:'blue',id:'blue-3'}),/换靶.*0\.2s/);
});
test('natural revival is never announced as a full-health coin purchase',()=>{
 const director=new BroadcastDirector();director.events([{type:'respawn',id:'natural-1',robot:'blue-4',team:'blue',instant:false,cost:0,hp:15,max_hp:150}],null);assert.equal(director.active('toast').length,0);
});
test('top ribbon runs for three seconds independently of speech and pauses with the match',()=>{
 const d=new BroadcastDirector();
 d.events([{type:'destroy',tick:1,killer:'red-3',robot:'blue-1'}],null);
 const t=d.items[0].at=100;
 assert.equal(d.headline(t).item.title,'摧毁');
 assert.equal(d.headline(t+200,'blue-1').age,200);
 assert.equal(d.headline(t+200,'red-4'),undefined);
 d.pauseKills(true,t+1000);
 assert.equal(d.headline(t+9000).age,1000);
 d.pauseKills(false,t+9000);
 assert.equal(d.headline(t+10999).remaining,1);
 assert.equal(d.headline(t+11000),undefined);
 assert.equal(d.active('kill',t+11000).length,1);
 d.reset();assert.equal(d.headline(t+9000),undefined);
});
test('banner uses the exact kill for a double and keeps the wipe after the streak',()=>{
 const d=new BroadcastDirector();
 const frame={robots:['red-3','blue-1','blue-4','red-7'].map(id=>({id,team:id.split('-')[0],alive:true}))};
 const hit=(tick,killer,robot)=>({type:'destroy',tick,killer,robot});
 const events=[hit(1,'red-3','blue-1'),hit(2,'red-3','blue-4')];
 frame.robots[1].alive=frame.robots[2].alive=false;
 d.events(events,frame);d.events(events,frame);
 const t=d.items[1].at=Math.ceil(d.items[1].at);
 assert.equal(d.items.length,2);
 assert.equal(d.headline(t,'blue-1').cue,'first-blood');
 assert.equal(d.headline(t,'red-7'),undefined);
 assert.equal(d.headline(t).cue,'double-kill');
 assert.equal(d.headline(t).item.victim,'blue-4');
 assert.equal(d.headline(t+3000).cue,'aced');
 assert.equal(d.headline(t+6000),undefined);
});

test('replay seek restores the recorded streak and advances only on the match clock',()=>{
 const d=new BroadcastDirector('match'),frame={time:26,robots:[{id:'red-3',team:'red'},{id:'blue-1',team:'blue'}]};
 const e={type:'destroy',time:25.5,tick:510,id:'kill-510',killer:'red-3',robot:'blue-1'};
 const calls=[{key:'kill-510:double-kill',cue:'double-kill'}];
 d.events([e],frame,calls);
 assert.equal(d.headline(25499),undefined);
 assert.equal(d.headline(26000).age,500);
 assert.equal(d.headline(26000).cue,'double-kill');
 assert.equal(d.headline(28500),undefined);
 d.reset();d.events([e],frame,calls);
 assert.equal(d.headline(26000,'red-3').remaining,2500);
 assert.equal(d.headline(26000,'blue-7'),undefined);
});

test('an enemy stepping onto the fortress announces the capture once, like a lost outpost',()=>{
 const zone='blue_fortress',attacker='red-4';
 const snapshot=(hold,armor=false)=>{const time=200+hold;return {status:'running',tick:4000+Math.round(hold*20),time,dt:.05,season:'2027',remaining:420,
  court:{name:'rmuc2027',zones:[{id:zone,x:21.4,y:7.5,radius:.56}]},
  bases:{red:{hp:10000,armor_open:false},blue:{hp:8000,armor_open:armor}},
  outposts:{red:{hp:1000,ever_destroyed:false},blue:{hp:0,ever_destroyed:true}},
  zones:{[zone]:{occupants:[attacker],contested:false}},teams:{red:{},blue:{}},
  robots:[{id:attacker,team:'red',role:'infantry',alive:true,weak:false,red_card:false,x:21.4,y:7.5,fortress_hold:hold,fortress_last_contact:time-.05,last_raw_zones:[zone]}]};};
 const director=new BroadcastDirector();
 director.frame(snapshot(0));assert.equal(director.active('banner').length,0,'contact alone is not a capture yet');
 director.frame(snapshot(.05));
 const banners=director.active('banner');
 assert.equal(banners.length,1);assert.match(banners[0].title,/蓝方堡垒正在被占领/);assert.equal(banners[0].team,'blue');
 director.frame(snapshot(3));assert.equal(director.active('banner').length,1,'the announcement is not repeated');
 // The armor opening adds its own banner; the capture announcement itself must not repeat.
 director.frame(snapshot(4,true));
 assert.equal(director.active('banner').filter(b=>/堡垒正在被占领/.test(b.title)).length,1);
});
