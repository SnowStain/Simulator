import {useEffect,useLayoutEffect,useRef,useState} from 'react';
import {ChevronRight,Coins,Eye,Grid2X2,Map,Maximize2,Menu,Pause,Radio,RadioTower,Rocket,ShieldCheck,Swords,Video,X} from 'lucide-react';
import {touch} from './mobile/device';
import {LookPad,Hold} from './mobile/TouchControls';
import {clock} from './media';
import {SentryCommander} from './SentryCommand';
import {DartCommander} from './DartCommand';
import {ControlScore} from './ControlScore';
import {DartMonitor} from './DartMonitor';
import {dartLoad} from './dartScene';
import {VideoInterruption,PITCH_SENSITIVITY,YAW_SENSITIVITY} from './pilot';
import {commandChannels,cycleSide,sideNames,sideAngles,mastAngles,fleetDown,type HangarGimbal,type StationCamera} from './commandView';
import {mapRobots} from './MiniMap';
import {type Tactic,type FleetOrder,mapPoint,orderReceipt,postOrder} from './sentryOrders';
import type {Drone,FlightTask,Frame,MatchEvent,Robot} from './types';
import './commanderStation.css';

const icons={attack:Swords,scout:Eye,intercept:ShieldCheck};
type Panel='orders'|'sentry'|'dart';
const tactics=[
  ['auto','自动','根据敌情分配守点、换防和包夹'],
  ['guard','固守','增派一车协防己方前哨站'],
  ['push','抢点','集中步兵争夺敌方前哨站'],
  ['pincer','包夹','提前分路，夹击同一目标'],
] as const;
const modes=[['attack','进攻','分散接近建筑，识别装甲后俯冲撞击'],['scout','侦察','分散巡视敌方半场'],['intercept','反导','提前布防，撞上飞镖有 50% 概率报废']] as const;
type Props={
  guide?:boolean;
  feedback?:Pick<import('./media').SoulAudio,'ui'>;
  gimbal:HangarGimbal;mouseScale:number;
  frame:Frame;hangar:Robot;matchId:string;events:MatchEvent[];paused:boolean;
  envelope:import('./sentryOrders').CommandEnvelope;onPause:()=>void;onFullscreen:()=>void;
};
const taskLabel=(d:Drone)=>d.state==='disabled'?'停用':modes.find(([mode])=>mode===d.assignment)?.[1]??'待命';
const states={flying:'飞行中',docked:'在库',down:'坠地',disabled:'损毁'};
const phases:Record<string,string>={dispatch:'下发',launch:'起飞',position:'定位',wait:'等待',recognize:'识别',recover:'恢复',return:'返航',align:'对准',descend:'下降',charge:'充电'};
function droneStatus(drone:Drone,now:number,model?:number){
  if(drone.state==='disabled')return drone.grounded===false?'失控坠落':'已报废';
  if(drone.state==='docked'&&drone.lift_drop_m!=null){
    if(drone.flight_phase==='queued')return '排队中';
    if(model!==2764){
      if(drone.flight_phase==='dispatch')return drone.lift_drop_m>.0001?'升台中':'待起飞';
      if(drone.lift_drop_m<.1079)return '收机中';
    }else{
    if(drone.flight_phase==='dispatch')return (drone.deck_time??0)<1.8?'展开中':(drone.deck_time??0)<2?'锁止中':drone.lift_drop_m<.09399?'撒放中':'待起飞';
    if(drone.lift_drop_m<.09399)return (drone.grip??1)<1?'夹紧中':'回拉中';
    }
  }
  const phase=drone.flight_phase&&phases[drone.flight_phase];
  const left=Math.ceil((drone.phase_until??0)-now);
  if(phase&&left>0)return `${phase} ${left}s`;
  if(drone.flight_phase==='descend')return '落位中';
  if(drone.state==='flying'&&drone.land_at&&drone.land_at>now)return `在空 ${Math.ceil(drone.land_at-now)}s`;
  return states[drone.state];
}

