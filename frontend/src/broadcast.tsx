import {publicNotice,sideNotice} from './matchNotices';
import {levelArt,shownLevel} from './levelArt';
import {markBlades} from './player/Identity';
import {readRadar,type RadarFeed} from './radarIntel';
import {ArmorNotice} from './player/AdaptiveArmor';
import './player/adaptiveArmor.css';
import {runeWindow} from './pilotRune';
import {strategyDisplayName,strategyName} from './strategyIdentity';
import {InputStrip} from './InputStrip';
import {touch} from './mobile/device';
import {memo,useEffect,useLayoutEffect,useMemo,useRef,useState,type ReactNode} from 'react';
import type {ControlPosition,Frame,MatchEvent,Metadata,Robot,TeamId} from './types';
import {MODE_LABELS,PLAYER_TEAM_NAMES,baseProtected,frameSeason,isLeague,outpostHolder,RMUL_MAP} from './types';
import {TEAM_LABEL,TEAMS,other,robotName,type MatchStats} from './matchStats';
import {clock} from './media';
import {ControlScore,teamDamage} from './ControlScore';
import {LeagueHud} from './LeagueHud';
import {KillAnnouncer,KILL_CUES,killKey,type KillCue,type KillAnnouncement as KillCall} from './killAnnouncements';
import {fortressCapture,type FortressCapture} from './fortressAlert';
import {robotBuffs,type BuffChip} from './buffs';
import {BuffChips} from './BuffChips';
import {AgentLogo} from './agentLogos';
import {agentLabel,providerOf,robotAgent,teamAgents,teamEmblem} from './agents';
import './broadcast.css';
import {KillAnnouncement} from './KillAnnouncement';
import {MiniMap,useEnemyGhosts} from './MiniMap';
export {MiniMap} from './MiniMap';

