import {useEffect,useLayoutEffect,useRef,useState,type MutableRefObject,type ReactNode} from 'react';
import {Coins,Layers,Sword,ShieldCheck,Swords,Shield,Move} from 'lucide-react';
import {unitsOnBoard,frameSeason,ROLE_NAMES,is42,type RenderFeed,type Arena,type Frame,type MatchEvent,type PilotView,type Robot,type TeamId} from './types';
import {CoreConsole,DriveMenu,DriveStart,FoldStatus,RuneProgress} from './DriveHud';
import {RunePress,runeAvailability} from './pilotRune';
import {assemblyActive,canExtractCore,coreInput,jobActive,onAssemblyCard,pairDeadlines,coreName,type AssemblySnapshot,type CoreJob} from './pilotHud';
import {directFold,fortressHint,fortressReserve,nextFold} from './pilotHud';
import {RespawnPanel} from './RespawnPanel';
import {FPV_EYE_LIFT,liveAlpha} from './world';
import {logisticsOf} from './logistics';
import {ammoLimit,ammoPrices,assemblyExitLeft,disengageWait,impactSector,inSupply,respawnClock,supplyHint,pilotMask,postureWindow,remoteHealCostFor,reviveCostFor,type AmmoEconomy} from './pilotHud';
import {lobScope,pilotAim} from './scope';
import {robotBuffs,type BuffChip} from './buffs';
import {BuffChips} from './BuffChips';
import {assemblyFailText,assemblyRefusedText} from './assemblyNotes';
import {lobPoint as lobPointAt,lockTarget as lockTargetAt,lockRune,type RuneLock,shortest} from './aiming';
import {GroundSight,RoleInstruments} from './OperatorHud';
import './pilot.css';

// Check orders and heat at the simulation's 20 Hz cadence. The runner holds a
// level for 350 ms (PLAYER_COAST), so unchanged steering only needs a refresh.
const SEND_MS=50;
const REFRESH_MS=SEND_MS*2;
const NUDGE_MS=12;
// The first-person lens is 64°, so one mouse pixel has to turn the gimbal further than it did on
// the old 80° view for the same hand movement; keeping the ratio keeps the aim familiar.
// The lobbed-fire sight magnifies only its aperture (2.5×), so the mouse is slowed by the same
// factor while it is on the eye; the field around it stays at the plain first-person scale.
const LOB_SCALE=2.5;
// The 42 mm shell on its flat arc carries about 21 m; past that the crosshair cannot be the impact
// point any more, so the cockpit says so instead of firing a round that falls short.
const LOB_MAX_RANGE=20.5;
const FPV_DEGREES=64,FOV_SCALE=FPV_DEGREES/80;
export const YAW_SENSITIVITY=.0042*FOV_SCALE,PITCH_SENSITIVITY=.0032*FOV_SCALE;
const PITCH_MIN=-.26,PITCH_MAX=.78;
// A single locked-pointer discontinuity can turn both the camera and the
// chassis by nearly 180°. Reject a sample that crosses half the plain lens.
// Apply the limit before zoom and per sample so a whole flick in one draw
// still turns through its full angle, even if one sample was a cursor warp.
const MAX_SAMPLE_TURN=FPV_DEGREES*Math.PI/360;
function applyMouseMotion(aim:PilotView,event:MouseEvent,zoom:number){
  const samples=(event as PointerEvent).getCoalescedEvents?.();
  const {yaw,pitch}=aim;
  for(let i=0;i<(samples?.length||1);i++){
    const sample=samples?.[i]??event;
    const dx=sample.movementX*YAW_SENSITIVITY,dy=sample.movementY*PITCH_SENSITIVITY;
    if(!Number.isFinite(dx)||!Number.isFinite(dy)||Math.max(Math.abs(dx),Math.abs(dy))>MAX_SAMPLE_TURN)continue;
    aim.yaw+=dx*zoom;
    aim.pitch=Math.min(PITCH_MAX,Math.max(PITCH_MIN,aim.pitch-dy*zoom));
  }
  return aim.yaw!==yaw||aim.pitch!==pitch;
}
// Key aim follows at the same +20 % cadence as the mouse (was 3.4 / 1.9 rad/s).
const KEY_YAW_RATE=4.1,KEY_PITCH_RATE=2.3;
// Holding a turn key for this long ramps the keyboard rate up to double, so tap-aim stays precise
// while a long slewing turn does not feel sticky.
const KEY_RAMP=0.7;
// How fast the eye borrows the gun's angle while the aim assist is locked (rad/s of blend). 16.8 is
// the old 14 + 20 %, so the view settles onto a lock as promptly as the gun arrives on it.
const LOCK_FOLLOW=16.8;
// The assist's own geometry and limits live in `aiming.ts`; nothing here needs to repeat them.
// 小陀螺: the chassis spins under a gimbal that keeps the world aim, like the reference simulator's
// standard mecanum spin. The engine caps a chassis yaw command at ±12 rad/s. A pilot spins with the
// yaw motors' burst authority (`yaw_boost`), which is what makes the hull twice as fast as the
// rated motors allow: measured 10.3 rad/s against 5.0 rad/s for the same chassis without it.
const SPIN_MAX=12,SPIN_MARGIN=.9,SPIN_LUNGE=1.9;
// Supercapacitor dump: the engine's chassis budget is capped at 200 W and anything above the
// robot's own limit is drawn from the supercap (1800 J), so holding C asks for the full budget.
const SUPERCAP_POWER=200;
// Wheel-legged jump, tuned to the engine's leg thrust: crouch, push, then absorb. The latest
// spec halves the jump authority to keep the leap manageable while the chassis remains stable in air.
const JUMP_STRENGTH=.5,JUMP_CROUCH_MS=200,JUMP_LAND_MS=500,JUMP_TIMEOUT_MS=1800;
// The engine owns preload, extension, tuck and damping. One accepted
// command starts a whole cycle, independent of browser/network cadence.
const SERIAL_JUMPS={
  quick:{strength:.25,cycle:550},
  high:{strength:.5,cycle:800},
};
function serialJumpKey(model:number|undefined,e:Pick<KeyboardEvent,'code'|'repeat'|'ctrlKey'|'metaKey'|'altKey'|'isComposing'>){
  if(model!==305||e.repeat||e.isComposing||e.ctrlKey||e.metaKey||e.altKey)return;
  if(e.code==='Space')return 'quick';
  if(e.code==='KeyZ')return 'high';
}
const EXIT_KEYS=new Set(['KeyW','KeyA','KeyS','KeyD','ArrowLeft','ArrowRight','ArrowUp','ArrowDown']);
const HELD_KEYS=['Space','KeyF','KeyI','KeyJ','KeyW','KeyA','KeyS','KeyD','KeyX','KeyC','ShiftLeft','ShiftRight','ArrowLeft','ArrowRight','ArrowUp','ArrowDown'];

type PilotAction={move:[number,number];aim:number;pitch:number;fire:boolean;brake?:boolean;power?:number;yaw_rate?:number;yaw_boost?:number;heading?:number;leg_height?:number;jump?:number;climb?:number;rune_start?:boolean;rune_target?:RuneLock&{last_shot_time?:number};buy_ammo?:{remote:boolean;amount?:number};remote_heal?:boolean;revive?:boolean;install_launcher?:boolean;pick_unit?:boolean;return_unit?:number;assembly?:number;assembly_insert?:boolean;assembly_lift?:boolean;assembly_flip?:boolean;assembly_rotate?:number;assembly_confirm?:boolean;assembly_extract?:boolean;assembly_cancel?:boolean;aim_point?:[number,number,number];posture?:Posture;posture_enhanced?:boolean;confirm_revive?:boolean};
// The 2027 sentry fights from one of three stances; the engine switches them through the same
// per-robot action channel the rest of the pilot's commands use.
export type Posture='attack'|'defense'|'move';
export const POSTURE_NAMES:Record<Posture,string>={attack:'进攻',defense:'防御',move:'移动'};
const POSTURE_OPTIONS=[
  {id:'attack' as const,normal:'冷却 ×3',decayed:'冷却 ×2',enhanced:'射击无热量',Icon:Swords},
  {id:'defense' as const,normal:'防御 50%',decayed:'防御 25%',enhanced:'防御 99%',Icon:Shield},
  {id:'move' as const,normal:'功率 ×1.5',decayed:'功率 ×1.2',enhanced:'功率 200 W',Icon:Move},
];

export function PostureChoices({robot,time,choose,selected}:{robot:Robot;time:number;selected?:{posture:Posture;posture_enhanced:boolean};choose:(value:Posture,enhanced:boolean)=>void}){
  const {cooldown}=postureWindow(robot,robot.posture??'move',time);
  return <>
    <div className="pilot-posture-options">
      {POSTURE_OPTIONS.map(({id,normal,decayed,enhanced,Icon})=>{
        const active=(selected??robot).posture===id,isEnhanced=(selected??robot).posture_enhanced;
        const budget=postureWindow(robot,id,time);
        const name=POSTURE_NAMES[id];
        return <div key={id}>
          <button aria-pressed={active&&!isEnhanced} disabled={cooldown>0} onClick={()=>choose(id,false)}>
            <Icon size={17} aria-hidden="true"/>
            <b>{name}</b><small>{budget.decayed?decayed:normal}</small>
          </button>
          <button className="enhanced" aria-pressed={active&&!!isEnhanced}
            disabled={cooldown>0||budget.enhancedLeft===0} onClick={()=>choose(id,true)}>
            <b>强化{name}</b><small>{enhanced}</small>
            <span>{budget.enhancedLeft>0?`剩 ${budget.enhancedLeft.toFixed(1)} s`:'已用尽'}</span>
          </button>
        </div>;
      })}
    </div>
    <p className="pilot-posture-foot">{cooldown>0?`切换冷却 ${cooldown.toFixed(1)} s`:'切换冷却 5 秒'} · 每种姿态可独立强化 15 秒</p>
  </>;
}

const wrap=(a:number)=>((a%(Math.PI*2))+Math.PI*2)%(Math.PI*2);
const pct=(value:number,max:number)=>`${Math.max(0,Math.min(1,max>0?value/max:0))*100}%`;

// Only identical steering levels may be coalesced. Explicit orders, assist,
// transformations and every change of trigger state stay in the ordered lane.
const LEVEL_FIELDS=new Set(['move','aim','pitch','fire','yaw_rate','power','brake','heading','yaw_boost','leg_height']);
function steeringCadence(){
  let previous='',last=0,refreshing=false,revision=0;
  return (action:PilotAction,assist:string|undefined,edge:boolean,now:number)=>{
    const level=!assist&&Object.keys(action).every(k=>LEVEL_FIELDS.has(k))?JSON.stringify(action):'';
    const refresh=!edge&&level!==''&&previous===level;
    if(refresh&&(refreshing||now-last<REFRESH_MS))return null;
    if(refresh)refreshing=true;
    previous=level;last=now;
    const id=++revision;
    return {
      refresh,
      canPipeline:!edge&&!refresh&&!!level,
      // The server accepts a strictly increasing input sequence. A late,
      // superseded refresh cannot change a newer state or report its 409.
      failed(){if(id!==revision)return false;previous='';return true;},
      done(){if(refresh)refreshing=false;},
    };
  };
}

function command(yaw:number,pitch:number,keys:Set<string>,spin=0,options:{fire:boolean;boost:boolean;limit:number;legHeight?:number|null;jump?:number|null;climb?:boolean;twoWheels?:boolean}):PilotAction{
  const forward=(keys.has('KeyW')?1:0)-(keys.has('KeyS')?1:0);
  // While spinning, A/D choose the rotation direction instead of strafing.
  const strafe=spin?0:(keys.has('KeyD')?1:0)-(keys.has('KeyA')?1:0);
  let mx=0,my=0;
  if(forward||strafe){
    // Engine axes: forward is (cos yaw, sin yaw), screen right is (-sin yaw, cos yaw).
    const dx=Math.cos(yaw)*forward-Math.sin(yaw)*strafe;
    const dy=Math.sin(yaw)*forward+Math.cos(yaw)*strafe;
    const length=Math.hypot(dx,dy);
    mx=dx/length;my=dy/length;
  }
  // Releasing the throttle sends a zero move on purpose: powered motors then hold the chassis and
  // brake at the model's brake force, which stops it in a fraction of the time that driving
  // backwards against the motion would (that route is limited by motor power and even overshoots
  // into reverse), and it cannot creep backwards once the robot has stopped.
  const driving=!!forward||!!strafe;
  const action:PilotAction={move:[mx,my],aim:wrap(yaw),pitch:Math.min(PITCH_MAX,Math.max(PITCH_MIN,pitch)),fire:options.fire};
  // Use the same absolute world bearing as the gimbal even at rest. A yaw
  // rate of zero would override the heading servo. Shift spins.
  if(spin)action.yaw_rate=spin;
  else{
    action.heading=action.aim;
    // Two-wheel robots cannot strafe. Turn only for the lateral component
    // and drive S in reverse; never pick the opposite nose from a stale pose.
    if(options.twoWheels&&strafe){
      const course=Math.atan2(my,mx);
      action.heading=wrap(forward<0?course+Math.PI:course);
    }
  }
  // The pilot uses the robot's current power budget while driving and spinning. A dedicated
  // supercap dump is only used when C is held; otherwise the engine runs on the chassis' own limit.
  if(options.boost)action.power=SUPERCAP_POWER;
  else if(driving)action.power=Math.min(SUPERCAP_POWER,Math.max(1,Math.round(options.limit)));
  // Small-spin burst authority is only unlocked by the capacitor dump; otherwise the hull follows the
  // chassis' rated yaw power and stays predictable.
  if(spin&&options.boost)action.yaw_boost=1;
  if(options.legHeight!==null&&options.legHeight!==undefined)action.leg_height=options.legHeight;
  if(options.jump)action.jump=options.jump;
  // Step-climbing mode: the legs mount a kerb or stair the chassis is touching.
  if(options.climb&&keys.has('KeyX'))action.climb=1;
  return action;
}

// The assist itself lives in `aiming.ts` (pure geometry, tested without a browser); this only pins
// the cockpit's own eye height to it.
export const lockTarget=(robot:Robot,robots:Robot[],arena:Arena,view:{yaw:number;pitch:number},frame:Frame,keep?:string|null)=>
  lockTargetAt(robot,robots,arena,view,frame,keep,FPV_EYE_LIFT);

// Lock readout: a structure has no slot number, and its colour follows the actual owner (an
// outpost rebuilt by the other team is labelled with the team that holds it).
function lockLabel(id:string,frame:Frame,side?:TeamId){
  const robot=frame.robots.find(r=>r.id===id);
  if(robot)return `${robot.team==='red'?'红方':'蓝方'} ${robot.slot} 号`;
  const [key,...rest]=id.split('_');
  const labelSide=(side??key)==='red'?'红方':'蓝方';
  const kind=rest.join('_');
  if(kind==='base')return `${labelSide} 基地装甲`;
  if(kind==='outpost')return `${labelSide} 前哨站装甲`;
  return '装甲板';
}

// The impact point under the crosshair for a lobbed shell, at the cockpit's own eye height.
const lobPoint=(robot:Robot,frame:Frame,yaw:number,pitch:number)=>lobPointAt(robot,frame,yaw,pitch,FPV_EYE_LIFT);



// The team's resource dispenser: the pickup point the arm has to reach, so the cockpit can tell a
// pilot where to park and refuse a grab that the arm could never reach. The wrist only arrives
// from one arm-length out, on the dispenser's own side; that is the same park point the SDK's
// `resource_pickup_point` uses, and a two-arm mast is shorter so it stands closer to the hub.
type ResourceSpot={x:number;y:number;dir:[number,number];reach:number};
const resourceSpot=(robot:Robot|null,frame?:Frame):ResourceSpot|null=>{
  if(!robot||!frame)return null;
  const team=frame.teams[robot.team];
  if(team.resource_units){
    const target=team.resource_units.find(unit=>unit.instance===team.resource_target);
    const reach=(robot.arm_count??1)>=2?.48:.60;
    if(target)return {x:target.bore[0]+target.axis[0]*.075,y:target.bore[1]+target.axis[1]*.075,
      dir:[target.feed[0],target.feed[1]],reach};
    const seats=team.resource_units.filter(unit=>unit.available);
    if(!seats.length)return null;
    const mean=(k:number)=>seats.reduce((s,u)=>s+u.bore[k]+u.axis[k]*.075,0)/seats.length;
    return {x:mean(0),y:mean(1),dir:[seats[0].feed[0],seats[0].feed[1]],reach};
  }
  const fixtures=(frame.arena as {field_geometry?:{fixtures?:{kind?:string;team?:TeamId;pick_point?:number[];pick_dir?:number[]}[]}}|undefined)?.field_geometry?.fixtures;
  const found=fixtures?.find(f=>f.kind==='resource'&&f.team===robot.team);
  if(!found?.pick_point)return null;
  return {x:found.pick_point[0],y:found.pick_point[1],dir:[found.pick_dir?.[0]??0,found.pick_dir?.[1]??0],reach:(robot.arm_count??1)>=2?.48:.60};
};