// The station stays mounted while its camera and panels change. Remember only
// a lock initiated by the player, so browsing the controls never grabs the mouse.
function useGimbalPointer(active:boolean){
  const surface=useRef<HTMLDivElement>(null);
  const enabled=useRef(false),wanted=useRef(false),pending=useRef(false);
  const [locked,setLocked]=useState(false);
  const [denied,setDenied]=useState(false);

  function request(){
    const node=surface.current;
    if(!node||!enabled.current||document.hidden||pending.current||document.pointerLockElement)return;
    wanted.current=true;
    pending.current=true;
    const fail=()=>{
      pending.current=false;
      if(enabled.current&&document.pointerLockElement!==node){
        wanted.current=false;
        setDenied(true);
      }
    };
    try{
      node.requestPointerLock()?.then(()=>{
        if((!enabled.current||!node.isConnected)&&document.pointerLockElement===node)document.exitPointerLock();
      },fail);
    }catch{fail();}
  }

  useLayoutEffect(()=>{
    const node=surface.current!;
    function changed(){
      const own=document.pointerLockElement===node;
      pending.current=false;
      if(own&&!enabled.current){document.exitPointerLock();return;}
      if(own)setDenied(false);
      // Native Escape and focus loss must not trigger automatic re-locking.
      else if(enabled.current)wanted.current=false;
      setLocked(own);
    }
    function failed(){
      if(!pending.current)return;
      pending.current=false;
      if(enabled.current){wanted.current=false;setDenied(true);}
    }
    document.addEventListener('pointerlockchange',changed);
    document.addEventListener('pointerlockerror',failed);
    return ()=>{
      enabled.current=false;
      document.removeEventListener('pointerlockchange',changed);
      document.removeEventListener('pointerlockerror',failed);
      if(document.pointerLockElement===node)document.exitPointerLock();
    };
  },[]);
  useLayoutEffect(()=>{
    enabled.current=active;
    if(!active){
      if(document.pointerLockElement===surface.current)document.exitPointerLock();
      setLocked(false);
    }else if(wanted.current)request();
  },[active]);
  return {surface,request,locked,denied};
}