// ---------------------------------------------------------------- director
// Turns frames and events into the transient broadcast call-outs: banners, event cards and the kill feed.
export const KILL_BANNER_MS=3000;
type PublicRow={key:number;stamp:string;text:string;team:TeamId;time:number};
export type Callout={deadline:number;valid?:(f:Frame)=>boolean;cue?:KillCue;ace?:boolean;key:string;kind:'banner'|'toast'|'kill';team:TeamId;at:number;life:number;title:string;detail?:string;chips?:string[];icon?:'assembly'|'rune'|'outpost'|'revive'|'dart'|'radar';robot?:string;killer?:string;victim?:string;tick?:number};
export class BroadcastDirector{
  items:Callout[]=[];private last:Frame|null=null;private seen=new Set<string>();private serial=0;
  // Sides whose fortress capture has already been announced, so a dropped snapshot cannot swallow
  // the call-out: it is keyed on the capture episode, not on the 0 s crossing.
  private captures=new Set<TeamId>();
  // Retain public history independently of the short-lived visual queues.
  history:PublicRow[]=[];
  side:PublicRow[]=[];
  transitions:PublicRow[]=[];
  private age=0;
  private checkFrame?:Frame;
  private stamp?:number;
  private record(text:string,team:TeamId,time:number,f:Frame|null,side=false,derived=false){
    const row={key:this.history.length,stamp:f?clock(f.duration-time).replace(/^0/,''):'',text,team,time};
    this.history.push(row);
    if(derived)this.transitions.push(row);
    if(side)this.side=[...this.side.slice(-2),row];
  }
  private attacks=new Map<TeamId,number>();
  private kills=new KillAnnouncer();
  private pausedAt:number|null=null;
  // Replays and remote spectator snapshots carry their own advancing clock.
  constructor(private readonly clock:'live'|'match'='live'){}
  reset(){this.history=[];this.side=[];this.transitions=[];this.checkFrame=undefined;this.items=[];this.last=null;this.stamp=undefined;this.attacks.clear();this.seen.clear();this.captures.clear();this.kills.reset();this.pausedAt=null;}
  restoreKills(frames:Frame[]){this.kills.restore(frames);this.items=this.items.filter(c=>c.kind!=='kill');}
  pauseKills(paused:boolean,now=performance.now()){
    if(paused){this.pausedAt??=now;return;}
    if(this.pausedAt===null)return;
    for(const c of this.items){c.at+=now-this.pausedAt;c.deadline+=now-this.pausedAt;}
    this.pausedAt=null;
  }
  // The ribbon is public. Prefer the driver's own takedown in a simultaneous trade.
  headline(now:number,fpvId?:string){
    const clock=this.pausedAt??now;
    const active=this.active('kill',clock);
    const latest=active.at(-1);
    // In a same-tick trade, both drivers should see their own takedown.
    const item=fpvId&&latest?.victim===fpvId
      ?active.filter(c=>c.tick===latest.tick&&c.killer===fpvId).at(-1)??latest:latest;
    if(!item)return;
    const elapsed=clock-item.at;
    const follow=item.ace&&elapsed>=KILL_BANNER_MS;
    const age=elapsed-(follow?KILL_BANNER_MS:0);
    if(age>=KILL_BANNER_MS)return;
    return {item,age,cue:follow?'aced' as const:item.cue,remaining:KILL_BANNER_MS-age};
  }
  private push(c:Omit<Callout,'key'|'at'|'life'|'deadline'>,delay=0){
    if(c.valid&&this.checkFrame&&!c.valid(this.checkFrame))return;
    const now=this.pausedAt??this.stamp??performance.now();
    const origin=now-this.age;
    const deadline=origin+4000;
    this.items=this.items.filter(item=>item.at+item.life>now);
    let at=now+delay,life=2000;
    if(c.kind==='kill'){
      life=c.ace?2*KILL_BANNER_MS:5200;
      at=origin;
      if(now>=at+(c.ace?2:1)*KILL_BANNER_MS)return;
      // Never replay a ribbon that was already on screen. Only unseen, still
      // timely messages can follow the kill animation.
      let free=at+(c.ace?2:1)*KILL_BANNER_MS;
      this.items=this.items.filter(item=>{
        if(item.kind!=='banner')return true;
        if(item.at<=now)return false;
        item.at=Math.max(item.at,free);
        if(item.at>item.deadline)return false;
        free=item.at+item.life;
        return true;
      });
    }else{
      for(const item of this.items){
        if(item.kind===c.kind)at=Math.max(at,item.at+item.life);
        if(c.kind==='banner'&&item.kind==='kill')
          at=Math.max(at,item.at+(item.ace?2:1)*KILL_BANNER_MS);
      }
      // No catch-up bursts. A missed slot is still available in the match log.
      if(at>deadline)return;
    }
    this.items.push({...c,key:`${c.kind}-${this.serial++}`,at,life,deadline});
  }
  active(kind:Callout['kind'],now=performance.now()){
    const at=this.pausedAt??now;
    return this.items.filter(c=>c.kind===kind&&at>=c.at&&at<c.at+c.life);
  }
  private prune(f:Frame){
    const now=this.pausedAt??(this.clock==='match'?f.time*1000:performance.now());
    // Remove invalid entries before they can reserve a slot in this batch.
    for(let i=this.items.length-1;i>=0;i--){
      const c=this.items[i];
      if(c.at+c.life<=now||c.valid&&!c.valid(f))this.items.splice(i,1);
    }
  }
  frame(f:Frame,events:MatchEvent[]=[]){
    this.stamp=this.clock==='match'?f.time*1000:undefined;
    this.age=0;
    const last=this.last;this.last=f;this.checkFrame=f;
    // Check the authoritative state before the next paint, even on a frame
    // without events. A closed gate or completed activation invalidates its cue.
    this.prune(f);
    if(isLeague(f)||!last||f.tick<=last.tick||f.status!=='running'&&f.status!=='finished')return;
    for(const team of TEAMS){
      const was=last.outposts?.[team],now=f.outposts?.[team];
      const banner=(text:string,valid?:(frame:Frame)=>boolean,delay=0)=>{
        const title=TEAM_LABEL[team]+text;
        this.record(title,team,f.time,f,false,true);
        this.push({kind:'banner',team,title,valid},delay);
      };
      const gate=f.darts?.[team]?.phase,before=last.darts?.[team]?.phase;
      if(before&&before!==gate){
        if(gate==='open')banner('飞镖闸门已开启',s=>s.darts?.[team]?.phase==='open');
        if(gate==='closing'||before==='open'&&(gate==='cooldown'||gate==='closed'))this.record(TEAM_LABEL[team]+'飞镖闸门关闭',team,f.time,f,true,true);
      }
      if(was&&now&&!was.rotation_stopped&&now.rotation_stopped&&now.hp>0)banner('前哨站装甲已停止旋转',s=>!!s.outposts?.[team]?.rotation_stopped&&s.outposts[team].hp>0);
      if(last.runes?.[team]?.status==='active'&&f.runes?.[team]?.status!=='active')
        banner((last.runes[team].mode==='large'?'大':'小')+'能量机关结束',s=>s.runes?.[team]?.status!=='active');
      if(was&&now&&was.hp>0&&now.hp<=0&&!events.some(e=>e.type==='outpost_destroyed'&&e.team===team))banner('前哨站被摧毁',s=>s.outposts[team].hp<=0);
      if(f.bases[team].hp>0&&baseProtected(last,team)&&!baseProtected(f,team))banner('基地无敌解除',s=>!baseProtected(s,team)&&s.bases[team].hp>0);
      if(!last.bases[team].armor_open&&f.bases[team].armor_open&&!events.some(e=>e.type==='base_armor_opened'&&e.team===team))banner('基地护甲打开',s=>!!s.bases[team].armor_open);
      // The enemy stepping onto this side's fortress card: same centre banner as a destroyed
      // outpost, so the defender is told at once that the base armor countdown has started.
      const capture=fortressCapture(f,team);
      if(!capture)this.captures.delete(team);
      else if(capture.hold>0&&!this.captures.has(team)){
        this.captures.add(team);
        banner('堡垒正在被占领',s=>!s.bases[team].armor_open&&!!fortressCapture(s,team));
      }
      const cap=(t:Frame,k:TeamId)=>(t.teams[k] as {level_cap?:number}).level_cap||0;
      if(cap(f,team)>cap(last,team)&&cap(last,team)>0){
        const level=cap(f,team);
        banner('等级上限提高至'+level,s=>cap(s,team)===level,600);
      }
    }
    if(last.remaining>60&&f.remaining<=60){
      const title='比赛剩余 1 分钟';
      this.record(title,'red',f.time,f,false,true);
      this.push({kind:'banner',team:'red',title});
    }
  }
  events(list:MatchEvent[],frame:Frame|null,recorded?:KillCall[]){
    this.transitions=[];
    this.checkFrame=frame??undefined;
    if(frame&&list.length)this.prune(frame);
    const announcements=recorded??(frame?this.kills.advance(frame,list):[]);
    for(const e of list){
      if(e.type==='shot'||e.type==='hit'||e.type==='impact'||e.type==='collision')continue;
      const key=e.id||JSON.stringify([e.tick,e.type,e.team,e.robot,e.target,e.fired,e.target_team,e.position]);if(this.seen.has(key))continue;this.seen.add(key);
      const time=e.time??(frame?.dt&&Number.isFinite(e.tick)?e.tick*frame.dt:frame?.time??0);
      this.stamp=this.clock==='match'&&frame?frame.time*1000:undefined;
      this.age=Math.max(0,((frame?.time??time)-time)*1000);
      const title=publicNotice(e,frame);
      const side=e.team??frame?.robots.find(r=>r.id===e.robot)?.team??e.winner??'red';
      const logOnly=sideNotice(e);
      if(title)this.record(title,side,time,frame,logOnly);
      if(logOnly)continue;
      const team=e.team as TeamId|undefined,payload=e as MatchEvent&Record<string,number|string|boolean|undefined>;
      if(e.type==='destroy'&&e.robot){
        const victim=frame?.robots.find(r=>r.id===e.robot),killer=frame?.robots.find(r=>r.id===e.killer);
        const team=killer?.team??(victim?other(victim.team):e.killer?.startsWith('red')?'red':'blue');
        const cues=announcements.filter(c=>c.key===killKey(e)+':'+c.cue);
        const cue=cues[0]?.cue,ace=cues.length>1&&cues.some(c=>c.cue==='aced');
        this.push({kind:'kill',team,tick:e.tick,title:'摧毁',killer:e.killer,victim:e.robot,cue,ace});
      }
      else if(e.type==='base_hit'&&e.target_team&&(e.damage??0)>0){
        const side=e.target_team,t=e.time??frame?.time??0;
        if(t-(this.attacks.get(side)??-Infinity)>=5){
          this.attacks.set(side,t);
          const text=TEAM_LABEL[side]+'基地正在被攻击';
          this.record(text,side,t,frame,false,true);
          this.push({kind:'banner',team:side,title:text,valid:s=>s.bases?.[side]?.hp!==0});
        }
      }
      else if(e.type==='respawn'&&e.robot&&e.instant){const side=team||(e.robot.startsWith('red-')?'red':'blue');this.push({kind:'toast',team:side,robot:e.robot,valid:s=>s.robots.find(r=>r.id===e.robot)?.alive!==false,icon:'revive',title:`${TEAM_LABEL[side]} ${e.robot.split('-')[1]}号满血复活`,chips:[`花费 ${e.cost??'—'} 金币`,'3秒无敌']});}
      else if(e.type==='assembly_success'&&team){const d=Number(payload.difficulty)||1,cap=(frame?.teams[team] as {level_cap?:number}|undefined)?.level_cap;
        this.push({kind:'toast',team,icon:'assembly',title:`${TEAM_LABEL[team]}${frameSeason(frame)==='2027'?'重装':'工程'}成功装配 ${d} 级难度`,chips:[`+${Math.round(Number(payload.income_per_10s)||0)}/10s`,...(d>=3?[`防御 +${d===4?50:25}%`]:[]),...(cap?[`Lv.MAX ${cap}`]:[])]});}
      else if(e.type==='rune_activated'&&team){const large=payload.mode==='large',attack=Number(payload.attack)||1,defense=Number(payload.defense)||0,cooling=Number(payload.cooling)||1;
        this.push({kind:'toast',team,icon:'rune',valid:s=>!s.runes?.[team]||s.runes[team].status==='active',title:`${TEAM_LABEL[team]}成功激活${large?'大':'小'}能量机关！`,chips:[...(large&&e.hit_count&&e.ring_sum?[`${e.hit_count} 臂 · 均环 ${(e.ring_sum/e.hit_count).toFixed(1)}`]:[]),...(attack>1?[`攻击 ×${attack}`]:[]),...(defense>0?[`防御 +${Math.round(defense*100)}%`]:[]),...(cooling>1?[`冷却 ×${cooling}`]:[]),`${Math.round(Number(payload.duration)||0)}s`]});}
      else if(e.type==='rune_start'&&team)this.push({kind:'banner',team,valid:s=>!s.runes?.[team]||s.runes[team].status==='activating',title:`${TEAM_LABEL[team]}${payload.mode==='large'?'大':'小'}能量机关正在激活`});
      else if(e.type==='outpost_rebuilt'&&team)this.push({kind:'toast',team,icon:'outpost',valid:s=>s.outposts?.[team]?.hp!==0,title:`${TEAM_LABEL[team]}前哨站重建成功`,chips:[`血量 ${Math.round(Number(payload.hp)||750)}`,'基地恢复无敌']});
      else {
        if(!title)continue;
        if(e.type==='dart_hit'||e.type==='radar_double'){
          const chips:string[]=[];
          if(e.damage!=null)chips.push('伤害 '+Math.round(e.damage));
          if(e.blind_s!=null)chips.push('图传中断 '+e.blind_s+' s');
          if(e.until!=null&&e.time!=null)chips.push(Math.ceil(e.until-e.time)+' s');
          this.push({kind:'toast',team:side,valid:e.until==null?undefined:s=>s.time<e.until!,icon:e.type==='dart_hit'?'dart':'radar',title,chips});
        }else{
          const valid=(s:Frame)=>{
            if(e.type==='control_changed'&&e.position&&s.positions){
              const p=s.positions[e.position];
              return p?.controller===side&&p.control===e.control;
            }
            if(e.type==='base_armor_opened')return s.bases?.[side]?.armor_open!==false;
            if(e.type==='outpost_destroyed')return !(s.outposts?.[side]?.hp>0);
            if(e.type==='rune_timeout')return !['active','activating'].includes(s.runes?.[side]?.status);
            return true;
          };
          this.push({kind:'banner',team:side,title,valid});
        }
      }
    }
    // State-only transitions follow the ordered events that caused them.
    if(frame&&this.last!==frame)this.frame(frame,list);
    if(this.seen.size>8000)this.seen=new Set([...this.seen].slice(-4000));
    return frame?announcements.filter(call=>call.at==null||frame.time-call.at<KILL_BANNER_MS/1000):announcements;
  }
}

