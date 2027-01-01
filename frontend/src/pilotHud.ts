import {isLeague,type Frame,type MatchEvent,type Robot,type TeamId} from './types';

// On touch the switch only arms the assist. Desktop right-click tracks independently.
export function assistTracking(keys:ReadonlySet<string>,touch:boolean){
  return keys.has('MouseRight')&&(!touch||keys.has('MouseLeft'));
}

export const balanceInfantry=(model:number|undefined)=>model===305||model===2735;
export function chassisSpinRate(turretRate:number|undefined,fullRate:boolean){
  return fullRate?12:Math.min(12,(turretRate??5.5)*.9*1.9);
}
export const inBalanceStance=(robot:Robot,wanted:boolean|null=null)=>
  robot.model_slot!==2735||(robot.transform_progress===0&&wanted!==true);

export const lowersChassis=(slot:number|undefined)=>slot===2734||slot===2735||slot===2738||slot===2776;
export const foldsHead=(slot:number|undefined)=>slot!==undefined&&[2733,2736,2737,2773,2774,2775].includes(slot);
export const directFold=(robot:Robot)=>robot.transform_allowed===true&&(lowersChassis(robot.model_slot)||foldsHead(robot.model_slot));

// Shared by the garage, countdown and driving menu. The BIT sentry lowers its turret.
export function foldGuide(slot:number|undefined):[string,string,string,string]{
  if(slot===2776)return ['降下 / 升起云台','降下 / 升起雲台','Lower / Raise turret','砲塔下降 / 上昇'];
  if(lowersChassis(slot))return ['降姿过洞 / 复位','降姿過洞 / 復位','Lower / Reset','低姿勢 / 復帰'];
  return ['折叠 / 展开云台','摺疊 / 展開雲台','Fold / Unfold','格納 / 展開'];
}

// The key changes a held target. Wait for the physical endpoint, including
// the round trip before motion starts and a blocked upward stroke.
export function nextFold(robot:Robot,wanted:boolean|null){
  if(!robot.transform_allowed||!robot.alive)return null;
  if(!directFold(robot))return !(wanted??robot.crouched);
  // Use the referee's endpoint tolerance. A completed stroke can be a few ulps short of 1.
  const progress=robot.transform_progress;
  if(progress==null)return null;
  if(progress<=1e-8&&wanted!==true)return true;
  if(progress>=1-1e-8&&wanted!==false)return false;
  return null;
}

// Referee rules 5.1.3 and table 7-2. An overheat only interrupts the camera;
// a permanent barrel lock has no camera penalty. Cards take precedence.
export function pilotMask(robot:Robot|null,time:number){
  if(robot?.red_card)return 'red';
  if((robot?.fpv_blocked_until??0)>time)return 'yellow';
  return robot?.alive&&robot.overheated&&!robot.heat_permanent_lock?'heat':null;
}

// Section 5.4.3 keeps only the drive and gimbal alive after a heavy falls
// during assembly. The referee can revoke the window on a revive or a card.
export function assemblyExitLeft(robot:Robot|null,time:number){
  if(!robot||robot.role!=='heavy'||robot.alive||robot.red_card)return 0;
  return Math.max(0,(robot.assembly_clear_until??0)-time);
}

// Timer arrays follow POSTURES in simulation/src/season2027.rs. The cooldown
// is shared, but each of the three enhanced modes has its own 15 s allowance.
const stanceIndex={attack:0,defense:1,move:2};
const tenthsLeft=(seconds:number)=>Math.max(0,Math.ceil((seconds-1e-8)*10)/10);
export function postureWindow(robot:Robot,stance:NonNullable<Robot['posture']>,time:number){
  const index=stanceIndex[stance];
  return {
    cooldown:tenthsLeft((robot.posture_ready_at??0)-time),
    enhancedLeft:tenthsLeft(15-(robot.posture_enhanced_time?.[index]??0)),
    decayed:(robot.posture_time?.[index]??0)>180+1e-8,
  };
}

// Use only this robot's armour contact. The sector is relative to the
// pilot's view, never a bearing to another robot or to the projectile source.
export function impactSector(events:MatchEvent[],robot:Robot,yaw:number,firstTick:number){
  for(let i=events.length-1;i>=0;i--){
    const hit=events[i];
    if(hit.tick<firstTick||hit.type!=='hit'||hit.robot!==robot.id||hit.x==null||hit.y==null)continue;
    const dx=hit.x-robot.x,dy=hit.y-robot.y;
    if(!(dx*dx+dy*dy>0)||!Number.isFinite(dx+dy+yaw))continue;
    const quadrant=Math.round((Math.atan2(dy,dx)-yaw)/(Math.PI/2));
    return ((quadrant%4+4)%4)*90;
  }
  return null;
}

