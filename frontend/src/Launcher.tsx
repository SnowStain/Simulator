import {lazy,Suspense,useCallback,useEffect,useRef,useState} from 'react';
import {ArrowLeft,ArrowRight,ChevronLeft,ChevronRight,Gamepad2,History,RotateCw,Settings2,Volume2,VolumeX} from 'lucide-react';
import {SEASON_MAPS,type Frame,type RobotSkin,type TeamId} from './types';
import {ArenaAudio} from './media';
import {Hangar} from './player/Hangar';
import {Assembly} from './player/Assembly';
import {formation,PLAN_KEY,savedPlan,playerHardware,roleTitle,shortName,type Catalog,type Hardware,type Plan} from './player/formation';
import {MenuDialog,type MenuKind} from './player/MenuDialog';
import {deploy,request,type DriverConnection,type Formation} from './player/transport';
import {Loading,Mark,Wordmark} from './player/Identity';
import './launcher.css';
import './player/identity.css';

const HistoryPage=lazy(()=>import('./player/HistoryPage'));
const PlayerMatch=lazy(()=>import('./player/PlayerMatch'));
type Route='home'|'drive'|'seat'|'history';
type Session={connection:DriverConnection;config:Formation};
type Health=Pick<Catalog,'engine'|'version'|'duration'|'simulation_hz'>;
const entry=():Route=>location.hash==='#drive'?'seat':location.hash==='#history'?'history':'home';

