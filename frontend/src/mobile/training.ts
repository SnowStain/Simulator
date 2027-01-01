import {lowArc} from '../lowArc';
import {Mission,type TeamOrder} from './missions';
import {ammoPrices,disengageWait,inSupply,respawnClock,reviveCostFor,reviveWait} from '../pilotHud';
import {Navigator,rm26,type Point} from './routes';
import {Defense} from './defense';
import {robotFaces,robotPlate,sightBlocked,shortest} from '../aiming';
import {isLeague,RMUL_MAP,SEASON_MAPS,type Frame,type Robot,type TeamId,type Metadata} from '../types';
import type {Catalog} from '../player/formation';
import type {Formation} from '../player/transport';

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
  const detailed_mechanisms=plan.detailed_mechanisms===true;
  return {metadata:{...metadata,detailed_mechanisms},init:{op:'init',map,seed,duration,lineups,sentry_modes,detailed_mechanisms,skins:metadata.skins,...(plan.rmul_series?{rmul_series:plan.rmul_series}:{})}};
}

function trainingSpeed(frame:Frame,r:Robot){
  return r.role==='hero'?(r.deployed?16.5:12):
    frame.robot_models?.[r.model_slot??r.slot]?.muzzle_speed_mps??(r.role==='heavy'?15.6:25);
}
export function trainingAim(frame:Frame,r:Robot,point:number[]){
  return lowArc(trainingSpeed(frame,r),r,point);
}

