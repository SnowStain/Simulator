import {useEffect,useRef,useState} from 'react';
import {Radio,X} from 'lucide-react';
import type {Frame,MatchEvent,Robot,TeamId} from './types';
import {MiniMap} from './broadcast';
import {POSTURE_NAMES,PostureChoices} from './pilot';
import {ammoLimit,ammoPrices,disengageWait,type AmmoEconomy} from './pilotHud';
import {logisticsOf} from './logistics';
import {commandFee,makeOrder,mapPoint,orderReceipt,postOrder,quoteOrder,type SentryAction,type SentryOrder,type SentrySetup} from './sentryOrders';
import './sentryCommand.css';

const teamName=(team:TeamId)=>team==='red'?'红方':'蓝方';
const nameOf=(robot:Robot)=>`${teamName(robot.team)} ${robot.slot} 号`;
const pages=['标记','购弹','回血','复活','姿态'] as const;
type Page=typeof pages[number];

export function SentrySettings({value,disabled,onChange}:{value:SentrySetup;disabled:boolean;onChange:(next:SentrySetup)=>void}){
  return <section className="sentry-setup" aria-label="哨兵赛前设置">
    <h3>哨兵操作方式</h3>
    {(['red','blue'] as const).map(team=>{
      const side=value[team],name=teamName(team);
      return <div className={`sentry-team ${team}`} key={team}>
        <b>{name}</b>
        <select aria-label={`${name}哨兵操作方式`} disabled={disabled} value={side.mode}
          onChange={e=>onChange({...value,[team]:{...side,mode:e.target.value}})}>
          <option value="automatic">自动 · 指挥费 50</option>
          <option value="semi_automatic">半自动 · 免指挥费</option>
        </select>
        <label><input type="checkbox" aria-label={`${name}哨兵手动确认复活`} disabled={disabled} checked={side.manual}
          onChange={e=>onChange({...value,[team]:{...side,manual:e.target.checked}})}/>读条结束后手动确认复活</label>
      </div>;
    })}
    <small>仅指挥手成功干预时收取指挥费。策略自主操作与调试接管免指挥费，兑换另计。</small>
  </section>;
}

type ComposeProps={destination?:[number,number];frame:Frame;robot:Robot;economy:Record<string,AmmoEconomy>|null;paused:boolean;waiting:boolean;
  send:(action:SentryAction,description:string)=>void};
