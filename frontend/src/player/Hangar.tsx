import {options} from './options';
import {touch} from '../mobile/device';
import {createStage,displayScale,orbitCamera,type Stage} from './hangarView';
import {StageControls,stageHint} from './StageControls';
import {HangarLights} from './HangarLights';
import {HangarShadow} from './HangarShadow';
import {Backdrop} from './Identity';
import './hangarLights.css';
import {clipsFor,legMotion} from './showMotion';
import {demonstrations,galleryMotion} from './galleryMotion';
import {GalleryScene} from './GalleryScene';
import {bindStagePointer,partPicker} from './partDrag';
import {isCustomAsset} from '../customModels';
import {gimbals} from './formation';
import {Suspense,useEffect,useLayoutEffect,useMemo,useRef,useState,type ReactNode} from 'react';
import {Canvas,useFrame,useThree,type RootState} from '@react-three/fiber';
import {Html,useGLTF} from '@react-three/drei';
import {RoomEnvironment} from 'three/examples/jsm/environments/RoomEnvironment.js';
import * as THREE from 'three';
import type {RobotHardware,TeamId} from '../types';
import {PreviewBoundary,PreviewModel,useReducedMotion} from '../RobotPreview';
import {HEAVY_CONCEPT,robotAssetUrl} from '../heavyConcept';
import {HeavyPreview} from '../HeavyPreview';

