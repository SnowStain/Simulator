import {useLayoutEffect,useRef,useState,type RefObject} from 'react';
import type {CameraMode,Frame,RenderFeed} from './types';
import {GhostCamera} from './ghostCamera';
import {touch} from './mobile/device';
import {Hold,LookPad,Stick} from './mobile/TouchControls';
import {watchTarget} from './player/formation';
import {BattleReport} from './player/BattleReport';
import {WatchWheel,type Action} from './player/WatchWheel';
import {sideNames,type HangarGimbal} from './commandView';
import './watch.css';

const noop=()=>{};
export function GhostControls({ready,ghost}:{ready:boolean;ghost:()=>ReturnType<typeof GhostCamera.forCanvas>}){
  return <>
      {touch&&ready&&<div className="touch-controls">
        <LookPad label="滑动转动视角" look={(x,y)=>ghost()?.turn(x,y)}/>
        <Stick move={(x,y)=>ghost()?.move(x,y)}/>
        <div className="touch-motion">
          <Hold label="加速" action={down=>ghost()?.hold('ShiftLeft',down)}/>
          <Hold label="复位" tap={()=>ghost()?.center()}/>
        </div>
        <div className="touch-tools">
          <Hold label="上升" action={down=>ghost()?.hold('KeyF',down)}/>
          <Hold label="下降" action={down=>ghost()?.hold('KeyC',down)}/>
        </div>
      </div>}
      {!touch&&<div className="ghost-guide">
        <b>点击画面</b> 鼠标转向　<b>WASD</b> 穿行　<b>F / C</b> 升降　<b>Shift</b> 加速　<b>R</b> 复位　<b>Esc</b> 释放鼠标
      </div>}
  </>;
}
export const views:[CameraMode,string][]=[['ghost','幽灵'],['orbit','环绕'],['top','俯视'],['follow','跟随'],['fpv','第一视角']];

export function WatchControls({canvas,frame,mode,setMode,focus,setFocus,images={},side,setSide,actions=[]}:{
  canvas:RefObject<HTMLCanvasElement|null>;frame:Frame;mode:CameraMode;setMode:(mode:CameraMode)=>void;
  focus:string;setFocus:(id:string)=>void;images?:Record<string,string>;side?:number;setSide?:(side:number)=>void;actions?:Action[];
}){
  const target=frame.robots.find(r=>r.id===focus)??frame.robots[0];
  if(!target)return null;
  const cameras=mode==='fpv'&&target.role==='aerial'&&target.model_slot!==2764&&setSide;
  return <>
    <BattleReport spectate frame={frame} robot={target} images={images} pin={null} onPin={noop}/>
    {mode==='ghost'&&<GhostControls ready ghost={()=>GhostCamera.forCanvas(canvas.current)}/>}
    {!touch&&<WatchWheel canvas={canvas} mode={mode} actions={[
      ...views.map(([id,label])=>({label,current:mode===id,run:()=>setMode(id)})),
      {label:'观战目标',options:frame.robots.map(r=>({label:watchTarget(r),current:r.id===target.id,
        run:()=>{setFocus(r.id);setMode('fpv');}}))},
      ...(cameras?[{label:'机库云台',options:sideNames.map((label,i)=>({label,current:i===side,run:()=>setSide(i)}))}]:[]),
      ...actions
    ]}/>}
  </>;
}

export function useReplayLens(feed:RefObject<RenderFeed>,frame:Frame|undefined,mode:CameraMode,focus:string){
  const lens=useRef<HangarGimbal>({mode:'hangar',yaw:0,pitch:-.17,side:0});
  const [side,setSide]=useState(0);
  const robot=mode==='fpv'?frame?.robots.find(r=>r.id===focus):undefined;
  useLayoutEffect(()=>{
    lens.current.team=robot?.team;
    lens.current.side=side;
    feed.current.hangarGimbal=lens.current;
  },[feed,robot?.team,side]);
  const selector=robot?.role==='aerial'&&robot.model_slot!==2764&&
    <select aria-label="机库云台" value={side} onChange={e=>{setSide(Number(e.target.value));e.currentTarget.blur();}}>
      {sideNames.map((name,i)=><option key={name} value={i}>{name}</option>)}
    </select>;
  return {side,setSide,selector,pilot:robot?.id};
}
