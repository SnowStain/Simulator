import {useEffect,useState} from 'react';
import {ArrowRight,Bot,Check,Pause,Gamepad2,Lock,RotateCw} from 'lucide-react';
import {robotImage} from '../thumbnails';
import {clock,playerSeat,modelsFor,modes,sides,roleTitle,shortName,teamTitle,type Catalog,type Plan,type Squad} from './formation';
import {PLAYER_TEAM_NAMES,type RobotHardware,type Season,type TeamId} from '../types';

const labels={ai:'AI 接管',idle:'原地待机',off:'不上场'};

function UnitArt({asset,team,slot}:{asset:string;team:TeamId;slot:number}){
  const [src,setSrc]=useState<string>();
  useEffect(()=>{
    let current=true;
    void robotImage(asset,team,'card',slot).then(url=>{if(current)setSrc(url);}).catch(()=>{});
    return()=>{current=false;};
  },[asset,team,slot]);
  return <div className="bay-art" aria-hidden>{src&&<img src={src} alt=""/>}</div>;
}

function Controls({model,season}:{model:RobotHardware;season:Season}){
  if(model.role==='aerial')return <div className="bay-guide">
    <div className="bay-caption">指挥手操作 · 开局在库待命</div>
    <div><kbd>V / 右键</kbd>呼出指挥菜单 · ← → 选机</div>
    <div><kbd>按住 Tab</kbd>双方战况与雷达情报</div>
    <div><kbd>1 至 4</kbd>进攻 / 侦察 / 反导 / 召回</div>
    <div><kbd>Q / E</kbd>轮切三路云台与四分屏</div>
    <div><kbd>H / M</kbd>甲板近景 / 战术地图</div>
    <div><kbd>J / I</kbd>哨兵指挥 / 飞镖选靶</div>
    <div><kbd>L</kbd>开舱 · 全开后再按一次发射</div>
  </div>;
  const heavy=model.role==='heavy',engineer=model.role==='engineer';
  const ammo=model.initial_stats_by_season?.[season]?.ammo;
  return <div className="bay-guide">
    <div className="bay-caption">驾驶操作</div>
    <div><kbd>W A S D</kbd>底盘移动</div>
    <div><kbd>按住 Tab</kbd>双方战况与雷达情报</div>
    <div><kbd>鼠标</kbd>转动视角</div>
    {heavy&&<><div><kbd>I</kbd>矿区长按取矿，装配区选级</div><div><kbd>J</kbd>工位长按安装</div></>}
    {!engineer&&<div><kbd>左键</kbd>开火{ammo!==undefined&&ammo>0?'　·　初始 '+ammo+' 发':''}</div>}
    {!engineer&&<div><kbd>O</kbd>{ammo===0?'初始无弹，开局先购弹':'购买弹丸'}</div>}
    {season==='2027'&&<div><kbd>雷达</kbd>自动加固装甲</div>}
    {model.role==='infantry'&&<div><kbd>Q</kbd>装甲板 / 能量机关自瞄</div>}
    {(model.role==='infantry'||model.role==='sentry')&&<div><kbd>F</kbd>长按 2 秒启动能量机关</div>}
    {((model.step_climb_m??0)>0||model.slot===2771||model.slot===2711)&&<div><kbd>X</kbd>按住登阶</div>}
    {model.slot===305&&<div><kbd>空格 / Z</kbd>普通跳 / 大跳</div>}
    {model.slot===2733&&model.transform_allowed&&<div><kbd>E</kbd>折叠 / 展开云台</div>}
    <div><kbd>P / Esc</kbd>暂停与操作说明</div>
  </div>;
}