// Keep a single camera when moving between the menu and the seat picker.
function Lens({wide,reduced,model,gallery,stage,opening}:{
  opening?:boolean;
  wide:boolean;reduced:boolean;model:RobotHardware;gallery:boolean;stage:Stage;
}){
  const {camera,size,invalidate,gl}=useThree();
  const shadow=useRef({next:0,pulse:-1,dirty:true});
  useLayoutEffect(()=>{
    if(!gallery)return;
    const previous=gl.shadowMap.autoUpdate;
    gl.shadowMap.autoUpdate=false;gl.shadowMap.needsUpdate=true;
    return()=>{gl.shadowMap.autoUpdate=previous;};
  },[gallery,gl]);
  const flyIn=useRef(0);
  const space=useRef({center:.44,height:.46});
  useLayoutEffect(()=>{
    if(wide)return;
    const bay=gl.domElement.closest('.bay-prepare');
    const title=bay?.querySelector<HTMLElement>('.bay-unit-title');
    const controls=bay?.querySelector<HTMLElement>('.bay-console');
    const picker=bay?.querySelector<HTMLElement>('.bay-side-picker');
    const quick=bay?.querySelector<HTMLElement>('.bay-quick');
    if(!title||!controls||!picker||!quick)return;
    const measure=()=>{
      const top=title.offsetHeight?title.offsetTop+title.offsetHeight:picker.getBoundingClientRect().bottom;
      const bottom=controls.offsetTop-quick.offsetHeight-5;
      quick.style.top=bottom+'px';
      const stageBox=gl.domElement.closest<HTMLElement>('.bay-prepare');
      stageBox?.style.setProperty('--display-y',(top+bottom)/2+'px');
      stageBox?.style.setProperty('--display-size',Math.max(0,bottom-top)+'px');
      space.current={center:(top+bottom)/(2*size.height),height:Math.max(.12,(bottom-top)/size.height)};
      invalidate();
    };
    measure();
    const observer=new ResizeObserver(measure);
    for(const el of [title,controls,picker,quick])observer.observe(el);
    return()=>observer.disconnect();
  },[wide,gl,size,invalidate]);
  const blend=useRef(wide?1:0);
  const eye=useMemo(()=>({room:0,shoulder:0,pan:0,tilt:0,shoulderFocus:new THREE.Vector3(),focus:new THREE.Vector3(),yaw:stage.yaw,pitch:stage.pitch,zoom:1,bench:0,strike:0,approach:0,center:new THREE.Vector3()}),[stage]);
  useLayoutEffect(()=>{
    stage.invalidate=invalidate;
    invalidate();
    const canvas=gl.domElement;
    const span=()=>canvas.clientHeight*(wide?1:space.current.height);
    const unbind=bindStagePointer(canvas,camera,stage,span,(dx,dy)=>{
      if(eye.shoulder>0){
        const scale=Math.PI/THREE.MathUtils.clamp(span(),300,650);
        eye.pan-=dx*scale;
        eye.tilt=THREE.MathUtils.clamp(eye.tilt+dy*scale,-1.4,1.2);
        invalidate();return;
      }
      if(stage.preset){stage.yaw=eye.yaw;stage.pitch=eye.pitch;}
      stage.orbit(dx,dy,span());
    },{wide,gallery,reduced});
    const picker=wide?null:canvas.closest('.bay-prepare')?.querySelector<HTMLElement>('.bay-picker');
    const wheel=(e:WheelEvent)=>{
      if(e.ctrlKey||e.metaKey||e.altKey||!e.deltaY)return;
      e.preventDefault();
      const delta=e.deltaY*(e.deltaMode?30:1);
      stage.magnify(stage.zoom*Math.exp(gallery?-THREE.MathUtils.clamp(delta,-160,160)*.00052:-delta*.0018));
    };
    if(gallery||!wide)canvas.addEventListener('wheel',wheel,{passive:false});
    picker?.addEventListener('wheel',wheel,{passive:false});
    return()=>{
      unbind();
      canvas.removeEventListener('wheel',wheel);
      picker?.removeEventListener('wheel',wheel);
    };
  },[stage,wide,gallery,eye,gl,camera,invalidate,reduced]);

  // Sample before joints. The camera runs after them so a picked point follows
  // the moving mesh, even while dragging the pose and changing the view.
  useFrame((_,dt)=>{
    const playing=stage.pose.playing;
    if(stage.pose.update(dt))invalidate();
    const {clock}=stage.pose;
    const preview=clock.gallery;
    if(preview?.update(clock.action,clock.phase,dt,reduced))invalidate();
    if(preview?.finishCourse(dt,reduced)){
      stage.pose.set(undefined,0,false);
      stage.changed();invalidate();
    }
    if(preview?.terrain.state.kind){
      clock.phase=preview.terrain.state.phase;
      clock.current=clock.phase*stage.pose.active!.duration;
    }
    if(gallery){
      const cache=shadow.current,now=performance.now();
      const moving=playing||preview?.inputs.size||preview?.driving||preview?.arm?.keys.size||preview?.terrain.state.moving||
        (stage.swap&&stage.swap.progress>0&&stage.swap.progress<1);
      if(!moving&&!cache.dirty&&stage.pose.active)gl.shadowMap.needsUpdate=true;
      if(cache.pulse!==stage.pulse||(moving?now>=cache.next:cache.dirty)){
        gl.shadowMap.needsUpdate=true;cache.next=now+1000/30;cache.pulse=stage.pulse;
      }
      cache.dirty=!!moving;
    }
    stage.readout();
  },-2);
  useFrame((_,delta)=>{
    const dt=Math.min(delta,.06);
    const ease=(from:number,to:number,rate=16)=>{
      if(reduced||Math.abs(to-from)<.001)return to;
      invalidate();
      return THREE.MathUtils.damp(from,to,rate,dt);
    };
    const w=blend.current=ease(blend.current,wide?1:0,9);
    const cam=camera as THREE.PerspectiveCamera;
    const aspect=size.width/size.height;
    const portrait=size.width<=810&&aspect<1.15;
    const home=Math.max(4.45,6.35/aspect);
    const ready=Math.max(6.5,3.34/space.current.height,(portrait?5.3:10.3)/aspect);
    const distance=gallery?Math.max(4.45,5.12/aspect)
      :THREE.MathUtils.lerp(ready,portrait?Math.max(8.2,6.2/aspect):home,w);
    const height=model.arm_count?.92:model.leg_type?.85:model.drone_count?.45:.62;
    // Keep the floor in the shot as the wheels leave it. Orbit still pivots
    // around the same point for any given pose, regardless of drag direction.
    const clock=stage.pose.clock;
    const rise=model.leg_type&&(clock.held?.['轮腿伸缩']!==undefined||['普通跳','大跳','登阶','轮腿伸缩'].includes(clock.action))
      ?Math.max(0,legMotion(model,clock).lift):0;
    const target=eye.center.set(0,height+rise,0);
    const motion=clock.gallery?.state;
    // Orbit behind the firing direction, independently of the spinning chassis.
    // Keep the inspection preset (including custom orbits) intact for the return.
    const showTarget=(motion?.target??0)>0;
    const goal=Number(showTarget);
    eye.shoulder=reduced?goal:THREE.MathUtils.clamp(eye.shoulder+(showTarget?1:-1)*dt/.96,0,1);
    if(eye.shoulder!==goal)invalidate();
    if(!eye.shoulder)eye.pan=eye.tilt=0;
    const shoulder=THREE.MathUtils.smootherstep(eye.shoulder,0,1);
    const course=motion?.course??0;
    target.y+=(motion?.lift??0)+.06*course;
    const strike=eye.strike=ease(eye.strike,clock.action==='无人机撞击'?THREE.MathUtils.smoothstep(clock.current,1.8,2.6)*(1-THREE.MathUtils.smoothstep(clock.current,8.3,9.6)):0,8);
    const approach=eye.approach=ease(eye.approach,clock.action==='无人机撞击'&&stage.preset==='立体'?
      THREE.MathUtils.smoothstep(clock.current,3.6,4.93)*(1-THREE.MathUtils.smoothstep(clock.current,6.2,7.5)):0,10);
    const follow=.76*strike+.53*approach;
    target.x+=follow*Math.cos(stage.rotation);
    target.z-=follow*Math.sin(stage.rotation);
    target.y+=.28*strike+.43*approach;
    eye.bench=ease(eye.bench,clock.action==='四级兑矿'?1:0,10);
    target.x+=.27*eye.bench*Math.cos(stage.rotation);
    target.z-=.27*eye.bench*Math.sin(stage.rotation);
    target.y+=.03*eye.bench;
    if(stage.detail){
      const {node,point}=stage.detail;
      node.localToWorld(target.copy(point));
    }
    if(shoulder&&motion){
      const reach=1.18+.8*motion.forward,side=.36-.75*motion.side;
      target.lerp(eye.shoulderFocus.set(
        reach*Math.cos(stage.rotation)+side*Math.sin(stage.rotation),
        model.muzzle_z_m*displayScale+.12+motion.lift,
        -reach*Math.sin(stage.rotation)+side*Math.cos(stage.rotation)),shoulder);
    }
    eye.yaw=stage.preset?ease(eye.yaw,stage.yaw+(stage.preset==='立体'?course*.6-strike*.78:0),gallery?5:16):stage.yaw;
    eye.pitch=stage.preset?ease(eye.pitch,stage.pitch):stage.pitch;
    eye.zoom=ease(eye.zoom,stage.zoom,gallery?6:16);
    if(opening)flyIn.current=Math.min(1,flyIn.current+dt/2.65);
    const arc=opening?(1-flyIn.current)**2:0;
    const room=strike*.7-approach*1.65+Math.max(course*1.5,(motion?.grid??0)*.35);
    eye.room=gallery?ease(eye.room,stage.detail?0:rise*.8+room,4):stage.detail?0:rise*2+room;
    if(gallery){
      const f=eye.focus;
      if(!f.lengthSq())f.copy(target);
      f.set(ease(f.x,target.x,6),ease(f.y,target.y,6),ease(f.z,target.z,6));
      target.copy(f);
    }
    const behind=stage.rotation-Math.PI/2-eye.yaw;
    const yaw=eye.yaw+shoulder*(Math.atan2(Math.sin(behind),Math.cos(behind))+.29+eye.pan);
    const pitch=THREE.MathUtils.lerp(eye.pitch,.29+eye.tilt,shoulder);
    const radius=THREE.MathUtils.lerp(distance+eye.room,Math.max(model.arm_count?4.4:3.72,4.2/aspect),shoulder);
    orbitCamera(cam,target,radius+arc*.82,yaw-arc*1.35,pitch+arc*.21);
    cam.zoom=eye.zoom;
    if(gallery)cam.clearViewOffset();
    else cam.setViewOffset(size.width,size.height,-size.width*(portrait?.12:.185)*w,
      size.height*THREE.MathUtils.lerp(.5-space.current.center,portrait?.22:.045,w),size.width,size.height);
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
    const lighting=generator.fromScene(room,.035,.1,100,{size:touch?64:256});
    room.dispose();generator.dispose();
    scene.environment=lighting.texture;
    scene.environmentIntensity=.78;
    return()=>{scene.environment=null;lighting.dispose();};
  },[gl,scene]);
  useEffect(()=>()=>deck.dispose(),[deck]);
  return <>
    <hemisphereLight args={['#d7e6fb','#7042bc',.86]}/>
    <directionalLight color="#fff5eb" position={[-2,4,3]} intensity={5.25} castShadow
      shadow-mapSize={[1024,1024]} shadow-camera-left={-1.65} shadow-camera-right={1.65}
      shadow-camera-top={2.1} shadow-camera-bottom={-1.6} shadow-camera-near={2} shadow-camera-far={9}
      shadow-bias={-.00012} shadow-normalBias={.002}/>
    <directionalLight color="#cebaff" position={[2.2,1.6,-3]} intensity={4.4}/>
    <directionalLight color="#d3e4ff" position={[1,-3,2]} intensity={.52}/>
    <pointLight position={[-1.25,1.5,-1]} color="#966aff" intensity={5.5} distance={6}/>
    <pointLight position={[1.65,.54,.35]} color={team==='red'?'#ff4a49':'#339aff'} intensity={1.5} distance={4}/>
    <mesh rotation={[-Math.PI/2,0,0]}>
      <planeGeometry args={[3.55,3.55]}/>
      <meshBasicMaterial map={deck} transparent toneMapped={false} depthWrite={false}/>
    </mesh>
  </>;
}

