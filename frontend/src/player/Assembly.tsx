import {ArrowRight,Bot,Check,ChevronRight,Crosshair,Gamepad2,GraduationCap,Hammer,Lock,Rocket,RotateCw,Shield,ShieldCheck,Wrench} from 'lucide-react';
import {clock,modelsFor,roleTitle,shortName,teamTitle,type Catalog,type Plan,type Squad} from './formation';
import type {RobotHardware,Season,TeamId} from '../types';

const icons={hero:Crosshair,engineer:Wrench,infantry:Shield,heavy:Hammer,sentry:ShieldCheck,aerial:Rocket,scout:GraduationCap};

function Controls({model,season}:{model:RobotHardware;season:Season}){
  const heavy=model.role==='heavy',engineer=model.role==='engineer';
  const ammo=model.initial_stats_by_season?.[season]?.ammo;
  return <div className="bay-guide">
    <div className="bay-caption">驾驶操作</div>
    <div><kbd>W A S D</kbd>底盘移动</div>
    <div><kbd>鼠标</kbd>转动视角</div>
    {heavy&&<><div><kbd>I</kbd>矿区长按取矿，装配区选级</div><div><kbd>J</kbd>工位长按安装</div></>}
    {!engineer&&<div><kbd>左键</kbd>开火{ammo!==undefined&&ammo>0?'　·　初始 '+ammo+' 发':''}</div>}
    {!engineer&&<div><kbd>O</kbd>{ammo===0?'初始无弹，开局先购弹':'购买弹丸'}</div>}
    {season==='2027'&&<div><kbd>G</kbd>自适应装甲</div>}
    {model.slot===2733&&model.transform_allowed&&<div><kbd>E</kbd>折叠 / 展开云台</div>}
    <div><kbd>P / Esc</kbd>暂停与操作说明</div>
  </div>;
}

type Props={
  catalog:Catalog;plan:Plan;setPlan:(plan:Plan)=>void;seatStep:boolean;focus:number;next:()=>void;
};
export function Assembly({catalog,plan,setPlan,seatStep,focus,next}:Props){
  const {season,team,squads}=plan,squad=squads[season];
  const {lineup,skins}=squad,rules=catalog.seasons[season],model=catalog.models[lineup[focus]];
  const variants=modelsFor(catalog,season,focus);
  const appearances=model.role==='heavy'||model.role==='sentry'?[]:catalog.skins.filter(skin=>skin.base_model===model.slot);
  const stats=model.initial_stats_by_season?.[season];
  const update=(changes:Partial<Squad>)=>setPlan({...plan,squads:{...squads,[season]:{...squad,...changes}}});
  const title=roleTitle(model);
  return <>
    <div className="bay-rail bay-left">
      <div className="bay-caption">PLAYER　/　{seatStep?'PILOT':'LINEUP'}</div>
      <h2>{seatStep?'单人备战':'整队编成'}</h2>
      <div className="bay-switches">
        <strong className="soul-season">RMUC 2027</strong>
        <div>{(['red','blue'] as TeamId[]).map(side=><button className={'side-'+side} key={side} aria-pressed={team===side} onClick={()=>setPlan({...plan,team:side})}>{teamTitle(side)}</button>)}</div>
      </div>
      <div className="bay-members" aria-label="本队机位">
        {rules.slots.map(slot=>{
          const item=catalog.models[lineup[slot]],selected=focus===slot,Icon=icons[item.role];
          const air=item.role==='aerial';
          return <button key={slot} data-slot={slot} aria-pressed={selected} disabled={seatStep&&air}
            onClick={()=>update(seatStep?{seat:slot}:{focus:slot})}>
            <b>{slot}</b>
            <div><strong><Icon size={15}/>{roleTitle(item)}{item.drone_count?' × '+item.drone_count:''}</strong><small>{item.name}</small></div>
            {seatStep?<span>{selected?<><Gamepad2 size={16}/>驾驶</>:<><Bot size={15}/>自动</>}</span>:<ChevronRight size={17}/>}
          </button>;
        })}
      </div>
      {!seatStep&&<div className="bay-reserve">{['雷达','飞镖'].map(item=><span key={item}><Lock size={12}/>{item}<small>暂未参战</small></span>)}</div>}
    </div>
    <div key={team+":"+focus+":"+model.slot} className="bay-console">
      <div className="bay-caption"><i/>{teamTitle(team)}　/　{focus} 号{title}</div>
      <h2>{shortName(model)}</h2>
      <p>{model.focus}</p>
      {!seatStep?<><div className="bay-options">
        <div className="bay-caption">可选型号 <span>{variants.length}</span></div>
        <div className="bay-models">
          {variants.map(item=><button key={item.slot} aria-pressed={item.slot===model.slot} data-model={item.slot}
            onClick={()=>update({lineup:{...lineup,[focus]:item.slot}})}>
            <span>{item.name}</span>{item.drone_count&&<small>{item.drone_count} 架</small>}{item.slot===model.slot&&<Check size={15}/>}
          </button>)}
        </div>
        {!!appearances.length&&<label className="bay-skin">本队同型号外观
          <select aria-label="机器人外观" value={skins[model.slot]||''} onChange={e=>update({skins:{...skins,[model.slot]:e.target.value}})}>
            <option value="">原装外观</option>
            {appearances.map(item=><option key={item.id} value={item.id}>{item.name}</option>)}
          </select>
        </label>}
      </div>
      <div className="bay-specs">
        {stats&&<span>初始血量<b>{stats.hp}</b></span>}
        <span>整机质量<b>{model.mass_kg} <small>kg</small></b></span>
        <span>电池容量<b>{model.battery_wh} <small>Wh</small></b></span>
      </div></>:<Controls model={model} season={season}/>}
    </div>
    <div className="bay-readout"><RotateCw size={15}/>拖动旋转　/　{model.slot}</div>
    <div className="bay-deploy">
      <div><strong>{rules.label}</strong><span>{teamTitle(team)}</span><span>{clock(catalog.duration)}</span><span>{seatStep?'本地单人 · '+focus+' 号'+title:'对方使用同一阵容，自动控制'}</span></div>
      <button className="bay-action" onClick={next}>{seatStep?'开始比赛':'完成编成'}<ArrowRight size={21}/></button>
    </div>
  </>;
}
