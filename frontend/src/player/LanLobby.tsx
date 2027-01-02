import {askSoul} from '../decision.mjs';
import {modelTeam,rigLabel,stripName} from './lineupNames';
import {useGarage} from './garage';
import {mountLayout,matchesMounts} from './privateOptics';
import {inspectArmor} from './privateArmor';
import {decode,encode,seatKey,roomRigs,type Rig} from './privateRig';
import {lazy,Suspense,useLayoutEffect,useEffect,useRef,useState,type ReactNode} from 'react';
import {ArrowRight,Check,Crown,History,LogOut,Network,Volume2,VolumeX} from 'lucide-react';
import {PLAYER_TEAM_NAMES,RMUL_MAP,type TeamId} from '../types';
import {playerWindow,touch} from '../mobile/device';
import {options as playerOptions} from './options';
import {lineupPortrait} from './lineupPortrait';
import {robotImage} from '../thumbnails';
import {RefereeControls,RulingLog} from '../RefereeControls';
import type {Live} from '../hostTypes';
import {gimbals,canPilot,leagueCatalog,modelsFor,roleTitle,sides,teamTitle,type Catalog} from './formation';
import {ArmorPicker} from './ArmorPicker';
import {DifficultyPicker} from './DifficultyPicker';
import type {RoomDifficulty} from './aiDifficulty';
import {CompetitionPicker} from './CompetitionPicker';
import {CrewPicker} from './CrewPicker';
import {readCrew,type Crew} from './crew';
import {HomeButton} from './MenuBar';
import {Transfer} from './Transfer';
import {Backdrop,Loading} from './Identity';
import {localConnection,request,type DriverConnection,type Formation,type LanPlayer} from './transport';
import './lan.css';
import {Rooms,type Channel} from './Rooms';
import {RoomLatency,type LinkSample} from './Latency';

const KEY='court.lan.seat.v1';
const Watch=lazy(()=>import('../HostWatch'));
type Member=LanPlayer&{host:boolean;ready:boolean;ping?:LinkSample};
type Lobby=RoomDifficulty&{armor_style?:import('../types').ArmorStyle;rooms?:Channel[];channel?:Channel;rig_downloads?:Record<string,string>;map?:string;busy:boolean;dedicated:boolean;players:Member[];you:LanPlayer|null;player_id?:string;
  desk_links?:{name:string;role:'referee'|'observer';host:boolean;ping:LinkSample}[];
  creation?:{relay?:boolean;phone?:boolean;available?:boolean;hosting?:boolean;assigned?:boolean;number:number;free:boolean;position:number;count:number;seconds:number;
    creator:string|null;owner:boolean;role:'referee'|'observer'|null;referee:string|null;referee_open:boolean;
    watching:number;limit:number;live?:Live;grant?:string;sequence?:number};
  watch_match?:string;watch_free?:number;
  match?:{match_id:string;sequence:number;players:LanPlayer[];ai_difficulty?:RoomDifficulty['ai_difficulty']}};
type Props={supportsDifficulty:boolean;supportsTeams:boolean;armorPreference:ReactNode;audio:import('../media').SoulAudio;mainMenu:()=>Promise<void>;lobbyHome:{current:(()=>void)|null};crew:Crew;applyCrew:(next:Crew)=>void;catalog:Catalog;cloud?:'browser'|'client';sound:boolean;onSound:()=>void;settings:ReactNode;onHistory:()=>void;onHome:()=>void;
  play:(session:{config:Formation;connection:DriverConnection})=>void};
const same=(a:LanPlayer|null,b:LanPlayer)=>a?.team===b.team&&a.slot===b.slot;

function portraitUrl(catalog:Catalog,model:number){
  return catalog.builtin_skins?.find(s=>s.base_model===model&&s.id==='balance')?.asset??catalog.models[model].asset;
}
function Portrait({url,team,slot,matrix}:{matrix:boolean;url:string;team:TeamId;slot:number}){
  const [src,setSrc]=useState('');
  const art=matrix?lineupPortrait(team,slot,url,true):undefined;
  useEffect(()=>{
    let active=true;
    if(touch||art)return;
    void robotImage(url,team,'card',slot,matrix).then(image=>{if(active)setSrc(image);}).catch(()=>{});
    return()=>{active=false;};
  },[url,team,slot,matrix,!!art]);
  if(art)return <span className="lan-unit" aria-hidden style={{...art,aspectRatio:"8 / 5",height:"auto"}}/>;
  return <span className="lan-unit">{src&&<img src={src} alt=""/>}</span>;
}