export type AmmoRule={batch:number;cost:number;cap:number};

// Match the 2027 referee's whole-batch check, including the remainder
// after the team has already purchased from a different supply channel.
export function ammoLimit(rule:AmmoRule|null,purchased:number,gold:number,wholeBatches:boolean){
  if(!rule||rule.batch<=0||rule.cost<=0)return 0;
  const left=Math.max(0,rule.cap-purchased);
  const batches=Math.max(0,Math.min(left/rule.batch,gold/rule.cost));
  return wholeBatches?Math.floor(batches)*rule.batch:Math.floor(batches*rule.batch);
}

// Local purchasing needs the robot on its own supply pad, high point, or a fully controlled
// outpost. Section 5.7.2 excludes the high point from commander purchases.
export const inSupply=(robot:Robot|null,frame?:Frame,commander=false)=>{
  if(!robot)return false;
  const zones=robot.last_raw_zones??[];
  if(isLeague(frame))return !!frame?.zones[robot.team+'_supply']?.occupants?.includes(robot.id);
  const team=robot.team,other:TeamId=team==='red'?'blue':'red';
  const baseAvailable=(frame?.darts?.[team]?.base_disabled_until??0)<=(frame?.time??0);
  if((baseAvailable&&zones.includes(`${team}_base`))||zones.includes(`${team}_supply`)||(!commander&&frame?.season==='2027'&&zones.includes(`${team}_high_point`)))return true;
  if(frame?.season!=='2027'){
    // 2026 also accepts a live own outpost, or the enemy one while it is down (first 5 minutes).
    const own=frame?.outposts?.[team],foe=frame?.outposts?.[other];
    if(own&&own.hp>0&&zones.includes(`${team}_outpost`))return true;
    if(foe&&foe.hp<=0&&(frame?.time??0)<300&&zones.includes(`${other}_outpost`))return true;
    return false;
  }
  if(!frame?.positions)return false;
  return (['red','blue'] as const).some(owner=>{
    const position=frame.positions?.[`${owner}_outpost`];
    return zones.includes(`${owner}_outpost`)&&position?.controller===team&&position.control==='full';
  });
};

// Ammunition economy per season: the batch and price the rulebook charges for a click.
export type AmmoEconomy={season:string;ammo:Record<'17mm'|'42mm',{local:AmmoRule;remote:AmmoRule}>};

type AmmoPrices={local:AmmoRule;remote:AmmoRule};
const AMMO_FALLBACK:Record<'17mm'|'42mm',AmmoPrices>={
  '17mm':{local:{batch:10,cost:10,cap:1000},remote:{batch:100,cost:150,cap:1000}},
  '42mm':{local:{batch:1,cost:10,cap:100},remote:{batch:10,cost:150,cap:100}},
};
export const ammoPrices=(economy:Record<string,AmmoEconomy>|null,season:string,kind:'17mm'|'42mm'):AmmoPrices=>economy?.[season]?.ammo?.[kind]??AMMO_FALLBACK[kind];

// Seconds of match already played, and the gold each purchase costs, straight from the rulebook.
const elapsedFor=(frame:Frame)=>Math.max(0,frame.time);
// Match the referee's paid_revive_ready clock, including on a fast supply card.
export const reviveWait=(frame:Frame,robot:Robot|null)=>
  !robot||robot.alive||robot.death_time==null?0:tenthsLeft(robot.death_time+2-frame.time);
export const reviveCostFor=(frame:Frame,robot:Robot|null)=>{
  const level=robot?.role==='sentry'?1:Math.max(1,robot?.level||1);
  return Math.ceil(elapsedFor(frame)/60)*80+level*20;
};
export const remoteHealCostFor=(frame:Frame)=>50+Math.ceil(elapsedFor(frame)/60*20);
// Remote orders need six seconds clear of both firing and taking damage.
export const disengageWait=(frame:Frame,robot:Robot|null)=>{
  if(!robot)return 6;
  const clock=elapsedFor(frame);
  return Math.max(0,6-Math.min(clock-(robot.last_shot_time??-1e9),clock-(robot.last_damage_time??-1e9)));
};

