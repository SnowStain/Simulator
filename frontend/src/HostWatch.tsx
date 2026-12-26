import {useCallback,useEffect,useRef,useState} from 'react';
import {ArenaScene} from './ArenaScene';
import {applySkins} from './customModels';
import {liveSnapshotFeed,subscribeSnapshots,type PaceMark} from './liveSnapshot';
import {applyPlayerModels,roleTitle,teamTitle} from './player/formation';
import type {CameraMode,Frame,RenderFeed} from './types';

const noop=()=>{};
const views:[CameraMode,string][]=[['orbit','自由'],['top','俯视'],['follow','跟随'],['fpv','第一视角']];
export default function HostWatch({match}:{match:string}){
  const [mode,setMode]=useState<CameraMode>('orbit'),[focus,setFocus]=useState('');
  const [frame,setFrame]=useState<Frame>(),[online,setOnline]=useState(false),[ready,setReady]=useState(false);
  const feed=useRef<RenderFeed>({frame:null,previous:null,received:0,speed:1,paused:true,events:[],generation:'initial',replay:false});
  useEffect(()=>{
    const marks:PaceMark[]=[];
    return subscribeSnapshots('/api/host/watch',next=>{
      if(next.match_id!==match)return;
      applySkins(next.frame,next.metadata);
      applyPlayerModels(next.frame);
      feed.current=liveSnapshotFeed(feed.current,next,next.events,marks,performance.now());
      feed.current.prematch=next.prematch;
      setFrame(next.frame);
    },setOnline);
  },[match]);
  const onReady=useCallback(()=>setReady(true),[]);
  const selected=focus||frame?.robots[0]?.id||'';
  return <section className="watch">
    <nav>{views.map(([id,title])=><button key={id} aria-pressed={mode===id} onClick={()=>setMode(id)}>{title}</button>)}
      <select aria-label="观战目标" value={selected} onChange={e=>setFocus(e.target.value)}>
        {frame?.robots.map(r=><option key={r.id} value={r.id}>{teamTitle(r.team)} {r.slot} 号{roleTitle(r)}</option>)}
      </select>
      <small>{!online?'正在连接战场':ready?'实况画面':'正在加载场地'}</small>
    </nav>
    <div className="viewport" id="viewport">
      {frame&&<ArenaScene frame={frame} feed={feed} mode={mode} selected={selected}
        onSelect={setFocus} onCanvas={noop} onRender={noop} onReady={onReady}/>}
    </div>
  </section>;
}
