// bun scripts/guide_match_smoke.ts [UC|UL]
// Drive using the same route markers, controls and WASM frames as GuideField.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {playerHardware,type Catalog} from '../frontend/src/player/formation';
import type {PilotAction} from '../frontend/src/pilot';
import {assemblyActive} from '../frontend/src/pilotHud';
import {trainingAim} from '../frontend/src/mobile/training';
import {Drill as Scenario,aimAt,structureTarget,championship,checkpoint,guideSetup,leagueGame,pilotFor} from '../frontend/src/player/guideMatch';
import {routeCue} from '../frontend/src/player/guideRoute';
import {isLeague,type Frame,type MatchEvent} from '../frontend/src/types';

// Headless driver for the rule/route checks only. Real browser tests use
// PlayerCockpit, including its actual movement, menus and sight locks.
class Drill extends Scenario{
  readonly keys=new Set<string>();
  dartOrder?:{dart_open:'fixed'}|{dart_fire:true};
  holding=0;
  trigger=false;
  menu=false;
  runeLock=false;
  stick:[number,number]=[0,0];
  private jump=0;
  input(code:string,down:boolean){
    if(!down){this.keys.delete(code);return;}
    this.keys.add(code);
    const s=this.scene;
    if((s==='drive'&&code==='KeyO')||(this.arrived&&(
      s==='exchange'&&code==='KeyI'||s==='command'&&code==='KeyI'||s==='sentry'&&code==='KeyY'
    )))this.menu=!this.menu;
    if(this.menu&&code===(s==='command'||s==='sentry'?'Digit2':'Digit1')){
      this.selected=true;this.menu=false;
    }
    if(!this.arrived)return;
    if(s==='command'&&code==='Space')this.command.attack();
    if(s==='command'&&code==='KeyL'&&this.selected){
      this.dartOrder={dart_open:'fixed'};this.selected=false;
    }else if(s==='command'&&code==='KeyL')this.dartOrder={dart_fire:true};
    if(this.waiting&&code==='Enter')this.operate=true;
    if(code==='KeyQ'&&s==='rune')this.runeLock=!this.runeLock;
    if(s==='jump'&&(code==='Space'||code==='KeyZ'))this.jump=code==='Space'?.25:.5;
    if(code==='MouseLeft'&&['duel','heavy','outpost','base','fit','rune'].includes(s))this.trigger=true;
  }
  step(f:Frame){
    const s=this.scene,r=pilotFor(f,s),enemy=f.robots.find(robot=>robot.id==='blue-3')!;
    const held=(key:string)=>this.keys.has(key);
    // Stay on the opening purchase card while the player explores the controls.
    const buying=s==='drive'&&!r.ammo;
    const spin=!buying&&(held('ShiftLeft')||held('ShiftRight')),boost=!buying&&held('KeyC');
    const forward=buying?0:this.stick[1]||Number(held('KeyW'))-Number(held('KeyS'));
    const right=buying||spin?0:this.stick[0]||Number(held('KeyD'))-Number(held('KeyA'));
    const scale=Math.max(1,Math.hypot(forward,right)),moving=!!(forward||right);
    const dx=(Math.cos(this.yaw)*forward-Math.sin(this.yaw)*right)/scale;
    const dy=(Math.sin(this.yaw)*forward+Math.cos(this.yaw)*right)/scale;
    const action:PilotAction={move:[dx,dy],aim:this.yaw,pitch:this.pitch,heading:buying?r.heading:this.yaw,fire:false};
    if(moving||boost)action.power=boost?200:r.power_limit;
    if(!moving&&!spin)action.brake=true;
    if(spin){
      delete action.heading;action.yaw_rate=held('KeyD')?-6:6;
      if(boost)action.yaw_boost=1;
    }else if(r.model_slot===305&&right)action.heading=Math.atan2(dy,dx)+(forward<0?Math.PI:0);
    if(!buying&&held('KeyX'))action.climb=1;
    const commander:object[]=[];
    const shoot=held('MouseLeft')||this.trigger;
    if(s==='drive'){
      if(!r.ammo&&this.selected&&f.teams.red.resources>=50)action.buy_ammo={amount:50,remote:false};
    }
    if(this.arrived)switch(s){
      case 'jump':
        if(this.jump){action.jump=this.jump;this.jump=0;}
        break;
      case 'rune':{
        const rune=f.runes.red;
        if(rune.status==='idle'){
          this.holding=held('KeyF')?this.holding+1:0;
          if(this.holding>=Math.round(2/f.dt))action.rune_start=true;
        }
        const target=rune.targets?.find((p:{lit:boolean})=>p.lit);
        if(target&&this.runeLock){
          action.rune_target={arm:target.arm,hit_deadline:rune.hit_deadline,pair_deadline:rune.pair_deadline,last_shot_time:r.last_shot_time};
          action.fire=shoot;
        }
        break;
      }
      case 'ore':action.pick_unit=held('KeyI');break;
      case 'exchange':
        if(this.selected){
          if(!assemblyActive(f.assemblies.red)&&f.assemblies.red.stage!=='complete')action.assembly=1;
          if(this.operate&&this.coreStep===2)action.assembly_insert=true;
          if(this.operate&&this.coreStep===6)action.assembly_confirm=true;
        }
        break;
      case 'fit':
        action.install_launcher=held('KeyJ');action.fire=shoot&&r.launcher==='fitted';break;
      case 'command':
        if(this.command.manual)this.command.steer(forward,right);
        if(this.dartOrder){
          commander.push({team:'red',slot:8,request_id:'guide-dart-'+f.tick,action:this.dartOrder});
          this.dartOrder=undefined;
        }
        break;
      case 'sentry':
        if(this.selected){action.posture='defense';action.posture_enhanced=false;}
        break;
      case 'duel':case 'heavy':case 'outpost':case 'base':{
        const point=s==='duel'||s==='heavy'?null:structureTarget(r,s==='base'?f.bases.blue:f.outposts.blue);
        if(held('MouseRight')){
          if(point)Object.assign(action,trainingAim(f,r,point));
          else if(s==='duel'||s==='heavy')Object.assign(action,aimAt(f,r,enemy));
          this.yaw=action.aim;this.pitch=action.pitch;
        }
        action.fire=shoot&&r.heat+(s==='heavy'?100:20)<=r.max_heat&&
          (s==='outpost'||s==='base'||(this.ticks>=6&&!f.projectiles.some(p=>p.source===r.id)));
        break;
      }
    }
    return this.drive(f,action,commander);
  }
  override observe(f:Frame){
    super.observe(f);
    if(!this.arrived)this.menu=false;
    const r=pilotFor(f,this.scene);
    if(f.events.some(e=>e.type==='shot'&&e.robot===r.id)||!r.ammo)this.trigger=false;
  }
}

