import {options} from './player/options';
import {touch} from './mobile/device';
import {useLayoutEffect,useMemo,useRef,type MutableRefObject} from 'react';
import {useFrame,useThree} from '@react-three/fiber';
import * as THREE from 'three';
import type {RenderFeed,Season} from './types';
import {liveAlpha,robotWorld} from './world';
import {fieldOcclusion,type FieldRelief} from './fieldOcclusion';
import type {FieldSurface} from './fieldSurfaces';
import {stripBatch} from './lightStrips';
import {vehicleLight} from './vehicleLight';
import type {robotStrips} from './robotStrips';
import {reader,readerPower} from './robotSignals';
import {floorBanks,hallCues,hallUniforms,setHallCues,type HallCues} from './hallCues';
import type {IntroSegment} from './intro';

// The capture is only used by standard materials. Nothing is added above the
// play area where it would obstruct the broadcast and top-down cameras.
function hallReflections(gl:THREE.WebGLRenderer){
  const studio=new THREE.Scene(),panel=new THREE.PlaneGeometry();
  studio.background=new THREE.Color('#232735');
  // Spread the same flux over larger panels for a broader highlight on metal.
  const overhead=new THREE.MeshBasicMaterial({color:new THREE.Color(13,12.8,12.5),toneMapped:false});
  const side=new THREE.MeshBasicMaterial({color:new THREE.Color(4,4.5,6),toneMapped:false});
  const end=new THREE.MeshBasicMaterial({color:new THREE.Color(2.6,2.59,2.52),toneMapped:false});
  const generator=new THREE.PMREMGenerator(gl);
  try{
    for(const sign of [-1,1]){
      for(const x of [-8,0,8]){
        const light=new THREE.Mesh(panel,overhead);
        light.scale.set(3.6,1.22,1);
        light.position.set(x,9,sign*4);
        light.lookAt(0,0,0);
        studio.add(light);
      }
      const strip=new THREE.Mesh(panel,side);
      strip.scale.set(22,.84,1);
      strip.position.set(0,2,sign*10);
      strip.lookAt(0,0,0);
      studio.add(strip);
      // A vertical return in the end stands gives machined edges a highlight
      // as the chassis turns away from the long side strips.
      const returnLight=new THREE.Mesh(panel,end);
      returnLight.position.set(14*sign,3,-3*sign);
      returnLight.scale.set(5.6,3,1);
      returnLight.lookAt(0,0,0);
      studio.add(returnLight);
    }
    return generator.fromScene(studio,0,.1,40,{size:128});
  }finally{
    generator.dispose();panel.dispose();overhead.dispose();side.dispose();end.dispose();
  }
}

function livePlate(plate:THREE.Mesh){
  plate.userData.syncMatrixLamp?.();
  const m=plate.material;
  if(!(m instanceof THREE.MeshStandardMaterial)||!m.visible||!m.emissiveIntensity)return;
  for(let node:THREE.Object3D|null=plate;node;node=node.parent)if(!node.visible)return;
  return m;
}

// Keep the fixed flash slots so that firing cannot change shader variants.
// Three marks a point light invisible only at exactly zero attenuated RGB.
// Limit the change to the point-light loop, retaining its shadow sampling.
function fieldLights(){
  const chunk=THREE.ShaderChunk.lights_fragment_begin;
  const start=chunk.indexOf('getPointLightInfo(');
  const direct=chunk.indexOf('RE_Direct(',start);
  const end=chunk.indexOf(';',direct);
  if(start<0||direct<start||end<direct||end>chunk.indexOf('#pragma unroll_loop_end',start))return chunk;
  // Outside a finite lamp's cutoff the attenuation is exactly zero.
  // Reject it before Three normalises a direction or evaluates the BRDF.
  return chunk.slice(0,start)+`if ( pointLight.color != vec3( 0.0 ) ) {
    vec3 deltaToLight=pointLight.position-geometryPosition;
    if(pointLight.distance==0. || dot(deltaToLight,deltaToLight)<pointLight.distance*pointLight.distance){
  `+chunk.slice(start,direct)+'if ( directLight.visible ) '+chunk.slice(direct,end+1)+'\n}}\n'+chunk.slice(end+1);
}
export const activeLights=fieldLights();

