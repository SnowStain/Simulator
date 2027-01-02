import {lowArc} from '../lowArc';
import {Mission,stations,refillPost,type TeamOrder} from './missions';
import {ammoPrices,disengageWait,inSupply} from '../pilotHud';
import {Navigator,rm26,course,xy,type Point} from './routes';
import {combatSpin,Defense} from './defense';
import {robotFaces,sightBlocked,shortest} from '../aiming';
import {isLeague,RMUL_MAP,SEASON_MAPS,type Frame,type Robot,type TeamId,type Metadata} from '../types';
import type {Catalog} from '../player/formation';
import type {Formation} from '../player/transport';
import {defaultDifficulty,difficultyVersion} from '../player/aiDifficulty';

export function trainingSetup(plan:Formation,catalog:Catalog){
  const {season,team,slot,lineup}=plan;
  function seats(side:TeamId){
    return catalog.seasons[season].slots.filter(n=>plan.modes[side][n]!=='off')
      .map(n=>({slot:n,model:(team===side?lineup:plan.opponent_lineup)[n]}));
  }
  function skins(selected:Formation['red_skins']){
    return Object.fromEntries(catalog.skins.filter(s=>selected[s.base_model]===s.id).map(s=>[s.base_model,s]));
  }
  const lineups={red:seats('red'),blue:seats('blue')};
  const map=plan.map??SEASON_MAPS[season],seed=42,duration=catalog.duration;
  const sentry_modes={red:'automatic',blue:'automatic',[team]:plan.sentry_mode??'automatic'} as const;
  const metadata:Metadata={seed,map,duration,season,lineups,sentry_modes,driver:{season,team,slot,lineup,
    spectate:plan.spectate,players:plan.spectate?[]:[{team,slot,model:lineup[slot],name:'本地玩家',crew:plan.crew}]},
    skins:{red:skins(plan.red_skins),blue:skins(plan.blue_skins)},
    teams:{red:{name:'ARTINX',mode:'robot',version:catalog.version},blue:{name:'BRTINX',mode:'robot',version:catalog.version}}};
  if(map===SEASON_MAPS['2027']||map===RMUL_MAP)metadata.armor_style=plan.armor_style??'classic';
  const difficulty=map===SEASON_MAPS['2027']&&!plan.test_drive?{ai_difficulty:plan.ai_difficulty??defaultDifficulty}:{};
  if(difficulty.ai_difficulty){
    metadata.ai_difficulty=difficulty.ai_difficulty;
    metadata.ai_difficulty_version=difficultyVersion;
  }
  const detailed_mechanisms=plan.detailed_mechanisms===true;
  return {metadata:{...metadata,detailed_mechanisms},init:{op:'init',map,seed,duration,lineups,sentry_modes,...difficulty,detailed_mechanisms,skins:metadata.skins,...(plan.rmul_series?{rmul_series:plan.rmul_series}:{})}};
}

function trainingSpeed(frame:Frame,r:Robot){
  return r.role==='hero'?(r.deployed?16.5:12):
    frame.robot_models?.[r.model_slot??r.slot]?.muzzle_speed_mps??(r.role==='heavy'?15.6:25);
}
export function trainingAim(frame:Frame,r:Robot,point:number[]){
  return lowArc(trainingSpeed(frame,r),r,point);
}

