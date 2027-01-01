import {useEffect,useLayoutEffect,useMemo,useRef,type MutableRefObject} from 'react';
import {useFrame,useThree} from '@react-three/fiber';
import * as THREE from 'three';
import {clock} from './media';
import {WorkingLights} from './workingLights';
import {options} from './player/options';
import type {HallCues} from './hallCues';
import {formatControl,type Frame,type RenderFeed} from './types';
import {hall,leagueStation} from './leagueHall';

// A low-contrast mesh behind dark rails. The camera sees through the near
// fence when it moves outside the field. Driving cameras stay inside it.
function fences(){
  const canvas=document.createElement('canvas');canvas.width=256;canvas.height=512;
  const c=canvas.getContext('2d',{willReadFrequently:true})!;
  c.fillStyle='#17191e45';
  for(let x=0;x<256;x+=8)c.fillRect(x,0,1,512);
  for(let y=0;y<512;y+=8)c.fillRect(0,y,256,1);
  c.fillStyle='#191b1ffc';c.fillRect(0,0,5,512);c.fillRect(0,0,256,12);
  c.fillStyle='#414244';c.fillRect(5,0,2,512);c.fillRect(0,0,256,3);
  c.fillStyle='#121315';c.fillRect(0,504,256,8);
  for(const y of [12,240,482]){
    c.fillStyle='#191a24';c.fillRect(0,y,12,18);c.fillRect(249,y,7,18);
    c.fillStyle='#9899a3';c.fillRect(3,y+4,3,3);c.fillRect(3,y+11,3,3);
  }
  c.fillStyle='#9398a6';c.fillRect(1,1,254,1);c.fillRect(1,504,254,1);
  const map=new THREE.CanvasTexture(canvas);map.colorSpace=THREE.SRGBColorSpace;
  map.wrapS=THREE.RepeatWrapping;
  // Each fence is a single plane. Its triangles face the camera on only
  // one side, so splitting it into back and front passes never adds a pixel.
  const mat=new THREE.MeshBasicMaterial({map,transparent:true,opacity:.92,depthWrite:false,side:THREE.DoubleSide,toneMapped:false,forceSinglePass:true});
  return [0,1,2,3].map(i=>{
    const side=i%2,sign=i<2?1:-1,span=side?8.6:12.6,panels=side?8:12;
    const geo=new THREE.PlaneGeometry(span,1.94);
    const uv=geo.getAttribute('uv');
    for(let v=0;v<uv.count;v++)uv.setX(v,uv.getX(v)*panels);
    const mesh=new THREE.Mesh(geo,mat);
    mesh.position.set(side?sign*6.27:0,1.36,side?0:sign*4.27);
    if(side)mesh.rotation.y=Math.PI/2;
    return mesh;
  });
}

