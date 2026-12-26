import {useEffect,useMemo,useRef,type MutableRefObject} from 'react';
import {useFrame,type ThreeEvent} from '@react-three/fiber';
import * as THREE from 'three';
import {mergeGeometries} from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import {RoundedBoxGeometry} from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';
import {liveAlpha} from './world';
import {sideAngles,commandChannels} from './commandView';
import type {Drone,Robot,RenderFeed,TeamId,RobotHardware} from './types';
import {cloneForTeam} from './teamMaterials';
import {useRobotScene} from './customModels';
import {batchStaticStructure} from './rigidMeshes';

// The deck and its wells use the same 150 mm pitch and fixed world axes as
// make_drones. All dimensions in the modelling helpers below are millimetres.
const mm=.001;
const deckTop=200*mm,halfPlate=4*mm,paintHeight=.15*mm;
const liftY=deckTop-halfPlate;

// The collision disc and the three exported motor housings have different
// half-heights. Seat the mesh on the painted surface in both views.
export function droneSeatHeight(body:THREE.Object3D){
  return paintHeight-new THREE.Box3().setFromObject(body,true).min.y;
}
export function droneSeatOffset(d:Drone,bayZ:number,seat:number){
  const correction=bayZ+deckTop+seat-d.dock[2];
  if(d.state==='docked')return correction;
  if(d.flight_phase!=='launch'&&d.flight_phase!=='descend')return 0;
  const distance=Math.hypot(d.x-d.dock[0],d.y-d.dock[1],d.z-d.dock[2]);
  return correction*(1-THREE.MathUtils.smoothstep(distance,0,seat));
}

// Half a millimetre clear of the outer wall. The diagonal corners clear
// the vertical rails. Only fitted wells have a fixed number tab at the rear.
const halfPad=70.5;
function outline(fitted:boolean){
  const a=halfPad,b=48;
  return [[-a,-b],[-b,-a],...(fitted?[[-20,-a],[-20,-64],[20,-64],[20,-a]]:[]),
    [b,-a],[a,-b],[a,b],[b,a],[-b,a],[-a,b]];
}
function padShape(fitted:boolean){
  return new THREE.Shape(outline(fitted).map(([x,z])=>new THREE.Vector2(x*mm,-z*mm)));
}

function stencil(index:number,count:number){
  const canvas=document.createElement('canvas');
  const face=index===0,tag=index<0;
  canvas.width=512;canvas.height=face?108:tag?180:512;
  const c=canvas.getContext('2d')!;
  c.fillStyle=face?'#262933':'#40434a';c.fillRect(0,0,canvas.width,canvas.height);
  c.fillStyle='#f5eddb';
  if(tag){
    c.fillStyle='#212735';c.fillRect(0,0,512,180);
    c.fillStyle='#fff3dc';c.font='italic 900 150px system-ui';c.fillText('0'+(-index),147,146);
    c.fillStyle='#ffb13d';
    for(let x=0;x<3;x++){
      c.fillRect(20+32*x,70,18,52);c.fillRect(402+32*x,70,18,52);
    }
  }else if(face){
    c.font='italic 900 74px system-ui';c.fillText('AS-'+count,22,81);
    c.fillStyle='#aeb5bc';c.font='bold 22px monospace';c.fillText('ARTINX',303,54);
    c.fillRect(305,67,153,4);
  }else{
    c.lineWidth=4;c.strokeStyle='#e4dac7';c.beginPath();
    for(const [x,z] of outline(index<=count))c.lineTo(256+244*x/halfPad,256+244*z/halfPad);
    c.closePath();c.stroke();
    if(index<=count){
      c.beginPath();c.arc(256,256,141,0,Math.PI*2);c.stroke();
      c.fillRect(212,254,88,4);c.fillRect(254,212,4,88);
      c.font='italic 900 54px system-ui';c.fillText('0'+index,72,88);
      c.fillStyle='#f1ad3d';
      for(const [x,y] of [[428,84],[84,428],[428,428]]){
        c.save();c.translate(x,y);c.beginPath();c.rect(-38,-22,76,44);c.clip();
        c.rotate(.56);for(let j=-2;j<=2;j++)c.fillRect(j*27-6,-60,12,120);c.restore();
      }
    }else{
      c.fillStyle='#202129';
      for(let j=0;j<14;j++)c.fillRect(52,58+29*j,408,14);
    }
    // Brushed nonslip finish. The pattern stays stable across replays.
    for(let i=0;i<512;i++){
      c.fillStyle=i%3?'#ffffff06':'#0000000c';c.fillRect((i*193)%512,i,160,1);
    }
  }
  const texture=new THREE.CanvasTexture(canvas);
  texture.colorSpace=THREE.SRGBColorSpace;texture.anisotropy=8;
  return texture;
}

