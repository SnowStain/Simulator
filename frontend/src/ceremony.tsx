import {robotTeam} from './player/lineupNames';
import {useEffect,useState,type CSSProperties,type RefObject} from 'react';
import type {Frame,Metadata,Robot,RobotHardware,Standing,TeamId} from './types';
import {MODE_LABELS,formatControl,frameSeason,isLeague,outpostHolder} from './types';
import {ControlScore} from './ControlScore';
import {TEAM_LABEL,TEAMS,robotName,verdict,type MatchStats,type Mvp} from './matchStats';
import {ROLE_NAMES} from './types';
import {clipClock,clipRole,clipStar,type HighlightClip} from './highlights';
import {awardCrew} from './player/crew';
import {CrewArt,characterName,type AwardCharacter} from './player/CrewArt';
import {Stage,TeamCrest,teamName} from './broadcast';
import {LineupIntro} from './LineupIntro';
import type {IntroCut} from './intro';
import {Sweep,SplitClock} from './MatchGraphics';
import {gameUrl} from './mobile/device';
import './finale.css';

const fmt=(n:number)=>Math.round(n).toLocaleString('en-US');
// One beat of the highlight reel: five seconds is long enough for the overlay to land and the
// camera to show both sides of the exchange, and short enough for three beats to stay tight.
const HIGHLIGHT_SECONDS=5;

// ---------------------------------------------------------------- pre-match
// Rule 6.4 self-check, shown as the lineup intro, followed by the 6.5 five-second countdown.
export function Prematch({stage,remaining,duration,offset=0,frame,metadata,standings,images,models,free,paused,replay,onCut,onSkip}:{stage:'self_check'|'countdown';remaining:number;duration:number;offset?:number;frame:Frame;metadata:Metadata|null;standings:Standing[];images:Record<string,string>;models?:Record<string,RobotHardware>;free:boolean;paused:boolean;replay?:boolean;onCut:(cut:IntroCut)=>void;onSkip:()=>void}){
  const n=Math.max(1,Math.ceil(remaining-1e-6));
  // The countdown is the last five seconds of the walk-on and it is never skipped: the match clock,
  // the starting BGM and the "比赛开始" flash are all cued off it.
  if(stage==='countdown')return <Stage className="cer-countdown">
    <SplitClock count={n}/><div className="cd-caption">开赛倒计时　{n}</div>
  </Stage>;
  return <LineupIntro frame={frame} metadata={metadata} standings={standings} images={images} models={models} duration={duration} remaining={remaining} offset={offset} free={free} paused={paused} replay={replay} onCut={onCut} onSkip={onSkip}/>;
}
export function StartFlash(){return <Stage className="cer-start"><div className="start-flash"/><div className="start-text">比赛开始</div></Stage>;}

