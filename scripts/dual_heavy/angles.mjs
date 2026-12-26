import {writeFileSync} from 'node:fs';
import {sample,clips,sides,name} from './motion.mjs';

const {sin,cos,atan2,PI}=Math;
const deg=r=>r*180/PI;
const header=['clip','seconds','spine_deg','waist_deg'];
for(const s of sides){
  for(let i=1;i<=7;i++)header.push(name(s)+'J'+i+'_deg');
  header.push(name(s)+'_pad_gap_mm');
}
const lines=[header.join(',')];
for(const clip of clips){
  const last=new Map();
  for(let i=0;i<=Math.round(clip.seconds*60);i++){
    const t=i/60,state=sample(clip,t),row=[t,deg(state.fold),deg(state.yaw)];
    for(const [j,arm] of state.arms.entries()){
      for(const [k,q] of arm.q.entries()){
        const id=j*7+k,p=last.get(id)??0;
        const v=p+atan2(sin(q-p),cos(q-p));last.set(id,v);row.push(deg(v));
      }
      row.push(arm.gap*2000);
    }
    lines.push([clip.name,...row.map(n=>n.toFixed(6))].join(','));
  }
}
writeFileSync(new URL('../../build/dual-heavy/angles.csv',import.meta.url),lines.join('\n')+'\n');
