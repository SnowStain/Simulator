const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm'),ts=require('typescript');
const code=ts.transpileModule(fs.readFileSync('frontend/src/broadcast.tsx','utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX}}).outputText;
const killCode=ts.transpileModule(fs.readFileSync('frontend/src/killAnnouncements.ts','utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
const killScope={exports:{}};vm.runInNewContext(killCode,killScope);
const alertCode=ts.transpileModule(fs.readFileSync('frontend/src/fortressAlert.ts','utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
const alertScope={exports:{}};vm.runInNewContext(alertCode,{exports:alertScope.exports,require:()=>({pointInPolygon:()=>false})});
const buffsCode=ts.transpileModule(fs.readFileSync('frontend/src/buffs.ts','utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
const buffsScope={exports:{}};
const identityScope={exports:{}};vm.runInNewContext(ts.transpileModule(fs.readFileSync('frontend/src/strategyIdentity.ts','utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,identityScope);
const imports={'./KillAnnouncement':{},'./player/Identity':{},'./InputStrip':{},'./mobile/device':{touch:false},'./radarIntel':{},'./player/AdaptiveArmor':{},'./player/adaptiveArmor.css':{},'./MiniMap':{},'./strategyIdentity':identityScope.exports,'./types':{},'./matchStats':{TEAM_LABEL:{red:'红方',blue:'蓝方'},TEAMS:['red','blue'],other:(t)=>t==='red'?'blue':'red'},'./media':{clock:s=>String(s)},'./broadcast.css':{},'./killAnnouncements':killScope.exports,'./agentLogos':{},'./agents':{},'./fortressAlert':alertScope.exports,'./buffs':buffsScope.exports,'./BuffChips':{BuffChips:()=>null}};
const runeScope={exports:{}};
const typesScope={exports:{}};
vm.runInNewContext(ts.transpileModule(fs.readFileSync('frontend/src/types.ts','utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,typesScope);
imports['./types']=typesScope.exports;
imports['./matchNotices']=require('../frontend/src/matchNotices.ts');
imports['./levelArt']=require('../frontend/src/levelArt.ts');
vm.runInNewContext(buffsCode,{exports:buffsScope.exports,require:name=>imports[name]});
imports['./ControlScore']={};
imports['./LeagueHud']={};
vm.runInNewContext(ts.transpileModule(fs.readFileSync('frontend/src/pilotRune.ts','utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,runeScope);
imports['./pilotRune']=runeScope.exports;
const scope={exports:{},performance,require:name=>name in imports?imports[name]:require(name)};vm.runInNewContext(code,scope);
const {BroadcastDirector}=scope.exports;
test('every referee public event has a spectator and cockpit message',()=>{
 const rust=fs.readFileSync('simulation/src/lib.rs','utf8').split('const PUBLIC_EVENTS:')[1].split('];')[0];
 const events=Array.from(rust.matchAll(/"([a-z_]+)"/g),m=>m[1]);
 assert.ok(events.includes('dart_hit')&&events.includes('control_changed'));
 const {publicNotice}=imports['./matchNotices'];
 for(const type of events){
   const e={type,tick:1,robot:'red-1',team:'red',target:'random_moving',killer:'blue-3'};
   assert.ok(publicNotice(e,null),type);
   const director=new BroadcastDirector();
   director.events([e],null);
   assert.equal(director.history.length,1,type);
   assert.equal(director.history[0].text,publicNotice(e,null),type);
   assert.ok(director.items.length||director.side.length,type);
 }
});
test('both gates, radar and hit cards survive a single snapshot and a pause',()=>{
 const React=require('react'),{renderToStaticMarkup}=require('react-dom/server');
 const director=new BroadcastDirector('match');
 const frame={time:30,tick:600,robots:[],darts:{red:{phase:'opening',phase_left:2.8,remaining:4},blue:{phase:'open',phase_left:16.3,remaining:3}}};
 const events=[{type:'radar_double',tick:600,time:30,until:60,team:'blue'},
  {type:'dart_hit',tick:600,team:'red',target:'random_moving',damage:800,blind_s:10},
  {type:'dart_launch',tick:600,team:'blue'},{type:'dart_launch',tick:600,team:'red'}];
 director.events(events,frame,[]);director.events(events,frame,[]);
 assert.equal(director.items.length,2);
 assert.equal(director.history.length,4);
 assert.equal(director.side.length,2);
 assert.equal(director.active('banner',30000).length,0);
 const render=now=>renderToStaticMarkup(React.createElement(scope.MatchNotices,{director,frame,now,scoreOnly:true}));
 const html=render(30000);
 const spectator=renderToStaticMarkup(React.createElement(scope.MatchNotices,{director,frame:{...frame,season:'2027'},now:30000}));
 assert.match(spectator,/class="bc-footer".*class="bc-gates".*class="bc-toasts".*class="bc-plate".*ROBOMASTER 2027/);
 assert.doesNotMatch(html,/bc-plate/);
 assert.match(html,/红方距开启.*00:03.*蓝方距关闭.*00:17/);
 assert.match(html,/蓝方雷达发动双倍易伤.*30 s/);
 assert.match(html,/红方剩余飞镖 4 枚.*蓝方剩余飞镖 3 枚/);
 assert.equal(html.match(/class="loaded"/g).length,7);
 assert.match(html,/蓝方飞镖已发射/);
 assert.match(html,/bc-side-log.*蓝方飞镖已发射.*红方飞镖已发射/);
 assert.doesNotMatch(render(31999),/红方飞镖命中|class="bc-banner /);
 const second=render(32000);
 assert.match(second,/红方飞镖命中基地随机移动目标.*伤害 800.*图传中断 10 s/);
 assert.match(second,/红方飞镖已发射/);
 assert.doesNotMatch(second,/双倍易伤|class="bc-banner /);
 director.pauseKills(true,30100);assert.equal(render(50000),html);
 director.pauseKills(false,50100);frame.time=36;assert.doesNotMatch(render(56000),/双倍易伤|飞镖已发射/);
 assert.equal(director.history.length,4);
 frame.darts.red.remaining=0;frame.darts.blue.phase='disabled';
 assert.match(render(54000),/红方剩余飞镖 0 枚/);
 assert.doesNotMatch(render(54000),/class="loaded"|蓝方剩余飞镖/);
 director.reset();assert.equal(director.items.length,0);
});
test('national finals ribbon and card sequences retain referee order and never share a slot',()=>{
 const director=new BroadcastDirector('match'),frame={time:10,tick:200,robots:[],teams:{red:{level_cap:10}}};
 director.events([
  {type:'rune_start',mode:'small',team:'blue'},
  {type:'base_hit',target_team:'blue',damage:50},
  {type:'base_armor_opened',team:'blue'},
  {type:'rune_activated',team:'red',mode:'large'},
  {type:'radar_double',team:'blue'},
  {type:'assembly_success',team:'red',difficulty:3}
 ],frame,[]);
 for(const [kind,names] of [['banner',[/小能量机关正在激活/,/基地正在被攻击/,/基地护甲打开/]],['toast',[/大能量机关/,/双倍易伤/,/成功装配/]]]){
   names.forEach((name,i)=>{
     const current=director.active(kind,10000+2000*i);
     assert.equal(current.length,1);assert.match(current[0].title,name);
   });
 }
});
test('process updates are logged once without using a central slot, including both dart outcomes',()=>{
 const events=[
   {type:'drone_strike',target:'outpost'},{type:'respawn',robot:'blue-3'},
   {type:'control_changed',control:'temporary',position:'red_base'},{type:'rune_reset'},
   {type:'dart_open'},{type:'dart_launch'},{type:'dart_switch'},{type:'dart_miss'},
   {type:'dart_miss',drone:'blue-6'}
 ].map((e,i)=>({...e,id:String(i),team:'blue',time:10,tick:200}));
 for(const clock of ['live','match']){
   const d=new BroadcastDirector(clock);
   const frame={time:10,duration:420,tick:200,robots:[]};
   d.events(events,frame,[]);d.events(events,frame,[]);
   assert.equal(d.items.length,0);
   assert.equal(d.history.length,events.length);
   assert.equal(d.side.length,3);
   assert.match(d.side.map(e=>e.text).join(' '),/改靶.*未命中.*拦截/);
   d.reset();assert.equal(d.history.length+d.side.length,0);
 }
});
test('delayed snapshots and kill interruptions never reintroduce obsolete banners or result cards',()=>{
 const d=new BroadcastDirector('match');
 const feed=(time,events)=>d.events(events,{time,duration:420,tick:time*20,robots:[]},[]);
 feed(10,[{type:'rune_start',id:'start',team:'blue',mode:'large'},
          {type:'base_hit',id:'base',target_team:'blue',damage:10},
          {type:'base_armor_opened',id:'armor',team:'red'}]);
 assert.match(d.active('banner',10100)[0].title,/正在激活/);
 feed(10.5,[{type:'destroy',id:'frag',killer:'blue-3',robot:'red-3'}]);
 assert.match(d.active('banner',13500)[0].title,/正在被攻击/);
 assert.equal(d.active('banner',15500).length,0);
 feed(30,[{type:'dart_hit',team:'red',time:24,id:'late-hit'},
          {type:'yellow_card',team:'blue',time:23,id:'late-card'},
          {type:'destroy',time:24,id:'late-frag',killer:'red-3',robot:'blue-3'}]);
 assert.equal(d.items.length,0);assert.equal(d.history.length,7);
});
test('live frame changes cancel pending or visible warnings before their deadlines',()=>{
 const d=new BroadcastDirector('match');
 const frame=(time,phase,status,control)=>({tick:time*20,duration:420,time,robots:[],
   positions:{red_base:{controller:'blue',control}},darts:{red:{phase}},runes:{red:{status}},
   bases:{red:{hp:5000},blue:{hp:5000}},teams:{red:{},blue:{}},court:{zones:[]},status:'running'});
 d.events([],frame(9,'opening','idle','temporary'),[]);
 d.events([{type:'rune_start',team:'red',id:'r'},{type:'control_changed',team:'blue',control:'full',position:'red_base',id:'p'}],
   frame(10,'open','activating','full'),[]);
 assert.equal(d.items.length,3);
 d.events([],frame(11,'closing','active','temporary'),[]);
 assert.equal(d.items.length,0);
 assert.match(d.history.map(e=>e.text).join(' '),/正在激活.*完全控制.*闸门已开启.*闸门关闭/);
 assert.equal(d.side.length,1);
});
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
 for(const level of [1,5,7,10]){
  const heavy={...data,role:'heavy',slot:1,level},metadata={season:'2027'};
  for(const operator of [false,true]){
   const card=render(heavy,{operator,metadata});
   assert.ok(card.includes(`aria-label="等级 ${level}"`));
   assert.equal(card.match(/class="on"/g).length,2);
  }
  assert.doesNotMatch(render(heavy,{metadata,hidden:true,radar:radio}),/bc-chev/);
  assert.doesNotMatch(render(heavy,{metadata:{...metadata,map:typesScope.exports.RMUL_MAP}}),/bc-chev/);
 }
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
test('first person receives all public events including overlapping notifications',()=>{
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
 const cards=director.items.filter(c=>c.kind==='toast');
 assert.equal(director.history.length,8);
 assert.equal(director.history.filter(row=>row.text.includes('满血复活')).length,2);
 assert.equal(cards.length,3);
 assert.equal(cards.map(c=>c.icon).join(','),'assembly,rune,revive');
 for(const card of cards){
   const active=director.active('toast',card.at);
   assert.equal(active.length,1);assert.equal(active[0],card);
 }
 assert.equal(director.active('banner',now).length,0);
 assert.equal(director.active('banner',now+3001).length,0,'interrupted text must not be replayed');
 assert.equal(director.active('kill',now).length,3);
});
test('first person shows both rune clocks, buffs and rebuilds',()=>{
 const React=require('react'),{renderToStaticMarkup}=require('react-dom/server');
 const frame={time:260,runes:{
   red:{status:'active',mode:'small',active_until:271},
   blue:{status:'activating',mode:'large',started:255,rounds:2,pair_deadline:260.5,hit_deadline:262}},
   outposts:{red:{hp:0,rebuild:{robot:'red-1',required:10,elapsed:2}}}};
 const render=fpv=>renderToStaticMarkup(['red','blue'].map(team=>React.createElement(scope.Tickers,{key:team,frame,team,fpv})));
 const blue=render({team:'blue',id:'blue-3'}),red=render({team:'red',id:'red-3'});
 assert.match(blue,/蓝方.*大能量机关 · 3\/5 组 · 补射.*0\.5s/);
 assert.match(blue,/红方.*防御加成.*重建中/);
 assert.match(red,/红方.*防御加成.*11s/);
 assert.match(red,/重建中.*蓝方.*补射/);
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
 assert.equal(d.headline(t+200,'red-4').age,200);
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
 assert.equal(d.headline(t,'blue-1').cue,'double-kill');
 assert.equal(d.headline(t,'red-7').cue,'double-kill');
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
 assert.equal(d.headline(26000,'blue-7').remaining,2500);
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
 assert.equal(director.history.filter(b=>/堡垒正在被占领/.test(b.text)).length,1);
 assert.equal(director.active('banner').length,1);
 assert.match(director.active('banner')[0].title,/基地护甲打开/);
});

test('the ten match ranks have distinct artwork and only eligible robots show it',()=>{
 const {levelArt,shownLevel}=imports['./levelArt'];
 assert.equal(new Set(levelArt.slice(1).map(parts=>JSON.stringify(parts))).size,10);
 assert.deepEqual(levelArt[0],[]);
 for(let level=1;level<=10;level++){
  assert.equal(shownLevel({role:'infantry',level},'2027'),level);
  assert.equal(shownLevel({role:'hero',level},'2026'),level);
 }
 for(const level of [1,5,7,10])assert.equal(shownLevel({role:'heavy',level},'2027'),level);
 for(const role of ['sentry','aerial'])assert.equal(shownLevel({role,level:1},'2027'),0);
 assert.equal(shownLevel({role:'engineer',level:1},'2026'),0);
});
