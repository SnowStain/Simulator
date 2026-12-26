import * as T from 'three';

export const {PI,hypot,atan2,sin,cos,sqrt}=Math;
export const V=(x=0,y=0,z=0)=>new T.Vector3(x,y,z);
const Q=()=>new T.Quaternion(), X=V(1,0,0),Y=V(0,1,0),Z=V(0,0,1);
const rad=T.MathUtils.degToRad, {lerp,clamp}=T.MathUtils;
export const sides=[1,-1], axis=[Y,Z,X,Z,X,Z,X];
export const name=(s:number)=>s>0?'Right':'Left';
// Demo proportions from frames 0, 72, 1782. Dimensions in metres, +X forward, +Y up.
// A single folding spine raises both shoulders. The yoke stays level.
export const pivot=V(.117,.373,0),spine=.286,half=.128,upper=.212,fore=.201,tool=.121;
export const dock=.087,handle=.104,span=.142,bay=.108,seat=.19;
export const hub=(fold=0)=>pivot.clone().add(V(-spine*sin(fold),spine*cos(fold),0));
export const ease=(t:number,a:number,b:number)=>{const u=clamp((t-a)/(b-a),0,1);return u*u*(3-2*u)};
export const mix=(p:number[],q:number[],u:number)=>p.map((a,i)=>a+atan2(sin(q[i]-a),cos(q[i]-a))*u);

const pose=(s:number,yaw:number,elev:number,roll:number,bend:number,twist:number,pitch:number,last:number)=>[-s*yaw,elev,s*roll,bend,s*twist,pitch,s*last].map(rad);
export const openPose=(s:number)=>pose(s,50,-69,32,77,-22,s>0?44:-4,-19);
export const flat=(s:number)=>pose(s,90,0,0,0,0,0,-90);
// Keys correspond to changes of direction in the opening shot. Each arm has its own wrist.
export function deploy(t:number,s:number){
  const keys:[number,number[]][]=[
    [0,pose(s,32,0,-90,46,90,-4,6)],
    [.2,pose(s,41,5,-54,34,48,s>0?24:32,-16)],
    [.4,pose(s,59,7,-15,18,6,s>0?15:12,-27)],
    [.8,pose(s,74,6,2,20,-4,s>0?19:2,-24)],
    [1.2,pose(s,75,-9,10,41,-14,s>0?56:5,-35)],
    [1.6,pose(s,61,-42,25,68,-19,s>0?54:0,-28)],
    [2,openPose(s)],
  ];
  for(let i=1;i<keys.length;i++){
    const [b,q]=keys[i],[a,p]=keys[i-1];
    if(t<=b)return mix(p,q,ease(t,a,b));
  }
  return openPose(s);
}

// Solve a triangle with a specified elbow plane. Decompose the shoulder in Y-Z-X,
// hinge in Z and spherical wrist in X-Z-X. Jaw travel is separate from the seven axes.
export function solve(s:number,point:T.Vector3,orientation:T.Quaternion,fold=0,limit=false){
  const wrist=point.clone().sub(V(tool,0,0).applyQuaternion(orientation));
  const dir=wrist.sub(hub(fold)).sub(V(0,0,s*half));
  // The game can request points outside this video-fitted linkage. Stop short of
  // the singularities without stretching a link or moving the physics target.
  if(dir.lengthSq()<1e-16)dir.x=1e-7;
  const r=limit?clamp(dir.length(),Math.abs(upper-fore)+.0001,upper+fore-.0001):dir.length();
  if(r>upper+fore+1e-8||r<=Math.abs(upper-fore))throw Error('Wrist outside reach '+r);
  dir.normalize();
  const a=(upper**2-fore**2+r*r)/(2*r);
  const pole=V(0,-1,s*.84);
  pole.addScaledVector(dir,-pole.dot(dir));
  if(pole.lengthSq()<1e-14)pole.copy(X);
  pole.normalize();
  const elbow=dir.clone().multiplyScalar(a).addScaledVector(pole,sqrt(Math.max(0,upper**2-a*a)));
  const x=elbow.clone().normalize(),f=dir.multiplyScalar(r).sub(elbow).normalize();
  const z=x.clone().cross(f).normalize(),y=z.clone().cross(x);
  const shoulder=Q().setFromRotationMatrix(new T.Matrix4().makeBasis(x,y,z));
  const e=new T.Euler().setFromQuaternion(shoulder,'YZX');
  const bend=Math.acos(clamp(x.dot(f),-1,1));
  const relative=shoulder.multiply(Q().setFromAxisAngle(Z,bend)).invert().multiply(orientation);
  const d=X.clone().applyQuaternion(relative);
  const twist=atan2(d.z,d.y),pitch=atan2(hypot(d.y,d.z),d.x);
  const end=Q().setFromAxisAngle(X,twist).multiply(Q().setFromAxisAngle(Z,pitch)).invert().multiply(relative);
  return [e.y,e.z,e.x,bend,twist,pitch,2*atan2(end.x,end.w)];
}
const inward=(s:number)=>Q().setFromAxisAngle(Y,s*PI/2);
export const relaxed=(s:number)=>pose(s,58,-63,-19,53,14,-22,-18);
export function mount(t:number){
  const rise=ease(t,1.65,2.55),pull=ease(t,2.55,3.85);
  const origin=hub().add(V(lerp(.236,dock,pull),-.094*(1-rise),0));
  const grip=ease(t,1.15,1.6),release=ease(t,4.15,4.6);
  const clearance=.052*(1-ease(t,.72,1.15))+.082*ease(t,4.6,5.14);
  const arms=sides.map(s=>{
    const goal=origin.clone().add(V(handle,0,s*(span+clearance)));
    const q=solve(s,goal,inward(s));
    const move=t<.72?mix(relaxed(s),q,ease(t,0,.72)):mix(q,relaxed(s),ease(t,5.14,5.95));
    return {q:move,gap:.028-.02*(grip-release)};
  });
  return {arms,origin};
}

export function gripFrame(s:number){
  const lateral=s*cos(PI/6);
  return Q().setFromRotationMatrix(new T.Matrix4().makeBasis(V(0,.5,lateral),X,V(0,lateral,-.5)));
}
