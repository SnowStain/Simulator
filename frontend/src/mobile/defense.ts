import type {Frame,Robot} from '../types';
import {chassisSpinRate} from '../pilotHud';
import {sightBlocked} from '../aiming';
import {course,xy,dist,type Point} from './routes';

export function combatSpin(f:Frame,r:Robot,balance=false){
  const boost=(r.supercap_energy_j??0)>250;
  const base=chassisSpinRate(f.robot_models![r.model_slot??r.slot].turret_yaw_rate_rad_s,boost||balance);
  const yaw_rate=base*(r.model_slot===2774?.8+.2*wave(f.time,2.4):1);
  return boost?{yaw_rate,power:200,yaw_boost:1}:{yaw_rate};
}
const wave=(t:number,period:number)=>Math.sin(2*Math.PI*t/period);
function incoming(f:Frame,r:Robot){
  return f.projectiles?.some(p=>{
    if(p.team===r.team||p.damage<=0)return false;
    const dx=p.x-r.x,dy=p.y-r.y,vx=p.vx-r.vx,vy=p.vy-r.vy;
    const dt=-(dx*vx+dy*vy)/Math.max(1e-6,vx*vx+vy*vy);
    if(dt<0||dt>.3||Math.hypot(dx+vx*dt,dy+vy*dt)>r.radius)return false;
    const z=p.z-r.z+dt*(p.vz-r.vz-4.905*dt);
    return z>=0&&z<=Math.max(r.chassis_size_m?.[2]??0,r.muzzle_height_m??0)
      &&!sightBlocked(f.court,[r.x,r.y,r.z+(r.muzzle_height_m??.55)],[p.x,p.y,p.z]);
  });
}

// Same time constants and clearance tests as navigation/defense.rs.
export class Defense {
  private until=0;
  private burst?:number;
  private search?:{start:number;centre:number};
  dueling=false;

  sweep(r:Robot,t:number){
    this.search??={start:t,centre:r.aim};
    const elapsed=t-this.search.start,dual=[2773,2774,2775].includes(r.model_slot??r.slot);
    const fineTime=dual?Math.max(0,elapsed-.4):elapsed;
    const trim=dual ? .11*wave(fineTime,1.6):0;
    return {aim:this.search.centre+2.4*wave(elapsed,6.4)+trim,pitch:.09*wave(fineTime,1.2),
      ...(dual?{scan_trim_yaw:trim}:{}),fire:false};
  }
  stopSearch(){this.search=undefined;}

  react(f:Frame,r:Robot,move:Point,foe:Robot|undefined,tracking:boolean){
    const t=f.time,tdt=r.model_slot===2774,here=xy(r);
    const d=foe?dist(here,xy(foe)):Infinity;
    const result:{move:Point;yaw_rate?:number;yaw_boost?:number;power?:number;fire?:false}={move};
    for(const hit of r.armor_hit_times??[]){
      if(hit>(r.death_time??-1000))this.until=Math.max(this.until,hit+1.6);
    }
    if(incoming(f,r))this.until=Math.max(this.until,t+.5);
    if(t<this.until||tdt&&d<=9.5){
      if(tracking&&(this.burst===undefined||t-this.burst>=2.5))this.burst=t;
      if(!tracking||t-this.burst!<.5){
        Object.assign(result,combatSpin(f,r));
        if(tracking)result.fire=false;
      }
    }else this.burst=undefined;
    const clear=(x:number,y:number)=>{
      const end:Point=[r.x+x,r.y+y],a=f.court,g=course(f,r);
      return end[0]>=r.radius&&end[0]<=a.width-r.radius&&end[1]>=r.radius&&end[1]<=a.height-r.radius
        &&g.cost(here,end)<45&&g.clear(here,end);
    };
    this.dueling=d<=(this.dueling||tdt?4.8:3.2);
    if(foe&&this.dueling){
      const side=(Math.floor(t/2.5)+r.slot)%2===0?1:-1;
      const radial=Math.min(.9,Math.max(-.32,(4-d)*.6));
      const lateral=tdt ? .55*wave(t,2.8):side*(.55-Math.max(0,radial)*.32);
      const angle=Math.atan2(r.y-foe.y,r.x-foe.x),bend=Math.atan2(lateral,radial);
      const pace=Math.hypot(radial,lateral);
      result.move=[0,0];
      for(const turn of [bend,-bend,0,side*1.4,-side*1.4,side*1.75,-side*1.75]){
        const x=Math.cos(angle+turn),y=Math.sin(angle+turn);
        if(clear(x*.85,y*.85)){result.move=[x*pace,y*pace];break;}
      }
      if((r.supercap_energy_j??0)>250&&d<3.2)result.power=200;
    }else if(tdt&&d<=9.5&&Math.hypot(...move)>=.15){
      for(const weight of [1,.5]){
        const side=weight*.85*wave(t,2.8),norm=Math.hypot(1,side);
        const x=(move[0]-side*move[1])/norm,y=(move[1]+side*move[0])/norm;
        const scale=1.2/Math.hypot(...move);
        if(clear(x*scale,y*scale)){result.move=[x,y];break;}
      }
    }
    return result;
  }
}
