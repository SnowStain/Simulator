import {HomeButton,MenuBar} from './MenuBar';
import {tr} from './options';
import {difficultyName} from './aiDifficulty';
import {useCallback,useEffect,useMemo,useRef,useState} from 'react';
import {ArrowLeft,Download} from 'lucide-react';
import {CourtScene} from '../CourtScene';
import {WatchScore,BroadcastDirector} from '../broadcast';
import {WatchControls,views,useReplayLens} from '../WatchControls';
import {Hold} from '../mobile/TouchControls';
import {touch} from '../mobile/device';
import {MatchHistory} from '../MatchHistory';
import {DeleteMatchDialog} from '../DeleteMatchDialog';
import {deleteMatchRecords} from '../matchSelection';
import {applySkins} from '../customModels';
import {audibleEvents} from '../audioPlaylist';
import {replayKillCalls} from '../killAnnouncements';
import type {SoulAudio} from '../media';
import {STEP_FIELD} from '../robotLod';
import {RMUL_MAP,SEASON_MAPS} from '../types';
import type {CameraMode,Frame,MatchRecord,RenderFeed,Replay} from '../types';
import {request} from './transport';
import {applyPlayerModels,watchTarget} from './formation';
import {Loading,Orbit} from './Identity';
import './history.css';

const noop=()=>{};
const replayUrl=(id:string)=>'/api/replays/'+encodeURIComponent(id);
type Playback={id:string;frames:Frame[];difficulty?:string};
type Props={lan?:boolean;onHome:()=>void;onBattle:()=>void;audio:SoulAudio;sound:boolean};

