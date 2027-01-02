import {useCallback,useEffect,useRef,useState} from 'react';
import {applySkins} from '../customModels';
import {type Frame,type RenderFeed,type MatchEvent,type Metadata} from '../types';
import {audibleEvents,cockpitSound} from '../audioPlaylist';
import {liveSnapshotFeed,type PaceMark} from '../liveSnapshot';
import {TrainingClock} from '../mobile/trainingClock';
import {OperatorJournal} from '../OperatorHud';
import {MatchStats} from '../matchStats';
import {BroadcastDirector} from '../broadcast';
import type {SoulAudio} from '../media';
import type {DriverConnection} from './transport';
import type {PilotAction} from '../pilot';
import {applyPlayerModels,type Catalog} from './formation';
import {Drill,checkpoint,championship,leagueGame,guideSetup,pilotFor,slotFor,type Scene} from './guideMatch';
import {followMs,type Flight,type SeatTransfer} from './GuideFlight';
import {routeCue,type RouteCue} from './guideRoute';
import {briefing} from './guideScript';

export type GuideSeat={audio:SoulAudio;hud:number;effects:number;setEffects:(n:number)=>void;onMusic:(n:number)=>void};
const noop=()=>{};
type View={frame:Frame;metadata:Metadata;drill:Drill;flight?:Flight;transfer?:SeatTransfer;route:RouteCue;previousSuccess?:string;matchId:string;journal:OperatorJournal};
type Submit=NonNullable<DriverConnection['commandEnvelope']['submit']>;
type Controls={menu:(open:boolean)=>void;input:DriverConnection['input'];submit:Submit};
const inactive:Controls={menu:noop,input:async()=>{},submit:noop};
const idle={op:'step',commands:{red:{},blue:{},player_drive:true,player_field:true,step_base_armor:true,player_pickup_lift:true,player_armor:'red'}};