// Offline physics bypasses the native Pilot. Keep the same observation reset,
// 50 ms command delay and Shooter gate without changing the trigger binding.
export class LocalPlateTrack {
  private id='';
  private time=0;
  private motion:number[]=[];
  private previous?:number;
  private planned?:number;
  reset(){this.id='';this.previous=undefined;this.planned=undefined;}
  sample(frame:Frame,r:Robot,id:string,p:number[],muzzle?:[number,number,number]){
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
    const timing={flight:d/speed,reachable:false};
    // Match native PlateTrack. The visible observation anchors the vehicle,
    // while the planned face can still be on its way around the chassis.
    const phase=(normal:number,flight:number)=>{
      const t=flight+.05,bearing=Math.atan2(r.y-y-vy*t,r.x-x-vx*t);
      return shortest(bearing,normal+w*t)*Math.sign(w)*180/Math.PI;
    };
    let normal:number|undefined;
    const layout=target&&Math.abs(w)>2?robotFaces(target,[r.x,r.y,r.z]):[];
    if(layout.length){
      const t=timing.flight+.05;
      lowArc(speed,r,[x+vx*t,y+vy*t,p[2]+vz*t],timing);
      const bearing=(f:typeof layout[number])=>Math.atan2(f.normal[1],f.normal[0]);
      const bias=this.planned===undefined?25:27.5;
      const cost=(f:typeof layout[number])=>Math.abs(phase(bearing(f),timing.flight)+bias)-(this.planned===f.face?5:0);
      const best=layout.sort((a,b)=>cost(a)-cost(b)||a.face-b.face)[0];
      this.planned=best.face;
      normal=bearing(best);
      p=best.point;
    }else this.planned=undefined;
    let aim=r.aim,pitch=r.pitch,window=true;
    for(let i=0;i<4;i++){
      const flight=timing.flight,t=flight+.05,c=Math.cos(w*t),s=Math.sin(w*t);
      const point=[x+vx*t+c*(p[0]-x)-s*(p[1]-y),y+vy*t+s*(p[0]-x)+c*(p[1]-y),p[2]+vz*t];
      const arc=lowArc(speed,r,point,timing);
      aim=Math.atan2(point[1]-r.y-r.vy*timing.flight,point[0]-r.x-r.vx*timing.flight);
      if(r.model_slot===2711)aim=arc.aim;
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
    return {aim:timing.reachable?aim:r.aim,pitch:timing.reachable?pitch:r.pitch,ready,plannedFace:this.planned};
  }
}

const {local,remote}=ammoPrices(null,'2027','17mm');
function infantrySupply(f:Frame,r:Robot,mission:Mission){
  if(r.weak||r.pending_ammo?.length||r.ammo>=30){
    mission.refillSince=undefined;
    return {};
  }
  const team=f.teams[r.team],left=local.cap-(team.purchased_17??0);
  if(left<local.batch||team.resources<local.cost){
    mission.refillSince=undefined;
    return {};
  }
  const reserve=(local.cap-2*remote.batch)*Math.max(0,f.remaining-60)/Math.max(1,f.duration-60);
  const partner=f.robots.find(m=>m.team===r.team&&m.role==='infantry'&&m.slot!==r.slot&&!m.red_card
    &&m.ammo<30&&!m.pending_ammo?.length);
  const share=Math.floor(left/(2*local.batch))*local.batch;
  const emergency=Math.ceil((30-r.ammo)/local.batch)*local.batch;
  const available=Math.min(Math.max(left-reserve,emergency),partner?Math.max(left-30,share,local.batch):left);
  if(inSupply(r,f)){
    mission.refillSince=undefined;
    if(partner&&Math.min(available,team.resources)<2*remote.batch
      &&(partner.slot<r.slot)===(f.tick%4===0))return {recover:true};
    const load=f.remaining<30?40:remote.batch;
    const amount=local.batch*Math.min(Math.floor(Math.min(available,load-r.ammo)/local.batch),Math.floor(team.resources/local.cost));
    return {buy_ammo:{amount,remote:false}};
  }
  if(f.remaining<=10||(f.remaining<=30&&r.ammo>8))return {};
  mission.refillSince??=f.time;
  if(f.time-mission.refillSince>=18&&r.ammo<=8&&!disengageWait(f,r)&&available>=remote.batch&&team.resources>=remote.cost+150)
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
    if(r.role==='infantry'&&!r.red_card&&!reviveWait(frame,r)&&frame.remaining>12&&respawnClock(frame,r).seconds>15){
      const team=frame.teams[r.team];
      if((r.ammo>=10||r.pending_ammo?.length||(team.purchased_17??0)+remote.batch<=local.cap)
        &&(!r.instant_revives||frame.remaining<60)&&team.resources>=reviveCostFor(frame,r)+2*remote.cost)
        return {revive:true};
    }
    return {};
  }
  if(r.role==='aerial')return {};
  if(!memory.has(r.id))memory.set(r.id,new Mission());
  const infantry=r.role==='infantry';
  const mission=memory.get(r.id)!,defense=mission.defense;
  const supply=infantry?infantrySupply(frame,r,mission):{};
  mission.healing=r.hp<r.max_hp*(mission.healing ? .78 : r.role==='heavy' ? .30 : .29);
  const collect=r.role==='sentry'&&r.ammo<45&&Math.floor(frame.time/60)>(r.supply_grants_taken??0);
  const heavy=ammoPrices(null,'2027','42mm');
  const stock=r.role==='heavy'?heavy.local.cap-(frame.teams[r.team].purchased_42??0):0;
  const reload=stock>0&&r.ammo<3&&!r.pending_ammo?.length&&frame.teams[r.team].resources>=heavy.local.cost;
  const localHeavy=reload&&inSupply(r,frame);
  const remoteHeavy=reload&&!localHeavy&&stock>=heavy.remote.batch&&frame.teams[r.team].resources>=heavy.remote.cost
    &&!disengageWait(frame,r);
  const recovering=mission.healing||collect||!!supply.recover||reload&&!remoteHeavy;
  const motion=mission.decide(frame,r,recovering,runeGoal,command);
  const order=supply.buy_ammo?{buy_ammo:supply.buy_ammo}:
    localHeavy?{buy_ammo:{remote:false,amount:Math.min(20,stock,Math.floor(frame.teams[r.team].resources/heavy.local.cost))}}:
    remoteHeavy?{buy_ammo:{remote:true}}:{};
  if(mission.servicing)return motion;
  // A command is held for two physics frames. Explicitly clear the trigger
  // even without a target, including the first fold and final unfolding tick.
  if((rm26(r)||r.transform_allowed)&&('transform' in motion||(r.transform_progress??0)>0)){
    defense.stopSearch();
    const aim='heading' in motion?motion.heading??r.heading:r.heading;
    const moving=r.role==='sentry'&&frame.time>=(r.posture_ready_at??0);
    return {transform:false,...motion,aim,pitch:0,fire:false,...(moving?{posture:'move',posture_enhanced:false}:{})};
  }
  const eye:[number,number,number]=[r.x,r.y,r.z+(r.muzzle_height_m??.55)];
  const enemies=frame.robots.filter(t=>t.team!==r.team&&t.alive&&!t.invulnerable&&t.role!=='aerial'&&(!command||command.visible.includes(t.id)));
  const distance=(t:Robot)=>Math.hypot(t.x-r.x,t.y-r.y);
  const priority=(t:Robot)=>distance(t)<=3.2?distance(t):Math.max(3.21,distance(t)-(t.id===command?.focus?3:0));
  enemies.sort((a,b)=>priority(a)-priority(b));
  const fov=frame.simulation_assumptions?.ground_camera_fov_deg;
  const visible=enemies.find(t=>{
    if(distance(t)>=12)return false;
    const point=robotPlate(t,eye).point;
    if(r.role==='sentry'&&fov){
      const dx=point[0]-eye[0],dy=point[1]-eye[1],dz=point[2]-eye[2];
      const ahead=dx*Math.cos(r.aim)+dy*Math.sin(r.aim),side=dy*Math.cos(r.aim)-dx*Math.sin(r.aim);
      const depth=ahead*Math.cos(r.pitch)+dz*Math.sin(r.pitch);
      const up=dz*Math.cos(r.pitch)-ahead*Math.sin(r.pitch);
      if(depth<=0||Math.abs(side)>depth*Math.tan(fov.horizontal*Math.PI/360)
        ||Math.abs(up)>depth*Math.tan(fov.vertical*Math.PI/360))return false;
    }
    return !sightBlocked(frame.court,eye,point);
  });
  const free=!mission.nav.crossing&&!mission.nav.committed(frame.time)&&!r.tipped&&!r.self_righting&&!r.weak&&!('jump' in motion)
    &&!('climb' in motion)&&!('transform' in motion)&&(r.transform_progress??0)<=1e-8;
  const tracking=!!r.dual_launcher&&!!visible&&r.ammo>0;
  const reaction=free?defense.react(frame,r,motion.move,recovering?undefined:visible,tracking):{};
  if(free&&defense.dueling&&mission.nav.path.length)mission.nav=new Navigator();
  if(free&&!visible&&command?.watch&&!recovering){
    defense.stopSearch();
    return {...motion,...order,...reaction,aim:Math.atan2(command.watch[1]-r.y,command.watch[0]-r.x),fire:false};
  }
  if(free&&r.role==='sentry'&&!visible)return {...motion,...order,...reaction,...defense.sweep(r,frame.time)};
  defense.stopSearch();
  const target=visible??(command?undefined:enemies[0]);
  if(!target||r.role==='heavy'&&r.launcher!=='installed'&&!(isLeague(frame)&&r.launcher==='fitted'))
    return {...motion,...order,...reaction,fire:false};
  const {aim,pitch}=trainingAim(frame,r,robotPlate(target,eye).point);
  let paced=true;
  if(infantry&&frame.remaining>=30){
    const seats=frame.robots.filter(m=>m.team===r.team&&m.role==='infantry'&&!m.red_card).length;
    const rounds=r.ammo+(local.cap-(frame.teams[r.team].purchased_17??0))/seats;
    paced=frame.time-(r.last_shot_time??-1e9)>=Math.max(r.ammo<=15?1.2:0,.65*Math.min(3,frame.remaining/Math.max(1,rounds)));
  }
  const heatCost=isLeague(frame)&&r.launcher==='fitted'||r.posture==='attack'&&r.posture_enhanced?0:r.role==='heavy'?100:20;
  return {...motion,...order,aim,pitch,
    ...(tracking?{track_launcher:true}:{}),
    fire:!!visible&&paced&&!r.weak&&r.ammo>0&&r.heat+heatCost<=r.max_heat&&!r.overheated&&!('transform' in motion)&&!('jump' in motion),...reaction};
}