export function SentryForm({frame,robot,economy,paused,waiting,send,destination}:ComposeProps){
  const [page,setPage]=useState<Page>(destination||robot.alive?'标记':'复活');
  const [point,setPoint]=useState<[string,string]>(destination?[String(destination[0]),String(destination[1])]:['','']);
  const [remote,setRemote]=useState(false),[batches,setBatches]=useState('1');
  const [instant,setInstant]=useState(!robot.sentry_manual_confirmation);
  const [stance,setStance]=useState<Extract<SentryAction,{posture:string}>>();
  const mode=robot.sentry_mode??'automatic',team=frame.teams[robot.team];
  const prices=ammoPrices(economy,'2027','17mm'),price=remote?prices.remote:prices.local;
  const max=ammoLimit(price,team.purchased_17??0,team.resources-commandFee(mode),true);
  const x=point[0]===''?NaN:Number(point[0]),y=point[1]===''?NaN:Number(point[1]);
  const action:SentryAction=page==='标记'?{marker:[x,y]}
    :page==='购弹'?{buy_ammo:{remote,amount:Number(batches)*price.batch}}
    :page==='回血'?{remote_heal:true}
    :page==='复活'?(instant?{revive:true}:{confirm_revive:true})
    :stance??{posture:robot.posture??'move',posture_enhanced:!!robot.posture_enhanced};
  const bill=quoteOrder(frame,robot,mode,action,prices);
  const reason=paused?'比赛暂停，恢复比赛后可下达指令。':bill.reason;
  const title=page==='购弹'?`${remote?'远程':'本地'}购弹 ${Number(batches)*price.batch} 发`
    :page==='复活'?(instant?'立即复活':'确认复活')
    :page==='姿态'&&stance?`${stance.posture_enhanced?'强化':''}${POSTURE_NAMES[stance.posture]}姿态`
    :page==='标记'?'前往标记点':'远程回血';
  const marked=robot.commander_marker;
  const wait=disengageWait(frame,robot);
  const delivery=(due:number)=>Math.max(0,due-frame.time).toFixed(1)+' 秒';
  return <>
    <div className="sentry-summary">
      <b>{mode==='automatic'?'自动':'半自动'} · {robot.alive?`HP ${Math.ceil(robot.hp)} · ${robot.ammo} 发`:'已阵亡'}</b>
      <span>队伍金币 {Math.floor(team.resources)}</span>
    </div>
    {robot.alive&&<div className="command-deliveries">
      <span>{wait>0?'脱战还需 '+wait.toFixed(1)+' 秒':'已脱战 · 可远程补给'}</span>
      {robot.pending_ammo?.map(([due,amount],k)=><b key={k}>{amount} 发 · {delivery(due)}后送达</b>)}
      {robot.pending_heal!=null&&<b>回血 · {delivery(robot.pending_heal)}后生效</b>}
    </div>}
    <div className="sentry-tabs" role="group" aria-label="指挥手操作">
      {pages.map(label=><button key={label} disabled={waiting} aria-pressed={page===label} onClick={()=>setPage(label)}>{label==='复活'&&!robot.alive?'买活':label}</button>)}
    </div>
    <section className="sentry-body" inert={waiting}>
      {page==='标记'&&<>
        <div className="sentry-map" onClick={e=>{
          const [mx,my]=mapPoint(frame.arena,e.currentTarget.getBoundingClientRect(),e.clientX,e.clientY);
          setPoint([String(mx),String(my)]);
        }}>
          <MiniMap frame={frame} selected={robot.id} team={robot.team} ghosts={[]}/>
          {x>=0&&y>=0&&<i style={{left:`${x/frame.arena.width*100}%`,top:`${y/frame.arena.height*100}%`}}/>}
        </div>
        <div className="sentry-row">
          <label>X 米<input type="number" min={0} max={frame.arena.width} step=".01" value={point[0]} onChange={e=>setPoint([e.target.value,point[1]])}/></label>
          <label>Y 米<input type="number" min={0} max={frame.arena.height} step=".01" value={point[1]} onChange={e=>setPoint([point[0],e.target.value])}/></label>
        </div>
        <p>点击地图或输入坐标。哨兵自动寻路，到达后恢复策略移动。</p>
        {marked&&<p>上次转发 ({marked.point[0].toFixed(2)}, {marked.point[1].toFixed(2)}) m · {marked.time.toFixed(1)} s</p>}
      </>}
      {page==='购弹'&&<>
        <div className="sentry-row">
          <label><input type="radio" name="sentry-supply" checked={!remote} onChange={()=>{setRemote(false);setBatches('1');}}/>本地购弹</label>
          <label><input type="radio" name="sentry-supply" checked={remote} onChange={()=>{setRemote(true);setBatches('1');}}/>远程购弹</label>
        </div>
        <div className="sentry-row">
          <label>批数<input type="number" min={1} step={1} max={Math.floor(max/price.batch)} value={batches} onChange={e=>setBatches(e.target.value)}/></label>
          <span>每批 {price.batch} 发 / {price.cost} 金币</span>
        </div>
        <p>本队已购 {team.purchased_17??0} / {price.cap} 发。扣除指挥费后可购 {max} 发。{remote?'下单后 6 秒送达。':''}</p>
      </>}
      {page==='回血'&&<p>脱战 6 秒后可下单。再过 6 秒按送达时的后勤系数恢复血量，当前为生命上限的 {Number((60*logisticsOf(frame,robot.team)).toFixed(2))}%。配送期间阵亡不退款。</p>}
      {page==='复活'&&<>
        <div className="sentry-row">
          <label><input type="radio" name="sentry-respawn" checked={!instant} onChange={()=>setInstant(false)}/>确认读条复活</label>
          <label><input type="radio" name="sentry-respawn" checked={instant} onChange={()=>setInstant(true)}/>买活 · 立即复活</label>
        </div>
        <p>{robot.sentry_manual_confirmation?'进度满后由策略自主确认，或由指挥手确认。':'进度满后自动复活。'}{!robot.alive&&`读条进度 ${Math.floor(robot.respawn_progress)} / ${Math.ceil(robot.respawn_required)}。`}</p>
      </>}
      {page==='姿态'&&<>
        <p>当前为{robot.posture_enhanced?'强化':''}{POSTURE_NAMES[robot.posture??'move']}姿态。选择后点击下方按钮发送。</p>
        <PostureChoices robot={robot} time={frame.time} selected={stance} choose={(posture,enhanced)=>setStance({posture,posture_enhanced:enhanced})}/>
      </>}
    </section>
    <footer>
      <div className="sentry-bill"><span>指挥费 {bill.fee} + 兑换费 {bill.cost}</span><b>预计支出 {bill.total} 金币</b></div>
      {reason&&!waiting&&<p className="sentry-warn">{reason}</p>}
      <div className="sentry-submit">
        <span>{nameOf(robot)}哨兵</span>
        <button disabled={waiting||!!reason} onClick={()=>send(action,title)} >{waiting?'等待回执':page==='复活'&&instant?'确认买活':'下达指令'}</button>
      </div>
    </footer>
  </>;
}

type Pending={order:SentryOrder;firstEvent:number;label:string};
type CommandProps={matchId:string;frame:Frame;events:MatchEvent[];paused:boolean;piloting:boolean;
  station?:{envelope:import('./sentryOrders').CommandEnvelope;team:TeamId;open:boolean;close:()=>void;destination?:[number,number]}};

