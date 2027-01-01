import {useEffect,useMemo,useRef,useState,type CSSProperties} from 'react';
import {ArrowRight,Check,Navigation2,RotateCcw,RotateCw} from 'lucide-react';
import {touch} from '../mobile/device';
import {Stick} from '../mobile/TouchControls';
import {bindGuideFlightKeys} from './guideCommand';
import {BroadcastHud} from '../broadcast';
import {CommanderStation} from '../CommanderStation';
import {CourtScene} from '../CourtScene';
import {PlayerCockpit} from '../pilot';
import {OperatorLog} from '../OperatorHud';
import {useGimbalSensitivity} from '../GimbalSensitivity';
import {DriveMenu,SeatOptions} from '../DriveHud';
import {robotImage} from '../thumbnails';
import type {PilotView} from '../types';
import {BattleReport} from './BattleReport';
import {readMusic} from './options';
import {roleTitle,type Catalog} from './formation';
import {DriveRecap} from './DriveRecap';
import {usePlayerPost} from './PlayerPost';
import {Sweep} from '../MatchGraphics';
import {frameSeason,isLeague} from '../types';
import './walkOn.css';
import {GuideCharacter} from './GuideCharacter';
import {type GuideSeat,useGuideGame} from './GuideField';
import type {GuideTarget} from './GuideFlight';
import {guideTarget,pilotFor,type Scene} from './guideMatch';
import {briefing} from './guideScript';
import {characterNames} from './crew';
import './match.css';
import '../operatorHud.css';
import '../broadcast.css';

const noop=()=>{};
type Props={catalog:Catalog;league:boolean;finish:(deploy:boolean)=>void;seat:GuideSeat;sound:boolean;onSound:()=>void};
type Game=ReturnType<typeof useGuideGame>;
export default function GuideMatchView(props:Props){
  const [attempt,retry]=useState(0);
  return <Lesson key={attempt} {...props} attempt={attempt} retry={()=>retry(n=>n+1)}/>;
}

function Lesson({catalog,league,seat,finish,sound,onSound,attempt,retry}:Props&{attempt:number;retry:()=>void}){
  const game=useGuideGame(catalog,league,attempt,seat.audio);
  const {view,ready,error,scenes,open}=game;
  const scene=view?.drill.scene??'drive',index=scenes.indexOf(scene);
  const done=!!view?.drill.done&&!view.flight;
  const finished=done&&view?.frame.status==='finished';
  const f=view?.frame,d=view?.drill,r=f&&pilotFor(f,scene),route=view?.route;
  const copy=d&&f?briefing(d,f,route):null;
  const touchHint:Partial<Record<Scene,string>>={
    drive:'购弹　选数量并确认购买',spin:'点圆箭头开启自旋，再点关闭',jump:'点击大跳',rune:'更多 → 切换目标类型 → 启动 2 秒 → 自瞄开火',
    ore:'停稳后按住取矿',exchange:d?.selected?'按工位提示操作':'装配　选择一级',command:copy?.keys,sentry:'姿态　防御',
    fit:r?.launcher==='fitted'?'开火试射':'在工作台按住安装',point:'停车守点',league:'停车守点',fortress:'停车守点'
  };
  useEffect(()=>{
    if((finished||error)&&document.pointerLockElement)document.exitPointerLock();
  },[finished,error]);
  return <div className="guide-live" data-scene={view?.transfer?'transfer':scene} data-transfer={!!view?.transfer} data-arrived={d?.arrived} data-complete={done} data-follow={!!view?.flight}>
    {view&&!error&&<Station game={game} seat={seat} leave={()=>finish(false)} finish={finish} retry={retry} sound={sound} onSound={onSound}/>}
    {(!ready||error)&&<div className="guide-loading" role="status">
      {error?<><p>{error}</p><button onClick={retry}>重新开始</button></>:'正在连接第一视角…'}
    </div>}
    {view?.transfer&&r&&<div className="guide-crossing">转入红方 {r.slot} 号 · {roleTitle(r)}</div>}
    {ready&&!error&&!open&&view&&!view.transfer&&!finished&&f&&r&&copy&&d&&<>
      {view.flight&&<div className="guide-trace">{view.flight.heavy?'42':'17'} mm　·　弹道跟拍</div>}
      <div className="guide-copy">
        <div className="guide-stage"><GuideCharacter step={index} last={false}/></div>
        <div className="guide-content" key={scene}>
          <div className="guide-step">
            <b>{characterNames.mecha}　{index+1}/{scenes.length}</b>
            <h2 aria-live="polite">{view.flight?'看弹丸落在哪块装甲上':copy.title}</h2>
            {route&&(scene!=='drive'||r.ammo>0)&&<div className="guide-direction">
              <Navigation2 size={15} fill="currentColor" style={{transform:'rotate('+route.turn+'rad)'}}/>
              {!route.final&&<strong>{route.label}</strong>}<span>{copy.focus}</span>
            </div>}
            {!view.flight&&!route&&!done&&<small>{copy.focus}</small>}
            {!view.flight&&<button aria-label="重新开局" title="重新开局" onClick={retry}><RotateCcw size={13}/></button>}
          </div>
          {view.previousSuccess&&!view.flight?<div className="guide-success" role="status"><Check size={14}/>{view.previousSuccess}</div>:
          <p>{view.flight?'跟着你刚打出的这发弹丸，看它击中绿色标记的位置。':done?copy.success:copy.text}</p>}
          {!done&&!view.flight&&<div className="guide-bind">
            <kbd>{touch&&(!route||scene==='drive'&&!r.ammo)?touchHint[scene]??'辅助瞄准　开火':copy.keys}</kbd>
            {route&&r.ammo>0&&scene==='drive'&&<span>超电　{Math.round(r.supercap_energy_j??0)} J</span>}
          </div>}

        </div>
      </div>
    </>}
  </div>;
}

