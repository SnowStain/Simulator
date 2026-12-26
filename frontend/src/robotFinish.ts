import * as THREE from 'three';
import {robotFinishes} from './teamMaterials';
import {dressSerialInfantry,SERIAL_INFANTRY} from './serialInfantry';
import type {TeamId} from './types';

// Material grain follows the exported parts. Do not project fake vents,
// bolt heads, seams or cable routes across unrelated robot assemblies.
const enum Surface { Plain, Carbon, Alloy, Rubber, Plate }
type Finish=readonly [color:string,roughness:number,metalness:number,surface:Surface];
const stock:Record<string,Finish>={
  CarbonPlate:['#303136',.49,.23,Surface.Carbon],
  RobotMatteGraphite:['#28282b',.65,.11,Surface.Plain],
  RobotMatteAluminum:['#454549',.44,.48,Surface.Alloy],
  MachinedAlloy:['#bfbeb8',.33,.65,Surface.Alloy],
  MotorHousing:['#363638',.36,.45,Surface.Alloy],
  MotorCapSilver:['#d5d3ca',.31,.66,Surface.Alloy],
  PolyurethaneRoller:['#373535',.84,.015,Surface.Rubber],
  TireRubber:['#262526',.9,.01,Surface.Rubber],
  RefereeModuleGray:['#383738',.66,.08,Surface.Plain],
  SpringSteelOrange:['#41444a',.53,.44,Surface.Alloy],
};
const dualSurfaces:Record<string,Finish>={
  Carbon:['#30323a',.43,.28,Surface.Carbon],
  Anodized:['#1d2028',.4,.37,Surface.Alloy],
  Gunmetal:['#545b66',.38,.57,Surface.Alloy],
  Steel:['#a5adb7',.32,.69,Surface.Alloy],
  Rubber:['#17191e',.84,.02,Surface.Rubber],
  Windings:['#bc7346',.41,.52,Surface.Alloy],
  Optics:['#165579',.16,.33,Surface.Plain],
};
const sticker:Finish=['#19191a',.76,.035,Surface.Plate];
const surround:Finish=['#131315',.64,.09,Surface.Plain];
const numeral:Finish=['#faf9f2',.77,.01,Surface.Plain];
const silver:Finish=['#c8c6bc',.32,.63,Surface.Alloy];
const purple:Finish=['#916bc8',.42,.36,Surface.Alloy];
const lime:Finish=['#d8e944',.67,.04,Surface.Rubber];
const ivory:Finish=['#e3d6af',.69,.03,Surface.Rubber];
const heroAssets=new Set([
  '/assets/robot-1-spec2026v4.glb','/assets/robot-101-spec2026v4.glb',
  '/assets/robot-102-spec2026v4.glb','/assets/robot-103-spec2026v4.glb',
]);

// Only these four exports use Chassis_TeamGlow for the cosmetic LiveryGlow
// pair in season2027.py. On heavy robots the same name is a real light bar.
const deckLivery=new Set([
  '/assets/robot-2731-spec2027.glb','/assets/robot-2732-spec2027.glb',
  '/assets/robot-2771-spec2027.glb','/assets/robot-2772-spec2027.glb',
]);

function surfaceFor(mesh:THREE.Mesh,material:string,hero:boolean,serial:boolean):Finish|undefined {
  const group=mesh.parent!;
  // Static cards show the exported identifier. The live rig replaces it
  // with the actual roster number when a model is assigned to a slot.
  if(group.name.startsWith('ArmorNumber'))return numeral;
  if(group.children.some(o=>o.name.startsWith('ArmorNumber'))){
    if(material==='CeramicPanels'||material==='RefereeModuleGray')return sticker;
    if(material==='RobotMatteGraphite')return surround;
    if(material==='RobotMatteAluminum')return silver;
  }
  if(mesh.name==='GunPitch_RobotMatteAluminum')return hero||serial?purple:stock.RobotMatteAluminum;
  if(mesh.name==='GunPitch_PolyurethaneRoller')return hero?lime:ivory;
  if(mesh.name==='GunPitch_MachinedAlloy')return ['#545355',.36,.54,Surface.Alloy];
  return stock[material];
}

