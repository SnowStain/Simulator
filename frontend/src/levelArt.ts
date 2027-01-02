import type {Robot,Season} from './types';

// RMUC 2026 finals, game 96, round 1. Both overlays use the same 32-unit
// artwork. In 2027 infantry earn XP and heavy robots level up through assembly.
export function shownLevel(r:Robot,season:Season){
  if(season==='2027'?r.role!=='infantry'&&r.role!=='heavy':r.role==='engineer'||r.role==='sentry')return 0;
  return Math.min(10,Math.max(1,Math.trunc(r.level||1)));
}

function insignia(level:number){
  const parts:{d:string;fill:string}[]=[];
  const add=(d:string,fill:string)=>parts.push({d,fill});
  const gold=level>=8,star=level>=4;
  const [light,mid,shade]=gold?['#fff2a4','#ffd050','#b67a24']:
    star?['#ffffff','#d4e4ed','#829baa']:['#ffd1a4','#d6956b','#905136'];
  const bars=gold?3:star?level-4:level;
  const y0=star?20-(bars-1)*2.7:16-(bars-1)*2;
  for(let i=0;i<bars;i++){
    const y=y0+i*4.7;
    add(`M6 ${y-4}l10 5.7 10-5.7v3.4L16 ${y+5.3} 6 ${y-.6}Z`,mid);
    add(`M6 ${y-4}l10 5.7v3.6L6 ${y-.6}Z`,shade);
    add(`M6 ${y-4}l10 5.7 10-5.7v1.2L16 ${y+3} 6 ${y-2.8}Z`,light);
  }
  if(gold&&level>=9){
    add('M1 11L9 16V21L4 18ZM31 11L23 16V21L28 18Z',mid);
    add('M1 11L9 16V17.5L2 13ZM31 11L23 16V17.5L30 13Z',light);
    if(level===10)add('M3 19L10 23V27L6 24ZM29 19L22 23V27L26 24Z',light);
  }
  if(star){
    const y=bars?y0-5:16;
    const points=Array.from({length:10},(_,i)=>{
      const a=i*Math.PI/5,r=(i%2?.46:1)*(bars?7.5:9.5);
      return [(16+r*Math.sin(a)).toFixed(2),(y-r*Math.cos(a)).toFixed(2)].join(' ');
    });
    add('M'+points.join('L')+'Z',mid);
    for(let i=0;i<10;i+=2)add(`M16 ${y}L${points[i]}L${points[(i+9)%10]}Z`,i===4||i===6?shade:light);
  }
  return parts;
}
export const levelArt=Array.from({length:11},(_,i)=>insignia(i));
