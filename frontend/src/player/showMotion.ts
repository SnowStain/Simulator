import {HEAVY_INSTALL_SECONDS,DEMO_STAGES,HEAVY_CONCEPT,HEAVY_DUAL,HEAVY_FIRE_DURATION} from '../heavyConcept';
import type {RobotHardware} from '../types';
import {galleryDualYaw} from '../sentryYaw';
import {isDemonstration,type GalleryMotion} from './galleryMotion';

export const dualAxes=['肩部偏航','肩部抬升','上臂旋转','肘部屈伸','前臂旋转','腕部俯仰','腕部旋转','夹爪开合'];
export const heavyAxes=['基座偏航','大臂俯仰','肘部齿轮','前臂旋转','腕部俯仰','腕部带传动','夹爪开合'];
export type Clip={label:string;at:number;duration:number;signedPitch?:boolean};
// Seconds within each operation. Each stop is a useful contact or handoff.
export const oreSteps:Partial<Record<string,[string,number][]>>={
  取矿:[['对位',1.9],['夹紧',2.5],['抽出',3.8],['入仓',5.7],['撤手',7]],
  兑矿:[['出仓',2.65],['插入',4.14],['抬升',4.7],['翻转',5.45],['转角',6.15],['撤手',7]],
  双臂取矿:[['对位',.8],['夹紧',1.15],['提起',1.9],['分仓',3.35],['落座',4],['撤手',5]],
  四级兑矿:[['出仓',1.9],['对准双销',3.8],['插入',5.8],['抬升',7.134],['翻转',8.134],['双侧确认',9.27],['撤手',10.8]],
};
export function clipsFor(m:RobotHardware){
  const clips:Clip[]=[];
  function add(label:string,duration:number,at=0){clips.push({label,at,duration});}
  if(m.drone_count){
    add('无人机撞击',12);
    if(m.slot===2764)add('四机弹射',8);
    for(let i=0;i<m.drone_count;i++)add('机位 '+(i+1)+' 起降',8,8*i);
    add('平台升降',4);add('旋翼对转',4);add('机库偏航',5);add('机库俯仰',5);
    return clips;
  }
  if(m.asset===HEAVY_CONCEPT){
    add('悬挂压缩',4);add('云台偏航',5);add('云台俯仰',5);add('摩擦轮',4);
    heavyAxes.forEach(label=>add(label,3));
    DEMO_STAGES.forEach(({label,at},i)=>add(label,DEMO_STAGES[i+1]?DEMO_STAGES[i+1].at-at:HEAVY_FIRE_DURATION,at));
  }else if(m.asset===HEAVY_DUAL){
    add('舵轮转向',4);add('展臂',2.75);
    dualAxes.forEach(label=>add(label,3));
    add('双臂前伸',3.05,2.75);add('双臂取矿',5);add('四级兑矿',10.8);add('安装模块',6,5.8);
    add('腰部偏航',4);add('模块俯仰',4);add('摩擦轮',4);add('发射',HEAVY_FIRE_DURATION);add('收臂',2.75,13.25);
  }else{
    add('云台偏航',5);
    if(galleryDualYaw(m))add('小轴微调',4);
    if(m.slot===2774)add('云台横滚',2*m.transform_time_s!);
    clips.push({label:'云台俯仰',duration:5,at:0,signedPitch:true});
    add('摩擦轮',4);
    if(m.asset==='/assets/rm27/NJUSTProvincial.glb')add('舵轮转向',4);
    if(m.slot===2733)add('弹链传动',6);
    if(m.leg_type)add('轮腿伸缩',4);
    if(m.slot===2771)add('四连杆悬挂',4);
    add('云台瞄准',5);
    add('发射',3);
    if(m.transform_allowed)add('过洞收展',m.slot===2774?2*m.transform_time_s!:6);
    if(m.capabilities.jump){add('普通跳',3);add('大跳',3);}
    if(m.step_climb_m||m.slot===2771)add('登阶',4);
    if(m.capabilities.self_righting)add('自行翻正',5);
  }
  if(m.asset===HEAVY_CONCEPT||m.asset===HEAVY_DUAL)add('吊射瞄具',4);
  add('底盘行驶',4);
  return clips.sort((a,b)=>Number(!!oreSteps[b.label])-Number(!!oreSteps[a.label]));
}

