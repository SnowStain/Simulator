const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),ts=require('typescript');
const React=require('react'),{renderToStaticMarkup}=require('react-dom/server');

// Use the real cockpit markup without mounting the canvas or starting a pilot lease.
const imports={'./mobile/training':{},'./pilot.css':{},'./driveHud.css':{},'./terrain':{},'./scope':{},'./tdt':{},'./world':{},'./aiming':{},
  './BuffChips':{},'./buffs':{robotBuffs:()=>[]}};
function load(file,globals={}){
  const source=fs.readFileSync(path.join(__dirname,'../frontend/src',file),'utf8');
  const code=ts.transpileModule(source,{fileName:file,compilerOptions:{module:ts.ModuleKind.CommonJS,
    target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX}}).outputText;
  const scope={exports:{},performance,require:id=>imports[id]??((id==='./mobile/device'||id==='../mobile/device')?{touch:false}:id==='./mobile/TouchControls'?{}:require(id)),...globals};
  vm.runInNewContext(code,scope);
  return scope.exports;
}
imports['./leagueStep.json']={default:require('../frontend/src/leagueStep.json')};
imports['./player/options']=load('player/options.ts');
imports['./types']=load('types.ts');
imports['./matchNotices']=load('matchNotices.ts');
imports['./assemblyNotes']=load('assemblyNotes.ts');
imports['./logistics']=load('logistics.ts');
imports['./RespawnPanel']=load('RespawnPanel.tsx');
imports['./scope']=load('scope.ts');
imports['./pilotHud']=load('pilotHud.ts');
imports['./rmCad']=load('rmCad.ts');
imports['./mechanismProgress']=load('mechanismProgress.ts');
test('touch assist stays armed between shots without taking over the gimbal',()=>{
  const {assistTracking}=imports['./pilotHud'];
  const keys=new Set(['MouseRight']);
  assert.equal(assistTracking(keys,false),true);
  assert.equal(assistTracking(keys,true),false);
  for(let i=0;i<2;i++){
    keys.add('MouseLeft');
    assert.equal(assistTracking(keys,true),true);
    keys.delete('MouseLeft');
    assert.equal(assistTracking(keys,true),false);
  }
  keys.delete('MouseRight');keys.add('MouseLeft');
  assert.equal(assistTracking(keys,true),false);
  assert.equal(assistTracking(keys,false),false);
});
test('NJUST and ORIGIN change stance only at a confirmed endpoint',()=>{
  const {directFold,nextFold}=imports['./pilotHud'];
  for(const model_slot of [2734,2735]){
    const r={model_slot,alive:true,transform_allowed:true,transform_progress:0};
    assert.equal(directFold(r),true);
    assert.equal(nextFold(r,null),true);
    assert.equal(nextFold({...r,transform_progress:.45},true),null);
    assert.equal(nextFold({...r,transform_progress:1},true),false);
    assert.equal(nextFold({...r,alive:false},false),null);
  }
});
test('2733 only accepts a fresh fold target from a confirmed endpoint',()=>{
  const {directFold,nextFold}=imports['./pilotHud'];
  const robot={model_slot:2733,alive:true,transform_allowed:true,transform_progress:0};
  assert.equal(directFold(robot),true);
  assert.equal(directFold({...robot,model_slot:305}),false);
  assert.equal(directFold({...robot,transform_allowed:false}),false);
  assert.equal(nextFold(robot,null),true);
  assert.equal(nextFold(robot,true),null);
  assert.equal(nextFold({...robot,alive:false},false),null);
  assert.equal(nextFold({...robot,transform_progress:.5},true),null);
  assert.equal(nextFold({...robot,transform_progress:.5},false),null);
  assert.equal(nextFold({...robot,transform_progress:1},true),false);
  assert.equal(nextFold({...robot,transform_progress:.9999999999999986},true),false);
  assert.equal(nextFold({...robot,transform_progress:1},false),null);
});
test('2027 fortress distinguishes contact, control, the single holder and usable reserve',()=>{
  const {fortressHint,fortressReserve}=imports['./pilotHud'];
  const robot={team:'red',id:'red-3',alive:true,last_raw_zones:['red_fortress']};
  const zone={occupants:[]},outpost={controller:'red',control:'temporary'};
  const frame={season:'2027',zones:{red_fortress:zone},positions:{red_outpost:outpost},
    teams:{red:{fortress_ammo:100}},robots:[robot,{team:'red',id:'red-4'}]};
  assert.match(fortressHint(frame,robot),/仍临时控制前哨阵地/);
  assert.equal(fortressReserve(frame,robot),0);
  outpost.controller='blue';
  assert.match(fortressHint(frame,robot),/等待裁判确认/);
  zone.occupants=['red-4'];
  assert.match(fortressHint(frame,robot),/队友/);
  assert.equal(fortressReserve(frame,robot),0);
  zone.occupants=[robot.id];
  assert.match(fortressHint(frame,robot),/已激活.*100/);
  assert.equal(fortressReserve(frame,robot),100);
  assert.equal(fortressReserve(frame,{...robot,weak:true}),0);
  assert.equal(fortressHint({...frame,season:'2026'},robot),'');
  assert.equal(fortressHint(frame,{...robot,alive:false}),'');
});
imports['./media']={clock:()=> '06:50'};
imports['./matchStats']=load('matchStats.ts');
test('2027 verdict follows the referee for control, damage, remaining HP and draws',()=>{
  const {verdict}=imports['./matchStats'];
  const frame={season:'2027',reason:'timeout',winner:'red',teams:{red:{control:1,attack_damage:0},blue:{control:0,attack_damage:100}}};
  assert.match(verdict(frame).detail,/累计控制度高/);
  frame.teams.blue={control:1,attack_damage:0.1};
  frame.winner='blue';
  assert.match(verdict(frame).detail,/攻击伤害高/);
  frame.teams.red.attack_damage=0.1;
  assert.match(verdict(frame).detail,/总剩余血量高/);
  frame.winner=null;
  assert.equal(verdict(frame).headline,'双方平局');
  frame.reason='base_destroyed';
  assert.equal(verdict(frame).headline,'双方平局');
});
imports['./fortressAlert']=load('fortressAlert.ts');
imports['./radarIntel']=load('radarIntel.ts');
imports['./leagueStep.json']={default:require('../frontend/src/leagueStep.json')};
imports['./leagueField']=load('leagueField.ts');
imports['./TacticalRoutes']=load('TacticalRoutes.tsx');
imports['./MiniMap']=load('MiniMap.tsx');
test('spectators see one route per active ground bot and pilots see none',()=>{
  const robots=['red','blue'].flatMap(team=>[1,3,4,6,7].map(slot=>({
    team,slot,id:team+'-'+slot,role:slot===6?'aerial':'infantry',alive:true,x:team==='red'?4:24,y:slot+3
  })));
  const frame={robots,season:'2027',court:{name:'rmuc2027',width:28,height:15,terrain:[],obstacles:[]},
    bases:{red:{x:3,y:7},blue:{x:25,y:7}},
    ai_routes:Object.fromEntries(robots.map(r=>[r.id,{job:r.slot===1?'rally':r.slot===7?'patrol':r.slot===4?'fortress':'push',
      points:[[10,5],[13,5],[17,7]]}]))};
  const show=team=>renderToStaticMarkup(React.createElement(imports['./MiniMap'].MiniMap,{frame,team,selected:''}));
  const map=show();
  assert.equal(map.match(/data-route=/g).length,8);
  assert.equal(map.match(/data-goal=/g).length,8);
  for(const icon of ['进攻','防守','巡逻','等待'])assert.ok(map.includes('data-goal="'+icon+'"'));
  assert.match(map,/data-route="red-3" d="M[^"]*Q/);
  assert.doesNotMatch(map,/data-route="blue-6"/);
  assert.doesNotMatch(show('red'),/data-route/);
  delete frame.ai_routes['red-4'];
  robots.find(r=>r.id==='blue-3').alive=false;
  assert.equal(show().match(/data-route=/g).length,6);
});
imports['./pilotRune']=load('pilotRune.ts');
test('only detected hits report, and small lamps carry no ring credit',()=>{
  const {runeHitReport}=imports['./pilotRune'];
  for(let ring=1;ring<=10;ring++){
    assert.equal(runeHitReport({valid:true,detected:true,ring,mode:'large'}),`能量机关 · 命中 ${ring} 环`);
    assert.equal(runeHitReport({valid:true,ring,mode:'small'}),'小能量机关 · 灯臂已点亮');
  }
  for(const ring of [0,3,9])assert.equal(runeHitReport({valid:false,ring}),null);
  assert.equal(runeHitReport({valid:false,ring:3,detected:false}),null);
  assert.equal(runeHitReport({valid:false,detected:true}),'击中非目标装甲 · 进度重置');
  assert.equal(runeHitReport({valid:true}),'能量机关 · 有效命中');
});
imports['./GimbalSensitivity']=load('GimbalSensitivity.tsx');
imports['./driverA.css']={};
imports['../broadcast']=imports['./broadcast']={TeamCrest:({team})=>React.createElement('svg',{'data-crest':team})};
imports['./options']=imports['./player/options'];
imports['./player/PerformanceSettings']=load('player/PerformanceSettings.tsx');
imports['../../../config/player_models_2027.json']={default:require('../config/player_models_2027.json')};
imports['./player/lineupNames']=load('player/lineupNames.ts');
imports['./DriveHud']=load('DriveHud.tsx');
test('2733 pending fold identifies the wheel alignment phase',()=>{
  const pending=model_slot=>renderToStaticMarkup(React.createElement(imports['./DriveHud'].FoldStatus,
    {robot:{model_slot,transform_progress:0},wanted:true}));
  assert.match(pending(2733),/正在对准过洞轮位/);
  assert.match(pending(2773),/请求折叠云台/);
});
test('rune activation leaves the lower sight clear for both ground roles',()=>{
  for(const role of ['sentry','infantry'])for(const mode of ['small','large']){
    const red={status:'activating',mode,started:9,rounds:2,hit_count:4,ring_sum:34,min_ring:4,
      pair_deadline:10.5,hit_deadline:12};
    const hud=render({role},false,{},{runes:{red}});
    assert.doesNotMatch(hud,/pilot-rune|pilot-work-track|击打亮靶|可补射|正在激活能量机关/);
  }
});
const {impactSector,ammoLimit,assemblyExitLeft,postureWindow}=imports['./pilotHud'];
imports['./OperatorHud']=load('OperatorHud.tsx');
imports['./sentryPosture.css']={};
imports['./SentryPosture']=load('SentryPosture.tsx');
imports['./player/privateRig']={pressed:0};
imports['./pilot']=load('pilot.tsx');
const {PlayerCockpit}=imports['./pilot'];
const {PostureChoices,PostureWheel,nearestPosture,touchWheelBounds}=imports['./SentryPosture'];
imports['./sentryOrders']=load('sentryOrders.ts');
imports['./sentryCommand.css']={};
imports['./broadcast']={MiniMap:({team,selected})=>React.createElement('svg',{'data-team':team,'data-player':selected})};
const {SentrySettings,SentryCommander,SentryForm}=load('SentryCommand.tsx');
const {defaultSentries,sentryStartOptions,quoteOrder,mapPoint,orderReceipt}=imports['./sentryOrders'];

