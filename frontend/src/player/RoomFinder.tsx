import {useEffect,useRef,useState} from 'react';
import {ArrowRight,Network} from 'lucide-react';
import {request} from './transport';

type Room={ip:string;port:number;used:number;capacity:number;busy:boolean;dedicated:boolean;instance:string};
type Listing={available:boolean;rooms:Room[]};
type Check=Omit<Room,'ip'|'port'>&{game:string};

const addressOf=(room:Room)=>room.ip+':'+room.port;
const status=(room:Room)=>room.busy?'比赛中':room.used>=room.capacity?'已满':'可加入';

export function RoomFinder({discovery,parse}:{discovery:boolean;parse:(input:string)=>string}){
  const [listing,setListing]=useState<Listing>(),[waiting,setWaiting]=useState(true);
  const [input,setInput]=useState(''),[error,setError]=useState(''),[fallback,setFallback]=useState('');
  const [checking,setChecking]=useState(''),active=useRef<AbortController|undefined>(undefined);
  useEffect(()=>{
    if(!discovery)return;
    const controller=new AbortController();
    let timer=0;
    const delay=window.setTimeout(()=>setWaiting(false),2600);
    async function poll(){
      try{
        const data=await request<Listing>('/api/local/rooms',undefined,controller.signal);
        if(!controller.signal.aborted)setListing(data);
      }catch{if(!controller.signal.aborted)setListing({available:false,rooms:[]});}
      if(!controller.signal.aborted)timer=window.setTimeout(poll,1000);
    }
    void poll();
    return ()=>{controller.abort();window.clearTimeout(timer);window.clearTimeout(delay);};
  },[discovery]);
  useEffect(()=>()=>active.current?.abort(),[]);
  const rooms=listing?.rooms??[];
  const matched=rooms.filter(r=>r.ip===input.trim());
  const ambiguous=matched.length>1;
  async function enter(choice?:Room){
    if(active.current||(!choice&&ambiguous))return;
    setError('');setFallback('');
    let url:string;
    try{
      const room=choice??matched[0];
      url=parse(room?addressOf(room):input);
      choice=room;
    }catch(e){setError((e as Error).message);return;}
    // A secure room intentionally has no public status until admission.
    if(url.startsWith('https:')){location.assign(url);return;}
    const controller=new AbortController();
    active.current=controller;
    setChecking(url);
    const timeout=window.setTimeout(()=>controller.abort(),2700);
    try{
      const response=await fetch(url+'api/lan/room',{signal:controller.signal,cache:'no-store',
        credentials:'omit',redirect:'error',referrerPolicy:'no-referrer'});
      if(!response.ok)throw new Error();
      const check:Check=await response.json();
      if(check.game!=='ARTINX-SOUL/1')throw new Error();
      if(choice&&check.instance!==choice.instance){setError('房间已重开，请在更新后的列表里重新选择。');return;}
      if(check.busy){setError('比赛已经开始，请等待下局。原机位可从原对局标签页重连。');return;}
      if(check.used>=check.capacity){setError('房间已满，请等待空位或选择其他房间。');return;}
      location.assign(url);
    }catch{
      setError('未能确认房间。请检查房主是否在线、双方是否在同一网络，并核对玩家端口。');
      if(!choice)setFallback(url);
    }finally{
      window.clearTimeout(timeout);active.current=undefined;setChecking('');
    }
  }
  return <section className="room-finder">
    <div className="room-summary"><strong>局域网房间</strong>
      <span role="status">{!discovery?'手动连接':listing?.available===false?'自动发现不可用':
        rooms.length?rooms.length+' 个房间':waiting?'正在查找…':'正在监听'}</span></div>
    {rooms.length?<div className="room-list">
      {rooms.map(room=>{
        const label=status(room),address=addressOf(room);
        return <button className="room-row" key={address+room.instance} onClick={()=>void enter(room)}
          disabled={!!checking||label!=='可加入'} aria-label={label+' '+address}>
          <span><strong>{room.dedicated?'专职主持':'玩家主持'}</strong><small>{address}</small></span>
          <span>{room.used} / {room.capacity} 人</span>
          <b>{checking==='http://'+address+'/'?'连接中':label}{label==='可加入'&&<ArrowRight size={17}/>}</b>
        </button>;
      })}
    </div>:<p className="room-empty">{!discovery?'此页面未连接发现服务。用新版启动器打开可自动查找，也可直接输入玩家地址。':
      listing?.available===false?'未能接收房间公告。请检查网卡，或直接填写玩家地址。':
      waiting?'正在等待同一局域网的房间公告…':'暂未发现房间。请确认房主已开房，或在下方直接连接。'}</p>}
    <form onSubmit={e=>{e.preventDefault();void enter();}}>
      <label htmlFor="room-address">IP 直连</label>
      <div className="room-direct">
        <div className="room-field"><Network size={20}/><input id="room-address" autoComplete="off" spellCheck={false}
          placeholder="输入 IP 或粘贴玩家网址" value={input} disabled={!!checking}
          onChange={e=>{setInput(e.target.value);setError('');setFallback('');}}/></div>
        <button className="bay-action" disabled={!input.trim()||!!checking||ambiguous}>连接<ArrowRight size={18}/></button>
      </div>
      <p>只填 IP 时优先使用已发现的端口，默认 62716。专职主持默认用 62717。</p>
    </form>
    {ambiguous&&!checking&&!error&&<p role="status">该地址有多个房间，请点击上方列表或补充端口。</p>}
    {error&&<p role="alert">{error}</p>}
    {fallback&&<a rel="noreferrer" href={fallback}>使用旧版房间，直接打开玩家网址 →</a>}
  </section>;
}
