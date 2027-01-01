const {test}=require('node:test');
const assert=require('node:assert/strict');
const {createElement}=require('react');
const {renderToStaticMarkup}=require('react-dom/server');
const {playerHardware,newPlan,savedPlan,formation,leagueCatalog,canPilot,planKey,playerSeat,PLAN_KEY}=require('../frontend/src/player/formation.ts');
const {trainingSetup}=require('../frontend/src/mobile/training.ts');
const {verdict}=require('../frontend/src/matchStats.ts');
const {inSupply,respawnClock,supplyHint}=require('../frontend/src/pilotHud.ts');
const {ControlScore,LeagueProgress,heldPoints}=require('../frontend/src/ControlScore.tsx');
const {WatchScore}=require('../frontend/src/broadcast.tsx');
const {LeagueHud}=require('../frontend/src/LeagueHud.tsx');
const {CompetitionPicker}=require('../frontend/src/player/CompetitionPicker.tsx');
const {TouchControls}=require('../frontend/src/mobile/TouchControls.tsx');
const {RespawnPanel}=require('../frontend/src/RespawnPanel.tsx');
const {EntryControls}=require('../frontend/src/player/EntryControls.tsx');
const {Assembly}=require('../frontend/src/player/Assembly.tsx');
const {RefereeControls}=require('../frontend/src/RefereeControls.tsx');
const raw=require('../player/catalog.json');
const hardware=playerHardware(raw['drive/models']);
const normal={...raw.health,...hardware,skins:hardware.builtin_skins};
const league=leagueCatalog(normal);
const render=(component,props)=>renderToStaticMarkup(createElement(component,props));
const field={season:'2027',court:{name:'rmul2027'}};
const {startSeries,finishRound,confirmRulings,seriesScore,nextFormation,liveRound}=require('../frontend/src/player/leagueSeries.ts');
const {SeriesRecap}=require('../frontend/src/player/SeriesRecap.tsx');
const finished=winner=>({status:'finished',reason:'timeout',winner,robots:[]});
const fixture=format=>startSeries(formation(newPlan(league),league),format);
test('RMUL group games count wins, allow ties and always stop after two games',()=>{
  for(const [a,b,win] of [['red','blue',null],[null,null,null],['blue',null,'blue'],['red','red','red']]){
    const config=fixture('bo2');
    const first=finishRound(config.rmul_series,finished(a));
    assert.equal(seriesScore(first).over,false);
    const plan=nextFormation(config,first);
    assert.equal(plan.rmul_series,first);
    const end=finishRound(first,finished(b));
    assert.equal(seriesScore(end).winner,win);
    assert.equal(seriesScore(end).over,true);
    assert.equal(nextFormation(plan,end),undefined);
    assert.equal(finishRound(end,finished('red')),end);
    const html=render(SeriesRecap,{config:plan,series:first,frame:finished(b)});
    assert.match(html,/再来一场/);
    assert.doesNotMatch(html,/进入下一局|技术暂停/);
  }
});
test('RMUL knockout repeats every drawn game until two wins, with no win for leaving early',()=>{
  const config=fixture('bo3');
  const initial=config.rmul_series;
  assert.equal(finishRound(initial,{...finished('red'),reason:'stopped'}),initial);
  assert.equal(finishRound(initial,{...finished('red'),status:'running'}),initial);
  assert.match(render(SeriesRecap,{config,series:initial,frame:finished(null)}),/进入加赛/);
  let s=initial;
  for(const winner of ['red',null,null,'blue',null]){
    s=finishRound(s,finished(winner));
    assert.equal(seriesScore(s).extra,winner===null);
    assert.equal(seriesScore(s).over,false);
  }
  assert.match(liveRound(s),/加赛.*1 – 1/);
  const end=seriesScore(finishRound(s,finished('blue')));
  assert.deepEqual([end.red,end.blue,end.winner,end.over],[1,2,'blue',true]);
  const sweep=seriesScore(finishRound(finishRound(initial,finished('red')),finished('red')));
  assert.deepEqual([sweep.red,sweep.blue,sweep.over],[2,0,true]);
});
test('RMUL cross-game bans remove numbers, not saved models, and suspension expires after one game',()=>{
  const c=fixture('bo3'),first=finishRound(c.rmul_series,finished('blue'));
  const s=confirmRulings(first,[{kind:'suspended',team:'red',slot:3},{kind:'banned',team:'blue',slot:7}]);
  const next=nextFormation(c,s);
  assert.equal(next.slot,1);
  assert.equal(next.modes.red[3],'off');
  assert.equal(next.modes.blue[7],'off');
  const {init}=trainingSetup(next,league);
  assert.equal(init.rmul_series,s);
  assert.deepEqual(init.lineups.red.map(x=>x.slot),[1,7]);
  assert.deepEqual(init.lineups.blue.map(x=>x.slot),[1,3]);
  const after=finishRound(s,finished('red'));
  const last=nextFormation(next,after);
  assert.equal(last.slot,3);
  assert.equal(last.modes.blue[7],'off');
  assert.equal(c.modes.blue[7],'ai');
  assert.equal(c.modes.red[3],undefined);
  assert.equal(nextFormation(c,confirmRulings(s,[{kind:'banned',team:'red',slot:1}])).slot,7);
  const score=seriesScore(confirmRulings(after,[],'blue'));
  assert.deepEqual([score.red,score.blue,score.over],[2,0,true]);
});
test('single games, LAN and other maps retain the original formation',()=>{
  for(const config of [formation(newPlan(normal),normal),{...fixture('single'),players:[]}]){
    assert.equal(startSeries(config,'bo3'),config);
  }
  assert.equal(fixture('single').rmul_series,undefined);
});

