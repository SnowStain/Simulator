import {Suspense,useEffect,useLayoutEffect,useMemo,useRef,useState} from 'react';
import {Canvas,useFrame,useThree} from '@react-three/fiber';
import {Html,useGLTF} from '@react-three/drei';
import {mergeGeometries} from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import * as THREE from 'three';
import type {RobotHardware,TeamId} from '../types';
import {PreviewBoundary,PreviewModel,useReducedMotion} from '../RobotPreview';
import {HEAVY_CONCEPT} from '../heavyConcept';
import {HeavyPreview} from '../HeavyPreview';

// Keep the same WebGL scene and interpolate its lens between layouts.
function Lens({wide,reduced}:{wide:boolean;reduced:boolean}){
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
    const aspect=size.width/size.height,compact=size.width<810;
    const z=THREE.MathUtils.lerp(Math.max(5.2,9.35/aspect),Math.max(4.48,7.25/aspect),w);
    cam.position.set(-.58*start,1.62-.04*w+.5*start,(compact?6.6:z)+1.22*start);
    cam.lookAt(0,.72+.05*(1-w),0);
    cam.setViewOffset(size.width,size.height,compact?0:-size.width*(.005+.165*w),
      compact?size.height*(.075+.105*w):0,size.width,size.height);
    if(blend.current!==target||start>0)invalidate();
  });
  return null;
}

function platform(){
  const canvas=document.createElement('canvas');
  canvas.width=canvas.height=1024;
  const c=canvas.getContext('2d')!;
  const g=c.createRadialGradient(512,512,4,512,512,516);
  g.addColorStop(0,'#151026');g.addColorStop(.54,'#493873');g.addColorStop(.94,'#2b2145');g.addColorStop(1,'#100d1c');
  c.fillStyle=g;c.fillRect(0,0,1024,1024);
  c.translate(512,512);
  for(let i=0;i<120;i++){
    c.rotate(Math.PI/60);
    c.fillStyle=i%10===0?'#d6dbcf':'#77848b';c.fillRect(-1.8,448,3.6,i%10===0?32:12);
    if(i%10===0){
      c.fillStyle='#161d23';c.fillRect(0,318,1.7,125);
      c.fillStyle='#8495a3';c.fillRect(2,318,1,125);
      c.fillStyle='#afff00';c.fillRect(9,478,78,9);
      c.fillStyle='#0c1017';c.beginPath();c.arc(0,405,7,0,Math.PI*2);c.fill();
    }
  }
  for(const rad of [316,398,440,446,476,496]){
    c.strokeStyle='#111a22';c.lineWidth=3;c.beginPath();c.arc(0,0,rad,0,Math.PI*2);c.stroke();
  }
  const t=new THREE.CanvasTexture(canvas);t.anisotropy=8;t.colorSpace=THREE.SRGBColorSpace;
  return t;
}

// Merge the repeating workshop members once, with the fluorescent strips on
// their own unlit material. No lights, geometry or render targets per frame.
function workshop(){
  const groups:THREE.BufferGeometry[][]=[[],[],[]];
  function bar(type:number,x:number,y:number,z:number,w:number,h:number,d:number,turn=0){
    groups[type].push(new THREE.BoxGeometry(w,h,d).rotateZ(turn).translate(x,y,z));
  }
  for(let i=-6;i<=6;i++){
    const x=i*1.75;
    bar(0,x,1.6,-3.6,1.72,4.5,.14);
    bar(0,x-.82,1.8,-3.37,.16,4.5,.35);
    bar(0,x,1.32,-3.37,.095,3.3,.13,i%2===0?.51:-.51);
    for(let j=0;j<5;j++)bar(0,x,.04+j*.09,-3.4,1.58,.024,.09);
    bar(1,x,2.65,-3.2,1.55,.038,.026);
    bar(1,x-.82,1.16,-3.16,.035,1.5,.036);
    bar(2,x,.04,-3.14,1.43,.018,.018);
    bar(0,x,-.137,0,1.735,.16,8);
    bar(0,x,3.16,0,.11,.3,8);
  }
  for(const y of [.53,2.47,2.9])bar(0,0,y,-3.1,25,.17,.15);
  for(const side of [-1,1]){
    for(let i=0;i<3;i++){
      const x=side*(2.72+i*1.35);
      bar(0,x,1.53,-2.2,.26,4.8,.48,side*-.28);
      bar(1,x,1.53,-1.93,.042,3.63,.05,side*-.28);
      bar(0,x,.32,-1.76,.88,.75,.44);
      bar(2,x,.38,-1.52,.36,.028,.04);
    }
    bar(1,side*1.68,3.0,-.7,.06,.03,5.6);
  }
  return groups.map(list=>{
    const geometry=mergeGeometries(list);
    list.forEach(part=>part.dispose());
    return geometry;
  });
}

