import {useEffect,useRef,useState} from 'react';
import {outpostHolder,type Frame,type Robot,type TeamId} from './types';
import {TEAMS} from './matchStats';

// One chassis as the pilot's map may draw it: identity, side and a position that can be a little stale.
type GhostBot=Pick<Robot,'id'|'slot'|'team'|'x'|'y'|'alive'|'role'>;

// Only the sampled coordinates may cross into a driver's map. Passing a team
// without ghosts still draws allies only for the independent sentry board.
export function useEnemyGhosts(frame:Frame,team:TeamId|null){
  const latest=useRef(frame);
  latest.current=frame;
  const [ghosts,setGhosts]=useState<GhostBot[]>([]);
  useEffect(()=>{
    if(!team){setGhosts([]);return;}
    const sample=()=>setGhosts(latest.current.robots.filter(r=>r.team!==team)
      .map(({id,slot,team,x,y,alive,role})=>({id,slot,team,x,y,alive,role})));
    sample();
    const timer=window.setInterval(sample,500);
    return()=>window.clearInterval(timer);
  },[team]);
  return ghosts;
}

export function MiniMap({frame,selected,team,ghosts}:{frame:Frame;selected:string;team?:TeamId;ghosts?:GhostBot[]}){
  const a=frame.arena,W=420,H=225,x=(v:number)=>v/a.width*W,y=(v:number)=>v/a.height*H;
  // A pilot's map carries their own side from the live snapshot; the other three chassis are the 2 Hz
  // ghost of where they were, because a pilot must not get a live enemy feed a spectator never sees.
  const bots=team?[...frame.robots.filter(r=>r.team===team),...(ghosts||[])]:frame.robots;
  return <svg className="bc-minimap" viewBox={`0 0 ${W} ${H}`} aria-label="战术小地图"><rect width={W} height={H} fill="#0d1218"/>
    {a.terrain.filter(t=>t.elevation>0).map((t,i)=>t.polygon?<polygon key={i} points={t.polygon.map(([px,py])=>`${x(px)},${y(py)}`).join(' ')} fill="#3a4350" stroke="#56606d" strokeWidth=".6"/>:<rect key={i} x={x(t.x)} y={y(t.y)} width={x(t.w)} height={y(t.h)} fill="#3a4350"/>)}
    {a.obstacles.map((w,i)=><rect key={i} x={x(w.x)} y={y(w.y)} width={Math.max(1,x(w.w))} height={Math.max(1,y(w.h))} fill="#77818c" transform={`rotate(${(w.rotation||0)*180/Math.PI} ${x(w.x+w.w/2)} ${y(w.y+w.h/2)})`}/>)}
    {TEAMS.map(t=>{const b=frame.bases[t],o=frame.outposts?.[t];return <g key={t}><polygon points={[0,1,2,3,4,5].map(k=>`${x(b.x)+11*Math.cos(k*Math.PI/3)},${y(b.y)+11*Math.sin(k*Math.PI/3)}`).join(' ')} className={`mm-base ${t}`}/>{o&&<rect x={x(o.x)-4} y={y(o.y)-4} width="8" height="8" className={`mm-outpost ${outpostHolder(frame,t)} ${o.hp<=0?'down':''}`}/>}</g>;})}
    {bots.filter(r=>r.alive||r.role==='aerial').map(r=><g key={r.id} transform={`translate(${x(r.x)},${y(r.y)})`} className={`mm-bot ${r.team} ${r.id===selected?'sel':''}`}><circle r={r.id===selected?9:7.5}/><text y="3.6" textAnchor="middle">{r.slot}</text></g>)}
  </svg>;
}
