import {course,dist,xy,type Point} from '../mobile/routes';
import {isLeague,type Frame} from '../types';
import {keyLabel} from './options';
import {jumpGate,pilotFor,type Drill} from './guideMatch';

// The key hint points to the next corner. Ground markings show the route
// beyond it too. Steering and throttle both come from the driver.
export function routeCue(d:Drill,f:Frame){
  const r=pilotFor(f,d.scene),s=d.scene,g=d.goal(f);
  if(d.done||s==='command'||d.arrived&&s!=='climb'&&s!=='jump')return;
  const start=xy(r),end:Point=d.arrived&&s==='climb'?[8.316,13.55]:xy(g);
  if(s==='jump'&&d.arrived){
    end[0]=jumpGate(f).exit+2.05;
  }
  let next=end,stairs=false,down=false;
  let beyond:Point[]=[];
  const assemblyTurn:Point=[12.35,5.55];
  if(isLeague(f)){
    if((s==='duel'||s==='heavy')&&r.x<2.5&&r.y<5.42)next=[1.95,5.7];
  }else if(s==='climb'&&r.y<6.8){
    // Pass to the right of the infantry duel and clear the highland kerb.
    next=[8.91,7.2];
  }else if(s==='exchange'&&r.x>3.85&&r.x<10.65){
    // A loaded carrier needs to square up before the first stair. On each
    // tread keep the marker a short distance ahead along the crossing.
    stairs=r.x>=7.45;
    next=stairs?[Math.min(r.x+.7,10.76),7.08]:[7.82,7.27];
    beyond=[[10.76,7.08],assemblyTurn];
  }else if(s==='exchange'&&r.x>=10.65){
    // Take the low side of the assembly plinth. Replanning from a stair
    // exit here can point back down the stair, then into the short wall.
    if(r.x<12.2)next=assemblyTurn;
    stairs=true;
  }else if(s==='point'&&r.x>17.7){
    stairs=r.y>7.55;
    next=stairs?[Math.max(r.x-.8,17.24),7.92]:[19.87,7.92];
    beyond=[[17.24,7.92]];
  }else if(s==='fortress'&&r.x<20.4){
    // Approach the middle of the incline to avoid the slanted side walls.
    next=[20.88,7.5];down=r.x<19.3;
  }else if(s==='base'&&r.x<21.4&&r.y>6.45){
    // Leave the fortress down its side ramp before turning toward the base.
    next=[20.24,6.02];down=true;
  }else if(['exchange','fit','heavy','point','fortress','base'].includes(s)&&dist(start,end)>1.3){
    const map=course(f,r),bridge=map.resume(start,end);
    const legs=map.plan(r,end,[]);
    const leg=legs.find(l=>dist(start,l.to)>.46);
    if(bridge&&dist(start,end)>dist(bridge.b,end)){
      next=bridge.b;stairs=bridge.kind==='steps';down=bridge.kind==='drop';
      const exit=legs.findIndex(l=>dist(l.to,next)<.1);
      if(exit>=0)beyond=legs.slice(exit+1).map(l=>l.to);
    }else if(leg){
      next=leg.to;stairs=leg.link==='steps';down=leg.link==='drop';
      beyond=legs.slice(legs.indexOf(leg)+1).map(l=>l.to);
    }
  }
  const final=dist(next,end)<.03;
  const angle=Math.atan2(next[1]-r.y,next[0]-r.x)-d.yaw;
  const turn=Math.atan2(Math.sin(angle),Math.cos(angle));
  const sector=(Math.round(turn*4/Math.PI)+8)%8;
  const w=keyLabel('KeyW'),a=keyLabel('KeyA'),b=keyLabel('KeyS'),right=keyLabel('KeyD');
  const keys=[w,w+' + '+right,right,b+' + '+right,b,b+' + '+a,a,w+' + '+a][sector];
  const label=d.arrived?(s==='jump'?'跳过隧道横梁':'公路上层'):d.retryClimb?'返回公路助跑区':stairs?'台阶入口 · 登阶':
    down?s==='base'?'沿堡垒侧坡下行':'沿台阶下坡':final?g.label:'沿路标转弯';
  const path=[start,next];
  for(const p of [...beyond,end])if(dist(path[path.length-1],p)>.08)path.push(p);
  return {label,next,turn,keys,stairs,final,distance:dist(start,next),total:dist(start,end),path};
}
export type RouteCue=ReturnType<typeof routeCue>;
