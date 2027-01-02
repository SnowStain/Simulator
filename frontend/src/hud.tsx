import {runeWindow} from './pilotRune';
import {launcherStage} from './pilotHud';
import {pickupGaugeTicks} from './matchBatches';
import {useEffect,useLayoutEffect,useMemo,useRef,useState,type MutableRefObject} from 'react';
import {useFrame} from '@react-three/fiber';
import {Html} from '@react-three/drei';
import * as THREE from 'three';
import type {MatchEvent,RenderFeed,Robot,TeamId} from './types';
import {levelArt,shownLevel} from './levelArt';
import {frameSeason,isLeague,unitsOnBoard,baseProtected,outpostHolder} from './types';
import {liveAlpha,robotWorld,screenFit,toWorld} from './world';
import {heavyOreProgress,mechanismProgress,type MechanismKind,type OreProgress} from './mechanismProgress';
import {LED_COLORS} from './teamMaterials';

const quad=new THREE.PlaneGeometry(1,1),anchor=new THREE.Vector3(),viewEye=new THREE.Vector3();
const PLATE_W=1.12,PLATE_H=.16,ASPECT=(PLATE_W/PLATE_H).toFixed(3),LABEL_H=.13;
const TINT={red:new THREE.Color('#f4b3a6'),blue:new THREE.Color('#b4dcf6')},WHITE=new THREE.Color('#ffffff'),DEAD=new THREE.Color('#7d8a93');
const FONT='"SF Pro Display","PingFang SC","Microsoft YaHei",system-ui,sans-serif';

function textTexture(text:string,{weight=760,size=84,italic=false,fill='#fff',stroke='rgba(7,12,17,.82)',width=14,pad=40}:{weight?:number;size?:number;italic?:boolean;fill?:string;stroke?:string;width?:number;pad?:number}={}){
  const canvas=document.createElement('canvas'),ctx=canvas.getContext('2d')!,font=`${italic?'italic ':''}${weight} ${size}px ${FONT}`;
  ctx.font=font;canvas.width=Math.ceil(ctx.measureText(text).width)+pad;canvas.height=Math.ceil(size*1.34);
  ctx.font=font;ctx.textAlign='center';ctx.textBaseline='middle';ctx.lineJoin='round';
  if(width){ctx.lineWidth=width;ctx.strokeStyle=stroke;ctx.strokeText(text,canvas.width/2,canvas.height*.52);}
  ctx.fillStyle=fill;ctx.fillText(text,canvas.width/2,canvas.height*.52);
  const texture=new THREE.CanvasTexture(canvas);texture.colorSpace=THREE.SRGBColorSpace;texture.anisotropy=4;
  return {texture,aspect:canvas.width/canvas.height,canvas};
}
const labelMaterial=(texture:THREE.Texture,team:TeamId)=>new THREE.MeshBasicMaterial({map:texture,color:TINT[team],transparent:true,depthTest:false,depthWrite:false,toneMapped:false,fog:false});
const overlayMaterial=(texture?:THREE.Texture)=>new THREE.MeshBasicMaterial({...(texture?{map:texture}:{}),transparent:true,depthTest:false,depthWrite:false,toneMapped:false,fog:false});

// Plates and floating labels are billboards, and they are squared up in the pass that draws the
// frame rather than in their own frame callbacks. The camera pose belongs to the director, whose
// callback runs after every component one, so a plate that copies the quaternion there faces the
// lens of the previous frame: invisible in the static broadcast camera, but a follow camera swings
// around the chassis it rides, and the bars then trail the lens by a whole frame of turn — they read
// as tilted while the chassis spins.
//
// The screen-space size has the mirror-image problem: a plate fitted to the stale eye keeps the size
// of the previous distance, so a chase closing in on a chassis makes the bar grow a frame late. The
// fit is therefore resolved in this same pass, off the pose that is about to be drawn.
type Viewport={width:number;height:number};
type PlateFit=(node:THREE.Object3D,camera:THREE.Camera,viewport:Viewport)=>void;
const BILLBOARDS=new Map<THREE.Object3D,PlateFit|null>();
function useBillboard(ref:MutableRefObject<THREE.Object3D|null>,fit?:PlateFit){
  useLayoutEffect(()=>{const node=ref.current;if(!node)return;BILLBOARDS.set(node,fit??null);return()=>{BILLBOARDS.delete(node);};},[ref,fit]);
}
// Lay out the small event labels after the physical plates. Screen-space
// rectangles are reused. At a crowded crossing keep the HP bars in front.
const boxes:THREE.Box2[]=[],readouts:THREE.Object3D[]=[];
let occupied=0;
function placeLabel(node:THREE.Object3D,camera:THREE.Camera,fit:PlateFit){
  const box=boxes[occupied]??=new THREE.Box2(),p=camera.projectionMatrix.elements;
  const eye=anchor.copy(node.position).applyMatrix4(camera.matrixWorldInverse);
  if(eye.z>=-.01)return;
  const sx=p[0]/-eye.z,sy=p[5]/-eye.z;
  const label=fit===fitReadout,structure=fit===fitStructure;
  const halfWidth=node.scale.x*(label ? .5 : structure ? .76 : PLATE_W/2);
  const top=node.scale.y*(label ? .5 : structure ? .36 : .31);
  const bottom=node.scale.y*(label ? .5 : structure ? 0 : .15);
  box.min.set((eye.x-halfWidth)*sx,(eye.y-bottom)*sy);
  box.max.set((eye.x+halfWidth)*sx,(eye.y+top)*sy);
  if(label){
    // Avoid displacing a readout so far that it appears to label another
    // vehicle. If the whole lane is full the plate wins the draw order.
    const start=box.min.y;
    for(let pass=0;pass<3;pass++){
      let y=box.min.y;
      for(let i=0;i<occupied;i++)if(box.intersectsBox(boxes[i]))y=Math.max(y,boxes[i].max.y+.006);
      if(y===box.min.y||y-start>.16||box.max.y+y-box.min.y>.99)break;
      box.max.y+=y-box.min.y;box.min.y=y;
    }
    node.translateY((box.min.y-start)/sy);
  }
  occupied++;
}
export function alignBillboards(camera:THREE.Camera,viewport:Viewport){
  occupied=0;readouts.length=0;
  // Camera.getWorldPosition updates its ancestor matrices and inverse.
  // All labels share the director's final eye for this pass.
  let sampled=false;
  for(const [node,fit] of BILLBOARDS){
    if(!node.visible)continue;
    if(!sampled){camera.getWorldPosition(viewEye);sampled=true;}
    node.quaternion.copy(camera.quaternion);fit?.(node,camera,viewport);
    if(fit===fitPlate||fit===fitStructure)placeLabel(node,camera,fit);
    else if(fit===fitReadout)readouts.push(node);
  }
  for(const node of readouts)placeLabel(node,camera,fitReadout);
  readouts.length=0;
}
function plateScale(position:THREE.Vector3,camera:THREE.Camera,viewport:Viewport,structure:boolean){
  return structure?screenFit(position,camera,viewport,1.5,.12,.2,viewEye):screenFit(position,camera,viewport,PLATE_W,.075,.14,viewEye);
}
const fitPlate:PlateFit=(node,camera,viewport)=>node.scale.setScalar(plateScale(node.position,camera,viewport,false));
const fitStructure:PlateFit=(node,camera,viewport)=>node.scale.setScalar(plateScale(node.position,camera,viewport,true));
// Offset in the camera's vertical axis after the director settles. Leave
// room for the buff icons and for the name above structure health bars.
const fitReadout:PlateFit=(node,camera,viewport)=>{
  const {structure,aspect}=node.userData;
  const scale=plateScale(node.position,camera,viewport,structure);
  const min=node.userData.ore?32/Math.max(1,Math.min(viewport.width,viewport.height)):.022;
  const height=screenFit(node.position,camera,viewport,.14,min,Math.max(min,.032),viewEye)*.14;
  node.scale.set(height*aspect,height,1);
  node.translateY(scale*(structure ? .37 : .32)+height*.58);
};

