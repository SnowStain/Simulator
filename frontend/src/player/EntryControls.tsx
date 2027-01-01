import {keyLabel,tr} from './options';
import {useEffect,useRef,useState} from 'react';
import type {Robot,Season,Prematch} from '../types';
import type {DriverConnection,PerformanceProfile} from './transport';
import {touch} from '../mobile/device';
import {SeatSettings,type SeatControls} from '../DriveHud';
import {performanceProfile} from './PerformanceSettings';
import {CHECKS} from '../inspection';
import type {GimbalSetting} from '../GimbalSensitivity';
export function EntryControls({league,robot,season,seat,onSelection,stage,check,paused,connection,report,sensitivity}:{
  league?:boolean;seat:SeatControls;sensitivity:GimbalSetting;onSelection:(value:PerformanceProfile)=>void;
  robot:Robot;season:Season;check:Prematch;stage:'self_check'|'countdown';paused:boolean;connection:DriverConnection;report:(e:Error)=>void;
}){
  if(league&&stage==='countdown')return <div className="drive-countdown-rule" role="status">
    倒计时期间锁定操控 · 开赛后在己方补给区{touch?'点「购弹」':`按 ${keyLabel('KeyO')} 购弹`}
  </div>;
  if(stage==='countdown')return <div className={'drive-countdown-rule'+(check.outside&&robot.role!=='aerial'?' penalty':'')} role="status">
    {robot.role==='aerial'?(touch?'指挥席就绪 · 开赛后点「指挥」下达任务':'指挥席就绪 · M 切换地图，J 指挥哨兵，L 选靶，再按 L 确认开舱'):check.outside?<strong style={{color:'#ff7373'}}>{robot.slot}{tr(' 号超出己方基地 5 米范围，开赛红牌生效',' 號超出己方基地 5 公尺範圍，開賽紅牌生效',' is beyond 5 m. Red card at match start.',' 番機は基地から5 mを超えています。開始時にレッドカードが適用されます。')}</strong>:
      tr('可自由驾驶 · 距己方基地超过 5 米判红牌','可自由駕駛 · 距己方基地超過 5 公尺判紅牌','Drive within 5 m of your base to avoid a red card.','自軍基地から5 mを超えるとレッドカードになります。')}
  </div>;
  return <SelfCheck onSelection={onSelection} seat={seat} season={season} robot={robot} check={check} connection={connection} paused={paused} report={report} sensitivity={sensitivity}/>;
}

function SelfCheck({robot,season,seat,onSelection,check,connection,paused,report,sensitivity}:{
  season:Season;seat:SeatControls;sensitivity:GimbalSetting;onSelection:(value:PerformanceProfile)=>void;
  robot:Robot;check:Prematch;connection:DriverConnection;paused:boolean;report:(e:Error)=>void;
}){
  const [panel,setPanel]=useState(true);
  // At tick zero the simulator supplies the rulebook defaults. A reconnect can
  // already have a different selection saved for this seat.
  const [saved,setSaved]=useState(check.selection);
  const [saving,setSaving]=useState(false);
  const pending=useRef(false);
  const value=performanceProfile(season,robot,saved);
  const ready=!saving&&!paused&&!check.confirmed;

  async function submit(profile?:PerformanceProfile,finish=false){
    if(pending.current||!ready)return;
    pending.current=true;setSaving(true);
    try{
      if(profile){
        await connection.control('profile',profile);
        setSaved(profile);onSelection(profile);
      }
      if(finish){
        await connection.control('confirm_profile');
        return;
      }
    }catch(error){
      report(error as Error);
    }
    pending.current=false;setSaving(false);
  }
  const finish=()=>void submit(saved?undefined:value,true);
  useEffect(()=>{
    function key(e:KeyboardEvent){
      if(e.isComposing||e.ctrlKey||e.altKey||e.metaKey||paused)return;
      if(e.code==='KeyP'||(e.code==='Escape'&&panel)){
        e.preventDefault();if(!e.repeat)setPanel(value=>!value);return;
      }
      if(!['Enter','NumpadEnter'].includes(e.code))return;
      if(e.repeat){e.preventDefault();return;}
      if(e.target instanceof HTMLButtonElement&&e.target.matches(':focus-visible'))return;
      if(ready){e.preventDefault();finish();}
    }
    window.addEventListener('keydown',key);
    return()=>window.removeEventListener('keydown',key);
  });
  const editor=value?{value,profiles:check.profiles,disabled:!ready,choose:(next:PerformanceProfile)=>void submit(next)}:undefined;
  const status=<span role="status">{check.confirmed?tr('已确认，等待其他玩家','已確認，等待其他玩家','Waiting for players','他のプレイヤーを待機中'):
    saving?tr('正在确认…','正在確認…','Saving…','保存中…'):value?
    tr('开赛后无法更改性能设置','開賽後無法更改效能設定','Loadout locks at match start.','試合開始後は変更できません'):
    tr('可直接确认准备','可直接確認準備','Ready to start','準備完了')}</span>;
  const confirm=<button className="pilot-act-resume" disabled={!ready} onClick={finish}>
    {check.confirmed!==undefined?tr('确认准备','確認準備','Ready','準備完了'):tr('进入倒计时','進入倒數','Start countdown','カウント開始')}<kbd>Enter</kbd>
  </button>;
  const progress=1-check.remaining/check.duration;
  return <div className={'soul-brief seat-brief side-'+robot.team+(panel?' expanded':'')}>
    <div className="drive-inspection">
      <header><span>{tr('裁判系统自检','裁判系統自檢','System check','システム確認')}</span><strong>{Math.ceil(check.remaining)} <small>s</small></strong></header>
      <progress aria-label={tr('裁判系统自检','裁判系統自檢','System check','システム確認')} max={check.duration} value={check.duration-check.remaining}/>
      <ul>{CHECKS.map((c,i)=><li key={c} className={progress>(i+1)/(CHECKS.length+1.5)?'ok':''}>{c}</li>)}</ul>
      {!panel&&<button onClick={()=>setPanel(true)}>{tr('打开性能设置','開啟效能設定','Loadout','性能設定')}　<kbd>P</kbd></button>}
    </div>
    {panel&&<section className="drive-check" aria-label={tr('裁判系统自检','裁判系統自檢','System check','システム確認')}>
      <SeatSettings {...seat} robot={robot} sensitivity={sensitivity} paused={paused} close={()=>setPanel(false)}
        editor={editor} status={status}>{confirm}</SeatSettings>
    </section>}
  </div>;
}
