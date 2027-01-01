import {useEffect,useLayoutEffect,useMemo,useRef,type MutableRefObject} from 'react';
import {CollisionFlashes} from './collisionFlashes';
import type {SpriteRenderer} from './spriteRenderer';
import type {SpritePage} from './spriteVertices';
import {useFrame,useThree} from '@react-three/fiber';
import * as THREE from 'three';
import type {Frame,MatchEvent,Projectile,RenderFeed,TeamId} from './types';
import {baseProtected,outpostHolder} from './types';
import {terrainHeight} from './terrain';
import {REBOUND_LIFE,Ricochets} from './ricochets';
import {liveAlpha,robotWorld,sceneNow,toWorld} from './world';
import {options} from './player/options';

// Only 42 mm shots drive the recoil animation. Armour lamps read the simulation's per-face hit times.
export const pulses=new Map<string,number>();
export const pulse=(key:string,span=.22)=>{const t=pulses.get(key);return t===undefined?0:Math.max(0,1-(sceneNow()-t)/(span*1000));};

type RGB=[number,number,number];
const rgb=(hex:string):RGB=>{const c=new THREE.Color(hex).convertLinearToSRGB();return [c.r,c.g,c.b];};
const HOT=rgb('#fff5dc'),FLAME=rgb('#ffb04a'),EMBER=rgb('#ff5420'),SMOKE=rgb('#3e3b38'),ASH=rgb('#7c7873'),DUST=rgb('#a39683'),STEAM=rgb('#e2ebee'),GOLD=rgb('#ffd27a'),HEAL=rgb('#7dffa8');
const GLOW:Record<TeamId,RGB>={red:rgb('#ff6b4f'),blue:rgb('#4fb4ff')};
// Rulebook table 4-1. The mesh scale is the physical radius, for live and spent balls.
// RMUC table 4-1: fluorescent yellow-green TPU. The thin motion smear
// integrates a fraction of a video frame, independent of simulation ticks.
const EXPOSURE_17=1/110;
// Both rulebook_fire and fire_2027 start at 40 m and subtract path length each substep.
const RANGE_M=40;
export const shotOutlets=new WeakMap<Projectile,THREE.Vector3>();
// All rigs and tracers consume the same pair of simulation snapshots. Index
// them once, but always sample the muzzle again at the current render alpha.
class ShotIndex {
  previous=new Map<number,Projectile>();
  fresh=new Map<string,Projectile[]>();
  frame?:Frame;
  prior?:Frame|null;
  shots?:Projectile[];
  oldShots?:Projectile[];
  tick=-1;
  update(frame:Frame,prior:Frame|null){
    if(this.frame===frame&&this.tick===frame.tick&&this.prior===prior&&
      this.shots===frame.projectiles&&this.oldShots===prior?.projectiles)return this;
    this.frame=frame;this.tick=frame.tick;this.prior=prior;
    this.shots=frame.projectiles;this.oldShots=prior?.projectiles;
    this.previous.clear();
    if(this.oldShots)for(const p of this.oldShots)this.previous.set(p.id,p);
    for(const list of this.fresh.values())list.length=0;
    for(const p of this.shots){
      if(p.role==='hero'||p.role==='heavy'||this.previous.has(p.id))continue;
      let list=this.fresh.get(p.source);
      if(!list)this.fresh.set(p.source,list=[]);
      list.push(p);
    }
    return this;
  }
}
// liveSnapshotFeed replaces feed.current on every tick. The ref survives
// those replacements so the two maps and the per-robot lists can be reused.
const shotIndices=new WeakMap<MutableRefObject<RenderFeed>,ShotIndex>();
export function shotIndex(feed:MutableRefObject<RenderFeed>){
  let index=shotIndices.get(feed);
  if(!index)shotIndices.set(feed,index=new ShotIndex());
  return index;
}
const BALL=rgb('#adff29'),STREAK=rgb('#93ff21'),LUMINOUS=rgb('#e8fff6'),CALIBRE_SPLIT=(.0084+.02125)/2;
const ballVertex=`varying vec3 vNormal;varying float vHeavy;
void main(){
  vHeavy=step(${CALIBRE_SPLIT.toFixed(6)},length(instanceMatrix[0].xyz));
  vNormal=normalize(normalMatrix*mat3(instanceMatrix)*normal);
  gl_Position=projectionMatrix*modelViewMatrix*instanceMatrix*vec4(position,1.);
}`;
const ballFragment=`varying vec3 vNormal;varying float vHeavy;
void main(){
  float facing=abs(normalize(vNormal).z);
  vec3 small=mix(vec3(${BALL.join(',')})*.96,vec3(.91,1.,.47),facing*facing);
  vec3 large=mix(vec3(${LUMINOUS.join(',')}),vec3(1.),1.-facing);
  gl_FragColor=vec4(mix(small,large,vHeavy),mix(smoothstep(.0,.52,facing),1.-.38*facing,vHeavy));
}`;
const rand=(a:number,b:number)=>a+Math.random()*(b-a);
const randomDir=(out=new THREE.Vector3(),up=0)=>{const u=Math.random()*2-1,a=Math.random()*Math.PI*2,s=Math.sqrt(1-u*u);out.set(s*Math.cos(a),u,s*Math.sin(a));if(up)out.y=Math.abs(out.y)*up+out.y*(1-up);return out.normalize();};
const cone=(axis:THREE.Vector3,spread:number,out:THREE.Vector3)=>randomDir(out).multiplyScalar(spread).add(axis).normalize();
const aim=(yaw:number,pitch:number,out=new THREE.Vector3())=>out.set(Math.cos(yaw)*Math.cos(pitch),Math.sin(pitch),Math.sin(yaw)*Math.cos(pitch));
const UP=new THREE.Vector3(0,1,0);

type Sprite={p:THREE.Vector3;v:THREE.Vector3;age:number;life:number;s0:number;s1:number;c0:RGB;c1:RGB;a:number;drag:number;g:number;seed:number;fadeIn:number};
type Spark={p:THREE.Vector3;v:THREE.Vector3;age:number;life:number;w:number;tail:number;c0:RGB;c1:RGB;a:number;drag:number;g:number;floor:number};
type Flash={p:THREE.Vector3;c:THREE.Color;i:number;age:number;life:number;range:number};