const read=(file:string)=>readFileSync(new URL('../'+file,import.meta.url));
const info=JSON.parse(read('player/catalog.json').toString());
const hardware=info['drive/models'];
const catalog:Catalog={...info.health,...playerHardware(hardware),skins:hardware.builtin_skins};
const engine=new WebAssembly.Module(read('android/engine/target/wasm32-unknown-unknown/release/soul_mobile.wasm'));
const idle={op:'step',commands:{red:{},blue:{},player_drive:true,player_field:true,step_base_armor:true,player_pickup_lift:true,player_armor:'red'}};

function start(league:boolean){
  const wasm=new WebAssembly.Instance(engine).exports as {
    memory:WebAssembly.Memory;prepare:(size:number)=>number;execute:()=>number;
  };
  function execute(data:object):Frame{
    const bytes=Buffer.from(JSON.stringify(data)),start=wasm.prepare(bytes.length);
    new Uint8Array(wasm.memory.buffer,start,bytes.length).set(bytes);
    const size=wasm.execute(),address=wasm.prepare(size);
    const reply=JSON.parse(Buffer.from(wasm.memory.buffer,address,size).toString());
    if(reply.error)throw new Error(reply.error);
    return reply;
  }
  const frame=execute(guideSetup(catalog,league).init);
  assert.equal(isLeague(frame),league);
  return {frame,send:(data:object)=>Object.assign(frame,execute(data))};
}

