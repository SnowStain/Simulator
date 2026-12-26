import {lazy,Suspense,useEffect,useState} from 'react';
import {createRoot} from 'react-dom/client';
import {Mark,Signature} from './player/Identity';
import {clock,roleTitle,sides,teamTitle} from './player/formation';
import {request} from './player/transport';
import {PLAYER_TEAM_NAMES,type TeamId} from './types';
import {secondsLeft,type Live,type Panel,type Unit} from './hostTypes';
import {RefereeControls,RulingLog} from './RefereeControls';
import './player/identity.css';
import './host.css';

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
    <span>基地 <b>{int(s.base)}</b></span><span>前哨站 <b>{int(s.outpost)}</b></span>
    <span>金币 <b>{s.resources}</b></span><span>击杀 <b>{s.kills}</b></span>
    <span>伤害 {int(s.attack_damage)}</span><span>等级上限 {s.level_cap}</span>
    <span>能量单元 {s.energy_units_left}</span><span>堡垒弹量 {s.fortress_ammo}/{s.fortress_capacity}</span>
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
        <div><strong>{roleTitle(p)}</strong><small>{p.model}</small></div>
        <div className="identity"><strong title={p.name||''}>{p.name||'AI'}</strong>
          <small className={p.name&&!p.left&&p.ready?'ready':''}>{p.left?'已离开':!p.name?'自动控制':
            state.busy?p.loaded?'已加载':'加载中':p.ready?'已准备':'未准备'}</small></div>
        {r&&live&&<div className="vitals">
          <div><b>{condition(r,live.time)}</b>{r.role!=='aerial'&&<span>HP {int(r.hp)} / {int(r.max_hp)}</span>}</div>
          {r.drones&&<small>无人机在空 {r.drones.filter(d=>d==='flying').length} / {r.drones.length}　报废 {r.drones.filter(d=>d==='disabled').length}</small>}
          {r.role!=='aerial'&&<><meter min={0} max={Math.max(1,r.max_hp)} value={r.hp}/>
          <small>{r.role==='infantry'?'Lv.'+r.level+'　':''}弹量 {r.ammo}　热量 {int(r.heat)}/{r.max_heat}　击杀 {r.kills}</small></>}
        </div>}
      </div>;
    })}
  </section>;
}

function Host(){
  const [panel,setPanel]=useState<Panel>(),[offline,setOffline]=useState(false),[error,setError]=useState('');
  const [grant,setGrant]=useState<string|null>(null),[busy,setBusy]=useState(false),[copied,setCopied]=useState(false);
  const [visible,setVisible]=useState(!document.hidden),[watch,setWatch]=useState(false);
  const [revision,refresh]=useState(0),poll=()=>refresh(n=>n+1);
  const role=grant?'referee':'observer';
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
      }catch{if(!closed)setOffline(true);}
      if(!closed)timer=window.setTimeout(read,delay);
    }
    void read();
    return ()=>{closed=true;window.clearTimeout(timer);controller.abort();};
  },[revision,visible]);
  async function changeRole(next:string){
    setWatch(false);setBusy(true);setError('');
    try{setGrant((await request<{grant:string|null}>('/api/host/role',{role:next})).grant);}
    catch(e){setError((e as Error).message);}
    finally{setBusy(false);}
  }
  async function start(){
    setBusy(true);setError('');
    try{setPanel(await request<Panel>('/api/host/start',{}));poll();}
    catch(e){setError((e as Error).message);}
    finally{setBusy(false);}
  }
  async function copy(){
    try{await navigator.clipboard.writeText(panel!.url);setCopied(true);window.setTimeout(()=>setCopied(false),2200);}
    catch{setError('请选中上方玩家地址手动复制');}
  }
  const notice=offline?'主持服务连接中断，正在重连':error||panel?.error;
  const canStart=!!panel&&panel.total>0&&panel.ready===panel.total&&!panel.busy&&!offline&&!busy;
  return <main className="bay host">
    <header className="mast"><Mark/><div><small>ARTINX-SOUL　 /　 RMUC 2027</small><h1>局域网主持</h1></div>
      <nav>{(['observer','referee'] as const).map(k=><button key={k} disabled={busy||offline} aria-pressed={role===k}
        onClick={()=>void changeRole(k)}>{k==='observer'?'观众':'裁判'}</button>)}</nav>
    </header>
    {notice&&<p role="alert">{notice}</p>}
    {!panel?<p>正在连接本机服务…</p>:<>
      <section className="room">
        <div><small>其他电脑打开玩家地址</small>
          <div className="url"><code>{panel.url}</code><button onClick={copy}>{copied?'已复制':'复制'}</button></div>
        </div>
        <div className="phase"><b>{panel.stage}</b>
          {panel.busy&&panel.remaining!==null?<strong>{clock(Math.ceil(panel.remaining))}</strong>:
            <strong>{panel.ready} / {panel.total} 已准备</strong>}</div>
        {!panel.busy?<button className="main-action" onClick={start} disabled={!canStart}>
          {!panel.total?'等待玩家加入':panel.ready!==panel.total?'等待全员准备':'开始比赛'}</button>:
          !grant&&<button className="main-action" onClick={()=>setWatch(!watch)} disabled={busy||offline}>
            {watch?'关闭战场画面':'打开战场画面'}</button>}
      </section>
      {live&&!panel.busy&&<section className="result"><strong>上局 · {live.reason==='stopped'?'比赛中止':live.winner?
        PLAYER_TEAM_NAMES[live.winner]+' 获胜':panel.error?'比赛中断':'平局'}</strong>
        {sides.map(s=><span key={s}>{teamTitle(s)}　基地 {int(live.teams[s].base)}　伤害 {int(live.teams[s].attack_damage)}　击杀 {live.teams[s].kills}</span>)}</section>}
      {live&&panel.busy&&watch&&!grant&&visible&&!offline&&<Suspense fallback={<p>正在加载战场…</p>}>
        <Watch key={live.match_id} match={live.match_id}/>
      </Suspense>}
      {live&&panel.busy&&grant&&<RefereeControls key={live.match_id+grant} live={live} grant={grant}
        offline={offline||busy} refresh={poll} revoke={()=>{setGrant(null);setError('裁判权限已失效，请重新选择裁判');}}/>}
      <div className="sides">{sides.map(team=><Squad key={team} state={panel} team={team}/>)}</div>
      {live&&<RulingLog live={live}/>}
      <footer><Signature/><span>本机不占机位 · {grant?'裁判仅可在比赛进行时操作':'观众只读，按需打开战场画面'} · 空位由 AI 接管</span></footer>
    </>}
  </main>;
}

createRoot(document.getElementById('root')!).render(<Host/>);