// One contiguous upload per particle pool, limited to the live prefix.
function upload(attribute:THREE.BufferAttribute|THREE.InterleavedBuffer,count:number){
  if(!count)return;
  const size=count*('stride' in attribute?attribute.stride:attribute.itemSize);
  attribute.clearUpdateRanges();attribute.addUpdateRange(0,size);attribute.needsUpdate=true;
}
class SpritePool{
  private spare:Sprite[]=[];
  items:Sprite[]=[];geometry=new THREE.BufferGeometry();n=0;
  private buffer:THREE.InterleavedBuffer;
  constructor(readonly capacity:number,transient:number){
    this.buffer=new THREE.InterleavedBuffer(new Float32Array((capacity+transient)*9),9).setUsage(THREE.DynamicDrawUsage);
    for(const [name,offset,width] of [['position',0,3],['aColor',3,3],['aSize',6,1],['aAlpha',7,1],['aSeed',8,1]] as const)
      this.geometry.setAttribute(name,new THREE.InterleavedBufferAttribute(this.buffer,width,offset));
    this.geometry.setDrawRange(0,0);
  }
  add(s:Partial<Sprite>&{p:THREE.Vector3}){
    const slot=this.items.length>=this.capacity?this.items.shift():this.spare.pop();
    const seed=Math.random();
    const {age=0,life=.5,s0=.2,s1=.2,c0=HOT,c1=HOT,a=1,drag=0,g=0,fadeIn=0}=s;
    if(!slot){
      this.items.push({p:s.p.clone(),v:s.v?.clone()??new THREE.Vector3(),age,life,s0,s1,c0,c1,a,drag,g,seed:s.seed??seed,fadeIn});
      return;
    }
    slot.p.copy(s.p);
    if(s.v)slot.v.copy(s.v);else slot.v.set(0,0,0);
    slot.age=age;slot.life=life;slot.s0=s0;slot.s1=s1;slot.c0=c0;slot.c1=c1;
    slot.a=a;slot.drag=drag;slot.g=g;slot.seed=s.seed??seed;slot.fadeIn=fadeIn;
    this.items.push(slot);
  }
  // The worker consumes a packed copy and clears the births array synchronously.
  // Keep the objects for the next emit, never a reference to the transfer page.
  recycleBirths(){
    for(const item of this.items)this.spare.push(item);
  }
  write(p:THREE.Vector3,size:number,c0:RGB,c1:RGB,t:number,alpha:number,seed=0){
    if(this.n>=this.buffer.count)return;
    const a=this.buffer.array,i=this.n++*this.buffer.stride;
    a[i]=p.x;a[i+1]=p.y;a[i+2]=p.z;
    for(let k=0;k<3;k++)a[i+3+k]=c0[k]+(c1[k]-c0[k])*t;
    a[i+6]=size;a[i+7]=alpha;a[i+8]=seed;
  }
  step(dt:number){
    let j=0,drag=NaN,decay=1;
    for(const s of this.items){
      // The elapsed delta precedes a newly received event. Even a 40 ms
      // muzzle glint must get its first image on a slow frame.
      if(s.age>=s.life){this.spare.push(s);continue;}
      const t=s.age/s.life,grow=1-(1-t)*(1-t),fade=(s.fadeIn>0?Math.min(1,t/s.fadeIn):1)*Math.pow(1-t,1.3);
      this.write(s.p,s.s0+(s.s1-s.s0)*grow,s.c0,s.c1,t,s.a*fade,s.seed+.09*t);this.items[j++]=s;
      s.age+=dt;
      if(s.drag!==drag){drag=s.drag;decay=Math.exp(-drag*dt);}
      s.v.multiplyScalar(decay);s.v.y-=s.g*dt;s.p.addScaledVector(s.v,dt);
    }
    this.items.length=j;
  }
  append(page:SpritePage){
    const count=Math.min(page.count,this.buffer.count-this.n);
    if(!count)return;
    this.buffer.array.set(page.vertices.subarray(0,count*this.buffer.stride),this.n*this.buffer.stride);
    this.n+=count;
  }
  commit(){this.geometry.setDrawRange(0,this.n);upload(this.buffer,this.n);this.n=0;}
}

class SparkPool{
  private spare:Spark[]=[];
  private tail=new THREE.Vector3();private tint:RGB=[0,0,0];
  items:Spark[]=[];geometry=new THREE.InstancedBufferGeometry();n=0;
  private buffer:THREE.InstancedInterleavedBuffer;
  constructor(readonly capacity:number,transient:number){
    this.buffer=new THREE.InstancedInterleavedBuffer(new Float32Array((capacity+transient)*11),11).setUsage(THREE.DynamicDrawUsage);
    this.geometry.setAttribute('position',new THREE.BufferAttribute(new Float32Array([0,-1,0,0,1,0,1,-1,0,1,1,0]),3));this.geometry.setIndex([0,2,1,2,3,1]);
    for(const [name,offset,width] of [['aStart',0,3],['aEnd',3,3],['aColor',6,4],['aWidth',10,1]] as const)
      this.geometry.setAttribute(name,new THREE.InterleavedBufferAttribute(this.buffer,width,offset));
    this.geometry.instanceCount=0;
  }
  add(s:Partial<Spark>&{p:THREE.Vector3;v:THREE.Vector3}){
    const spark=this.items.length>=this.capacity?this.items.shift():this.spare.pop();
    const {p,v,age=0,life=.3,w=.014,tail=.03,c0=HOT,c1=EMBER,a=1,drag=1.5,g=9.8,floor=-Infinity}=s;
    if(!spark)this.items.push({p:p.clone(),v:v.clone(),age,life,w,tail,c0,c1,a,drag,g,floor});
    else{
      spark.p.copy(p);spark.v.copy(v);spark.age=age;spark.life=life;spark.w=w;spark.tail=tail;
      spark.c0=c0;spark.c1=c1;spark.a=a;spark.drag=drag;spark.g=g;spark.floor=floor;
      this.items.push(spark);
    }
  }
  write(from:THREE.Vector3,to:THREE.Vector3,width:number,c:RGB,alpha:number){
    if(this.n>=this.buffer.count)return;
    const a=this.buffer.array,i=this.n++*this.buffer.stride;
    a[i]=from.x;a[i+1]=from.y;a[i+2]=from.z;a[i+3]=to.x;a[i+4]=to.y;a[i+5]=to.z;
    a[i+6]=c[0];a[i+7]=c[1];a[i+8]=c[2];a[i+9]=alpha;a[i+10]=width;
  }
  step(dt:number){
    let j=0,drag=NaN,decay=1;const tail=this.tail,c=this.tint;
    for(const s of this.items){
      if((s.age+=dt)>=s.life){this.spare.push(s);continue;}
      // One emission produces adjacent sparks with the same drag.
      if(s.drag!==drag){drag=s.drag;decay=Math.exp(-drag*dt);}
      s.v.multiplyScalar(decay);s.v.y-=s.g*dt;s.p.addScaledVector(s.v,dt);
      if(s.p.y<s.floor){s.p.y=s.floor;if(s.v.y<0){s.v.y*=-.35;s.v.x*=.6;s.v.z*=.6;}}
      const t=s.age/s.life,mix=Math.min(1,t*1.6);for(let k=0;k<3;k++)c[k]=s.c0[k]+(s.c1[k]-s.c0[k])*mix;
      tail.copy(s.p).addScaledVector(s.v,-s.tail);this.write(tail,s.p,s.w,c,s.a*(1-t*t));this.items[j++]=s;
    }
    this.items.length=j;
  }
  commit(){this.geometry.instanceCount=this.n;upload(this.buffer,this.n);this.n=0;}
}

