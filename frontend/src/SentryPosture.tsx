import {keyLabel} from './player/options';
import {useImperativeHandle,useRef,useState,type Ref} from 'react';
import {Swords,Shield,Move} from 'lucide-react';
import type {Robot} from './types';
import {postureWindow} from './pilotHud';
import './sentryPosture.css';

export type Posture=NonNullable<Robot['posture']>;
export const POSTURE_NAMES:Record<Posture,string>={attack:'进攻',defense:'防御',move:'移动'};
const POSTURE_OPTIONS=[
  {id:'attack' as const,normal:'冷却 ×3',decayed:'冷却 ×2',enhanced:'射击无热量',Icon:Swords},
  {id:'defense' as const,normal:'防御 50%',decayed:'防御 25%',enhanced:'防御 100%',Icon:Shield},
  {id:'move' as const,normal:'功率 ×1.5',decayed:'功率 ×1.2',enhanced:'功率 200 W',Icon:Move},
];

export function PostureChoices({robot,time,choose,selected}:{robot:Robot;time:number;selected?:{posture:Posture;posture_enhanced:boolean};choose:(value:Posture,enhanced:boolean)=>void}){
  const {cooldown}=postureWindow(robot,robot.posture??'move',time);
  return <>
    <div className="pilot-posture-options">
      {POSTURE_OPTIONS.map(({id,normal,decayed,enhanced,Icon})=>{
        const active=(selected??robot).posture===id,isEnhanced=(selected??robot).posture_enhanced;
        const budget=postureWindow(robot,id,time);
        const name=POSTURE_NAMES[id];
        return <div key={id}>
          <button aria-pressed={active&&!isEnhanced} disabled={cooldown>0} onClick={()=>choose(id,false)}>
            <Icon size={17} aria-hidden="true"/>
            <b>{name}</b><small>{budget.decayed?decayed:normal}</small>
          </button>
          <button className="enhanced" aria-pressed={active&&!!isEnhanced}
            disabled={cooldown>0||budget.enhancedLeft===0} onClick={()=>choose(id,true)}>
            <b>强化{name}</b><small>{enhanced}</small>
            <span>{budget.enhancedLeft>0?`剩 ${budget.enhancedLeft.toFixed(1)} s`:'已用尽'}</span>
          </button>
        </div>;
      })}
    </div>
    <p className="pilot-posture-foot">{cooldown>0?`切换冷却 ${cooldown.toFixed(1)} s`:'切换冷却 5 秒'} · 每种姿态可独立强化 15 秒</p>
  </>;
}

// Mirror each normal stance across the horizontal axis for its enhanced version.
// The labels and hit test share the same six equal-radius points.
const sectors=POSTURE_OPTIONS.flatMap((option,i)=>[false,true].map(boost=>{
  const angle=(150-i*60)*(boost?1:-1);
  const radians=angle*Math.PI/180;
  return {...option,boost,angle,x:Math.cos(radians),y:Math.sin(radians),
    label:(boost?'强化':'')+POSTURE_NAMES[option.id]};
}));
type Sector=typeof sectors[number];
const centerRadius=20;
const hubRadius=82;
export function nearestPosture(x:number,y:number,finger=false){
  if(Math.hypot(x,y)<=(finger?hubRadius:centerRadius))return null;
  // Maximising the projection minimises the distance to the label, even past the rim.
  return sectors.reduce((a,b)=>x*b.x+y*b.y>x*a.x+y*a.y?b:a);
}

// Measure once in the game document, including when the landscape iframe is rotated.
export function touchWheelBounds(button:DOMRect,viewport:DOMRect){
  const x=button.left+button.width/2,y=button.top+button.height/2;
  const radius=Math.min(180,viewport.height*.42,viewport.width*.28,
    x-viewport.left,viewport.right-x,y-viewport.top,viewport.bottom-y);
  return {x,y,style:{left:x-viewport.left-radius,top:y-viewport.top-radius,width:radius*2,height:radius*2}};
}

export type PostureWheelInput={
  move:(event:MouseEvent,locked:boolean)=>void;
  readonly selection:Sector|null;
};

