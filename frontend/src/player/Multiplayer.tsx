import {MenuBar} from './MenuBar';
import {tr} from './options';
import {useEffect,useRef,useState} from 'react';
import {offline,playerWindow} from '../mobile/device';
import {CompetitionPicker} from './CompetitionPicker';
import {RMUL_MAP,SEASON_MAPS} from '../types';
import {RoomFinder} from './RoomFinder';
import {Transfer} from './Transfer';
import {ArrowRight,Check,Network,Monitor,Terminal} from 'lucide-react';
import {request} from './transport';
import './multiplayer.css';

const linux='git clone --depth 1 --single-branch --branch linux https://github.com/SnowStain/Simulator.git ARTINX-Soul-LAN && cd ARTINX-Soul-LAN && sh scripts/serve_lan.sh';
const startWindows='.\\Host-ARTINX-Soul.cmd';
const panel='http://127.0.0.1:62717/';

type Options={addresses:string[];running:boolean;port?:number};
function panelUrl(port?:number){
  if(port===undefined)return panel+'#home='+playerWindow().location.port;
  if(!Number.isInteger(port)||port<1||port>65535)throw new Error('本机主持台尚未就绪。');
  return 'http://127.0.0.1:'+port+'/#home='+playerWindow().location.port;
}

export function roomAddress(address:string){
  const text=address.trim();
  const parts=/^(?:(https?):\/\/)?(\d{1,3}(?:\.\d{1,3}){3})(?::(\d{1,5}))?\/?$/i.exec(text);
  if(!parts)throw new Error('请粘贴主持人提供的完整网址，或填写局域网 IPv4 地址和端口。');
  const ip=parts[2].split('.').map(Number),[a,b]=ip;
  if(ip.join('.')!==parts[2]||ip.some(i=>i>255)||
    !(a===10||a===127||(a===172&&b>=16&&b<=31)||(a===192&&b===168))){
    throw new Error('请使用局域网或训练私网的 IPv4 地址。');
  }
  if(offline&&a===127)throw new Error('请填写房主电脑在 Wi-Fi 下的局域网地址。');
  if(parts[3]&&(+parts[3]===0||+parts[3]>65535))throw new Error('端口范围为 1 至 65535。');
  const port=parts[3]?':'+parts[3]:parts[1]?'':':62716';
  const url=new URL((parts[1]||'http')+'://'+parts[2]+port+'/');
  if(url.origin===location.origin)throw new Error('这是当前单人入口。请使用房主提供的玩家地址。');
  return url.href;
}

function Command({value}:{value:string}){
  const [status,setStatus]=useState('复制命令');
  return <div className="room-command"><code>{value}</code><button onClick={async()=>{
    try{await navigator.clipboard.writeText(value);setStatus('已复制');}
    catch{setStatus('请选中命令复制');}
  }}>{status==='已复制'&&<Check size={16}/>}{status}</button></div>;
}

