import {Suspense,useEffect,useLayoutEffect,useMemo,useRef,useState} from 'react';
import {Canvas,useFrame,useThree} from '@react-three/fiber';
import {Html,useGLTF} from '@react-three/drei';
import {RoomEnvironment} from 'three/examples/jsm/environments/RoomEnvironment.js';
import * as THREE from 'three';
import type {RobotHardware,TeamId} from '../types';
import {PreviewBoundary,PreviewModel,useReducedMotion} from '../RobotPreview';
import {HEAVY_CONCEPT} from '../heavyConcept';
import {HeavyPreview} from '../HeavyPreview';

// Keep the same WebGL scene and interpolate its lens between layouts.
function Lens({wide,reduced,model}:{wide:boolean;reduced:boolean;model:RobotHardware}){
  const {camera,size,invalidate}=useThree();
  const blend=useRef(wide?1:0),intro=useRef(reduced?1:0);
  useLayoutEffect(()=>{invalidate();},[wide,reduced,size,invalidate]);
  useFrame((_,delta)=>{
    const dt=Math.min(delta,.05),target=wide?1:0;
    const w=reduced?target:THREE.MathUtils.damp(blend.current,target,7.6,dt);
    blend.current=Math.abs(target-w)<.001?target:w;
    intro.current=reduced?1:Math.min(1,intro.current+dt/1.15);
    const start=(1-intro.current)**3;
    const cam=camera as THREE.PerspectiveCamera;
    const aspect=size.width/size.height,portrait=size.width<=810&&aspect<1.15;
    // Position the optical centre over the machine, away from the controls.
    const tall=model.leg_type||model.role==='aerial';
    const home=Math.max(tall?4.96:4.25,(tall?6.9:6.35)/aspect);
    const ready=Math.max(5.05,(size.width<1000?10.6:9.35)/aspect);
    const z=portrait?Math.max(wide?8.2:11,5.3/aspect):THREE.MathUtils.lerp(ready,home,w);
    const height=model.leg_type ? .87 : .69;
    cam.position.set(-1.5*start,(model.drone_count?3.55:1.68)+.7*start,z+1.55*start);
    cam.lookAt(0,height,0);
    cam.setViewOffset(size.width,size.height,portrait?0:-size.width*.185*w,
      size.height*(portrait?(wide?.22:.265):.017+.028*w),size.width,size.height);
    if(blend.current!==target||start>0)invalidate();
  });
  return null;
}

// A feathered contact surface. Keep the studio transparent so the same
// orbital artwork can carry across the menu, loading screen and walk-on.
function platform(){
  const canvas=document.createElement('canvas');
  canvas.width=canvas.height=1024;
  const c=canvas.getContext('2d')!;
  c.translate(512,512);
  const g=c.createRadialGradient(0,0,0,0,0,512);
  g.addColorStop(0,'#050315');g.addColorStop(.31,'#0f072de8');
  g.addColorStop(.59,'#6132b272');g.addColorStop(.76,'#9d76ff25');g.addColorStop(1,'#753fff00');
  c.fillStyle=g;c.fillRect(-512,-512,1024,1024);
  for(const r of [299,305,349,384,390]){
    c.beginPath();c.arc(0,0,r,0,Math.PI*2);
    c.strokeStyle=r===349?'#e2d4ffaf':'#d5bfff45';
    c.lineWidth=r===349?2:1;
    c.setLineDash(r===384?[60,32]:[]);c.stroke();
  }
  for(let i=0;i<180;i++){
    c.rotate(Math.PI/90);
    c.fillStyle=i%15===0?'#f4edff':'#d9beff94';
    c.fillRect(-1,354,2,i%15===0?24:8);
    if(i%30===0){c.fillStyle='#afff00';c.fillRect(2,383,41,4);}
  }
  const t=new THREE.CanvasTexture(canvas);t.anisotropy=8;t.colorSpace=THREE.SRGBColorSpace;
  return t;
}