// ---------------------------------------------------------------- victory
// RMUC 2025 operator guide, printed page 26. Each plate carries its own
// lettering and transparent fire. Keep the two passes outside the wing tips.
const plates={
  red:gameUrl('/assets/rmuc-finish-red.webp'),
  blue:gameUrl('/assets/rmuc-finish-blue.webp'),
  draw:gameUrl('/assets/rmuc-finish-draw.webp'),
};
// Bake the fixed masks before the match. Only opacity and transforms change
// during the clash. Keep the CSS version available while images are loading.
type Pass='trail'|'plate'|'surge';
const layers=new Map<string,string>();
async function bakeVerdict(image:HTMLImageElement,url:string,pass:Pass){
  const canvas=document.createElement('canvas'),trail=pass==='trail';
  const w=canvas.width=trail?1344:1920,h=canvas.height=trail?346:1080;
  const ctx=canvas.getContext('2d',{willReadFrequently:true});
  if(!ctx)return;
  if(trail){
    ctx.filter='brightness(1.65)';
    ctx.drawImage(image,0,-1.06*h,4*w,3.5*h);
    ctx.filter='none';
  }else ctx.drawImage(image,0,0,w,h);
  ctx.globalCompositeOperation='destination-in';
  function mask(g:CanvasGradient,stops:number[]){
    stops.forEach((at,i)=>g.addColorStop(at,i===0||i===stops.length-1?'transparent':'black'));
    ctx!.fillStyle=g;
    ctx!.fillRect(0,0,1,1);
  }
  ctx.scale(w,h);
  if(pass==='plate'){
    mask(ctx.createLinearGradient(0,0,1,0),[0,.08,.92,1]);
    mask(ctx.createLinearGradient(0,0,0,1),[0,.08,.92,1]);
  }else{
    if(trail)mask(ctx.createLinearGradient(0,0,1,0),[0,.1,.92,1]);
    const x=trail?.6:.5;
    const rx=trail?.72:.5,ry=trail?.48:.63;
    ctx.scale(rx,ry);
    const g=ctx.createRadialGradient(x/rx,.5/ry,0,x/rx,.5/ry,1);
    g.addColorStop(trail?.22:.51,trail?'black':'transparent');
    if(!trail)g.addColorStop(.66,'black');
    g.addColorStop(trail?1:.86,'transparent');
    ctx.fillStyle=g;
    ctx.fillRect(0,0,1/rx,1/ry);
  }
  const blob=await new Promise<Blob|null>(resolve=>canvas.toBlob(resolve));
  if(!blob)return;
  const src=URL.createObjectURL(blob),ready=new Image();
  ready.src=src;
  try{await ready.decode();layers.set(url+pass,src);}
  catch{URL.revokeObjectURL(src);}
}
let started=false;
export function preloadVerdicts(){
  if(started)return;
  started=true;
  for(const url of Object.values(plates)){
    const image=new Image();
    image.fetchPriority='low';
    image.src=url;
    void image.decode().then(async()=>{
      const passes:Pass[]=url===plates.draw?['plate']:['trail','plate','surge'];
      for(const pass of passes)await bakeVerdict(image,url,pass);
    }).catch(()=>{});
  }
}

function WinnerCrest({team}:{team:TeamId|null}){
  const plate=plates[team||'draw'];
  const trail=(side:TeamId)=>{
    const src=layers.get(plates[side]+'trail');
    return <div className={'vic-trail'+(side==='blue'?' reverse':'')+(src?' baked':'')}>
      <img decoding="async" src={src||plates[side]} alt=""/>
    </div>;
  };
  const face=(pass:Pass)=>{
    const src=layers.get(plate+pass);
    return <img className={'vic-'+pass+(src?' baked':'')} decoding="async" src={src||plate} alt=""/>;
  };
  return <div className="vic-clash" aria-hidden>
    <div className="vic-frame">
      {team&&<>{trail('red')}{trail('blue')}{face('surge')}</>}
      {face('plate')}
    </div>
  </div>;
}
export function Victory({frame,metadata,image,onNext}:{frame:Frame;metadata:Metadata|null;image?:string;onNext:()=>void}){
  const w=frame.winner,title=w?`${TEAM_LABEL[w]}胜利`:'双方平局';
  const {headline,detail}=verdict(frame);
  return <Stage className={`cer-victory ${w||'draw'}`} minHeight={960}>
    <WinnerCrest team={w}/>
    <div className="vic-poster">
      <div className="vic-shade"/>
      <div className="vic-banner" aria-hidden><i/><i/><i/></div>
      {w&&<div className="vic-machine">{image&&<img src={image} alt=""/>}</div>}
      <div className="vic-copy" role="status">
        <div className="vic-team">{w?<><TeamCrest team={w} size={86}/><b>{teamName(metadata,w)}</b></>:
          <><TeamCrest team="red" size={78}/><TeamCrest team="blue" size={78}/></>}</div>
        <div className="vic-title"><strong>{title}</strong></div>
        <div className="vic-kicker" aria-hidden>{w?'VICTORY':'DRAW'}</div>
        <div className="vic-reason">
          <div>{headline===title?detail:headline}</div>
          <ControlScore frame={frame}/>
        </div>
      </div>
      <div className="vic-glint" aria-hidden/>
      <button className="vic-next" onClick={onNext}>查看数据　›</button>
    </div>
  </Stage>;
}