// Keep a part-local coordinate in tenths of a millimetre across both batching
// passes. UV islands in the exported primitives have no shared physical scale.
// Eight bytes per vertex, once per template. No per-frame uploads or samplers.
function encodePart(mesh:THREE.Mesh,kind:Surface){
  const geometry=!Array.isArray(mesh.material)&&mesh.material.name==='RobotHardware'?mesh.geometry:mesh.geometry.clone();
  const pos=geometry.getAttribute('position');
  const data=new Int16Array(pos.count*4),v=new THREE.Vector3();
  mesh.updateMatrix();
  for(let i=0;i<pos.count;i++){
    v.fromBufferAttribute(pos,i);
    v.applyMatrix4(mesh.matrix);
    data[i*4]=Math.round(v.x*10000);
    data[i*4+1]=Math.round(v.y*10000);
    data[i*4+2]=Math.round(v.z*10000);
    data[i*4+3]=kind;
  }
  geometry.setAttribute('aFinish',new THREE.BufferAttribute(data,4));
  mesh.geometry=geometry;
}

const templates=new WeakMap<THREE.Object3D,THREE.Object3D>();
// HeavyConcept shares the RM27 surface shader. The coupler status stays
// independent and the four small plates retain their fixed white numeral.
export function finishHeavyLights(scene:THREE.Object3D){
  return finishCadRobot(scene);
}
export function finishRobot(source:THREE.Object3D,url:string,batch:(scene:THREE.Object3D)=>THREE.Object3D){
  const cached=templates.get(source);if(cached)return cached;
  if(url==='/assets/robot-heavy-concept.glb')return finishHeavyLights(batch(source));
  // Only the construction-manual palette. In particular the independently
  // authored heavy concept and the legacy low-poly robots keep their materials.
  const dual=url==='/assets/robot-heavy-dual.glb';
  let construction=dual;
  source.traverse(o=>{if(o instanceof THREE.Mesh&&o.material.name==='RobotMatteGraphite')construction=true;});
  if(!construction)return batch(source);
  const scene=source.clone(true),hero=heroAssets.has(url);
  if(dual)scene.userData.whiteArmorDigits=true;
  const serial=url===SERIAL_INFANTRY;
  if(serial)dressSerialInfantry(scene);
  const materials=new Map<THREE.Material,Map<Finish,THREE.MeshStandardMaterial>>();
  const optics=new Map<THREE.MeshStandardMaterial,THREE.MeshStandardMaterial>();
  scene.traverse(o=>{
    if(!(o instanceof THREE.Mesh)||!(o.material instanceof THREE.MeshStandardMaterial))return;
    let m=o.material;
    if(dual&&m.vertexColors&&o.geometry.getAttribute('color')?.itemSize===4)return;
    if(deckLivery.has(url)&&o.name==='Chassis_TeamGlow'&&m.name==='TeamGlow'){
      m=m.clone();
      m.name='RobotMatteGraphite';
      m.emissive.set(0);
    }
    if(m.name==='CameraLens'){
      let lens=optics.get(m);
      if(!lens){
        lens=m.clone();
        lens.color.set('#26434e');lens.emissive.set('#13313b');lens.emissiveIntensity=.35;
        lens.roughness=.13;lens.metalness=.48;
        optics.set(m,lens);
      }
      o.material=lens;
      return;
    }
    const finish=(dual?dualSurfaces[m.name]:undefined)??surfaceFor(o,m.name,hero,serial);
    if(finish===sticker)scene.userData.whiteArmorDigits=true;
    if(finish){
      let variants=materials.get(m);
      if(!variants){variants=new Map();materials.set(m,variants);}
      let part=variants.get(finish);
      if(!part){
        part=m.clone();part.color.set(finish[0]);part.roughness=finish[1];part.metalness=finish[2];
        variants.set(finish,part);
      }
      o.material=part;
    }
    if(finish||(!m.name.startsWith('Team')&&m.emissive.getHex()===0))encodePart(o,finish?.[3]??Surface.Plain);
  });
  const template=batch(scene);
  if(dual){
    for(let i=0;i<4;i++){
      const plate=template.getObjectByName('DualPlate_'+i)!;
      for(const o of plate.children)if(o instanceof THREE.Mesh&&o.material.name==='TeamGlow')o.name='SideArmorLamps';
    }
    for(const key of ['ChestModule','LeftUnit','RightUnit'])template.getObjectByName(key)!.visible=false;
  }
  robotFinishes.set(template,dual?(m,g,team)=>{
    if(g.getAttribute('color')?.itemSize===4)applyCadFinish(m,g,team);
    else applyFinish(m,g,team);
  }:applyFinish);
  templates.set(source,template);
  return template;
}

