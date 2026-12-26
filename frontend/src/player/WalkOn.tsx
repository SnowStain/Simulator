import {useEffect,useRef,type CSSProperties} from 'react';
import {ChevronsRight} from 'lucide-react';
import type {IntroCut} from '../intro';
import {PLAYER_TEAM_NAMES,type Prematch,type Robot,type TeamId} from '../types';
import {Backdrop,Mark,Signature,Wordmark} from './Identity';
import {roleTitle,sides,teamTitle} from './formation';
import type {Formation} from './transport';
import './walkOn.css';

type Crew={robots:Robot[];config:Formation;images:Record<string,string>};
const player=(r:Robot,config:Formation)=>config.team===r.team&&config.slot===r.slot;
const mode=(r:Robot,config:Formation)=>player(r,config)?'玩家':config.players?.some(p=>p.team===r.team&&p.slot===r.slot)?'真人':config.modes[r.team][r.slot]==='idle'?'待机':'AI';

function Roster({robots,config,images,team}:{team:TeamId}&Crew){
  const units=robots.filter(r=>r.team===team).sort((a,b)=>a.slot-b.slot);
  return <section className={'walk-team side-'+team}>
    <h2>{teamTitle(team)}<span>{team===config.team?'我方':'对手'}　/　{units.length} 台</span></h2>
    <div className="walk-units">{units.map((r,i)=><div key={r.id} style={{'--i':i} as CSSProperties} className={player(r,config)?'mine':''}>
      <b>{r.slot}</b>
      {images[r.id]&&<img src={images[r.id]} alt=""/>}
      <span>{roleTitle(r)}<strong>{r.design_name}</strong></span><em>{mode(r,config)}</em>
    </div>)}</div>
  </section>;
}

type Props=Crew&{stage:Prematch;cut:IntroCut;paused:boolean;onSkip:()=>void;onCut:(cut:IntroCut)=>void};
export function WalkOn({stage,cut,paused,onSkip,onCut,...crew}:Props){
  const {robots,config}=crew;
  const last=useRef('');
  useEffect(()=>{
    if(paused||last.current===cut.key)return;
    last.current=cut.key;onCut(cut);
  },[cut,paused,onCut]);
  const segment=cut.segment;
  const unit=segment.kind==='robot'?robots.find(r=>r.id===segment.id):null;
  return <div className={'walk-on'+(unit?' walk-robot':'')+(paused?' paused':'')}>
    {segment.kind!=='robot'&&<Backdrop/>}
    <header><Mark/><span>RMUC {config.season}</span><i/>阵容展示</header>
    <div className="walk-cut" key={cut.key}>
      {segment.kind==='open'&&<>
        <div className="walk-title"><Wordmark/><span>{config.players?'局域网对抗':'单人对抗'}</span></div>
        <div className="walk-versus">
          {sides.map(team=><div key={team} className={'side-'+team}>
            <strong>{PLAYER_TEAM_NAMES[team]}</strong>
            <span>{teamTitle(team)}　/　{robots.filter(r=>r.team===team).length} 台</span>
            {team===config.team&&<em>玩家　{config.slot} 号</em>}
          </div>)}
          <b>VS</b>
        </div>
        <Signature/>
      </>}
      {segment.kind==='team'&&<div className={'walk-squad side-'+segment.team}>
        <strong>{PLAYER_TEAM_NAMES[segment.team]}</strong><Roster {...crew} team={segment.team}/>
      </div>}
      {segment.kind==='robot'&&unit&&<div className={'walk-spec side-'+unit.team}>
        <div>{teamTitle(unit.team)}　/　{roleTitle(unit)}　·　{mode(unit,config)}</div>
        <b>{String(unit.slot).padStart(2,'0')}</b>
        <h2>{unit.design_name}</h2>
        <p>{unit.design_focus}</p>
        <dl>
          {unit.role!=='aerial'&&<div><dt>生命上限</dt><dd>{unit.max_hp}</dd></div>}
          {unit.mass_kg!==undefined&&<div><dt>整机质量</dt><dd>{unit.mass_kg} kg</dd></div>}
          {unit.speed_reference_mps!==undefined&&<div><dt>参考速度</dt><dd>{unit.speed_reference_mps} m/s</dd></div>}
        </dl>
        <small>{segment.index+1}　/　{segment.count}</small>
      </div>}
      {segment.kind==='faceoff'&&<div className="walk-face">{sides.map(team=><Roster {...crew} key={team} team={team}/>)}<b>VS</b></div>}
    </div>
    <div className="walk-foot">
      <div><strong>{Math.ceil(stage.remaining)} s</strong>
        <progress aria-label="阵容展示进度" max={stage.duration} value={stage.duration-stage.remaining}/>
      </div>
      <button className="cer-skip" disabled={paused||stage.skipped} onClick={onSkip}>{stage.skipped?'等待其他玩家':'跳过展示'} <ChevronsRight size={18}/></button>
    </div>
  </div>;
}

// Both the numeral and the arc follow the referee, including pause and reconnect.
export function LaunchCue({stage}:{stage?:Prematch}){
  if(!stage)return <div className="soul-go" role="status"><span>比赛开始</span></div>;
  const count=Math.max(1,Math.ceil(stage.remaining-1e-6));
  return <div className="soul-count" aria-label="开赛倒计时">
    <div>
      <svg viewBox="-110 -110 220 220" fill="none" aria-hidden>
        <circle r="100" stroke="#e3dbfc80" strokeDasharray="1 4" strokeWidth="4"/>
        <circle r="92" stroke="#241939bf" strokeWidth="5"/>
        <circle r="92" stroke="var(--signal)" strokeWidth="4" pathLength="1" strokeDasharray="1"
          strokeDashoffset={1-stage.remaining/stage.duration} transform="rotate(-90)"/>
      </svg>
      <b key={count}>{count}</b>
    </div>
    <span>开赛倒计时</span>
  </div>;
}