// The command path is independent of the debug player lease and the bot loop.
// One explicit submit creates one identifier. A lost HTTP reply may be retried
// with the original order while the websocket independently delivers the receipt.
export function SentryCommander({matchId,frame,events,paused,piloting,station}:CommandProps){
  const [selected,setSelected]=useState('');
  const [expanded,setOpen]=useState(false);
  const open=station?.open??expanded;
  const [economy,setEconomy]=useState<Record<string,AmmoEconomy>|null>(null);
  const [status,setStatus]=useState({text:'',error:false});
  const [waiting,setWaiting]=useState<Pending|null>(null),[sending,setSending]=useState(false);
  const current=useRef<Pending|null>(null),dialog=useRef<HTMLDialogElement>(null);
  const sentries=frame.robots.filter(r=>r.role==='sentry'&&(!station||r.team===station.team));
  const robot=sentries.find(r=>r.id===selected)??sentries[0];

  useEffect(()=>{
    if(!open||piloting||station)return;
    const panel=dialog.current;
    panel?.showModal();
    return ()=>panel?.close();
  },[open,piloting]);
  useEffect(()=>{
    if(!open||economy)return;
    const controller=new AbortController();
    fetch('/api/health',{signal:controller.signal}).then(r=>r.json()).then(value=>{
      if(value.economy)setEconomy(value.economy);
    }).catch(()=>undefined);
    return ()=>controller.abort();
  },[open,economy]);

  function settle(pending:Pending,event:MatchEvent){
    if(current.current!==pending||event.request_id!==pending.order.request_id)return;
    const error=event.type==='commander_refused';
    setStatus({error,text:`${pending.label} · ${error?event.reason||'指令被拒绝':'已执行'} · 指挥费 ${event.fee}，共支出 ${event.cost} 金币`});
    current.current=null;
    setWaiting(null);setSending(false);
  }
  useEffect(()=>{
    if(!waiting)return;
    const result=orderReceipt(events,waiting.firstEvent,waiting.order.request_id);
    if(result)settle(waiting,result);
  },[events,frame.tick,waiting]);

  async function submit(pending:Pending){
    if(sending||piloting||(current.current?current.current!==pending:paused))return;
    current.current=pending;
    setWaiting(pending);setSending(true);setStatus({text:pending.label+' · 提交中',error:false});
    try{
      const reply=await postOrder(pending.order,station?.envelope);
      if(current.current!==pending)return;
      if(reply.error){
        if(!paused){current.current=null;setWaiting(null);}
        setSending(false);
        setStatus({text:reply.error,error:true});
        return;
      }
      if(reply.result)settle(pending,reply.result);
      else{
        setSending(false);
        setStatus({text:pending.label+' · 已入队，等待裁判结算',error:false});
      }
    }catch{
      if(current.current!==pending)return;
      setSending(false);
      setStatus({text:pending.label+' · 未收到回执，可重试同一指令。',error:true});
    }
  }
  if(!robot)return null;
  const receipt=status.text&&<small role="status" className={`sentry-receipt ${status.error?'error':''}`}>{status.text}</small>;
  return <section className={station?'command-sentry':'sentry-orders'}>
    {!station&&<>
    <button disabled={piloting} onClick={()=>setOpen(true)} aria-haspopup="dialog"><Radio size={15}/>哨兵指挥</button>
    <small>{piloting?'调试接管与指挥操作分开。请先退出驾驶。':'策略继续自主运行。自动哨兵每次有效干预加收 50 金币，半自动免指挥费。'}</small>
    {!open&&receipt}</>}
    {open&&!piloting&&<dialog open={station?true:undefined} ref={dialog} className="sentry-dialog" role="dialog" aria-label="哨兵指挥" onKeyDown={e=>e.stopPropagation()} onClose={()=>setOpen(false)}>
      <header>哨兵指挥
        <select className="sentry-select" aria-label="指挥目标" value={robot.id} disabled={!!waiting} onChange={e=>setSelected(e.target.value)}>
          {sentries.map(r=><option key={r.id} value={r.id}>{nameOf(r)} · {r.sentry_mode==='semi_automatic'?'半自动':'自动'}</option>)}
        </select>
        <button aria-label="关闭指挥面板" onClick={()=>station?station.close():dialog.current?.close()}><X size={15}/></button>
      </header>
      <SentryForm key={robot.id+String(station?.destination)} destination={station?.destination} frame={frame} robot={robot} economy={economy} paused={paused} waiting={!!waiting}
        send={(action,description)=>void submit({firstEvent:events.length,label:`${nameOf(robot)} · ${description}`,
          order:makeOrder(matchId,robot,action)})}/>
      {receipt}
      {waiting&&!sending&&<button onClick={()=>void submit(waiting)}>{status.error?'重试原指令':'查询回执'}</button>}
    </dialog>}
  </section>;
}
