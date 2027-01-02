import {terrainHeight} from '../terrain';
import {balanceInfantry,inBalanceStance} from '../pilotHud';
import type {Court,Frame,Robot,RobotHardware,TeamId} from '../types';

// Coordinates and crossing clearances for local navigation.
// The player court is the full Engine snapshot, including its navigation graph.
export type Point=[number,number];
type Wall={x:number;y:number;w:number;h:number;rotation?:number};
type Field=Court&{
  navigation:{nodes:Point[]};
  forbidden:(Wall&{kind:string;owner:TeamId|null})[];
  outposts:Record<TeamId,Point>;
};
type Link='tunnel'|'steps'|'stepsDown'|'doglegDown'|'road'|'drop'|'highland'|'farRoof';
type Leg={to:Point;link?:Link};
type Edge=Leg&{weight:number};
type Crossing={a:Point;b:Point;kind:Link;reverse?:boolean;jumped?:number;sidestep?:Point;shifted?:boolean};
type Motion={move:Point;heading?:number;transform?:boolean;power?:number;climb?:number;jump?:number;brake?:boolean};
export const xy=(r:{x:number;y:number}):Point=>[r.x,r.y];
export const dist=(a:Point,b:Point)=>Math.hypot(b[0]-a[0],b[1]-a[1]);
export const other=(side:TeamId)=>side==='red'?'blue':'red';
export const local=(a:Court,side:TeamId,[x,y]:Point):Point=>side==='red'?[x,y]:[a.width-x,a.height-y];
export const zone=(a:Court,id:string)=>xy(a.zones.find(z=>z.id===id)!);
const turns:Point[]=[
  [3.95,6.05],[3.95,8.95],[4.9,5.75],[4.9,9.25],[7.95,5.8],[7.95,9.25],[8.4,10.5],[8.35,11.8],
  [12.05,13.55],[12.15,11.85],[12.1,10.45],[12.35,4.8],[10.85,6],[10.85,9.5],[13.7,4.85],[14.9,4.85],
];
const tunnels=[['road_tunnel',.93,.44],['near_tunnel',1.75,.66],['far_tunnel',1.65,1.55]] as const;
// Distance from the start of each run to its first vertical face.
const jumps={
  steps:{face:1.05},
  road:{face:1.09},
  highland:{face:1.40},
  farRoof:{face:2.05},
} as const;
function jumpWindow(kind:keyof typeof jumps,v:number,artinx:boolean){
  switch(kind){
    case 'highland':return {minimum:Math.max(.60,v*.395),trigger:v*.50};
    case 'steps':return artinx
      ? {minimum:Math.max(.42,.26+v*.17),trigger:v*.42}
      : {minimum:.42,trigger:v*.40};
    case 'farRoof':return {minimum:.55,trigger:v*.46};
    case 'road':return {minimum:.37,trigger:v*.39};
  }
}
// Match run_up_speed in the native navigator. Estimate the loaded-wheel
// response over the next five decisions, each held for two engine ticks.
function runUpSpeed(lead:number,v:number,nominal:number,high:boolean,artinx:boolean,dt:number){
  const clearance=high ? .122 : artinx ? .25 : .21;
  const push=high ? 44/120 : .20;
  let correction=0,best=Infinity;
  for(let i=1;i<=5;i++){
    const time=i*2*dt,response=1-Math.exp(-3.2*time);
    const rate=time+(push-1/3.2)*response;
    const change=(lead-clearance-v*(push+time))/rate;
    const delta=change+v+.05-nominal,next=v+response*change;
    if((high ? next>=1.42&&next<=1.72 : next>=1.20&&next<=1.60)&&Math.abs(delta)<best){
      best=Math.abs(delta);
      correction=delta;
    }
  }
  return nominal+Math.max(-.25,Math.min(.25,correction));
}
const canClimb=(r:Robot)=>balanceInfantry(r.model_slot)||r.model_slot===2771||(r.step_climb_m??0)>=.2;
export const rm26=(r:Robot)=>[2736,2737,2738,2775,2776].includes(r.model_slot??r.slot);

// The worker sends dimensions and field limits once, with the initial frame.
// Compare height against the lowest roof and width with the chassis aligned.
export function tunnelFit(f:Frame,r:Robot){
  const model:(RobotHardware&{transform_time_s?:number})|undefined=f.robot_models?.[r.model_slot??r.slot];
  const field=f.rulebook_rules?.terrain_geometry;
  if(!r.transform_allowed||!model?.transform_allowed||model.capabilities?.tunnel!==true||
    !Array.isArray(field?.tunnel_clearance_m)||!field.tunnel_clearance_m.length)return;
  const height=model.folded_height_m,seconds=model.transform_time_s;
  const [length,width]=model.extended_m??[],passage=field.tunnel_passage_m;
  if(height===undefined||seconds===undefined||
    ![height,seconds,width,length,passage,...field.tunnel_clearance_m].every(v=>Number.isFinite(v)&&v>0))return;
  const clearance=Math.min(...field.tunnel_clearance_m)-height;
  if(clearance<0||width>passage)return;
  return {seconds,clearance,width,length,passage};
}