export function CommanderStation({gimbal,mouseScale,frame,hangar,matchId,events,paused,envelope,onPause,onFullscreen,feedback,guide}:Props){
  const {team}=hangar;
  const mast=hangar.model_slot===2764;
  const [panel,setPanel]=useState<Panel|null>(null);
  const [destination,setDestination]=useState<[number,number]>();
  const sentries=frame.robots.filter(r=>r.team===team&&r.role==='sentry');
  const d=frame.darts?.[team];
  const opponent=team==='red'?'blue':'red';
  const enemy=frame.darts?.[opponent];
  const [camera,setCamera]=useState(gimbal.mode);
  const returnView=useRef<StationCamera>('hangar');
  const [cyclingWall,setCyclingWall]=useState(false);
  const [side,setSide]=useState(gimbal.side??0);
  const [unit,setUnit]=useState(0);
  const aircraft=hangar.drones??[];
  const available=aircraft.filter(d=>d.state!=='disabled'&&d.battery_wh>0);
  const selected=available.filter(d=>!unit||d.index===unit);
  const grouped=new Set(available.map(taskLabel));
  const fleetTask=grouped.size>1?'分组':available.length?taskLabel(available[0]):'停用';
  useLayoutEffect(()=>{gimbal.team=team;},[team,gimbal]);
  const lost=fleetDown(hangar);
  const map=camera==='map',wall=camera==='wall'&&!lost,deck=camera==='deck',base=!wall&&!map;
  const canWatch=!!d&&d.phase!=='disabled'&&!hangar.red_card;
  const launcher=camera==='launcher'&&canWatch;
  const load=launcher?dartLoad(d,frame.time):1;
  const stage=!launcher?'':d.phase==='closed'?'舱门已关闭':d.phase==='closing'?'正在关舱':
    d.phase==='cooldown'?'冷却中':!d.remaining?'余镖已用完':
    d.phase==='opening'?'正在开舱':load<.05?'已发射':load<.31?'发射块后退':
    load<.51?'装填架下降':load<.56?'发射块接镖':load<.71?'送镖上膛':load<.88?'装填架回升':
    load<1&&d.remaining>1?'备镖补位':'已上膛';
  const heading=useRef<SVGGElement|null>(null);
  const maxHP=hangar.model_slot?frame.robot_models?.[hangar.model_slot]?.drone?.impact_integrity:undefined;
  const capacity=useRef(0);
  capacity.current=Math.max(capacity.current,maxHP??0,...(hangar.drones??[]).map(d=>d.integrity));
  useEffect(()=>{
    if((camera==='wall'&&lost)||(camera==='launcher'&&!canWatch)){gimbal.mode='hangar';setCamera('hangar');}
  },[lost,camera,gimbal,canWatch]);
  useLayoutEffect(()=>{
    gimbal.indicator=heading.current;
    return ()=>{gimbal.indicator=null;};
  },[base,deck,launcher,gimbal,hangar.red_card]);
  const [tactic,setTactic]=useState<Tactic>(()=>{
    for(let i=events.length-1;i>=0;i--){
      const e=events[i];
      if(e.team===team&&e.type==='commander_applied'&&e.kind==='tactic')
        return tactics.find(([mode])=>mode===e.mode)?.[0]??'auto';
    }
    return 'auto';
  });
  const [pending,setPending]=useState<{id:string;start:number}>();
  const [error,setError]=useState('');
  const [intercepted,setIntercepted]=useState({until:-1,text:""});
  useEffect(()=>{
    if(!pending)return;
    const receipt=orderReceipt(events,pending.start,pending.id);
    if(receipt){
      setPending(undefined);
      if(receipt.type==='commander_applied'&&receipt.kind==='tactic'){
        const applied=tactics.find(([mode])=>mode===receipt.mode);
        if(applied)setTactic(applied[0]);
      }
      if(receipt.type==='commander_refused')setError(receipt.reason||'切换失败');
    }
  },[events,frame.tick,pending]);
  const seen=useRef(events.length);
  useEffect(()=>{
    for(;seen.current<events.length;seen.current++){
      const e=events[seen.current];
      if(e.team===opponent&&e.type==='dart_miss'&&e.drone){
        const drone=hangar.drones?.find(d=>d.id===e.drone);
        setIntercepted({until:frame.time+4,text:'无人机已拦截飞镖'+
          (drone&&e.disabled!=null?' · '+drone.index+' 号机'+(e.disabled?'已报废':'恢复中'):'')});
      }
    }
  },[events,frame.tick,opponent]);
  const canAssign=!pending&&!paused&&!hangar.red_card&&selected.length>0;
  async function changeMode(drone_mode:FlightTask){
    if(!canAssign)return;
    const action=unit?{drone_order:{index:unit,mode:drone_mode}}:{drone_mode};
    return submitOrder(action);
  }
  async function submitOrder(action:FleetOrder['action']){
    if(pending||paused||hangar.red_card)return;
    const id=crypto.getRandomValues(new Uint32Array(4)).join('-');
    setPending({id,start:events.length});setError('');
    try{
      const reply=await postOrder({team,slot:hangar.slot,match_id:matchId,request_id:id,action},envelope);
      if(reply.error||reply.result){
        setPending(undefined);setError(reply.error||reply.result?.reason||'');
      }
    }catch{setPending(undefined);setError('未收到回执，请核对当前行为');}
  }
  const servoGoal=useRef<{yaw:number;pitch:number;side:number} | null>(null);
  useLayoutEffect(()=>{
    servoGoal.current=null;
    if(paused || camera!=='hangar')return;
    let last=performance.now(),frameId=0;
    const step=(now:number)=>{
      // SG90 Digital at 4.8 V, 60 degrees in 0.1 s on each axis.
      const travel=Math.PI/3*Math.min(.1,Math.max(0,(now-last)/1000))/.1;
      last=now;
      const goal=servoGoal.current;
      if(goal && goal.side===(gimbal.side??0)){
        for(const axis of ['yaw','pitch'] as const)
          gimbal[axis]+=Math.max(-travel,Math.min(travel,goal[axis]-gimbal[axis]));
      }
      frameId=requestAnimationFrame(step);
    };
    frameId=requestAnimationFrame(step);
    return ()=>cancelAnimationFrame(frameId);
  },[gimbal,side,paused,camera]);
  const turn=(x:number,y:number)=>{
    const home=mast?0:sideAngles(side).pan;
    const pose=servoGoal.current??gimbal;
    servoGoal.current={side,yaw:mast?pose.yaw+x:Math.max(-1.38-home,Math.min(1.38-home,pose.yaw+x)),
      pitch:Math.max(-1.18,Math.min(1.18,pose.pitch+y))};
  };
  const blind=(hangar.fpv_blocked_until??0)-frame.time;
  // Q/E is a continuous camera cycle. Never exit and request pointer lock
  // between adjacent views. A direct N shortcut still opens a cursor view.
  const pointer=useGimbalPointer((base||(wall&&cyclingWall))&&!paused&&!hangar.red_card&&panel!=='sentry');
  const canLook=base&&!deck&&!launcher&&!paused&&!hangar.red_card&&!panel;
  const nextSide=(step:number)=>setSide(cycleSide(gimbal,step));
  const quick=panel==='orders'||panel==='dart';
  const travel=useRef(0);
  const [focus,setFocus]=useState(0);
  const options=()=>Array.from(pointer.surface.current?.querySelectorAll<HTMLButtonElement>('[data-command]:enabled')??[]);
  function moveFocus(by:number){
    const items=options();
    if(!items.length)return;
    setFocus(i=>(i+by+items.length)%items.length);
  }
  useLayoutEffect(()=>{
    if(!quick)return;
    const items=options();
    const current=pointer.locked?items[Math.min(focus,items.length-1)]:undefined;
    const previous=pointer.surface.current?.querySelector('[data-command].is-current');
    if(previous!==current){
      previous?.classList.remove('is-current');
      current?.classList.add('is-current');
      current?.scrollIntoView({block:'nearest'});
    }
  });
  useLayoutEffect(()=>{
    const first=panel==='orders'?options().findIndex(item=>item.closest('.command-fleet')):
      panel==='dart'?options().findIndex(item=>item.getAttribute('aria-pressed')==='true'):0;
    setFocus(Math.max(0,first));travel.current=0;
  },[panel,unit]);
  function activate(trusted:boolean){
    const items=options();
    const item=items[Math.min(focus,items.length-1)];
    if(!item)return;
    // Pointer lock uses a programmatic click. Only its initiating gesture is audible.
    if(trusted&&item.dataset.sound!=='none')feedback?.ui(item.closest('.command-units,.command-darts .command-list')?'select':'confirm');
    item.click();
  }
  const close=()=>{setPanel(null);setDestination(undefined);};
  const toggle=(next:Panel)=>{setDestination(undefined);setPanel(panel===next?null:next);};
  const switchView=(view:StationCamera)=>{
    if((view==='wall'&&lost)||(view==='launcher'&&!canWatch))return;
    close();
    if(view==='launcher'){
      const active=gimbal.mode==='launcher';
      if(!active)returnView.current=gimbal.mode;
      const back=returnView.current;
      gimbal.mode=active?(back==='wall'&&lost?'hangar':back):'launcher';
    }else{
      setCyclingWall(false);
      gimbal.mode=gimbal.mode===view?'hangar':view;
    }
    setCamera(gimbal.mode);
  };
  function cycleView(step:number){
    const count=lost?3:4;
    const index=wall?3:side;
    const next=(index+step+count)%count;
    if(next!==3)setSide(cycleSide(gimbal,next-side));
    setCyclingWall(next===3);
    gimbal.mode=next===3?'wall':'hangar';
    setCamera(gimbal.mode);
  }
  const menu=()=>panel?close():toggle('orders');
  const chooseMode=(index:number)=>{
    if(!canAssign)return;
    void changeMode(index===3?'dock':modes[index][0]);
    if(!unit)close();
  };
  useLayoutEffect(()=>{
    function key(e:KeyboardEvent){
      if(e.ctrlKey||e.altKey||e.metaKey)return;
      if(canLook&&['ArrowUp','ArrowDown','ArrowLeft','ArrowRight'].includes(e.code)){
        turn(e.code==='ArrowLeft'?-.06:e.code==='ArrowRight'?.06:0,e.code==='ArrowUp'?.06:e.code==='ArrowDown'?-.06:0);
        e.preventDefault();return;
      }
      if(e.repeat)return;
      const play=(cue:'open'|'back'|'select'|'confirm')=>{if(e.isTrusted)feedback?.ui(cue);};
      if(e.code==='KeyP'||(e.code==='Escape'&&(panel||paused))){
        e.preventDefault();e.stopPropagation();
        play(paused||panel&&e.code==='Escape'?'back':'open');
        if(panel&&e.code==='Escape')close();else onPause();
        return;
      }
      if(paused)return;
      if((e.target as HTMLElement)?.closest?.('input,textarea,select,[contenteditable="true"]'))return;
      if(quick&&pointer.locked){
        if(e.code==='ArrowUp'||e.code==='ArrowDown'||e.code==='Enter'){
          e.preventDefault();e.stopPropagation();
          if(e.code==='Enter')activate(e.isTrusted);else moveFocus(e.code==='ArrowUp'?-1:1);
          return;
        }
      }
      if(panel==='orders'&&['ArrowLeft','ArrowRight','BracketLeft','BracketRight'].includes(e.code)){
        const ids=[0,...available.map(d=>d.index)],step=e.code.endsWith('Left')?-1:1;
        if(ids.length>1)play('select');
        setUnit(ids[(ids.indexOf(unit)+step+ids.length)%ids.length]);
        e.preventDefault();e.stopPropagation();return;
      }
      if(panel==='orders'&&['Digit1','Digit2','Digit3','Digit4'].includes(e.code)){
        if(canAssign&&(e.code!=='Digit4'||selected.some(d=>d.assignment&&d.assignment!=='dock')))play('confirm');
        e.preventDefault();e.stopPropagation();chooseMode(Number(e.code.slice(5))-1);return;
      }
      switch(e.code){
        case 'KeyV':if(e.isComposing)return;play(panel?'back':'open');menu();break;
        case 'KeyQ':if(mast)return;play('select');cycleView(-1);break;
        case 'KeyE':if(mast)return;play('select');cycleView(1);break;
        case 'KeyM':play('select');switchView('map');break;
        case 'KeyH':play('select');switchView('deck');break;
        case 'KeyK':if(!canWatch||e.isComposing)return;play('select');switchView('launcher');break;
        case 'BracketLeft':if(canLook&&!mast){play('select');nextSide(-1);}break;
        case 'BracketRight':if(canLook&&!mast){play('select');nextSide(1);}break;
        case 'KeyN':if(!lost)play('select');switchView('wall');break;
        case 'KeyJ':if(sentries.length){play(panel==='sentry'?'back':'open');toggle('sentry');}break;
        case 'KeyI':if(d){play(panel==='dart'?'back':'open');toggle('dart');}break;
        case 'KeyF':onFullscreen();break;
        default:return;
      }
      e.stopPropagation();
      e.preventDefault();
    }
    window.addEventListener('keydown',key,true);
    return ()=>window.removeEventListener('keydown',key,true);
  });
  const common={matchId,events,frame,paused,piloting:false};
  const {width,height}=frame.court;
  const position=(x:number,y:number)=>({left:x/width*100+'%',top:y/height*100+'%'});
  return <>
  {base&&!hangar.red_card&&blind>0&&<VideoInterruption title="图传中断" seconds={blind}/>}
  <div ref={pointer.surface} inert={paused} onPointerMove={e=>{
    if(document.pointerLockElement!==e.currentTarget||!document.hasFocus())return;
    if(canLook)turn(e.movementX*YAW_SENSITIVITY*mouseScale,-e.movementY*PITCH_SENSITIVITY*mouseScale);
    else if(quick){
      travel.current+=e.movementY;
      if(Math.abs(travel.current)>38){moveFocus(Math.sign(travel.current));travel.current=0;}
    }
  }} onContextMenu={e=>e.preventDefault()} onPointerDown={e=>{
    if(e.button===2){e.preventDefault();if(e.isTrusted)feedback?.ui(panel?'back':'open');menu();}
    else if(e.button===0&&quick&&document.pointerLockElement===e.currentTarget)activate(e.isTrusted);
  }} onWheel={e=>{
    if(quick&&pointer.locked&&e.deltaY)moveFocus(Math.sign(e.deltaY));
    else if(canLook&&!mast&&e.deltaY)nextSide(Math.sign(e.deltaY));
  }} className={`command-station ${team} ${base&&!hangar.red_card?'is-hangar':''} ${panel?'has-panel':''}`}>
    {!base&&<div className="command-view-title">
      <strong>{clock(frame.remaining)}</strong>
      {map?(sentries.length?'战术地图　点击指派哨兵':'战术地图'):touch?'无人机图传':mast?'无人机图传　·　N 返回云台':'无人机图传　·　Q / E 切换'}
      {!hangar.red_card&&<ControlScore frame={frame}/>}
    </div>}
    {!hangar.red_card&&(error||enemy?.flights.length||enemy?.phase==='opening'||intercepted.until>frame.time)?
      <div role="status" className="command-alert">{error||(enemy?.flights.length?'敌方飞镖来袭 · '+Math.max(0,enemy.flights[0].due-frame.time).toFixed(1)+' s':intercepted.until>frame.time?intercepted.text:'敌方正在开舱 · '+Math.ceil(enemy?.phase_left??0)+' s')}</div>:null}
    {hangar.red_card?<div className="command-block">红牌 · 图传断开</div>
      :map?<div className="command-field">
        <div className="command-map" aria-label="战术地图" style={{width:`min(100cqw, ${100*width/height}cqh)`,aspectRatio:`${width}/${height}`}}
          onClick={e=>{
            if(!sentries.length)return;
            setDestination(mapPoint(frame.court,e.currentTarget.getBoundingClientRect(),e.clientX,e.clientY));
            setPanel('sentry');
          }}>
          {mapRobots(frame,team,[]).filter(r=>r.alive||r.role==='aerial').map(r=>
            <b key={r.id} style={position(r.x,r.y)} className={r.team}>{r.slot}</b>)}
          {sentries.map(r=>r.commander_marker&&<i key={r.id} style={position(...r.commander_marker.point)} title="上次标记"/>)}
          {enemy?.flights.map((f,k)=><em key={k} className="command-incoming" style={position(f.position[0],f.position[1])}>◆</em>)}
          {destination&&<i className="pending" style={position(...destination)}/>}
        </div>
      </div>:launcher?<div className="command-launcher" role="region" aria-label="飞镖架近景">
        {!panel&&<div className="command-channel">
          <div><b>飞镖架</b>{d.gate<.5?'正面':'后侧'}</div>
          <div>{stage}{d.gate>0&&d.gate<1&&'　'+Math.round(d.gate*100)+'%'}</div>
          <progress aria-label="舱门开度" max={1} value={d.gate}/>
          <button onClick={()=>switchView('launcher')}><kbd>K</kbd>返回原视角</button>
        </div>}
      </div>:base?<div className="command-gimbal" role="region" aria-label="机库二轴云台"
        onClick={canLook&&!touch?pointer.request:undefined}>
        {touch&&canLook&&<LookPad look={(x,y)=>turn(x*YAW_SENSITIVITY*2.1*mouseScale,-y*PITCH_SENSITIVITY*2.1*mouseScale)}/>}
        {!touch&&canLook&&!pointer.locked&&<div className="command-grab" role="status">
          {pointer.denied?'点击重试锁定':'左键接管云台　·　右键指挥'}
        </div>}
        {!panel&&<div className="command-channel">
          <div><b>{deck?'H':mast?'360°':'0'+(side+1)}</b>{deck?'机库甲板':mast?'云隼云台':sideNames[side]}</div>
          <small>{deck?'H 返回云台':mast?(touch?'滑动转动云台':'鼠标 / 方向键转动云台'):'Q / E 切换　·　滚轮换侧'}</small>
        </div>}
        {!panel&&!deck&&<aside className="command-shortcuts" aria-label="指挥快捷键">
          <span><kbd>Tab</kbd>按住查看战况</span>
          <span><kbd>M</kbd>战术地图</span>{!lost&&<span><kbd>N</kbd>四分屏</span>}
          {!!sentries.length&&<span><kbd>J</kbd>哨兵指挥</span>}{d&&<span><kbd>I</kbd>飞镖控制</span>}
          {canWatch&&<span><kbd>K</kbd>飞镖架</span>}
        </aside>}
        <GimbalInstruments frame={frame} hangar={hangar} gimbal={gimbal} side={side} deck={deck}
          heading={heading} fleetTask={fleetTask} maxHP={capacity.current}/>
      </div>:<div className="command-grid">
        {commandChannels.map(index=>{
          const drone=hangar.drones?.find(item=>item.index===index);
          const offline=!drone||drone.state!=='flying'||drone.battery_wh<=0;
          return <div className={offline?'offline':''} key={index}>
            <b><em>0{index}</em> {drone?droneStatus(drone,frame.time,hangar.model_slot):'未部署'}</b>
            {offline?<span>{drone?.state==='docked'?taskLabel(drone)+' · 在库':'无图传'}</span>:<small>高度 {drone.z.toFixed(1)} m　{Math.hypot(drone.vx,drone.vy,drone.vz).toFixed(1)} m/s　HP {drone.integrity} / {capacity.current}　{drone.battery_wh.toFixed(2)} Wh</small>}
          </div>;
        })}
      </div>}
    {d&&d.phase!=='disabled'&&!hangar.red_card&&blind<=0&&
      <DartMonitor key={matchId} gimbal={gimbal} team={team} darts={d} events={events} time={frame.time}/>}
    {panel&&<div className="command-dismiss" onClick={close}/>}
    {touch&&!panel&&<div className="touch-top"><Hold label="战况" code="Tab"/>{mast?(!lost&&<Hold label={wall?"云台":"四分屏"} code="KeyN"/>):<Hold label="换侧" code="KeyE"/>}<Hold label="暂停" code="KeyP"/></div>}
    {!panel&&<button className="command-toggle" onClick={menu} aria-label="指挥菜单" aria-haspopup="dialog">
      <Menu size={16}/><span>指挥</span><kbd>V</kbd>
    </button>}
    {panel==='orders'&&<section className="command-drawer command-orders" role="dialog" aria-label="指挥菜单">
      <header><RadioTower size={19}/><b>指挥台</b><span><Coins size={14}/>{Math.floor(frame.teams[team].resources)}</span>
        <button data-sound="back" onClick={close} aria-label="关闭指挥菜单"><X size={17}/></button></header>
      <h3>机位选择<span>{touch?'点选机号':'← → 切换机号'}</span></h3>
      <div className="command-units" role="group" aria-label="机位选择">
        <button data-command aria-pressed={!unit} onClick={()=>setUnit(0)}>全队<small>{fleetTask}</small></button>
        {aircraft.map(d=><button key={d.index} data-command aria-label={d.index+' 号机'} disabled={!available.includes(d)}
          aria-pressed={unit===d.index} onClick={()=>setUnit(d.index)}>0{d.index}<small>{taskLabel(d)}</small></button>)}
      </div>
      <h3>{unit?unit+' 号机':'全队'}任务<span>{pending?'下发中':selected.some(d=>d.state==='docked')?unit?'单机出动':hangar.model_slot===2764?'就绪机同步起飞':'按序升台起飞':'空中切换'}</span></h3>
      <div className="command-fleet" role="group" aria-label="无人机行为">
        {modes.map(([mode,name,description],index)=>{
          const Icon=icons[mode];
          return <button key={mode} data-command title={description} aria-label={name}
            aria-pressed={!!selected.length&&selected.every(d=>d.assignment===mode)} disabled={!canAssign}
            onClick={()=>chooseMode(index)}><Icon size={18}/>{name}<kbd>{index+1}</kbd></button>;
        })}
      </div>
      <button className="command-recall" data-command disabled={!canAssign||!selected.some(d=>d.assignment&&d.assignment!=='dock')}
        onClick={()=>chooseMode(3)}>召回 / 取消出击<kbd>4</kbd></button>
      <h3>地面战术<span>{pending?'等待回执':'仅调度 AI 队友'}</span></h3>
      <div className="command-tactics" role="group" aria-label="地面战术">
        {tactics.map(([mode,label,title])=><button key={mode} data-command title={title}
          aria-pressed={tactic===mode} disabled={!!pending||paused||hangar.red_card}
          onClick={()=>void submitOrder({tactic:mode})}>{label}</button>)}
      </div>
      <h3>调度与视角</h3>
      <div className="command-list">
        {d&&<button data-command onClick={()=>toggle('dart')}><Rocket/>飞镖控制<span>余 {d.remaining} 枚</span><kbd>I</kbd><ChevronRight/></button>}
        <button data-command onClick={()=>toggle('sentry')} disabled={!sentries.length}><Radio/>哨兵指挥<span>{!sentries.length?'未部署':''}</span><kbd>J</kbd><ChevronRight/></button>
        <button data-command onClick={()=>switchView('hangar')} aria-pressed={base&&!deck&&!launcher}><Video/>机库云台<span/>{base&&!deck&&!launcher?'当前':''}</button>
        <button data-command onClick={()=>switchView('deck')} aria-pressed={deck}><Grid2X2/>甲板近景<span/><kbd>H</kbd></button>
        {canWatch&&<button data-command onClick={()=>switchView('launcher')} aria-pressed={launcher}><Video/>飞镖架近景<span>{launcher?'返回原视角':'后侧落镖'}</span><kbd>K</kbd></button>}
        <button data-command onClick={()=>switchView('map')} aria-pressed={map}><Map/>战术地图<span/><kbd>M</kbd></button>
        <button data-command onClick={()=>switchView('wall')} aria-pressed={wall} disabled={lost}><Grid2X2/>四分屏<span/><kbd>N</kbd></button>
      </div>
      <div className="command-system">
        <button data-command onClick={onFullscreen}><Maximize2 size={14}/>全屏<kbd>F</kbd></button>
        <button data-command onClick={onPause}><Pause size={14}/>暂停<kbd>P</kbd></button>
      </div>
      <footer>{touch?'点选机号和任务，点右上角关闭':pointer.locked?'滚轮选择　左键确认　V / 右键收起':'按快捷键或点击选择　·　V 收起'}</footer>
    </section>}
    {d&&!hangar.red_card&&<DartCommander {...common} guide={guide} feedback={feedback} station={{team,envelope,open:panel==='dart',
      focusTarget:setFocus,toggle:()=>toggle('dart'),locked:pointer.locked,back:()=>toggle('orders'),
      watching:launcher,watch:()=>switchView('launcher')}}/>}
    <SentryCommander {...common} station={{team,envelope,open:panel==='sentry',close,destination}}/>
  </div>
  </>;
}