const spriteVertex=`attribute float aSize;attribute float aAlpha;attribute vec3 aColor;attribute float aSeed;uniform float uScale;varying vec3 vColor;varying float vAlpha;varying vec2 vAxis;
void main(){
  vec4 mv=modelViewMatrix*vec4(position,1.);
  gl_Position=projectionMatrix*mv;
  gl_PointSize=min(aSize*uScale/max(.05,-mv.z),480.);
  vColor=aColor;vAlpha=aAlpha;
  vAxis=vec2(cos(aSeed*6.283185),sin(aSeed*6.283185));
}`;
const glowFragment=`varying vec3 vColor;varying float vAlpha;
void main(){
  vec2 c=gl_PointCoord*2.-1.;
  float r=dot(c,c),falloff=max(0.,1.-r);
  float core=exp2(-24.*r),halo=falloff*falloff;
  float g=.8*core+.48*halo*halo+.12*halo;
  gl_FragColor=vec4(mix(vColor,vec3(1.),core*.55)*g*vAlpha,1.);
}`;
// Rotate the soft lobes once per puff. No per-fragment angle or sine
// calculations on the overlapping smoke quads close to the camera.
const smokeFragment=`varying vec3 vColor;varying float vAlpha;varying vec2 vAxis;
float lobe(vec2 p,float scale){return max(0.,1.-dot(p,p)*scale);}
#ifdef PUFF_DETAIL
float hashCell(vec2 xy){
  vec3 h=fract(xy.xyx*vec3(.1031,.103,.0973));
  h+=dot(h,h.yzx+31.32);
  return fract((h.x+h.y)*h.z);
}
float noise2d(vec2 q){
  vec2 p=floor(q),f=fract(q);
  f=f*f*(3.-2.*f);
  return mix(mix(hashCell(p),hashCell(p+vec2(1,0)),f.x),
             mix(hashCell(p+vec2(0,1)),hashCell(p+1.),f.x),f.y);
}
#endif
void main(){
  vec2 c=gl_PointCoord*2.-1.;
  vec2 p=vec2(dot(c,vAxis),dot(c,vec2(-vAxis.y,vAxis.x)));
  float m=.85*lobe(p,2.1)+.42*lobe(p-vec2(.31,.13),4.5)
         +.32*lobe(p+vec2(.25,.27),5.)+.27*lobe(p-vec2(-.17,.38),6.);
  #ifdef PUFF_DETAIL
    // Advect both scales with the puff, including while replaying slowly.
    // Suppress subpixel detail on distant hits.
    float detail=1.-smoothstep(.055,.18,fwidth(p.x)+fwidth(p.y));
    // Keep derivatives outside the branch. Noise cannot affect a transparent
    // corner or a fragment whose detail weight is already zero.
    if(m>0.&&detail>0.){
      vec2 q=4.5*p+vAxis*2.;
      m*=1.+detail*(.86*(noise2d(q)-.5)+.41*(noise2d(q*2.3)-.5));
    }
  #endif
  gl_FragColor=vec4(vColor*(.78+.36*(1.-gl_PointCoord.y)),smoothstep(0.,1.2,m)*vAlpha);
}`;
// Negative opacity tags a clipped 17 mm trail in the existing instance
// buffer. Its ends stop at the outlet and ball centre, without spark caps.
const sparkVertex=`attribute vec3 aStart;attribute vec3 aEnd;attribute vec4 aColor;attribute float aWidth;uniform float uScale;varying vec2 vCorner;varying vec4 vColor;
void main(){vec3 s=(modelViewMatrix*vec4(aStart,1.)).xyz,e=(modelViewMatrix*vec4(aEnd,1.)).xyz,p=mix(s,e,position.x),d=e-s;float len=length(d);d=len>1e-5?d/len:vec3(0.,1.,0.);
vec3 side=cross(d,normalize(p));float sl=length(side);side=sl>1e-4?side/sl:vec3(1.,0.,0.);float w=max(aWidth,1.6*max(.05,-p.z)/uScale);
float clipped=step(aColor.a,-.00001);
p+=side*position.y*w*.5+d*(position.x*2.-1.)*w*.5*(1.-clipped);gl_Position=projectionMatrix*vec4(p,1.);vCorner=position.xy;vColor=vec4(aColor.rgb,aColor.a*aWidth/w);}`;
const sparkFragment=`varying vec2 vCorner;varying vec4 vColor;
void main(){
  float along=vCorner.x;
  float across=1.-smoothstep(.08,.62+.38*along,abs(vCorner.y));
  float tip=vColor.a<0.?1.-smoothstep(.86,1.,along):1.;
  float a=across*along*(.4+.6*along)*abs(vColor.a)*tip;
  gl_FragColor=vec4(mix(vColor.rgb,vec3(1.),across*along*.52)*a,1.);
}`;

const LIGHTS=3;
const CONTACT=rgb('#c6d1d7'),CAPTURE=rgb('#7aebce');

// InstancedMesh initializes each slot to identity. This pool only translates
// and uniformly scales spheres, so the remaining ten components stay constant.
function writeBall(mesh:THREE.InstancedMesh,index:number,p:THREE.Vector3,radius:number){
  const a=mesh.instanceMatrix.array,i=index*16;
  a[i]=a[i+5]=a[i+10]=radius;
  a[i+12]=p.x;a[i+13]=p.y;a[i+14]=p.z;
}

