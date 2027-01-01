import {gameDeck,assistHeight} from './as4Rig.mjs';
import {stripBatch} from './lightStrips';
import {useEffect,useLayoutEffect,useMemo,useRef,type MutableRefObject} from 'react';
import {useFrame,useThree,type ThreeEvent} from '@react-three/fiber';
import * as THREE from 'three';
import {mergeGeometries} from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import {RoundedBoxGeometry} from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';
import {beyondDriverRange,liveAlpha} from './world';
import {sideAngles,mastAngles,commandChannels} from './commandView';
import type {Drone,Robot,RenderFeed,TeamId,RobotHardware} from './types';
import {cloneForTeam,statusLens} from './teamMaterials';
import {useRobotScene} from './customModels';
import {batchStaticStructure} from './rigidMeshes';
import {touch} from './mobile/device';
import {options} from './player/options';
import {baseX,contactTime,deckTime,rotorAngle,strikePose} from './player/galleryFlight';
import {mountGalleryPlate} from './matrixArmor';

// The deck and its wells use the same 150 mm pitch and fixed world axes as
// make_drones. All dimensions in the modelling helpers below are millimetres.
const mm=.001;
const deckTop=200*mm,halfPlate=4*mm,paintHeight=.15*mm;
const liftY=deckTop-halfPlate-paintHeight;

// The collision disc and the three exported motor housings have different
// half-heights. Seat the mesh on the painted surface in both views.
export function droneEnvelope(body:THREE.Object3D){
  const box=new THREE.Box3().setFromObject(body,true);
  return {seat:-box.min.y,top:box.max.y};
}
export function droneSeatHeight(body:THREE.Object3D){
  return droneEnvelope(body).seat;
}
// All four wells are opaque up to the bottom of the rounded cap. The
// command view has several eyes, so only a single driving eye can use it.
export function belowDeck(eye:number,base:number,highest:number){
  return Math.max(eye,highest)<base+deckTop-.002;
}
export function droneSeatOffset(d:Drone,bayZ:number,seat:number){
  const correction=bayZ+deckTop+seat-d.dock[2];
  if(d.state==='docked')return correction;
  if(d.flight_phase!=='launch'&&d.flight_phase!=='descend')return 0;
  const distance=Math.hypot(d.x-d.dock[0],d.y-d.dock[1],d.z-d.dock[2]);
  return correction*(1-THREE.MathUtils.smoothstep(distance,0,seat));
}

