import {nextCoreStep,onAssemblyCard} from '../pilotHud';
import {robotPlate} from '../aiming';
import {trainingAim,trainingSetup} from '../mobile/training';
import {formation,leagueCatalog,newPlan,type Catalog} from './formation';
import {isLeague,type Frame,type Robot,type Structure,type MatchEvent,type Projectile} from '../types';
import type {PilotAction} from '../pilot';
import {GuideCommand} from './guideCommand';

export const championship=['drive','spin','duel','rune','climb','jump','ore','exchange','command','sentry','outpost','point','fortress','fit','heavy','base'] as const;
export const leagueGame=['drive','spin','duel','fit','heavy','league'] as const;
export type Scene=typeof championship[number]|typeof leagueGame[number];
export const slotFor=(scene:Scene)=>({
  drive:3,spin:3,climb:4,jump:4,rune:4,ore:1,exchange:1,command:6,sentry:7,
  duel:3,outpost:7,point:7,fortress:7,base:7,fit:1,heavy:1,league:3
})[scene];
export const pilotFor=(f:Frame,s:Scene)=>f.robots.find(r=>r.id==='red-'+slotFor(s))!;
const opponent=(f:Frame)=>f.robots.find(r=>r.id==='blue-3')!;

export function guideSetup(catalog:Catalog,league:boolean){
  const data=league?leagueCatalog(catalog):catalog,plan=newPlan(data);
  for(const side of ['red','blue'] as const){
    const squad=plan.squads['2027'][side];
    squad.seat=3;
    for(const slot of data.seasons['2027'].slots)squad.modes[slot]='idle';
  }
  const config=formation(plan,data);
  const {metadata,init}=trainingSetup(config,data);
  return {metadata,init:{...init,guide:true,modes:config.modes,driver:{team:'red',slot:3}}};
}

// All five red pilots share one field. Only the opening frame supplies poses.
export function checkpoint(f:Frame,scene:Scene){
  const robots:Record<string,object>={};
  if(scene==='drive'){
    if(isLeague(f)){
      robots['red-1']={x:.40,y:1.35,heading:-Math.PI/2,ammo:12};
      robots['blue-3']={x:8.1,y:3.4,heading:Math.PI,ammo:30};
    }else{
      robots['red-1']={x:2.6,y:14.05324,heading:Math.PI,aim:Math.PI,pitch:-.18,ammo:12};
      robots['red-4']={x:3.2,y:8.85,heading:0,aim:Math.atan2(7.5-8.85,14-3.2),pitch:.22,ammo:100};
      robots['red-7']={x:20.95,y:3.6,heading:Math.PI,pitch:.2,ammo:300};
      robots['blue-3']={x:8,y:6,heading:Math.PI,ammo:30};
    }
  }
  return {op:'checkpoint',scene,scenario:{robots}};
}

export type Destination={x:number;y:number;radius:number;label:string;heading?:number};
export function jumpGate(f:Frame){
  const roof=f.court.obstacles.find(w=>w.id==='red_far_tunnel_roof')!;
  const lane=f.court.zones.find(z=>z.id==='red_far_tunnel_0')!;
  return {entry:roof.x,exit:roof.x+roof.w,y:lane.y};
}