function buildDeck(team:TeamId,count:number){
  const root=new THREE.Group();
  const materials=new Set<THREE.Material>(),geometries=new Set<THREE.BufferGeometry>();
  const maps:THREE.Texture[]=[];
  function surface(color:string,metalness=.36,roughness=.55){
    const m=new THREE.MeshStandardMaterial({color,metalness,roughness});
    materials.add(m);return m;
  }
  const alloy=surface('#ccd0d3',.48,.4),graphite=surface('#4f5660'),black=surface('#181b20',.23);
  const status=surface('#ffffff',.08),light=team==='red'?'#ff2817':'#268cff';
  status.emissive.set(light);status.color.set(light);status.emissiveIntensity=1.65;
  const glass=surface('#102030',.7,.16),ring=surface('#48627a',.69,.23);
  function mesh(parent:THREE.Object3D,g:THREE.BufferGeometry,m:THREE.Material,x=0,y=0,z=0){
    geometries.add(g);
    const obj=new THREE.Mesh(g,m);obj.position.set(x*mm,y*mm,z*mm);
    obj.castShadow=true;obj.receiveShadow=true;parent.add(obj);return obj;
  }
  function block(w:number,h:number,d:number,r=0){
    return r?new RoundedBoxGeometry(w*mm,h*mm,d*mm,1,r*mm):new THREE.BoxGeometry(w*mm,h*mm,d*mm);
  }
  const batches=new Map<THREE.Material,THREE.BufferGeometry[]>();
  const upward:THREE.Mesh[]=[];
  function fixed(m:THREE.Material,x:number,y:number,z:number,w:number,h:number,d:number,r=0,yaw=0){
    const shape=block(w,h,d,r);
    const g=shape.index?shape.toNonIndexed():shape;
    g.translate(x*mm,y*mm,z*mm);
    if(yaw)g.rotateY(yaw);
    if(!batches.has(m))batches.set(m,[]);
    batches.get(m)!.push(g);
  }
  function paint(i:number,w:number,h:number,x:number,y:number,z:number){
    const mat=surface('#ffffff',.18,.67);mat.map=stencil(i,count);maps.push(mat.map);
    const g=i>0?new THREE.ShapeGeometry(padShape(i<=count)):new THREE.PlaneGeometry(w*mm,h*mm);
    if(i>0){
      const uv=g.getAttribute('uv');
      for(let n=0;n<uv.count;n++)uv.setXY(n,.5+uv.getX(n)/(w*mm),.5+uv.getY(n)/(h*mm));
    }
    const o=mesh(root,g,mat,x,y,z);
    if(i!==0)upward.push(o);
    o.castShadow=false;return o;
  }
  fixed(black,0,40,0,296,80,296,5);
  fixed(alloy,0,10,0,300,12,300,4);
  // Open shafts with corner guides. Keep the centre of each well hollow.
  fixed(graphite,0,139,0,2,119,292);
  fixed(graphite,0,139,0,292,119,2);
  for(const k of [-148,0,148]){
    fixed(alloy,k,199,0,4,2,292);
    fixed(alloy,0,199,k,300,2,4);
  }
  for(const s of [-1,1]){
    fixed(graphite,0,97.5,s*148,280,161,4,1.6);
    fixed(graphite,s*148,97.5,0,4,161,280,1.6);
    fixed(alloy,0,188,s*148,294,20,4,2);
    fixed(alloy,s*148,188,0,4,20,294,2);
    for(const t of [-1,1]){
      fixed(alloy,s*145,104,t*145,10,190,10,3);
      fixed(black,s*145,199.4,t*145,5,1.3,5);
      fixed(black,s*120,19,t*149,12,9,2);
    }
    for(let j=0;j<5;j++){
      fixed(black,0,33+9*j,s*149.3,229,5,2);
      fixed(black,s*149.3,33+9*j,0,2,5,229);
    }
    fixed(black,0,109,s*149.4,239,14,2);
    fixed(status,0,109,s*150,227,4,1);
    fixed(status,s*150,109,0,1,4,227);
    for(const z of [-137,137]){
      fixed(alloy,s*146.4,132,z,8,133,16,2);
      fixed(alloy,s*136,132,z<0?-146.4:146.4,16,133,8,2);
    }
    for(const x of [-124,-43,43,124]){
      fixed(black,x,188,s*150,6,6,1);
      fixed(alloy,x,188,s*150.6,3,1,1);
    }
  }
  paint(0,95,20,76,85,150.3);
  const pads=commandChannels.map(index=>{
    const x=index%2?-75:75,z=index<3?-75:75;
    for(const s of [-1,1])for(const t of [-1,1]){
      fixed(alloy,x+s*70,136,z+t*65,3,111,8);
      fixed(black,x+s*70,135,z+t*65,1,109,4);
    }
    // The fixed number tab sits in the gap between the two prop guards.
    if(index<=count){
      fixed(alloy,x,198,z-70,38,4,10,1.2);
      const tag=paint(-index,34,9.8,x,200.35,z-70);
      tag.rotation.x=-Math.PI/2;
    }
    const plate=new THREE.ExtrudeGeometry(padShape(index<=count),{depth:2*halfPlate,bevelEnabled:false});
    plate.translate(0,0,-halfPlate).rotateX(-Math.PI/2);
    const platform=mesh(root,plate,alloy,x,liftY/mm,z);
    platform.name='DroneBay_'+(index-1);
    const marking=paint(index,2*halfPad,2*halfPad,x,(deckTop+paintHeight)/mm,z);
    marking.rotation.x=-Math.PI/2;
    platform.attach(marking);
    const led=surface('#f0f4ff',0);
    led.emissive.set('#d6ebff');
    const lamp=mesh(root,block(18,1.2,2),led,x+39,200,z-73.9);
    lamp.castShadow=false;
    lamp.visible=index<=count;
    return {platform,led};
  });
  // There is no transmitter on the side facing the central rune.
  const cameras=[0,1,2].map(index=>{
    const bracket=new THREE.Group();
    bracket.rotation.y=(1-index)*Math.PI/2;
    root.add(bracket);
    fixed(black,0,156,153,53,49,8,3,bracket.rotation.y);
    fixed(alloy,0,139,170,31,18,34,2,bracket.rotation.y);
    const head=new THREE.Group();bracket.add(head);
    head.position.set(0,.156,.188);
    head.name='Gimbal-'+team+'-'+index;
    mesh(head,block(38,33,25,6),graphite);
    for(const [r,z,m] of [[14,14,black],[11,17,ring],[9,19,glass]] as const){
      const bezel=mesh(head,new THREE.CylinderGeometry(r*mm,r*mm,.004,24).toNonIndexed(),m,0,0,z);
      bezel.rotation.x=Math.PI/2;
    }
    // Keep each camera independently aimable and maskable by CommandView.
    // The tiny bezels share a draw and do not need individual shadow draws.
    batchStaticStructure(head);
    head.traverse(o=>{
      if(o instanceof THREE.Mesh){geometries.add(o.geometry);materials.add(o.material);}
    });
    return head;
  });
  const casing=new THREE.Group();
  root.add(casing);
  for(const [material,parts] of batches){
    mesh(casing,mergeGeometries(parts),material);
    for(const part of parts)part.dispose();
  }
  batchStaticStructure(casing,{trimShadows:false});
  casing.traverse(o=>{
    if(o instanceof THREE.Mesh){geometries.add(o.geometry);materials.add(o.material);}
  });
  return {root,pads,cameras,upward,dispose(){
    for(const g of geometries)g.dispose();
    for(const m of materials)m.dispose();
    for(const tex of maps)tex.dispose();
  }};
}