// ---------------------------------------------------------------- scaling stage
// Lays the overlay out on a 1920-wide broadcast canvas and scales it into the viewport; narrow viewports get the compact variant.
// A minimum design height lets results fit short, wide windows without cropping the background.
export function Stage({children,className='',compactable=false,minHeight=0}:{children:ReactNode;className?:string;compactable?:boolean;minHeight?:number}){
  const host=useRef<HTMLDivElement>(null),[box,setBox]=useState({w:1920,h:1080,s:1,compact:false});
  useLayoutEffect(()=>{
    const el=host.current?.parentElement;
    if(!el)return;
    const fit=()=>{
      const w=el.clientWidth,h=el.clientHeight;
      if(!w||!h)return;
      const compact=compactable&&w<1180,design=compact?1400:1920;
      const s=minHeight?Math.min(w/design,h/minHeight):w/design;
      setBox({w:w/s,h:h/s,s,compact});
    };
    fit();
    const ro=new ResizeObserver(fit);
    ro.observe(el);
    return()=>ro.disconnect();
  },[compactable,minHeight]);
  return <div ref={host} className={`bc-stage ${box.compact?'compact':''} ${className}`} style={{'--stage-height':box.h+'px','--stage-scale':box.s,'--frag-scale':Math.min(box.w/1920,box.h/940),width:box.w,height:box.h,transform:`scale(${box.s})`} as React.CSSProperties}>{children}</div>;
}

