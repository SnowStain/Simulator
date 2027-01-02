import {askSoul} from '../decision.mjs';
import {labelPrivateRobot,rigLabel} from './lineupNames';
import {isAimControl} from './privateOptics';
import {groundSight,visionSight} from '../scope';
import {focalLength} from '../hikOptics';
import {tr} from './options';
import {activeRigs,keyGroups,motionLabel,buttonLabel,roomKeys,roomRigs,bindKeys,seatKey,type Rig} from './privateRig';
import {useCallback,useEffect,useLayoutEffect,useMemo,useRef,useState,type CSSProperties} from 'react';
import {ArrowRight,RotateCw} from 'lucide-react';
import {CommanderStation} from '../CommanderStation';
import {SeriesRecap} from './SeriesRecap';
import {liveRound} from './leagueSeries';
import {DriveRecap} from './DriveRecap';
import {difficultyName} from './aiDifficulty';
import {DriveMenu,SeatOptions} from '../DriveHud';
import {useGimbalSensitivity} from '../GimbalSensitivity';
import {CourtScene} from '../CourtScene';
import {EntryControls} from './EntryControls';
import {usePlayerPost} from './PlayerPost';
import {introAt,introSchedule,type IntroCut} from '../intro';
import {mechanismSound} from '../interactionSound';
import {WalkOn,LaunchCue} from './WalkOn';
import {Sweep} from '../MatchGraphics';
import '../intro.css';
import '../broadcast.css';
import {PlayerCockpit} from '../pilot';
import {OperatorJournal,OperatorLog} from '../OperatorHud';
import {Hold} from '../mobile/TouchControls';
import {WatchControls,views} from '../WatchControls';
import {SpectatorCockpit} from '../pilot';
import {GimbalInstruments} from '../CommanderStation';
import {sideNames} from '../commandView';
import {BattleReport} from './BattleReport';
import {BroadcastDirector,BroadcastHud} from '../broadcast';
import {MatchStats} from '../matchStats';
import {assemblyExitLeft} from '../pilotHud';
import {applySkins} from '../customModels';
import {liveSnapshotFeed,mobileSnapshotView,type PaceMark} from '../liveSnapshot';
import {matchEventKey} from '../matchDiagnostics';
import {audibleEvents,cockpitSound,ownDeaths,broadcastMusicCue} from '../audioPlaylist';
import type {SoulAudio} from '../media';
import {competitionTitle,isLeague,PLAYER_TEAM_NAMES,type MatchEvent,type PilotView,type RenderFeed,type ServerState} from '../types';
import {applyPlayerModels,teamTitle,watchTarget} from './formation';
import {robotImage} from '../thumbnails';
import type {DriverConnection,Formation,PerformanceProfile} from './transport';
import stationSeats from '../../../config/resource_units_2027.json';
import {Loading} from './Identity';
import {touch} from '../mobile/device';
import './match.css';
import {DriveLatency} from './Latency';
import '../operatorHud.css';

// Tick zero precedes the referee's first player_field command. Use the same
// measured seat file as resource_2027.rs during the loading screen only. The
// first tick and all replays use their own snapshots without any substitution.
function openingField(frame:ServerState['frame']){
  if(frame.tick!==0||frame.season!=='2027'||isLeague(frame)
    ||frame.teams.red.resource_units||frame.teams.blue.resource_units)return;
  const {field_geometry}=frame.court as typeof frame.court&{field_geometry?:{fixtures:{kind:string;team:string;pick_dir?:number[]}[]}};
  const feed=(side:string)=>field_geometry?.fixtures.find(p=>p.kind==='resource'&&p.team===side)?.pick_dir;
  const red=feed('red'),blue=feed('blue');
  if(!red||!blue)return;
  for(const side of ['red','blue'] as const){
    frame.bases[side].step_base_armor=true;
    frame.teams[side].resource_units=stationSeats[side].map(unit=>({
      instance:String(unit.instance),bore:unit.opening,axis:unit.axis,feed:side==='red'?red:blue,available:true,
    }));
  }
}

import {readMusic} from './options';
type Props={effects:number;setEffects:(n:number)=>void;onMusic:(n:number)=>void;connection:DriverConnection;config:Formation;audio:SoulAudio;sound:boolean;onSound:()=>void;hud:number;
  pending:boolean;error:string;mainMenu:()=>void;onHome:()=>void;onEdit:()=>void;onRetry:()=>void;onNext:(config:Formation)=>void};
const noop=()=>{};
const zoom=()=>({panel:Math.max(.55,Math.min(1.25,innerWidth/1000,innerHeight/520)),operator:Math.min(innerWidth/1920,innerHeight/1020)});