// Leaving the resource zone cancels a grab, but standing anywhere inside it is not enough: the
// extension joint clamps at 0.7 m, so a unit more than a hand's width past the park point never
// arrives and the grab used to sit at "approaching 0%" forever. The cockpit only starts a grab
// inside the zone, within arm's reach of the unit and roughly facing the dispenser, and the
// guidance uses the same numbers.
const PICK_REACH_SLACK=.22,PICK_FACING=Math.PI/3;

const canOrderAmmo=(robot:Robot,frame:Frame)=>!!ammoKind(robot)&&(robot.role!=='sentry'||frameSeason(frame)==='2027');
const ammoKind=(robot:Robot|null)=>is42(robot?.role)?'42mm':robot?.role==='infantry'||robot?.role==='sentry'?'17mm':null;
// Heat a round adds, straight from the rulebook (`/api/health`). `null` means the value is not
// known yet; a sentry in enhanced attack posture and a heavy's launcher-install shot add none.
type HeatRules=Record<string,Record<string,number>>;
const shotHeatFor=(robot:Robot|null,rules:HeatRules|null,season:string):number|null=>{
  if(!robot)return null;
  if((robot.posture==='attack'&&robot.posture_enhanced)||(robot.role==='heavy'&&robot.launcher==='fitted'))return 0;
  const kind=ammoKind(robot);
  if(!kind)return null;
  const value=rules?.[season]?.[kind];
  return typeof value==='number'&&Number.isFinite(value)?value:null;
};
// The trigger keeps at least one full round plus a little headroom free. Using the measured jump
// when it is higher adapts to a modified weapon; before the rules arrive, half the barrel is a
// deliberately conservative stand-in so the first burst cannot cross the limit.
export const shotBudgetFor=(robot:Robot|null,rules:HeatRules|null,season:string,measured:number):number=>{
  const rule=shotHeatFor(robot,rules,season);
  if(rule===0)return 0;
  return Math.max(measured,rule??0)||Math.max(1,(robot?.max_heat||0)/2);
};
export const heatReserveFor=(budget:number,maxHeat:number):number=>budget>0?Math.max(budget*1.15,maxHeat*.05):0;
// 小陀螺 rate for this model: the engine's chassis yaw cap, scaled from the model's own gimbal slew
// so a slow turret does not out-turn its hull. The supercap behind C asks for the whole 12 rad/s.
function spinRateFor(frame:Frame,robot:Robot|null,boost=false){
  if(boost)return SPIN_MAX;
  const slot=String(robot?.model_slot??robot?.slot??'');
  const design=(frame.robot_models as Record<string,{turret_yaw_rate_rad_s?:number}>|undefined)?.[slot];
  const turret=design?.turret_yaw_rate_rad_s??5.5;
  return Math.min(SPIN_MAX,turret*SPIN_MARGIN*SPIN_LUNGE);
}

type LegRange={min:number;nominal:number;max:number};
// The leg travel of a wheel-legged chassis, or null for everything else: `capabilities.jump` is
// what the engine checks before it accepts `jump`/`leg_height` at all.
function legRangeFor(frame:Frame,robot:Robot|null):LegRange|null{
  if(!robot)return null;
  const slot=String(robot.model_slot??robot.slot??'');
  const design=(frame.robot_models as Record<string,{capabilities?:{jump?:boolean};leg_min_m?:number;leg_nominal_m?:number;leg_max_m?:number}>|undefined)?.[slot];
  if(!design?.capabilities?.jump)return null;
  const min=design.leg_min_m??.12,nominal=design.leg_nominal_m??.245,max=design.leg_max_m??.39;
  return {min,nominal,max};
}

// How tall a step this chassis can mount with its legs; 0 means it has no step-climb mode.
function stepClimbFor(frame:Frame,robot:Robot|null){
  const slot=String(robot?.model_slot??robot?.slot??'');
  const design=(frame.robot_models as Record<string,{step_climb_m?:number}>|undefined)?.[slot];
  return (robot as (Robot&{step_climb_m?:number})|null)?.step_climb_m??design?.step_climb_m??0;
}

// Supercapacitor capacity comes from the hardware table, so the arc shows real joules.
function supercapNominalFor(frame:Frame,robot:Robot|null){
  const slot=String(robot?.model_slot??robot?.slot??'');
  const design=(frame.robot_models as Record<string,{supercap_nominal_j?:number}>|undefined)?.[slot];
  const nominal=design?.supercap_nominal_j;
  return nominal&&nominal>0?nominal:1800;
}

// Keep this layer below the broadcast and seat HUDs, outside their stacking contexts.
export function VideoInterruption({title,seconds}:{title:string;seconds?:number}){
  return <>
    <div className="pilot-video-veil" aria-hidden="true"/>
    <div className="pilot-video-note" role="status">
      <b>{title}</b>
      <small>{seconds===undefined?'图传中断 · 枪管冷却至零后恢复':(Math.ceil(seconds*10)/10).toFixed(1)+' s'}</small>
    </div>
  </>;
}

function AimRing({robot,heatBlocked,lob,launcherUnlocked,time,reserve,children,speed}:{
  speed?:number;children?:ReactNode;time:number;reserve:number;
  robot:Robot;heatBlocked:boolean;lob:boolean;launcherUnlocked:boolean;
}){
  const heat=robot.max_heat>0?Math.max(0,Math.min(1,robot.heat/robot.max_heat)):0;
  const shot=robot.last_shot_time;
  const firing=shot!=null&&shot>0&&time>=shot&&time-shot<.2;
  const kind=ammoKind(robot);
  const lock=robot.heat_permanent_lock?'永久热锁':robot.overheated?'过热冷却'
    :robot.overspeed_permanent_lock?'永久超速锁定':robot.overspeed_locked?'超速锁定'
    :robot.weak?'虚弱禁发':robot.launcher_fault?'发射机构故障':robot.role==='heavy'&&robot.launcher!=='installed'
    ?(robot.launcher==='fitted'?(launcherUnlocked?'首发定装':'未解锁'):robot.launcher==='installing'?'安装中':'未安装')
    :robot.ammo<=0&&!reserve?'弹量耗尽':'';
  const tone=robot.overheated||robot.heat_permanent_lock?'#ff7161':heatBlocked?'#ffbc52':'#f9e195';
  return <>
    {!lob&&<GroundSight heat={heat} armed={!!kind&&(robot.role!=='heavy'||robot.launcher==='installed'||robot.launcher==='fitted'&&launcherUnlocked)} guides={robot.role==='infantry'}/>}
    {children}
    {kind&&<div className={`pilot-readout ${lob?'scoped':''}`} aria-label="弹量与热量">
      <span>射击初速度</span><b>{shot==null||shot<0?'0.0':speed?.toFixed(1)??'—'}</b>
      <span>允许发弹量</span>
      <div className={'pilot-ammo'+(firing?' firing':'')+(reserve?' reserve':'')}><b className={robot.ammo<=0&&!reserve?'empty':''}>{reserve||robot.ammo}</b><i>发</i><em>{reserve?'堡垒 · ':''}{kind}</em></div>
      {reserve>0&&<small>机载弹量 {robot.ammo} 发</small>}
      {robot.max_heat>0&&<small className="barrel-reading" style={{color:tone}}>热量 {Math.round(robot.heat)} / {Math.round(robot.max_heat)}</small>}
      {lock&&<strong>{lock}</strong>}
    </div>}
  </>;
}

function DriveStrip({robot,capNominal,boost,headingRef,disengage}:{
  robot:Robot;capNominal:number;boost:boolean;headingRef:MutableRefObject<SVGGElement|null>;disengage:number;
}){
  const power=robot.power_w,limit=robot.power_limit;
  const cap=robot.supercap_energy_j;
  return <>
    <div className="pilot-drive" aria-label="底盘遥测">
    <svg viewBox="0 0 96 96" aria-label="车头方向">
      <g ref={headingRef}>
        <path d="M15 16V81H81V16" fill="none" stroke="#44ffeb" strokeWidth="4"/>
        <path d="M48 2L42 18H46V55H50V18H54Z" fill="#ff587c"/>
      </g>
    </svg>
    <kbd>H</kbd><span className="operator-supply">{disengage>0?`脱战还需 ${Math.ceil(disengage)} s，暂不可远程补给`:'按 H 打开远程补给面板'}</span>
    <div className="pilot-speed">
      <span>{robot.powered===false?'底盘断电':'底盘速度'}</span>
      <div><b>{Math.hypot(robot.vx,robot.vy).toFixed(1)}</b> m/s</div>
    </div>
    <div className={power>limit?'excess':''}>
      <span>底盘功率</span>
      <div><b>{Math.round(power)}</b> / {Math.round(limit)} W</div>
      <i><em style={{width:pct(power,limit)}}/></i>
    </div>
    </div>
    {cap!==undefined&&<div className="pilot-cap" data-level={cap<=.25*capNominal?'low':cap<=.6*capNominal?'mid':'high'}>
      <span>{boost?'超电输出':'超级电容'}</span>
      <div><b>{Math.round(cap)}</b> J</div>
      <i><em style={{width:pct(cap,capNominal)}}/></i>
    </div>}
  </>;
}

function Vitals({robot,thresholds,portrait,launcherUnlocked,disengage,chips,clearing=false,time,reserve=false}:{robot:Robot;clearing?:boolean;time:number;thresholds:number[];portrait?:string;launcherUnlocked:boolean;disengage:number;chips?:BuffChip[];reserve?:boolean}){
  const level=Math.max(1,robot.level||1);
  // Rules thresholds define each level's span; without them fall back to the even 550 curve.
  const floor=thresholds[level-1]??(level-1)*550,ceiling=thresholds[level]??level*550;
  const xp=ceiling>floor?pct((robot.experience??0)-floor,ceiling-floor):'100%';
  const hp=Math.max(0,Math.ceil(robot.hp)),maxHp=Math.max(1,Math.ceil(robot.max_hp));
  const buffer=Math.round(robot.buffer_energy_j??0);
  const posture=robot.role==='sentry'&&robot.posture?POSTURE_NAMES[robot.posture]:'';
  const stance=robot.role==='sentry'&&robot.posture?postureWindow(robot,robot.posture,time):null;
  const powered=clearing||(robot.alive&&robot.powered!==false);
  // Over-power cut: the drive is offline for the penalty window while the battery still holds charge.
  const chassisOverload=robot.alive&&robot.powered===false&&(robot.battery_remaining_wh??0)>.5;
  // The 42 mm module only draws power once the rules unlock it and it is bolted on; an empty
  // magazine, an overheated barrel or a locked gun cuts the same bus. Everything re-arms by itself
  // as soon as the engine clears the fault, so the chips follow the frame instead of a local latch.
  const launcherReady=robot.role!=='heavy'||robot.launcher==='installed'||(robot.launcher==='fitted'&&launcherUnlocked);
  const launcherLive=robot.alive&&!robot.weak&&launcherReady&&(robot.ammo>0||reserve)&&!robot.overheated&&!robot.heat_permanent_lock&&!robot.launcher_fault&&!robot.overspeed_locked&&!robot.overspeed_permanent_lock;
  // An over-power penalty or a flat battery cuts the drive only: the gimbal and the gun keep their
  // own supply, so those lamps stay green while the chassis lamp goes red.
  const modules:[string,boolean][]=[
    ['供电',robot.alive||clearing],
    ['底盘',powered],
    ['云台',robot.alive||clearing],
    ['发射机构',launcherLive],
    ['装甲',robot.alive&&!robot.red_card],
    ['超电',robot.alive],
  ];
  return <div className={`pilot-vitals team-${robot.team} ${robot.alive||clearing?'':'is-dead'}`} aria-label="机体状态">
    <div className="vitals-top">
      <div className="vitals-badge">
        <b className="vitals-level" aria-label={`等级 ${level}`}>LV {level}</b>
        <i className="vitals-exp" aria-label={`经验 ${Math.round(Number.parseFloat(xp))}%`} style={{'--xp':xp} as React.CSSProperties}><em style={{height:xp}}/></i>
        <span className="vitals-face">
          <span className="vitals-face-art">{portrait?<img src={portrait} alt="" draggable={false}/>:<em>{robot.role==='heavy'?'重装':ROLE_NAMES[robot.role]}</em>}</span>
          <b className="vitals-slot" aria-label={`${robot.slot} 号机器人`}>{robot.slot}</b>
        </span>
      </div>
      <div className="vitals-bars">
        {(posture||!!chips?.length)&&<div className="vitals-tags">
          {posture&&<span className={`vitals-posture ${robot.posture_enhanced?'enhanced':''}`}><ShieldCheck size={11} aria-hidden="true"/>{posture}姿态{robot.posture_enhanced&&stance?` · 强化 ${stance.enhancedLeft.toFixed(1)} s`:stance?.decayed?' · 衰减':''}</span>}
          {!!chips?.length&&<BuffChips chips={chips} size={11} className="vitals-buffs"/>}
        </div>}
        <div className="vitals-hp-row">
          <div className="vitals-hp" role="meter" aria-label="生命值" aria-valuemin={0} aria-valuemax={maxHp} aria-valuenow={hp}>
            <i style={{width:pct(robot.hp,robot.max_hp)}}/>
            <span>{hp} / {maxHp}</span>
          </div>
          <span className={`vitals-disengage ${disengage>0?'':'is-idle'}`} aria-hidden={disengage<=0} title={disengage>0?'仍在交战：脱战后才能远程补给':undefined}><Sword size={12} aria-hidden="true"/>{Math.max(0,Math.ceil(disengage))}<small>s 脱战</small></span>
        </div>
        <div className="vitals-buffer-row">
          <span className="vitals-buffer-label">缓冲 {buffer} J</span>
          <div className="vitals-buffer" aria-label={`缓冲能量 ${buffer} 焦耳`}>
            <i style={{width:pct(robot.buffer_energy_j??0,60)}}/>
          </div>
          {robot.max_heat>0&&<span className="operator-heat"><i style={{width:pct(robot.heat,robot.max_heat)}}/><span>热量 {Math.round(robot.heat)} / {Math.round(robot.max_heat)}</span></span>}
          {chassisOverload&&<span className="vitals-overload" role="status" title="底盘缓冲能量耗尽，超功率保护断电 5 秒">底盘超限</span>}
        </div>
      </div>
    </div>
    <div className="vitals-modules" aria-label="机器人系统状态">
      {modules.map(([name,on])=><span key={name} className={`vitals-module ${on?'is-on':'is-off'}`} aria-label={`${name}${on?'已上电':'断电'}`} title={`${name}${on?'已上电':'断电'}`}><i/>{name}</span>)}
    </div>
  </div>;
}

// Rules' 42 mm unlock: difficulty 3 completed, or the clock past the published unlock second.
const launcherUnlockedFor=(frame:Frame,robot:Robot|null)=>
  !!robot&&((frame.teams[robot.team]?.completed_difficulties??[]).includes(3)
    || (frame.time??0)+1e-8>=(frame.teams[robot.team]?.launcher_unlock_s??0));

// The two long jobs a heavy robot does with its hands — grabbing an energy unit and bolting the 42 mm
// launcher on — both take a second or two of standing still. Neither published anything on screen
// beyond a one-line hint, so a pilot could not tell a job that was running from one that had been
// refused. This is the same instrument panel for both: a named bar with the percentage, and for the
// grab the arm stage it is in.
const PICK_STAGE:{[stage:string]:string}={approaching:'对准能量单元外壁',gripping:'夹爪侧向抱紧外壁',lifting:'沿对称轴取出',stowing:'收入弹仓'};
function WorkProgress({robot}:{robot:Robot}){
  const grab=robot.unit_pickup,installing=robot.launcher==='installing';
  if(robot.role!=='heavy'||(!grab&&!installing)||grab?.stage==='carrying')return null;
  const share=grab?Math.max(0,Math.min(1,grab.progress??0)):Math.max(0,Math.min(1,robot.launcher_progress??0));
  const title=grab?'取矿':`装配 42 mm 发射机构`;
  const detail=grab?(PICK_STAGE[grab.stage]??grab.stage):'留在工位内按住 J 直到装配完成';
  return <div className={`pilot-work ${grab?'pick':'install'}`} role="progressbar" aria-label={title} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(share*100)}>
    <div className="pilot-work-head"><b>{title}</b><em>{Math.round(share*100)}%</em></div>
    <div className="pilot-work-track"><i style={{width:`${share*100}%`}}/></div>
    <small>{detail}</small>
  </div>;
}