// ---------------------------------------------------------------- pieces
const pct=(v:number,max:number)=>max>0?Math.max(0,Math.min(100,v/max*100)):0;
// The fill gradients only vary vertically. Scale the desktop bars from
// their fixed edge so a hit doesn't cause layout at display refresh rate.
const healthFill=(percent:number)=>touch?{width:percent+'%'}:{transform:`scaleX(${percent/100})`};
// Circular capture readout under the base bar: the ring fills with the running hold and a hexagon
// (the fortress plateau's own outline) sits in the middle.
const FORTRESS_RING_R=11,FORTRESS_RING_C=2*Math.PI*FORTRESS_RING_R;
function FortressRing({capture,team}:{capture:FortressCapture;team:TeamId}){
  return <span className={`bc-fortress ${capture.attacker}`} data-fortress-capture={team} data-hold={capture.hold.toFixed(2)}
    role="progressbar" aria-label={`${TEAM_LABEL[team]}堡垒正在被占领`} aria-valuemin={0} aria-valuemax={capture.holdSeconds} aria-valuenow={Math.round(capture.hold*100)/100}>
    <svg viewBox="0 0 28 28" width="26" height="26" aria-hidden>
      <circle className="bc-fortress-track" cx="14" cy="14" r={FORTRESS_RING_R}/>
      <circle className="bc-fortress-arc" cx="14" cy="14" r={FORTRESS_RING_R} strokeDasharray={FORTRESS_RING_C} strokeDashoffset={FORTRESS_RING_C*(1-capture.progress)}/>
      <polygon className="bc-fortress-hex" points="14,7.6 19.5,10.8 19.5,17.2 14,20.4 8.5,17.2 8.5,10.8"/>
    </svg>
    <b>{capture.remaining.toFixed(1)}<small>s</small></b>
  </span>;
}
export const teamName=(m:Metadata|null,team:TeamId)=>m?.driver?PLAYER_TEAM_NAMES[team]:strategyDisplayName(m?.teams[team])||(team==='red'?'红方':'蓝方');
export function TeamCrest({team,size}:{team:TeamId;size:number}){
  return <svg className={`bc-emblem ${team}`} width={size} height={size} viewBox="132 48 536 536" role="img" aria-label={`ARTINX ${team==='red'?'A':'B'}`}>
    <path fill={team==='red'?'#b51f32':'#125cbe'} d="M400 50 631 183 631 450 400 583 170 450 170 183Z"/>
    <path fill="white" d={markBlades}/>
    <path fill="white" fillRule="evenodd" d={team==='red'
      ?'M317 393 377 237H423L483 393H440L429 360H371L360 393ZM382 328H418L400 275Z'
      :'M337 238H407Q463 238 463 278Q463 303 441 312Q470 320 470 349Q470 394 411 394H337ZM377 269V300H404Q423 300 423 284Q423 269 404 269ZM377 330V363H409Q429 363 429 346Q429 330 409 330Z'}/>
  </svg>;
}
function LevelBadge({level}:{level:number}){
  return <svg className="bc-chev" viewBox="0 0 32 32" role="img" aria-label={`等级 ${level}`}>
    <title>{`Lv.${level}`}</title>
    {levelArt[level].map(({d,fill},i)=><path key={i} d={d} fill={fill}/>)}
  </svg>;
}

// Keep the ten card tracks and their SVG buffs stable while the chassis move.
const hpNotches=Array.from({length:4},(_,k)=><s key={k} style={{left:`${(k+1)*20}%`}}/>);
const CardReadout=memo(function CardReadout({slot,label,level,exposure,hp,hidden,reported,ammo,stars,flying,posture,support}:{
  slot:number;label:string|number;level?:number;exposure:number;hp:number;hidden:boolean;reported:boolean;
  ammo?:number;stars?:number;flying?:string;posture?:string;support?:boolean;
}){
  return <>
    <span className="bc-card-id"><em>{slot}</em><span>{label}</span>{!!level&&<LevelBadge level={level}/>}</span>
    {!!exposure&&<span className="bc-exposure">易伤 {Math.round(exposure*100)}%</span>}
    <span className={`bc-card-hp${hidden?' muted':''}`} title={hidden?(reported?'雷达回传生命值与允许发弹量':'未收到雷达数据'):undefined}><i style={healthFill(hidden?100:hp)}/>{hpNotches}</span>
    <span className={`bc-card-meta${hidden?' muted':''}`}>
      {stars!==undefined?<span className="bc-stars">{[0,1,2,3].map(k=><i key={k} className={stars&(1<<k)?'on':''}>★</i>)}</span>
        :flying?<span>✈ {flying}</span>:<span>≡ {ammo??'—'}</span>}
      {support!==undefined&&<small>{support?'空中支援':'待命'}</small>}
      {posture&&<small>{posture}</small>}
    </span>
  </>;
});
const sameBuffs=(a:BuffChip[],b:BuffChip[])=>a.length===b.length&&a.every((v,i)=>
  v.kind===b[i].kind&&v.text===b[i].text&&v.title===b[i].title);
const CardBuffs=memo(function CardBuffs({chips}:{chips:BuffChip[]}){
  return <BuffChips chips={chips} size={9} className="bc-card-buffs"/>;
},({chips:a},{chips:b})=>sameBuffs(a,b));

const CardArt=memo(function CardArt({image,mode,respawn}:{image?:string;mode?:string;respawn?:number}){
  return <span className="bc-card-art">{image?<img src={image} alt=""/>:<span className="bc-card-ph"/>}
    {mode&&<i className="bc-mode">{mode}</i>}{respawn!==undefined&&<b className="bc-respawn">{respawn}%</b>}
  </span>;
});

