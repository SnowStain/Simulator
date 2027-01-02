import {panelTeam} from './player/lineupNames';
import './mobile/device';
import './mobile/phone.css';
import {lazy,Suspense,useEffect,useState} from 'react';
import {createRoot} from 'react-dom/client';
import {Cpu,MemoryStick,Users,Eye} from 'lucide-react';
import {HomeButton} from './player/MenuBar';
import {Signature} from './player/Identity';
import {clock,roleTitle,sides,teamTitle} from './player/formation';
import {request} from './player/transport';
import {ArmorPicker} from './player/ArmorPicker';
import {DifficultyPicker} from './player/DifficultyPicker';
import type {DifficultySetting} from './player/aiDifficulty';
import {CompetitionPicker} from './player/CompetitionPicker';
import {SEASON_MAPS,PLAYER_TEAM_NAMES,competitionTitle,RMUL_MAP,formatControl,type TeamId} from './types';
import {secondsLeft,type Live,type Panel,type Unit} from './hostTypes';
import {RefereeControls,RulingLog} from './RefereeControls';
import './player/identity.css';
import './host.css';
import './player/menu.css';

const Watch=lazy(()=>import('./HostWatch'));
const int=(v:number)=>Math.round(v);

function condition(r:Unit,t:number){
  if(r.red_card)return '红牌罚下';
  if(!r.alive)return '阵亡';
  const states=[
    r.yellow_cards?'黄牌 × '+r.yellow_cards:'',
    r.weak?'虚弱':'',!r.powered?'未上电':'',
    ...([[r.power_cutoff_until,'断电'],[r.fpv_blocked_until,'遮挡'],[r.invulnerable_until,'无敌']] as const)
      .map(([until,label])=>until>t?label+' '+secondsLeft(until,t)+'s':''),
  ].filter(Boolean);
  return states.join(' · ')||'在场';
}

function Score({live,team}:{live:Live;team:TeamId}){
  const s=live.teams[team];
  return <div className="score">
    {s.control!=null&&<span>控制度 <b>{formatControl(s.control)}</b></span>}
    {live.map!==RMUL_MAP&&<><span>基地 <b>{int(s.base)}</b></span><span>前哨站 <b>{int(s.outpost)}</b></span></>}
    <span>金币 <b>{s.resources}</b></span><span>击杀 <b>{s.kills}</b></span>
    <span>伤害 {int(s.attack_damage)}</span>{live.map!==RMUL_MAP&&<><span>等级上限 {s.level_cap}</span>
    <span>能量单元 {s.energy_units_left}</span><span>堡垒弹量 {s.fortress_ammo}/{s.fortress_capacity}</span></>}
  </div>;
}

function Squad({state,team}:{state:Panel;team:TeamId}){
  const live=state.busy?state.match:null;
  const seats=state.seats.filter(p=>p.team===team);
  return <section className={'squad '+team}>
    <header><strong>{PLAYER_TEAM_NAMES[team]}</strong> {teamTitle(team)}
      <small>{seats.filter(p=>p.name&&!p.left).length} / {seats.length} 名玩家</small></header>
    {live&&<Score live={live} team={team}/>}
    {seats.map(p=>{
      const r=live?.robots.find(r=>r.team===team&&r.slot===p.slot);
      return <div className="seat" key={p.slot}>
        <b>{p.slot}</b>
        <div><strong>{roleTitle(p)}</strong><small title={p.model}>{panelTeam(p.model)}</small></div>
        <div className="identity"><strong title={p.name||''}>{p.name||'AI'}</strong>
          <small className={p.name&&!p.left&&!p.disconnected&&p.ready?'ready':''}>{p.left?'已离开':!p.name?'自动控制':p.disconnected?'断线保留':
            state.busy?p.loaded?'已加载':'加载中':p.ready?'已准备':'未准备'}</small></div>
        {r&&live&&<div className="vitals">
          <div><b>{condition(r,live.time)}</b>{r.role!=='aerial'&&<span>HP {int(r.hp)} / {int(r.max_hp)}</span>}</div>
          {r.drones&&<small>无人机在空 {r.drones.filter(d=>d==='flying').length} / {r.drones.length}　报废 {r.drones.filter(d=>d==='disabled').length}</small>}
          {r.role!=='aerial'&&<><meter min={0} max={Math.max(1,r.max_hp)} value={r.hp}/>
          <small>{live.map!==RMUL_MAP&&r.role==='infantry'?'Lv.'+r.level+'　':''}弹量 {r.ammo}　热量 {int(r.heat)}/{r.max_heat}　击杀 {r.kills}</small></>}
        </div>}
      </div>;
    })}
  </section>;
}