class Box{
  x:number;y:number;w:number;h:number;c:number;s:number;
  constructor(w:Wall){
    this.x=w.x+w.w/2;this.y=w.y+w.h/2;this.w=w.w/2;this.h=w.h/2;
    this.c=Math.cos(w.rotation??0);this.s=Math.sin(w.rotation??0);
  }
  // Segment/box slab test. A chassis already within the margin can pull away.
  blocks(a:Point,b:Point,margin:number,escape=false){
    const x=(a[0]-this.x)*this.c+(a[1]-this.y)*this.s,y=(a[1]-this.y)*this.c-(a[0]-this.x)*this.s;
    const dx=b[0]-a[0],dy=b[1]-a[1],vx=dx*this.c+dy*this.s,vy=dy*this.c-dx*this.s;
    if(escape){
      const gap=Math.max(Math.abs(x)-this.w,Math.abs(y)-this.h);
      if(gap<margin){if(gap<=.01)return false;margin=gap-.01;}
    }
    const w=this.w+margin,h=this.h+margin;
    let lo=0,hi=1;
    if(Math.abs(vx)<1e-9){if(Math.abs(x)>=w)return false;}
    else{
      const p=(-w-x)/vx,q=(w-x)/vx;
      lo=Math.max(lo,Math.min(p,q));hi=Math.min(hi,Math.max(p,q));
      if(lo>=hi)return false;
    }
    if(Math.abs(vy)<1e-9)return Math.abs(y)<h;
    const p=(-h-y)/vy,q=(h-y)/vy;
    return Math.max(lo,Math.min(p,q))<Math.min(hi,Math.max(p,q));
  }
}

const stairSpan=(r:Robot)=>Math.max(.24,(r.chassis_size_m?.[1]??2*r.radius)/2)+.04;
function occupied(r:Robot,a:Point,b:Point,near:Robot[],tunnel:boolean,span=r.radius){
  const length=dist(a,b),ux=(b[0]-a[0])/length,uy=(b[1]-a[1])/length;
  return near.some(m=>{
    if(m.id===r.id||m.role==='aerial')return false;
    const x=m.x-a[0],y=m.y-a[1],along=x*ux+y*uy;
    return along>(tunnel?-.35:.18)&&along<length+.35&&Math.abs(x*uy-y*ux)<span+m.radius&&
      (!m.alive||m.vx*ux+m.vy*uy<.15);
  });
}

