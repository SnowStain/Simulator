import {useEffect,useRef,useState} from 'react';
import type {Robot,Season,Prematch} from '../types';
import type {DriverConnection,PerformanceProfile} from './transport';
import {CHECKS} from '../inspection';
export function EntryControls({robot,stage,check,paused,connection,report}:{
  robot:Robot;season:Season;check:Prematch;stage:'self_check'|'countdown';paused:boolean;connection:DriverConnection;report:(e:Error)=>void;
}){
  if(stage==='countdown')return <div className={'drive-countdown-rule'+(check.outside&&robot.role!=='aerial'?' penalty':'')} role="status">
    {robot.role==='aerial'?'指挥席就绪 · 开赛后 M 切换地图，J 指挥哨兵，I 选目标，L 开舱':check.outside?<strong style={{color:'#ff7373'}}>{robot.slot} 号超出己方基地 5 米范围，开赛红牌生效</strong>:
      '可自由驾驶 · 距己方基地超过 5 米判红牌'}
  </div>;
  return <SelfCheck robot={robot} check={check} connection={connection} paused={paused} report={report}/>;
}

function SelfCheck({robot,check,connection,paused,report}:{
  robot:Robot;check:Prematch;connection:DriverConnection;paused:boolean;report:(e:Error)=>void;
}){
  const [panel,setPanel]=useState(true);
  const initial=check.selection;
  const [chassis,setChassis]=useState<'hp'|'power'|undefined>(typeof initial==='object'?initial?.chassis:undefined);
  const [weapon,setWeapon]=useState<'cooling'|'burst'|undefined>(typeof initial==='object'?initial?.weapon:undefined);
  const [hero,setHero]=useState<'melee'|'ranged'|undefined>(typeof initial==='string'?initial:undefined);
  const [saving,setSaving]=useState(false),[accepted,setAccepted]=useState(!!initial);
  const infantry=robot.role==='infantry',isHero=robot.role==='hero',needs=infantry||isHero;
  const pending=useRef(false);
  function choose(c=chassis,w=weapon,h=hero){
    if(pending.current||paused)return;
    setChassis(c);setWeapon(w);setHero(h);
    const value:PerformanceProfile|undefined=isHero?h:c&&w?{chassis:c,weapon:w}:undefined;
    if(!value)return;
    pending.current=true;setSaving(true);setAccepted(false);
    void connection.control('profile',value).then(()=>setAccepted(true),report)
      .finally(()=>{pending.current=false;setSaving(false);});
  }
  const ready=(!needs||accepted)&&!saving&&!paused&&!check.confirmed;
  const finish=()=>{
    if(!ready||pending.current)return;
    pending.current=true;setSaving(true);
    void connection.control('confirm_profile').catch(e=>{pending.current=false;setSaving(false);report(e);});
  };
  useEffect(()=>{
    function key(e:KeyboardEvent){
      if(e.code==='KeyP'&&!e.repeat&&!paused&&!e.ctrlKey&&!e.altKey&&!e.metaKey){
        e.preventDefault();setPanel(value=>!value);return;
      }
      if(!['Enter','NumpadEnter'].includes(e.code)||e.isComposing||e.ctrlKey||e.altKey||e.metaKey)return;
      if(e.repeat){e.preventDefault();return;}
      if(ready){e.preventDefault();finish();}
    }
    window.addEventListener('keydown',key);
    return()=>window.removeEventListener('keydown',key);
  });
  const table=check.profiles;
  const group=(label:string,items:readonly string[],kind:string,selected:string|undefined,pick:(key:string)=>void)=>
    <fieldset><legend>{label}</legend><div>{items.map(key=>{
      const stats=table?.[kind]?.[key];
      const names:Record<string,string>={hp:'血量优先',power:'功率优先',cooling:'冷却优先',burst:'爆发优先',melee:'近战',ranged:'远程'};
      return <button key={key} disabled={paused||saving||check.confirmed} aria-pressed={selected===key} onClick={()=>pick(key)}>
        <b>{names[key]}{selected===key&&<span aria-hidden> ✓</span>}</b>
        {stats&&<small>{kind==='infantry_weapon'?`热量上限 ${stats.max_heat} · 冷却 ${stats.cooling}/s`:`生命 ${stats.hp} · 功率 ${stats.power_w} W`}</small>}
      </button>;
    })}</div></fieldset>;
  const progress=1-check.remaining/check.duration;
  return <div className={'soul-brief side-'+robot.team+(panel?' expanded':'')}>
    <div className="drive-inspection">
      <header><span>裁判系统自检</span><strong>{Math.ceil(check.remaining)} <small>s</small></strong></header>
      <progress aria-label="裁判系统自检" max={check.duration} value={check.duration-check.remaining}/>
      <ul>{CHECKS.map((c,i)=><li key={c} className={progress>(i+1)/(CHECKS.length+1.5)?'ok':''}>{c}</li>)}</ul>
      {!panel&&<button onClick={()=>setPanel(true)}>打开性能设置　<kbd>P</kbd></button>}
    </div>
    {panel&&<section className="drive-check" aria-label="裁判系统自检">
    <header><div><small>{robot.team==='red'?'红方':'蓝方'}　/　{robot.slot} 号　{robot.design_name}</small><h2>性能设置</h2></div>
      <button onClick={()=>setPanel(false)}>收起　<kbd>P</kbd></button></header>
    {!needs&&<p>{robot.design_focus}</p>}
    {infantry&&<>
      {group('底盘类型',['hp','power'],'infantry_chassis',chassis,k=>choose(k as 'hp'|'power'))}
      {group('发射机构类型',['cooling','burst'],'infantry_weapon',weapon,k=>choose(chassis,k as 'cooling'|'burst'))}
    </>}
    {isHero&&group('英雄类型',['melee','ranged'],'hero',hero,k=>choose(chassis,weapon,k as 'melee'|'ranged'))}
    <footer><span>{check.confirmed?'已确认，等待其他玩家':ready?(needs?'配置已确认':'本机无需选型'):saving?'正在确认…':'请选择类型，超时使用默认配置'}</span>
      <button disabled={!ready} onClick={finish}>{check.confirmed!==undefined?'确认准备':'进入倒计时'}　<kbd>Enter</kbd></button></footer>
  </section>}</div>;
}
