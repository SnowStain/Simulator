import {tr,keyLabel,movement,aimKeys} from './player/options';
import {createContext,useContext,useEffect,useRef,useState} from 'react';
import {Settings,Monitor,Radio,Cpu,Keyboard,Signal,Coins,Flag,Gamepad2,Maximize2,Minimize2,RotateCcw,Volume2,VolumeX,X} from 'lucide-react';
import {cargoLabel,unitsOnBoard,ROLE_NAMES,type Frame,type Robot} from './types';
import {runeOperator} from './pilotRune';
import {TEAM_LABEL} from './matchStats';
import {GimbalSensitivity,type GimbalSetting} from './GimbalSensitivity';
import {canExtractCore,coreName,coreTravel,nextCoreStep,onAssemblyCard,pairDeadlines,pairedStep,type AssemblySnapshot,type CoreJob,type CoreSummary} from './pilotHud';
import {touch} from './mobile/device';
import {TouchHelp} from './mobile/TouchControls';
import './driveHud.css';
import {TeamCrest} from './broadcast';
import {PLAYER_TEAM_NAMES} from './types';
import './driverA.css';
import {PerformanceSettings,type Editor} from './player/PerformanceSettings';
import type {Season,Prematch} from './types';
import type {ReactNode} from 'react';
import {balanceInfantry,lowersChassis,directFold,foldGuide} from './pilotHud';

const roleName=(robot:Robot)=>robot.role==='heavy'?'重装':ROLE_NAMES[robot.role];

export function DriveStart({robot,countdown,legs,climb,armed}:{robot:Robot;countdown:number|null;legs:boolean;climb:boolean;armed:boolean}){
  const counting=countdown!==null&&countdown>0;
  return <div className="pilot-countdown" role="status" aria-live="polite">
    <small>{TEAM_LABEL[robot.team]}　/　{robot.slot} 号 {roleName(robot)}</small>
    {counting?<div key={countdown} className="pilot-countdown-number">{countdown}</div>
      :<strong>{countdown===0?'等待开赛':'正在准备驾驶舱'}</strong>}
    <div className="pilot-countdown-caption">{counting?'可自由驾驶 · 距己方基地超过 5 米判红牌':'等待比赛信号'}</div>
    {touch?<div className="drive-brief">左侧摇杆移动　·　滑动转向{armed&&'　·　按住开火'}</div>:<div className="drive-brief">{movement()} 移动　·　鼠标转向{armed&&'　·　左键开火'}
      {legs&&`　·　${keyLabel('Space')}跳跃`}{balanceInfantry(robot.model_slot)&&`　·　${keyLabel('KeyZ')} 大跳`}{climb&&`　·　按住 ${keyLabel('KeyX')} 登阶`}{runeOperator(robot)&&`　·　长按 ${keyLabel('KeyF')} 2 秒启动能量机关`}　·　{directFold(robot)?`${keyLabel('KeyE')} ${tr(...foldGuide(robot.model_slot))}　·　P 菜单`:robot.transform_allowed?'P 菜单内折叠或展开云台':'P 菜单'}</div>}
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
  const low=lowersChassis(robot.model_slot);
  const text=robot.model_slot===2776?(progress===0?(wanted?'等待降下云台':raised?'云台已升起':'')
    :wanted===false?(progress===1?'等待升台 · 留意上方净空':'云台升起中 · 留意上方净空'):'云台下降中')
    :low?(progress===0?(wanted?'等待降姿':raised?'已恢复常态':'')
    :wanted===false?'正在复位 · 留意上方净空':'降姿过洞')
    :progress===0?(wanted?(robot.model_slot===2733?'正在对准过洞轮位':'请求折叠云台'):raised?'云台已展开':'')
    :progress>=1?(wanted===false?'等待展开 · 留意上方净空':directFold(robot)&&!touch?`云台已折叠 · ${keyLabel('KeyE')} 展开`:'云台已折叠')
    :wanted===false?`展开中 · 折叠量 ${Math.round(progress*100)}% · 留意上方净空`
    :`折叠量 ${Math.round(progress*100)}%`;
  // The 2733 has a persistent meter. Keep separate prompts for pending requests
  // and for upward movement that can be obstructed by the ceiling.
  if(directFold(robot)&&progress>0&&wanted!==false)return null;
  return text?<div className="pilot-fold" role="status">{text}</div>:null;
}

