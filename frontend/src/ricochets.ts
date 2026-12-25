import type {Arena,MatchEvent} from './types';
import {terrainHeight} from './terrain';

// Spent balls are cosmetic. The engine owns the first contact and all scoring. These slots
// share the existing tracer draw and have no rigid bodies, timers, history or extra events.
export const REBOUND_CAP=64;
export const REBOUND_LIFE=1.2;
const MAX_CONTACTS=2;
const slot=()=>({x:0,y:0,z:0,vx:0,vy:0,vz:0,radius:0,age:0,bounces:0});
type Ball=ReturnType<typeof slot>;
function obstacle(w:Arena['obstacles'][number]){
  const c=Math.cos(w.rotation??0),s=Math.sin(w.rotation??0),bottom=w.bottom??0;
  return {x:w.x+w.w/2,y:w.y+w.h/2,z:bottom+w.height/2,c,s,hx:w.w/2,hy:w.h/2,hz:w.height/2,
    ax:(Math.abs(c)*w.w+Math.abs(s)*w.h)/2,ay:(Math.abs(s)*w.w+Math.abs(c)*w.h)/2};
}
type Obstacle=ReturnType<typeof obstacle>;
type Contact={t:number;nx:number;ny:number;nz:number};

// Pre-index the immutable field once, independently of the frame clock. One
// metre of halo covers all ordinary substeps including the floor probes.
// Long replay steps fall back to the full field rather than skipping a wall.
const CELL=2,HALO=1;
function cellsFor(arena:Arena,walls:Obstacle[]){
  const columns=Math.ceil(arena.width/CELL),rows=Math.ceil(arena.height/CELL);
  return Array.from({length:columns*rows},(_,k)=>{
    const x=(k%columns)*CELL,y=Math.floor(k/columns)*CELL;
    const left=x-HALO,right=x+CELL+HALO,back=y-HALO,front=y+CELL+HALO;
    return {
      walls:walls.filter(w=>w.x+w.ax>=left&&w.x-w.ax<=right&&w.y+w.ay>=back&&w.y-w.ay<=front),
      ground:arena.terrain.filter(t=>t.x+t.w>=left&&t.x<=right&&t.y+t.h>=back&&t.y<=front)
    };
  });
}

// Intersect the finite flight segment in each wall's local coordinates. Reject distant walls
// before rotating, and ignore an exit from the surface on which the engine placed the ball.
function sweep(b:Ball,w:Obstacle,dx:number,dy:number,dz:number,hit:Contact){
  const x=b.x-w.x,y=b.y-w.y,z=b.z-w.z;
  if(Math.abs(x)>w.ax+Math.abs(dx)||Math.abs(y)>w.ay+Math.abs(dy)||Math.abs(z)>w.hz+Math.abs(dz)+b.radius)return;
  let enter=-Infinity,exit=hit.t,axis=0,sign=0;
  for(let k=0;k<3;k++){
    const start=k===0?x*w.c+y*w.s:k===1?y*w.c-x*w.s:z;
    const delta=k===0?dx*w.c+dy*w.s:k===1?dy*w.c-dx*w.s:dz;
    const h=k===0?w.hx:k===1?w.hy:w.hz+b.radius;
    if(Math.abs(delta)<1e-9){if(Math.abs(start)>h)return;continue;}
    const a=(-h-start)/delta,c=(h-start)/delta,near=Math.min(a,c);
    if(near>enter){enter=near;axis=k;sign=-Math.sign(delta);}
    exit=Math.min(exit,Math.max(a,c));
    if(enter>exit)return;
  }
  if(enter<0||enter>=hit.t)return;
  hit.t=enter;
  hit.nx=axis===0?w.c*sign:axis===1?-w.s*sign:0;
  hit.ny=axis===0?w.s*sign:axis===1?w.c*sign:0;
  hit.nz=axis===2?sign:0;
}