// Offline physics bypasses the native Pilot. Keep the same observation reset,
// mount timing and trigger gate without changing the trigger binding.
export class LocalPlateTrack {
  private id='';
  private time=0;
  private motion:number[]=[];
  private previous?:number;
  private planned?:number;
  reset(){this.id='';this.previous=undefined;this.planned=undefined;}
  sample(frame:Frame,r:Robot,id:string,p:number[],muzzle?:[number,number,number],observedFace?:number){
    const target=frame.robots.find(t=>t.id===id);
    const measured=target?[target.vx,target.vy,target.vz,target.angular_velocity?.[2]??0]:[0,0,0,0];
    const dt=frame.time-this.time;
    if(this.id!==id||dt<0||dt>.100001){
      this.previous=undefined;
      this.planned=undefined;
      this.motion=measured;
    }else if(dt>0){
      const gain=1-Math.exp(-dt/.05);
      this.motion=this.motion.map((v,i)=>v+gain*(measured[i]-v));
    }
    this.time=frame.time;this.id=id;
    const [vx,vy,vz,w]=this.motion,x=target?.x??p[0],y=target?.y??p[1];
    const speed=trainingSpeed(frame,r),d=Math.hypot(p[0]-r.x,p[1]-r.y);
    const balanceHead=r.model_slot===305||r.model_slot===2771;
    const delay=balanceHead?0:.05;
    const timing={flight:d/speed,reachable:false};
    // Match native PlateTrack. The visible observation anchors the vehicle,
    // while the planned face can still be on its way around the chassis.
    const phase=(normal:number,flight:number)=>{
      const t=flight+delay,bearing=Math.atan2(r.y-y-vy*t,r.x-x-vx*t);
      return shortest(bearing,normal+w*t)*Math.sign(w)*180/Math.PI;
    };
    let normal:number|undefined;
    const layout=target&&Math.abs(w)>2?robotFaces(target,[r.x,r.y,r.z]):[];
    if(layout.length){
      const t=timing.flight+delay;
      lowArc(speed,r,[x+vx*t,y+vy*t,p[2]+vz*t],timing);
      const bearing=(f:typeof layout[number])=>Math.atan2(f.normal[1],f.normal[0]);
      const bias=this.planned===undefined?25:27.5;
      const cost=(f:typeof layout[number])=>Math.abs(phase(bearing(f),timing.flight)+bias)-(this.planned===f.face?5:0);
      const best=layout.sort((a,b)=>cost(a)-cost(b)||a.face-b.face)[0];
      this.planned=best.face;
      normal=bearing(best);
      const observed=layout.find(f=>f.face===observedFace);
      p=observed?best.point.map((v,i)=>v+p[i]-observed.point[i]):best.point;
    }else this.planned=undefined;
    let aim=r.aim,pitch=r.pitch,window=true;
    for(let i=0;i<4;i++){
      const flight=timing.flight,t=flight+delay,c=Math.cos(w*t),s=Math.sin(w*t);
      const point=[x+vx*t+c*(p[0]-x)-s*(p[1]-y),y+vy*t+s*(p[0]-x)+c*(p[1]-y),p[2]+vz*t];
      const arc=lowArc(speed,r,point,timing);
      aim=Math.atan2(point[1]-r.y-r.vy*timing.flight,point[0]-r.x-r.vx*timing.flight);
      if(r.model_slot===2711||balanceHead)aim=arc.aim;
      pitch=arc.pitch;
      if(normal!==undefined){
        const angle=phase(normal,timing.flight);
        window=angle>=-55&&angle<20&&(!muzzle||!sightBlocked(frame.court,muzzle,point as [number,number,number],0));
      }
      if(!timing.reachable||Math.abs(timing.flight-flight)<.001)break;
    }
    const tolerance=(d>2?2:3)*Math.PI/180;
    const diff=(v:number)=>Math.abs(Math.atan2(Math.sin(v),Math.cos(v)));
    const ready=window&&timing.reachable&&this.previous!==undefined&&diff(this.previous-aim)<2*tolerance&&diff(this.previous-r.aim)<tolerance;
    this.previous=timing.reachable?aim:undefined;
    return {aim:timing.reachable?aim:r.aim,pitch:timing.reachable?pitch:r.pitch,ready,plannedFace:this.planned,range:balanceHead?d:undefined};
  }
}

