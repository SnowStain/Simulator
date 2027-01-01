import {useEffect,useLayoutEffect,useMemo,useRef} from 'react';
import {useFrame} from '@react-three/fiber';
import * as THREE from 'three';
import type {TeamId} from '../types';
import type {GalleryMotion} from './galleryMotion';
import {galleryTarget} from './galleryTarget';
import {gallerySight} from './gallerySight';
import {galleryRounds} from './galleryRounds';
import {displayScale} from './hangarView';

function markings(){
  const canvas=document.createElement('canvas');
  canvas.width=canvas.height=1024;
  const c=canvas.getContext('2d')!;
  c.translate(512,512);
  c.lineWidth=2;c.strokeStyle='#c4b8ff88';
  for(let i=-5;i<=5;i++){
    c.beginPath();c.moveTo(-512,i*96);c.lineTo(512,i*96);
    c.moveTo(i*96,-512);c.lineTo(i*96,512);c.stroke();
  }
  c.lineWidth=5;c.strokeStyle='#afff00';
  for(const side of [-1,1])for(let i=-3;i<=3;i++){
    const x=i*96,z=side*288;
    c.beginPath();c.moveTo(x-12,z-13);c.lineTo(x,z);c.lineTo(x-12,z+13);c.stroke();
  }
  const fade=c.createRadialGradient(0,0,220,0,0,510);
  fade.addColorStop(0,'white');fade.addColorStop(1,'transparent');
  c.globalCompositeOperation='destination-in';c.fillStyle=fade;c.fillRect(-512,-512,1024,1024);
  const texture=new THREE.CanvasTexture(canvas);
  texture.colorSpace=THREE.SRGBColorSpace;texture.anisotropy=4;
  return texture;
}

