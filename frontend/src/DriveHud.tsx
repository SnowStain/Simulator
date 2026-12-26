import {useEffect,useRef,useState} from 'react';
import {Coins,Flag,Gamepad2,Maximize2,Minimize2,RotateCcw,Volume2,VolumeX,X} from 'lucide-react';
import {cargoLabel,unitsOnBoard,ROLE_NAMES,type Frame,type Robot} from './types';
import {runeOperator,runeWindow} from './pilotRune';
import {TEAM_LABEL} from './matchStats';
import {canExtractCore,coreName,coreTravel,nextCoreStep,onAssemblyCard,pairDeadlines,pairedStep,type AssemblySnapshot,type CoreJob,type CoreSummary} from './pilotHud';
import './driveHud.css';
import {directFold} from './pilotHud';

const roleName=(robot:Robot)=>robot.role==='heavy'?'重装':ROLE_NAMES[robot.role];

export function RuneProgress({frame,robot,hold}:{frame:Frame;robot:Robot;hold:number|null}){
  const state=frame.runes?.[robot.team];
  if(!state||!runeOperator(robot))return null;
  if(state.status==='idle'&&hold!==null){
    const small=frame.time<180;
    return <div className="pilot-work pilot-rune">
      <div className="pilot-work-head"><b>按住 F · 启动{small?'小':'大'}能量机关</b><em>{hold===1?'等待裁判确认':Math.floor(hold*100)+'%'}</em></div>
      <div className="pilot-work-track"><i style={{width:hold*100+'%'}}/></div>
      <small>剩余 {small?state.small_chances:state.large_chances} 次机会 · 启动后 20 秒内完成击打</small>
    </div>;
  }
  if(state.status!=='activating')return null;
  const {pair,total,left}=runeWindow(state,frame.time);
  const large=state.mode==='large';
  const progress=large?state.rounds+Number(pair):state.hit_count;
  return <div className="pilot-work pilot-rune">
    <div className="pilot-work-head">
      <b>{large?'大':'小'}能量机关 · {progress}/5 {large?'组':'臂'}</b>
      <em>{pair?'可补射':'击打亮靶'} {left.toFixed(1)} s</em>
    </div>
    <div className="pilot-work-track"><i style={{width:100*left/(pair?1:2.5)+'%'}}/></div>
    <small>剩余 {total.toFixed(1)} s · {large
      ?<>已中 {state.hit_count} 臂{state.hit_count>0&&' · 均环 '+(state.ring_sum/state.hit_count).toFixed(1)}{state.min_ring>1&&' · 至少 '+state.min_ring+' 环'}</>
      :'用 17 mm 依次击打亮起的装甲'}</small>
  </div>;
}

export function DriveStart({robot,countdown,legs,climb,armed}:{robot:Robot;countdown:number|null;legs:boolean;climb:boolean;armed:boolean}){
  const counting=countdown!==null&&countdown>0;
  return <div className="pilot-countdown" role="status" aria-live="polite">
    <small>{TEAM_LABEL[robot.team]}　/　{robot.slot} 号 {roleName(robot)}</small>
    {counting?<div key={countdown} className="pilot-countdown-number">{countdown}</div>
      :<strong>{countdown===0?'等待开赛':'正在准备驾驶舱'}</strong>}
    <div className="pilot-countdown-caption">{counting?'可自由驾驶 · 距己方基地超过 5 米判红牌':'等待比赛信号'}</div>
    <div className="drive-brief">WASD 移动　·　鼠标转向{armed&&'　·　左键开火'}
      {legs&&'　·　空格跳跃'}{robot.model_slot===305&&'　·　Z 大跳'}{climb&&'　·　按住 X 登阶'}{runeOperator(robot)&&'　·　长按 F 2 秒启动能量机关'}　·　{directFold(robot)?'E 折叠 / 展开云台　·　P 菜单':robot.transform_allowed?'P 菜单内折叠或展开云台':'P 菜单'}</div>
  </div>;
}