// The progress counter advances four times as fast on the supply pad or
// below the season's base HP threshold (rulebook.rs and season2027.rs).
export function respawnClock(frame:Frame,robot:Robot){
  if(isLeague(frame))return {seconds:Math.max(0,Math.ceil(robot.respawn_required-robot.respawn_progress-1e-8)),fast:false};
  const low=frame.season==='2027'?4000:2000;
  const fast=robot.last_raw_zones?.includes(`${robot.team}_supply`)||(frame.bases[robot.team].hp<low);
  const left=Math.max(0,robot.respawn_required-robot.respawn_progress);
  return {seconds:Math.max(0,Math.ceil(left/(fast?4:1)-1e-8)),fast};
}

// The Rust snapshot serialises pending_ammo as (delivery time, rounds) pairs.
export function deliveries(frame:Frame,robot:Robot){
  const pending=(robot as Robot&{pending_ammo?:[number,number][]}).pending_ammo??[];
  const seconds=(due:number)=>Math.max(0,Math.ceil(due-frame.time));
  const first=pending[0];
  return [
    first&&`弹药 ×${first[1]} · ${seconds(first[0])} s${pending.length>1?` · 共 ${pending.length} 单`:''}`,
    robot.pending_heal!=null&&`回血 · ${seconds(robot.pending_heal)} s`,
  ].filter(Boolean).join('　');
}

// Contact is a raw RFID reading. Only the referee's occupants receive a
// fortress benefit, including during the short release delay.
export function fortressReserve(frame:Frame,robot:Robot){
  if(frame.season!=='2027'||!robot.alive||robot.weak||robot.red_card||
    !frame.zones?.[`${robot.team}_fortress`]?.occupants?.includes(robot.id)||
    frame.positions?.[`${robot.team}_outpost`]?.controller===robot.team)return 0;
  const team=frame.teams[robot.team] as {fortress_ammo?:number};
  return team.fortress_ammo??0;
}

export function fortressHint(frame:Frame,robot:Robot){
  if(frame.season!=='2027'||!robot.alive||robot.red_card)return '';
  const team=robot.team,other=team==='red'?'blue':'red';
  const own=`${team}_fortress`,enemy=`${other}_fortress`;
  const occupants=frame.zones?.[own]?.occupants??[];
  if(robot.last_raw_zones?.includes(own)||occupants.includes(robot.id)){
    if(robot.weak)return '己方堡垒 · 虚弱期间无法激活';
    const outpost=frame.positions?.[`${team}_outpost`];
    if(outpost?.controller===team)return outpost.control==='temporary'
      ?'己方堡垒未生效 · 己方仍临时控制前哨阵地':'己方堡垒未生效 · 己方仍控制前哨阵地';
    if(occupants.includes(robot.id)){
      const reserve=fortressReserve(frame,robot);
      return '己方堡垒已激活'+(reserve>0?` · 储备弹量 ${reserve}`:'');
    }
    if(frame.robots.some(r=>r.team===team&&occupants.includes(r.id)))return '己方堡垒 · 已有队友激活';
    return '已进入己方堡垒 · 等待裁判确认';
  }
  if(!robot.last_raw_zones?.includes(enemy))return '';
  if(frame.bases?.[other]?.armor_open)return '对方基地装甲已展开';
  if(robot.weak)return '对方堡垒 · 虚弱期间无法激活';
  if(frame.zones?.[enemy]?.occupants?.includes(robot.id))return `对方堡垒 · 已坚持 ${(robot.fortress_hold??0).toFixed(1)} / 10 s`;
  if(frame.time<180)return '对方堡垒 · 比赛满 3 分钟后可激活';
  const outpost=frame.positions?.[`${other}_outpost`];
  return outpost&&outpost.controller!==team?'对方堡垒 · 须先控制对方前哨阵地':'已进入对方堡垒 · 等待裁判确认';
}

export function launcherStage(r:Robot){
  const model=r.model_slot??r.slot;
  if((model!==2711&&model!==2712)||r.launcher==='installed'||r.launcher==='fitted')return;
  const p=r.launcher_progress??0;
  if(model===2712&&r.launcher!=='installing')return;
  const progress=model===2711?p*3:p<6/11?1+p*11/6:2+(p*11-6)/5;
  if(r.launcher!=='installing'&&progress<1)return;
  const stage=Math.min(2,Math.floor(progress));
  const label=['拆臂','装头','初始化'][stage];
  const percent=Math.min(99,Math.floor((progress-stage)*100+1e-7));
  const text=r.launcher==='installing'?label+' '+percent+'%':'拆臂完成';
  return {text,automatic:stage===2,hint:text+(stage===2?' · 可松开 J':stage===1?' · 按住 J 装头':' · 按住 J 拆臂')};
}

