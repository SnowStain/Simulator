import {useEffect,useLayoutEffect,useRef,useState,type CSSProperties} from 'react';
import {Maximize2,Radio} from 'lucide-react';
import {clock} from './media';
import {SentryCommander} from './SentryCommand';
import {DartCommander} from './DartCommand';
import {AimRing,VideoInterruption,PITCH_SENSITIVITY,YAW_SENSITIVITY} from './pilot';
import {commandChannels,commandStrip,fleetDown,type HangarGimbal,type StationCamera} from './commandView';
import {mapRobots} from './MiniMap';
import {mapPoint,orderReceipt,postOrder} from './sentryOrders';
import type {Drone,Frame,MatchEvent,Robot} from './types';
import './commanderStation.css';

const modes=[['attack','进攻','按原策略攻击敌方建筑'],['scout','侦察','分散巡视敌方半场'],['intercept','反导','预先布防，发现飞镖后迎击']] as const;
type Props={
  gimbal:HangarGimbal;
  frame:Frame;hangar:Robot;matchId:string;events:MatchEvent[];paused:boolean;
  envelope:import('./sentryOrders').CommandEnvelope;onPause:()=>void;onFullscreen:()=>void;
};
const states={flying:'飞行中',docked:'在库',down:'坠地',disabled:'损毁'};
const phases:Record<string,string>={dispatch:'下发',launch:'起飞',position:'定位',wait:'等待',recognize:'识别',recover:'恢复',return:'返航',align:'对准',descend:'下降',charge:'充电'};
function droneStatus(drone:Drone,now:number){
  const phase=drone.flight_phase&&phases[drone.flight_phase];
  const left=Math.ceil((drone.phase_until??0)-now);
  if(phase&&left>0)return `${phase} ${left}s`;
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

export function CommanderStation({gimbal,frame,hangar,matchId,events,paused,envelope,onPause,onFullscreen}:Props){
  const {team}=hangar;
  const [panel,setPanel]=useState<'sentry'|'dart'|null>(null);
  const [destination,setDestination]=useState<[number,number]>();
  const sentries=frame.robots.filter(r=>r.team===team&&r.role==='sentry');
  const d=frame.darts?.[team];
  const opponent=team==='red'?'blue':'red';
  const enemy=frame.darts?.[opponent];
  const [camera,setCamera]=useState(gimbal.mode);
  const lost=fleetDown(hangar);
  const map=camera==='map',wall=camera==='wall'&&!lost,base=!wall&&!map;
  const heading=useRef<SVGGElement|null>(null);
  const maxHP=hangar.model_slot?frame.robot_models?.[hangar.model_slot]?.drone?.impact_integrity:undefined;
  const capacity=useRef(0);
  capacity.current=Math.max(capacity.current,maxHP??0,...(hangar.drones??[]).map(d=>d.integrity));
  useEffect(()=>{
    if(camera==='wall'&&lost){gimbal.mode='hangar';setCamera('hangar');}
  },[lost,camera,gimbal]);
  useEffect(()=>{
    gimbal.indicator=heading.current;
    return ()=>{gimbal.indicator=null;};
  },[base,gimbal,hangar.red_card]);
  const [pending,setPending]=useState<{id:string;start:number}>();
  const [error,setError]=useState('');
  const [intercepted,setIntercepted]=useState(-1);
  useEffect(()=>{
    if(!pending)return;
    const receipt=orderReceipt(events,pending.start,pending.id);
    if(receipt){
      setPending(undefined);
      if(receipt.type==='commander_refused')setError(receipt.reason||'切换失败');
    }
  },[events,frame.tick,pending]);
  const seen=useRef(events.length);
  useEffect(()=>{
    for(;seen.current<events.length;seen.current++){
      const e=events[seen.current];
      if(e.team===opponent&&e.type==='dart_miss'&&e.drone)setIntercepted(frame.time+4);
    }
  },[events,frame.tick,opponent]);
  async function changeMode(drone_mode:NonNullable<Robot['drone_mode']>){
    if(pending||paused||drone_mode===hangar.drone_mode)return;
    const id=crypto.getRandomValues(new Uint32Array(4)).join('-');
    setPending({id,start:events.length});setError('');
    try{
      const reply=await postOrder({team,slot:hangar.slot,match_id:matchId,request_id:id,action:{drone_mode}},envelope);
      if(reply.error||reply.result){
        setPending(undefined);setError(reply.error||reply.result?.reason||'');
      }
    }catch{setPending(undefined);setError('未收到回执，请核对当前行为');}
  }
  const turn=(x:number,y:number)=>{
    gimbal.yaw+=x;
    gimbal.pitch=Math.max(-Math.PI/2,Math.min(Math.PI/2,gimbal.pitch+y));
  };
  const blind=Math.max(d?.blind_until??0,hangar.fpv_blocked_until??0)-frame.time;
  const canLook=base&&!paused&&!hangar.red_card&&!panel;
  const pointer=useGimbalPointer(canLook);
  const close=()=>{setPanel(null);setDestination(undefined);};
  const toggle=(next:'sentry'|'dart')=>{setDestination(undefined);setPanel(panel===next?null:next);};
  const switchView=(view:StationCamera)=>{
    if(view==='wall'&&lost)return;
    close();
    gimbal.mode=camera===view?'hangar':view;
    setCamera(gimbal.mode);
  };
  useEffect(()=>{
    function key(e:KeyboardEvent){
      if(e.ctrlKey||e.altKey||e.metaKey)return;
      if(canLook&&['ArrowUp','ArrowDown','ArrowLeft','ArrowRight'].includes(e.code)){
        turn(e.code==='ArrowLeft'?-.06:e.code==='ArrowRight'?.06:0,e.code==='ArrowUp'?.06:e.code==='ArrowDown'?-.06:0);
        e.preventDefault();return;
      }
      if(e.repeat)return;
      if(e.code==='Escape'||e.code==='KeyP'){
        e.preventDefault();e.stopPropagation();
        if(panel&&e.code==='Escape')close();else onPause();
        return;
      }
      if(paused)return;
      if(!panel&&(e.target as HTMLElement)?.closest?.('input,textarea,select,[contenteditable="true"]'))return;
      switch(e.code){
        case 'KeyM':switchView('map');break;
        case 'KeyN':switchView('wall');break;
        case 'KeyJ':if(sentries.length)toggle('sentry');break;
        case 'KeyI':if(d)toggle('dart');break;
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
  const {width,height}=frame.arena;
  const position=(x:number,y:number)=>({left:x/width*100+'%',top:y/height*100+'%'});
  return <>
  {base&&!hangar.red_card&&blind>0&&<VideoInterruption title="图传中断" seconds={blind}/>}
  <div ref={pointer.surface} inert={paused} onPointerMove={e=>{
    if(canLook&&document.pointerLockElement===e.currentTarget&&document.hasFocus())
      turn(e.movementX*YAW_SENSITIVITY,-e.movementY*PITCH_SENSITIVITY);
  }} className={`command-station ${team} ${base&&!hangar.red_card?'is-hangar':''}`} style={{'--strip':commandStrip+'px'} as CSSProperties}>
    <div className="command-bar">
      <b><Radio size={15}/>{team==='red'?'红':'蓝'}方指挥手</b>
      <strong>{clock(frame.duration-frame.time)}</strong>
      <div className="command-fleet" role="group" aria-label="无人机行为">
        {modes.map(([mode,name,description])=><button key={mode} title={description}
          aria-pressed={hangar.drone_mode===mode} disabled={!!pending||hangar.red_card||!hangar.drones?.some(r=>r.state!=='disabled'&&r.battery_wh>0)}
          onClick={()=>void changeMode(mode)}>{name}</button>)}
      </div>
      <span>{map?(sentries.length?'战术俯视 · 点击地图指派哨兵':'战术俯视'):base?'机库云台':'无人机图传'}　{Math.floor(frame.teams[team].resources)} 金币</span>
      {d&&<span>飞镖 {d.remaining} 枚 · 机会 {d.credits}</span>}
      <button onClick={onFullscreen} aria-label="切换全屏"><Maximize2 size={14}/></button>
      <button onClick={onPause}><kbd>P</kbd>暂停菜单</button>
    </div>
    {!hangar.red_card&&(error||enemy?.flights.length||enemy?.phase==='opening'||intercepted>frame.time)?
      <div role="status" className="command-alert">{error||(enemy?.flights.length?'敌方飞镖来袭 · '+Math.max(0,enemy.flights[0].due-frame.time).toFixed(1)+' s':intercepted>frame.time?'无人机已拦截飞镖':'敌方正在开舱 · '+Math.ceil(enemy?.phase_left??0)+' s')}</div>:null}
    {hangar.red_card?<div className="command-block">红牌 · 图传断开</div>
      :map?<div className="command-field">
        <div className="command-map" aria-label="战术地图" style={{width:`min(100cqw, ${100*width/height}cqh)`,aspectRatio:`${width}/${height}`}}
          onClick={e=>{
            if(!sentries.length)return;
            setDestination(mapPoint(frame.arena,e.currentTarget.getBoundingClientRect(),e.clientX,e.clientY));
            setPanel('sentry');
          }}>
          {mapRobots(frame,team,[]).filter(r=>r.alive||r.role==='aerial').map(r=>
            <b key={r.id} style={position(r.x,r.y)} className={r.team}>{r.slot}</b>)}
          {sentries.map(r=>r.commander_marker&&<i key={r.id} style={position(...r.commander_marker.point)} title="上次标记"/>)}
          {enemy?.flights.map((f,k)=><em key={k} className="command-incoming" style={position(f.position[0],f.position[1])}>◆</em>)}
          {destination&&<i className="pending" style={position(...destination)}/>}
        </div>
      </div>:base?<div className="command-gimbal" role="region" aria-label="机库二轴云台"
        onClick={canLook?pointer.request:undefined}>
        {canLook&&!pointer.locked&&<div className="command-grab" role="status">
          {pointer.denied?'鼠标未锁定，点击画面重试':'点击画面锁定鼠标 · 移动鼠标转动云台'}
        </div>}
        <AimRing robot={hangar} time={frame.time} heatBlocked={false} headingRef={heading} lob={false}
          launcherUnlocked={false} reserve={0} gate={d?.gate??0}/>
        <div className="pilot-readout" aria-label="指挥手状态">
          <div className="pilot-ammo"><b>{d?.remaining??0}</b><i>枚</i><em>飞镖</em></div>
          <small>开舱机会 × {d?.credits??0}</small>
          <small>{modes.find(([key])=>key===hangar.drone_mode)?.[1]} · 机库云台</small>
        </div>
        <aside className="command-health" aria-label="无人机血量">
          <header>无人机编队 · HP <strong>{hangar.drones?.filter(d=>d.state==='flying').length} 架在空</strong></header>
          {commandChannels.map(index=>{
            const drone=hangar.drones?.find(d=>d.index===index);
            const hp=drone&&drone.state!=='disabled'?Math.max(0,drone.integrity):0;
            const fraction=hp/Math.max(.01,capacity.current);
            return <div key={index} className={!drone?'empty':fraction<.3?'low':''}>
              <b>0{index}</b><span>{drone?droneStatus(drone,frame.time):'未部署'}</span>
              <i><em style={{width:fraction*100+'%'}}/></i><strong>{drone?hp+' / '+capacity.current:'—'}</strong>
            </div>;
          })}
        </aside>
      </div>:<div className="command-grid">
        {commandChannels.map(index=>{
          const drone=hangar.drones?.find(item=>item.index===index);
          const offline=!drone||drone.state==='disabled'||drone.state==='down'||drone.battery_wh<=0;
          return <div className={offline?'offline':''} key={index}>
            <b><em>0{index}</em> {drone?droneStatus(drone,frame.time):'未部署'}</b>
            {offline?<span>无图传</span>:<small>高度 {drone.z.toFixed(1)} m　{Math.hypot(drone.vx,drone.vy,drone.vz).toFixed(1)} m/s　HP {drone.integrity} / {capacity.current}　{drone.battery_wh.toFixed(2)} Wh</small>}
          </div>;
        })}
      </div>}
    <div className="command-controls">
      <button onClick={()=>switchView('hangar')} aria-pressed={base}>机库云台</button>
      <button onClick={()=>switchView('map')} aria-pressed={map}><kbd>M</kbd>战术地图</button>
      <button onClick={()=>switchView('wall')} aria-pressed={wall} disabled={lost}><kbd>N</kbd>四分屏</button>
      <button onClick={()=>toggle('sentry')} disabled={!sentries.length} aria-pressed={panel==='sentry'}><kbd>J</kbd>{sentries.length?'哨兵指挥':'未部署哨兵'}</button>
      {d&&<DartCommander {...common} station={{team,envelope,open:panel==='dart',toggle:()=>toggle('dart')}}/>}
    </div>
    <SentryCommander {...common} station={{team,envelope,open:panel==='sentry',close,destination}}/>
  </div>
  </>;
}
