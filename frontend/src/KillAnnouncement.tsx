import {robotTeam} from './player/lineupNames';
import {useState,type CSSProperties} from 'react';
import type {Robot,TeamId} from './types';
import {lineupPortrait} from './player/lineupPortrait';
import './killAnnouncement.css';

type Images=Record<string,string>;
function Portrait({robot,images,down=false}:{robot?:Robot;images:Images;down?:boolean}){
  const asset=robot?.model_asset;
  const image=robot&&(images[robot.id]||(asset&&images[asset+'|'+robot.team]));
  const art=!image&&asset&&robot?lineupPortrait(robot.team,robot.slot,asset):undefined;
  return <span className={'frag-seat '+(robot?.team??'neutral')+(down?' down':'')} aria-hidden>
    <span className="frag-disc">
      {image?<img src={image} alt=""/>:art?<i style={art}/>:<svg viewBox="0 0 40 40">
        <path d="M6 23h28l-4 8H10zM11 15h15v7H11zM24 16l12-5v4l-12 4z"/>
      </svg>}
    </span>
    {robot&&<em>{robot.slot}</em>}
  </span>;
}
function label(r?:Robot){return r?(r.team==='red'?'红方':'蓝方')+r.slot+'号 '+robotTeam(r):'';}

export function KillAnnouncement({killer,victim,team,title,images,age,duration,paused,recorded}:{
  killer?:Robot;victim?:Robot;team:TeamId;title:string;images:Images;age:number;duration:number;paused:boolean;recorded:boolean;
}){
  // Seek once on mount. Updating the offset on every snapshot would accelerate the animation.
  const [offset]=useState(()=>-age);
  const style={'--frag-life':duration+'ms','--frag-delay':(recorded?-age:offset)+'ms'} as CSSProperties;
  return <div className={'kill-announcement '+team} role="status" aria-atomic="true"
    aria-label={[label(killer),title,label(victim)].filter(Boolean).join(' ')} data-paused={paused} style={style}>
    <span className="frag-band"/>
    <Portrait robot={killer} images={images}/>
    <span className="frag-title">{title}</span>
    <Portrait robot={victim} images={images} down/>
  </div>;
}
