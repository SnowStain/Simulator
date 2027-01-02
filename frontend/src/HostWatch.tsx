import {HomeButton} from './player/MenuBar';
import {difficultyName,type DifficultySetting} from './player/aiDifficulty';
import {useCallback,useEffect,useRef,useState,type CSSProperties} from 'react';
import {CourtScene} from './CourtScene';
import {WatchScore,BroadcastDirector} from './broadcast';
import {applySkins} from './customModels';
import {liveSnapshotFeed,subscribeSnapshots,type PaceMark} from './liveSnapshot';
import {applyPlayerModels,watchTarget} from './player/formation';
import {PLAYER_TEAM_NAMES,isLeague,formatControl,type CameraMode,type Frame,type RenderFeed} from './types';
import {views,WatchControls} from './WatchControls';
import {touch} from './mobile/device';
import {Hold} from './mobile/TouchControls';
import {SpectatorCockpit} from './pilot';
import {GimbalInstruments} from './CommanderStation';
import {sideNames,type HangarGimbal} from './commandView';
import {robotImage} from './thumbnails';
import {request} from './player/transport';
import './operatorHud.css';
import './watch.css';

import {MatchStats} from './matchStats';
import {matchEventKey} from './matchDiagnostics';
import {usePlayerPost} from './player/PlayerPost';
import {SoulAudio} from './media';
import type {ServerState,MatchEvent} from './types';