const barVertex='varying vec2 vUv;void main(){vUv=uv;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}';
// Draw the same badge as the team card, only on level changes.
function levelTexture(){
  const canvas=document.createElement('canvas');
  canvas.width=canvas.height=96;
  const ctx=canvas.getContext('2d')!;
  ctx.scale(3,3);
  const texture=new THREE.CanvasTexture(canvas);
  let previous=-1;
  return {texture,update(level:number){
    if(level===previous)return;
    previous=level;
    ctx.clearRect(0,0,32,32);
    for(const {d,fill} of levelArt[level]){
      ctx.fillStyle=fill;
      ctx.fill(new Path2D(d));
    }
    texture.needsUpdate=true;
  }};
}
const plateFragment=`uniform vec3 uColor;uniform float uHp,uTrail,uSegments,uFlash,uRespawn,uDead,uFocus,uTime;uniform sampler2D uBadge;varying vec2 vUv;
void main(){
  float A=${ASPECT};vec2 p=vUv*vec2(A,1.);float e=.07;
  vec3 c=vec3(.035,.05,.065);float a=.86;
  bool edge=p.x<e||p.y<e||p.x>A-e||p.y>1.-e;
  if(p.x<1.){c=uDead>.5?vec3(.12,.13,.14):vec3(.07,.09,.11);if(p.x>1.-e*.6)c=vec3(.2,.24,.27);}
  else if(p.x>A-1.){
    vec4 badge=texture2D(uBadge,vec2(p.x-(A-1.),p.y));
    c=mix(vec3(.06,.07,.08),badge.rgb,badge.a);}
  else{float x=(p.x-1.-e)/(A-2.-2.*e),y=(p.y-e*2.)/(1.-e*4.);
    if(y<0.||y>1.)c=vec3(.03,.04,.05);
    else{c=vec3(.1,.12,.14);
      if(uDead>.5){if(x<uRespawn)c=mix(vec3(.4,.34,.22),vec3(.8,.66,.42),y);}
      else{if(x<uTrail)c=vec3(1.,.93,.8);if(x<uHp){c=uColor*(.72+.45*y);if(uHp<.3)c*=.8+.3*sin(uTime*10.);c=mix(c,vec3(1.),uFlash*.45);}}
      float s=x*uSegments,d=abs(fract(s+.5)-.5)/uSegments*(A-2.);if(s>.5&&s<uSegments-.5)c*=mix(.18,1.,smoothstep(.03,.03+fwidth(p.x)*1.5,d));}}
  if(edge)c=mix(vec3(.2,.25,.29),vec3(1.,.83,.48),uFocus);
  gl_FragColor=vec4(c,a);
}`;
const structureFragment=`uniform vec3 uColor;uniform float uHp,uTrail,uFlash,uTime,uAspect;varying vec2 vUv;
void main(){vec2 p=vUv*vec2(uAspect,1.);float e=.12;
  if(p.x<e||p.y<e||p.x>uAspect-e||p.y>1.-e){gl_FragColor=vec4(.02,.03,.04,.9);return;}
  float x=(p.x-e)/(uAspect-2.*e),y=(p.y-e)/(1.-2.*e);vec3 c=vec3(.13,.03,.035);if(uColor.b>uColor.r)c=vec3(.02,.06,.12);
  if(x<uTrail)c=vec3(1.,.92,.78);if(x<uHp){c=uColor*(.7+.5*y);c=mix(c,vec3(1.),uFlash*.48);}
  c*=.9+.1*step(.5,fract(p.x*7.));gl_FragColor=vec4(c,.94);}`;