function Studio({team}:{team:TeamId}){
  const deck=useMemo(platform,[]),rails=useMemo(workshop,[]);
  const accent=team==='red'?'#ff5634':'#339aff';
  useEffect(()=>()=>{deck.dispose();rails.forEach(g=>g.dispose());},[deck,rails]);
  return <>
    <color attach="background" args={['#0f091f']}/>
    <fog attach="fog" args={['#291c4e',4.5,11]}/>
    <hemisphereLight args={['#d7e6fb','#525364',1.8]}/>
    <directionalLight color="#fff2dd" position={[-2,4,2]} intensity={3.7} castShadow
      shadow-mapSize={[1024,1024]} shadow-camera-left={-1.5} shadow-camera-right={1.5}
      shadow-camera-top={1.6} shadow-camera-bottom={-1.6} shadow-bias={-.0003}/>
    <directionalLight color="#cfbaff" position={[2.8,2,-2.2]} intensity={5.5}/>
    <pointLight position={[-1.2,1.4,-1.7]} color="#784cf6" intensity={9} distance={6}/>
    <pointLight position={[1.65,.3,.2]} color={accent} intensity={2.5} distance={4}/>
    <mesh position={[0,1.24,-2.91]}>
      <ringGeometry args={[1.66,1.71,120]}/>
      <meshBasicMaterial color="#936cff" toneMapped={false}/>
    </mesh>
    <mesh position={[0,1.24,-2.92]}>
      <ringGeometry args={[1.82,1.827,120]}/>
      <meshBasicMaterial color="#d5c6ff" toneMapped={false}/>
    </mesh>
    <mesh geometry={rails[0]} receiveShadow><meshStandardMaterial color="#22193a" metalness={.55} roughness={.59}/></mesh>
    <mesh geometry={rails[1]}><meshBasicMaterial color="#dfd5ff" toneMapped={false}/></mesh>
    <mesh geometry={rails[2]}><meshBasicMaterial color="#966cff" toneMapped={false}/></mesh>
    <mesh position={[0,-.07,0]}><cylinderGeometry args={[1.39,1.43,.134,96]}/><meshStandardMaterial color="#241938" metalness={.8} roughness={.38}/></mesh>
    <mesh rotation={[-Math.PI/2,0,0]} receiveShadow><circleGeometry args={[1.39,96]}/><meshStandardMaterial map={deck} metalness={.34} roughness={.48}/></mesh>
    <mesh position={[0,-.026,0]} rotation={[-Math.PI/2,0,0]}><torusGeometry args={[1.398,.007,6,128]}/><meshBasicMaterial color="#a586ff"/></mesh>
  </>;
}

function Machine({model,team,slot,reduced}:{model:RobotHardware;team:TeamId;slot:number;reduced:boolean}){
  const rig=useRef<THREE.Group>(null),playhead=useRef(0);
  const {gl,invalidate}=useThree();
  const angle=useRef(-2.31),age=useRef(0),manual=useRef(false);
  useFrame((_,delta)=>{
    if(!rig.current)return;
    age.current+=Math.min(.05,delta);
    const ease=reduced||manual.current?0:Math.max(0,1-age.current/.92)**3;
    const drift=reduced||manual.current?0:Math.sin(age.current*.45)*.16;
    rig.current.rotation.y=angle.current+drift-.86*ease;
    rig.current.scale.setScalar(1-.12*ease);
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
      <Canvas frameloop="demand" shadows dpr={[1,1.5]} camera={{fov:33,near:.05,far:45}} gl={{antialias:true,alpha:false}}>
        <Lens wide={wide} reduced={reduced}/>
        <Studio team={team}/>
        <Suspense fallback={<Html center><span className="bay-loading">装载机体…</span></Html>}>
          <Machine reduced={reduced} key={model.asset+team+slot} model={model} slot={slot} team={team}/>
        </Suspense>
      </Canvas>
    </PreviewBoundary>
  </div>;
}