export function FoldStatus({robot,wanted}:{robot:Robot;wanted:boolean|null}){
  const value=robot.transform_progress??0;
  const progress=value<=1e-8?0:value>=1-1e-8?1:value;
  const previous=useRef(progress);
  const [raised,setRaised]=useState(false);
  useEffect(()=>{
    const restored=wanted===false&&previous.current>0&&progress===0;
    previous.current=progress;
    setRaised(restored);
    if(!restored)return;
    const timer=window.setTimeout(()=>setRaised(false),1500);
    return ()=>window.clearTimeout(timer);
  },[progress,wanted]);
  const text=progress===0?(wanted?'请求折叠云台':raised?'云台已展开':'')
    :progress>=1?(wanted===false?'等待展开 · 留意上方净空':directFold(robot)?'云台已折叠 · E 展开':'云台已折叠')
    :wanted===false?`展开中 · 折叠量 ${Math.round(progress*100)}% · 留意上方净空`
    :`折叠量 ${Math.round(progress*100)}%`;
  // The 2733 has a persistent meter. Keep separate prompts for pending requests
  // and for upward movement that can be obstructed by the ceiling.
  if(directFold(robot)&&progress>0&&wanted!==false)return null;
  return text?<div className="pilot-fold" role="status">{text}</div>:null;
}