const player={id:'red-3',slot:3,team:'red',role:'infantry',alive:true,x:4,y:3,vx:3,vy:4,heading:0,aim:0,
  hp:220,max_hp:300,ammo:109,heat:32,max_heat:120,power_w:45,power_limit:60,supercap_energy_j:1100,
  buffer_energy_j:42,experience:0,level:1,respawn_required:20,respawn_progress:0,damage:0,kills:0,carried_units:0};
function render(patch={},open=false,props={},world={}){
  const robot={...player,...patch};
  const base={x:1,y:1,hp:10000,max_hp:10000};
  const frame={tick:200,time:10,season:'2027',remaining:410,duration:420,status:'running',
    court:{name:'rmuc2027',width:28,height:15,terrain:[],obstacles:[],zones:[]},robots:[robot],
    bases:{red:base,blue:{...base,x:27}},teams:{red:{resources:300,score:0},blue:{resources:0,score:0}},events:[],...world};
  return renderToStaticMarkup(React.createElement(PlayerCockpit,{frame,active:robot.id,view:{current:null},
    open,paused:open,matchId:'test',countdown:null,sensitivity:{percent:100,scale:1,change(){}},...props}));
}

test('only the UC heavy driver sees their own ore gauge through a cockpit lens',()=>{
  const heavy={...player,id:'red-1',slot:1,role:'heavy',model_slot:2711,unit_pickup:{stage:'lifting',progress:.61}};
  const world={court:{name:'rmuc2027',zones:[]},robots:[player,heavy],teams:{red:{resources:0},blue:{resources:0}},
    time:10,season:'2027',assemblies:{blue:{stage:'moving',difficulty:3,operation_progress:.8}}};
  const html=render(heavy,false,{},world);
  assert.match(html,/class="pilot-work ore pick".*aria-label="取矿".*aria-valuenow="61"/);
  assert.match(html,/沿对称轴取出/);
  assert.doesNotMatch(html,/兑矿/);
  assert.doesNotMatch(render(player,false,{},world),/pilot-work ore/);
  const spectator=renderToStaticMarkup(React.createElement(imports['./pilot'].SpectatorCockpit,{frame:world,robot:heavy,thresholds:[]}));
  assert.doesNotMatch(spectator,/pilot-work ore/);
  delete heavy.unit_pickup;
  world.assemblies.red={stage:'inserting',difficulty:4,progress:.64,cores:[
    {core:0,operation:'lifting'},{core:1,operation:'flipping'}]};
  const exchange=render(heavy,false,{},world);
  assert.match(exchange,/aria-label="4级兑矿".*aria-valuenow="64"/);
  assert.match(exchange,/己方 抬升 · 借用 上翻/);
  assert.doesNotMatch(render(player,false,{},world),/pilot-work ore/);
});

test('the P menu shows the mouse-only gimbal setting and a reset action',()=>{
  const html=render({},true,{sensitivity:{percent:65,scale:.65,change(){}}});
  assert.match(html,/云台灵敏度（仅鼠标）/);
  assert.match(html,/aria-valuetext="65%"/);
  assert.match(html,/恢复默认云台灵敏度/);
  assert.doesNotMatch(render(),/云台灵敏度/);
});