type BarState={hp:number;trail:number;hold:number;flash:number;generation?:string};
// Gold buff glyphs over a robot plate, as on the broadcast: attack, defence, cooling, invulnerable, weakened.
const buffOrder=['attack','defense','cooling','invulnerable','weak'] as const;
function buffMask(r:Robot&{crossing_defense?:number}){
  if(!r.alive)return 0;
  return ((r.attack_multiplier??1)>1?1:0)|((r.defense_buff??0)>0||(r.crossing_defense??0)>0?2:0)|
    ((r.cooling_multiplier??1)>1?4:0)|(r.invulnerable?8:0)|(r.weak?16:0);
}
function drawBuffs(ctx:CanvasRenderingContext2D,mask:number){
  const buffs=buffOrder.filter((_,i)=>mask&(1<<i));
  ctx.clearRect(0,0,320,64);buffs.forEach((b,i)=>{const x=i*64+32,y=32;ctx.save();ctx.translate(x,y);ctx.lineWidth=5;ctx.strokeStyle='rgba(5,8,12,.85)';ctx.fillStyle=b==='invulnerable'?'#9ff1ff':b==='weak'?'#ff6a5a':'#ffcf4a';ctx.beginPath();
    if(b==='attack'){ctx.moveTo(-7,20);ctx.lineTo(-7,-6);ctx.quadraticCurveTo(0,-26,7,-6);ctx.lineTo(7,20);ctx.closePath();}
    else if(b==='defense'||b==='invulnerable'){ctx.moveTo(0,-22);ctx.lineTo(18,-14);ctx.quadraticCurveTo(16,12,0,22);ctx.quadraticCurveTo(-16,12,-18,-14);ctx.closePath();}
    else if(b==='cooling'){ctx.rect(-14,-18,9,36);ctx.rect(5,-18,9,36);}
    else{ctx.moveTo(-16,-6);ctx.lineTo(16,-6);ctx.lineTo(0,18);ctx.closePath();ctx.rect(-6,-22,12,16);}
    ctx.stroke();ctx.fill();ctx.restore();});
}
function damp(s:BarState,hp:number,delta:number,feed:RenderFeed){
  const dt=feed.paused?0:Math.min(.05,delta)*feed.speed;
  if(s.generation!==feed.generation){
    s.generation=feed.generation;s.hp=s.trail=hp;s.hold=s.flash=0;
  }
  if(hp<s.hp-.001){s.hold=.45;s.flash=1;}
  s.hp=hp;
  if(s.trail<=hp)s.trail=hp;
  else if((s.hold-=dt)<=0)s.trail=THREE.MathUtils.damp(s.trail,hp,7,dt);
  s.flash=Math.max(0,s.flash-dt*6);
}

// Keep the original quarter-second cadence, including the first change
// after a long pause. Format only when the displayed numbers change.
function ammoLabel(r:Robot,shown:{kind:string;value:number;total:number;at:number},now:number){
  if(now-shown.at<=.25)return;
  let kind='ammo',value=r.ammo,total=0;
  if(r.role==='engineer'||r.role==='heavy'&&r.launcher!=='fitted'&&r.launcher!=='installed'){
    value=unitsOnBoard(r);
    if(value)kind='units';
    else if(r.role==='heavy'&&r.launcher==='installing'){
      const stage=launcherStage(r);
      kind=stage?.text??'install';value=stage?0:Math.round((r.launcher_progress||0)*100);
    }else kind='empty';
  }else if(r.drones){
    kind='drones';value=0;
    for(const d of r.drones){
      if(d.state==='flying')value++;
      if(d.state!=='disabled')total++;
    }
  }
  if(kind===shown.kind&&value===shown.value&&total===shown.total)return;
  shown.kind=kind;shown.value=value;shown.total=total;shown.at=now;
  return kind==='units'?`◆ ${value}`:kind==='install'?`装配 ${value}%`:kind==='drones'?`✈ ${value}/${total}`:kind==='ammo'?`≡ ${value}`:kind==='empty'?'':kind;
}