function Machine({matrix,model,team,slot,reduced,onInspect,stage,warming}:{matrix?:boolean;warming?:{current:boolean};
  model:RobotHardware;team:TeamId;slot:number;reduced:boolean;onInspect:()=>void;stage:Stage;
}){
  const rig=useRef<THREE.Group>(null),age=useRef(0);
  const clock=stage.pose.clock;
  const {gl,camera,scene,invalidate}=useThree();
  useLayoutEffect(()=>{
    // GallerySwitch keeps the old frame while a new air station loads.
    // Submit the new shaders now so the first draw needn't block on linking.
    const root=rig.current;
    if(!warming||!root||!gl.domElement.closest('.atlas-wait-frame'))return;
    const ctx=gl.getContext(),ext=ctx.getExtension('KHR_parallel_shader_compile');
    const programs=gl.info.programs;
    if(!ext||!programs)return;
    const before=new Set(programs);
    gl.compile(root,camera,scene);
    const pending=programs.filter(p=>!before.has(p));
    if(!pending.length)return;
    let tick=0;
    const deadline=performance.now()+2000;
    const poll=()=>{
      if(performance.now()<deadline&&!ctx.isContextLost()&&pending.some(p=>
        p.program&&!ctx.getProgramParameter(p.program,ext.COMPLETION_STATUS_KHR))){
        tick=requestAnimationFrame(poll);
        return;
      }
      root.visible=true;warming.current=false;invalidate();
    };
    warming.current=true;root.visible=false;
    tick=requestAnimationFrame(poll);
    return ()=>{cancelAnimationFrame(tick);root.visible=true;warming.current=false;};
  },[warming,gl,camera,scene,invalidate]);
  useLayoutEffect(()=>{stage.inspect=onInspect;},[stage,onInspect]);
  useLayoutEffect(()=>{
    stage.pick=partPicker(rig.current!,stage.clips);
    return()=>{stage.pick=undefined;};
  },[stage]);
  useFrame(({invalidate},dt)=>{
    if(!rig.current)return;
    age.current=reduced||!stage.preset?1:Math.min(1,age.current+Math.min(.06,dt)/.38);
    const enter=(1-age.current)**3;
    rig.current.rotation.y=stage.rotation-.18*enter;
    const motion=clock.gallery?.state;
    if(motion){
      const c=Math.cos(stage.rotation),s=Math.sin(stage.rotation);
      rig.current.position.y=.006+motion.lift*displayScale;
      rig.current.position.x=displayScale*(motion.forward*c-motion.side*s);
      rig.current.position.z=displayScale*(-motion.forward*s-motion.side*c);
    }
    if(enter)invalidate();
  },-1);
  return <><group ref={rig} scale={displayScale} rotation={[0,stage.rotation,0]} position={[0,.006,0]}>
    {model.asset===HEAVY_CONCEPT?<HeavyPreview matrix={matrix} team={team} demo playing={false} clock={clock} playhead={clock} onStage={()=>{}}/>:
      <PreviewModel matrix={matrix} model={model} team={team} slot={slot} clock={clock} stage={stage} reduced={reduced} demo/>}
  </group><HangarShadow rig={rig} model={model}/></>;
}