export class Course{
  private readonly margin:number;
  private readonly boxes:Box[];
  private readonly bumps:Box[];
  private readonly edges=new Map<Point,Edge[]>();
  private readonly links:Crossing[]=[];
  private readonly stairs=new Map<number,[number,number]>();
  private readonly tiles=new Map<number,Court['terrain']>();
  constructor(private readonly court:Court,r:Robot,canPass:boolean){
    const a=court as Field;
    this.margin=r.radius+.025;
    this.boxes=a.obstacles.filter((w:Wall&{id?:string})=>!w.id?.includes('roof')||w.id.includes('_tunnel_roof')).map(w=>new Box(w));
    for(const w of a.forbidden)if(['base','pad','highway','dart_station'].includes(w.kind)||w.owner&&w.owner!==r.team)this.boxes.push(new Box(w));
    for(const [x,y] of Object.values(a.outposts))this.boxes.push(new Box({x:x-.34,y:y-.34,w:.68,h:.68}));
    this.bumps=a.terrain.filter(t=>t.kind==='bumps').map(t=>new Box(t));
    for(const t of a.terrain)for(let x=Math.floor(t.x);x<=t.x+t.w;x++)for(let y=Math.floor(t.y);y<=t.y+t.h;y++){
      const key=x*64+y;
      if(!this.tiles.has(key))this.tiles.set(key,[]);
      this.tiles.get(key)!.push(t);
    }
    const nodes=[...a.navigation.nodes];
    const add=(p:Point,q:Point,kind:Link)=>{
      nodes.push(p,q);
      this.links.push({a:p,b:q,kind});
      if(kind!=='highland')this.links.push({a:q,b:p,kind:kind==='tunnel'||kind==='farRoof'?kind:
        kind==='steps'&&balanceInfantry(r.model_slot)?'stepsDown':
        kind==='steps'&&r.model_slot===2771?'doglegDown':'drop'});
    };
    for(const side of ['red','blue'] as const){
      const point=(p:Point)=>local(a,side,p);
      nodes.push(...turns.map(point));
      const jumper=balanceInfantry(r.model_slot);
      if(canClimb(r)){
        const y=jumper?7.72:7.08;
        add(point([8.13,y]),point([10.76,y]),'steps');
        // Only the narrow end of the flared lower tread supports the full run.
        const band=a.terrain.find(t=>t.id==='central_'+side+'_band');
        const face=point([9.18,y])[0],span=stairSpan(r);
        const points=band?.polygon?.filter(([x])=>Math.abs(x-face)<.001).map(([,y])=>y);
        if(points?.length&&Math.max(...points)-Math.min(...points)>2*span){
          this.stairs.set(point([8.13,y])[0],[Math.min(...points)+span,Math.max(...points)-span]);
        }
        // A tracked chassis hits the step on the road with no clear run-up.
        // Only a jumper may enter there. A loaded carrier can take the end ramp.
        if(jumper)add(point([8.25,11.82]),point([8.25,13.65]),'road');
      }
      if(jumper){
        // The equal kerb sections share an inward normal. Cross the middle
        // of the straight side, clear of the two treads and the end ramp.
        const walls=a.obstacles.filter(w=>w.id==='central_'+side+'_kerb_upper');
        const angle=walls[0]?.rotation;
        if(angle!==undefined){
          const x=walls.reduce((s,w)=>s+(w.x+w.w/2)/walls.length,0);
          const y=walls.reduce((s,w)=>s+(w.y+w.h/2)/walls.length,0);
          const at=(d:number):Point=>[x-Math.sin(angle)*(d-walls[0].h/2),y+Math.cos(angle)*(d-walls[0].h/2)];
          add(at(-jumps.highland.face),at(1.1),'highland');
        }
      }
      if(canPass||jumper)for(const [name,before,after] of tunnels){
        const over=jumper&&name==='far_tunnel';
        if(!over&&!canPass)continue;
        const start=zone(a,side+'_'+name+'_0'),end=zone(a,side+'_'+name+'_2');
        const length=dist(start,end),ux=(end[0]-start[0])/length,uy=(end[1]-start[1])/length;
        if(over){
          const roof=a.obstacles.find(w=>w.id===side+'_far_tunnel_roof');
          if(!roof)continue;
          const mid=roof.x+roof.w/2,run=jumps.farRoof.face+roof.w/2;
          add([mid-ux*run,start[1]],[mid+ux*run,start[1]],'farRoof');
        }else add([start[0]-ux*before,start[1]-uy*before],[end[0]+ux*after,end[1]+uy*after],'tunnel');
        if(name==='far_tunnel'){
          const ramp=a.terrain.find(t=>t.id===other(side)+'_trapezoid_23')!;
          nodes.push(point([point(ramp.ramp_end as Point)[0]+2*r.radius,point(end)[1]]));
        }
      }
    }
    for(const p of nodes){
      if(this.boxes.some(box=>box.blocks(p,p,this.margin)))continue;
      const adjacent:Edge[]=[];
      for(const [q,edges] of this.edges){
        if(dist(p,q)>=7||!this.clear(p,q))continue;
        const weight=this.cost(p,q);
        adjacent.push({to:q,weight});edges.push({to:p,weight});
      }
      this.edges.set(p,adjacent);
    }
    for(const {a,b,kind} of this.links)this.edges.get(a)?.push({to:b,link:kind,weight:dist(a,b)+(kind==='tunnel'?1.5:.8)});
  }
  private height(x:number,y:number){
    return terrainHeight(this.court,x,y,this.tiles.get(Math.floor(x)*64+Math.floor(y))??[]);
  }
  clear(a:Point,b:Point,escape=false,strict=true){
    if(this.boxes.some(box=>box.blocks(a,b,this.margin,escape)))return false;
    const d=dist(a,b),n=Math.max(1,Math.ceil(d/.2)),dx=b[0]-a[0],dy=b[1]-a[1];
    const ox=d?-dy*this.margin/d:0,oy=d?dx*this.margin/d:0;
    let centre=this.height(...a),left=this.height(a[0]+ox,a[1]+oy),right=this.height(a[0]-ox,a[1]-oy);
    // A shove or respawn can put the centre directly on a narrow kerb.
    // Its collision mesh has height but the terrain sample underneath is floor.
    const onKerb=escape&&this.boxes.some(box=>box.blocks(a,a,0));
    for(let i=1;i<=n;i++){
      const x=a[0]+dx*i/n,y=a[1]+dy*i/n,z=this.height(x,y);
      if(Math.abs(z-centre)>.13&&!(onKerb&&i*d/n<=this.margin+.2))return false;
      if(strict){
        const l=this.height(x+ox,y+oy),r=this.height(x-ox,y-oy);
        if(Math.abs(l-left)>.13||Math.abs(r-right)>.13||Math.max(z,l,r)-Math.min(z,l,r)>.13)return false;
        left=l;right=r;
      }
      centre=z;
    }
    return true;
  }
  cost(a:Point,b:Point){return dist(a,b)+(this.bumps.some(box=>box.blocks(a,b,0))?45:0);}
  stairLanes(a:Point,b:Point){return this.stairs.get(a[0])??this.stairs.get(b[0]);}
  stairSide(r:Robot,a:Point,b:Point,near:Robot[]):Point|undefined{
    const lanes=this.stairLanes(a,b);
    if(!lanes)return;
    const start=xy(r),span=stairSpan(r);
    for(const y of [...lanes].sort((p,q)=>Math.abs(q-r.y)-Math.abs(p-r.y))){
      const side:Point=[r.x,y],end:Point=[b[0],y];
      if(Math.abs(y-r.y)>.25&&!occupied(r,start,side,near,false,span)&&!occupied(r,side,end,near,false,span)
        &&!this.boxes.some(w=>w.blocks(start,side,this.margin)||w.blocks(side,end,this.margin)))return side;
    }
  }
  shiftStair(r:Robot,near:Robot[],path:Leg[],lanes:number[]){
    const [first,second,following]=path;
    const span=stairSpan(r);
    const shoulder=second.link==='stepsDown'?.12:second.link==='drop'&&r.role==='heavy'?span-.04:0;
    const inset=second.link==='steps'&&balanceInfantry(r.model_slot);
    const lines=inset?[lanes[0]+.14,lanes[1]-.14,...lanes]:shoulder?[...lanes,lanes[0]-shoulder,lanes[1]+shoulder]:lanes;
    for(const [i,y] of lines.entries()){
      const a:Point=[first.to[0],y],b:Point=[second.to[0],y];
      if(occupied(r,a,b,near,false,shoulder&&i>=2?r.radius+.06:span)||!this.clear(xy(r),a,true)
        ||this.boxes.some(w=>w.blocks(a,b,this.margin)))continue;
      if(following&&(following.link||!this.clear(b,following.to))){
        if(!this.clear(b,second.to)||occupied(r,b,second.to,near,false))continue;
        path.splice(2,0,{to:second.to});
      }
      first.to=a;second.to=b;
      return true;
    }
    return false;
  }
  // From a displaced start, look for a short, clear approach to an actual
  // graph node. Turn to a different exit on each retry if the body is pinned.
  rejoin(r:Robot,goal:Point,near:Robot[],offset:number):Point{
    const start=xy(r),angle=Math.atan2(goal[1]-r.y,goal[0]-r.x);
    for(let i=0;i<16;i++){
      const dir=angle+(i+offset*5)*Math.PI/8,dx=Math.cos(dir),dy=Math.sin(dir);
      const p:Point=[r.x+dx*.7,r.y+dy*.7];
      if(p[0]<this.margin||p[1]<this.margin||p[0]>this.court.width-this.margin||p[1]>this.court.height-this.margin)continue;
      if(occupied(r,start,p,near,false)||!this.clear(start,p,true,false))continue;
      for(const node of this.edges.keys()){
        if(dist(p,node)<4&&this.clear(p,node,true,false))return [.36*dx,.36*dy];
      }
    }
    return [0,0];
  }
  downhill(r:Robot,near:Robot[]):Point|undefined{
    const start=xy(r),height=r.z;
    // Only the open strip across the stairs and its kerbs are drop routes.
    // Look for a clear landing below the body, never through a solid wall.
    for(const side of ['red','blue'] as const){
      const [x,y]=local(this.court,side,start);
      if(x<9.18||x>10.3||y<5.49-r.radius||y>9.91+r.radius)continue;
      const landing=local(this.court,side,[8.72,y<5.49||y>9.91?y:Math.max(6.35,Math.min(8.65,y))]);
      if(this.height(...landing)>=height-.12||occupied(r,start,landing,near,false))continue;
      if(this.boxes.some(w=>w.blocks(start,landing,.02,true)))continue;
      const scale=.8/dist(start,landing);
      return [(landing[0]-r.x)*scale,(landing[1]-r.y)*scale];
    }
  }
  resume(start:Point,goal:Point){
    let best:Crossing|undefined;
    for(const link of this.links){
      const {a,b,kind}=link,d=dist(a,b),ux=(b[0]-a[0])/d,uy=(b[1]-a[1])/d;
      const x=start[0]-a[0],y=start[1]-a[1],along=x*ux+y*uy;
      const uphill=kind==='steps'&&along>=1.05&&along<1.85;
      if((kind==='stepsDown'||kind==='drop'||uphill)&&dist(b,goal)<dist(a,goal)&&along>.38&&along<d-.38&&Math.abs(y)>=.76){
        const lanes=this.stairs.get(uphill?a[0]:b[0]);
        if(lanes){
          const lane=Math.max(lanes[0],Math.min(lanes[1],start[1])),end:Point=[b[0],lane];
          if(Math.abs(start[1]-lane)<=.5&&!this.boxes.some(w=>w.blocks(start,end,this.margin))
            &&(!best||dist(end,goal)<dist(best.b,goal)))best={a:[a[0],lane],b:end,kind};
        }
      }
      const margin=kind==='tunnel'||kind==='farRoof'?.23:kind==='highland'?.4:.76;
      if(along>.38&&along<d-.38&&Math.abs(x*uy-y*ux)<margin&&(!best||dist(b,goal)<dist(best.b,goal)))best=link;
    }
    return best&&{...best};
  }
  // A* with a live start and destination. Delay is charged per occupied link,
  // including the exit, so an alternate entrance is considered before queuing.
  plan(r:Robot,goal:Point,near:Robot[],avoid?:Point,stalled=false,snap=false):Leg[]{
    const start=xy(r);
    if(!avoid&&this.clear(start,goal,true)&&this.cost(start,goal)<45)return [{to:goal}];
    const best=new Map<Point,number>(),open=new Set<Point>();
    const via=new Map<Point,{prev:Point;link?:Link}>();
    const offer=(prev:Point,to:Point,cost:number,link?:Link)=>{
      if(avoid&&dist(to,avoid)<.65)cost+=link&&!this.stairLanes(prev,to)?160:25;
      if(cost>=(best.get(to)??Infinity))return;
      best.set(to,cost);via.set(to,{prev,link});open.add(to);
    };
    for(const strict of [true,false]){
      for(const p of this.edges.keys())if(dist(start,p)<=6.5&&this.clear(start,p,true,strict))offer(start,p,this.cost(start,p));
      if(open.size)break;
    }
    const route=(p:Point)=>{
      const path:Leg[]=[];
      while(p!==start){const step=via.get(p)!;path.push({to:p,link:step.link});p=step.prev;}
      return path.reverse();
    };
    while(open.size){
      let p:Point=goal,score=Infinity;
      for(const q of open){
        const value=best.get(q)!+dist(q,goal);
        if(value<score){p=q;score=value;}
      }
      if(p===goal)return route(p);
      open.delete(p);
      const cost=best.get(p)!;
      if(dist(p,goal)<=6.5&&this.clear(p,goal))offer(p,goal,cost+this.cost(p,goal));
      for(const {to,link,weight} of this.edges.get(p)??[]){
        const delay=link==='tunnel'&&occupied(r,p,to,near,true)?(stalled?25:6):0;
        offer(p,to,cost+weight+delay,link);
      }
    }
    if(snap&&via.size){
      const closest=[...via.keys()].reduce((p,q)=>dist(p,goal)<=dist(q,goal)?p:q);
      return route(closest);
    }
    return [];
  }
}