function Occupancy({panel,offline}:{panel:Panel;offline:boolean}){
  const {usage,total,seats,watching,watch_limit}=panel;
  const capacity=seats.length;
  const gib=(n:number)=>(n/2**30).toFixed(2);
  const meters=[
    {Icon:Cpu,label:'服务器 CPU',value:usage?.cpu??null,max:100,text:usage?.cpu==null?'—':usage.cpu.toFixed(1)+'%'},
    {Icon:MemoryStick,label:'服务器内存',value:usage?.used??null,max:usage?.total??1,text:usage?gib(usage.used)+' / '+gib(usage.total)+' GiB':'—'},
    {Icon:Users,label:'玩家机位',value:total,max:capacity,text:total+' / '+capacity},
    {Icon:Eye,label:'观战席',value:watching,max:watch_limit,text:watching+' / '+watch_limit},
  ];
  return <section className="occupancy" aria-label="服务器与房间占用">
    {meters.map(({Icon,label,value,max,text})=><div key={label}>
      <small><Icon size={16}/>{label}</small><strong>{offline?'—':text}</strong>
      <div aria-hidden><i style={{width:!offline&&value!==null&&max>0?Math.min(100,value/max*100)+'%':'0'}}/></div>
    </div>)}
  </section>;
}

function returnHome(){
  const port=new URLSearchParams(location.hash.slice(1)).get('home');
  location.replace(port&&/^\d{1,5}$/.test(port)&&+port>0&&+port<=65535&&location.hostname==='127.0.0.1'
    ?'http://127.0.0.1:'+port+'/':'https://snowstain.github.io/Simulator/play/');
}
const cloudDesk=document.documentElement.dataset.panel==='referee';
function Host(){
  const [panel,setPanel]=useState<Panel>(),[offline,setOffline]=useState(false),[error,setError]=useState('');
  const [mechanisms,setMechanisms]=useState(false);
  const [grant,setGrant]=useState<string|null>(null),[busy,setBusy]=useState(false),[copied,setCopied]=useState(false);
  const [visible,setVisible]=useState(!document.hidden),[watch,setWatch]=useState(false);
  const [revision,refresh]=useState(0),poll=()=>refresh(n=>n+1);
  const [direct,setDirect]=useState(cloudDesk&&location.pathname!=='/host');
  const judging=direct||!!grant;
  const role=judging?'referee':'observer';
  const live=panel?.match;
  const matchId=live?.match_id;
  useEffect(()=>{setWatch(false);},[matchId,panel?.busy]);
  useEffect(()=>{
    const change=()=>setVisible(!document.hidden);
    document.addEventListener('visibilitychange',change);
    return ()=>document.removeEventListener('visibilitychange',change);
  },[]);
  useEffect(()=>{
    if(!visible)return;
    let timer=0,closed=false;
    const controller=new AbortController();
    async function read(){
      let delay=1200;
      try{
        const next=await request<Panel>('/api/host/state',undefined,controller.signal);
        if(!closed){setPanel(next);setOffline(false);delay=next.busy?450:950;}
      }catch(e){
        if(closed)return;
        if(cloudDesk&&(e as {status?:number}).status===401){location.replace('/host');return;}
        setOffline(true);
      }
      if(!closed)timer=window.setTimeout(read,delay);
    }
    void read();
    return ()=>{closed=true;window.clearTimeout(timer);controller.abort();};
  },[revision,visible]);
  async function changeRole(next:string){
    if(next===role)return;
    setWatch(false);setBusy(true);setError('');
    try{
      if(grant||next==='referee')setGrant((await request<{grant:string|null}>('/api/host/role',{role:next})).grant);
      setDirect(false);
    }
    catch(e){setError((e as Error).message);}
    finally{setBusy(false);}
  }
  // Opening a second dashboard must not revoke a referee in a live match.
  // Acquire the single active grant only after the first explicit submission.
  async function claim(){
    setBusy(true);
    try{
      const {grant:token}=await request<{grant:string}>('/api/host/role',{role:'referee'});
      setGrant(token);
      return token;
    }finally{setBusy(false);}
  }
  async function changeArmor(armor_style:import('./types').ArmorStyle){
    setBusy(true);setError('');
    try{setPanel(await request<Panel>('/api/host/armor',{armor_style}));poll();}
    catch(e){setError((e as Error).message);}
    finally{setBusy(false);}
  }
  async function changeDifficulty(ai_difficulty:DifficultySetting){
    if(!panel||panel.busy||panel.self_service||cloudDesk||panel.difficulty_revision===undefined)return;
    setBusy(true);setError('');
    try{setPanel(await request<Panel>('/api/host/difficulty',{ai_difficulty,difficulty_revision:panel.difficulty_revision}));}
    catch(e){setError((e as Error).message);}
    finally{setBusy(false);poll();}
  }
  async function changeMap(league:boolean){
    setBusy(true);setError('');
    try{setPanel(await request<Panel>('/api/host/map',{map:league?RMUL_MAP:SEASON_MAPS['2027']}));poll();}
    catch(e){setError((e as Error).message);}
    finally{setBusy(false);}
  }
  async function start(){
    setBusy(true);setError('');
    try{setPanel(await request<Panel>('/api/host/start',{detailed_mechanisms:mechanisms,difficulty_revision:panel?.difficulty_revision}));poll();}
    catch(e){setError((e as Error).message);}
    finally{setBusy(false);}
  }
  async function copy(){
    try{await navigator.clipboard.writeText(panel!.url);setCopied(true);window.setTimeout(()=>setCopied(false),2200);}
    catch{setError('请选中上方玩家地址手动复制');}
  }
  async function logout(){
    setBusy(true);
    try{await request('/api/host/logout',{});location.replace('/host');}
    catch{setError('退出失败，请重试');setBusy(false);}
  }
  const notice=offline?'主持服务连接中断，正在重连':error||panel?.error;
  const canStart=!!panel&&panel.total>0&&panel.ready===panel.total&&!panel.busy&&!offline&&!busy;
  return <main className="bay host">
    <header className="mast menu-bar"><HomeButton onHome={returnHome} busy={busy}/><div><small>ARTINX-SOUL　 /　 {competitionTitle('2027',panel?.map)}</small><h1>{cloudDesk?'云房间管理':'局域网主持'}</h1></div>
      <nav>{!cloudDesk&&panel&&!panel.busy&&<CompetitionPicker league={panel.map===RMUL_MAP}
        disabled={busy||offline||panel.total>0} onChange={changeMap}/>}
        {(['observer','referee'] as const).map(k=><button key={k} disabled={busy||offline} aria-pressed={role===k}
        onClick={()=>void changeRole(k)}>{k==='observer'?'观众':'裁判'}</button>)}
        {panel?.browser&&<button disabled={busy} onClick={()=>void logout()}>退出登录</button>}</nav>
    </header>
    {notice&&<p role="alert">{notice}</p>}
    {!panel?<p>正在连接本机服务…</p>:<>
      {cloudDesk&&<Occupancy panel={panel} offline={offline}/>}
      <section className="room">
        {cloudDesk?<div><small>云房间　 /　 {panel.total} 人在席</small>
          <div className="url"><strong>{!panel.busy?(panel.total&&panel.ready===panel.total?'全员已准备':'等待玩家准备'):!judging?'观众只读':live?.running?
            (grant?'裁判操作中':'首次提交将接管本局裁判权限'):'正式开赛后可执行裁判操作'}</strong></div>
          {panel.browser&&<button className="copy-link" onClick={copy}>{copied?'已复制':'复制玩家地址'}</button>}
        </div>:<div><small>其他电脑打开玩家地址</small>
          <div className="url"><code>{panel.url}</code><button onClick={copy}>{copied?'已复制':'复制'}</button></div>
        </div>}
        {panel.map!==RMUL_MAP&&<DifficultyPicker teams={panel.team_difficulty} value={panel.ai_difficulty} room onChange={changeDifficulty}
          disabled={cloudDesk||!!panel.self_service||panel.busy||busy||offline||panel.difficulty_revision===undefined}/>}
        {!panel.busy&&!panel.self_service&&<div className="host-mechanisms">
          {panel.armor_style&&<ArmorPicker value={panel.armor_style} disabled={busy||offline} onChange={changeArmor}/>}
          <label><input type="checkbox" role="switch" checked={mechanisms} onChange={e=>setMechanisms(e.currentTarget.checked)} aria-describedby="host-physics-warning"/>开启物理模拟</label>
          <small id="host-physics-warning">物理模拟非常不稳定</small>
        </div>}
        <div className="phase"><b>{panel.stage}</b>
          {panel.busy&&panel.remaining!==null?<strong>{clock(Math.ceil(panel.remaining))}</strong>:
            <strong>{panel.ready} / {panel.total} 已准备</strong>}</div>
        {!panel.busy&&panel.self_service?<strong>{panel.total?'等待房主开赛':'等待队员创建房间'}</strong>:!panel.busy?<button className="main-action" onClick={start} disabled={!canStart}>
          {!panel.total?'等待玩家加入':panel.ready!==panel.total?'等待全员准备':'开始比赛'}</button>:
          !judging&&<button className="main-action" onClick={()=>setWatch(!watch)} disabled={busy||offline}>
            {watch?'关闭战场画面':'打开战场画面'}</button>}
      </section>
      {live&&!panel.busy&&<section className="result"><strong>上局 · {live.reason==='stopped'?'比赛中止':live.winner?
        PLAYER_TEAM_NAMES[live.winner]+' 获胜':panel.error?'比赛中断':'平局'}</strong>
        {sides.map(s=><span key={s}>{teamTitle(s)}{live.teams[s].control!=null&&'　控制度 '+formatControl(live.teams[s].control)}{live.map!==RMUL_MAP&&'　基地 '+int(live.teams[s].base)}　伤害 {int(live.teams[s].attack_damage)}　击杀 {live.teams[s].kills}</span>)}</section>}
      {live&&panel.busy&&watch&&!judging&&visible&&!offline&&<Suspense fallback={<p>正在加载战场…</p>}>
        <Watch onHome={returnHome} key={live.match_id} match={live.match_id} difficulty={panel.ai_difficulty} thresholds={panel.thresholds}/>
      </Suspense>}
      {live&&panel.busy&&judging&&<RefereeControls key={live.match_id} live={live} grant={grant??claim}
        offline={offline||busy} refresh={poll} revoke={()=>{setDirect(false);setGrant(null);setError('裁判权限已失效，请重新选择裁判');}}/>}
      <div className="sides">{sides.map(team=><Squad key={team} state={panel} team={team}/>)}</div>
      {live&&<RulingLog live={live}/>}
      <footer><Signature/><span>本机不占机位 · {judging?'裁判仅可在比赛进行时操作':'观众只读，按需打开战场画面'} · 空位由 AI 接管</span></footer>
    </>}
  </main>;
}

createRoot(document.getElementById('root')!).render(window.top===window.self?<Host/>:<p>请在独立窗口打开主持台。</p>);