// A driver may see a radio report, never an enemy's private level or HP capacity.
function RobotCard({r,droneHP,image,selected,onSelect,assemblies,metadata,hidden=false,player=false,buffs,radar,pinned,operator,compact}:{compact:boolean;operator:boolean;r:Robot;droneHP?:number;image?:string;selected:boolean;onSelect:(id:string)=>void;assemblies:number[];metadata:Metadata|null;hidden?:boolean;player?:boolean;buffs:BuffChip[];radar?:RadarFeed;pinned?:boolean}){
  const intel=hidden?radar?.contact(r.id,r.slot):undefined;
  const exposure=hidden?radar?.exposure(r.id):0;
  const agent=useMemo(()=>robotAgent(metadata,r.team,r.slot),[metadata,r.team,r.slot]);
  const badge=useMemo(()=>compact?null:player?<span className="bc-card-agent pilot" title="玩家操控 P1">P1</span>
    :agent&&<span className="bc-card-agent" title={`${agentLabel(agent)}${agent.strategy?` · ${strategyName(agent.strategy)}`:''}`}><AgentLogo provider={providerOf(agent)} size={20}/></span>,
    [compact,player,agent]);
  const air=r.role==='aerial',fleet=hidden?undefined:r.drones,dead=!air&&(hidden?intel?.state==='down':!r.alive),hp=hidden?0:air?(fleet?pct(fleet.reduce((sum,d)=>sum+Math.max(0,d.integrity),0),fleet.length*(droneHP??Math.max(1,...fleet.map(d=>d.integrity),3))):r.support_active?100:0):pct(r.hp,r.max_hp),respawn=!hidden&&r.respawn_required>0?Math.floor(Math.min(1,r.respawn_progress/r.respawn_required)*100):0;
  return <button className={`bc-card ${r.team} ${pinned&&intel?.point?'bc-pinned':''} ${dead?'dead':''} ${selected?'selected':''} ${player?'player':''}`} onClick={()=>onSelect(r.id)} aria-label={`${TEAM_LABEL[r.team]}${r.slot}号${robotName(r)}${player?' · 玩家操控':agent?` · 策略来自 ${agentLabel(agent)}`:''}`}>
    {/* A chassis the player is driving publishes itself instead of the strategy that is no longer
        steering it: the badge above the card reads P1 rather than an agent logo. */}
    {badge}
    {!compact&&<CardArt image={image} mode={r.role==='hero'?((r as Robot&{profile?:string}).profile==='melee'?'近':'远'):undefined}
      respawn={dead&&!hidden?respawn:undefined}/>}
    {intel&&!operator&&<span className="bc-card-meta bc-intel"><span>♥ {Math.ceil(intel.hp)}</span><span>≡ {intel.ammo??'—'}</span></span>}
    <CardReadout slot={r.slot} hp={hp} hidden={hidden} reported={!!intel} exposure={exposure||0}
      label={operator?(hidden?(intel?Math.ceil(intel.hp):'—'):air?'机库':dead?'阵亡':Math.ceil(r.hp)):air&&player?'指挥手':air&&metadata?.driver?'空中':robotName(r)}
      level={!hidden&&(!operator||r.role==='heavy')&&metadata?.map!==RMUL_MAP?shownLevel(r,metadata?.season??frameSeason({court:{name:metadata?.map??''}})):undefined} ammo={hidden?intel?.ammo??undefined:r.ammo}
      stars={metadata?.map!==RMUL_MAP&&!hidden&&(r.role==='engineer'||r.role==='heavy'&&r.launcher!=='installed'&&r.launcher!=='fitted')
        ?assemblies.reduce((mask,n,i)=>n?mask|(1<<i):mask,0):undefined}
      flying={fleet?fleet.filter(d=>d.state==='flying').length+'/'+fleet.filter(d=>d.state!=='disabled').length:undefined}
      support={!hidden&&air&&!fleet?!!r.support_active:undefined}
      posture={!hidden&&r.role==='sentry'&&r.posture?({attack:'进攻',defense:'防御',move:'移动'} as const)[r.posture]+(r.posture_enhanced?'·强化':''):undefined}/>
    {/* Buffs wrap below the readout in spectator mode. */}
    {!hidden&&buffs.length>0&&<CardBuffs chips={buffs}/>}
  </button>;
}

// Ignore motion-only updates for broadcast cards. A pilot's enemy cards
// read a separate radar feed so those always take the normal update path.
type CardProps=Parameters<typeof RobotCard>[0];
function sameCard(a:CardProps,b:CardProps){
  if(a.operator||b.operator||a.hidden||b.hidden||a.compact!==b.compact||a.player!==b.player||
    a.selected!==b.selected||a.image!==b.image||a.metadata!==b.metadata||a.onSelect!==b.onSelect||
    a.droneHP!==b.droneHP||!sameBuffs(a.buffs,b.buffs))return false;
  const r=a.r as Robot&{profile?:string},s=b.r as Robot&{profile?:string};
  if(r.id!==s.id||r.slot!==s.slot||r.role!==s.role||r.team!==s.team||r.profile!==s.profile||
    r.alive!==s.alive||r.hp!==s.hp||r.max_hp!==s.max_hp||r.level!==s.level||r.ammo!==s.ammo||
    r.launcher!==s.launcher||r.posture!==s.posture||r.posture_enhanced!==s.posture_enhanced||
    r.support_active!==s.support_active||r.respawn_required!==s.respawn_required||
    r.respawn_progress!==s.respawn_progress)return false;
  if((r.role==='heavy'||r.role==='engineer')&&(a.assemblies.length!==b.assemblies.length||
    a.assemblies.some((n,i)=>n!==b.assemblies[i])))return false;
  const old=r.drones,next=s.drones;
  return old===next||!!old&&!!next&&old.length===next.length&&old.every((d,i)=>
    d.state===next[i].state&&d.integrity===next[i].integrity);
}
const BroadcastCard=memo(RobotCard,sameCard);