test('the 305 lists U in its menu and cockpit and leaves the jump line to the scene',()=>{
  assert.match(render({model_slot:305},true),/<kbd>U<\/kbd>显示 \/ 隐藏起跳线/);
  assert.doesNotMatch(render({model_slot:2733},true),/起跳线/);
  assert.doesNotMatch(render({model_slot:305}),/jump-approach/);
  assert.match(render({model_slot:305}),/<kbd>U<\/kbd>起跳线/);
  assert.doesNotMatch(render({model_slot:2733}),/起跳线/);
});

test('ORIGIN can jump and climb only in balance stance',()=>{
  const origin={model_slot:2735,transform_allowed:true,transform_progress:0,step_climb_m:.2};
  const html=render(origin);
  for(const label of ['大跳','登阶','起跳线','双轮平衡'])assert.ok(html.includes(label));
  assert.match(render(origin,true),/大跳/);
  for(const transform_progress of [.5,1])assert.doesNotMatch(render({...origin,transform_progress}),/大跳|登阶|起跳线/);
});

test('the cockpit uses the active hardware, posture timers and inventory',()=>{
  const fold=render({model_slot:2733,transform_allowed:true,transform_progress:1,last_shot_time:9.8},false,{},
    {robot_models:{2733:{muzzle_speed_mps:24.6}}});
  assert.match(fold,/云台已折叠/);
  assert.match(fold,/射击初速度<\/span><b>24\.6/);
  assert.doesNotMatch(fold,/terrain-modes|大跳|HEAVY MODE/);
  const heavy=render({role:'heavy',model_slot:2712,arm_count:2,carried_units:2,launcher:'locked'});
  assert.match(heavy,/能量单元<\/span><b>2 \/ 3<\/b>.*双臂/);
  assert.doesNotMatch(heavy,/装甲板自瞄|起跳线|姿态轮盘/);
  const sentry=render({role:'sentry',model_slot:2771,posture:'attack',posture_enhanced_time:[3,4,5]});
  assert.match(sentry,/进攻<b>12\.0 s<\/b>.*防御<b>11\.0 s<\/b>.*移动<b>10\.0 s<\/b>/);
  assert.match(sentry,/<kbd>按住 Y<\/kbd>姿态轮盘/);
  assert.doesNotMatch(sentry,/取矿|大跳|折叠云台/);
});

test('the journal filters purchases, merges damage bursts and preserves intervening events',()=>{
  const {OperatorJournal}=imports['./OperatorHud'];
  const journal=new OperatorJournal('blue',3);
  const me={...player,team:'blue',id:'blue-3'};
  const frame={robots:[me,player],time:10,duration:420};
  const hit=time=>({type:'hit',time,robot:me.id,damage:24});
  journal.receive([{type:'ammo_purchase',robot:player.id,cost:100,amount:100},hit(8)],frame);
  assert.equal(journal.system.length,0);
  journal.receive([{type:'ammo_purchase',robot:me.id,cost:50,amount:50},hit(8.1)],frame);
  assert.equal(journal.system.length,1);
  assert.match(journal.system[0].text,/兑换 50 发 17 mm/);
  assert.match(journal.unit[0].text,/2 次命中，损失 48/);
  journal.receive([{type:'respawn',robot:me.id,instant:true,time:8.2},hit(8.3),hit(10)],frame);
  assert.equal(journal.unit.length,4);
  assert.equal(journal.unit[1].text,'满血复活');
  assert.match(journal.unit[2].text,/1 次命中，损失 24/);
  journal.receive([hit(11)],frame);
  assert.equal(journal.unit.length,4);
  assert.equal(journal.unit[0].text,'满血复活');
});

test('every team referee receipt reaches an ally and stays out of the enemy log',()=>{
 const rust=fs.readFileSync('simulation/src/lib.rs','utf8').split('const TEAM_EVENTS:')[1].split('];')[0];
 const types=Array.from(rust.matchAll(/"([a-z_]+)"/g),m=>m[1]);
 assert.ok(types.includes('commander_applied')&&types.includes('ammo_purchase'));
 const ally={...player,id:'red-4',slot:4},enemy={...player,id:'blue-3',team:'blue'};
 const frame={robots:[player,ally,enemy],time:10,duration:420};
 for(const type of types){
  const journal=new imports['./OperatorHud'].OperatorJournal('red',3);
  const receipt={type,robot:ally.id,team:'red',coins:50,cost:10,amount:10};
  journal.receive([{...receipt,robot:enemy.id,team:'blue'}],frame);
  assert.equal(journal.recent.length,0,type);
  journal.receive([receipt],frame);
  assert.equal(journal.recent.length,1,type);
 }
});
test('the operator log includes team orders, purchases and the whole field kill feed',()=>{
  const journal=new imports['./OperatorHud'].OperatorJournal('red',3);
  const ally={...player,id:'red-4',slot:4},enemy={...player,id:'blue-3',team:'blue'};
  const frame={robots:[player,ally,enemy],time:10,duration:420};
  journal.receive([{type:'income',team:'red',coins:50},{type:'radar_double',team:'red'},{type:'radar_wave',team:'red'},
    {type:'ammo_purchase',robot:ally.id,amount:50,cost:50},{type:'destroy',robot:enemy.id,killer:ally.id}],frame);
  assert.equal(journal.system.length,4);
  assert.match(journal.system.map(x=>x.text).join(' '),/经济到账.*双倍易伤.*雷达波形.*4 号兑换/);
  assert.match(journal.unit[0].text,/红4 号 击毁 蓝3 号/);
  journal.receive([{type:'destroy',robot:enemy.id,killer:player.id},{type:'destroy',robot:player.id,killer:enemy.id}],frame);
  assert.equal(journal.unit.length,3);
  assert.equal(journal.recent.length,6);
  assert.equal(journal.history.length,7);
  assert.match(journal.history[0].text,/经济到账/);
  assert.match(journal.unit[1].text,/红3 号 击毁 蓝3 号/);
  assert.match(journal.unit[2].text,/蓝3 号 击毁 红3 号/);
  journal.receive([{type:'dart_open',team:'blue'},{type:'dart_launch',team:'blue'},
    {type:'dart_hit',team:'blue',target:'random_moving'},{type:'assembly_success',team:'red',difficulty:2}],frame);
  assert.match(journal.system.map(x=>x.text).join(' '),/蓝方飞镖闸门.*已发射.*蓝方飞镖命中基地随机移动目标.*红方2 级装配成功/);
});

test('the sight shows reserve shots separately and never credits another holder',()=>{
  const world={zones:{red_fortress:{occupants:[player.id]}},positions:{red_outpost:{controller:'blue'}},
    teams:{red:{resources:300,fortress_ammo:97},blue:{resources:0}}};
  const readout=patch=>render({ammo:0,last_raw_zones:['red_fortress'],...patch},false,{},world);
  assert.match(readout(),/>97<\/b>.*堡垒 · 17mm.*机载弹量 0 发/);
  assert.doesNotMatch(readout(),/弹量耗尽|回补给区按 O/);
  assert.match(readout({role:'heavy',launcher:'installed'}),/>9<\/b>.*堡垒 · 42mm/);
  world.zones.red_fortress.occupants=[];
  assert.match(readout(),/弹量耗尽/);
  assert.doesNotMatch(readout(),/储备弹量|机载弹量/);
});

