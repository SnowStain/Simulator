import {useEffect,useRef,useState} from 'react';
import {ArrowRight,Check,Crown,History,LogOut,Network,Volume2,VolumeX} from 'lucide-react';
import {PLAYER_TEAM_NAMES,type TeamId} from '../types';
import {robotImage} from '../thumbnails';
import {modelsFor,roleTitle,shortName,sides,teamTitle,type Catalog} from './formation';
import {Backdrop,Mark,Signature} from './Identity';
import {localConnection,request,type DriverConnection,type Formation,type LanPlayer} from './transport';
import './lan.css';

const KEY='arena.lan.seat.v1';
type Member=LanPlayer&{host:boolean;ready:boolean};
type Lobby={busy:boolean;dedicated:boolean;players:Member[];you:LanPlayer|null;player_id?:string;
  match?:{match_id:string;sequence:number;players:LanPlayer[]}};
type Props={catalog:Catalog;sound:boolean;onSound:()=>void;onHistory:()=>void;onHome:()=>void;
  play:(session:{config:Formation;connection:DriverConnection})=>void};
const same=(a:LanPlayer|null,b:LanPlayer)=>a?.team===b.team&&a.slot===b.slot;

function portraitUrl(catalog:Catalog,model:number){
  return catalog.builtin_skins?.find(s=>s.base_model===model&&s.id==='balance')?.asset??catalog.models[model].asset;
}
function Portrait({url,team,slot}:{url:string;team:TeamId;slot:number}){
  const [src,setSrc]=useState('');
  useEffect(()=>{
    let active=true;
    void robotImage(url,team,'card',slot).then(image=>{if(active)setSrc(image);}).catch(()=>{});
    return()=>{active=false;};
  },[url,team,slot]);
  return <span className="lan-unit">{src&&<img src={src} alt=""/>}</span>;
}

