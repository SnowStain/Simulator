import {askSoul} from './decision.mjs';
import {rigLabel,shortName} from './player/lineupNames';
import {options,readMusic,tr} from './player/options';
import {lazy,Suspense,useCallback,useEffect,useLayoutEffect,useMemo,useRef,useState} from 'react';
import {FileUp,ArrowLeft,ArrowRight,ChevronLeft,ChevronRight,GraduationCap,Gamepad2,History,Network,RotateCw,ScanLine,Settings2,Volume2,VolumeX} from 'lucide-react';
import {PilotGuide,guideTitle,needsGuide} from './player/PilotGuide';
import {SEASON_MAPS,type Frame,type RobotSkin,type TeamId} from './types';
import {SoulAudio} from './media';
import {useInterfaceFeedback} from './interfaceFeedback';
import {modelSound} from './interactionSound';
import {RobotGallery} from './player/RobotGallery';
import {Arrival} from './player/Arrival';
import {Hangar} from './player/Hangar';
import {stageHint} from './player/StageControls';
import {useReducedMotion} from './RobotPreview';
import {Assembly} from './player/Assembly';
import {difficultyVersion,rememberDifficulty,savedDifficulty} from './player/aiDifficulty';
import {PrivateBay,PrivateStage} from './player/PrivateBay';
import {equipped,testDrive,type StoredRig} from './player/garage';
import {roomRigs,type Rig} from './player/privateRig';
import {formation,leagueCatalog,planKey,savedPlan,playerHardware,roleTitle,type Catalog,type Hardware,type Plan} from './player/formation';
import {startSeries,type SeriesFormat} from './player/leagueSeries';
import {ArmorNavigation,ArmorPicker} from './player/ArmorPicker';
import {CompetitionMenu} from './player/CompetitionPicker';
import {Transfer} from './player/Transfer';
import {Multiplayer} from './player/Multiplayer';
import {CrewPicker} from './player/CrewPicker';
import {saveCrew,savedCrew,type Crew} from './player/crew';
import {MenuDialog,type MenuKind} from './player/MenuDialog';
import {deploy,request,type DriverConnection,type Formation} from './player/transport';
import {Backdrop,Loading,Mascot,TeamLogo,Wordmark} from './player/Identity';
import './launcher.css';
import './player/identity.css';
import {gameUrl,nativeHandset,offline,playerWindow,touch,webBuild} from './mobile/device';
import './mobile/phone.css';
import './player/assembly.css';
import './player/menu.css';

const LanLobby=lazy(()=>import('./player/LanLobby'));
const HistoryPage=lazy(()=>import('./player/HistoryPage'));
const TrainingHistory=lazy(()=>import('./mobile/TrainingHistory'));
const PlayerMatch=lazy(()=>import('./player/PlayerMatch'));
type Route='home'|'seat'|'history'|'import';
type Session={connection:DriverConnection;config:Formation};
type Health=Pick<Catalog,'engine'|'version'|'duration'|'simulation_hz'>&{ai_difficulty_version?:number;team_difficulty?:boolean;lan?:boolean;local_proxy?:boolean;local_hosting?:boolean;local_discovery?:boolean;cloud?:boolean;cloud_client?:boolean};
const {location,history}=playerWindow();
const entry=():Route=>location.hash==='#import'?'import':location.hash==='#drive'?'seat':location.hash==='#history'?'history':'home';

const armorPreferenceKey='soul.player.armor.v1';

