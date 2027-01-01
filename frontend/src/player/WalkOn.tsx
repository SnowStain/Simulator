import {robotTeam} from './lineupNames';
import {tr} from './options';
import {useEffect,useRef,type CSSProperties} from 'react';
import {ChevronsRight} from 'lucide-react';
import type {IntroCut} from '../intro';
import {competitionTitle,PLAYER_TEAM_NAMES,type Prematch,type Robot,type TeamId} from '../types';
import {Mark} from './Identity';
import {TeamCrest} from '../broadcast';
import {LineupRadar,SquadPhoto,Sweep} from '../MatchGraphics';
import {roleTitle,sides,teamTitle} from './formation';
import type {Formation} from './transport';
import {CrewArt,characterName} from './CrewArt';
import {gameUrl} from '../mobile/device';
import {readCrew,type Character} from './crew';
import './walkOn.css';

type Crew={robots:Robot[];config:Formation;images:Record<string,string>};
const player=(r:Robot,config:Formation)=>!config.spectate&&config.team===r.team&&config.slot===r.slot;
const mode=(r:Robot,config:Formation)=>player(r,config)?'玩家':config.players?.some(p=>p.team===r.team&&p.slot===r.slot)?'真人':config.modes[r.team][r.slot]==='idle'?tr('待机','待機','Idle','待機'):'AI';

// First visible row (at least six pixels above alpha 170), in source pixels.
const portraitTop:Record<Character,number>={console:47,engineer:8,mecha:30,pilot:1,programmer:13,signal:35,stand:26,hyj:6,hope:34};
function Roster({robots,config,images,team,portraits=false}:{team:TeamId;portraits?:boolean}&Crew){
  const units=robots.filter(r=>r.team===team).sort((a,b)=>a.slot-b.slot);
  const columns=units.length<=3?units.length:Math.ceil(units.length/2);
  return <section className={'walk-team side-'+team}>
    <h2>{teamTitle(team)}<span>{config.spectate?'AI':team===config.team?'我方':'对手'}　/　{portraits?'队员阵容':units.length+' 台'}</span></h2>
    <div className="walk-units" style={{'--columns':Math.max(1,columns),'--units':Math.max(1,units.length)} as CSSProperties}>{units.map((r,i)=>{
      const seat=config.players?.find(p=>p.team===team&&p.slot===r.slot);
      const selection=readCrew(seat?.crew??(player(r,config)?config.crew:undefined));
      const operator=seat?.name?.trim()||(selection?characterName(selection.operator):'');
      const portrait=selection?<CrewArt character={selection.operator}/>:<img src={gameUrl('/assets/crew/anonymous.png')} alt="未选形象"/>;
      const trim=selection?portraitTop[selection.operator]/1536:2/1444;
      return <div key={r.id} style={{'--i':i,'--portrait-trim':`${-100*trim}%`} as CSSProperties} className={player(r,config)?'mine':''}>
      <b>{r.slot}</b>
      {portraits?portrait:images[r.id]&&<img src={images[r.id]} alt=""/>}
      {portraits?<span>{roleTitle(r)}<strong title={operator}>{operator}</strong></span>:
        <span className="walk-identity"><strong title={r.design_name}>{robotTeam(r)}</strong><small>{roleTitle(r)}</small></span>}
      <em>{mode(r,config)}</em>
    </div>;})}</div>
  </section>;
}

