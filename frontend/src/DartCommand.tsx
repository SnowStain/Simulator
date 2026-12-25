import {useEffect,useRef,useState} from 'react';
import {X} from 'lucide-react';
import type {Frame,MatchEvent,TeamId} from './types';
import {dartTargets,type DartAction,type DartTarget} from './dartScene';
import {orderReceipt,postOrder} from './sentryOrders';

const phases={closed:'已关闭',opening:'开启中',open:'完全开启',closing:'关闭中',cooldown:'冷却中',disabled:'已停用'};
type Props={matchId:string;frame:Frame;events:MatchEvent[];paused:boolean;piloting:boolean;
  station:{envelope:import('./sentryOrders').CommandEnvelope;team:TeamId;open:boolean;toggle:()=>void}};

export function DartCommander({matchId,frame,events,paused,piloting,station}:Props){
  const {team}=station;
  const [target,setTarget]=useState<DartTarget>('outpost');
  const [message,setMessage]=useState('');
  const [pending,setPending]=useState<{id:string;start:number}|null>(null);
  const last=useRef(0);
  const d=frame.darts![team];
  const active=d.phase==='open';
  const openable=d.phase==='closed'&&d.credits>0&&d.remaining>0;
  const locked=!!pending||paused||piloting;
  const untilCredit=d.credits===0&&frame.time<240&&d.phase==='closed'&&d.remaining>0
    ?Math.ceil((frame.time<30?30:240)-frame.time):0;
  useEffect(()=>{
    if(!pending)return;
    const e=orderReceipt(events,pending.start,pending.id);
    if(e){setPending(null);setMessage(e.type==='commander_refused'?e.reason||'指令被拒绝':'已执行');}
  },[pending,events,frame.tick]);
  useEffect(()=>{
    for(let i=events.length-1;i>=last.current;i--){
      const e=events[i];
      if(e.team===team&&(e.type==='dart_hit'||e.type==='dart_miss')){
        setMessage(e.type==='dart_hit'?'命中 · 扣除 '+e.damage+' HP':'未命中 · '+e.reason);
        break;
      }
    }
    last.current=events.length;
  },[events,frame.tick,team]);
  async function send(action:DartAction){
    if(locked)return;
    const id=crypto.getRandomValues(new Uint32Array(4)).join('-');
    setPending({id,start:events.length});setMessage('等待裁判结算');
    try{
      const reply=await postOrder({match_id:matchId,team,slot:8,request_id:id,action},station.envelope);
      if(reply.error||reply.result){
        setPending(null);setMessage(reply.error||reply.result?.reason||'已执行');
      }
    }catch{setPending(null);setMessage('回执未收到，请核对余弹与闸门状态');}
  }
  const ready=!locked&&openable;
  useEffect(()=>{
    function key(e:KeyboardEvent){
      if(e.code!=='KeyL'||e.altKey||e.ctrlKey||e.metaKey||e.repeat||
        (e.target as HTMLElement)?.closest?.('input,textarea,select,[contenteditable="true"]'))return;
      e.preventDefault();
      if(ready)void send({dart_open:target});
    }
    window.addEventListener('keydown',key,true);
    return ()=>window.removeEventListener('keydown',key,true);
  });

  const shown=d.phase==='closed'?target:d.target;
  const guided=shown==='random_moving'||shown==='terminal_moving';
  const timer=d.phase_left>0?` ${Math.ceil(d.phase_left)}s`:untilCredit?` ${untilCredit}s`:'';
  return <>
    <button aria-pressed={station.open} onClick={station.toggle}><kbd>I</kbd>{dartTargets[shown]}</button>
    <button disabled={!ready} onClick={()=>void send({dart_open:target})}><kbd>L</kbd>{d.phase==='closed'?'开舱 ×'+d.credits:phases[d.phase]}{timer}</button>
    {active&&<button className="command-fire" disabled={locked||!d.remaining} onClick={()=>void send({dart_fire:true})}>发射飞镖 · {d.remaining}</button>}
    {station.open&&<section className="command-darts" role="dialog" aria-label="飞镖目标">
      <div><b>飞镖目标 · {guided?'高抛制导':'高抛'}</b><button onClick={station.toggle} aria-label="关闭飞镖面板"><X size={14}/></button></div>
      <p>{phases[d.phase]}{timer} · 余 {d.remaining} 枚 · 在途 {d.flights.length} · 命中 {d.hits}</p>
      <progress aria-label="舱门开度" max={1} value={d.gate}/>
      {Object.entries(dartTargets).map(([id,label])=><button key={id} aria-pressed={shown===id}
        disabled={locked||!d.remaining||(d.phase!=='closed'&&(!d.can_switch||id==='outpost'))}
        onClick={()=>{
          const choice=id as DartTarget;
          setTarget(choice);
          if(d.can_switch)void send({dart_switch:choice});
        }}>{label}{d.can_switch&&id!=='outpost'?' · 切换':''}</button>)}
      <p>{d.can_switch?'已命中前哨站，点击基地目标可切换一次。':d.phase==='closed'?'选定目标后按 L 开舱。第 30 秒和第 240 秒各获得一次机会。':'全开后可手动发射 30 秒。命中前哨站后可切换一次基地目标。'}</p>
      {d.window>0&&<p>检测剩余 {d.window.toFixed(1)} s · {d.blocked_until>frame.time?'暂不检测':d.settled?'已静止':'移动中'}</p>}
      <small role="status">{paused?'比赛已暂停':message}</small>
    </section>}
  </>;
}