test('the sight and the driver strip report ammunition, barrel, speed, power and stored energy',()=>{
  const html=render();
  assert.match(html,/pilot-reticle/);
  assert.match(html,/>109<\/b>.*17mm/);
  assert.match(html,/热量 32 \/ 120/);
  assert.match(html,/5\.0<\/b> m\/s/);
  assert.match(html,/45<\/b> \/ 60 W/);
  assert.match(html,/1100<\/b> J/);
  assert.match(render({role:'heavy',launcher:'locked'}),/42mm.*未安装/);
  assert.doesNotMatch(render({role:'engineer'}),/pilot-ammo/);
});

test('the countdown and blocked video never expose the armor panel or its selection',()=>{
  const children=React.createElement('div',null,'本队装甲示意图');
  const start=render({},false,{countdown:3,children});
  assert.match(start,/pilot-countdown-number/);
  assert.doesNotMatch(start,/drive-hud|pilot-reticle|自适应装甲|本队装甲示意图/);
  assert.doesNotMatch(render({red_card:true},true,{children}),/自适应装甲|本队装甲示意图/);
  assert.doesNotMatch(render({fpv_blocked_until:15},false,{children}),/自适应装甲|本队装甲示意图/);
  assert.doesNotMatch(render({alive:false},false,{children}),/自适应装甲|本队装甲示意图/);
  const live=render({},false,{children});
  // No manual armor board remains in the cockpit.
  assert.doesNotMatch(live,/drive-armor-open/);
  assert.doesNotMatch(render({},true,{children}),/继续并打开自适应装甲|drive-armor-board/);
  assert.doesNotMatch(live,/本队装甲示意图/);
  assert.doesNotMatch(render({},true,{children}),/本队装甲示意图/);
});

test('firing highlight follows a fresh shot, even when the driver has already released fire',()=>{
  assert.doesNotMatch(render({last_shot_time:-1000}),/pilot-ammo firing/);
  assert.match(render({last_shot_time:9.95}),/pilot-ammo firing/);
  assert.doesNotMatch(render({last_shot_time:9.6}),/pilot-ammo firing/);
  assert.doesNotMatch(render({last_shot_time:11}),/pilot-ammo firing/);
  assert.match(render({transform_allowed:true},false,{countdown:3}),/折叠或展开云台/);
  assert.match(render({model_slot:2733,transform_allowed:true},false,{countdown:3}),/E 折叠 \/ 展开云台/);
  assert.doesNotMatch(render({model_slot:305},false,{countdown:3}),/E 折叠/);
  assert.doesNotMatch(render({role:'heavy',launcher:'locked'},false,{countdown:3}),/左键开火/);
});

test('respawn clocks use the actual season threshold and the friendly supply pad',()=>{
  const {respawnClock}=imports['./pilotHud'];
  const clock=(season,hp,...zones)=>respawnClock({season,bases:{red:{hp}}},
    {...player,respawn_progress:3.25,last_raw_zones:zones});
  assert.equal(clock('2027',4000).seconds,17);
  assert.equal(clock('2027',3999).seconds,5);
  assert.equal(clock('2026',2000,'blue_supply').seconds,17);
  assert.equal(clock('2026',1999).seconds,5);
  assert.equal(clock('2026',3000,'red_supply').seconds,5);
  assert.equal(clock('2027',8000,'red_base').fast,false);
});

test('incoming ammo and healing show the next delivery without suggesting another order',()=>{
  const {supplyHint}=imports['./pilotHud'];
  const frame={time:55.1,season:'2027'};
  const waiting={...player,ammo:0,pending_ammo:[[57,100],[59,200]],pending_heal:58};
  assert.equal(supplyHint(frame,waiting),'配送中 · 弹药 ×100 · 2 s · 共 2 单　回血 · 3 s');
  assert.equal(supplyHint(frame,{...waiting,alive:false}),'');
  assert.match(supplyHint(frame,{...player,ammo:0,last_raw_zones:['red_base']}),/按 O/);
  assert.match(supplyHint(frame,{...player,ammo:0,last_shot_time:53}),/脱战还需 4 s/);
});

test('paired work is bound to the selected physical core and never confirms on gauge progress',()=>{
  const {coreInput,nextCoreStep,pairDeadlines}=imports['./pilotHud'];
  const robot={...player,role:'heavy',model_slot:2711,arm_count:1,last_raw_zones:['red_assembly']};
  const s={stage:'inserting',attempt:3,difficulty:4,ready_at:186,retry_at:0,inserted:.1,lifted:.1,flipped:90,
    step_times:[188.2,194.8,null,null,null],second:{inserted:.1,lifted:.1,flipped:90,step_times:[191.1,192.5,null,null,null]},
    cores:[{core:0,operation:'rotating',target_rotation:-25,rotation:0,confirmed:false},
      {core:1,operation:'rotating',target_rotation:-5,rotation:0,confirmed:false}]};
  const command=(target,step=5,r=robot)=>coreInput(s,r,200,target,{core:target,attempt:3,step});
  assert.equal(command(0).assembly_rotate,-25);
  assert.equal(command(1).assembly_core,1);
  assert.equal(command(1).assembly_rotate,-5);
  assert.equal(command(1).assembly_rotate2,undefined);
  assert.equal(command(1,5,{...robot,arm_count:2}).assembly_rotate2,-5);
  assert.equal(command(1,6).assembly_confirm,undefined);
  assert.equal(coreInput(s,robot,200,1,{core:0,attempt:3,step:5}).assembly_rotate,undefined);
  assert.equal(coreInput(s,robot,200,1,{core:1,attempt:2,step:5}).assembly_rotate,undefined);
  assert.equal(command(1,5,{...robot,alive:false}).assembly_core,undefined);
  s.cores[1].operation='complete';
  assert.equal(nextCoreStep(s,s.cores[1]),5);
  assert.equal(command(1,6).assembly_confirm,undefined);
  s.second.step_times[3]=199.4;
  assert.equal(nextCoreStep(s,s.cores[1]),6);
  assert.equal(command(1,6).assembly_confirm,true);
  assert.equal(pairDeadlines(s,0,200)[0].left,4.4);
  assert.equal(pairDeadlines(s,1,200).length,0);
  s.retry_at=200.5;
  assert.equal(command(1,6).assembly_confirm,undefined);
  s.cores[1].confirmed=true;
  s.second.step_times[4]=200.8;
  assert.equal(pairDeadlines(s,0,201).length,2);
  assert.equal(command(1).assembly_core,undefined);
  s.stage='failed';
  assert.equal(pairDeadlines(s,0,201).length,0);
  assert.equal(command(0).assembly_rotate,undefined);
});

test('extraction waits for the referee to bind the selected socket, with a unit on it',()=>{
  const {canExtractCore}=imports['./pilotHud'];
  const s={stage:'inserting',core_units:1,inserted:0,second:{inserted:.1},cores:[{core:0,confirmed:false},{core:1,confirmed:false}]};
  assert.equal(canExtractCore(s,0),false);
  assert.equal(canExtractCore(s,1),false);
  s.assembly_core=1;
  assert.equal(canExtractCore(s,1),true);
  s.cores[1].confirmed=true;
  assert.equal(canExtractCore(s,1),false);
  s.cores[1].confirmed=false;
  s.inserted=.1;
  assert.equal(canExtractCore(s,0),false);
  s.assembly_core=0;
  assert.equal(canExtractCore(s,0),true);
  s.stage='failed';
  assert.equal(canExtractCore(s,0),false);
});

