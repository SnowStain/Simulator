import {useEffect,useRef,useState} from 'react';
import {ArrowLeft,Download} from 'lucide-react';
import {ArenaScene} from '../ArenaScene';
import {MatchHistory} from '../MatchHistory';
import {DeleteMatchDialog} from '../DeleteMatchDialog';
import {deleteMatchRecords} from '../matchSelection';
import {applySkins} from '../customModels';
import {audibleEvents} from '../audioPlaylist';
import type {ArenaAudio} from '../media';
import type {CameraMode,Frame,MatchRecord,RenderFeed,Replay} from '../types';
import {request} from './transport';
import {applyPlayerModels} from './formation';
import {Loading,Orbit} from './Identity';
import './history.css';

const noop=()=>{};
const replayUrl=(id:string)=>'/api/replays/'+encodeURIComponent(id);
type Playback={id:string;frames:Frame[]};
type Props={lan?:boolean;onHome:()=>void;onBattle:()=>void;audio:ArenaAudio;sound:boolean};

function ReplayView({data,audio,close}:{data:Playback;audio:ArenaAudio;close:()=>void}){
  const {frames,id}=data;
  const [playing,setPlaying]=useState(true),[speed,setSpeed]=useState(1);
  const [mode,setMode]=useState<CameraMode>('orbit'),[focus,setFocus]=useState(frames[0].robots[0].id);
  const [index,setIndex]=useState(0);
  const position=useRef(0),generation=useRef(0);
  const feed=useRef<RenderFeed>({frame:frames[0],previous:null,received:0,speed,paused:false,events:[],generation:id,replay:true});
  const end=frames.length-1;
  function seek(i:number){
    setPlaying(false);
    position.current=i;
    setIndex(i);
    feed.current={...feed.current,frame:frames[i],previous:null,alpha:1,paused:true,events:[],generation:id+':'+(++generation.current)};
    audio.cancelAnnouncements();
  }
  useEffect(()=>{
    // The first RAF timestamp can precede the effect when both run in one paint.
    let handle=0,last=performance.now();
    feed.current.paused=!playing;
    if(!playing)return;
    const render=(now:number)=>{
      const previous=Math.floor(position.current);
      if(!document.hidden)position.current=Math.min(end,position.current+Math.max(0,Math.min(250,now-last))*speed/(1000*frames[0].dt));
      last=now;
      const i=Math.floor(position.current);
      const events=i===previous?[]:frames.slice(previous+1,i+1).flatMap(frame=>frame.events);
      if(audio.enabled)for(const event of audibleEvents(events))audio.play(event);
      feed.current={frame:frames[i],previous:frames[Math.max(0,i-1)],received:now,speed,paused:i===end,
        events:i===previous?feed.current.events:events,generation:feed.current.generation,replay:true,alpha:i===end?1:position.current-i};
      if(i!==previous)setIndex(i);
      if(i===end)setPlaying(false);
      else handle=requestAnimationFrame(render);
    };
    handle=requestAnimationFrame(render);
    return()=>cancelAnimationFrame(handle);
  },[playing,speed,frames,end,audio]);
  return <div className="soul-replay">
    <div className="viewport" id="viewport">
      <ArenaScene frame={frames[index]} feed={feed} mode={mode} selected={focus} audio={audio} onSelect={setFocus} onCanvas={noop} onRender={noop}/>
    </div>
    <div className="soul-transport">
      <button onClick={close}><ArrowLeft size={15}/>比赛记录</button>
      <button onClick={()=>{if(index===end)seek(0);setPlaying(!playing);}}>{playing?'暂停':index===end?'重播':'播放'}</button>
      <time>{frames[index].time.toFixed(1)} / {frames[end].time.toFixed(1)} s</time>
      <input aria-label="回放进度" type="range" min="0" max={end} value={index} onChange={e=>seek(Number(e.target.value))}/>
      <select aria-label="倍速" value={speed} onChange={e=>setSpeed(Number(e.target.value))}>{[.25,.5,1,2,4].map(s=><option key={s} value={s}>{s}×</option>)}</select>
      <select aria-label="视角" value={mode} onChange={e=>setMode(e.target.value as CameraMode)}>
        <option value="orbit">自由视角</option><option value="top">俯视</option><option value="follow">跟随</option><option value="fpv">第一人称</option>
      </select>
      <select aria-label="跟随对象" value={focus} onChange={e=>setFocus(e.target.value)}>{frames[0].robots.map(r=><option key={r.id} value={r.id}>{r.team==='red'?'红':'蓝'}方 {r.slot} 号</option>)}</select>
      <a href={replayUrl(id)} download><Download size={15}/>导出回放</a>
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
      if(playback){setPlayback(undefined);audio.disable();}
      else onHome();
    };
    window.addEventListener('keydown',back);
    return()=>window.removeEventListener('keydown',back);
  },[pending,loading,playback,audio,onHome]);
  useEffect(()=>{
    const abort=new AbortController();
    controller.current=abort;
    request<MatchRecord[]>('/api/matches',undefined,abort.signal).then(setMatches).catch(e=>{if(!abort.signal.aborted)setError(e.message);});
    return()=>{abort.abort();audio.disable();};
  },[audio]);
  async function open(id:string){
    if(loading)return;
    setError('');setLoading(true);
    if(sound)void audio.enable().catch(()=>{});
    try{
      const data=await request<Replay>(replayUrl(id),undefined,controller.current?.signal);
      if(!data.frames?.length||!data.metadata)throw Error('回放数据不完整');
      const frames=data.frames.map(part=>{
        const frame={...data.static,...part};
        if(!frame.robots?.length||!(frame.dt>0)||!frame.arena)throw Error('回放帧不完整');
        applySkins(frame,data.metadata);
        applyPlayerModels(frame);
        return frame;
      });
      setPlayback({id,frames});
    }catch(e){setError((e as Error).message);audio.disable();}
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
  if(playback)return <ReplayView data={playback} audio={audio} close={()=>{setPlayback(undefined);audio.disable();}}/>;
  return <section className="archive-page soul-archive">
    <Orbit/>
    <div className="archive-heading"><div><div className="bay-overline"><i/>A-SOUL　/　MATCH JOURNAL</div><h1>比赛回放</h1></div>
      <button onClick={onHome}><ArrowLeft size={16}/>返回首页</button>
    </div>
    {error&&<p role="alert">{error}</p>}
    {(!matches&&!error||loading)&&<Loading message={loading?'正在加载回放':'正在读取比赛记录'}/>}
    {matches&&<MatchHistory matches={matches} onReplay={open} onVideo={id=>window.open('/api/matches/'+encodeURIComponent(id)+'/video','_blank','noopener')} onDelete={lan?undefined:setPending} onBattle={onBattle}/>}
    {pending&&<DeleteMatchDialog matches={pending} onCancel={()=>setPending(undefined)} onConfirm={remove}/>}
  </section>;
}