export function PostureWheel({ref,robot,time,anchor}:{ref:Ref<PostureWheelInput>;robot:Robot;time:number;anchor?:ReturnType<typeof touchWheelBounds>}){
  const dial=useRef<SVGSVGElement>(null),cursor=useRef<SVGGElement>(null);
  const [hover,setHover]=useState<Sector|null>(null);
  // Keep the pointer in SVG units and read the last motion synchronously on release,
  // including a flick that ends before React has painted its highlight.
  useImperativeHandle(ref,()=>{
    let x=0,y=0,pick:Sector|null=null;
    return {
      get selection(){return pick;},
      move(event,locked){
        if(anchor){
          const scale=480/anchor.style.width;
          x=(event.clientX-anchor.x)*scale;
          y=(event.clientY-anchor.y)*scale;
        }else{
          const bounds=dial.current?.getBoundingClientRect();
          if(!bounds?.width)return;
          const scale=480/bounds.width;
          x=locked?x+event.movementX*scale:(event.clientX-bounds.left)*scale-240;
          y=locked?y+event.movementY*scale:(event.clientY-bounds.top)*scale-240;
        }
        const distance=Math.hypot(x,y);
        if(distance>230){x*=230/distance;y*=230/distance;}
        cursor.current?.setAttribute('transform',`translate(${x} ${y})`);
        const next=nearestPosture(x,y,!!anchor);
        if(next!==pick){pick=next;setHover(next);}
      },
    };
  },[anchor]);

  const current=robot.posture??'move';
  const {cooldown}=postureWindow(robot,current,time);
  const exhausted=hover?.boost&&postureWindow(robot,hover.id,time).enhancedLeft===0;
  const hint=cooldown>0?`冷却 ${cooldown.toFixed(1)} s`:exhausted?'强化已用尽'
    :anchor?(hover?'松手确认':'松手取消'):hover?`松开 ${keyLabel('KeyY')} 确认`:'移动鼠标选择';
  return <div className={'posture-wheel'+(anchor?' touch-wheel':'')} style={anchor?.style} role="dialog" aria-label="更换哨兵姿态">
    <svg ref={dial} viewBox="-240 -240 480 480" textAnchor="middle" role="listbox" aria-label={anchor?'滑动选择姿态，松手确认，滑回中心取消':`松开 ${keyLabel('KeyY')} 选择姿态，移回中心取消`}>
      {sectors.map(s=>{
        const {cooldown,enhancedLeft,decayed}=postureWindow(robot,s.id,time);
        const disabled=cooldown>0||s.boost&&enhancedLeft===0;
        const active=current===s.id&&!!robot.posture_enhanced===s.boost;
        return <g key={s.angle} role="option" aria-label={s.label} aria-selected={hover===s} aria-current={active}
          aria-disabled={disabled} className={s.boost?'boost':''}>
          <g transform={`rotate(${s.angle})`}>
            <path className="sector" d="M76 -42 L195 -111 A224 224 0 0 1 195 111 L76 42 A87 87 0 0 0 76 -42Z"/>
            <path className="edge" d="M200 -113 A230 230 0 0 1 200 113"/>
            {active&&<path className="mark" d="M213 -8 L205 0 L213 8Z"/>}
          </g>
          <g transform={`translate(${s.x*150} ${s.y*150})`}>
            {!s.boost&&<s.Icon x={-13} y={-40} size={26} aria-hidden="true"/>}
            <text className="name" y={s.boost?-15:10}>{s.label}</text>
            <text y={s.boost?8:33}>{s.boost?s.enhanced:decayed?s.decayed:s.normal}</text>
            {s.boost&&<text className="time" y={32}>{enhancedLeft?`剩 ${enhancedLeft.toFixed(1)} s`:'已用尽'}</text>}
          </g>
        </g>;
      })}
      <circle className="hub" r={hubRadius}/>
      <text y="-36">当前 · {robot.posture_enhanced?'强化':''}{POSTURE_NAMES[current]}</text>
      {anchor?<text className="name" y="9">{hover?.label??'滑动选择'}</text>:<circle className="neutral" r={centerRadius}/>}
      <text className="hint" y="48">{hint}</text>
      {!anchor&&<g ref={cursor} className="pointer" aria-hidden="true">
        <circle r="6"/><circle r="2"/>
      </g>}
    </svg>
  </div>;
}
