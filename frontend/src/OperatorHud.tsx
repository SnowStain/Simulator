import {memo} from 'react';
import {cargoLabel,is42,type Frame,type MatchEvent,type Robot,type TeamId} from './types';
import {directFold,postureWindow} from './pilotHud';
import {runeAvailability,runeOperator} from './pilotRune';
import {clock} from './media';

type Entry={key:number;stamp:string;text:string;tone?:'own'|'warn'};
type Channel='system'|'unit';

// Called once per batch after the connection has deduplicated the referee events.
// Keep this independent of the replay/highlight buffer and of React's render rate.
export class OperatorJournal{
  system:Entry[]=[];
  unit:Entry[]=[];
  private key=0;
  private burst?:{time:number;damage:number;hits:number;key:number};
  constructor(private team:TeamId,private slot:number){}
  receive(events:MatchEvent[],frame:Frame){
    if(!events.length)return;
    const me=frame.robots.find(r=>r.team===this.team&&r.slot===this.slot);
    if(!me||me.red_card)return;
    for(const e of events){
      const time=e.time??frame.time;
      const write=(channel:Channel,text:string,tone?:Entry['tone'])=>{
        this[channel]=[...this[channel].slice(-3),{key:++this.key,stamp:clock(frame.duration-time).replace(/^0/,''),text,tone}];
      };
      if(e.type==='income'&&e.coins!=null&&(!e.team||e.team===this.team))write('system',`获得 ${e.coins} 金币`);
      if(e.team===this.team&&e.type==='radar_double')write('system','双倍易伤开启 30 秒 · 优先集火标记目标','own');
      if(e.team===this.team&&e.type==='radar_wave')write('system','雷达加密升级 · 按住 Tab 查看干扰状态','own');
      if(!e.robot)continue;
      const bot=frame.robots.find(b=>b.id===e.robot);
      if(!bot)continue;
      const mine=me.id===bot.id;
      if(e.type==='ammo_purchase'&&bot.team===this.team&&e.amount!=null&&e.cost!=null)
        write('system',`${bot.slot} 号${e.remote?'远程':''}兑换 ${e.amount} 发 ${is42(bot.role)?42:17} mm 弹丸，消耗 ${e.cost} 金币`,mine?'own':undefined);
      if(e.type==='destroy'){
        const actor=frame.robots.find(b=>b.id===e.killer);
        const label=(b:Robot)=>(b.team==='red'?'红':'蓝')+b.slot+' 号';
        write('unit',actor?`${label(actor)} 击毁 ${label(bot)}`:`${label(bot)} 被击毁`,bot.team===this.team?'warn':'own');
      }
      if(!mine)continue;
      if(e.type==='hit'&&e.damage!=null){
        const old=this.burst;
        const continued=old&&time>=old.time&&time-old.time<.55&&this.unit.at(-1)?.key===old.key;
        this.burst={key:this.key+1,time,damage:e.damage+(continued?old.damage:0),hits:1+(continued?old.hits:0)};
        if(continued)this.unit=this.unit.slice(0,-1);
        write('unit',`受到 ${this.burst.hits} 次命中，损失 ${Math.round(this.burst.damage)} 点生命值`,'warn');
      }
      if(e.type==='respawn')write('unit',e.instant?'满血复活':'免费复活 · 返回基地或补给区解除虚弱','own');
      if(e.type==='unit_pickup')write('unit','已取出能量单元','own');
      if(e.type==='launcher_installed')write('unit','42 mm 发射机构已定装','own');
      if(e.type==='ammo_delivered'&&e.amount!=null)write('system',`弹药已送达 · +${e.amount} 发`,'own');
      if(e.type==='remote_heal')write('system','回血补给已送达','own');
    }
  }
}

const LogRows=memo(function LogRows({label,rows}:{label:string;rows:Entry[]}){
  return <section aria-label={label+'消息'}><strong>{label}</strong>
    {rows.map(row=><div key={row.key} className={row.tone}><time>{row.stamp}</time>{row.text}</div>)}
  </section>;
});
export function OperatorLog({journal}:{journal:OperatorJournal}){
  return <div className="operator-log"><LogRows label="系统" rows={journal.system}/><LogRows label="机器人" rows={journal.unit}/></div>;
}

// Unnumbered visual guides. They never alter the sight ray, the scope or the world-space jump lines.
export function GroundSight({heat,armed,guides}:{heat:number;armed:boolean;guides:boolean}){
  return <div className="pilot-reticle">
    <svg className="pilot-heatring" viewBox="-560 -250 1120 500" fill="none" aria-label="准星和枪管热量">
      {guides&&<path d="M-535 220L-10 -61 M10 -61L558 206" stroke="#fff789" strokeWidth="1.8"/>}
      {armed&&heat>0&&<>
        <circle r="76" stroke="#09121b66" strokeWidth="8"/>
        <circle r="76" pathLength="100" transform="rotate(-90)" stroke="#ff4a3e" strokeWidth="7" strokeDasharray={heat*100+' 100'}/>
      </>}
      <path d="M-22 0H-8 M8 0H22 M0 -22V-8 M0 8V22" stroke="#08111b" strokeWidth="4"/>
      <path d="M-22 0H-8 M8 0H22 M0 -22V-8 M0 8V22" stroke="#fff" strokeWidth="2"/>
      <circle r="1.7" fill="#fff"/>
      {armed&&<>
        <path d="M0 30V162 M-84 74H84 M-168 120H168" stroke="#ed3548" strokeWidth="2"/>
        <path d="M-50 59V89 M50 59V89 M-100 105V135 M100 105V135" stroke="#ff4159" strokeWidth="3.4"/>
        <path d="M-52 30H52M-36 20H36" stroke="#fff579" strokeWidth="2"/>
        <path d="M-24 24H24" stroke="#41f6ed" strokeWidth="2"/>
        <path d="M-14 27H14M-18 20H18" stroke="#ff6743" strokeWidth="2"/>
      </>}
    </svg>
  </div>;
}