class FxWorld{
  // Limit secondary debris at spawn. Never thin live projectiles, rebounds,
  // armour hits or referee signals, even when several robots fire together.
  constructor(readonly density=1,readonly lightCount=LIGHTS,private shots=new ShotIndex()){}
  glow=new SpritePool(1100,320);smoke=new SpritePool(800,0);sparks=new SparkPool(1000,320);
  renderer?:SpriteRenderer;
  flashes:Flash[]=[];later:{at:number;run:()=>void}[]=[];emitters=new Map<string,number>();
  court:Frame['court']|null=null;time=0;
  private v=new THREE.Vector3();private w=new THREE.Vector3();private robot=new THREE.Vector3();

  private rebounds=new Ricochets();
  private head=new THREE.Vector3();private tail=new THREE.Vector3();
  private velocity=new THREE.Vector3();
  private collisionFlashes=new CollisionFlashes();
  clear(){this.renderer?.clear();this.collisionFlashes.clear();this.rebounds.clear();pulses.clear();this.time=0;this.glow.items=[];this.smoke.items=[];this.sparks.items=[];this.flashes=[];this.later=[];this.emitters.clear();}
  ground(x:number,z:number){const a=this.court;return a?terrainHeight(a,x+a.width/2,z+a.height/2):0;}
  light(p:THREE.Vector3,color:RGB|string,i:number,life:number,range=8){
    if(!this.lightCount)return;
    const c=typeof color==='string'?new THREE.Color(color):new THREE.Color().setRGB(...color,THREE.SRGBColorSpace);
    this.flashes.push({p:p.clone(),c,i,age:0,life,range});if(this.flashes.length>8)this.flashes.shift();
  }
  muzzle(p:THREE.Vector3,dir:THREE.Vector3,heavy:boolean){
    // The small ball itself provides the light once it leaves the feed.
    if(!heavy)return;
    this.glow.add({p,v:this.velocity.copy(dir).multiplyScalar(.5),life:.04,s0:.10,s1:.025,c0:LUMINOUS,c1:LUMINOUS,a:.5});
    if(this.flashes.length<this.lightCount)this.light(p,LUMINOUS,.15,.05,1);
    if(this.density<.5)return;
    this.smoke.add({p,v:this.velocity.copy(dir).multiplyScalar(.25),life:.22,s0:.035,s1:.12,c0:DUST,c1:DUST,a:.06,drag:3,fadeIn:.1});
  }
  ricochet(p:THREE.Vector3,e:MatchEvent){
    this.rebounds.add(e);
    // A scored strike also sends an impact at the same point. The spent
    // ball carries the direction. Only the scoring event emits sparks.
    const v=e.rebound;
    if(!v||this.density<.5)return;
    const heavy=(e.radius??0)>=CALIBRE_SPLIT;
    const drift=new THREE.Vector3(v.vx,v.vz,v.vy).normalize().multiplyScalar(heavy?.55:.32);
    drift.y+=.12;
    this.smoke.add({p,v:drift,life:.25,s0:.035,s1:heavy?.23:.13,c0:CONTACT,c1:DUST,a:heavy?.22:.13,drag:3,fadeIn:.08});
    // Dust ejected along the measured rebound, sharing the existing smoke
    // batch. An unscored contact must never look like a glowing armour hit.
    if(this.density<1)return;
    const speed=Math.min(1.7,Math.hypot(v.vx,v.vy,v.vz)*.12);
    for(let i=0;i<(heavy?6:3);i++){
      const velocity=randomDir(this.velocity,.65).multiplyScalar(.42).addScaledVector(drift,speed);
      this.smoke.add({p,v:velocity,life:rand(.14,.29),s0:.014,s1:heavy?.068:.04,
        c0:CONTACT,c1:DUST,a:.42,drag:3.5,g:2.6});
    }
  }
  strike(p:THREE.Vector3,normal:THREE.Vector3|null,heavy:boolean,team?:TeamId){
    const floor=this.ground(p.x,p.z),tint=team?GLOW[team]:GOLD;
    // Keep the white core on the contact; a dimmer rim reads the target
    // colour without bleaching the number, the floor or adjacent armour.
    this.glow.add({p,life:heavy?.12:.085,s0:heavy?.29:.16,s1:.06,c0:HOT,c1:GOLD,a:.94});
    this.glow.add({p,life:heavy?.18:.13,s0:heavy?.44:.27,s1:heavy?.52:.34,c0:tint,c1:tint,a:.29});
    for(let i=0;i<(heavy?9:4)*this.density;i++){
      const v=(normal?cone(normal,1.1,this.velocity):randomDir(this.velocity,.4)).multiplyScalar(rand(1.6,heavy?5:3.6));
      this.sparks.add({p,v,life:rand(.09,heavy?.26:.18),w:rand(.006,.011),tail:.022,
        c0:HOT,c1:GOLD,a:.86,drag:3,floor});
    }
    if(heavy)this.light(p,GOLD,1.25,.15,1.25);
  }
  explode(p:THREE.Vector3,team:TeamId,k=1,vx=0,vz=0){
    // A short electrical discharge with metal flecks. The physical robot
    // stays on the field; a detonation must not imply detached model parts.
    const floor=this.ground(p.x,p.z),tint=GLOW[team];
    this.light(this.w.copy(p).setY(p.y+.18),tint,3.8*k,.32,1.75*k);
    this.glow.add({p,life:.13,s0:.46*k,s1:.7*k,c0:HOT,c1:GOLD,a:.9});
    this.glow.add({p,life:.32,s0:.68*k,s1:1.08*k,c0:tint,c1:tint,a:.48});
    for(let i=0;i<20*k*this.density;i++){
      const v=randomDir(this.velocity,.68).multiplyScalar(rand(1.8,5.6)*Math.sqrt(k));
      v.x+=vx*.38;v.z+=vz*.38;
      this.sparks.add({p,v,life:rand(.22,.52),w:rand(.007,.014),tail:rand(.018,.04),
        c0:i%3?HOT:tint,c1:i%3?FLAME:tint,a:.88,drag:2.1,floor});
    }
    for(let i=0;i<6*k*this.density;i++){
      const q=randomDir(this.velocity).multiplyScalar(.14*k).add(p);
      const v=this.w.set(rand(-.36,.36)+vx*.12,rand(.35,.92),rand(-.36,.36)+vz*.12);
      this.smoke.add({p:q,v,life:rand(.7,1.35),s0:.17*k,s1:rand(.55,.87)*k,c0:SMOKE,c1:ASH,a:.32,drag:1.2,g:-.15,fadeIn:.13});
    }
  }