test('only the current operation is sent, after positioning and before extraction or failure',()=>{
  const {coreInput,nextCoreStep}=imports['./pilotHud'];
  const robot={...player,role:'heavy',arm_count:1,last_raw_zones:['red_assembly']};
  const c={core:0,operation:'inserting',rotation:0,target_rotation:0,confirmed:false};
  const s={stage:'moving',difficulty:1,attempt:1,retry_at:0,ready_at:6,inserted:0,cores:[c]};
  const job=step=>({core:0,attempt:1,step});
  assert.equal(coreInput(s,robot,5,0,job(2)).assembly_insert,undefined);
  s.stage='inserting';
  assert.equal(coreInput(s,robot,6,0,null).assembly_insert,undefined);
  assert.equal(coreInput(s,robot,6,0,job(2)).assembly_insert,true);
  s.step_times=[8,null,null,null,null];s.inserted=.1;
  assert.equal(nextCoreStep(s,c),6);
  assert.equal(coreInput(s,robot,8,0,job(2)).assembly_confirm,undefined);
  s.difficulty=2;
  assert.equal(nextCoreStep(s,c),3);
  assert.equal(coreInput(s,robot,8,0,job(3)).assembly_lift,true);
  s.step_times[1]=9;
  assert.equal(nextCoreStep(s,c),6);
  s.difficulty=3;
  assert.equal(nextCoreStep(s,c),4);
  assert.equal(coreInput(s,robot,9,0,job(4)).assembly_flip,true);
  assert.equal(coreInput(s,{...robot,weak:true},9,0,job(4)).assembly_flip,undefined);
});

test('a temporary barrel lock cuts the camera, a permanent lock only disables shooting',()=>{
  const hot=render({overheated:true});
  assert.match(hot,/pilot-video-veil.*热量超限/);
  assert.match(hot,/pilot-vitals/);
  assert.match(hot,/pilot-drive/);
  const permanent=render({overheated:true,heat_permanent_lock:true});
  assert.doesNotMatch(permanent,/pilot-video-veil/);
  assert.match(permanent,/永久热锁/);
});

test('infantry and sentry keep a compact, labelled armor icon beside the sight',()=>{
  for(const role of ['infantry','sentry']){
    const html=render({role});
    assert.match(html,/class="pilot-aim-mode" role="status" aria-label="装甲板自瞄"><kbd>.*?<\/kbd><svg/);
    assert.doesNotMatch(html,/>装甲板自瞄</);
    assert.doesNotMatch(html,/M-535 220L-10 -61|M10 -61L558 206/);
    assert.match(html,/pilot-heatring.*stroke-dasharray.*M-22 0H-8.*M0 30V162/);
  }
  assert.doesNotMatch(render({role:'hero'}),/pilot-aim-mode/);
});

test('dart hits mask only the struck ground team until the accumulated referee deadline',()=>{
  const hit=(red,blue=0)=>({darts:{red:{blind_until:red},blue:{blind_until:blue}}});
  for(const role of ['infantry','heavy','hero','engineer','sentry','scout']){
    const html=render({role},false,{},hit(11.5));
    assert.match(html,/pilot-video-veil.*飞镖命中.*1[.]5 s/);
    assert.match(html,/pilot-reticle/);
    assert.match(html,/pilot-status/);
    assert.equal(html.replace(/<div class="pilot-video-veil".*?<[/]small><[/]div>/,''),render({role}));
    assert.match(html,/pilot-vitals/);
    assert.match(html,/pilot-drive/);
  }
  assert.match(render({},false,{},{darts:{red:{blind_target:'random_moving',blind_until:20}}}),/蓝方飞镖命中基地随机移动目标.*10[.]0 s/);
  assert.doesNotMatch(render({},false,{},hit(10,20)),/pilot-video-veil/);
  assert.match(render({team:'blue',id:'blue-3'},false,{},hit(0,25)),/飞镖命中.*15[.]0 s/);
  const card=render({fpv_blocked_until:12,overheated:true},false,{},hit(14));
  assert.equal(card.match(/pilot-video-veil/g).length,1);
  assert.match(card,/黄牌/);
  assert.match(render({overheated:true},false,{},hit(10)),/热量超限/);
  const watch=role=>renderToStaticMarkup(React.createElement(imports['./pilot'].SpectatorCockpit,
    {frame:{time:10,season:'2027',robots:[player],court:{name:'rmuc2027',zones:[]},teams:{red:{resources:0}},...hit(15)},robot:{...player,role},thresholds:[]}));
  assert.match(watch('infantry'),/pilot-video-veil.*飞镖命中/);
  assert.doesNotMatch(watch('aerial'),/pilot-video-veil/);
});

test('a yellow card blocks only video across ground roles and expires on the referee clock',()=>{
  for(const role of ['infantry','heavy','hero','engineer','sentry','scout']){
    const html=render({role,fpv_blocked_until:11.5});
    assert.match(html,/pilot-video-veil/);
    assert.match(html,/pilot-vitals/);
    assert.match(html,/pilot-drive/);
    assert.match(html,/pilot-reticle/);
    assert.match(html,/pilot-status/);
    assert.doesNotMatch(html,/pilot-penalty/);
  }
  const yellow=render({fpv_blocked_until:11.5,overheated:true},true);
  assert.match(yellow,/黄牌.*1\.5 s/);
  assert.match(yellow,/退出驾驶/);
  assert.match(yellow,/pilot-readouts/);
  assert.equal(yellow.match(/pilot-video-veil/g).length,1);
  assert.match(render({fpv_blocked_until:10,overheated:true}),/pilot-video-veil.*热量超限/);
  assert.doesNotMatch(render({fpv_blocked_until:10}),/pilot-video-veil/);
  assert.match(render({alive:false,fpv_blocked_until:11.5}),/respawn-buy/);
});

test('red cards still disqualify the seat even during a video interruption',()=>{
  const red=render({alive:false,red_card:true,fpv_blocked_until:11.5},true);
  assert.match(red,/红牌.*本局无法复活/);
  assert.doesNotMatch(red,/respawn-buy|respawn-free|立即复活|pilot-readouts/);
  assert.match(render({alive:false}),/respawn-buy/);
});

test('paid revival unlocks on the match clock for the pilot, evacuating heavy and commander',()=>{
  const dead={alive:false,death_time:8.05,respawn_progress:7.8,last_raw_zones:['red_supply']};
  const html=render(dead);
  assert.match(html,/class="respawn-buy" disabled="" aria-label="0\.1 秒后可买活"/);
  assert.doesNotMatch(html,/class="respawn-free" disabled/);
  assert.match(render({...dead,role:'heavy',assembly_clear_until:23},true),/class="pilot-clear-revive" disabled=""/);
  assert.match(quote({revive:true},dead).reason,/0\.1 秒后可买活/);
  const ready={...dead,death_time:8};
  assert.match(render(ready),/class="respawn-buy" aria-label="花费 100 金币立即复活"/);
  assert.doesNotMatch(render({...ready,role:'heavy',assembly_clear_until:23},true),/class="pilot-clear-revive" disabled/);
  assert.equal(quote({revive:true},ready).reason,'');
});