const noop=()=>{};
export default function HostWatch({audio,match,onExit,onHome,thresholds,difficulty}:{audio?:SoulAudio;onHome?:()=>void;match:string;onExit?:()=>void;thresholds?:number[];difficulty?:DifficultySetting}){
  const [mode,setMode]=useState<CameraMode>('ghost'),[focus,setFocus]=useState('');
  const [frame,setFrame]=useState<Frame>(),[online,setOnline]=useState(false),[ready,setReady]=useState(false);
  const [ended,setEnded]=useState('');
  const remote=!!onExit;
  const [sound]=useState(()=>audio??new SoulAudio());
  const [director]=useState(()=>new BroadcastDirector('match'));
  const [stats]=useState(()=>new MatchStats());
  const events=useRef<MatchEvent[]>([]);
  const [final,setFinal]=useState<ServerState>();
  const [level]=useState(()=>difficulty?'AI '+difficultyName(difficulty):undefined);
  const post=usePlayerPost(final,false,events.current,stats,{},sound,level,onExit);
  useEffect(()=>()=>{if(!audio)sound.dispose();},[sound,audio]);
  const canvas=useRef<HTMLCanvasElement|null>(null);
  const mount=useCallback((node:HTMLCanvasElement)=>{canvas.current=node;},[]);

  const section=useRef<HTMLElement>(null),viewport=useRef<HTMLDivElement>(null);
  const [scale,setScale]=useState(1),[full,setFull]=useState(false);
  const [levels,setLevels]=useState<number[]>([]),[portrait,setPortrait]=useState<string>();
  const [side,setSide]=useState(0);
  const gimbal=useRef<HangarGimbal>({mode:'hangar',yaw:0,pitch:-.17,side:0});
  useEffect(()=>{
    const observer=new ResizeObserver(([entry])=>{
      const {width,height}=entry.contentRect;
      setScale(Math.max(.35,Math.min(width/1920,height/1020)));
    });
    observer.observe(viewport.current!);
    const change=()=>setFull(document.fullscreenElement===section.current);
    document.addEventListener('fullscreenchange',change);
    return ()=>{observer.disconnect();document.removeEventListener('fullscreenchange',change);};
  },[]);
  useEffect(()=>{
    if(!remote)return;
    const controller=new AbortController();
    void request<{experience:{thresholds:number[]}}>('/api/health',undefined,controller.signal)
      .then(data=>setLevels(data.experience.thresholds)).catch(noop);
    return ()=>controller.abort();
  },[remote]);
  const feed=useRef<RenderFeed>({frame:null,previous:null,received:0,speed:1,paused:true,events:[],generation:'initial',replay:false});
  useEffect(()=>{
    const marks:PaceMark[]=[],seen=new Set<string>();
    return subscribeSnapshots(remote?'/api/lan/watch':'/api/host/watch',next=>{
      if(next.match_id!==match)return;
      applySkins(next.frame,next.metadata);
      applyPlayerModels(next.frame);
      feed.current=liveSnapshotFeed(feed.current,next,next.events,marks,performance.now());
      feed.current.prematch=next.prematch;
      feed.current.hangarGimbal=gimbal.current;
      director.events(next.events,next.frame);
      setFrame(next.frame);
      if(remote){
        const fresh=next.events.filter(event=>{
          const key=matchEventKey(event);
          if(seen.has(key))return false;
          seen.add(key);return true;
        });
        stats.frame(next.frame);
        stats.events(fresh);
        if(events.current.length<40000)events.current.push(...fresh);
        // Spectator metadata omits team cards. Use the public team labels.
        if(!next.busy)setFinal({...next,metadata:null});
      }
      if(!next.busy)setEnded('本局已结束');
    },setOnline,{hello:{match_id:match,flow:true},mobileDelta:true,expired:()=>setEnded('观战席已满或比赛已结束，请返回房间查看')});
  },[match,remote,stats,director]);
  const onReady=useCallback(()=>setReady(true),[]);
  const target=frame?.robots.find(r=>r.id===focus)??frame?.robots[0];
  const selected=target?.id??'';
  const fpv=!ended&&mode==='fpv'?target:undefined;
  const air=fpv?.role==='aerial';
  useEffect(()=>{
    setPortrait(undefined);
    if(touch||!fpv?.model_asset||air)return;
    let active=true;
    void robotImage(fpv.model_asset,fpv.team,'card',fpv.slot,frame?.armor_style==='matrix').then(src=>{if(active)setPortrait(src);}).catch(noop);
    return ()=>{active=false;};
  },[fpv?.id,fpv?.model_asset,air,frame?.armor_style]);
  useEffect(()=>{gimbal.current.team=fpv?.team;},[fpv?.team]);
  const stage=feed.current.prematch;
  return <section ref={section} className={'watch'+(remote?' watch-remote':'')}>
    <nav aria-label="观战视角">{views.map(([id,title])=><button key={id} aria-pressed={mode===id} onClick={()=>setMode(id)}>{title}</button>)}
      <select aria-label="观战目标" value={selected} onChange={e=>{setFocus(e.target.value);setMode("fpv");e.currentTarget.blur();}}>
        {frame?.robots.map(r=><option key={r.id} value={r.id}>{watchTarget(r)}</option>)}
      </select>
      {air&&fpv.model_slot!==2764&&<select aria-label="机库云台" value={side} onChange={e=>{
        const next=Number(e.target.value);gimbal.current.side=next;setSide(next);e.currentTarget.blur();
      }}>{sideNames.map((label,i)=><option key={label} value={i}>{label}</option>)}</select>}
      <small role="status">{ended||(!online?'正在连接战场':ready?'实况画面':'正在加载场地')}{level&&' · '+level}</small>
      {frame&&stage&&<div className="watch-score">
        <b>{PLAYER_TEAM_NAMES.red}　{isLeague(frame)?formatControl(frame.teams.red.control):Math.round(frame.bases.red.hp)}</b>
        <strong>{(stage.stage==='countdown'?'倒计时 ':stage.lineup?'准备 ':'自检 ')+Math.ceil(stage.remaining)}</strong>
        <b>{isLeague(frame)?formatControl(frame.teams.blue.control):Math.round(frame.bases.blue.hp)}　{PLAYER_TEAM_NAMES.blue}</b>
      </div>}
      {touch&&frame&&!stage&&<Hold label="战况" code="Tab"/>}
      {document.fullscreenEnabled&&<button onClick={()=>void (full?document.exitFullscreen():section.current!.requestFullscreen()).catch(noop)}>{full?'退出全屏':'全屏'}</button>}
      {onHome&&<HomeButton onHome={onHome}/>}
      {onExit&&<button className="watch-exit" onClick={onExit}>返回房间</button>}
    </nav>
    <div ref={viewport} className={'viewport'+(fpv?' pilot-active pilot-team-'+fpv.team+(air?' operator-air':' operator-ground')+(!fpv.alive&&!air?' pilot-dead':''):'')} id="viewport"
      style={{'--operator-scale':scale,'--instrument-scale':scale,'--hud-zoom':scale} as CSSProperties}>
      {frame&&<CourtScene matchId={match} frame={post.shot?.frame??frame} feed={post.shot?.feed??feed} shot={post.camera} mode={post.phase?'orbit':mode} selected={post.phase?'':selected} pilot={fpv?.id}
        onSelect={mode==='ghost'||fpv?noop:setFocus} onCanvas={mount} onRender={noop} onReady={onReady}/>}
      {post.overlay}
      {frame&&!stage&&!post.phase&&<WatchScore frame={frame} director={director} fpvId={fpv?.id}/>}
      {frame&&fpv&&ready&&online&&!ended&&(air?
        <div className={'command-station is-hangar '+fpv.team}><div className="command-gimbal">
          <GimbalInstruments frame={frame} hangar={fpv} side={side} gimbal={gimbal.current}
            maxHP={frame.robot_models?.[fpv.model_slot??fpv.slot]?.drone?.impact_integrity??Math.max(0,...(fpv.drones??[]).map(d=>d.integrity))}/>
        </div></div>:
        <SpectatorCockpit frame={frame} robot={fpv} thresholds={thresholds??levels} portrait={portrait}/>)}
      {frame&&ready&&!stage&&!ended&&<WatchControls history={director.history} {...{canvas,frame,mode,setMode,focus,setFocus,side}} setSide={i=>{gimbal.current.side=i;setSide(i);}}/>}
    </div>
  </section>;
}