// Normalized travel is independent of the camera and of real time. The rigs
// still sample their original local phases, including the heavy arm offsets.
export type ShowClock={current:number;action:string;phase:number;held?:Record<string,number>;gallery?:GalleryMotion};
export function samplePose(c:ShowClock,clip:Clip|undefined,phase:number){
  c.action=clip?.label??'';
  // The exact end belongs to the next stage on the shared arm / deck rig.
  c.phase=clip?Math.max(0,Math.min(1-1e-8,phase)):0;
  c.current=clip?clip.at+c.phase*clip.duration:0;
}

export function shortcuts(clips:Clip[]){
  return ['双臂取矿','四级兑矿','安装模块','取矿','兑矿','快换','机位 1 起降','平台升降','旋翼对转',
    '过洞收展','四连杆悬挂','大跳','自行翻正','云台横滚','弹链传动','小轴微调','云台瞄准','云台俯仰','底盘行驶']
    .flatMap(label=>clips.filter(c=>c.label===label)).slice(0,3);
}

// A slider covers the joint's physical travel. Playback uses the entire
// motion curve, so read the same position back when the mouse takes over.
export function travel(clip:Clip){
  const label=clip.label;
  if(clip.signedPitch||['云台偏航','小轴微调','舵轮转向','腰部偏航','机库偏航','机库俯仰'].includes(label)){
    return {min:-1,stop:1,phase:(x:number)=>x<0?1+Math.asin(x)/(2*Math.PI):Math.asin(x)/(2*Math.PI),
      position:(p:number)=>Math.sin(p*2*Math.PI)};
  }
  if([...dualAxes,...heavyAxes,'吊射瞄具','悬挂压缩','云台俯仰','云台横滚','模块俯仰','过洞收展','四连杆悬挂','轮腿伸缩','平台升降'].includes(label)){
    return {min:0,stop:1,phase:(x:number)=>Math.acos(1-2*x)/(2*Math.PI),
      position:(p:number)=>(1-Math.cos(p*2*Math.PI))/2};
  }
  const stops:Record<string,number>={
    平动:.25,小陀螺:.18,自瞄:.25,
    展臂:1,收臂:1,双臂前伸:.37,取矿:.48,兑矿:.76,快换:1,安装模块:1,
    云台瞄准:.24,自行翻正:.36,发射:clip.duration===HEAVY_FIRE_DURATION?.18:.32,
    摩擦轮:.41,旋翼对转:.41,底盘行驶:.45,
  };
  return {min:0,stop:stops[label]??.5,phase:(x:number)=>x,position:(p:number)=>p};
}