function checkFollow(f:Frame,d:Drill,shot:MatchEvent|undefined){
  const {hit,path}=d;
  assert(shot&&hit&&path&&path.length>=3,'Missing muzzle, in-flight sample or hit for '+d.scene);
  assert.equal(shot.robot,pilotFor(f,d.scene).id);
  assert.equal(hit.source,shot.robot);
  assert.equal(hit.robot,'blue-3');
  assert(path.every(p=>p.length===3&&p.every(Number.isFinite)),'Invalid flight coordinates');
  const world=(e:MatchEvent)=>[e.x!-f.court.width/2,e.z!,e.y!-f.court.height/2];
  assert.deepEqual(path[0],world(shot));
  assert.deepEqual(path.at(-1),world(hit));
  assert.notDeepEqual(path[0],path.at(-1));
}

function play(league:boolean){
  const code=league?'RMUL':'RMUC',scenes=league?leagueGame:championship;
  const {frame:f,send}=start(league);
  const poses=()=>f.robots.map(r=>[r.id,r.x,r.y,r.z]);
  const follows:string[]=[];
  assert.equal(scenes.length,league?6:16);
  for(const s of scenes){
    const label=code+' '+s,before=poses();
    send(checkpoint(f,s));
    if(s==='drive'){
      for(let n=0;n<8;n++)send(idle);
    }else assert.deepEqual(poses(),before,label+' changed robot positions during handoff');

    const d=new Drill(s,f),pilot=()=>pilotFor(f,s);
    if(s==='league'){
      assert(!d.arrived,'The shooting drills must leave the driver outside the centre');
      assert.equal(f.zones.central.owner,null);
      assert.equal(f.zones.central.progress,0);
    }
    const status=()=>label+' @ '+pilot().x.toFixed(2)+', '+pilot().y.toFixed(2)+' m';
    const key=(k:string,on=true)=>{if(d.keys.has(k)!==on)d.input(k,on);};
    const tap=(k:string)=>{key(k);key(k,false);};
    let shot:MatchEvent|undefined;
    function step(){
      send(d.step(f));
      d.observe(f);
      const card=s==='point'?'blue_central':s==='fortress'?'blue_fortress':s==='league'?'central':null;
      if(card)assert.equal(d.arrived,f.zones[card].occupants?.includes(pilot().id),status()+' card mismatch');
      shot=f.events.find(e=>e.type==='shot'&&e.robot===pilot().id)??shot;
      if(!d.done&&f.status==='finished')throw new Error(status()+' ended early, winner '+f.winner);
    }
    function wait(n:number){
      for(let i=0;i<n&&!d.done;i++)step();
    }
    function faceMarker(){
      const cue=routeCue(d,f);
      assert(cue,status()+' missing route marker');
      d.yaw=Math.atan2(cue.next[1]-pilot().y,cue.next[0]-pilot().x);
      return cue;
    }

    if(s==='drive'){
      tap('KeyO');tap('Digit1');
      for(let i=0;!pilot().ammo&&i<40;i++)step();
      assert(pilot().ammo>0,label+' did not buy ammo');
    }
    for(let i=0;!d.arrived&&i<560;i++){
      const cue=faceMarker();
      key('KeyW');key('KeyX',cue.stairs);key('KeyC',s==='drive'||s==='fortress');
      step();
    }
    assert(d.arrived,status()+' failed to reach '+d.goal(f).label);
    for(const k of d.keys)key(k,false);
    switch(s){
      case 'spin':key('ShiftLeft');break;
      case 'climb':
        d.yaw=Math.PI/2;wait(16);
        key('KeyW');key('KeyX');break;
      case 'jump':
        d.yaw=0;wait(14);
        tap('Space');wait(25);assert(!d.done,'A short hop cannot pass');
        tap('KeyZ');wait(25);assert(!d.done,'Jumping in place cannot pass');
        key('KeyW');
        for(let i=0;i<60&&pilot().x-d.goal(f).x<.65;i++)step();
        tap('KeyZ');break;
      case 'rune':{
        const hub=f.court.rune!,g=d.goal(f),r=pilot();
        assert(hub.axis_yaw!==undefined&&hub.face_offset_m!==undefined);
        const a=hub.axis_yaw;
        assert(Math.abs((hub.x-g.x)*Math.sin(a)-(hub.y-g.y)*Math.cos(a))<1e-8);
        assert((hub.x-g.x)*Math.cos(a)+(hub.y-g.y)*Math.sin(a)>hub.face_offset_m);
        // Turn the player's camera towards the front face before enabling Q.
        d.yaw=a;
        d.pitch=Math.atan2(hub.z-r.z-r.muzzle_height_m!,Math.hypot(hub.x-r.x,hub.y-r.y)-hub.face_offset_m);
        tap('KeyQ');key('KeyF');key('MouseLeft');break;
      }
      case 'ore':key('KeyI');break;
      case 'exchange':tap('KeyI');tap('Digit1');break;
      case 'command':{
        const hp=f.outposts.blue.hp;
        wait(10);
        assert(pilot().drones!.every(drone=>drone.state==='docked'));
        tap('Space');assert(d.command.manual);
        key('KeyW');
        for(let i=0;i<270&&!d.command.canAttack;i++)step();
        key('KeyW',false);
        assert.equal(d.commandCamera?.kind,'drone');
        assert(d.command.canAttack&&d.command.manual);
        tap('Space');step();
        assert.equal(d.commandCamera?.kind,'strike');
        for(let i=0;i<400&&!d.command.strike;i++)step();
        assert(d.command.strike?.valid&&d.command.strike.target==='outpost');
        assert.equal(hp-f.outposts.blue.hp,d.command.strike.damage);
        wait(30);
        assert.equal(d.command.stage,'dart');assert.equal(d.commandCamera,undefined);
        tap('KeyI');tap('Digit2');tap('KeyL');step();
        assert.equal(f.darts!.red.target,'fixed');
        assert.equal(f.darts!.red.phase,'opening');
        for(let i=0;i<160&&f.darts!.red.phase==='opening';i++)step();
        assert.equal(f.darts!.red.phase,'open');
        assert.equal(f.darts!.red.flights.length,0);
        tap('KeyL');step();
        assert.equal(f.darts!.red.flights.length,1);
        assert.equal(f.darts!.red.remaining,3);
        assert.deepEqual(d.command.camera,{kind:'dart',index:0,yaw:0,released:true});
        wait(80);
        assert(d.command.dart?.type==='dart_hit'||d.command.dart?.type==='dart_miss');
        console.log('UC command',d.command.strike.damage,'HP',d.command.dart.type,d.command.dart.damage??0,'HP');
        break;
      }
      case 'sentry':tap('KeyY');tap('Digit2');break;
      case 'fit':key('KeyJ');key('MouseLeft');break;
      case 'duel':case 'heavy':case 'outpost':case 'base':
        key('MouseRight');wait(20);key('MouseLeft');break;
    }
    for(let i=0;!d.done&&i<405;i++){
      if(s==='climb')faceMarker();
      if(s==='exchange'&&d.waiting)tap('Enter');
      step();
      if(s==='rune'&&f.runes.red.hit_count<5)assert(!d.done,'Partial progress cannot unlock the climb');
    }
    assert(d.done,status()+' action incomplete');
    if(s==='rune'){
      const hub=f.court.rune!,r=pilot(),a=hub.axis_yaw!;
      assert(Math.abs((hub.x-r.x)*Math.sin(a)-(hub.y-r.y)*Math.cos(a))<.15,'Stopped off the rotor axis');
      assert(f.events.some(e=>e.type==='rune_activated'&&e.team==='red'&&e.hit_count===5),'Missing full rune activation');
    }
    if(s==='climb')assert(f.events.some(e=>e.type==='terrain_buff'&&e.kind==='road'&&e.robot===pilot().id));
    if(s==='jump')assert(d.airborne&&pilot().grounded,status()+' missing takeoff or landing');
    if(s==='duel'||s==='heavy'){
      checkFollow(f,d,shot);
      follows.push(s);
    }
    console.log(status(),f.time.toFixed(2)+' s',d.path?'flight samples '+d.path.length:'');
  }
  assert.deepEqual(follows,['duel','heavy']);
  assert.equal(f.status,'finished');
  assert.equal(f.winner,'red');
  console.log(code,'PASS',scenes.length,'stages, winner',f.winner,f.reason);
}