export const SeatOptions=createContext<{
  mainMenu?:()=>void;season:Season;selection?:Prematch['selection'];
  effects:number;setEffects:(n:number)=>void;music:number;setMusic:(n:number)=>void;
  aim:boolean;setAim:(v:boolean)=>void;map:boolean;setMap:(v:boolean)=>void;
}|null>(null);

function SeatSlider({label,value,max=100,min=0,change}:{label:string;value:number;max?:number;min?:number;change:(n:number)=>void}){
  return <label className="seat-slider"><span>{label}</span><output>{value}{min?'%':''}</output>
    <input type="range" min={min} max={max} value={value} aria-label={min?(touch?'云台灵敏度（滑动）':'云台灵敏度（仅鼠标）'):label}
      style={{backgroundSize:((value-min)/(max-min)*100)+'% 100%'}} onChange={e=>change(e.currentTarget.valueAsNumber)}/>
  </label>;
}

export type SeatControls={league?:boolean;portrait?:string;lan?:boolean;sound:boolean;onSound:()=>void;fullscreen:boolean;onFullscreen:()=>void};

function useSeatControls(sound:boolean,onSound:()=>void){
  const options=useContext(SeatOptions);
  const volume=options&&<>
    <SeatSlider label="音量" value={Math.round(options.effects*100)} change={n=>{options.setEffects(n/100);if(n&&!sound)onSound();}}/>
    <SeatSlider label="背景音量" value={Math.round(options.music*100)} change={n=>{options.setMusic(n/100);if(n&&!sound)onSound();}}/>
  </>;
  const instruments=options&&<>
    <button className="seat-row" onClick={()=>options.setAim(!options.aim)} aria-pressed={options.aim}>准心<b>{options.aim?'显示':'隐藏'}</b></button>
    <button className="seat-row" onClick={()=>options.setMap(!options.map)} aria-pressed={options.map}>小地图<b>{options.map?'显示':'隐藏'}</b></button>
  </>;
  return {options,volume,instruments};
}

export function SeatSettings({robot,league,portrait,lan,sound,onSound,fullscreen,onFullscreen,sensitivity,paused,masked,close,editor,status,children,gold,atSupply,legs}:SeatControls&{
  gold?:number;atSupply?:boolean;legs?:boolean;
  robot:Robot;sensitivity:GimbalSetting;paused:boolean;masked?:boolean;close:()=>void;
  editor?:Editor;status?:ReactNode;children:ReactNode;
}){
  const {options,volume,instruments}=useSeatControls(sound,onSound);
  const pre=status!==undefined;
  return <div className="seat-settings">
        <header><Settings/>设置面板
          {options?.mainMenu&&<button onClick={options.mainMenu}>{tr('回到主页','回到主頁','Home','ホーム')}</button>}
          {touch&&<button data-sound="none" onClick={onSound} aria-pressed={sound}>{sound?'关闭声音':'开启声音'}</button>}
          <button onClick={close}>{!touch&&'P / Esc　'}{pre?'收起':'关闭'}</button></header>
        <div className="seat-columns">
          <section>
            <h3><Monitor/>驾驶席</h3>
            <div className="seat-identity"><TeamCrest team={robot.team} size={47}/>{PLAYER_TEAM_NAMES[robot.team]}　{String(robot.slot).padStart(2,'0')}</div>
            <div className="seat-machine">{portrait?<img src={portrait} alt={roleName(robot)}/>:roleName(robot)}</div>
            <div className="seat-state">{lan?'联机驾驶':'单人驾驶'}　·　{pre?robot.design_name:paused?'已暂停':lan?'比赛进行中':'驾驶中'}</div>
            {touch&&!pre&&!masked&&<div className="seat-telemetry">
              <span>HP {Math.max(0,Math.ceil(robot.hp))} / {robot.max_hp}</span><span>弹量 {robot.ammo}</span>
              <span>热量 {Math.round(robot.heat)} / {robot.max_heat}</span><span>速度 {Math.hypot(robot.vx,robot.vy).toFixed(1)} m/s</span>
              {gold!==undefined&&<span>金币 {Math.round(gold)}</span>}<span>位置 {atSupply?'补给区':'野外'}</span>
              {legs&&<span>腿长 {(robot.legs?.[0]??0).toFixed(2)} m</span>}
            </div>}
          </section>
          <section>
            <PerformanceSettings robot={robot} season={options?.season} selection={options?.selection} editor={editor}/>
            {!pre&&<>
            <h3><Radio/>图传</h3>
            <div className="seat-row">图传方向<b>{masked?'中断':'正常'}</b></div>
            </>}
          </section>
          <section>
            <h3><Cpu/>硬件与图形</h3>
            <SeatSlider label="云台灵敏度" min={10} max={200} value={sensitivity.percent} change={sensitivity.change}/>
            {volume}
            <div className="seat-row" title="浏览器控制画面刷新">垂直同步<b>自动</b></div>
          </section>
          <section className={robot.dual_launcher?'seat-dual':undefined}>
            <h3><Keyboard/>界面与操作</h3>
            {instruments}
            {robot.dual_launcher&&<div className="seat-row">起身 / 收起<b>{touch?'点按':keyLabel('KeyE')}</b></div>}
            {!touch||document.fullscreenEnabled?<button className="seat-row" onClick={onFullscreen} aria-pressed={fullscreen}>全屏<b>{fullscreen?'开启':'关闭'}</b></button>:
              <div className="seat-row">全屏<b>系统控制</b></div>}
            <div className="seat-row">战况<b>{touch?'长按战况':'Tab'}</b></div>
            {league?<div className="seat-row">补给区购弹<b>{touch?'购弹':keyLabel('KeyO')}</b></div>:
              <div className="seat-row">远程补给<b>{touch?'更多':keyLabel('KeyH')}</b></div>}
          </section>
        </div>
        {touch&&<details className="seat-help"><summary>触屏操作说明</summary><TouchHelp mast={robot.model_slot===2764} league={league} air={robot.role==='aerial'} heavy={robot.role==='heavy'} sentry={robot.role==='sentry'}/></details>}
        <footer>
          {pre?status:<><Signal/>{masked?'图传中断':'图传正常'}</>}
          <button aria-label="恢复默认云台灵敏度" title="恢复默认云台灵敏度" onClick={()=>sensitivity.change(100)}>恢复默认</button>
          {children}
        </footer>
      </div>;
}