function reflect(b:Ball,hit:Contact){
  const {nx,ny,nz}=hit;
  const vn=b.vx*nx+b.vy*ny+b.vz*nz;
  if(vn>=0||b.bounces>=MAX_CONTACTS)return false;
  b.bounces++;
  // Same loss as the first visual reflection emitted by the referee.
  b.vx=b.vx*.60-.95*vn*nx;b.vy=b.vy*.60-.95*vn*ny;b.vz=b.vz*.60-.95*vn*nz;
  return b.vx*b.vx+b.vy*b.vy+b.vz*b.vz>2*9.81*b.radius;
}

export class Ricochets{
  readonly slots=Array.from({length:REBOUND_CAP},slot);
  count=0;
  private replace=0;
  private readonly hit:Contact={t:2,nx:0,ny:0,nz:0};
  private source?:Arena['obstacles'];
  private walls:Obstacle[]=[];
  private terrain?:Arena['terrain'];
  private cells:ReturnType<typeof cellsFor>=[];
  private columns=0;
  clear(){
    this.count=0;this.replace=0;this.source=undefined;this.terrain=undefined;
    this.walls.length=0;this.cells.length=0;
  }
  add(event:MatchEvent){
    const {rebound:v,x,y,z,radius}=event;
    if(!v||x==null||y==null||z==null||!radius)return;
    const b=this.slots[this.count<REBOUND_CAP?this.count++:this.replace++%REBOUND_CAP];
    b.x=x;b.y=y;b.z=z;b.vx=v.vx;b.vy=v.vy;b.vz=v.vz;b.radius=radius;b.age=0;b.bounces=0;
  }
  step(arena:Arena,seconds:number){
    if(!this.count||seconds<=0)return;
    if(this.source!==arena.obstacles||this.terrain!==arena.terrain){
      this.source=arena.obstacles;this.terrain=arena.terrain;this.walls=this.source.map(obstacle);
      this.columns=Math.ceil(arena.width/CELL);
      this.cells=cellsFor(arena,this.walls);
    }
    for(let i=this.count-1;i>=0;i--){
      const b=this.slots[i];
      if((b.age+=seconds)<REBOUND_LIFE&&this.advance(arena,b,seconds))continue;
      this.slots[i]=this.slots[--this.count];this.slots[this.count]=b;
    }
  }
  private advance(arena:Arena,b:Ball,dt:number){
    // Keep the work per rendered frame bounded even at fast replay speeds.
    const steps=Math.min(6,Math.ceil(dt*120)),h=dt/steps;
    for(let i=0;i<steps;i++){
      const dx=b.vx*h,dy=b.vy*h,dz=(b.vz-4.905*h)*h;
      const hit=this.hit;hit.t=2;
      const cell=Math.max(Math.abs(dx),Math.abs(dy))+b.radius<HALO&&b.x>=0&&b.y>=0&&b.x<arena.width&&b.y<arena.height
        ?this.cells[Math.floor(b.y/CELL)*this.columns+Math.floor(b.x/CELL)]:undefined;
      const ground=cell?.ground??arena.terrain;
      for(const w of cell?.walls??this.walls)sweep(b,w,dx,dy,dz,hit);
      const t=Math.min(1,hit.t),x=b.x+dx*t,y=b.y+dy*t,z=b.z+dz*t;
      if(x<0||x>arena.width||y<0||y>arena.height)return false;
      const floor=terrainHeight(arena,x,y,ground)+b.radius;
      if(z<=floor){
        if(floor-z>Math.abs(dz)+2*b.radius)return false;
        b.x=x;b.y=y;b.z=floor;b.vz-=9.81*h*t;
        if(b.vz<0){
          const r=b.radius;
          const nx=terrainHeight(arena,x-r,y,ground)-terrainHeight(arena,x+r,y,ground);
          const ny=terrainHeight(arena,x,y-r,ground)-terrainHeight(arena,x,y+r,ground);
          const scale=1/Math.hypot(nx,ny,2*r);
          hit.nx=nx*scale;hit.ny=ny*scale;hit.nz=2*r*scale;
          if(!reflect(b,hit)||b.vz*b.vz<2*9.81*r)return false;
        }
      }else{
        b.x=x;b.y=y;b.z=z;b.vz-=9.81*h*t;
        if(hit.t<=1&&!reflect(b,hit))return false;
      }
    }
    return true;
  }
}