export function RobotHud({id,team,feed,focus,onSelect}:{id:string;team:TeamId;feed:MutableRefObject<RenderFeed>;focus:boolean;onSelect:(id:string)=>void}){
  const root=useRef<THREE.Group>(null),state=useRef<BarState>({hp:-1,trail:1,hold:0,flash:0}),ammoRef=useRef<THREE.Mesh>(null),buffRef=useRef<THREE.Mesh>(null),shown=useRef({kind:'empty',value:0,total:0,at:0,buffs:0});
  useBillboard(root,fitPlate);
  const buffs=useMemo(()=>{const canvas=document.createElement('canvas');canvas.width=320;canvas.height=64;const texture=new THREE.CanvasTexture(canvas);texture.colorSpace=THREE.SRGBColorSpace;return {canvas,texture,material:overlayMaterial(texture)};},[]);
  const digit=useMemo(()=>textTexture(id.split('-')[1],{weight:900,size:96,italic:true,width:0,pad:16}),[id]);
  const digitMaterial=useMemo(()=>overlayMaterial(digit.texture),[digit]);
  const ammo=useMemo(()=>{const canvas=document.createElement('canvas');canvas.width=256;canvas.height=64;const texture=new THREE.CanvasTexture(canvas);texture.colorSpace=THREE.SRGBColorSpace;return {canvas,texture,material:overlayMaterial(texture)};},[]);
  const badge=useMemo(levelTexture,[]);
  const plate=useMemo(()=>new THREE.ShaderMaterial({vertexShader:barVertex,fragmentShader:plateFragment,transparent:true,depthTest:false,depthWrite:false,
    uniforms:{uColor:{value:new THREE.Color(LED_COLORS[team]).convertLinearToSRGB()},uHp:{value:1},uTrail:{value:1},uSegments:{value:3},uFlash:{value:0},uRespawn:{value:0},uDead:{value:0},uFocus:{value:0},uTime:{value:0},uBadge:{value:badge.texture}}}),[team,badge]);
  useEffect(()=>()=>{digit.texture.dispose();digitMaterial.dispose();ammo.texture.dispose();ammo.material.dispose();buffs.texture.dispose();buffs.material.dispose();badge.texture.dispose();plate.dispose();},[digit,digitMaterial,ammo,buffs,badge,plate]);
  useFrame(({clock},dt)=>{
    const f=feed.current.frame,r=f?.robots.find(r=>r.id===id),g=root.current;if(!g)return;g.visible=!!r;if(!r||!f)return;
    robotWorld(feed.current,r,liveAlpha(feed.current),g.position).y+=r.role==='aerial'?.62:1.0;
    const s=state.current,hasHp=r.max_hp>0,hp=hasHp?THREE.MathUtils.clamp(r.hp/r.max_hp,0,1):r.support_active?1:0;damp(s,hp,dt,feed.current);
    const u=plate.uniforms;u.uHp.value=s.hp;u.uTrail.value=s.trail;u.uFlash.value=s.flash;u.uSegments.value=hasHp?Math.max(1,Math.round(r.max_hp/50)):1;
    u.uDead.value=r.alive||!hasHp?0:1;u.uRespawn.value=r.respawn_required>0?Math.min(1,r.respawn_progress/r.respawn_required):0;u.uFocus.value=focus?1:0;u.uTime.value=f.time;badge.update(isLeague(f)?0:shownLevel(r,frameSeason(f)));
    digitMaterial.color.copy(r.alive||!hasHp?WHITE:DEAD);
    const text=ammoLabel(r,shown.current,clock.elapsedTime);
    if(text!==undefined){const ctx=ammo.canvas.getContext('2d')!;ctx.clearRect(0,0,256,64);if(text){ctx.font=`700 40px ${FONT}`;ctx.textBaseline='middle';ctx.lineJoin='round';ctx.lineWidth=8;ctx.strokeStyle='rgba(5,9,13,.85)';ctx.strokeText(text,10,34);ctx.fillStyle='#d3dde4';ctx.fillText(text,10,34);}ammo.texture.needsUpdate=true;}
    if(ammoRef.current)ammoRef.current.visible=shown.current.kind!=='empty';
    const mask=buffMask(r);
    if(mask!==shown.current.buffs){shown.current.buffs=mask;drawBuffs(buffs.canvas.getContext('2d')!,mask);buffs.texture.needsUpdate=true;}
    if(buffRef.current)buffRef.current.visible=mask!==0;
  });
  const numberH=PLATE_H*.86;
  return <group ref={root} onClick={e=>{e.stopPropagation();onSelect(id);}}>
    <mesh geometry={quad} material={plate} position={[0,PLATE_H/2,0]} scale={[PLATE_W,PLATE_H,1]} renderOrder={30}/>
    <mesh geometry={quad} material={digitMaterial} position={[-PLATE_W/2+PLATE_H/2,PLATE_H/2,0]} scale={[numberH*digit.aspect,numberH,1]} renderOrder={31}/>
    <mesh ref={ammoRef} geometry={quad} material={ammo.material} position={[-PLATE_W/2+PLATE_H*1.15+.32,-LABEL_H*.62,0]} scale={[LABEL_H*4,LABEL_H,1]} renderOrder={31}/>
    <mesh ref={buffRef} geometry={quad} material={buffs.material} position={[-PLATE_W/2+PLATE_H*1.1+.36,PLATE_H+LABEL_H*.68,0]} scale={[LABEL_H*5,LABEL_H,1]} renderOrder={31} visible={false}/>
  </group>;
}

// Floating structure plate: "前哨站 OUTPOST" / "基地 BASE" with a wide health bar, as on the broadcast.
// A 2027 outpost rebuilt by the other team takes that team's colour and says who holds it.
export function StructureHud({team,kind,feed}:{team:TeamId;kind:'base'|'outpost';feed:MutableRefObject<RenderFeed>}){
  const root=useRef<THREE.Group>(null),state=useRef<BarState>({hp:-1,trail:1,hold:0,flash:0}),shieldRef=useRef<THREE.Mesh>(null),labelRef=useRef<THREE.Mesh>(null),holder=useRef<TeamId>(team);
  useBillboard(root,fitStructure);
  const labels=useMemo(()=>{const style={weight:700,size:72,width:12};return {own:textTexture(kind==='base'?'基地 BASE':'前哨站 OUTPOST',style),
    red:textTexture('前哨站 · 红方占领',style),blue:textTexture('前哨站 · 蓝方占领',style)};},[kind]);
  const shield=useMemo(()=>textTexture('⛨',{weight:700,size:72,width:10,pad:12}),[]);
  const materials=useMemo(()=>({label:labelMaterial(labels.own.texture,team),shield:overlayMaterial(shield.texture),bar:new THREE.ShaderMaterial({vertexShader:barVertex,fragmentShader:structureFragment,transparent:true,depthTest:false,depthWrite:false,
    uniforms:{uColor:{value:new THREE.Color(LED_COLORS[team]).convertLinearToSRGB()},uHp:{value:1},uTrail:{value:1},uFlash:{value:0},uTime:{value:0},uAspect:{value:9}}})}),[labels,shield,team]);
  useEffect(()=>()=>{Object.values(labels).forEach(l=>l.texture.dispose());shield.texture.dispose();Object.values(materials).forEach(m=>m.dispose());},[labels,shield,materials]);
  useEffect(()=>{holder.current=team;},[team,materials]);
  const h=.16,w=h*9,lh=.15;
  useFrame(({clock},dt)=>{
    const f=feed.current.frame,g=root.current,s=(kind==='base'?f?.bases:f?.outposts)?.[team];if(!f||!g||!s)return;
    toWorld(f.court,s.x,s.y,(s.z||0)+(kind==='base'?1.75:1.85),g.position);
    damp(state.current,THREE.MathUtils.clamp(s.hp/s.max_hp,0,1),dt,feed.current);const u=materials.bar.uniforms;u.uHp.value=state.current.hp;u.uTrail.value=state.current.trail;u.uFlash.value=state.current.flash;u.uTime.value=clock.elapsedTime;
    const held=kind==='outpost'?outpostHolder(f,team):team;
    if(held!==holder.current){
      holder.current=held;const label=held===team?labels.own:labels[held];
      u.uColor.value.set(LED_COLORS[held]).convertLinearToSRGB();materials.label.color.copy(TINT[held]);materials.label.map=label.texture;materials.label.needsUpdate=true;
      labelRef.current?.scale.set(lh*label.aspect,lh,1);
    }
    if(shieldRef.current)shieldRef.current.visible=kind==='base'&&s.hp>0&&baseProtected(f,team);
    materials.label.opacity=s.hp>0||kind==='outpost'?1:.6;
  });
  return <group ref={root}>
    <mesh geometry={quad} material={materials.bar} position={[0,h/2,0]} scale={[w,h,1]} renderOrder={28}/>
    <mesh ref={labelRef} geometry={quad} material={materials.label} position={[0,h+.03+lh/2,0]} scale={[lh*labels.own.aspect,lh,1]} renderOrder={29}/>
    <mesh ref={shieldRef} geometry={quad} material={materials.shield} position={[lh*labels.own.aspect/2+lh*.55,h+.03+lh/2,0]} scale={[lh*shield.aspect,lh,1]} renderOrder={29}/>
  </group>;
}