function applyFinish(m:THREE.MeshStandardMaterial,g:THREE.BufferGeometry,team?:TeamId){
  if(team&&m.name==='TeamGlow'){
    // Keep saturated referee reds out of the ACES orange shoulder. The
    // cockpit still drives hit flash, breathing, power loss and revival.
    m.toneMapped=false;
    m.color.set(team==='red'?'#920908':'#023895');
    m.emissive.set(team==='red'?'#ff2015':'#005aff');
    m.emissiveIntensity=1.45;
  }
  if(!g.hasAttribute('aFinish'))return;
  if(m.name==='TeamPrimaryShell')m.color.set('#8d8883');
  const batch=g.hasAttribute('aSurface');
  m.customProgramCacheKey=()=>batch?'robot-finish-batch':'robot-finish';
  m.onBeforeCompile=shader=>{
    const varying='varying vec4 vFinish;\n'+(batch?'varying vec2 vSurface;\n':'');
    shader.vertexShader=varying+'attribute vec4 aFinish;\n'+(batch?'attribute vec2 aSurface;\n':'')+
      shader.vertexShader.replace('#include <begin_vertex>','#include <begin_vertex>\nvFinish = vec4(aFinish.xyz * 0.1, aFinish.w);\n'+(batch?'vSurface = aSurface;':''));
    shader.fragmentShader=varying+shader.fragmentShader.replace('#include <metalnessmap_fragment>',
      '#include <metalnessmap_fragment>\n'+(batch?'roughnessFactor=vSurface.x; metalnessFactor=vSurface.y;\n':'')+detail);
  };
}
// All distances in millimetres. Fade subpixel tooling out at broadcast range.
// vFinish is constant in the moving part's frame, including a spinning wheel.
const detail=/* glsl */`
{
  vec3 p=vFinish.xyz;
  int kind=int(vFinish.w+0.5);
  float px=max(0.01,length(fwidth(p))*0.55);
  float nearDetail=1.0-smoothstep(0.8,3.5,px);
  vec2 q=vec2(p.x+p.z,p.y+p.z);
  vec3 hashP=fract(floor(p*1.7)*vec3(.1031,.1030,.0973));
  hashP+=dot(hashP,hashP.yzx+33.33);
  float grain=(fract((hashP.x+hashP.y)*hashP.z)-.5)*nearDetail;
  float shade=1.0+.085*grain;
  float polish=.06*grain;
  if(kind==${Surface.Carbon}){
    vec2 t=vec2(q.x+q.y,q.x-q.y)*.24;
    float twill=sin(3.14159*t.x)*sin(3.14159*t.y)*(1.-smoothstep(.48,1.9,px));
    shade+=.19*twill;
    polish+=.06*twill;
  }else if(kind==${Surface.Alloy}){
    float tool=sin((q.y+.025*q.x)*4.4+grain*.55)*(1.-smoothstep(.35,1.1,px));
    shade+=.055*tool;
    polish+=.055*tool;
  }else if(kind==${Surface.Rubber}||kind==${Surface.Plate}){
    shade+=.13*grain;
  }
  diffuseColor.rgb*=shade;
  roughnessFactor=clamp(roughnessFactor+polish,.09,.98);
}
`;