function destination(s:Scene,f:Frame):Destination{
  const l=isLeague(f),zone=(id:string)=>f.court.zones.find(z=>z.id===id)!;
  const stop=(x:number,y:number,radius:number,label:string,heading?:number)=>({x,y,radius,label,heading});
  const onCard=(id:string,radius:number,label:string)=>stop(zone(id).x,zone(id).y,radius,label);
  switch(s){
    case 'drive':return l?stop(1.85,2.45,.42,'补给区出口'):stop(4.25,6.15,.42,'基地出口');
    case 'spin':return l?stop(2.3,4.35,.68,'掩体外侧'):stop(5.35,6.13,.58,'前沿空地');
    // Keep both league firing positions off the central control card.
    case 'duel':return l?stop(3.84,5.05,.45,'护栏侧翼'):stop(6.42,6.05,.43,'射击线');
    case 'rune':{
      // The red face points down the negative shaft. Match the 9 m
      // trapezoid station surveyed in simulation/src/rune_ai.rs.
      const hub=f.court.rune!;
      if(hub.axis_yaw===undefined)throw new Error('缺少能量机关轴向');
      return stop(hub.x-9*Math.cos(hub.axis_yaw),hub.y-9*Math.sin(hub.axis_yaw),.92,'能量机关正面射位');
    }
    case 'climb':return stop(8.316,10.25,.64,'公路助跑区');
    case 'jump':{
      const gate=jumpGate(f);
      return stop(gate.entry-2.05,gate.y,.18,'远高地隧道助跑区');
    }
    case 'ore':{
      // Match resource_2027.rs and navigation/traffic.rs. The diagram's
      // pick_point is behind the physical rack. The referee selects an
      // individual unit only after the receiver reaches the resource card.
      const units=f.teams.red.resource_units;
      if(!units?.length)throw new Error('缺少取矿台矿位');
      const [dx,dy]=units[0].feed;
      const centre=(k:number)=>units.reduce((sum,u)=>sum+u.bore[k],0)/units.length;
      const reach=(pilotFor(f,s).arm_count??1)===2?.48:.60;
      return stop(centre(0)-dx*reach,centre(1)-dy*reach,.055,'矿石出口',Math.atan2(dy,dx));
    }
    case 'exchange':{const z=zone('red_assembly');return stop(z.x+.14,z.y+.14,.13,'一级装配工位',Math.PI/4);}
    case 'fit':return onCard('red_workbench',zone('red_workbench').radius,'己方工作台');
    case 'heavy':return l?stop(3.9,5.98,.30,'重装射击线'):stop(4.74,5.52,.46,'重装射击线');
    case 'command':return stop(0,0,0,'机库');
    case 'sentry':return stop(19.824,3.6,.44,'前哨警戒位');
    case 'outpost':return stop(19.02,3.6,.36,'前哨射击线');
    case 'point':return onCard('blue_central',.32,'敌方中央增益点');
    case 'fortress':return onCard('blue_fortress',.68,'敌方堡垒');
    case 'base':return stop(26.9,5.2,.32,'基地侧翼');
    case 'league':return onCard('central',.65,'中央控制点');
  }
}

export function structureTarget(r:Robot,b:Structure){
  const score=(p:NonNullable<Structure['armor_plates']>[number])=>
    (r.x-p.center[0])*p.normal[0]+(r.y-p.center[1])*p.normal[1]+(r.z+(r.muzzle_height_m??.55)-p.center[2])*p.normal[2];
  const plates=b.armor_plates?.filter(p=>!p.heavy_only&&score(p)>0)??[];
  return plates.sort((a,b)=>score(b)-score(a))[0]?.center;
}
export function aimAt(f:Frame,r:Robot,victim:Robot){
  return trainingAim(f,r,robotPlate(victim,[r.x,r.y,r.z+(r.muzzle_height_m??.55)]).point);
}

export function guideTarget(f:Frame,s:Scene){
  const r=pilotFor(f,s);
  let point:number[]|undefined;
  if(s==='outpost'||s==='base')point=structureTarget(r,s==='base'?f.bases.blue:f.outposts.blue);
  if(s==='duel'||s==='heavy')point=robotPlate(opponent(f),[r.x,r.y,r.z+(r.muzzle_height_m??.55)]).point;
  if(s==='rune'){
    const lamp=f.runes.red.targets?.find((t:{lit:boolean})=>t.lit),hub=f.court.rune;
    if(lamp)point=[lamp.x,lamp.y,lamp.z];
    else if(hub?.axis_yaw!==undefined){
      const offset=hub.face_offset_m??0;
      point=[hub.x-offset*Math.cos(hub.axis_yaw),hub.y-offset*Math.sin(hub.axis_yaw),hub.z];
    }
  }
  if(point)return [point[0]-f.court.width/2,point[2],point[1]-f.court.height/2];
}