export function DriveMenu({lan,robot,paused,canBuy,atSupply,masked,legs,climb,sentry,clearing,reviveCost,gold,fullscreen,onFullscreen,
  sound,onSound,onResume,onWatch,onExit,confirming,onConfirm}:{
  lan?:boolean;robot:Robot;paused:boolean;canBuy:boolean;atSupply:boolean;masked:boolean;legs:boolean;climb:boolean;sentry:boolean;
  clearing:boolean;reviveCost:number;gold:number;fullscreen:boolean;onFullscreen:()=>void;
  sound:boolean;onSound:()=>void;onResume:(revive:boolean)=>void;onWatch:()=>void;onExit:()=>void;confirming:boolean;onConfirm:(confirm:boolean)=>void;

}){
  const panel=useRef<HTMLDivElement>(null);
  useEffect(()=>{panel.current?.querySelector<HTMLButtonElement>(confirming?'.drive-confirm button':'.pilot-act-resume')?.focus({preventScroll:true});},[confirming]);
  const armed=robot.role!=='engineer';
  const close=()=>confirming?onConfirm(false):onResume(false);
  const profile=robot as Robot&{profile_locked?:boolean;chassis_profile?:'hp'|'power';weapon_profile?:'burst'|'cooling';profile?:'melee'|'ranged'};
  const names={hp:'血量优先',power:'功率优先',burst:'爆发优先',cooling:'冷却优先',melee:'近战',ranged:'远程'};
  const locked=profile.profile_locked?<small>已锁定</small>:null;
  return <>
    <div className="pilot-backdrop drive-menu-shade" onClick={close}/>
    <div ref={panel} className="pilot-panel drive-menu" role={confirming?'alertdialog':'dialog'} aria-modal="true"
      aria-label={confirming?lan?'确认退出驾驶':'确认结束比赛':'驾驶菜单'} onKeyDown={event=>{
        if(event.key!=='Tab')return;
        const items=event.currentTarget.querySelectorAll<HTMLButtonElement>('button:not(:disabled)');
        const first=items[0],last=items[items.length-1];
        if(event.shiftKey&&document.activeElement===first){event.preventDefault();last.focus();}
        else if(!event.shiftKey&&document.activeElement===last){event.preventDefault();first.focus();}
      }}>
      <div className="pilot-heading"><Gamepad2 size={14}/><span>{confirming?lan?'退出当前机位？':'结束本局比赛？':robot.role==='aerial'?'指挥手':'第一视角驾驶'}</span>
        <em>{lan?'联机中':paused?'已暂停':'驾驶中'} · {robot.team==='red'?'红':'蓝'}方 {robot.slot} 号</em>
        {!confirming&&<button className="pilot-x" onClick={onSound} aria-pressed={sound} aria-label={sound?'关闭声音':'开启声音'} title={sound?'关闭声音':'开启声音'}>{sound?<Volume2 size={13}/>:<VolumeX size={13}/>}</button>}
        <button className="pilot-x" onClick={close} aria-label="关闭面板"><span className="pilot-x-glyph" aria-hidden="true">✕</span></button>
      </div>
      {confirming?<div className="drive-confirm">
        <p>{lan?'退出后本局无法重新加入。其他玩家仍可继续比赛。':'结束后将退出当前驾驶位，本局无法继续。'}</p>
        <div className="pilot-actions">
          <button onClick={()=>onConfirm(false)}>返回菜单</button>
          <button className="pilot-act-exit" onClick={onExit}><Flag size={16}/>{lan?'确认退出驾驶':'确认结束比赛'}</button>
        </div>
      </div>:<>
        {!masked&&<div className="pilot-readouts">
          <span><b>HP</b>{Math.max(0,Math.ceil(robot.hp))}<small>/{Math.ceil(robot.max_hp)}</small></span>
          <span><b>弹量</b>{robot.ammo}</span>
          <span className={robot.overheated?'hot':''}><b>热量</b>{Math.round(robot.heat)}<small>/{Math.round(robot.max_heat)}</small></span>
          <span><b>速度</b>{Math.hypot(robot.vx,robot.vy).toFixed(1)}<small>m/s</small></span>
          <span><b>金币</b>{Math.round(gold)}</span>
          <span><b>位置</b>{atSupply?'补给区':'野外'}</span>
          {robot.role==='infantry'&&profile.chassis_profile&&profile.weapon_profile&&<>
            <span><b>底盘</b>{names[profile.chassis_profile]}{locked}</span>
            <span><b>发射机构</b>{names[profile.weapon_profile]}{locked}</span>
          </>}
          {robot.role==='hero'&&profile.profile&&<span><b>英雄类型</b>{names[profile.profile]}{locked}</span>}
          {legs&&<span><b>腿长</b>{(robot.legs?.[0]??0).toFixed(2)}<small>m · 空格跳跃{robot.model_slot===305?' / Z 大跳':''}</small></span>}
        </div>}
        <div className="pilot-actions">
          {clearing&&!masked&&<button className="pilot-clear-revive" disabled={gold<reviveCost} onClick={()=>onResume(true)}><Coins size={13}/>立即复活 · {reviveCost} 金币</button>}
          <button className="pilot-act-resume" aria-label="继续比赛" onClick={()=>onResume(false)}><RotateCcw size={13}/>继续操控</button>
          <button className="pilot-act-fullscreen" onClick={onFullscreen}>{fullscreen?<Minimize2 size={13}/>:<Maximize2 size={13}/>}{fullscreen?'退出全屏':'全屏'}</button>
          {!lan&&<button className="pilot-act-pause" disabled={!paused} onClick={onWatch}>观战模式</button>}
          <button className="pilot-act-exit" onClick={()=>onConfirm(true)}><X size={13}/>退出驾驶</button>
        </div>
        {robot.role==='aerial'?<div className="pilot-keys">
          <span><kbd>Q / E</kbd>三侧云台与四分屏</span><span><kbd>V / 右键</kbd>指挥菜单</span>
          <span><kbd>按住 Tab</kbd>双方战况与雷达情报</span>
          <span><kbd>H</kbd>甲板近景</span><span><kbd>M / N</kbd>地图 / 四机图传</span><span><kbd>J</kbd>哨兵指挥</span>
          <span><kbd>I</kbd>飞镖目标</span><span><kbd>L</kbd>开舱 / 发射</span>
          <p>菜单中按 ← → 选机，按 1 进攻、2 侦察、3 反导、4 召回。点击画面锁定云台，滚轮换侧。飞镖全开后再按 L 发射。</p>
        </div>:<>
        <div className="pilot-hints-title">驾驶操作</div>
        <div className="pilot-keys">
          <span><kbd>WASD</kbd>移动底盘</span><span><kbd>鼠标 / 方向键</kbd>转动云台</span>
          {armed&&<><span><kbd>左键</kbd>开火</span><span><kbd>按住右键</kbd>{robot.role==='infantry'?'自瞄追踪':'辅助瞄准装甲'}</span></>}
          <span><kbd>C</kbd>超电输出 200 W</span>
          <span><kbd>Shift</kbd>自旋，A / D 换向</span>
          {(legs||armed)&&<span><kbd>空格</kbd>{legs?'跳跃':'开火'}</span>}
          {robot.model_slot===305&&<span><kbd>Z</kbd>大跳 · 松开可再跳</span>}
          {robot.model_slot===305&&<span><kbd>U</kbd>显示 / 隐藏起跳线</span>}
          {canBuy&&<span><kbd>O</kbd>本地买弹</span>}
          <span><kbd>H</kbd>远程补给</span>
          <span><kbd>按住 Tab</kbd>双方战况与雷达情报</span>
          {directFold(robot)&&<span><kbd>E</kbd>折叠 / 展开云台</span>}
          {climb&&<span><kbd>按住 X</kbd>抵住台阶登阶</span>}
          {runeOperator(robot)&&<span><kbd>长按 F 2 秒</kbd>启动能量机关</span>}
          {robot.role==='infantry'&&<span><kbd>Q</kbd>装甲板 / 能量机关自瞄</span>}
          {robot.role==='heavy'&&<>
            <span><kbd>I</kbd>按住取矿或选择装配</span><span><kbd>Shift + I</kbd>双臂重装归还一枚</span><span><kbd>按住 J</kbd>工位安装 42 mm</span>
            <span><kbd>R</kbd>吊射瞄具</span>
          </>}
          {sentry&&<span><kbd>Y</kbd>姿态选择与强化</span>}
          <span><kbd>P</kbd>关闭菜单并继续操控</span>
          <p>底部箭头指向车头。{armed&&'圆弧表示枪管热量。接近上限时自动停火。'}脱战 6 秒后可远程补给。{robot.role==='heavy'?'装好 42 mm 后可使用吊射，准星表示落点。':''}</p>
        </div></>}
      </>}
    </div>
  </>;
}