export function HangarDeck({robot,feed,onSelect,groundView=false}:{robot:Robot;feed:MutableRefObject<RenderFeed>;onSelect:(id:string)=>void;groundView?:boolean}){
  const count=robot.drones!.length;
  const deck=useMemo(()=>buildDeck(robot.team,count),[robot.team,count]);
  useEffect(()=>()=>deck.dispose(),[deck]);
  useFrame(({camera})=>{
    const {frame,previous,hangarGimbal}=feed.current;
    const r=frame?.robots.find(r=>r.id===robot.id),bay=frame?.arena.hangars?.[robot.team];
    if(!frame||!r||!bay)return;
    deck.root.position.set(bay.x-frame.arena.width/2,bay.z,bay.y-frame.arena.height/2);
    deck.root.rotation.y=Math.PI/2-bay.yaw;
    const prev=previous?.robots.find(o=>o.id===r.id);
    const alpha=liveAlpha(feed.current);
    deck.pads.forEach(({platform,led},k)=>{
      const d=r.drones?.[k];
      if(!d)return;
      const drop=d.lift_drop_m??0;
      platform.position.y=liftY-THREE.MathUtils.lerp(prev?.drones?.[k]?.lift_drop_m??drop,drop,alpha);
      const moving=d.state==='docked'&&drop>.0001&&drop<.1079;
      led.emissive.set(moving?'#ffad27':d.state==='disabled'?'#fb4028':d.state==='flying'?'#76fbb3':'#d6ebff');
      led.emissiveIntensity=moving?1.6+Math.sin(11*frame.time):.9;
    });
    deck.cameras.forEach((head,i)=>{
      const {pan,pitch}=sideAngles(i,hangarGimbal?.team===r.team?hangarGimbal:undefined);
      head.rotation.set(-pitch,-pan,0,'YXZ');
    });
    // All top decals face +Y and remain above the bottom even at full lift
    // travel. Leave them available to every lens in the multi-camera view.
    const showTop=!groundView||camera.position.y>=deck.root.position.y;
    for(const decal of deck.upward)decal.visible=showTop;
  });
  return <group name={'robot:'+robot.id} onPointerDown={(e:ThreeEvent<PointerEvent>)=>{e.stopPropagation();onSelect(robot.id);}}>
    <primitive object={deck.root}/>
  </group>;
}


