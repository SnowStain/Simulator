import type {Frame,Robot} from '../types';
import {course,Navigator,dist,xy,type Point} from './routes';

const stop={move:[0,0] as Point,brake:true};

// Port of SentryPatrol. Only act on a marker accepted by the referee.
// A robot killed en route resumes the trip. Death on patrol ends that order.
export class Patrol {
  private issued?:number;
  private target?:Point;
  private nav=new Navigator();
  private until=0;
  private line?:Point[];
  private resume=0;
  private progress=0;
  private best=Infinity;

  preview(){
    if(this.until&&this.line)return [this.line[0]];
    return [...this.nav.path.map(p=>p.to),...(this.target?[this.target]:[])];
  }
  interrupt(){
    if(this.until)this.target=undefined;
    this.nav=new Navigator();
  }
  private pause(f:Frame){
    this.resume=f.tick+Math.round(.35/f.dt);
    this.best=Infinity;
  }
  drive(f:Frame,r:Robot){
    const mark=r.commander_marker;
    if(!mark)return;
    const a=f.court,g=course(f,r),pos=xy(r);
    if(mark.time!==this.issued){
      const route=g.plan(r,mark.point,[],undefined,false,true);
      if(!route.length)return stop;
      this.issued=mark.time;
      this.target=route[route.length-1].to;
      this.nav=new Navigator();
      this.until=0;
    }
    const center=this.target;
    if(!center)return;
    const clear=(p:Point,q:Point)=>q[0]>=r.radius&&q[0]<=a.width-r.radius&&q[1]>=r.radius&&q[1]<=a.height-r.radius&&
      g.cost(p,q)===dist(p,q)&&g.clear(p,q);
    if(!this.until){
      if(this.nav.crossing||!r.grounded||dist(pos,center)>r.radius||!g.clear(pos,center,true,false)){
        return this.nav.drive(f,r,center);
      }
      this.until=f.tick+Math.round(15/f.dt);
      this.pause(f);
      this.line=undefined;
      for(let i=0;i<4;i++){
        const t=i*Math.PI/4;
        const ends=[.9,-.9].map((s):Point=>[center[0]+s*Math.cos(t),center[1]+s*Math.sin(t)])
          .filter(p=>clear(center,p)&&clear(p,center));
        if(ends.length===2&&clear(ends[0],ends[1])&&clear(ends[1],ends[0])){this.line=ends;break;}
        if(ends.length)this.line??=[ends[0],center];
      }
    }
    if(f.tick>=this.until){this.target=undefined;return;}
    if(!this.line||f.tick<this.resume||!r.powered||!r.grounded||!r.speed_reference_mps)return stop;
    const goal=this.line[0],d=dist(pos,goal);
    if(d<=.16){this.line.reverse();this.pause(f);return stop;}
    if(d<this.best-.06){this.best=d;this.progress=f.tick;}
    if(f.tick-this.progress>=Math.round(1/f.dt)||!clear(pos,goal)){this.line=undefined;return stop;}
    const scale=Math.min(.85,d*2)/(d*r.speed_reference_mps);
    return {move:[(goal[0]-r.x)*scale,(goal[1]-r.y)*scale] as Point,brake:false};
  }
}