export default function LanLobby({supportsDifficulty,supportsTeams,armorPreference,audio,mainMenu,lobbyHome,crew,applyCrew,catalog,cloud,sound,onSound,settings,onHistory,onHome,play}:Props){
  const {location}=playerWindow();
  const [room,setRoom]=useState<Lobby>(),[name,setName]=useState(''),[error,setError]=useState(''),[offline,setOffline]=useState(false);
  const [pending,setPending]=useState(false);
  const cache=useRef(new Map<string,Rig>());
  const [rigError,setRigError]=useState('');
  const [watch,setWatch]=useState('');
  const [choices,setChoices]=useState<Record<string,string>>({});
  const heads=catalog.builtin_skins?.filter(s=>gimbals[s.base_model]?.three===s.id)??[];
  const token=useRef<string|null>(null),requestNo=useRef(0),locked=useRef(false);
  const [pickLeague,setPickLeague]=useState(false);
  const empty=room&&!room.dedicated&&!room.busy&&!room.players.length&&(!room.creation||room.creation.free);
  const league=empty&&!room?.channel?pickLeague:room?.map===RMUL_MAP;
  const field=league?leagueCatalog(catalog):catalog,rules=field.seasons['2027'];
  const map=league?{map:RMUL_MAP}:{};
  const you=room?.you??null,me=room?.players.find(p=>same(you,p));
  const ready=room?.players.filter(p=>p.ready).length??0;
  const bytes=room?.players.reduce((n,p)=>n+(p.rig_bytes??0),0)??0;
  const synced=room?.players.filter(p=>p.rigs_synced).length??0;
  const waiting=bytes>0&&synced!==room?.players.length;
  const canStart=!!me?.host&&me.ready&&!waiting&&ready===room?.players.length;
  const {stored}=useGarage();
  const upload=useRef<HTMLInputElement>(null);
  const [sending,setSending]=useState(false);
  const disabled=!room||pending||room.busy||offline||sending;
  useLayoutEffect(()=>{
    const root=playerWindow().document.documentElement;
    if(watch)root.dataset.soulRound='playing';
    else if(root.dataset.soulRound==='playing')root.dataset.soulRound='left';
    if(!watch&&!disabled&&!room?.match&&!me?.ready)root.dataset.soulLobby='1';
    return()=>{delete root.dataset.soulLobby;};
  },[watch,disabled,room?.match,me?.ready]);
  const shareable=me&&!room?.busy&&!room?.dedicated&&!me.ready&&rules.roles[me.slot]!=='aerial';
  const creation=room?.creation;
  const role=creation?.role;
  const watching=role==='observer';
  const referee=role==='referee';
  const canWatch=watching||!!room?.watch_free;
  const canHost=!creation?.relay||cloud==='client'||creation.phone;
  const needsComputer=creation?.relay&&creation.phone&&!creation.available;
  const available=(!room?.channel||room.channel.mine)&&canHost&&!needsComputer&&creation?.free&&(!creation.count||creation.position===1);
  const queuing=!!creation?.position;
  function remember(value:string|null){
    token.current=value;
    try{if(value)sessionStorage.setItem(KEY,value);else sessionStorage.removeItem(KEY);}catch{}
  }
  async function hosting(){
    if(!creation||pending)return;
    if(!creation.hosting&&!await askSoul('开启单局托管？','下一位手机房主可以用这台电脑运行仿真和 AI。请保持客户端运行和网络畅通，本局结束后自动关闭托管。','开启托管'))return;
    locked.current=true;setPending(true);setError('');
    try{await request('/api/local/hosting',{enabled:!creation.hosting});}
    catch(e){setError((e as Error).message);}
    finally{locked.current=false;setPending(false);void sync('state');}
  }
  function desk(role:'observer'|'referee'|'open'|'close'|'start'|'leave'){
    void sync('desk',{role,room_number:creation!.number,create:creation!.free,name:name.trim(),...map});
  }
  async function sync(action:'armor'|'difficulty'|'state'|'join'|'ready'|'leave'|'start'|'desk',body:object={}){
    if(locked.current){if('private_rig' in body)throw Error('正在切换机位');return;}
    if(!league&&(action==='difficulty'||action==='ready'||action==='start'||(action==='desk'&&'role' in body&&body.role==='start'))){
      body={...body,difficulty_revision:room?.difficulty_revision,channel_id:room?.channel?.id,room_number:creation?.number};
    }
    if(creation?.relay&&'create' in body&&body.create){
      if(!available)return;
      if(!await askSoul('创建房间？',creation.phone?'你负责开赛，队友的托管电脑负责仿真和 AI。托管电脑掉线后比赛暂停，30 秒内未重连将结束本局。':
        '这台电脑将运行全场仿真和 AI。电脑性能和网络会影响所有玩家，请保持客户端运行。断线 30 秒未恢复将结束本局。','创建房间'))return;
    }
    const id=++requestNo.current;
    const changing=action!=='state'||'queue' in body;
    if(changing){locked.current=true;setPending(true);setError('');}
    const poll=changing?undefined:new AbortController();
    const timeout=poll?window.setTimeout(()=>poll.abort(),15000):undefined;
    try{
      const data=await request<Lobby>('/api/lan/'+action,action==='desk'?body:{...body,rig_cache:[...cache.current.keys()],player_id:token.current??undefined},poll?.signal);
      if(id!==requestNo.current)return;
      if('private_rig' in body&&body.private_rig&&!data.you?.rig_id)throw Error('房间服务未启用私人机体，请更新房主客户端和服务端');
      if(data.rooms){remember(null);setWatch('');}
      if(data.player_id)remember(data.player_id);
      if(action==='leave')remember(null);
      const joined=readCrew(data.you?.crew);
      if(action==='join'&&joined)applyCrew(joined);
      const downloads=data.rig_downloads;
      delete data.rig_downloads;
      setOffline(false);setRoom(data);
      const active=new Set(data.you?data.players.map(p=>p.rig_id):[]);
      for(const key of cache.current.keys())if(!active.has(key))cache.current.delete(key);
      if(downloads){
        for(const [key,payload] of Object.entries(downloads)){
          try{
            const r=await decode(payload);
            const owner=data.players.find(p=>p.rig_id===key);
            const plates=owner?.private_armor;
            if(!matchesMounts(mountLayout(r),owner?.private_mounts))throw Error('模块位置不一致');
            if(!plates||inspectArmor(r).some((row,i)=>row.some((x,j)=>!(Math.abs(x-plates[i][j])<1e-8))))throw Error('装甲坐标不一致');
            if(id!==requestNo.current)return;
            cache.current.set(key,r);
          }catch{
            const owner=data.players.find(p=>p.rig_id===key);
            if(id===requestNo.current)setRigError((owner?teamTitle(owner.team)+owner.slot+' 号':'')+'私人机体校验失败，请重新装配或恢复原装');
            return;
          }
        }
      }
      if(!data.players.some(p=>p.rig_id&&!cache.current.has(p.rig_id)))setRigError('');
      if(watch&&data.creation?.free)setWatch('');
      if(data.you){
        const {team,slot,name}=data.you;
        setName(name);
        if(data.match&&token.current){
          const {players,match_id,sequence}=data.match;
          // Polling starts before the room has resolved. Use the reply that
          // actually owns this match, including after a reconnect.
          const defaults=(data.map===RMUL_MAP?leagueCatalog(catalog):catalog).seasons['2027'].default_lineup;
          const lineup={red:{...defaults},blue:{...defaults}};
          for(const p of players)lineup[p.team][p.slot]=p.model;
          const config:Formation={team,slot,armor_style:data.armor_style,season:'2027',players,...(data.map===RMUL_MAP?{map:RMUL_MAP}:{}),lineup:lineup[team],
            ai_difficulty:data.match.ai_difficulty??data.ai_difficulty,
            opponent_lineup:lineup[team==='red'?'blue':'red'],modes:{red:{},blue:{}},red_skins:{},blue_skins:{}};
          const rigs=new Map<string,Rig>();
          for(const p of players)if(p.rig_id){
            const r=cache.current.get(p.rig_id);
            if(r)rigs.set(seatKey(p.team,p.slot),r);
            else if(data.players.some(seat=>seat.rig_id===p.rig_id))return;
          }
          if(id!==requestNo.current)return;
          roomRigs.set(config,rigs);
          const connection=localConnection({match_id,player_id:token.current},config,{sequence,expired:()=>{
            remember(null);onHome();
          }});
          locked.current=true;
          play({config,connection});
          return;
        }
      }
    }catch(e){
      if(id!==requestNo.current)return;
      const reason=e as Error&{status?:number};
      if(cloud==='browser'&&reason.status===401){location.replace('/');return;}
      if(action==='state'&&reason.status===409){remember(null);setRoom(undefined);setError('');}
      else if(action==='state')setOffline(true);
      else setError(reason.message);
      if('private_rig' in body)throw reason;
    }finally{
      window.clearTimeout(timeout);
      if(id===requestNo.current&&changing){locked.current=false;setPending(false);}
    }
  }
  useEffect(()=>{
    if(watch&&!cloud)return;
    try{token.current=sessionStorage.getItem(KEY);}catch{}
    let timer=0,active=true;
    async function poll(){
      await sync('state');
      if(active)timer=window.setTimeout(poll,watch?4000:1200);
    }
    void poll();
    return()=>{active=false;requestNo.current++;window.clearTimeout(timer);};
  },[watch]);
  function join(team:TeamId,slot:number,model:number,three=false,selection=readCrew(me?.crew)??crew){
    void sync('join',{team,slot,model,crew:selection,...(me?.has_rig&&(me.team!==team||me.slot!==slot||me.model!==model||(me.friction_wheels===3)!==three)?{private_rig:null}:{}),...map,...(three?{friction_wheels:3}:{}),name:name.trim()||teamTitle(team)+slot+' 号',
      ...(creation?{create:creation.free,room_number:creation.number}:{})});
  }
  async function share(source:Rig|File|null){
    if(!me||!shareable||disabled)return;
    setSending(true);setError('');
    try{
      const r=source instanceof File?await (await import('./urdf')).importRig(source):source;
      const model=r?.baseModel??me.model;
      if(!modelsFor(field,'2027',me.slot).some(m=>m.slot===model))throw Error('基础机型与当前机位不兼容');
      if(r?.motions?.some(m=>m.body)&&!catalog.models[model].transform_allowed)throw Error('该机型不能收低');
      const private_armor=r?inspectArmor(r):undefined;
      const private_mounts=r?mountLayout(r):undefined;
      const payload=r?await encode(r):null;
      const size=payload?.length??0,total=bytes-(me.rig_bytes??0)+size;
      if(size>2800000||total>6000000)throw Error('超过上传上限，每台 2.8 MB，房间合计 6 MB');
      if(r&&!await askSoul('共享机体到当前房间？','「'+r.name+'」的基础机型为 '+catalog.models[model].name+' · '+(size/1e6).toFixed(3)+' / 2.8 MB，房间 '+(total/1e6).toFixed(3)+' / 6 MB。\n已入座的驾驶员将收到名称、网格和配置，可保存副本。','共享机体'))return;
      await sync('join',{team:me.team,slot:me.slot,model,name:me.name,crew:me.crew,friction_wheels:model===me.model?me.friction_wheels:undefined,
        private_rig:payload,private_armor,private_mounts,...map,...(creation?{create:false,room_number:creation.number}:{})});
    }catch(e){setError((e as Error).message);}finally{setSending(false);}
  }
  async function directory(body:object){
    if(locked.current)return false;
    locked.current=true;requestNo.current++;setPending(true);setError('');
    try{
      const next=await request<Lobby>('/api/lan/state',body);
      if(!next.you)remember(null);
      if(next.channel?.id!==room?.channel?.id){cache.current.clear();setChoices({});setRigError('');}
      setRoom(next);setOffline(false);return true;
    }catch(e){setError((e as Error).message);return false;}
    finally{locked.current=false;setPending(false);}
  }
  async function goHome(){
    if(locked.current)return;
    if((me||role||queuing)&&!await askSoul('返回首页？',queuing?'离开后将退出排队。':'离开后将释放当前席位。','返回首页','取消','danger'))return;
    locked.current=true;requestNo.current++;setPending(true);
    try{
      if(me)await request('/api/lan/leave',{player_id:token.current});
      if(role)await request('/api/lan/desk',{role:'leave',room_number:creation!.number,create:false,name:name.trim(),...map});
      if(queuing)await request('/api/lan/state',{queue:false,player_id:token.current??undefined});
    }catch{
      if(!await askSoul('仍要返回首页？','未能确认席位是否已释放。','返回首页','取消','danger')){
        locked.current=false;setPending(false);return;
      }
    }
    remember(null);
    try{await mainMenu();}finally{locked.current=false;setPending(false);}
  }
  useEffect(()=>{lobbyHome.current=goHome;return()=>{lobbyHome.current=null;};});
  useEffect(()=>{
    function back(event:KeyboardEvent){
      if(event.key!=='Escape'||event.defaultPrevented||event.repeat||watch||pending||document.querySelector('dialog[open]'))return;
      if(event.target instanceof HTMLSelectElement||event.target instanceof HTMLInputElement)return;
      event.preventDefault();
      if(room?.channel&&!me&&!role&&!queuing)void directory({directory:'exit',id:room.channel.id});
      else void goHome();
    }
    window.addEventListener('keydown',back);
    return ()=>window.removeEventListener('keydown',back);
  });
  if(watch)return <><RoomLatency token={token} hidden/><Suspense fallback={<Loading message="正在加载比赛场地"/>}>
    <Watch key={watch} audio={audio} onHome={goHome} match={watch} difficulty={room?.ai_difficulty} onExit={()=>{setRoom(undefined);setWatch('');}}/>
  </Suspense></>;
  if(!room)return <Transfer title={offline?'连接中断，正在重连':cloud?'正在进入云房间':'正在进入局域网房间'}
    detail={offline?'请检查网络连接':'正在读取房间信息'}><HomeButton onHome={goHome} busy={pending}/></Transfer>;
  return <div className="bay lan"><Backdrop/><main>
    <header className="lan-head menu-bar">
      <HomeButton onHome={goHome} busy={pending}/>
      <h1>{cloud?'云房间':'局域网联机'}</h1>
      <div className="lan-server"><Network size={15}/>{cloud?'多人联机':location.host}</div>
      <div className="bay-tools">
        {room?.rooms&&armorPreference}
        {creation?.relay&&cloud==='client'&&<button disabled={pending||offline||creation.assigned}
          onClick={()=>void hosting()}>{creation.assigned?'本机托管中':creation.hosting?'关闭托管':'开启托管'}</button>}
        {!cloud&&<button onClick={onHistory} disabled={!!me||pending} title={me?'离开机位后可查看回放':'比赛回放'}><History size={18}/>比赛回放</button>}
        <CrewPicker crew={readCrew(me?.crew)??crew} disabled={disabled||!!role||!!me?.ready}
          apply={next=>me?join(me.team,me.slot,me.model,me.friction_wheels===3,next):applyCrew(next)}/>
        {settings}
        <button data-sound="none" aria-label={sound?'关闭声音':'开启声音'} onClick={onSound}>{sound?<Volume2 size={18}/>:<VolumeX size={18}/>}</button>
      </div>
    </header>
    {(room?.rooms||room?.channel)&&<Rooms supportsTeams={supportsTeams} supportsDifficulty={supportsDifficulty} key={room.channel?.id??'list'} rooms={room.rooms} channel={room.channel} pending={pending} error={offline?'连接中断，正在重试':error} send={directory}/>}
    {!room?.rooms&&<>
    <div className="lan-title"><div><small>{rules.label}</small><h1>选择机位</h1>
      <CompetitionPicker league={league} disabled={!!room?.channel||!empty||disabled} onChange={setPickLeague}/></div>
      <section className="lan-match-settings" aria-label="比赛设置">
      {!league&&<DifficultyPicker room teams={room.team_difficulty} value={room.ai_difficulty}
        disabled={disabled||room.dedicated||!(creation?.owner??me?.host)||room.difficulty_revision===undefined}
        onChange={ai_difficulty=>void sync('difficulty',{ai_difficulty})}/>}
      {room?.armor_style&&<ArmorPicker value={room.armor_style}
        disabled={disabled||room.dedicated||!(creation?.owner??me?.host)} room
        onChange={armor_style=>void sync('armor',{armor_style,room_number:creation?.number})}/>}
      </section>
      {shareable&&<input hidden ref={upload} type="file" accept=".soulrig" onChange={e=>{
        const file=e.target.files?.[0];e.target.value='';
        if(file)void share(file);
      }}/>}
      <label>玩家昵称<input maxLength={16} value={name} onChange={e=>{setName(e.target.value);setError('');}}
        disabled={!!me||!!role||pending} placeholder="选填，默认用席位名" autoComplete="off"/></label>
    </div>
    <RoomLatency token={token} offline={offline} links={[
      ...(room?.players??[]).map(p=>({...p,label:teamTitle(p.team)+p.slot+' 号'})),
      ...(room?.desk_links??[]).map(p=>({...p,label:p.role==='referee'?'裁判':'观众'}))
    ]}/>
    {room?.channel&&!me&&!role&&<div className="lan-queue">
      <strong>{room.busy?'比赛进行中':room.channel.reserved?(room.channel.mine?'请选择机位、裁判席或观众席':'等待房主选席'):'选择机位加入比赛'}</strong>
      {room.watch_match&&<button disabled={!room.watch_free||pending||offline} onClick={()=>setWatch(room.watch_match!)}>进入观战</button>}
    </div>}
    {!room?.channel&&creation&&!me&&!role&&<div className="lan-queue" role="status">
      <div><strong>{available?(queuing?'轮到你创建房间 · '+creation.seconds+' 秒':'可以创建房间'):
        creation.free?'等待队员创建房间':room?.busy?'比赛进行中':'房主 · '+(creation.creator??room?.players.find(p=>p.host)?.name)}</strong>
        <span>{!canHost?'用手机或桌面完整版创建房间。这里可以加入或观战。':
          needsComputer&&creation.free?'暂无托管电脑，请队友在桌面完整版点「开启托管」。':
          creation.hosting&&!creation.assigned?'已开启单局托管，等待手机房主创建。请保持客户端运行。':
          available?'选择裁判席、观众席或下方玩家机位创建房间。三种身份都能开赛。':queuing?'创建排队第 '+creation.position+' 位 · 观战保留排位，加入机位取消排队。':
          '同一时间开放一间房。'+(!room?.busy&&!creation.free?'可直接加入当前房间，或':'可')+'排队创建下一间。'}</span></div>
      {canHost&&(!creation.free||creation.count>0||queuing)&&(!available||queuing)&&<button disabled={pending||offline} onClick={()=>void sync('state',{queue:!queuing})}>
        {queuing?'取消排队':'排队创建'}{!queuing&&creation.count?' · '+creation.count+' 人等待':''}</button>}
      {room?.watch_match&&<button disabled={!room.watch_free||pending||offline} onClick={()=>setWatch(room.watch_match!)}>
        {room.watch_free?'进入观战':'观战席已满'}</button>}
    </div>}
    {creation&&<section className="lan-desk" aria-label="裁判和观众席">
      <div className={referee?'selected':''}>
        <span><strong>裁判席　{creation.referee?'1':'0'} / 1</strong>
          <small>{referee?'你 · 比赛开始后可判罚':creation.referee??(creation.referee_open?'开放入席':'负责判罚与调值')}</small></span>
        {creation.owner&&!creation.referee&&!room?.busy&&<button disabled={pending||offline}
          onClick={()=>desk(creation.referee_open?'close':'open')}>{creation.referee_open?'收回裁判席':'开放裁判席'}</button>}
        {!me&&!creation.referee&&(available||creation.owner||creation.referee_open&&!room?.busy)&&
          <button disabled={pending||offline} onClick={()=>desk('referee')}>{available?'以裁判创建':watching?'切换为裁判':'加入裁判席'}</button>}
      </div>
      <div className={watching?'selected':''}>
        <span><strong>观众席　{creation.watching} / {creation.limit}</strong>
          <small>{watching?'你 · 只读观战':'支持第一视角和自由镜头'}</small></span>
        {!me&&!watching&&(available||!creation.free&&(!role&&!room?.busy&&!queuing||creation.owner))&&
          <button disabled={pending||offline||creation.watching>=creation.limit} onClick={()=>desk('observer')}>
            {available?'以观众创建':referee?'切换为观众':'加入观众席'}</button>}
        {role&&room?.watch_match&&<button disabled={!canWatch||pending||offline} onClick={()=>setWatch(room.watch_match!)}>
          {canWatch?'进入观战':'观众席已满'}</button>}
      </div>
      {role&&<div className="desk-owner">
        <span><strong>{creation.owner?'房主 · ':''}{referee?'裁判':'观众'}</strong>
          <small>{room?.busy?'比赛进行中':room?.players.length?ready+' / '+room.players.length+' 人已准备':'等待玩家加入'}</small></span>
        <button disabled={pending||offline} onClick={()=>desk('leave')}>{creation.owner?'退出主持':'离开席位'}</button>
        {creation.owner&&!room?.busy&&<button className="desk-start" disabled={disabled||waiting||!ready||ready!==room?.players.length}
          onClick={()=>desk('start')}>开始比赛</button>}
      </div>}
    </section>}
    {referee&&creation?.live&&creation.grant&&<section className="desk-rulings">
      <RefereeControls key={creation.grant} live={creation.live} grant={creation.grant} roomSequence={creation.sequence}
        offline={pending||offline} refresh={()=>void sync('state')} revoke={()=>void sync('state')}/>
      <RulingLog live={creation.live}/>
    </section>}
    <div className="lan-teams">
      {sides.map(team=><section className={'lan-'+team} key={team} aria-label={teamTitle(team)}>
        <header><strong>{PLAYER_TEAM_NAMES[team]}</strong>{teamTitle(team)}<span>{room?.players.filter(p=>p.team===team).length??0} / {rules.slots.filter(n=>canPilot(rules,n)).length} 玩家</span></header>
        {rules.slots.map(slot=>{
          const key=team+'-'+slot;
          const owner=room?.players.find(p=>p.team===team&&p.slot===slot);
          const mine=!!owner&&same(you,owner);
          const choice=owner?(owner.friction_wheels===3?gimbals[owner.model].three:String(owner.model)):choices[key]??String(rules.default_lineup[slot]);
          const head=heads.find(s=>s.id===choice),three=!!head,model=head?.base_model??Number(choice);
          const options=modelsFor(field,'2027',slot),unit=catalog.models[model],automatic=!canPilot(rules,slot);
          const title=teamTitle(team)+slot+' 号';
          const personal=mine&&shareable;
          const saved=personal?stored.filter(r=>options.some(o=>o.slot===r.baseModel)):[];
          const shared=owner?.rig_id?cache.current.get(owner.rig_id):undefined;
          const url=head?.asset??portraitUrl(catalog,model);
          return <div className={'lan-seat'+(mine?' mine':'')} key={slot} data-seat={key}>
            <b>{String(slot).padStart(2,'0')}</b>
            {url&&<Portrait matrix={room?.armor_style==='matrix'&&unit.role!=='aerial'} key={model} team={team} slot={slot} url={url}/>}
            <div className="lan-model">{roleTitle(unit)}{owner?.has_rig&&' · 私人'}
              {!automatic&&(options.length>1||personal)&&(!owner||mine)&&!me?.ready&&!room?.busy?
                <select data-model-picker="" aria-label={title+'机体'} disabled={disabled||!!role} value={owner?.has_rig?'shared':choice} onChange={e=>{
                  const value=e.target.value,selected=heads.find(s=>s.id===value);
                  if(value==='file'){upload.current?.click();return;}
                  const rig=saved.find(r=>'private/'+r.name===value);
                  if(rig){void share(rig);return;}
                  if(owner?.has_rig&&value===choice){void share(null);return;}
                  setChoices(prev=>({...prev,[key]:value}));
                  if(mine)join(team,slot,selected?.base_model??Number(value),!!selected);
                }}>
                  {owner?.has_rig&&<option value="shared" disabled>私人 · {shared?.name??'同步中'}</option>}
                  {options.flatMap(o=>heads.some(s=>s.base_model===o.slot)?[
                  <option key={o.slot} value={o.slot}>{stripName(o)} · 二摩擦</option>,
                  <option key={gimbals[o.slot].three} value={gimbals[o.slot].three}>{stripName(o)} · 三摩擦</option>
                ]:[<option key={o.slot} value={o.slot}>{stripName(o)}</option>])}
                  {personal&&<optgroup label="私人 · 开赛前上传">
                    {saved.map(r=><option key={r.name} value={'private/'+r.name}>私人 · {rigLabel(r)}</option>)}
                    <option value="file">从 .soulrig 文件共享…</option>
                  </optgroup>}
                </select>
                :<small title={shared?.name??unit.name}>{shared?rigLabel(shared):modelTeam(unit)}{three?' · 三摩擦':''}</small>}
            </div>
            {automatic?<span className="lan-owner">全自动 AI</span>:owner?<div className="lan-owner"><strong title={owner.name}>{owner.host&&!room?.dedicated&&<Crown size={14}/>}{owner.name}</strong>
              <small className={owner.ready?'ok':''}>{mine?'你 · ':''}{room?.busy?'比赛中':owner.rigs_synced===false?'接收机体中':owner.ready?'已准备':'未准备'}</small></div>
              :<button data-sound-model={model} disabled={disabled||!!role||me?.ready||!!creation?.free&&!available}
                aria-label={(creation?.free&&!room?.channel?(canHost?'创建房间并加入':'等待开房'):'加入')+title} onClick={()=>join(team,slot,model,three)}>
                {room?.busy?'AI':me?'换位':creation?.free&&!room?.channel?(canHost?'创建':'待开房'):'加入'}{!room?.busy&&<ArrowRight size={14}/>}</button>}
          </div>;
        })}
      </section>)}
    </div>
    <footer className="lan-actions">
      <div aria-live="polite"><strong>{offline?'连接中断，正在重连':!room?'正在连接服务器':room.busy?
        room.watch_match?(room.watch_free?'比赛进行中 · 观战余位 '+room.watch_free:'观战席已满，请等待空位'):'比赛进行中，请等待下一局':
        role?'裁判和观众不占玩家机位':me?(me.host&&!room?.dedicated?'房主 · ':'')+teamTitle(me.team)+' '+me.slot+' 号　 /　 '+ready+' 人已准备':'选择红方或蓝方机位'}</strong>
        <p>{sending?'正在上传私人机体…':(error||rigError)?<span role="alert">{error||rigError}</span>:bytes&&!room?.busy?
          (me?.has_rig?'已上传 '+((me.rig_bytes??0)/1e6).toFixed(2)+' MB · ':'')+'房间 '+(bytes/1e6).toFixed(2)+' / 6 MB · '+(waiting?'机体同步 '+synced+' / '+room?.players.length:'机体已全部同步'):room?.watch_match?'观战不占机位。可在场内自由穿行，或跟随场上机器人。':me?.ready&&(!me.host||room?.dedicated)?
          (room?.dedicated?'等待主持人开始比赛。取消准备后可以换位。':'等待房主开始比赛。取消准备后可以换位。'):
          room?.dedicated?'本局由专职主持人开赛。全员准备后即可开赛，空位由 AI 接管。':cloud?'房主在全员准备后开赛。房主离开后自动顺延，空房自动释放。':'首位加入的玩家担任房主。全员准备后即可开赛，空位由 AI 接管。'}</p>
      </div>
      {!me&&!creation&&room?.watch_match&&<button className="primary" disabled={!room.watch_free||pending||offline}
        onClick={()=>setWatch(room.watch_match!)}>进入观战<ArrowRight size={17}/></button>}
      {me&&<>
        <button data-sound="back" disabled={disabled} onClick={()=>void sync('leave')}><LogOut size={16}/>离开机位</button>
        <button data-sound={me.ready?'back':'confirm'} disabled={disabled||(!me.ready&&me.rigs_synced===false)} className={!me.ready?'primary':''} onClick={()=>void sync('ready',{ready:!me.ready})}><Check size={17}/>{me.ready?'取消准备':'准备'}</button>
        {me.host&&!room?.dedicated&&<button disabled={disabled||!canStart} className="primary" onClick={()=>void sync('start',{detailed_mechanisms:playerOptions.detailedMechanisms})}>开始比赛<ArrowRight size={17}/></button>}
      </>}
    </footer></>}
  </main></div>;
}