export class Drill {
  readonly command:GuideCommand;
  get commandCamera(){return this.command.camera;}
  ticks=0;
  done=false;
  climbed=false;
  retryClimb=false;
  spinning=false;
  private roadEntry?:number;
  private onLowCard=false;
  jumped=false;
  airborne=false;
  retryJump=false;
  jumpQueued=false;
  private crossedRoof=false;
  private previousX:number;
  boosted=false;
  turning=0;
  private shots=new Map<number,Projectile[]>();
  hit?:MatchEvent;
  path?:number[][];
  yaw:number;
  pitch:number;
  origin:Robot;
  initialEnemyHp:number;
  arrived=false;
  selected=false;
  coreStep:2|6|null=null;
  operate=false;
  get waiting(){return this.arrived&&this.coreStep!==null&&!this.operate;}
  private destination:Destination;
  private aligning=false;
  get docking(){return this.aligning;}
  goal(_f:Frame){return this.destination;}
  distance(r:Robot){return Math.hypot(this.destination.x-r.x,this.destination.y-r.y);}
  private atGoal(f:Frame,r:Robot){
    const g=this.destination,s=this.scene;
    // The referee uses an underside RFID receiver, the polygon of each card,
    // eligibility and a release delay. A centre-distance test misses all four.
    const card=s==='point'?'blue_central':s==='fortress'?'blue_fortress':s==='league'?'central':null;
    if(card)return !!f.zones[card].occupants?.includes(r.id);
    if(s==='command'||s==='fit'&&(r.launcher==='fitted'||r.launcher==='installed'))return true;
    if(this.distance(r)>g.radius)return false;
    if(g.heading===undefined)return true;
    const contact=s==='ore'?r.last_raw_zones?.includes('red_resource')&&f.teams.red.resource_target:onAssemblyCard(r);
    return !!contact&&Math.hypot(r.vx,r.vy)<.16&&Math.cos(r.heading-g.heading)>.989;
  }
  constructor(readonly scene:Scene,f:Frame){
    this.origin=pilotFor(f,scene);
    this.command=new GuideCommand(scene==='command'?this.origin:undefined);
    this.destination=destination(scene,f);
    this.arrived=this.atGoal(f,this.origin);
    this.yaw=this.origin.aim;
    this.previousX=this.origin.x;
    this.pitch=this.origin.pitch;
    this.initialEnemyHp=opponent(f).hp;
  }
  // Use the same action packets as a regular match. Only the opening pad,
  // final approach, and training opponent need scenario-specific behavior.
  drive(f:Frame,action:PilotAction,commander:object[]=[]){
    const s=this.scene,r=pilotFor(f,s),enemy=opponent(f),g=this.destination;
    if(s==='command')Object.assign(action,this.command.controls(f,r));
    const blue:Record<string,object>={};
    this.yaw=action.aim;this.pitch=action.pitch;
    const spin=!!action.yaw_rate;
    this.spinning=spin;
    if(s==='drive'&&!r.ammo){
      action.move=[0,0];action.brake=true;action.heading=r.heading;
      delete action.yaw_rate;delete action.power;
    }
    if(s==='ore'&&g.heading!==undefined&&!spin&&action.heavy_follow&&action.heading!==undefined){
      // PlayerCockpit resolves the stick in the live arm-camera frame.
      // Keep W/A/S/D on the rack approach while that camera slews out,
      // without changing stick magnitude, lateral input or reverse.
      const delta=g.heading-action.heading,c=Math.cos(delta),sn=Math.sin(delta);
      const [mx,my]=action.move;
      action.move=[mx*c-my*sn,mx*sn+my*c];
      this.yaw=g.heading;
    }
    const [dx,dy]=action.move,moving=!!(dx||dy);
    if(s==='drive')this.boosted||=!!r.ammo&&action.power===200&&moving;
    if(s==='exchange'&&action.assembly)this.selected=true;
    const dist=this.distance(r),toward=(g.x-r.x)*dx+(g.y-r.y)*dy;
    // Throttle limiting only on the final approach. A driver can pull out
    // in any direction. Both gripper stations require fine alignment at rest.
    if(s==='jump'){
      const speed=this.arrived?1.8:Math.min(1.8,Math.max(.18,dist*1.35));
      const limit=Math.min(1,speed/(r.speed_reference_mps??2));
      action.move=[dx*limit,dy*limit];
      // Buffer the driver's press during the approach. Releasing forward cancels it.
      if(!this.arrived||dx<=0||this.jumped||action.jump===.25)this.jumpQueued=false;
      else if(action.jump===.5&&r.vx>.55)this.jumpQueued=true;
      if(this.jumpQueued){
        if(jumpGate(f).entry-r.x>.70)delete action.jump;
        else {action.jump=.5;this.jumpQueued=false;}
      }
    }else if(!this.arrived&&dist<.98&&toward>0&&s!=='drive'){
      const limit=Math.min(1,Math.max(.18,dist*1.35)/(r.speed_reference_mps??2));
      action.move=[dx*limit,dy*limit];
    }
    if(g.heading!==undefined){
      // The arm can turn through a quarter-circle as it comes out of its
      // cradle. Following that rotating camera with the chassis feeds the
      // same turn back into the camera. Square up before starting the run.
      if((s==='ore'||dist<1.15)&&!spin){action.heading=g.heading;delete action.heavy_follow;}
      // Braking can take the centre a few millimetres past the marker.
      // Even after releasing and pressing W again the rack is still in
      // front. Resolve forward and reverse against its normal at the stop.
      const push=s==='ore'?dx*Math.cos(g.heading)+dy*Math.sin(g.heading):0;
      const forward=Math.SQRT1_2*Math.hypot(dx,dy);
      const intoRack=push>forward,backOut=this.arrived&&push< -forward;
      if(dist<.42&&(toward>0||intoRack))this.aligning=true;
      if(dist>.52||(moving&&toward<=0&&!intoRack)||backOut||spin)this.aligning=false;
      if(this.aligning){
        const k=Math.min(.6/Math.max(.01,dist),s==='ore'?2.5:4)/(r.speed_reference_mps??2);
        const settled=dist<(s==='ore'?.025:.09);
        action.move=settled?[0,0]:[(g.x-r.x)*k,(g.y-r.y)*k];
        action.brake=settled;
      }
    }
    if(s==='duel'&&this.arrived)blue[3]={...aimAt(f,enemy,r),fire:this.ticks%42===20&&r.hp>100,brake:true};
    this.ticks++;
    return {op:'step',commands:{red:{[r.slot]:action},blue,commander,player_drive:true,player_field:true,step_base_armor:true,player_pickup_lift:true,player_armor:'red'}};
  }
  observe(f:Frame){
    const s=this.scene,r=pilotFor(f,s);
    const holding=s==='point'||s==='league'||s==='fortress';
    if(!this.arrived||holding||this.destination.heading!==undefined||s==='fit'||s==='drive'||s==='rune'){
      this.arrived=this.atGoal(f,r);
    }
    if(s==='exchange'){
      const state=f.assemblies.red;
      if(!this.arrived)this.operate=false;
      if(state.stage==='failed'||f.events.some(e=>e.type==='assembly_refused'&&e.team==='red')){
        this.selected=false;this.coreStep=null;this.operate=false;
      }
    }
    // A player can fire while moving. Save the full shot even when it
    // crosses the firing line a tick before the chassis reaches its marker.
    if(s==='duel'||s==='heavy'){
      const origin=f.events.find(e=>e.type==='shot'&&e.robot===r.id);
      const hit=f.events.find(e=>e.type==='hit'&&e.source===r.id&&e.robot===opponent(f).id);
      // At close range a shot can land within one physics tick. Those
      // snapshots have a muzzle and contact event but no airborne sample.
      if(hit&&origin&&!this.shots.size){
        this.hit=hit;
        this.path=[origin,hit].map(p=>[p.x!-f.court.width/2,p.z!,p.y!-f.court.height/2]);
      }
      for(const p of f.projectiles)if(p.source===r.id){
        if(!this.shots.has(p.id))this.shots.set(p.id,origin?[{...p,x:origin.x!,y:origin.y!,z:origin.z!}]:[]);
        this.shots.get(p.id)!.push(p);
      }
      for(const [id,track] of this.shots){
        if(f.projectiles.some(p=>p.id===id))continue;
        this.shots.delete(id);
        if(hit){
          this.hit=hit;
          this.path=[...track,hit].map(p=>[p.x!-f.court.width/2,p.z!,p.y!-f.court.height/2]);
        }
      }
    }
    if(s==='rune'){
      this.done=f.runes.red.status==='active';
      return;
    }
    if(s==='jump'){
      const gate=jumpGate(f);
      const inside=Math.abs(r.y-gate.y)<=.23;
      const launch=f.events.find(e=>e.type==='jump'&&e.robot===r.id);
      if(launch){
        this.jumped=launch.strength===.5&&inside&&r.x<gate.entry;
        this.airborne=this.crossedRoof=false;
      }
      if(this.jumped){
        if(r.grounded===false)this.airborne=true;
        if(this.airborne&&inside&&this.previousX<gate.entry&&r.x>=gate.entry)this.crossedRoof=true;
        // Tyres can touch the beam briefly before dropping onto the road.
        if(!inside||this.airborne&&r.grounded===true&&(!this.crossedRoof||r.x<gate.entry||r.x>gate.exit+.25)){
          this.done=this.crossedRoof&&inside&&r.x>gate.exit+.25;
          if(!this.done)this.jumped=this.airborne=false;
        }
      }
      this.previousX=r.x;
      if(!this.jumped&&this.arrived&&(r.x>gate.entry-.22||!inside||r.x<this.destination.x-.65)){
        this.arrived=false;this.retryJump=true;
      }else if(this.arrived)this.retryJump=false;
      return;
    }
    if(!this.arrived&&!holding)return;
    const event=(type:string)=>f.events.some(e=>e.type===type&&e.robot===r.id);
    switch(s){
      case 'drive':this.done=this.boosted;break;
      case 'spin':if(this.spinning)this.turning+=Math.abs(r.angular_velocity?.[2]??0)*f.dt;this.done=this.turning>=Math.PI;break;
      case 'climb':{
        this.retryClimb=false;
        this.climbed||=event('step_climb');
        this.done=f.events.some(e=>e.type==='terrain_buff'&&e.robot===r.id&&e.kind==='road');
        if(this.done)break;
        const low=f.court.zones.find(z=>z.id==='red_road_0')!;
        const high=f.court.zones.find(z=>z.id==='red_road_1')!;
        const onCard=!!r.last_raw_zones?.includes(low.id);
        if(onCard&&!this.onLowCard)this.roadEntry=f.time;
        this.onLowCard=onCard;
        // After the three-second crossing window the low card must be
        // re-entered from below. Turn the marker back to the run-up area.
        const timeout=this.roadEntry!==undefined&&f.time-this.roadEntry>3;
        const missed=r.y>=high.y||r.y>=low.y-low.radius&&Math.abs(r.x-low.x)>low.radius;
        if(timeout||missed||Math.abs(r.x-this.destination.x)>1||r.y<this.destination.y-.8){
          this.arrived=false;this.climbed=false;this.roadEntry=undefined;this.retryClimb=true;
        }
        break;
      }
      case 'ore':this.done=(r.carried_units??0)>0&&!r.unit_pickup;break;
      case 'exchange':{
        const state=f.assemblies.red,step=nextCoreStep(state,state.cores[0]);
        const next=step===2||step===6?step:null;
        if(next!==this.coreStep){this.coreStep=next;this.operate=false;}
        this.done=state.stage==='complete';break;
      }
      case 'command':this.done=this.command.observe(f,r);break;
      case 'sentry':this.done=r.posture==='defense';break;
      case 'fit':this.done=r.launcher==='installed';break;
      case 'duel':this.done=opponent(f).hp<this.initialEnemyHp;break;
      case 'heavy':this.done=!opponent(f).alive;break;
      case 'outpost':this.done=f.outposts.blue.hp===0;break;
      case 'point':this.done=f.positions?.blue_outpost.controller==='red'&&f.positions.blue_outpost.control==='full'&&(f.teams.red.control??0)>0;break;
      case 'fortress':this.done=f.bases.blue.armor_open===true;break;
      case 'base':case 'league':this.done=f.status==='finished'&&f.winner==='red';break;
    }
  }
}