// Audience first-person view: the same bottom-left strip the pilot reads, driven by the chassis the
// camera is riding. No cockpit controls hang off it, so spectating keeps the plain field.
export function SpectatorVitals({frame,robot,portrait}:{frame:Frame;robot:Robot;portrait?:string}){
  const [thresholds,setThresholds]=useState<number[]>([]);
  useEffect(()=>{let live=true;fetch('/api/health').then(r=>r.json()).then(v=>{if(live&&Array.isArray(v?.experience?.thresholds))setThresholds(v.experience.thresholds);}).catch(()=>undefined);return()=>{live=false;};},[]);
  return <Vitals robot={robot} time={frame.time} thresholds={thresholds} portrait={portrait} launcherUnlocked={launcherUnlockedFor(frame,robot)} disengage={disengageWait(frame,robot)} chips={robotBuffs(robot,frame)}/>;
}


type CockpitProps={
  frame:Frame;feed:MutableRefObject<RenderFeed>;active:string;view:MutableRefObject<PilotView|null>;
  jumpMarks:MutableRefObject<boolean>;
  open:boolean;onOpen:(open:boolean)=>void;paused:boolean;onError:(message:string)=>void;
  fullscreen:boolean;onFullscreen:()=>void;portrait?:string;countdown:number|null;countdownSample?:number;broadcastCountdown?:boolean;
  lan?:boolean;matchId:string;onExit:()=>void;onWatch:()=>void;sound:boolean;onSound:()=>void;
  sendInput:(body:{team:TeamId;slot:number;action:unknown;assist?:string},onOrdered?:()=>void)=>Promise<unknown>;
};

// The room owns the transport and credentials. A new match gets a fresh seat,
// even when it reuses the same robot ID. A changed selection cannot rebind it.
export function PlayerCockpit(props:CockpitProps){
  return <DriveSession key={props.matchId} {...props}/>;
}

