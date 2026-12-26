import {lazy,Suspense,useCallback,useEffect,useRef,useState} from 'react';
import {ArrowLeft,ArrowRight,ChevronLeft,ChevronRight,Gamepad2,History,Network,RotateCw,ScanLine,Settings2,Volume2,VolumeX} from 'lucide-react';
import {SEASON_MAPS,type Frame,type RobotSkin,type TeamId} from './types';
import {ArenaAudio} from './media';
import {Hangar} from './player/Hangar';
import {useReducedMotion} from './RobotPreview';
import {Assembly} from './player/Assembly';
import {formation,PLAN_KEY,savedPlan,playerHardware,roleTitle,shortName,type Catalog,type Hardware,type Plan} from './player/formation';
import {Multiplayer} from './player/Multiplayer';
import {MenuDialog,type MenuKind} from './player/MenuDialog';
import {deploy,request,type DriverConnection,type Formation} from './player/transport';
import {Backdrop,Loading,Mark,Signature,Wordmark} from './player/Identity';
import './launcher.css';
import './player/identity.css';

const LanLobby=lazy(()=>import('./player/LanLobby'));
const HistoryPage=lazy(()=>import('./player/HistoryPage'));
const PlayerMatch=lazy(()=>import('./player/PlayerMatch'));
type Route='home'|'drive'|'seat'|'history';
type Session={connection:DriverConnection;config:Formation};
type Health=Pick<Catalog,'engine'|'version'|'duration'|'simulation_hz'>&{lan?:boolean;local_hosting?:boolean;local_discovery?:boolean};
const entry=():Route=>location.hash==='#drive'?'seat':location.hash==='#history'?'history':'home';