// These clips end in a different pose. Follow the same path back instead
// of teleporting a loaded gripper to the start of the next loop.
const reverseAtEnd=new Set(['展臂','安装模块','快换']);
export function createPose(){
  const clock:ShowClock={action:'',current:0,phase:0};
  let active:Clip|undefined,range:ReturnType<typeof travel>|undefined;
  let returning:Clip|undefined;
  let position=0,start=0,target=0,elapsed=0,duration=0;
  let playing=false,reverse=false,once=false,finished=false;
  let release:Record<string,number>|undefined;
  function set(clip:Clip|undefined,value:number,animate:boolean,hold=false){
    const previous=active??returning;
    playing=finished=false;
    // Leave the controls idle immediately while the joints come to rest.
    returning=!clip&&animate&&previous&&!oreSteps[previous.label]&&!isDemonstration(previous.label)?previous:undefined;
    release=returning&&clock.held?{...clock.held}:undefined;
    if(!hold&&!release)delete clock.held;
    active=clip;
    const motion=active??returning;
    if(previous!==motion){position=0;range=motion?travel(motion):undefined;}
    start=position;target=Math.max(range?.min??0,Math.min(1,value));
    duration=animate&&motion?Math.min(returning?.66:1.25,motion.duration*.32)*Math.abs(target-start):0;
    if(release)duration=Math.max(duration,.38);
    elapsed=0;
    update(0);
  }
  function play(clip:Clip,complete=false){
    const feed=clip.label==='弹链传动';
    const phase=active===clip&&!finished&&position<1?clock.phase:feed?clock.held?.[clip.label]??0:0;
    set(clip,0,false,feed);
    if(clock.held)delete clock.held[clip.label];
    playing=true;
    once=complete;
    reverse=reverseAtEnd.has(clip.label);
    elapsed=phase;
    update(0);
  }
  function drag(clip:Clip,value:number){
    // Keep an independently adjusted head, linkage and wheels in place
    // while another part of the same ground vehicle is being dragged.
    const held=clock.held??={};
    if(active&&active!==clip&&playing)held[active.label]=position;
    set(clip,value,false,true);
    held[clip.label]=position;
  }
  function update(dt:number){
    if(playing&&active&&range){
      if(oreSteps[active.label]){
        elapsed=Math.min(1,elapsed+Math.min(dt,.08)/active.duration);
        position=elapsed;
        samplePose(clock,active,position);
        if(position===1)set(active,1,false);
        return playing;
      }
      const seconds=active.label==='快换'||active.label==='安装模块'?HEAVY_INSTALL_SECONDS:active.duration;
      elapsed+=Math.min(dt,.08)/seconds;
      if(once&&elapsed>=1){
        playing=false;finished=true;
        position=target=range.position(1);
        samplePose(clock,active,1);
        return false;
      }
      elapsed%=reverse?2:1;
      const phase=elapsed>1?2-elapsed:elapsed;
      position=range.position(phase);
      samplePose(clock,active,phase);
      return true;
    }
    if(finished)return false;
    elapsed=Math.min(duration,elapsed+Math.min(dt,.08));
    const u=duration?elapsed/duration:1;
    const weight=u*u*(3-2*u);
    position=start+(target-start)*weight;
    if(release&&clock.held){
      for(const axis in release)clock.held[axis]=release[axis]*(1-weight);
      if(elapsed>=duration){release=undefined;delete clock.held;}
    }
    if(elapsed>=duration)returning=undefined;
    samplePose(clock,active??returning,range?range.phase(position):0);
    return elapsed<duration;
  }
  return {clock,set,play,drag,update,get active(){return active;},get playing(){return playing;},
    get position(){return position;},get target(){return target;}};
}

// Display choreography only. Leg lengths use the active chassis limits.
export function displayLegLength(m:RobotHardware){
  // ORIGIN's loaded axle can hit the lower stop before all preload settles.
  const rest=m.slot===2735?m.hip_height_m!-m.wheel_radius_m:m.leg_nominal_m!;
  return Math.min(m.leg_max_m!,Math.max(m.leg_min_m!,rest));
}
export function legMotion(m:RobotHardware,c:ShowClock){
  const nominal=displayLegLength(m),low=m.leg_min_m!,high=m.leg_max_m!;
  let length=nominal,hip=0,lift=0,tilt=0;
  const p=c.phase;
  const ease=(a:number,b:number)=>{
    const t=Math.max(0,Math.min(1,(p-a)/(b-a)));
    return t*t*(3-2*t);
  };
  if(c.action==='轮腿伸缩'||c.held?.['轮腿伸缩']!==undefined){
    length+=(high-nominal)*(c.held?.['轮腿伸缩']??Math.sin(Math.PI*p)**2);
    lift=length-nominal;
  }else if(c.action==='普通跳'||c.action==='大跳'||c.action==='登阶'){
    const step=c.action==='登阶'?m.step_climb_m!:0;
    const tuck=nominal-low,extend=high-nominal;
    length+=-tuck*ease(.05,.24)+(extend+tuck)*ease(.24,.34)
      -(extend+tuck)*ease(.34,.47)+(extend+tuck)*ease(.53,.66)
      -(extend+tuck)*ease(.66,.77)+tuck*ease(.77,.92);
    const u=Math.max(0,Math.min(1,(p-.34)/.32));
    const arc=4*u*(1-u)*(c.action==='大跳'?extend*1.6:extend*.75);
    lift=(u>0&&u<1?extend:length-nominal)+arc+step*ease(.34,.66);
    hip=step?-.65*(ease(.32,.48)-ease(.5,.69)):0;
  }else if(c.action==='自行翻正'){
    tilt=-Math.PI/2*(ease(.02,.21)-ease(.48,.82));
    length-=(nominal-low)*(ease(.16,.33)-ease(.69,.87));
    hip=-2*Math.PI*ease(.24,.8);
    lift=length-nominal;
  }
  return {length,hip,lift,tilt};
}