export function FirstFrame({onDraw,warming}:{onDraw:(view:RootState)=>void;warming?:{current:boolean}}){
  const frames=useRef(0);
  useFrame(view=>{
    const {gl,invalidate}=view;
    if(warming?.current||gl.getContext().isContextLost())return;
    if(++frames.current===1)invalidate();
    else if(frames.current===2)onDraw(view);
  });
  return null;
}

function FlightLines({exitDuration}:{exitDuration:number}){
  const exit=useRef(0);
  const rig=useRef<THREE.Group>(null),age=useRef(0);
  useFrame(({invalidate},delta)=>{
    const t=age.current+=Math.min(delta,.06),root=rig.current!;
    const rise=1-(1-Math.min(1,t/1.45))**3;
    if(exitDuration)exit.current=Math.min(1,exit.current+delta*1000/exitDuration);
    const fold=exit.current**2;
    root.scale.setScalar((.48+.52*rise)*(1-.91*fold));
    root.position.y=.68*(1-fold);
    root.rotation.y=t*.32;
    root.children.forEach((axis,i)=>{
      axis.rotation.x=((i-1)*(.48+.14*Math.sin(t*1.3))+.1)*(1-fold);
      axis.children[0].rotation.z=(i===1?-1:1)*(t*(1.15+i*.38)+i*2.1);
    });
    invalidate();
  });
  return <group ref={rig} position={[0,.68,0]}>
    {[1.03,1.16,1.31].map((radius,i)=><group key={radius}>
      <group rotation={[Math.PI/2,0,0]}>
        <mesh><ringGeometry args={[radius-.002,radius,160]}/>
          <meshBasicMaterial color="#c4b0ff" transparent opacity={.55} side={THREE.DoubleSide} depthWrite={false} toneMapped={false}/>
        </mesh>
        <mesh><ringGeometry args={[radius-.009,radius,80,1,-1.3,1.3]}/>
          <meshBasicMaterial color={i===1?'#afff00':'#eadfff'} side={THREE.DoubleSide} toneMapped={false}/>
        </mesh>
        <mesh position={[radius,0,0]}><octahedronGeometry args={[.034]}/>
          <meshBasicMaterial color="#eaffc8" toneMapped={false}/>
        </mesh>
      </group>
    </group>)}
  </group>;
}