export function DriveMenu({league,portrait,lan,robot,paused,canBuy,atSupply,masked,legs,climb,sentry,clearing,reviveCost,buyWait=0,gold,fullscreen,onFullscreen,
  sound,onSound,onResume,onWatch,onExit,confirming,onConfirm,sensitivity}:{
  league?:boolean;portrait?:string;sensitivity:GimbalSetting;
  lan?:boolean;robot:Robot;paused:boolean;canBuy:boolean;atSupply:boolean;masked:boolean;legs:boolean;climb:boolean;sentry:boolean;
  clearing:boolean;reviveCost:number;buyWait?:number;gold:number;fullscreen:boolean;onFullscreen:()=>void;
  sound:boolean;onSound:()=>void;onResume:(revive:boolean)=>void;onWatch?:()=>void;onExit:()=>void;confirming:boolean;onConfirm:(confirm:boolean)=>void;

}){
  const options=useContext(SeatOptions);
  const panel=useRef<HTMLDivElement>(null);
  useEffect(()=>{panel.current?.querySelector<HTMLButtonElement>(confirming?'.drive-confirm button':'.pilot-act-resume')?.focus({preventScroll:true});},[confirming]);
  const armed=robot.role!=='engineer';
  const buyLabel=buyWait>0?`${buyWait} 秒后可买活`:`立即复活 · ${reviveCost} 金币`;
  const buyDisabled=buyWait>0||gold<reviveCost;
  const close=()=>confirming?onConfirm(false):onResume(false);
  return <>
    <div className="pilot-backdrop drive-menu-shade" onClick={close}/>
    <div ref={panel} className="pilot-panel drive-menu" data-settings={!!options&&!confirming} role={confirming?'alertdialog':'dialog'} aria-modal="true"
      aria-label={confirming?lan?tr('确认退出驾驶','確認退出駕駛','Leave','退席'):tr('确认结束比赛','確認結束比賽','End match','試合終了'):'驾驶菜单'} onKeyDown={event=>{
        if(event.key!=='Tab')return;
        const items=event.currentTarget.querySelectorAll<HTMLElement>('button:enabled,input:enabled');
        const first=items[0],last=items[items.length-1];
        if(event.shiftKey&&document.activeElement===first){event.preventDefault();last.focus();}
        else if(!event.shiftKey&&document.activeElement===last){event.preventDefault();first.focus();}
      }}>
      {options&&!confirming?<SeatSettings {...{robot,league,portrait,lan,sound,onSound,fullscreen,onFullscreen,sensitivity,paused,masked,close,gold,atSupply,legs}}>
          {clearing&&!masked&&<button disabled={buyDisabled} onClick={()=>onResume(true)}>{buyLabel}</button>}
          <button className="pilot-act-exit" onClick={()=>onConfirm(true)}>退出驾驶</button>
          {!lan&&onWatch&&<button disabled={!paused} onClick={onWatch}>观战模式</button>}
          <button className="pilot-act-resume" aria-label="继续比赛" onClick={()=>onResume(false)}>继续操控</button>
      </SeatSettings>:<>
      <div className="pilot-heading"><Gamepad2 size={14}/><span>{confirming?lan?tr('退出当前机位？','退出目前機位？','Leave seat?','退席しますか？'):tr('结束本局比赛？','結束本局比賽？','End match?','試合を終了しますか？'):robot.role==='aerial'?'指挥手':tr('第一视角驾驶','第一視角駕駛','Cockpit','操縦席')}</span>
        <em>{lan?'联机中':paused?tr('已暂停','已暫停','Paused','一時停止'):tr('驾驶中','駕駛中','Driving','操縦中')} · {robot.team==='red'?'红':'蓝'}方 {robot.slot} 号</em>
        {!confirming&&<button className="pilot-x" data-sound="none" onClick={onSound} aria-pressed={sound} aria-label={sound?'关闭声音':'开启声音'} title={sound?'关闭声音':'开启声音'}>{sound?<Volume2 size={13}/>:<VolumeX size={13}/>}</button>}
        <button className="pilot-x" onClick={close} aria-label="关闭面板"><span className="pilot-x-glyph" aria-hidden="true">✕</span></button>
      </div>
      {confirming?<div className="drive-confirm">
        <p>{lan?tr('退出后本局无法重新加入。其他玩家仍可继续比赛。','退出後本局無法重新加入。其他玩家仍可繼續比賽。','You cannot rejoin this match. Other players can continue.','この試合には再参加できません。他のプレイヤーは続行できます。'):tr('结束后将退出当前驾驶位，本局无法继续。','結束後將退出目前駕駛位，本局無法繼續。','Leaving your seat ends this match permanently.','操縦を終了すると、この試合は再開できません。')}</p>
        <div className="pilot-actions">
          <button data-sound="back" onClick={()=>onConfirm(false)}>{tr('返回菜单','返回選單','Back','戻る')}</button>
          <button className="pilot-act-exit" onClick={onExit}><Flag size={16}/>{lan?tr('确认退出驾驶','確認退出駕駛','Leave','退席'):tr('确认结束比赛','確認結束比賽','End match','試合終了')}</button>
        </div>
      </div>:<>
        {!masked&&<div className="pilot-readouts">
          <span><b>HP</b>{Math.max(0,Math.ceil(robot.hp))}<small>/{Math.ceil(robot.max_hp)}</small></span>
          <span><b>{tr('弹量','彈量','Ammo','残弾')}</b>{robot.ammo}</span>
          <span className={robot.overheated?'hot':''}><b>{tr('热量','熱量','Heat','熱量')}</b>{Math.round(robot.heat)}<small>/{Math.round(robot.max_heat)}</small></span>
          <span><b>{tr('速度','速度','Speed','速度')}</b>{Math.hypot(robot.vx,robot.vy).toFixed(1)}<small>m/s</small></span>
          <span><b>{tr('金币','金幣','Gold','コイン')}</b>{Math.round(gold)}</span>
          <span><b>{tr('位置','位置','Area','位置')}</b>{atSupply?tr('补给区','補給區','Supply','補給所'):tr('野外','場外','Field','フィールド')}</span>
          {legs&&<span><b>{tr('腿长','腿長','Legs','脚長')}</b>{(robot.legs?.[0]??0).toFixed(2)}<small>m{!touch&&` · ${keyLabel('Space')}跳跃`}{!touch&&balanceInfantry(robot.model_slot)?` / ${keyLabel('KeyZ')} 大跳`:''}</small></span>}
        </div>}
        <PerformanceSettings robot={robot} season={options?.season} selection={options?.selection}/>
        <GimbalSensitivity {...sensitivity}/>
        <div className="pilot-actions">
          {clearing&&!masked&&<button className="pilot-clear-revive" disabled={buyDisabled} onClick={()=>onResume(true)}><Coins size={13}/>{buyLabel}</button>}
          <button className="pilot-act-resume" aria-label={tr('继续比赛','繼續比賽','Resume','試合再開')} onClick={()=>onResume(false)}><RotateCcw size={13}/>{tr('继续操控','繼續操控','Resume','操作再開')}</button>
          {!touch&&<button className="pilot-act-fullscreen" onClick={onFullscreen}>{fullscreen?<Minimize2 size={13}/>:<Maximize2 size={13}/>}{fullscreen?tr('退出全屏','退出全螢幕','Exit fullscreen','全画面解除'):tr('全屏','全螢幕','Fullscreen','全画面')}</button>}
          {!lan&&onWatch&&<button className="pilot-act-pause" disabled={!paused} onClick={onWatch}>{tr('观战模式','觀戰模式','Spectate','観戦')}</button>}
          <button className="pilot-act-exit" onClick={()=>onConfirm(true)}><X size={13}/>{tr('退出驾驶','退出駕駛','Leave seat','操縦終了')}</button>
        </div>
        {touch?<TouchHelp mast={robot.model_slot===2764} league={league} air={robot.role==='aerial'} heavy={robot.role==='heavy'} sentry={sentry}/>:robot.role==='aerial'?<div className="pilot-keys">
          {robot.model_slot===2764?<span><kbd>鼠标 / 方向键</kbd>水平旋转 360°</span>:<span><kbd>Q / E</kbd>三侧云台与四分屏</span>}<span><kbd>V / 右键</kbd>指挥菜单</span>
          <span><kbd>{tr('按住 Tab','按住 Tab','Hold Tab','Tab 長押し')}</kbd>{league?'双方战况与占领进度':tr('双方战况与雷达情报','雙方戰況與雷達情報','Scoreboard & radar','戦況とレーダー')}</span>
          <span><kbd>H</kbd>甲板近景</span><span><kbd>M / N</kbd>地图 / 四机图传</span><span><kbd>J</kbd>哨兵指挥</span>
          <span><kbd>I</kbd>飞镖目标</span><span><kbd>K</kbd>飞镖架近景 / 返回</span><span><kbd>L</kbd>开舱 / 发射</span>
          <p>菜单中按 ← → 选机，按 1 进攻、2 侦察、3 反导、4 召回。点击画面锁定云台{robot.model_slot!==2764&&'，滚轮换侧'}。按 L 选靶，1 至 5 选择，再按 L 确认开舱。全开后按 L 发射。</p>
        </div>:<>
        <div className="pilot-hints-title">{tr('驾驶操作','駕駛操作','Driving controls','操縦方法')}</div>
        <div className="pilot-keys">
          <span><kbd>{movement()}</kbd>{tr('移动底盘','移動底盤','Move','移動')}</span><span><kbd>鼠标 / {aimKeys()}</kbd>{tr('转动云台','轉動雲台','Aim','照準')}</span>
          {armed&&<><span><kbd>{tr('左键','左鍵','Left click','左クリック')}</kbd>{tr('开火','開火','Fire','射撃')}</span><span><kbd>{tr('按住右键','按住右鍵','Hold right click','右長押し')}</kbd>{runeOperator(robot)?'自瞄追踪':'辅助瞄准装甲'}</span></>}
          <span><kbd>{keyLabel('KeyC')}</kbd>{balanceInfantry(robot.model_slot)?'超电加速':'超电输出 200 W'}</span>
          <span><kbd>{keyLabel('ShiftLeft')}</kbd>自旋，{keyLabel('KeyA')} / {keyLabel('KeyD')} 换向</span>
          {(legs||armed)&&<span><kbd>{keyLabel('Space')}</kbd>{legs?tr('跳跃','跳躍','Jump','ジャンプ'):tr('开火','開火','Fire','射撃')}</span>}
          {balanceInfantry(robot.model_slot)&&<span><kbd>{keyLabel('KeyZ')}</kbd>大跳 · 松开可再跳</span>}
          {balanceInfantry(robot.model_slot)&&<span><kbd>{keyLabel('KeyU')}</kbd>{tr('显示 / 隐藏起跳线','顯示 / 隱藏起跳線','Toggle jump guide','踏切線切替')}</span>}
          {canBuy&&<span><kbd>{keyLabel('KeyO')}</kbd>本地买弹</span>}
          {!league&&<span><kbd>{keyLabel('KeyH')}</kbd>{tr('远程补给','遠端補給','Resupply','遠隔補給')}</span>}
          <span><kbd>{tr('按住 Tab','按住 Tab','Hold Tab','Tab 長押し')}</kbd>{league?'双方战况与占领进度':tr('双方战况与雷达情报','雙方戰況與雷達情報','Scoreboard & radar','戦況とレーダー')}</span>
          {directFold(robot)&&<span><kbd>{keyLabel('KeyE')}</kbd>{tr(...foldGuide(robot.model_slot))}</span>}
          {climb&&<span><kbd>按住 {keyLabel('KeyX')}</kbd>抵住台阶登阶</span>}
          {!league&&runeOperator(robot)&&<span><kbd>长按 {keyLabel('KeyF')} 2 秒</kbd>启动能量机关</span>}
          {!league&&runeOperator(robot)&&<span><kbd>{keyLabel('KeyQ')}</kbd>{tr('装甲板 / 能量机关自瞄','裝甲板 / 能量機關自瞄','Armor / rune aim','装甲・ルーン照準')}</span>}
          {robot.role==='heavy'&&<>
            <span><kbd>{keyLabel('KeyQ')}</kbd>车头 / 车尾跟随</span>
            {league?<span><kbd>{keyLabel('KeyI')}</kbd>工作台拆除发射机构</span>:<><span><kbd>{keyLabel('KeyI')}</kbd>按住取矿或选择装配</span><span><kbd>{keyLabel('ShiftLeft')} + {keyLabel('KeyI')}</kbd>双臂重装归还一枚</span></>}<span><kbd>按住 {keyLabel('KeyJ')}</kbd>工位安装 42 mm</span>
            <span><kbd>{keyLabel('KeyR')}</kbd>吊射瞄具</span>
            {robot.dual_launcher&&<span><kbd>{keyLabel('KeyE')}</kbd>起身 / 收起</span>}
          </>}
          {sentry&&<span><kbd>按住 {keyLabel('KeyY')}</kbd>鼠标选姿态，松开确认</span>}
          <span><kbd>P</kbd>关闭菜单并继续操控</span>
          <p>底部箭头指向车头。{armed&&'圆弧表示枪管热量。接近上限时自动停火。'}{league?'在己方补给区购弹、回血，争夺中央和高地。':'脱战 6 秒后可远程补给。'}{robot.role==='heavy'?'装好 42 mm 后可使用吊射，准星表示落点。':''}</p>
        </div></>}
      </>}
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

export function CoreConsole({s,robot,rearDock,progress,time,selected,work,onSelect,onWork,onExtract,onClose,notice}:{
  rearDock:boolean;
  s:AssemblySnapshot;robot:Robot;progress:ReactNode;time:number;selected:number;work:CoreJob|null;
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
    :blocked==='arm_out_of_reach'&&robot.model_slot===2711&&!rearDock&&!touch
      ?`单臂够不到 · 按 ${keyLabel('KeyQ')} 切到车尾朝向核心，再倒车靠近`
    :blocked==='arm_out_of_reach'&&robot.model_slot===2711&&rearDock&&s.difficulty!==4
      ?'已选车尾朝向核心 · 若误差不再减小，倒车靠近后停稳'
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
    {progress}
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
    {ready&&(pair||work?.paired||step)&&<div className="core-steps">
      {(pair||work?.paired)&&<button className="core-step" disabled={!work?.paired&&(inhibited||pair===6&&cooldown>0)}
        onClick={()=>{setWithdraw(false);onWork(!work?.paired&&pair?{step:pair,core:selected,attempt:s.attempt,paired:true}:null);}}>
        {work?.paired?'暂停双臂协同':pair?'双臂同步 · '+stepName[pair]:''}
      </button>}
      {step&&!work?.paired&&<button className={pair?'':'core-step'} disabled={inhibited||waiting||confirming&&cooldown>0}
        onClick={()=>{setWithdraw(false);onWork(executing?null:{step,core:selected,attempt:s.attempt});}}>
        {waiting?'保持角度 · 等待提示':confirming&&cooldown>0?`确认冷却 ${seconds(cooldown)}`
          :executing?`暂停${stepName[step]}`:`${coreName(selected)} · ${label}`}
      </button>}
    </div>}
    {current?.confirmed&&activeSide&&<p>切换至{coreName(activeSide.core)}继续装配</p>}
    {notice&&<p className="core-note" role="status">{notice}</p>}
    <div className="core-controls">
      {canExtract&&<button disabled={inhibited} onClick={()=>{if(withdraw)onExtract();else{onWork(null);setWithdraw(true);}}}>
        {withdraw?'确认取出 · 本次失败':'取回能量单元'}</button>}
      {withdraw&&canExtract?<button onClick={()=>setWithdraw(false)}>保留单元</button>
        :<button onClick={onClose}>{!touch&&'Esc '}返回驾驶</button>}
    </div>
  </div>;
}
