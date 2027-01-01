import {useCallback,useEffect,useLayoutEffect,useMemo,useRef,useState} from 'react';
import {HighlightHud,Highlights,MvpCard,Results,Victory,preloadVerdicts} from '../ceremony';
import {CLIP_SECONDS,highlightReel} from '../highlights';
import {mvp,type MatchStats} from '../matchStats';
import {audibleEvents} from '../audioPlaylist';
import {replayKillCalls} from '../killAnnouncements';
import type {SoulAudio} from '../media';
import type {Frame,MatchEvent,RenderFeed,ServerState} from '../types';
import {robotImage} from '../thumbnails';
import {advanceReel,planReel,type ReelShot} from './reelDirector';
import {completedMatch,loadHighlights} from './postMatch';
import {applySkins} from '../customModels';
import {applyPlayerModels} from './formation';
import {offline} from '../mobile/device';

type Phase='victory'|'results'|'highlight'|'mvp'|null;

// PlayerMatch is keyed by the room id. Keep the final score, MVP and cut list
// independent of the replay feed: seeking a clip must never re-count a hit.
export function usePlayerPost(live:ServerState|undefined,ending:boolean,events:MatchEvent[],stats:MatchStats,
                              images:Record<string,string>,audio:SoulAudio,explanation?:string,returnRoom?:()=>void){
  const [step,setStep]=useState<Phase>('victory');
  useEffect(preloadVerdicts,[]);
  const phase=completedMatch(live,ending)?step:null;
  const finished=!!phase;
  const match=useMemo(()=>{
    if(!finished||!live)return;
    const {frame,metadata,match_id:id}=live;
    const finish={kind:'finish' as const,start:performance.now(),reduced:window.matchMedia('(prefers-reduced-motion: reduce)').matches};
    return {frame,metadata,id,finish,winner:mvp(frame,stats),clips:highlightReel(events,frame)};
  },[finished,stats,events]);
  const [showcase,setShowcase]=useState<Record<string,string>>({});
  const [windows,setWindows]=useState<Frame[][]|null>();
  const [shot,setShot]=useState<{index:number;frame:Frame;camera:ReelShot}>();
  const strip=useRef<HTMLDivElement>(null);
  const replay=useRef<RenderFeed>({frame:null,previous:null,events:[],received:0,speed:1,paused:true,generation:'',replay:true});
  const viewed=useRef(false);
  const close=useCallback(()=>{setStep(null);returnRoom?.();},[returnRoom]);
  const closeLabel=returnRoom?'返回房间':'返回个人结算';
  const highlights=useCallback(()=>{viewed.current=true;setStep('highlight');},[]);
  const next=useCallback(()=>{setShot(undefined);audio.drones(null);setStep(match?.winner?'mvp':null);},[match,audio]);
  useEffect(()=>{
    if(!match)return;
    const {frame,metadata,id,clips,winner}=match;
    const controller=new AbortController(),{signal}=controller;
    // Render only portraits actually needed by the data and award cards.
    const featured=[winner?.robot,...(['red','blue'] as const).map(t=>frame.robots.find(r=>r.team===t&&r.role==='hero')||
      frame.robots.find(r=>r.team===t)),...clips.map(c=>frame.robots.find(r=>r.id===c.star))];
    const renderPortrait=(r:Frame['robots'][number]|undefined)=>{
      if(!r?.model_asset||signal.aborted)return;
      const key=r.model_asset+'|'+r.team+'|showcase';
      void robotImage(r.model_asset,r.team,'showcase',r.slot,frame.armor_style==='matrix').then(image=>{
        if(!signal.aborted)setShowcase(old=>({...old,[key]:image,[r.id]:image}));
      }).catch(()=>{});
    };
    // Do not compile all showcase materials and parse three replay windows
    // during the fire burst. Let the crest land before rendering the winner.
    const portrait=window.setTimeout(()=>renderPortrait(winner?.robot),1900);
    const preload=window.setTimeout(()=>{
      for(const r of new Set(featured))if(r!==winner?.robot)renderPortrait(r);
      if(!offline&&id&&clips.length)void loadHighlights(id,clips,signal).then(parts=>{
        if(signal.aborted)return;
        for(const frames of parts)for(const f of frames){
          applySkins(f,metadata);
          applyPlayerModels(f);
        }
        setWindows(parts);
      }).catch(()=>{if(!signal.aborted)setWindows(null);});
      else setWindows(null);
    },4300);
    return()=>{controller.abort();window.clearTimeout(portrait);window.clearTimeout(preload);};
  },[match]);
  useLayoutEffect(()=>{
    if(phase==='victory'&&match)return audio.victory(match.frame,()=>setStep('results'));
  },[phase,match,audio]);
  useEffect(()=>{
    if(phase!=='highlight'||!match)return;
    if(!match.clips.length){
      const timer=window.setTimeout(next,4000);
      return()=>clearTimeout(timer);
    }
    if(!windows)return;
    const shots=windows.map((frames,i)=>planReel(match.clips[i],frames,match.finish.reduced));
    const calls=windows.map(frames=>replayKillCalls(frames,events));
    let handle=0,index=-1,previous=-1,last=0,elapsed=0;
    const reset=()=>{last=0;};
    const play=(now:number)=>{
      if(last&&!document.hidden)elapsed+=Math.min(.1,Math.max(0,now-last)/1000);
      last=now;
      const beat=Math.floor(elapsed/CLIP_SECONDS);
      if(beat>=shots.length){next();return;}
      const camera=shots[beat],frames=camera.frames,offset=elapsed-beat*CLIP_SECONDS;
      const {index:i,alpha}=advanceReel(camera,offset);
      if(index!==beat){
        audio.cancelAnnouncements();
        index=beat;previous=-1;
        setShot({index,frame:frames[camera.hit],camera});
      }
      const fresh=i===previous?[]:frames.slice(previous+1,i+1).flatMap(f=>f.events??[]);
      if(audio.enabled&&i!==previous){
        for(const event of audibleEvents(fresh,frames[previous],frames[i]))if(event.type!=='finish')try{audio.play(event,frames[i]);}catch{}
        for(let j=previous+1;j<=i;j++)for(const call of calls[beat][j])audio.announce(call,()=>{});
      }
      replay.current={frame:frames[Math.min(i+1,frames.length-1)],previous:frames[i],received:now,speed:1,paused:i===frames.length-1,
        events:previous===i?replay.current.events:fresh,generation:'replay:'+match.id+':'+index,replay:true,alpha};
      if(strip.current){
        strip.current.style.setProperty('--progress',String(offset/CLIP_SECONDS));
        strip.current.classList.toggle('landed',offset>=camera.impact);
      }
      previous=i;
      handle=requestAnimationFrame(play);
    };
    document.addEventListener('visibilitychange',reset);
    handle=requestAnimationFrame(play);
    return()=>{cancelAnimationFrame(handle);document.removeEventListener('visibilitychange',reset);audio.cancelAnnouncements();};
  },[phase,match,windows,audio,next,events]);
  if(!match||!phase)return {phase:null};
  const {frame,metadata,clips,winner}=match;
  const all={...images,...showcase};
  const overlay=phase==='victory'?<Victory onNext={()=>setStep('results')} frame={frame} metadata={metadata} image={winner&&frame.winner?all[winner.robot.id]:undefined}/>:phase==='results'?
    <Results frame={frame} metadata={metadata} stats={stats} images={all} auto={!viewed.current} explanation={explanation}
      onNext={highlights} onClose={close} closeLabel={closeLabel}/>:phase==='mvp'&&winner?
    <MvpCard mvp={winner} metadata={metadata} image={showcase[winner.robot.id]} onBack={()=>setStep('results')}
      onClose={close} closeLabel={closeLabel}/>:shot?
    <HighlightHud key={shot.index} clips={clips} index={shot.index} frame={shot.frame} strip={strip} onDone={next}/>:
    windows===null&&clips.length?<Highlights clips={clips} frame={frame} metadata={metadata} images={all} onDone={next}/>:
    <div className="hl-notice"><span className="hl-badge">HIGHLIGHT</span>
      <p>{clips.length?'正在从本场回放中剪出高光片段…':'本局没有留下可用的高光素材'}</p>
      <button className="hl-hud-skip" onClick={next}>进入 MVP 结算</button>
    </div>;
  return {phase,overlay,camera:shot?.camera??match.finish,shot:shot&&{...shot,feed:replay}};
}