// Apply to the actual receiving surfaces. The shadow map and contact occlusion
// attenuate hall light only. Armour irradiance is added afterwards in linear
// space, including on painted lines, kerbs and the sides of steps.
export function fieldLighting(capacity:number,simple=options.effects==='low'){
  const cues=hallCues();
  const vehicles=vehicleLight(simple||touch);
  const grain={value:null as THREE.Texture|null};
  const screen={map:{value:null as THREE.Texture|null},centre:{value:new THREE.Vector3()}};
  const span=Math.max(1,capacity),centres=Array.from({length:span},()=>new THREE.Vector4());
  const active={value:0},point=new THREE.Vector3(),centre=new THREE.Vector3();
  const strips=new Map<string,ReturnType<typeof robotStrips>>();
  const windows=new Map<string,ReturnType<typeof import('./teamMaterials').chassisLighting>>();
  const plates=new Map<string,THREE.Mesh[]>();
  const axles=new Map<string,THREE.Object3D[]>();
  const tyres=Array.from({length:span*2},()=>new THREE.Vector4());
  const treadY=Array.from({length:span},()=>new THREE.Vector4());
  const stripHalf=Array.from({length:span*2},()=>new THREE.Vector4());
  const leftLens=new THREE.Vector3();
  const sources=Array.from({length:span*4},()=>new THREE.Vector4());
  const offsets=Array.from({length:span},()=>new THREE.Vector4());
  const readers=Array.from({length:span},()=>new THREE.Vector4());
  const readerRotation=new THREE.Quaternion(),rotationMatrix=new THREE.Matrix4();
  // Separate the actual LED spectra from tyre contact. A chassis can
  // straddle two treads or be in flight while the diffusers remain lit.
  const lightState=Array.from({length:span},()=>new THREE.Vector4());
  const healthSource=Array.from({length:span},()=>new THREE.Vector4());
  const healthTint=new THREE.Color();
  const plateRGB=Array.from({length:span},()=>new THREE.Vector4());
  // One bit per square metre. The shader tests a 1.5 m radius, so include
  // every tile touched by its bounding square, with a margin for float rounding.
  // Clamp both sides to the same edge cells for surfaces outside the grid.
  const rows=new Int32Array(16);
  // A bit per active chassis on each axis. Their intersection is the exact
  // set of squares of half-width 1.51 m covering a tile. Reserve the sign bit and keep
  // the occupancy-only path for single robots, large rosters and handsets.
  const axes=!touch&&!simple&&span>1&&span<=31?new Int32Array(32+16):null;
  // Each active chassis has nine geometry vectors plus its current lamp colours.
  // Pack once per scene, instead of flattening five arrays per draw.
  const packed=axes?new Float32Array(36*span):null;
  const ranges=packed?Array.from({length:span+1},(_,n)=>packed.subarray(0,Math.max(1,n)*36)):null;
  const groundData={value:ranges?.[0]};
  // Cache the actual chassis transforms at the last key-light depth pass.
  // Slots in the lamp buffer compact when a robot leaves the floor, so a
  // slot index alone is not a stable reference to a caster.
  const casters=new Map<string,THREE.Object3D>();
  const lastCast=Array.from({length:span},()=>({id:'',x:0,z:0,c:1,s:0}));
  const castMatrix={value:new THREE.Matrix4()};
  const motion=new Float32Array(span*4),moving={value:false};
  const heading=new THREE.Vector3();
  let castGeneration:RenderFeed['generation']|undefined;
  const column=(x:number)=>Math.max(0,Math.min(31,Math.floor(x+16)));
  const row=(z:number)=>Math.max(0,Math.min(15,Math.floor(z+8)));
  function update(feed:RenderFeed,refresh=true){
    vehicles.reset();
    moving.value=false;
    if(refresh)castGeneration=feed.generation;
    (axes??rows).fill(0);
    active.value=0;
    if(ranges)groundData.value=ranges[0];
    const f=feed.frame;
    if(!f)return;
    const alpha=liveAlpha(feed);
    for(const r of f.robots){
      if(r.role==='aerial'||active.value===span)continue;
      const rig=strips.get(r.id),mounts=plates.get(r.id),off=rig?.mask.value??0;
      const bar=rig?.health,level=bar?.level?.value??0;
      const lens=windows.get(r.id)?.reader;
      const readerMaterial=lens&&livePlate(lens);
      const readerLight=readerMaterial?readerPower(r,f.time):0;
      const grounded=r.grounded!==false;
      if(!grounded&&(!r.alive||(!readerLight&&!mounts?.length&&!level)))continue;
      const body=casters.get(r.id);
      if(body)point.copy(body.position);
      else robotWorld(feed,r,alpha,point);
      if(!simple){
        const i=active.value,base=lastCast[i],k=4*i;
        const x=point.x-point.y*4.5/23,z=point.z+point.y*12/23;
        heading.set(1,0,0);
        if(body)heading.applyQuaternion(body.quaternion);
        const length=Math.sqrt(heading.x*heading.x+heading.z*heading.z);
        const c=length>.5?heading.x/length:1,s=length>.5?heading.z/length:0;
        motion[k]=motion[k+1]=motion[k+2]=motion[k+3]=0;
        if(refresh){
          base.id=r.id;base.x=x;base.z=z;base.c=c;base.s=s;
        }else if(base.id===r.id&&castGeneration===feed.generation&&!feed.paused){
          const dx=base.x-x,dz=base.z-z,cos=c*base.c+s*base.s,sin=c*base.s-s*base.c;
          // Never drag a previous life across the field after a teleport.
          if(dx*dx+dz*dz<.25&&cos>.85&&(dx*dx+dz*dz>1e-10||Math.abs(sin)>1e-5)){
            motion[k]=dx;motion[k+1]=dz;motion[k+2]=cos-1;motion[k+3]=sin;
            moving.value=true;
          }
        }
      }
      vehicles.pose(r.id,point,r.radius,r.alive);
      const h=point.y;
      const health=healthSource[active.value].set(0,0,0,0);
      if(bar&&level>0&&r.alive){
        const m=livePlate(bar.mesh);
        if(m){
          centre.lerpVectors(bar.from,bar.to,.5*level).applyMatrix4(bar.mesh.matrixWorld);
          healthTint.copy(m.emissive).multiplyScalar(level*Math.min(1,m.emissiveIntensity*.5));
          health.set(centre.x-point.x,centre.y-h,centre.z-point.z,healthTint.getHex(THREE.LinearSRGBColorSpace));
        }
      }
      const state=lightState[active.value].set(0,0,0,grounded?1:0);
      const rgb=plateRGB[active.value].set(0,0,0,0);
      const left=column(point.x-1.51),right=column(point.x+1.51);
      const first=row(point.z-1.51),last=row(point.z+1.51);
      if(axes){
        const bit=1<<active.value;
        for(let x=left;x<=right;x++)axes[x]|=bit;
        for(let z=first;z<=last;z++)axes[32+z]|=bit;
      }else{
        const mask=(-1<<left)&(-1>>>(31-right));
        for(let z=first;z<=last;z++)rows[z]|=mask;
      }
      if(readerMaterial&&readerLight){
        // flash() has already multiplied the physical lens by the card pulse.
        const c=readerMaterial.emissive,gain=.56*readerMaterial.emissiveIntensity/readerLight;
        state.set(c.r*gain,c.g*gain,c.b*gain,state.w);
      }
      const wheels=axles.get(r.id);
      const wheelRadius=f.robot_models?.[String(r.model_slot??r.slot)]?.wheel_radius_m;
      const bottoms=treadY[active.value].set(0,0,0,0);
      for(let pair=0;pair<2;pair++){
        const t=tyres[2*active.value+pair].set(99,99,99,99);
        if(!wheels)continue;
        for(let k=0;k<2;k++){
          const wheel=wheels[2*pair+k];
          if(!wheel)continue;
          centre.setFromMatrixPosition(wheel.matrixWorld);
          if(wheelRadius)bottoms.setComponent(2*pair+k,centre.y-h-wheelRadius);
          t.setComponent(2*k,centre.x-point.x);
          t.setComponent(2*k+1,centre.z-point.z);
        }
      }
      const fi=readers[active.value];
      fi.set(1,0,0,0);
      if(lens&&readerLight){
        const matrix=lens.matrixWorld;
        centre.setFromMatrixPosition(matrix);
        // Keep the full tilt through a fall, even when local X is vertical.
        const q=readerRotation.setFromRotationMatrix(rotationMatrix.extractRotation(matrix)).normalize();
        offsets[active.value].set(centre.x-point.x,centre.z-point.z,q.z,q.w);
        fi.set(q.x,q.y,centre.y-h,readerLight);
      }
      // The side plates contribute a smaller, higher pool than FI02.
      for(let k=0;k<4;k++){
        const lamp=sources[4*active.value+k],plate=mounts?.[k];
        lamp.set(0,0,0,0);
        if(!r.alive||!plate||(off&(1<<k)))continue;
        const m=livePlate(plate);
        if(!m)continue;
        // Each linear RGB8 triplet is exactly representable in a highp float.
        rgb.setComponent(k,m.emissive.getHex(THREE.LinearSRGBColorSpace));
        const pair=rig?.centres?.[k];
        if(pair?.mesh===plate){
          centre.copy(pair.point).applyMatrix4(plate.matrixWorld);
          leftLens.copy(pair.left).applyMatrix4(plate.matrixWorld).sub(centre);
        }else{
          centre.setFromMatrixPosition(plate.matrixWorld);
          leftLens.set(0,0,0);
        }
        const half=stripHalf[2*active.value+(k>>1)];
        half.setComponent(2*(k&1),leftLens.x);
        half.setComponent(2*(k&1)+1,leftLens.z);
        lamp.set(centre.x-point.x,centre.y-h,centre.z-point.z,Math.min(1.35,m.emissiveIntensity*.56));
      }
      // Signed radius encodes the team. Zero keeps contact for unpowered robots.
      centres[active.value++].set(point.x,h,point.z,r.alive?r.radius*(r.team==='red'?1:-1):0);
    }
    if(packed&&ranges){
      for(let i=0;i<active.value;i++){
        const start=36*i;
        centres[i].toArray(packed,start);
        readers[i].toArray(packed,start+4);
        offsets[i].toArray(packed,start+8);
        for(let j=0;j<2;j++)tyres[2*i+j].toArray(packed,start+12+4*j);
        for(let k=0;k<4;k++)sources[4*i+k].toArray(packed,start+20+4*k);
      }
      groundData.value=ranges[active.value];
    }
  }
  function bind(m:THREE.MeshStandardMaterial,finish:{relief:FieldRelief;grain:THREE.Texture;normal?:THREE.Texture;stepFloor?:boolean;league?:boolean;
    markings?:{bounds:THREE.Vector4[];colors:THREE.Color[]}},kind:FieldSurface,net=false){
    const measured=kind==='rubber'&&finish.stepFloor;
    const leagueBake=!!m.aoMap&&!!finish.league;
    const reflections=!!finish.league&&!simple;
    const reliefDetail=!simple&&finish.normal&&kind!=='solid';
    grain.value=finish.grain;
    vehicles.relief(finish.relief);
    const finals=!!axes&&!finish.league;
    const markings=measured&&finish.league?finish.markings:undefined,count=markings?.bounds.length??0;
    m.customProgramCacheKey=()=>'field-light-'+span+'-'+kind+(leagueBake?'-league-ao':'')+(reflections?'-league-light':'')+(simple?'-contact':'')+(measured?'-step-print':'')+(reliefDetail?'-normal':'')+(finals?'-active-lights':'')+(net?'-net':'')+'-'+count;
    m.onBeforeCompile=shader=>{
      Object.assign(shader.uniforms,cues);
      shader.uniforms.uGrain={value:finish.grain};
      shader.uniforms.uRelief={value:finish.relief.map};
      shader.uniforms.uReliefScale={value:finish.relief.scale};
      // The raised STEP caps and their returns carry their own linear COLOR_0.
      // Read it once before applying wear, lighting and wheel shadows.
      const pigment=measured?'#include <color_fragment>':'#include <map_fragment>';
      shader.fragmentShader=hallUniforms+(simple?fastRelief:fieldOcclusion)+'uniform sampler2D uGrain;\n'+shader.fragmentShader
        .replace(pigment,pigment+'\n'+(kind==='rubber'?(finish.league?leagueMat:rubber(measured)):kind==='aggregate'?kerb:''))
        .replace('#include <metalnessmap_fragment>','#include <metalnessmap_fragment>\n'+
          (kind==='powder'?powder:'const float sand=0.;\n'));
      if(kind==='solid'||(measured&&!finish.league)){
        // Separate paint and the matching STEP colours must expose alike.
        // The local lamps and shadows contribute before this shoulder.
        const ink=kind==='solid'?'true':'fieldInk';
        shader.fragmentShader=shader.fragmentShader.replace('#include <tonemapping_fragment>',
          '#include <tonemapping_fragment>\nif('+ink+')'+paintExposure);
      }
      if(axes){
        shader.uniforms.uGroundAxes={value:axes};
        shader.uniforms.uGroundData=groundData;
      }else{
        shader.uniforms.uGroundTiles={value:rows};
        shader.uniforms.uGroundCount=active;
        shader.uniforms.uGroundCentre={value:centres};
      }
      const varying='varying vec3 vFieldPoint;\n';
      if(markings&&count){
        shader.uniforms.uControlBounds={value:markings.bounds};
        shader.uniforms.uControlPaint={value:markings.colors};
        shader.fragmentShader=`#define CONTROL_MARKS ${count}
          uniform vec4 uControlBounds[CONTROL_MARKS];
          uniform vec3 uControlPaint[CONTROL_MARKS];\n`+shader.fragmentShader;
      }
      shader.vertexShader=varying+shader.vertexShader.replace('#include <project_vertex>',
        '#include <project_vertex>\nvFieldPoint=(modelMatrix*vec4(transformed,1.0)).xyz;');
      shader.uniforms.uLightState={value:lightState};
      shader.uniforms.uPlateRGB={value:plateRGB};
      shader.uniforms.uHealthSource={value:healthSource};
      shader.uniforms.uTreadY={value:treadY};
      shader.uniforms.uStripHalf={value:stripHalf};
      const common=varying+'uniform highp vec4 uLightState['+span+'];\n'+
        'uniform highp vec4 uPlateRGB['+span+'],uHealthSource['+span+'],uTreadY['+span+'],uStripHalf['+(2*span)+'];\n'+(axes?
        'uniform highp ivec4 uGroundAxes[12];\nuniform vec4 uGroundData['+(span*9)+'];\n':
        'uniform int uGroundTiles[16];\nuniform int uGroundCount;\nuniform vec4 uGroundCentre['+span+'];\n');
      if(!axes){
        shader.uniforms.uWheelPair={value:tyres};
        shader.uniforms.uReaderOffset={value:offsets};
        shader.uniforms.uReader={value:readers};
        shader.uniforms.uPlate={value:sources};
        shader.fragmentShader='uniform vec4 uReaderOffset['+span+'],uReader['+span+'],uPlate['+(4*span)+'],uWheelPair['+(2*span)+'];\n'+shader.fragmentShader;
      }
      if(simple){
        // The matte playing surface needs no specular BRDF. Keep the atlas,
        // paint and grain, and use the same two world-space lights as the rigs.
        shader.fragmentShader=common+shader.fragmentShader
          .replace('#include <lights_physical_fragment>',matteFloor(leagueBake))
          .replace('#include <lights_fragment_begin>','')
          .replace('#include <lights_fragment_maps>','')
          .replace('#include <lights_fragment_end>','')
          .replace('#include <aomap_fragment>','')
          .replace('#include <opaque_fragment>',floorBanks+bounce(false,leagueBake,false,true)+'\n#include <opaque_fragment>');
        return;
      }
      if(reflections){
        shader.uniforms.uLeagueScreen=screen.map;
        shader.uniforms.uLeagueCentre=screen.centre;
        shader.vertexShader='attribute float leagueGloss; varying float vLeagueGloss;\n'+shader.vertexShader.replace(
          '#include <begin_vertex>','#include <begin_vertex>\n vLeagueGloss=leagueGloss;');
        shader.fragmentShader='uniform sampler2D uLeagueScreen; uniform vec3 uLeagueCentre; varying float vLeagueGloss;\n'+shader.fragmentShader
          .replace('#include <roughnessmap_fragment>','#include <roughnessmap_fragment>\n roughnessFactor=mix(.96,.64,vLeagueGloss);');
      }
      if(reliefDetail){
        shader.uniforms.uFieldNormal={value:finish.normal};
        shader.fragmentShader='uniform sampler2D uFieldNormal;\n'+shader.fragmentShader
          .replace('#include <normal_fragment_maps>','#include <normal_fragment_maps>\n'+surfaceDetail(kind));
      }
      shader.uniforms.uCastMatrix=castMatrix;
      shader.uniforms.uCasterMotion={value:motion};
      shader.uniforms.uCasterMoving=moving;
      shader.fragmentShader=shader.fragmentShader.replace('#include <shadowmap_pars_fragment>',
        '#include <shadowmap_pars_fragment>\n'+penumbra(net,!!axes,span));
      if(axes)shader.fragmentShader=shader.fragmentShader.replace('#include <lights_physical_pars_fragment>',fieldDirect);
      // The upper decks screen reflected light from the stands. Leave the
      // shadow-mapped key, paint and the local lamps at their own intensities.
      shader.fragmentShader=shader.fragmentShader.replace('#include <aomap_fragment>',`
        ${kind==='powder'||leagueBake?'':'#include <aomap_fragment>'}
        reflectedLight.indirectDiffuse*=.58;
        ${reliefDetail?'reflectedLight.indirectDiffuse*=poreVisibility; reflectedLight.indirectSpecular*=poreVisibility;':''}
        ${kind==='rubber'?`
          reflectedLight.directSpecular*=.28;
          reflectedLight.indirectSpecular*=.24;
        `:''}
      `);
      if(finals)shader.fragmentShader=shader.fragmentShader.replace('#include <lights_fragment_begin>',activeLights);
      shader.fragmentShader=common+
        shader.fragmentShader.replace('#include <opaque_fragment>',floorBanks+bounce(!!axes,leagueBake,reflections)+'\n#include <opaque_fragment>');
    };
  }
  return {update,bind,vehicles,casters,castMatrix,screen,axles,plates,windows,strips,capacity:span,cues,grain,atlas:{value:null as THREE.Texture|null}};
}

