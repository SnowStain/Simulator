import {askSoul} from './decision.mjs';
import {useRef,useState,type FormEvent} from 'react';
import {teamTitle,roleTitle,sides} from './player/formation';
import {request} from './player/transport';
import {secondsLeft,type Decision,type Entry,type Live,type Unit} from './hostTypes';
import {RMUL_MAP,type TeamId} from './types';
import type {LeagueModules} from './hostTypes';

const moduleNames:Record<keyof LeagueModules,string>={
  main_offline:'主控离线',armor_offline:'离线装甲数量',supercap_offline:'超级电容离线',
  speed_offline:'测速模块离线',launcher_loss_percent:'42 mm 发射机构丢包率 (%)',
};
const fields={
  ...moduleNames,
  set:'设定金币',delta:'增减金币',level_cap:'步兵等级上限',energy_units_left:'剩余能量单元',fortress_ammo:'堡垒弹量',
  hp:'当前血量',max_hp:'血量上限',level:'步兵等级',experience:'步兵经验',ammo:'剩余弹量',heat:'当前热量',
  max_heat:'热量上限',cooling_rate:'冷却速率',buffer_energy_j:'缓冲能量 (J)',weak:'虚弱',
  fpv_blocked_s:'操作界面遮挡 (秒)',power_cutoff_s:'底盘断电 (秒)',invulnerable_s:'无敌 (秒)',
  air_emergency:'空中系统紧急情况',air_stop:'安全员紧急停桨',safety_red:'安全员红牌',air_intervention:'违规干预自动飞行',
  core_rotation:'旋转科技核心不可操作结构',detected_42:'补录测速模块检测到的 42 mm 弹丸',
  yellow:'黄牌',red:'红牌罚下',yellow_both:'双方同时黄牌',forfeit:'本局判负',
  locator_offline:'定位模块离线',locator_online:'定位模块恢复',dart_offline:'飞镖离线',dart_red:'飞镖红牌',
  radar_red:'雷达红牌',radar_online:'雷达恢复',radar_offline:'雷达离线',
};
type Key=keyof typeof fields;
const leagueActions:Record<string,Key[]>={
  判罚与设备:['yellow','red','yellow_both','forfeit'],
  设备状态:Object.keys(moduleNames) as (keyof LeagueModules)[],
};
const standardActions:Record<string,Key[]>={
  队伍:['set','delta','level_cap','energy_units_left','fortress_ammo'],
  机器人:['hp','max_hp','level','experience','ammo','heat','max_heat','cooling_rate','buffer_energy_j','weak','fpv_blocked_s','power_cutoff_s','invulnerable_s','main_offline','speed_offline','launcher_loss_percent'],
  判罚与设备:['yellow','red','yellow_both','forfeit','locator_offline','locator_online','dart_offline','dart_red','radar_red','radar_online','radar_offline','air_emergency','air_stop','safety_red','air_intervention','core_rotation','detected_42'],
};
const names:Record<string,string>={...fields,resources:'金币',fortress_capacity:'堡垒容量',infantry:'步兵',robot:'机体',
  alive:'存活',power_limit:'功率上限',overheated:'过热',heat_permanent_lock:'永久热量锁定',
  respawn_progress:'复活进度',respawn_required:'复活所需进度'};
function format(v:unknown):string{
  if(typeof v==='boolean')return v?'是':'否';
  if(typeof v==='number')return String(Math.round(v*100)/100);
  if(Array.isArray(v))return v.map(format).join(' / ');
  if(v&&typeof v==='object')return Object.entries(v).map(([k,n])=>(names[k]??k)+' '+format(n)).join(' · ');
  return String(v);
}
const unitName=(r:Unit)=>teamTitle(r.team)+' '+r.slot+' 号'+roleTitle(r);

function record({command:c,tick,events}:Entry,live:Live){
  const unit=live.robots.find(r=>r.id===c.robot);
  const title=c.kind==='coins'?fields[c.set===undefined?'delta':'set']:
    c.kind==='rmul_modules'?'设备状态 · '+format(c.values):c.values?Object.keys(c.values).map(k=>fields[k as Key]).join('、'):fields[c.kind as Key];
  const error=events.find(e=>e.type==='referee_error');
  const change=events.find(e=>e.type==='referee_adjustment');
  const result=error?'未执行 · '+error.reason:tick===null?(live.running?'排队中，等待引擎回报':'比赛未进行，未确认执行'):change?
    '已生效 · '+format(change.before)+' → '+format(change.after):events.length?'已执行':'未收到生效回报';
  return <><b>{tick===null?'等待':('#'+tick)}</b><span>{unit?unitName(unit):c.team?teamTitle(c.team):'双方'} · {title}
    {c.reason&&c.reason!=='referee_decision'&&<small>　{c.reason}</small>}</span>
    <span className={error||!events.length?'warning':''}>{result}</span></>;
}