type Props=Crew&{stage:Prematch;cut:IntroCut;paused:boolean;onHome?:()=>void;onSkip:()=>void;onCut:(cut:IntroCut)=>void};
export function WalkOn({stage,cut,paused,onHome,onSkip,onCut,...crew}:Props){
  const {robots,config}=crew;
  const last=useRef('');
  useEffect(()=>{
    if(paused||last.current===cut.key)return;
    last.current=cut.key;onCut(cut);
  },[cut,paused,onCut]);
  const segment=cut.segment;
  const elapsed=stage.duration-stage.remaining-cut.start;
  const comparison=segment.kind==='open'&&cut.end-cut.start>=4&&elapsed<(cut.end-cut.start)*.52;
  const unit=segment.kind==='robot'?robots.find(r=>r.id===segment.id):null;
  const portrait=segment.kind==='open'&&robots.length?crew.images[robots[0].id]:undefined;
  return <div className={'walk-on'+(unit?' walk-robot':'')+(paused?' paused':'')}>
    {stage.remaining<=.4&&<div className="court-reveal closing" aria-hidden
      style={{'--gap':Math.max(0,(stage.remaining-.08)/.32)*105+'%'} as CSSProperties}><Sweep/></div>}
    {/* Rasterize the broadcast portrait filter under the opening backdrop.
        Decoding the image alone leaves GPU pipeline creation to first blood. */}
    {portrait&&<span aria-hidden className="frag-seat frag-preload">
      <span className="frag-disc"><img src={portrait} alt=""/></span>
    </span>}
    {segment.kind!=='robot'&&<div className="walk-backdrop"/>}
    <header><Mark/><span>{competitionTitle(config.season,config.map)}</span><i/>阵容展示</header>
    <div className="walk-cut" key={cut.key}>
      {(comparison||segment.kind==='faceoff')&&<>
        <div className={'walk-versus '+(comparison?'compare':'duel')}>
          {sides.map(team=><div key={team} className={'side-'+team}>
            <div className="walk-crest"><TeamCrest team={team} size={180}/></div>
            <SquadPhoto team={team} robots={robots} images={crew.images}/>
            <strong>{PLAYER_TEAM_NAMES[team]}</strong>
            <span>{teamTitle(team)}　/　{robots.filter(r=>r.team===team).length} 台</span>
            {!config.spectate&&team===config.team&&<em>玩家　{config.slot} 号</em>}
          </div>)}
          {comparison?<><LineupRadar robots={robots}/><small>上场阵容对比　·　各项合计占比</small></>:<b>VS</b>}
        </div>
        {!comparison&&<Sweep cup/>}
      </>}
      {segment.kind==='team'&&<div className={'walk-squad side-'+segment.team}>
        <strong><SquadPhoto team={segment.team} robots={robots} images={crew.images}/>{PLAYER_TEAM_NAMES[segment.team]}</strong><Roster {...crew} team={segment.team}/>
      </div>}
      {segment.kind==='robot'&&unit&&<div className={'walk-spec side-'+unit.team}>
        <div>{teamTitle(unit.team)}　/　{roleTitle(unit)}　·　{mode(unit,config)}</div>
        <b>{String(unit.slot).padStart(2,'0')}</b>
        <h2 title={unit.design_name}>{robotTeam(unit)}</h2>
        <p>{unit.design_focus}</p>
        <dl>
          {unit.role!=='aerial'&&<div><dt>生命上限</dt><dd>{unit.max_hp}</dd></div>}
          {unit.mass_kg!==undefined&&<div><dt>{tr('整机质量','整機質量','Mass','機体質量')}</dt><dd>{unit.mass_kg.toFixed(2)} kg</dd></div>}
          {unit.speed_reference_mps!==undefined&&<div><dt>{tr('参考速度','參考速度','Speed','参考速度')}</dt><dd>{unit.speed_reference_mps} m/s</dd></div>}
        </dl>
        <small>{segment.index+1}　/　{segment.count}</small>
      </div>}
      {segment.kind==='open'&&!comparison&&<div className="walk-face">{sides.map(team=><Roster portraits {...crew} key={team} team={team}/>)}<b>VS</b></div>}
      {(segment.kind==='team'||(segment.kind==='robot'&&segment.index===0))&&<Sweep/>}
    </div>
    <div className="walk-foot">
      <div><strong>{Math.ceil(stage.remaining)} s</strong>
        <progress aria-label="阵容展示进度" max={stage.duration} value={stage.duration-stage.remaining}/>
      </div>
      {config.rmul_series&&<span className="league-break">
        {config.rmul_series.format==='bo2'?'小组 BO2':'淘汰 BO3'} · 第 {config.rmul_series.rounds.length+1} 局
      </span>}
      {onHome&&<button className="cer-skip" onClick={onHome}>{tr('返回首页','返回首頁','Home','ホーム')}</button>}
      <button className="cer-skip" disabled={paused||stage.skipped} onClick={onSkip}>{stage.skipped?tr('等待其他玩家','等待其他玩家','Waiting for players','他のプレイヤーを待機中'):tr('跳过展示','跳過展示','Skip intro','スキップ')} <ChevronsRight size={18}/></button>
    </div>
  </div>;
}

// Keep the referee clock authoritative through pauses and reconnects.
const digits=[
  'M17 14 31 4H49V76H31V24L17 32Z',
  'M3 24V16Q3 4 15 4H57Q69 4 69 16V34Q69 46 57 46H20V61H69V76H3V44Q3 32 15 32H52V19H20V24Z',
  'M3 24V16Q3 4 15 4H57Q69 4 69 16V31Q69 38 62 40Q69 42 69 49V64Q69 76 57 76H15Q3 76 3 64V56H20V61H52V47H18V33H52V19H20V24Z',
  'M37 4H59V46H70V61H59V76H42V61H2V46ZM42 22 22 46H42Z',
  'M3 4H68V19H20V31H57Q69 31 69 43V64Q69 76 57 76H15Q3 76 3 64V56H20V61H52V46H3Z'
];
export function LaunchCue({stage}:{stage:Prematch}){
  const count=Math.min(5,Math.max(1,Math.ceil(stage.remaining-1e-6)));
  return <div className="soul-count" role="status" aria-label={'开赛倒计时 '+count}>
    <svg viewBox="0 0 72 80" aria-hidden="true">
      <defs><linearGradient id="start-fill" x2="0" y2="1">
        <stop stopColor="#bbf6ff" stopOpacity=".12"/><stop offset="1" stopColor="#c7ffff" stopOpacity=".85"/>
      </linearGradient></defs>
      <path d={digits[count-1]} fillRule="evenodd" fill="url(#start-fill)" stroke="#cdfbff" strokeOpacity=".62" strokeWidth=".8"/>
    </svg>
  </div>;
}