// Square support under all four corner posts, including the largest airframe.
const halfPad=70.5;
function outline(fitted:boolean){
  const a=halfPad,b=fitted?69.5:50;
  return [[-a,-b],[-b,-a],[b,-a],[a,-b],[a,b],[b,a],[-b,a],[-a,b]];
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
    const m=new THREE.MeshStandardMaterial({name:'HangarHardware',color,metalness,roughness});
    materials.add(m);return m;
  }
  const alloy=surface('#ccd0d3',.48,.4),graphite=surface('#4f5660'),black=surface('#181b20',.23);
  const status=surface('#ffffff',.08),light=team==='red'?'#ff2817':'#268cff';
  status.emissive.set(light);status.color.set(light);status.emissiveIntensity=1.65;
  const glass=surface('#102030',.7,.16),ring=surface('#48627a',.69,.23);
  function mesh(parent:THREE.Object3D,g:THREE.BufferGeometry,m:THREE.Material,x=0,y=0,z=0){
    // Each piece uses a single material. Extrudes, cylinders and boxes split
    // caps and walls into groups only for multi-material meshes.
    g.clearGroups();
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
  // A 300 × 300 cassette. Only the central spine and outer 4 mm of
  // the casing rise above the service floor. Guides sit outside the cage.
  const anodized=surface('#5b508f',.58,.39),amber=surface('#eca038',.31);
  root.name='Hangar';
  fixed(black,0,6,0,298,12,298,4);
  for(const k of [-124,0,124]){
    fixed(graphite,k,75,0,k?44:96,4,292);
    for(const x of [-75,75])fixed(graphite,x,75,k,54,4,k?44:96);
  }
  fixed(graphite,0,137,0,2,120,292);
  fixed(graphite,0,137,0,292,120,2);
  for(const k of [-148,0,148]){
    fixed(alloy,k,198,0,4,4,292);
    fixed(alloy,0,198,k,300,4,4);
  }
  const guides=stripBatch(4);
  for(let i=0;i<4;i++){
    const yaw=i*Math.PI/2;
    const panel=(m:THREE.Material,x:number,y:number,w:number,h:number,z=149,d=1,tilt=0)=>{
      const g=block(w,h,d).toNonIndexed();
      g.rotateZ(tilt).translate(x*mm,y*mm,z*mm).rotateY(yaw);
      if(!batches.has(m))batches.set(m,[]);
      batches.get(m)!.push(g);
    };
    panel(black,0,137,292,118,146.8,1.5);
    panel(graphite,0,137,289,115,147.9,1);
    panel(alloy,0,82,292,9,149,2);
    panel(anodized,0,187,292,17,149,2);
    panel(black,0,166,270,14);
    panel(status,0,166,252,4,149.7,.5);
    guides.add(new THREE.Matrix4().makeRotationY(yaw),
      new THREE.Vector3(-.126,.166,.1502),new THREE.Vector3(.126,.166,.1502),
      new THREE.Vector3(0,.002,0),status.emissive,.78);
    // Both side power drawers leave a recessed socket for the pan/tilt eye.
    for(const side of [-1,1]){
      fixed(graphite,side*86,44,137,116,64,24,4,yaw);
      panel(black,side*86,45,102,47,149.3);
      for(let l=0;l<6;l++)panel(graphite,side*86,27+l*7,96,3,149.8,.4);
      panel(alloy,side*26,44,5,67,136,26);
      panel(black,side*72,121,134,65);
      panel(graphite,side*72,121,127,60,149.55,.4);
      for(let j=i===0?1:0;j<3;j++)panel(alloy,side*(28+j*44),121,70,4,149.8,.4,side*(j===1?-.98:.98));
      for(const x of [12,135]){
        panel(black,side*x,187,7,7,149.8,.4);
        panel(alloy,side*x,187,3,2,149.95,.1);
      }
      for(let j=0;j<3;j++)panel(amber,side*(118+8*j),82,4,8,149.9,.2,-.4);
    }
    fixed(alloy,148,104,148,4,184,4,1,yaw);
    fixed(black,0,43,105,47,63,5,1,yaw);
    if(i===2)fixed(anodized,0,43,142,47,64,15,2,yaw);
  }
  const badge=paint(0,88,18,0,121,149.98);
  badge.material.polygonOffset=true;
  badge.material.polygonOffsetFactor=-1;
  badge.material.polygonOffsetUnits=-1;
  const pads=commandChannels.map(index=>{
    const x=index%2?-75:75,z=index<3?-75:75;
    const plate=new THREE.ExtrudeGeometry(padShape(index<=count),{depth:2*halfPlate,bevelEnabled:false});
    plate.translate(0,0,-halfPlate).rotateX(-Math.PI/2);
    const platform=mesh(root,plate,alloy,x,liftY/mm,z);
    platform.name='DroneBay_'+(index-1);
    const marking=paint(index,2*halfPad,2*halfPad,x,deckTop/mm,z);
    marking.rotation.x=-Math.PI/2;
    platform.attach(marking);
    const led=surface('#f0f4ff',0);
    statusLens(led);
    led.emissive.set('#d6ebff');
    const lamp=mesh(root,block(18,1.2,1.2),led,x+39,199.4,z-71.8);
    lamp.castShadow=false;
    lamp.visible=index<=count;
    // The outer sleeve is attached to the base, the inner sleeve to the
    // pallet. The intermediate sleeve travels half the 108 mm stroke.
    let move=(y:number)=>{platform.position.y=y;};
    if(index<=count){
      const tube=(parent:THREE.Object3D,radius:number,high:number,m:THREE.Material,at:number)=>{
        const part=mesh(parent,new THREE.CylinderGeometry(radius*mm,radius*mm,high*mm,16,1,true),m,0,at,0);
        part.castShadow=false;return part;
      };
      const stage=new THREE.Group();stage.position.set(x*mm,0,z*mm);
      stage.name='LiftStage_'+(index-1);root.add(stage);
      tube(stage,23,62,black,43);
      tube(stage,24,6,anodized,71);
      const guide=tube(stage,19,62,alloy,48);
      tube(guide,20,5,ring,28);
      tube(platform,15,62,graphite,-35);
      tube(platform,17,5,amber,-7);
      const drive=mesh(stage,block(22,40,22,3),anodized,38,35,0);
      drive.name='LiftDrive_'+(index-1);
      mesh(stage,block(47,9,18),graphite,26,59,0);
      move=(y:number)=>{
        platform.position.y=y;
        guide.position.y=.048+(y-liftY+.108)*.5;
      };
      move(liftY);
    }
    return {platform,led,move};
  });
  // There is no transmitter on the side facing the central rune.
  const cameras=[0,1,2].map(index=>{
    const bracket=new THREE.Group();
    bracket.rotation.y=(1-index)*Math.PI/2;
    root.add(bracket);
    fixed(black,0,43,110,29,25,8,2,bracket.rotation.y);
    fixed(alloy,0,20,122,33,8,26,2,bracket.rotation.y);
    const head=new THREE.Group();bracket.add(head);
    head.position.set(0,.044,.129);
    head.scale.setScalar(.68);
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
  guides.commit();
  casing.add(guides.mesh);
  // Keep the real shell and its four side light strips at any distance.
  // The upper boards and small camera heads become subpixel from below.
  const fittings=root.children.filter(o=>o!==casing&&o.visible);
  let shellOnly=false;
  function setShellOnly(next:boolean){
    if(next===shellOnly)return;
    shellOnly=next;
    for(const o of fittings)o.visible=!next;
  }
  return {root,pads,cameras,upward,setShellOnly,dispose(){
    guides.dispose();
    for(const g of geometries)g.dispose();
    for(const m of materials)m.dispose();
    for(const tex of maps)tex.dispose();
  }};
}

type HangarDeckProps={robot:Robot;feed:MutableRefObject<RenderFeed>;onSelect:(id:string)=>void;groundView?:boolean;scope?:{active:boolean;optic:number}};
export function HangarDeck(props:HangarDeckProps){
  return props.robot.model_slot===2764 ? <SpringDeck {...props}/> : <VerticalDeck {...props}/>;
}
function VerticalDeck({robot,feed,onSelect,groundView=false,scope}:HangarDeckProps){
  const count=robot.drones!.length;
  const deck=useMemo(()=>buildDeck(robot.team,count),[robot.team,count]);
  useEffect(()=>()=>deck.dispose(),[deck]);
  useFrame(({camera,gl})=>{
    const {frame,previous,hangarGimbal}=feed.current;
    const r=frame?.robots.find(r=>r.id===robot.id),bay=frame?.court.hangars?.[robot.team];
    if(!frame||!r||!bay)return;
    deck.root.position.set(bay.x-frame.court.width/2,bay.z,bay.y-frame.court.height/2);
    deck.root.rotation.y=Math.PI/2-bay.yaw;
    const p=deck.root.position,m=camera.matrixWorldInverse.elements;
    const depth=-(m[2]*p.x+m[6]*p.y+m[10]*p.z+m[14]);
    const far=!touch&&groundView&&!scope?.active&&!scope?.optic&&beyondDriverRange(camera,p);
    const shellOnly=groundView&&(options.robotDetail==='low'||far)&&camera.position.y<bay.z&&
      depth>.15*gl.domElement.height*Math.abs(camera.projectionMatrix.elements[5])/15;
    deck.setShellOnly(shellOnly);
    if(shellOnly)return;
    const prev=previous?.robots.find(o=>o.id===r.id);
    const alpha=liveAlpha(feed.current);
    deck.pads.forEach(({move,led},k)=>{
      const d=r.drones?.[k];
      if(!d)return;
      const drop=d.lift_drop_m??0;
      move(liftY-THREE.MathUtils.lerp(prev?.drones?.[k]?.lift_drop_m??drop,drop,alpha));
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
    if(touch)for(const {platform} of deck.pads){
      const base=deck.root.position.y;
      platform.visible=!groundView||!belowDeck(camera.position.y,base,base+platform.position.y+halfPlate+paintHeight);
    }
  });
  return <group name={'robot:'+robot.id} onPointerDown={(e:ThreeEvent<PointerEvent>)=>{e.stopPropagation();onSelect(robot.id);}}>
    <primitive object={deck.root}/>
  </group>;
}


// Use the same mechanical rig in the robot picker. Only the showroom uses
// a repeating demonstration. Match and replay always consume the lift state.
export const deckAsset=(model:RobotHardware)=>model.asset.replace('/robot-','/drone-');
type DeckPreviewProps={clock?:import('./player/showMotion').ShowClock;model:RobotHardware;team:TeamId;demo:boolean};
export function DeckPreview(props:DeckPreviewProps){
  return props.model.slot===2764 ? <SpringPreview {...props}/> : <VerticalPreview {...props}/>;
}
function ImpactPlate({clock,team,craft}:{clock:DeckPreviewProps['clock'];team:TeamId;craft:THREE.Object3D}){
  const plate=useRef<THREE.Group>(null);
  useLayoutEffect(()=>mountGalleryPlate(plate.current!,team==='red','base'),[team]);
  useFrame(()=>{
    const target=plate.current!;
    target.visible=clock?.action==='无人机撞击';
    if(!target.visible||!clock)return;
    const t=clock.current;
    target.position.set(baseX,.59,craft.position.z);
    const material=(target.children[0] as THREE.Mesh<THREE.BufferGeometry,THREE.MeshStandardMaterial>).material;
    material.transparent=true;
    material.opacity=THREE.MathUtils.smoothstep(t,1.8,2.5)*(1-THREE.MathUtils.smoothstep(t,8.2,9));
    material.color.setScalar(t>=contactTime&&t<contactTime+.14?12:1);
  });
  return <group ref={plate} rotation={[0,-Math.PI/2,0]}/>;
}

function previewFlight(body:THREE.Object3D,rotors:(THREE.Object3D|undefined)[],model:RobotHardware,
  clock:DeckPreviewProps['clock'],chosen:boolean,flight:number,phase:number,dt:number){
  const spring=model.slot===2764;
  const strike=clock?.action==='无人机撞击'&&chosen;
  const t=strike?clock.current:phase;
  body.rotation.z=0;
  if(strike){
    const pose=strikePose(t,body.position.x,model.drone!.radius_m);
    body.position.x=pose.position;
    body.rotation.z=pose.bank;
    body.position.y=THREE.MathUtils.lerp(body.position.y,.59,flight);
  }else body.position.y+=flight*(clock?.action==='四机弹射'?.36:clock?.23:.103);
  const angle=clock?.action==='旋翼对转'?clock.phase*Math.PI*16:
    chosen?rotorAngle(t,spring?3:2.5,(spring?5.55:5.5)+(strike?4:0),spring?.85:.3):0;
  for(const [k,rotor] of rotors.entries())if(rotor){
    const sign=k%2?1:-1;
    rotor.rotation.y=clock?angle*sign:rotor.rotation.y+dt*flight*120*sign;
  }
}
function VerticalPreview({model,team,demo,clock}:DeckPreviewProps){
  const count=model.drone_count!;
  const scene=useRobotScene(deckAsset(model));
  const deck=useMemo(()=>buildDeck(team,count),[team,count]);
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
    const t=clock?.current??elapsed.current+1.9,strike=clock?.action==='无人机撞击',phase=strike?deckTime(t):t%8;
    if(clock)deck.cameras.forEach((head,i)=>{
      const {pan,pitch}=sideAngles(i);
      const turn=Math.sin(2*Math.PI*clock.phase);
      head.rotation.set(-pitch-(clock.action==='机库俯仰'?turn*.35:0),-pan-(clock.action==='机库偏航'?turn:0),0,'YXZ');
    });
    const smooth=THREE.MathUtils.smoothstep;
    craft.forEach(({body,seat,rotors},i)=>{
      const {platform}=deck.pads[i];
      const chosen=strike?i===0:(!clock||clock.action==='机位 '+(i+1)+' 起降')&&i===(Math.floor(t/8)+(clock?0:1))%count;
      const rise=!demo?1:clock?.action==='平台升降'?Math.sin(Math.PI*clock.phase)**2:
        clock&&!chosen?0:chosen?smooth(phase,0,2.2)-smooth(phase,5.8,8):0;
      const flight=chosen&&demo?smooth(phase,2.5,3.8)-smooth(phase,4.2,5.5):0;
      deck.pads[i].move(liftY-.108*(1-rise));
      body.position.copy(platform.position);
      body.position.y+=halfPlate+paintHeight+seat;
      previewFlight(body,rotors,model,clock,chosen,flight,phase,dt);
    });
  },-.5);
  return <group scale={clock?1:4.65}>
    <primitive object={deck.root}/>
    {craft.map(({body},i)=><primitive key={i} object={body}/>)}
    {clock&&<ImpactPlate clock={clock} team={team} craft={craft[0].body}/>}
  </group>;
}

function SpringDeck({robot,feed,onSelect,groundView=false,scope}:HangarDeckProps){
  const multiDraw=useThree(s=>!touch&&s.gl.extensions.has('WEBGL_multi_draw'));
  const deck=useMemo(()=>gameDeck(robot.team,multiDraw),[robot.team,multiDraw]);
  useEffect(()=>()=>deck.dispose(),[deck]);
  useFrame(({camera,gl})=>{
    const {frame,previous,hangarGimbal}=feed.current;
    const r=frame?.robots.find(r=>r.id===robot.id),bay=frame?.court.hangars?.[robot.team];
    if(!frame||!r||!bay)return;
    deck.root.position.set(bay.x-frame.court.width/2,bay.z,bay.y-frame.court.height/2);
    deck.root.rotation.y=Math.PI/2-bay.yaw;
    if(!touch)deck.selectDetail(camera,gl.domElement.height,
      groundView&&!scope?.active&&!scope?.optic&&beyondDriverRange(camera,deck.root.position));
    const prev=previous?.robots.find(o=>o.id===r.id);
    const alpha=liveAlpha(feed.current);
    const mix=(x:number|undefined,y:number|undefined)=>{
      const to=y??0,from=x??to;
      return from===to?to:THREE.MathUtils.lerp(from,to,alpha);
    };
    const t=mix(prev?.drones?.[0]?.deck_time,r.drones?.[0]?.deck_time);
    const {pan,pitch}=mastAngles(hangarGimbal?.team===r.team?hangarGimbal:undefined);
    const guide=(d:Drone,time:number)=>d.flight_phase==='descend'?
      THREE.MathUtils.smoothstep(6-((d.phase_until??time)-time),0,.6):
      d.state==='docked'&&d.grip!=null&&d.grip>=.5&&(d.lift_drop_m??1)<.0001?2*(1-d.grip):0;
    deck.pose(t,r.drones!.map((d,k)=>{
      const old=prev?.drones?.[k]??d;
      const drop=mix(old.lift_drop_m,d.lift_drop_m);
      const reset=d.state==='docked'&&d.flight_phase==='charge'&&drop<.094||
        d.state==='flying'&&drop<0&&(d.lift_drop_m??0)>(old.lift_drop_m??0);
      return [drop,mix(old.grip,d.grip),mix(guide(old,previous?.time??frame.time),guide(d,frame.time)),+reset];
    }),pan,pitch);
  });
  return <group name={'robot:'+robot.id} onPointerDown={(e:ThreeEvent<PointerEvent>)=>{e.stopPropagation();onSelect(robot.id);}}>
    <primitive object={deck.root}/>
  </group>;
}


// Use the same mechanical rig in the robot picker. Only the showroom uses
// a repeating demonstration. Match and replay always consume the lift state.
function SpringPreview({model,team,demo,clock}:DeckPreviewProps){
  const count=model.drone_count!;
  const scene=useRobotScene(deckAsset(model));
  const deck=useMemo(()=>gameDeck(team),[team]);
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
    const t=clock?.current??elapsed.current+1.9,strike=clock?.action==='无人机撞击',phase=strike?deckTime(t):t%8;
    const smooth=THREE.MathUtils.smoothstep;
    const tDeck=demo?(clock&&!strike&&clock.action!=='四机弹射'&&!clock.action.startsWith('机位')?
      (clock.action?2.85:0):Math.min(2.85,phase,(8-phase)*2)):0;
    const turn=clock?Math.sin(2*Math.PI*clock.phase):0;
    const chosen=(i:number)=>demo&&(strike?i===0:!clock||clock.action==='四机弹射'||clock.action==='机位 '+(i+1)+' 起降');
    deck.pose(tDeck,craft.map((_,i)=>{
      if(clock?.action==='平台升降')return [.094*Math.cos(Math.PI*clock.phase)**2,0,0,0];
      if(!chosen(i))return [.094,1,0,0];
      const drop=phase<3.05?(200-assistHeight(phase-3))*.001:
        -.0325*(1-smooth(phase,3.25,4.15))+.094*smooth(phase,5.95,6.55);
      return [drop,1-smooth(phase,1.65,2)+smooth(phase,5.55,5.9),
        smooth(phase,4.3,4.75)-smooth(phase,5.55,5.9),+(phase>5.95&&phase<6.55)];
    }),clock?.action==='机库偏航'?turn:0,clock?.action==='机库俯仰'?turn*.35:0);
    craft.forEach(({body,seat,rotors},i)=>{
      const {platform}=deck.pads[i];
      const flight=chosen(i)?smooth(phase,3,3.65)-smooth(phase,4.8,5.55):0;
      body.position.copy(platform.position);
      body.position.y+=seat;
      previewFlight(body,rotors,model,clock,chosen(i),flight,phase,dt);
    });
  },-.5);
  return <group scale={clock?1:4.65}>
    <primitive object={deck.root}/>
    {craft.map(({body},i)=><primitive key={i} object={body}/>)}
    {clock&&<ImpactPlate clock={clock} team={team} craft={craft[0].body}/>}
  </group>;
}