export function useGuideGame(catalog:Catalog,league:boolean,attempt:number,audio:SoulAudio){
  const [view,show]=useState<View>(),[error,setError]=useState(''),[ready,setReady]=useState(false),[open,setOpen]=useState(false);
  const scenes:readonly Scene[]=league?leagueGame:championship;
  const feed=useRef<RenderFeed>({frame:null,previous:null,received:0,speed:1,paused:true,events:[],generation:'guide',replay:false,
    hangarGimbal:{yaw:0,pitch:-.17,mode:'hangar',side:0,team:'red'}});
  const onReady=useCallback(()=>setReady(true),[]);
  const api=useRef<Controls>(inactive);
  const [{stats,director,events}]=useState(()=>({stats:new MatchStats(),director:new BroadcastDirector(),events:[] as MatchEvent[]}));
  useEffect(()=>{
    show(undefined);setReady(false);setOpen(false);setError('');
    const worker=new Worker(new URL('../mobile/engine.worker.ts',import.meta.url),{type:'module'});
    const {init,metadata}=guideSetup(catalog,league);
    let closed=false,timer=0,index=0,frame:Frame,drill:Drill,pending=false,flight:Flight|undefined;
    let journal:OperatorJournal,matchId='',paused=false,changing=false;
    let transfer:SeatTransfer|undefined;
    let continuing=false,previousSuccess:string|undefined,noticeTimer=0;
    const marks:PaceMark[]=[];
    let clock:TrainingClock|undefined,stepTimer=0,speed=1;
    let input:PilotAction|undefined,stamp=0,edge:Partial<PilotAction>={},order:PilotAction['buy_ammo'];
    const orders:Parameters<Submit>[0][]=[];
    const clear=()=>{
      input=undefined;edge={};order=undefined;orders.length=0;
      window.clearTimeout(stepTimer);stepTimer=0;clock=undefined;speed=1;
    };
    let receive:(data:Frame)=>void=noop;
    const fail=(message:string)=>{if(!closed){setError(message);worker.terminate();}};
    worker.onerror=e=>fail(e.message||'本地仿真引擎未能启动');
    worker.onmessage=({data})=>{
      if(closed)return;
      if(data.error){fail(data.error);return;}
      receive(data);
    };
    async function request(data:object){
      const reply=await new Promise<Frame>(resolve=>{receive=resolve;worker.postMessage(data);});
      frame=applySkins({...frame,...reply},metadata);
      applyPlayerModels(frame);
    }
    function publish(cut=false,updateHud=true){
      if(closed)return;
      const old=feed.current;
      const stopped=paused||drill.done&&!continuing||!!flight||!!transfer;
      if(frame!==old.frame){
        stats.frame(frame);stats.events(frame.events);director.events(frame.events,frame);
        journal.receive(frame.events,frame,director.transitions);events.push(...frame.events);
        const listener=pilotFor(frame,drill.scene);
        for(const e of audibleEvents(frame.events,cut?null:old.frame,frame)){
          if(e.type!=='finish'&&cockpitSound(e,listener))audio.play(e,frame);
        }
        // The physics worker supplies one tick per reply. A checkpoint can
        // advance the match clock by minutes without moving any robot.
        const skip=cut||!!old.frame&&frame.tick>old.frame.tick+1;
        const source=skip?{...old,frame:null,previous:null}:old;
        feed.current={...liveSnapshotFeed(source,{
          frame,events:frame.events,metadata,paused:stopped,speed,revision:frame.tick,error:null,
          busy:true,sandbox:'training',match_id:matchId
        },frame.events,marks,performance.now()),hangarGimbal:old.hangarGimbal};
      }
      feed.current.paused=stopped;
      if(updateHud)show({frame,metadata,drill,flight,transfer,route:pilotFor(frame,drill.scene).alive?routeCue(drill,frame):undefined,previousSuccess,journal,matchId});
    }
    // An engine result takes precedence over the current exercise, including
    // a timeout, a draw or a control-point win before the final waypoint.
    function settle(){
      clear();window.clearTimeout(timer);window.clearTimeout(noticeTimer);
      previousSuccess=undefined;transfer=undefined;flight=undefined;
      pending=changing=continuing=paused=false;
      drill.done=true;
      setOpen(false);publish();
    }
    function startNotice(){
      if(!previousSuccess)return;
      noticeTimer=window.setTimeout(()=>{
        previousSuccess=undefined;
        if(!changing&&!closed)publish();
      },2600);
    }
    const report=(e:unknown)=>fail(String(e));
    async function enter(){
      pending=changing=true;
      const scene=scenes[index];
      if(index===0)await request(init);
      await request(checkpoint(frame,scene));
      if(index===0)for(let n=0;n<8;n++)await request(idle);
      const cut=!drill||slotFor(scene)!==slotFor(drill.scene);
      if(cut){
        matchId='guide-'+attempt+'-'+index;journal=new OperatorJournal('red',slotFor(scene));
        clear();
        if(drill){
          const finish=()=>{
            if(closed||transfer?.finish!==finish)return;
            transfer=undefined;
            clear();
            pending=changing=false;
            startNotice();
            publish();
            schedule();
          };
          transfer={from:slotFor(drill.scene),to:slotFor(scene),finish};
        }
      }
      drill=new Drill(scene,frame);
      if(frame.status==='finished'){settle();return;}
      continuing=false;
      if(!cut)startNotice();
      pending=changing=!!transfer;publish(cut);
      if(!cut)schedule();
    }
    function next(){
      if(pending||!drill.done||closed||flight||!scenes[index+1])return;
      index++;void enter().catch(report);
    }
    function success(){
      if(closed)return;
      flight=undefined;pending=false;
      const upcoming=scenes[index+1];
      if(!upcoming){clear();publish();return;}
      // Keep the same cockpit and its current throttle through adjacent
      // objectives. Deliver the final tick's events without rendering a menu.
      continuing=slotFor(upcoming)===slotFor(drill.scene);
      previousSuccess=briefing(drill,frame,undefined).success;
      window.clearTimeout(noticeTimer);
      if(!continuing)clear();
      publish(false,false);
      next();
    }
    function follow(){
      if(closed||flight||!drill.path||drill.path.length<2)return;
      pending=true;flight={path:drill.path,start:performance.now(),heavy:drill.scene==='heavy'};
      timer=window.setTimeout(success,followMs);
      publish();
    }
    // Separate the physics clock from input dispatch. Changes update the
    // next sample immediately, but never advance an extra simulation tick.
    function schedule(){
      if(stepTimer||pending||closed||!drill||drill.done||paused||document.hidden)return;
      if(!clock){
        const interval=frame.dt*1000/speed;
        clock=new TrainingClock(interval);
        clock.reset(performance.now()-interval);
      }
      stepTimer=window.setTimeout(()=>{
        stepTimer=0;
        if(!clock||!clock.take(performance.now(),1)){schedule();return;}
        void step().catch(report);
      },clock.delay(performance.now()));
    }
    async function step(){
      if(pending||closed||!drill||drill.done||paused||document.hidden)return;
      pending=true;
      const start=performance.now(),r=pilotFor(frame,drill.scene),s=drill.scene;
      const active=input&&start-stamp<=350;
      const action:PilotAction=active?{...input!}:{move:[0,0],aim:r.aim,pitch:r.pitch,brake:true,fire:false};
      if(active)Object.assign(action,edge);
      if(order&&frame.tick%2===0){action.buy_ammo=order;order=undefined;}
      edge={};
      // A destroyed chassis can only send its normal revive or assembly
      // clearance controls. Keep advancing the referee's own respawn bar.
      const recovering=!r.alive&&s!=='command';
      await request(recovering?{...idle,commands:{...idle.commands,red:{[r.slot]:action}}}:
        drill.drive(frame,action,orders.splice(0)));
      if(closed)return;
      if(frame.status==='finished'){settle();return;}
      const robot=pilotFor(frame,s);
      if(robot.red_card){
        clear();publish();
        fail('红方 '+robot.slot+' 号被出示红牌，本局无法复活。重新开始可从补给区再次出发。');
        return;
      }
      const dead=!robot.alive&&s!=='command';
      if(dead!==recovering){
        clear();window.clearTimeout(noticeTimer);previousSuccess=undefined;
        if(!dead)drill=new Drill(s,frame);
      }
      if(!dead)drill.observe(frame);
      if(drill.done){
        if(drill.path&&drill.path.length>=2)follow();else success();
        return;
      }
      const moving=action.move.some(Boolean)||Math.hypot(robot.vx,robot.vy)>.07||Math.abs(robot.angular_velocity?.[2]??0)>.15;
      const fast=s==='command'?drill.command.fast:!moving&&(dead?robot.respawn_progress<robot.respawn_required:
        drill.arrived&&['fit','fortress','ore','exchange','point','league'].includes(s));
      const rate=fast?3:1;
      if(speed!==rate){
        speed=rate;
        clock=new TrainingClock(frame.dt*1000/speed);
        clock.reset(start);
      }
      pending=false;publish(recovering&&!dead);schedule();
    }
    api.current={
      menu:value=>{
        if(!drill||drill.done||closed)return;
        paused=value;clear();setOpen(value);publish();
        if(!value)schedule();
      },
      async input(body,onOrdered){
        if(paused||closed||!drill||(!continuing&&(changing||drill.done))||body.team!=='red'||body.slot!==slotFor(drill.scene))return;
        const action=body.action as PilotAction;
        // A release or mouse report between ticks must not swallow a
        // one-shot press. Continuous motion always takes the newest sample.
        if(action.fire&&!input?.fire&&!pilotFor(frame,drill.scene).dual_launcher){
          edge.fire=true;
          if(action.rune_target)edge.rune_target=action.rune_target;
        }
        if(action.jump)edge.jump=action.jump;
        if(action.rune_start)edge.rune_start=true;
        if(action.revive)edge.revive=true;
        if(action.confirm_revive)edge.confirm_revive=true;
        if(action.remove_launcher)edge.remove_launcher=true;
        if(action.posture)Object.assign(edge,{posture:action.posture,posture_enhanced:action.posture_enhanced});
        if(action.buy_ammo)order=action.buy_ammo;
        input={...action};delete input.jump;delete input.buy_ammo;
        delete input.remove_launcher;delete input.rune_start;
        delete input.revive;delete input.confirm_revive;
        stamp=performance.now();
        onOrdered?.();schedule();
      },
      submit(command){
        if(closed||paused||changing||drill.done||command.team!=='red')return;
        orders.push(command);schedule();
      }
    };
    const visibility=()=>{if(document.hidden)clear();else schedule();};
    document.addEventListener('visibilitychange',visibility);
    void enter().catch(report);
    return()=>{
      closed=true;clear();window.clearTimeout(timer);window.clearTimeout(noticeTimer);worker.terminate();api.current=inactive;
      if(document.pointerLockElement&&document.pointerLockElement===document.getElementById('viewport'))document.exitPointerLock();
      document.removeEventListener('visibilitychange',visibility);
    };
  },[catalog,scenes,league,attempt,audio,stats,director,events]);
  return {view,ready,feed,onReady,api,error,scenes,open,stats,director,events};
}