// One readout per robot or structure. A burst shows total damage together
// with the number of hits. Derive the grouping from match time so receiving
// several ticks in one snapshot or changing playback speed gives the same sum.
type Readout={damage:number;hits:number;hitAt:number;levelAt:number};
function emptyReadout():Readout{return {damage:0,hits:0,hitAt:-Infinity,levelAt:-Infinity};}
function recordStrike(s:Readout,event:MatchEvent,dt:number){
  const time=event.time??event.tick*dt;
  if(event.type==='level_up'){s.levelAt=time;return;}
  if(event.type==='respawn'){s.hits=s.damage=0;s.hitAt=-Infinity;return;}
  if(time-s.hitAt>.25+1e-8){s.damage=0;s.hits=0;}
  s.damage+=event.damage??0;s.hits++;s.hitAt=time;
}

function readoutSurface(width:number,height:number){
  const canvas=document.createElement('canvas');canvas.width=width;canvas.height=height;
  const texture=new THREE.CanvasTexture(canvas);texture.colorSpace=THREE.SRGBColorSpace;
  const mesh=new THREE.Mesh(quad,overlayMaterial(texture));
  mesh.visible=false;mesh.renderOrder=27;mesh.userData.aspect=width/height;
  return {mesh,texture,ctx:canvas.getContext('2d')!};
}
function makeReadout(structure:boolean){
  const surface=readoutSurface(384,64);
  surface.mesh.userData.structure=structure;
  return {...surface,state:emptyReadout(),shownDamage:0,shownHits:0,shownLevel:0};
}
type Panel=ReturnType<typeof makeReadout>;
function drawReadout(panel:Panel,hit:boolean,level:number){
  const {ctx,texture,mesh,state}=panel;
  const value=hit?Math.round(state.damage):0,hits=hit?state.hits:0;
  if(panel.shownDamage===value&&panel.shownHits===hits&&panel.shownLevel===level)return;
  panel.shownDamage=value;panel.shownHits=hits;panel.shownLevel=level;
  const damage=hit?'−'+value:'',count=hits>1?hits+' HIT':'',rank=level?'↑ LV '+level:'';
  ctx.clearRect(0,0,384,64);
  ctx.textBaseline='middle';
  let width=10;
  const parts=[[rank,36,'#ffdc74'],[damage,43,'#ffb29a'],[count,28,'#e1ebf2']] as const;
  for(const [text,size] of parts)if(text){
    ctx.font=`800 ${size}px ${FONT}`;width+=ctx.measureText(text).width+12;
  }
  const used=Math.min(384,Math.ceil(width));
  ctx.save();ctx.scale(used/width,1);
  ctx.fillStyle='rgba(5,13,22,.92)';ctx.fillRect(0,0,width,64);
  ctx.fillStyle=hit?'#ff997b':'#ffdc74';ctx.fillRect(0,0,5,64);
  let x=12;
  for(const [text,size,color] of parts)if(text){
    ctx.font=`800 ${size}px ${FONT}`;ctx.fillStyle=color;ctx.fillText(text,x,34);
    x+=ctx.measureText(text).width+12;
  }
  ctx.restore();
  texture.repeat.x=used/384;texture.needsUpdate=true;mesh.userData.aspect=used/64;
}

export function CombatText({feed}:{feed:MutableRefObject<RenderFeed>}){
  const group=useRef<THREE.Group>(null),seen=useRef(new Set<string>()),generation=useRef('');
  const last=useRef<MatchEvent[]|null>(null);
  const panels=useMemo(()=>new Map<string,{panel:Panel;team?:TeamId;kind?:'base_hit'|'outpost_hit'}>(),[]);
  useEffect(()=>()=>{for(const {panel:{mesh,texture}} of panels.values()){
    BILLBOARDS.delete(mesh);mesh.removeFromParent();mesh.material.dispose();texture.dispose();
  }panels.clear();},[panels]);
  useFrame(()=>{
    const current=feed.current,f=current.frame;if(!f||!group.current)return;
    if(generation.current!==current.generation){
      generation.current=current.generation;seen.current.clear();last.current=null;
      for(const {panel} of panels.values()){panel.state=emptyReadout();panel.mesh.visible=false;}
    }
    if(current.events!==last.current){
      last.current=current.events;
      for(const e of current.events){
        const kind=e.type==='base_hit'||e.type==='outpost_hit'?e.type:undefined;
        const target=kind&&e.target_team?kind+e.target_team:
          e.type==='hit'||e.type==='level_up'||e.type==='respawn'?e.robot:undefined;
        if(!target)continue;
        const key=e.id||`${e.tick}:${e.type}:${target}:${e.x}:${e.y}`;
        if(seen.current.has(key))continue;
        seen.current.add(key);
        let record=panels.get(target);
        if(!record){
          if(e.type==='respawn')continue;
          const panel=makeReadout(!!kind);
          group.current.add(panel.mesh);BILLBOARDS.set(panel.mesh,fitReadout);
          record={panel,kind,team:e.target_team};panels.set(target,record);
        }
        recordStrike(record.panel.state,e,f.dt);
      }
      if(seen.current.size>6000){
        let n=0;for(const key of seen.current){seen.current.delete(key);if(++n>=3000)break;}
      }
    }
    const alpha=liveAlpha(current);
    for(const [target,{panel,kind,team}] of panels){
      const {mesh,state}=panel;
      const hitLeft=state.hitAt+.72-f.time,levelLeft=state.levelAt+1-f.time,left=Math.max(hitLeft,levelLeft);
      mesh.visible=false;
      if(left<=0)continue;
      let level=0;
      if(kind&&team){
        const b=(kind==='base_hit'?f.bases:f.outposts)?.[team];if(!b)continue;
        toWorld(f.court,b.x,b.y,(b.z??0)+(kind==='base_hit'?1.75:1.85),mesh.position);
      }else{
        const r=f.robots.find(r=>r.id===target);if(!r)continue;
        robotWorld(current,r,alpha,mesh.position).y+=r.role==='aerial'?.62:1;
        if(levelLeft>0)level=r.level;
      }
      if(hitLeft<=0&&!level)continue;
      drawReadout(panel,hitLeft>0,level);
      mesh.material.opacity=Math.min(1,left/.15);mesh.visible=true;
    }
  });
  return <group ref={group}/>;
}