test('only a fallen heavy inside its assembly exit window retains chassis and gimbal control',()=>{
  const heavy={...player,role:'heavy',alive:false,assembly_clear_until:25};
  assert.equal(assemblyExitLeft(heavy,10),15);
  assert.equal(assemblyExitLeft({...heavy,alive:true},10),0);
  assert.equal(assemblyExitLeft({...heavy,role:'infantry'},10),0);
  assert.equal(assemblyExitLeft({...heavy,red_card:true},10),0);
  assert.equal(assemblyExitLeft(heavy,25),0);
  const html=render(heavy,true);
  assert.match(html,/脱离科技核心 15 s/);
  assert.match(html,/立即复活/);
  assert.match(html,/底盘已上电.*云台已上电.*发射机构断电/);
  assert.doesNotMatch(html,/pilot-reticle|pilot-respawn/);
  assert.match(render({...heavy,assembly_clear_until:10}),/pilot-respawn/);
});

test('contact feedback uses fresh contacts on this armour in view coordinates',()=>{
  const hit={robot:player.id,type:'hit',x:4.2,y:3,tick:200};
  const events=[hit,{...hit,robot:'blue-3',x:3},{...hit,type:'shot',x:3}];
  assert.equal(impactSector(events,player,0,200),0);
  assert.equal(impactSector(events,player,Math.PI/2,200),270);
  assert.equal(impactSector(events,player,-Math.PI/2,200),90);
  assert.equal(impactSector(events,player,Math.PI,200),180);
  assert.equal(impactSector(events,player,0,201),null);
  assert.equal(impactSector([{...hit,x:4},{...hit,y:undefined}],player,0,200),null);
});

test('2027 supply limits price whole batches and respect purchases already made via another channel',()=>{
  const remote={batch:100,cost:150,cap:1000};
  assert.equal(ammoLimit(remote,0,149,true),0);
  assert.equal(ammoLimit(remote,0,150,true),100);
  assert.equal(ammoLimit(remote,910,1000,true),0);
  assert.equal(ammoLimit(remote,810,1000,true),100);
  assert.equal(ammoLimit({batch:10,cost:10,cap:1000},0,35,true),30);
  assert.equal(ammoLimit({batch:10,cost:150,cap:100},81,300,true),10);
  assert.equal(ammoLimit({batch:1,cost:10,cap:100},81,35,true),3);
  assert.equal(ammoLimit(remote,0,75,false),50);
});

test('the sentry keeps three independent allowances, but shares its 5 s posture cooldown',()=>{
  const sentry={...player,role:'sentry',posture:'defense',posture_enhanced:true,
    posture_time:[181,2.5,30],posture_enhanced_time:[15,2.5,0],posture_ready_at:11};
  const panel=time=>renderToStaticMarkup(React.createElement(PostureChoices,{robot:sentry,time,choose:()=>{}}));
  assert.equal(postureWindow(sentry,'attack',10).enhancedLeft,0);
  assert.equal(postureWindow(sentry,'defense',10).enhancedLeft,12.5);
  assert.equal(postureWindow(sentry,'move',10).enhancedLeft,15);
  assert.equal((panel(10).match(/disabled=""/g)||[]).length,6);
  assert.equal((panel(11).match(/disabled=""/g)||[]).length,1);
  assert.match(panel(11),/冷却 ×2.*强化进攻.*已用尽/);
  assert.match(panel(11),/aria-pressed="true"><b>强化防御.*剩 12.5 s/);
  assert.match(render(sentry,true),/防御姿态 · 强化 12.5 s.*按住 Y.*鼠标选姿态，松开确认/);
  const wheel=time=>renderToStaticMarkup(React.createElement(PostureWheel,{robot:sentry,time}));
  assert.equal((wheel(10).match(/aria-disabled="true"/g)||[]).length,6);
  assert.equal((wheel(11).match(/aria-disabled="true"/g)||[]).length,1);
  assert.match(wheel(11),/aria-label="强化防御" aria-selected="false" aria-current="true"/);
  assert.match(wheel(11),/冷却 ×2.*强化进攻.*已用尽.*剩 12.5 s/);
});

test('Y wheel mirrors all three stances, tracks the nearest label beyond the rim and cancels at center',()=>{
  for(const [x,y,id] of [[-130,-75,'attack'],[0,-150,'defense'],[130,-75,'move']]){
    for(const boost of [false,true])for(const scale of [.25,1,4]){
      const pick=nearestPosture(x*scale,(boost?-y:y)*scale);
      assert.equal(pick.id,id);
      assert.equal(pick.boost,boost);
    }
  }
  assert.equal(nearestPosture(-60,-100).id,'attack');
  assert.equal(nearestPosture(-55,-100).id,'defense');
  assert.equal(nearestPosture(0,0),null);
  assert.equal(nearestPosture(-6,8),null);
});

test('touch wheel centres on the posture key and the entire hub cancels a swipe',()=>{
  const anchor=touchWheelBounds({left:675,top:171,width:46,height:42},
    {left:10,top:15,right:854,bottom:405,width:844,height:390});
  const {style}=anchor;
  assert.equal(style.left+style.width/2,anchor.x-10);
  assert.equal(style.top+style.height/2,anchor.y-15);
  assert.ok(style.left>=0&&style.top>=0&&style.left+style.width<=844&&style.top+style.height<=390);
  assert.equal(nearestPosture(60,50,true),null);
  assert.equal(nearestPosture(60,50).label,'强化移动');
  for(const [x,y,label] of [[-130,-75,'进攻'],[0,-150,'防御'],[130,-75,'移动']]){
    assert.equal(nearestPosture(x,y,true).label,label);
    assert.equal(nearestPosture(x,-y,true).label,'强化'+label);
  }
  const html=renderToStaticMarkup(React.createElement(PostureWheel,{anchor,robot:{posture:'move'},time:0}));
  assert.match(html,/滑动选择.*松手取消/);
  assert.doesNotMatch(html,/鼠标|松开 Y/);
});

const sentry={...player,id:'red-7',slot:7,role:'sentry',posture:'move',posture_enhanced:false,
  sentry_mode:'automatic',sentry_manual_confirmation:false,last_raw_zones:['red_supply']};
const game={tick:200,time:10,duration:420,remaining:410,season:'2027',status:'running',court:{width:28,height:15},
  robots:[sentry],teams:{red:{resources:400,purchased_17:0}},events:[]};
const prices=imports['./pilotHud'].ammoPrices(null,'2027','17mm');
const quote=(action,patch={},frame=game)=>quoteOrder(frame,{...sentry,...patch},patch.sentry_mode??sentry.sentry_mode,action,prices);
const markup=(component,props)=>renderToStaticMarkup(React.createElement(component,props));