const {local,remote}=ammoPrices(null,'2027','17mm');
function infantrySupply(f:Frame,r:Robot,mission:Mission,urgent:boolean){
  if(r.weak||r.pending_ammo?.length||r.ammo>=30){
    mission.refillSince=undefined;
    return {};
  }
  const team=f.teams[r.team],left=local.cap-(team.purchased_17??0);
  if(left<local.batch||team.resources<local.cost){
    mission.refillSince=undefined;
    return {};
  }
  const reserve=urgent?0:(local.cap-2*remote.batch)*Math.max(0,f.remaining-60)/Math.max(1,f.duration-60);
  const partner=f.robots.find(m=>m.team===r.team&&m.role==='infantry'&&m.slot!==r.slot&&!m.red_card
    &&m.ammo<30&&!m.pending_ammo?.length);
  const share=Math.floor(left/(2*local.batch))*local.batch;
  const emergency=Math.ceil((30-r.ammo)/local.batch)*local.batch;
  const available=Math.min(Math.max(left-reserve,emergency),partner?Math.max(left-30,share,local.batch):left);
  if(inSupply(r,f)){
    mission.refillSince=undefined;
    const recover=!isLeague(f)&&r.ammo===0&&r.last_raw_zones?.some(z=>z===r.team+'_supply'||z.endsWith('_outpost'));
    if(partner&&Math.min(available,team.resources)<2*remote.batch
      &&(partner.slot<r.slot)===(f.tick%4===0))return {recover};
    const load=f.remaining<30?40:remote.batch;
    const amount=local.batch*Math.min(Math.floor(Math.min(available,load-r.ammo)/local.batch),Math.floor(team.resources/local.cost));
    return {buy_ammo:{amount,remote:false},recover};
  }
  if(f.remaining<=10||(f.remaining<=30&&r.ammo>8))return {};
  mission.refillSince??=f.time;
  if((urgent||f.time-mission.refillSince>=18)&&r.ammo<=8&&!disengageWait(f,r)&&available>=remote.batch&&team.resources>=remote.cost+(urgent?0:150)
      &&!refillPost(f,r,6))
    return {buy_ammo:{amount:remote.batch,remote:true}};
  return {recover:true};
}