test('league formation keeps both teams and the offline engine on the same map',()=>{
  const rules=league.seasons['2027'];
  assert.deepEqual(rules.slots,[1,3,7]);
  assert.deepEqual(normal.seasons['2027'].slots,[1,3,4,6,7]);
  assert.equal(canPilot(rules,7),true);
  assert.equal(canPilot(normal.seasons['2027'],7),true);
  for(const team of ['red','blue'])for(const slot of [1,3,7]){
    const plan=newPlan(league),squad=plan.squads['2027'][team];
    assert.equal(squad.seat,3);
    plan.team=team;squad.seat=slot;
    const config=formation(plan,league),{metadata,init}=trainingSetup(config,league);
    assert.equal(config.map,'rmul2027');
    assert.equal(init.map,'rmul2027');
    assert.equal(metadata.map,init.map);
    assert.equal(metadata.armor_style,'classic');
    assert.equal(trainingSetup({...config,armor_style:'matrix'},league).metadata.armor_style,'matrix');
    assert.equal(init.duration,300);
    assert.equal(config.slot,slot);
    assert.equal(config.modes[team][slot],undefined);
    for(const side of ['red','blue']){
      assert.deepEqual(init.lineups[side].map(r=>r.slot),[1,3,7]);
      assert.equal(config.modes[side][7],side===team&&slot===7?undefined:'ai');
    }
    squad.modes[slot]='off';
    assert.equal(playerSeat(rules,squad),slot===1?3:1);
  }
  assert.match(render(CompetitionPicker,{league:true,disabled:true}),/value="rmul2027" selected=""/);
});

