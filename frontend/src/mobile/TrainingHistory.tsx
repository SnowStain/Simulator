import {HomeButton,MenuBar} from '../player/MenuBar';
import {useCallback,useEffect,useRef,useState} from 'react';
import {CourtScene} from '../CourtScene';
import {WatchScore,BroadcastDirector} from '../broadcast';
import {WatchControls,views,useReplayLens} from '../WatchControls';
import {Hold} from '../mobile/TouchControls';
import {touch} from '../mobile/device';
import {applySkins} from '../customModels';
import {applyPlayerModels,watchTarget} from '../player/formation';
import {audibleEvents} from '../audioPlaylist';
import type {SoulAudio} from '../media';
import type {CameraMode,Frame,RenderFeed} from '../types';
import {lastTraining,type TrainingRecord} from './localMatch';
import {difficultyName} from '../player/aiDifficulty';
import '../player/history.css';

const noop=()=>{};
type Props={onHome:()=>void;onBattle:()=>void;audio:SoulAudio;sound:boolean};

function Playback({record,audio,close,onHome}:{onHome:()=>void;record:TrainingRecord;audio:SoulAudio;close:()=>void}){
  const [frame,show]=useState<Frame>(),[error,fail]=useState('');
  const canvas=useRef<HTMLCanvasElement|null>(null);
  const [ready,setReady]=useState(false);
  const mount=useCallback((node:HTMLCanvasElement)=>{canvas.current=node;setReady(true);},[]);
  const [mode,setMode]=useState<CameraMode>('orbit'),[focus,select]=useState('');
  const [playing,play]=useState(true),[speed,rate]=useState(1),[round,restart]=useState(0);
  const [director]=useState(()=>new BroadcastDirector('match'));
  const [ended,end]=useState(false);
  const feed=useRef<RenderFeed>({frame:null,previous:null,received:0,speed,paused:false,events:[],generation:'',replay:true});
  useEffect(()=>{
    feed.current.paused=!playing;feed.current.speed=speed;
    if(!playing&&!ended)audio.cancelAnnouncements();
  },[playing,speed,ended,audio]);
  useEffect(()=>{
    const worker=new Worker(new URL('./engine.worker.ts',import.meta.url),{type:'module'});
    director.reset();
    let timer=0,index=0,due=0,current:Frame|undefined;
    function next(){
      if(feed.current.paused||document.hidden){due=0;timer=window.setTimeout(next,80);return;}
      const step=record.steps[index++];
      due=performance.now()+(step.op==='step'?1000*current!.dt*(1+(step.extraSteps??0))/feed.current.speed:0);
      worker.postMessage(step);
    }
    worker.onerror=e=>fail(e.message||'无法启动回放');
    worker.onmessage=({data}:MessageEvent<Frame&{error?:string}>)=>{
      if(data.error){fail(data.error);worker.terminate();return;}
      const previous=current??null;
      current={...current,...data};
      const done=index===record.steps.length;
      if(!previous||current.tick>0||done){
        applySkins(current,record.metadata);
        applyPlayerModels(current);
        if(!previous)select(current.robots[0].id);
        const events=current.events??[];
        const calls=director.events(events,current);
        if(audio.enabled&&!feed.current.paused){
          for(const event of audibleEvents(events,previous,current))audio.play(event,current);
          for(const call of calls)audio.announce(call,noop);
        }
        feed.current={...feed.current,frame:current,previous,received:performance.now(),events,generation:'training-'+round};
        show(current);
      }
      if(done){end(true);play(false);worker.terminate();return;}
      timer=window.setTimeout(next,Math.max(0,due-performance.now()));
    };
    worker.postMessage(record.start);
    return()=>{window.clearTimeout(timer);worker.terminate();audio.cancelAnnouncements();audio.cancelFinish();};
  },[record,audio,round,director]);
  const replay=()=>{end(false);play(true);restart(n=>n+1);};
  const lens=useReplayLens(feed,frame,mode,focus);
  return <div className="soul-replay training-replay">
    <div className="viewport" id="viewport">
      {error?<p role="alert">{error}</p>:!frame?<p>正在载入回放…</p>:<>
        <CourtScene matchId={record.matchId} frame={frame} feed={feed} mode={mode} selected={focus} audio={audio} pilot={lens.pilot} onSelect={mode==='ghost'||lens.pilot?noop:select} onCanvas={mount} onRender={noop}/>
        <WatchScore frame={frame} director={director} fpvId={lens.pilot}/>
        {ready&&<WatchControls history={director.history} side={lens.side} setSide={lens.setSide} canvas={canvas} frame={frame} mode={mode} setMode={setMode} focus={focus} setFocus={select}/>}
      </>}
    </div>
    <div className="soul-transport">
      <HomeButton onHome={onHome}/><button data-sound="back" onClick={close}>比赛记录</button>
      <button disabled={!frame||ended} onClick={()=>play(!playing)}>{ended?'已结束':playing?'暂停':'播放'}</button>
      <button onClick={replay}>重播</button>
      <time>{(frame?.time??0).toFixed(1)} / {record.duration.toFixed(1)} s</time>
      {record.metadata.ai_difficulty&&<small>AI {difficultyName(record.metadata.ai_difficulty)}</small>}
      <select aria-label="倍速" value={speed} onChange={e=>rate(Number(e.target.value))}>{[.5,1,2].map(s=><option key={s} value={s}>{s}×</option>)}</select>
      {touch&&<Hold label="战况" code="Tab"/>}
      <select aria-label="视角" value={mode} onChange={e=>{setMode(e.target.value as CameraMode);e.currentTarget.blur();}}>
        {views.map(([id,title])=><option key={id} value={id}>{title}</option>)}
      </select>
      {lens.selector}
      <select aria-label="跟随对象" value={focus} onChange={e=>{select(e.target.value);setMode('fpv');e.currentTarget.blur();}}>{frame?.robots.map(r=><option key={r.id} value={r.id}>{watchTarget(r)}</option>)}</select>
    </div>
  </div>;
}

export default function TrainingHistory({onHome,onBattle,audio,sound}:Props){
  const [active,setActive]=useState(false);
  useEffect(()=>{
    function back(e:KeyboardEvent){
      if(e.key!=='Escape'||e.repeat||e.target instanceof HTMLSelectElement)return;
      if(active)setActive(false);else onHome();
    }
    window.addEventListener('keydown',back);
    return()=>{window.removeEventListener('keydown',back);if(active)audio.disableMatch();};
  },[active,audio,onHome]);
  if(active&&lastTraining)return <Playback onHome={onHome} record={lastTraining} audio={audio} close={()=>setActive(false)}/>;
  return <main className="bay training-history">
    <MenuBar className="archive-heading" title="比赛回放" back={onHome}/>
    <section>
      <h2>{lastTraining?'最近一场单人比赛 · '+lastTraining.duration.toFixed(1)+' 秒':'还没有单人比赛记录'}
        {lastTraining?.metadata.ai_difficulty&&' · AI '+difficultyName(lastTraining.metadata.ai_difficulty)}</h2>
      <p>仅保留本次打开游戏后的最近一场单人比赛。离开离线页面后记录会清除。</p>
      <nav>
        <button onClick={onBattle}>单人游戏</button>
        {lastTraining&&<button onClick={()=>{if(sound)void audio.enable().catch(noop);setActive(true);}}>播放回放</button>}
      </nav>
    </section>
  </main>;
}
