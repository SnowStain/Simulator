import {useCallback,useEffect,useMemo,useRef,useState,type CSSProperties} from 'react';
import {ArrowRight,RotateCw} from 'lucide-react';
import {CommanderStation} from '../CommanderStation';
import {DriveMenu} from '../DriveHud';
import {ArenaScene} from '../ArenaScene';
import {EntryControls} from './EntryControls';
import {usePlayerPost} from './PlayerPost';
import {introAt,introSchedule,type IntroCut} from '../intro';
import {useInterfaceFeedback} from '../interfaceFeedback';
import {KillAnnouncement} from '../KillAnnouncement';
import {WalkOn,LaunchCue} from './WalkOn';
import '../intro.css';
import '../broadcast.css';
import {PlayerCockpit} from '../pilot';
import {OperatorJournal,OperatorLog} from '../OperatorHud';
import {BattleReport} from './BattleReport';
import {BroadcastDirector,BroadcastHud} from '../broadcast';
import {MatchStats} from '../matchStats';
import {assemblyExitLeft} from '../pilotHud';
import {applySkins} from '../customModels';
import {liveSnapshotFeed,type PaceMark} from '../liveSnapshot';
import {matchEventKey} from '../matchDiagnostics';
import {audibleEvents,ownDeaths,broadcastMusicCue} from '../audioPlaylist';
import type {ArenaAudio} from '../media';
import {PLAYER_TEAM_NAMES,type MatchEvent,type PilotView,type RenderFeed,type ServerState} from '../types';
import {clock,teamTitle,applyPlayerModels} from './formation';
import {robotImage} from '../thumbnails';
import type {DriverConnection,Formation} from './transport';
import stationSeats from '../../../config/resource_units_2027.json';
import {Loading} from './Identity';
import './match.css';
import '../operatorHud.css';