function Tickers({frame,team}:{frame:Frame;team:TeamId}){
  const s=frame.runes?.[team],rows:{icon:string;text:string;time:number;precise?:boolean}[]=[];
  if(s?.status==='active'&&(s.active_until??0)>frame.time){const t=(s.active_until||0)-frame.time;rows.push(s.mode==='large'?{icon:'✷',text:`攻击×${s.attack||1}，防御+${Math.round((s.defense||0)*100)}%，热量冷却×${s.cooling||1}`,time:t}:{icon:'✷',text:'全队获得防御加成 +25%',time:t});}
  if(s?.status==='activating'){
    const {switching,pair,left}=runeWindow(s,frame.time);
    const text=s.mode==='large'?`大能量机关 · ${s.rounds+Number(pair)}/5 组${pair?' · 补射':''}`:`小能量机关 · ${s.hit_count}/5 臂`;
    rows.push({icon:'◎',text:switching?text+' · 换靶':text,time:left,precise:true});
  }
  const op=frame.outposts?.[team];if(op&&op.hp<=0&&op.rebuild)rows.push({icon:'⚒',text:'前哨站重建中',time:Math.max(0,(op.rebuild.required||0)-(op.rebuild.elapsed||0))});
  return <div className={`bc-tickers ${team}`}>{rows.map((r,i)=><div key={i} className="bc-ticker" data-team-label={TEAM_LABEL[team]}><span className="bc-ticker-icon">{r.icon}</span><span>{r.text}</span><b>{r.precise?r.time.toFixed(1):Math.ceil(r.time)}s</b></div>)}</div>;
}


function ToastIcon({kind}:{kind?:Callout['icon']}){
  if(kind==='dart')return <svg viewBox="0 0 48 48"><path d="M4 44L17 16 23 18 36 3 45 12 30 25 32 31Z"/><path d="M5 26L8 12 18 8ZM23 43L40 30 36 40Z"/></svg>;
  if(kind==='radar')return <svg viewBox="0 0 48 48"><circle cx="24" cy="24" r="16" fill="none" stroke="currentColor" strokeWidth="3"/><path d="M22 2h4v12h-4zM22 34h4v12h-4zM2 22h12v4H2zM34 22h12v4H34z"/><circle cx="24" cy="24" r="5"/></svg>;
  if(kind==='revive')return <svg viewBox="-50 -50 100 100"><path d="M-12-36H12V-12H36V12H12V36H-12V12H-36V-12H-12Z"/></svg>;
  if(kind==='rune')return <svg viewBox="-50 -50 100 100">{[0,1,2,3,4].map(i=><path key={i} transform={`rotate(${i*72})`} d="M-7 -12 L-9 -44 L9 -44 L7 -12 Z"/>)}<circle r="12"/></svg>;
  if(kind==='outpost')return <svg viewBox="-50 -50 100 100"><path d="M-14 40 L-8 -30 L8 -30 L14 40 Z"/><rect x="-22" y="-42" width="44" height="10"/></svg>;
  return <svg viewBox="-50 -50 100 100"><path d="M-36 34 L-10 34 L-4 4 L22 -16 L30 -6 L38 -30 L14 -38 L20 -26 L-14 -4 Z"/><circle cx="-23" cy="34" r="8"/></svg>;
}

const TeamHeading=memo(function TeamHeading({team,metadata,pilot}:{team:TeamId;metadata:Metadata|null;pilot:boolean}){
  const agents=teamAgents(metadata,team);
  const subtitle=teamEmblem(metadata,team)==='mixed'?`${agents.length} 个 Agent 混合`:agents.length?agentLabel(agents[0]):metadata?MODE_LABELS[metadata.teams[team].mode]:'';
  return <div className="bc-team-name"><span>{pilot?PLAYER_TEAM_NAMES[team]:teamName(metadata,team)}</span>{subtitle&&<small>{subtitle}</small>}</div>;
});
const HudCrest=memo(TeamCrest);

const KillRow=memo(function KillRow({team,from,to,fromImage,toImage,fromSlot,toSlot}:{
  team:TeamId;from:TeamId;to:TeamId;fromImage?:string;toImage?:string;fromSlot?:number;toSlot?:number;
}){
  return <div className={`bc-kill ${team}`}>
    <span className={`bc-kill-bot ${from}`}>{fromImage&&<img src={fromImage} alt=""/>}<em>{fromSlot??'?'}</em></span><b>摧毁</b>
    <span className={`bc-kill-bot ${to}`}>{toImage&&<img src={toImage} alt=""/>}<em>{toSlot??'?'}</em></span></div>;
});
// The centre clock and team scores change independently. Keep the two
// side panels mounted when only moving robots or the timer have advanced.
const ScoreSide=memo(function ScoreSide({team,metadata,pilot,outpost,holder,controller,control,rebuild,health,fill,shield,protectedBase,open,capture}:{
  team:TeamId;metadata:Metadata|null;pilot:boolean;outpost?:number;holder:TeamId;
  controller?:TeamId;control?:ControlPosition['control'];rebuild?:number;
  health:number;fill:number;shield:number;protectedBase:boolean;open?:boolean;capture:FortressCapture|null;
}){
  const mine=controller===team;
  return <div className={`bc-side ${team}`}>
    <div className="bc-outpost"><span>前哨站 <i className="bc-tower"/></span>
      <b className={outpost!==undefined&&outpost<=0?'down':`held-${holder}`} title={holder===team?undefined:`已被${TEAM_LABEL[holder]}重建占领`}>{outpost??'—'}</b>
      {controller?<small className={`bc-position ${controller}`} title={`前哨控制点：${controller==='red'?'红方':'蓝方'}${control==='full'?'完全':'临时'}控制`}>{mine?'⚑':'⚐'} {control==='full'?'完全':'临时'}{mine?'':'·失守'}</small>
        :rebuild!==undefined&&<small title="可用重建次数">⚒ {rebuild}</small>}
    </div>
    <div className="bc-team-main">
      <TeamHeading team={team} metadata={metadata} pilot={pilot}/>
      <div className="bc-basebar"><i className="fill" style={healthFill(fill)}/><span className="bc-basebar-hex"/><b>{health}</b><i className="bc-base-icon"/></div>
      <div className="bc-team-sub">{capture&&<FortressRing capture={capture} team={team}/>}<span title="基地护盾">⛨ {shield}</span>{protectedBase&&<span className="bc-invuln">基地无敌</span>}{open&&<span className="bc-armor">护甲展开</span>}</div>
    </div>
    <HudCrest team={team} size={pilot?74:70}/>
  </div>;
});

