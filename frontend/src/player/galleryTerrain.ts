import type {RobotHardware} from '../types';
import {legMotion} from './showMotion';

export const isCourse=(label:string)=>['普通跳','大跳','登阶','过洞收展'].includes(label);
const clamp=(x:number,lo:number,hi:number)=>Math.min(hi,Math.max(lo,x));
const smooth=(x:number)=>{const u=clamp(x,0,1);return u*u*(3-2*u);};

// Positions are in metres from the obstacle. No timer supplies horizontal travel.
export function galleryTerrain(m:RobotHardware){
  const track=m.slot===2711?.341658:m.slot===2712?.299:.29573;
  const radius=m.wheel_radius_m;
  const nose=m.stowed_m[0]/2,side=m.stowed_m[1]/2;
  const lane=.52-side;
  const t={kind:'',remaining:1,elapsed:0,x:-.82,y:0,lift:0,rear:0,phase:0,fold:0,low:false,air:false,
    height:0,step:false,tunnel:false,done:false,notice:'',moving:false};
  function select(kind:string){
    Object.assign(t,{kind,remaining:1,elapsed:0,x:-.82,y:0,lift:0,rear:0,phase:0,fold:0,low:false,air:false,
      height:kind==='过洞收展'?.25:kind==='普通跳'?.1:.2,
      step:kind==='登阶',tunnel:kind==='过洞收展',done:false,notice:'',moving:false});
  }
  function leave(dt:number,reduced:boolean){
    t.elapsed+=Math.min(dt,.05);
    t.remaining=reduced?0:1-smooth((t.elapsed-.22)/Math.max(.48,t.tunnel?m.transform_time_s!:0));
    if(t.tunnel){
      t.fold=t.remaining;
      t.phase=Math.acos(1-2*t.fold)/(2*Math.PI);
    }
    t.moving=true;
  }
  function trigger(){
    if(t.elapsed>0)return;
    if(t.tunnel){
      if(t.low&&t.x>-nose&&t.x<.55+nose){t.notice='先驶出洞口再展开';return;}
      t.low=!t.low;t.notice='';
    }else if(m.leg_type&&!t.air){
      t.air=true;t.phase=0;t.notice='';
    }
  }
  function move(dx:number,dy:number,dt:number,climb:boolean){
    if(t.elapsed>0){
      t.x+=dx;t.y+=dy;
      return [dx,dy];
    }
    const old=t.x,prev=t.y;
    let x=clamp(old+dx,-1.04,t.tunnel?1.14:.59);
    t.y=clamp(t.y+dy,-lane,lane);
    t.moving=false;
    if(t.tunnel){
      const step=dt/m.transform_time_s!;
      t.fold+=clamp(Number(t.low)-t.fold,-step,step);
      t.moving=t.fold!==Number(t.low);
      t.phase=Math.acos(1-2*t.fold)/(2*Math.PI);
      if(t.fold<1||m.folded_height_m!>t.height){
        x=old<=-nose?Math.min(-nose,x):Math.max(.55+nose,x);
      }
      t.done=x>=.55+nose;
      if(t.moving)t.notice=t.low?'正在收车':'正在展开';
      else if(!t.notice||dx||t.low&&x<=-nose)t.notice=t.low?'保持收车，向前通过':'收车后通过洞口';
    }else if(!m.leg_type){
      // Dog-leg sequence: belt reaches the lip, lift under load, drive onto
      // the upper face, retract the rear wheels, then continue. Reversible.
      let u=t.lift/.2,v=(t.lift-t.rear)/.2;
      const transfer=.022;
      if(dx>0&&old>=-track&&u<1){
        x=old;if(climb)u=Math.min(1,u+dt/.63);
      }else if(dx>0&&old>=transfer&&v<1){
        x=old;if(climb)v=Math.min(1,v+dt/.42);
      }else if(dx<0&&old<=transfer&&v>0){
        x=old;v=Math.max(0,v-dt/.42);
      }else if(dx<0&&old<=-track&&u>0){
        x=old;u=Math.max(0,u-dt/.63);
      }
      if(u<1)x=Math.min(x,-track);
      if(v<1)x=Math.min(x,transfer);
      if(v>0)x=Math.max(x,transfer);
      if(u>0)x=Math.max(x,-track);
      t.lift=u*.2;t.rear=(u-v)*.2;
      t.done=x>.31;
      t.notice=u===0?'向前靠近台沿':v===1?'继续前进':u<1?'抬升前部':x<transfer?'前轮上阶':'收回后轮';
      if(x===old&&dx>0&&!climb&&!t.done)t.notice='同时按住前进和登阶';
    }else{
      if(t.air){
        t.phase=Math.min(1,t.phase+dt/1.8);
        if(t.phase===1)t.air=false;
      }
      const leg=legMotion(m,{action:t.kind,current:0,phase:t.phase});
      const base=legMotion(m,{action:t.kind,current:0,phase:0});
      const clearance=leg.lift+base.length-leg.length*Math.cos(leg.hip);
      const edge=t.step?0:.0425;
      const margin=radius+edge;
      if(t.step){
        // The simulated step height belongs to the terrain, not the jump.
        // Subtract the scripted rise, then only transfer weight over the lip.
        const progress=smooth((t.phase-.34)/.32);
        const support=smooth((x+radius)/(2*radius));
        t.lift=(support-progress)*t.height;
        if(old<=-radius&&clearance-progress*t.height<t.height&&x>-radius){
          x=-radius;t.lift=-progress*t.height;
        }
        t.done=!t.air&&x>=radius;
      }else{
        if(clearance<t.height){
          if(old<=-margin)x=Math.min(x,-margin);
          else if(old>=margin)x=Math.max(x,margin);
          else t.lift=t.height-clearance;
        }else t.lift=0;
        if(Math.abs(x)>=margin)t.lift=0;
        t.done=!t.air&&x>margin;
      }
      t.moving=t.air;
      t.notice=t.air?'跳跃中':Math.abs(x+margin)<.002?'退后留出助跑距离':x<0?'向前助跑，掌握起跳时机':'继续前进';
    }
    t.x=x;
    if(t.done)t.notice='已通过';
    return [x-old,t.y-prev];
  }
  return {state:t,select,trigger,move,leave};
}
