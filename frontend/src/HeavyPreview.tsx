import {bindGroundOptics} from './groundOptics';
import {mountMatrixArmor} from './matrixArmor';
import {robotStrips,studioStrips} from './robotStrips';
import {bindLobSight} from './lobSight';
import {heavyAxes,type ShowClock} from './player/showMotion';
import {useEffect,useLayoutEffect,useMemo,useRef,type MutableRefObject} from 'react';
import {useFrame,useThree} from '@react-three/fiber';
import * as THREE from 'three';
import {useRobotScene} from './customModels';
import {studioRobot} from './studioRobot';
import {lightControl} from './techCore';
import {heavyRound} from './heavyFeed';
import {HEAVY_CONCEPT,bindHeavyConcept,previewHeavy,demoCore,demoSeat,heavyUnit,poseHeavyShot} from './heavyConcept';
import type {TeamId} from './types';

export function HeavyPreviewRound({ball}:{ball:MutableRefObject<THREE.Mesh|null>}){
  const {geometry,material}=heavyRound();
  return <mesh ref={ball} visible={false} geometry={geometry} material={material}>
    <mesh>
      <planeGeometry args={[.14,.14]}/>
      <shaderMaterial transparent depthWrite={false} blending={THREE.AdditiveBlending} toneMapped={false}
        vertexShader={`
          varying vec2 offset;
          void main(){
            offset=uv-.5;
            vec4 centre=modelViewMatrix[3];
            centre.xy+=position.xy*length(modelViewMatrix[0].xyz);
            gl_Position=projectionMatrix*centre;
          }`}
        fragmentShader={`
          varying vec2 offset;
          void main(){
            float a=1.-smoothstep(0.,.5,length(offset));
            gl_FragColor=vec4(.91,1.,.965,.65*a*a);
          }`}/>
    </mesh>
  </mesh>;
}