const mm=(value:number)=>Math.round(value*1000);
const stepName={2:'沿 −X 插入',3:'沿 +Z 抬升',4:'绕 P 轴上翻',5:'绕 Q 轴旋转',6:'确认装配'};
const seconds=(value:number)=>Math.max(0,value).toFixed(1)+' s';

function coreReadout(s:AssemblySnapshot,c:CoreSummary){
  const t=coreTravel(s,c.core),step=nextCoreStep(s,c);
  if(!t)return '等待核心数据';
  if(c.confirmed)return '已确认 · 停止干预';
  if(s.stage!=='inserting')return '等待就位';
  if(step===2)return `插入 ${mm(t.inserted)} / 100 mm`;
  if(step===3)return `抬升 ${mm(t.lifted??0)} / 100 mm`;
  if(step===4)return `上翻 ${Math.round(t.flipped??0)} / 90°`;
  if(step===5)return `Q 轴 ${c.rotation.toFixed(1)}° → ${c.target_rotation}°${c.operation==='rotating'?'':' · 保持中'}`;
  return s.difficulty>=3?'角度达标 · 待确认':'已到位 · 待确认';
}

function stepLights(s:AssemblySnapshot,c:CoreSummary){
  if(c.confirmed)return '已确认';
  const t=coreTravel(s,c.core);
  if(s.stage!=='inserting')return '等待科技核心就位';
  if(t?.step_times?.[3]!=null)return '目标角绿灯';
  if((t?.flipped??0)>=90)return '队色指示目标角 · 白色指示当前角';
  if(t?.step_times?.[1]!=null)return '第 2、3 组灯 3 Hz';
  if(t?.step_times?.[0]!=null)return '第 3 组灯 3 Hz';
  return '就位指示 · 三组灯 1 Hz';
}