// Use the same mechanical rig in the robot picker. Only the showroom uses
// a repeating demonstration. Match and replay always consume the lift state.
export function DeckPreview({model,team,demo}:{model:RobotHardware;team:TeamId;demo:boolean}){
  const count=model.drone_count!;
  const deck=useMemo(()=>buildDeck(team,count),[team,count]);
  const scene=useRobotScene(model.asset.replace('/robot-','/drone-'));
  const craft=useMemo(()=>Array.from({length:count},()=>{
    const body=cloneForTeam(scene,team);
    const seat=droneSeatHeight(body);
    const rotors=commandChannels.map(n=>body.getObjectByName('Rotor_'+(n-1)));
    return {body,seat,rotors};
  }),[count,team,scene]);
  useEffect(()=>()=>deck.dispose(),[deck]);
  useEffect(()=>()=>{for(const {body} of craft)body.traverse(node=>{
    if(node instanceof THREE.Mesh)for(const m of [node.material].flat())m.dispose();
  });},[craft]);
  const elapsed=useRef(0);
  useFrame((_,dt)=>{
    if(demo)elapsed.current+=Math.min(.05,dt);
    const t=elapsed.current+1.9,phase=t%8;
    const smooth=THREE.MathUtils.smoothstep;
    craft.forEach(({body,seat,rotors},i)=>{
      const {platform}=deck.pads[i];
      const chosen=i===(Math.floor(t/8)+1)%count;
      const rise=!demo?1:chosen?smooth(phase,0,2.2)-smooth(phase,5.8,8):0;
      const flight=chosen&&demo?smooth(phase,2.5,3.8)-smooth(phase,4.2,5.5):0;
      platform.position.y=liftY-.108*(1-rise);
      body.position.copy(platform.position);
      body.position.y+=halfPlate+seat+.103*flight;
      for(const [k,rotor] of rotors.entries())if(rotor)rotor.rotation.y+=dt*flight*63*(k%2?1:-1);
    });
  });
  return <group scale={4.65}>
    <primitive object={deck.root}/>
    {craft.map(({body},i)=><primitive key={i} object={body}/>)}
  </group>;
}
