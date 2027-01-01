import {lazy,Suspense,useLayoutEffect,useRef,useState} from 'react';
import {ChevronsRight,Volume2,VolumeX} from 'lucide-react';
import {tr} from './options';
import type {Catalog} from './formation';
import './pilotGuide.css';
import {GuideBriefing} from './GuideBriefing';
import type {GuideSeat} from './GuideField';

const Live=lazy(()=>import('./GuideMatchView'));
const storage='soul.player.guide.v1';
export const guideTitle=()=>tr('新手教程','新手教學','Tutorial','チュートリアル');
export function needsGuide(){
  try{return localStorage.getItem(storage)!=='done';}catch{return true;}
}

export function PilotGuide({catalog,league,choose,close,sound,toggleSound,seat}:{
  seat:GuideSeat;
  catalog:Catalog;league:boolean;choose:(league:boolean)=>void;close:()=>void;sound:boolean;toggleSound:()=>void;
}){
  const [mode,setMode]=useState<boolean>();
  useLayoutEffect(()=>{
    if(mode===undefined||!sound)return;
    const {audio}=seat;
    void audio.enable(true).catch(()=>{ /* A missing audio device must not block driving. */ });
    return()=>{audio.disableMatch();audio.setPaused(false);};
  },[mode,sound,seat.audio]);
  const dialog=useRef<HTMLDialogElement>(null);
  useLayoutEffect(()=>{
    const el=dialog.current!;el.showModal();
    return()=>el.close();
  },[]);
  function finish(deploy=false){
    if(document.pointerLockElement===document.getElementById('viewport')&&document.pointerLockElement)document.exitPointerLock();
    try{localStorage.setItem(storage,'done');}catch{/* Session only. */}
    dialog.current?.close();
    if(deploy)choose(mode??league);else close();
  }
  const mute=sound?tr('关闭游戏声音','關閉遊戲聲音','Mute','ミュート'):tr('开启游戏声音','開啟遊戲聲音','Unmute','ミュート解除');
  return <dialog className="pilot-guide" ref={dialog} aria-label={guideTitle()} onCancel={e=>{e.preventDefault();if(mode===undefined)finish();}}>
    <div className="guide-screen">
    {mode===undefined?<GuideBriefing choose={setMode}/>:
      <Suspense fallback={<div className="guide-loading">正在连接训练场…</div>}>
        <Live catalog={catalog} league={mode} finish={finish} seat={seat} sound={sound} onSound={toggleSound}/>
      </Suspense>}
    <div className="guide-head">
      <button title={mute} aria-label={mute} onClick={toggleSound}>{sound?<Volume2 size={18}/>:<VolumeX size={18}/>}</button>
      <button data-sound="back" onClick={()=>finish()}>{tr('跳过教程','跳過教學','Skip tutorial','スキップ')}<ChevronsRight size={17}/></button>
    </div>
    </div>
  </dialog>;
}
