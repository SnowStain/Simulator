import {useEffect,useMemo,useRef,type MutableRefObject} from 'react';
import {useFrame} from '@react-three/fiber';
import * as THREE from 'three';
import {useRobotScene} from './customModels';
import {cloneForTeam} from './teamMaterials';
import {HEAVY_CONCEPT,bindHeavyConcept,previewHeavy,demoCore,demoSeat,heavyUnit} from './heavyConcept';
import type {TeamId} from './types';

export function HeavyPreview({team,demo,playing=true,playhead,onStage}:{team:TeamId;demo:boolean;playing?:boolean;playhead:MutableRefObject<number>;onStage:(i:number)=>void}){
  const source=useRobotScene(HEAVY_CONCEPT),unit=useMemo(heavyUnit,[]),core=useMemo(demoCore,[]);
  useEffect(()=>core.dispose,[core]);
  const {asset,rig,ore}=useMemo(()=>{
    const asset=cloneForTeam(source,team);
    asset.traverse(o=>{
      if(!(o instanceof THREE.Mesh)||o.material.name!=='TeamGlow')return;
      o.material.emissive.set(team==='red'?0xff0b04:0x055cff);
      o.material.toneMapped=false;
    });
    return {asset,rig:bindHeavyConcept(asset,unit),ore:unit.clone(true)};
  },[source,unit,team]);
  const socket=useRef<THREE.Group>(null),bench=useRef<THREE.Group>(null),ball=useRef<THREE.Mesh>(null);
  const stageRef=useRef(0);
  useFrame((_,dt)=>{
    if(demo&&playing)playhead.current+=Math.min(dt,.05);
    const {stage,t,pitch,age}=previewHeavy(rig,playhead.current,demo,core);
    if(stage!==stageRef.current){stageRef.current=stage;onStage(stage);}
    socket.current!.visible=demo&&t<3.8;
    bench.current!.visible=demo&&stage===2;
    ore.visible=demo&&t<2.5;
    const shot=ball.current!;
    shot.visible=demo&&age<.48;
    if(shot.visible){
      // Slow-motion sample of the 2027 heavy's 15.6 m/s trajectory.
      const flight=age/10,d=.3+15.6*flight;
      shot.position.set(d*Math.cos(pitch),.64+d*Math.sin(pitch)-4.905*flight*flight,0);
    }
  });
  return <group scale={demo?1.32:1.65} position={[demo?-.27:-.23,0,0]}>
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
        <mesh position={[.475,.44,side*.1125]}><boxGeometry args={[.1,.08,.14]}/><meshStandardMaterial color="#917044" metalness={.65}/></mesh>
      </group>)}
    </group>
    <mesh ref={ball}><sphereGeometry args={[.02125,20,14]}/><meshStandardMaterial color="#ffda68" emissive="#ff9d19" emissiveIntensity={2}/></mesh>
  </group>;
}
