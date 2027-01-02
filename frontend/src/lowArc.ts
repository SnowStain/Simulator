import {H01_BASE,H01_SHOULDER,H01_UPPER,h01FiringShoulder} from './heavyFeed';
import type {Robot} from './types';
import {rotateVector} from './aiming';

// Low arc for the training bots and touch assist. Same integration interval, drag
// and launch point as the simulator. The referee still decides every hit.
export function lowArc(speed:number,r:Pick<Robot,'role'|'model_slot'|'muzzle_height_m'|'muzzle_reach_m'|'dual_launcher'|'quaternion'|'x'|'y'|'z'|'vx'|'vy'|'vz'>,point:number[],timing?:{flight:number;reachable:boolean}){
  const single=r.model_slot===2711,balanceHead=r.model_slot===305||r.model_slot===2771;
  const pivot:[number,number,number]=single?[H01_BASE,0,H01_SHOULDER]:[0,0,r.muzzle_height_m??.55];
  const [ox,oy,oz]=r.quaternion?rotateVector(r.quaternion,pivot):pivot;
  const dx=point[0]-r.x-(single||balanceHead?ox:0),dy=point[1]-r.y-(single||balanceHead?oy:0),d=Math.max(.01,Math.hypot(dx,dy)),aim=Math.atan2(dy,dx);
  const reach=r.muzzle_reach_m??.3,z0=r.z+oz;
  const lateral=(r.vy*dx-r.vx*dy)/d;
  const carry=(r.vx*dx+r.vy*dy)/d,heavy=r.role==='heavy';
  const drag=.5*1.225*.47*Math.PI*(heavy?.02125:.0084)**2/(heavy?.0445:.0032),dt=1/120;
  function yawOffset(angle:number){
    if(!balanceHead)return 0;
    const c=Math.cos(angle);
    return Math.asin(Math.max(-1,Math.min(1,-lateral*(1-reach*c/d)/(speed*c))));
  }
  function height(angle:number){
    const barrel=single?.422:r.dual_launcher?.304:reach;
    let x=barrel*Math.cos(angle)+(r.dual_launcher?.087+.090*Math.max(0,-Math.sin(angle)):0),z=z0+barrel*Math.sin(angle);
    if(single){
      const shoulder=h01FiringShoulder(angle);
      x+=H01_UPPER*Math.cos(shoulder);z+=H01_UPPER*Math.sin(shoulder);
    }
    const projection=Math.cos(yawOffset(angle));
    x*=projection;
    let vx=speed!*Math.cos(angle)*projection+carry,vz=speed!*Math.sin(angle)+r.vz;
    for(let i=0;i<540&&vx>0&&z>z0-8;i++){
      const a=-drag*Math.hypot(vx,vz),ax=a*vx,az=a*vz-9.81;
      const nx=x+vx*dt+.5*ax*dt*dt,nz=z+vz*dt+.5*az*dt*dt;
      if(nx>=d){
        const f=(d-x)/Math.max(1e-8,nx-x);
        if(timing)timing.flight=(i+Math.max(0,f))*dt;
        return z+(nz-z)*f;
      }
      x=nx;z=nz;vx+=ax*dt;vz+=az*dt;
    }
    return -Infinity;
  }
  let lo=r.dual_launcher?-25*Math.PI/180:-Math.PI/12,hi=Math.PI/4;
  if(timing)timing.reachable=height(hi)>=point[2];
  for(let i=0;i<13;i++){
    const mid=(lo+hi)/2;
    if(height(mid)<point[2])lo=mid;else hi=mid;
  }
  const pitch=(lo+hi)/2;
  return {aim:aim+yawOffset(pitch),pitch};
}
