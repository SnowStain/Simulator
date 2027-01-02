import {useEffect,useMemo,useRef,type MutableRefObject} from 'react';
import {useFrame} from '@react-three/fiber';
import {Html} from '@react-three/drei';
import * as THREE from 'three';
import {fortressCapture,fortressOutline} from './fortressAlert';
import {terrainHeight} from './terrain';
import {LED_COLORS} from './teamMaterials';
import type {Court,RenderFeed,TeamId} from './types';

// The ground ticks, curtain and sparks share one continuous hexagonal rim.
function captureMesh(court:Court,zone:Court['zones'][number]){
 const outline=fortressOutline(zone);
 const lengths=outline.map(([x,y],i)=>{
  const next=outline[(i+1)%outline.length];
  return Math.hypot(x-next[0],y-next[1]);
 });
 const perimeter=lengths.reduce((a,b)=>a+b,0);
 const positions:number[]=[],uv:number[]=[],indices:number[]=[];
 // Negative v follows the ground inward. Positive v rises from the boundary.
 const rows=14, stride=rows+2;
 let distance=0;
 for(let i=0;i<=outline.length;i++){
  const [x,y]=outline[i%outline.length],next=outline[(i+1)%outline.length];
  const steps=Math.ceil(lengths[i%outline.length]/.045);
  for(let j=0;j<(i===outline.length?1:steps);j++){
   const dx=x+(next[0]-x)*j/steps-zone.x,dy=y+(next[1]-y)*j/steps-zone.y;
   const start=positions.length/3;
   for(let k=0;k<stride;k++){
    const v=k>rows?1:(k-rows)*.025;
    const px=dx*(1+Math.min(v,0)),py=dy*(1+Math.min(v,0));
    const floor=terrainHeight(court,zone.x+px,zone.y+py);
    positions.push(px,floor+.004+Math.max(v,0)*1.35,py);
    uv.push((distance+(lengths[i]||0)*j/steps)/perimeter,v);
    if(start&&k){
     const n=start+k;
     indices.push(n-stride-1,n-1,n,n-stride-1,n,n-stride);
    }
   }
  }
  distance+=lengths[i]||0;
 }
 const mesh=new THREE.BufferGeometry();
 mesh.setAttribute('position',new THREE.Float32BufferAttribute(positions,3));
 mesh.setAttribute('uv',new THREE.Float32BufferAttribute(uv,2));
 mesh.setIndex(indices);
 return mesh;
}

const vertex=`varying vec2 vUv;
void main(){vUv=uv;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}`;
const fragment=`uniform vec3 uColor;
uniform float uOpacity,uTime,uProgress,uMotion;
varying vec2 vUv;
// Travel in perimeter coordinates so each spark rounds the actual corners.
// Wrap the cell index too, keeping its age continuous across the UV seam.
vec2 sparks(float count,float speed,float period,float seed){
 float lane=(vUv.x-uTime*speed)*count+seed;
 float id=mod(floor(lane),count);
 float phase=fract(sin(id*43.51+seed)*372.83);
 float age=fract(uTime/period+phase);
 float dx=(fract(lane)-.5)/count;
 float dy=vUv.y-age*(.36+.42*phase)-dx*1.7;
 float life=smoothstep(0.,.12,age)*(1.-smoothstep(.58,1.,age));
 float r=length(vec2(dx*5.9,dy))/(.009+.009*phase);
 float core=1.-smoothstep(.45,1.25,r);
 float trail=exp(-abs(dx)*115.-abs(dy)*128.)*(1.-smoothstep(0.,.003,dx));
 return vec2(core+.65*trail+.42*exp(-r*.6),core)*life;
}
void main(){
 float u=vUv.x, v=vUv.y;
 float filled=1.-smoothstep(uProgress-.003,uProgress+.003,u);
 float head=exp(-abs(u-uProgress)*190.);
 float h=max(v,0.);
 float edge=exp(-abs(v)*36.);
 float light=edge*(.72+.26*filled);
 float white=edge*(.24+.44*filled);
 if(v<0.){
   float tick=1.-smoothstep(.09,.14,abs(fract(u*60.+.5)-.5));
   light+=exp(v*11.)*(.36+.19*filled)+tick*(.16+.64*filled)*smoothstep(-.11,-.07,v);
   light*=smoothstep(-.35,-.21,v);
 }else{
   float rise=fract(uTime*.66);
   float wave=exp(-abs(h-rise)*48.)*uMotion;
   float streak=pow(.5+.5*cos(u*188.49556),20.);
   light+=(.34+.18*filled+streak*.26)*exp(-h*5.)+wave*.31;
   light*=pow(1.-h,2.);
   if(uMotion>.5){
     vec2 particles=sparks(17.,.085,2.7,.31)+sparks(11.,.124,1.9,.82);
     light+=particles.x;
     white+=particles.y*.85;
   }
   light*=1.-smoothstep(uOpacity*.96,uOpacity+.04,h);
 }
 gl_FragColor=vec4(mix(uColor,vec3(1.),min(1.,white+head*edge)),uOpacity*min(1.,light+head*edge));
 #include <colorspace_fragment>
}`;