function ReplayView({data,audio,close,onHome}:{onHome:()=>void;data:Playback;audio:SoulAudio;close:()=>void}){
  const {frames,id}=data;
  const calls=useMemo(()=>replayKillCalls(frames),[frames]);
  const director=useMemo(()=>{
    const feed=new BroadcastDirector('match');
    feed.events(frames[0].events??[],frames[0],calls[0]);
    return feed;
  },[frames,calls]);
  const [playing,setPlaying]=useState(true),[speed,setSpeed]=useState(1);
  const canvas=useRef<HTMLCanvasElement|null>(null);
  const [ready,setReady]=useState(false);
  const mount=useCallback((node:HTMLCanvasElement)=>{canvas.current=node;setReady(true);},[]);
  const [mode,setMode]=useState<CameraMode>('orbit'),[focus,setFocus]=useState(frames[0].robots[0].id);
  const [index,setIndex]=useState(0);
  const position=useRef(0),generation=useRef(0);
  const feed=useRef<RenderFeed>({frame:frames[0],previous:null,received:0,speed,paused:false,events:[],generation:id,replay:true});
  const end=frames.length-1;
  function seek(i:number){
    setPlaying(false);
    // A burst of notices can outlive the six-second kill ribbon. Preserve the
    // complete queue on forward seeks and rebuild it from the start on rewind.
    let start=Math.floor(position.current)+1;
    if(i<start){director.reset();start=0;}
    for(let j=start;j<=i;j++)director.events(frames[j].events??[],frames[j],calls[j]);
    position.current=i;
    setIndex(i);
    feed.current={...feed.current,frame:frames[i],previous:null,alpha:1,paused:true,events:[],generation:id+':'+(++generation.current)};
    audio.cancelAnnouncements();
    audio.cancelFinish();
  }
  useEffect(()=>{
    // The first RAF timestamp can precede the effect when both run in one paint.
    let handle=0,last=performance.now();
    feed.current.paused=!playing;
    if(!playing){
      if(position.current<end)audio.cancelAnnouncements();
      return;
    }
    const render=(now:number)=>{
      const previous=Math.floor(position.current);
      if(!document.hidden)position.current=Math.min(end,position.current+Math.max(0,Math.min(250,now-last))*speed/(1000*frames[0].dt));
      last=now;
      const i=Math.floor(position.current);
      const events=i===previous?[]:frames.slice(previous+1,i+1).flatMap(frame=>frame.events??[]);
      for(let j=previous+1;j<=i;j++)director.events(frames[j].events??[],frames[j],calls[j]);
      if(audio.enabled&&i!==previous){
        for(const event of audibleEvents(events,frames[previous],frames[i]))audio.play(event,frames[i]);
        for(let j=previous+1;j<=i;j++)for(const call of calls[j])audio.announce(call,noop);
      }
      feed.current={hangarGimbal:feed.current.hangarGimbal,frame:frames[i],previous:frames[Math.max(0,i-1)],received:now,speed,paused:i===end,
        events:i===previous?feed.current.events:events,generation:feed.current.generation,replay:true,alpha:i===end?1:position.current-i};
      if(i!==previous)setIndex(i);
      if(i===end)setPlaying(false);
      else handle=requestAnimationFrame(render);
    };
    handle=requestAnimationFrame(render);
    return()=>cancelAnimationFrame(handle);
  },[playing,speed,frames,end,audio,calls,director]);
  const lens=useReplayLens(feed,frames[index],mode,focus);
  return <div className="soul-replay">
    <div className="viewport" id="viewport">
      <CourtScene matchId={id} frame={frames[index]} feed={feed} mode={mode} selected={focus} audio={audio} pilot={lens.pilot} onSelect={mode==='ghost'||lens.pilot?noop:setFocus} onCanvas={mount} onRender={noop}/>
      <WatchScore frame={frames[index]} director={director} fpvId={lens.pilot}/>
      {ready&&<WatchControls history={director.history} side={lens.side} setSide={lens.setSide} canvas={canvas} frame={frames[index]} mode={mode} setMode={setMode} focus={focus} setFocus={setFocus}/>}
    </div>
    <div className="soul-transport">
      <HomeButton onHome={onHome}/>
      <button data-sound="back" onClick={close}><ArrowLeft size={15}/>{tr('比赛记录','比賽紀錄','Matches','試合記録')}</button>
      <button onClick={()=>{if(index===end)seek(0);setPlaying(!playing);}}>{playing?tr('暂停','暫停','Pause','一時停止'):index===end?tr('重播','重播','Restart','最初から'):tr('播放','播放','Play','再生')}</button>
      <time>{frames[index].time.toFixed(1)} / {frames[end].time.toFixed(1)} s</time>
      {data.difficulty&&<small>AI {data.difficulty}</small>}
      <input aria-label="回放进度" type="range" min="0" max={end} value={index} onChange={e=>seek(Number(e.target.value))}/>
      <select aria-label="倍速" value={speed} onChange={e=>setSpeed(Number(e.target.value))}>{[.25,.5,1,2,4].map(s=><option key={s} value={s}>{s}×</option>)}</select>
      {touch&&<Hold label="战况" code="Tab"/>}
      <select aria-label="视角" value={mode} onChange={e=>{setMode(e.target.value as CameraMode);e.currentTarget.blur();}}>
        {views.map(([id,title])=><option key={id} value={id}>{title}</option>)}
      </select>
      {lens.selector}
      <select aria-label="跟随对象" value={focus} onChange={e=>{setFocus(e.target.value);setMode('fpv');e.currentTarget.blur();}}>{frames[0].robots.map(r=><option key={r.id} value={r.id}>{watchTarget(r)}</option>)}</select>
      <a href={replayUrl(id)} download><Download size={15}/>{tr('导出回放','匯出回放','Export replay','書き出す')}</a>
    </div>
  </div>;
}

