import {RMUL_MAP,type Frame,type Prematch,type ServerState,type TeamId} from '../types';
import type {Catalog} from '../player/formation';
import type {DriverConnection,Formation,PerformanceProfile} from '../player/transport';
import type {PilotAction} from '../pilot';
import {introSeconds} from '../intro';
import {privateHardware} from '../player/privateArmor';
import {trainingSetup} from './training';
import {gameUrl,webBuild} from './device';
import {TrainingClock} from './trainingClock';

type Order={team:TeamId;slot:number;request_id:string;action:unknown};
type Reply=Frame&{countdown_distance?:number;error?:string};
type Step={op:'countdown_drive'|'step';commands:object;extraSteps?:number;held?:object};
export type TrainingRecord={matchId:string;start:object;metadata:ReturnType<typeof trainingSetup>['metadata'];steps:Step[];duration:number};
export let lastTraining:TrainingRecord|undefined;

const createEngine=()=>new Worker(new URL('./engine.worker.ts',import.meta.url),{type:'module'});
let prepared:Worker|undefined;
let cachedProfiles:Prematch['profiles']|undefined;
const readProfiles=()=>fetch(gameUrl('/profiles.json')).then(r=>r.json());

export async function prepareTraining(){
  if(prepared)return;
  const worker=createEngine();
  try{
    const [profiles]=await Promise.all([readProfiles(),new Promise<void>((resolve,reject)=>{
      worker.onerror=e=>reject(new Error(e.message));
      worker.onmessage=({data})=>data.ready?resolve():reject(new Error(data.error));
      worker.postMessage({op:'warmup'});
    })]);
    cachedProfiles=profiles;
    prepared=worker;
  }catch(error){worker.terminate();throw error;}
}