// The CAD files are already combined by moving joint, sharing a single
// vertex-coloured material. Register the template without cloning, regrouping,
// mutating buffers or passing it through the photo-model geometry builder.
export function finishCadRobot(scene:THREE.Object3D){
  robotFinishes.set(scene,applyCadFinish);
  return scene;
}

function applyCadFinish(m:THREE.MeshStandardMaterial,g:THREE.BufferGeometry,team?:TeamId){
  if(m.name==='TeamGlow'){
    applyFinish(m,g,team);
    if(team){
      m.emissive.set(team==='red'?'#ff6442':'#407bff');
      m.emissiveIntensity=1.85;
    }
    return;
  }
  const colors=g.getAttribute('color');
  const packed=colors?.itemSize===4&&colors.normalized&&colors.array.BYTES_PER_ELEMENT===2;
  if(m.name==='MachinedAlloy'){
    m.roughness=.39;
    if(!packed)return;
  }else if(m.name!=='RobotMatteGraphite')return;
  if(!m.vertexColors||(!packed&&(colors?.itemSize!==3||colors.normalized)))return;
  m.customProgramCacheKey=()=>'rm27-cad-finish';
  m.onBeforeCompile=shader=>{
    shader.vertexShader='varying vec2 vCadSurface;\n'+shader.vertexShader.replace(
      '#include <color_vertex>', '#include <color_vertex>\n'+(packed?bakedSurface:cadSurface));
    shader.fragmentShader='varying vec2 vCadSurface;\n'+shader.fragmentShader.replace(
      '#include <metalnessmap_fragment>',
      '#include <metalnessmap_fragment>\nroughnessFactor=vCadSurface.x; metalnessFactor=vCadSurface.y;');
  };
}

// ground_finish.mjs writes opaque RGBA16. Decode the two UNORM8 values
// before interpolation. No surface lookup, texture sampling or extra draws.
const bakedSurface=/* glsl */`
{
  float code=floor(color.a*65535.+.5);
  vCadSurface=vec2(floor(code/256.),mod(code,256.))/255.;
  vColor.a=1.;
}
`;

// The earlier parametric exports use linear THREE.Color triples.
// Compare the exact palette entries as integers in the vertex stage. This
// separates the rubber from the armour even though they share a draw call.
// Keep the exported material defaults for all unlisted parts.
function paint(hex:number){
  const key=new THREE.Color(hex).toArray().map(x=>Math.round(Math.fround(x)*65535));
  return 'all(equal(pigment,ivec3('+key.join(',')+')))';
}
const cadSurface=/* glsl */`
{
  ivec3 pigment=ivec3(floor(color.rgb*65535.0+.5));
  vCadSurface=vec2(.56,.26);
  if(${paint(0x11151d)} || ${paint(0x0c0f16)}) {
    // Front panel and the dark moulded surround. No surface overlays.
    vCadSurface=vec2(.77,.035);
    vColor.rgb=vec3(vColor.g);
  } else if(${paint(0x11151b)}) {
    vCadSurface=vec2(.89,.015);
    vColor.rgb=mix(vColor.rgb,vec3(vColor.g),.72);
  } else if(${paint(0x20232d)} || ${paint(0x404653)}) {
    // Carbon plates and painted rails
    vCadSurface=vec2(.59,.17);
    vColor.rgb=mix(vColor.rgb,vec3(vColor.g),.68)*.82;
  } else if(${paint(0x947acb)} || ${paint(0x5f508b)}) {
    vCadSurface=vec2(.46,.39);
  } else if(${paint(0x204564)}) {
    vCadSurface=vec2(.2,.045);
  }
}
`;