// Tick zero precedes the referee's first player_field command. Use the same
// measured seat file as resource_2027.rs during the loading screen only. The
// first tick and all replays use their own snapshots without any substitution.
function openingField(frame:ServerState['frame']){
  if(frame.tick!==0||frame.season!=='2027'||frame.arena.asset!=='/assets/map-rmuc2027.glb'
    ||frame.teams.red.resource_units||frame.teams.blue.resource_units)return;
  const {field_geometry}=frame.arena as typeof frame.arena&{field_geometry?:{fixtures:{kind:string;team:string;pick_dir?:number[]}[]}};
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

type Props={connection:DriverConnection;config:Formation;audio:ArenaAudio;sound:boolean;onSound:()=>void;hud:number;
  pending:boolean;error:string;onHome:()=>void;onEdit:()=>void;onRetry:()=>void};
const noop=()=>{};
const zoom=()=>({panel:Math.max(.55,Math.min(1.25,innerWidth/1000,innerHeight/520)),operator:Math.min(innerWidth/1920,innerHeight/1020)});

export default function PlayerMatch({connection,config,audio,sound,onSound,pending,error,onHome,onEdit,onRetry,hud}:Props){
  const lan=!!config.players;
  const [live,setLive]=useState<ServerState>(),[online,setOnline]=useState<boolean>(),[drawn,setDrawn]=useState(false);
  const [open,setOpen]=useState(false),[notice,setNotice]=useState(''),[fullscreen,setFullscreen]=useState(!!document.fullscreenElement);
  const [images,setImages]=useState<Record<string,string>>({});
  const [pin,setPin]=useState<string|null>(null);
  const [watching,setWatching]=useState(false),[camera,setCamera]=useState<'orbit'|'top'|'follow'>('orbit');
  const [focus,setFocus]=useState(''),[flash,setFlash]=useState(false);
  const [confirming,setConfirming]=useState(false);
  const watchRef=useRef<string|null>(null);
  const gimbal=useRef<import('../commandView').HangarGimbal>({yaw:0,pitch:-.17,mode:'hangar'});
  watchRef.current=watching?camera:null;
  const listeningTo=useRef<string|null>(null);
  listeningTo.current=watching&&camera==='follow'?focus:null;
  const [stats]=useState(()=>new MatchStats());
  const allEvents=useRef<MatchEvent[]>([]);
  const [director]=useState(()=>new BroadcastDirector());
  const [scale,setScale]=useState(zoom),[ending,setEnding]=useState(false);
  const [journal]=useState(()=>new OperatorJournal(config.team,config.slot));
  useInterfaceFeedback(audio);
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
    void connection.control('stop').then(()=>{if(lan)onHome();}).catch(e=>{
      if(lan&&e.status===409){onHome();return;}
      setEnding(false);report(e);
    });
  },[connection,report,lan,onHome]);
  const toggle=useCallback(()=>{
    if(document.fullscreenElement)void document.exitFullscreen().catch(report);
    else void viewport.current?.requestFullscreen().catch(report);
  },[report]);

  useEffect(()=>{
    const marks:PaceMark[]=[],seen=new Set<string>(),deaths=new Map<string,number>();
    const host=window as Window&{arenaDiagnostics?:()=>unknown};
    let state:ServerState|undefined,connected=false;
    host.arenaDiagnostics=()=>({page:'drive',mode:'player',connected,engine:state?.frame.engine,robots:state?.frame.robots.length,
      tick:state?.frame.tick,matchId:connection.matchId,team:config.team,slot:config.slot,paused:state?.paused,
      status:state?.frame.status,prematch:state?.prematch?.stage,camera:watchRef.current??'fpv',audio:audio.diagnostics,
      network:connection.network?.read()});
    connection.watch(next=>{
      openingField(next.frame);
      applySkins(next.frame,next.metadata);
      applyPlayerModels(next.frame);
      const events=next.events.filter(event=>{
        const key=matchEventKey(event);
        if(seen.has(key))return false;
        seen.add(key);return true;
      });
      journal.receive(events,next.frame);
      if(events.length&&allEvents.current.length<40000)allEvents.current.push(...events);
      stats.frame(next.frame);
      stats.events(events);
      director.frame(next.frame);
      const calls=director.events(events,next.frame);
      // ArenaAudio also starts the on-screen announcement when muted.
      for(const call of calls){
        try{audio.announce(call,seconds=>director.announce(call,seconds));}catch{}
      }
      feed.current=liveSnapshotFeed(feed.current,next,events,marks,performance.now());
      feed.current.prematch=next.prematch;
      feed.current.hangarGimbal=gimbal.current;
      if(next.prematch?.sample!==undefined)feed.current.paused=next.paused;
      if(audio.enabled){
        // The engine reports support by state, not an audio event. One takeoff
        // cue per team, even if both units of a 2027 hangar launch together.
        if(state&&state.match_id===next.match_id)for(const r of next.frame.robots){
          if(r.role!=='aerial'||!(r.drones?r.drones.some(d=>d.state==='flying'):r.support_active))continue;
          const previous=state.frame.robots.find(old=>old.id===r.id);
          if(previous&&!(previous.drones?previous.drones.some(d=>d.state==='flying'):previous.support_active)){
            try{audio.play({type:'aerial_support',tick:next.frame.tick,team:r.team,x:r.x,y:r.y,z:r.z});}catch{}
          }
        }
        const self=next.frame.robots.find(r=>r.team===config.team&&r.slot===config.slot);
        const own=ownDeaths(events,watchRef.current?listeningTo.current:self?.id??null,deaths);
        for(const event of audibleEvents(events))if(!own.includes(event))try{audio.play(event);}catch{}
        for(const event of own)try{audio.play({type:'own_destroy',tick:event.tick});}catch{}
      }
      if(state?.prematch&&!next.prematch&&next.busy){setFlash(true);audio.countdown(0);}
      state=next;
      setLive(next);
    },value=>{connected=value;setOnline(value);});
    const leave=()=>{if(lan)return;if(!state||state.busy&&state.frame.status!=='finished')void connection.control('stop').catch(noop);};
    const visibility=()=>{if(document.hidden&&(!lan||!state?.prematch)&&state?.busy&&!state.paused&&state.frame.status==='running')menu(true);};
    const resize=()=>{setFullscreen(!!document.fullscreenElement);setScale(zoom());};
    window.addEventListener('resize',resize);
    window.addEventListener('pagehide',leave);
    document.addEventListener('visibilitychange',visibility);
    document.addEventListener('fullscreenchange',resize);
    return()=>{
      window.removeEventListener('resize',resize);
      window.removeEventListener('pagehide',leave);
      document.removeEventListener('visibilitychange',visibility);
      document.removeEventListener('fullscreenchange',resize);
      leave();connection.dispose();audio.drones(null);audio.bgm(null);audio.cancelAnnouncements();audio.setPaused(false);
      if(document.pointerLockElement)document.exitPointerLock();
      if(document.fullscreenElement===viewport.current&&document.fullscreenElement)void document.exitFullscreen().catch(noop);
      delete host.arenaDiagnostics;
    };
  },[connection,audio,config,menu,stats,director,journal,lan]);

  const frame=live?.frame,robot=frame?.robots.find(r=>r.team===config.team&&r.slot===config.slot);
  const portrait=robot?images[robot.id]??images[robot.model_asset+'|'+robot.team]:undefined;
  const roster=frame?.robots.map(r=>r.model_asset+'|'+r.team+'|'+r.slot).join(',');
  useEffect(()=>{
    if(!frame)return;
    let active=true;
    // The walk-on needs each seat's armour number. Keep the asset keys for
    // the cockpit and the broadcast panels, preferring the player's portrait.
    void Promise.all(frame.robots.map(async r=>({
      r,url:r.model_asset?await robotImage(r.model_asset,r.team,'card',r.slot).catch(noop):undefined,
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
  },[roster,config.slot]);
  const countdown=live?.prematch?.stage==='countdown'?Math.ceil(live.prematch.remaining):null;
  const loading=live?.loading;
  const paused=!!live?.paused||online===false;
  const finished=!!frame&&(frame.status==='finished'||!live?.busy);
  const post=usePlayerPost(live,ending,allEvents.current,stats,images,audio);
  useEffect(()=>{audio.setPaused(paused&&!finished);if(finished)audio.drones(null);},[audio,paused,finished]);
  useEffect(()=>{if(audio.enabled&&countdown!==null&&countdown>0)audio.countdown(countdown);},[audio,countdown]);
  useEffect(()=>{
    if(!notice)return;
    const timer=window.setTimeout(()=>setNotice(''),4000);
    return()=>window.clearTimeout(timer);
  },[notice]);
  const stage=live?.prematch,walk=stage?.stage==='self_check'&&stage.lineup!==false;
  const cuts=useMemo(()=>walk&&frame&&stage?introSchedule(frame.robots,stage.duration):[],[walk,roster,stage?.duration]);
  const cut=stage?introAt(cuts,stage.duration-stage.remaining):null;
  const shot=useMemo(()=>cut?{key:cut.cut.key,segment:cut.cut.segment,length:cut.length}:null,[cut?.cut.key,cut?.length]);
  const sting=useCallback((c:IntroCut)=>{if(audio.enabled)audio.sting(c.segment.kind);},[audio]);
  useEffect(()=>{if(!flash)return;const t=window.setTimeout(()=>setFlash(false),1400);return()=>clearTimeout(t);},[flash]);
  const cue=!drawn||(finished&&!post.phase)?null:broadcastMusicCue({page:'arena',hangar:false,prematch:stage?.stage??null,post:post.phase,status:frame?.status});
  useEffect(()=>{audio.bgm(cue,'live:'+connection.matchId);},[audio,connection,cue,sound]);
  const returnToSeat=useCallback(()=>{
    if(!paused)menu(true);
    setWatching(false);setOpen(true);
  },[menu,paused]);
  useEffect(()=>{
    if(!watching||finished)return;
    const back=(e:KeyboardEvent)=>{if(!e.repeat&&(e.code==='KeyP'||e.code==='Escape')){e.preventDefault();returnToSeat();}};
    window.addEventListener('keydown',back);
    return()=>window.removeEventListener('keydown',back);
  },[watching,returnToSeat,finished]);
  const commander=robot?.role==='aerial';
  const dead=robot&&frame&&!robot.alive&&assemblyExitLeft(robot,frame.time)<=0;
  const result=live?.error?'对局中断':frame?.reason==='stopped'?'已结束驾驶':!frame?.winner?'平局':frame.winner===config.team?'胜利':'落败';
  return <div id="viewport" ref={viewport} style={{'--hud-zoom':scale.panel*hud,'--operator-scale':scale.operator,'--instrument-scale':scale.operator*hud} as CSSProperties}
    className={'viewport drive-view '+(commander?'operator-air ':'operator-ground ')+(finished?'watch-active'+(post.phase==='highlight'?' highlight-reel':''):watching?'watch-active':stage?'prematch intro-active':'pilot-active pilot-team-'+config.team)+(open||paused||finished?' pilot-panel-open':commander?'':' pilot-aiming')+( !commander&&!finished&&!watching&&!stage&&dead?' pilot-dead':'')}>
    {frame&&robot&&(!finished||post.phase)&&
      <ArenaScene frame={post.shot?.frame??frame} feed={post.shot?.feed??feed} mode={post.shot?.view.mode??(finished||walk?'orbit':watching?camera:'fpv')}
        shot={shot} selected={post.shot?.view.selected??(watching&&focus?focus:robot.id)} pilot={finished||watching||walk?null:robot.id} jumpMarks={jumpMarks}
        audio={audio} onSelect={watching&&!finished?setFocus:noop} onCanvas={noop} onRender={connection.network?.draw??noop} onReady={onReady}/>}
    {post.overlay}
    {frame&&robot&&!finished&&<>
      {drawn&&stage&&<>
        {walk&&cut&&<WalkOn stage={stage} cut={cut.cut} robots={frame.robots} config={config} images={images} paused={paused}
          onCut={sting} onSkip={()=>void connection.control('skip_prematch').catch(report)}/>}
        {stage.stage==='countdown'&&<LaunchCue stage={stage}/>}
        {!walk&&<EntryControls robot={robot} season={config.season} stage={stage.stage} check={stage} paused={paused} connection={connection} report={report}/>}
        {paused&&<button className="drive-unpause" onClick={()=>menu(false)}>继续赛前流程</button>}
      </>}
      {flash&&!stage&&<LaunchCue/>}
      {drawn&&!stage&&!robot.red_card&&<KillAnnouncement director={director} frame={frame} images={images} paused={paused}/>}
      {drawn&&!stage&&!watching&&!commander&&!robot.red_card&&<OperatorLog journal={journal}/>}
      {drawn&&entered&&!ending&&!loading&&!paused&&!open&&!stage&&!watching&&!robot.red_card&&frame.status==='running'&&
        <BattleReport key={robot.id} frame={frame} robot={robot} images={images} pin={pin} onPin={setPin}/>}
      {drawn&&!stage&&watching&&<>
        <BroadcastHud frame={frame} metadata={live?.metadata??null} stats={stats} director={director}
          images={images} selected={focus||robot.id} onSelect={id=>{setFocus(id);setCamera('follow');}} round="Round 1/1"/>
        <div className="drive-watch">
          <button onClick={()=>menu(!paused)}>{paused?'继续比赛':'暂停'}</button>
          <button aria-pressed={camera==='orbit'} onClick={()=>setCamera('orbit')}>自由视角</button>
          <button aria-pressed={camera==='top'} onClick={()=>setCamera('top')}>俯视</button>
          <button aria-pressed={camera==='follow'} onClick={()=>setCamera('follow')}>跟随</button>
          <button onClick={returnToSeat}>P 返回{commander?'指挥':'驾驶'}</button>
        </div>
      </>}
      {drawn&&commander&&!stage&&!watching&&<>
        <CommanderStation gimbal={gimbal.current} frame={frame} hangar={robot} events={allEvents.current} matchId={connection.matchId}
          envelope={connection.commandEnvelope}
          paused={paused||open} onPause={()=>confirming?setConfirming(false):menu(!open)} onFullscreen={toggle}/>
        {open&&<DriveMenu lan={lan} robot={robot} paused={paused} masked canBuy={false} atSupply={false} legs={false}
          climb={false} sentry={false} clearing={false} gold={frame.teams[robot.team].resources} reviveCost={0}
          fullscreen={fullscreen} onFullscreen={toggle} sound={sound} onSound={onSound}
          onResume={()=>menu(false)} onWatch={()=>{setWatching(true);setFocus(robot.id);}}
          confirming={confirming} onConfirm={setConfirming} onExit={stop}/>}
      </>}
      {drawn&&!stage&&!watching&&!robot.red_card&&
        <BroadcastHud frame={frame} metadata={live?.metadata??null} stats={stats} director={director}
          images={images} selected={robot.id} onSelect={noop} round="Round 1/1" pilot={robot.team} player={robot.id} pin={pin}/>}
      {drawn&&!watching&&!commander&&((frame.tick>0&&!stage)||stage?.sample!==undefined)&&<PlayerCockpit lan={lan} onWatch={()=>{setWatching(true);setFocus(robot.id);}} frame={frame} feed={feed} active={robot.id} view={view} open={open} onOpen={menu}
        paused={paused} onError={setNotice} fullscreen={fullscreen} onFullscreen={toggle} countdown={countdown} countdownSample={stage?.sample} broadcastCountdown={!!stage} portrait={portrait}
        matchId={connection.matchId} onExit={stop} sound={sound} onSound={onSound} sendInput={connection.input} jumpMarks={jumpMarks}/>}
    </>}
    {finished&&frame&&!post.phase&&<div className="drive-recap"><div>
      <div className="bay-caption">RMUC {config.season}　/　{PLAYER_TEAM_NAMES[config.team]} {config.slot} 号</div>
      <h2>{result}</h2>
      {live?.error&&<p>{live.error}</p>}
      <div className="drive-stats"><span>对局时间<strong>{clock(frame.time)}</strong></span>
        <span>个人击毁<strong>{robot?.kills}</strong></span><span>个人伤害<strong>{robot&&Math.round(robot.damage)}</strong></span></div>
      {lan?<button className="bay-action" disabled={live?.busy} onClick={onHome}>{live?.busy?'正在保存回放':'返回联机大厅'}<ArrowRight size={16}/></button>:<>
      <button className="bay-action" disabled={live?.busy||pending} onClick={onRetry}>{pending?'正在部署':live?.busy?'正在保存回放':'再来一局'}<RotateCw size={20}/></button>
      <section><button disabled={live?.busy||pending} onClick={onEdit}>调整阵容</button><button disabled={pending} onClick={onHome}>返回首页 <ArrowRight size={16}/></button></section></>}
    </div></div>}
    {!finished&&(!entered||ending||online===false||loading)&&<Loading
      message={ending?'正在结束驾驶':online===false?'连接中断，正在重连':drawn&&loading?`等待场地就绪　${loading.loaded} / ${loading.total}`:drawn?'场地就绪':!frame?'正在连接对局':'正在加载比赛场地'}
      step={ending||online===false?0:drawn?4:!frame?1:robot?3:2}
      detail={'RMUC '+config.season+'　/　'+teamTitle(config.team)+' '+PLAYER_TEAM_NAMES[config.team]+' '+config.slot+' 号'}
      complete={drawn&&!loading&&!ending&&online!==false}>
      {!ending&&(!drawn||online===false||loading)&&<button onClick={stop}>退出驾驶</button>}
      {notice&&!drawn&&<button onClick={onReady}>重试</button>}
    </Loading>}
    {(notice||error)&&<div className="bay-error" role="alert">{notice||error}</div>}
  </div>;
}