export default function LanLobby({catalog,sound,onSound,onHistory,onHome,play}:Props){
  const [room,setRoom]=useState<Lobby>(),[name,setName]=useState(''),[error,setError]=useState(''),[offline,setOffline]=useState(false);
  const [pending,setPending]=useState(false);
  const [choices,setChoices]=useState<Record<string,number>>({});
  const token=useRef<string|null>(null),requestNo=useRef(0),locked=useRef(false),field=useRef<HTMLInputElement>(null);
  const label=(unit:Catalog['models'][string])=>unit.role==='aerial'?unit.name+' · '+unit.drone_count+' 架':shortName(unit);
  const rules=catalog.seasons['2027'];
  const you=room?.you??null,me=room?.players.find(p=>same(you,p));
  const ready=room?.players.filter(p=>p.ready).length??0;
  const canStart=!!me?.host&&me.ready&&ready===room?.players.length;
  const disabled=!room||pending||room.busy||offline;
  function remember(value:string|null){
    token.current=value;
    try{if(value)sessionStorage.setItem(KEY,value);else sessionStorage.removeItem(KEY);}catch{}
  }
  async function sync(action:'state'|'join'|'ready'|'leave'|'start',body:object={}){
    if(locked.current)return;
    const id=++requestNo.current;
    if(action!=='state'){locked.current=true;setPending(true);setError('');}
    try{
      const data=await request<Lobby>('/api/lan/'+action,{...body,player_id:token.current??undefined});
      if(id!==requestNo.current)return;
      if(data.player_id)remember(data.player_id);
      if(action==='leave')remember(null);
      setOffline(false);setRoom(data);
      if(data.you){
        const {team,slot,name}=data.you;
        setName(name);
        if(data.match&&token.current){
          const {players,match_id,sequence}=data.match;
          const lineup={red:{...rules.default_lineup},blue:{...rules.default_lineup}};
          for(const p of players)lineup[p.team][p.slot]=p.model;
          const config:Formation={team,slot,season:'2027',players,lineup:lineup[team],
            opponent_lineup:lineup[team==='red'?'blue':'red'],modes:{red:{},blue:{}},red_skins:{},blue_skins:{}};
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
      if(action==='state'&&reason.status===409){remember(null);setRoom(undefined);setError('');}
      else if(action==='state')setOffline(true);
      else setError(reason.message);
    }finally{
      if(id===requestNo.current&&action!=='state'){locked.current=false;setPending(false);}
    }
  }
  useEffect(()=>{
    try{token.current=sessionStorage.getItem(KEY);}catch{}
    let timer=0,active=true;
    async function poll(){
      await sync('state');
      if(active)timer=window.setTimeout(poll,1200);
    }
    void poll();
    return()=>{active=false;requestNo.current++;window.clearTimeout(timer);};
  },[]);
  function join(team:TeamId,slot:number,model:number){
    if(!name.trim()){setError('先输入昵称，再选择机位');field.current?.focus();return;}
    void sync('join',{team,slot,model,name:name.trim()});
  }
  return <div className="bay lan"><Backdrop/><main>
    <header className="lan-head">
      <div className="bay-brand"><Mark/><div><Signature/><span>LABORATORY</span></div></div>
      <div className="lan-server"><Network size={15}/>{location.host}</div>
      <div className="bay-tools">
        <button onClick={onHistory} disabled={!!me||pending} title={me?'离开机位后可查看回放':'比赛回放'}><History size={18}/>比赛回放</button>
        <button aria-label={sound?'关闭声音':'开启声音'} onClick={onSound}>{sound?<Volume2 size={18}/>:<VolumeX size={18}/>}</button>
      </div>
    </header>
    <div className="lan-title"><div><small>RMUC 2027　 /　 5 V 5</small><h1>局域网联机</h1></div>
      <label>玩家昵称<input ref={field} maxLength={16} value={name} onChange={e=>{setName(e.target.value);setError('');}}
        disabled={!!me||pending} placeholder="输入昵称后选位" autoComplete="off"/></label>
    </div>
    <div className="lan-teams">
      {sides.map(team=><section className={'lan-'+team} key={team} aria-label={teamTitle(team)}>
        <header><strong>{PLAYER_TEAM_NAMES[team]}</strong>{teamTitle(team)}<span>{room?.players.filter(p=>p.team===team).length??0} / {rules.slots.length}</span></header>
        {rules.slots.map(slot=>{
          const key=team+'-'+slot;
          const owner=room?.players.find(p=>p.team===team&&p.slot===slot);
          const mine=!!owner&&same(you,owner);
          const model=owner?.model??choices[key]??rules.default_lineup[slot];
          const options=modelsFor(catalog,'2027',slot),unit=catalog.models[model];
          const title=teamTitle(team)+slot+' 号';
          const url=portraitUrl(catalog,model);
          return <div className={'lan-seat'+(mine?' mine':'')} key={slot} data-seat={key}>
            <b>{String(slot).padStart(2,'0')}</b>
            {url&&<Portrait key={model} team={team} slot={slot} url={url}/>}
            <div className="lan-model">{roleTitle(unit)}
              {options.length>1&&(!owner||mine)&&!me?.ready&&!room?.busy?
                <select aria-label={title+'机体'} disabled={disabled} value={model} onChange={e=>{
                  const value=Number(e.target.value);
                  setChoices(prev=>({...prev,[key]:value}));
                  if(mine)join(team,slot,value);
                }}>{options.map(o=><option key={o.slot} value={o.slot}>{label(o)}</option>)}</select>
                :<small>{shortName(unit)}</small>}
            </div>
            {owner?<div className="lan-owner"><strong title={owner.name}>{owner.host&&<Crown size={14}/>}{owner.name}</strong>
              <small className={owner.ready?'ok':''}>{mine?'你 · ':''}{room?.busy?'比赛中':owner.ready?'已准备':'未准备'}</small></div>
              :<button disabled={disabled||me?.ready} aria-label={'加入'+title} onClick={()=>join(team,slot,model)}>
                {room?.busy?'AI':me?'换位':'加入'}{!room?.busy&&<ArrowRight size={14}/>}</button>}
          </div>;
        })}
      </section>)}
    </div>
    <footer className="lan-actions">
      <div aria-live="polite"><strong>{offline?'连接中断，正在重连':!room?'正在连接服务器':room.busy?'比赛进行中，请等待下一局':
        me?(me.host?'房主 · ':'')+teamTitle(me.team)+' '+me.slot+' 号　 /　 '+ready+' 人已准备':'选择红方或蓝方机位'}</strong>
        <p>{error?<span role="alert">{error}</span>:me?.ready&&!me.host?
          (room?.dedicated?'等待主持人开始比赛。取消准备后可以换位。':'等待房主开始比赛。取消准备后可以换位。'):
          room?.dedicated?'本局由专职主持人开赛。全员准备后即可开赛，空位由 AI 接管。':'首位加入的玩家担任房主。全员准备后即可开赛，空位由 AI 接管。'}</p>
      </div>
      {me&&<>
        <button disabled={disabled} onClick={()=>void sync('leave')}><LogOut size={16}/>离开机位</button>
        <button disabled={disabled} className={!me.ready?'primary':''} onClick={()=>void sync('ready',{ready:!me.ready})}><Check size={17}/>{me.ready?'取消准备':'准备'}</button>
        {me.host&&<button disabled={disabled||!canStart} className="primary" onClick={()=>void sync('start')}>开始比赛<ArrowRight size={17}/></button>}
      </>}
    </footer>
  </main></div>;
}
