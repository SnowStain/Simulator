import {screwPose} from './allianceSuspension';
import * as THREE from 'three';

// Front view, mm from the plate centre (+Y up). Traced against the four
// screws in the reference photo. Each pair is an outer edge and its cutout.
// The TDT exporter uses the same contours for its fixed markings.
export const sentryBadgeContours=[
  [
    [[-42.5,33],[-28.5,36.5],[-24.5,40],[9,44],[9.5,38],[19,35],[22.5,28],
     [29,29],[30,30],[44.5,32],[46.5,12],[33,10.5],[32,11.5],[12.5,8],
     [10.5,4.5],[8,1.5],[5.5,-.5],[7,-8],[11,-8],[11,-16.5],[-28,-16.5],
     [-28,-8],[-24,-8],[-22,.5],[-25,3],[-40,4]],
    [[-37,29],[-26,32],[-22,35.5],[4.5,38.5],[5,34],[15.5,31],[19.5,22.5],
     [31,24],[32,25],[40,26],[41,17],[33,16],[32,16.5],[9,13],
     [7.5,10],[5.5,7],[3,4.5],[0,2],[2,-11.5],[-19.5,-11.5],[-16.5,2.5],
     [-20,5.5],[-22,8],[-35.5,8.5]],
  ],
  [
    [[-30,-19],[13.5,-19],[30.5,-41],[-47,-41]],
    [[-27.5,-24],[11,-24],[20.5,-36],[-37,-36]],
  ],
] as const;

export function applyArmorNumber(asset:THREE.Object3D,slot:string){
  const chassis=asset.getObjectByName('Chassis')?.userData;
  const model=chassis?.rm27;
  const sentry=model==='dogleg'||model==='A234'||chassis?.sentryBadge===true||slot==='7';
  const white=sentry||asset.userData.whiteArmorDigits===true;
  const canvas=document.createElement('canvas');canvas.width=canvas.height=512;
  const cadDigit=white&&(model==='balance'||model==='omni');
  const size=cadDigit?.12:white?.104:.043;
  const ctx=canvas.getContext('2d')!;ctx.fillStyle=white?'#f6f4ec':'#15202a';
  if(sentry){
    const scale=canvas.width/(size*1000);
    ctx.setTransform(scale,0,0,-scale,canvas.width/2,canvas.height/2);
    for(const pair of sentryBadgeContours)for(const [[x0,y0],...rest] of pair){
      ctx.moveTo(x0,y0);
      for(const [x,y] of rest)ctx.lineTo(x,y);
      ctx.closePath();
    }
    ctx.fill('evenodd');
  }else{
    // Rasterize the original 128-unit layout directly at full resolution.
    ctx.scale(canvas.width/128,canvas.height/128);
    ctx.font=cadDigit?'bold 140px Arial':white?'bold 120px Arial':'bold 104px Arial';
    // Centre the ink rather than the font's line box. The 1 and 4 have
    // different side bearings even at the same point size.
    ctx.textAlign='center';ctx.textBaseline='middle';
    const ink=ctx.measureText(slot);
    const x=(ink.actualBoundingBoxLeft-ink.actualBoundingBoxRight)*.5;
    const y=(ink.actualBoundingBoxAscent-ink.actualBoundingBoxDescent)*.5;
    ctx.fillText(slot,64+x*Math.min(1,118/ink.width),64+y,118);
  }
  const texture=new THREE.CanvasTexture(canvas),geometry=new THREE.PlaneGeometry(size,size).rotateX(-Math.PI/2);
  texture.colorSpace=THREE.SRGBColorSpace;
  texture.anisotropy=8;
  // Each decal is one plane. Its two sides never overlap, so a second
  // transparency pass only repeats the draw and the material switches.
  const material=new THREE.MeshStandardMaterial({roughness:.29,metalness:0,map:texture,transparent:true,side:THREE.DoubleSide,forceSinglePass:true,depthWrite:false});
  const labels:THREE.Mesh[]=[];
  asset.traverse(node=>{if(node.name.startsWith('ArmorNumber')&&!(node instanceof THREE.Mesh)){
    node.children.forEach(child=>{child.visible=false;});const label=new THREE.Mesh(geometry,material);label.receiveShadow=true;node.add(label);labels.push(label);
  }});
  return()=>{labels.forEach(label=>label.removeFromParent());texture.dispose();geometry.dispose();material.dispose();};
}

