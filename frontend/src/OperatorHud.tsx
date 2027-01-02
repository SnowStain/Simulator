import {keyLabel,tr} from './player/options';
import {memo} from 'react';
import {touch} from './mobile/device';
import {cargoLabel,is42,isLeague,type Frame,type MatchEvent,type Robot,type TeamId} from './types';
import {balanceInfantry,lowersChassis,directFold,inBalanceStance,postureWindow,launcherStage} from './pilotHud';
import {runeAvailability,runeOperator} from './pilotRune';
import {clock} from './media';
import {publicNotice,teamNotice} from './matchNotices';

type Entry={key:number;stamp:string;text:string;tone?:'own'|'warn'};
type Channel='system'|'unit';

// Called once per batch after the connection has deduplicated the referee events.
// Keep this independent of the replay/highlight buffer and of React's render rate.
export class OperatorJournal{
  system:Entry[]=[];
  unit:Entry[]=[];
  history:Entry[]=[];
  get recent(){return this.history.slice(-6).reverse();}
  private key=0;
  private burst?:{time:number;damage:number;hits:number;key:number};
  constructor(private team:TeamId,private slot:number){}
  receive(events:MatchEvent[],frame:Frame,transitions:readonly {text:string;team:TeamId;stamp:string}[]=[]){
    if(!events.length&&!transitions.length)return;
    const me=frame.robots.find(r=>r.team===this.team&&r.slot===this.slot);
    if(!me||me.red_card)return;
    for(const e of events){
      const time=e.time??frame.time;
      const write=(channel:Channel,text:string,tone?:Entry['tone'])=>{
        const entry={key:++this.key,stamp:clock(frame.duration-time).replace(/^0/,''),text,tone};
        this[channel]=[...this[channel].slice(-3),entry];
        if(e.type!=='hit')this.history.push(entry);
      };
      const mine=e.robot===me.id;
      const owner=e.type==='ammo_purchase'?frame.robots.find(r=>r.id===e.robot):undefined;
      if(owner?.team===me.team&&e.amount!=null&&e.cost!=null)
        write('system',`${owner.slot} 号${e.remote?'远程':''}兑换 ${e.amount} 发 ${is42(owner.role)?42:17} mm 弹丸，消耗 ${e.cost} 金币`,'own');
      if(e.type==='destroy'){
        const bot=frame.robots.find(b=>b.id===e.robot);
        if(!bot)continue;
        const actor=frame.robots.find(b=>b.id===e.killer);
        const label=(b:Robot)=>(b.team==='red'?'红':'蓝')+b.slot+' 号';
        write('unit',actor?`${label(actor)} 击毁 ${label(bot)}`:`${label(bot)} 被击毁`,bot.team===this.team?'warn':'own');
        continue;
      }
      if(mine&&e.type==='hit'&&e.damage!=null){
        const old=this.burst;
        const continued=old&&time>=old.time&&time-old.time<.55&&this.unit.at(-1)?.key===old.key;
        this.burst={key:this.key+1,time,damage:e.damage+(continued?old.damage:0),hits:1+(continued?old.hits:0)};
        if(continued)this.unit=this.unit.slice(0,-1);
        write('unit',`受到 ${this.burst.hits} 次命中，损失 ${Math.round(this.burst.damage)} 点生命值`,'warn');
      }
      else if(mine&&e.type==='respawn')write('unit',isLeague(frame)?'自动复活 · 回到己方补给区解除虚弱':e.instant?'满血复活':'免费复活 · 返回基地或补给区解除虚弱','own');
      else {
        const text=publicNotice(e,frame)||teamNotice(e,frame,me.team);
        if(text)write('system',text,e.team&&e.team!==me.team?'warn':'own');
      }
    }
    for(const {stamp,text,team} of transitions){
      const entry:Entry={key:++this.key,stamp,text,tone:team===me.team?'own':'warn'};
      this.history.push(entry);
      this.system=[...this.system.slice(-3),entry];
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
export const GroundSight=memo(function GroundSight({heat,armed}:{heat:number;armed:boolean}){
  return <div className="pilot-reticle">
    <svg className="pilot-heatring" viewBox="-560 -250 1120 500" fill="none" aria-label="准星和枪管热量">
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
});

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
  jumping:boolean;landing:boolean;high:boolean;marks:boolean;units:number;canBuy:boolean;assembly:boolean;standing:boolean;choosingPosture:boolean;
};
export function RoleInstruments({robot:r,frame,legs,climb,spinning,boost,climbing,jumping,landing,high,marks,units,canBuy,assembly,standing,choosingPosture}:Instruments){
  const heavy=r.role==='heavy',sentry=r.role==='sentry',balance=balanceInfantry(r.model_slot),fold=directFold(r);
  const ready=inBalanceStance(r);
  const league=isLeague(frame);
  const rune=!league&&runeOperator(r)&&frame.runes?.[r.team],large=frame.time>=180;
  const available=rune&&(large?rune.large_chances:rune.small_chances);
  const runeHint=rune&&runeAvailability(frame,r);
  const action=(key:string,label:string,on=false)=>touch&&!on?null:<div className={on?'on':''}><kbd>{key}</kbd>{label}</div>;
  const folded=(r.transform_progress??0)>=1-1e-8;
  const low=lowersChassis(r.model_slot);
  const stance=folded?'后撑低姿':(r.transform_progress??0)>1e-8?'姿态切换':'双轮平衡';
  const lift=folded?'云台已沉降':(r.transform_progress??0)>1e-8?'云台升降':'云台已升起';
  const suspension=folded?'低姿过洞':(r.transform_progress??0)>1e-8?'悬挂调整':'悬挂收紧';
  const launcher=r.launcher==='installed'||r.launcher==='fitted';
  const stage=launcherStage(r);
  return <>
    {r.hp<r.max_hp*.25&&<div className="operator-critical" aria-hidden/>}
    {rune&&rune.status==='idle'&&<div className="operator-rune">{runeHint||<><kbd>{keyLabel('KeyF')}</kbd>{large?tr('长按开启大能量机关','長按啟動大能量機關','Hold for large rune','長押しで大ルーン起動'):tr('长按开启小能量机关','長按啟動小能量機關','Hold for small rune','長押しで小ルーン起動')} ({available})</>}</div>}
    {balance&&!fold&&<TerrainModes mode={landing?3:jumping||r.grounded===false?2:climbing?1:0}/>}
    {fold&&<div className="operator-task fold"><span>{low?(r.model_slot===2735?stance:r.model_slot===2776?lift:suspension):'云台'+(folded?'已折叠':(r.transform_progress??0)>1e-8?'折叠量':'已展开')}</span>
      <meter aria-label={r.model_slot===2776?'云台沉降进度':low?'降姿进度':'云台折叠量'} min={0} max={1} value={r.transform_progress??0}/><b>{Math.round(100*(r.transform_progress??0))}%</b></div>}
    {heavy&&league&&<div className="operator-task heavy"><span>42 mm</span>
      <b>{r.launcher==='installed'?'已定装':r.launcher==='fitted'?'等待首发':stage?.text??(r.launcher==='installing'?'安装中':'等待安装')}</b></div>}
    {heavy&&!league&&<div className="operator-task heavy"><span>能量单元</span>
      <b>{units} / {r.dual_cargo?4:3}</b><i/>{r.dual_cargo?cargoLabel(r):r.arm_count===2?'双臂':'单臂'}<i/>{assembly?'科技核心装配中':launcher?'42 mm 已装配':stage?.text??(r.launcher==='installing'?'发射机构装配中':'42 mm 待装配')}</div>}
    {sentry&&!choosingPosture&&<div className="operator-task stance" aria-label="姿态强化剩余时间">
      {(['attack','defense','move'] as const).map((name,i)=>{
        const budget=postureWindow(r,name,frame.time);
        return <span key={name} aria-current={r.posture===name} className={r.posture===name?(r.posture_enhanced?'current enhanced':'current'):''}>
          {['进攻','防御','移动'][i]}<b>{budget.enhancedLeft.toFixed(1)} s</b>
          <i aria-hidden="true" style={{transform:'scaleX('+Math.min(1,budget.enhancedLeft/15)+')'}}/>
        </span>;
      })}
    </div>}
    <aside className="operator-modes" aria-label="底盘和兵种操作">
      <strong>{heavy?'HEAVY':sentry?'SENTRY':'CHASSIS'} MODE</strong>
      {action('SHIFT',tr('自旋','自旋','Spin','旋回'),spinning)}
      {r.supercap_energy_j!==undefined&&action(keyLabel('KeyC'),tr('超电','超電','Boost','加速'),boost)}
      {ready&&climb&&action(keyLabel('KeyX'),tr('登阶','登階','Climb','段差'),climbing)}
      {ready&&legs&&action(keyLabel('Space'),tr('跳跃','跳躍','Jump','ジャンプ'),jumping&&!high)}
      {ready&&balance&&action(keyLabel('KeyZ'),tr('大跳','大跳','High jump','大ジャンプ'),jumping&&high)}
      {ready&&balance&&action(keyLabel('KeyU'),tr('起跳线','起跳線','Guide','踏切線'),marks)}
      {fold&&action(keyLabel('KeyE'),r.model_slot===2776?(folded?'升起云台':'降下云台'):low?(folded?'恢复常态':'降姿过洞'):(folded?'展开云台':'折叠云台'),folded)}
      {heavy&&league&&launcher&&action('I','工作台拆除')}
      {heavy&&!league&&action('I',assembly?'操作核心':'取矿 / 装配',!!r.unit_pickup||assembly)}
      {heavy&&!launcher&&!stage?.automatic&&action('J',stage&&r.launcher!=='installing'?'长按装头':'长按安装',r.launcher==='installing')}
      {heavy&&launcher&&action('R','吊射瞄具')}
      {r.dual_launcher&&launcher&&action(keyLabel('KeyE'),standing?'收起':'起身',standing)}
      {sentry&&!touch&&action('按住 Y','姿态轮盘',!!r.posture_enhanced)}
    </aside>
    {!touch&&<div className="operator-keys">{canBuy&&<span><kbd>{keyLabel('KeyO')}</kbd>{tr('本地买弹','本地買彈','Ammo','弾薬')}</span>}{!league&&<span><kbd>{keyLabel('KeyH')}</kbd>{tr('远程补给','遠端補給','Resupply','補給')}</span>}<span><kbd>P</kbd>{tr('驾驶菜单','駕駛選單','Menu','メニュー')}</span><span><kbd>Tab</kbd>{tr('战况','戰況','Score','戦況')}</span></div>}
  </>;
}