// Live activation board above the rune: score, hits and the remaining window for each side that is activating.
const boardTeams=['red','blue'] as const;
function displayAs(node:HTMLElement,mode:string){
  if(node.style.display!==mode)node.style.display=mode;
}
function writeText(node:Element|null,text:string){
  if(node&&node.textContent!==text)node.textContent=text;
}
export function RuneBoard({feed}:{feed:MutableRefObject<RenderFeed>}){
  const group=useRef<THREE.Group>(null),root=useRef<HTMLDivElement>(null),cells=useRef<Record<string,HTMLElement|null>>({});
  useFrame(()=>{const f=feed.current.frame,rune=f?.court.rune,node=root.current;if(!f||!rune||!node||!group.current)return;
    group.current.position.set(rune.x-f.court.width/2,rune.z+1.25,rune.y-f.court.height/2);
    const active=f.runes?.red?.status==='activating'||f.runes?.blue?.status==='activating';
    displayAs(node,active?'flex':'none');if(!active)return;
    for(const team of boardTeams){const s=f.runes[team],on=s?.status==='activating',el=cells.current[team];if(!el)continue;displayAs(el,on?'flex':'none');if(!on)continue;
      const large=s.mode==='large',window=runeWindow(s,f.time);
      writeText(el.querySelector('b'),large&&s.hit_count?`均环 ${(s.ring_sum/s.hit_count).toFixed(1)}`:large?'大能量':'小能量');
      writeText(el.querySelector('small'),`${s.hit_count||0}臂`);
      writeText(el.querySelector('i'),window.switching?'换靶':`${window.left.toFixed(1)}s`);}
  });
  return <group ref={group}><Html zIndexRange={[3,1]} center style={{pointerEvents:'none'}}><div ref={root} className="rune-board" style={{display:'none'}}>
    {boardTeams.map(team=><div key={team} className={`rune-board-side ${team}`} ref={e=>{cells.current[team]=e;}}><b/><small/><i/></div>)}
  </div></Html></group>;
}

// Share the broadcast label layout so the gauge clears the HP plate even from directly overhead.
function drawOre(ctx:CanvasRenderingContext2D,job:OreProgress){
  const pick=job.kind==='pick',accent=pick?'#9fe86a':'#ffdc95';
  ctx.clearRect(0,0,352,96);
  ctx.fillStyle='rgba(6,19,30,.95)';ctx.fillRect(0,0,352,96);
  ctx.fillStyle=accent;ctx.fillRect(0,0,7,96);
  ctx.font=`750 38px ${FONT}`;ctx.textBaseline='middle';
  ctx.textAlign='right';ctx.fillText(Math.round(job.progress*100)+'%',336,34);
  ctx.fillStyle='#f0f6fa';ctx.textAlign='left';ctx.fillText(job.label,19,34,202);
  ctx.fillStyle='#293d48';ctx.fillRect(20,65,316,17);
  const width=316*job.progress;
  if(width>0){
    const gradient=ctx.createLinearGradient(20,0,20+width,0);
    gradient.addColorStop(0,pick?'#6fd3f0':'#eba43c');gradient.addColorStop(1,accent);
    ctx.fillStyle=gradient;ctx.fillRect(20,65,width,17);
    ctx.save();ctx.shadowBlur=12;ctx.shadowColor=accent;ctx.fillStyle='#fff';
    const tip=Math.min(width,5);ctx.fillRect(20+width-tip,65,tip,17);ctx.restore();
  }
  ctx.fillStyle='#06131e99';
  for(let i=1;i<4;i++)ctx.fillRect(20+79*i,65,3,17);
}
export function OrePlate({id,feed}:{id:string;feed:MutableRefObject<RenderFeed>}){
  const panel=useMemo(()=>{
    const surface=readoutSurface(352,96);
    surface.mesh.userData.ore=true;
    return {...surface,label:'',progress:-1};
  },[]);
  const {mesh,texture,ctx}=panel;
  const ref=useRef(mesh);
  useBillboard(ref,fitReadout);
  useEffect(()=>()=>{texture.dispose();mesh.material.dispose();},[mesh,texture]);
  useFrame(()=>{
    const current=feed.current,f=current.frame,r=f?.robots.find(r=>r.id===id);
    const job=f&&r&&heavyOreProgress(f,r);
    mesh.visible=!!job;
    if(!job||!r)return;
    robotWorld(current,r,liveAlpha(current),mesh.position).y+=1;
    if(panel.label===job.label&&panel.progress===job.progress)return;
    drawOre(ctx,job);texture.needsUpdate=true;
    panel.label=job.label;panel.progress=job.progress;
  });
  return <primitive object={mesh} name={'ore:'+id}/>;
}

