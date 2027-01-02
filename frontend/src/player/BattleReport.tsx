import {useLayoutEffect,useRef,useState} from 'react';
import {RadioTower,ScanLine,Shield,Timer} from 'lucide-react';
import {PLAYER_TEAM_NAMES,ROLE_NAMES,formatControl,frameSeason,is42,isLeague,type Frame,type RadarContact,type Robot,type TeamId} from '../types';
import {logisticsOf} from '../logistics';
import {fortressReserve} from '../pilotHud';
import {clock} from '../media';
import {readRadar,type RadarFeed} from '../radarIntel';
import {LeagueProgress} from '../ControlScore';
import {TeamCrest} from '../broadcast';
import {touch} from '../mobile/device';
import {PlayerPing} from './Latency';
import './battleReport.css';

type Props={history?:import('../OperatorHud').OperatorJournal['history'];recent?:import('../OperatorHud').OperatorJournal['recent'];spectate?:boolean;frame:Frame;robot:Robot;images:Record<string,string>;pin:string|null};
const hotkeys:Record<string,number>={Digit1:1,Digit3:3,Digit4:4,Digit7:7};
const editable='input,textarea,select,[contenteditable="true"]';

// Passive overlay. Do not release the pointer, pause, or clear movement keys.
// PlayerMatch unmounts this overlay while the P menu owns Tab.
export function BattleReport(props:Props&{onPin:(id:string|null)=>void}){
  const [held,setHeld]=useState(false);
  // Keep the visible page anchored while fresh messages continue to arrive.
  const [end,setEnd]=useState<number|null>(null);
  const latest=useRef(props),showing=useRef(false);
  useLayoutEffect(()=>{latest.current=props;});
  useLayoutEffect(()=>{
    const close=()=>{if(showing.current){showing.current=false;setHeld(false);setEnd(null);}};
    const down=(e:KeyboardEvent)=>{
      if(document.querySelector('dialog[open]:not(.pilot-guide)')||e.defaultPrevented||e.ctrlKey||e.metaKey||e.altKey||e.isComposing||
          (e.target as Element)?.closest?.(latest.current.spectate?'textarea,input:not([type=range]),[contenteditable=true]':editable))return;
      if(showing.current&&(e.code==='PageUp'||e.code==='PageDown')){
        const length=latest.current.history?.length??0;
        if(length<=6)return;
        e.preventDefault();e.stopImmediatePropagation();
        setEnd(prev=>{
          const edge=Math.min(prev??length,length);
          if(e.code==='PageUp')return edge>6?edge-6:edge;
          return edge+6>=length?null:edge+6;
        });
        return;
      }
      if(latest.current.spectate&&e.code!=='Tab')return;
      if(e.code!=='Tab'&&!(showing.current&&hotkeys[e.code]))return;
      if(document.hidden){close();return;}
      e.preventDefault();
      if(hotkeys[e.code])e.stopImmediatePropagation(); // Keep pin shortcuts out of command orders.
      if(e.repeat)return;
      if(e.code==='Tab'){showing.current=true;setHeld(true);return;}
      const {frame,robot,pin,onPin}=latest.current;
      const target=frame.robots.find(r=>r.team!==robot.team&&r.slot===hotkeys[e.code]);
      if(!target)return;
      if(pin===target.id)onPin(null);
      else if(readRadar(frame,robot.team).contact(target.id,target.slot)?.point)onPin(target.id);
    };
    const up=(e:KeyboardEvent)=>{if(e.code==='Tab')close();};
    window.addEventListener('keydown',down,true);
    window.addEventListener('keyup',up,true);
    window.addEventListener('blur',close);
    window.addEventListener('pagehide',close);
    window.addEventListener('pointerdown',close,true);
    document.addEventListener('visibilitychange',close);
    return ()=>{
      window.removeEventListener('keydown',down,true);
      window.removeEventListener('keyup',up,true);
      window.removeEventListener('blur',close);
      window.removeEventListener('pagehide',close);
      window.removeEventListener('pointerdown',close,true);
      document.removeEventListener('visibilitychange',close);
    };
  },[]);
  if(!held)return null;
  const history=props.history;
  const edge=Math.min(end??Infinity,history?.length??0);
  const recent=history?history.slice(Math.max(0,edge-6),edge).reverse():props.recent;
  return <ReportView {...props} recent={recent}/>;
}

