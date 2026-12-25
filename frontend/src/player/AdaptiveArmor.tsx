import {useEffect,useId,useRef,useState,type MouseEvent} from 'react';
import type {Frame,TeamId} from '../types';
import {radiusMM,selectPoint,unavailableReason,type ArmorSelection,type ArmorSide,type PointMM} from './armorState';
import './adaptiveArmor.css';

interface Props {
  frame:Frame;team:TeamId;slot:number;disabled:boolean;
  send:(selection:unknown)=>Promise<unknown>;
  onError:(message:string)=>void;
}

function Stats({side,title}:{side:ArmorSide;title:string}) {
  const percentage=side.shots ? (100*side.hits/side.shots).toFixed(1)+'%' : '—';
  return <div className="aa-stats">
    <span>{title}</span><strong>{percentage}</strong>
    <span>{side.hits} / {side.shots} 发</span>
    <span>σ {side.sigma_mm===null?'—':side.sigma_mm.toFixed(1)+' mm'}</span>
  </div>;
}

export function AdaptiveArmor({frame,team,slot,disabled,send,onError}:Props) {
  const data=frame.adaptive_armor;
  const [draft,setDraft]=useState<PointMM|null>(null);
  const [blocked,setBlocked]=useState(false);
  const [pending,setPending]=useState(false);
  const request=useRef(0);
  const grid=useId();
  const own=data?.teams[team];
  const unavailable=disabled||frame.status!=='running'||!data||data.pilot!==team;
  useEffect(()=>{
    function sync(){
      const locked=!!document.pointerLockElement||document.hidden||!document.hasFocus();
      setBlocked(locked);
      if(locked)setDraft(null);
    }
    function blur(){setBlocked(true);setDraft(null);}
    sync();
    document.addEventListener('pointerlockchange',sync);
    document.addEventListener('visibilitychange',sync);
    window.addEventListener('blur',blur);
    window.addEventListener('focus',sync);
    return ()=>{
      document.removeEventListener('pointerlockchange',sync);
      document.removeEventListener('visibilitychange',sync);
      window.removeEventListener('blur',blur);
      window.removeEventListener('focus',sync);
    };
  },[]);
  useEffect(()=>{
    setDraft(null);
    setPending(false);
    return ()=>{request.current++;};
  },[unavailable,team,slot,own?.used,own?.fraction===null]);
  if(!data||!own||data.pilot!==team||frame.season!=='2027')return null;
  const other=data.teams[team==='red'?'blue':'red'];
  const [w,h]=data.size_mm;
  const reason=unavailableReason(own,other);
  const active=own.center_mm!==null&&own.fraction!==null;
  const center=draft??own.center_mm;
  const radius=own.fraction===null?null:radiusMM(data.size_mm,own.fraction);
  const editable=!unavailable&&!blocked&&!pending&&own.available>0&&!reason;
  const incoming=own.incoming;
  const sameSize=incoming?.armor.size_mm[0]===w&&incoming.armor.size_mm[1]===h;
  const target=incoming?.kind==='hit'?incoming.robot:incoming?.kind==='outpost_hit'?'前哨站':'基地';
  function pick(e:MouseEvent<SVGSVGElement>){
    if(!editable||document.pointerLockElement||!document.hasFocus())return;
    const transform=e.currentTarget.getScreenCTM();
    if(!transform)return;
    const p=new DOMPoint(e.clientX,e.clientY).matrixTransform(transform.inverse());
    setDraft(selectPoint(p.x,p.y,[w,h]));
  }
  async function submit(){
    if(!editable||!draft||!own||document.pointerLockElement||!document.hasFocus())return;
    const selection:ArmorSelection={center_mm:draft,use:own.used+1};
    const token=++request.current;
    setPending(true);
    try {
      await send(selection);
      // A queued command is not an applied circle. Only the engine advances used.
    } catch(error) {
      if(token!==request.current)return;
      setPending(false);
      onError(error instanceof Error?error.message:'装甲指令发送失败');
    }
  }
  const wait=60-Math.floor(frame.time)%60;
  return <section className="aa-panel" aria-label="自适应装甲"
    onPointerDown={e=>e.stopPropagation()} onMouseDown={e=>e.stopPropagation()}
    onClick={e=>e.stopPropagation()} onWheel={e=>e.stopPropagation()}
    onKeyDown={e=>{if(e.key===' '||e.key==='Enter')e.stopPropagation();}}>
    <header><b>自适应装甲</b><span>{active?'加固生效':own.center_mm?'倍率暂停':'默认 ×1'}</span>
      <em>可用 <strong>{own.available}</strong> 次</em></header>
    <div className="aa-body">
      <svg viewBox={'0 0 '+w+' '+h} aria-label="点选全队装甲加固中心，左下角为原点"
          onClick={pick} data-enabled={editable}>
        <defs><pattern id={grid} width="10" height="10" patternUnits="userSpaceOnUse">
          <path d="M0 10V0H10" fill="none" stroke="#b8dcf4" opacity=".2" strokeWidth=".6"/>
        </pattern></defs>
        <rect width={w} height={h} fill={center&&radius!==null?'#482d22':'#162938'}/>
        <rect width={w} height={h} fill={'url(#'+grid+')'}/>
        <path d={'M0 '+h/2+'H'+w+'M'+w/2+' 0V'+h} stroke="#c7e7ed" strokeDasharray="2 3" opacity=".48"/>
        {center&&radius!==null&&<g transform={'translate('+center[0]+' '+(h-center[1])+')'}>
          <circle r={radius} fill="#1c869b" fillOpacity=".62" stroke="#83f2ff" strokeWidth="1.2"
              strokeDasharray={draft?'4 2':undefined}/>
          <path d="M-6 0H6M0 -6V6" stroke="#fff"/>
        </g>}
        {sameSize&&<circle cx={incoming.armor.point_mm[0]} cy={h-incoming.armor.point_mm[1]}
            r="2.8" fill="#ffbf38" stroke="#231d17" strokeWidth="1"/>}
      </svg>
      <div className="aa-details">
        <div>{draft?'预览圆心':'当前圆心'} <b>{center?center.join(', ')+' mm':'未选'}</b></div>
        <div>小装甲半径 <b>{radius===null?'—':radius.toFixed(1)+' mm'}</b></div>
        <div className="aa-legend"><b>圈内 ×0.5</b><b>圈外 ×1.5</b></div>
        <button type="button" disabled={!editable||!draft} onClick={submit}>
          {pending?'等待裁判确认':draft?'确认加固 · 消耗 1 次':'点选左侧装甲'}</button>
        <small>{wait<=frame.remaining?wait+' 秒后 +1 次':'本局不再增加次数'}</small>
      </div>
    </div>
    <div className="aa-caption">{w} × {h} mm · 左下角原点 · 同步己方机器人、前哨站和基地</div>
    {reason&&<p role="status">{reason}，保留机会{own.center_mm?'和圆心，暂按 ×1 结算':''}</p>}
    <Stats side={own} title="己方"/><Stats side={other} title="对方"/>
    <div className="aa-caption">命中 / 发射 · 各队每命中 10 发更新己方精度</div>
    {incoming&&<footer>最近受击　{target}　{incoming.armor.point_mm.map(Math.round).join(', ')} mm
      <strong>×{incoming.armor.multiplier}　−{incoming.damage} HP</strong></footer>}
  </section>;
}