export function Launcher(){
  const [route,setRoute]=useState<Route>(()=>webBuild&&entry()==='history'?'home':entry()),[base,setCatalog]=useState<Catalog>(),[standard,setStandard]=useState<Plan>();
  const [league,setLeague]=useState(false),[leaguePlan,setLeaguePlan]=useState<Plan>();
  const [difficulty,setDifficulty]=useState(savedDifficulty);
  const [supportsDifficulty,setSupportsDifficulty]=useState(offline);
  const [supportsTeams,setSupportsTeams]=useState(offline);
  const soloDifficulty=supportsTeams||typeof difficulty==='string'?difficulty:difficulty.red;
  const [armorStyle,setArmorStyle]=useState<import('./types').ArmorStyle>(()=>{
    try{return localStorage.getItem(armorPreferenceKey)==='matrix'?'matrix':'classic';}catch{return 'classic';}
  });
  useEffect(()=>{
    try{localStorage.setItem(armorPreferenceKey,armorStyle);}catch{/* Session only. */}
  },[armorStyle]);
  const [format,setFormat]=useState<SeriesFormat>('single');
  const activeLeague=league&&route==='seat';
  const catalog=useMemo(()=>activeLeague&&base?leagueCatalog(base):base,[activeLeague,base]);
  const plan=activeLeague?leaguePlan:standard,setPlan=activeLeague?setLeaguePlan:setStandard;
  const [crew,setCrew]=useState(savedCrew),[pickingCrew,setPickingCrew]=useState(false);
  function applyCrew(next:Crew){setCrew(next);saveCrew(next);}
  const [lan,setLan]=useState(false);
  const [proxy,setProxy]=useState(false);
  const lobbyHome=useRef<null|(()=>void)>(null);
  const [cloud,setCloud]=useState<'browser'|'client'>();
  const [discovery,setDiscovery]=useState(false);
  const [localMode,setLocalMode]=useState<'legacy'|'local'|'host'>('local');
  const [multiplayer,setMultiplayer]=useState(()=>!webBuild&&location.hash==='#multiplayer');
  const [spectate,setSpectate]=useState(false);
  const [editing,setEditing]=useState<TeamId>();
  const [preview,setPreview]=useState<{id:number;rig?:Rig}>();
  const [garageRig,setGarageRig]=useState<StoredRig>();
  const [preset,setPreset]=useState<import('./player/RepositoryImport').Preset>();
  const [inspect,setInspect]=useState(false);
  const reduced=useReducedMotion();
  const cloudBoot=playerWindow().document.documentElement.dataset.soulCloud==='1';
  const [openingCloud,setOpeningCloud]=useState(false);
  useEffect(()=>{
    if(!openingCloud)return;
    const host=playerWindow(),restore=()=>setOpeningCloud(false);
    host.addEventListener('pageshow',restore);
    return ()=>host.removeEventListener('pageshow',restore);
  },[openingCloud]);
  const [arrival,setArrival]=useState(()=>!cloudBoot&&entry()==='home'&&!multiplayer);
  const [drawn,setDrawn]=useState(false),[connected,setConnected]=useState(false);
  const [exitDuration,setExitDuration]=useState(0);
  const finishArrival=useCallback(()=>setArrival(false),[]);
  const showMachine=useCallback(()=>setDrawn(true),[]);
  const [session,setSession]=useState<Session>(),[error,setError]=useState(''),[pending,setPending]=useState(false);
  const [reload,setReload]=useState(0),[showIndex,setShowIndex]=useState(0),[dialog,setDialog]=useState<MenuKind|'competition'|'guide'|undefined>(
    ()=>arrival&&needsGuide()?'guide':undefined);
  useLayoutEffect(()=>{
    const root=playerWindow().document.documentElement;
    if(session)root.dataset.soulRound='playing';
    else if(root.dataset.soulRound==='playing')root.dataset.soulRound='left';
    if(!session&&!pending&&route==='home'&&!arrival&&!dialog&&!multiplayer&&!pickingCrew&&!!catalog&&!lan&&!inspect&&!editing&&!preview)
      root.dataset.soulLobby='1';
    return()=>{delete root.dataset.soulLobby;};
  },[session,pending,route,arrival,dialog,multiplayer,pickingCrew,catalog,lan,inspect,editing,preview]);
  const startButton=useRef<HTMLButtonElement>(null);
  const galleryButton=useRef<HTMLButtonElement>(null);
  const wasInspecting=useRef(false);
  useLayoutEffect(()=>{
    if(wasInspecting.current&&!inspect)galleryButton.current?.focus({preventScroll:true});
    wasInspecting.current=inspect;
  },[inspect]);
  const returnFocus=useRef<string|null>(null);
  useLayoutEffect(()=>{
    if(route==='home'&&!inspect&&!session&&!dialog&&!multiplayer&&!arrival&&returnFocus.current){
      document.querySelector<HTMLButtonElement>('.bay-modes [data-entry="'+returnFocus.current+'"]')?.focus({preventScroll:true});
      returnFocus.current=null;
    }
  },[route,inspect,session,dialog,multiplayer,arrival]);
  const [sound,setSound]=useState(()=>{try{return localStorage.getItem('soul.player.sound.v1')!=='off';}catch{return true;}});
  const [hud,setHud]=useState(()=>{
    try{const v=Number(localStorage.getItem('soul.player.hud.v1'));return [.85,1,1.1].includes(v)?v:1;}catch{return 1;}
  });
  useLayoutEffect(()=>{
    const style=document.documentElement.style;
    style.setProperty('--menu-scale',String(hud));
    return()=>{style.removeProperty('--menu-scale');};
  },[hud]);
  const [audio]=useState(()=>new SoulAudio());
  const [effects,setEffects]=useState(()=>{
    try{
      const saved=Number(localStorage.getItem('soul.player.effects.v1')??1);
      return Number.isFinite(saved)?Math.min(1,Math.max(0,saved)):1;
    }catch{return 1;}
  });
  useInterfaceFeedback(audio);
  useEffect(()=>{audio.setMenuEnabled(sound);},[audio,sound]);
  useEffect(()=>{
    audio.setEffectsVolume(effects);
    try{localStorage.setItem('soul.player.effects.v1',String(effects));}catch{/* Session only. */}
  },[audio,effects]);
  const guiding=dialog==='guide'&&!arrival&&!lan&&!error;
  useEffect(()=>{
    if(route!=='history')audio.setBgmVolume(readMusic()*(guiding?.42:1));
  },[audio,route,guiding]);
  const menuCue=catalog&&plan&&!lan&&!session&&route!=='history'?(guiding?'guide':route==='home'?'home':'pick'):null;
  useEffect(()=>{
    if(!menuCue||!sound){audio.stopMenuMusic();return;}
    const sync=()=>document.hidden?audio.pauseMenuMusic():audio.playMenuMusic(menuCue);
    const unlock=(event:Event)=>{if(event.isTrusted&&!document.hidden)audio.playMenuMusic(menuCue);};
    const hide=()=>audio.pauseMenuMusic();
    const events=['pointerdown','pointerup','keydown','click'];
    for(const event of events)window.addEventListener(event,unlock,true);
    document.addEventListener('visibilitychange',sync);
    window.addEventListener('pagehide',hide);
    window.addEventListener('pageshow',sync);
    sync();
    return()=>{
      for(const event of events)window.removeEventListener(event,unlock,true);
      document.removeEventListener('visibilitychange',sync);
      window.removeEventListener('pagehide',hide);
      window.removeEventListener('pageshow',sync);
    };
  },[audio,menuCue,sound]);
  const [language,setLanguage]=useState(options.language);
  useEffect(()=>{document.documentElement.lang=language;},[language]);
  function adjustMusic(volume:number){
    audio.setBgmVolume(volume);
    if(menuCue&&sound&&!document.hidden)audio.playMenuMusic(menuCue);
    try{localStorage.setItem('rmuc-bgm-volume-v1',String(volume));}catch{/* Session only. */}
  }

  const locked=useRef(false),away=useRef(false);
  const inHistory=route==='history';
  const navigate=useCallback((to:Route)=>{
    if(locked.current)return;
    if(audio.enabled)audio.disableMatch();
    if(to==='home')setSpectate(false);
    setArrival(false);setInspect(false);setEditing(undefined);setPreview(undefined);setError('');setSession(undefined);setRoute(to);
    history.replaceState(null,'',location.pathname+location.search+(to==='home'?'':'#'+(to==='seat'?'drive':to)));
  },[audio]);
  const home=useCallback(()=>navigate('home'),[navigate]);
  const mainMenu=useCallback(async()=>{
    if(!lan){home();return;}
    try{
      if(proxy||cloud==='browser')await request('/api/room/logout',{});
    }catch{
      if(!await askSoul('仍要返回首页？','未能确认是否已退出房间。','返回首页','取消','danger'))return;
    }
    const appHome='https://appassets.androidplatform.net/';
    const fromApp=nativeHandset||playerWindow().document.referrer.startsWith(appHome);
    location.replace(fromApp?appHome:proxy?'/':'https://snowstain.github.io/Simulator/play/');
  },[lan,home,proxy,cloud]);
  function openModes(){
    if(locked.current)return;
    home();
    setDialog('competition');
  }
  useEffect(()=>{
    try{
      localStorage.setItem('soul.player.sound.v1',sound?'on':'off');
      localStorage.setItem('soul.player.hud.v1',String(hud));
    if(plan&&catalog)localStorage.setItem(planKey(plan,catalog),JSON.stringify(plan));
    }catch{/* Session state still works if persistent storage is unavailable. */}
  },[sound,hud,plan,catalog]);
  useEffect(()=>{
    const leave=()=>{away.current=true;};
    window.addEventListener('pagehide',leave);
    return()=>{window.removeEventListener('pagehide',leave);audio.dispose();};
  },[audio]);
  useEffect(()=>{
    if(session)return;
    const abort=new AbortController(),signal=abort.signal;
    const host=window as Window&{soulDiagnostics?:()=>unknown};
    Promise.all([
      request<Hardware>(gameUrl('/api/drive/models'),undefined,signal),
      request<RobotSkin[]>(gameUrl('/api/custom-models'),undefined,signal),
      request<Health>(gameUrl('/api/health'),undefined,signal),
    ]).then(async ([hardware,uploaded,health])=>{
      if(signal.aborted)return;
      const {duration,simulation_hz,engine,version}=health;
      const data={...playerHardware(hardware),duration,simulation_hz,engine,version,skins:[...(hardware.builtin_skins??[]),...uploaded]};
      setDiscovery(health.local_discovery===true);
      setSupportsDifficulty(offline||health.ai_difficulty_version===difficultyVersion);
      setSupportsTeams(offline||health.team_difficulty===true);
      setProxy(health.local_proxy===true);
      setCloud(health.cloud?'browser':health.cloud_client?'client':undefined);
      setLocalMode(health.lan===undefined?'legacy':health.local_hosting?'host':'local');
      setLan(!webBuild&&health.lan===true);setCatalog(data);setStandard(previous=>previous??savedPlan(data));
      setLeaguePlan(previous=>previous??savedPlan(leagueCatalog(data)));
      if(offline){
        setConnected(true);
        host.soulDiagnostics=()=>({page:entry(),mode:'training',engine});
        return;
      }
      if(inHistory||health.lan)return;
      // The preview only feeds diagnostics. A cold start must still reach the guide and rooms.
      const preview=await request<{frame:Frame}>('/api/court-preview?map='+SEASON_MAPS[hardware.default_season],undefined,
        AbortSignal.any([signal,AbortSignal.timeout(8000)])).catch(e=>{
          if(!signal.aborted)console.warn('Court preview unavailable',e);
          return undefined;
        });
      if(signal.aborted)return;
      setConnected(true);
      if(!preview?.frame)return;
      host.soulDiagnostics=()=>({page:entry(),mode:'launcher',connected:true,engine:preview.frame.engine,
        robots:preview.frame.robots.length,tick:preview.frame.tick,audioEnabled:audio.enabled,audio:audio.diagnostics});
    }).catch(e=>{if(!signal.aborted)setError(e.message);});
    return()=>{abort.abort();delete host.soulDiagnostics;};
  },[inHistory,session,reload,audio]);
  function toggleSound(){
    if(sound)audio.disable();
    else{
      audio.setMenuEnabled(true);audio.ui('select');
      if(session)void audio.enable().catch(e=>setError(e.message));
    }
    setSound(!sound);
  }
  async function launch(plan:Formation){
    const config={...plan,crew,detailed_mechanisms:options.detailedMechanisms,
      ...(!plan.test_drive&&!plan.map&&supportsDifficulty?{ai_difficulty:plan.ai_difficulty??soloDifficulty}:{}),
      armor_style:plan.armor_style??armorStyle};
    const testRigs=roomRigs.get(plan);
    if(testRigs)roomRigs.set(config,testRigs);
    if(locked.current)return;
    locked.current=true;
    setPending(true);setError('');
    if(sound)void audio.enable().catch(e=>setError(e.message));
    try{
      const connection=offline&&catalog?await (await import('./mobile/localMatch')).localMatch(config,catalog):await deploy(config);
      if(away.current){await connection.control('stop');connection.dispose();return;}
      if(config.ai_difficulty)rememberDifficulty(config.ai_difficulty);
      setSession({connection,config});
    }catch(e){setError((e as Error).message);}
    finally{locked.current=false;setPending(false);}
  }
  useEffect(()=>{
    if(openingCloud||route==='import'||(arrival&&!error)||lan||inHistory||session||!catalog||!plan||dialog||pickingCrew||multiplayer)return;
    const key=(e:KeyboardEvent)=>{
      if(e.repeat||e.altKey||e.ctrlKey||e.metaKey||e.isComposing||pending)return;
      if(e.target instanceof HTMLSelectElement||e.target instanceof HTMLInputElement&&!(inspect&&e.key==='Escape'))return;
      if(e.key==='Escape'){
        if(e.isTrusted&&(inspect||route!=='home'))audio.ui('back');
        if(inspect)setInspect(false);
        else if(route==='seat'){e.preventDefault();openModes();}
      }
      if(inspect)return;
      if(e.key==='Enter'&&!(e.target instanceof HTMLButtonElement)){
        // The browser would also send this Enter to the newly focused mode.
        e.preventDefault();
        if(e.isTrusted)audio.ui('confirm');
        if(route==='seat')void launch(startSeries(formation(plan,catalog,spectate),format));
        else openModes();
      }
      if(route==='home'&&(e.key==='ArrowLeft'||e.key==='ArrowRight')){
        const step=e.key==='ArrowLeft'?-1:1;
        if(e.isTrusted)audio.ui(modelSound(adjacent(step)));
        setShowIndex(i=>i+step);
      }
    };
    window.addEventListener('keydown',key);
    return()=>window.removeEventListener('keydown',key);
  });

  if(inHistory&&catalog)return <Suspense fallback={<Loading message="打开比赛回放"/>}>
    {offline?<TrainingHistory onHome={home} onBattle={openModes} audio={audio} sound={sound}/>:
      <HistoryPage lan={lan} onHome={mainMenu} onBattle={lan?home:openModes} sound={sound} audio={audio}/>}
  </Suspense>;
  if(session)return <Suspense fallback={<Loading message="正在加载比赛场地" step={1}/>}>
    <PlayerMatch effects={effects} setEffects={setEffects} onMusic={adjustMusic} key={session.connection.matchId} {...session} audio={audio} sound={sound} onSound={toggleSound} hud={hud}
      pending={pending} error={error} mainMenu={mainMenu} onHome={session.config.test_drive?()=>{home();setInspect(true);}:home} onEdit={()=>navigate('seat')} onRetry={()=>void launch(session.config)} onNext={config=>void launch(config)}/>
  </Suspense>;
  const backToSite=()=>location.assign('../');
  const siteLabel=tr('返回官网','返回官網','Back to site','公式サイトへ');
  const intro=arrival&&!lan&&!error?<Arrival catalog={catalog} plan={plan} sound={sound} audio={audio} drawn={drawn}
    connected={connected} reduced={reduced} finish={finishArrival} exit={setExitDuration}/>:null;
  if(openingCloud)return <Transfer title="正在连接云房间"/>;
  if(!plan||!catalog)return <Transfer failed={!!error} title={error?'加载失败':cloudBoot?'正在连接云房间':webBuild?'正在进入机库':'正在启动模拟器'}
    detail={error||'正在读取机体和比赛规则'}>
    {error&&<button onClick={()=>{setError('');setReload(n=>n+1);}}>{tr('重新连接','重新連線','Reconnect','再接続')}</button>}
    {webBuild&&error&&<button onClick={backToSite}>{siteLabel}</button>}
  </Transfer>;

  const {season}=plan,team=editing??plan.team,squad=plan.squads[season][team],rules=catalog.seasons[season],wide=route==='home';
  const showcase=[squad.seat,...rules.slots.filter(slot=>slot!==squad.seat)];
  const index=(showIndex%showcase.length+showcase.length)%showcase.length;
  const adjacent=(step:number)=>squad.lineup[showcase[(index+step+showcase.length)%showcase.length]];
  const focus=wide?showcase[index]:editing?squad.focus:squad.seat;
  const model=catalog.models[!wide&&preview!==undefined?preview.id:squad.lineup[focus]];
  const matrix=armorStyle==='matrix';
  const privateRig=intro?undefined:!wide&&preview?preview.rig:equipped(rules,team,focus,model.slot);
  const pilot=plan.squads[season][plan.team];
  const settingsTitle=tr('游戏设置','遊戲設定','Settings','設定');
  const soundTitle=sound?tr('关闭游戏声音','關閉遊戲聲音','Mute','ミュート'):tr('开启游戏声音','開啟遊戲聲音','Unmute','ミュート解除');
  const controlsTitle=tr('操作说明','操作說明','Controls','操作説明');
  const armorPreference=<ArmorPicker value={armorStyle} disabled={pending} onChange={setArmorStyle}/>;
  const settingsButton=<button title={settingsTitle} aria-label={settingsTitle} onClick={()=>setDialog('settings')}><Settings2 size={19}/><span>{settingsTitle}</span></button>;
  function chooseMode(value:boolean){
    setLeague(value);setDialog(undefined);navigate('seat');
  }
  const menu=dialog==='guide'?guiding&&<PilotGuide catalog={catalog} sound={sound} toggleSound={toggleSound} league={league} choose={chooseMode} close={()=>setDialog(undefined)}
    seat={{audio,hud,effects,setEffects,onMusic:adjustMusic}}/>:
    dialog==='competition'?<CompetitionMenu league={league} catalog={catalog} standard={standard} leaguePlan={leaguePlan} close={()=>{
    setDialog(undefined);startButton.current?.focus({preventScroll:true});
  }} choose={chooseMode}/>:dialog&&<MenuDialog onHome={()=>{setDialog(undefined);if(lobbyHome.current)lobbyHome.current();else void mainMenu();}} league={activeLeague} kind={dialog} model={wide?model:catalog.models[pilot.lineup[pilot.seat]]} close={()=>setDialog(undefined)}
    sound={sound} onSound={toggleSound} effects={effects} setEffects={setEffects} hud={hud} setHud={setHud} onMusic={adjustMusic} onLanguage={setLanguage}/>;
  if(lan)return <Suspense fallback={<Transfer title={cloud?"正在进入云房间":"正在进入局域网房间"}/>}>
    <LanLobby supportsTeams={supportsTeams} supportsDifficulty={supportsDifficulty} armorPreference={armorPreference} audio={audio} mainMenu={mainMenu} lobbyHome={lobbyHome} crew={crew} applyCrew={applyCrew} cloud={cloud} catalog={catalog} sound={sound} onSound={toggleSound} settings={settingsButton} onHome={home} onHistory={()=>navigate('history')}
      play={next=>{setDialog(undefined);if(sound)void audio.enable().catch(e=>setError(e.message));setSession(next);}}/>
    {menu}
  </Suspense>;

  // The lesson owns the whole screen and its own WebGL context. Do not
  // animate a second hangar, home mascot and backdrop behind the court.
  if(guiding)return <div className={'bay bay-home side-'+team}>{menu}</div>;
  const skin=catalog.skins.find(item=>item.base_model===model.slot&&item.id===squad.skins[model.slot]);
  if(route==='import')return <PrivateBay catalog={catalog} local={discovery} close={home}
    openPreset={p=>{home();setPreset(p);setGarageRig(undefined);setInspect(true);}}
    openGarage={r=>{home();setPreset(undefined);setGarageRig(r);setInspect(true);}}/>;
  if(wide&&inspect)return <RobotGallery armorStyle={armorStyle} onArmorChange={setArmorStyle} initialSkin={preset?.skin} initialRig={garageRig} error={error} pending={pending} drive={r=>{setGarageRig(r);void launch(testDrive(catalog,r));}} catalog={catalog} squad={squad} initial={preset?.id??model.slot} team={team}
    close={()=>setInspect(false)} sound={id=>audio.ui(modelSound(id))}/>;
  return <>{intro}<div inert={!!intro} className={'bay '+(wide?'bay-home':'bay-prepare')+' side-'+team}>
    <Backdrop/>
    {wide&&<Mascot/>}
    {privateRig?<PrivateStage rig={privateRig} matrixSlot={matrix?focus:undefined} team={team}/>:<Hangar matrix={matrix} exitDuration={exitDuration} onFailure={finishArrival} onDraw={intro?showMachine:undefined} opening={!!intro&&drawn&&!reduced} model={skin?{...model,asset:skin.asset}:model} slot={focus} team={team} wide={wide}
      onInspect={()=>audio.ui(modelSound(model.slot))}/> }
    <div className="bay-veil"/>
    <div className="bay-top">
      {!wide&&<ArmorNavigation home={home} value={armorStyle} disabled={pending} onChange={setArmorStyle}/>}
      {wide?<TeamLogo/>:
        <button className="bay-back" onClick={openModes} disabled={pending}>
          <ArrowLeft size={17}/>{tr('返回模式选择','返回模式選擇','Back to modes','試合形式に戻る')}
        </button>}
      <div className="bay-tools">
        {!wide&&league&&<select className="competition-picker" aria-label="联盟赛赛制" value={format} disabled={pending}
          onChange={event=>{const value=event.target.value;if(value==='single'||value==='bo2'||value==='bo3')setFormat(value);}}>
          <option value="single">单局</option><option value="bo2">小组 BO2</option><option value="bo3">淘汰 BO3</option>
        </select>}
        {wide&&armorPreference}
        {wide&&<button aria-label={guideTitle()} title={guideTitle()} aria-haspopup="dialog" onClick={()=>setDialog('guide')}><GraduationCap size={19}/><span>{guideTitle()}</span></button>}
        <button title={controlsTitle} aria-label={controlsTitle} onClick={()=>setDialog('help')}><Gamepad2 size={19}/><span>{controlsTitle}</span></button>
        <CrewPicker crew={crew} apply={applyCrew} onOpen={setPickingCrew}/>
        {settingsButton}
        <button data-sound="none" title={soundTitle} aria-label={soundTitle} onClick={toggleSound}>{sound?<Volume2 size={19}/>:<VolumeX size={19}/>}</button>
      </div>
    </div>
    {wide?<><main className="bay-title">
        <div className="bay-overline"><i/>ROBOMASTER <span>{rules.label}</span></div>
        <h1 aria-label="ARTINXSoul"><Wordmark/></h1>
        <p>{tr('机器人对抗模拟器','機器人對抗模擬器','Robot combat simulator','ロボット対戦シミュレーター')}</p>
      <nav className="bay-modes" onClickCapture={event=>{
        const button=(event.target as Element).closest('button');
        if(button)returnFocus.current=button.dataset.entry??null;
      }} aria-label={tr('主菜单','主選單','Main menu','メインメニュー')}>
        <button className="bay-action" data-entry="start" ref={startButton} aria-haspopup="dialog" onClick={openModes}><Gamepad2/><strong>{tr('开始游戏','開始遊戲','Start game','ゲーム開始')}</strong><kbd aria-hidden="true">ENTER</kbd><ArrowRight/></button>
          {!webBuild&&<button data-entry="network" className="bay-action bay-network" aria-haspopup="dialog" onClick={()=>{setMultiplayer(true);history.replaceState(null,'','#multiplayer');}}><Network/><strong>{tr('多人联机','多人連線','Multiplayer','マルチプレイ')}</strong><ArrowRight/></button>}
          {webBuild&&<button data-entry="network" className="bay-action bay-network" onClick={()=>{setOpeningCloud(true);location.assign('https://111.170.46.186:62719/');}}><Network/><strong>{tr('线上房间','線上房間','Online room','オンライン対戦')}</strong><ArrowRight/></button>}
          <button type="button" data-entry="import" className="bay-import" onClick={()=>navigate('import')}><FileUp/><strong>{tr('导入机体','匯入機體','Import robot','機体を読み込む')}</strong><ChevronRight/></button>
          {!webBuild&&<button data-entry="history" onClick={()=>navigate('history')}><History/><strong>{tr('比赛回放','比賽回放','Replays','リプレイ')}</strong><ChevronRight/></button>}
          <button data-entry="garage" ref={galleryButton} onClick={()=>{setPreset(undefined);setGarageRig(undefined);setInspect(true);}}><ScanLine/><strong>{tr('车库','車庫','Garage','ガレージ')}</strong><ChevronRight/></button>
          {webBuild&&<button onClick={backToSite}><ArrowLeft/><strong>{siteLabel}</strong></button>}
      </nav>
    </main>
    <div className="bay-rotator">
      <button data-sound-model={adjacent(-1)} aria-label={tr('上一台机体','上一台機體','Previous robot','前の機体')} onClick={()=>setShowIndex(i=>i-1)}><ChevronLeft/></button>
      <div className="bay-unit" key={focus} aria-live="polite"><small>{focus} 号　/　{roleTitle(model)}</small>
        <strong title={privateRig?.name??model.name}>{privateRig?'私人 · '+rigLabel(privateRig):shortName(model)}</strong></div>
      <button data-sound-model={adjacent(1)} aria-label={tr('下一台机体','下一台機體','Next robot','次の機体')} onClick={()=>setShowIndex(i=>i+1)}><ChevronRight/></button>
      <div className="bay-pages">{showcase.map((slot,i)=><button key={slot} data-sound-model={squad.lineup[slot]} aria-label={'展示 '+slot+' 号机体'} aria-pressed={i===index} onClick={()=>setShowIndex(i)}/>)}</div>
    </div>
    <div className="bay-bottom"><span><i/>{webBuild?tr('网页版 · 单人训练与联机','網頁版 · 單人訓練與連線','Web play','ブラウザ版'):offline?tr('离线训练 · 简易 AI','離線訓練 · 簡易 AI','Offline practice','オフライン練習'):localMode==='legacy'?tr('旧版单人服务','舊版單人服務','Legacy server','旧サーバー'):wide?tr('单人训练与多人联机','單人訓練與多人連線','Solo & multiplayer','ソロ・マルチプレイ'):tr('单人备战','單人備戰','Solo setup','ソロ準備')}</span><span>{catalog.simulation_hz} Hz</span><span>v{catalog.version}</span>
      <span><RotateCw size={15}/>{stageHint(!touch)}</span>{!touch&&<span><kbd>←</kbd><kbd>→</kbd>{tr('切换机体','切換機體','Switch robot','機体切替')}</span>}</div></>:
      <Assembly matrix={matrix} catalog={catalog} team={team} setEditing={setEditing} plan={plan} setPlan={setPlan} focus={focus}
        supportsTeams={supportsTeams} difficulty={supportsDifficulty?soloDifficulty:undefined} setDifficulty={setDifficulty}
        preview={preview} setPreview={setPreview} sound={id=>audio.ui(modelSound(id))}
        pending={pending||!!dialog||pickingCrew} spectate={spectate} setSpectate={setSpectate} start={()=>void launch(startSeries(formation(plan,catalog,spectate),format))}/>}
    {error&&<button className="bay-error" role="alert" onClick={()=>setError('')}>{error}　×</button>}
    {pending&&<Loading message={tr('正在部署双方阵容','正在部署雙方陣容','Deploying teams','両チームを配置中')} detail={rules.label+"　/　"+(spectate?"纯观战":pilot.seat+" 号")}/>}
    {!webBuild&&wide&&multiplayer&&<Multiplayer mode={localMode} discovery={discovery} close={()=>{setMultiplayer(false);history.replaceState(null,'',location.pathname+location.search);}}/>}
    {menu}
  </div></>;
}