// The guide replaces only the match transport. The camera, operator panels,
// input capture, menus, touch layout and aiming all come from the player seat.
function Station({game,seat,leave,finish,retry,sound,onSound}:{game:Game;seat:GuideSeat;leave:()=>void;finish:Props['finish'];retry:()=>void;sound:boolean;onSound:()=>void}){
  const {view,api,feed,onReady,ready,open,stats,director,events}=game;
  const {frame,drill,flight,transfer,route,matchId,journal}=view!;
  const {hud,audio,effects,setEffects,onMusic}=seat;
  const robot=pilotFor(frame,drill.scene),commander=robot.role==='aerial';
  const sensitivity=useGimbalSensitivity();
  const eye=useRef<PilotView|null>(null),jumpMarks=useRef(false);
  const marker=useRef<GuideTarget>({node:null});
  const [music,changeMusic]=useState(readMusic),[aim,setAim]=useState(true),[map,setMap]=useState(true);
  const [pin,setPin]=useState<string|null>(null),[confirming,confirm]=useState(false);
  const [images,setImages]=useState<Record<string,string>>({});
  const finished=frame.status==='finished';
  // A local lesson has no server replay id. The normal post-match flow
  // uses its offline event highlights, with the same stats and MVP.
  const post=usePlayerPost(finished?{frame,metadata:view!.metadata,events,match_id:null,busy:false,
    revision:frame.tick,paused:true,speed:1,error:null,sandbox:'training'}:undefined,false,events,stats,images,audio,
    characterNames.mecha+'　'+(isLeague(frame)?'先看剩余控制度，先归零的一方输。':'先看基地是否被摧毁，再看累计控制度。')+'同分再比伤害和存活血量。');
  const [notice,report]=useState('');
  const viewport=useRef<HTMLDivElement>(null);
  const zoom=()=>({panel:Math.max(.55,Math.min(1.25,innerWidth/1000,innerHeight/520)),operator:Math.min(innerWidth/1920,innerHeight/1020),full:!!document.fullscreenElement});
  const [scale,resize]=useState(zoom);
  useEffect(()=>{
    const update=()=>resize(zoom());
    window.addEventListener('resize',update);document.addEventListener('fullscreenchange',update);
    return()=>{window.removeEventListener('resize',update);document.removeEventListener('fullscreenchange',update);};
  },[]);
  useEffect(()=>{
    if(!notice)return;
    const t=setTimeout(()=>report(''),3000);return()=>clearTimeout(t);
  },[notice]);
  useEffect(()=>{
    if(touch)return;
    let active=true;
    void Promise.all(frame.robots.map(async r=>[r.id,r.model_asset?await robotImage(r.model_asset,r.team,'card',r.slot).catch(noop):undefined] as const))
      .then(rows=>{if(active)setImages(Object.fromEntries(rows.filter((row):row is readonly [string,string]=>!!row[1])));});
    return()=>{active=false;};
  },[]);
  const toggle=()=>{
    // Keep both the lesson and its controls above the modal backdrop.
    const screen=viewport.current?.closest<HTMLElement>('.guide-screen');
    if(document.fullscreenElement)void document.exitFullscreen().catch(e=>report(e.message));
    else void screen?.requestFullscreen().catch(e=>report(e.message));
  };
  const envelope=useMemo(()=>{
    let sequence=0;
    return Object.assign(()=>({match_id:matchId,player_id:robot.id,sequence:++sequence}),{submit:api.current.submit});
  },[api,matchId,robot.id]);
  const active=ready&&!flight&&!transfer&&!drill.done;
  const command=drill.command,tracking=commander?drill.commandCamera:undefined;
  const manual=commander&&command.manual&&active&&!open;
  const hideStation=commander&&(command.manual||!!tracking&&(tracking.kind!=='dart'||tracking.released));
  useEffect(()=>{
    if(!manual)return;
    return bindGuideFlightKeys(command);
  },[manual,command]);
  useEffect(()=>{
    if(!hideStation)return;
    const pause=(e:KeyboardEvent)=>{
      if(e.code==='KeyP'&&!e.repeat)api.current.menu(!open);
    };
    window.addEventListener('keydown',pause);
    return ()=>window.removeEventListener('keydown',pause);
  },[api,hideStation,open]);
  marker.current.court=frame.court;
  marker.current.commandCamera=finished?undefined:tracking;
  marker.current.path=active&&(drill.scene!=='drive'||robot.ammo)?route?.path:undefined;
  marker.current.position=active&&robot.alive&&!route?guideTarget(frame,drill.scene):undefined;
  const settings={mainMenu:leave,season:frame.season??'2027' as const,effects,setEffects,music,setMusic:(n:number)=>{changeMusic(n);onMusic(n);},aim,setAim,map,setMap};
  const mode=commander?'operator-air':'operator-ground';
  return <div id="viewport" ref={viewport} data-hide-map={!map} data-hide-aim={!aim}
    className={finished?'viewport drive-view watch-active pilot-panel-open':'viewport drive-view pilot-active pilot-team-red '+mode+(open||!active?' pilot-panel-open':commander?'':' pilot-aiming')}
    style={{'--hud-zoom':scale.panel*hud,'--operator-scale':scale.operator,'--instrument-scale':scale.operator*hud} as CSSProperties}>
    {(!finished||post.phase)&&<CourtScene frame={frame} feed={feed} mode={finished?'orbit':'fpv'} selected={finished?'':robot.id}
      pilot={finished?null:robot.id} shot={post.camera} flight={flight} transfer={transfer} jumpMarks={jumpMarks}
      guideTarget={finished?undefined:marker.current} audio={audio} onSelect={noop} onCanvas={noop} onRender={noop} onReady={onReady}/>}
    {post.overlay}
    {post.phase==='victory'&&<div className={'court-reveal verdict '+(frame.winner??'draw')} aria-hidden><Sweep/></div>}
    {finished&&!post.phase&&<DriveRecap frame={frame} robot={robot}
      config={{season:frameSeason(frame),map:frame.court.name,team:robot.team,slot:robot.slot}}
      result={!frame.winner?'平局':frame.winner===robot.team?'胜利':'落败'}>
      <button className="bay-action" onClick={retry}>再来一局<RotateCw size={20}/></button>
      <section><button onClick={()=>finish(true)}>调整阵容</button><button onClick={leave}>返回首页 <ArrowRight size={16}/></button></section>
    </DriveRecap>}
    {active&&!route&&<div className="guide-target" hidden ref={node=>{marker.current.node=node;}}/>}
    {ready&&!finished&&!flight&&!transfer&&<SeatOptions.Provider value={settings}>
      <BroadcastHud paused={open} fpv={commander?undefined:robot} frame={frame} metadata={null} stats={stats} director={director}
        images={images} selected={robot.id} onSelect={noop} round="Round 1/1" pilot={robot.team} player={robot.id} pin={pin} mapVisible={!touch||map}/>
      {!touch&&!commander&&<OperatorLog journal={journal}/>}
      {active&&!open&&<BattleReport key={robot.id} frame={frame} robot={robot} images={images} pin={pin} onPin={setPin}/>}
      {commander?<>{!hideStation&&<CommanderStation guide gimbal={feed.current.hangarGimbal!} mouseScale={sensitivity.scale} frame={frame} hangar={robot} events={events} matchId={matchId}
        envelope={envelope} feedback={audio} paused={open||!active} onPause={()=>api.current.menu(!open)} onFullscreen={toggle}/>}
        {manual&&touch&&<div className="touch-controls guide-drone">
          <Stick move={(x,y)=>command.steer(y,x)}/>
          <button className="guide-attack" data-ready={command.canAttack} onClick={()=>command.attack()}>突击</button>
          <button className="guide-pause" onClick={()=>api.current.menu(true)}>暂停</button>
        </div>}
        {open&&<DriveMenu robot={robot} sensitivity={sensitivity} paused masked canBuy={false} atSupply={false} legs={false}
          climb={false} sentry={false} clearing={false} gold={frame.teams.red.resources} reviveCost={0}
          fullscreen={scale.full} onFullscreen={toggle} sound={sound} onSound={onSound}
          onResume={()=>api.current.menu(false)} confirming={confirming} onConfirm={confirm} onExit={leave}/>}</>:
        <PlayerCockpit localPhysics frame={frame} feed={feed} active={robot.id} view={eye} open={open} onOpen={api.current.menu}
          paused={open} onError={report} fullscreen={scale.full} onFullscreen={toggle} countdown={null}
          portrait={images[robot.id]} matchId={matchId} onExit={leave} sound={sound} onSound={onSound}
          sensitivity={sensitivity} sendInput={api.current.input} jumpMarks={jumpMarks} feedback={audio}/>}
      {notice&&<div className="bay-error" role="alert">{notice}</div>}
    </SeatOptions.Provider>}
  </div>;
}