  // Short rising ticks mark the footprint in four groups. Sample individual
  // feet on the measured slope only on spawn. No horizontal billboard can
  // protrude from the step or wash out the field markings.
  signal(p:THREE.Vector3,color:RGB,radius:number,lift:number,life:number){
    const base=this.ground(p.x,p.z);
    for(let i=0;i<4;i++)for(let j=-1;j<=1;j++){
      const angle=(i+.5)*Math.PI/2+j*.15,x=p.x+Math.cos(angle)*radius,z=p.z+Math.sin(angle)*radius;
      const floor=this.ground(x,z);
      if(Math.abs(floor-base)>.16)continue;
      const speed=lift*(j?.65:1);
      this.sparks.add({p:new THREE.Vector3(x,floor+.055,z),v:this.velocity.set(0,speed,0),
        w:j?.014:.022,tail:.11,life,c0:color,c1:color,a:j?.56:.85,g:0,drag:1.65,floor});
    }
  }
  respawn(p:THREE.Vector3,team:TeamId){
    this.signal(p,GLOW[team],.56,1.32,.74);
    this.light(this.w.copy(p).setY(p.y+.48),GLOW[team],1.55,.65,1.45);
  }
  levelUp(p:THREE.Vector3){this.signal(p,GOLD,.49,.94,.55);}
  heal(p:THREE.Vector3){
    this.signal(p,HEAL,.5,1.08,.68);
    this.light(this.w.copy(p).setY(p.y+.4),HEAL,.92,.58,1.16);
  }
  supply(p:THREE.Vector3){this.signal(p,GOLD,.42,.62,.36);}
  steam(p:THREE.Vector3,count=8){
    for(let i=0;i<count*this.density;i++)this.smoke.add({p,v:randomDir(this.velocity,.8).multiplyScalar(rand(.2,.6)).add(this.w.set(0,rand(.6,1.2),0)),life:rand(.8,1.4),s0:.1,s1:.7,c0:STEAM,c1:STEAM,a:.42,drag:1.6,g:-.4,fadeIn:.1});
  }
  burst(p:THREE.Vector3,color:RGB,count:number){
    this.glow.add({p,life:.22,s0:.48,s1:1.1,c0:HOT,c1:color,a:.62});this.light(p,color,4,.4,2.5);
    for(let i=0;i<count*this.density;i++)this.sparks.add({p,v:randomDir(this.velocity).multiplyScalar(rand(2.5,4.5)),life:rand(.58,.95),w:.014,tail:.04,c0:HOT,c1:color,drag:1.2,g:3});
  }

  // Robots render one frame behind the newest state, so event positions are shifted by the robot's rendered offset.
  rendered(feed:RenderFeed,id:string|undefined,alpha:number){
    const r=feed.frame?.robots.find(r=>r.id===id);if(!r)return null;
    robotWorld(feed,r,alpha,this.robot);return {r,offset:this.robot.clone().sub(toWorld(feed.frame!.court,r.x,r.y,r.z))};
  }
  spawn(e:MatchEvent,feed:RenderFeed,alpha:number){
    // 17 mm shots have no gimbal recoil travel. The moving tracer is their only launch effect.
    if(e.type==='shot'&&e.role!=='hero'&&e.role!=='heavy')return;
    const f=feed.frame!,now=sceneNow();
    const p=toWorld(f.court,e.x??f.court.width/2,e.y??f.court.height/2,e.z??.5);
    if(e.type==='shot'){
      const s=this.rendered(feed,e.robot,alpha);if(!s)return;pulses.set('shot:'+s.r.id,now);
      const dir=aim(e.angle??s.r.aim,e.pitch??s.r.pitch??0),reach=s.r.muzzle_reach_m??.3;
      p.add(s.offset);if(!e.muzzle_origin)p.addScaledVector(this.v.set(dir.x,0,dir.z),reach);this.muzzle(p,dir,e.role==='hero'||e.role==='heavy');
    }else if(e.type==='impact')this.ricochet(p,e);
    else if(e.type==='hit'){
      const s=this.rendered(feed,e.robot,alpha);if(s)p.add(s.offset);
      const normal=s?p.clone().sub(this.robot.setY(p.y)):UP.clone();if(normal.lengthSq()<1e-4)normal.copy(UP);
      this.strike(p,normal.normalize(),(e.damage??0)>=60,s?.r.team||(e.team==='red'?'blue':'red'));
    }else if(e.type==='base_hit'||e.type==='outpost_hit'){
      this.strike(p,null,(e.damage??0)>=100||!!e.weakspot);
    }else if(e.type==='destroy'||e.type==='explosion'){
      const s=this.rendered(feed,e.robot,alpha),team=s?.r.team||e.team||'red';
      if(s){
        if(e.type==='destroy')p.copy(this.robot).setY(this.robot.y+(s.r.armor_center_z_m??.3));
        else p.add(s.offset);
      }
      this.explode(p,team,e.type==='destroy'?1:.6,s?.r.vx,s?.r.vy);
    }else if(e.type==='collision'){
      const k=THREE.MathUtils.clamp((e.impulse_n_s??20)/40,.25,1);
      const floor=this.ground(p.x,p.z)+.05;
      for(let i=0;i<(2+k*4)*this.density;i++)this.smoke.add({p:this.velocity.copy(p).setY(floor),v:this.w.set(rand(-1,1),rand(.1,.3),rand(-1,1)).multiplyScalar(.4+k*.5),life:rand(.35,.6),s0:.08,s1:.18+k*.25,c0:DUST,c1:DUST,a:.2,drag:2.5,fadeIn:.1});
      if(k>.6 && (!e.robot || this.collisionFlashes.start(e.robot,e.tick,f.dt)))this.strike(p,null,false);
    }else if(['respawn','level_up','overheat','remote_heal','ammo_purchase'].includes(e.type)){
      const s=this.rendered(feed,e.robot,alpha);if(!s)return;const base=this.robot.clone();
      if(e.type==='respawn')this.respawn(toWorld(f.court,s.r.x,s.r.y,s.r.z),s.r.team);
      else if(e.type==='level_up')this.levelUp(base);
      else if(e.type==='remote_heal')this.heal(base);
      else if(e.type==='ammo_purchase')this.supply(base);
      else this.steam(base.setY(base.y+(s.r.muzzle_height_m??.5)).addScaledVector(aim(s.r.aim,0),s.r.muzzle_reach_m??.3));
    }else if(e.type==='outpost_rebuilt'&&e.team){
      const o=f.outposts?.[e.team];if(o)this.respawn(toWorld(f.court,o.x,o.y,o.z??0),e.team);
    }else if(e.type==='finish'&&e.winner){
      const b=f.bases[e.winner],home=toWorld(f.court,b.x,b.y,b.z??0);
      for(let i=0;i<4;i++)this.later.push({at:this.time+i*.38,run:()=>this.burst(home.clone().add(this.w.set(rand(-2,2),rand(4,6.5),rand(-2,2))),GLOW[e.winner!],60)});
    }else if(e.type==='skill'||e.type==='capture')this.signal(p,CAPTURE,.68,1.15,.65);
  }