test('league seat restoration does not import the standard sentry or overwrite its plan',()=>{
  const old=Object.getOwnPropertyDescriptor(globalThis,'localStorage');
  const saved=newPlan(normal),training=newPlan(league),key=planKey(training,league);
  const slots=new Map([[PLAN_KEY,JSON.stringify(saved)]]);
  assert.notEqual(key,PLAN_KEY);
  try{
    Object.defineProperty(globalThis,'localStorage',{configurable:true,value:{getItem:key=>slots.get(key)??null}});
    assert.deepEqual(savedPlan(league),training);
    const team=training.squads['2027'].red;
    team.seat=7;team.modes[7]='idle';team.modes[1]=team.modes[3]='off';
    slots.set(key,JSON.stringify(training));
    const checked=savedPlan(league).squads['2027'].red;
    assert.equal(checked.seat,7);
    assert.equal(checked.modes[7],'ai');
    assert.equal(savedPlan(normal).squads['2027'].red.seat,7);
  }finally{
    if(old)Object.defineProperty(globalThis,'localStorage',old);else delete globalThis.localStorage;
  }
});

test('league UI uses referee presence, the automatic respawn clock and local ammo only',()=>{
  const robot={team:'red',id:'red-3',slot:3,role:'infantry',alive:true,ammo:0,respawn_required:5,respawn_progress:2.5};
  const frame={...field,zones:{red_supply:{occupants:[robot.id]}}};
  assert.equal(inSupply(robot,frame),true);
  assert.match(supplyHint(frame,robot),/按 O/);
  frame.zones.red_supply.occupants=[];
  assert.equal(inSupply(robot,frame),false);
  assert.doesNotMatch(supplyHint(frame,robot),/远程|基地/);
  assert.equal(respawnClock(frame,robot).seconds,3);
  const panel=render(RespawnPanel,{league:true,robot,respawnShare:.5,respawnLeft:3,gold:100});
  assert.match(panel,/20%/);assert.doesNotMatch(panel,/立即复活|基地/);
  const countdown=render(EntryControls,{robot,league:true,stage:'countdown',check:{}});
  assert.match(countdown,/锁定操控/);assert.doesNotMatch(countdown,/基地/);
  const touch=render(TouchControls,{league:true,robot:{...robot,role:'heavy'},pilot:{current:null}});
  assert.match(touch,/安装/);assert.match(touch,/购弹/);assert.doesNotMatch(touch,/取矿|装配|远程|启动机关/);
});

test('league preparation exposes six seats, allows sentry driving and enforces the two-robot minimum',()=>{
  const plan=newPlan(league),team='red';
  const body=focus=>render(Assembly,{plan,catalog:league,team,focus,pending:false});
  const html=body(3);
  assert.equal(html.match(/data-slot="[137]"/g).length,6);
  assert.match(html,/05:00/);
  assert.doesNotMatch(html,/指挥手/);
  const sentry=body(7);
  assert.match(sentry,/选用红方 7 号/);
  assert.doesNotMatch(sentry,/data-mode="idle"/);
  plan.squads['2027'].red.modes[1]='off';
  assert.match(body(7),/data-mode="off"[^>]*disabled/);
});

test('league referee controls restrict changes to penalties and equipment reports',()=>{
  const live={map:'rmul2027',running:true,teams:{red:{resources:100}},robots:[{id:'red-3',slot:3,role:'infantry',team:'red',alive:true}],log:[]};
  const html=render(RefereeControls,{live});
  assert.match(html,/黄牌/);
  assert.match(html,/本局判负/);
  assert.match(html,/设备状态/);
  assert.doesNotMatch(html,/队伍调值|机器人调值|飞镖|雷达/);
});

test('a contested position retains its owner and each team has its own capture counter',()=>{
  const point={owner:'red',contested:true,capture:{red:3,blue:0}};
  const frame={...field,zones:{central:point},teams:{red:{control:599},blue:{control:570}}};
  assert.equal(heldPoints(frame,'red'),1);assert.equal(heldPoints(frame,'blue'),0);
  assert.match(render(LeagueProgress,{frame,team:'red'}),/3\/5.*争夺/);
  assert.match(render(LeagueProgress,{frame,team:'blue'}),/0\/5.*争夺/);
  assert.match(render(ControlScore,{frame}),/剩余控制度.*599.*570/);
});