// ---------------------------------------------------------------- HUD
function ribbon(frame:Frame,headline:ReturnType<BroadcastDirector['headline']>,images:Record<string,string>,paused:boolean,recorded=false){
  if(!headline)return null;
  const {item,cue,age}=headline;
  return <KillAnnouncement key={item.key+'-'+cue} killer={frame.robots.find(r=>r.id===item.killer)}
    victim={frame.robots.find(r=>r.id===item.victim)} team={item.team} title={cue?KILL_CUES[cue].title:item.title}
    images={images} age={age} duration={KILL_BANNER_MS} paused={paused} recorded={recorded}/>;
}

function DartStock({frame,team}:{frame:Frame;team:TeamId}){
  const d=frame.darts?.[team];
  if(!d||d.phase==='disabled'||!Number.isFinite(d.remaining))return null;
  return <div className={`bc-dart-stock ${team}`} role="img" aria-label={`${TEAM_LABEL[team]}剩余飞镖 ${d.remaining} 枚`}>
    <svg viewBox="0 0 44 36" aria-hidden="true">
      <g transform="rotate(-34 22 18)" fill="currentColor">
        <path d="M4 15 1 7h8l9 7h11l13 4-13 4H18l-9 7H1l3-8Z"/>
        <path fill="white" d="M6 16h22v4H6zm24-1 10 3-10 3Z"/>
        <path d="M2 17h6v2H2z"/>
      </g>
    </svg>
    <span>{[0,1,2,3].map(i=><i key={i} className={i<d.remaining?'loaded':''}/>)}</span>
  </div>;
}

function MatchNotices({frame,director,now,scoreOnly=false}:{frame:Frame;director:BroadcastDirector;now:number;scoreOnly?:boolean}){
  const [banner]=director.active('banner',now),[toast]=director.active('toast',now);
  const card=toast&&<div key={toast.key} className={`bc-toast ${toast.team}`}>
    <span className="bc-toast-icon"><ToastIcon kind={toast.icon}/></span>
    <div><strong>{toast.title}</strong><div className="bc-chips">{toast.chips?.map(c=><span key={c}>{c}</span>)}</div></div>
  </div>;
  const gates=isLeague(frame)?[]:TEAMS.filter(team=>{
    const phase=frame.darts?.[team]?.phase;
    return phase==='opening'||phase==='open';
  });
  return <>
    {!isLeague(frame)&&<div className="bc-team-timers">{TEAMS.map(team=><Tickers key={team} frame={frame} team={team}/>)}</div>}
    {scoreOnly&&!isLeague(frame)&&TEAMS.map(team=><DartStock key={team} frame={frame} team={team}/>)}
    {director.side.length>0&&<div className="bc-side-log" aria-label="战况记录">
      {director.side.filter(row=>frame.time-row.time<5).map(row=>
        <div key={row.key} className={row.team}><time>{row.stamp}</time>{row.text}</div>)}
    </div>}
    <div className="bc-notices" role="status">
      {banner&&<div key={banner.key} className={`bc-banner ${banner.team}`}><span>{banner.title}</span></div>}
    </div>
    <div className="bc-footer">
      {gates.length>0&&<div className="bc-gates" aria-label="飞镖闸门">{gates.map(team=>{
        const d=frame.darts![team],left=Math.max(0,Math.ceil(d.phase_left));
        return <div key={team} className={team}>
          <svg viewBox="0 0 32 24" aria-hidden><path fill="currentColor" d="M1 20 7 2h7l-2 18zm19 0L18 2h7l6 18zM1 22h30v2H1z"/></svg>
          <span>{TEAM_LABEL[team]}{gates.length===1?'飞镖闸门':''}距{d.phase==='opening'?'开启':'关闭'}</span>
          <b>{String(Math.floor(left/60)).padStart(2,'0')}:{String(left%60).padStart(2,'0')}</b>
        </div>;
      })}</div>}
      {card&&<div className="bc-toasts" role="status">{card}</div>}
      {!scoreOnly&&<div className="bc-plate"><span>{isLeague(frame)?'高校联盟赛 · 3V3':'对抗赛 · 策略联赛'}</span><b>ROBOMASTER {frameSeason(frame)}</b></div>}
    </div>
  </>;
}

export function WatchScore({frame,metadata=null,director,fpvId}:{frame:Frame;metadata?:Metadata|null;director?:BroadcastDirector;fpvId?:string}){
  return <Stage compactable minHeight={840}>
    <BroadcastTop frame={frame} metadata={metadata} round={isLeague(frame)?'Round 1/1':'RMUC '+frameSeason(frame)} pilot={null}/>
    {ribbon(frame,director?.headline(frame.time*1000,fpvId),{},true,true)}
    {director&&<MatchNotices scoreOnly frame={frame} director={director} now={frame.time*1000}/>}
  </Stage>;
}

