import {useEffect,useRef,useState} from 'react';
import {ArrowRight,Check,Network,X} from 'lucide-react';
import {request} from './transport';
import './multiplayer.css';

const linux='git clone --depth 1 --single-branch --branch linux https://github.com/SnowStain/Simulator.git ARTINX-Soul-LAN && cd ARTINX-Soul-LAN && sh scripts/serve_lan.sh';
const startWindows='.\\Host-ARTINX-Soul.cmd';
const panel='http://127.0.0.1:62717/';
const tabs=['加入房间','Windows 开房','Linux 部署'];
type Options={addresses:string[];running:boolean};

export function roomAddress(address:string){
  const text=address.trim();
  const parts=/^(?:(https?):\/\/)?(\d{1,3}(?:\.\d{1,3}){3})(?::(\d{1,5}))?\/?$/i.exec(text);
  if(!parts)throw new Error('请粘贴主持人提供的完整网址，或填写局域网 IPv4 地址和端口。');
  const ip=parts[2].split('.').map(Number),[a,b]=ip;
  if(ip.join('.')!==parts[2]||ip.some(i=>i>255)||
    !(a===10||a===127||(a===172&&b>=16&&b<=31)||(a===192&&b===168))){
    throw new Error('请使用局域网或训练私网的 IPv4 地址。');
  }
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

export function Multiplayer({mode,close}:{mode:'legacy'|'local'|'host';close:()=>void}){
  const dialog=useRef<HTMLDialogElement>(null);
  const [tab,setTab]=useState(0),[address,setAddress]=useState(''),[error,setError]=useState('');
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
    try{await request('/api/local/hosting',{ip});location.assign(panel);}
    catch(e){setError((e as Error).message);setBusy(false);}
  }
  return <dialog className="bay-dialog multiplayer" ref={dialog} aria-labelledby="room-title"
    onCancel={e=>{e.preventDefault();if(!busy)close();}} onClick={e=>{if(!busy&&e.target===dialog.current)close();}}>
    <div>
      <div className="bay-dialog-head"><div><div className="bay-overline"><i/>ARTINX　/　LAN</div>
        <h2 id="room-title">多人联机</h2></div><button aria-label="关闭" onClick={close} disabled={busy}><X size={19}/></button></div>
      <nav aria-label="联机方式">{tabs.map((label,i)=><button key={i} disabled={busy} aria-pressed={i===tab}
        onClick={()=>{setTab(i);setError('');}}>{label}</button>)}</nav>
      {tab===0?<form onSubmit={e=>{e.preventDefault();try{location.assign(roomAddress(address));}catch(err){setError((err as Error).message);}}}>
        <label htmlFor="room-address">玩家地址</label>
        <div className="room-field"><Network size={20}/><input id="room-address" autoFocus autoComplete="off" spellCheck={false}
          placeholder="粘贴房间网址，或输入 IP:端口" value={address} onChange={e=>{setAddress(e.target.value);setError('');}}/></div>
        <p>输入 Linux 服务器或 Windows 房主给出的玩家地址。只填 IP 时使用 62716 端口。入场后选择阵营和机位。</p>
        <button className="bay-action" disabled={!address.trim()}>加入房间<ArrowRight size={20}/></button>
      </form>:tab===1?<section>
        <strong>本机专职主持</strong>
        <p>本机负责仿真和开赛，可选观众或裁判。其他电脑通过玩家地址入座，本机不能驾驶。仅在可信局域网开房，比赛期间请保留主持窗口。</p>
        {mode==='host'?options?.running?<a className="room-panel" href={panel}>返回正在运行的主持台 →</a>:<>
          <label htmlFor="room-ip">玩家所在的网卡</label>
          <select id="room-ip" value={ip} disabled={busy} onChange={e=>setIp(e.target.value)}>
            <option value="">{!options?'正在读取网卡':options.addresses.length?'选择本机局域网地址':'未找到局域网地址，请检查网络连接'}</option>
            {options?.addresses.map(a=><option key={a}>{a}</option>)}
          </select>
          <button className="bay-action" disabled={busy||!ip} onClick={host}>{busy?'正在启动主持台':'开启房间并进入主持台'}<ArrowRight size={20}/></button>
        </>:<>
          <p>双击项目中的 Host-ARTINX-Soul.cmd，或在项目目录的 PowerShell 运行下方命令。选择网卡后，主持台会自动打开。</p>
          <Command value={startWindows}/><a className="room-panel" href={panel}>已开房，打开本机主持台 →</a>
        </>}
      </section>:<section>
        <strong>用 Linux 小电脑开房</strong>
        <p>在已安装 Git、uv、Python 3.10 及以上版本、Rust 和 C 链接器的小电脑上执行。按提示输入局域网 IP。</p>
        <Command value={linux}/>
        <p>首次启动会编译引擎。将终端显示的玩家网址填入「加入房间」，首位入座的玩家负责开赛。</p>
        <button className="bay-action" onClick={()=>setTab(0)}>输入房间地址<ArrowRight size={20}/></button>
      </section>}
      {error&&<p role="alert">{error}</p>}
      <footer>{mode==='legacy'?'旧版单人服务 · 可加入房间，开房请使用新版启动器':mode==='host'?'本机单人模式 · 尚未进入房间':'本机单人模式 · 专职开房请使用主持脚本'}</footer>
    </div>
  </dialog>;
}
