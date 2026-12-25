import type {Frame,Robot,Terrain} from './types';
import {pointInPolygon,terrainHeight} from './terrain';
import {Vector3,type Camera} from 'three';

// Front gap over axial speed at the button press, not lift-off.
// verify_jump_approach.py: quick-first (Space), then both[1] (Z).
// The measured gap is along arena X. Convert each run to travel along
// the actual heading at that press before applying it to another run.
const bandSpeed=1.4212765004773869;
// Space→Z and Z→Z takeoffs differ after the 2027 CAD treads. Keep
// the previous press samples for replay frames with the earlier geometry.
const classic={
  timing:0.259217086421339/(bandSpeed*Math.cos(-0.001807986906188036)),
  slow:0.4427088382358575,fast:0.8558923721926632,
  short:0.26119801807825027/Math.cos(0.0011037876353776003),
  long:0.2794236351076691/Math.cos(-0.0036914513964659435),
};
const measured={
  timing:0.25721708642133834/(bandSpeed*Math.cos(-0.001807986906188036)),
  slow:0.31759813526531006,fast:0.8558923849402846,
  short:0.20452007209852674/Math.cos(-0.003766886721988117),
  long:0.2694230321398141/Math.cos(-0.0036916395936232712),
};
function rimLead(speed:number,{slow,fast,short,long}:typeof classic){
  if(speed<=slow)return short;
  if(speed>fast)return speed*long/fast;
  return short+(long-short)*(speed-slow)/(fast-slow);
}

function face(edge:Terrain,sign:number){
  return sign>0?edge.x:edge.x+edge.w;
}

export function jumpApproach(frame:Frame,r:Robot){
  if(frame.status!=='running'||frame.arena.name!=='rmuc2027'||r.model_slot!==305||
     !r.alive||!r.grounded||r.powered===false||r.tipped||r.self_righting||!r.chassis_size_m)return null;
  const arena=frame.arena as Frame['arena'] & {field_geometry?:{player_terrain?:boolean}};
  const press=arena.field_geometry?.player_terrain?measured:classic;
  const sign=r.x<arena.width/2?1:-1;
  const c=Math.cos(r.heading),s=Math.sin(r.heading);
  const axial=r.vx*c+r.vy*s;
  // Both measured starts have resting drift, including a tiny negative
  // axial speed on the second ledge. Ignore it, but not sustained reverse.
  if(sign*c<=0||axial<=-press.slow||sign*r.vx<=-press.slow)return null;
  const band=arena.terrain.find(t=>t.id===(sign>0?'central_red_band':'central_blue_band'));
  const rim=arena.terrain.find(t=>t.id===(sign>0?'central_red_rim':'central_blue_rim'));
  if(!band||!rim)return null;
  const first=sign*(face(band,sign)-r.x)>0;
  if(!first&&(!band.polygon||!pointInPolygon(r.x,r.y,band.polygon)))return null;
  const edge=first?band:rim;
  const x=face(edge,sign),dx=x-r.x;
  const [length,width]=r.chassis_size_m;
  const gap=sign*(dx-c*length/2);
  // Only show the two actual vertical approaches. The band is a polygon:
  // restricting to its bounding box would also light up on the diagonal ramp.
  // Include the run-up from rest (1.032 m of front clearance on red).
  if(sign*dx<=0||gap>band.w+length)return null;
  const y=r.y+dx*s/c;
  const half=width/(2*Math.abs(c));
  const inside=x+sign*1e-6,outside=x-sign*1e-6;
  const rise=first?band.elevation:rim.elevation-band.elevation;
  const onRiser=(py:number)=>Math.abs(terrainHeight(arena,inside,py)-terrainHeight(arena,outside,py)-rise)<=1e-6;
  if(!onRiser(y-half)||!onRiser(y+half))return null;
  // At rest preview the measured press point for this particular step.
  // Never extrapolate resting lateral drift by dividing by near-zero vx.
  const reference=first?bandSpeed:press.slow;
  const drift=(r.vy-r.vx*s/c)*dx/Math.max(Math.abs(r.vx),reference*Math.abs(c));
  if(Math.abs(drift)>half)return null;
  // The lower floor sets the datum. The actual riser must move THROUGH
  // this sight line as we approach, so never project the riser itself.
  const reach=length/2+(first?Math.max(axial,bandSpeed)*press.timing:rimLead(axial,press));
  // Both sights would cross the speed strip. Use the same riser datum
  // just to the right of the wheel track, including the deck crossfall.
  let offset=sign*width*.8;
  if(offset&&!onRiser(y+offset))offset=-offset;
  const sample=y+offset;
  if(!onRiser(sample))return null;
  return {stage:first?1:2,x:r.x-arena.width/2+c*reach,z:r.y-arena.height/2+s*reach+offset,
    floor:terrainHeight(arena,outside,sample)};
}

type Mark=NonNullable<ReturnType<typeof jumpApproach>>;
let active:{node:HTMLDivElement;mark:Mark;id:string}|null=null;
const projected=new Vector3();

// At the second Z press the foot of the riser is about 51 degrees down.
// The regular 64-degree lens at the -0.26 rad pitch stop only sees 47.
// Ease towards the original 80-degree lens in the lower half of that
// downward travel, without moving the sight line or the turret.
export function jumpSightFov(pilot:string,pitch:number,base:number,current:number,blend:number){
  const t=active?.id===pilot?Math.min(1,Math.max(0,-2*pitch/.26-1)):0;
  const goal=base+(80-base)*t*t*(3-2*t);
  const next=current+(goal-current)*blend;
  return Math.abs(goal-next)<.001?goal:next;
}

// Anchor to the physics sample used for the timing. Project through the
// final eye pose so render extrapolation moves the mark and floor together.
export function alignJumpApproach(camera:Camera,pilot?:string|null){
  if(!active)return;
  const {node,mark,id}=active;
  if(!pilot||pilot!==id){node.style.display='none';return;}
  camera.updateMatrixWorld();
  const p=projected.set(mark.x,mark.floor,mark.z).project(camera);
  // The point is below the normal driving view. A dashed hint at the
  // screen edge indicates proximity only. Never clamp the solid aim line.
  const preview=p.y< -1;
  if(!(Math.abs(p.x)<=1&&p.y<=1&&Math.abs(p.z)<=1)){
    node.style.display='none';
    return;
  }
  node.style.left=preview?'66%':(1+p.x)*50+'%';
  node.style.top=preview?'98%':(1-p.y)*50+'%';
  node.style.width=preview?'42px':'84px';
  node.style.background=preview?'repeating-linear-gradient(to right,#39ff14 0 6px,transparent 6px 9px)':'#39ff14';
  node.style.display='block';
}

export function JumpApproach({frame,robot}:{frame:Frame;robot:Robot}){
  const mark=jumpApproach(frame,robot);
  if(!mark)return null;
  return <div aria-hidden="true" className="jump-approach"
    ref={node=>{active=node?{node,mark,id:robot.id}:null;}}
    style={{position:'absolute',display:'none',width:84,height:2,background:'#39ff14',
      transform:'translate(-50%,-50%)',zIndex:9,pointerEvents:'none',boxShadow:'0 0 2px #061018,0 0 5px #39ff14'}}/>;
}