  emit(feed:RenderFeed,alpha:number,dt:number){
    for(const r of feed.frame?.robots||[]){
      if(r.max_hp<=0)continue;
      const low=r.alive&&r.hp/r.max_hp<.3,rate=(r.alive?low?2.5:0:4)+(r.alive&&r.overheated?6:0);
      if(!rate){this.emitters.delete(r.id);continue;}
      let acc=(this.emitters.get(r.id)??Math.random())+dt*rate*this.density;
      if(acc>=1)robotWorld(feed,r,alpha,this.robot);
      for(;acc>=1;acc--){
        const p=this.robot.clone().add(this.w.set(rand(-.15,.15),.35,rand(-.15,.15)));
        if(r.alive&&r.overheated&&(!low||Math.random()<.7))this.steam(p.setY(this.robot.y+(r.muzzle_height_m??.5)),1);
        else if(r.alive)this.smoke.add({p,v:this.velocity.set(rand(-.1,.1),rand(.5,.9),rand(-.1,.1)),life:rand(1,1.5),s0:.1,s1:.55,c0:ASH,c1:ASH,a:.28,drag:.8,g:-.1,fadeIn:.15});
        else{
          this.smoke.add({p,v:this.velocity.set(rand(-.15,.15),rand(.7,1.2),rand(-.15,.15)),life:rand(1.25,1.85),s0:.13,s1:.69,c0:SMOKE,c1:ASH,a:.35,drag:.8,g:-.15,fadeIn:.12});
          if(Math.random()<.25)this.glow.add({p,v:this.velocity.set(rand(-.3,.3),rand(.6,1.4),rand(-.3,.3)),life:rand(.6,1.1),s0:.05,s1:.015,c0:FLAME,c1:EMBER,a:.9,drag:.5});
        }
      }
      this.emitters.set(r.id,acc);
    }
  }

  tracers(feed:RenderFeed,alpha:number,balls?:THREE.InstancedMesh){
    const f=feed.frame;if(!f)return;
    const {previous}=this.shots.update(f,feed.previous);
    const {head,tail}=this;let count=0;
    const span=feed.previous&&f.time>feed.previous.time?f.time-feed.previous.time:f.dt;
    for(const p of f.projectiles){
      if(count>=320)break;
      const old=previous.get(p.id),heavy=p.role==='hero'||p.role==='heavy',back=old?0:(1-alpha)*f.dt;
      if(old)toWorld(f.court,old.x+(p.x-old.x)*alpha,old.y+(p.y-old.y)*alpha,old.z+(p.z-old.z)*alpha,head);
      else if(heavy)toWorld(f.court,p.x-p.vx*back,p.y-p.vy*back,p.z-p.vz*back,head);
      this.v.set(p.vx,p.vz,p.vy);const speed=this.v.length();if(speed<1e-3)continue;
      if(heavy)tail.copy(head).addScaledVector(this.v,-Math.min(.035,.9/speed));
      else {
        // A shot can start on any of the six substeps. Do not draw it before
        // launch or project the exposure back through the speed sensor.
        const age=Number.isFinite(p.remaining)?(RANGE_M-p.remaining)/speed:Infinity;
        const elapsed=age-(1-alpha)*span;
        if(elapsed < -1e-6)continue;
        // Keep the first 60 Hz exposure connected to the lip, then
        // shorten smoothly to the normal in-flight smear.
        const exposure=Math.min(Math.max(0,elapsed),Math.max(EXPOSURE_17,1/30-elapsed));
        const outlet=!old&&age>0&&age<=span+1e-3?shotOutlets.get(p):undefined;
        if(!old)toWorld(f.court,p.x,p.y,p.z,head);
        if(outlet&&alpha<=1){
          const t=Math.max(0,elapsed)/age;
          tail.lerpVectors(outlet,head,Math.max(0,t-exposure/age));
          head.lerp(outlet,1-t);
        }else{
          if(!old)head.addScaledVector(this.v,-Math.min(age,(1-alpha)*span));
          tail.copy(head).addScaledVector(this.v,-exposure);
        }
      }
      this.sparks.write(tail,head,heavy?.045:p.radius*3.1,heavy?LUMINOUS:STREAK,heavy?.95:-1);
      const color=heavy?LUMINOUS:BALL;
      this.glow.write(head,heavy?.14:p.radius*9.5,color,color,0,heavy?.65:.67);
      if(balls)writeBall(balls,count++,head,p.radius);
    }
    // Live shots always have priority in the original 320-instance draw.
    if(balls)for(let i=0;i<this.rebounds.count&&count<320;i++){
      const b=this.rebounds.slots[i],fade=Math.min(1,(REBOUND_LIFE-b.age)*5),color=b.radius>=CALIBRE_SPLIT?LUMINOUS:BALL;
      toWorld(f.court,b.x,b.y,b.z,head);
      this.v.set(b.vx,b.vz,b.vy);
      const heavy=b.radius>=CALIBRE_SPLIT;
      tail.copy(head).addScaledVector(this.v,-Math.min(b.age,heavy?.022:EXPOSURE_17));
      this.sparks.write(tail,head,b.radius*1.7,heavy?color:STREAK,(heavy?.65:.39)*fade);
      this.glow.write(head,b.radius*6,color,color,0,(heavy?.55:.12)*fade);
      writeBall(balls,count++,head,b.radius);
    }
    if(balls){balls.count=count;upload(balls.instanceMatrix,count);}
  }