// ---------------------------------------------------------------- results
function Diverge({label,red,blue,format=fmt}:{label:string;red?:number|null;blue?:number|null;format?:(n:number)=>string}){
  const total=red!=null&&blue!=null?red+blue:0;
  const width=(v?:number|null)=>total?(v??0)/total*50+'%':'0%';
  return <div className="res-row"><b className="red">{red==null?'—':format(red)}</b><div className="res-bar"><span>{label}</span><div><i className="red" style={{width:width(red)}}/><i className="blue" style={{width:width(blue)}}/></div></div><b className="blue">{blue==null?'—':format(blue)}</b></div>;
}
function Tile({icon,value,label}:{icon:string;value:string;label:string}){return <div className="res-tile"><span>{icon}</span><b>{value}</b><small>{label}</small></div>;}

export function Results({frame,metadata,stats,images,onNext,onClose,auto,paused=false,closeLabel='继续查看战场',explanation}:{paused?:boolean;frame:Frame;metadata:Metadata|null;stats:MatchStats;images:Record<string,string>;onNext:()=>void;onClose:()=>void;auto:boolean;closeLabel?:string;explanation?:string}){
  const league=isLeague(frame);
  const health=(team:TeamId)=>Math.ceil(frame.robots.reduce((n,r)=>r.team===team?n+Math.max(0,r.hp):n,0));
  const v=verdict(frame),w=frame.winner,hero=(t:TeamId)=>frame.robots.find(r=>r.team===t&&r.role==='hero')||frame.robots.find(r=>r.team===t);
  const [left,setLeft]=useState(auto?10:0);
  useEffect(()=>{if(!auto||paused)return;const id=window.setInterval(()=>setLeft(n=>Math.max(0,n-1)),1000);return()=>window.clearInterval(id);},[auto,paused]);
  useEffect(()=>{if(auto&&left===0)onNext();},[auto,left,onNext]);
  const dmg=(t:TeamId)=>(frame.teams[t] as {attack_damage?:number}).attack_damage??frame.teams[t].score,maxAssembly=(t:TeamId)=>{const a=stats.teams[t].assemblies.map((n,i)=>n?i+1:0);return Math.max(0,...a);};
  return <Stage className="cer-results" minHeight={920}>
    <Sweep/>
    <div className="res-bg red"/><div className="res-bg blue"/>
    {TEAMS.map(t=>{const r=hero(t),img=r&&images[`${r.model_asset}|${t}|showcase`];return img?<img key={t} className={`res-robot ${t}`} src={img} alt=""/>:null;})}
    <div className="res-layout">
      <header className="res-head">{TEAMS.map(t=>{
        const subtitle=metadata?MODE_LABELS[metadata.teams[t].mode]:'';
        return <div key={t} className={`res-team ${t}`}>{w===t&&<span className="res-win">WIN</span>}<div><h2>{teamName(metadata,t)}</h2>{subtitle&&<small>{subtitle}</small>}</div><TeamCrest team={t} size={112}/></div>})}
        <div className="res-score"><b className="red">{w==='red'?1:0}</b><span>VS</span><b className="blue">{w==='blue'?1:0}</b></div></header>
      <section className="res-verdict"><h3>胜利判定条件</h3>
        <div className="res-structures">{league?TEAMS.map(t=><div key={t} className={'res-struct '+t}>
          <div className="res-base"><small>剩余控制度</small><b>{formatControl(frame.teams[t].control)}</b>
            <i style={{width:(frame.teams[t].control??0)/6+'%'}}/></div>
        </div>):TEAMS.map(t=>{const b=frame.bases[t],o=frame.outposts?.[t];return <div key={t} className={`res-struct ${t}`}>
          <div className="res-outpost"><small>前哨站</small><b>{o?Math.ceil(Math.max(0,o.hp)):'—'}</b><i style={{width:`${o?Math.max(0,o.hp)/o.max_hp*100:0}%`}}/></div>
          <div className="res-base"><small>基地</small><b>{Math.ceil(Math.max(0,b.hp))}</b><i style={{width:`${Math.max(0,b.hp)/b.max_hp*100}%`}}/></div></div>;})}
          <div className="res-reason"><b>{v.headline}</b><span>{v.detail}</span></div></div>
      </section>
      <section className="res-detail"><h3>详细数据{explanation&&<span className="guide-reading">{explanation}</span>}</h3>
        {frameSeason(frame)==='2027'&&<Diverge label={league?'剩余控制度':'累计控制度'} red={frame.teams.red.control} blue={frame.teams.blue.control} format={formatControl}/>}
        {league?<Diverge label="总剩余血量" red={health('red')} blue={health('blue')}/>:<Diverge label="经济总量" red={stats.teams.red.economy} blue={stats.teams.blue.economy}/>}
        <Diverge label="总伤害量" red={dmg('red')} blue={dmg('blue')}/>
        <Diverge label="击杀对手" red={frame.teams.red.kills} blue={frame.teams.blue.kills}/>
        <div className="res-row"><b className="red">{stats.teams.red.shots42}/{stats.teams.red.shots17}</b><div className="res-bar"><span>大/小弹丸数</span><div><i className="red" style={{width:`${(stats.teams.red.shots42*10+stats.teams.red.shots17)/Math.max(1,stats.teams.red.shots42*10+stats.teams.red.shots17+stats.teams.blue.shots42*10+stats.teams.blue.shots17)*50}%`}}/><i className="blue" style={{width:`${(stats.teams.blue.shots42*10+stats.teams.blue.shots17)/Math.max(1,stats.teams.red.shots42*10+stats.teams.red.shots17+stats.teams.blue.shots42*10+stats.teams.blue.shots17)*50}%`}}/></div></div><b className="blue">{stats.teams.blue.shots42}/{stats.teams.blue.shots17}</b></div>
      </section>
      {TEAMS.map(t=>{const s=stats.teams[t];return <aside key={t} className={`res-tiles ${t}`}>
        {league?<><Tile icon="⚑" value={fmt(frame.teams[t].captured_seconds)+' s'} label="累计控制时长"/>
          <Tile icon="◎" value={fmt(frame.teams[t].resources)} label="剩余金币"/></>:<><Tile icon="✷" value={`大×${s.runes.large} 小×${s.runes.small}`} label="能量机关"/><Tile icon="⚙" value={maxAssembly(t)?`Lv.${maxAssembly(t)}`:'—'} label="最高装配"/>
        <Tile icon="▲" value={`Lv.${s.levelMax}`} label="最高等级"/><Tile icon="◆" value={`×${stats.teams[t==='red'?'blue':'red'].outpostsLost}`} label="击毁前哨站"/></>}</aside>;})}
      <footer className="res-actions"><button onClick={onNext}>查看对局高光{left>0?` · ${left}s`:''}</button><button onClick={onClose}>{closeLabel}</button></footer>
    </div>
  </Stage>;
}