export function supplyHint(frame:Frame,robot:Robot){
  if(!robot.alive)return '';
  const stage=launcherStage(robot);
  if(stage&&(robot.launcher==='installing'||robot.last_raw_zones?.includes(robot.team+'_workbench')))return stage.hint;
  if(isLeague(frame)){
    if(robot.weak)return '虚弱 · 回到己方补给区后方可开火、占领';
    if(robot.role==='sentry')return '';
    if(robot.role==='heavy'&&robot.launcher!=='installed'&&robot.launcher!=='fitted'){
      return robot.launcher==='installing'?'':'工作台停稳 · 按住 J 安装 42 mm';
    }
    if(!robot.ammo)return inSupply(robot,frame)?'按 O 购买弹药':'弹量为零 · 返回己方补给区购弹';
    return robot.launcher==='fitted'?'发射首枚 42 mm 弹丸以完成安装':'';
  }
  const due=deliveries(frame,robot);
  if(due)return `配送中 · ${due}`;
  const disabled=(frame.darts?.[robot.team]?.base_disabled_until??0)-frame.time;
  if(disabled>0&&robot.last_raw_zones?.includes(robot.team+'_base'))return '飞镖命中 · 基地增益暂停 '+Math.ceil(disabled)+' 秒';
  if(robot.weak)return disabled>0?'虚弱 · 返回己方补给区':'虚弱 · 返回己方补给区或基地';
  const zones=robot.last_raw_zones??[];
  if(robot.role==='heavy'){
    if(zones.includes(`${robot.team}_assembly`))return 'I 选择装配等级';
    if(zones.includes(`${robot.team}_workbench`)&&robot.launcher!=='installed'&&robot.launcher!=='fitted')return '停稳并按住 J 安装 42 mm';
    if(zones.includes(`${robot.team}_resource`))return '对准取矿口 · 按住 I 取矿';
  }
  if(robot.ammo>0||robot.role==='engineer'||robot.role==='scout'||(robot.role==='sentry'&&frame.season!=='2027'))return '';
  if(inSupply(robot,frame))return '弹量为零 · 按 O 购买弹药';
  const wait=Math.ceil(disengageWait(frame,robot));
  return `回补给区按 O 买弹 · ${wait?`脱战还需 ${wait} s`:'H 远程补给'}`;
}

// RMUC 2027 section 5.4.3. The two core records are independent. step_times is
// omitted by Rust until the first completion. A full gauge alone is never a win.
type CoreTravel={
  inserted:number;lifted?:number;flipped?:number;step_times?:(number|null)[];
};
export type CoreSummary={
  core:number;operation:string;operation_progress:number;confirmed:boolean;
  blocked_reason?:string|null;
  rotation:number;target_rotation:number;alignment?:{position_error_m:number;direction_error_deg:number}|null;
};
export type AssemblySnapshot=CoreTravel&{
  difficulty:number;stage:string;attempt:number;current_pose:number[];
  assembly_core?:number;core_spacing_m?:number;
  second?:CoreTravel;cores:CoreSummary[];retry_at:number;buffer_until:number;ready_at:number;
  unload_step:number;operation_progress:number;progress:number;attempt_remaining_s:number|null;
  core_units:number;blocked_reason?:string|null;fail_reason?:string|null;
  recover_in_s:number|null;repeat_cooldown_s:number;difficulty_locked:boolean;
};
export const assemblyActive=(s?:AssemblySnapshot)=>!!s&&['unloading','moving','inserting'].includes(s.stage);
export const onAssemblyCard=(r:Robot)=>!!r.last_raw_zones?.includes(`${r.team}_assembly`);
export const coreTravel=(s:AssemblySnapshot,index:number)=>index===0?s:s.second;
export const coreName=(index:number)=>index===0?'己方核心':'借用核心';