function DriveSession({frame,feed,active,view,open,onOpen,paused,onError,fullscreen,onFullscreen,
  portrait,countdown,countdownSample,broadcastCountdown,lan,matchId,onExit,onWatch,sound,onSound,sendInput,jumpMarks}:CockpitProps){
  const [seat]=useState(()=>active);
  const piloted=frame.robots.find(r=>r.id===seat&&r.role!=='aerial')??null;
  const bound=useRef<Pick<Robot,'team'|'slot'>|null>(null);
  if(!bound.current&&piloted)bound.current={team:piloted.team,slot:piloted.slot};
  const activeId=piloted&&piloted.team===bound.current?.team&&piloted.slot===bound.current.slot?piloted.id:null;
  const [locked,setLocked]=useState(false);
  // transform is a held request in physics.rs. Keep the driver's chosen
  // position across a pause, but never carry it to another chassis or life.
  const foldWanted=useRef<boolean|null>(null);
  useLayoutEffect(()=>{if(!activeId||!piloted?.alive||!piloted.transform_allowed)foldWanted.current=null;},
    [activeId,piloted?.alive,piloted?.transform_allowed]);
  const [confirming,setConfirming]=useState(false);
  const [report,setReport]=useState('');
  const callbacks=useRef({onError,onOpen,sendInput});
  callbacks.current={onError,onOpen,sendInput};
  const menu=open||paused;
  const countdownClock=useRef(countdownSample);
  countdownClock.current=countdownSample;
  const preparing=frame.status==='ready'||countdown!==null;
  const enabled=!!activeId&&active===seat&&!menu&&(countdown!==null?countdownSample!==undefined:frame.status==='running')&&!piloted?.red_card;
  const resumeRevive=useRef(false);
  const buyTimer=useRef(0);
  useEffect(()=>{
    if(active!==seat)callbacks.current.onError('驾驶机位不符，本局无法切换机体');
  },[active,seat]);
  const [notice,setNotice]=useState(''),[lockInfo,setLockInfo]=useState<{id:string;distance:number;side?:TeamId}|null>(null);
  // Y opens the sentry's stance switcher; the chosen stance rides the normal action channel.
  const [posturePanel,setPosturePanel]=useState(false);
  // Read by the pointer handlers, which live in an effect that must not re-subscribe on every stance.
  const posturePanelRef=useRef(false);
  posturePanelRef.current=posturePanel;
  const postureWanted=useRef<{posture:Posture;posture_enhanced:boolean}|null>(null);
  const [thresholds,setThresholds]=useState<number[]>([]);
  // Ammunition economy from the server, so the order the cockpit places always matches the
  // price, batch and purchase cap the rulebook will apply.
  const [economy,setEconomy]=useState<Record<string,AmmoEconomy>|null>(null);
  // Per-round heat from the server, so the trigger guard uses the rulebook value instead of
  // guessing from the first burst.
  const [heatRules,setHeatRules]=useState<HeatRules|null>(null);
  const [speeds,setSpeeds]=useState<Record<string,Record<string,number>>>({});
  const heatRulesRef=useRef<HeatRules|null>(null);
  heatRulesRef.current=heatRules;
  // Every notice fades on its own so the view never keeps a stale message.
  useEffect(()=>{if(!notice)return;window.clearTimeout(noticeTimer.current);noticeTimer.current=window.setTimeout(()=>setNotice(''),3500);return()=>window.clearTimeout(noticeTimer.current);},[notice]);
  const keys=useRef(new Set<string>()),inFlight=useRef(false),lastSend=useRef(0),dirty=useRef(false);
  // A press and release can both occur while the previous drive command is in flight.
  const tapFire=useRef(false);
  const sent=useRef<number|null>(null);
  // The raw aim target the hand has built up; `view` (shared with the camera) carries only the
  // gimbal angle that was actually commanded, so the crosshair rides the gun instead of leading it.
  const input=useRef<PilotView|null>(null),nudge=useRef<((now:number)=>void)|null>(null),held=useRef(0);
  // Serial jump phases count physics ticks from the first command, even if
  // Space arrived while another order was still awaiting acknowledgment.
  const jump=useRef<{stage:'idle'|'crouch'|'air'|'land';at:number;seen:boolean;pressed?:number;accepted?:boolean;mode?:keyof typeof SERIAL_JUMPS}>({stage:'idle',at:0,seen:false});
  // One-shot ammo order: true = remote delivery, false = local purchase in the supply zone.
  // `buyPending` is the order stamp, cleared by the engine's own purchase event or by a timeout.
  const buy=useRef<{remote:boolean;amount:number}|null>(null),buyPending=useRef(0),noticeTimer=useRef(0),openRef=useRef(false);
  const lastCoreStage=useRef('');
  // The plate the aim assist currently holds, so an established lock is not traded away every tick.
  const lockId=useRef<string|null>(null);
  // How many warm-up passes the assist has had this match (see the send loop).
  const assistWarm=useRef(0);
  const revive=useRef(false),confirmRevive=useRef(false),healOrder=useRef(0);
  // Local (O) and remote (H) purchase dialogs. While one is open the pointer is released and the
  // pilot's keys are ignored, so the quantity can be picked with the mouse.
  const [store,setStore]=useState<{mode:'local'|'remote';tab:'ammo'|'heal';amount:number}|null>(null);
  // At the resource station hold I to pick up. I selects an assembly level
  // at the plinth. Hold J at the workbench to fit the launcher.
  const [assembly,setAssembly]=useState(false);
  const assemblyOpen=useRef(false);
  assemblyOpen.current=assembly;
  const parkingHeading=useRef<number|undefined>(undefined);
  const coreJob=useRef<CoreJob|null>(null);
  const selectedCore=useRef(0);
  const [,refreshConsole]=useState(0);
  function operateCore(job:CoreJob|null,side=selectedCore.current){
    selectedCore.current=side;
    coreJob.current=job;
    coreAction.current=null;
    setNotice('');
    refreshConsole(value=>value+1);
    nudge.current?.(performance.now());
  }
  // A level order is retried until the engine answers. The rulebook only reads orders on the ticks it
  // runs (`tick % 2 == 0`), so a single fire-and-forget action had roughly a 50 % chance of landing on
  // a tick the engine ignores — which is why clicking a level used to do nothing at all. `until` is
  // the retry window; an `assembly_start` clears it, an `assembly_refused` reports why and clears it.
  const assemblyOrder=useRef<{level:number;until:number}|null>(null);
  // Rule 89's two one-shot commands, sent on the next tick: pull the unit out, or acknowledge a
  // failure so the core can salvage it.
  const coreAction=useRef<'assembly_extract'|'assembly_cancel'|null>(null);
  const returnUnit=useRef<number|null>(null);
  const heavyHold=useRef({pick:false,install:false});
  const pickNotice=useRef('');
  // R flips the mechanical sight up on a heavy that has its 42 mm on: a 2.5× lens in the aperture,
  // and the crosshair becomes the impact point the server drops the shell onto.
  const [lob,setLob]=useState(false);
  const lobRef=useRef(false);
  // A tap on the trigger in lob mode keeps asking for that round until it has left the barrel: the
  // launcher first has to climb to the solved elevation.
  const lobShot=useRef<{ammo:number;at:number}|null>(null);
  const lobActive=(robot:Robot|null)=>!!robot&&robot.role==='heavy'&&['fitted','installed'].includes(robot.launcher??'');
  function setLobMode(next:boolean){
    lobRef.current=next;setLob(next);
    lobScope.active=next;
    if(!next){lobScope.sight=0;lobShot.current=null;}
    // Seed the shared sight line so the first frame of the sight is already where the pilot looks.
    if(next){lobScope.yaw=sent.current??0;lobScope.pitch=view.current?.pitch??0;}
    setNotice(next?'吊射模式 · 机械瞄具已翻到眼前（2.5× 镜内放大）· 准星即落点':'瞄具翻回，退出吊射模式');
  }
  const modal=menu||store!==null||assembly||posturePanel;
  openRef.current=modal;
  const runningRef=useRef(enabled);
  runningRef.current=enabled;
  // Only a real lock owns the mouse. Remember a driver's intent across a panel / pause,
  // but never grab the cursor automatically at the end of the countdown.
  const reacquire=useRef(false);
  const [lockError,setLockError]=useState(false);
  const robotRef=useRef<Robot|null>(piloted);
  robotRef.current=piloted;
  const mask=pilotMask(piloted,frame.time);
  const card=mask==='red';
  const cardRef=useRef(card);
  cardRef.current=card;
  const dead=!!piloted&&(!piloted.alive||!!piloted.red_card);
  const exitLeft=assemblyExitLeft(piloted,frame.time),clearing=exitLeft>0;
  const frozen=dead&&!clearing;
  const frozenRef=useRef(frozen);
  frozenRef.current=frozen;
  const deadRef=useRef(dead);
  deadRef.current=dead;

  const runePress=useRef(new RunePress());
  const [runeMode,setRuneMode]=useState(false);
  const runeModeRef=useRef(false);
  const runeLock=useRef<RuneLock|null>(null);
  const runeShot=useRef<(RuneLock&{last_shot_time:number})|null>(null);
  function clearControls(){
    runePress.current.clear();runeLock.current=null;runeShot.current=null;
    keys.current.clear();held.current=0;tapFire.current=false;
    jump.current={stage:'idle',at:0,seen:false};
    heavyHold.current={pick:false,install:false};returnUnit.current=null;
    lobShot.current=null;lockId.current=null;
    setLockInfo(null);setClimbHeld(false);setClimbPulse(0);
    // Cancel any unconsumed mouse delta so opening a dialog stops the turret.
    if(view.current)input.current={...view.current};
  }
  function clearOrders(){
    window.clearTimeout(buyTimer.current);
    buy.current=null;buyPending.current=0;healOrder.current=0;
    postureWanted.current=null;coreAction.current=null;assemblyOrder.current=null;coreJob.current=null;
    parkingHeading.current=undefined;
    revive.current=false;confirmRevive.current=false;pickNotice.current='';
    dirty.current=false;
  }
  function closeBoards(){
    setStore(null);closeAssembly();setPosturePanel(false);
  }
  function stowSight(){
    lobRef.current=false;lobScope.active=false;lobScope.sight=0;lobScope.optic=0;
    lobScope.yaw=0;lobScope.pitch=0;setLob(false);
  }
  const [freePicked,setFreePicked]=useState(false);
  useLayoutEffect(()=>{
    if(enabled&&modal)clearControls();
    if(!enabled||dead||card){
      closeBoards();clearControls();clearOrders();stowSight();
      setReport('');setNotice('');
      if(!enabled||card)setFreePicked(false);
    }
    if(!dead){setFreePicked(false);revive.current=false;confirmRevive.current=false;}
    if(!menu)setConfirming(false);
  },[enabled,dead,card,frozen,menu,modal]);
  const {seconds:respawnLeft,fast:fastRespawn}=dead&&piloted?respawnClock(frame,piloted):{seconds:0,fast:false};
  const respawnShare=piloted?.respawn_required?Math.min(1,Math.max(0,(piloted.respawn_progress||0)/piloted.respawn_required)):0;
  // Heat control, measured from the robot itself as a fallback for the rulebook value. The heat a
  // single shot adds is the jump seen between two frames; the id guard stops a takeover switch
  // from reading the previous chassis' heat as a shot.
  const shotHeat=useRef(0),lastShot=useRef({id:'',heat:0,ammo:0});
  if(piloted){
    const seen=lastShot.current;
    if(seen.id===piloted.id){
      const spent=seen.ammo-piloted.ammo,rise=piloted.heat-seen.heat;
      // Two shells can land inside one 50 ms window, so the rise is split over the shells spent.
      if(spent>0&&rise>0)shotHeat.current=Math.max(shotHeat.current,rise/spent);
    }else shotHeat.current=0;
    lastShot.current={id:piloted.id,heat:piloted.heat,ammo:piloted.ammo};
  }
  // A shell that would push the barrel past its limit is not fired: the engine locks the gun when
  // heat crosses the limit instead of refusing the shot, so this guard is what keeps the barrel
  // usable. The rulebook value is authoritative, the measured jump covers a modified weapon and
  // half the barrel is the conservative stand-in until `/api/health` answers.
  const heatSeason=frameSeason(frame);
  const shotBudget=shotBudgetFor(piloted,heatRules,heatSeason,shotHeat.current);
  const heatReserve=heatReserveFor(shotBudget,piloted?.max_heat||0);
  const heatBlocked=!!piloted&&!!piloted.alive&&!piloted.overheated&&(piloted.max_heat||0)>0&&piloted.heat+heatReserve>piloted.max_heat;
  const heatLocked=!!piloted&&(piloted.overheated||!!piloted.heat_permanent_lock);
  const supercapNominal=supercapNominalFor(frame,piloted);
  const headingRef=useRef<SVGGElement|null>(null);
  const [hit,setHit]=useState<{tick:number;angle:number|null}|null>(null);
  useEffect(()=>{setHit(null);},[piloted?.id,dead,card]);
  // Step-climb feedback: the key state drives the mode badge immediately, and the engine's own
  // step_climb event holds the "climbing" state so a brief input gap cannot make it blink.
  const [climbHeld,setClimbHeld]=useState(false),[climbPulse,setClimbPulse]=useState(0);
  // The rulebook ends an attempt on its own (card lost, heavy destroyed, unit pulled, window spent),
  // so a failure has to announce itself even with the assembly panel closed. Only transitions speak:
  // the panel keeps the reason and the core's salvage countdown on screen afterwards.
  useEffect(()=>{
    const core=frame.assemblies?.[piloted?.team??'red'] as {stage?:string;fail_reason?:string;core_units?:number;recover_in_s?:number}|undefined;
    const stage=core?.stage??'';
    if(stage!==lastCoreStage.current){
      lastCoreStage.current=stage;
      if(stage==='failed'||stage==='complete'||stage==='idle'){
        coreJob.current=null;
        if(coreAction.current==='assembly_extract')coreAction.current=null;
      }
      if(stage==='failed'){
        const held=Number(core?.core_units??0);
        const salvage=Number(core?.recover_in_s??0);
        setNotice(`${piloted?.role==='heavy'?'装配失败':'科技核心装配失败'} · ${assemblyFailText(core?.fail_reason)}${held>0&&salvage>0?' · 等待回收':''}`);
      }
    }
  },[frame.assemblies,piloted?.team,piloted?.role]);
  const robotsRef=useRef(frame.robots);
  robotsRef.current=frame.robots;
  // The spin rate depends on the hardware table, which is static for a match.
  const frameRef=useRef(frame);
  frameRef.current=frame;
  // A respawn teleports the chassis, so the aim target is resynced to the new turret pose instead
  // of sweeping the view back to where the robot died.
  useEffect(()=>{
    const r=robotRef.current;
    if(!enabled||!r||!r.alive)return;
    const aim={yaw:r.aim??r.heading??0,pitch:Math.min(PITCH_MAX,Math.max(PITCH_MIN,r.pitch??0))};
    input.current={...aim};
    view.current={...aim};
    sent.current=wrap(aim.yaw);
    held.current=0;
    jump.current={stage:'idle',at:0,seen:false};
  },[enabled,piloted?.alive]);

  useEffect(()=>{
    const controller=new AbortController();
    fetch('/api/health',{signal:controller.signal}).then(r=>r.json()).then(v=>{
      if(controller.signal.aborted)return;
      if(Array.isArray(v?.experience?.thresholds))setThresholds(v.experience.thresholds);
      if(v?.economy){
        const prices:Record<string,AmmoEconomy>={};
        for(const [season,ammo] of Object.entries(v.economy as Record<string,AmmoEconomy['ammo']>))prices[season]={season,ammo};
        setEconomy(prices);
      }
      if(v?.heat)setHeatRules(v.heat);
      if(v?.projectile_speed)setSpeeds(v.projectile_speed);
    }).catch(()=>undefined);
    return()=>controller.abort();
  },[]);
  // Each acknowledgement belongs to this robot or team. The bet on a team
  // gold delta would attribute another robot's purchase to the current seat.
  const lastEventTick=useRef(-1);
  const lastReport=useRef(-1);
  function feedback(events:MatchEvent[],robot:Robot,time:number){
    if(lastReport.current>=0&&time-lastReport.current>2.5){lastReport.current=-1;setReport('');}
    const since=lastEventTick.current;
    for(const event of events){
      if(event.tick<=since)continue;
      lastEventTick.current=Math.max(lastEventTick.current,event.tick);
      const e=event as MatchEvent&{amount?:number;remote?:boolean;difficulty?:number;first?:boolean;income_per_10s?:number;units?:number;gripper?:boolean};
      if(cardRef.current)continue;
      // BroadcastHud owns the full referee cards, including their original
      // emblem, team, title, reward chips and event-specific lifetime.
      if(e.robot===robot.id){
        if(e.type==='ammo_purchase'||e.type==='ammo_refused'){
          buyPending.current=0;
          window.clearTimeout(buyTimer.current);
          setNotice(e.type==='ammo_refused'?`购弹未生效 · ${e.reason}`:
            `${e.remote?'已下单':'已补充'} ${e.amount} 发 · 花费 ${e.cost} 金币${e.remote?' · 6 秒送达':''}`);
        }
        if(e.type==='ammo_delivered')setNotice(`弹药已送达 · +${e.amount} 发`);
        if(e.type==='heal_refused'&&!robot.pending_heal)setNotice(`回血未生效 · ${e.reason}`);
        if(e.type==='remote_heal_ordered')setNotice(`回血已下单 · 花费 ${e.cost} 金币`);
        if(e.type==='remote_heal')setNotice('回血补给已送达');
        if(e.type==='revive_refused')setNotice(`复活未生效 · ${e.reason}`);
        if(e.type==='respawn')setNotice(e.instant?`已满血复活 · 花费 ${e.cost} 金币`:'已免费复活 · 返回己方补给区或基地解除虚弱');
        if(e.type==='step_climb')setClimbPulse(performance.now());
        if(e.type==='unit_pickup_cancelled')setNotice(e.reason==='unreachable'?'机械臂够不到能量单元，请开到取矿位并正对取矿口':'取矿中断 · 停稳后按住 I 重试');
        if(e.type==='unit_returned'){returnUnit.current=null;setNotice('能量单元已归还原矿位');}
        if(e.type==='unit_pickup')setNotice(e.total===4?'四矿满载 · 两仓及左右手均已占用':e.total===3?'夹爪已带矿 · 继续按住 I 取第 4 枚':e.gripper?'夹爪已带矿 · 松开 I，前往己方装配区':'能量单元已入仓 · 松开 I 停止取矿');
        if(e.type==='unit_pickup_restowed')setNotice('夹爪中的能量单元已归仓');
        if(e.type==='launcher_installed')setNotice('42 mm 发射机构已定装');
      }
      if(e.team===robot.team){
        if(e.type==='assembly_start'||e.type==='assembly_refused'){
          assemblyOrder.current=null;
          setNotice(e.type==='assembly_start'?`${e.difficulty} 级装配开始 · 就位后按步骤操作`:`装配未执行 · ${assemblyRefusedText(e.reason)}`);
        }
        if(e.type==='assembly_units_recovered')setNotice(`科技核心已回收 ${e.units} 个能量单元`);
        if(e.type==='assembly_unit_extracted')setNotice('能量单元已取出 · 本次装配失败');
        if(e.type==='core_overload')setNotice('科技核心过载 · 运动路径受阻，请让出空间');
        if(e.type==='rune_hit'&&e.robot===robot.id)setNotice(e.valid?'能量机关 · 有效命中':'能量机关 · 未计分，须击中亮靶且法向弹速超过 12 m/s');
        if(e.type==='rune_reset')setNotice('能量机关进度重置 · 重新击打亮起的装甲');
        if(e.type==='rune_timeout')setNotice('能量机关激活超时');
        if(e.type==='rune_activated')setNotice('己方激活能量机关');
      }
      if(e.type==='destroy'&&e.killer===robot.id){
        setReport('击毁敌方机体');lastReport.current=time;
      }else if((e.type==='hit'&&e.source===robot.id)||((e.type==='outpost_hit'||e.type==='base_hit')&&e.robot===robot.id)){
        const target=e.type==='hit'?'装甲':e.type==='outpost_hit'?'前哨站':'基地';
        setReport(`命中${target}${e.damage!=null?` · ${Math.round(e.damage)} 伤害`:''}`);lastReport.current=time;
      }
    }
  }
  useEffect(()=>{
    if(!enabled||!piloted)return;
    const live=feed.current;
    if(live.generation==='live:'+matchId&&!live.replay)feedback(live.events,piloted,frame.time);
    feedback(frame.events,piloted,frame.time);
  },[frame,enabled,piloted,feed,matchId]);

  // The stream ends synchronously on pause or unmount. Its delayed promises
  // cannot touch the next stream's flags, report an error or flush old input.
  const syncPointer=useRef<(()=>void)|null>(null);
  const stopStream=useRef<(()=>void)|null>(null);
  function requestMenu(){
    if(menu||frame.status==='finished')return;
    stopStream.current?.();
    closeBoards();
    callbacks.current.onOpen(true);
  }
  function resume(withRevive:boolean){
    resumeRevive.current=withRevive;
    reacquire.current=!frozen;
    onOpen(false);
  }
  function exitMatch(){
    // PlayerMatch owns the pending stop and error state. Keep the paused menu
    // available for a retry if the transport rejects the stop.
    resumeRevive.current=false;
    stopStream.current?.();clearOrders();
    setConfirming(false);
    onExit();
  }
  useLayoutEffect(()=>{
    if(!activeId||!enabled||!robotRef.current)return;
    const {team,slot}=robotRef.current;
    const surface=document.getElementById('viewport');
    let disposed=false;
    const isLive=()=>{
      const live=feed.current;
      return !disposed&&runningRef.current&&!live.paused&&!live.replay&&
        (live.frame?.status==='running'||countdownClock.current!==undefined)&&live.generation==='live:'+matchId;
    };
    let flushTimer=0,edge=false,lastSample=0;
    const cadence=steeringCadence();
    const flush=()=>{
      if(!dirty.current||inFlight.current||!isLive())return;
      const delay=edge?0:NUDGE_MS-(performance.now()-lastSend.current);
      if(delay<=0){void send();return;}
      if(!flushTimer)flushTimer=window.setTimeout(()=>{flushTimer=0;flush();},delay);
    };
    // Match identity, ordering and cancellation are attached by DriverConnection.
    const dispatch=async(action:PilotAction,assist?:string)=>{
      // A very short tap can begin and end behind one preceding request. Send
      // its release immediately after acceptance. The engine latches the press once.
      const releaseTap=action.fire&&!action.rune_target&&!lobRef.current&&!keys.current.has('MouseLeft')&&!keys.current.has('Space');
      const now=performance.now();
      const packet=cadence(action,assist,edge||releaseTap,now);
      edge=!!releaseTap;dirty.current=edge;
      if(!packet)return;
      // A refresh of an already accepted level may overlap one new command.
      // It consumes neither the ordered lane nor the mouse's nudge budget.
      if(!packet.refresh){inFlight.current=true;lastSend.current=now;}
      const impulse=action.jump?jump.current:null;
      // Once the ordered socket has taken a continuous sample, a key change
      // can follow it immediately. The old receipt must never unlock a newer
      // request. Button edges, assists and one-off orders await confirmation.
      let blocking=!packet.refresh;
      const ordered=packet.canPipeline?()=>{
        if(disposed)return;
        blocking=false;
        inFlight.current=false;
      }:undefined;
      try{
        await callbacks.current.sendInput({team,slot,action,...(assist?{assist}:{})},ordered);
        if(impulse)impulse.accepted=true;
      }catch(error){
        if(!isLive()||!packet.failed())return;
        if(action.buy_ammo){buyPending.current=0;window.clearTimeout(buyTimer.current);}
        if(action.confirm_revive){confirmRevive.current=false;setFreePicked(false);}
        const failure=error as Error&{status?:number};
        if(impulse&&impulse===jump.current&&!impulse.accepted&&!impulse.seen&&
           failure.status===409&&failure.message==='驾驶画面已过期'){
          // Only a rejected press may re-arm. Recompute the command from the
          // current keys and new frame, never resubmit the old movement packet.
          if(performance.now()-(impulse.pressed??0)<=350){
            impulse.stage='crouch';impulse.at=Number.NaN;
          }else jump.current={stage:'idle',at:0,seen:false};
        }
        if(failure.status===409||failure.status===422)setNotice(failure.message);
        else callbacks.current.onError(failure.message);
      }finally{
        packet.done();
        if(!disposed&&blocking){
          inFlight.current=false;
          flush();
        }
      }
    };
    inFlight.current=false;dirty.current=false;lastSend.current=0;
    if(resumeRevive.current){
      revive.current=deadRef.current&&!frozenRef.current&&!cardRef.current;
      resumeRevive.current=false;
    }
    sent.current=null;
    const startAim=()=>{const robot=robotRef.current;return {yaw:robot?.aim??robot?.heading??0,pitch:Math.min(PITCH_MAX,Math.max(PITCH_MIN,robot?.pitch??0))};};
    if(!input.current)input.current=startAim();
    if(!view.current)view.current={...input.current};
    const send=async():Promise<void>=>{
      if(!isLive())return;
      const robot=robotRef.current,current=input.current;
      const now=performance.now();
      // Sample time drives the assist; only an actual transmission consumes the mouse
      // rate budget. An unchanged timer sample must never delay a new event.
      if(!robot||!current){lastSample=now;return;}
      if(inFlight.current||team!==robot.team||slot!==robot.slot)return;
      const live=feed.current.frame;
      if(!live)return;
      const pose=live.robots.find(r=>r.id===activeId);
      if(!pose||pose.team!==team||pose.slot!==slot||pose.red_card||pose.alive!==robot.alive)return;
      // The dead lease never fires. Only a heavy clearing an assembly may send
      // steering, using the regular movement command without any combat options.
      if(deadRef.current){
        if(frozenRef.current&&!revive.current&&!confirmRevive.current)return;
        const heldAim=view.current??current;
        lastSample=now;
        jump.current={stage:'idle',at:0,seen:false};
        const leaseAction:PilotAction=assemblyExitLeft(pose,live.time)>0&&!frozenRef.current&&!openRef.current
          ?command(heldAim.yaw,heldAim.pitch,keys.current,0,{fire:false,boost:false,limit:robot.power_limit})
          :{move:[0,0],aim:wrap(heldAim.yaw),pitch:heldAim.pitch,fire:false,brake:true};
        // Immediate respawn: one paid order, then the engine revives at the next rules tick.
        if(revive.current){revive.current=false;if(!cardRef.current)leaseAction.revive=true;}
        else if(confirmRevive.current&&robot.sentry_manual_confirmation&&!cardRef.current)leaseAction.confirm_revive=true;
        return dispatch(leaseAction);
      }
      const elapsed=lastSample?Math.min(.2,(now-lastSample)/1000):SEND_MS/1000;
      lastSample=now;
      // This request carries every input change made up to here; anything newer is pushed as soon as
      // the request lands (see the trailing edge below) instead of waiting for the next 50 ms tick.
      dirty.current=false;
      // The aim itself is integrated by the cockpit's own animation frame (`steerAim` below), which
      // runs on every rendered frame instead of on this tick: the view must not wait for a send.
      const pitch=Math.min(PITCH_MAX,Math.max(PITCH_MIN,view.current?.pitch??current.pitch));
      // The frame loop owns the commanded angle; a send that beats it starts from the raw input so
      // the first command of an engagement is never a stale one.
      const aimNow=sent.current??wrap(current.yaw);
      // Lock against the gun/camera pose the pilot is actually looking through, not the raw mouse
      // target: while the turret slews the input can point at a plate that is still off screen.
      const lockView={yaw:robot.aim??robot.heading??current.yaw,pitch:Math.min(PITCH_MAX,Math.max(PITCH_MIN,robot.pitch??current.pitch))};
      const videoAvailable=pilotMask(robot,frameRef.current.time)===null&&pilotMask(pose,live.time)===null;
      const runeAim=runeModeRef.current&&pose.role==='infantry';
      const tracking=videoAvailable&&keys.current.has('MouseRight');
      const target=runeAim&&tracking?lockRune(pose,live,lockView,runeLock.current,FPV_EYE_LIFT):null;
      runeLock.current=target;
      const shot=runeShot.current;
      if(shot&&(!target||shot.arm!==target.arm||shot.hit_deadline!==target.hit_deadline||
          shot.pair_deadline!==target.pair_deadline||shot.last_shot_time!==pose.last_shot_time))runeShot.current=null;
      let assisted=!runeAim&&tracking
        ?lockTarget(robot,robotsRef.current,frameRef.current.arena,lockView,frameRef.current,lockId.current)
        :null;
      // Warm the assist before the pilot reaches for it. The first right-click of a match used to
      // pay for the whole geometry chain compiling (10.8 ms on the first call, 1 ms warm, and the
      // browser is slower than the benchmark), which read as a hitch exactly once per match.
      // A dozen calls spread over a dozen send ticks costs a millisecond each and lands while
      // nobody is aiming yet.
      if(!runeAim&&videoAvailable&&!keys.current.has('MouseRight')&&assistWarm.current<12&&frameRef.current){
        assistWarm.current++;
        try{lockTarget(robot,robotsRef.current,frameRef.current.arena,lockView,frameRef.current,lockId.current);}catch{/* prewarm only */}
      }
      const next=assisted?{id:assisted.id,distance:assisted.distance,side:assisted.side}:null;
      lockId.current=next?.id??null;
      setLockInfo(prev=>prev?.id===next?.id&&prev?.distance===next?.distance?prev:next);
      // While assisted the engine owns the angles; the input eases onto the gun instead of
      // snapping, so releasing the button never jumps the camera.
      if(assisted||target){
        const blend=Math.min(1,LOCK_FOLLOW*elapsed);
        current.yaw=wrap(current.yaw+shortest(current.yaw,robot.aim)*blend);
        current.pitch+=(Math.min(PITCH_MAX,Math.max(PITCH_MIN,robot.pitch??0))-current.pitch)*blend;
        sent.current=wrap(current.yaw);
      }
      const aim=sent.current??aimNow;
      // 小陀螺: Shift spins the chassis; A/D pick the direction, W/S keep driving. The gimbal keeps
      // the commanded world aim, so the crosshair stays on the target while the hull turns. The
      // supercap behind C lets the hull outrun the gimbal a little, which speeds the spin up.
      const spinning=keys.current.has('ShiftLeft')||keys.current.has('ShiftRight');
      // C dumps the supercapacitor into the chassis: a 200 W budget lets the drive and the yaw
      // motors pull the 1800 J buffer instead of the battery.
      const boost=keys.current.has('KeyC')&&(robot.supercap_energy_j??0)>0;
      const spin=spinning?spinRateFor(frameRef.current,robot,boost)*(keys.current.has('KeyA')?1:keys.current.has('KeyD')?-1:1):0;
      // Track the pilot cycle on simulation time. Retry only until acknowledgement
      // or lift-off. Preload, tuck and damping run in physics.
      const legs=legRangeFor(frameRef.current,robot);
      let legHeight:number|null=null,leap:number|null=null;
      if(legs){
        const phase=jump.current;
        if(phase.mode&&!phase.accepted&&phase.pressed!==undefined&&now-phase.pressed>350){
          jump.current={stage:'idle',at:0,seen:false};
          legHeight=legs.nominal;
        }else if(phase.mode){
          const profile=SERIAL_JUMPS[phase.mode];
          // The match clock stays at zero while the 5 s drive clock runs.
          const tick=countdownClock.current===undefined?live.tick:countdownClock.current-5000/SEND_MS;
          if(Number.isNaN(phase.at))phase.at=tick;
          const elapsed=(tick-phase.at)*SEND_MS;
          legHeight=legs.nominal;
          if(!pose.grounded)phase.seen=true;
          if(!phase.accepted&&!phase.seen&&elapsed<2*SEND_MS)leap=profile.strength;
          if(phase.seen&&pose.grounded)phase.stage='land';
          else if(phase.mode==='quick'||elapsed>=SEND_MS)phase.stage='air';
          if((elapsed>=profile.cycle&&pose.grounded)||elapsed>JUMP_TIMEOUT_MS){
            jump.current={stage:'idle',at:0,seen:false};
          }
        }else if(phase.stage==='crouch'){
          if(now-phase.at<JUMP_CROUCH_MS)legHeight=legs.min;
          else{jump.current={stage:'air',at:now,seen:false};leap=JUMP_STRENGTH;}
        }else if(phase.stage==='air'){
          // Keep the body at a stable leg extension while airborne so the jump lands level instead of
          // wobbling the hull as the legs cycle through the airtime. The new 50% strength keeps the
          // leap from overpowering the arena while still clearing steps.
          legHeight=legs.nominal;
          if(!robot.grounded)jump.current.seen=true;
          else if(jump.current.seen||now-phase.at>JUMP_TIMEOUT_MS)jump.current={stage:'land',at:now,seen:false};
        }else if(phase.stage==='land'){
          if(now-phase.at<JUMP_LAND_MS)legHeight=legs.min+.03;
          else jump.current={stage:'idle',at:now,seen:false};
        }
      }
      // Trigger discipline: fire only while the next shell still fits. The reserve is one full
      // round plus 15 % headroom, so a shot arriving between two frames cannot tip the barrel over
      // its limit; the server repeats the check against live engine state. A wheel-legged chassis
      // spends Space on its legs instead, so the trigger stays on the mouse.
      // A lobbed shot is also queued: the launcher climbs to the solved elevation over half a
      // second and the server holds the round until it is there, so a tap has to keep asking for
      // that round until it has actually left the barrel.
      const queued=lobShot.current;
      const queuedDone=queued?(robot.ammo<queued.ammo||performance.now()-queued.at>2500):false;
      if(queuedDone)lobShot.current=null;
      const wantsFire=runeAim?!!runeShot.current:tapFire.current||(queued!==null&&!queuedDone)||keys.current.has('MouseLeft')||(!legs&&keys.current.has('Space'));
      tapFire.current=false;
      const perShot=shotBudgetFor(robot,heatRulesRef.current,frameSeason(frameRef.current),shotHeat.current);
      const reserve=heatReserveFor(perShot,robot.max_heat||0);
      const heatFits=robot.overheated||robot.heat_permanent_lock
        ? false
        : (robot.max_heat||0)<=0||robot.heat+reserve<=robot.max_heat;
      let action=command(aim,pitch,keys.current,spin,{fire:wantsFire&&heatFits,boost,limit:robot.power_limit||100,
        legHeight,jump:leap,climb:stepClimbFor(live,pose)>0,twoWheels:!!legs});
      if(target){
        if(runeShot.current&&!heatFits){runeShot.current=null;setNotice('热量保护 · 本次未发射');}
        action.rune_target=runeShot.current??target;
      }
      if(runePress.current.sample(now,live,pose))action.rune_start=true;
      // A panel releases the controls; an assembly below pins its own pose.
      if(openRef.current)delete action.heading;
      if(pose.transform_allowed&&foldWanted.current!==null)Object.assign(action,{transform:foldWanted.current});
      // The pilot starts exactly one operation on a selected core. The engine
      // moves the joints and publishes when the next operation is available.
      if(robot.role==='heavy'){
        const core:AssemblySnapshot|undefined=live.assemblies?.[team];
        const working=assemblyOpen.current&&!cardRef.current&&pilotMask(pose,live.time)===null;
        if(working){
          action.brake=true;action.fire=false;
          // Hold the actual chassis angle on opening. A brake alone still
          // lets the slope turn the chassis during long P/Q movements.
          parkingHeading.current??=pose.heading;
          action.heading=parkingHeading.current;
        }else parkingHeading.current=undefined;
        if(working&&core&&core.stage==='inserting'){
          const index=selectedCore.current;
          const selected=core.cores.find(c=>c.core===index);
          const job=coreJob.current;
          if(job&&(!selected||!jobActive(core,index,job)
              ||!onAssemblyCard(pose)||pose.weak||job.step===6&&live.time<core.retry_at)){
            coreJob.current=null;
          }
          Object.assign(action,coreInput(core,pose,live.time,index,coreJob.current));
        }
        const order=assemblyOrder.current;
        if(order){
          if(assemblyActive(core)||!working)assemblyOrder.current=null;
          else if(performance.now()>order.until){
            assemblyOrder.current=null;
            setNotice('未收到选级回执 · 请检查装配区交互卡后重试');
          }else action.assembly=order.level;
        }
        if(coreAction.current){
          if(!working||!core?.core_units||!onAssemblyCard(pose)||pose.weak
            ||(coreAction.current==='assembly_extract'?!canExtractCore(core,selectedCore.current):core.stage!=='failed')){
            coreAction.current=null;
          }else action[coreAction.current]=true;
        }
        if(heavyHold.current.install&&(robot.launcher==='locked'||robot.launcher==='unlocked'||robot.launcher==='installing'))action.install_launcher=true;
        // Taking an ore is a real stop-and-grab: the chassis has to stand on the dispenser's own
        // side, one arm-length out and facing it, and be still. Starting the grab from anywhere in
        // the (much wider) resource zone only parks the wrist against its travel limit.
        const spot=resourceSpot(robot,frameRef.current);
        const park=spot?[spot.x-spot.dir[0]*spot.reach,spot.y-spot.dir[1]*spot.reach] as const:null;
        const place=park?Math.hypot(robot.x-park[0],robot.y-park[1]):Infinity;
        const gap=spot?Math.hypot(robot.x-spot.x,robot.y-spot.y):Infinity;
        const facing=spot?Math.abs(shortest(Math.atan2(spot.dir[1],spot.dir[0]),robot.heading??0)):0;
        const inZone=(robot.last_raw_zones??[]).includes(`${robot.team}_resource`);
        const inPlace=!!spot&&inZone&&gap<=spot.reach+PICK_REACH_SLACK&&facing<=PICK_FACING;
        const parked=Math.hypot(robot.vx||0,robot.vy||0)<.6;
        // Hold-to-grab: once the key is held and the machine is in place, the request has to be sent
        // on *every* tick until the grab ends. The rulebook treats a missing `pick_unit` as "let go"
        // and cancels the sequence, so re-qualifying the request per tick made the grab restart from
        // 0 % whenever the chassis crept a few centimetres — a prompt that never became an animation.
        // The engine still decides: it refuses outside the zone and ends an unreachable grab itself.
        if(returnUnit.current!=null){
          const c=robot.dual_cargo,id=returnUnit.current;
          if(c&&inZone&&!robot.weak&&!robot.unit_pickup&&(c.hands.includes(id)||c.bays.includes(id)))action.return_unit=id;
          else returnUnit.current=null;
        }
        if(robot.dual_cargo&&unitsOnBoard(robot)>=4)heavyHold.current.pick=false;
        const grabbing=!!robot.unit_pickup;
        if(heavyHold.current.pick&&!robot.weak&&(grabbing||inPlace)&&Math.hypot(robot.vx||0,robot.vy||0)<1.4)action.pick_unit=true;
        const grab=robot.unit_pickup;
        if(!grab&&heavyHold.current.pick&&!robot.weak){
          // Holding I while still lining up: keep the park vector on screen instead of dropping
          // the key and starting over.
          const label=!spot?'这里不是己方取矿台：开到己方矿区再按住 I'
            :!inZone?'开到己方矿区的取矿台边再按住 I'
            :gap>spot.reach+PICK_REACH_SLACK?`离取矿位还有 ${place.toFixed(1)} m：再向取矿台开近一点`
            :facing>PICK_FACING?'车头没有正对取矿口：先把车头转向取矿台'
            :parked?'保持停稳并按住 I · 等待取矿':'先把机体停稳，再按住 I 取矿';
          if(label!==pickNotice.current){pickNotice.current=label;setNotice(label);}
        }else if(pickNotice.current){pickNotice.current='';}
      }
      // Repeat a switch only until the referee confirms it. Both buttons
      // select an explicit enhancement state, including returning to normal.
      const stance=postureWanted.current;
      if(stance&&robot.role==='sentry'&&!cardRef.current){
        if(robot.posture===stance.posture&&!!robot.posture_enhanced===stance.posture_enhanced)postureWanted.current=null;
        else{action.posture=stance.posture;action.posture_enhanced=stance.posture_enhanced;}
      }
      // Hand the commanded angle to the camera; it is the single source both the eye and the gun use.
      if(!view.current)view.current={yaw:aim,pitch};
      else{view.current.yaw=aim;view.current.pitch=pitch;}
      if(healOrder.current){action.remote_heal=true;healOrder.current=0;}
      // The transport queues an ammo order exactly once. Do not repeat a
      // charge if an acknowledgment is lost after the server accepted it.
      if(buy.current){action.buy_ammo=buy.current;buy.current=null;}
      // Flat-arc gunnery: hand the server the world point under the reticle; it solves the shell's
      // drop and overrides aim/pitch, so the round comes down on that point (the crosshair *is* the
      // impact point). The camera reads the same sight line, because in this mode the lens no longer
      // follows the gun.
      if(lobRef.current&&!videoAvailable){lobShot.current=null;action.fire=false;}
      if(lobRef.current&&videoAvailable&&lobActive(robot)){
        lobScope.yaw=aim;lobScope.pitch=pitch;
        const point=lobPoint(robot,frameRef.current,aim,pitch);
        const inRange=!!point&&Math.hypot(point[0]-robot.x,point[1]-robot.y)<=LOB_MAX_RANGE;
        if(point&&inRange)action.aim_point=point;
        // Nothing to drop the shell onto (the reticle is on the sky or outside the field) or the
        // point is past the flat arc's reach: a round fired anyway would just fly off and fall
        // short, so the trigger is refused until the crosshair sits on a reachable point.
        else{lobShot.current=null;action.fire=false;}
      }
      return dispatch(action,assisted?.id);
    };
    const interactive=(target:EventTarget|null)=>!!(target as HTMLElement|null)?.closest?.('button,select,input,textarea,a,[role="button"]');
    // The aim is integrated on every rendered frame, not on the 50 ms send tick. The view reads this
    // angle, and the engine's echo of it can only arrive with a snapshot (about 10 Hz), so integrating
    // on the tick left the eye standing still for a few frames and then jumping — which is exactly
    // what a jerky turn felt like. Held turn keys ramp here too, so a tap and a long slew both track
    // the frame.
    const turnKeys=new Set(['ArrowLeft','ArrowRight','ArrowUp','ArrowDown']);
    let lastSteer=0;
    const steerAim=(now:number)=>{
      const dt=Math.min(.05,lastSteer?(now-lastSteer)/1000:SEND_MS/1000);
      lastSteer=now;
      const aim=input.current,looking=view.current;
      // `view` and `input` are plain refs read by the camera, not React state, so writing them on every
      // frame costs nothing.
      if(!aim||!looking)return;
      if(!isLive()||openRef.current||frozenRef.current)return;
      const turning=keys.current.has('ArrowLeft')||keys.current.has('ArrowRight')||keys.current.has('ArrowUp')||keys.current.has('ArrowDown');
      held.current=turning?held.current+dt:0;
      const ramp=1+Math.min(1,held.current/KEY_RAMP);
      if(keys.current.has('ArrowLeft'))aim.yaw-=KEY_YAW_RATE*ramp*dt;
      if(keys.current.has('ArrowRight'))aim.yaw+=KEY_YAW_RATE*ramp*dt;
      if(keys.current.has('ArrowUp'))aim.pitch+=KEY_PITCH_RATE*ramp*dt;
      if(keys.current.has('ArrowDown'))aim.pitch-=KEY_PITCH_RATE*ramp*dt;
      aim.pitch=Math.min(PITCH_MAX,Math.max(PITCH_MIN,aim.pitch));
      // Consume the entire sample. Rust limits the physical gun once; a second
      // rate limiter here used to keep the camera moving after the mouse stopped.
      sent.current=wrap(aim.yaw);
      looking.yaw=sent.current;looking.pitch=aim.pitch;
      pilotAim.live=true;pilotAim.yaw=sent.current;pilotAim.pitch=aim.pitch;
      pilotAim.runs++;pilotAim.step=dt;
      if(lobRef.current){lobScope.yaw=sent.current;lobScope.pitch=aim.pitch;}
    };
    let steerFrame=0;
    // Reuse the steering frame. Only changed snapshots need a robot/event lookup;
    // the sole per-draw write is a rotation on a small SVG group when it moves.
    let snapshot:Frame|null=null,generation:string|undefined;
    let pose:Robot|undefined,baseHeading=0,turn=0,drawn=NaN;
    const onSteerFrame=()=>{
      if(disposed)return;
      // Mouse events and draws share one monotonic clock. A RAF timestamp
      // can predate the last input event delivered in that frame.
      const previous=sent.current,pitch=view.current?.pitch;
      steerAim(performance.now());
      if(previous!==null&&(previous!==sent.current||pitch!==view.current?.pitch)){dirty.current=true;flush();}
      const live=feed.current,current=live.frame??frameRef.current;
      if(current!==snapshot){
        if(isLive()&&robotRef.current)feedback(live.events,robotRef.current,current.time);
        const robot=current.robots.find(r=>r.id===activeId);
        const continuous=generation===live?.generation&&snapshot&&current.tick>snapshot.tick;
        if(continuous&&snapshot&&pose?.alive&&robot?.alive&&robot.hp<pose.hp&&!robot.red_card){
          const angle=impactSector(live?.events??current.events,robot,view.current?.yaw??robot.aim,snapshot.tick);
          setHit({tick:current.tick,angle});
        }
        pose=robot;
        baseHeading=live?.previous?.robots.find(r=>r.id===activeId)?.heading??pose?.heading??0;
        turn=pose?shortest(baseHeading,pose.heading):0;
        snapshot=current;generation=live?.generation;
      }
      if(headingRef.current&&pose){
        const heading=baseHeading+turn*(turn&&live?liveAlpha(live):1);
        const angle=Math.round((heading-(view.current?.yaw??pose.aim))*180/Math.PI);
        if(drawn!==angle){
          headingRef.current.setAttribute('transform',`rotate(${angle} 48 48)`);
          drawn=angle;
        }
      }else drawn=NaN;
      steerFrame=requestAnimationFrame(onSteerFrame);
    };
    steerFrame=requestAnimationFrame(onSteerFrame);
    // A change of aim is pushed immediately when nothing is in flight, so the robot starts turning
    // on the same frame instead of waiting for the next 50 ms tick.
    const nudgeNow=(_stamp:number)=>{
      if(!isLive())return;
      // Key/button transitions bypass the mouse rate limit. Keep inputs in sequence
      // so a release cannot overtake its press or a one-shot order.
      dirty.current=true;edge=true;
      flush();
    };
    nudge.current=nudgeNow;
    const openBoard=()=>{
      reacquire.current=!!surface&&document.pointerLockElement===surface;
      openRef.current=true;clearControls();releasePointer();
      nudgeNow(performance.now());
    };
    const onKeyDown=(event:KeyboardEvent)=>{
      if(!isLive()||event.altKey||event.metaKey||event.ctrlKey||event.repeat||event.isComposing)return;
      const serialJump=serialJumpKey(robotRef.current?.model_slot,event);
      if((event.target as HTMLElement|null)?.closest?.('input,textarea,select,[contenteditable="true"]'))return;
      if(openRef.current)return;
      if(interactive(event.target)&&(event.code==='Space'||serialJump))return;
      if(cardRef.current&&(frozenRef.current||event.code==='KeyY'||event.code==='KeyO'||event.code==='KeyH'||event.code==='KeyI'))return;
      if(deadRef.current){
        if(event.code==='KeyY')pickFreeRevive();
        if(frozenRef.current||!EXIT_KEYS.has(event.code))return;
      }
      if(HELD_KEYS.includes(event.code))event.preventDefault();
      if(event.code==='KeyU'&&robotRef.current?.model_slot===305){
        if(cardRef.current||pilotMask(robotRef.current,frameRef.current.time))return;
        event.preventDefault();
        jumpMarks.current=!jumpMarks.current;
        return;
      }
      if(event.code==='KeyQ'&&robotRef.current?.role==='infantry'&&!cardRef.current){
        event.preventDefault();
        runeModeRef.current=!runeModeRef.current;
        setRuneMode(runeModeRef.current);
        runeLock.current=null;runeShot.current=null;lockId.current=null;setLockInfo(null);
        tapFire.current=false;keys.current.delete('MouseLeft');keys.current.delete('Space');
        setNotice(runeModeRef.current?'能量机关自瞄 · 按住右键追踪亮靶，左键单发':'装甲板自瞄 · 按住右键锁定装甲板');
        nudgeNow(performance.now());
        return;
      }
      if(event.code==='KeyF'){
        const live=feed.current.frame;
        const robot=live?.robots.find(r=>r.id===activeId);
        if(!live||!robot||cardRef.current||countdownClock.current!==undefined)return;
        const reason=runeAvailability(live,robot);
        if(reason){setNotice(reason);return;}
        runePress.current.begin(performance.now());
        nudgeNow(performance.now());
        return;
      }
      if(event.code==='KeyE'){
        const live=feed.current.frame;
        const robot=live?.robots.find(r=>r.id===activeId);
        if(!live||!robot||!directFold(robot)||cardRef.current||pilotMask(robot,live.time))return;
        event.preventDefault();
        const target=nextFold(robot,foldWanted.current);
        if(target===null)return;
        foldWanted.current=target;
        nudgeNow(performance.now());
        return;
      }
      // I on a 2027 heavy robot is the arm work key: hold it at your own resource station to grab a
      // core, press it at the assembly plinth to choose the ore level. The 42 mm launcher is fitted
      // with J, and O is the ammunition purchase for every robot, heavy included.
      if(event.code==='KeyI'&&!event.repeat&&robotRef.current){
        const robot=robotRef.current;
        if(robot.role==='heavy'){
          if(!robot.alive)return;
          const spot=resourceSpot(robot,frameRef.current);
          const park=spot?[spot.x-spot.dir[0]*spot.reach,spot.y-spot.dir[1]*spot.reach] as const:null;
          const place=park?Math.hypot(robot.x-park[0],robot.y-park[1]):Infinity;
          const gap=spot?Math.hypot(robot.x-spot.x,robot.y-spot.y):Infinity;
          const inResource=robot.last_raw_zones?.includes(`${robot.team}_resource`);
          const stock=(frameRef.current.teams[robot.team] as {energy_units_left?:number}).energy_units_left;
          if(inResource&&!assemblyActive(frameRef.current.assemblies?.[robot.team])){
            if(robot.weak){setNotice('虚弱时无法取矿 · 返回己方补给区或基地');return;}
            if(event.shiftKey&&robot.dual_cargo){
              // Shift belongs to the return chord until released. Keep the parked hull still.
              keys.current.delete('ShiftLeft');keys.current.delete('ShiftRight');
              if(robot.unit_pickup){setNotice('请先松开 I，等待取矿停止');return;}
              const {hands,bays}=robot.dual_cargo;
              returnUnit.current=hands[1]??hands[0]??bays[1]??bays[0];
              if(returnUnit.current==null)setNotice('当前没有可归还的能量单元');
              nudgeNow(performance.now());return;
            }
            if(unitsOnBoard(robot)>=(robot.dual_cargo?4:3)){setNotice(robot.dual_cargo?'四矿满载 · Shift + I 归还一枚':'携带已满 · 前往己方装配区');return;}
            if(stock===0){setNotice('己方资源站已无能量单元');return;}
            if(!spot){setNotice('未收到己方资源站取矿位置');return;}
            // Hold I while driving the last metre in: the send loop starts the grab on the first
            // tick the arm can actually reach, so parking slightly off no longer needs another press.
            heavyHold.current.pick=true;
            const facing=Math.abs(shortest(Math.atan2(spot.dir[1],spot.dir[0]),robot.heading));
            if(gap>spot.reach+PICK_REACH_SLACK)setNotice(`离取矿位还有 ${place.toFixed(1)} m：再向取矿台开近一点`);
            else if(facing>PICK_FACING)setNotice('车头没有正对取矿口：先把车头转向取矿台再按住 I');
            else if(Math.hypot(robot.vx||0,robot.vy||0)>=.6)setNotice('先把机体停稳，再按住 I 取矿');
            else setNotice('按住 I 取矿：机械臂对准能量单元后会自动夹取');
            nudgeNow(performance.now());
            return;
          }
          // J holds the launcher installation at the workbench; I keeps the arm work (mining, ore board).
          // The board is where the launcher note lives, so I never tries to install from a distance.
          // The order board opens anywhere so the levels and their rewards can be read; the engine
          // only accepts the order inside the assembly zone, which the board refuses up front.
          openBoard();
          if(!assemblyActive(frameRef.current.assemblies?.[robot.team]))selectedCore.current=0;
          setAssembly(true);
          return;
        }
      }
      // J: a 2027 heavy fits its 42 mm launcher at the team workbench — hold it while the installer
      // runs. Once the module is on, J does nothing and H is the remote delivery for everyone.
      if(event.code==='KeyJ'&&!event.repeat&&robotRef.current){
        const robot=robotRef.current;
        if(robot.role!=='heavy'||!robot.alive)return;
        // The module can be bolted on at any point in the match; the rules' unlock only decides when it
        // may actually shoot.
        if(robot.launcher==='fitted'||robot.launcher==='installed'){
          setNotice('42 mm 发射机构已经装好');
          return;
        }
        if(robot.dual_cargo&&(robot.unit_pickup||unitsOnBoard(robot)>2)){
          setNotice('安装需要双手空闲 · 先兑矿或在资源站按 Shift + I 归还');return;
        }
        heavyHold.current.install=true;
        setNotice((robot.last_raw_zones??[]).includes(`${robot.team}_workbench`)
          ?'安装 42 mm 发射机构：留在工位内按住 J'
          :'需停在己方工位（workbench）内按住 J 才能安装发射机构');
        nudgeNow(performance.now());
        return;
      }
      // R controls the heavy's 2.5x mechanical sight.
      if(event.code==='KeyR'&&!event.repeat&&robotRef.current){
        const robot=robotRef.current;
        if(!lobActive(robot)){
          setNotice(robot.role==='heavy'?'吊射模式需要先装好 42 mm 发射机构':'吊射模式只在重装机器人上可用');
          return;
        }
        setLobMode(!lobRef.current);
        return;
      }
      // O: local purchase dialog, only on a supply pad, high point or fully controlled outpost.
      if(event.code==='KeyO'&&!event.repeat&&robotRef.current){
        const robot=robotRef.current;
        if(!robot.alive)return;
        if(!canOrderAmmo(robot,frameRef.current)){setNotice('该型号不通过补给购买弹药');return;}
        if(robot.weak){setNotice('虚弱时不能本地买弹，请返回己方补给区或基地');return;}
        if(!inSupply(robot,frameRef.current)){
          setNotice('请前往己方补给区或基地买弹，也可按 H 远程补给');
          return;
        }
        openBoard();
        setStore({mode:'local',tab:'ammo',amount:0});
        return;
      }
      // H: remote store — ammunition or a health delivery, both six seconds after disengaging.
      if(event.code==='KeyH'&&!event.repeat&&robotRef.current){
        const robot=robotRef.current;
        if(!robot.alive){setNotice('阵亡状态不能远程购买');return;}
        openBoard();
        setStore({mode:'remote',tab:canOrderAmmo(robot,frameRef.current)?'ammo':'heal',amount:0});
        return;
      }
      // Y: the 2027 sentry picks its stance from a small board, so the three options are readable
      // instead of a hidden hotkey pair the pilot has to memorise.
      if(event.code==='KeyY'&&!event.repeat){
        const robot=robotRef.current;
        if(!robot||robot.role!=='sentry'||!robot.alive||frameSeason(frameRef.current)!=='2027')return;
        openBoard();
        setPosturePanel(true);
        return;
      }
      // Space is the jump of a wheel-legged chassis; everywhere else it stays the trigger.
      if((event.code==='Space'||serialJump)&&legRangeFor(frameRef.current,robotRef.current)){
        event.preventDefault();
        if(jump.current.stage==='idle'){
          jump.current=serialJump
            ?{stage:'crouch',at:Number.NaN,seen:false,pressed:performance.now(),mode:serialJump}
            :{stage:'crouch',at:performance.now(),seen:false};
        }
        nudgeNow(performance.now());
        return;
      }
      if(!HELD_KEYS.includes(event.code))return;
      // Integrate up to each transition using the *old* keys. A tap entirely
      // between two draws still turns for its actual held time.
      if(turnKeys.has(event.code))steerAim(performance.now());
      keys.current.add(event.code);
      if(event.code==='Space')tapFire.current=true;
      if(event.code==='KeyX')setClimbHeld(true);
      nudgeNow(performance.now());
    };
    const onKeyUp=(event:KeyboardEvent)=>{
      if(!HELD_KEYS.includes(event.code))return;
      if(turnKeys.has(event.code))steerAim(performance.now());
      keys.current.delete(event.code);
      if(event.code==='KeyF')runePress.current.release(performance.now());
      if(event.code==='KeyX')setClimbHeld(false);
      if(event.code==='KeyI')heavyHold.current.pick=false;
      if(event.code==='KeyJ')heavyHold.current.install=false;
      if(turnKeys.has(event.code))held.current=0;
      // Release is pushed at once too: waiting for the next tick would keep the wheels pushing
      // (or the brake off) for another 50 ms, which is exactly what made stopping feel long.
      nudgeNow(performance.now());
    };
    // Listen to only one stream. A mouse pointermove also generates mousemove.
    const moveEvent=typeof PointerEvent==='undefined'?'mousemove':'pointermove';
    const onMove=(event:MouseEvent)=>{
      const current=input.current;
      if(!surface||document.pointerLockElement!==surface||!canLook()||!current)return;
      if('pointerType' in event&&event.pointerType!=='mouse')return;
      if(!applyMouseMotion(current,event,lobRef.current?1/LOB_SCALE:1))return;
      // Publish to the FPV eye before the next scene draw, even when its RAF runs
      // before the cockpit RAF. Only network delivery is coalesced.
      steerAim(performance.now());
      dirty.current=true;flush();
    };
    const onDown=(event:MouseEvent)=>{
      if(!isLive()||openRef.current||!surface?.contains(event.target as Node))return;
      // The right button is the aim assist and the middle one would start autoscroll, so neither
      // may reach the browser — even when the pointer happens to sit over a HUD chip.
      if(event.button===1||event.button===2)event.preventDefault();
      if(!canLook()||posturePanelRef.current||interactive(event.target))return;
      if(document.pointerLockElement!==surface){
        // This trusted mouse gesture is exclusively for acquisition. A press that began
        // outside the lock must not fire after the asynchronous lock change.
        if(event.button===0||event.button===2){event.preventDefault();lockPointer();}
        return;
      }
      if(deadRef.current)return;
      if(event.button===0){
        if(runeModeRef.current){
          const live=feed.current.frame,robot=live?.robots.find(r=>r.id===activeId);
          if(!live||!robot||pilotMask(robot,live.time)||countdownClock.current!==undefined)return;
          if(!keys.current.has('MouseRight')){setNotice('能量机关自瞄 · 按住右键追踪亮靶');return;}
          const target=lockRune(robot,live,{yaw:robot.aim,pitch:robot.pitch},runeLock.current,FPV_EYE_LIFT);
          if(!target||robot.last_shot_time===undefined){setNotice('未锁定己方亮靶');return;}
          if(robot.ammo<=0&&!fortressReserve(live,robot)){setNotice('弹量为零 · 按 O 购买弹药');return;}
          runeShot.current={...target,last_shot_time:robot.last_shot_time};
          nudgeNow(performance.now());
          return;
        }
        keys.current.add('MouseLeft');
        if(lobRef.current)lobShot.current={ammo:robotRef.current?.ammo??0,at:performance.now()};
        else tapFire.current=true;
        nudgeNow(performance.now());
      }
      if(event.button===2){keys.current.add('MouseRight');nudgeNow(performance.now());}
    };
    const onUp=(event:MouseEvent)=>{
      if(event.button===0&&keys.current.delete('MouseLeft'))nudgeNow(performance.now());
      if(event.button===2&&keys.current.delete('MouseRight')){
        runeShot.current=null;runeLock.current=null;
        nudgeNow(performance.now());
      }
    };

    const onContext=(event:MouseEvent)=>{if(!openRef.current)event.preventDefault();};
    let hadLock=false,requesting=false;
    function releasePointer(){
      hadLock=false;
      if(surface&&document.pointerLockElement===surface)document.exitPointerLock?.();
      setLocked(false);
    }
    function canLook(){return isLive()&&!openRef.current&&!frozenRef.current&&!document.hidden;}
    const denied=()=>{
      requesting=false;
      if(canLook()&&document.pointerLockElement!==surface)setLockError(true);
    };
    async function lockPointer(){
      if(!canLook()||requesting||document.pointerLockElement)return;
      if(!surface?.requestPointerLock){denied();return;}
      requesting=true;
      try{
        // Prefer raw relative input. Older platforms can still lock normally.
        try{await surface.requestPointerLock({unadjustedMovement:true});}
        catch(error){
          if(!(error instanceof TypeError||error instanceof DOMException&&error.code===DOMException.NOT_SUPPORTED_ERR))throw error;
          if(!canLook()||document.pointerLockElement)return;
          await surface.requestPointerLock();
        }
        if(!canLook()&&document.pointerLockElement===surface)document.exitPointerLock?.();
      }catch{denied();}
    }
    const onLockChange=()=>{
      requesting=false;
      if(disposed)return;
      const own=!!surface&&document.pointerLockElement===surface;
      if(own&&!canLook()){releasePointer();return;}
      const lost=hadLock&&!own;
      hadLock=own;setLocked(own);
      if(own)setLockError(false);
      // Escape can be consumed by the browser. A deliberate release clears hadLock first.
      if(lost&&canLook())requestMenu();
    };
    function stop(){
      if(disposed)return;
      disposed=true;
      clearControls();clearOrders();releasePointer();stowSight();
      nudge.current=null;stopStream.current=null;
      pilotAim.live=false;pilotAim.yaw=0;pilotAim.pitch=0;pilotAim.runs=0;pilotAim.step=0;
      input.current=null;view.current=null;sent.current=null;
    }
    stopStream.current=stop;
    const onBlur=()=>{if(!disposed)requestMenu();};
    window.addEventListener('keydown',onKeyDown);
    window.addEventListener('keyup',onKeyUp);
    window.addEventListener('blur',onBlur);
    document.addEventListener('pointerlockchange',onLockChange);
    document.addEventListener('pointerlockerror',denied);
    document.addEventListener(moveEvent,onMove);
    surface?.addEventListener('mousedown',onDown);
    document.addEventListener('mouseup',onUp);
    surface?.addEventListener('contextmenu',onContext);
    const focus=()=>{
      if(!canLook()){releasePointer();return;}
      if(reacquire.current){
        reacquire.current=false;
        if(navigator.userActivation?.isActive)lockPointer();
      }
    };
    syncPointer.current=focus;
    void send();
    const timer=window.setInterval(()=>void send(),SEND_MS);
    return()=>{
      stop();
      syncPointer.current=null;
      window.clearInterval(timer);
      window.clearTimeout(flushTimer);
      cancelAnimationFrame(steerFrame);
      window.removeEventListener('keydown',onKeyDown);
      window.removeEventListener('keyup',onKeyUp);
      window.removeEventListener('blur',onBlur);
      document.removeEventListener('pointerlockchange',onLockChange);
      document.removeEventListener('pointerlockerror',denied);
      document.removeEventListener(moveEvent,onMove);
      surface?.removeEventListener('mousedown',onDown);
      document.removeEventListener('mouseup',onUp);
      surface?.removeEventListener('contextmenu',onContext);
    };
  },[enabled,activeId,matchId,view,feed,jumpMarks]);

  useLayoutEffect(()=>{syncPointer.current?.();},[enabled,modal,frozen,activeId]);

  useEffect(()=>{
    const onKey=(event:KeyboardEvent)=>{
      if(event.repeat||event.altKey||event.ctrlKey||event.metaKey||frame.status==='finished')return;
      if((event.target as HTMLElement|null)?.closest?.('input,textarea,select,[contenteditable="true"]'))return;
      const esc=event.code==='Escape';
      if(!esc&&event.code!=='KeyP'&&!(event.code==='KeyY'&&posturePanel)&&!(event.code==='KeyI'&&assembly))return;
      event.preventDefault();
      if(confirming){setConfirming(false);return;}
      if(menu){resume(false);return;}
      if((esc||event.code==='KeyY'||event.code==='KeyI')&&(store||assembly||posturePanel)){closeBoards();return;}
      requestMenu();
    };
    window.addEventListener('keydown',onKey);
    return()=>window.removeEventListener('keydown',onKey);
  },[menu,confirming,store,assembly,posturePanel,frame.status,onOpen]);

  // Read straight off the key set: the HUD already re-renders with every frame, so the badge
  // appears within one tick of the key being pressed.
  const spinKeys=keys.current;
  const spinning=!!piloted&&!dead&&(spinKeys.has('ShiftLeft')||spinKeys.has('ShiftRight'));
  const spinDir=spinKeys.has('KeyA')?'逆时针':spinKeys.has('KeyD')?'顺时针':'逆时针';
  const boostActive=!!piloted&&!dead&&spinKeys.has('KeyC')&&(piloted.supercap_energy_j??0)>0;
  const jumping=!!piloted&&!dead&&jump.current.stage!=='idle';
  const legsFor=legRangeFor(frame,piloted);
  // X holds the step-climbing mode of a stair-climbing wheel-legged chassis. The engine's step
  // event keeps the badge lit for a moment, so releasing or re-pressing the key never blinks it.
  const climbMode=!!piloted&&!dead&&stepClimbFor(frame,piloted)>0;
  const stepActive=climbPulse>0&&performance.now()-climbPulse<900;
  const climbing=climbMode&&(climbHeld||stepActive);
  // The trigger, read live so the heat warning only shows while a shot is actually being held back.
  const triggerHeld=spinKeys.has('MouseLeft')||(!legsFor&&spinKeys.has('Space'));
  // Team gold funds ammunition orders; a team starts a match with none.
  const teamState=frame.teams?.[piloted?.team??'red'] as {resources?:number;purchased_42?:number;purchased_17?:number}|undefined;
  const gold=Number(teamState?.resources??0);
  const canBuy=!!piloted&&canOrderAmmo(piloted,frame);
  const storeKind=canBuy?ammoKind(piloted):null;
  const storeSeason=frameSeason(frame);
  const storePrices=storeKind?ammoPrices(economy,storeSeason,storeKind):null;
  const purchased=Number((storeKind==='42mm'?teamState?.purchased_42:teamState?.purchased_17)??0);
  const storeRule=storePrices?(store?.mode==='remote'?storePrices.remote:storePrices.local):null;
  const wholeBatches=storeSeason==='2027';
  const storeLeft=storeRule?Math.max(0,storeRule.cap-purchased):0;
  const storeMax=ammoLimit(storeRule,purchased,gold,wholeBatches);
  const storeAmount=store?.amount??0;
  const storeCost=storeRule&&storeRule.batch>0?Math.round(storeAmount/storeRule.batch*storeRule.cost):0;
  const batch=wholeBatches&&storeRule?storeRule.batch:1;
  const ammoSteps=wholeBatches?[batch,2*batch,5*batch]:storeKind==='42mm'?[1,2,5,10]:[1,5,10,50];
  const validAmount=storeAmount>0&&storeAmount<=storeMax&&storeAmount%batch===0;
  const healCost=remoteHealCostFor(frame);
  const disengage=disengageWait(frame,piloted);
  const reviveCost=reviveCostFor(frame,piloted);
  // 2027 assembly orders: the rulebook unlocks one more level per minute of match time, each level
  // needs the previous one finished, level 4 only ever completes once, and the arm must carry a
  // core (two for the borrowed-core level).
  const heavy=!!piloted&&piloted.role==='heavy';
  const sentry=piloted?.role==='sentry'&&storeSeason==='2027';
  const atAssembly=!!piloted&&onAssemblyCard(piloted);
  const coreState:AssemblySnapshot|undefined=piloted?frame.assemblies?.[piloted.team]:undefined;
  const otherCore:AssemblySnapshot|undefined=piloted?frame.assemblies?.[piloted.team==='red'?'blue':'red']:undefined;
  const assembling=heavy&&assemblyActive(coreState);
  // After a finished assembly the core re-initialises before it takes the next unit.
  const reinit=Math.max(0,Number(coreState?.repeat_cooldown_s??0));
  const completed:number[]=((frame.teams?.[piloted?.team??'red'] as {completed_difficulties?:number[]}|undefined)?.completed_difficulties)??[];
  const assemblyLevels=[1,2,3,4].map(level=>{
    const unlockAt=(level-1)*60,carry=level===4?2:1;
    const waiting=Math.max(0,Math.ceil(unlockAt-(frame.time??0)));
    const busy=assemblyActive(coreState);
    const reason=!atAssembly?'需停在己方装配区（兑矿台）内下达装配'
      :piloted?.weak?'虚弱时无法装配，请返回己方补给区或基地'
      :assemblyActive(otherCore)&&otherCore?.difficulty===4?'对方四级装配占用双核心'
      :assemblyActive(otherCore)&&level===4?'对方装配中，暂不能借用核心'
      :level===4&&completed.includes(4)?'四级装配本场只能完成一次'
      :waiting>0?`比赛开始 ${unlockAt/60} 分钟后解锁（还差 ${waiting} 秒）`
      :!completed.includes(level)&&level>1&&!completed.includes(level-1)?`需先完成 ${level-1} 级装配`
      :coreState?.difficulty_locked?'核心内已有能量单元：装配完成或核心回收后才能换难度'
      :busy?`${coreState?.difficulty??1} 级装配进行中`
      :reinit>0?`能量核心重新初始化中 · 还剩 ${Math.ceil(reinit)} 秒`
      :unitsOnBoard(piloted)<carry?`需 ${carry} 个能量单元 · 当前 ${unitsOnBoard(piloted)} 个`
      :completed.includes(level)?'已完成 · 可再次装配（非首次收益）':'可装配';
    const ready=reason==='可装配'||reason.startsWith('已完成');
    return {level,ready,reason,first:!completed.includes(level)};
  });
  // A failed attempt has to be visible even with the panel closed: the state machine keeps the
  // reason and the core's salvage countdown, so both read straight off the frame.
  const coreFailed=coreState?.stage==='failed';
  const coreHeld=Number(coreState?.core_units??0);
  const salvageIn=Number(coreState?.recover_in_s??0);
  const failText=coreFailed?`装配失败 · ${assemblyFailText(coreState?.fail_reason)}${coreHeld>0&&coreState?.recover_in_s!=null?` · ${salvageIn.toFixed(1)} 秒后回收`:''}`:'';
  const rewards:Record<number,string>={
    1:'重装升至 5 级 · 每 10 秒 +40 金币',
    2:'重装升至 7 级 · 等级上限 7 · 每 10 秒额外 +20 金币',
    3:'重装及上限升至 10 级 · 解锁 42 mm · 地面机体、前哨和基地防御 +25% · 每 10 秒额外 +20 金币',
    4:'地面机体、前哨和基地防御 +50% · 每 10 秒额外 +40 金币（限一次）',
  };
  // The rules' unlock decides when the 42 mm may shoot; bolting the module on is allowed at any time.
  const teamLauncherUnlocked=launcherUnlockedFor(frame,piloted);
  const launcherNote=piloted&&piloted.role==='heavy'
    ?(piloted.launcher==='installed'?'42 mm 发射机构已安装 · H 是远程补给'
      :piloted.launcher==='fitted'?(teamLauncherUnlocked?'42mm 未最终确认 · 开一枪即定装':'42mm 已装好 · 解锁后才能发射')
      :piloted.launcher==='installing'?'正在安装 42 mm 发射机构：留在工位内按住 J'
      :piloted.launcher==='unlocked'?'42 mm 已解锁：开到己方工位按住 J 安装'
      :'42 mm 可随时提前安装 · 解锁后才能发射')
    :'';

  function closeAssembly(){
    parkingHeading.current=undefined;
    coreJob.current=null;coreAction.current=null;assemblyOrder.current=null;
    assemblyOpen.current=false;
    setAssembly(false);
  }

  function orderAssembly(level:number){
    // Keep asking for a few seconds: the engine samples the order on its own rules ticks, and it
    // answers with `assembly_start` or `assembly_refused`. Only a real answer ends the retry.
    if(!enabled||!assemblyOpen.current||assemblyOrder.current||!assemblyLevels.some(option=>option.level===level&&option.ready))return;
    selectedCore.current=0;
    assemblyOrder.current={level,until:performance.now()+4000};
    setNotice(`正在下达 ${level} 级装配指令…`);
    nudge.current?.(performance.now());
  }

  // Rule 89: pulling the unit out ends the attempt on the spot; it lands back in the robot (or the
  // team's stock when the bays are full).
  function orderExtract(){
    coreJob.current=null;coreAction.current='assembly_extract';
    setNotice(`请求从${coreName(selectedCore.current)}取出能量单元 · 等待裁判判定`);
    nudge.current?.(performance.now());
  }

  function confirmCancel(){
    coreAction.current='assembly_cancel';
    setNotice('已请求取消装配 · 等待回收');
    nudge.current?.(performance.now());
  }

  function closeStore(){
    setStore(null);
  }

  // A heavy robot buys 42 mm ammunition at the supply pad like everyone else: O opens the ordinary
  // purchase dialog; the ore board only appears behind I, at the assembly plinth.
  function openLocalStore(){
    if(!piloted)return;
    if(!canBuy||piloted.weak||!inSupply(piloted,frame))return;
    closeAssembly();
    setStore({mode:'local',tab:'ammo',amount:0});
  }

  function adjustStore(delta:number){
    setStore(s=>{
      if(!s||s.tab!=='ammo')return s;
      return {...s,amount:Math.max(0,Math.min(storeMax,s.amount+delta))};
    });
  }

  function placeAmmo(remote:boolean,amount:number){
    if(!piloted||!storePrices)return;
    buy.current={remote,amount};
    const rule=remote?storePrices.remote:storePrices.local;
    const cost=Math.round(amount/rule.batch*rule.cost);
    const stamp=performance.now();
    buyPending.current=stamp;
    setNotice(`正在提交${remote?'远程':'本地'}购弹 · ${amount} 发 · ${cost} 金币`);
    window.clearTimeout(buyTimer.current);
    buyTimer.current=window.setTimeout(()=>{
      if(buyPending.current!==stamp)return;
      buyPending.current=0;buy.current=null;
      setNotice('尚未收到购弹回执，请核对弹量和配送状态');
    },2400);
  }

  function confirmStore(){
    if(!enabled||!store||!piloted||dead||card)return;
    if(store.tab==='ammo'){
      if(!storePrices||!validAmount)return;
      if(store.mode==='local'&&(piloted.weak||!inSupply(piloted,frame)))return;
      if(store.mode==='remote'&&disengage>0)return;
      placeAmmo(store.mode==='remote',store.amount);
    }else{
      if(disengage>0||gold<healCost||piloted.pending_heal!=null)return;
      healOrder.current=performance.now()+1500;
      setNotice(`正在提交远程回血 · ${healCost} 金币`);
    }
    closeStore();
  }

  function buyRevive(){
    if(!enabled||!piloted||piloted.alive||card)return;
    if(gold<reviveCost){setNotice(`金币不足：立即复活需 ${reviveCost} 金币（现有 ${Math.round(gold)}）`);return;}
    revive.current=true;
    setNotice(`正在申请立即复活 · ${reviveCost} 金币`);
    nudge.current?.(performance.now());
  }
  // Choosing the free card is a real answer to the panel's question: it marks the countdown as the
  // path taken (and can be pressed with Y), so a pilot never spends gold by reflex.
  function pickFreeRevive(){
    // The keyboard listener survives frame changes. Use the current referee
    // state for the Y shortcut as well as for the pointer button.
    const robot=robotRef.current;
    if(!runningRef.current||!robot||robot.alive||cardRef.current||robot.red_card)return;
    if(robot.role==='sentry'&&robot.sentry_manual_confirmation){
      if(robot.respawn_progress+1e-8<robot.respawn_required)return;
      confirmRevive.current=true;
    }
    setFreePicked(true);
  }

  // The board closes on a choice and hands the pointer back, so a stance switch is one keypress and
  // one click instead of a trip through the mouse look.
  function choosePosture(value:Posture,enhanced:boolean){
    if(!enabled||!piloted||!sentry||dead||card)return;
    const budget=postureWindow(piloted,value,frame.time);
    if(budget.cooldown>0||enhanced&&budget.enhancedLeft===0)return;
    postureWanted.current={posture:value,posture_enhanced:enhanced};
    setPosturePanel(false);
    setNotice(`已选择${enhanced?'强化':''}${POSTURE_NAMES[value]}姿态`);
  }

  // Range to the point under the reticle, shown next to the scope: the pilot aims by distance, and
  // the flat arc only reaches about 21 m, so the scope has to say when the crosshair is too far.
  const lobRange=lob&&piloted&&!mask&&lobActive(piloted)
    ?(()=>{const p=lobPoint(piloted,frame,view.current?.yaw??piloted.aim??0,view.current?.pitch??0);
        return p?Math.hypot(p[0]-piloted.x,p[1]-piloted.y):null;})()
    :null;
  const lobReach=mask?'':lobRange===null?' · 无落点（准星压在地面或装甲板上）'
    :lobRange>LOB_MAX_RANGE?' · 超出射程（42 mm 平射约 21 m）'
    :` · ${lobRange.toFixed(0)} m`;


  if(frame.status==='finished')return null;
  if(!piloted||!activeId||active!==seat)return <div className="pilot-penalty" role="status">
    <div>等待所选机体数据<button onClick={()=>setConfirming(true)}>退出驾驶</button>
      {confirming&&<><button onClick={()=>setConfirming(false)}>返回</button><button onClick={exitMatch}>{lan?'确认退出驾驶':'确认结束比赛'}</button></>}
    </div>
  </div>;
  const deadlines=assembling&&coreState?coreState.cores.flatMap(c=>pairDeadlines(coreState,c.core,frame.time)
    .map(d=>`${coreName(c.core)} 步骤 ${d.step} · ${d.left.toFixed(1)} s`)):[];
  const guide=assembling&&coreState?`${atAssembly?'按 I 操作科技核心':`返回装配区 · 还剩 ${Math.max(0,coreState.buffer_until+15-frame.time).toFixed(1)} s`}${deadlines.length?' · '+deadlines.join(' / '):''}`
    :heavy&&coreFailed&&coreHeld?failText:fortressHint(frame,piloted)||supplyHint(frame,piloted);
  const muzzle=frame.robot_models?.[piloted.model_slot??piloted.slot]?.muzzle_speed_mps??speeds[storeSeason]?.[piloted.role];
  // rules.json buffs.fortress.heavy_reserve_per_42mm. The referee spends
  // reserve first. The on-board count is unchanged until the reserve runs out.
  const reserve=ammoKind(piloted)?Math.floor(fortressReserve(frame,piloted)/(is42(piloted.role)?10:1)):0;
  return <>
    {preparing&&!broadcastCountdown&&!card&&<DriveStart robot={piloted} countdown={countdown} legs={!!legsFor} climb={climbMode}
      armed={!!ammoKind(piloted)&&(piloted.role!=='heavy'||piloted.launcher==='installed'||piloted.launcher==='fitted'&&teamLauncherUnlocked)}/>}
    {card&&<div className="pilot-penalty red" role="status">
      <div>
        <b>红牌 · 图传断开</b>
        <span>本局无法复活</span>
        <small>按 P 打开驾驶菜单</small>
      </div>
    </div>}
    {!preparing&&!card&&<>
      {lob&&!dead&&<div className="pilot-scope" aria-label="吊射机械瞄具">
        {/* The tube is modelled in 3D and the lens pass in `sight.tsx` magnifies its bore; the cross
            itself is UI, so it stays a one-pixel hairline at any resolution and any magnification. */}
        <div className="pilot-lob-cross" aria-hidden="true">
          <svg viewBox="0 0 200 200">
            <g className="lob-shadow">
              <line x1="100" y1="6" x2="100" y2="88" vectorEffect="non-scaling-stroke"/>
              <line x1="100" y1="112" x2="100" y2="194" vectorEffect="non-scaling-stroke"/>
              <line x1="6" y1="100" x2="88" y2="100" vectorEffect="non-scaling-stroke"/>
              <line x1="112" y1="100" x2="194" y2="100" vectorEffect="non-scaling-stroke"/>
            </g>
            <g className="lob-line">
              <line x1="100" y1="6" x2="100" y2="88" vectorEffect="non-scaling-stroke"/>
              <line x1="100" y1="112" x2="100" y2="194" vectorEffect="non-scaling-stroke"/>
              <line x1="6" y1="100" x2="88" y2="100" vectorEffect="non-scaling-stroke"/>
              <line x1="112" y1="100" x2="194" y2="100" vectorEffect="non-scaling-stroke"/>
            </g>
            <circle className="lob-dot" cx="100" cy="100" r="1.3"/>
          </svg>
        </div>
      </div>}
      {!dead&&<>
        {!lob&&!modal&&<RoleInstruments robot={piloted} frame={frame} legs={!!legsFor} climb={climbMode}
          spinning={spinning} climbing={climbing} boost={boostActive} jumping={jumping} landing={jump.current.stage==='land'}
          high={jump.current.mode==='high'} marks={!!jumpMarks?.current} units={unitsOnBoard(piloted)} canBuy={canBuy} assembly={!!assembling}/>}
        <AimRing robot={piloted} reserve={reserve} time={frame.time} heatBlocked={heatBlocked} speed={muzzle} lob={lob} launcherUnlocked={teamLauncherUnlocked}>
          {piloted.role==='infantry'&&!modal&&<div className={'pilot-aim-mode'+(runeMode?' rune':'')} role="status">
            <kbd>Q</kbd>{runeMode?'能量机关自瞄':'装甲板自瞄'}
            {runeMode&&<em>{!spinKeys.has('MouseRight')?'右键追踪 · 左键单发':runeLock.current?'预测追踪中':'等待亮靶'}</em>}
          </div>}
        </AimRing>
        <DriveStrip robot={piloted} capNominal={supercapNominal} boost={boostActive} headingRef={headingRef} disengage={disengage}/>
      </>}
      {mask==='heat'&&<VideoInterruption title="热量超限"/>}
      {mask==='yellow'&&<VideoInterruption title="黄牌 · 图传中断" seconds={(piloted.fpv_blocked_until??0)-frame.time}/>}
      <Vitals robot={piloted} reserve={reserve>0} time={frame.time} clearing={clearing} thresholds={thresholds} portrait={portrait} launcherUnlocked={teamLauncherUnlocked} disengage={disengage} chips={robotBuffs(piloted,frame)}/>
      {hit&&!dead&&<div key={hit.tick} className="pilot-hit" aria-hidden="true" onAnimationEnd={()=>setHit(null)}>
        {hit.angle!==null&&<svg viewBox="0 0 160 160" style={{transform:`translate(-50%,-50%) rotate(${hit.angle}deg)`}}>
          <path d="M48 24Q80 1 112 24Q80 13 48 24" fill="#ff5145" stroke="#5c0906"/>
        </svg>}
      </div>}
      <div className="pilot-status">
        {piloted.transform_allowed&&!dead&&!modal&&<FoldStatus robot={piloted} wanted={foldWanted.current}/>}
        {lockInfo&&!dead&&!mask&&<div className="pilot-lock">
          <i className="bracket"/><span>锁定 {lockLabel(lockInfo.id,frame,lockInfo.side)}</span><em>{lockInfo.distance.toFixed(1)} m</em>
        </div>}
        {spinning&&<div className="pilot-spin"><i/>{`小陀螺 · ${spinDir} · ${spinRateFor(frame,piloted,boostActive).toFixed(1)} rad/s${boostActive?' · 超电加速':''}`}</div>}
        {boostActive&&<div className="pilot-boost"><i/>超电输出 · 200 W · {Math.round(piloted.supercap_energy_j??0)} J</div>}
        {jumping&&<div className="pilot-jump"><i/>{jump.current.stage==='crouch'?'下蹲蓄力':piloted.grounded===false?'腾空'
          :jump.current.stage==='land'?'腿部缓冲':jump.current.seen?'落地缓冲':'等待起跳'}</div>}
        {climbing&&!jumping&&<div className="pilot-jump"><i/>{stepActive?'正在登阶':'登阶模式 · 抵住台阶自动抬腿上台阶'}</div>}
        {lob&&!dead&&<div className="pilot-scope-label">吊射 2.5×{lobReach}{lobShot.current?' · 抬炮中':''} · R 收镜</div>}
        {heatBlocked&&!heatLocked&&!dead&&triggerHeld&&<div className="pilot-heatlock">热量保护 · 暂停射击</div>}
      </div>
      {!dead&&!modal&&<div className="pilot-prompts">
        <WorkProgress robot={piloted}/>
        <RuneProgress frame={frame} robot={piloted} hold={runePress.current.progress(performance.now())}/>
        {report&&<div className="pilot-notice" role="status">{report}</div>}
        {notice?<div className="pilot-notice" role="status"><i/>{notice}</div>
          :report?null
          :guide&&<div className="pilot-notice supply" role="status">{guide}</div>}
        {!locked&&<div className="pilot-grab" role="status">{lockError
          ?'未锁定鼠标 · 点击重试，或用 Edge / Chrome 打开游戏'
          :lan?'点击画面锁定鼠标 · 再按左键开火 · P 菜单':'点击画面锁定鼠标 · 再按左键开火 · P 暂停'}</div>}
      </div>}
      {clearing&&<div className="pilot-evacuate" role="status">
        <strong>装配中战亡 · 脱离科技核心 {Math.ceil(exitLeft)} s</strong>
        <span>WASD 移动 · 鼠标转向 · 发射机构已断电</span>
        <span>{freePicked?'已选择免费复活':'Y 免费复活'} {respawnLeft} s · P 购买复活</span>
      </div>}
      {frozen&&!menu&&<RespawnPanel robot={piloted} respawnLeft={respawnLeft} respawnShare={respawnShare}
        gold={gold} reviveCost={reviveCost} freePicked={freePicked} onBuy={buyRevive} onFree={pickFreeRevive}
        fast={fastRespawn} notice={notice}/>}
    </>}
    {menu&&<DriveMenu lan={lan} robot={piloted} paused={paused} canBuy={canBuy} atSupply={inSupply(piloted,frame)} masked={card} legs={!!legsFor}
      climb={climbMode} sentry={sentry} clearing={clearing} gold={gold} reviveCost={reviveCost}
      fullscreen={fullscreen} onFullscreen={onFullscreen} sound={sound} onSound={onSound}
      onResume={resume} onWatch={onWatch} confirming={confirming} onConfirm={setConfirming} onExit={exitMatch}/>}
    {enabled&&posturePanel&&sentry&&!card&&!dead&&<>
      <div className="pilot-backdrop" onClick={()=>setPosturePanel(false)}/>
      <div className="pilot-panel pilot-posture" role="dialog" aria-label="更换哨兵姿态">
        <div className="pilot-heading"><ShieldCheck size={14}/><span>哨兵姿态</span><em>当前 {POSTURE_NAMES[piloted.posture??'move']}{piloted.posture_enhanced?' · 强化':''} · Y 关闭</em>
          <button className="pilot-x" onClick={()=>setPosturePanel(false)} aria-label="关闭姿态面板">✕</button></div>
        <PostureChoices robot={piloted} time={frame.time} choose={choosePosture}/>
      </div>
    </>}
    {enabled&&assembly&&heavy&&!card&&!dead&&assembling&&coreState&&<>
      <div className="pilot-backdrop drive-core-shade" onClick={closeAssembly}/>
      <CoreConsole robot={piloted} s={coreState} time={frame.time} selected={selectedCore.current} work={coreJob.current}
        onSelect={side=>operateCore(null,side)} onWork={job=>operateCore(job)}
        onExtract={orderExtract} onClose={closeAssembly} notice={notice}/>
    </>}
    {enabled&&assembly&&heavy&&!card&&!dead&&!assembling&&<>
      <div className="pilot-backdrop" onClick={closeAssembly}/>
      <div className="pilot-panel pilot-store pilot-assembly" role="dialog" aria-label="选择装配难度">
        <div className="pilot-heading"><Layers size={14}/><span>选择装配等级</span>
          <em>重装 · {piloted.slot} 号 · 携带 {unitsOnBoard(piloted)} 个能量单元</em><button className="pilot-x" onClick={closeAssembly} aria-label="关闭装配">✕</button></div>
            {notice&&<p className="core-note" role="status">{notice}</p>}
            {coreState?.stage==='complete'&&<div className="core-settled" role="status">
              <strong>{coreState.difficulty} 级装配完成</strong>
              <span>重装等级 {piloted.level}　科技收入 {frame.teams[piloted.team].tech_income} 金币 / 10 秒</span>
              {reinit>0&&<span>核心重新初始化 · 还剩 {reinit.toFixed(1)} 秒</span>}
            </div>}
            {coreFailed&&<p className="pilot-store-fail">{failText}</p>}
            {coreFailed&&coreHeld>0&&<div className="pilot-actions"><button disabled={!atAssembly||piloted.weak} onClick={confirmCancel}>取消装配 · 请求回收</button></div>}
            <div className="pilot-store-info"><b>装配顺序</b><span>选级 → 等待就位 → 分步操作 → 手动确认 · 前三级各 1 个，四级 2 个</span></div>
            <div className="pilot-store-info"><b>发射机构</b><span>{launcherNote}</span></div>
            <div className="pilot-assembly-levels" role="group" aria-label="装配难度">
              {assemblyLevels.map(({level,ready,reason,first})=><button key={level} className={ready?'ready':''} disabled={!ready} onClick={()=>orderAssembly(level)}>
                <b>{level} 级</b><small>{reason}</small><i>{first||level===4?rewards[level]:`重复收益 · 每 10 秒额外 +${level*4} 金币`}</i>
              </button>)}
            </div>
            {coreState?.difficulty_locked&&coreHeld>0&&<p className="pilot-store-note">核心内已有 {coreHeld} 个能量单元：装配难度已锁定（规则：核心内有单元时不得改难度）。</p>}
            {unitsOnBoard(piloted)<1&&<p className="pilot-store-warn">没有携带能量单元：先开到己方矿区，按住 I 让机械臂夹取。</p>}
            {!atAssembly&&<p className="pilot-store-warn">当前不在己方装配区：开到兑矿台（场心）再下达装配。</p>}
            {atAssembly&&<p className="pilot-store-note">在区内装配时发射机构断电。无敌保护累计 45 秒，刷新最高装配等级后重置。</p>}
            <div className="pilot-actions">
              {storePrices&&inSupply(piloted,frame)&&<button onClick={openLocalStore}>本区购买 {storeKind} 弹药</button>}
              <button onClick={closeAssembly}>关闭</button>
            </div>
      </div>
    </>}
    {enabled&&store&&!card&&!dead&&<>
      <div className="pilot-backdrop" onClick={closeStore}/>
      <div className={`pilot-panel pilot-store ${store.tab==='ammo'?'pilot-ammo-board':''}`} role="dialog" aria-label={store.tab==='ammo'?`${storeKind??''} 弹丸补给面板`:'远程补给'}>
        <div className="pilot-heading"><Coins size={16}/><span>{store.tab==='ammo'?`${storeKind} 弹丸补给`:'远程补给'}</span>
          <em>{store.mode==='local'?'本地 · 立即补弹':'远程 · 6 秒送达'} · {piloted.slot} 号</em>
          <button className="pilot-x" onClick={closeStore} aria-label="关闭购买">✕</button></div>
          {store.mode==='remote'&&<div className="pilot-team-switch" role="group" aria-label="远程项目">
            <button className={store.tab==='ammo'?'active':''} disabled={!storePrices} onClick={()=>setStore(s=>s?{...s,tab:'ammo',amount:0}:s)}>远程买弹</button>
            <button className={store.tab==='heal'?'active':''} onClick={()=>setStore(s=>s?{...s,tab:'heal'}:s)}>远程买血</button>
          </div>}
          {store.tab==='ammo'
            ?(storePrices?<>
              <div className="pilot-ammo-slot">
                <span className="pilot-ammo-caption">当前弹量 / 可购发数</span>
                <b className="pilot-ammo-ratio">{Math.floor(piloted.ammo)} / {storeMax}</b>
                <div className="pilot-ammo-stepper" role="group" aria-label="兑换数量">
                  {[...ammoSteps].reverse().map(step=><button key={'m'+step} disabled={storeAmount-step<0} onClick={()=>adjustStore(-step)}>-{step}</button>)}
                  <output aria-live="polite">{storeAmount}</output>
                  {ammoSteps.map(step=><button key={'p'+step} disabled={storeAmount+step>storeMax} onClick={()=>adjustStore(step)}>+{step}</button>)}
                </div>
              </div>
              <div className="pilot-ammo-meta">
                <span>合计 <b>{storeCost}</b> 金币</span>
                <span>{store.mode==='local'?'补给区':'远程'} {storeRule?.batch} 发 / {storeRule?.cost} 金币</span>
                <span>现有 {Math.round(gold)} · 已购 {purchased}/{storeRule?.cap} · 剩余 {storeLeft} 发</span>
              </div>
              {store.mode==='local'&&piloted.weak&&<p className="pilot-store-warn">虚弱时无法本地买弹</p>}
              {store.mode==='local'&&!inSupply(piloted,frame)&&<p className="pilot-store-warn">已离开本地补给范围</p>}
              {storeRule&&storeLeft<batch?<p className="pilot-store-warn">本队剩余额度不足 {batch} 发。</p>
                :storeMax===0||storeCost>gold?<p className="pilot-store-warn">金币不足。</p>:null}
              {store.mode==='remote'&&disengage>0&&<p className="pilot-store-warn">远程下单需脱离交战 6 秒：还要 {Math.ceil(disengage)} 秒</p>}
            </>:<p className="pilot-hints">正在读取规则价格…</p>)
            :<>
              <div className="pilot-store-info"><b>远程兑换血量</b><span>6 秒后送达 · 按当前后勤系数恢复生命上限的 {Number((60*logisticsOf(frame,piloted.team)).toFixed(2))}%</span></div>
              <div className="pilot-store-info"><span>费用 <b>{healCost}</b> 金币</span><span>50 + ROUNDUP(已进行秒数 ÷ 60 × 20) · 现有 {Math.round(gold)}</span></div>
              <p className="pilot-store-note">以送达时的后勤系数为准。等待期间阵亡则兑换失效，金币不返还。</p>
              {disengage>0&&<p className="pilot-store-warn">远程兑换需脱离交战 6 秒：还要 {Math.ceil(disengage)} 秒</p>}
              {piloted.pending_heal!=null&&<p className="pilot-store-warn">血量配送中 · 剩余 {Math.ceil(Math.max(0,piloted.pending_heal-frame.time))} 秒</p>}
              {gold<healCost&&<p className="pilot-store-warn">金币不足</p>}
            </>}
          <button className="pilot-ammo-confirm" onClick={confirmStore} disabled={store.tab==='ammo'
            ?(!validAmount||storeCost>gold||(store.mode==='local'?(piloted.weak||!inSupply(piloted,frame)):disengage>0))
            :(disengage>0||gold<healCost||dead||piloted.pending_heal!=null)}>
            {store.tab==='ammo'?storeAmount?`确认购买 ${storeAmount} 发 · ${storeCost} 金币`:'请选择弹量':`确认回血 · ${healCost} 金币`}
          </button>
      </div>
    </>}
  </>;
}