test('pre-match settings keep teams independent and never send sentry fields to 2026',()=>{
  assert.equal(JSON.stringify(sentryStartOptions('2026',defaultSentries)),'{}');
  const defaults=sentryStartOptions('2027',defaultSentries);
  assert.equal(defaults.sentry_modes.red,'automatic');
  assert.equal(defaults.sentry_modes.blue,'automatic');
  assert.equal(defaults.sentry_manual_confirmation.red,false);
  const sides={red:defaultSentries.red,blue:{mode:'semi_automatic',manual:true}};
  const start=sentryStartOptions('2027',sides);
  assert.equal(start.sentry_modes.red,'automatic');
  assert.equal(start.sentry_modes.blue,'semi_automatic');
  assert.equal(start.sentry_manual_confirmation.blue,true);
  const settings=markup(SentrySettings,{value:sides,disabled:false});
  assert.match(settings,/红方哨兵操作方式.*value="automatic" selected=""/);
  assert.match(settings,/蓝方哨兵操作方式.*value="semi_automatic" selected="".*蓝方哨兵手动确认复活.*checked=""/);
});

test('the commander panel is separate from a debug takeover and draws only the team map',()=>{
  const controls={frame:game,matchId:'rm-2027',events:[],paused:false};
  assert.match(markup(SentryCommander,{...controls,piloting:true}),/<button disabled="".*请先退出驾驶/);
  assert.equal(markup(SentryCommander,{...controls,frame:{...game,robots:[player]}}),'');
  const body=markup(SentryForm,{robot:sentry,frame:game,paused:false,waiting:false,economy:null});
  assert.match(body,/data-team="red" data-player="red-7"/);
  assert.match(body,/由策略决定如何行动/);
  const station=markup(SentryForm,{robot:sentry,frame:game,station:true,paused:false,waiting:false,economy:null});
  assert.match(station,/到点后在附近巡航 15 秒/);
  assert.match(body,/指挥费 50.*预计支出 50 金币/);
  assert.match(body,/请选择|选择场内标记点/);
  const paused=markup(SentryForm,{robot:{...sentry,sentry_mode:'semi_automatic'},frame:game,paused:true});
  assert.match(paused,/指挥费 0.*比赛暂停.*disabled=""/);
});

test('17 mm supply costs include the fee once and distinguish local eligibility from pilot orders',()=>{
  const local={buy_ammo:{remote:false,amount:20}},remote={buy_ammo:{remote:true,amount:100}};
  assert.equal(quote(local).total,70);
  assert.equal(quote(remote).total,200);
  assert.equal(quote(remote,{sentry_mode:'semi_automatic'}).total,150);
  assert.equal(quote(local).reason,'');
  assert.match(quote(local,{last_raw_zones:['red_high_point']}).reason,/本地购弹/);
  assert.equal(imports['./pilotHud'].inSupply({...sentry,last_raw_zones:['red_high_point']},game),true);
  assert.equal(quote(local,{last_raw_zones:['blue_outpost']},{...game,positions:{blue_outpost:{controller:'red',control:'full'}}}).reason,'');
  assert.match(quote(local,{weak:true}).reason,/虚弱/);
  assert.match(quote(remote,{last_damage_time:7}).reason,/脱战 3 秒/);
  assert.match(quote({buy_ammo:{remote:true,amount:10}}).reason,/整批/);
  assert.match(quote(remote,{},{...game,teams:{red:{resources:199}}}).reason,/金币不足/);
  assert.match(quote(remote,{},{...game,teams:{red:{resources:300,purchased_17:910}}}).reason,/额度不足/);
});

test('marking, remote heal and stance interventions use the same validation and fee rules',()=>{
  const point=mapPoint(game.court,{width:560,height:300,left:100,top:30},380,180);
  assert.equal(JSON.stringify(point),'[14,7.5]');
  assert.equal(quote({marker:point}).total,50);
  assert.equal(quote({marker:point},{sentry_mode:'semi_automatic'}).total,0);
  assert.match(quote({marker:[NaN,0]}).reason,/标记点/);
  assert.match(quote({marker:[29,0]}).reason,/标记点/);
  assert.match(quote({marker:[0,0]},{red_card:true}).reason,/红牌/);
  assert.equal(quote({remote_heal:true}).total,104);
  assert.match(quote({remote_heal:true},{pending_heal:12}).reason,/配送/);
  const stance={posture:'attack',posture_enhanced:true};
  assert.equal(quote(stance).total,50);
  assert.equal(quote(stance).reason,'');
  assert.match(quote(stance,{posture_ready_at:12}).reason,/2.0 秒/);
  assert.match(quote(stance,{posture_enhanced_time:[15,0,0]}).reason,/已用尽/);
  assert.match(quote({posture:'move',posture_enhanced:false}).reason,/已处于/);
});

test('free respawn confirmation checks the full bar and differs from purchasing immediate revival',()=>{
  const dead={...sentry,alive:false,sentry_manual_confirmation:true,respawn_progress:19.9};
  const done={...dead,respawn_progress:20};
  assert.match(quote({confirm_revive:true},dead).reason,/进度未满/);
  assert.equal(quote({confirm_revive:true},done).total,50);
  assert.equal(quote({confirm_revive:true},{...done,sentry_mode:'semi_automatic'}).total,0);
  assert.equal(quote({revive:true},dead).total,150);
  assert.match(quote({confirm_revive:true},{...done,sentry_manual_confirmation:false}).reason,/自动复活/);
  assert.match(render(dead),/class="respawn-free" disabled=""/);
  assert.match(render(done),/待确认.*确认复活.*无指挥费/);
  assert.doesNotMatch(render(done),/class="respawn-free" disabled=""/);
});

test('one click produces one request, and a retry preserves its original ID, slot and action',async()=>{
  const sent=[],action={buy_ammo:{remote:true,amount:100}};
  const {makeOrder,postOrder}=load('sentryOrders.ts',{crypto:require('node:crypto').webcrypto,fetch:async(path,init)=>{
    assert.equal(path,'/api/commander');
    assert.equal(init.method,'POST');
    const body=JSON.parse(init.body);
    sent.push(body);
    return {ok:true,json:async()=>({ok:true,queued:sent.length===1,request_id:body.request_id,
      result:sent.length===1?null:{type:'commander_applied',fee:50,cost:200,request_id:body.request_id}})};
  }});
  const order=makeOrder('rm-2027',sentry,action);
  assert.match(order.request_id,/^[A-Za-z0-9_-]{1,64}$/);
  assert.equal((await postOrder(order)).result,null);
  const result=(await postOrder(order)).result;
  assert.equal(result.cost,200);
  assert.deepEqual(sent[0],sent[1]);
  assert.deepEqual(sent[0],{match_id:'rm-2027',team:'red',slot:7,request_id:order.request_id,action});
  const old={...result,type:'commander_refused'},unrelated={...result,request_id:'other'};
  assert.equal(orderReceipt([old,unrelated],1,order.request_id),null);
  assert.equal(orderReceipt([old,unrelated,result],1,order.request_id),result);
  assert.equal(orderReceipt([old],0,order.request_id),old);
});

test('radar notice maps plate coordinates and expires after five match seconds',()=>{
  const {ArmorNotice}=load('player/AdaptiveArmor.tsx');
  const show=(x,y,age)=>renderToStaticMarkup(React.createElement(ArmorNotice,{x,y,fraction:1/3,age}));
  assert.match(show(32,95,0),/雷达加固 · 左上/);
  assert.match(show(32,95,0),/cx="32" cy="30"/);
  assert.match(show(67,62,1),/雷达加固 · 中央/);
  assert.match(show(109,22,4.9),/雷达加固 · 右下/);
  assert.equal(show(32,95,5),'');
  assert.equal(show(32,95,-1),'');
});