export function Hangar({matrix,model,slot,team,wide,onInspect,gallery=false,hintHost,children,onDraw,opening,onFailure,exitDuration=0}:{matrix?:boolean;
  hintHost?:HTMLDivElement|null;
  exitDuration?:number;
  onDraw?:(view:RootState)=>void;opening?:boolean;onFailure?:()=>void;
  model:RobotHardware;slot:number;team:TeamId;wide:boolean;onInspect:()=>void;gallery?:boolean;children?:ReactNode;
}){
  const reduced=useReducedMotion();
  const [attempt,setAttempt]=useState(0);
  const heads=gimbals[model.slot];
  const chassis=heads&&model.asset===heads.alternate?heads.base:model.asset;
  const pending=useRef(false);
  const warming=gallery&&model.drone_count&&!touch&&!reduced?pending:undefined;
  const stage=useMemo(()=>{
    const clips=isCustomAsset(model.asset)?[]:clipsFor(model);
    const view=createStage(!!model.drone_count,clips);
    if(gallery&&clips.length&&!model.drone_count){
      clips.push(...demonstrations);
      if(model.slot===2711||model.slot===2712)clips.push({label:'登阶',at:0,duration:3});
      view.pose.clock.gallery=galleryMotion(model);
    }
    return view;
  },[chassis,model.slot,model.drone_count,team,slot,wide,gallery,attempt]);
  useLayoutEffect(()=>{
    if(stage.detail){stage.detail=undefined;stage.magnify(1);}
  },[model.asset,stage]);
  const scene=<div className="bay-stage" aria-label={model.name+' · '+(gallery&&!touch?'中键拖动视角 · 滚轮缩放':stageHint(!!stage.clips.length&&(!touch||!wide||gallery)))}>
    {gallery?<Backdrop/>:wide&&<div className="bay-orbit" key={team+slot+model.asset} aria-hidden="true"><i/><i/></div>}
    <PreviewBoundary key={attempt} onFailure={onFailure} onRetry={()=>{useGLTF.clear(robotAssetUrl(model.asset));setAttempt(a=>a+1);}}>
      <Canvas frameloop="demand" shadows dpr={touch?(gallery?Math.min(1.75,window.devicePixelRatio):window.devicePixelRatio):[1,1.5]} camera={{fov:33,near:.05,far:45}} gl={{antialias:!touch||options.quality==='high',alpha:true}}>
        <Studio team={team}/>
        <Suspense fallback={<Html center position={[0,.7,0]}><span className="bay-loading">装载机体…</span></Html>}>
          <Machine warming={warming} matrix={matrix} stage={stage} reduced={reduced} key={chassis+team+slot} model={model} slot={slot} team={team} onInspect={onInspect}/>
          {stage.pose.clock.gallery&&<GalleryScene matrix={matrix} motion={stage.pose.clock.gallery} rotation={stage.rotation} team={team}/>}
          {onDraw&&<FirstFrame warming={warming} key={gallery?model.slot+':'+model.asset:undefined} onDraw={onDraw}/>}
          {opening&&<FlightLines exitDuration={exitDuration}/>}
          <HangarLights stage={stage} reduced={reduced} gallery={gallery}/>
        </Suspense>
        <Lens opening={opening} stage={stage} wide={wide} gallery={gallery} reduced={reduced} model={model}/>
      </Canvas>
    </PreviewBoundary>
  </div>;
  if(gallery)return <StageControls model={model} stage={stage} reduced={reduced} gallery hintHost={hintHost}>{scene}{children}</StageControls>;
  return <>{scene}{!wide&&<StageControls model={model} stage={stage} reduced={reduced} gallery={false}/>}</>;
}