function ally(frame:Frame,r:Robot):RadarContact{
  const reserve=Math.floor(fortressReserve(frame,r)/(is42(r.role)?10:1));
  return {hp:r.hp,ammo:r.ammo+reserve,point:[r.x,r.y],posture:r.posture,enhanced:r.posture_enhanced,
    attack:r.attack_multiplier,defense:r.defense_buff,vulnerability:r.vulnerability,
    cooling:Math.round(Math.max(r.cooling_bonus??0,r.cooling_rate*((r.cooling_multiplier??1)-1))),
    state:!r.alive?'down':r.weak?'weak':r.invulnerable?'immune':'alive'};
}
const percent=(n:number)=>Math.round(n*100)+'%';
function buffs(row:RadarContact){
  const chips=[];
  if(row.attack&&row.attack>1)chips.push('攻击+'+percent(row.attack-1));
  if(row.defense)chips.push('防御+'+percent(row.defense));
  if(row.vulnerability)chips.push('易伤'+percent(row.vulnerability));
  if(row.regen)chips.push('回血'+row.regen+'%/s');
  if(row.cooling)chips.push('冷却+'+row.cooling+'/s');
  return chips.join('  ')||'—';
}
const zoneLabels:Record<string,string>={};
for(const side of ['red','blue']){
  const prefix=side==='red'?'红':'蓝';
  for(const [id,name] of Object.entries({base:'基地',supply:'补给',high_point:'高点',fortress:'堡垒',outpost:'前哨',central:'中央',highland_low:'高地',road:'公路'}))
    zoneLabels[side+'_'+id]=prefix+name;
  for(const [id,name] of Object.entries({road_tunnel:'公路隧道',near_tunnel:'近隧道',far_tunnel:'远隧道'}))
    for(let i=0;i<3;i++)zoneLabels[side+'_'+id+'_'+i]=prefix+name+(i+1);
}
function Side({spectate,team,radar,frame,robot,images,pin}:Props&{team:TeamId;radar:RadarFeed}){
  const own=spectate||team===robot.team,league=isLeague(frame);
  const player=(r:Robot)=>frame.player_seats?.find(([side,slot])=>side===r.team&&slot===r.slot);
  const number=(r:Robot)=>{
    const seat=player(r);
    return <span className="br-number"><b>{r.slot}</b>{seat&&<PlayerPing sample={seat[2]}/>}</span>;
  };
  const badge=(r:Robot)=>player(r)&&<strong className="br-player">玩家</strong>;
  const lambda=!league&&frameSeason(frame)==='2027'?logisticsOf(frame,team):null;
  const {wave}=radar;
  const list=frame.robots.filter(r=>r.team===team).sort((a,b)=>a.slot-b.slot);
  const hangar=list.find(r=>r.role==='aerial');
  const fleet=own?hangar?.drones:undefined;
  const cash=own?frame.teams[team].resources:wave?.coins;
  return <section className={'br-side '+team} aria-label={PLAYER_TEAM_NAMES[team]}>
    <div className="br-team">{!touch&&<TeamCrest team={team} size={44}/>}<strong>{PLAYER_TEAM_NAMES[team]}</strong>{!spectate&&<em>{own?'我方':'对方'}</em>}
      {frameSeason(frame)==='2027'&&<span className="br-control">控制度 <b>{formatControl(frame.teams[team].control)}</b></span>}
      {league?<span>击毁 <b>{frame.teams[team].kills}</b></span>:<><span>基地 <b>{Math.ceil(frame.bases[team].hp)}</b>
        {lambda!==null&&<small className="br-logistics" title={`基地后勤系数 λ = ${Number(lambda.toFixed(5))} · 复活读条 ×${Number((1/lambda).toFixed(3))} · 补给回血、远程回血和交互带宽 ×${Number(lambda.toFixed(5))} · 图传像素 ${Number((lambda*lambda*100).toFixed(2))}%`}>
          后勤 λ {Number((lambda*100).toFixed(2))}%
        </small>}</span>
      <span>前哨 <b>{Math.ceil(frame.outposts[team].hp)}</b></span></>}
      <span>金币 <b>{cash==null?'—':Math.floor(cash)}</b>{!own&&wave&&<> / 总计 {Math.floor(wave.total)}</>}</span>
    </div>
    <div className="br-grid br-columns"><span>机位{frame.player_seats&&' / Ping'}</span><span>生命值</span><span>允许发弹</span><span>场地坐标 / m</span><span>状态与增益</span></div>
    {list.filter(r=>r.role!=='aerial').map(r=>{
      const row=own?ally(frame,r):radar.contact(r.id,r.slot);
      const exposure=own?0:radar.exposure(r.id);
      const focused=!!row?.point&&r.id===pin;
      const status=own&&r.red_card?'红牌':row?.state?({
        alive:'存活',immune:'无敌',weak:own&&!r.invulnerable?'虚弱':'无敌 · 虚弱',down:'阵亡'
      })[row.state]:'—';
      const image=images[r.id]??images[r.model_asset+'|'+team];
      return <div key={r.id} className="br-grid br-row" data-you={!spectate&&robot.id===r.id} data-focus={focused}>
        <div className="br-id">{number(r)}{image&&<img src={image} alt=""/>}
          <span>{ROLE_NAMES[r.role]}{badge(r)}<small>{!league&&own&&r.role==='heavy'?(spectate||robot.id!==r.id?'':'当前机位 · ')+'Lv. '+r.level:spectate?'':robot.id===r.id?'当前机位':own?(league?'我方':'Lv. '+r.level):focused?'已关注':row?.point?'按 '+r.slot+' 关注':'—'}</small></span>
        </div>
        <div><b>{row?Math.max(0,Math.ceil(row.hp)):'—'}</b>{own&&<small> / {r.max_hp}</small>}</div>
        <div><b>{row?.ammo??'—'}</b></div>
        <div className="br-coord">{row?.point?row.point.map(v=>v.toFixed(2)).join(' , '):'—'}</div>
        <div className="br-state">{status}
          {row?.posture&&<> · {row.enhanced?'强化':''}{{move:'移动',attack:'进攻',defense:'防御'}[row.posture]}</>}
          {exposure>0?<em>雷达 {percent(exposure)}</em>:radar.track(r.id)?.marked?<i>已标记</i>:null}
          <small>{row?buffs(row):league?'—':'无信息波数据'}</small>
        </div>
      </div>;
    })}
    {league&&<LeagueProgress frame={frame} team={team}/>}
    {hangar&&<div className="br-air" data-you={!spectate&&hangar.id===robot.id}>{number(hangar)}<b>指挥手{badge(hangar)}</b>
      {own?<>{hangar.red_card?'红牌':fleet?<><span>在空 {fleet.filter(d=>d.state==='flying').length} / {fleet.length}</span>
        {fleet.map(d=><span key={d.index}>{d.index} 号　{d.state==='disabled'?'停用':d.battery_wh.toFixed(1)+' Wh'}</span>)}</>:'—'}</>
        :<span>信息波不包含机库和无人机数据</span>}</div>}
  </section>;
}