export function Launcher(){
  const [route,setRoute]=useState<Route>(entry),[catalog,setCatalog]=useState<Catalog>(),[plan,setPlan]=useState<Plan>();
  const [editing,setEditing]=useState<TeamId>();
  const [session,setSession]=useState<Session>(),[error,setError]=useState(''),[pending,setPending]=useState(false);
  const [reload,setReload]=useState(0),[showIndex,setShowIndex]=useState(0),[dialog,setDialog]=useState<MenuKind>();
  const [sound,setSound]=useState(()=>{try{return localStorage.getItem('arena.player.sound.v1')!=='off';}catch{return true;}});
  const [hud,setHud]=useState(()=>{
    try{const v=Number(localStorage.getItem('arena.player.hud.v1'));return [.85,1,1.1].includes(v)?v:1;}catch{return 1;}
  });
  const [audio]=useState(()=>new ArenaAudio());
  useEffect(()=>{
    if(route==='history')return;
    try{
      const volume=Number(localStorage.getItem('rmuc-bgm-volume-v1')??'0.6');
      audio.setBgmVolume(Number.isFinite(volume)?Math.max(0,Math.min(1,volume)):.6);
    }catch{audio.setBgmVolume(.6);}
  },[audio,route]);
  const locked=useRef(false),away=useRef(false);
  const inHistory=route==='history';
  const navigate=useCallback((to:Route)=>{
    if(locked.current)return;
    if(audio.enabled)audio.disable();
    setEditing(undefined);setError('');setSession(undefined);setRoute(to);
    history.replaceState(null,'',location.pathname+location.search+(to==='home'?'':'#'+(to==='seat'?'drive':to)));
  },[audio]);
  const home=useCallback(()=>navigate('home'),[navigate]);
  useEffect(()=>{
    try{
      localStorage.setItem('arena.player.sound.v1',sound?'on':'off');
      localStorage.setItem('arena.player.hud.v1',String(hud));
      if(plan)localStorage.setItem(PLAN_KEY,JSON.stringify(plan));
    }catch{/* Session state still works if persistent storage is unavailable. */}
  },[sound,hud,plan]);
  useEffect(()=>{
    const leave=()=>{away.current=true;};
    window.addEventListener('pagehide',leave);
    return()=>{window.removeEventListener('pagehide',leave);audio.dispose();};
  },[audio]);
  useEffect(()=>{
    if(inHistory||session)return;
    const abort=new AbortController(),signal=abort.signal;
    const host=window as Window&{arenaDiagnostics?:()=>unknown};
    Promise.all([
      request<Hardware>('/api/drive/models',undefined,signal),
      request<RobotSkin[]>('/api/custom-models',undefined,signal),
      request<Health>('/api/health',undefined,signal),
    ]).then(async ([hardware,uploaded,health])=>{
      if(signal.aborted)return;
      const {duration,simulation_hz,engine,version}=health;
      const data={...playerHardware(hardware),duration,simulation_hz,engine,version,skins:[...(hardware.builtin_skins??[]),...uploaded]};
      setCatalog(data);setPlan(previous=>previous??savedPlan(data));
      const preview=await request<{frame:Frame}>('/api/arena-preview?map='+SEASON_MAPS[hardware.default_season],undefined,signal);
      if(!signal.aborted)host.arenaDiagnostics=()=>({page:entry(),mode:'launcher',connected:true,engine:preview.frame.engine,
        robots:preview.frame.robots.length,tick:preview.frame.tick,audioEnabled:audio.enabled});
    }).catch(e=>{if(!signal.aborted)setError(e.message);});
    return()=>{abort.abort();delete host.arenaDiagnostics;};
  },[inHistory,session,reload,audio]);
  function toggleSound(){
    if(sound)audio.disable();
    else void audio.enable().catch(e=>setError(e.message));
    setSound(!sound);
  }
  async function launch(config:Formation){
    if(locked.current)return;
    locked.current=true;
    setPending(true);setError('');
    if(sound)void audio.enable().catch(e=>setError(e.message));
    try{
      const connection=await deploy(config);
      if(away.current){await connection.control('stop');connection.dispose();return;}
      setSession({connection,config});
    }catch(e){setError((e as Error).message);}
    finally{locked.current=false;setPending(false);}
  }
  useEffect(()=>{
    if(inHistory||session||!catalog||!plan||dialog)return;
    const key=(e:KeyboardEvent)=>{
      if(e.repeat||e.altKey||e.ctrlKey||e.metaKey||pending)return;
      if(e.target instanceof HTMLSelectElement||e.target instanceof HTMLInputElement)return;
      if(e.key==='Escape')navigate(route==='drive'?'seat':'home');
      if(e.key==='Enter'&&!(e.target instanceof HTMLButtonElement)){
        if(route==='seat')void launch(formation(plan,catalog));
        else navigate('seat');
      }
      if(route==='home'&&(e.key==='ArrowLeft'||e.key==='ArrowRight'))setShowIndex(i=>i+(e.key==='ArrowLeft'?-1:1));
    };
    window.addEventListener('keydown',key);
    return()=>window.removeEventListener('keydown',key);
  });

  if(inHistory)return <Suspense fallback={<Loading message="打开比赛回放"/>}>
    <HistoryPage onHome={home} onBattle={()=>navigate('seat')} sound={sound} audio={audio}/>
  </Suspense>;
  if(session)return <Suspense fallback={<Loading message="正在加载比赛场地" step={1}/>}>
    <PlayerMatch key={session.connection.matchId} {...session} audio={audio} sound={sound} onSound={toggleSound} hud={hud}
      pending={pending} error={error} onHome={home} onEdit={()=>navigate('seat')} onRetry={()=>void launch(session.config)}/>
  </Suspense>;
  if(!plan||!catalog)return error?<div className="bay-wait" role="alert">{error}<button onClick={()=>{setError('');setReload(n=>n+1);}}>重新连接</button></div>:<Loading message="连接本地模拟器"/>;

  const {season}=plan,team=editing??plan.team,squad=plan.squads[season][team],rules=catalog.seasons[season],wide=route==='home';
  const showcase=[squad.seat,...rules.slots.filter(slot=>slot!==squad.seat)];
  const focus=wide?showcase[(showIndex%showcase.length+showcase.length)%showcase.length]:route==='seat'?squad.seat:squad.focus;
  const model=catalog.models[squad.lineup[focus]];
  const skin=catalog.skins.find(item=>item.base_model===model.slot&&item.id===squad.skins[model.slot]);

  return <div className={'bay '+(wide?'bay-home':'bay-prepare')+' side-'+team}>
    <Hangar model={skin?{...model,asset:skin.asset}:model} slot={focus} team={team} wide={wide}/>
    <div className="bay-veil"/>
    <div className="soul-guides" aria-hidden><i/><i/><i/><i/></div>
    <div className="bay-top">
      {wide?<div className="bay-brand"><Mark/><strong>ARTINX-Soul</strong><span>LABORATORY</span></div>:
        <button className="bay-back" onClick={()=>navigate(route==='drive'?'seat':'home')}><ArrowLeft size={17}/>{route==='drive'?'返回备战':'返回首页'}</button>}
      {!wide&&<div className="bay-steps"><button onClick={()=>navigate('seat')} className={route==='seat'?'current':''}>单人备战</button><i/><button onClick={()=>navigate('drive')} className={route==='drive'?'current':''}>编辑阵容与外观</button></div>}
      <div className="bay-tools">
        {wide&&<button onClick={()=>navigate('history')}><History size={18}/>比赛回放</button>}
        <button onClick={()=>setDialog('help')}><Gamepad2 size={18}/>操作说明</button>
        <button title="游戏设置" aria-label="游戏设置" onClick={()=>setDialog('settings')}><Settings2 size={19}/></button>
        <button title={sound?'关闭驾驶音效':'开启驾驶音效'} aria-label={sound?'关闭驾驶音效':'开启驾驶音效'} onClick={toggleSound}>{sound?<Volume2 size={19}/>:<VolumeX size={19}/>}</button>
      </div>
    </div>
    {wide?<><div className="bay-title">
      <div className="bay-overline"><i/>ROBOMASTER　/　RMUC {season}</div>
      <h1 aria-label="A-SOUL"><Wordmark/></h1>
      <p>机器人对抗模拟器</p>
      <div className="bay-modes">
        <button className="bay-action" onClick={()=>navigate('seat')}><Gamepad2/><div><strong>单人游戏</strong><small>玩家驾驶　·　实时对抗</small></div><ArrowRight/></button>
      </div>
    </div>
    <div className="bay-rotator">
      <button aria-label="上一台机体" onClick={()=>setShowIndex(i=>i-1)}><ChevronLeft/></button>
      <div key={focus}><small>{rules.label}　/　{roleTitle(model)}　·　{model.slot}</small><strong>{skin?.name||shortName(model)}</strong></div>
      <button aria-label="下一台机体" onClick={()=>setShowIndex(i=>i+1)}><ChevronRight/></button>
    </div>
    <div className="bay-bottom"><span><i/>本地引擎就绪</span><span>{catalog.simulation_hz} Hz</span><span>v{catalog.version}</span><span><RotateCw size={14}/>拖动查看机体</span></div></>:
      <Assembly key={route} catalog={catalog} team={team} setEditing={setEditing} plan={plan} setPlan={setPlan} seatStep={route==='seat'} focus={focus}
        next={()=>route==='seat'?void launch(formation(plan,catalog)):navigate('seat')}/>}
    {error&&<button className="bay-error" role="alert" onClick={()=>setError('')}>{error}　×</button>}
    {pending&&<Loading message="正在部署双方阵容" detail={rules.label+"　/　"+squad.seat+" 号"}/>}
    {dialog&&<MenuDialog kind={dialog} model={catalog.models[squad.lineup[squad.seat]]} close={()=>setDialog(undefined)}
      sound={sound} onSound={toggleSound} hud={hud} setHud={setHud}/>}
  </div>;
}
