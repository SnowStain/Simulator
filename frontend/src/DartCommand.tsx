import {useEffect,useRef,useState} from 'react';
import {Check,ChevronLeft,Rocket,Target,X} from 'lucide-react';
import type {Frame,MatchEvent,TeamId} from './types';
import {dartTargets,isGuidedDart,type DartAction,type DartTarget} from './dartScene';
import {orderReceipt,postOrder} from './sentryOrders';

const phases={closed:'已关闭',opening:'开启中',open:'完全开启',closing:'关闭中',cooldown:'冷却中',disabled:'已停用'};
type Props={matchId:string;frame:Frame;events:MatchEvent[];paused:boolean;piloting:boolean;
  station:{envelope:import('./sentryOrders').CommandEnvelope;team:TeamId;open:boolean;toggle:()=>void;locked:boolean;focusTarget:(i:number)=>void;back:()=>void}};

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
  useEffect(()=>{
    if(!message||pending)return;
    const clear=window.setTimeout(()=>setMessage(''),4000);
    return ()=>window.clearTimeout(clear);
  },[message,pending]);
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
  const shown=d.phase==='closed'?target:d.target;
  const guided=isGuidedDart(shown);
  const armed=active&&d.remaining>0;
  const ready=!locked&&(openable||armed);
  const choices=Object.entries(dartTargets) as [DartTarget,string][];
  const canSelect=(id:DartTarget)=>!locked&&d.remaining>0&&
    (d.phase==='closed'||(d.can_switch&&id!=='outpost'));
  function select(id:DartTarget){
    if(!canSelect(id))return;
    station.focusTarget(choices.filter(([key])=>canSelect(key)).findIndex(([key])=>key===id));
    setTarget(id);
    if(d.can_switch)void send({dart_switch:id});
  }
  function execute(){
    if(ready)void send(armed?{dart_fire:true}:{dart_open:target});
  }
  useEffect(()=>{
    function key(e:KeyboardEvent){
      if(e.altKey||e.ctrlKey||e.metaKey||e.repeat||paused||
        (e.target as HTMLElement)?.closest?.('input,textarea,select,[contenteditable="true"]'))return;
      if(e.code==='KeyL'){
        e.preventDefault();
        execute();
      }else if(station.open&&['Digit1','Digit2','Digit3','Digit4','Digit5'].includes(e.code)){
        e.preventDefault();
        select(choices[Number(e.code.slice(5))-1][0]);
      }
    }
    window.addEventListener('keydown',key,true);
    return ()=>window.removeEventListener('keydown',key,true);
  });
  const timer=d.phase_left>0?Math.ceil(d.phase_left)+'s':untilCredit?untilCredit+'s':'';
  const action=!d.remaining?'已用完':armed?'发射飞镖':openable?'开舱':untilCredit?'开舱倒计时':phases[d.phase];
  return <>
    <aside className={`pilot-readout command-ordnance ${armed?'armed':''}`} aria-label="飞镖状态">
      <div><Rocket size={16}/><b>{dartTargets[shown]}</b><kbd>I</kbd></div>
      <div className="command-rounds">
        {[0,1,2,3].map(i=><i key={i} className={i<d.remaining?'loaded':''}/>)}<span>{d.remaining} 枚</span>
      </div>
      <div><kbd>L</kbd>{action}<strong>{timer}</strong></div>
      {message&&<output>{message}</output>}
    </aside>
    {station.open&&<section className="command-drawer command-darts" role="dialog" aria-label="飞镖目标">
      <header>
        <button onClick={station.back} aria-label="返回指挥菜单"><ChevronLeft size={18}/></button>
        <b>飞镖控制</b><span>开舱机会 × {d.credits}</span>
        <button onClick={station.toggle} aria-label="关闭飞镖面板"><X size={17}/></button>
      </header>
      <div className="command-telemetry">
        <div>余弹<b>{d.remaining}</b></div><div>在途<b>{d.flights.length}</b></div>
        <div>命中<b>{d.hits}</b></div><div>舱门<b>{Math.round(d.gate*100)}%</b></div>
      </div>
      <progress aria-label="舱门开度" max={1} value={d.gate}/>
      <h3><Target size={14}/>选择目标<span>{guided?'高抛制导':'高抛'}</span></h3>
      <div className="command-list">
        {choices.map(([id,label],i)=><button key={id} data-command aria-label={label} aria-pressed={shown===id}
          disabled={!canSelect(id)} onClick={()=>select(id)}>
          <kbd>{i+1}</kbd>{label}<span/>{shown===id&&<Check size={16}/>}
        </button>)}
      </div>
      <p>{d.can_switch?'已命中前哨站，可改选一次基地目标。':guided?'制导飞镖到达最高点后自动显示末端图传。':
        d.phase==='closed'?'第 30 秒和第 240 秒各获得一次开舱机会。':'舱门全开后有 30 秒发射时间。'}</p>
      {d.window>0&&<p>检测剩余 {d.window.toFixed(1)} s · {d.blocked_until>frame.time?'暂不检测':d.settled?'已静止':'移动中'}</p>}
      <button data-command className={armed?'command-fire':'command-open'} disabled={!ready} onClick={execute}>
        <Rocket size={17}/>{action} {timer}<kbd>L</kbd>
      </button>
      <footer role="status">{paused?'比赛已暂停':message||(station.locked?'滚轮选择　左键确认　右键收起':'L 开舱　·　全开后按 L 发射')}</footer>
    </section>}
  </>;
}