export function HeavyPreview({matrix,team,demo,playing=true,playhead,onStage,clock}:{matrix?:boolean;clock?:ShowClock;team:TeamId;demo:boolean;playing?:boolean;playhead:MutableRefObject<number>;onStage:(i:number)=>void}){
  const source=useRobotScene(HEAVY_CONCEPT),unit=useMemo(heavyUnit,[]),core=useMemo(demoCore,[]);
  const lamps=useMemo(()=>lightControl(core),[core]);
  useEffect(()=>lamps.dispose,[lamps]);
  useEffect(()=>core.dispose,[core]);
  const {asset,rig,ore}=useMemo(()=>{
    const asset=studioRobot(source,team);
    asset.traverse(o=>{
      if(!(o instanceof THREE.Mesh)||o.material.name!=='TeamGlow')return;
      o.material.emissive.set(team==='red'?0xff0b04:0x055cff);
      o.material.toneMapped=false;
    });
    return {asset,rig:bindHeavyConcept(asset,unit),ore:unit.clone(true)};
  },[source,unit,team]);
  const optics=useMemo(()=>bindGroundOptics(asset),[asset]);
  const sight=useMemo(()=>bindLobSight(asset,true),[asset]);
  const studio=useThree(state=>state.scene);
  useLayoutEffect(()=>matrix?mountMatrixArmor(robotStrips(asset,HEAVY_CONCEPT),'1'):undefined,[asset,matrix]);
  useEffect(()=>studioStrips(studio,asset,HEAVY_CONCEPT),[studio,asset]);
  const frame=useRef<THREE.Group>(null);
  const socket=useRef<THREE.Group>(null),bench=useRef<THREE.Group>(null),ball=useRef<THREE.Mesh>(null);
  const stageRef=useRef(0);
  useFrame((_,dt)=>{
    if(demo&&playing)playhead.current+=Math.min(dt,.05);
    const action=clock?.action,p=clock?.phase??0,cycle=Math.sin(Math.PI*p)**2;
    const joint=action?heavyAxes.indexOf(action):-1;
    const gallery=clock?.gallery,motion=gallery?.state;
    const ready=!action&&(gallery?.arm?.section==='发射'||gallery?.arm?.section==='底盘运动'&&
      (gallery.held('自瞄')||Number.isFinite(gallery.state.fire)||gallery.state.target>0));
    const chassis=action===''&&!ready||action==='底盘行驶'||action==='悬挂压缩'||action==='登阶';
    if(gallery){
      // Keep the chassis origin at the track datum throughout the climb.
      frame.current!.position.x=-(1-gallery.state.course)*.27/1.32;
      gallery.optics=optics;
      gallery.barrel=rig.launcher;
      gallery.ready=ready;
      asset.rotation.y=gallery.state.turn;
    }
    const lob=action==='吊射瞄具';
    const axis=motion&&ready?{
      yaw:motion.yaw-Math.atan2(Math.sin(motion.turn),Math.cos(motion.turn)),pitch:motion.pitch,spinTime:Number.isFinite(motion.fire)?motion.fire:0,age:motion.fire,
    }:action==='云台偏航'||action==='云台俯仰'||action==='摩擦轮'||lob?{
      yaw:action==='云台偏航'?.65*Math.sin(2*Math.PI*p):0,
      pitch:.1+((action==='云台俯仰'||lob) ? .26*cycle : 0),
      lobLift:lob?cycle:0,
      spinTime:action==='摩擦轮'?p*480/482:0,
    }:undefined;
    const manual=gallery?.arm?.section==='机械臂'&&!action?gallery.arm.hands[0].angles:undefined;
    const {stage,t,age}=previewHeavy(rig,axis?20:chassis||joint>=0?0:playhead.current,demo&&!chassis,core,axis,joint,cycle,manual);
    sight(lob?cycle:0);
    if(action==='兑矿'){
      // Leave the seated mineral on its pin for inspection after release.
      core.unit.visible=t>=10.45;
      const rotation=THREE.MathUtils.radToDeg(core.q.rotation.x);
      lamps.update(team,{stage:t<10.45?'moving':'inserting',repeat_cooldown_s:0},{
        inserted:t<10.45?0:.169-core.unit.position.x,lifted:core.slide.position.y+.208,
        flipped:THREE.MathUtils.radToDeg(core.p.rotation.z),rotation,target_rotation:-70,
        step_times:[11.14,11.7,12.45,13.15,13.33].map(at=>t>=at?at:null),
      },t,rotation);
    }
    if(clock){
      const travel=action==='悬挂压缩'?.02*cycle:0;
      for(let i=0;i<2;i++)rig.suspension(i,travel-(motion?.rear??0),travel);
      asset.position.y=-travel;
      rig.wheels.forEach((wheel,i)=>{wheel.rotation.z=(action==='底盘行驶'?-p*Math.PI*8:0)-(gallery?.wheel(i)??0);});
    }
    if(stage!==stageRef.current){stageRef.current=stage;onStage(stage);}
    socket.current!.visible=demo&&!chassis&&joint<0&&(action==='取矿'||t<3.8);
    bench.current!.visible=demo&&stage===2;
    ore.visible=demo&&!chassis&&joint<0&&t<2.5;
    poseHeavyShot(ball.current!,rig.launcher,rig.root,demo&&!Number.isFinite(motion?.fire)?age:Infinity);
  },-.5);
  return <group ref={frame} scale={clock?1:demo?1.32:1.65} position={[clock?-.27/1.32:demo?-.27:-.23,0,0]}>
    <primitive object={asset}/>
    <primitive object={core.root}/>
    <group ref={socket}>
      <mesh position={[.62,.30,0]} castShadow><boxGeometry args={[.092,.6,.092]}/><meshStandardMaterial color="#324654" metalness={.7}/></mesh>
      <group position={demoSeat.bore} quaternion={demoSeat.axis}>
        <mesh position={[-.021,0,0]} rotation={[0,0,Math.PI/2]}><cylinderGeometry args={[.06,.067,.042,36]}/><meshStandardMaterial color="#273540" metalness={.5}/></mesh>
        <mesh position={[-.008,0,0]} rotation={[0,Math.PI/2,0]}><torusGeometry args={[.062,.002,8,40]}/><meshStandardMaterial color="#fbb460" emissive="#f49d3d" emissiveIntensity={2}/></mesh>
        <primitive object={ore}/>
      </group>
    </group>
    <group ref={bench}>
      <mesh position={[.665,.38,0]} receiveShadow><boxGeometry args={[.55,.04,.45]}/><meshStandardMaterial color="#415568" metalness={.6}/></mesh>
      {[-1,1].map(side=><group key={side}>
        <mesh position={[.68,.18,side*.18]}><boxGeometry args={[.38,.36,.035]}/><meshStandardMaterial color="#203545"/></mesh>
      </group>)}
    </group>
    <HeavyPreviewRound ball={ball}/>
  </group>;
}
