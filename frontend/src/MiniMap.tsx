import {memo,useEffect,useRef,useState} from 'react';
import {isLeague,outpostHolder,RMUL_MAP,type Frame,type Robot,type TeamId} from './types';
import {leagueZoneTint} from './leagueField';
import {TEAMS} from './matchStats';
import {readRadar} from './radarIntel';
import {touch} from './mobile/device';
import {TacticalRoutes} from './TacticalRoutes';

// One chassis as the pilot's map may draw it: identity, side and a position that can be a little stale.
type GhostBot=Pick<Robot,'id'|'slot'|'team'|'x'|'y'|'alive'|'role'>;

// Only the sampled coordinates may cross into a driver's map. Passing a team
// without ghosts still draws allies only for the independent sentry board.
export function useEnemyGhosts(frame:Frame,team:TeamId|null){
  const latest=useRef(frame);
  latest.current=frame;
  const [ghosts,setGhosts]=useState<GhostBot[]>([]);
  useEffect(()=>{
    if(!team||frame.season==='2027'||frame.radar){setGhosts(old=>old.length?[]:old);return;}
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
  if(!team)return frame.robots;
  const bots:GhostBot[]=[];
  for(const r of frame.robots){
    if(r.team===team){bots.push(r);continue;}
    if(!radar||r.role==='aerial'||!radar.online||radar.sent_off)continue;
    const point=radar.tracks[r.id]?.point;
    if(point)bots.push({id:r.id,slot:r.slot,team:r.team,role:r.role,alive:true,x:point[0],y:point[1]});
  }
  if(!frame.radar&&frame.season!=='2027'&&ghosts)bots.push(...ghosts);
  return bots;
}

const H=225;
const mapWidth=(court:Frame['court'])=>court.name===RMUL_MAP?H*court.width/court.height:420;
// The websocket shares this court object for the lifetime of a match.
// Keep the SVG paths mounted when only robots or referee data change.
const MapSurface=memo(function MapSurface({court:a}:{court:Frame['court']}){
  const W=mapWidth(a),x=(v:number)=>v/a.width*W,y=(v:number)=>v/a.height*H;
  return <><rect width={W} height={H} fill="#0d1218"/>
    {a.terrain.filter(t=>t.elevation>0).map((t,i)=>t.polygon?<polygon key={i} points={t.polygon.map(([px,py])=>`${x(px)},${y(py)}`).join(' ')} fill="#3a4350" stroke="#56606d" strokeWidth=".6"/>:<rect key={i} x={x(t.x)} y={y(t.y)} width={x(t.w)} height={y(t.h)} fill="#3a4350"/>)}
    {a.obstacles.map((w,i)=><rect key={i} x={x(w.x)} y={y(w.y)} width={Math.max(1,x(w.w))} height={Math.max(1,y(w.h))} fill="#77818c" transform={`rotate(${(w.rotation||0)*180/Math.PI} ${x(w.x+w.w/2)} ${y(w.y+w.h/2)})`}/>)}
  </>;
});

// Snapshot objects change every tick. Only redraw geometry when its projected
// coordinates, ownership or display state change.
const Structures=memo(function Structures({team,bx,by,ox,oy,owner,down}:{
  team:TeamId;bx:number;by:number;ox?:number;oy?:number;owner:TeamId;down:boolean;
}){
  const points=[0,1,2,3,4,5].map(k=>`${bx+11*Math.cos(k*Math.PI/3)},${by+11*Math.sin(k*Math.PI/3)}`).join(' ');
  return <g><polygon points={points} className={`mm-base ${team}`}/>
    {ox!==undefined&&oy!==undefined&&<rect x={ox-4} y={oy-4} width="8" height="8" className={`mm-outpost ${owner} ${down?'down':''}`}/>}
  </g>;
});

const ZonePolygon=memo(function ZonePolygon({court,polygon,tint}:{court:Frame['court'];polygon:number[][];tint:string}){
  const W=mapWidth(court);
  return <polygon points={polygon.map(([px,py])=>`${px/court.width*W},${py/court.height*H}`).join(' ')}
    fill={tint} fillOpacity=".25" stroke={tint} strokeWidth="1.6"/>;
});

const BotGlyph=memo(function BotGlyph({selected,stroke,slot}:{selected:boolean;stroke?:string;slot:number}){
  return <><circle r={selected?9:7.5}/>
    {stroke&&<path d="M-11 -5V-11H-5 M5 -11H11V-5 M11 5V11H5 M-5 11H-11V5" stroke={stroke} strokeWidth="2" fill="none"/>}
    <text y="3.6" textAnchor="middle">{slot}</text></>;
});

const Contact=memo(function Contact({x,y,team,selected,slot,stroke}:{
  x:number;y:number;team:TeamId;selected:boolean;slot:number;stroke?:string;
}){
  return <g transform={`translate(${x},${y})`} className={`mm-bot ${team} ${selected?'sel':''}`}>
    <BotGlyph selected={selected} slot={slot} stroke={stroke}/>
  </g>;
});

export function MiniMap({frame,selected,team,ghosts,pin,layered=false}:{frame:Frame;selected:string;team?:TeamId;ghosts?:GhostBot[];pin?:string|null;layered?:boolean}){
  const a=frame.court,W=mapWidth(a),x=(v:number)=>v/a.width*W,y=(v:number)=>v/a.height*H;
  const radar=team&&ghosts?frame.radar?.[team]:undefined;
  const bots=mapRobots(frame,team,ghosts);
  const league=isLeague(frame);
  const status=!league&&team&&ghosts&&frame.status==='running'&&(radar||frame.season==='2027')?readRadar(frame,team):null;
  const focus=pin&&team?frame.robots.find(r=>r.team!==team&&r.id===pin):undefined;
  const point=focus&&status?.contact(focus.id,focus.slot)?.point;
  // The driver receives moving contacts every snapshot. Keep the measured
  // polygons on a separate surface with the exact same viewBox and size.
  const viewBox=`0 0 ${W} ${H}`;
  return <>{layered&&<svg className="bc-minimap" viewBox={viewBox} aria-hidden="true"><MapSurface court={a}/></svg>}
    <svg className={layered?'bc-minimap mm-contacts':'bc-minimap'} viewBox={viewBox} aria-label="战术小地图">
    {!layered&&<MapSurface court={a}/>}
    {league?a.zones.map(z=>{
      if(!z.polygon)return null;
      const tint=leagueZoneTint(z.id,frame.zones[z.id]);
      return <ZonePolygon key={z.id} court={a} polygon={z.polygon} tint={tint}/>;
    }):TEAMS.map(t=>{
      const b=frame.bases[t],o=frame.outposts?.[t];
      return <Structures key={t} team={t} bx={x(b.x)} by={y(b.y)} ox={o&&x(o.x)} oy={o&&y(o.y)}
        owner={outpostHolder(frame,t)} down={!!o&&o.hp<=0}/>;
    })}
    {!team&&!league&&frame.ai_routes&&<TacticalRoutes frame={frame} width={W} height={H}/>}
    {bots.map(r=>{
      if(!r.alive&&r.role!=='aerial')return null;
      const track=radar?.online?radar.tracks[r.id]:undefined;
      return <Contact key={r.id} x={x(r.x)} y={y(r.y)} team={r.team} selected={r.id===selected}
        slot={r.slot} stroke={track?.marked?(track.vulnerability?'#ffca57':'#90f6eb'):undefined}/>;
    })}
    {point&&<circle className="mm-pin" cx={x(point[0])} cy={y(point[1])} r="14" stroke="#ffda82" strokeWidth="2.5" fill="none" strokeDasharray="16 6"/>}
  </svg>
    {status&&<span className="radar-effect" data-ready={!!status.wave&&!status.blocked&&!status.boost}>{point&&focus?'关注 '+focus.slot+' 号':touch?'战况':'Tab 战况'}　·　{status.effect}</span>}
  </>;
}