type FiveBarRig={kind:'five_bar';upper:THREE.Object3D[];lower:THREE.Object3D[];geometry:{hip_height_m:number;upper_m:number;lower_m:number;pivot_x_m:number;pivot_above_hip_m:number}};
type SerialRig={kind:'serial';thigh:THREE.Object3D[];shank:THREE.Object3D[];links:ReturnType<typeof bindSerialLinks>[];geometry:{hip_height_m:number;upper_m:number;lower_m:number;cadRadiusDelta?:number;cadForwardKnee?:boolean}};
// Simulation order is rear left, rear right, front left, front right.
// A mirrored axle also reverses the local rotation for forward travel.
export function wheelChannels(asset:THREE.Object3D,wheels:THREE.Object3D[]){
  const kind=asset.getObjectByName('Chassis')?.userData.rm27;
  const leftFirst=kind==='NJUST'||kind==='TDT'||kind==='A234';
  const outward=kind==='NJUST'||kind==='TDT'||kind==='Taurus3'||kind==='Taurus7'||
    kind==='TCR4'||kind==='DreamChaser7';
  return wheels.map((_,i)=>{
    const channel=leftFirst?i:i^1;
    return {channel,forward:outward&&channel%2===0?1:-1};
  });
}

// Fold samples are measured with each tyre resting on z=0. They already
// include axle extension, but not the suspension stroke of the live robot.
// Apply the latter once, after the track has restored this frame's joints.
export function bindFoldSuspension(asset:THREE.Object3D,wheels:THREE.Object3D[]){
  const deck=asset.getObjectByName('Chassis');
  if(!deck||!Array.isArray(deck.userData.foldTracks)||wheels.length!==4)return;
  const get=(name:string)=>{
    const node=asset.getObjectByName(name);
    if(!node)throw new Error('Missing suspension joint '+name);
    return node;
  };
  const channels=wheelChannels(asset,wheels);
  const update=wheels.map((wheel,i)=>{
    if(deck.userData.rm27==='NJUST'){
      const fork=get('Fork'+i),top=get('Bar'+i+'Top'),bottom=get('Bar'+i+'Bottom');
      // Parallel links in scripts/tunnel_trio/models.mjs, both ending on the same fork.
      const nut=asset.getObjectByName('ScrewNut'+i),rod=asset.getObjectByName('ScrewRod'+i);
      const length2=fork.position.x**2+fork.position.y**2,length=Math.sqrt(length2);
      return (rise:number)=>{
        const y=THREE.MathUtils.clamp(fork.position.y+rise,-length,length);
        const x=Math.sqrt(Math.max(0,length2-y*y));
        fork.position.set(x,y,0);
        top.rotation.z=bottom.rotation.z=Math.atan2(y,x);
        if(nut&&rod)screwPose(top.rotation.z,nut,rod,.001);
      };
    }
    if(deck.userData.rm27==='TCR4Leg'){
      const swing=get('Swing'+i),ankle=get('Ankle'+i);
      const side=Math.sign(swing.position.x),arm=Math.abs(ankle.position.x)
      // The assembled 154 mm roller and its sprung mount rotate about the
      // same hip. Use the CAD axle datum even between two baked samples.
      return (rise:number)=>{
        const y=wheel.position.y+rise-deck.position.y-swing.position.y
        const dx=Math.sqrt(Math.max(0,arm*arm-y*y))
        wheel.position.set(swing.position.x+side*dx,deck.position.y+swing.position.y+y,wheel.position.z)
        swing.rotation.z=side*Math.atan2(y,dx)
      }
    }
    const axle=get('Axle'+i),neutral=axle.position.y;
    return (rise:number)=>{axle.position.y=neutral+rise;};
  });
  return (rest:number,travel:(k:number)=>number)=>{
    for(let i=0;i<4;i++)update[i](rest-travel(channels[i].channel));
  };
}