export function GimbalInstruments({frame,hangar,gimbal,side,deck=false,heading,fleetTask,maxHP}:{
  frame:Frame;hangar:Robot;gimbal:HangarGimbal;side:number;deck?:boolean;heading?:React.RefObject<SVGGElement|null>;
  fleetTask?:string;maxHP:number;
}){
  return <>
        {!deck&&<div className="pilot-reticle">
          <svg className="pilot-heatring" viewBox="0 0 96 96" fill="none" aria-label="云台方向">
            <path d="M20 40V29H31 M65 29H76V40 M20 56V67H31 M65 67H76V56" stroke="white" strokeWidth="1.4"/>
            <path d="M35 48H43 M53 48H61 M48 39V43 M48 53V57" stroke="#ecfff9" strokeWidth="1.5"/>
            <circle cx="48" cy="48" r="1.8" fill="var(--signal)"/>
            <g ref={heading} transform={'rotate('+(-(hangar.model_slot===2764?mastAngles(gimbal):sideAngles(side,gimbal)).pan*180/Math.PI)+' 48 48)'}><path d="M43 12L48 6 53 12Z" fill="var(--signal)"/></g>
          </svg>
        </div>}
        <aside className="command-health" aria-label="无人机血量">
          <header><Radio size={15}/>无人机编队 <strong>{hangar.drones?.filter(d=>d.state==='flying').length} / {hangar.drones?.length} 在空</strong>
            <em>{fleetTask}</em></header>
          {hangar.drones?.map(drone=>{
            const index=drone.index;
            const hp=drone.state!=='disabled'?Math.max(0,drone.integrity):0;
            const fraction=hp/Math.max(.01,maxHP);
            return <div key={index} className={fraction<.3?'low':''}>
              <b>0{index}</b><small>{taskLabel(drone)}</small><span>{droneStatus(drone,frame.time,hangar.model_slot)}</span>
              <i><em style={{width:fraction*100+'%'}}/></i><strong>{hp} / {maxHP}</strong><small>{drone.battery_wh.toFixed(1)} Wh</small>
            </div>;
          })}
        </aside>
  </>;
}
