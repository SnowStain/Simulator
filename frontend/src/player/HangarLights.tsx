import {useEffect,useMemo,useRef} from 'react';
import {useFrame} from '@react-three/fiber';
import * as THREE from 'three';
import {lightCue} from './hangarLightCue';
import type {Stage} from './hangarView';

// All effects are depth tested and live outside the pickable CAD hierarchy.
// An analytic soft edge gives the traces a glow without a full-screen bloom pass.
const dialVertex=`
  varying vec2 plane;
  void main(){
    plane=uv*2.0-1.0;
    gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.0);
  }`;
const dialFragment=`
  varying vec2 plane;
  uniform float turn,energy,wave,intensity;
  uniform bool coupling;
  float trace(float d,float w,float pixel){
    return 1.-smoothstep(w,w+pixel,abs(d))+.46*exp(-abs(d)*52.);
  }
  void main(){
    float r=length(plane);
    float pixel=clamp(fwidth(r),.001,.04);
    if(r>.995||r<.08)discard;
    float angle=atan(plane.y,plane.x)/6.2831853;
    float a=fract(3.*angle-turn*.51);
    float b=fract(3.*angle+turn*.29+.18);
    float green=trace(r-.754,.004,pixel)*smoothstep(.39,.99,a);
    float violet=trace(r-.815,.007,pixel)*smoothstep(.14,.99,b);
    float ticks=step(.79,fract(angle*60.))*step(.33,fract(angle*6.-turn*.11));
    violet+=ticks*smoothstep(.835,.845,r)*(1.-smoothstep(.865,.88,r))*.87;
    green+=trace(r-.91,.003,pixel)*step(.915,fract(6.*angle+turn*.18));
    float d=r-(.16+.79*(1.-(1.-wave)*(1.-wave)));
    float front=trace(d,.005,pixel)*(1.-smoothstep(.46,1.,wave));
    green+=front;
    violet+=front*.25+energy*.47*exp(-abs(r-.78)*9.);
    float v=green+violet;
    vec3 c=mix(vec3(.56,.22,1.),vec3(.64,1.,.016),green/max(v,.001));
    c+=vec3(.27,.20,.38)*max(0.,v-.83);
    float power=coupling?1.0:.52+.48*energy;
    gl_FragColor=vec4(c,clamp(v*power,0.,1.)*intensity);
  }`;

// Instanced slivers rise from the platform. The second batch leaves the
// pitch bearing in a short radial fan as the new assembly seats.
const streakVertex=`
  uniform float phase,turn;
  uniform bool coupling;
  varying vec2 tex;
  varying float fade,tint;
  float hash(float n){return fract(sin(n*43.17)*3758.43);}
  void main(){
    float id=float(gl_InstanceID)+1.;
    float h=hash(id),s=hash(id+81.);
    float t=clamp((phase-h*.26)/(.47+s*.27),0.,1.);
    // Stagger the continuous trails so the entry burst can finish independently.
    bool ambient=!coupling&&id<=28.;
    if(ambient)t=fract(h+turn*(.65+.48*s));
    float a=id*2.39996+t*.24;
    vec3 radial=vec3(cos(a),0.,sin(a));
    vec3 up=vec3(0.,1.,0.);
    float reach=t*(2.-t);
    vec3 center=radial*(.92+s*.43)+up*(.03+reach*(.45+1.04*hash(id+24.)));
    vec3 dir=up;
    float size=.03+.14*s;
    if(coupling){
      dir=normalize(radial+up*(h-.35)*1.4);
      center=dir*(.07+reach*(.19+s*.32))-up*.12*t*t;
      size*=.6;
    }
    vec4 eye=modelViewMatrix*vec4(center,1.);
    vec2 line=(modelViewMatrix*vec4(dir,0.)).xy;
    vec2 normal=normalize(vec2(-line.y,line.x)+vec2(.00001));
    eye.xy+=line*position.y*size*(1.-t*.72)+normal*position.x*(.014+.012*h);
    gl_Position=projectionMatrix*eye;
    tex=uv;
    fade=smoothstep(0.,.13,t)*(1.-smoothstep(.48,1.,t));
    if(ambient)fade*=.68;
    tint=step(.48,h);
  }`;