export function Multiplayer({mode,close,discovery}:{discovery:boolean;mode:'legacy'|'local'|'host';close:()=>void}){
  const {location}=playerWindow();
  const tabs=[tr('加入房间','加入房間','Join room','参加'),tr('本机开房','本機開房','Host room','部屋作成'),tr('Linux 部署','Linux 部署','Linux setup','Linux 設定')];
  const dialog=useRef<HTMLDialogElement>(null);
  const [tab,setTab]=useState(0),[error,setError]=useState('');
  const [connection,setConnection]=useState<{cancel:()=>void}>();
  const content=useRef<HTMLDivElement>(null);
  useEffect(()=>{content.current?.scrollTo(0,0);},[tab]);
  const [league,setLeague]=useState(false);
  const [busy,setBusy]=useState(false),[options,setOptions]=useState<Options>(),[ip,setIp]=useState('');
  useEffect(()=>{
    const el=dialog.current!,previous=document.activeElement;
    el.showModal();
    return ()=>{el.close();if(previous instanceof HTMLElement)previous.focus({preventScroll:true});};
  },[]);
  useEffect(()=>{
    if(tab!==1||mode!=='host')return;
    const cancel=new AbortController();
    request<Options>('/api/local/hosting',undefined,cancel.signal).then(data=>{
      if(cancel.signal.aborted)return;
      setOptions(data);setIp(data.addresses.length===1?data.addresses[0]:'');
    }).catch(()=>{if(!cancel.signal.aborted)setError('无法读取本机网卡，请重新启动本机游戏。');});
    return ()=>cancel.abort();
  },[tab,mode]);
  async function host(){
    if(busy||!ip)return;
    setBusy(true);setError('');
    try{const result=await request<{port?:number}>('/api/local/hosting',{ip,map:league?RMUL_MAP:SEASON_MAPS['2027']});location.assign(panelUrl(result.port));}
    catch(e){setError((e as Error).message);setBusy(false);}
  }
  return <dialog className="bay-dialog multiplayer" ref={dialog} aria-label={tr('多人联机','多人連線','Multiplayer','マルチプレイ')}
    onCancel={e=>{e.preventDefault();if(connection)connection.cancel();else if(!busy)close();}} onClick={e=>{if(!busy&&!connection&&e.target===dialog.current)close();}}>
    <div className="network-page">
      <MenuBar className="network-head" title={tr('多人联机','多人連線','Multiplayer','マルチプレイ')} back={close} busy={busy||!!connection}>
        <small>MULTIPLAYER</small>
      </MenuBar>
      <div className="network-content" ref={content}>
      <nav aria-label="联机方式">{tabs.map((label,i)=>{
        if(offline&&i===1)return null;
        const Icon=[Network,Monitor,Terminal][i];
        return <button key={i} type="button" disabled={busy||!!connection} aria-pressed={i===tab}
          onClick={()=>{setTab(i);setError('');}}><Icon size={18}/>{label}</button>;
      })}</nav>
      <div className="room-body" key={tab}>
      {tab===0?<RoomFinder discovery={discovery} installed={discovery} parse={roomAddress} onConnection={setConnection}/>:tab===1?<section>
        <strong>{tr('本机专职主持','本機專職主持','Dedicated host','専用ホスト')}</strong>
        <p>本机负责仿真和开赛，可选观众或裁判。其他电脑通过玩家地址入座，本机不能驾驶。仅在可信局域网开房，比赛期间请保留主持窗口。</p>
        {mode==='host'?options?.running?<a className="room-panel" href={panelUrl(options.port)}>返回正在运行的主持台 →</a>:<>
          <CompetitionPicker league={league} disabled={busy} onChange={setLeague}/>
          <label htmlFor="room-ip">{tr('玩家所在的网卡','玩家所在的網卡','Network adapter','ネットワークアダプター')}</label>
          <select id="room-ip" value={ip} disabled={busy} onChange={e=>setIp(e.target.value)}>
            <option value="">{!options?'正在读取网卡':options.addresses.length?'选择本机局域网地址':'未找到局域网地址，请检查网络连接'}</option>
            {options?.addresses.map(a=><option key={a}>{a}</option>)}
          </select>
          <button className="bay-action" disabled={busy||!ip} onClick={host}>{busy?'正在启动主持台':tr('开启房间并进入主持台','開啟房間並進入主持台','Host and open console','部屋を作成')}<ArrowRight size={20}/></button>
        </>:<>
          <p>双击项目中的 Host-ARTINX-Soul.cmd，或在项目目录的 PowerShell 运行下方命令。选择网卡后，主持台会自动打开。</p>
          <Command value={startWindows}/><a className="room-panel" href={panelUrl()}>已开房，打开本机主持台 →</a>
        </>}
      </section>:<section>
        <strong>Linux 主持端</strong>
        <p>在已安装 Git、uv、Python 3.10 及以上版本、Rust 和 C 链接器的小电脑上执行。按提示输入局域网 IP。</p>
        <Command value={linux}/>
        <p>首次启动会编译引擎。将终端显示的玩家网址填入「加入房间」，首位入座的玩家负责开赛。</p>
        <button className="bay-action" onClick={()=>setTab(0)}>{tr('输入房间地址','輸入房間位址','Enter address','アドレス入力')}<ArrowRight size={20}/></button>
      </section>}
      {error&&<p role="alert">{error}</p>}
      </div>
      </div>
      {busy&&<Transfer title="正在启动主持台" detail={ip}/>}
      <footer>{offline?'手机可创建云房间，也可加入局域网房间':mode==='legacy'?'旧版单人服务 · 可加入房间，开房请使用新版启动器':tab===0&&discovery?'和好友一起玩，点「云房间」创建或加入房间。':mode==='host'?'局域网专职主持不能驾驶。':'局域网专职开房请使用主持脚本。'}</footer>
    </div>
  </dialog>;
}