test('league top strip keeps the owner while contested and reports both independent counters',()=>{
  const frame={...field,remaining:179.65,
    teams:{red:{control:517,resources:410,attack_damage:250},blue:{control:470,resources:340,attack_damage:850}},
    zones:{red_highland:{owner:'red',contested:false,capture:{red:5,blue:0}},
      central:{owner:'blue',contested:true,capture:{red:0,blue:3}},
      blue_highland:{owner:null,contested:false,capture:{red:2,blue:0}}}};
  const html=render(WatchScore,{frame});
  assert.match(html,/517.*03:00.*470/);
  assert.match(html,/红高地.*红方控制.*中央.*蓝方控制.*争夺.*蓝高地.*中立/);
  assert.match(html,/中央红方占领进度 0\/5.*中央蓝方占领进度 3\/5/);
  assert.equal(html.match(/占领进度/g).length,6);
  assert.doesNotMatch(html,/前哨站|基地|胜利点/);
  assert.match(html,/金币 410.*金币 340/);
  for(const pilot of ['red','blue']){
    const cockpit=render(LeagueHud,{frame,pilot});
    assert.match(cockpit,pilot==='red'?/金币 410/:/金币 340/);
    assert.doesNotMatch(cockpit,pilot==='red'?/金币 340/:/金币 410/);
    assert.match(cockpit,pilot==='red'?/DAMAGE 250/:/DAMAGE 850/);
    assert.doesNotMatch(cockpit,pilot==='red'?/DAMAGE 850/:/DAMAGE 250/);
  }
  frame.remaining=0;
  frame.teams.red.control=0;
  assert.match(render(WatchScore,{frame}),/控制度 <b>0<\/b>.*00:00/);
  frame.court={name:'rmuc2027',zones:[]};
  frame.bases={red:{hp:3000,max_hp:5000},blue:{hp:4000,max_hp:5000}};
  assert.match(render(WatchScore,{frame}),/bc-side red.*3000.*bc-side blue.*4000.*累计控制度/);
  assert.doesNotMatch(render(WatchScore,{frame}),/league-strip/);
  assert.match(render(WatchScore,{frame}),/控制度.*410.*金币.*340.*250.*DAMAGE.*850/);
  frame.teams.red.attack_damage=0;
  delete frame.teams.blue.attack_damage;
  assert.match(render(WatchScore,{frame}),/bc-dmg"><span>0<.*DAMAGE.*<span>—</);
  frame.teams.blue.score=123;
  assert.match(render(WatchScore,{frame}),/DAMAGE.*<span>123</);
});

test('league results describe the actual referee decision without base or outpost language',()=>{
  const frame={...field,winner:'blue',reason:'control_zero',teams:{red:{control:0,attack_damage:20},blue:{control:1,attack_damage:30}}};
  assert.match(verdict(frame).detail,/红方控制度归零/);
  frame.reason='timeout';frame.teams.red.control=1;frame.teams.blue.control=2;
  assert.match(verdict(frame).detail,/剩余控制度/);
  frame.teams.blue.control=1;
  assert.match(verdict(frame).detail,/攻击伤害/);
  frame.teams.blue.attack_damage=20;
  assert.match(verdict(frame).detail,/总剩余血量/);
  frame.winner=null;
  assert.equal(verdict(frame).headline,'双方平局');
});

test('UC and UL spectators leave every active slot to AI',()=>{
  for(const catalog of [normal,league]){
    const plan=newPlan(catalog);
    plan.squads['2027'].blue.modes[1]='off';
    const view=formation(plan,catalog,true);
    assert.equal(view.spectate,true);
    for(const side of ['red','blue'])for(const slot of catalog.seasons['2027'].slots)
      assert.equal(view.modes[side][slot],side==='blue'&&slot===1?'off':'ai');
    assert.equal(formation(plan,catalog).modes.red[view.slot],undefined);
  }
});