function BroadcastTop({frame,metadata,round,pilot,stats}:{frame:Frame;metadata:Metadata|null;round:string;pilot:TeamId|null;stats?:MatchStats}){
  const league=isLeague(frame),season=frameSeason(frame);
  const red=teamDamage(frame,'red'),blue=teamDamage(frame,'blue');
  const share=red!=null&&blue!=null&&red+blue>0?red/(red+blue)*100:50;
  const wins=(t:TeamId)=>frame.status==='finished'&&frame.winner===t?1:0;
  return (
    league?<LeagueHud frame={frame} round={round} pilot={pilot} names={pilot?PLAYER_TEAM_NAMES:{red:teamName(metadata,'red'),blue:teamName(metadata,'blue')}}/>:<div className="bc-top">
      {TEAMS.map(team=>{
        const base=frame.bases[team],op=frame.outposts?.[team],t=frame.teams[team] as {rebuild_credits?:number};
        const position=season==='2027'?frame.positions?.[`${team}_outpost`]:undefined;
        return <ScoreSide key={team} team={team} metadata={metadata} pilot={!!pilot}
          outpost={op&&Math.ceil(Math.max(0,op.hp))} holder={outpostHolder(frame,team)}
          controller={position?.controller} control={position?.control} rebuild={season==='2027'?undefined:t.rebuild_credits??0}
          health={Math.ceil(Math.max(0,base.hp))} fill={pct(base.hp,base.max_hp)} shield={Math.ceil(base.shield_hp||0)}
          protectedBase={baseProtected(frame,team)&&base.hp>0} open={base.armor_open} capture={fortressCapture(frame,team)}/>;
      })}
      <div className="bc-clock">
        <small>{round}</small>
        <div className="bc-clock-row"><span className="bc-wins red">{wins('red')}</span><strong>{clock(frame.remaining).replace(/^0/,'')}</strong><span className="bc-wins blue">{wins('blue')}</span></div>
        <ControlScore frame={frame}/>
        {pilot?<div className="bc-coins driver-metrics" role="group" aria-label="己方金币和累计伤害">
          <div>金币 <strong>{Math.floor(frame.teams[pilot].resources)}</strong></div>
          <div>DAMAGE <strong>{(pilot==='red'?red:blue)??'—'}</strong></div>
        </div>:<>
        <div className="bc-coins"><span className="red">{Math.floor(frame.teams.red.resources)}{stats&&<small>/{Math.floor(stats.teams.red.economy)}</small>}</span><b>金币</b><span className="blue">{Math.floor(frame.teams.blue.resources)}{stats&&<small>/{Math.floor(stats.teams.blue.economy)}</small>}</span></div>
        <div className="bc-adv"><i style={{width:`${share}%`}}/><em style={{left:`${share}%`}}/></div>
        <div className="bc-dmg"><span>{red??'—'}</span><small>DAMAGE</small><span>{blue??'—'}</span></div>
        </>}
      </div>
    </div>
  );
}

export function BroadcastHud({frame,metadata,stats,director,images,selected,onSelect,round,pilot=null,player=null,pin,mapVisible=true,fpv,paused=false}:{paused?:boolean;fpv?:Robot;mapVisible?:boolean;frame:Frame;metadata:Metadata|null;stats:MatchStats;director:BroadcastDirector;images:Record<string,string>;selected:string;onSelect:(id:string)=>void;round:string;pilot?:TeamId|null;player?:string|null;pin?:string|null}){
  const now=performance.now(),[,tick]=useState(0);
  useLayoutEffect(()=>{
    director.pauseKills(paused);
    return ()=>director.pauseKills(false);
  },[director,paused]);
  const headline=director.headline(now,fpv?.id);
  // A stopped or disconnected feed still needs one wake-up per callout boundary.
  let wake=headline&&!paused?now+headline.remaining:Infinity;
  for(const item of director.items){
    if(paused)continue;
    const boundary=item.at>now?item.at:item.at+item.life;
    if(boundary>now)wake=Math.min(wake,boundary);
  }
  useEffect(()=>{
    if(!Number.isFinite(wake))return;
    const id=window.setTimeout(()=>tick(n=>n+1),Math.max(1,Math.ceil(wake-performance.now())));
    return()=>window.clearTimeout(id);
  },[wake]);
  const ghosts=useEnemyGhosts(frame,pilot);
  const compact=touch&&!!pilot&&frame.robots.some(r=>r.id===player&&r.role!=='aerial');
  const kills=director.active('kill',now).slice(-4);
  const image=(r?:Robot)=>r?images[r.id]??images[`${r.model_asset}|${r.team}`]:undefined,find=(id?:string)=>frame.robots.find(r=>r.id===id);
  // RMUC 2027: control positions decide base invulnerability; control degree decides timeouts.
  const league=isLeague(frame);
  const radar=pilot?readRadar(frame,pilot):undefined;
  const armor=pilot&&!fpv?frame.adaptive_armor?.teams[pilot]:undefined;
  const notice=armor?.center_mm&&armor.selected_at!=null&&armor.fraction!=null&&frame.status==='running'&&
    <ArmorNotice key={armor.selected_at} x={armor.center_mm[0]} y={armor.center_mm[1]} fraction={armor.fraction} age={frame.time-armor.selected_at} level={pilot?frame.radar?.[pilot]?.level:undefined}/>;
  return <Stage className={pilot?'operator-board':''} compactable={!pilot} minHeight={pilot?1020:840}>
    <BroadcastTop {...{frame,metadata,round,pilot,stats}}/>
    {ribbon(frame,headline,images,paused)}
    {TEAMS.map(team=>{
      const list=frame.robots.filter(r=>r.team===team).sort((a,b)=>team==='red'?b.slot-a.slot:a.slot-b.slot);
      // MatchStats increments these counters in place. Snapshot their
      // values before comparing cards across referee ticks.
      const assemblies=stats.teams[team].assemblies.slice();
      return <div key={team} className={`bc-cards ${team}`}>
      {!league&&<DartStock frame={frame} team={team}/>}
      {list.map(r=><BroadcastCard compact={compact} operator={pilot!==null} key={r.id} r={r} droneHP={r.model_slot?frame.robot_models?.[r.model_slot]?.drone?.impact_integrity:undefined} image={image(r)} selected={selected===r.id} onSelect={onSelect} assemblies={assemblies} metadata={metadata} hidden={pilot!==null&&pilot!==team} player={r.id===player} radar={radar} pinned={pin===r.id} buffs={pilot&&pilot!==team?[]:robotBuffs(r,frame)}/>)}
    </div>;})}
    <MatchNotices frame={frame} director={director} now={now}/>
    <div className="bc-killfeed">{kills.map(k=>{const killer=find(k.killer),victim=find(k.victim);
      return <KillRow key={k.key} team={k.team} from={killer?.team||other(k.team)} to={victim?.team||other(k.team)}
        fromImage={image(killer)} toImage={image(victim)} fromSlot={killer?.slot} toSlot={victim?.slot}/>;})}</div>
    <div className="bc-mini">{notice}{mapVisible&&<MiniMap frame={frame} selected={selected} team={pilot||undefined} ghosts={pilot?ghosts:undefined} pin={pin} layered={!!pilot}/>}{pilot&&!touch&&<InputStrip/>}</div>
  </Stage>;
}