  step(dt:number,feed:RenderFeed,alpha:number,balls?:THREE.InstancedMesh){
    this.time+=dt;
    for(let i=0;i<this.later.length;){
      const job=this.later[i];if(job.at>this.time){i++;continue;}
      this.later.splice(i,1);job.run();
    }
    if(feed.frame)this.rebounds.step(feed.frame.court,dt);
    if(feed.frame){this.court=feed.frame.court;this.emit(feed,alpha,dt);this.tracers(feed,alpha,balls);}
    if(this.renderer){
      this.glow.recycleBirths();this.smoke.recycleBirths();
      const page=this.renderer.draw(dt,this.glow.items,this.smoke.items);
      this.glow.append(page.glow);this.smoke.append(page.smoke);
    }else{
      this.glow.step(dt);this.smoke.step(dt);
    }
    this.sparks.step(dt);
    this.glow.commit();this.smoke.commit();this.sparks.commit();
  }
  writeLights(lights:(THREE.PointLight|null)[],dt:number){
    if(!this.lightCount)return;
    let n=0;
    for(const flash of this.flashes)if((flash.age+=dt)<flash.life)this.flashes[n++]=flash;
    this.flashes.length=n;
    if(n>1)this.flashes.sort((a,b)=>b.i*(1-b.age/b.life)-a.i*(1-a.age/a.life));
    for(let i=0;i<lights.length;i++){
      const light=lights[i];if(!light)continue;
      const f=this.flashes[i];if(!f){light.intensity=0;continue;}
      light.position.copy(f.p);light.color.copy(f.c);light.distance=f.range;light.intensity=f.i*Math.pow(1-f.age/f.life,2);
    }
  }
}

// Transparent centres leave the physical lamps, numbers and shadows intact.
// Both surfaces use the front faces only, without a second additive back wall.
const shieldVertex=`varying vec3 vPos;varying vec3 vNormal;varying vec3 vView;
void main(){
  vPos=position;
  vec4 mv=modelViewMatrix*vec4(position,1.);
  vNormal=normalMatrix*normal;vView=-mv.xyz;
  gl_Position=projectionMatrix*mv;
}`;
const shieldSurface=`uniform vec3 uColor;varying vec3 vPos;varying vec3 vNormal;varying vec3 vView;
float rim(){
  float facing=clamp(dot(normalize(vNormal),normalize(vView)),0.,1.);
  return 1.-smoothstep(.025,.46,facing);
}`;
export function shieldSurfaceFor(team:TeamId){
  return {transparent:true,depthWrite:false,vertexShader:shieldVertex,
    uniforms:{uColor:{value:new THREE.Vector3(...GLOW[team])},uTime:{value:0}},
    fragmentShader:shieldSurface+`uniform float uTime;
    void main(){
      vec3 n=normalize(vPos);
      float edge=rim(),falloff=1.-smoothstep(.42,.96,abs(n.y));
      float pulse=.85+.15*cos(4.*uTime);
      gl_FragColor=vec4(uColor,edge*edge*falloff*pulse*.44);
    }`};
}

// A thin contour descends when base protection breaks, and ascends on
// restoration. Use the recorded protection transition, including changes of
// control in the 2027 rules. Only the moving edge brightens.
function baseShield(team:TeamId){
  return new THREE.ShaderMaterial({vertexShader:shieldVertex,transparent:true,depthWrite:false,
    uniforms:{uColor:{value:new THREE.Vector3(...GLOW[team])},uAlpha:{value:0},uHeight:{value:0}},
    fragmentShader:shieldSurface+`uniform float uAlpha,uHeight;
    void main(){
      vec3 n=normalize(vPos);
      float dy=abs(n.y-uHeight),pixel=max(.002,fwidth(n.y));
      float line=1.-smoothstep(.006,.009+pixel,dy);
      float band=1.-smoothstep(0.,.16,dy);
      float shell=1.-smoothstep(uHeight,uHeight+.05,n.y);
      float edge=rim();
      float azimuth=atan(n.z,n.x);
      float ticks=smoothstep(.35,.65,cos(azimuth*48.))*(1.-smoothstep(.02,.035,n.y));
      float alpha=(.036+.35*edge+.45*ticks)*shell+.56*line+.15*band;
      gl_FragColor=vec4(mix(uColor,vec3(1.),.32*line),min(1.,alpha)*uAlpha);
    }`});
}
type DomeState={mode:'idle'|'break'|'form';age:number;hp:number;baseHp:number;shield:number;holder:TeamId};

function createEffects(level:typeof options.effects,shots:ShotIndex){
  if(level==='low')return new FxWorld(.25,0,shots);
  if(level==='medium')return new FxWorld(.55,1,shots);
  return new FxWorld(1,LIGHTS,shots);
}