// ---------------------------------------------------------------- highlights
// The reel is played back from the match's own replay file, so what a viewer sees is the real
// engagement — the same frame stream the broadcast used — with a broadcast-style lower third on top.
export function HighlightHud({clips,index,frame,strip,onDone}:{clips:HighlightClip[];index:number;frame:Frame;strip:RefObject<HTMLDivElement|null>;onDone:()=>void}){
  const clip=clips[index];
  const star=clipStar(clip,frame.robots);
  const rival=frame.robots.find(r=>r.id===clip.rival);
  const team=star?.team??clip.team;
  const holder=clip.subject==='outpost'&&clip.rivalTeam?outpostHolder(frame,clip.rivalTeam):null;
  const receiver=rival?`${TEAM_LABEL[rival.team]} ${rival.slot} 号`:
    holder&&holder!==clip.rivalTeam?`${TEAM_LABEL[holder]}占领的${TEAM_LABEL[clip.rivalTeam!]}前哨站`:
    clip.rivalTeam&&clip.subject?`${TEAM_LABEL[clip.rivalTeam]}${clip.subject==='base'?'基地':'前哨站'}`:null;
  const source=star?`${TEAM_LABEL[star.team]} ${star.slot} 号${clip.drone?'无人机':robotName(star)}`:team?TEAM_LABEL[team]:'';
  return <div className={`hl-hud ${team??''}`} ref={strip} aria-live="polite">
    <div className="reel-tag"><b>HIGHLIGHTS</b><span>{String(index+1).padStart(2,'0')} / {String(clips.length).padStart(2,'0')}</span>
      <time>{clipClock(clip.time)}</time></div>
    <div className="reel-caption" title={clip.caption}>
      <div><strong>{clip.title}</strong>
        {clip.kind!=='objective'&&clip.kind!=='structure'&&clip.kind!=='damage'&&<b>{clip.victims.length?
          `击毁 ${clip.victims.length}`:`伤害 ${Math.round(clip.damage)}`}</b>}</div>
      <small>{source}{source&&receiver&&<i>›</i>}{receiver}</small>
      <div className="reel-track"><i/></div>
    </div>
    <button className="hl-hud-skip" onClick={onDone}>跳过高光</button>
  </div>;
}