// The two base lights and both overhead fills have finite reach. Three
// already computes the exact cutoff. A zero irradiance adds neither
// Lambert diffuse nor GGX specular on these standard field surfaces.
const fieldDirect=/* glsl */`
  #include <lights_physical_pars_fragment>
  void courtDirect(IncidentLight light, vec3 p, vec3 n, vec3 eye, vec3 coat,
                   PhysicalMaterial surface, inout ReflectedLight energy) {
    if(light.visible && dot(n,light.direction)>0.)
      RE_Direct_Physical(light,p,n,eye,coat,surface,energy);
  }
  #undef RE_Direct
  #define RE_Direct courtDirect
`;

// Compare each texel against the receiver plane at its centre. Reusing the
// centre depth across a steep wall makes the wall stripe its own shadow.
const keyNear=12,keyFar=39;
// Intersect the key ray with the two up-light net planes. Their 300 mm
// pitch, 12 mm wire and 15 mm depth come from PerimeterAndApron. Integrate
// subpixel strands and widen the penumbra with distance from the wire.
const netShadow=/* glsl */`
  float wireTransmission(vec2 at,vec2 pixel,vec2 slope,float rise){
    vec2 halfWire=.006+.0075*slope;
    vec2 filterWidth=max(.5*pixel,(.002+.007*rise)*sqrt(1.+slope*slope));
    vec2 extent=max(halfWire,filterWidth);
    vec2 edge=min(halfWire,filterWidth);
    vec2 d=abs(mod(at+.15,.3)-.15);
    vec2 opaque=(halfWire/extent)*(1.-smoothstep(extent-edge,extent+edge,d));
    opaque=mix(opaque,halfWire/.15,smoothstep(vec2(.10),vec2(.26),pixel));
    return (1.-opaque.x)*(1.-opaque.y);
  }
  float netTransmission(vec3 q){
    vec2 sideSlope=vec2(4.5,23.)/12.,endSlope=vec2(12.,23.)/4.5;
    vec2 side=q.xy+sideSlope*(q.z+7.56);
    vec2 end=q.zy+vec2(-1.,1.)*endSlope*(14.06-q.x);
    vec2 sidePixel=fwidth(side),endPixel=fwidth(end);
    if(q.z>=-7.56&&abs(side.x)<=14.&&side.y>=0.&&side.y<=2.4)
      return wireTransmission(side+vec2(14.,0.),sidePixel,sideSlope,side.y-q.y);
    if(q.x<=14.06&&abs(end.x)>=1.305&&abs(end.x)<=7.5&&end.y>=0.&&end.y<=2.4)
      return wireTransmission(end,endPixel,endSlope,end.y-q.y);
    return 1.;
  }
`;
const penumbra=(net:boolean,axes:boolean,span:number)=>/* glsl */`
#if defined(USE_SHADOWMAP) && NUM_DIR_LIGHT_SHADOWS > 0 && (defined(SHADOWMAP_TYPE_PCF_SOFT) || defined(SHADOWMAP_TYPE_PCF))
  ${net?netShadow:''}
  uniform mat4 uCastMatrix;
  uniform vec4 uCasterMotion[${span}];
  uniform bool uCasterMoving;
  // Inverse motion in the receiver plane, using the same spatial bins as
  // tyre contact. Keep the nearest chassis in a crowd, including stationary
  // neighbours. Fade outside its footprint so the rest of the map stays put.
  vec2 casterOffset(){
    ivec2 tile=ivec2(clamp(floor(vFieldPoint.xz+vec2(16.,8.)),vec2(0.),vec2(31.,15.)));
    float best=1.;
    vec2 shift=vec2(0.);
    ${axes?`
    highp int mask=uGroundAxes[tile.x>>2][tile.x&3] & uGroundAxes[8+(tile.y>>2)][tile.y&3];
    for(;mask!=0;mask&=mask-1){
      highp int i=(floatBitsToInt(float(mask & -mask))>>23)-127;
      vec3 hub=uGroundData[9*i].xyz;
    `:`
    int count=(uGroundTiles[tile.y] & (1 << tile.x))!=0 ? uGroundCount : 0;
    for(int i=0;i<count;i++){
      vec3 hub=uGroundCentre[i].xyz;
    `}
      vec3 d=vFieldPoint-hub;
      if(d.y>.12||d.y< -1.5)continue;
      vec2 local=d.xz+(d.y-.22)*vec2(-4.5,12.)/23.;
      float rr=dot(local,local);
      if(rr>=best)continue;
      best=rr;
      vec4 m=uCasterMotion[i];
      shift=m.xy+local*m.z+vec2(-local.y,local.x)*m.w;
    }
    return shift*(1.-smoothstep(.36,1.,best));
  }
  float courtShadow(sampler2D depths,vec2 size,float intensity,float bias,float radius,vec4 coord){
    vec3 p=coord.xyz/coord.w;
    vec3 plane=cross(dFdx(p),dFdy(p));
    vec3 surface=cross(dFdx(vFieldPoint),dFdy(vFieldPoint));
    ${net?'float transmission=netTransmission(vFieldPoint);':''}
    if(any(lessThan(p,vec3(0.)))||any(greaterThan(p,vec3(1.))))return 1.;
    // Back-facing receivers get no direct key light. Their projection
    // reverses at grazing incidence, where the slope would be singular.
    if(plane.z<=0.)return 1.-intensity;
    vec2 slope=-plane.xy/(plane.z*size);
    if(uCasterMoving&&surface.y>0.&&2.*surface.y*surface.y>dot(surface,surface)){
      vec2 correction=casterOffset();
      vec2 uv=uCastMatrix[0].xy*correction.x+uCastMatrix[2].xy*correction.y;
      // Re-evaluate depth on the receiving plane, including sloping ramps.
      p.xy+=uv;
      p.z+=dot(slope,uv*size);
    }
    vec2 at=p.xy*size-.5;
    ivec2 base=ivec2(floor(at));
    // Opposite taps are complementary. Evaluate four smoothsteps for
    // the whole footprint instead of two per depth sample.
    vec2 f=fract(at);
    vec4 edge=smoothstep(vec4(0.),vec4(2.),vec4(1.-f,f));
    vec4 wx=vec4(edge.x,1.-edge.z,1.-edge.x,edge.z);
    vec4 wy=vec4(edge.y,1.-edge.w,1.-edge.y,edge.w);
    float occlusion=0.,total=0.;
    for(int y=-1;y<=2;y++)for(int x=-1;x<=2;x++){
      ivec2 tap=base+ivec2(x,y);
      vec2 delta=vec2(tap)-at;
      float depth=unpackRGBAToDepth(texelFetch(depths,clamp(tap,ivec2(0),ivec2(size)-1),0));
      // Only move the test towards the light. Extending the plane past
      // the wall base otherwise makes the floor shadow the wall in teeth.
      float gap=(p.z+bias+min(0.,dot(slope,delta))-depth)*${(keyFar-keyNear).toFixed(1)};
      // Both kernels fade to zero at the footprint edge. Raised casters
      // get the wider one without switching taps as the camera moves.
      float wide=wx[x+1]*wy[y+1];
      float weight=mix(wide*wide,wide,smoothstep(.09,.52,gap));
      occlusion+=weight*smoothstep(-.003,.003,gap);
      total+=weight;
    }
    return 1.-intensity*(1.-${net?'transmission*':''}(1.-occlusion/total));
  }
  #define getShadow courtShadow
#endif
`;
const fastRelief=/* glsl */`
uniform sampler2D uRelief;
uniform vec3 uReliefScale;
`;
const matteFloor=(baked:boolean)=>/* glsl */`
{
  vec3 n=inverseTransformDirection(normal,viewMatrix);
  float key=max(0.,dot(n,normalize(vec3(4.5,23.,-12.))));
  float fill=max(0.,dot(n,normalize(vec3(-3.,5.,9.))));
  vec2 uv=vFieldPoint.xz*uReliefScale.xz+.5;
  ${baked?'float shade=1.-.87*(1.-texture2D(aoMap,vAoMapUv).r);':`
  float rise=textureLod(uRelief,uv+n.xz*mix(.095,.20,sand)*uReliefScale.xz,2.4).r*uReliefScale.y-vFieldPoint.y;
  float shade=1.-mix(.52,.28,sand)*smoothstep(.012,mix(.10,.18,sand),rise);
  // Reuse the same height for the short contact band on the wall.
  float joint=(1.-smoothstep(.25,.78,abs(n.y)))*(1.-smoothstep(0.,.115,abs(rise)));
  shade*=1.-.34*sand*joint;
  #ifdef USE_AOMAP
    shade=mix(shade,1.,sand);
  #endif
  `}
  vec2 edge=smoothstep(vec2(.29,.31),vec2(.51,.52),abs(uv-.5));
  shade*=(1.-.19*edge.x)*(1.-.24*edge.y);
  reflectedLight.directDiffuse=diffuseColor.rgb*shade*(
    vec3(.22,.23,.26)+key*vec3(1.13,1.07,1.03)+fill*vec3(.21,.24,.29));
  // Replace the two bank fills omitted on low effects. Leave vertical
  // returns and the local lamp contributions below at their own levels.
  reflectedLight.directDiffuse*=1.+.38*uDriverView*max(0.,n.y);
}
`;
// Tiles per metre, shared by pigment, surface normals and pore visibility.
// Large-scale wear and the measured markings keep their own coordinates.
const grainTiles={rubber:1.08,aggregate:1.38,powder:1.44};

// South venue, wide and onboard views. Keep the CAD pigment boundaries.
// The unprinted mat and the slightly darker card surfaces share a warm
// neutral base. Soften the saturated ink, keeping team colours distinct.
const leagueMat=/* glsl */`
{
  vec3 face=diffuseColor.rgb;
  float peak=max(face.r,max(face.g,face.b));
  float base=min(face.r,min(face.g,face.b));
  float ink=smoothstep(.23,.34,peak-base);
  float panel=smoothstep(.11,.18,peak);
  vec3 mat=mix(face,vec3(.415,.406,.363),.78*panel);
  vec3 pigment=face*.61+vec3(.041,.047,.038);
  vec3 grain=texture2D(uGrain,vFieldPoint.xz*${grainTiles.rubber}).rgb-.5;
  float wear=texture2D(uGrain,vFieldPoint.zx*.153).b-.5;
  vec3 paint=mix(mat,pigment,ink);
  #ifdef CONTROL_MARKS
    // Filter the two edges of the printed stripe over one pixel. The
    // underlying floor supplies grain, shadows, reflections and lamp spill.
    vec2 footprint=max(fwidth(vFieldPoint.xz),vec2(.0001));
    for(int j=0;j<CONTROL_MARKS;j++){
      vec4 zone=uControlBounds[j];
      if(abs(vFieldPoint.y-zone.y)>.0005)continue;
      vec2 q=abs(vFieldPoint.xz-zone.xz);
      float width=q.x>q.y?footprint.x:footprint.y;
      float inset=zone.w-max(q.x,q.y);
      float coverage=clamp(.5+inset/width,0.,1.)-clamp(.5+(inset-.018)/width,0.,1.);
      paint=mix(paint,uControlPaint[j]*diffuse*.61+vec3(.041,.047,.038),coverage);
    }
  #endif
  diffuseColor.rgb=paint*(1.+dot(grain,vec3(.43,.24,.07))+.09*wear);
}
`;

// A saturated channel of lit ink can reach the LED bloom threshold even
// with zero emissive power. Roll off only highlights in linear display RGB.
// The asymptote .78 encodes to .896 sRGB, below the .906 coloured-light knee.
const paintExposure=/* glsl */`
{
  float paintPeak=max(gl_FragColor.r,max(gl_FragColor.g,gl_FragColor.b));
  if(paintPeak>.58){
    float excess=paintPeak-.58;
    gl_FragColor.rgb*=(.58+excess/(1.+5.*excess))/paintPeak;
  }
}
`;

// Rebalance the two neutral albedos without tinting paint or losing seams.
const rubber=(measured=false)=>/* glsl */`
  ${measured?'bool fieldInk=max(diffuseColor.r,diffuseColor.b)>.5;':''}
{
  vec3 albedo=diffuseColor.rgb;
  #ifdef USE_MAP
    // Smooth magnified JPEG grain. Keep anisotropic filtering in the distance.
    vec2 texels=vec2(textureSize(map,0));
    vec2 footprint=fwidth(vMapUv)*texels;
    float closeUp=1.-smoothstep(.55,1.65,max(footprint.x,footprint.y));
    if(closeUp>0.)albedo=mix(albedo,textureLod(map,vMapUv,1.).rgb,closeUp*.85);
  #endif
  float chroma=max(max(albedo.r,albedo.b),albedo.g)-min(min(albedo.r,albedo.b),albedo.g);
  float grey=(1.0-smoothstep(.018,.046,chroma))*(1.0-smoothstep(.19,.28,albedo.g))*smoothstep(.0,.018,albedo.g);
  float band=smoothstep(.051,.103,albedo.g);
  vec3 neutral=mix(vec3(.031,.032,.041),vec3(.125,.122,.131),band);
  vec3 tint=mix(vec3(.81,.89,1.21),vec3(.99,.98,1.10),band);
  vec3 grain=texture2D(uGrain,vFieldPoint.xz*${grainTiles.rubber}).rgb-.5;
  float wear=texture2D(uGrain,vFieldPoint.zx*.153).b-.5;
  diffuseColor.rgb=mix(albedo,mix(albedo*tint,neutral,.53),grey);
  if(uDriverView>0.){
    // The two rubber compounds read charcoal and pale grey on the feed.
    // Keep logos, markings, coloured paint and the darkest seams intact.
    vec3 mat=mix(vec3(.049,.052,.059),vec3(.221,.225,.225),band);
    float luma=dot(albedo,vec3(.213,.715,.072));
    mat*=clamp(.74+.26*luma/mix(.038,.125,band),.8,1.16);
    diffuseColor.rgb=mix(albedo,mat*(1.+.36*wear),grey);
  }
  // Keep the original rubber flecks and wear underneath the smoother ink.
  diffuseColor.rgb*=1.0+dot(grain,vec3(.86,.43,.12))+.13*wear;
  ${measured?`
    // White, red and blue have a peak linear channel above .6. Both
    // unprinted rubbers are below .13. Ink keeps the finer grain.
    float paintGrain=1.0+dot(grain,vec3(.15,.18,.08))+.08*wear;
    if(fieldInk)diffuseColor.rgb=albedo*paintGrain;
  `:''}
}
`;

// These CAD faces have no UVs. Project onto their dominant plane so
// vertical returns have the same grain size as horizontal faces.
const fieldPlane=/* glsl */`
  // At lens contact adjacent world positions round to the same float.
  // Take derivatives near the eye, then rotate the face back to world axes.
  vec3 face=abs(cross(dFdx(vViewPosition),dFdy(vViewPosition))*mat3(viewMatrix));
  vec2 st=face.y>max(face.x,face.z)?vFieldPoint.xz:(face.x>face.z?vFieldPoint.zy:vFieldPoint.xy);
`;
// Use the same dominant world plane and tile scale as the pigment. Project
// its slope onto the tangent plane so a ramp keeps its geometric normal.
function surfaceDetail(kind:Exclude<FieldSurface,'solid'>){
  const rubber=kind==='rubber',powder=kind==='powder';
  return /* glsl */`
  float poreVisibility;
  {
    vec3 n=inverseTransformDirection(normal,viewMatrix);
    vec3 a=abs(n);
    bool top=${rubber?'true':'a.y>max(a.x,a.z)'};
    vec2 st=top?vFieldPoint.xz:(a.x>a.z?vFieldPoint.zy:vFieldPoint.xy);
    vec2 uv=st*${grainTiles[kind]};
    vec4 relief=texture2D(uFieldNormal,uv);
    vec2 slope=(relief.xy*2.-1.)/max(.45,relief.z*2.-1.);
    vec3 bump=top?vec3(slope.x,0.,slope.y):(a.x>a.z?vec3(0.,slope.y,slope.x):vec3(slope,0.));
    float nearWeight=1.-smoothstep(.003,.016,length(fwidth(uv)));
    float strength=nearWeight*${rubber?'mix(.34,.10,smoothstep(.20,.50,max(diffuseColor.r,diffuseColor.b)))':powder?'mix(.08,.44,sand)':'.24'};
    n=normalize(n+strength*(bump-n*dot(n,bump)));
    normal=mat3(viewMatrix)*n;
    poreVisibility=1.-(1.-relief.a)*strength*2.;
  }
  `;
}
const kerb=/* glsl */`
{
  ${fieldPlane}
  vec3 grain=texture2D(uGrain,st*${grainTiles.aggregate}).rgb-.5;
  float aggregate=texture2D(uGrain,st.yx*.93).b-.5;
  diffuseColor.rgb*=1.0+dot(grain,vec3(.17,.28,.16))+.17*aggregate;
}
`;

// Step27_Powder also carries white inserts. The sand coating is encoded
// as linear UNORM8 RGB in the terrain, including after the static merge.
const powder=/* glsl */`
#if defined(USE_COLOR) || defined(USE_COLOR_ALPHA)
  float sand=all(equal(floor(vColor.rgb*255.+.5),vec3(147.,147.,116.)))?1.:0.;
  {
    ${fieldPlane}
    vec3 grain=texture2D(uGrain,st*${grainTiles.powder}).rgb-.5;
    float fleck=dot(grain,vec3(.24,.14,.018));
    diffuseColor.rgb*=mix(vec3(1.),vec3(1.10,1.025,.91)*(1.+fleck),sand);
    roughnessFactor=mix(roughnessFactor,.965+.045*grain.g,sand);
    metalnessFactor*=1.-sand;
    #ifdef USE_AOMAP
      // Shade the diffuse coating once. Live cast shadows and lamp spill
      // still follow the scene, including on the low-effects path.
      float cover=1.-texture2D(aoMap,vAoMapUv).r;
      diffuseColor.rgb*=1.-sand*min(.82,1.12*cover);
    #endif
  }
#else
  const float sand=0.;
#endif
`;

// Reflected rays hit the actual 5 x 9 overhead grid and live stage display.
// Broad lobes on the mat, sharper on the metal tunnel plates. No extra camera.
const leagueReflections=/* glsl */`
  {
    vec3 eye=normalize(cameraPosition-vFieldPoint);
    vec3 n=normalize(mix(surfaceNormal,inverseTransformDirection(normal,viewMatrix),.23));
    vec3 ray=reflect(-eye,n);
    float grazing=1.-clamp(dot(n,eye),0.,1.);
    float gloss=vLeagueGloss;
    float blur=mix(.132,.062,gloss);
    float strength=(.013+.055*gloss+.035*grazing*grazing)*visibility*visibility;
    // Test the reflected path at the two metal caps (#27487 and #29118).
    // The mat under a cap can see a lamp through an opening, never through
    // the plate. Fade the rim over the angular width of the reflection.
    if(vFieldPoint.y<.25&&ray.y>.015){
      vec2 atPlate=vFieldPoint.xz+ray.xz*((.26-vFieldPoint.y)/ray.y);
      vec2 edge=abs(atPlate-sign(atPlate.y)*vec2(2.5,3.46))-vec2(.175,.48);
      strength*=smoothstep(-.025,.025,max(edge.x,edge.y));
    }
    vec3 highlight=vec3(0.);
    if(ray.y>.08){
      float t=(8.88-vFieldPoint.y)/ray.y;
      vec2 hit=vFieldPoint.xz+ray.xz*t;
      vec2 pitch=vec2(6.,3.38);
      vec2 lamp=pitch*clamp(round(hit/pitch),vec2(-2.,-4.),vec2(2.,4.));
      vec2 size=vec2(.70,.23)+t*blur;
      vec2 d=(hit-lamp)/size;
      highlight=vec3(1.,.967,.9)*exp2(-2.*dot(d,d))*min(1.75,1.6/(size.x*size.y));
    }
    if(ray.z<-.1&&ray.y>0.){
      float t=(uLeagueCentre.z-vFieldPoint.z)/ray.z;
      vec2 uv=(vFieldPoint.xy+t*ray.xy-uLeagueCentre.xy)/vec2(6.64,3.735);
      vec2 border=vec2(.5)-abs(uv);
      vec2 fade=smoothstep(vec2(-.18),vec2(.18),border);
      // Coarse mips retain the screen's colour without reproducing digits.
      vec3 led=textureLod(uLeagueScreen,clamp(uv+.5,0.,1.),mix(8.,7.,gloss)).rgb;
      float rail=vFieldPoint.y+ray.y*((-4.-vFieldPoint.z)/ray.z);
      highlight+=led*fade.x*fade.y*.74*smoothstep(.34,.46,rail);
    }
    outgoingLight+=highlight*strength*(1.-.45*uHallCue.y);
  }
`;

const bounce=(axes:boolean,baked:boolean,reflections:boolean,simple=false)=>/* glsl */`
{
  float occlusion=0.0;
  vec3 spill=vec3(0.0);
  float tread=0.0;
  vec3 surfaceNormal=inverseTransformDirection(nonPerturbedNormal,viewMatrix);
  // Baked contact is applied before the dynamic wheel shadows and LED
  // spill. The tunnel floor, underside and cap have independent charts.
  ${simple?'':baked?`
    vec2 edge=smoothstep(vec2(.29,.31),vec2(.51,.52),abs(vFieldPoint.xz*uReliefScale.xz));
    float visibility=texture2D(aoMap,vAoMapUv).r;
    outgoingLight*=(.16+.84*visibility)*(1.-.13*edge.x)*(1.-.16*edge.y);
  `:'float visibility=1.; outgoingLight*=floorShade(vFieldPoint,surfaceNormal,sand);'}
  ${reflections?leagueReflections:''}
  ivec2 tile=ivec2(clamp(floor(vFieldPoint.xz+vec2(16.,8.)),vec2(0.),vec2(31.,15.)));
  ${axes?`
  highp int nearby=uGroundAxes[tile.x>>2][tile.x&3] & uGroundAxes[8+(tile.y>>2)][tile.y&3];
  // The isolated low bit is an exact power of two. Its float exponent
  // gives the chassis index, in the same ascending order, even for bit 30.
  for(;nearby!=0;nearby&=nearby-1){
    highp int i=(floatBitsToInt(float(nearby & -nearby))>>23)-127;
  `:`
  int count=(uGroundTiles[tile.y] & (1 << tile.x))!=0 ? uGroundCount : 0;
  for(int i=0;i<count;i++){
  `}
    vec4 lamp=${axes?'uGroundData[9*i]':'uGroundCentre[i]'};
    vec3 d=vFieldPoint-lamp.xyz;
    float rr=dot(d.xz,d.xz);
    if(rr>2.25 || abs(d.y)>1.5)continue;
    // Main light shadows already follow the moving CAD. Only the tyre
    // contacts block both the local LEDs and the light from the hall.
    if(uLightState[i].w>0. && rr<1. && surfaceNormal.y>0.){
      float chassisShade=0.;
      for(int j=0;j<2;j++){
        vec4 hubs=${axes?'uGroundData[9*i+3+j]':'uWheelPair[2*i+j]'};
        vec4 offset=d.xzxz-hubs;
        vec2 dy=vec2(d.y)-(j==0?uTreadY[i].xy:uTreadY[i].zw);
        vec2 gap=vec2(dot(offset.xy,offset.xy),dot(offset.zw,offset.zw))+dy*dy;
        float nearTyre=min(gap.x,gap.y);
        tread=max(tread,exp2(-680.*nearTyre)*surfaceNormal.y);
        occlusion=max(occlusion,exp2(-52.*nearTyre)*surfaceNormal.y);
        // Each axle shields the span from the underside to the tyre.
        // Follow folding, independent suspension and the local ground gap.
        vec2 len2=vec2(dot(hubs.xy,hubs.xy),dot(hubs.zw,hubs.zw));
        vec2 u=clamp(vec2(dot(d.xz,hubs.xy),dot(d.xz,hubs.zw))/max(len2,vec2(.0001)),.16,.88);
        vec4 arm=d.xzxz-hubs*u.xxyy;
        vec2 h2=vec2(dot(arm.xy,arm.xy),dot(arm.zw,arm.zw));
        vec2 shade=exp2(-62.*h2-136.*dy*dy);
        chassisShade+=dot(shade,1.-step(vec2(1.),len2));
      }
      occlusion=max(occlusion,(1.-exp2(-chassisShade))*surfaceNormal.y);
    }
    if(lamp.w==0.0)continue;
    float energy=0.;
    vec4 fi=${axes?'uGroundData[9*i+1]':'uReader[i]'};
    if(fi.w>0. && rr<1.44){
      vec4 mount=${axes?'uGroundData[9*i+2]':'uReaderOffset[i]'};
      vec3 origin=vec3(mount.x,fi.z,mount.y);
      vec3 local=d-origin;
      vec4 q=vec4(fi.xy,mount.zw);
      vec3 axisX=vec3(1.,0.,0.)+2.*vec3(-q.y*q.y-q.z*q.z,q.x*q.y+q.z*q.w,q.x*q.z-q.y*q.w);
      vec3 axisZ=vec3(0.,0.,1.)+2.*vec3(q.x*q.z+q.y*q.w,q.y*q.z-q.x*q.w,-q.x*q.x-q.y*q.y);
      vec3 down=cross(axisX,axisZ);
      // Nearest point on each facing 44 mm FI02 window. The bevel and
      // its optical centre follow bake_fi02, including the mounting tilt.
      for(int face=0;face<2;face++){
        vec3 side=face==0?axisX:axisZ;
        vec3 along=face==0?axisZ:axisX;
        side*=dot(local,side)<0.?-1.:1.;
        float extent=face==0?${reader.x}:${reader.z};
        vec3 window=side*(.955*extent)+along*clamp(dot(local,along),-.022,.022);
        vec3 ray=window-local;
        float r2=dot(ray,ray);
        vec3 unitRay=ray*inversesqrt(max(.00001,r2));
        float incidence=max(0.,dot(surfaceNormal,unitRay));
        vec3 facing=normalize(side+down*(.09*extent/${reader.h}));
        float beam=max(0.,-dot(facing,unitRay));
        float power=incidence*(.09+.91*beam)*.032/(.009+r2);
        if(power>.001)energy+=power${simple?'':'*lightPath(lamp.xyz+origin+window,vFieldPoint)'};
      }
      energy*=fi.w*(1.-smoothstep(.64,1.44,rr));
    }
    vec3 plateEnergy=vec3(0.);
    ${simple?'':'vec3 reflected=reflect(normalize(vFieldPoint-cameraPosition),surfaceNormal);'}
    for(int k=0;k<5;k++){
      vec4 source;
      highp int rgb;
      vec2 halfPair=vec2(0.);
      if(k==4){
        source=uHealthSource[i];
        rgb=int(source.w);
        source.w=rgb==0?0.:.54;
      }else{
        source=${axes?'uGroundData[9*i+5+k]':'uPlate[4*i+k]'};
        rgb=int(uPlateRGB[i][k]);
        vec4 pair=uStripHalf[2*i+(k>>1)];
        halfPair=(k&1)==0?pair.xy:pair.zw;
      }
      if(source.w==0.)continue;
      vec3 delta=source.xyz-d;
      if(dot(delta,delta)>2.25)continue;
      vec2 outward=vec2(halfPair.y,-halfPair.x);
      if(dot(outward,source.xz)<0.)outward=-outward;
      if(dot(outward,outward)<.000001)outward=source.xz;
      outward*=inversesqrt(max(.000001,dot(outward,outward)));
      float contribution=0.;
      // The two armour strips straddle the number. LI01 uses the centre
      // of its lit length. Low effects use one sample per pair.
      int samples=${simple?'1':'k==4?1:2'};
      for(int s=0;s<samples;s++){
        vec3 ray=delta;
        if(samples==2)ray.xz+=s==0?halfPair:-halfPair;
        float r2=dot(ray,ray);
        float incidence=max(0.,dot(surfaceNormal,ray));
        if(incidence<=0.)continue;
        float invR=inversesqrt(max(.00001,r2));
        float beam=.14+.86*max(0.,-dot(outward,ray.xz)*invR);
        float power=beam*incidence*invR*.062/(.022+r2);
        ${simple?'':`
        if(power<.0005)continue;
        power*=lightPath(vFieldPoint+ray,vFieldPoint);
        float spec=max(0.,dot(reflected,ray)*invR);
        float spec2=spec*spec;
        float spec8=spec2*spec2*spec2*spec2;
        power*=1.+spec8*(1.+1.6*spec8);
        `}
        contribution+=power;
      }
      vec3 tint=vec3((rgb>>16)&255,(rgb>>8)&255,rgb&255)/255.;
      plateEnergy+=tint*(contribution*source.w/float(samples));
    }
    float reach=1.-smoothstep(1.44,2.25,rr);
    spill+=reach*(energy*uLightState[i].rgb+plateEnergy);
  }
  // Indirect occlusion is broad near the wheels, with no chassis-radius
  // mask. Accumulate all machines before the common contact and ACES pass.
  outgoingLight*=1.-${simple?'.67':'.49'}*occlusion;
  outgoingLight+=spill*(.042+diffuseColor.rgb*.88);
  outgoingLight*=1.-.88*tread;
}
`;


const redGel=new THREE.Color('#ff2049'),blueGel=new THREE.Color('#2250ff');
const overheadTint=new THREE.Color('#e8edff'),matTint=new THREE.Color('#af9e97');
const cameraWhite=new THREE.Color('#f8faff'),greyMat=new THREE.Color('#afb0b8');
function bankLight(lamp:THREE.PointLight|null,show:number,side:number,accent:number,gel:THREE.Color,level:number){
  if(!lamp)return;
  const left=lamp.position.x<0;
  const focus=show*(side===0 ? .68 : left===(side<0) ? 1 : .38);
  lamp.intensity=86*(1+.6*focus+.1*accent);
  lamp.color.setRGB(.85,.89,1).lerp(left?redGel:blueGel,focus).lerp(gel,level);
}

export function CourtLighting({league=false,season,feed,cues,segment,finishStart,castMatrix}:{league?:boolean;season:Season;feed:MutableRefObject<RenderFeed>;castMatrix?:{value:THREE.Matrix4};
  cues:HallCues;segment?:IntroSegment;finishStart?:number}){
  const {gl,scene}=useThree();
  const simple=options.effects==='low';
  const key=useRef<THREE.DirectionalLight>(null),fill=useRef<THREE.DirectionalLight>(null);
  const ambient=useRef<THREE.HemisphereLight>(null);
  const red=useRef<THREE.PointLight>(null),blue=useRef<THREE.PointLight>(null);
  const gel=useMemo(()=>new THREE.Color(),[]);
  const motion=useMemo(()=>window.matchMedia('(prefers-reduced-motion: reduce)'),[]);
  useFrame(()=>{
    const {frame,prematch,previous}=feed.current;
    if(!frame)return;
    // Follow the same interpolated playhead as the robots while gates close.
    const drawTime=!league&&!prematch&&frame.time<1.1&&previous
      ?THREE.MathUtils.lerp(previous.time,frame.time,liveAlpha(feed.current)):frame.time;
    setHallCues(cues,frame,prematch,segment,motion.matches,
      finishStart===undefined?Infinity:(performance.now()-finishStart)/1000,drawTime);
    const {y:show,z:side,w:accent}=cues.uHallCue.value;
    const wash=cues.uFinalWash.value,driver=cues.uDriverView.value;
    gel.setRGB(wash.x,wash.y,wash.z);
    if(ambient.current){
      // The mat and stands return a little of the show light into the
      // unlit sides of the machines. Keep referee emissions independent.
      ambient.current.color.copy(driver?cameraWhite:overheadTint).lerp(gel,.32*wash.w);
      ambient.current.groundColor.copy(driver?greyMat:matTint).lerp(gel,.54*wash.w);
      ambient.current.intensity=(simple?1.35:.35)*(1-.24*show+.08*accent);
      if(!simple)scene.environmentIntensity=.52*(1.-.18*show+.08*accent);
    }
    if(key.current){
      if(castMatrix)castMatrix.value=key.current.shadow.matrix;
      key.current.intensity=(driver?4.05:league?3.55*.94:3.55)*(1-.29*show+.045*accent);
      if(driver)key.current.color.setRGB(.99,1,1);
      else if(league)key.current.color.setRGB(.94,.96,1);
      else key.current.color.setRGB(.81,.855,1);
      key.current.color.lerp(gel,.86*wash.w);
    }
    if(fill.current){
      fill.current.intensity=(simple?1.1:league&&!driver?.66:.43)*(1+.17*show);
      if(driver)fill.current.color.setRGB(.84,.9,1);
      else fill.current.color.setRGB(.65,.76,1);
      fill.current.color.lerp(gel,.8*wash.w);
    }
    bankLight(red.current,show,side,accent,gel,wash.w);
    bankLight(blue.current,show,side,accent,gel,wash.w);
  },.1); // Read the lens selected by Director before rendering the hall.
  useLayoutEffect(()=>{
    if(simple)return;
    const previous=scene.environment,intensity=scene.environmentIntensity;
    let target=hallReflections(gl);
    scene.environment=target.texture;scene.environmentIntensity=.52;
    const restore=()=>{
      target.dispose();target=hallReflections(gl);
      scene.environment=target.texture;gl.shadowMap.needsUpdate=true;
    };
    gl.domElement.addEventListener('webglcontextrestored',restore);
    return ()=>{
      gl.domElement.removeEventListener('webglcontextrestored',restore);
      scene.environment=previous;scene.environmentIntensity=intensity;target.dispose();
    };
  },[gl,scene,simple]);
  // A rear key throws the gantry shadow towards the broadcast camera.
  // The slight diagonal needs extra vertical coverage at the far corners.
  // Keep the same shadow texture on camera changes.
  // Cover the 12.6 x 8.6 m field projected along the key, including
  // raised robots. Keep the mobile texture budget and update cadence.
  const halfWidth=league?8:16,halfHeight=league?6.5:11;
  const high=season==='2027'&&options.quality==='high';
  const width=options.quality==='performance'?1024:touch?(high?2048:1536):league?(high?3072:2048):(high?4096:2560);
  return <>
    <hemisphereLight ref={ambient} args={['#e8edff','#af9e97',simple?1.35:.35]}/>
    <directionalLight ref={key} key={width+'-'+league} color="#e8edff" position={[4.5,23,-12]} intensity={3.55}
      castShadow={!simple} shadow-mapSize={[width,width*5/8]} shadow-camera-near={keyNear} shadow-camera-far={keyFar}
      shadow-camera-left={-halfWidth} shadow-camera-right={halfWidth} shadow-camera-top={halfHeight} shadow-camera-bottom={-halfHeight}
      shadow-bias={league?-.00017:-.00034} shadow-normalBias={league?.007:.016} shadow-radius={1.8}/>
    <directionalLight ref={fill} position={[-3,5,9]} color="#d9e4ff" intensity={simple?1.1:.43}/>
    {/* Short throw keeps the two side fills off the centre of the raised deck. */}
    {!simple&&[-9,9].map(x=><pointLight ref={x<0?red:blue} key={x} position={[x,7,1.6]} color="#edf2ff" intensity={86} distance={13} decay={2}/>)}
  </>;
}

// Pose once, then project each continuous lens separately in every camera.
// Mounts with disabled layers still drive the side-plate and hardware batches.
export function ArmourHalos({lighting,feed}:{lighting:ReturnType<typeof fieldLighting>;feed:MutableRefObject<RenderFeed>}){
  const {scene}=useThree();
  const data=useMemo(()=>({
    // Four plate pairs, LI01 main + auxiliaries, four FI02 windows and
    // both faces of up to two heat displays per robot.
    batch:stripBatch(lighting.capacity*(8+3+4+4),lighting.cues.uDriverView,lighting.vehicles.emit),
    pending:false
  }),[lighting]);
  useLayoutEffect(()=>()=>{data.batch.dispose();},[data]);
  useFrame(()=>{data.pending=true;},.4);
  useLayoutEffect(()=>{
    const previous=scene.onBeforeRender;
    const overheat=new THREE.Color(1,.045,.38);
    const a=new THREE.Vector3(),b=new THREE.Vector3(),half=new THREE.Vector3();
    const {batch}=data;
    scene.onBeforeRender=function(...args){
      previous.apply(this,args);
      if(!data.pending)return;
      data.pending=false;
      lighting.update(feed.current,args[0].shadowMap.needsUpdate||args[0].shadowMap.autoUpdate);
      for(const [id,strips] of lighting.strips){
        lighting.vehicles.select(id);
        strips.draw(batch);
        // Matrix panels replace the original window meshes. The opaque
        // lens and the other robots must use the same per-face blackout.
        for(const plate of strips.plates){
          if(!plate?.userData.syncMatrixLamp)continue;
          const m=livePlate(plate);
          if(m)lighting.vehicles.panel(plate.matrixWorld,m);
        }
      }
      // SM01/SM11 keep the real dot grid. Only a faint diffusion layer
      // spans the lit columns, never the grey cells or the opposite face.
      for(const [id,state] of lighting.windows)for(const mesh of state.windows){
        lighting.vehicles.select(id);
        const detector=state.detectorGrid(mesh);
        if(!detector)continue;
        const m=livePlate(mesh);
        if(!m)continue;
        const {grid,pitch}=detector,level=state.display?.value??0;
        const count=Math.round(Math.min(1,level)*grid.z);
        if(!count)continue;
        const box=mesh.geometry.boundingBox!;
        const x=(grid.x-grid.z*pitch*.5)*.001;
        const y=grid.y*.001;
        for(const side of [-1,1]){
          const z=side>0?box.max.z+.0005:box.min.z-.0005;
          batch.add(mesh.matrixWorld,a.set(x,y,z),b.set(x+count*pitch*.001,y,z),
            half.set(0,side*grid.w*.0015,0),level===2?overheat:m.emissive,
            Math.min(.22,.13*m.emissiveIntensity)*Math.min(1,count/3));
        }
      }
      batch.commit();
    };
    return ()=>{scene.onBeforeRender=previous;};
  },[scene,lighting,feed,data]);
  return <primitive object={data.batch.mesh}/>;
}