export default function HistoryPage({lan,onHome,onBattle,audio,sound}:Props){
  const [matches,setMatches]=useState<MatchRecord[]>(),[pending,setPending]=useState<MatchRecord[]>();
  const [playback,setPlayback]=useState<Playback>(),[error,setError]=useState(''),[loading,setLoading]=useState(false);
  const controller=useRef<AbortController|undefined>(undefined);
  useEffect(()=>{
    const back=(event:KeyboardEvent)=>{
      if(event.key!=='Escape'||event.repeat||pending||loading||event.target instanceof HTMLSelectElement)return;
      if(event.isTrusted)audio.ui('back');
      if(playback){setPlayback(undefined);audio.disableMatch();}
      else if(lan)onBattle();else onHome();
    };
    window.addEventListener('keydown',back);
    return()=>window.removeEventListener('keydown',back);
  },[pending,loading,playback,audio,onHome,onBattle,lan]);
  useEffect(()=>{
    const abort=new AbortController();
    controller.current=abort;
    request<MatchRecord[]>('/api/matches',undefined,abort.signal).then(setMatches).catch(e=>{if(!abort.signal.aborted)setError(e.message);});
    return()=>{abort.abort();audio.disableMatch();};
  },[audio]);
  async function open(id:string){
    if(loading)return;
    setError('');setLoading(true);
    if(sound)void audio.enable().catch(()=>{});
    try{
      const data=await request<Replay>(replayUrl(id),undefined,controller.current?.signal);
      if(!data.frames?.length||!data.metadata)throw Error('回放数据不完整');
      // Older recordings can omit the current court or point to a retired model.
      // Keep the recorded poses and the original file, resolving the field once per playback.
      const recorded=data.static?.court??data.frames[0].court;
      const map=data.metadata.map===RMUL_MAP?RMUL_MAP:SEASON_MAPS['2027'];
      const court=recorded?.name===map&&(map===RMUL_MAP||recorded.asset===STEP_FIELD)?recorded:
        (await request<{frame:Frame}>('/api/court-preview?map='+map,undefined,controller.current?.signal)).frame.court;
      const frames=data.frames.map(part=>{
        const frame={...data.static,...part,court};
        if(!frame.robots?.length||!(frame.dt>0)||!frame.court)throw Error('回放帧不完整');
        applySkins(frame,data.metadata);
        applyPlayerModels(frame);
        return frame;
      });
      setPlayback({id,frames,difficulty:data.metadata.map===SEASON_MAPS['2027']?difficultyName(data.metadata.ai_difficulty):undefined});
    }catch(e){setError((e as Error).message);audio.disableMatch();}
    finally{setLoading(false);}
  }
  async function remove(progress:(done:number)=>void){
    if(!pending)return;
    const result=await deleteMatchRecords(pending.map(m=>m.id),id=>fetch('/api/matches/'+encodeURIComponent(id),{method:'DELETE'}),progress);
    const removed=new Set(result.deleted);
    setMatches(old=>old?.filter(m=>!removed.has(m.id)));
    if(result.failed.length){
      setPending(pending.filter(m=>!removed.has(m.id)));
      throw Error(result.failed[0].message);
    }
    setPending(undefined);
  }
  if(playback)return <ReplayView onHome={onHome} data={playback} audio={audio} close={()=>{setPlayback(undefined);audio.disableMatch();}}/>;
  return <section className="archive-page soul-archive">
    <Orbit/>
    <MenuBar className="archive-heading" title={tr('比赛回放','比賽回放','Replays','リプレイ')} back={onHome}>
      <div className="bay-overline"><i/>MATCH JOURNAL</div>
      {lan&&<button onClick={onBattle}>返回联机大厅</button>}
    </MenuBar>
    {error&&<p role="alert">{error}</p>}
    {(!matches&&!error||loading)&&<Loading message={loading?tr('正在加载回放','正在載入回放','Loading replay','リプレイを読込中'):tr('正在读取比赛记录','正在讀取比賽紀錄','Loading matches','試合記録を読込中')}/>}
    {matches&&<MatchHistory matches={matches} onReplay={open} onVideo={id=>window.open('/api/matches/'+encodeURIComponent(id)+'/video','_blank','noopener')} onDelete={lan?undefined:setPending} onBattle={onBattle}/>}
    {pending&&<DeleteMatchDialog matches={pending} onCancel={()=>setPending(undefined)} onConfirm={remove}/>}
  </section>;
}