const overlay={transparent:true,toneMapped:false,depthWrite:false,side:THREE.DoubleSide};
export function GalleryScene({motion,rotation,team,matrix=false}:{matrix?:boolean;motion:GalleryMotion;rotation:number;team:TeamId}){
  const map=useMemo(markings,[]);
  useEffect(()=>()=>map.dispose(),[map]);
  const floor=useRef<THREE.Mesh<THREE.PlaneGeometry,THREE.MeshBasicMaterial>>(null);
  const heading=useRef<THREE.Group>(null);
  const target=useMemo(()=>galleryTarget(team==='red',motion.model.muzzle_z_m+.035),[motion,team]);
  const course=useRef<THREE.Group>(null);
  const tunnel=useRef<THREE.Group>(null);
  const sight=useMemo(()=>gallerySight(rotation,motion.model),[rotation,motion]);
  const flight=useMemo(()=>galleryRounds(motion.large?.02125:.0084),[motion]);
  const rounds=useRef<THREE.Group>(null);
  useLayoutEffect(()=>target.mount(matrix),[target,matrix]);
  useLayoutEffect(()=>target.dispose,[target]);
  useFrame(({invalidate},dt)=>{
    const {state:s,barrel}=motion,grid=floor.current!,ring=heading.current!,car=target.root;
    const {forward,left}=sight;
    grid.material.opacity=.52+.48*s.grid;
    grid.position.copy(forward).multiplyScalar(-((2*s.scrollX)%.375))
      .addScaledVector(left,-((2*s.scrollY)%.375));
    grid.position.y=.011;
    const block=course.current!;
    const gate=tunnel.current!;
    gate.visible=s.course>0&&s.tunnel;
    if(gate.visible){
      gate.position.x=s.edge;
      for(const part of gate.children){
        const mat=(part as THREE.Mesh<THREE.BufferGeometry,THREE.MeshStandardMaterial>).material;
        mat.opacity=s.course*(part===gate.children[0]?.46:.78);
      }
    }
    block.visible=s.course>0&&!gate.visible;
    if(block.visible){
      block.position.x=(s.step?.51:0)+s.edge;
      block.position.y=.006;
      block.scale.set(s.step?1.02:.085,s.height,1);
      block.children.forEach((part,i)=>{
        (part as THREE.Mesh<THREE.BufferGeometry,THREE.MeshStandardMaterial>).material.opacity=s.course;
        if(i===1)part.position.x=s.step?-.48:0;
      });
    }
    ring.visible=s.spin>0;
    if(ring.visible){
      ring.rotation.y=rotation+s.turn;
      for(const arc of ring.children)(arc as THREE.Mesh<THREE.RingGeometry,THREE.MeshBasicMaterial>).material.opacity=s.spin;
    }
    car.visible=s.target>0&&!!barrel;
    const advance=()=>{
      if(flight.step(dt,car.visible?target.panels:[],rounds.current!.children))invalidate();
      s.hit=flight.hit>=0;
    };
    if(!car.visible&&!motion.launches.length){advance();return;}
    car.position.copy(forward).multiplyScalar(s.range*displayScale).addScaledVector(left,s.offset*displayScale);
    car.rotation.y=rotation+s.heading;
    const lens=motion.optics?.sample(sight.robot,s.yaw,s.pitch);
    const aim=motion.held('自瞄');
    s.guidance=aim&&lens?sight.acquire(lens,target.panels,motion):null;
    // Keep the muzzle and launch velocity of each shot. A moving plate can
    // evade a round after release, even when the next frame has a lock.
    if(motion.ready&&lens)for(const age of motion.launches){
      flight.fire(age,lens,sight.speed,forward,left,s.vx,s.vy);
    }
    advance();
    target.light(s.target,flight.hit);
  });
  return <>
    <mesh ref={floor} rotation={[-Math.PI/2,0,rotation]} position={[0,.011,0]} renderOrder={3}>
      <planeGeometry args={[4,4]}/><meshBasicMaterial {...overlay} map={map}/>
    </mesh>
    <group rotation={[0,rotation,0]} scale={displayScale}>
      <group ref={tunnel} visible={false}>
        <mesh position={[.275,.2775,0]}>
          <boxGeometry args={[.55,.055,1.1]}/><meshStandardMaterial transparent depthWrite={false} color="#a08ccf"/>
        </mesh>
        {[-1,1].map(side=><mesh position={[.275,.125,.535*side]} key={side}>
          <boxGeometry args={[.55,.25,.03]}/><meshStandardMaterial transparent color="#7e6ba7"/>
        </mesh>)}
        {[0,.55].map(x=><mesh position={[x,.256,0]} key={x}>
          <boxGeometry args={[.01,.012,1.1]}/><meshBasicMaterial {...overlay} color="#bcff48"/>
        </mesh>)}
      </group>
      <group ref={course} visible={false}>
        <mesh position={[0,.5,0]} receiveShadow>
          <boxGeometry args={[1,1,.93]}/><meshStandardMaterial color="#534778" transparent/>
        </mesh>
        <mesh position={[0,.99,0]}>
          <boxGeometry args={[.038,.03,.93]}/><meshBasicMaterial {...overlay} color="#bcff48"/>
        </mesh>
        {[-1,1].map(side=><mesh key={side} position={[0,1,side*.43]}>
          <boxGeometry args={[1,.01,.018]}/><meshBasicMaterial {...overlay} color="#cabaff"/>
        </mesh>)}
        <mesh position={[-.501,.78,0]}>
          <boxGeometry args={[.003,.12,.93]}/><meshBasicMaterial {...overlay} color="#ab89ff"/>
        </mesh>
      </group>
    </group>
    <group ref={heading} position={[0,.013,0]}>
      {[0,1,2,3].map(i=><mesh key={i} rotation={[-Math.PI/2,0,0]} renderOrder={3}>
        <ringGeometry args={[1.09,1.13,40,1,i*Math.PI/2-.59,1.18]}/>
        <meshBasicMaterial {...overlay} color={i?'#b398ff':'#afff00'}/>
      </mesh>)}
    </group>
    <group ref={rounds}>
      {Array.from({length:flight.capacity},(_,i)=><mesh key={i} visible={false}>
        <sphereGeometry args={[flight.radius*displayScale,12,8]}/>
        <meshBasicMaterial color={motion.large?'#ffcc79':'#baff52'}/>
      </mesh>)}
    </group>
    <primitive object={target.root}/>
  </>;
}
