import {useId,useLayoutEffect,useMemo,useRef} from 'react';
import type {HangarGimbal} from './commandView';
import {DartCamera} from './dartCamera';
import {dartTargets,isGuidedDart,type DartState} from './dartScene';
import type {TeamId} from './types';
import './dartMonitor.css';

type Flight=DartState['flights'][number];
function Lens({camera,flight,time,filter}:{camera:DartCamera;flight:Flight;time:number;filter:string}){
  const canvas=useRef<HTMLCanvasElement>(null);
  const target=useRef<HTMLDivElement>(null),pitch=useRef<HTMLOutputElement>(null),heading=useRef<HTMLOutputElement>(null);
  const dart=useRef<SVGPathElement>(null),pointer=useRef<SVGPathElement>(null);
  // Update with the captured image, including intermediate render frames
  // between snapshots. Keep the detection box outside the optical filter.
  useLayoutEffect(()=>camera.connect(flight.fired,canvas.current!,filter,(elevation,bearing,mark)=>{
    dart.current!.setAttribute('transform',`rotate(${-elevation})`);
    pointer.current!.setAttribute('transform',`rotate(${bearing})`);
    pitch.current!.value=elevation.toFixed(1)+'°';
    heading.current!.value=(Math.round(bearing*10)%3600/10).toFixed(1)+'°';
    const box=target.current!;
    box.hidden=!mark;
    if(mark){
      box.style.left=mark.x*100+'%';
      box.style.top=mark.y*100+'%';
      box.style.width=mark.width*100+'%';
      box.style.height=mark.height*100+'%';
    }
  }),[camera,flight.fired,filter]);
  return <figure>
    <canvas ref={canvas} width={640} height={400} aria-label="制导飞镖第一视角"/>
    <i aria-hidden="true"/>
    <div ref={target} className="dart-target" aria-label="飞镖装甲模块识别框" hidden/>
    <div className="dart-attitude">
      <div>
        <svg viewBox="-24 -24 48 48" aria-hidden="true">
          <circle r="22"/>
          <path d="M-23 0H23M0-22v4M0 22v-4M15-15l-2 2M15 15l-2-2"/>
          <path ref={dart} fill="currentColor" d="M19 0 9-2.6H-7L-15-7H-18L-16 0-18 7H-15L-7 2.6H9Z"/>
        </svg>
        <div>俯仰<output ref={pitch} aria-label="俯仰角"/></div>
      </div>
      <div>
        <div>航向<output ref={heading} aria-label="航向角"/></div>
        <svg viewBox="-24 -24 48 48" aria-hidden="true">
          <circle r="22"/>
          <path d="M-22 0h5M22 0h-5M0-22v5M0 22v-5M15-15l-2 2M15 15l-2-2M-15-15l2 2M-15 15l2-2"/>
          <path ref={pointer} fill="currentColor" d="M16 0-11-9-6 0-11 9Z"/>
        </svg>
      </div>
    </div>
    <figcaption>{dartTargets[flight.target]}<time>{Math.max(0,flight.due-time).toFixed(2)} s</time></figcaption>
  </figure>;
}

export function DartMonitor({gimbal,team,flights,time}:{
  gimbal:HangarGimbal;team:TeamId;flights:Flight[];time:number;
}){
  const camera=useMemo(()=>new DartCamera(team),[team]);
  const id=useId();
  useLayoutEffect(()=>{
    gimbal.dartCamera=camera;
    return ()=>{delete gimbal.dartCamera;};
  },[camera,gimbal]);
  const guided=flights.filter(f=>isGuidedDart(f.target));
  if(!guided.length)return null;
  return <aside className="command-dart-monitor" aria-label="飞镖末端图传">
    {/* Approximate the 520 nm filter on the rendered RGB image. Require green
        to exceed both red and blue, then bloom only that signal. A weak green
        exposure preserves a trace of the surrounding geometry. */}
    <svg width="0" height="0" aria-hidden="true">
      <defs><filter id={id} colorInterpolationFilters="sRGB" x="0" y="0" width="100%" height="100%">
        <feColorMatrix in="SourceGraphic" result="gr" values="0 0 0 0 0  -3 3 0 0 -.24  0 0 0 0 0  0 0 0 1 0"/>
        <feColorMatrix in="SourceGraphic" result="gb" values="0 0 0 0 0  0 3 -3 0 -.24  0 0 0 0 0  0 0 0 1 0"/>
        <feBlend in="gr" in2="gb" mode="darken" result="signal"/>
        {/* At the apex the 55 mm emitter spans only a few sensor pixels.
            Spread its visible return before downscaling simultaneous feeds. */}
        <feMorphology operator="dilate" radius="2"/>
        <feGaussianBlur stdDeviation="3" result="halo"/>
        <feComposite in="signal" in2="halo" operator="arithmetic" k2="1" k3="4" result="light"/>
        <feColorMatrix in="SourceGraphic" values="0 0 0 0 0  0 .12 0 0 0  0 0 0 0 0  0 0 0 1 0"/>
        <feBlend in2="light" mode="screen"/>
      </filter></defs>
    </svg>
    <header>飞镖末端图传<span>520 nm</span></header>
    <div>{guided.map(f=><Lens key={f.fired} camera={camera} flight={f} time={time} filter={'url(#'+id+')'}/>)}</div>
  </aside>;
}