// The engineering arm's work as an AR gauge instead of a floating box: a screen-facing ring above the
// chassis whose arc fills as the pick-up runs, one gold cell per energy unit in the bay, and a closed
// ring that breathes while the unit is carried. The `mechanism-hud` label it replaces sat over the robot
// as a web tooltip would, and during `carrying` it had no caption at all — it printed the raw stage name
// ("carrying · 3.4s") and a full bar, on top of a count the plate already shows.
//
// The gauge hangs off the chassis, which is rotated. `alignBillboards` writes the camera's *world*
// orientation straight into the node's local quaternion — correct only at the top of the scene graph —
// so the parent's orientation is divided out here. Without that the ring leans with the hull and stops
// facing the camera: a heavy turning on the spot would show it edge-on.
const parentQuat=new THREE.Quaternion();
const fitPickup:PlateFit=(node,camera,viewport)=>{
  node.getWorldPosition(anchor);
  node.scale.setScalar(screenFit(anchor,camera,viewport,1,.05,.1,viewEye));
  if(node.parent){node.parent.getWorldQuaternion(parentQuat);node.quaternion.premultiply(parentQuat.invert());}
};
const SLOT_ANGLES=[Math.PI/2,Math.PI*7/6,Math.PI*11/6,Math.PI];
// One soft radial falloff, shared by the gauge's bloom, the leading spark and the cells' glow.
let haloGlow:THREE.Texture|null=null;
function haloGlowTexture(){
  if(haloGlow)return haloGlow;
  const size=64,canvas=document.createElement('canvas');canvas.width=canvas.height=size;
  const ctx=canvas.getContext('2d')!,g=ctx.createRadialGradient(size/2,size/2,0,size/2,size/2,size/2);
  g.addColorStop(0,'rgba(255,255,255,.95)');g.addColorStop(.42,'rgba(255,255,255,.3)');g.addColorStop(1,'rgba(255,255,255,0)');
  ctx.fillStyle=g;ctx.fillRect(0,0,size,size);
  haloGlow=new THREE.CanvasTexture(canvas);haloGlow.colorSpace=THREE.SRGBColorSpace;
  return haloGlow;
}
export function PickupHud({id,feed,hidden}:{id:string;feed:MutableRefObject<RenderFeed>;hidden?:boolean}){
  const group=useRef<THREE.Group>(null),chase=useRef<THREE.Mesh>(null),head=useRef<THREE.Mesh>(null),bloom=useRef<THREE.Mesh>(null);
  const team=useRef<TeamId|null>(null),slots=useRef<(THREE.Mesh|null)[]>([]),halos=useRef<(THREE.Mesh|null)[]>([]);
  // The arc and its track are separate geometries: the arc is trimmed with a draw range, and a shared
  // geometry would trim the track with it.
  const arcRing=useMemo(()=>new THREE.RingGeometry(.84,.97,64,1),[]);
  const trackRing=useMemo(()=>new THREE.RingGeometry(.985,1.02,72,1),[]);
  const chaseRing=useMemo(()=>new THREE.RingGeometry(.895,.93,24,1,0,Math.PI/2.2),[]);
  const bar=useMemo(pickupGaugeTicks,[]);
  const quadGeo=useMemo(()=>new THREE.PlaneGeometry(1,1),[]);
  const cell=useMemo(()=>new THREE.OctahedronGeometry(.095),[]);
  const materials=useMemo(()=>{
    const glow=haloGlowTexture();
    return{
      // Planar faces cannot overlap their own reverse side.
      track:new THREE.MeshBasicMaterial({color:'#8fb4c6',transparent:true,opacity:.14,depthTest:false,depthWrite:false,side:THREE.DoubleSide,forceSinglePass:true}),
      arc:new THREE.MeshBasicMaterial({color:'#ffffff',transparent:true,opacity:.9,depthTest:false,depthWrite:false,side:THREE.DoubleSide,forceSinglePass:true,blending:THREE.AdditiveBlending}),
      chase:new THREE.MeshBasicMaterial({color:'#ffffff',transparent:true,opacity:.32,depthTest:false,depthWrite:false,side:THREE.DoubleSide,forceSinglePass:true,blending:THREE.AdditiveBlending}),
      tick:new THREE.MeshBasicMaterial({color:'#ffffff',transparent:true,opacity:.22,depthTest:false,depthWrite:false,side:THREE.DoubleSide,forceSinglePass:true,blending:THREE.AdditiveBlending}),
      bloom:new THREE.MeshBasicMaterial({map:glow,color:'#ffffff',transparent:true,opacity:.12,depthTest:false,depthWrite:false,blending:THREE.AdditiveBlending}),
      spark:new THREE.MeshBasicMaterial({map:glow,color:'#ffffff',transparent:true,opacity:.9,depthTest:false,depthWrite:false,blending:THREE.AdditiveBlending}),
      cell:new THREE.MeshBasicMaterial({color:'#ffd06a',transparent:true,opacity:.95,depthTest:false,depthWrite:false}),
      cellGlow:new THREE.MeshBasicMaterial({map:glow,color:'#ffcf4a',transparent:true,opacity:.45,depthTest:false,depthWrite:false,blending:THREE.AdditiveBlending}),
    };
  },[]);
  useEffect(()=>()=>{arcRing.dispose();trackRing.dispose();chaseRing.dispose();bar.dispose();quadGeo.dispose();cell.dispose();Object.values(materials).forEach(m=>m.dispose());},[arcRing,trackRing,chaseRing,bar,quadGeo,cell,materials]);
  useBillboard(group,fitPickup);
  useFrame(({clock},dt)=>{
    const g=group.current;if(!g)return;
    // A pilot's own chassis is drawn from inside the gimbal: a gauge hanging over it would sit in the
    // cockpit view, so it belongs to the outside cameras only.
    const r=feed.current.frame?.robots.find(r=>r.id===id),s=r?.unit_pickup,show=!!r&&!!s&&!!r.alive&&!hidden;
    g.visible=show;if(!show||!r||!s)return;
    const t=clock.elapsedTime,carrying=s.stage==='carrying',progress=carrying?1:THREE.MathUtils.clamp(s.progress||0,0,1);
    if(team.current!==r.team){
      team.current=r.team;
      const led=new THREE.Color(LED_COLORS[r.team]),soft=led.clone().lerp(WHITE,.5);
      materials.track.color.copy(TINT[r.team]);materials.arc.color.copy(soft);
      materials.chase.color.copy(soft);materials.tick.color.copy(soft);
      materials.bloom.color.copy(led);materials.spark.color.copy(soft);
    }
    // Six indices per segment: the drawn arc is exactly `progress` of the circle, no shader needed.
    arcRing.setDrawRange(0,Math.max(1,Math.round(64*progress))*6);
    const pulse=.72+.28*Math.sin(t*(carrying?5:9));
    materials.arc.opacity=(carrying?.85:.95)*pulse;
    materials.track.opacity=carrying?.26:.14;
    materials.tick.opacity=(carrying?.42:.24)*pulse;
    materials.chase.opacity=carrying?.46:.3;
    if(chase.current)chase.current.rotation.z=t*(carrying?-2.2:.9);
    if(bloom.current)materials.bloom.opacity=(carrying?.2:.1)*(.85+.15*Math.sin(t*3.1));
    if(head.current){
      // A spark on the leading edge of the fill: the gauge then reads as a sweep, not as a slice.
      const angle=progress*Math.PI*2;
      head.current.visible=!carrying&&progress>.02&&progress<.99;
      head.current.position.set(Math.cos(angle)*.905,Math.sin(angle)*.905,.03);
      head.current.scale.setScalar(.38*(.88+.12*Math.sin(t*16)));
      materials.spark.opacity=.85*pulse;
    }
    const units=unitsOnBoard(r),lit=Math.max(1,Math.min(r.dual_cargo?4:3,units));
    slots.current.forEach((mesh,i)=>{if(!mesh)return;mesh.visible=i<lit;mesh.rotation.z+=dt*(carrying?1.6:3.2);});
    halos.current.forEach((mesh,i)=>{if(!mesh)return;mesh.visible=i<lit;});
  });
  return <group ref={group} position={[0,1.55,0]} visible={false}>
    <mesh ref={bloom} geometry={quadGeo} material={materials.bloom} position={[0,0,-.02]} scale={[3.2,3.2,1]} renderOrder={31}/>
    <mesh geometry={trackRing} material={materials.track} renderOrder={32}/>
    <mesh geometry={bar} material={materials.tick} renderOrder={32}/>
    <mesh geometry={arcRing} material={materials.arc} renderOrder={33}/>
    <mesh ref={chase} geometry={chaseRing} material={materials.chase} renderOrder={33}/>
    <mesh ref={head} geometry={quadGeo} material={materials.spark} position={[.9,0,.03]} scale={.38} renderOrder={35} visible={false}/>
    {SLOT_ANGLES.map((a,i)=><group key={'slot'+a} position={[Math.cos(a)*.9,Math.sin(a)*.9,.02]}>
      <mesh ref={mesh=>{halos.current[i]=mesh;}} geometry={quadGeo} material={materials.cellGlow} scale={.46} renderOrder={34} visible={false}/>
      <mesh ref={mesh=>{slots.current[i]=mesh;}} geometry={cell} material={materials.cell} renderOrder={35} visible={false}/>
    </group>)}
  </group>;
}