// Fallback when the server kept no replay file for the match: the same beats as full-frame cards.
export function Highlights({clips,frame,metadata,images,onDone}:{clips:HighlightClip[];frame:Frame;metadata:Metadata|null;images:Record<string,string>;onDone:()=>void}){
  const [index,setIndex]=useState(0),[elapsed,setElapsed]=useState(0);
  const total=Math.max(1,clips.length),clip=clips[Math.min(index,clips.length-1)];
  const star=clip?clipStar(clip,frame.robots):null;
  const image=star?images[`${star.model_asset}|${star.team}|showcase`]:undefined;
  // One beat per clip, then hand the field back. The last clip ends the reel on its own.
  useEffect(()=>{
    if(!clip)return;
    setElapsed(0);
    const started=performance.now();let frameId=0;
    const tick=()=>{
      const u=Math.min(1,(performance.now()-started)/(HIGHLIGHT_SECONDS*1000));
      setElapsed(u);
      if(u<1){frameId=requestAnimationFrame(tick);}
      else if(index+1<clips.length)setIndex(index+1);
      else onDone();
    };
    frameId=requestAnimationFrame(tick);
    return()=>cancelAnimationFrame(frameId);
  },[clip?.key,index,clips.length,onDone]);
  if(!clip)return <Stage className="cer-highlight empty">
    <div className="hl-tint"/>
    <div className="hl-empty">
      <span className="hl-badge">HIGHLIGHTS</span>
      <h2>本局没有留下可用的高光素材</h2>
      <p>对局太短或没有发生交火：高光从裁判事件里剪，不会凭空补镜头。</p>
    </div>
    <button className="cer-skip" onClick={onDone}>回到战场</button>
  </Stage>;
  const team=star?.team??(frame.winner??'red');
  const victims=clip.victims.map(id=>frame.robots.find(r=>r.id===id)).filter(Boolean) as Robot[];
  const rival=clip.rival?frame.robots.find(r=>r.id===clip.rival)??null:null;
  // Show the unit that took the damage even when it survived; destroyed receivers are already in
  // `victims`, so the same robot is not carded twice.
  const receivers=rival&&!clip.victims.includes(rival.id)?[...victims,rival]:victims;
  return <Stage className={`cer-highlight ${team} ${clip.kind}`}>
    <div className="hl-tint"/><div className="hl-shards">{Array.from({length:14},(_,i)=><i key={i} style={{'--i':i} as CSSProperties}/>)}</div>
    <div key={clip.key} className="hl-cut">
      <div className="hl-flash"/><div className="hl-sweep"/>
      <div className="hl-head">
        <span className="hl-badge">HIGHLIGHTS</span>
        <b>{String(index+1).padStart(2,'0')}<small>/{String(total).padStart(2,'0')}</small></b>
        <span className="hl-clock">{clipClock(clip.time)}</span>
      </div>
      <div className="hl-title"><span>{clip.title}</span><small>{clip.caption}</small></div>
      <div className="hl-star">
        {image?<img src={image} alt=""/>:<span className="hl-ghost"/>}
        <div className="hl-star-id">
          {star&&<><em>{star.slot}</em><div><span>{TEAM_LABEL[star.team]} · {clipRole(clip,frame.robots)}</span><b>{robotName(star)}</b><small>{robotTeam(star)}</small></div></>}
          <div className="hl-metrics">
            <span>{clip.kind==='siege'||clip.kind==='air'?'建筑伤害':clip.kind==='output'?'峰值伤害':'本段伤害'}<b>{Math.round(clip.damage)}</b></span>
            <span>击毁<b>{clip.victims.length}</b></span>
            {(rival||clip.rival||clip.rivalTeam)&&<span>承受方<b>{rival?`${rival.slot} 号`:clip.rival?`${clip.rival.split('-')[1]??''} 号`:`${TEAM_LABEL[clip.rivalTeam!]} 建筑`}</b></span>}
          </div>
        </div>
      </div>
      {receivers.length>0&&<div className="hl-victims">{receivers.map(v=><span key={v.id} className={v.team}>
        {images[`${v.model_asset}|${v.team}`]&&<img src={images[`${v.model_asset}|${v.team}`]} alt=""/>}
        <b>{v.slot}</b><small>{ROLE_NAMES[v.role]} · 承受方</small>
      </span>)}</div>}
    </div>
    <div className="hl-pips">{clips.map((c,i)=><i key={c.key} className={i<index?'done':i===index?'now':''}/>)}</div>
    <div className="hl-progress"><i style={{width:`${elapsed*100}%`}}/></div>
    <button className="cer-skip" onClick={onDone}>跳过高光</button>
  </Stage>;
}

