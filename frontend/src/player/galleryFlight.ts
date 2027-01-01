// The gallery shortens the route to one base plate. Keep the lift and
// capture on the deck's eight-second clock and insert time only in flight.
const smooth=(a:number,b:number,t:number)=>{
  const x=Math.min(1,Math.max(0,(t-a)/(b-a)));
  return x*x*(3-2*x);
};
export const contactTime=5.2;
export const baseX=.91;
export const strikeSteps:[string,number][]=[
  ['起飞',3.8],['冲刺',4.9],['撞击',contactTime],['回弹',6.1],['回收',12],
];
export const deckTime=(t:number)=>t<3.8?t:t<8.2?3.8+.4*(t-3.8)/4.4:t-4;

export function strikePose(t:number,x:number,radius:number){
  // drone2027.rs DASH_STANDOFF, season2027.rs normal impulse and
  // config/rules.json drone_impact restitution and recovery time.
  const escape=.45,contact=baseX-radius,stand=contact-escape;
  const a=t-contactTime;
  let position=stand,bank=0;
  if(a<-.3){
    position=x+(stand-x)*smooth(3.68,4.82,t);
    bank=-.16*Math.sin(Math.PI*smooth(3.68,4.82,t));
  }else if(a<0){
    const u=1+a/.3;
    position=stand+escape*u*u;
    bank=-.26*Math.sin(Math.PI*u);
  }else if(a<3){
    const u=Math.min(1,a/(.3/.35));
    position=stand+escape*(1-u)**2;
    bank=.23*Math.sin(10*a)*Math.exp(-3*a);
  }else{
    position=stand+(x-stand)*smooth(8.2,8.76,t);
    bank=.16*Math.sin(Math.PI*smooth(8.2,8.76,t));
  }
  return {position,bank};
}

// Integral of the 62 rad/s spool and 120 rad/s free-flight speed used in
// CourtScene. Closed form makes paused frames and backwards seeks repeatable.
export function rotorAngle(t:number,launch:number,land:number,lead:number){
  const impulse=(start:number)=>{
    const u=Math.max(0,t-start);
    return u-(1-Math.exp(-10*u))/10;
  };
  return 62*impulse(launch-lead)+58*impulse(launch)-120*impulse(land);
}