export function Label({text,team,position}:{text:string;team:TeamId;position:[number,number,number]}){
  const mesh=useRef<THREE.Mesh>(null),tag=useMemo(()=>textTexture(text),[text]),material=useMemo(()=>labelMaterial(tag.texture,team),[tag,team]);
  useEffect(()=>()=>{tag.texture.dispose();material.dispose();},[tag,material]);
  const fit=useMemo<PlateFit>(()=>(node,camera,viewport)=>{
    const s=screenFit(node.getWorldPosition(anchor),camera,viewport,.3,.02,.042,viewEye);
    node.scale.set(.3*tag.aspect*s,.3*s,1);
  },[tag]);
  useBillboard(mesh,fit);
  return <mesh ref={mesh} geometry={quad} material={material} position={position} renderOrder={29}/>;
}

export function MechanismHud({team,kind,feed}:{team:TeamId;kind:MechanismKind;feed:MutableRefObject<RenderFeed>}){
  const group=useRef<THREE.Group>(null),root=useRef<HTMLDivElement>(null),label=useRef<HTMLSpanElement>(null),detail=useRef<HTMLElement>(null),value=useRef<HTMLElement>(null),bar=useRef<HTMLElement>(null),track=useRef<HTMLDivElement>(null);
  useFrame(()=>{
    const f=feed.current.frame,g=group.current,node=root.current;if(!f||!g||!node)return;
    const display=mechanismProgress(f,team,kind);if(!display){displayAs(node,'none');return;}
    if(kind==='outpost'){
      const p=f.outposts[team];g.position.set(p.x-f.court.width/2,(p.z||0)+2.6,p.y-f.court.height/2);
    }else{
      const p=f.court.assembly_frames?.[team];if(!p){displayAs(node,'none');return;}
      g.position.set(p.origin[0]-f.court.width/2,(p.z0_m||0)+1.8,p.origin[1]-f.court.height/2);
    }
    displayAs(node,'block');
    writeText(label.current,display.label);writeText(detail.current,display.detail);
    const percent=String(Math.round(display.progress*100)),scale=`scaleX(${display.progress})`;
    writeText(value.current,percent+'%');
    if(bar.current&&bar.current.style.transform!==scale)bar.current.style.transform=scale;
    if(track.current&&track.current.getAttribute('aria-valuenow')!==percent)track.current.setAttribute('aria-valuenow',percent);
  });
  return <group ref={group}><Html zIndexRange={[3,1]} center style={{pointerEvents:'none'}}><div ref={root} className={`mechanism-hud ${kind} ${team}`} data-mechanism={`${team}-${kind}`} style={{display:'none'}}>
    <div>{kind==='outpost'&&<span ref={label}/>}<b ref={value}/></div>
    <div ref={track} className="mechanism-progress-track" role="progressbar" aria-label={kind==='outpost'?'前哨站重建进度':'工程兑矿进度'} aria-valuemin={0} aria-valuemax={100}><i ref={bar}/></div>
    {kind==='outpost'&&<small ref={detail}/>}
  </div></Html></group>;
}