// Writing an Euler component always rebuilds its quaternion. Compare the
// actual component (including the sign of zero) in case a preview moved it.
function rollerY(node:THREE.Object3D|undefined,angle:number){
  if(node&&!Object.is(node.rotation.y,angle))node.rotation.y=angle;
}
// Absolute shaft angles keep a paused replay and a scrubbed preview identical.
export function bindLauncherRollers(asset:THREE.Object3D){
  const kind=asset.getObjectByName('Chassis')?.userData.rm27;
  const get=(name:string)=>asset.getObjectByName(name);
  if(kind==='ORIGIN'||kind==='NJUST'){
    const left=get(kind==='ORIGIN'?'OriginLeftRoller':'DriveLeft');
    const right=get(kind==='ORIGIN'?'OriginRightRoller':'DriveRight');
    const leftHub=get('NjustHubLeft'),rightHub=get('NjustHubRight');
    return (angle:number)=>{
      rollerY(left,angle);rollerY(right,-angle);
      rollerY(leftHub,angle);rollerY(rightHub,-angle);
    };
  }
  if(get('ChestModule')){
    const shafts=[0,1,2].map(i=>get('HCSpin'+i)).filter((o):o is THREE.Object3D=>!!o);
    const rest=shafts.map(o=>o.quaternion.clone());
    const z=new THREE.Vector3(0,0,1),spin=new THREE.Quaternion(),pose=new THREE.Quaternion();
    return (angle:number)=>{
      spin.setFromAxisAngle(z,angle);
      for(let i=0;i<shafts.length;i++){
        const current=shafts[i].quaternion;
        pose.multiplyQuaternions(rest[i],spin);
        if(!current.equals(pose))current.copy(pose);
      }
    };
  }
  if(kind==='TDT'){
    const rollers=[0,1,2].map(i=>get('TdtFriction'+i));
    return (angle:number)=>{for(const wheel of rollers)if(wheel&&!Object.is(wheel.rotation.z,angle))wheel.rotation.z=angle;};
  }
  if(get('DoglegRoller0')){
    const s=Math.sqrt(3)/2;
    const axes=[new THREE.Vector3(0,-s,.5),new THREE.Vector3(0,0,-1),new THREE.Vector3(0,s,.5)];
    const wheels=axes.map((_,i)=>get('DoglegRoller'+i)!);
    const pose=new THREE.Quaternion();
    return (angle:number)=>{
      for(let i=0;i<wheels.length;i++){
        const current=wheels[i].quaternion;
        pose.setFromAxisAngle(axes[i],angle);
        if(!current.equals(pose))current.copy(pose);
      }
    };
  }
  const left=get('LeftRoller'),right=get('RightRoller');
  if(left&&right)return (angle:number)=>{rollerY(left,angle);rollerY(right,-angle);};
  return ()=>{};
}