export function FortressWarning({defender,feed,hidden=false}:{defender:TeamId;feed:MutableRefObject<RenderFeed>;hidden?:boolean}){
 const attacker=defender==='red'?'blue':'red';
 const group=useRef<THREE.Group>(null),label=useRef<HTMLDivElement>(null),number=useRef<HTMLElement>(null),total=useRef<HTMLElement>(null),bar=useRef<HTMLElement>(null);
 const opacity=useRef(0),generation=useRef(''),mesh=useRef<THREE.Mesh>(null);
 const motion=useMemo(()=>window.matchMedia('(prefers-reduced-motion: reduce)'),[]);
 const material=useMemo(()=>new THREE.ShaderMaterial({
  uniforms:{uColor:{value:new THREE.Color(LED_COLORS[attacker])},uOpacity:{value:0},uTime:{value:0},uProgress:{value:0},uMotion:{value:1}},
  vertexShader:vertex,fragmentShader:fragment,transparent:true,depthWrite:false,side:THREE.DoubleSide,toneMapped:false,forceSinglePass:true
 }),[attacker]);
 useEffect(()=>{
  const surface=mesh.current;
  return ()=>{surface?.geometry.dispose();material.dispose();};
 },[material]);
 useFrame((_,dt)=>{
  const f=feed.current.frame,g=group.current,node=label.current,surface=mesh.current;
  if(!g||!node||!surface)return;
  const reset=generation.current!==feed.current.generation;
  if(reset||hidden||!f){opacity.current=0;g.visible=false;node.style.display='none';}
  if(hidden||!f)return;
  const capture=fortressCapture(f,defender);
  if(!capture&&!g.visible)return;
  if(capture){
   if(reset||!surface.geometry.hasAttribute('position')){
    const zone=f.court.zones.find(z=>z.id===defender+'_fortress')!;
    surface.geometry.dispose();
    surface.geometry=captureMesh(f.court,zone);
    g.position.set(zone.x-f.court.width/2,0,zone.y-f.court.height/2);
    generation.current=feed.current.generation;
   }
   if(number.current)number.current.textContent=capture.hold.toFixed(1);
   if(total.current)total.current.textContent=`/ ${capture.holdSeconds} s`;
   if(bar.current)bar.current.style.width=`${capture.progress*100}%`;
   node.dataset.hold=capture.hold.toFixed(2);node.dataset.remaining=capture.remaining.toFixed(2);node.dataset.robot=capture.robot;
   material.uniforms.uTime.value=capture.hold;
   material.uniforms.uProgress.value=capture.progress;
   material.uniforms.uMotion.value=motion.matches?0:1;
  }
  opacity.current=THREE.MathUtils.damp(opacity.current,capture?1:0,capture?12:15,Math.min(dt,.1));
  const visible=opacity.current>.005;g.visible=visible;node.style.display=visible?'flex':'none';node.style.opacity=String(opacity.current);
  material.uniforms.uOpacity.value=opacity.current;
 });
 return <group ref={group} visible={false}>
  <mesh ref={mesh} material={material} renderOrder={10}/>
  <Html center position={[0,1.85,0]} zIndexRange={[4,1]} style={{pointerEvents:'none'}}>
   <div ref={label} className={`fortress-countdown ${attacker}`} data-fortress-warning={defender} data-attacker={attacker} role="timer" aria-label={`${defender==='red'?'红':'蓝'}方堡垒正在被占领`} style={{display:'none'}}>
    <span>堡垒占领中</span>
    <div><b ref={number}>0.0</b><small ref={total}/></div>
    <i className="fortress-bar"><em ref={bar}/></i>
   </div>
  </Html>
 </group>;
}