export function Effects({feed,createRenderer}:{feed:MutableRefObject<RenderFeed>;
    createRenderer?:(canvas:HTMLCanvasElement,glow:number,smoke:number)=>SpriteRenderer|undefined}){
  const canvas=useThree(state=>state.gl.domElement);
  const lastEvents=useRef<MatchEvent[]|null>(null);
  const fx=useMemo(()=>createEffects(options.effects,shotIndex(feed)),[feed]),seen=useRef(new Set<string>()),generation=useRef(''),balls=useRef<THREE.InstancedMesh>(null),lights=useRef<(THREE.PointLight|null)[]>([]);
  const domes=useRef<Record<TeamId,THREE.Mesh|null>>({red:null,blue:null}),domeState=useRef<Record<TeamId,DomeState>>({red:{mode:'idle',age:0,hp:-1,baseHp:-1,shield:-1,holder:'red'},blue:{mode:'idle',age:0,hp:-1,baseHp:-1,shield:-1,holder:'blue'}});
  const domeMaterials=useMemo(()=>({red:baseShield('red'),blue:baseShield('blue')}),[]);
  const dome=useMemo(()=>new THREE.SphereGeometry(1.25,48,24,0,Math.PI*2,0,Math.PI/2),[]);
  useEffect(()=>()=>{dome.dispose();domeMaterials.red.dispose();domeMaterials.blue.dispose();},[dome,domeMaterials]);
  const assets=useMemo(()=>{
    const uniforms={uScale:{value:800}};
    const pools={uniforms,
      glow:new THREE.ShaderMaterial({uniforms,vertexShader:spriteVertex,fragmentShader:glowFragment,transparent:true,depthWrite:false,blending:THREE.AdditiveBlending}),
      smoke:new THREE.ShaderMaterial({uniforms,defines:options.effects==='high'?{PUFF_DETAIL:1}:{},
        vertexShader:spriteVertex,fragmentShader:smokeFragment,transparent:true,depthWrite:false}),
      spark:new THREE.ShaderMaterial({uniforms,vertexShader:sparkVertex,fragmentShader:sparkFragment,transparent:true,depthWrite:false,blending:THREE.AdditiveBlending}),
      ball:new THREE.SphereGeometry(1,18,12),plastic:new THREE.ShaderMaterial({vertexShader:ballVertex,fragmentShader:ballFragment,transparent:true,depthWrite:false})};
    // The station renders each lens into its own viewport. Scaling particles
    // against the window would turn a muzzle flash into a full drone frame.
    const fitLens:THREE.Material['onBeforeRender']=(gl,_,eye)=>{
      const target=gl.getRenderTarget();
      if(target)uniforms.uScale.value=.5*target.viewport.w*eye.projectionMatrix.elements[5];
    };
    pools.glow.onBeforeRender=pools.smoke.onBeforeRender=pools.spark.onBeforeRender=fitLens;
    return pools;
  },[]);
  useLayoutEffect(()=>{if(balls.current){balls.current.count=0;balls.current.instanceMatrix.setUsage(THREE.DynamicDrawUsage);}},[]);
  useLayoutEffect(()=>{
    fx.renderer=createRenderer?.(canvas,fx.glow.capacity,fx.smoke.capacity);
    return ()=>{fx.renderer?.dispose();fx.renderer=undefined;};
  },[fx,canvas,createRenderer]);
  useEffect(()=>()=>{for(const item of [assets.glow,assets.smoke,assets.spark,assets.ball,assets.plastic,
    fx.glow.geometry,fx.smoke.geometry,fx.sparks.geometry])item.dispose();},[assets,fx]);
  useFrame(({camera,size,gl},delta)=>{
    const current=feed.current,f=current.frame,alpha=liveAlpha(current);
    const dt=current.paused?0:Math.min(delta,.05)*current.speed;
    if(generation.current!==current.generation){generation.current=current.generation;fx.clear();seen.current.clear();lastEvents.current=null;for(const d of Object.values(domeState.current))Object.assign(d,{mode:'idle',age:0,hp:-1,baseHp:-1,shield:-1});}
    assets.uniforms.uScale.value=size.height*gl.getPixelRatio()/(2*Math.tan(((camera as THREE.PerspectiveCamera).fov||42)*Math.PI/360));
    if(f&&lastEvents.current!==current.events){
      fx.court=f.court;
      lastEvents.current=current.events;
      for(const e of current.events){
        const key=e.id||`${e.tick}:${e.type}:${e.robot}:${e.x}:${e.y}`;
        if(seen.current.has(key))continue;
        seen.current.add(key);
        fx.spawn(e,current,alpha);
      }
    }
    if(f)for(const team of ['red','blue'] as const){
      const d=domeState.current[team],outpost=f.outposts?.[team],base=f.bases[team],mesh=domes.current[team],u=domeMaterials[team].uniforms;
      if(!outpost||!mesh)continue;
      const shield=base.hp>0&&baseProtected(f,team)?1:0;
      if(d.hp>=0&&!current.paused){
        // The outpost bursts in the colour of the team that held it.
        if(d.hp>0&&outpost.hp<=0){
          const top=toWorld(f.court,outpost.x,outpost.y,(outpost.z??0)+1.1),held=d.holder;
          fx.explode(top,held,1.35);
          for(let i=0;i<3;i++)fx.later.push({at:fx.time+.18+i*.22,run:()=>fx.burst(top.clone().add(new THREE.Vector3(rand(-.4,.4),rand(0,.8),rand(-.4,.4))),GLOW[held],22)});
        }
        if(d.shield===1&&!shield&&base.hp>0)Object.assign(d,{mode:'break',age:0});
        else if(d.shield===0&&shield)Object.assign(d,{mode:'form',age:0});
        if(d.baseHp>0&&base.hp<=0){
          const where=toWorld(f.court,base.x,base.y,base.z??0);
          fx.explode(where.clone().setY(where.y+.8),team,2.2);
          for(let i=0;i<6;i++)fx.later.push({at:fx.time+.25+i*.3,run:()=>fx.explode(where.clone().add(new THREE.Vector3(rand(-.9,.9),rand(.3,1.6),rand(-.9,.9))),team,.8)});
        }
      }
      d.hp=outpost.hp;d.baseHp=base.hp;d.shield=shield;if(outpost.hp>0)d.holder=outpostHolder(f,team);
      if(d.mode==='idle'){mesh.visible=false;continue;}
      d.age+=dt;mesh.visible=true;toWorld(f.court,base.x,base.y,base.z??0,mesh.position);
      const t=d.age;
      if(d.mode==='break'){
        u.uHeight.value=1-THREE.MathUtils.smoothstep(t,.18,1.12);
        u.uAlpha.value=Math.min(1,t/.14)*(1-THREE.MathUtils.smoothstep(t,.93,1.23));
        if(t>=1.23)d.mode='idle';
      }else{
        u.uHeight.value=THREE.MathUtils.smoothstep(t,0,.88);
        u.uAlpha.value=1-THREE.MathUtils.smoothstep(t,1,1.65);
        if(t>=1.65)d.mode='idle';
      }
    }
    if(seen.current.size>6000){
      let n=0;for(const key of seen.current){seen.current.delete(key);if(++n>=3000)break;}
    }
    fx.step(dt,current,alpha,balls.current||undefined);
    fx.writeLights(lights.current,dt);
    // Three sets up uniforms and VAOs even for a draw with zero instances.
    // Gate only empty pools, after all spawns and writes for this frame.
    assets.smoke.visible=fx.smoke.geometry.drawRange.count>0;
    assets.glow.visible=fx.glow.geometry.drawRange.count>0;
    assets.spark.visible=fx.sparks.geometry.instanceCount>0;
    if(balls.current)balls.current.visible=balls.current.count>0;
  });
  return <>
    <points geometry={fx.smoke.geometry} material={assets.smoke} frustumCulled={false} renderOrder={5}/>
    <points geometry={fx.glow.geometry} material={assets.glow} frustumCulled={false} renderOrder={6}/>
    <mesh geometry={fx.sparks.geometry} material={assets.spark} frustumCulled={false} renderOrder={7}/>
    <instancedMesh ref={balls} args={[assets.ball,assets.plastic,320]} frustumCulled={false}/>
    {Array.from({length:fx.lightCount},(_,i)=><pointLight key={i} ref={e=>{lights.current[i]=e;}} intensity={0} distance={8} decay={2}/>)}
    {(['red','blue'] as const).map(team=><mesh key={team} ref={e=>{domes.current[team]=e;}} geometry={dome} material={domeMaterials[team]} visible={false} renderOrder={8} frustumCulled={false}/>)}
  </>;
}