export async function localMatch(plan:Formation,catalog:Catalog):Promise<DriverConnection>{
  const {metadata,init:base}=trainingSetup(plan,catalog);
  const init={...base,...privateHardware(plan)};
  const matchId=crypto.getRandomValues(new Uint32Array(4)).join('-');
  const record:TrainingRecord={matchId,start:{...init,modes:plan.modes,driver:{team:plan.team,slot:plan.slot,spectate:plan.spectate}},metadata,steps:[],duration:0};
  let pendingStep:Step|undefined;
  const league=init.map===RMUL_MAP;
  // RMUL §3.1.2. The bundled profiles.json is for RMUC.
  const profiles:Prematch['profiles']=league?{
    infantry_chassis:{power:{hp:300,power_w:90},hp:{hp:350,power_w:75}},
    infantry_weapon:{burst:{max_heat:230,cooling:14},cooling:{max_heat:88,cooling:24}},
  }:cachedProfiles??await readProfiles();
  const worker=prepared??createEngine();
  prepared=undefined;
  let frame:Frame;
  try{
    frame=await new Promise<Frame>((resolve,reject)=>{
      const timer=setTimeout(()=>reject(new Error('仿真引擎启动超时，请重试')),30000);
      worker.onerror=e=>{clearTimeout(timer);reject(new Error(e.message||'无法启动本地引擎'));};
      worker.onmessage=({data}:MessageEvent<Reply>)=>{
        clearTimeout(timer);
        if(data.error)reject(new Error(data.error));else resolve(data);
      };
      worker.postMessage(record.start);
    });
  }catch(e){worker.terminate();throw e;}
  const {team,slot}=plan;
  const me=()=>frame.robots.find(r=>r.team===team&&r.slot===slot)!;

  let accept:((next:ServerState)=>void)|undefined;
  let timer=0,revision=0,sequence=0,ready=false,paused=false,closed=false,pending=false;
  let input:PilotAction|undefined,stamp=0,tap=false,jump:PilotAction['jump'],order:PilotAction['buy_ammo'];
  const orders:Order[]=[];
  let profile:PerformanceProfile|undefined,outside=false;
  const intro=introSeconds(frame.robots.length);
  let stage:Prematch|undefined=plan.test_drive?undefined:{stage:'self_check',duration:intro,remaining:intro,lineup:true};
  const check=()=>{if(plan.spectate)return countdown();stage={stage:'self_check',duration:15,remaining:15,lineup:false,profiles};};
  const countdown=()=>{stage={stage:'countdown',duration:5,remaining:5,sample:0};};
  const clear=()=>{input=undefined;tap=false;jump=undefined;order=undefined;orders.length=0;};
  function publish(error:string|null=null){
    accept?.({frame,events:frame.events,metadata,paused,speed:1,revision:++revision,error,busy:!closed,
      sandbox:'training',match_id:matchId,prematch:stage?{...stage}:null});
  }
  function close(error:string|null=null){
    if(closed)return;
    closed=true;window.clearTimeout(timer);worker.terminate();stage=undefined;clear();
    frame={...frame,status:'finished',reason:error?'error':frame.reason??'stopped',events:[]};
    publish(error);
  }
  const interval=1000*frame.dt;
  const clock=new TrainingClock(interval);
  let sent=1;
  function schedule(){
    if(!ready||closed||pending||paused)return;
    window.clearTimeout(timer);
    timer=window.setTimeout(tick,clock.delay(performance.now()));
  }
  function tick(){
    if(closed||paused)return;
    // A backgrounded WebView can wake a suspended timer several seconds late.
    if(document.hidden){clock.reset(performance.now());schedule();return;}
    // Purchases are accepted on even ticks. An odd-length wait must not be
    // followed by a succession of two-step batches skipping every purchase.
    const pendingPurchase=!stage&&order&&frame.tick%2!==0;
    const budget=stage?.stage==='self_check'?Math.ceil(1000/interval):pendingPurchase?1:3;
    const count=clock.take(performance.now(),stage?Math.min(budget,Math.max(1,Math.round(stage.remaining/frame.dt))):budget);
    if(!count){schedule();return;}
    if(stage?.stage==='self_check'){
      stage.remaining=Math.max(0,stage.remaining-count*frame.dt);
      if(stage.remaining<.001){if(stage.lineup)check();else countdown();}
      publish();schedule();return;
    }
    if(league&&stage?.stage==='countdown'){
      // RMUL §5.4 freezes every chassis. Advance only the official clock,
      // without sending a countdown_drive or caching inputs for tick one.
      stage.sample=(stage.sample??0)+count;
      stage.remaining=5-stage.sample*frame.dt;
      if(stage.remaining<=0)stage=undefined;
      publish();schedule();return;
    }
    const robot=me(),driving=!plan.spectate&&robot.role!=='aerial';
    const commands:Record<TeamId,Record<string,unknown>>={red:{},blue:{}};
    const held:Record<TeamId,Record<string,unknown>>={red:{},blue:{}};
    if(driving){
      const active=input&&performance.now()-stamp<=350;
      const action=active?{...input}:{aim:robot.aim,pitch:robot.pitch,move:[0,0],brake:true,fire:false};
      // A tap, jump, purchase or referee order belongs only to its original tick.
      if(count>1)held[team][slot]={...action};
      if(active&&tap)action.fire=true;
      if(active&&jump)Object.assign(action,{jump});
      if(order&&frame.tick%2===0){Object.assign(action,{buy_ammo:order});order=undefined;}
      if(frame.tick===0&&profile)Object.assign(action,{profile});
      commands[team][slot]=action;
      tap=false;jump=undefined;
    }
    const setup=frame.tick===0?{player_field:true,...(league?{}:{player_pickup_lift:true,step_base_armor:true,player_armor:team}),
      ...(outside?{referee:[{kind:'red',robot:robot.id,reason:'倒计时距己方基地超过 5 米'}]}:{})}:{};
    pending=true;
    sent=count;
    pendingStep={op:stage?'countdown_drive':'step',commands:{...commands,...setup,player_drive:true,
      ...(orders.length?{commander:orders.splice(0)}:{})},
      ...(count>1?{extraSteps:count-1,held:{...held,player_drive:true}}:{})};
    worker.postMessage(pendingStep);
  }
  worker.onerror=e=>close(e.message||'本地仿真中断');
  worker.onmessage=({data}:MessageEvent<Reply>)=>{
    if(closed)return;
    pending=false;
    if(data.error){close(data.error);return;}
    frame={...frame,...data};
    // Keep acknowledged inputs only. Retaining full world snapshots exhausts a phone's heap.
    if(!plan.test_drive&&!webBuild&&pendingStep){
      record.steps.push(pendingStep);
      if(frame.tick>0){record.duration=frame.time;lastTraining=record;}
    }
    pendingStep=undefined;
    if(stage?.stage==='countdown'){
      outside||=(data.countdown_distance??0)>5;
      stage.outside=outside;
      stage.sample=(stage.sample??0)+sent;
      stage.remaining=5-stage.sample*frame.dt;
      if(stage.remaining<=0)stage=undefined;
    }
    if(frame.status==='finished'){closed=true;worker.terminate();}
    publish();schedule();
  };
  return {
    matchId,
    commandEnvelope:Object.assign(()=>({match_id:matchId,player_id:me().id,sequence:++sequence}),{
      submit:(command:Order)=>{
        if(closed||paused||stage||command.team!==team)throw new Error('比赛进行中才可下达指挥指令');
        if(orders.some(o=>o.slot===command.slot))throw new Error('上一条指挥指令尚未结算');
        orders.push(command);
      },
    }),
    watch(next,status){accept=next;status(true);publish();return()=>{accept=undefined;};},
    async input(body){
      if(paused||closed||stage?.stage==='self_check'||(league&&stage)||body.team!==team||body.slot!==slot)return;
      const action=body.action as PilotAction;
      if(action.fire&&!input?.fire&&!action.rune_target&&!me().dual_launcher)tap=true;
      if(action.jump)jump=action.jump;
      if(action.buy_ammo)order=action.buy_ammo;
      input={...action};delete input.jump;delete input.buy_ammo;
      stamp=performance.now();
    },
    async control(command,value){
      if(closed)return;
      switch(command){
        case 'stop':close();return;
        case 'ready':ready=true;clock.reset(performance.now());break;
        case 'skip_prematch':if(stage?.lineup){check();clock.reset(performance.now());}break;
        case 'profile':if(stage?.stage==='self_check'){profile=value;stage.selection=value;}break;
        case 'confirm_profile':if(stage?.stage==='self_check'&&!stage.lineup){countdown();clock.reset(performance.now());}break;
        case 'pause':paused=true;clear();window.clearTimeout(timer);break;
        case 'resume':paused=false;clock.reset(performance.now());break;
      }
      publish();schedule();
    },
    dispose(){accept=undefined;close();},
  };
}
