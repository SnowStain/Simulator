import type {Robot,RobotHardware} from './types';

export const nationalTaurus=(m:RobotHardware)=>m.slot===2736&&m.asset==='/assets/rm27/Taurus3National.glb';
export const galleryDualYaw=(m:RobotHardware)=>m.slot===2773||m.slot===2774||m.slot===2775||nationalTaurus(m);

// Convert signed simulation trim to Three yaw before interpolating. The
// world-space angles of either stage can cross zero independently.
function trim(r:Robot){
  const delta=(r.tdt_major_yaw??r.aim)-r.aim;
  return Math.atan2(Math.sin(delta),Math.cos(delta));
}
export function tdtFine(old:Robot,r:Robot,t:number){
  return trim(old)*(1-t)+trim(r)*t;
}
export function sentryFine(old:Robot,r:Robot,t:number){
  if(r.model_slot===2773){
    // Legacy A234 replays only carried total yaw.
    if(r.a234_trim_yaw==null&&old.a234_trim_yaw==null)
      return Math.sin(old.heading-old.aim)*Math.PI/18*(1-t)+Math.sin(r.heading-r.aim)*Math.PI/18*t;
    return -(old.a234_trim_yaw??0)*(1-t)-(r.a234_trim_yaw??0)*t;
  }
  if(r.model_slot===2775){
    if(old.taurus_trim_yaw==null&&r.taurus_trim_yaw==null)return undefined;
    const fine=(v:Robot)=>v.taurus_trim_yaw??Math.sin(v.aim-v.heading)*Math.PI/18;
    return -fine(old)*(1-t)-fine(r)*t;
  }
  if(r.model_slot===2774)return tdtFine(old,r,t);
  return 0;
}

// Sample the gallery's five-second tracking demonstration at the physics
// cadence so paused frames and backwards seeks give the same joint pose.
const stops=[[0,0],[.18,.12],[.74,.9],[1.4,.9],[1.56,.79],[1.95,.79],
  [2.7,-.82],[3.23,-.82],[3.81,0],[5,0]];
export function galleryTrim(slot:number,fine:number,delta:number,dt:number){
  const limit=slot===2774?.16:Math.PI/18;
  const target=Math.max(-limit,Math.min(limit,(fine+delta)*Math.exp(-dt/.2)));
  if(slot!==2775&&slot!==2736)return target;
  // Taurus7 has a 1.5 rad/s trim drive. The rear bay carries the remaining yaw.
  return fine+Math.max(-1.5*dt,Math.min(1.5*dt,target-fine));
}
function track(slot:number){
  let yaw=0,fine=0,j=1;
  const frames=[{yaw,fine}];
  for(let i=1;i<=600;i++){
    const t=i/120;
    while(t>stops[j][0])j++;
    const [start,from]=stops[j-1],[end,to]=stops[j];
    const u=(t-start)/(end-start),next=from+(to-from)*u*u*(3-2*u);
    fine=galleryTrim(slot,fine,next-yaw,1/120);
    yaw=next;
    frames.push({yaw,fine});
  }
  return frames;
}
const a234=track(2773),tdt=track(2774),taurus=track(2775);
export function sentryTrack(slot:number,phase:number){
  const frames=slot===2773?a234:slot===2774?tdt:taurus;
  const index=Math.min(1,Math.max(0,phase))*600,i=Math.min(599,Math.floor(index));
  const a=frames[i],b=frames[i+1],t=index-i;
  return {yaw:a.yaw+(b.yaw-a.yaw)*t,fine:a.fine+(b.fine-a.fine)*t};
}
