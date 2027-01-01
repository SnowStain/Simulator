import type {Object3D} from 'three';

// Millimetres in the chassis side plane. +X towards the rail pair, Y up.
// A is the upper bearing, D the DM4340P output shaft. AC is a diagonal.
const {sin,cos,hypot,atan2,acos,PI}=Math;
const rad=PI/180;
export const radius=76.9871472225,frontX=155;
export const savedY=radius-(139.79217636-68.54151313);
export const A=[-165,radius+128.8],D=[A[0]-85*cos(50*rad),A[1]-85*sin(50*rad)];
export function mechanism(t:number){
  const cx=D[0]+180*cos(t),cy=D[1]+180*sin(t);
  const x=cx-A[0],y=cy-A[1],d=hypot(x,y);
  const u=atan2(y,x)+acos(Math.min(1,(d*d+190**2-47**2)/(380*d)));
  const bx=A[0]+190*cos(u),by=A[1]+190*sin(u);
  const v=atan2(cy-by,cx-bx);
  const wx=bx+227*cos(v),wy=by+227*sin(v);
  const fx=A[0]+34*cos(u+54*rad),fy=A[1]+34*sin(u+54*rad);
  return {t,u,v,bx,by,cx,cy,wx,wy,fx,fy,spring:hypot(cx-fx,cy-fy),axis:atan2(cy-fy,cx-fx)};
}
// The saved configuration fixes the assembly branch. Stop before the inner
// tangency of the bearing circles. This is a rendering interval, not a stop.
// The saved pose is an intermediate pose. The 200 mm step stays
// within the closed branch up to the negative AD inclination.
const start=-50*rad;
const end=50*rad-acos((85**2+180**2-(190-47)**2)/(2*85*180));
// Both axles and all skins bisect the same fixed interval. A path in
// its first 12 levels always visits the same double-precision midpoint.
// Memoize just that height, without interpolating the actual linkage.
const heights=new Float64Array(1<<12).fill(NaN);
export function atHeight(y:number){
  let low=start,high=end,node=1;
  for(let i=0;i<25;i++){
    const mid=(low+high)/2;
    let h:number;
    if(node<heights.length){
      h=heights[node];
      if(Number.isNaN(h))heights[node]=h=mechanism(mid).wy;
    }else h=mechanism(mid).wy;
    if(h<y){low=mid;node=node*2+1;}
    else{high=mid;node*=2;}
  }
  return mechanism((low+high)/2);
}
export const level=atHeight(radius);
export function bindDogleg(asset:Object3D){
  if(asset.getObjectByName('Chassis')?.userData.rm27!=='dogleg')return null;
  const node=(s:string)=>{const n=asset.getObjectByName(s);if(!n)throw Error('Missing '+s);return n;};
  const wheel=[0,1,2,3].map(i=>node('Wheel_'+i));
  const arms=[0,1].map(i=>({
    upper:node('Thigh_'+i),lower:node('Shank_'+i),motor:node('DriveLink_'+i),
    tube:node('Cylinder_'+i),rod:node('Piston_'+i),rail:node('Slider_'+i),
  }));
  const xy=(n:Object3D,x:number,y:number)=>{n.position.x=x*.001;n.position.y=y*.001;};
  function pose(i:number,rear:number,front:number){
    const k=atHeight(rear),a=arms[i];
    a.upper.rotation.z=k.u;a.motor.rotation.z=k.t;
    xy(a.lower,k.bx,k.by);a.lower.rotation.z=k.v;
    xy(a.tube,k.fx,k.fy);a.tube.rotation.z=k.axis;
    xy(a.rod,k.cx,k.cy);a.rod.rotation.z=k.axis+PI;
    xy(wheel[i],k.wx,k.wy);xy(wheel[i+2],frontX,front);
    a.rail.position.y=front*.001;
    return k;
  }
  return {
    pose,
    // Like the court wheel sampler, convert from engine sides with i XOR 1.
    live(rest:number,suspension:((k:number)=>number)|null){
      for(let i=0;i<2;i++){
        const y=(j:number)=>radius+(suspension?1000*(rest-suspension(j^1)):0);
        pose(i,y(i),y(i+2));
      }
    },
    demo(progress:number){
      const y=radius+(savedY-radius)*progress;
      const k=pose(0,y,radius);pose(1,y,radius);
      const a=atan2(k.wy-radius,frontX-k.wx);
      asset.rotation.z=a;
      asset.position.set((frontX*(1-cos(a))+radius*sin(a))*.001,(radius*(1-cos(a))-frontX*sin(a))*.001,0);
    }
  };
}