// Local training runs in the Android client, with one mission per AI seat.
export function trainingBot(frame:Frame,r:Robot,memory:Map<string,Mission>,runeGoal?:Point,command?:TeamOrder){
  if(!r.alive||r.red_card){
    if(r.role==='sentry'&&!r.red_card){
      const saved=memory.get(r.id);
      if(saved){saved.patrol.interrupt();saved.defense=new Defense();saved.healing=false;}
    }
    else memory.delete(r.id);
    if(!r.red_card&&command?.job==='revive_paid')return {revive:true};
    if(!r.red_card&&command?.job==='revive_confirm')return {confirm_revive:true};
    return {};
  }
  if(r.role==='aerial')return {};
  if(!memory.has(r.id))memory.set(r.id,new Mission());
  const infantry=r.role==='infantry';
  const mission=memory.get(r.id)!,defense=mission.defense;
  const reserve=command?.job==='fortress'||r.role==='sentry'?command?.reserve??0:0;
  const artillery=command?.job==='artillery';
  const suppress=command?.job==='suppress';
  const pressing=suppress&&r.ammo>0&&!inSupply(r,frame);
  const escort=command?.job==='escort'||command?.job==='disrupt';
  const finishing=command?.job==='siege'&&r.ammo>0&&r.last_raw_zones?.includes(r.team==='red'?'blue_base':'red_base');
  const committed=finishing||command&&stations.has(command.job)&&r.ammo>8&&mission.refillSince===undefined
    &&(r.role==='sentry'||!inSupply(r,frame));
  const deferred=command?.save_for_heavy||command?.defer_reload||!!command?.refill_at;
  if(escort||suppress||deferred)mission.refillSince=undefined;
  const supply=infantry&&!deferred&&!reserve&&!escort&&!committed&&!pressing?infantrySupply(frame,r,mission,
    suppress||['push','capture','breach','base','recover_post','intercept','siege','raid'].includes(command?.job??'')):{};
  mission.healing=!suppress&&r.hp<r.max_hp*(mission.healing ? .78 : r.role==='heavy' ? .30 : .29);
  // Leave immediately when empty. An unclaimed grant is usable now, a
  // future grant only if it arrives before the final whistle.
  let collect=false;
  if(r.role==='sentry'&&!reserve&&r.ammo<45&&!isLeague(frame)){
    const interval=frame.rulebook_rules.sentry.supply_grant.interval_s;
    const next=((r.supply_grants_taken??0)+1)*interval;
    collect=r.ammo===0?next<frame.duration:!pressing&&!escort&&!committed&&next<=frame.time;
  }
  const heavy=ammoPrices(null,'2027','42mm');
  const stock=r.role==='heavy'?heavy.local.cap-(frame.teams[r.team].purchased_42??0):0;
  const assault=!isLeague(frame)&&['siege','demolish','suppress'].includes(command?.job??'');
  const reload=!artillery&&stock>0&&r.ammo<(isLeague(frame)?3:assault&&inSupply(r,frame)?12:6)&&!r.pending_ammo?.length&&frame.teams[r.team].resources>=heavy.local.cost;
  const localHeavy=reload&&inSupply(r,frame);
  const remoteHeavy=reload&&!localHeavy&&!command?.refill_at&&stock>=heavy.remote.batch&&frame.teams[r.team].resources>=heavy.remote.cost
    &&!disengageWait(frame,r)&&!refillPost(frame,r,6);
  const recovering=mission.healing||collect||!!supply.recover||reload&&!remoteHeavy&&!pressing&&(!assault||!r.ammo)&&(r.ammo<3||localHeavy);
  // Stop outside the portal if the assigned gun is already exposed. Never
  // unfold inside a tunnel, or stop there on a team report alone.
  const onGun=suppress&&!recovering&&r.role!=='heavy'&&!(r.role==='sentry'&&r.commander_marker)
    &&!(runeGoal&&frame.runes?.[r.team]?.status==='activating')
    &&!mission.nav.crossing&&r.grounded&&!r.weak&&r.ammo>0&&(r.transform_progress??0)<=1e-8
    &&command.focus&&command.plates?.[command.focus]&&command.visible.includes(command.focus)
    &&frame.robots.some(t=>t.id===command.focus&&t.alive&&!t.invulnerable&&Math.hypot(t.x-r.x,t.y-r.y)<=5);
  if(onGun){
    mission.nav=new Navigator();
    mission.job='suppress';
    mission.goal=xy(r);
  }
  const motion=onGun?{move:[0,0] as Point,brake:true}:mission.decide(frame,r,recovering,runeGoal,command);
  const order=supply.buy_ammo?{buy_ammo:supply.buy_ammo}:
    localHeavy?{buy_ammo:{remote:false,amount:Math.min(20,stock,Math.floor(frame.teams[r.team].resources/heavy.local.cost))}}:
    remoteHeavy?{buy_ammo:{remote:true}}:{};
  if(mission.servicing)return motion;
  if(r.dual_launcher&&mission.nav.crossing&&'heading' in motion&&typeof motion.heading==='number')
    return {...motion,...order,track_launcher:false,fire:false};
  // A command is held for two physics frames. Explicitly clear the trigger
  // even without a target, including the first fold and final unfolding tick.
  if((rm26(r)||r.transform_allowed)&&('transform' in motion||(r.transform_progress??0)>0)){
    defense.stopSearch();
    const aim='heading' in motion?motion.heading??r.heading:r.heading;
    const moving=r.role==='sentry'&&frame.time>=(r.posture_ready_at??0);
    return {transform:false,...motion,aim,pitch:0,fire:false,...(moving?{posture:'move',posture_enhanced:false}:{})};
  }
  // The worker receives only this robot's Hik measurements from physics.
  const plates=command?.plates;
  const enemies=frame.robots.filter(t=>t.team!==r.team&&t.alive&&!t.invulnerable&&t.role!=='aerial'&&command?.visible.includes(t.id));
  const distance=(t:Robot)=>Math.hypot(t.x-r.x,t.y-r.y);
  const visible=enemies.find(t=>t.id===command?.fire_target&&distance(t)<12&&plates?.[t.id]);
  const free=!mission.nav.crossing&&!mission.nav.committed(frame.time)&&!r.tipped&&!r.self_righting&&!r.weak&&!('jump' in motion)
    &&!('climb' in motion)&&!('transform' in motion)&&(r.transform_progress??0)<=1e-8;
  if(free&&mission.goal){
    const urgent=recovering||['recover_post','base','regroup','intercept','escort','disrupt','suppress'].includes(mission.job);
    const sprint=['capture','push','breach','raid','siege','cover','bypass','open'].includes(mission.job);
    const energy=urgent?60:sprint?180:750;
    if(Math.hypot(r.x-mission.goal[0],r.y-mission.goal[1])>1&&Math.hypot(...motion.move)>.35
        &&(r.supercap_energy_j??0)>energy)Object.assign(motion,{power:200});
    else if('power' in motion)Reflect.deleteProperty(motion,'power');
  }
  // The shared artillery controller owns the launcher and trigger. Never
  // turn a hull to follow a passing robot or spin while it settles.
  if(artillery)return {...motion,fire:false};
  const tracking=!!r.dual_launcher&&!!visible&&r.ammo>0;
  const anchored=mission.goal&&['fortress','open','breach'].includes(mission.job)
    &&Math.hypot(r.x-mission.goal[0],r.y-mission.goal[1])<.65&&(!visible||distance(visible)>2.1);
  const balance=r.model_slot===305||r.model_slot===2735;
  const duel=()=>{
    const returning=mission.goal&&['intercept','recover_post'].includes(mission.job)
      &&(r.team==='red'?r.x-mission.goal[0]:mission.goal[0]-r.x)>1;
    const rendezvous=returning||['base','siege','raid','open','regroup','rally','escort','disrupt','suppress','cover','hold','rune'].includes(mission.job);
    const reach=mission.job==='siege'&&command?.fire_target?.endsWith('_base')&&!plates?.[command.fire_target] ? .3 : 1;
    if(recovering||r.hp<.29*r.max_hp||rendezvous&&mission.goal&&Math.hypot(r.x-mission.goal[0],r.y-mission.goal[1])>reach){
      const [x,y]=motion.move;
      return Math.hypot(x,y)>.01?{heading:Math.atan2(y,x)}:{};
    }
    if(!visible||distance(visible)>9.5||!(r.ammo+reserve))return {};
    mission.nav=new Navigator();
    const beyond=mission.goal&&stations.has(mission.job)&&(r.team==='red'?visible.x>mission.goal[0]:visible.x<mission.goal[0]);
    if(!anchored&&!rendezvous&&!beyond&&visible.id===command?.pursue&&distance(visible)>2.4){
      const x=(visible.x-r.x)/distance(visible),y=(visible.y-r.y)/distance(visible);
      const end:Point=[r.x+x,r.y+y],graph=course(frame,r);
      if(graph.cost(xy(r),end)<45&&graph.clear(xy(r),end))
        return {heading:Math.atan2(y,x),move:[.8*x,.8*y] as Point,brake:false,...((r.supercap_energy_j??0)>250?{power:200}:{})};
    }
    return {move:[0,0] as Point,heading:undefined,...combatSpin(frame,r,true)};
  };
  const advancing=stations.has(mission.job)&&(!visible||distance(visible)>2.1);
  const heavyTravel=r.role==='heavy'&&(r.launcher!=='installed'||!visible||recovering);
  const react=free&&!suppress&&!balance&&!anchored&&!advancing&&!heavyTravel;
  const reaction=react?defense.react(frame,r,motion.move,recovering?undefined:visible,tracking):free&&balance?duel():{};
  if(!react)defense.dueling=false;
  if(defense.dueling&&mission.nav.path.length)mission.nav=new Navigator();
  const assigned=command?.fire_target;
  if(free&&!recovering&&!suppress&&!artillery&&assigned&&(assigned==='blue_outpost'||assigned==='red_outpost')
      &&plates?.[assigned]&&(infantry||r.role==='sentry'||r.launcher==='installed')){
    const plate=plates[assigned];
    const {aim,pitch}=trainingAim(frame,r,plate.point);
    const heavyGun=r.role==='heavy';
    return {...motion,...order,aim,pitch,plate_lock:{id:plate.id,face:plate.face},
      ...(heavyGun?{track_launcher:true}:{}),
      fire:r.ammo>(heavyGun?0:18)&&!r.overheated&&r.heat+(heavyGun?100:20)<=r.max_heat
        &&Math.abs(shortest(aim,r.aim))<.04&&Math.abs(pitch-r.pitch)<.035};
  }
  if(free&&!visible&&!recovering&&command&&(mission.job==='raid'||mission.job==='siege'||mission.job==='cover'||mission.job==='open')){
    const other=r.team==='red'?'blue':'red',base=frame.bases[other],post=frame.positions![other+'_outpost'];
    if((post.controller!==other||post.control!=='full')&&base.hp>0&&Math.hypot(r.x-base.x,r.y-base.y)<=(infantry?9:12)
      &&(infantry||r.role==='heavy'&&r.launcher==='installed')){
      const plate=command.fire_target===other+'_base'?plates?.[other+'_base']:undefined;
      if(plate){
        const {aim,pitch}=trainingAim(frame,r,plate.point);
        const burst=!infantry&&r.grounded&&!base.armor_open&&plate.face>=3&&mission.openingBurst(frame.time)
          &&post.zones.some(z=>r.last_raw_zones?.includes(z));
        const stance=burst?{move:[0,0] as Point,heading:r.heading,brake:true}:motion;
        const siegeGun=!infantry&&mission.job==='siege';
        const onCard=siegeGun&&r.last_raw_zones?.includes(other+'_base');
        const settling=onCard&&base.armor_open;
        const speed=Math.hypot(r.vx,r.vy);
        const hold=siegeGun&&!onCard&&r.ammo<=4&&(speed>.35||!!mission.nav.crossing)
          &&frame.remaining>8&&base.hp>400;
        return {...stance,...order,aim,pitch,...(r.dual_launcher?{track_launcher:true}:{}),
          plate_lock:{id:plate.id,face:plate.face},fire:!hold&&r.ammo>0&&!r.overheated&&r.heat+(infantry?20:100)<=r.max_heat
          &&(!settling||speed<=.25)&&Math.abs(shortest(aim,r.aim))<(settling?.025:.04)
          &&Math.abs(pitch-r.pitch)<(settling?.02:.035)};
      }
    }
  }
  if(free&&!visible&&command?.watch&&!recovering){
    defense.stopSearch();
    const dx=command.watch[0]-r.x,dy=command.watch[1]-r.y;
    const search=suppress?{pitch:Math.max(-.25,Math.min(0,Math.atan2(-r.z,Math.hypot(dx,dy))))}:{};
    return {...motion,...order,...reaction,...search,aim:Math.atan2(dy,dx),fire:false};
  }
  if(free&&r.role==='sentry'&&!visible)return {...motion,...order,...reaction,...defense.sweep(r,frame.time)};
  defense.stopSearch();
  const plate=visible&&plates?.[visible.id];
  if(!plate||r.role==='heavy'&&r.launcher!=='installed'&&!(isLeague(frame)&&r.launcher==='fitted'))
    return {...motion,...order,...reaction,fire:false};
  const {aim,pitch}=trainingAim(frame,r,plate.point);
  let paced=true;
  if(infantry&&frame.remaining>=30&&!(suppress&&visible?.id===command?.focus)){
    const seats=frame.robots.filter(m=>m.team===r.team&&m.role==='infantry'&&!m.red_card).length;
    const rounds=r.ammo+reserve+(local.cap-(frame.teams[r.team].purchased_17??0))/seats;
    const interval=Math.max(r.ammo+reserve<=15?1.2:0,.65*Math.min(3,frame.remaining/Math.max(1,rounds)));
    paced=frame.time-(r.last_shot_time??-1e9)>=Math.min(command?.crossfire_interval??interval,interval);
  }
  const heatCost=isLeague(frame)&&r.launcher==='fitted'||r.posture==='attack'&&r.posture_enhanced?0:r.role==='heavy'?100:20;
  return {...motion,...order,aim,pitch,plate_lock:{id:plate.id,face:plate.face},
    ...(tracking?{track_launcher:true}:{}),
    fire:!!visible&&paced&&!r.weak&&r.ammo+reserve>0&&r.heat+heatCost<=r.max_heat&&!r.overheated&&!('transform' in motion)&&!('jump' in motion),...reaction};
}