function AwardPortrait({role,character,name}:{role:string;character?:AwardCharacter;name?:string}){
  if(character)return <figure className="award-portrait" aria-label={role+' · '+characterName(character)}>
    <div className="award-art"><CrewArt character={character}/></div>
    <figcaption>{role}<small title={name}>{name||characterName(character)}</small></figcaption>
  </figure>;
  return <figure className="award-portrait" aria-label={role+'肖像占位'}>
    <svg viewBox="0 0 390 680" aria-hidden>
      <path className="award-head" d="M146 202Q122 179 121 135L110 111Q105 90 117 94L114 69Q109 8 189 4Q274 4 268 73L265 94Q280 91 272 117L261 141Q253 185 234 202L239 234 203 285 141 230Z"/>
      <path className="award-shirt" d="M137 221L74 249Q35 261 26 310L2 417 39 430 46 666H345L357 427 388 414 362 307Q354 263 316 248L242 221Q192 264 137 221Z"/>
      <path className="award-piping" d="M19 365 40 291 112 240 55 305ZM367 365 340 294 267 237 323 302ZM252 309l16-28 16 28h-8l-8-15-8 15Z"/>
    </svg>
    <figcaption>{role}</figcaption>
  </figure>;
}

export function MvpCard({mvp,metadata,image,onBack,onClose,closeLabel='回到战场'}:{mvp:Mvp;metadata:Metadata|null;image?:string;onBack:()=>void;onClose:()=>void;closeLabel?:string}){
  const r:Robot=mvp.robot,team=r.team,name=robotTeam(r);
  const crew=awardCrew(metadata,r);
  return <Stage className={`cer-mvp ${team}`} minHeight={1080}>
    <Sweep/><div className="mvp-bg"/><div className="mvp-streak"/>
    <div className="mvp-content">
      <div className="award-crew">
        <AwardPortrait role="操作手" character={crew?.operator} name={crew?.name}/>
        <AwardPortrait role="研发代表" character={crew?.developer}/>
      </div>
      <div className="mvp-word">MVP</div>
      <div className="mvp-team"><TeamCrest team={team} size={244}/><h2>{teamName(metadata,team)}</h2></div>
      <div className="mvp-robot">{image&&<img src={image} alt=""/>}</div>
      <div className="mvp-panel">
        <div className="mvp-id"><em>{r.slot}</em><div><span>{name}</span><b>{r.role==='aerial'?'指挥手':robotName(r)}</b></div></div>
        {mvp.lines.map(l=><div key={l.label} className="mvp-line"><span>{l.label}</span><b>{l.value}{l.unit&&<small>{l.unit}</small>}</b></div>)}
        {mvp.note&&<p>{mvp.note}</p>}
      </div>
      <footer className="res-actions"><button onClick={onBack}>返回数据面板</button><button onClick={onClose}>{closeLabel}</button></footer>
    </div>
  </Stage>;
}