export function RulingLog({live}:{live:Live}){
  return live.log.length>0?<section className="ruling-log">
    <h3>裁判记录 <small>最近 30 条 · 按比赛帧记录</small></h3>
    <div aria-live="polite">{live.log.slice().reverse().map(entry=><div key={entry.index}>{record(entry,live)}</div>)}</div>
  </section>:null;
}

export function RefereeControls({live,grant,offline,refresh,revoke,roomSequence}:{
  roomSequence?:number;
  live:Live;grant:string|(()=>Promise<string>);offline:boolean;refresh:()=>void;revoke:()=>void}){
  const league=live.map===RMUL_MAP;
  const actions=league?leagueActions:standardActions;
  const [team,setTeam]=useState<TeamId>('red'),[group,setGroup]=useState(league?'判罚与设备':'队伍');
  const [action,choose]=useState<Key>(actions[group][0]),[target,setTarget]=useState('');
  const [amount,setAmount]=useState(''),[reason,setReason]=useState(''),[error,setError]=useState('');
  const [sending,setSending]=useState(false),sequence=useRef(roomSequence??0);
  const [receipt,setReceipt]=useState(0);
  const side=live.teams[team],ruling=group==='判罚与设备',both=action==='yellow_both';
  const moduleKey=group==='设备状态'?action as keyof LeagueModules:null;
  const air=['air_emergency','air_stop','safety_red','air_intervention'].includes(action);
  const byRobot=air||action==='detected_42'||!!moduleKey||group==='机器人'||['yellow','red','locator_offline','locator_online'].includes(action);
  const infantry=action==='level'||action==='experience';
  const units=live.robots.filter(r=>r.team===team&&(!['launcher_loss_percent','detected_42'].includes(action)||r.role==='heavy')&&(!infantry||r.role==='infantry')&&
    (!r.red_card||action==='locator_online'||action==='locator_offline')&&
    (air?r.role==='aerial':r.role!=='aerial'||action==='red'||action==='yellow'));
  const robot=target?units.find(r=>r.id===target):units[0];
  function changeValue(v:string){
    if(byRobot&&robot)setTarget(robot.id);
    setAmount(v);
  }
  const confirmed=live.log.find(item=>item.index===receipt&&item.tick!==null);
  const coins=action==='set'||action==='delta',flag=action==='weak'||action==='main_offline'||action==='speed_offline'||!!moduleKey&&moduleKey!=='launcher_loss_percent'&&moduleKey!=='armor_offline';
  let min=0,max=65535,value:number|boolean=0;
  switch(action){
    case 'delta': min=-Math.floor(side.resources); max=Math.floor(65535-side.resources);value=side.resources;break;
    case 'set': value=side.resources;break;
    case 'level_cap': min=1;max=10;value=side.level_cap;break;
    case 'energy_units_left': max=6;value=side.energy_units_left;break;
    case 'fortress_ammo': max=side.fortress_capacity;value=side.fortress_ammo;break;
  }
  if(robot)switch(action){
    case 'main_offline':value=robot.offline_at!=null;break;
    case 'speed_offline':value=!!robot.speed_offline;break;
    case 'launcher_loss_percent':max=100;value=robot.launcher_loss_percent??0;break;
    case 'fpv_blocked_s': max=420;value=secondsLeft(robot.fpv_blocked_until,live.time);break;
    case 'power_cutoff_s': max=420;value=secondsLeft(robot?.power_cutoff_until,live.time);break;
    case 'invulnerable_s': max=420;value=secondsLeft(robot?.invulnerable_until,live.time);break;
    case 'level': min=1;max=side.level_cap;value=robot?.level;break;
    case 'experience': max=side.max_experience;value=robot?.experience;break;
    case 'max_hp': min=1;value=robot?.max_hp;break;
    case 'hp': max=Math.floor(robot?.max_hp);value=robot?.hp;break;
    case 'buffer_energy_j': max=60;value=robot?.buffer_energy_j;break;
    case 'weak': case 'ammo': case 'heat': case 'max_heat': case 'cooling_rate':value=robot?.[action];break;
  }
  if(moduleKey){
    max=moduleKey==='armor_offline'?4:moduleKey==='launcher_loss_percent'?100:1;
    value=robot?.rmul?.modules[moduleKey]??0;
  }
  function reset(key:Key){choose(key);setAmount('');setError('');}
  const waiting=(live.log.at(-1)?.index??0)<receipt||live.log.at(-1)?.tick===null;
  const needAlive=byRobot&&robot&&!robot.alive&&['weak','heat','buffer_energy_j','invulnerable_s'].includes(action);
  const locked=!!moduleKey&&!robot?.rmul?.modules||offline||!live.running||sending||waiting||needAlive||(byRobot&&!robot);
  const number=Number(amount);
  const fraction=!league&&action==='launcher_loss_percent';
  const valid=ruling||!!amount&&(fraction?Number.isFinite(number):Number.isInteger(number))&&min<=number&&number<=max&&(action!=='delta'||number!==0);
  async function submit(e:FormEvent){
    e.preventDefault();
    if(locked||!valid||(byRobot&&!robot))return;
    const command:Decision={kind:moduleKey?'rmul_modules':ruling?action:coins?'coins':byRobot?'robot_state':'team_state'};
    if(byRobot&&robot)command.robot=robot.id;
    else if(!both)command.team=team;
    if(moduleKey&&robot?.rmul)command.values={...robot.rmul.modules,[moduleKey]:flag?amount==='1':number};
    else if(coins)command[action]=number;
    else if(!ruling)command.values={[action]:flag?amount==='1':number};
    if(reason.trim())command.reason=reason.trim();
    if(action!=='air_stop'&&(ruling||action==='hp'&&number===0)&&!await askSoul('执行「'+fields[action]+(ruling?'':'清零')+'」？','操作对象为'+
      (byRobot&&robot?unitName(robot):both?'双方':teamTitle(team)),'确认执行'))return;
    setSending(true);setError('');
    try{
      const token=typeof grant==='string'?grant:await grant();
      const reply=await request<{index:number}>(roomSequence===undefined?'/api/host/referee':'/api/lan/ruling',
        {match_id:live.match_id,grant:token,sequence:++sequence.current,command});
      setReceipt(reply.index);
      setAmount('');setReason('');refresh();
    }catch(err){
      if((err as {status?:number}).status===403)revoke();
      setError((err as Error).message);
    }finally{setSending(false);}
  }
  return <form onSubmit={submit} className="referee">
    <nav>{Object.keys(actions).map(g=><button type="button" key={g} aria-pressed={g===group}
      onClick={()=>{setGroup(g);reset(actions[g][0]);}}>{league||g==='判罚与设备'?g:g+'调值'}</button>)}
      <small>{league?'RMUL 2027 · 本局判罚与设备状态':ruling?'RMUC 2027 · 本局判罚与设备状态':'仅限本局训练 · 65535 为模拟器编辑上限'}，不连接裁判设备</small>
    </nav>
    <div className="ref-input">
      {!both&&<label>阵营<select value={team} onChange={e=>{setTeam(e.target.value as TeamId);setTarget('');reset(action);}}>
        {sides.map(s=><option key={s} value={s}>{teamTitle(s)}</option>)}</select></label>}
      <label>操作<select value={action} onChange={e=>{setTarget('');reset(e.target.value as Key);}}>
        {actions[group].map(k=><option key={k} value={k}>{fields[k]}</option>)}</select></label>
      {byRobot&&<label>目标<select value={robot?.id||''} onChange={e=>{setTarget(e.target.value);reset(action);}}>
        {!robot&&<option value="">{units.length?'请重新选择目标':'无可用目标'}</option>}
        {units.map(r=><option value={r.id} key={r.id}>{unitName(r)}</option>)}</select></label>}
      {!ruling&&(!byRobot||robot)&&<label>{action==='delta'?'变化量，扣减填负数':'目标值'} · 当前 {format(value)}
        {flag?<select value={amount} onChange={e=>changeValue(e.target.value)}>
          <option value="">请选择</option><option value="1">开启</option><option value="0">关闭</option>
        </select>:<input type="number" min={min} max={max} required step={fraction?'any':1} placeholder={min+' 至 '+max}
          value={amount} onChange={e=>changeValue(e.target.value)}/>}</label>}
      <label>原因（选填）<input maxLength={128} value={reason} onChange={e=>setReason(e.target.value)}/></label>
      <button className="main-action" disabled={locked||!valid}>{sending?'正在提交':ruling?'提交判定':'提交调值'}</button>
    </div>
    <small>{!live.running?'正式开赛后可操作':waiting?'已入队，正在等待引擎回报':needAlive?'此项需先恢复机器人血量':
      air&&robot?.emergency_until!=null?'紧急停桨剩余 '+secondsLeft(robot.emergency_until,live.time)+' 秒':
      action==='air_stop'?'非紧急停桨将对空中系统出示红牌':action==='air_emergency'?'触发后须在 5 秒内停桨':
      action==='detected_42'?'仅用于记录异常发弹，正常射击自动计数':
      action==='hp'?'血量清零将击毁，正值可复活未被罚下的地面机器人':action==='delta'?'增减量须非零，余额保持在 0 至 65535':
      action==='level_cap'?'降低等级上限会同步限制本队步兵的等级与经验':'提交后请核对裁判记录中的引擎回报'}</small>
    {error&&<strong role="alert">{error}</strong>}
    {confirmed&&!error&&<div className="receipt" role="status">{record(confirmed,live)}</div>}
  </form>;
}
