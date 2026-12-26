import {memo,useEffect,useRef,useState} from 'react';
import {outpostHolder,type Frame,type Robot,type TeamId} from './types';
import {TEAMS} from './matchStats';
import {readRadar} from './radarIntel';

// One chassis as the pilot's map may draw it: identity, side and a position that can be a little stale.
type GhostBot=Pick<Robot,'id'|'slot'|'team'|'x'|'y'|'alive'|'role'>;

// Only the sampled coordinates may cross into a driver's map. Passing a team
// without ghosts still draws allies only for the independent sentry board.
export function useEnemyGhosts(frame:Frame,team:TeamId|null){
  const latest=useRef(frame);
  latest.current=frame;
  const [ghosts,setGhosts]=useState<GhostBot[]>([]);
  useEffect(()=>{
    if(!team||frame.season==='2027'||frame.radar){setGhosts([]);return;}
    const sample=()=>setGhosts(latest.current.robots.filter(r=>r.team!==team)
      .map(({id,slot,team,x,y,alive,role})=>({id,slot,team,x,y,alive,role})));
    sample();
    const timer=window.setInterval(sample,500);
    return()=>window.clearInterval(timer);
  },[team,frame.season,!!frame.radar]);
  return ghosts;
}

export function mapRobots(frame:Frame,team?:TeamId,ghosts?:GhostBot[]):GhostBot[]{
  // Keep the old replay and 2026 ghost feed. The 2027 referee supplies the
  // last report or a precise position once the corresponding threshold is met.
  const radar=team&&ghosts?frame.radar?.[team]:undefined;
  return radar?frame.robots.flatMap<GhostBot>(r=>{
    if(r.team===team)return [r];
    if(r.role==='aerial'||!radar.online||radar.sent_off)return [];
    const point=radar.tracks[r.id]?.point;
    return point?[{id:r.id,slot:r.slot,team:r.team,role:r.role,alive:true,x:point[0],y:point[1]}]:[];
  }):team?[...frame.robots.filter(r=>r.team===team),...(frame.season==='2027'||frame.radar?[]:ghosts||[])]:frame.robots;
}

const W=420,H=225;
// The websocket shares this arena object for the lifetime of a match.
// Keep the SVG paths mounted when only robots or referee data change.
const MapSurface=memo(function MapSurface({arena:a}:{arena:Frame['arena']}){
  const x=(v:number)=>v/a.width*W,y=(v:number)=>v/a.height*H;
  return <><rect width={W} height={H} fill="#0d1218"/>
    {a.terrain.filter(t=>t.elevation>0).map((t,i)=>t.polygon?<polygon key={i} points={t.polygon.map(([px,py])=>`${x(px)},${y(py)}`).join(' ')} fill="#3a4350" stroke="#56606d" strokeWidth=".6"/>:<rect key={i} x={x(t.x)} y={y(t.y)} width={x(t.w)} height={y(t.h)} fill="#3a4350"/>)}
    {a.obstacles.map((w,i)=><rect key={i} x={x(w.x)} y={y(w.y)} width={Math.max(1,x(w.w))} height={Math.max(1,y(w.h))} fill="#77818c" transform={`rotate(${(w.rotation||0)*180/Math.PI} ${x(w.x+w.w/2)} ${y(w.y+w.h/2)})`}/>)}
  </>;
});

export function MiniMap({frame,selected,team,ghosts,pin}:{frame:Frame;selected:string;team?:TeamId;ghosts?:GhostBot[];pin?:string|null}){
  const a=frame.arena,x=(v:number)=>v/a.width*W,y=(v:number)=>v/a.height*H;
  const radar=team&&ghosts?frame.radar?.[team]:undefined;
  const bots=mapRobots(frame,team,ghosts);
  const status=team&&ghosts&&frame.status==='running'&&(radar||frame.season==='2027')?readRadar(frame,team):null;
  const focus=pin&&team?frame.robots.find(r=>r.team!==team&&r.id===pin):undefined;
  const point=focus&&status?.contact(focus.id,focus.slot)?.point;
  return <><svg className="bc-minimap" viewBox={`0 0 ${W} ${H}`} aria-label="战术小地图">
    <MapSurface arena={a}/>
    {TEAMS.map(t=>{const b=frame.bases[t],o=frame.outposts?.[t];return <g key={t}><polygon points={[0,1,2,3,4,5].map(k=>`${x(b.x)+11*Math.cos(k*Math.PI/3)},${y(b.y)+11*Math.sin(k*Math.PI/3)}`).join(' ')} className={`mm-base ${t}`}/>{o&&<rect x={x(o.x)-4} y={y(o.y)-4} width="8" height="8" className={`mm-outpost ${outpostHolder(frame,t)} ${o.hp<=0?'down':''}`}/>}</g>;})}
    {bots.filter(r=>r.alive||r.role==='aerial').map(r=><g key={r.id} transform={`translate(${x(r.x)},${y(r.y)})`} className={`mm-bot ${r.team} ${r.id===selected?'sel':''}`}><circle r={r.id===selected?9:7.5}/>{radar?.online&&radar.tracks[r.id]?.marked&&<path d="M-11 -5V-11H-5 M5 -11H11V-5 M11 5V11H5 M-5 11H-11V5" stroke={radar.tracks[r.id].vulnerability?'#ffca57':'#90f6eb'} strokeWidth="2" fill="none"/>}<text y="3.6" textAnchor="middle">{r.slot}</text></g>)}
    {point&&<circle className="mm-pin" cx={x(point[0])} cy={y(point[1])} r="14" stroke="#ffda82" strokeWidth="2.5" fill="none" strokeDasharray="16 6"/>}
  </svg>
    {status&&<span className="radar-effect" data-ready={!!status.wave&&!status.blocked&&!status.boost}>{point&&focus?'关注 '+focus.slot+' 号':'Tab 战况'}　·　{status.effect}</span>}
  </>;
}
