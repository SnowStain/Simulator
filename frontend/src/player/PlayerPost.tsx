import {useCallback,useEffect,useMemo,useRef,useState} from 'react';
import {HighlightHud,Highlights,MvpCard,Results,Victory} from '../ceremony';
import {CLIP_SECONDS,highlightReel} from '../highlights';
import {mvp,type MatchStats} from '../matchStats';
import {audibleEvents} from '../audioPlaylist';
import type {ArenaAudio} from '../media';
import type {Frame,MatchEvent,RenderFeed,ServerState} from '../types';
import {robotImage} from '../thumbnails';
import {clipView,completedMatch,loadHighlights} from './postMatch';
import {applySkins} from '../customModels';
import {DOGLEG} from './formation';

type Phase='victory'|'results'|'highlight'|'mvp'|null;

// PlayerMatch is keyed by the room id. Keep the final score, MVP and cut list
// independent of the replay feed: seeking a clip must never re-count a hit.
export function usePlayerPost(live:ServerState|undefined,ending:boolean,events:MatchEvent[],stats:MatchStats,
                              images:Record<string,string>,audio:ArenaAudio){
  const [step,setStep]=useState<Phase>('victory');
  const phase=completedMatch(live,ending)?step:null;
  const finished=!!phase;
  const match=useMemo(()=>{
    if(!finished||!live)return;
    const {frame,metadata,match_id:id}=live;
    return {frame,metadata,id,winner:mvp(frame,stats),clips:highlightReel(events,frame)};
  },[finished,stats,events]);
  const [showcase,setShowcase]=useState<Record<string,string>>({});
  const [windows,setWindows]=useState<Frame[][]|null>();
  const [shot,setShot]=useState<{index:number;frame:Frame;view:ReturnType<typeof clipView>}>();
  const replay=useRef<RenderFeed>({frame:null,previous:null,events:[],received:0,speed:1,paused:true,generation:'',replay:true});
  const viewed=useRef(false);
  const close=useCallback(()=>setStep(null),[]);
  const highlights=useCallback(()=>{viewed.current=true;setStep('highlight');},[]);
  const next=useCallback(()=>{setShot(undefined);audio.drones(null);setStep(match?.winner?'mvp':null);},[match,audio]);
  useEffect(()=>{
    if(!match)return;
    const {frame,metadata,id,clips,winner}=match;
    const controller=new AbortController(),{signal}=controller;
    // Render only portraits actually needed by the data and award cards.
    const featured=[...(['red','blue'] as const).map(t=>frame.robots.find(r=>r.team===t&&r.role==='hero')||
      frame.robots.find(r=>r.team===t)),...clips.map(c=>frame.robots.find(r=>r.id===c.star)),winner?.robot];
    for(const r of new Set(featured)){
      if(!r?.model_asset)continue;
      const key=r.model_asset+'|'+r.team+'|showcase';
      void robotImage(r.model_asset,r.team,'showcase',r.slot).then(image=>{
        if(!signal.aborted)setShowcase(old=>({...old,[key]:image,[r.id]:image}));
      }).catch(()=>{});
    }
    // Preload just the measured clips during the victory and results screens.
    if(id&&clips.length)void loadHighlights(id,clips,signal).then(parts=>{
      if(signal.aborted)return;
      for(const frames of parts)for(const f of frames){
        applySkins(f,metadata);
        if(frame.season==='2027')for(const r of f.robots)if(r.model_slot===2771)r.model_asset=DOGLEG;
      }
      setWindows(parts);
    }).catch(()=>{if(!signal.aborted)setWindows(null);});
    else setWindows(null);
    return()=>controller.abort();
  },[match]);
  useEffect(()=>{
    if(phase!=='victory')return;
    const timer=window.setTimeout(()=>setStep('results'),6200);
    return()=>clearTimeout(timer);
  },[phase]);
  useEffect(()=>{
    if(phase!=='highlight'||!match)return;
    if(!match.clips.length){
      const timer=window.setTimeout(next,4000);
      return()=>clearTimeout(timer);
    }
    if(!windows)return;
    let handle=0,index=-1,previous=-1,last=performance.now(),elapsed=0,side='';
    const play=(now:number)=>{
      if(!document.hidden)elapsed+=Math.max(0,now-last)/1000;
      last=now;
      const beat=Math.floor(elapsed/CLIP_SECONDS);
      if(beat>=windows.length){next();return;}
      if(index!==beat){index=beat;previous=-1;side='';}
      const frames=windows[index],offset=elapsed-index*CLIP_SECONDS;
      const time=Math.min(frames.length-1,offset/frames[0].dt);
      const i=Math.floor(time),frame=frames[i],view=clipView(match.clips[index],frame,offset);
      const fresh=i===previous?[]:frames.slice(previous+1,i+1).flatMap(f=>f.events);
      if(audio.enabled&&fresh.length)for(const event of audibleEvents(fresh))try{audio.play(event);}catch{}
      replay.current={frame,previous:frames[Math.max(0,i-1)],received:now,speed:1,paused:i===frames.length-1,
        events:previous===i?replay.current.events:fresh,generation:'replay:'+match.id+':'+index,
        replay:true,alpha:i===frames.length-1?1:time-i};
      if(side!==view.side){side=view.side;setShot({index,frame,view});}
      previous=i;
      handle=requestAnimationFrame(play);
    };
    handle=requestAnimationFrame(play);
    return()=>cancelAnimationFrame(handle);
  },[phase,match,windows,audio,next]);
  if(!match||!phase)return {phase:null};
  const {frame,metadata,clips,winner}=match;
  const all={...images,...showcase};
  const overlay=phase==='victory'?<Victory frame={frame}/>:phase==='results'?
    <Results frame={frame} metadata={metadata} stats={stats} images={all} auto={!viewed.current}
      onNext={highlights} onClose={close} closeLabel="返回个人结算"/>:phase==='mvp'&&winner?
    <MvpCard mvp={winner} metadata={metadata} image={showcase[winner.robot.id]} onBack={()=>setStep('results')}
      onClose={close} closeLabel="返回个人结算"/>:shot?
    <HighlightHud clips={clips} index={shot.index} frame={shot.frame} side={shot.view.side} onDone={next}/>:
    windows===null&&clips.length?<Highlights clips={clips} frame={frame} metadata={metadata} images={all} onDone={next}/>:
    <div className="hl-notice"><span className="hl-badge">HIGHLIGHT</span>
      <p>{clips.length?'正在从本场回放中剪出高光片段…':'本局没有留下可用的高光素材'}</p>
      <button className="hl-hud-skip" onClick={next}>进入 MVP 结算</button>
    </div>;
  return {phase,overlay,shot:shot&&{...shot,feed:replay}};
}