export function CoreConsole({s,robot,time,selected,work,onSelect,onWork,onExtract,onClose,notice}:{
  s:AssemblySnapshot;robot:Robot;time:number;selected:number;work:CoreJob|null;
  onSelect:(index:number)=>void;onWork:(job:CoreJob|null)=>void;onExtract:()=>void;onClose:()=>void;notice:string;
}){
  const [withdraw,setWithdraw]=useState(false);
  const current=s.cores.find(c=>c.core===selected);
  const step=current&&nextCoreStep(s,current);
  const pair=pairedStep(s,robot);
  const ready=s.stage==='inserting'&&time>=s.ready_at;
  const inZone=onAssemblyCard(robot);
  const cooldown=s.retry_at-time;
  const confirming=step===6;
  const waiting=step===5&&current?.operation!=='rotating';
  const executing=!!step&&work?.core===selected&&work.attempt===s.attempt&&work.step===step;
  const position=current?.alignment?.position_error_m;
  const pending=s.assembly_core!=null&&s.assembly_core!==2&&s.assembly_core!==selected&&ready;
  const blocked=current?.blocked_reason===undefined?s.blocked_reason:current.blocked_reason;
  const warning=!inZone?`已离开交互卡 · ${seconds(s.buffer_until+15-time)} 内返回`
    :robot.weak?'虚弱 · 返回己方基地或补给区'
    :blocked==='chassis_unstable'?'底盘不稳 · 停稳后继续'
    :blocked==='arm_out_of_reach'&&s.difficulty===4
      ?`末端尚未到位 · 若误差不再减小，向${coreName(selected)}一侧挪车后停稳`
    :blocked==='arm_out_of_reach'?'末端尚未到位 · 若误差不再减小，关闭面板调整车位'
    :blocked==='arm_misaligned'?'夹爪姿态尚未对准 · 持续未对准时关闭面板调整车位'
    :'';
  const inhibited=!ready||!inZone||robot.weak||blocked==='chassis_unstable';
  const canExtract=ready&&canExtractCore(s,selected);
  const label=step&&current?(step===5?`旋至指定角 ${current.target_rotation}°`:stepName[step]):'等待下一步';
  const budget=(robot as Robot&{assembly_invulnerable_spent?:number}).assembly_invulnerable_spent;
  const activeSide=s.cores.find(c=>!c.confirmed&&c.core!==selected);
  return <div className="pilot-panel drive-core" role="dialog" aria-modal="true" aria-label="科技核心操作台">
    <header><strong>科技核心　{s.difficulty} 级</strong>
      {s.attempt_remaining_s!=null&&<b>剩余 {seconds(s.attempt_remaining_s)} / 45 s</b>}
      <button className="pilot-x" onClick={onClose} aria-label="关闭装配">✕</button>
    </header>
    <div className="core-stock"><span>车载 {unitsOnBoard(robot)} {cargoLabel(robot)}　柱上 {s.core_units}</span>
      {budget!=null&&<span>无敌额度 {seconds(45-budget)}</span>}</div>
    {s.difficulty===4&&<div className="core-stock">
      <span>间距 {Math.round((s.core_spacing_m??.35)*1000)} mm · 到位起计 45 秒 · 步骤 2、3、5、6 各限 5 秒配对</span>
    </div>}
    {!ready&&<div className="core-progress" role="status">
      <b>{s.stage==='unloading'?['机械臂伸向弹仓','夹紧能量单元','从弹仓取出'][s.unload_step]:'科技核心定位中'}</b>
      <span>到位后才能插入</span>
      <progress max="1" value={s.operation_progress}/>
    </div>}
    {s.cores.map(c=>{
      const stage=nextCoreStep(s,c);
      const deadlines=pairDeadlines(s,c.core,time);
      return <button key={c.core} className="core-side" aria-pressed={c.core===selected}
        aria-label={`选择${coreName(c.core)}`} disabled={c.confirmed||!coreTravel(s,c.core)}
        onClick={()=>{setWithdraw(false);onSelect(c.core);}}>
        <span><strong>{coreName(c.core)}</strong><small>{c.confirmed?'已确认':c.core!==selected?'点击切换':pending?'正在切换':'当前目标'}</small></span>
        <span>{stage&&<b>步骤 {stage}</b>}{coreReadout(s,c)}</span>
        {s.difficulty===4&&s.current_pose&&<span>θ {((c.core?1:-1)*Math.abs(s.current_pose[3])).toFixed(1)}°　φ {s.current_pose[4].toFixed(1)}°　α {((c.core?-1:1)*s.current_pose[5]).toFixed(1)}°</span>}
        {s.difficulty===4&&<span className="core-deadline">{deadlines.length===0
          ?c.confirmed?'此侧已完成':'配对等待计时未开始'
          :deadlines.map(d=><em key={d.step}>步骤 {d.step} 还剩 {seconds(d.left)}</em>)}</span>}
      </button>;
    })}
    {current&&ready&&<div className="core-info">
      <span>{stepLights(s,current)}</span>
      {position!=null&&!current.confirmed&&<span>末端误差 {(position*1000).toFixed(1)} mm</span>}
    </div>}
    {warning&&<p className="core-warn" role="alert">{warning}</p>}
    {ready&&(pair||work?.paired)&&<button className="core-step" disabled={!work?.paired&&(inhibited||pair===6&&cooldown>0)}
      onClick={()=>{setWithdraw(false);onWork(!work?.paired&&pair?{step:pair,core:selected,attempt:s.attempt,paired:true}:null);}}>
      {work?.paired?'暂停双臂协同':pair?'双臂同步 · '+stepName[pair]:''}
    </button>}
    {ready&&step&&!work?.paired&&<button className={pair?'':'core-step'} disabled={inhibited||waiting||confirming&&cooldown>0}
      onClick={()=>{setWithdraw(false);onWork(executing?null:{step,core:selected,attempt:s.attempt});}}>
      {waiting?'保持角度 · 等待提示':confirming&&cooldown>0?`确认冷却 ${seconds(cooldown)}`
        :executing?`暂停${stepName[step]}`:`${coreName(selected)} · ${label}`}
    </button>}
    {current?.confirmed&&activeSide&&<p>切换至{coreName(activeSide.core)}继续装配</p>}
    {notice&&<p className="core-note" role="status">{notice}</p>}
    <div className="core-controls">
      {canExtract&&<button disabled={inhibited} onClick={()=>{if(withdraw)onExtract();else{onWork(null);setWithdraw(true);}}}>
        {withdraw?'确认取出 · 本次失败':'取回能量单元'}</button>}
      {withdraw&&canExtract?<button onClick={()=>setWithdraw(false)}>保留单元</button>
        :<button onClick={onClose}>Esc 返回驾驶</button>}
    </div>
  </div>;
}