export function Launcher(){
  const [route,setRoute]=useState<Route>(entry),[catalog,setCatalog]=useState<Catalog>(),[plan,setPlan]=useState<Plan>();
  const [lan,setLan]=useState(false);
  const [discovery,setDiscovery]=useState(false);
  const [localMode,setLocalMode]=useState<'legacy'|'local'|'host'>('local');
  const [multiplayer,setMultiplayer]=useState(()=>location.hash==='#multiplayer');
  const [editing,setEditing]=useState<TeamId>();
  const [inspect,setInspect]=useState(false);
  const reduced=useReducedMotion();
  const [arrival,setArrival]=useState(()=>entry()==='home'&&!multiplayer&&!reduced);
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
    setArrival(false);setInspect(false);setEditing(undefined);setError('');setSession(undefined);setRoute(to);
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
    if(session)return;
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
      setDiscovery(health.local_discovery===true);
      setLocalMode(health.lan===undefined?'legacy':health.local_hosting?'host':'local');
      setLan(health.lan===true);setCatalog(data);setPlan(previous=>previous??savedPlan(data));
      if(inHistory||health.lan)return;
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
    if(lan||inHistory||session||!catalog||!plan||dialog||multiplayer)return;
    const key=(e:KeyboardEvent)=>{
      if(e.repeat||e.altKey||e.ctrlKey||e.metaKey||pending)return;
      if(e.target instanceof HTMLSelectElement||e.target instanceof HTMLInputElement)return;
      if(arrival&&['Escape','Tab','ArrowLeft','ArrowRight','Enter',' '].includes(e.key))setArrival(false);
      if(e.key==='Escape'){
        if(inspect)setInspect(false);
        else if(route!=='home')navigate(route==='drive'?'seat':'home');
      }
      if(e.key==='Enter'&&!(e.target instanceof HTMLButtonElement)){
        if(route==='seat')void launch(formation(plan,catalog));
        else if(route==='home')prepare();
        else navigate('seat');
      }
      if(route==='home'&&(e.key==='ArrowLeft'||e.key==='ArrowRight'))setShowIndex(i=>i+(e.key==='ArrowLeft'?-1:1));
    };
    window.addEventListener('keydown',key);
    return()=>window.removeEventListener('keydown',key);
  });

  if(inHistory&&catalog)return <Suspense fallback={<Loading message="打开比赛回放"/>}>
    <HistoryPage lan={lan} onHome={home} onBattle={lan?home:()=>navigate('seat')} sound={sound} audio={audio}/>
  </Suspense>;
  if(session)return <Suspense fallback={<Loading message="正在加载比赛场地" step={1}/>}>
    <PlayerMatch key={session.connection.matchId} {...session} audio={audio} sound={sound} onSound={toggleSound} hud={hud}
      pending={pending} error={error} onHome={home} onEdit={()=>navigate('seat')} onRetry={()=>void launch(session.config)}/>
  </Suspense>;
  if(!plan||!catalog)return <Loading message={error?'连接失败':'连接模拟器'}>
    {error&&<><span role="alert">{error}</span><button onClick={()=>{setError('');setReload(n=>n+1);}}>重新连接</button></>}
  </Loading>;

  if(lan)return <Suspense fallback={<Loading message="正在连接局域网"/>}>
    <LanLobby catalog={catalog} sound={sound} onSound={toggleSound} onHome={home} onHistory={()=>navigate('history')}
      play={next=>{if(sound)void audio.enable().catch(e=>setError(e.message));setSession(next);}}/>
  </Suspense>;

  const {season}=plan,team=editing??plan.team,squad=plan.squads[season][team],rules=catalog.seasons[season],wide=route==='home';
  const showcase=[squad.seat,...rules.slots.filter(slot=>slot!==squad.seat)];
  const index=(showIndex%showcase.length+showcase.length)%showcase.length;
  const focus=wide?showcase[index]:route==='seat'?squad.seat:squad.focus;
  const model=catalog.models[squad.lineup[focus]];
  const pilot=plan.squads[season][plan.team];
  const skin=catalog.skins.find(item=>item.base_model===model.slot&&item.id===squad.skins[model.slot]);
  const prepare=()=>{
    if(inspect&&squad.modes[focus]!=='off'){
      setPlan({...plan,squads:{...plan.squads,[season]:{...plan.squads[season],[team]:{...squad,seat:focus}}}});
      setShowIndex(0);
    }
    navigate('seat');
  };

  return <div className={'bay '+(wide?'bay-home':'bay-prepare')+' side-'+team+(inspect?' inspecting':'')}>
    <Backdrop/>
    <Hangar model={skin?{...model,asset:skin.asset}:model} slot={focus} team={team} wide={wide}/>
    <div className="bay-veil"/>
    <div className="bay-top">
      {wide?<div className="bay-brand"><Mark/><div><Signature/><span>LABORATORY</span></div></div>:
        <button className="bay-back" onClick={()=>navigate(route==='drive'?'seat':'home')}><ArrowLeft size={17}/>{route==='drive'?'返回备战':'返回首页'}</button>}
      {!wide&&<nav className="bay-steps"><button onClick={()=>navigate('seat')} aria-current={route==='seat'?'page':undefined}><b>01</b>单人备战</button>
        <button onClick={()=>navigate('drive')} aria-current={route==='drive'?'page':undefined}><b>02</b>编辑阵容与外观</button></nav>}
      <div className="bay-tools">
        <button aria-label="操作说明" onClick={()=>setDialog('help')}><Gamepad2 size={19}/><span>操作说明</span></button>
        <button title="游戏设置" aria-label="游戏设置" onClick={()=>setDialog('settings')}><Settings2 size={19}/><span>游戏设置</span></button>
        <button title={sound?'关闭驾驶音效':'开启驾驶音效'} aria-label={sound?'关闭驾驶音效':'开启驾驶音效'} onClick={toggleSound}>{sound?<Volume2 size={19}/>:<VolumeX size={19}/>}</button>
      </div>
    </div>
    {wide?<><main className="bay-title" key={inspect?'details':'menu'}>
      {inspect?<div className="bay-dossier" key={focus}>
        <button className="bay-back" onClick={()=>setInspect(false)}><ArrowLeft size={16}/>返回首页</button>
        <div className="bay-overline"><i/>UNIT　/　{focus} 号{roleTitle(model)}</div>
        <h2>{shortName(model)}</h2><p>{model.focus}</p>
        <dl>
          <div><dt>整机质量</dt><dd>{model.mass_kg} <small>kg</small></dd></div>
          <div><dt>电池容量</dt><dd>{model.battery_wh} <small>Wh</small></dd></div>
          <div><dt>参考速度</dt><dd>{model.speed_reference_mps} <small>m/s</small></dd></div>
        </dl>
      </div>:<>
        <div className="bay-overline"><i/>ROBOMASTER <span>{rules.label}</span></div>
        <h1 aria-label="A-SOUL"><Wordmark/></h1>
        <p>机器人对抗模拟器</p>
      </>}
      <nav className="bay-modes" aria-label="主菜单">
        <button className="bay-action" onClick={prepare}><Gamepad2/><strong>{inspect&&squad.modes[focus]!=='off'?'选择此机位':'单人游戏'}</strong><kbd>ENTER</kbd><ArrowRight/></button>
        {!inspect&&<>
          <button className="bay-action bay-network" onClick={()=>{setMultiplayer(true);history.replaceState(null,'','#multiplayer');}}><Network/><strong>多人联机</strong><kbd>LAN</kbd><ArrowRight/></button>
          <button onClick={()=>navigate('history')}><History/><strong>比赛回放</strong><ChevronRight/></button>
          <button onClick={()=>setInspect(true)}><ScanLine/><strong>机体档案</strong><ChevronRight/></button>
        </>}
      </nav>
    </main>
    <div className="bay-rotator">
      <button aria-label="上一台机体" onClick={()=>setShowIndex(i=>i-1)}><ChevronLeft/></button>
      <div className="bay-unit" key={focus} aria-live="polite"><small>{focus} 号　/　{roleTitle(model)}</small>
        <strong>{model.name}</strong></div>
      <button aria-label="下一台机体" onClick={()=>setShowIndex(i=>i+1)}><ChevronRight/></button>
      <div className="bay-pages">{showcase.map((slot,i)=><button key={slot} aria-label={'展示 '+slot+' 号机体'} aria-pressed={i===index} onClick={()=>setShowIndex(i)}/>)}</div>
    </div>
    <div className="bay-bottom"><span><i/>{localMode==='legacy'?'旧版单人服务':'本机单人模式'}</span><span>{catalog.simulation_hz} Hz</span><span>v{catalog.version}</span>
      <span><RotateCw size={15}/>拖动旋转</span><span><kbd>←</kbd><kbd>→</kbd>切换机体</span></div></>:
      <Assembly key={route} catalog={catalog} team={team} setEditing={setEditing} plan={plan} setPlan={setPlan} seatStep={route==='seat'} focus={focus}
        next={()=>route==='seat'?void launch(formation(plan,catalog)):navigate('seat')}/>}
    {error&&<button className="bay-error" role="alert" onClick={()=>setError('')}>{error}　×</button>}
    {pending&&<Loading message="正在部署双方阵容" detail={rules.label+"　/　"+squad.seat+" 号"}/>}
    {arrival&&!reduced&&<button className="soul-arrival" aria-label="跳过片头" onClick={()=>setArrival(false)}
      onAnimationEnd={event=>{if(event.target===event.currentTarget)setArrival(false);}}>
      <Backdrop/><span className="soul-load-brand"><Mark/><Signature/></span>
    </button>}
    {wide&&multiplayer&&<Multiplayer mode={localMode} discovery={discovery} close={()=>{setMultiplayer(false);history.replaceState(null,'',location.pathname+location.search);}}/>}
    {dialog&&<MenuDialog kind={dialog} model={route==='drive'?catalog.models[pilot.lineup[pilot.seat]]:model} close={()=>setDialog(undefined)}
      sound={sound} onSound={toggleSound} hud={hud} setHud={setHud}/>}
  </div>;
}
