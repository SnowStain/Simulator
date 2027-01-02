import {equip,equipped} from './garage';
import type {Rig} from './privateRig';
import {modelTeam,rigLabel} from './lineupNames';
import {GimbalPicker} from './GimbalPicker';
import {DifficultyPicker} from './DifficultyPicker';
import type {DifficultySetting} from './aiDifficulty';
import {stageHint} from './StageControls';
import {touch} from '../mobile/device';
import {tr} from './options';
import {ArrowRight,Gamepad2,RotateCw,Bot,PauseCircle,CircleSlash,Plus} from 'lucide-react';
import {ModelStrip,UnitArt,portraitAsset,type BrowseProps} from './ModelStrip';
import {shortName,clock,playerSeat,canPilot,modelsFor,modes,sides,roleTitle,teamTitle,type Catalog,type Plan,type Squad} from './formation';
import {PLAYER_TEAM_NAMES,RMUL_MAP,type TeamId} from '../types';

const icons={ai:Bot,idle:PauseCircle,off:CircleSlash};
type Props=BrowseProps&{
  supportsTeams?:boolean;difficulty?:DifficultySetting;setDifficulty:(level:DifficultySetting)=>void;
  team:TeamId;setEditing:(side:TeamId|undefined)=>void;catalog:Catalog;plan:Plan;setPlan:(plan:Plan)=>void;
  focus:number;spectate:boolean;setSpectate:(value:boolean)=>void;start:()=>void;
};
export function Assembly({matrix,catalog,plan,setPlan,focus,pending,preview,setPreview,sound,start,spectate,setSpectate,team,setEditing,difficulty,setDifficulty,supportsTeams}:Props){
  const labels={ai:tr('AI 接管','AI 接管','AI','AI操作'),idle:tr('原地待机','原地待機','Idle','待機'),off:tr('不上场','不上場','Off','不参加')};
  const {season,squads}=plan,teams=squads[season],squad=teams[team],pilot=teams[plan.team];
  const {lineup,skins}=squad,rules=catalog.seasons[season],model=catalog.models[lineup[focus]];
  const driver=(side:TeamId,slot:number)=>!spectate&&side===plan.team&&slot===pilot.seat;
  const active=(side:TeamId)=>rules.slots.filter(slot=>teams[side].modes[slot]!=='off').length;
  const modeFor=(side:TeamId,slot:number)=>spectate&&teams[side].modes[slot]!=='off'?'ai':teams[side].modes[slot];
  const aiCount=(side:TeamId)=>rules.slots.filter(slot=>modeFor(side,slot)==='ai'&&!driver(side,slot)).length;
  const variants=modelsFor(catalog,season,focus);
  const appearances=model.slot===305||model.slot===2734||model.slot===2735||model.slot===2736||model.role==='heavy'||model.role==='sentry'?[]:catalog.skins.filter(skin=>skin.base_model===model.slot);
  const shown=catalog.models[preview?.id??model.slot];
  const rig=preview?preview.rig:equipped(rules,team,focus,model.slot);
  const league=rules.map===RMUL_MAP,automatic=league&&focus===7;
  const stats=league?{hp:shown.role==='heavy'?100:shown.role==='sentry'?400:350}:shown.initial_stats_by_season?.[season];
  const driving=driver(team,focus),command=model.role==='aerial',title=roleTitle(model);
  const last=active(team)===(league?2:1)&&squad.modes[focus]!=='off';
  function update(side:TeamId,changes:Partial<Squad>,drivingTeam=plan.team){
    setPreview(undefined);
    setPlan({...plan,team:drivingTeam,squads:{...squads,[season]:{...teams,[side]:{...teams[side],...changes}}}});
  }
  function drive(side:TeamId,seat=playerSeat(rules,teams[side])){
    if(seat===undefined||!canPilot(rules,seat)||teams[side].modes[seat]==='off')return;
    setSpectate(false);
    setEditing(undefined);
    update(side,{seat},side);
  }
  function edit(side:TeamId,slot:number){
    setEditing(side);
    update(side,{focus:slot});
  }
  const choose=(id:number,rig?:Rig)=>{
    equip(rules,team,focus,rig);
    update(team,{lineup:{...lineup,[focus]:id}});
  };
  function stepSeat(step:number){
    const seats=rules.slots.filter(id=>!driving||canPilot(rules,id)&&squad.modes[id]!=='off');
    const id=seats[(seats.indexOf(focus)+step+seats.length)%seats.length];
    if(id===focus)return;
    sound(lineup[id]);
    if(driving)drive(team,id);else edit(team,id);
  }
  const status=driving?tr('单人玩家','單人玩家','Pilot','操縦中'):labels[modeFor(team,focus)];
  return <>
    <div className="bay-side-picker" role="group" aria-label={tr('驾驶阵营','駕駛陣營','Your team','自陣営')}>
      <span>{tr('驾驶阵营','駕駛陣營','Your team','自陣営')}</span>
      {sides.map(side=><button className={'side-'+side} key={side} disabled={playerSeat(rules,teams[side])===undefined}
        aria-pressed={!spectate&&side===plan.team} onClick={()=>drive(side)}>{teamTitle(side)}</button>)}
      <button style={{'--side':'var(--glow)'} as React.CSSProperties} disabled={pending} title="不上场，所有上场机位由 AI 接管" aria-pressed={spectate} onClick={()=>setSpectate(true)}>{tr('纯观战','純觀戰','Watch AI','AI観戦')}</button>
    </div>
    {sides.map(side=>{
      const own=!spectate&&side===plan.team,roster=teams[side];
      return <section key={side} className={'bay-rail side-'+side} data-team={side} aria-label={teamTitle(side)+'机位'}>
        <header>
          <div><i/>{PLAYER_TEAM_NAMES[side]}<span>{spectate?'AI':own?tr('我方','我方','You','味方'):tr('对手','對手','Rival','相手')}</span></div>
          <small>{active(side)} {tr('台上场','台上場','units','台')} · {aiCount(side)} AI</small>
        </header>
        <div className="bay-members">
          {rules.slots.map(slot=>{
            const item=catalog.models[roster.lineup[slot]],selected=side===team&&focus===slot;
            const ownRig=equipped(rules,side,slot,item.slot);
            const teamLabel=ownRig?rigLabel(ownRig):modelTeam(item);
            const asset=portraitAsset(catalog,roster,item);
            const player=driver(side,slot),mode=modeFor(side,slot),canDrive=own&&canPilot(rules,slot)&&mode!=='off';
            const label=teamTitle(side)+' '+slot+' 号'+roleTitle(item);
            const editLabel=tr('配置','配置','Edit ','設定 ')+label;
            const Icon=player?Gamepad2:icons[mode];
            const badge=<><Icon size={18}/>{player?tr('单人玩家','單人玩家','Pilot','操縦中'):labels[mode]}</>;
            return <div data-state={player?'player':mode} className="bay-row" key={slot} data-current={selected} data-player={player} data-off={mode==='off'}>
              <button className="bay-member" data-slot={slot} data-sound-model={item.slot} aria-pressed={selected}
                data-control={player?'player':mode} title={(canDrive?tr('选用','選用','Play ','選択 ')+label:editLabel)+' · '+(ownRig?'私人 · '+ownRig.name:item.name)}
                onClick={()=>canDrive?drive(side,slot):edit(side,slot)}>
                <b>{slot}</b>{mode==='off'?<div className="bay-art"><Plus/></div>:<UnitArt matrix={matrix&&item.role!=='aerial'} asset={asset} team={side} slot={slot}/>}
                <div key={item.slot}><strong>{mode==='off'?tr('空位','空位','Empty','空き'):teamLabel}</strong></div>
                {player&&<><i key={asset} aria-hidden="true" className="bay-flow"/><span className="bay-driver">{badge}</span></>}
              </button>
              {!player&&<button className="bay-edit" data-edit-slot={slot} aria-label={editLabel+' · '+labels[mode]} title={editLabel}
                aria-pressed={selected} onClick={()=>edit(side,slot)}>{badge}</button>}
            </div>;
          })}
        </div>
        <p>{spectate?'点机位调整车型和上场状态':league?(own?'点 1、3、7 号机位驾驶，未选机位默认由 AI 操控':'每队至少两台，可调整对手车型'):own?tr('点机位驾驶，点状态调整上场方式','點機位駕駛，點狀態調整上場方式','Select a seat or edit its status','機体で操縦、右端で味方を設定'):
          tr('点机位调整对手车型和上场方式','點機位調整對手陣容','Pick a slot to edit your opponent','機体を選んで相手を設定')}</p>
      </section>;
    })}
    <div className="bay-unit-title" aria-live="polite">
      <div key={team+focus+status}>{teamTitle(team)} {focus} 号 · {title}
        {driving?<em><Gamepad2 size={17}/>{status}</em>:status}{preview!==undefined&&<em>{tr('预览','預覽','Preview','プレビュー')}</em>}</div>
      <h2 key={team+focus+'-'+shown.slot} title={rig?.name??shown.name}>{rig?'私人 · '+rigLabel(rig):shortName(shown)}</h2>
      <p>{spectate?'点机位调整车型和上场状态':league?shown.role==='heavy'?'工作台安装 42 mm 发射机构，首发后提升性能':shown.role==='sentry'?'750 发，局内不可补弹':'补给区兑换弹量，争夺中央和双方高地':skins[shown.slot]==='taurus-national'?'单大 Yaw 带动云台和后置电脑仓转动':shown.focus}</p>
    </div>
    <section className="bay-console" aria-label={teamTitle(team)+' '+focus+' 号'+title}>
      {!driving&&<div className="bay-control" role="group" aria-label={teamTitle(team)+' '+focus+' 号 · '+status}>
        {modes.filter(mode=>(!spectate&&!automatic)||mode!=='idle').map(mode=><button key={mode} data-mode={mode} aria-pressed={modeFor(team,focus)===mode}
          disabled={mode==='off'&&last} onClick={()=>update(team,{modes:{...squad.modes,[focus]:mode}})}>{mode!=='off'&&<small>{tr('上场','上場','In','出場')}</small>}{labels[mode]}</button>)}
      </div>}
      {!driving&&last&&<small role="status">{league?'每队至少保留两台':tr('每队至少保留一台','每隊至少保留一台','Keep one robot per team','各チーム最低1台必要です')}</small>}
      <div className="bay-specs" key={team+focus+'-'+shown.slot}>
        {stats&&<span>{tr('初始血量','初始血量','Initial HP','初期HP')} <b>{stats.hp}</b></span>}
        <span>{tr('整机质量','整機質量','Mass','機体質量')} <b>{shown.mass_kg.toFixed(2)}</b> kg</span>
        <span>{tr('电池容量','電池容量','Battery','電池容量')} <b>{shown.battery_wh}</b> Wh</span>
      </div>
    </section>
    <div className="bay-tray">
      <ModelStrip matrix={matrix} key={team+focus} {...{team,catalog,squad,variants,choose,stepSeat,preview,setPreview,sound,pending}} slot={focus}/>
      <div className="bay-equipment">
      <GimbalPicker catalog={catalog} id={model.slot} skin={skins[model.slot]}
        choose={id=>update(team,{skins:{...skins,[model.slot]:id}})}/>
      {command&&driving&&<label className="bay-skin">己方哨兵
        <select aria-label="哨兵控制方式" value={squad.sentryMode??'automatic'} onChange={e=>update(team,{sentryMode:e.target.value==='semi_automatic'?'semi_automatic':'automatic'})}>
          <option value="automatic">自动 · 指挥费 50 金币</option>
          <option value="semi_automatic">半自动 · 免指挥费</option>
        </select>
      </label>}
      {!!appearances.length&&<label className="bay-skin">{tr('同型号外观','同型號外觀','Skin','外観')}
        <select aria-label="机器人外观" value={skins[model.slot]||''} onChange={e=>update(team,{skins:{...skins,[model.slot]:e.target.value}})}>
          <option value="">原装外观</option>
          {appearances.map(item=><option key={item.id} value={item.id}>{item.name}</option>)}
        </select>
      </label>}
      {!appearances.length&&!command&&model.slot!==2771&&model.slot!==305&&<span><RotateCw size={16}/>{touch?tr('拖空白转视角','拖空白轉視角','Drag empty space to orbit','余白で視点回転'):stageHint(false)}</span>}
      </div>
    </div>
    <footer className="bay-deploy">
      <div><strong>{rules.label}</strong><span>{clock(catalog.duration)}</span></div>
      {spectate?<div className="bay-pilot"><Bot size={21}/>纯观战 · 全员 AI</div>:<button className={'bay-pilot side-'+plan.team} onClick={()=>drive(plan.team)} title={tr('查看我的机位','查看我的機位','Show my seat','自機を表示')}>
        <Gamepad2 size={21} key={plan.team+pilot.seat}/><span>{teamTitle(plan.team)} {pilot.seat} 号</span>
        <span>{roleTitle(catalog.models[pilot.lineup[pilot.seat]])}</span>
      </button>}
      {!league&&<DifficultyPicker teams={supportsTeams} disabled={pending} value={difficulty} onChange={setDifficulty}/>}
      <button className="bay-action" onClick={()=>start()} disabled={pending}>{tr('开始比赛','開始比賽','Start match','試合開始')}<kbd>ENTER</kbd><ArrowRight size={21}/></button>
    </footer>
  </>;
}