test('radar maps use the last report, hide unreported enemies and retain legacy ghosts',()=>{
  const {mapRobots}=imports['./MiniMap'];
  const robots=[{id:'red-1',team:'red',x:3,y:2},{id:'blue-1',team:'blue',x:19,y:8},{id:'blue-3',team:'blue',x:20,y:7}];
  const red={online:true,tracks:{'red-1':{point:[3,2]},'blue-3':{point:[14,4]}}};
  const frame={robots,radar:{red}};
  const contacts=mapRobots(frame,'red',[]);
  assert.equal(contacts.length,2);
  assert.equal(contacts[1].id,'blue-3');
  assert.equal(contacts[1].x,14);
  assert.equal(mapRobots(frame,'red').length,1);
  red.online=false;
  assert.equal(mapRobots(frame,'red',[]).length,1);
  assert.equal(mapRobots({robots},'red',[robots[1]]).length,2);
  assert.equal(mapRobots({robots,season:'2027'},'red',[robots[1]]).length,1);
  assert.equal(mapRobots({robots,radar:{red}},'blue',[robots[0]]).length,2);
});

test('radar masks old, future, denied and raw frames but a jam only suppresses exposure',()=>{
  const {readRadar}=imports['./radarIntel'];
  const wave={tick:4,robots:{'blue-1':{hp:15},'blue-6':{hp:111}}};
  const red={online:true,tracks:{'blue-1':{marked:true,vulnerability:.4}},wave,until:21};
  const frame={status:'running',time:5,tick:5,radar:{red}};
  assert.equal(readRadar(frame,'red').contact('blue-1',1).hp,15);
  assert.equal(readRadar(frame,'red').contact('blue-6',6),undefined);
  assert.equal(readRadar(frame,'red').exposure('blue-1'),.4);
  assert.equal(readRadar(frame,'red').boost,16);
  assert.equal(readRadar(frame,'blue').wave,null);
  for(const tick of [3,6])assert.equal(readRadar({...frame,tick},'red').wave,null);
  for(const extra of [{online:false},{sent_off:true},{wave:{robots:wave.robots}}])
    assert.equal(readRadar({...frame,radar:{red:{...red,...extra}}},'red').wave,null);
  red.blocked=true;
  const jam=readRadar(frame,'red');
  assert.equal(jam.wave,wave);
  assert.equal(jam.exposure('blue-1'),0);
  assert.equal(jam.track('blue-1').marked,true);
});

test('a layered cockpit map draws terrain once and keeps contact positions on the same grid',()=>{
  const {MiniMap}=imports['./MiniMap'];
  const robots=[{id:'red-3',team:'red',slot:3,role:'infantry',x:3,y:4,alive:true},
    {id:'blue-1',team:'blue',slot:1,role:'infantry',x:24,y:12,alive:true}];
  const red={online:true,tracks:{'blue-1':{point:[14,4],marked:true}},until:0};
  const frame={season:'2027',status:'running',time:1,tick:20,robots,radar:{red},
    court:{width:28,height:15,terrain:[{x:1,y:2,w:1,h:1,elevation:1}],obstacles:[]},
    bases:{red:{x:2,y:8},blue:{x:26,y:8}}};
  const html=renderToStaticMarkup(React.createElement(MiniMap,{frame,team:'red',ghosts:[],selected:'red-3',layered:true}));
  assert.equal(html.match(/viewBox="0 0 420 225"/g).length,2);
  assert.equal(html.match(/fill="#3a4350"/g).length,1);
  assert.match(html,/mm-contacts/);
  assert.match(html,/translate\(45,60\)/);
  assert.match(html,/translate\(210,60\)/);
  assert.doesNotMatch(html,/translate\(360,180\)/);
});

test('RMUL tactical map preserves the 12:8 scale and card ownership without showing structures',()=>{
  const {MiniMap}=imports['./MiniMap'],court=require('../config/rmul2027.json');
  const robots=[{id:'red-3',team:'red',slot:3,role:'infantry',x:6,y:4,alive:true},
    {id:'blue-1',team:'blue',slot:1,role:'heavy',x:10,y:6,alive:true}];
  const frame={season:'2027',status:'running',time:1,tick:20,robots,court,zones:{
    red_highland:{owner:'blue'},central:{owner:null,contested:true}
  }};
  const html=renderToStaticMarkup(React.createElement(MiniMap,{frame,team:'red',ghosts:[],selected:'red-3',layered:true}));
  assert.equal(html.match(/viewBox="0 0 337.5 225"/g).length,2);
  assert.match(html,/translate\(168.75,112.5\)/);
  assert.doesNotMatch(html,/mm-base|mm-outpost|radar-effect|translate\(281.25,168.75\)/);
  assert.equal(html.match(/stroke-width="1\.6"/g).length,7);
  assert.ok(html.includes('stroke="'+imports['./types'].TEAM_COLORS.blue+'"'));
  assert.match(html,/stroke="#ffd36b"/);
});

test('both report perspectives read opponents only through the side relay for all seats',()=>{
  for(const name of ['types','pilotHud','media','radarIntel','logistics'])imports['../'+name]=imports['./'+name];
  imports['./latency.css']={};
  imports['./Latency']=load('player/Latency.tsx');
  imports['./battleReport.css']={};
  imports['./controlScore.css']={};
  imports['../ControlScore']=load('ControlScore.tsx');
  const {ReportView}=load('player/BattleReport.tsx');
  for(const team of ['red','blue']){
    const other=team==='red'?'blue':'red',id=other+'-3',structures={red:{hp:100},blue:{hp:101}};
    const station={online:true,level:1,seconds:38,double:0,until:0,tracks:{},wave:{
      tick:8,robots:{[id]:{hp:123,ammo:246,point:[8.1,5.3],defense:.3}},total:504,coins:403,zones:[],control:{}}};
    const enemy={team:other,role:'infantry',slot:3,id,hp:9217,ammo:6431,level:9837};
    for(const [role,slot] of [['heavy',1],['infantry',3],['infantry',4],['sentry',7],['aerial',6]]){
      const me={...player,team,role,slot,id:team+'-'+slot,level:7};
      const frame={season:'2027',robots:[me,enemy],remaining:343,status:'running',time:3,tick:8,
        radar:{[team]:station},teams:{[team]:{resources:112,control:23.0499999999},[other]:{resources:7234,control:24.1}},bases:structures,outposts:structures};
      const render=()=>renderToStaticMarkup(React.createElement(ReportView,{frame,robot:me,images:{},pin:id}));
      const text=render();
      if(role==='heavy')assert.match(text,/当前机位 · Lv. 7/);
      assert.equal(text.match(/控制度/g).length,2);
      assert.ok(text.includes('>23</b>')&&text.includes('>24</b>'));
      for(const value of ['ARTINX','BRTINX','123','246','403','504','已关注','防御+30%'])assert.ok(text.includes(value),value);
      assert.doesNotMatch(text,/9217|6431|9837|7234/);
      frame.tick=10;
      assert.doesNotMatch(render(),/已关注|9217|6431|9837|7234|防御\+30%/);
    }
  }
});
