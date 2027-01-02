import {tr} from './options';
import {difficultyName,type RoomDifficulty} from './aiDifficulty';
import {useCallback,useEffect,useRef,useState} from 'react';
import {Transfer} from './Transfer';
import {Orbit} from './Identity';
import {ArrowRight,Cloud,Network,Radio} from 'lucide-react';
import {request} from './transport';
import {offline,playerWindow} from '../mobile/device';

type Room=RoomDifficulty&{ip:string;port:number;used:number;capacity:number;busy:boolean;dedicated:boolean;instance:string};
type Listing={available:boolean;rooms:Room[]};
type Check=Omit<Room,'ip'|'port'>&{game:string};
type CloudRoom={enabled:boolean;directory?:boolean;online?:boolean;used?:number;capacity?:number;busy?:boolean;compatible?:boolean};

const addressOf=(room:Room)=>room.ip+':'+room.port;
const status=(room:Room)=>room.busy?'观战':room.used>=room.capacity?'已满':'可加入';

export function cloudStatus(room:CloudRoom){
  if(room.directory&&room.online===undefined)return '进入';
  if(!room.online)return '离线';
  if(room.compatible===false)return '版本不符';
  if(room.busy)return '观战';
  return room.used!==undefined&&room.capacity!==undefined&&room.used>=room.capacity?'已满':'加入';
}

export async function cloudAddress(signal:AbortSignal){
  const res=await fetch('/api/local/cloud/connect',{method:'POST',headers:{'Content-Type':'application/json'},
    body:JSON.stringify({}),signal,redirect:'error',mode:'same-origin'});
  const data=await res.json();
  if(!res.ok)throw new Error(res.status===403?'云房间暂不可用。':
    res.status===429?'尝试次数过多，请稍后再试。':res.status===409?'请检查客户端版本和连接状态。':
    res.status===502?'无法连接云房间，请检查网络或更新完整版。':'连接失败，请核对网络。');
  if(!Number.isInteger(data.port)||data.port<1||data.port>65535)throw new Error('本机连接未就绪，请重启游戏。');
  return 'http://127.0.0.1:'+data.port+'/';
}