function TerrainModes({mode}:{mode:number}){
  return <svg className="terrain-modes" viewBox="0 0 840 130" aria-label="行驶、登阶、跳跃、落地缓冲">
    <g fill="none" stroke="currentColor" strokeWidth={5.5} strokeLinejoin="round">
      <path d="M12 35H108 M12 53H108 M256 31L340 7 M252 71H288V44H348 M498 32L584 9 M492 71L588 44 M736 7L824 31 M732 44H768V71H828"/>
    </g>
    <path fill="currentColor" d="M91 29L111 35L91 41Z M91 47L111 53L91 59Z M322 6L344 6L326 18Z M566 7L588 8L569 19Z M807 20L827 32L805 32Z"/>
    <g transform={`translate(${60+240*mode} 72)`} fill="#ff587c">
      <path d="M0 0V38" stroke="#ff587c" strokeWidth={5}/><circle cy={38} r={11}/>
    </g>
  </svg>;
}

type Instruments={
  robot:Robot;frame:Frame;legs:boolean;climb:boolean;climbing:boolean;spinning:boolean;boost:boolean;
  jumping:boolean;landing:boolean;high:boolean;marks:boolean;units:number;canBuy:boolean;assembly:boolean;
};
export function RoleInstruments({robot:r,frame,legs,climb,spinning,boost,climbing,jumping,landing,high,marks,units,canBuy,assembly}:Instruments){
  const heavy=r.role==='heavy',sentry=r.role==='sentry',balance=r.model_slot===305,fold=directFold(r);
  const rune=runeOperator(r)&&frame.runes?.[r.team],large=frame.time>=180;
  const available=rune&&(large?rune.large_chances:rune.small_chances);
  const runeHint=rune&&runeAvailability(frame,r);
  const action=(key:string,label:string,on=false)=><div className={on?'on':''}><kbd>{key}</kbd>{label}</div>;
  const folded=(r.transform_progress??0)>=1-1e-8;
  const launcher=r.launcher==='installed'||r.launcher==='fitted';
  return <>
    {r.hp<r.max_hp*.25&&<div className="operator-critical" aria-hidden/>}
    {rune&&<div className="operator-rune">{runeHint||<><kbd>F</kbd>长按开启{large?'大':'小'}能量机关 ({available})</>}</div>}
    {balance&&<TerrainModes mode={landing?3:jumping||r.grounded===false?2:climbing?1:0}/>}
    {fold&&<div className="operator-task fold"><span>云台{folded?'已折叠':(r.transform_progress??0)>1e-8?'折叠量':'已展开'}</span>
      <meter aria-label="云台折叠量" min={0} max={1} value={r.transform_progress??0}/><b>{Math.round(100*(r.transform_progress??0))}%</b></div>}
    {heavy&&<div className="operator-task heavy"><span>能量单元</span>
      <b>{units} / {r.dual_cargo?4:3}</b><i/>{r.dual_cargo?cargoLabel(r):r.arm_count===2?'双臂':'单臂'}<i/>{assembly?'科技核心装配中':launcher?'42 mm 已装配':r.launcher==='installing'?'发射机构装配中':'42 mm 待装配'}</div>}
    {sentry&&<div className="operator-task stance">
      {(['attack','defense','move'] as const).map((name,i)=>{
        const budget=postureWindow(r,name,frame.time);
        return <span key={name} className={r.posture===name?'current':''}>{['进攻','防御','移动'][i]} <b>{budget.enhancedLeft.toFixed(1)} s</b></span>;
      })}
    </div>}
    <aside className="operator-modes" aria-label="底盘和兵种操作">
      <strong>{heavy?'HEAVY':sentry?'SENTRY':'CHASSIS'} MODE</strong>
      {action('SHIFT','自旋',spinning)}
      {r.supercap_energy_j!==undefined&&action('C','超电',boost)}
      {climb&&action('X','登阶',climbing)}
      {legs&&action('SPACE','跳跃',jumping&&!high)}
      {balance&&action('Z','大跳',jumping&&high)}
      {balance&&action('U','起跳线',marks)}
      {fold&&action('E',folded?'展开云台':'折叠云台',folded)}
      {heavy&&action('I',assembly?'操作核心':'取矿 / 装配',!!r.unit_pickup||assembly)}
      {heavy&&!launcher&&action('J','长按安装',r.launcher==='installing')}
      {heavy&&launcher&&action('R','吊射瞄具')}
      {sentry&&action('Y','姿态强化',!!r.posture_enhanced)}
    </aside>
    <div className="operator-keys">{canBuy&&<span><kbd>O</kbd>本地买弹</span>}<span><kbd>H</kbd>远程补给</span><span><kbd>P</kbd>驾驶菜单</span><span><kbd>Tab</kbd>战况</span></div>
    <div className="operator-input">
      <span>发射</span><small>{heavy&&!launcher?'安装发射机构后开火':'左键  开火　　 右键  辅助瞄准'}</small>
      <span>控制</span><small>W A S D  移动　 鼠标  转动云台</small>
    </div>
  </>;
}
