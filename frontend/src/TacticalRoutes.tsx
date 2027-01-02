import type {Frame} from './types';

type Point=[number,number];
const attack=new Set(['artillery','demolish','disrupt','suppress','push','capture','breach','bypass','raid','siege','open','pin_low','pin_high','support','cover']);
const defend=new Set(['escort','fortress','intercept','recover_post','base','relieve','screen','hold','rescue']);
const icons={
  进攻:'M-2.3 .6L1.7-3.4L4-4L3.4-1.7L-.6 2.3Z M-3.3-.3L.3 3.3M-1.5 1.5L-3.7 3.7',
  巡逻:'M0 0C0-1 1.6-1 1.6.3C1.6 2.6-2.5 2.6-2.5-.3C-2.5-4.3 3.9-4.3 3.9.3C3.9 5.3-3 5.6-4 .8',
  防守:'M0-4L3.5-2.5V0Q3 3 0 4Q-3 3-3.5 0V-2.5Z',
  等待:'M-2-3V3M2-3V3',
};
const gap=(a:Point,b:Point)=>Math.hypot(a[0]-b[0],a[1]-b[1]);
function near(a:Point,b:Point):Point{
  const f=Math.min(.35,7/Math.max(.01,gap(a,b)));
  return [a[0]+(b[0]-a[0])*f,a[1]+(b[1]-a[1])*f];
}
// Round only the corners. The long spans still follow the chosen corridor.
function curve(path:Point[]){
  let d='M'+path[0];
  for(let i=1;i<path.length-1;i++){
    const p=path[i];
    d+='L'+near(p,path[i-1])+'Q'+p+' '+near(p,path[i+1]);
  }
  const end=path[path.length-1];
  if(path.length===2){
    const [x,y]=path[0],k=Math.min(.06,3/Math.max(1,gap(path[0],end)));
    return d+'Q'+[(x+end[0])/2-(end[1]-y)*k,(y+end[1])/2+(end[0]-x)*k]+' '+end;
  }
  return d+'L'+end;
}
export function TacticalRoutes({frame,width,height}:{frame:Frame;width:number;height:number}){
  const project=([x,y]:Point):Point=>[x*width/frame.court.width,y*height/frame.court.height];
  const robots=frame.robots.filter(r=>r.alive&&!r.red_card&&r.role!=='aerial');
  const occupied=robots.map(r=>project([r.x,r.y]));
  const paths=[],markers=[];
  for(const r of robots){
    const route=frame.ai_routes?.[r.id];
    if(!route?.points.length)continue;
    const patrol=route.job==='patrol'||route.job==='screen'&&r.role==='sentry';
    const kind=patrol?'巡逻':attack.has(route.job)?'进攻':defend.has(route.job)?'防守':'等待';
    const path=[project([r.x,r.y])];
    for(const p of route.points){
      const q=project(p);
      if(gap(path[path.length-1],q)>.5)path.push(q);
    }
    const target=path[path.length-1];
    // Offset a crowded label only. Keep the real destination on the line.
    let mark=target;
    for(let i=0;i<25;i++){
      const a=i*Math.PI/4,rad=i?16*Math.ceil(i/8):0;
      const p:Point=[target[0]+rad*Math.sin(a),target[1]-rad*Math.cos(a)];
      if(p[0]>=8&&p[0]<=width-8&&p[1]>=8&&p[1]<=height-8&&occupied.every(q=>gap(p,q)>=14)){
        mark=p;break;
      }
    }
    occupied.push(mark);
    if(gap(mark,target)>.5||path.length===1)path.push(mark);
    const color=r.team==='red'?'var(--r,#ec3239)':'var(--b,#2296f3)';
    paths.push(<path key={r.id} data-route={r.id} d={curve(path)} fill="none" stroke={color}
      strokeWidth="1.45" strokeLinecap="round" strokeLinejoin="round" opacity=".94"/>);
    markers.push(<g key={r.id} data-goal={kind} transform={'translate('+mark+')'}>
      <title>{(r.team==='red'?'红':'蓝')+r.slot+'号 · '+kind}</title>
      <circle r="6.3" fill="#08111c" stroke={color} strokeWidth="1.6"/>
      <path d={icons[kind]} stroke="#fff" strokeWidth={kind==='巡逻'?1.12:kind==='进攻'?1.25:1.55}
        strokeLinecap="round" strokeLinejoin="round" fill={kind==='进攻'?'#fff':'none'}/>
    </g>);
  }
  return <g className="mm-routes">{paths}{markers}</g>;
}