function screen(display:THREE.Vector3){
  const canvas=document.createElement('canvas');canvas.width=768;canvas.height=432;
  const c=canvas.getContext('2d',{willReadFrequently:true})!;
  const map=new THREE.CanvasTexture(canvas);map.colorSpace=THREE.SRGBColorSpace;
  const mesh=new THREE.Mesh(new THREE.PlaneGeometry(6.64,3.735),new THREE.MeshBasicMaterial({map,toneMapped:false}));
  mesh.position.copy(display);
  let last='';
  function update(frame:Frame){
    const time=clock(frame.remaining),red=formatControl(frame.teams.red.control),blue=formatControl(frame.teams.blue.control);
    const key=time+'|'+red+'|'+blue;if(last===key)return;last=key;

    // Sample all six markers with the existing scoreboard clock. No second
    // WebGL camera, render target, video decoder or per-tick canvas upload.
    c.fillStyle='#1a1922';c.fillRect(0,0,768,432);
    c.textAlign='center';
    for(const side of [-1,1]){
      const x=384+side*246,accent=side<0?'#ce283c':'#1a60cf';
      const wash=c.createLinearGradient(x,0,x,89);
      wash.addColorStop(0,accent);wash.addColorStop(1,'#26273a');
      c.fillStyle=wash;c.fillRect(x-138,0,276,83);
      c.fillStyle='#fff';c.font='bold 26px Arial';c.fillText(side<0?'RED':'BLUE',x+side*77,54);
      c.font='900 58px Arial';c.fillText(side<0?red:blue,x-side*46,62,152);
      let row=0;
      for(const r of frame.robots)if(r.team===(side<0?'red':'blue')){
        const u=x-84+row++*84;
        c.fillStyle='#131421';c.fillRect(u-39,71,78,6);
        c.fillStyle='#ffedaa';c.fillRect(u-39,71,78*Math.max(0,Math.min(1,r.hp/r.max_hp)),6);
      }
    }
    c.fillStyle='#fff';c.font='bold 49px Arial';c.fillText(time,384,58);
    const {width,height,terrain,obstacles}=frame.court;
    const X=(x:number,y:number)=>384+(x/width-.5)*(512+196*y/height);
    const Y=(y:number,z:number)=>118+264*y/height-z*43;
    function face(points:number[][],z:number,tint:string){
      c.beginPath();
      for(const [x,y] of points)c.lineTo(X(x,y),Y(y,z));
      c.closePath();c.fillStyle=tint;c.fill();
    }
    const outline=[[0,0],[width,0],[width,height],[0,height]];
    face(outline,0,'#ede9db');
    c.lineWidth=12;c.strokeStyle='#484850';c.stroke();
    for(const t of terrain)if(t.polygon){
      if(t.elevation>.1)face(t.polygon,0,'#777780');
      face(t.polygon,t.elevation,t.elevation>.1?'#d5d6d4':'#c7c6bf');
    }
    for(const t of obstacles)if(t.kind!=='perimeter'){
      const {x,y,w,h}=t;
      face([[x,y],[x+w,y],[x+w,y+h],[x,y+h]],(t.bottom??0)+t.height,'#626775');
    }
    for(const zone of frame.court.zones){
      if(zone.id!=='central'&&zone.id!=='red_highland'&&zone.id!=='blue_highland')continue;
      const owner=frame.zones[zone.id]?.owner;
      c.fillStyle=owner==='red'?'#bb405b':owner==='blue'?'#2b6ed2':'#5c9d70';
      c.font='bold '+Math.round(zone.radius*45)+'px Arial';c.fillText('×',X(zone.x,zone.y),Y(zone.y,0)+7);
    }
    for(const r of frame.robots)if(r.alive){
      const x=X(r.x,r.y),y=Y(r.y,r.z);
      c.fillStyle='#303039';c.fillRect(x-15,y-12,30,21);
      c.fillStyle=r.team==='red'?'#d91e37':'#1457d9';c.fillRect(x-12,y-17,24,21);
      c.fillStyle='white';c.font='bold 19px Arial';c.fillText(String(r.slot),x,y);
    }
    c.fillStyle='#e5e6ee';c.font='italic bold 21px Arial';c.fillText('ROBOMASTER    2027     /     RMUL    3V3',384,419);
    map.needsUpdate=true;
  }
  return {mesh,map,update};
}

type ScreenLight={map:{value:THREE.Texture|null};centre:{value:THREE.Vector3}};
export function LeagueVenue({matchId,feed,cues,light}:{light:ScreenLight;matchId:string;feed:MutableRefObject<RenderFeed>;cues:HallCues}){
  const station=leagueStation(matchId);
  const {room,roof,beams,display,signs,glow}=useMemo(()=>hall(station),[station]);
  const board=useMemo(()=>screen(display),[display]);
  const net=useMemo(fences,[]);
  useLayoutEffect(()=>{
    light.map.value=board.map;light.centre.value.copy(display);
    return ()=>{light.map.value=null;};
  },[light,board,display]);
  const {gl}=useThree(),first=useRef(true);
  useFrame(({camera})=>{
    roof.visible=camera.position.y<6.45;
    const {x,y,z}=camera.position;
    for(const mesh of net){
      const p=mesh.position;
      mesh.visible=y<12&&(p.x?x*p.x<p.x*p.x:z*p.z<p.z*p.z);
    }
    const frame=feed.current.frame;
    if(frame)board.update(frame);
    if(first.current&&frame){gl.shadowMap.needsUpdate=true;first.current=false;}
  },.5);
  useEffect(()=>{
    const restore=()=>{
      net[0].material.map!.needsUpdate=true;
      signs.material.map!.needsUpdate=true;board.map.needsUpdate=true;gl.shadowMap.needsUpdate=true;
    };
    gl.domElement.addEventListener('webglcontextrestored',restore);
    return ()=>gl.domElement.removeEventListener('webglcontextrestored',restore);
  },[board,gl,net,signs]);
  useEffect(()=>()=>{
    for(const o of [room,roof,signs,board.mesh,glow]){o.geometry.dispose();o.material.dispose();}
    signs.material.map?.dispose();board.map.dispose();
  },[room,roof,board,signs,glow]);
  useEffect(()=>()=>{
    for(const m of net)m.geometry.dispose();
    net[0].material.map?.dispose();net[0].material.dispose();
  },[net]);
  return <group name="RMUL 2027 · XX站">
    <ambientLight color="#ffe2ac" intensity={.48}/>
    <primitive object={room}/><primitive object={roof}/><primitive object={board.mesh}/><primitive object={signs}/>
    {options.effects!=='low'&&<primitive object={glow}/>}
    {options.effects!=='low'&&<WorkingLights lamps={beams} cues={cues} ceiling={6.45}/>}
    {net.map((o,i)=><primitive key={i} object={o}/>)}
  </group>;
}