export default function PlayerMatch({effects,setEffects,onMusic,connection,config,audio,sound,onSound,pending,error,mainMenu,onHome,onEdit,onRetry,onNext,hud}:Props){
  const lan=!!config.players;
  const [rigs]=useState(()=>{
    if(lan||config.test_drive)return roomRigs.get(config);
    const map=new Map<string,Rig>();
    for(const team of ['red','blue'] as const){
      const lineup=team===config.team?config.lineup:config.opponent_lineup;
      for(const [slot,model] of Object.entries(lineup)){
        const r=activeRigs.get([config.map??'rmuc2027',team,slot,model].join('/'));
        if(r)map.set(seatKey(team,Number(slot)),r);
      }
    }
    return map;
  });
  const driverKey=config.spectate?'':seatKey(config.team,config.slot);
  const controlled=rigs?.get(driverKey);
  const nativeAim=useMemo(()=>controlled?new Set(controlled.links.filter(l=>isAimControl(controlled,l.joint)).map(l=>l.joint.name)):undefined,[controlled]);
  const [trialView,setTrialView]=useState<'video'|'aim'|'exterior'>('video');
  const [trialAngle,setTrialAngle]=useState(-Math.PI/3);
  const inspectMounts=!!config.test_drive;
  const [bank,setBank]=useState(0);
  const groups=useMemo(()=>controlled?keyGroups(controlled):undefined,[controlled]);
  useEffect(()=>bindKeys(controlled,setBank),[controlled]);
  const series=config.rmul_series;
  const round=series?liveRound(series):'Round 1/1';
  const [live,setLive]=useState<ServerState>(),[online,setOnline]=useState<boolean>(),[drawn,setDrawn]=useState(false);
  const [open,setOpen]=useState(false),[notice,setNotice]=useState(''),[fullscreen,setFullscreen]=useState(!!document.fullscreenElement);
  const [images,setImages]=useState<Record<string,string>>({});
  const [pin,setPin]=useState<string|null>(null);
  const [watching,setWatching]=useState(!!config.spectate),[camera,setCamera]=useState<import('../types').CameraMode>(config.spectate?'ghost':'orbit');
  const exterior=inspectMounts&&trialView==='exterior'&&!watching;
  const [focus,setFocus]=useState(''),[flash,setFlash]=useState(false);
  const [confirming,setConfirming]=useState(false);
  const canvas=useRef<HTMLCanvasElement|null>(null);
  const mount=useCallback((node:HTMLCanvasElement)=>{canvas.current=node;},[]);
  const [side,setSide]=useState(0);
  const watchRef=useRef<string|null>(null);
  const gimbal=useRef<import('../commandView').HangarGimbal>({yaw:0,pitch:-.17,mode:'hangar'});
  const spectatorLens=useRef<import('../commandView').HangarGimbal>({yaw:0,pitch:-.17,mode:'hangar',side:0});
  const sensitivity=useGimbalSensitivity();
  // Until tick one the snapshot may still show defaults for a stationary seat.
  const [selection,setSelection]=useState<PerformanceProfile>();
  const [music,changeMusic]=useState(readMusic),[aim,setAim]=useState(true),[map,setMap]=useState(true);
  watchRef.current=watching?camera:null;
  const listeningTo=useRef<string|null>(null);
  listeningTo.current=watching&&(camera==='follow'||camera==='fpv')?focus:null;
  const [stats]=useState(()=>new MatchStats());
  const allEvents=useRef<MatchEvent[]>([]);
  const [director]=useState(()=>new BroadcastDirector());
  const [scale,setScale]=useState(zoom),[ending,setEnding]=useState(false);
  const [journal]=useState(()=>new OperatorJournal(config.team,config.slot));
  const viewport=useRef<HTMLDivElement>(null),view=useRef<PilotView|null>(null),ready=useRef(false);
  const jumpMarks=useRef(false);
  const feed=useRef<RenderFeed>({frame:null,previous:null,received:0,speed:1,paused:true,events:[],generation:'initial',replay:false});
  const report=useCallback((e:Error)=>setNotice(e.message),[]);
  const [entered,setEntered]=useState(false);
  useEffect(()=>{
    if(!drawn)return;
    const timer=window.setTimeout(()=>setEntered(true),420);
    return()=>clearTimeout(timer);
  },[drawn]);
  const onReady=useCallback(()=>{
    if(ready.current)return;
    ready.current=true;
    void connection.control('ready').then(()=>setDrawn(true)).catch(e=>{ready.current=false;report(e);});
  },[connection,report]);
  const menu=useCallback((value:boolean)=>{
    setOpen(value);
    void connection.control(value?'pause':'resume').catch(e=>{setOpen(!value);report(e);});
  },[connection,report]);
  const stop=useCallback(()=>{
    setEnding(true);
    void connection.control('stop').then(()=>{if(lan||config.test_drive)onHome();}).catch(e=>{
      if((lan||config.test_drive)&&e.status===409){onHome();return;}
      setEnding(false);report(e);
    });
  },[connection,report,lan,onHome,config.test_drive]);
  const leaveForHome=useCallback(async()=>{
    if(config.test_drive){stop();return;}
    if(!await askSoul(lan?'退出当前机位？':'结束本局？',lan?'返回首页后，无法重新加入本局。':'结束后将返回首页，无法继续本局。',lan?'退出机位':'结束本局','取消','danger'))return;
    setEnding(true);
    void connection.control('stop').then(mainMenu).catch(e=>{
      if(e.status===409){mainMenu();return;}
      setEnding(false);report(e);
    });
  },[connection,mainMenu,lan,report,config.test_drive,stop]);
  const toggle=useCallback(()=>{
    if(document.fullscreenElement)void document.exitFullscreen().catch(report);
    else void viewport.current?.requestFullscreen().catch(report);
  },[report]);

  useEffect(()=>{
    const marks:PaceMark[]=[],seen=new Set<string>(),deaths=new Map<string,number>();
    // The handset already coalesces passive panels at the display boundary.
    // A second transition queue repeats scheduler checks for every HUD node.
    const mobile=touch?mobileSnapshotView(setLive):null;
    const host=window as Window&{soulDiagnostics?:()=>unknown};
    let state:ServerState|undefined,connected=false;
    host.soulDiagnostics=()=>({page:'drive',mode:'player',connected,engine:state?.frame.engine,robots:state?.frame.robots.length,
      tick:state?.frame.tick,map:state?.frame.court.name,matchId:connection.matchId,team:config.team,slot:config.slot,paused:state?.paused,
      mounts:controlled?.mounts&&groundSight.id===driverKey?{vt03:groundSight.eye,muzzle:groundSight.muzzle,
        aim:visionSight.id===driverKey?visionSight.eye:undefined,forward:visionSight.forward}:undefined,
      armorNormals:state?.frame.robots.find(r=>r.team===config.team&&r.slot===config.slot)?.armor_hit_normals,
      transformProgress:state?.frame.robots.find(r=>r.team===config.team&&r.slot===config.slot)?.transform_progress,status:state?.frame.status,prematch:state?.prematch?.stage,camera:watchRef.current??'fpv',audio:audio.diagnostics,
      network:connection.network?.read()});
    connection.watch(next=>{
      if(lan&&rigs?.size)for(const key of rigs.keys())roomKeys[key]=next.rig_keys?.[key]??0;
      if(lan&&!next.frame.player_seats)next.frame.player_seats=config.players?.map(p=>[p.team,p.slot]);
      openingField(next.frame);
      applySkins(next.frame,next.metadata);
      applyPlayerModels(next.frame);
      if(rigs?.size)for(const unit of next.frame.robots){
        const rig=rigs.get(seatKey(unit.team,unit.slot));
        if(rig)labelPrivateRobot(unit,rig);
      }
      const events=next.events.filter(event=>{
        const key=matchEventKey(event);
        if(seen.has(key))return false;
        seen.add(key);return true;
      });
      if(events.length&&allEvents.current.length<40000)allEvents.current.push(...events);
      stats.frame(next.frame);
      stats.events(events);
      const self=next.frame.robots.find(r=>r.team===config.team&&r.slot===config.slot);
      const listener=watchRef.current==='fpv'
        ?next.frame.robots.find(r=>r.id===listeningTo.current)??next.frame.robots[0]
        :watchRef.current||self?.role==='aerial'?undefined:self;
      const calls=director.events(events,next.frame);
      if(!config.spectate)journal.receive(events,next.frame,director.transitions);
      // The banner follows the event even when speech is queued or muted.
      for(const call of calls){
        try{audio.announce(call,noop);}catch{}
      }
      const previous=state?.frame.robots.find(r=>r.id===self?.id);
      // Seat changes, gun/drive availability, live command video and the
      // countdown hand-off must never wait for a passive score refresh.
      const urgent=!!watchRef.current||!!state?.prematch||!!state?.paused||!!state?.loading||
        !self||!previous||self.role==='aerial'||self.alive!==previous.alive||
        self.red_card!==previous.red_card||self.overheated!==previous.overheated||
        self.fpv_blocked_until!==previous.fpv_blocked_until||self.launcher!==previous.launcher||
        self.transform_progress!==previous.transform_progress||self.grounded!==previous.grounded;
      const visualEvents=mobile?.push(next,events,urgent)??events;
      feed.current=liveSnapshotFeed(feed.current,next,visualEvents,marks,performance.now());
      feed.current.prematch=next.prematch;
      feed.current.hangarGimbal=watchRef.current?spectatorLens.current:gimbal.current;
      if(next.prematch?.sample!==undefined)feed.current.paused=next.paused;
      if(audio.enabled){
        // The engine reports support by state, not an audio event. One takeoff
        // cue per team, even if both units of a 2027 hangar launch together.
        if(!listener&&state&&state.match_id===next.match_id)for(const r of next.frame.robots){
          if(r.role!=='aerial'||!(r.drones?r.drones.some(d=>d.state==='flying'):r.support_active))continue;
          const previous=state.frame.robots.find(old=>old.id===r.id);
          if(previous&&!(previous.drones?previous.drones.some(d=>d.state==='flying'):previous.support_active)){
            try{audio.play({type:'aerial_support',tick:next.frame.tick,team:r.team,x:r.x,y:r.y,z:r.z});}catch{}
          }
        }
        if(self&&connected&&!watchRef.current&&state?.match_id===next.match_id&&
          !state.prematch&&!next.prematch&&!state.paused&&!next.paused&&next.frame.status==='running'&&
          next.frame.tick>state.frame.tick&&next.frame.time-state.frame.time<=.35){
          const actionCue=mechanismSound(previous,self,events,state.frame.tick);
          if(actionCue)audio.ui(actionCue);
        }
        const own=ownDeaths(events,listener?.id??(watchRef.current?listeningTo.current:self?.id??null),deaths);
        const prior=state?.match_id===next.match_id?state.frame:null;
        for(const event of audibleEvents(events,prior,next.frame)){
          if(event.type==='finish'||own.includes(event)||(listener&&!cockpitSound(event,listener)))continue;
          try{audio.play(event,next.frame);}catch{}
        }
        for(const event of own)try{audio.play({type:'own_destroy',tick:event.tick});}catch{}
      }
      // The server can publish tick zero again between countdown and the first step.
      if(state?.prematch?.stage==='countdown'&&!next.prematch&&next.busy&&next.frame.status!=='finished'){setFlash(true);audio.countdown(0);}
      state=next;
      if(!mobile)setLive(next);
    },value=>{if(!value)mobile?.cancel();connected=value;setOnline(value);});
    const leave=()=>{if(lan)return;if(!state||state.busy&&state.frame.status!=='finished')void connection.control('stop').catch(noop);};
    const visibility=()=>{if(document.hidden&&(!lan||!state?.prematch)&&state?.busy&&!state.paused&&state.frame.status==='running')menu(true);};
    const resize=()=>{setFullscreen(!!document.fullscreenElement);setScale(zoom());};
    window.addEventListener('resize',resize);
    window.addEventListener('pagehide',leave);
    document.addEventListener('visibilitychange',visibility);
    document.addEventListener('fullscreenchange',resize);
    return()=>{
      mobile?.cancel();
      window.removeEventListener('resize',resize);
      window.removeEventListener('pagehide',leave);
      document.removeEventListener('visibilitychange',visibility);
      document.removeEventListener('fullscreenchange',resize);
      // Suspense tears down layout effects while loading the court. Release
      // music with the connection, and only if a retry hasn't taken over.
      leave();connection.dispose();audio.drones(null);audio.stopMusic('live:'+connection.matchId);audio.cancelAnnouncements();audio.setPaused(false);
      if(document.pointerLockElement)document.exitPointerLock();
      if(document.fullscreenElement===viewport.current&&document.fullscreenElement)void document.exitFullscreen().catch(noop);
      delete host.soulDiagnostics;
    };
  },[connection,audio,config,menu,stats,director,journal,lan]);

  const frame=live?.frame,robot=frame?.robots.find(r=>r.team===config.team&&r.slot===config.slot);
  const portrait=robot?images[robot.id]??images[robot.model_asset+'|'+robot.team]:undefined;
  const matrixArmor=frame?.armor_style==='matrix';
  const roster=frame?.robots.map(r=>r.model_asset+'|'+r.team+'|'+r.slot+'|'+r.id+'|'+r.role).join(',');
  useEffect(()=>{
    // Avoid a second WebGL renderer and a separate GLB cache for ten portraits on phones.
    if(!frame||touch)return;
    let active=true;
    // The walk-on needs each seat's armour number. Keep the asset keys for
    // the cockpit and the broadcast panels, preferring the player's portrait.
    void Promise.all(frame.robots.map(async r=>({
      r,url:r.model_asset?await robotImage(r.model_asset,r.team,'card',r.slot,matrixArmor&&r.role!=='aerial').catch(noop):undefined,
    }))).then(rows=>{
      if(!active)return;
      const portraits:Record<string,string>={};
      for(const {r,url} of rows){
        if(!url)continue;
        portraits[r.id]=url;
        const key=r.model_asset+'|'+r.team;
        if(!portraits[key]||r.id===robot?.id)portraits[key]=url;
      }
      setImages(portraits);
    });
    return()=>{active=false;};
  },[roster,config.slot,matrixArmor]);
  const countdown=live?.prematch?.stage==='countdown'?Math.max(1,Math.ceil(live.prematch.remaining-1e-6)):null;
  const loading=live?.loading;
  const paused=!!live?.paused||online===false;
  const finished=!!frame&&(frame.status==='finished'||!live?.busy);
  const post=usePlayerPost(live,ending,allEvents.current,stats,images,audio,config.ai_difficulty?'AI '+difficultyName(config.ai_difficulty):undefined);
  useEffect(()=>{audio.setPaused(paused&&!finished);if(finished)audio.drones(null);},[audio,paused,finished]);
  useEffect(()=>{if(audio.enabled&&countdown!==null&&countdown>0)audio.countdown(countdown);},[audio,countdown]);
  useEffect(()=>{
    if(!notice)return;
    const timer=window.setTimeout(()=>setNotice(''),4000);
    return()=>window.clearTimeout(timer);
  },[notice]);
  const stage=live?.prematch,walk=stage?.stage==='self_check'&&stage.lineup!==false;
  // Only reveal the seat after a lineup actually shown on this client.
  const [sawLineup,setSawLineup]=useState(false);
  useLayoutEffect(()=>{if(drawn&&walk)setSawLineup(true);},[drawn,walk]);
  const cuts=useMemo(()=>walk&&frame&&stage?introSchedule(frame.robots,stage.duration):[],[walk,roster,stage?.duration]);
  const cut=stage?introAt(cuts,stage.duration-stage.remaining):null;
  const shot=useMemo(()=>cut?{key:cut.cut.key,segment:cut.cut.segment,length:cut.length}:null,[cut?.cut.key,cut?.length]);
  const sting=useCallback((c:IntroCut)=>{if(audio.enabled)audio.sting(c.segment.kind);},[audio]);
  useEffect(()=>{if(!flash)return;const t=window.setTimeout(()=>setFlash(false),1400);return()=>clearTimeout(t);},[flash]);
  // Keep the local selection score while the first snapshot and court are loading.
  const cue=!drawn?(!lan&&!finished?'pick':null):finished&&!post.phase?null:
    broadcastMusicCue({page:'court',hangar:false,prematch:stage?.stage??null,post:post.phase,status:frame?.status,started:flash});
  const matchTime=cue==='match'&&frame?(stage?null:Math.floor(frame.time)):undefined;
  const remaining=cue==='match'&&frame&&!stage?Math.ceil(frame.remaining):0;
  const speed=live?.speed??1;
  useLayoutEffect(()=>{audio.bgm(cue,'live:'+connection.matchId,remaining,speed,matchTime);},[audio,connection,cue,sound,remaining,matchTime,speed]);
  const returnToSeat=useCallback(()=>{
    if(config.spectate){menu(!paused);return;}
    if(!paused)menu(true);
    setWatching(false);setOpen(true);
  },[menu,paused,config.spectate]);
  useEffect(()=>{
    if(!watching||finished)return;
    const back=(e:KeyboardEvent)=>{
      if(e.repeat||document.querySelector('dialog[open]'))return;
      if(e.code==='KeyP'||(config.spectate&&camera!=='ghost'&&e.code==='Escape')){
        e.preventDefault();returnToSeat();
      }
    };
    window.addEventListener('keydown',back);
    return()=>window.removeEventListener('keydown',back);
  },[watching,returnToSeat,finished,camera,config.spectate]);
  const commander=robot?.role==='aerial';
  const target=frame?.robots.find(r=>r.id===focus)??frame?.robots[0];
  const fpv=watching&&!stage&&!finished&&camera==='fpv'?target:undefined;
  const cockpit=watching?fpv:commander?undefined:robot;
  const air=fpv?.role==='aerial';
  useEffect(()=>{spectatorLens.current.team=fpv?.team;feed.current.hangarGimbal=watching?spectatorLens.current:gimbal.current;},[watching,fpv?.team]);
  const selected=watching?(fpv||camera==='follow'?target?.id??'':focus):robot?.id??'';
  const watchSeat=useCallback((id:string)=>{
    setFocus(id);
    setCamera('fpv');
  },[]);
  const switchSide=(i:number)=>{spectatorLens.current.side=i;setSide(i);};
  const dead=robot&&frame&&!robot.alive&&assemblyExitLeft(robot,frame.time)<=0;
  const result=live?.error?'对局中断':config.spectate?(frame?.winner==='red'||frame?.winner==='blue'?teamTitle(frame.winner)+'获胜':frame?.reason==='stopped'?'已结束观战':'平局'):frame?.reason==='stopped'?'已结束驾驶':!frame?.winner?'平局':frame.winner===config.team?'胜利':'落败';
  return <div data-hide-map={!map} data-hide-aim={!aim||exterior} data-trial-exterior={exterior} id="viewport" ref={viewport} style={{'--hud-zoom':scale.panel*hud,'--operator-scale':scale.operator,'--instrument-scale':scale.operator*hud} as CSSProperties}
    className={'viewport drive-view '+(fpv?'pilot-active pilot-team-'+fpv.team+' ':'')+((fpv?air:commander)?'operator-air ':'operator-ground ')+(finished?'watch-active'+(post.phase==='highlight'?' highlight-reel':''):watching?'watch-active':stage&&countdown===null?'prematch intro-active':'pilot-active pilot-team-'+config.team)+(open||paused||finished?' pilot-panel-open':commander?'':' pilot-aiming')+( !commander&&!finished&&!watching&&!stage&&dead?' pilot-dead':'')}>
    {frame&&robot&&(!finished||post.phase)&&
      <CourtScene matchId={connection.matchId} exteriorAngle={exterior?trialAngle:undefined} aimPreview={inspectMounts&&trialView==='aim'&&!watching} rigs={rigs} driverKey={driverKey} frame={post.shot?.frame??frame} feed={post.shot?.feed??feed} mode={(finished||walk?'orbit':watching?camera:'fpv')}
        shot={post.camera??shot} selected={post.camera?'':selected} pilot={fpv?.id??(finished||watching||walk?null:robot.id)} jumpMarks={jumpMarks}
        audio={audio} onSelect={watching&&!finished&&camera!=='ghost'&&!fpv?setFocus:noop} onCanvas={mount} onRender={connection.network?.draw??noop} onReady={onReady}/>}
    {groups&&(groups[bank].size>0||!!controlled?.motions?.length)&&!finished&&!watching&&!open&&<aside className="rig-controls" aria-live="polite">
      <b title={controlled?.name}>{controlled&&rigLabel(controlled)}{groups[bank].size?' · 第 '+(bank+1)+' 组':''} {groups.filter(g=>g.size).length>1?' [ / ] 切组':''}</b>
      {controlled?.motions?.map(m=><span key={m.key}>{motionLabel(m.key)}　{m.name} / 复位 {m.body?Math.round((robot?.transform_progress??0)*100)+'%':''}</span>)}
      <span>{[...groups[bank]].map(([k,list])=>buttonLabel(k)+' '+list.join(' + ')).join('　')}</span>
    </aside>}
    {post.overlay}
    {post.phase==='victory'&&<div className={'court-reveal verdict '+(frame?.winner??'draw')} aria-hidden><Sweep/></div>}
    {sawLineup&&!walk&&stage&&!finished&&<div className="court-reveal" aria-hidden><Sweep/></div>}
    {lan&&connection.network&&!finished&&<DriveLatency network={connection.network} seat={connection.pingSeat} offline={online===false} open={open}/>}
    {frame&&robot&&!finished&&<SeatOptions.Provider value={{mainMenu:leaveForHome,season:config.season,selection:countdown!==null?stage?.selection??selection:undefined,effects,setEffects,music,setMusic:n=>{changeMusic(n);onMusic(n);},aim,setAim,map,setMap}}>
      {drawn&&stage&&<>
        {walk&&cut&&<WalkOn onHome={leaveForHome} stage={stage} cut={cut.cut} robots={frame.robots} config={config} images={images} paused={paused}
          onCut={sting}
          onSkip={()=>void connection.control('skip_prematch').catch(report)}/>}
        {stage.stage==='countdown'&&<LaunchCue stage={stage}/>}
        {!config.spectate&&!walk&&<EntryControls league={isLeague(frame)} onSelection={setSelection} seat={{league:isLeague(frame),lan,portrait,sound,onSound,fullscreen,onFullscreen:toggle}} robot={robot} season={config.season} stage={stage.stage} check={stage} paused={paused} connection={connection} report={report} sensitivity={sensitivity}/>}
        {paused&&<button className="drive-unpause" onClick={()=>menu(false)}>继续赛前流程</button>}
      </>}
      {!touch&&drawn&&!stage&&!watching&&!commander&&!robot.red_card&&<OperatorLog journal={journal}/>}
      {drawn&&entered&&!ending&&!loading&&!paused&&!open&&!stage&&!watching&&!robot.red_card&&frame.status==='running'&&
        <BattleReport key={robot.id} history={journal.history} frame={frame} robot={robot} images={images} pin={pin} onPin={setPin}/>}
      {drawn&&!stage&&watching&&<>
        <WatchControls history={director.history} {...{canvas,frame,focus,setFocus,images,side}} mode={camera} setMode={setCamera} setSide={switchSide}
          actions={[
            {label:paused?'继续比赛':'暂停',run:()=>menu(!paused)},
            {label:'返回首页',run:leaveForHome},
            config.spectate?{label:'结束观战',options:[{label:'确认结束观战',run:stop}]}:
              {label:commander?'返回指挥':'返回驾驶',run:returnToSeat}
          ]}/>
          {fpv&&(air?<div className={'command-station is-hangar '+fpv.team}><div className="command-gimbal">
            <GimbalInstruments frame={frame} hangar={fpv} side={side} gimbal={spectatorLens.current}
              maxHP={frame.robot_models?.[fpv.model_slot??fpv.slot]?.drone?.impact_integrity??Math.max(0,...(fpv.drones??[]).map(d=>d.integrity))}/>
          </div></div>:<SpectatorCockpit frame={frame} robot={fpv} thresholds={[]} portrait={images[fpv.id]}/>)}
        <BroadcastHud paused={paused} fpv={cockpit} frame={frame} metadata={live?.metadata??null} stats={stats} director={director}
          images={images} selected={selected} onSelect={watchSeat} round={round}/>
        {touch&&<div className="drive-watch">
          <button onClick={()=>menu(!paused)}>{paused?tr('继续比赛','繼續比賽','Resume','試合再開'):tr('暂停','暫停','Pause','一時停止')}</button>
          <Hold label="战况" code="Tab"/>
          {views.map(([id,title])=><button key={id} aria-pressed={camera===id} onClick={()=>setCamera(id)}>{title}</button>)}
      <select aria-label="观战目标" value={target?.id} onChange={e=>{setFocus(e.target.value);setCamera('fpv');e.currentTarget.blur();}}>
        {frame?.robots.map(r=><option key={r.id} value={r.id}>{watchTarget(r)}</option>)}
      </select>
      {air&&fpv.model_slot!==2764&&<select aria-label="机库云台" value={side} onChange={e=>{
        const next=Number(e.target.value);switchSide(next);e.currentTarget.blur();
      }}>{sideNames.map((label,i)=><option key={label} value={i}>{label}</option>)}</select>}
          <button onClick={leaveForHome}>返回首页</button>
          {config.spectate?<button onClick={stop}>结束观战</button>:<button onClick={returnToSeat}>{!touch&&'P '}返回{commander?tr('指挥','指揮','Command','指揮'):tr('驾驶','駕駛','Pilot','操縦')}</button>}
        </div>}
      </>}
      {drawn&&commander&&!stage&&!watching&&<>
        <CommanderStation gimbal={gimbal.current} mouseScale={sensitivity.scale} frame={frame} hangar={robot} events={allEvents.current} matchId={connection.matchId}
          envelope={connection.commandEnvelope} feedback={audio}
          paused={paused||open} onPause={()=>confirming?setConfirming(false):menu(!open)} onFullscreen={toggle}/>
        {open&&<DriveMenu lan={lan} robot={robot} sensitivity={sensitivity} paused={paused} masked canBuy={false} atSupply={false} legs={false}
          climb={false} sentry={false} clearing={false} gold={frame.teams[robot.team].resources} reviveCost={0}
          fullscreen={fullscreen} onFullscreen={toggle} sound={sound} onSound={onSound}
          onResume={()=>menu(false)} onWatch={()=>{setWatching(true);setFocus(robot.id);}}
          confirming={confirming} onConfirm={setConfirming} onExit={stop}/>}
      </>}
      {drawn&&(!stage||countdown!==null)&&!watching&&!robot.red_card&&
        <BroadcastHud paused={paused} fpv={cockpit} frame={frame} metadata={live?.metadata??null} stats={stats} director={director}
          images={images} selected={robot.id} onSelect={noop} round={round} pilot={robot.team} player={robot.id} pin={pin} mapVisible={!touch||map}/>}
      {drawn&&!watching&&!commander&&((frame.tick>0&&!stage)||(!isLeague(frame)&&stage?.sample!==undefined))&&<PlayerCockpit nativeAim={nativeAim} motions={controlled?.motions} lan={lan} onWatch={()=>{setWatching(true);setFocus(robot.id);}} frame={frame} feed={feed} active={robot.id} view={view} open={open} onOpen={menu}
        paused={paused} onError={setNotice} fullscreen={fullscreen} onFullscreen={toggle} countdown={countdown} countdownSample={stage?.sample} broadcastCountdown={!!stage} portrait={portrait}
        matchId={connection.matchId} onExit={stop} sound={sound} onSound={onSound} sensitivity={sensitivity} sendInput={connection.input} jumpMarks={jumpMarks} feedback={audio}/>}
    </SeatOptions.Provider>}
    {inspectMounts&&robot&&robot.role!=='aerial'&&!finished&&!watching&&!open&&<>
      {trialView==='aim'&&<div className="rig-aim-frame" aria-hidden="true"/>}
      <div className="rig-lenses">
        <button aria-pressed={trialView==='video'} onClick={()=>setTrialView('video')}>VT03 图传</button>
        <button aria-pressed={trialView==='aim'} onClick={()=>setTrialView('aim')}>自瞄相机 · {focalLength(robot.role)} mm</button>
        <button aria-pressed={exterior} onClick={()=>setTrialView('exterior')}>第三人称</button>
        {exterior&&<div className="rig-exterior-turn">
          <button aria-label="向左环绕机体" onClick={()=>setTrialAngle(a=>a-Math.PI/4)}>↶ 45°</button>
          <button aria-label="向右环绕机体" onClick={()=>setTrialAngle(a=>a+Math.PI/4)}>45° ↷</button>
        </div>}
      </div>
    </>}
    {config.test_drive&&!finished&&<button className="rig-return" disabled={ending} onClick={stop}>结束试驾 · 返回车库</button>}
    {finished&&frame&&!post.phase&&<DriveRecap frame={frame} robot={robot} config={config} error={live?.error} result={result}>
      {config.test_drive?<button className="bay-action" onClick={onHome}>返回车库</button>:lan?<><button disabled={live?.busy} onClick={mainMenu}>返回首页</button><button className="bay-action" disabled={live?.busy} onClick={onHome}>{live?.busy?'正在保存回放':'返回房间'}<ArrowRight size={16}/></button></>:<>
      {series?<SeriesRecap config={config} series={series} frame={frame}
        disabled={!!live?.busy||pending} launch={onNext}/>:<button className="bay-action" disabled={live?.busy||pending} onClick={onRetry}>{pending?'正在部署':live?.busy?'正在保存回放':'再来一局'}<RotateCw size={20}/></button>}
      <section><button disabled={live?.busy||pending} onClick={onEdit}>{tr('调整阵容','調整陣容','Edit lineup','編成変更')}</button><button disabled={pending} onClick={onHome}>返回首页 <ArrowRight size={16}/></button></section></>}
    </DriveRecap>}
    {!finished&&(!entered||ending||online===false||loading)&&<Loading
      message={ending?(config.spectate?'正在结束观战':'正在结束驾驶'):online===false?'连接中断，正在重连':drawn&&loading?`等待场地就绪　${loading.loaded} / ${loading.total}`:drawn?'场地就绪':!frame?'正在连接对局':'正在加载比赛场地'}
      step={ending||online===false?0:drawn?4:!frame?1:robot?3:2}
      detail={competitionTitle(config.season,config.map)+'　/　'+(config.spectate?'纯观战':teamTitle(config.team)+' '+PLAYER_TEAM_NAMES[config.team]+' '+config.slot+' 号')+(config.ai_difficulty?'　/　AI '+difficultyName(config.ai_difficulty):'')}
      complete={drawn&&!loading&&!ending&&online!==false}>
      {!ending&&(!drawn||online===false||loading)&&<button onClick={leaveForHome}>返回首页</button>}
      {!ending&&(!drawn||online===false||loading)&&<button onClick={stop}>{config.spectate?'退出观战':'退出驾驶'}</button>}
      {notice&&!drawn&&<button onClick={onReady}>重试</button>}
    </Loading>}
    {(notice||error)&&<div className="bay-error" role="alert">{notice||error}</div>}
  </div>;
}