type Props={
  team:TeamId;setEditing:(team:TeamId)=>void;catalog:Catalog;plan:Plan;setPlan:(plan:Plan)=>void;seatStep:boolean;focus:number;next:()=>void;
};
export function Assembly({catalog,plan,setPlan,seatStep,focus,next,team,setEditing}:Props){
  const {season,squads}=plan,teams=squads[season],squad=teams[team];
  const driver=(slot:number)=>team===plan.team&&slot===squad.seat;
  const active=(side:TeamId)=>Object.values(teams[side].modes).filter(mode=>mode!=='off').length;
  const aiCount=(side:TeamId)=>rules.slots.filter(slot=>teams[side].modes[slot]==='ai'&&
    !(side===plan.team&&slot===teams[side].seat)).length;
  const {lineup,skins}=squad,rules=catalog.seasons[season],model=catalog.models[lineup[focus]];
  const variants=modelsFor(catalog,season,focus);
  const appearances=model.role==='heavy'||model.role==='sentry'?[]:catalog.skins.filter(skin=>skin.base_model===model.slot);
  const stats=model.initial_stats_by_season?.[season];
  const update=(changes:Partial<Squad>)=>setPlan({...plan,squads:{...squads,[season]:{...teams,[team]:{...squad,...changes}}}});
  function switchSide(side:TeamId){
    if(!seatStep){setEditing(side);return;}
    const seat=playerSeat(rules,teams[side]);
    if(seat!==undefined)setPlan({...plan,team:side,squads:{...squads,[season]:{...teams,[side]:{...teams[side],seat}}}});
  }
  const command=seatStep&&model.role==='aerial';
  const title=roleTitle(model);
  return <>
    <div className="bay-rail bay-left">
      <div className="bay-caption"><i/>{seatStep?'SELECT PILOT':'FORMATION'}</div>
      <h2>{seatStep?'选择机位':'阵容与外观'}</h2>
      <div className="bay-switches">
        <div aria-label={seatStep?'驾驶阵营':'编辑阵营'}>{sides.map(side=><button className={'side-'+side} key={side}
          disabled={seatStep&&playerSeat(rules,teams[side])===undefined} aria-pressed={team===side}
          onClick={()=>switchSide(side)}>{teamTitle(side)}{!seatStep&&(side===plan.team?' · 我方':' · 对手')}</button>)}</div>
      </div>
      <div className="bay-members" aria-label={teamTitle(team)+"机位"}>
        {rules.slots.map(slot=>{
          const item=catalog.models[lineup[slot]],selected=focus===slot;
          const asset=catalog.skins.find(s=>s.base_model===item.slot&&s.id===skins[item.slot])?.asset??item.asset;
          const air=item.role==='aerial',mode=squad.modes[slot];
          return <button key={slot} data-slot={slot} aria-pressed={selected} disabled={seatStep&&mode==='off'} data-control={driver(slot)?'player':mode}
            onClick={()=>update(seatStep?{seat:slot}:{focus:slot})}>
            <b>{slot}</b><UnitArt key={asset+team} asset={asset} team={team} slot={slot}/>
            <div><strong>{roleTitle(item)}</strong><small>{item.name}</small></div>
            <span>{driver(slot)?<><Gamepad2 size={15}/>{air?'指挥':'驾驶'}</>:mode==='ai'?<><Bot size={15}/>AI</>:mode==='idle'?<><Pause size={13}/>待机</>:'不上场'}</span>
          </button>;
        })}
      </div>
      <div className="bay-team-counts">{sides.map(side=><span className={'side-'+side} key={side}>
        <b>{PLAYER_TEAM_NAMES[side]}</b>{active(side)} 台上场 · {aiCount(side)} AI</span>)}</div>
    </div>
    <div key={team+":"+focus+":"+model.slot} className="bay-console">
      <div className="bay-caption"><i/>{teamTitle(team)} {PLAYER_TEAM_NAMES[team]}　/　{focus} 号{title}</div>
      <h2>{shortName(model)}</h2>
      <p>{model.focus}</p>
      {command&&<label className="bay-skin">无人机库
        <select aria-label="无人机库" value={model.slot} onChange={e=>update({lineup:{...lineup,[focus]:Number(e.target.value)}})}>
          {variants.map(item=><option key={item.slot} value={item.slot}>{item.name} · {item.drone_count} 架</option>)}
        </select>
      </label>}
      {command&&<label className="bay-skin">己方哨兵
        <select aria-label="哨兵控制方式" value={squad.sentryMode??'automatic'} onChange={e=>update({sentryMode:e.target.value==='semi_automatic'?'semi_automatic':'automatic'})}>
          <option value="automatic">自动 · 指挥费 50 金币</option>
          <option value="semi_automatic">半自动 · 免指挥费</option>
        </select>
      </label>}
      {!seatStep?<><div className="bay-options">
        {driver(focus)?<div className="bay-seat-lock"><Lock size={14}/>{model.role==='aerial'?'指挥手 · 逐机调度':'玩家驾驶'} · 可在单人备战更换机位</div>:
          <div className="bay-control" role="group" aria-label="机位控制">
            {modes.map(mode=><button key={mode} data-mode={mode} aria-pressed={squad.modes[focus]===mode}
              disabled={mode==='off'&&active(team)===1&&squad.modes[focus]!=='off'}
              onClick={()=>update({modes:{...squad.modes,[focus]:mode}})}>{labels[mode]}</button>)}
          </div>}
        <div className="bay-caption">可选型号 <span>{variants.length}</span></div>
        <div className="bay-models">
          {variants.map(item=><button key={item.slot} aria-pressed={item.slot===model.slot} data-model={item.slot}
            onClick={()=>update({lineup:{...lineup,[focus]:item.slot}})}>
            <span>{item.name}</span>{item.drone_count&&<small>{item.drone_count} 架</small>}{item.slot===model.slot&&<Check size={15}/>}
          </button>)}
        </div>
        {!!appearances.length&&<label className="bay-skin">{teamTitle(team)}同型号外观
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
    <div className="bay-readout"><RotateCw size={15}/>拖动旋转</div>
    <div className="bay-deploy">
      <div><strong>{rules.label}</strong><span>{clock(catalog.duration)}</span>
        <span className={'side-'+plan.team}>{teamTitle(plan.team)} {teams[plan.team].seat} 号</span>
        <span>{seatStep?title:'玩家机位'}</span></div>
      <button className="bay-action" onClick={next}>{seatStep?'开始比赛':'完成编成'}<kbd>ENTER</kbd><ArrowRight size={21}/></button>
    </div>
  </>;
}