const streakFragment=`
  varying vec2 tex;
  varying float fade,tint;
  void main(){
    float x=abs(tex.x-.5)*2.;
    float core=1.-smoothstep(.08,.36,x);
    float glow=.45*(1.-smoothstep(.2,1.,x));
    vec3 c=mix(vec3(.68,.38,1.),vec3(.65,1.,.02),tint);
    gl_FragColor=vec4(c+core*.17,fade*(core+glow)*smoothstep(0.,.75,tex.y));
  }`;

function uniforms(coupling:boolean){
  return {turn:{value:0},energy:{value:0},wave:{value:1},intensity:{value:1},coupling:{value:coupling},phase:{value:1}};
}
const transparent={transparent:true,depthWrite:false,toneMapped:false,side:THREE.DoubleSide,forceSinglePass:true};
function Streaks({values,count}:{values:ReturnType<typeof uniforms>;count:number}){
  return <instancedMesh args={[undefined,undefined,count]} frustumCulled={false} renderOrder={5}>
    <planeGeometry/>
    <shaderMaterial {...transparent} vertexShader={streakVertex} fragmentShader={streakFragment} uniforms={values}/>
  </instancedMesh>;
}

export function HangarLights({stage,reduced,gallery}:{stage:Stage;reduced:boolean;gallery:boolean}){
  const cue=useMemo(lightCue,[stage]);
  // Keep the dial alive without forcing the idle CAD view to run at monitor refresh.
  useEffect(()=>{
    if(!gallery||reduced)return;
    const timer=setInterval(()=>{if(!document.hidden)stage.invalidate();},1000/24);
    return ()=>clearInterval(timer);
  },[gallery,reduced,stage]);
  const floor=useMemo(()=>uniforms(false),[]),port=useMemo(()=>uniforms(true),[]);
  const dock=useRef<THREE.Group>(null),rise=useRef<THREE.Group>(null),ring=useRef<THREE.Mesh>(null);
  const light=useRef<THREE.PointLight>(null);
  useFrame(({invalidate},dt)=>{
    const {swap}=stage;
    cue.advance(dt,stage.pulse,swap?.progress??0,reduced);
    const {energy,turn,lift,seat,entry}=cue;
    floor.energy.value=energy;
    floor.turn.value=turn;
    floor.wave.value=Math.min(entry,seat);
    floor.phase.value=entry;
    rise.current!.visible=!reduced;
    const contact=1-seat;
    const visible=!!swap&&(lift>0||contact>0);
    dock.current!.visible=visible;
    light.current!.intensity=.36*lift+.82*contact*contact;
    if(visible&&swap){
      swap.mount(dock.current!.position);
      light.current!.position.copy(dock.current!.position);
      light.current!.position.y+=.065;
      port.energy.value=lift;
      port.turn.value=-turn*1.25;
      port.wave.value=seat;
      port.phase.value=seat;
      port.intensity.value=Math.max(lift,contact);
      ring.current!.position.y=lift*.115;
      ring.current!.rotation.x=-Math.PI/2+lift*.23;
      ring.current!.scale.setScalar(.38+.4*lift+seat*contact*3.2);
    }
    if(cue.running&&(!gallery||cue.energy>0||cue.entry<1||cue.seat<1))invalidate();
  },-.25);
  return <>
    <mesh position={[0,.008,0]} rotation={[-Math.PI/2,0,0]} renderOrder={2}>
      <planeGeometry args={[3.36,3.36]}/>
      <shaderMaterial {...transparent} vertexShader={dialVertex} fragmentShader={dialFragment} uniforms={floor}/>
    </mesh>
    <group ref={rise}><Streaks values={floor} count={84}/></group>
    <group ref={dock}>
      <mesh ref={ring} renderOrder={4}>
        <planeGeometry/>
        <shaderMaterial {...transparent} vertexShader={dialVertex} fragmentShader={dialFragment} uniforms={port}/>
      </mesh>
      <Streaks values={port} count={38}/>
    </group>
    <pointLight ref={light} color="#b4ff38" intensity={0} distance={.72}/>
  </>;
}