function Signal({feed,frame,team}:{feed:RadarFeed;frame:Frame;team:TeamId}){
  const {station,online,blocked,wave,boost,exposure}=feed;
  const seconds=online?Math.floor(station!.seconds):0;
  const targets=frame.robots.filter(r=>r.team!==team&&exposure(r.id)>0).map(r=>r.slot+' 号 '+percent(exposure(r.id)));
  const hit=wave?.hit,armor=wave?.armor;
  const own=frame.adaptive_armor?.teams[team];
  return <div className="br-signal">
    <section><strong><RadioTower size={23}/>我方雷达 {online&&'· 加密 '+station!.level+' 级'}</strong>
      <b className={!online||blocked?'br-gold':''}>{!online||blocked?feed.effect:boost?'双倍易伤还剩 '+boost+' 秒':'易伤计时正常'}</b>
      <span>{wave?'信息波 10 Hz':'未收到信息波'}　{online&&'双倍易伤可用 '+station!.double+' 次'}</span>
    </section>
    <section><strong><Timer size={23}/>双倍易伤　{online?seconds+' / 120 s':'—'}</strong>
      <div className="br-meter"><i style={{width:seconds/1.2+'%'}}/></div>
      <span>{!online?'雷达离线，无法标记':blocked?'易伤和累计计时暂停':targets.length?'集火 '+targets.join('　'):seconds>=120?'本局次数已达上限':'准确标记敌方累计 60 秒获得一次'}</span>
    </section>
    <section><strong><ScanLine size={23}/>对方增益点</strong>
      <div className="br-zones">{wave?wave.zones.map(k=>zoneLabels[k]).filter(Boolean).join('　')||'未报告激活点':'—'}</div>
      <span>控制　{wave?Object.entries(wave.control).map(([id,value])=>zoneLabels[id]+(value==='temporary'?'（临时）':'')).join('　')||'无':'—'}</span>
    </section>
    <section><strong><Shield size={23}/>装甲反馈 · mm</strong>
      <span>我方加固 {own?.center_mm?.join(', ')??'—'}　对方 {armor?armor.center_mm.join(', ')+'　R '+armor.radius_mm:'—'}</span>
      <span>上次命中　{hit?hit.point_mm.map(Math.round).join(', ')+'　'+({default:'普通区',reinforced:'加固区',unreinforced:'未加固区'})[hit.region]:'—'}</span>
    </section>
  </div>;
}

export function ReportView(props:Props){
  const {frame,robot}=props;
  const radar=readRadar(frame,robot.team);
  return <div className="battle-report" role="region" aria-label="双方战况">
    <div className="br-board">
      <div className="br-head"><h2>双方战况</h2><time>{clock(frame.remaining)}</time><span>{touch?'松开战况收起':<>{(props.history?.length??0)>6&&'PgUp / PgDn 翻阅战况　'}松开 <kbd>Tab</kbd> 收起</>}</span></div>
      <div className="br-pair"><Side {...props} team="red" radar={radar}/><Side {...props} team="blue" radar={radar}/></div>
      {!!props.recent?.length&&<div className="br-recent" aria-label="最近战况">{props.recent.map(row=>
        <span key={row.key} className={row.tone}><time>{row.stamp}</time>{row.text}</span>)}</div>}
      {isLeague(frame)?<div className="br-foot">
        <span>每占一处，对方每秒扣 1 点。己方每阵亡一台扣 10 点。</span>
        <span>高地防御 +25%　·　3 秒内穿过己方隧道，冷却 ×1.5，持续 60 秒</span>
      </div>:props.spectate?null:<><Signal feed={radar} frame={frame} team={robot.team}/>
      <div className="br-foot">{!touch&&<span>按住 Tab 时按 <b>1　3　4　7</b> 关注对应敌机，再按一次取消</span>}<span>雷达易伤已计入总易伤　·　横线表示无数据或无增益</span></div></>}
    </div>
  </div>;
}
