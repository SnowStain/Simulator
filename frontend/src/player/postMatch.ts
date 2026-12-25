import {CLIP_PREROLL,CLIP_SECONDS,CLIP_SECOND_SHOT,clipRival,type HighlightClip} from '../highlights';
import type {Frame,Replay,ServerState} from '../types';

export function completedMatch(live:ServerState|undefined,ending:boolean){
  return !!live&&!ending&&!live.error&&live.frame.status==='finished'&&live.frame.reason!=='stopped';
}

// /api/highlights returns consecutive windows, each with its own starting
// index in frames. A kill on the last tick can leave a very short final cut.
type Windows=Pick<Replay,'static'|'metadata'|'frames'>&{windows:{start:number;count:number}[]};
export async function loadHighlights(id:string,clips:HighlightClip[],signal:AbortSignal){
  const response=await fetch('/api/highlights',{method:'POST',signal,headers:{'Content-Type':'application/json'},
    body:JSON.stringify({match_id:id,at:clips.map(c=>c.time),before:CLIP_PREROLL,seconds:CLIP_SECONDS})});
  if(!response.ok)throw Error('无法读取本局回放');
  const data:Windows=await response.json();
  if((data.metadata.match_id&&data.metadata.match_id!==id)||data.windows.length!==clips.length||
     !Array.isArray(data.frames)||data.frames.length<2)throw Error('回放数据不匹配');
  return data.windows.map(({start,count})=>{
    if(!Number.isInteger(start)||!Number.isInteger(count)||start<0||count<1||start+count>data.frames.length)
      throw Error('回放帧不完整');
    return data.frames.slice(start,start+count).map(f=>({...data.static,...f}));
  });
}

export function clipView(clip:HighlightClip,frame:Frame,elapsed:number){
  const rival=elapsed>=CLIP_SECOND_SHOT?clipRival(clip):null;
  const receiving=rival&&frame.robots.find(r=>r.id===rival);
  if(receiving)return {selected:receiving.id,side:'input',mode:receiving.alive?'fpv':'follow'} as const;
  const star=clip.drone??clip.star;
  return {selected:star??'',side:'output',mode:star?'follow':'orbit'} as const;
}