// Deliberate input mistakes in a separate live match so the nominal run
// always sees the same clock, origin and projectile history.
function recovery(league:boolean){
  const {frame:f,send}=start(league);
  send(checkpoint(f,'drive'));
  for(let n=0;n<8;n++)send(idle);
  const d=new Drill('drive',f);
  const advance=(drill:Drill,n=1)=>{
    for(let i=0;i<n&&!drill.done;i++){
      send(drill.step(f));drill.observe(f);
    }
  };
  // Exercise the cockpit entry point directly with a full-power move.
  const aim=d.yaw+Math.PI/2;
  for(let i=0;i<35;i++){
    send(d.drive(f,{move:[Math.cos(aim),Math.sin(aim)],aim,pitch:d.pitch,power:200,fire:false}));
    d.observe(f);
  }
  const driver=pilotFor(f,'drive');
  assert(!d.boosted&&!driver.ammo);
  assert(Math.hypot(driver.x-d.origin.x,driver.y-d.origin.y)<.1,'Moved off the purchase card');
  d.input('KeyO',true);d.input('Digit1',true);
  for(let n=0;n<4&&!pilotFor(f,'drive').ammo;n++)advance(d);
  assert(pilotFor(f,'drive').ammo>0,'Failed purchase after premature movement');
  if(league)return;

  function approach(drill:Drill,climb=false){
    const reverse=drill.retryClimb;
    drill.input('KeyW',!reverse);drill.input('KeyS',reverse);
    for(let i=0;i<240&&!(climb?drill.done:drill.arrived);i++){
      const marker=routeCue(drill,f),r=pilotFor(f,drill.scene);
      assert(marker);
      drill.yaw=Math.atan2(marker.next[1]-r.y,marker.next[0]-r.x);
      if(reverse)drill.yaw+=Math.PI;
      advance(drill);
    }
    drill.input('KeyW',false);drill.input('KeyS',false);
    assert(climb?drill.done:drill.arrived,'Failed approach during '+drill.scene);
  }

  send(checkpoint(f,'climb'));
  const road=new Drill('climb',f);
  approach(road);road.yaw=Math.PI/2;advance(road,16);
  road.yaw-=.27;road.input('KeyW',true);road.input('KeyX',true);
  for(let n=0;n<90&&!road.retryClimb&&!road.done;n++)advance(road);
  assert(road.retryClimb&&!road.arrived&&!road.done,'Missed road should show the run-up marker');
  road.input('KeyX',false);approach(road);
  road.yaw=Math.PI/2;advance(road,16);
  road.input('KeyX',true);approach(road,true);

  send(checkpoint(f,'ore'));
  const dock=new Drill('ore',f);
  approach(dock);advance(dock,10);
  assert(dock.docking);
  const r=pilotFor(f,'ore'),g=dock.goal(f);
  dock.yaw=Math.atan2(r.y-g.y,r.x-g.x);
  dock.input('KeyW',true);advance(dock);
  assert(!dock.docking,'Outward input must release docking');
  advance(dock,15);
  assert(!dock.arrived);
  approach(dock);dock.input('KeyI',true);advance(dock,180);
  assert(dock.done,'Unable to pick up ore after re-approaching');
}

const mode=process.argv[2];
assert(!mode||mode==='UC'||mode==='UL','Usage: bun scripts/guide_match_smoke.ts [UC|UL]');
for(const league of [false,true]){
  if(mode&&mode!==(league?'UL':'UC'))continue;
  recovery(league);
  console.log(league?'RMUL':'RMUC','PASS recovery');
  play(league);
}