// Only the newer referee acknowledges a selected socket for extraction.
// Older matches always pull from the first socket, even with assembly_core=1.
export function canExtractCore(s:AssemblySnapshot,index:number){
  if(s.stage!=='inserting'||!s.core_units||s.cores.some(c=>c.confirmed))return false;
  if(!s.cores.some(c=>c.core===index)||(coreTravel(s,index)?.inserted??0)<=0)return false;
  return (s.assembly_core??0)===index;
}

export function nextCoreStep(s:AssemblySnapshot,c:CoreSummary){
  if(s.stage!=='inserting'||c.confirmed)return null;
  const travel=coreTravel(s,c.core);
  if(!travel)return null;
  if(travel.step_times?.[0]==null)return 2;
  if(s.difficulty>=2&&travel.step_times?.[1]==null)return 3;
  if(s.difficulty>=3){
    if((travel.flipped??0)<90)return 4;
    if(travel.step_times?.[3]==null||c.operation==='rotating')return 5;
  }
  return 6;
}

// The timer belongs to the side that still has to finish the step. Step 4
// has no pair deadline. Multiple deadlines can run at once.
export function pairDeadlines(s:AssemblySnapshot,index:number,time:number){
  if(s.difficulty!==4||s.stage!=='inserting'||!s.second)return [];
  const own=coreTravel(s,index)?.step_times,other=coreTravel(s,1-index)?.step_times;
  return [2,3,5,6].flatMap(step=>{
    const at=other?.[step-2];
    if(own?.[step-2]!=null||at==null)return [];
    return [{step,left:tenthsLeft(at+5-time)}];
  });
}

export type CoreJob={core:number;attempt:number;step:2|3|4|5|6;paired?:boolean};
export type CoreInput={assembly_core?:number;assembly_insert?:boolean;assembly_lift?:boolean;
  assembly_flip?:boolean;assembly_rotate?:number;assembly_rotate2?:number;assembly_confirm?:boolean};

// A paired command starts on the same step. Once one side finishes, keep
// driving the other without sending the next operation or an early confirm.
export function pairedStep(s:AssemblySnapshot,r:Robot){
  if(s.difficulty!==4||r.arm_count!==2||!s.second||s.cores.length!==2)return null;
  const a=nextCoreStep(s,s.cores[0]),b=nextCoreStep(s,s.cores[1]);
  return a&&a===b?a:null;
}
export function jobActive(s:AssemblySnapshot,selected:number,job:CoreJob){
  if(job.attempt!==s.attempt||job.core!==selected)return false;
  return s.cores.some(c=>(job.paired||c.core===selected)&&nextCoreStep(s,c)===job.step);
}

export function coreInput(s:AssemblySnapshot,r:Robot,time:number,selected:number,job:CoreJob|null):CoreInput{
  if(!r.alive||r.weak||r.red_card||!onAssemblyCard(r)||s.stage!=='inserting'||time<s.ready_at)return {};
  if(job?.paired){
    if(r.arm_count!==2||s.difficulty!==4||!s.second||!jobActive(s,selected,job))return {};
    const pending=s.cores.filter(c=>nextCoreStep(s,c)===job.step);
    if(pending.length===1){
      const core=pending[0].core;
      return coreInput(s,r,time,core,{...job,core,paired:false});
    }
    if(pending.length!==2||!pairedStep(s,r))return {};
    const each=(core:number)=>coreInput(s,r,time,core,{...job,core,paired:false});
    const both={...each(0),...each(1),assembly_core:2};
    if(job.step===5){
      both.assembly_rotate=pending.find(c=>c.core===0)!.target_rotation;
      both.assembly_rotate2=pending.find(c=>c.core===1)!.target_rotation;
    }
    return both;
  }
  const c=s.cores.find(item=>item.core===selected);
  if(!c||c.confirmed||!coreTravel(s,selected))return {};
  const command:CoreInput=s.difficulty===4?{assembly_core:selected}:{};
  if(!job||job.core!==selected||job.attempt!==s.attempt||job.step!==nextCoreStep(s,c))return command;
  switch(job.step){
    case 2:command.assembly_insert=true;break;
    case 3:command.assembly_lift=true;break;
    case 4:command.assembly_flip=true;break;
    case 5:
      if(c.operation!=='rotating')break;
      if(selected===1&&r.arm_count===2)command.assembly_rotate2=c.target_rotation;
      else command.assembly_rotate=c.target_rotation;
      break;
    case 6:
      if(time>=s.retry_at)command.assembly_confirm=true;
      break;
  }
  return command;
}