export type LegRig=FiveBarRig|SerialRig;
export function legRig(asset:THREE.Object3D,raw=asset.userData?.leg_geometry??asset.getObjectByName('Robot')?.userData?.leg_geometry):LegRig|null{
  if(!raw)return null;
  // 305 reports actual hip-to-hub travel. Ignore the legacy CAD offset.
  const geometry=typeof raw==='string'?JSON.parse(raw):
    asset.getObjectByName('Chassis')?.userData.rm27==='balance'
      ?{...raw,cadRadiusDelta:0}:raw;
  // Model side 0 = R (Wheel_0), 1 = L (Wheel_1).
  if(geometry.type==='serial'){
    const thigh=['R','L'].map(n=>asset.getObjectByName(`Leg${n}_Thigh`)),shank=['R','L'].map(n=>asset.getObjectByName(`Leg${n}_Shank`));
    if(thigh.some(o=>!o)||shank.some(o=>!o))return null;
    const sides=thigh as THREE.Object3D[];
    return {kind:'serial',thigh:sides,shank:shank as THREE.Object3D[],geometry,links:sides.map(bindSerialLinks)};
  }
  const names=['RF','RB','LF','LB'];const upper=names.map(n=>asset.getObjectByName(`Leg${n}_Upper`)),lower=names.map(n=>asset.getObjectByName(`Leg${n}_Lower`));
  if(upper.some(o=>!o)||lower.some(o=>!o))return null;
  return {kind:'five_bar',upper:upper as THREE.Object3D[],lower:lower as THREE.Object3D[],geometry};
}
const angle=(x:number,y:number,x2:number,y2:number)=>Math.atan2(-(x2-x),-(y2-y));
// RM27 secondary four-bar, in the thigh frame. Only the hand-drawn 305 has
// these six pivots. Keep the original serial rig, wheel motion and engine input.
function bindSerialLinks(thigh:THREE.Object3D){
  if(!thigh.userData.rm27Linkage)return;
  const rocker=thigh.getObjectByName(thigh.name+'_Rocker');
  if(!rocker)return;
  const joint=(id:string)=>thigh.getObjectByName(thigh.name+'_'+id)!;
  return {rocker,parallel:joint('Parallel'),crank:joint('Crank'),tie:joint('Tie'),piston:joint('Piston'),strut:joint('Strut')};
}
function followSerialLinks(links:NonNullable<ReturnType<typeof bindSerialLinks>>,knee:number){
  const {rocker,parallel,crank,tie,piston,strut}=links;
  const angle=knee+Math.PI/2,x=Math.cos(angle),y=Math.sin(angle);
  rocker.rotation.z=-angle;
  parallel.position.x=-.064778*x+.017111*y;
  parallel.position.y=-.1134+.064778*y+.017111*x;
  // The two opposite links have equal lengths. Reflect the rocker centre
  // across the line between hip and tie pin to obtain the other intersection.
  const bx=-.135*x,by=-.1134-.135*y,k=-.2268*by/(bx*bx+by*by);
  const ax=k*bx,ay=.1134+k*by;
  crank.rotation.z=-Math.atan2(ay,ax);
  tie.position.set(-ax,ay,0);
  tie.rotation.z=-Math.atan2(by-ay,bx-ax);
  piston.position.set(-.0486*Math.sin(knee),-.21-.0486*Math.cos(knee),0);
  const a=Math.atan2(piston.position.y+.0156,.0485-piston.position.x);
  strut.rotation.z=-a;
  piston.rotation.z=Math.PI-a;
}
// Same closed-form two-link solutions as assets/blender/robot_specs.py. `hip` is the serial
// legs' swing about the hip axle (the engine's hip_angle); five-bar legs ignore it.
export function poseLegs(rig:LegRig,legs:number[],wheels:THREE.Object3D[],hip:number|number[]=0){
  if(rig.kind==='serial'){
    const {hip_height_m:z,upper_m:a,lower_m:b}=rig.geometry;
    for(let engineSide=0;engineSide<legs.length;engineSide++){
      const raw=legs[engineSide];
      const side=1-engineSide,length=Math.max(Math.abs(a-b)+.002,Math.min(a+b-.002,raw+(rig.geometry.cadRadiusDelta??0)));
      const bend=(rig.geometry.cadForwardKnee?-1:1)*Math.acos(Math.max(-1,Math.min(1,(a*a+length*length-b*b)/(2*a*length))));
      const swing=typeof hip==='number'?hip:hip[engineSide];
      const kx=-a*Math.sin(swing+bend),ky=z-a*Math.cos(swing+bend);
      const x=-length*Math.sin(swing),y=z-length*Math.cos(swing);
      const au=angle(0,z,kx,ky),al=angle(kx,ky,x,y);
      rig.thigh[side].rotation.z=-au;rig.shank[side].rotation.z=-(al-au);
      const links=rig.links[side];
      if(links)followSerialLinks(links,-rig.shank[side].rotation.z);
      if(wheels[side]){wheels[side].position.x=x;wheels[side].position.y=y;}
    }
    return;
  }
  const g=rig.geometry,pivotZ=g.hip_height_m+g.pivot_above_hip_m;
  // Engine leg 0 is the right (-y) leg; the mirrored model draws it as the 'L' side, Wheel_1.
  for(let engineSide=0;engineSide<legs.length;engineSide++){
    const side=1-engineSide,y=g.hip_height_m-legs[engineSide];
    for(let k=0;k<2;k++){
      const out=k===0?1:-1,px=g.pivot_x_m*out;
      const dx=0-px,dz=y-pivotZ,d=Math.max(1e-6,Math.hypot(dx,dz));
      const cos=Math.max(-1,Math.min(1,(g.upper_m**2+d*d-g.lower_m**2)/(2*g.upper_m*d))),a=Math.atan2(dz,dx)+out*Math.acos(cos);
      const kx=px+g.upper_m*Math.cos(a),ky=pivotZ+g.upper_m*Math.sin(a);
      const au=angle(px,pivotZ,kx,ky),al=angle(kx,ky,0,y);
      rig.upper[side*2+k].rotation.z=-au;rig.lower[side*2+k].rotation.z=-(al-au);
    }
    if(wheels[side])wheels[side].position.y=y;
  }
}

