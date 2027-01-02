import {useEffect,useRef,useState,type RefObject} from 'react';
import type {CameraMode} from '../types';
import {Ghost,Orbit,Map,Focus,Eye,Users,Video,Pause,Play,Home,LogOut} from 'lucide-react';
import '../sentryPosture.css';
import './watchWheel.css';

const icons:Record<string,typeof Ghost>={'幽灵':Ghost,'环绕':Orbit,'俯视':Map,'跟随':Focus,'第一视角':Eye,'观战目标':Users,'机库云台':Video,'暂停':Pause,'继续比赛':Play,'返回首页':Home,'结束观战':LogOut};
function wedge(count:number){
  const half=Math.PI/count;
  const point=(r:number,sign:number)=>{
    const a=half-3/r;
    return [r*Math.cos(a),sign*r*Math.sin(a)].join(' ');
  };
  return {
    sector:`M${point(87,-1)} L${point(224,-1)} A224 224 0 0 1 ${point(224,1)} L${point(87,1)} A87 87 0 0 0 ${point(87,-1)}Z`,
    edge:`M${point(230,-1)} A230 230 0 0 1 ${point(230,1)}`
  };
}

type Item={label:string;current?:boolean;run:()=>void};
export type Action=Item|{label:string;options:Item[]};
export function WatchWheel({canvas,mode,actions}:{canvas:RefObject<HTMLCanvasElement|null>;mode:CameraMode;actions:Action[]}){
  const dial=useRef<SVGSVGElement>(null),cursor=useRef<SVGGElement>(null);
  const paths=wedge(actions.length);
  const current=actions.find(a=>'current' in a&&a.current);
  const latest=useRef(actions);
  latest.current=actions;
  const [pick,setPick]=useState<number|null>(null);
  const [panel,setPanel]=useState<number|null>(null);
  const dialog=useRef<HTMLDialogElement>(null);
  const group=panel===null?null:actions[panel];
  useEffect(()=>{
    if(group&&'options' in group)dialog.current?.showModal();
  },[panel]);
  useEffect(()=>{
    let timer=0,open=false,x=0,y=0,index=-1,block=false;
    const cancel=()=>{
      clearTimeout(timer);timer=0;open=false;setPick(null);
    };
    const lockChange=()=>{if(document.pointerLockElement!==canvas.current)cancel();};
    const down=(e:PointerEvent)=>{
      block=false;
      if(e.button!==0||e.pointerType==='touch'||e.target!==canvas.current||dialog.current?.open)return;
      x=y=0;index=-1;
      timer=window.setTimeout(()=>{timer=0;x=y=0;open=true;setPick(-1);},200);
    };
    const move=(e:MouseEvent)=>{
      if(!timer&&!open)return;
      if(!open){
        x+=e.movementX;y+=e.movementY;
        if(Math.hypot(x,y)>8)cancel();
        return;
      }
      e.stopImmediatePropagation();
      const width=dial.current?.getBoundingClientRect().width;
      if(!width)return;
      const scale=480/width;
      if(document.pointerLockElement===canvas.current){
        x+=e.movementX*scale;y+=e.movementY*scale;
      }else{
        const box=dial.current!.getBoundingClientRect();
        x=(e.clientX-box.left)*scale-240;y=(e.clientY-box.top)*scale-240;
      }
      const distance=Math.hypot(x,y);
      if(distance>230){x*=230/distance;y*=230/distance;}
      cursor.current?.setAttribute('transform',`translate(${x} ${y})`);
      const n=latest.current.length;
      index=distance<=20?-1:(Math.round(Math.atan2(x,-y)*n/(2*Math.PI))+n)%n;
      setPick(index);
    };
    const up=(e:PointerEvent)=>{
      if(e.button!==0)return;
      const action=open&&latest.current[index];
      block=open;cancel();
      if(!action)return;
      if('options' in action){
        if(document.pointerLockElement===canvas.current)document.exitPointerLock();
        setPanel(index);
      }else action.run();
    };
    const click=(e:MouseEvent)=>{
      if(block&&e.target===canvas.current){e.stopImmediatePropagation();e.preventDefault();}
      block=false;
    };
    const key=(e:KeyboardEvent)=>{if(e.code==='Escape')cancel();};
    const stream=typeof PointerEvent==='undefined'?'mousemove':'pointermove';
    window.addEventListener('pointerdown',down,true);
    window.addEventListener(stream,move,true);
    window.addEventListener('pointerup',up,true);
    window.addEventListener('pointercancel',cancel,true);
    window.addEventListener('click',click,true);
    window.addEventListener('blur',cancel);
    window.addEventListener('keydown',key,true);
    document.addEventListener('pointerlockchange',lockChange);
    return ()=>{
      clearTimeout(timer);
      window.removeEventListener('pointerdown',down,true);
      window.removeEventListener(stream,move,true);
      window.removeEventListener('pointerup',up,true);
      window.removeEventListener('pointercancel',cancel,true);
      window.removeEventListener('click',click,true);
      window.removeEventListener('blur',cancel);
      window.removeEventListener('keydown',key,true);
      document.removeEventListener('pointerlockchange',lockChange);
    };
  },[canvas]);
  return <>
    <div className="watch-hint">
      {mode==='ghost'&&<div className="ghost-guide">
        <span><b>点击画面</b> 鼠标转向</span><span><b>WASD</b> 穿行</span>
        <span><b>F / C</b> 升降</span><span><b>Shift</b> 加速</span>
        <span><b>R</b> 复位</span><span><b>Esc</b> 释放鼠标</span>
      </div>}
      <span><b>按住左键</b> 观战轮盘</span><span><b>Tab</b> 战况</span>
    </div>
    {pick!==null&&<div className="posture-wheel watch-wheel" role="dialog" aria-label="观战轮盘">
      <svg ref={dial} viewBox="-240 -240 480 480" textAnchor="middle" role="listbox" aria-label="松开左键确认，移回中心取消">
        {actions.map((a,i)=>{
          const angle=i*360/actions.length-90,rad=angle*Math.PI/180;
          const Icon=icons[a.label];
          return <g key={a.label} role="option" aria-label={a.label} aria-selected={pick===i} aria-current={a===current}>
            <g transform={`rotate(${angle})`}>
              <path className="sector" d={paths.sector}/>
              <path className="edge" d={paths.edge}/>
              {a===current&&<path className="mark" d="M213 -8 L205 0 L213 8Z"/>}
            </g>
            <g transform={`translate(${Math.cos(rad)*158} ${Math.sin(rad)*158})`}>
              {Icon&&<Icon x={-13} y={-29} size={26} aria-hidden="true"/>}
              <text className="name" y={21}>{a.label}</text>
            </g>
          </g>;
        })}
        <circle className="hub" r={82}/>
        <text y="-36">当前 · {current?.label}</text>
        <circle className="neutral" r={20}/>
        <text className="hint" y="48">{pick<0?'松开取消':'松开左键确认'}</text>
        <g ref={cursor} className="pointer" aria-hidden="true"><circle r="6"/><circle r="2"/></g>
      </svg>
    </div>}
    <dialog ref={dialog} className="watch-options" onClose={()=>setPanel(null)}>
      {group&&'options' in group&&<><h3>{group.label}</h3>
        {group.options.map((a,i)=><button key={i} aria-pressed={a.current} onClick={()=>{dialog.current?.close();a.run();}}>{a.label}</button>)}
        <button onClick={()=>dialog.current?.close()}>取消</button></>}
    </dialog>
  </>;
}