function Studio({team}:{team:TeamId}){
  const deck=useMemo(platform,[]);
  const {gl,scene}=useThree();
  useLayoutEffect(()=>{
    const room=new RoomEnvironment(),generator=new THREE.PMREMGenerator(gl);
    const lighting=generator.fromScene(room,.035);
    room.dispose();generator.dispose();
    scene.environment=lighting.texture;
    scene.environmentIntensity=.44;
    return()=>{scene.environment=null;lighting.dispose();};
  },[gl,scene]);
  useEffect(()=>()=>deck.dispose(),[deck]);
  return <>
    <hemisphereLight args={['#d7e6fb','#7042bc',1.35]}/>
    <directionalLight color="#fff5eb" position={[-2,4,3]} intensity={2.7} castShadow
      shadow-mapSize={[1024,1024]} shadow-camera-left={-1.65} shadow-camera-right={1.65}
      shadow-camera-top={1.9} shadow-camera-bottom={-1.9} shadow-bias={-.0003}/>
    <directionalLight color="#cebaff" position={[2.2,2,-3]} intensity={9}/>
    <pointLight position={[-1.25,1.5,-1]} color="#966aff" intensity={14} distance={6}/>
    <pointLight position={[1.25,.3,.35]} color={team==='red'?'#ff4a49':'#339aff'} intensity={2.7} distance={4}/>
    <mesh rotation={[-Math.PI/2,0,0]}>
      <planeGeometry args={[3.55,3.55]}/>
      <meshBasicMaterial map={deck} transparent toneMapped={false} depthWrite={false}/>
    </mesh>
    <mesh rotation={[-Math.PI/2,0,0]} position={[0,.002,0]} receiveShadow renderOrder={1}>
      <planeGeometry args={[4,4]}/><shadowMaterial transparent opacity={.65} depthWrite={false}/>
    </mesh>
  </>;
}

function Machine({model,team,slot,reduced}:{model:RobotHardware;team:TeamId;slot:number;reduced:boolean}){
  const rig=useRef<THREE.Group>(null),playhead=useRef(0);
  const {gl,invalidate}=useThree();
  const angle=useRef(model.drone_count?-.43:-2.31),age=useRef(0),manual=useRef(false);
  const scale=model.role==='aerial' ? .78 : model.role==='sentry' ? 1.09 : 1;
  useFrame((_,delta)=>{
    if(!rig.current)return;
    age.current+=Math.min(.05,delta);
    const ease=reduced||manual.current?0:Math.max(0,1-age.current/.92)**3;
    const drift=reduced||manual.current?0:Math.sin(age.current*.45)*.16;
    rig.current.rotation.y=angle.current+drift-.86*ease;
    rig.current.scale.setScalar(scale*(1-.12*ease));
  });
  useEffect(()=>{
    if(reduced)return;
    const timer=window.setInterval(()=>{if(!document.hidden)invalidate();},1000/30);
    return()=>clearInterval(timer);
  },[invalidate,reduced]);
  useEffect(()=>{
    const canvas=gl.domElement;
    let last:number|null=null;
    const down=(e:PointerEvent)=>{manual.current=true;angle.current=rig.current?.rotation.y??angle.current;last=e.clientX;canvas.setPointerCapture(e.pointerId);};
    const move=(e:PointerEvent)=>{
      if(last===null||!rig.current)return;
      angle.current+=(e.clientX-last)*.009;last=e.clientX;invalidate();
    };
    const up=()=>{last=null;};
    canvas.addEventListener('pointerdown',down);
    canvas.addEventListener('pointermove',move);
    canvas.addEventListener('lostpointercapture',up);
    return()=>{
      canvas.removeEventListener('pointerdown',down);
      canvas.removeEventListener('pointermove',move);
      canvas.removeEventListener('lostpointercapture',up);
    };
  },[gl,invalidate]);
  return <group ref={rig} rotation={[0,-2.31,0]} position={[0,.006,0]}>
    {model.asset===HEAVY_CONCEPT?<HeavyPreview team={team} demo={!reduced} playhead={playhead} onStage={()=>{}}/>:
      <PreviewModel model={model} team={team} slot={slot} demo={!reduced}/>}
  </group>;
}

export function Hangar({model,slot,team,wide}:{model:RobotHardware;slot:number;team:TeamId;wide:boolean}){
  const reduced=useReducedMotion();
  const [attempt,setAttempt]=useState(0);
  return <div className="bay-stage" aria-label={model.name+' · 拖动旋转机体'}>
    <PreviewBoundary key={attempt} onRetry={()=>{useGLTF.clear(model.asset);setAttempt(a=>a+1);}}>
      <Canvas frameloop="demand" shadows dpr={[1,1.5]} camera={{fov:33,near:.05,far:45}} gl={{antialias:true,alpha:true}}>
        <Lens wide={wide} reduced={reduced} model={model}/>
        <Studio team={team}/>
        <Suspense fallback={<Html center position={[0,.7,0]}><span className="bay-loading">装载机体…</span></Html>}>
          <Machine reduced={reduced} key={model.asset+team+slot} model={model} slot={slot} team={team}/>
        </Suspense>
      </Canvas>
    </PreviewBoundary>
  </div>;
}