export function RoomFinder({discovery,parse,installed=false,onConnection}:{onConnection?:(connection?:{cancel:()=>void})=>void;discovery:boolean;parse:(input:string)=>string;installed?:boolean}){
  const {location}=playerWindow();
  const [code,setCode]=useState('');
  const [cloud,setCloud]=useState<CloudRoom>(),[cloudChecked,setCloudChecked]=useState(false);
  const [cloudFailed,setCloudFailed]=useState(false),[retry,setRetry]=useState(0);
  const [cloudError,setCloudError]=useState('');
  const [listing,setListing]=useState<Listing>(),[waiting,setWaiting]=useState(true);
  const [input,setInput]=useState(''),[error,setError]=useState(''),[fallback,setFallback]=useState('');
  const [checking,setChecking]=useState(''),active=useRef<AbortController|undefined>(undefined);
  useEffect(()=>{
    if(!installed)return;
    const controller=new AbortController();
    let timer=0;
    async function poll(){
      try{
        const data=await request<CloudRoom>('/api/local/cloud',undefined,AbortSignal.any([controller.signal,AbortSignal.timeout(8000)]));
        if(controller.signal.aborted)return;
        setCloudFailed(false);
        if(data.enabled!==true){setCloud(undefined);return;}
        setCloud(data);
      }catch(e){
        if(controller.signal.aborted)return;
        setCloud(undefined);
        const unsupported=(e as {status?:number}).status===404;
        setCloudFailed(!unsupported);
        if(unsupported)return;
      }finally{if(!controller.signal.aborted)setCloudChecked(true);}
      timer=window.setTimeout(poll,5000);
    }
    void poll();
    return ()=>{controller.abort();window.clearTimeout(timer);};
  },[installed,retry]);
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
  useEffect(()=>{
    const restore=()=>{setChecking('');active.current=undefined;};
    playerWindow().addEventListener('pageshow',restore);
    return ()=>{active.current?.abort();playerWindow().removeEventListener('pageshow',restore);};
  },[]);
  const cancel=useCallback(()=>{
    active.current?.abort();
    active.current=undefined;setChecking('');
  },[]);
  useEffect(()=>{onConnection?.(checking?{cancel}:undefined);},[checking,onConnection,cancel]);
  const cloudPending=installed&&!cloudChecked;
  const showCloud=offline||cloudPending||cloudFailed||!!cloud?.enabled;
  const rooms=listing?.rooms??[];
  const matched=rooms.filter(r=>r.ip===input.trim());
  const ambiguous=matched.length>1;
  const available=installed&&cloud?.enabled;
  const label=cloud&&cloudStatus(cloud),joinable=label==='进入'||label==='加入'||label==='观战'||label==='已满';
  async function enterCloud(){
    if(!offline&&cloudFailed){setCloudChecked(false);setCloudFailed(false);setRetry(n=>n+1);return;}
    if((!offline&&(!available||!joinable))||active.current)return;
    const controller=new AbortController();
    active.current=controller;
    setCloudError('');setError('');setFallback('');setChecking('cloud');
    const timeout=window.setTimeout(()=>controller.abort(),15000);
    try{
      const url=offline?'https://111.170.46.186:62719/':await cloudAddress(controller.signal);
      if(!controller.signal.aborted)location.assign(url);
    }catch(e){
      if(active.current!==controller)return;
      active.current=undefined;setChecking('');
      setCloudError(controller.signal.aborted?'连接超时，请检查网络后重试。':
        e instanceof Error&&/[一-鿿]/.test(e.message)?e.message:'云房连接中断，请检查网络后重试。');
    }finally{window.clearTimeout(timeout);}
  }
  async function enter(choice?:Room){
    if(active.current||(!choice&&ambiguous))return;

    setError('');setFallback('');
    let url:string;
    try{
      const room=choice??matched[0];
      url=parse(room?addressOf(room):input);
      choice=room;
    }catch(e){setError((e as Error).message);return;}
    if(installed){
      const controller=new AbortController();
      active.current=controller;
      setChecking(url);
      const timeout=window.setTimeout(()=>controller.abort(),15000);
      try{
        const joined=await request<{port?:number}>('/api/local/connect',{url,code:url.startsWith('https:')?code:'',
          instance:choice?.instance},controller.signal);
        if(controller.signal.aborted)return;
        if(joined.port)location.assign('http://127.0.0.1:'+joined.port+'/');
        else location.replace('/');
      }catch(e){
        if(active.current!==controller)return;
        setError(controller.signal.aborted?'连接超时，请检查房间地址后重试。':(e as Error).message);cancel();
      }finally{window.clearTimeout(timeout);}
      return;
    }
    // A secure room intentionally has no public status until admission.
    if(offline||url.startsWith('https:')){setChecking(url);location.assign(url);return;}
    const controller=new AbortController();
    active.current=controller;
    setChecking(url);
    const timeout=window.setTimeout(()=>controller.abort(),2700);
    try{
      const response=await fetch(url+'api/lan/room',{signal:controller.signal,cache:'no-store',
        credentials:'omit',redirect:'error',referrerPolicy:'no-referrer'});
      if(!response.ok)throw new Error();
      const check:Check=await response.json();
      if(controller.signal.aborted)return;
      if(check.game!=='ARTINX-SOUL/1')throw new Error();
      if(choice&&check.instance!==choice.instance){setError('房间已重开，请在更新后的列表里重新选择。');return;}
      if(!check.busy&&check.used>=check.capacity){setError('房间已满，请等待空位或开赛后进入观战。');return;}
      location.assign(url);
    }catch{
      if(active.current!==controller)return;
      setError('未能确认房间。请检查房主是否在线、双方是否在同一网络，并核对玩家端口。');
      if(!choice)setFallback(url);
    }finally{
      window.clearTimeout(timeout);if(active.current===controller)cancel();
    }
  }
  const connecting=checking==='cloud';
  return <>
    {checking&&<Transfer title={connecting?'正在连接云房间':'正在连接局域网房间'} detail={connecting?'正在建立连接':checking}>
      {active.current&&!offline&&<button autoFocus type="button" data-sound="back" onClick={cancel}>取消连接</button>}
    </Transfer>}
    <section className="room-finder" inert={!!checking}>
    {showCloud&&<div className="room-list cloud-entry">
      <button type="button" className="room-row" disabled={!!checking||(!offline&&!joinable&&!cloudFailed)} onClick={()=>void enterCloud()}>
        <Orbit/>
        <span className="cloud-label"><Cloud size={20}/> CLOUD</span>
        <span className="cloud-copy"><strong>{tr('云房间','雲端房間','Cloud room','クラウドルーム')}</strong>
          <small aria-live="polite">{cloudPending?'正在检查服务':cloudFailed?'读取云房状态失败，正在自动重试':label==='版本不符'?'请更新完整版':label==='离线'?'服务离线，正在重试':cloudError||
            tr('查看房间列表或创建房间','查看房間列表或建立房間','Browse or create rooms','ルーム一覧・作成')}</small>
          {cloud?.online&&cloud.used!==undefined&&cloud.capacity!==undefined&&<small>{cloud.used} / {cloud.capacity} 人</small>}
        </span>
        <b>{offline?'进入':cloudPending?'检查中':cloudFailed?'重新检查':cloudError&&joinable?'重试连接':label==='已满'?'排队':label}{(offline||joinable)&&<ArrowRight size={19}/>}</b>
      </button>
    </div>}
    <div className="lan-entry">
    <div className="room-summary"><strong><Radio size={18}/>{tr('局域网房间','區域網路房間','LAN rooms','LANルーム')}</strong>
      <span role="status">{!discovery?tr('手动连接','手動連線','Manual connection','手動接続'):listing?.available===false?'自动发现不可用':
        rooms.length?rooms.length+' 个房间':waiting?tr('正在查找…','正在搜尋…','Searching…','検索中…'):tr('正在监听','正在監聽','Listening','待機中')}</span></div>
    {rooms.length?<div className="room-list">
      {rooms.map(room=>{
        const label=status(room),address=addressOf(room);
        return <button className="room-row" key={address+room.instance} onClick={()=>void enter(room)}
          disabled={!!checking||label==='已满'} aria-label={label+' '+address}>
          <span><strong>{room.dedicated?tr('专职主持','專職主持','Dedicated host','専用ホスト'):tr('玩家主持','玩家主持','Player host','プレイヤーホスト')}</strong><small>{address}</small></span>
          <span>{room.capacity===6?'3V3 · ':room.capacity===10?'5V5 · ':''}{room.used} / {room.capacity} 人{room.ai_difficulty&&' · AI '+difficultyName(room.ai_difficulty)}</span>
          <b>{checking==='http://'+address+'/'?'连接中':label}{label==='可加入'&&<ArrowRight size={17}/>}</b>
        </button>;
      })}
    </div>:<p className="room-empty">{!discovery?offline?'连接房主所在的 Wi-Fi，填写电脑主持端显示的玩家地址。仅连接可信房间。':'此页面未连接发现服务。用新版启动器打开可自动查找，也可直接输入玩家地址。':
      listing?.available===false?'未能接收房间公告。请检查网卡，或直接填写玩家地址。':
      waiting?'正在等待同一局域网的房间公告…':tr('暂未发现房间。请确认房主已开房，或在下方直接连接。','未發現房間。請確認房主已開房，或在下方直接連線。','No rooms found. Check with the host or connect below.','部屋が見つかりません。ホストに確認するか直接接続してください。')}</p>}
    <form onSubmit={e=>{e.preventDefault();void enter();}}>
      <label htmlFor="room-address">{tr('IP 直连','IP 直連','Direct IP','IP接続')}</label>
      <div className="room-direct">
        <div className="room-field"><Network size={20}/><input id="room-address" aria-label={tr('IP 直连','IP 直連','Direct IP','IP接続')} autoComplete="off" spellCheck={false}
          placeholder={tr('输入 IP 或粘贴玩家网址','輸入 IP 或貼上玩家網址','Enter IP or player URL','IP またはプレイヤー URL')} value={input} disabled={!!checking}
          onChange={e=>{setInput(e.target.value);setCode('');setError('');setFallback('');}}/></div>
        <button className="bay-action" disabled={!input.trim()||!!checking||ambiguous}>{tr('连接','連線','Connect','接続')}<ArrowRight size={18}/></button>
      </div>
      {installed&&/^https:\/\//i.test(input.trim())&&<label>房间口令
        <span className="room-field"><input type="password" value={code} autoComplete="off" required maxLength={64}
          onChange={e=>setCode(e.target.value)}/></span></label>}
      <p>{installed&&'使用本机游戏资源。'}只填 IP 时优先使用已发现的端口，默认 62716。专职主持默认用 62717。</p>
    </form>
    {ambiguous&&!checking&&!error&&<p role="status">该地址有多个房间，请点击上方列表或补充端口。</p>}

    {fallback&&<a rel="noreferrer" href={fallback}>使用旧版房间，直接打开玩家网址 →</a>}
    </div>
    {error&&<p role="alert">{error}</p>}
    </section>
  </>;
}