const courses=new WeakMap<Court,Map<string,Course>>();
export function course(f:Frame,r:Robot){
  const a=f.court,canPass=!!tunnelFit(f,r);
  let cache=courses.get(a);
  if(!cache){cache=new Map();courses.set(a,cache);}
  const key=[r.team,r.model_slot,r.radius,canClimb(r),canPass].join('/');
  if(!cache.has(key))cache.set(key,new Course(a,r,canPass));
  return cache.get(key)!;
}

export class Navigator{
  path:Leg[]=[];
  crossing?:Crossing;
  private goal?:Point;
  private best=Infinity;
  private since=0;
  private avoid?:Point;
  private retry=0;
  private blocked?:number;
  private stairWait?:number;
  private recheck=0;
  private backUntil=0;
  private back:Point=[0,0];
  private left=false;
  private exits=0;
  private anchor?:Point;
  private anchored=0;
  private lastDrive=0;
  private approaching=false;
  committed(now:number){return this.approaching||now<this.backUntil;}
  private enter(c:Crossing,now:number){
    this.crossing=c;this.since=now;this.best=0;
  }
  private cross(f:Frame,r:Robot):Motion|undefined{
    const {time:now,robots:near}=f;
    const crossing=this.crossing!;
    if((crossing.kind==='drop'||crossing.kind==='steps')&&!crossing.reverse&&r.role==='heavy'&&r.grounded){
      if(!crossing.sidestep&&now-this.since>=(crossing.shifted?1.25:.4)
        &&Math.abs(r.x-crossing.b[0])>=.6&&Math.abs(r.x-crossing.a[0])>=.45){
        crossing.sidestep=course(f,r).stairSide(r,crossing.a,crossing.b,near);
        if(crossing.sidestep){this.since=now;this.path=[];}
      }
      if(crossing.sidestep){
        const y=crossing.sidestep[1],error=y-r.y;
        if(Math.abs(error)>=.07&&now-this.since<=1.6)
          return {move:[0,Math.max(-.6,Math.min(.6,error*1.6))],heading:Math.atan2(0,crossing.b[0]-crossing.a[0]),power:200};
        crossing.sidestep=undefined;
        if(Math.abs(error)<.15)this.enter({kind:crossing.kind,a:[crossing.a[0],y],b:[crossing.b[0],y],shifted:true},now);
      }
    }
    const c=this.crossing!,{a,b,kind}=c,d=dist(a,b),ux=(b[0]-a[0])/d,uy=(b[1]-a[1])/d;
    const x=r.x-a[0],y=r.y-a[1],along=x*ux+y*uy,drift=y*ux-x*uy;
    const tunnel=kind==='tunnel',folding=tunnel&&!!tunnelFit(f,r);
    if(along>=d-.08&&r.grounded){
      this.crossing=undefined;this.since=now;this.best=Infinity;
      if(folding)return {move:[0,0],transform:false};
      return;
    }
    if(along>this.best+.08){this.since=now;this.best=along;}
    if(!c.reverse&&(now-this.since>3.2||Math.abs(drift)>.55)){
      c.reverse=true;this.avoid=b;this.retry=now+8;
    }
    if(c.reverse&&(along<=.05||!folding&&now-this.since>7)){
      this.path=[];this.crossing=undefined;
      if(folding)return {move:[0,0],transform:false};
      return;
    }
    // ORIGIN has two driven wheels. Steer its heading to correct drift
    // and brake before leaving the tunnel, as in terrain_routes._cross.
    const balance=tunnel&&r.model_slot===2735;
    const onStep=kind==='steps'&&balanceInfantry(r.model_slot)&&along>=1.05&&along<1.85;
    // Keep the 2771 side-on so it cannot pitch over the front rollers.
    const heading=Math.atan2(uy,ux)+(kind==='doglegDown'?Math.PI/2:0)
      -(balance||kind==='farRoof'||onStep||kind==='stepsDown'&&Math.abs(drift)>.18&&along>.63
        ?(c.reverse?-1:1)*Math.atan2(drift,Math.max(.5,d-along)):0);
    const angle=heading-r.heading,error=Math.abs(Math.atan2(Math.sin(angle),Math.cos(angle)));
    const motion:Motion={heading,power:200,move:[0,0]};
    if(tunnel)motion.transform=true;
    const releaseSentry=kind==='doglegDown'&&!c.reverse&&along>.45&&now-this.since>=.4;
    const rolling=releaseSentry||(onStep||kind==='stepsDown'&&along>.63)&&error<Math.PI/8;
    if((tunnel&&(r.transform_progress??0)<.999)||(!c.reverse&&kind!=='drop'&&!rolling&&(along<.25||!tunnel)&&error>.12&&r.grounded))return motion;
    const correction=Math.max(-.22,Math.min(.22,-drift*1.5));
    if(folding){
      // A small yaw error still moves the front corner out toward the wall.
      const fit=tunnelFit(f,r);
      if(fit&&!balance&&!c.reverse&&along<.25){
        const width=fit.width*Math.abs(Math.cos(error))+fit.length*Math.abs(Math.sin(error));
        if(width+2*Math.abs(drift)>fit.passage)return {...motion,move:[-uy*correction,ux*correction]};
      }
      // A second vehicle may enter after the approach was clear. Brake for
      // the closing speed and let the retry back out without unfolding.
      const sign=c.reverse?-1:1,v=Math.max(0,(r.vx*ux+r.vy*uy)*sign);
      for(const m of near){
        if(m.id===r.id||m.role==='aerial')continue;
        const dx=m.x-r.x,dy=m.y-r.y,gap=(dx*ux+dy*uy)*sign,span=r.radius+m.radius;
        if(gap<=0||gap>(c.reverse?along:d-along)+.35||Math.abs(dx*uy-dy*ux)>=span)continue;
        const lead=Math.max(0,(m.vx*ux+m.vy*uy)*sign);
        if(gap<span+Math.max(0,v*v-lead*lead)/6+.08)return {...motion,brake:true};
      }
    }
    let speed=c.reverse?-.45:tunnel?.76:c.shifted?.85:(kind==='drop'||kind==='doglegDown'||kind==='stepsDown')?.54:.85;
    if(releaseSentry&&error>.12)speed=.25;
    if(kind==='stepsDown'&&!c.reverse&&c.jumped===undefined&&along<.63){
      if(!inBalanceStance(r))return {...motion,transform:false};
      const v=r.vx*ux+r.vy*uy;
      speed=Math.min(speed,1.55/r.speed_reference_mps!);
      if(.63-along<=v*.30&&v>=.8&&error<.12&&r.grounded&&r.powered&&
        (r.wheel_loads_n?.[0]??0)>0&&(r.wheel_loads_n?.[1]??0)>0){
        motion.jump=.25;c.jumped=now;
      }
    }
    const high=kind==='highland'||kind==='farRoof';
    if(!c.reverse&&(kind==='steps'||kind==='road'||high)){
      if(balanceInfantry(r.model_slot)){
        if(!inBalanceStance(r))return {...motion,transform:false};
        // Match the native run-up. Keep the short stance until both tyres
        // can push, then climb only the remaining lip after touchdown.
        const v=r.vx*ux+r.vy*uy,artinx=r.model_slot===305;
        const {minimum,trigger}=jumpWindow(kind,v,artinx);
        const lead=jumps[kind].face-along;
        let target=high?1.8:kind==='steps'?1.60:1.55;
        if((kind==='steps'||kind==='highland')&&c.jumped===undefined&&lead>trigger&&v>.55){
          target=runUpSpeed(lead,v,target,high,artinx,f.dt);
        }
        speed=Math.min(speed,target/r.speed_reference_mps!);
        const ready=high?v>=1.35&&v<=1.95:v>=1.1&&v<=(kind==='steps'?1.6:1.5);
        if(c.jumped===undefined&&ready&&lead>=minimum&&lead<=trigger&&error<.12&&
          r.grounded&&r.powered&&(r.wheel_loads_n?.[0]??0)>0&&(r.wheel_loads_n?.[1]??0)>0){
          motion.jump=high ? .5 : .25;c.jumped=now;
        }else if((high||kind==='steps')&&c.jumped===undefined&&lead<minimum&&lead>0){
          c.reverse=true;
          return motion;
        }else if(!high&&r.grounded&&(
          (kind==='steps'&&lead<=-.20&&lead>-.80)||
          (lead>=0&&lead<minimum&&(c.jumped===undefined||now-c.jumped>=.95)))){
          motion.climb=1;
        }
      }else motion.climb=1;
    }
    if(balance&&!c.reverse){
      const gap=d-along,v=r.vx*ux+r.vy*uy;
      if(v>.45&&gap<v*v/6+.08)return motion;
      speed=Math.min(speed,Math.sqrt(4*Math.max(0,gap))/r.speed_reference_mps!);
    }
    motion.move=[ux*speed-uy*correction,uy*speed+ux*correction];
    return motion;
  }
  drive(f:Frame,r:Robot,goal:Point,tolerance=.23):Motion{
    const {time:now,robots:near}=f;
    this.approaching=false;
    if(this.crossing){
      const result=this.cross(f,r);
      if(result)return result;
    }
    const start=xy(r),stop:Motion={move:[0,0]};
    if(dist(start,goal)<=tolerance){this.path=[];this.blocked=undefined;return stop;}
    const graph=course(f,r);
    if(now<this.backUntil)return {move:this.back};
    // A new path isn't progress. When a revived chassis is stranded on the
    // lip, leave the upper band in the downhill direction before replanning.
    if(!this.anchor||now-this.lastDrive>1.5||dist(this.anchor,start)>.45){
      this.anchor=start;this.anchored=now;
    }
    this.lastDrive=now;
    if(now-this.anchored>=6&&dist(start,goal)>.55&&r.grounded&&r.weak){
      this.anchored=now;
      const block=near.find(m=>m.id!==r.id&&m.role!=='aerial'&&dist(start,xy(m))<r.radius+m.radius+.22);
      const edge=graph.downhill(r,near);
      if(edge||block){
        const angle=block?Math.atan2(r.y-block.y,r.x-block.x):0;
        this.back=edge??[.6*Math.cos(angle),.6*Math.sin(angle)];
        this.path=[];this.backUntil=now+.9;
        return {move:this.back,heading:Math.atan2(this.back[1],this.back[0]),power:200,
          ...(edge&&r.model_slot===305?{jump:.25}:{})};
      }
    }
    const change=!this.path.length||!this.goal||dist(goal,this.goal)>.001;
    const tunnel=this.path.findIndex(edge=>edge.link==='tunnel');
    if(tunnel>0&&occupied(r,this.path[tunnel-1].to,this.path[tunnel].to,near,true))this.blocked??=now;
    else this.blocked=undefined;
    const delay=this.blocked===undefined?0:now-this.blocked;
    if(change||delay>=.5&&now>=this.recheck){
      if(change){
        this.stairWait=undefined;
        const c=graph.resume(start,goal);
        if(c&&!c.reverse&&!(this.retry>now&&this.avoid===c.b)){
          this.enter(c,now);this.path=[];
          const result=this.cross(f,r);
          if(result)return result;
        }
      }else this.recheck=now+2;
      const before=this.path[0]?.to;
      this.path=graph.plan(r,goal,near,now<this.retry?this.avoid:undefined,delay>=2.4);
      this.goal=goal;
      if(change||before!==this.path[0]?.to){this.since=now;this.best=Infinity;}
      if(!this.path.length){
        // A collision can leave a wheel over a kerb. Return towards a
        // reachable surface instead of holding the last command against it.
        const c=graph.resume(start,goal);
        if(c&&!(this.retry>now&&this.avoid===c.b)){this.enter(c,now);return this.cross(f,r)??stop;}
        this.back=graph.rejoin(r,goal,near,this.exits++);this.backUntil=now+.5;
        return {move:this.back};
      }
    }
    while(this.path.length>1){
      const a=this.path[0].to,{to:b,link}=this.path[1],gap=dist(start,a);
      if(link){
        this.approaching=(link==='tunnel'||link==='highland'||link==='farRoof')&&gap<1.1;
        const lanes=graph.stairLanes(a,b);
        if(lanes){
          if(gap<.85&&occupied(r,a,b,near,false,stairSpan(r))){
            this.approaching=true;
            if(graph.shiftStair(r,near,this.path,lanes)){
              this.best=Infinity;this.stairWait=undefined;
              break;
            }
            this.stairWait??=now;
            if(now-this.stairWait>=.6){
              this.avoid=b;this.retry=now+2.4;this.path=[];
            }
            return stop;
          }
          this.stairWait=undefined;
        }else if(gap<.85&&occupied(r,a,b,near,link==='tunnel')){
          // Wait briefly for moving traffic, then exclude that crossing for
          // a full detour. Never trade two blocked entrances back and forth.
          if(link==='tunnel'?delay<2.4:now-this.since<1.8)return stop;
          this.avoid=b;this.retry=now+18;this.path=[];
          if(link==='tunnel'){
            const d=dist(a,b);
            const retreat:Point=[(a[0]-b[0])/d,(a[1]-b[1])/d];
            const end:Point=[r.x+.6*retreat[0],r.y+.6*retreat[1]];
            if(graph.clear(start,end,true)&&!occupied(r,start,end,near,false)){
              this.back=[.45*retreat[0],.45*retreat[1]];this.backUntil=now+.55;
              return {move:this.back};
            }
          }
          return stop;
        }
        if(gap>.14||Math.hypot(r.vx,r.vy)>.52)break;
        this.path.shift();this.path[0]={to:b};
        this.enter({a,b,kind:link},now);
        return this.cross(f,r)??stop;
      }
      if(gap>.25&&!(gap<1.1&&graph.clear(start,b)))break;
      this.path.shift();this.since=now;this.best=Infinity;
    }
    const target=this.path[0].to,d=dist(start,target);
    if(d<this.best-.14){this.since=now;this.best=d;}
    if(now-this.since>2.4){
      const angle=Math.atan2(target[1]-r.y,target[0]-r.x),turn=this.left?2.35:-2.35;
      this.left=!this.left;this.avoid=target;this.retry=now+6;this.backUntil=now+.55;this.path=[];
      this.back=[-.4*Math.cos(angle),-.4*Math.sin(angle)];
      for(const delta of [turn,-turn]){
        const x=Math.cos(angle+delta),y=Math.sin(angle+delta);
        if(graph.clear(start,[r.x+x*.6,r.y+y*.6],true)){this.back=[.45*x,.45*y];break;}
      }
      return {move:this.back};
    }
    const speed=Math.hypot(r.vx,r.vy),top=r.speed_reference_mps!;
    if(d<.025||speed>.45&&d<speed*speed/6+.08)return stop;
    const precise=this.path.length===1||this.path[1].link;
    const pace=Math.min(.83,d*(precise?2.3:3)/top,Math.sqrt(4*d)/top);
    const move:Point=[pace*(target[0]-r.x)/d,pace*(target[1]-r.y)/d];
    return (r.supercap_energy_j??0)>250&&d>.7?{move,power:200}:{move};
  }
}
