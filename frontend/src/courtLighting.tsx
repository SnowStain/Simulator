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
  const grain={value:null as THREE.Texture|null};
  const screen={map:{value:null as THREE.Texture|null},centre:{value:new THREE.Vector3()}};
  const span=Math.max(1,capacity),centres=Array.from({length:span},()=>new THREE.Vector4());
  const active={value:0},point=new THREE.Vector3(),centre=new THREE.Vector3();
  const strips=new Map<string,ReturnType<typeof robotStrips>>();
  const windows=new Map<string,ReturnType<typeof import('./teamMaterials').chassisLighting>>();
  const plates=new Map<string,THREE.Mesh[]>();
  const axles=new Map<string,THREE.Object3D[]>();
  const tyres=Array.from({length:span*2},()=>new THREE.Vector4());
  const sources=Array.from({length:span*4},()=>new THREE.Vector4());
  const offsets=Array.from({length:span},()=>new THREE.Vector2());
  const readers=Array.from({length:span},()=>new THREE.Vector4());
  const power=new Float32Array(span);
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
  const column=(x:number)=>Math.max(0,Math.min(31,Math.floor(x+16)));
  const row=(z:number)=>Math.max(0,Math.min(15,Math.floor(z+8)));
  function update(feed:RenderFeed){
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
      const readerLight=lens&&livePlate(lens)?readerPower(r,f.time):0;
      const grounded=r.grounded!==false;
      if(!grounded&&(!r.alive||(!readerLight&&!mounts?.length&&!level)))continue;
      robotWorld(feed,r,alpha,point);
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
      if(lens&&readerLight){
        const c=(lens.material as THREE.MeshStandardMaterial).emissive;
        state.set(c.r,c.g,c.b,state.w);
      }
      if(simple){
        // One footprint per active chassis. Keep the actual FI02 pulse
        // and lit plate states, without uploading a matrix for each lamp.
        const i=active.value++;
        state.x*=.62*readerLight;state.y*=.62*readerLight;state.z*=.62*readerLight;
        let lit=0;
        if(r.alive&&mounts?.length){
          for(let k=0;k<mounts.length;k++){
            if((off&(1<<k))||!mounts[k])continue;
            const m=livePlate(mounts[k]);
            if(!m)continue;
            const c=m.emissive,w=.38/mounts.length;
            state.x+=c.r*w;state.y+=c.g*w;state.z+=c.b*w;
            lit++;
          }
          lit/=mounts.length;
        }
        power[i]=.62*readerLight+.38*lit;
        if(health.w){
          state.x+=.12*healthTint.r;state.y+=.12*healthTint.g;state.z+=.12*healthTint.b;
          power[i]+=.12;
        }
        if(power[i]>0){state.x/=power[i];state.y/=power[i];state.z/=power[i];}
        centres[i].set(point.x,h,point.z,r.radius*(r.team==='red'?1:-1));
        continue;
      }
      const wheels=axles.get(r.id);
      for(let pair=0;pair<2;pair++){
        const t=tyres[2*active.value+pair].set(99,99,99,99);
        if(!wheels)continue;
        for(let k=0;k<2;k++){
          const wheel=wheels[2*pair+k];
          if(!wheel)continue;
          centre.setFromMatrixPosition(wheel.matrixWorld);
          t.setComponent(2*k,centre.x-point.x);
          t.setComponent(2*k+1,centre.z-point.z);
        }
      }
      const fi=readers[active.value];
      fi.set(1,0,0,0);
      if(lens&&readerLight){
        const matrix=lens.matrixWorld;
        centre.setFromMatrixPosition(matrix);
        const e=matrix.elements;
        offsets[active.value].set(centre.x-point.x,centre.z-point.z);
        fi.set(e[0],e[2],centre.y-h,readerLight);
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
        if(pair?.mesh===plate)centre.copy(pair.point).applyMatrix4(plate.matrixWorld);
        else centre.setFromMatrixPosition(plate.matrixWorld);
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
  function bind(m:THREE.MeshStandardMaterial,finish:{relief:FieldRelief;grain:THREE.Texture;normal?:THREE.Texture;stepFloor?:boolean;league?:boolean},kind:FieldSurface,net=false){
    const measured=kind==='rubber'&&finish.stepFloor;
    const leagueBake=!!m.aoMap&&!!finish.league;
    const reflections=!!finish.league&&!simple;
    const reliefDetail=!simple&&finish.normal&&kind!=='solid';
    grain.value=finish.grain;
    const finals=!!axes&&!finish.league;
    m.customProgramCacheKey=()=>'field-light-'+span+'-'+kind+(leagueBake?'-league-ao':'')+(reflections?'-league-light':'')+(simple?'-contact':'')+(measured?'-step-print':'')+(reliefDetail?'-normal':'')+(finals?'-active-lights':'')+(net?'-net':'');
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
      if(axes){
        shader.uniforms.uGroundAxes={value:axes};
        shader.uniforms.uGroundData=groundData;
      }else{
        shader.uniforms.uGroundTiles={value:rows};
        shader.uniforms.uGroundCount=active;
        shader.uniforms.uGroundCentre={value:centres};
      }
      const varying='varying vec3 vFieldPoint;\n';
      shader.vertexShader=varying+shader.vertexShader.replace('#include <project_vertex>',
        '#include <project_vertex>\nvFieldPoint=(modelMatrix*vec4(transformed,1.0)).xyz;');
      shader.uniforms.uLightState={value:lightState};
      if(!simple){
        shader.uniforms.uPlateRGB={value:plateRGB};
        shader.uniforms.uHealthSource={value:healthSource};
      }
      const common=varying+'uniform highp vec4 uLightState['+span+'];\n'+
        (simple?'':'uniform highp vec4 uPlateRGB['+span+'],uHealthSource['+span+'];\n')+(axes?
        'uniform highp ivec4 uGroundAxes[12];\nuniform vec4 uGroundData['+(span*9)+'];\n':
        'uniform int uGroundTiles[16];\nuniform int uGroundCount;\nuniform vec4 uGroundCentre['+span+'];\n');
      if(simple){
        // The matte playing surface needs no specular BRDF. Keep the atlas,
        // paint and grain, and use the same two world-space lights as the rigs.
        shader.uniforms.uGroundPower={value:power};
        shader.fragmentShader=common+'uniform float uGroundPower['+span+'];\n'+shader.fragmentShader
          .replace('#include <lights_physical_fragment>',matteFloor(leagueBake))
          .replace('#include <lights_fragment_begin>','')
          .replace('#include <lights_fragment_maps>','')
          .replace('#include <lights_fragment_end>','')
          .replace('#include <aomap_fragment>','')
          .replace('#include <opaque_fragment>',floorBanks+contact+'\n#include <opaque_fragment>');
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
      shader.fragmentShader=shader.fragmentShader.replace('#include <shadowmap_pars_fragment>',
        '#include <shadowmap_pars_fragment>\n'+penumbra(net));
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
      if(!axes){
        shader.uniforms.uWheelPair={value:tyres};
        shader.uniforms.uReaderOffset={value:offsets};
        shader.uniforms.uReader={value:readers};
        shader.uniforms.uPlate={value:sources};
        shader.fragmentShader='uniform vec2 uReaderOffset['+span+'];\nuniform vec4 uReader['+span+'];\n'+
          'uniform vec4 uPlate['+(4*span)+'];\nuniform vec4 uWheelPair['+(2*span)+'];\n'+shader.fragmentShader;
      }
      if(finals)shader.fragmentShader=shader.fragmentShader.replace('#include <lights_fragment_begin>',activeLights);
      shader.fragmentShader=common+
        shader.fragmentShader.replace('#include <opaque_fragment>',floorBanks+bounce(!!axes,leagueBake,reflections)+'\n#include <opaque_fragment>');
    };
  }
  return {update,bind,screen,axles,plates,windows,strips,capacity:span,cues,grain,atlas:{value:null as THREE.Texture|null}};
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
const penumbra=(net:boolean)=>/* glsl */`
#if defined(USE_SHADOWMAP) && NUM_DIR_LIGHT_SHADOWS > 0 && (defined(SHADOWMAP_TYPE_PCF_SOFT) || defined(SHADOWMAP_TYPE_PCF))
  ${net?netShadow:''}
  float courtShadow(sampler2D depths,vec2 size,float intensity,float bias,float radius,vec4 coord){
    vec3 p=coord.xyz/coord.w;
    vec3 plane=cross(dFdx(p),dFdy(p));
    ${net?'float transmission=netTransmission(vFieldPoint);':''}
    if(any(lessThan(p,vec3(0.)))||any(greaterThan(p,vec3(1.))))return 1.;
    // Back-facing receivers get no direct key light. Their projection
    // reverses at grazing incidence, where the slope would be singular.
    if(plane.z<=0.)return 1.-intensity;
    vec2 slope=-plane.xy/(plane.z*size);
    vec2 at=p.xy*size-.5;
    ivec2 base=ivec2(floor(at));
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
      vec2 w=1.-smoothstep(vec2(0.),vec2(2.),abs(delta));
      float wide=w.x*w.y;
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
const contact=/* glsl */`
{
  ivec2 tile=ivec2(clamp(floor(vFieldPoint.xz+vec2(16.,8.)),vec2(0.),vec2(31.,15.)));
  if((uGroundTiles[tile.y] & (1 << tile.x))!=0){
    float shadow=0.;
    vec3 spill=vec3(0.);
    for(int i=0;i<uGroundCount;i++){
      vec4 source=uGroundCentre[i];
      vec3 d=vFieldPoint-source.xyz;
      float rr=dot(d.xz,d.xz);
      if(rr>2.25 || abs(d.y)>.95)continue;
      float level=uLightState[i].w*(1.-smoothstep(.035,.16,abs(d.y)));
      float r2=rr/max(.025,source.w*source.w);
      shadow=max(shadow,(1.-smoothstep(.16,1.55,r2))*level);
      float pool=(1.-smoothstep(.4,4.8,r2))*smoothstep(.05,.75,r2)*exp2(-9.*d.y*d.y)
        *(1.-smoothstep(1.44,2.25,rr));
      spill+=uGroundPower[i]*pool*uLightState[i].rgb*.16;
    }
    outgoingLight=outgoingLight*(1.-.84*shadow)+spill;
  }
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
  diffuseColor.rgb=mix(mat,pigment,ink)*(1.+dot(grain,vec3(.43,.24,.07))+.09*wear);
}
`;

// Rebalance the two neutral albedos without tinting paint or losing seams.
const rubber=(measured=false)=>/* glsl */`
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
    if(max(albedo.r,albedo.b)>.5)diffuseColor.rgb=albedo*paintGrain;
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

const bounce=(axes:boolean,baked:boolean,reflections:boolean)=>/* glsl */`
{
  float contact=0.0;
  vec3 spill=vec3(0.0);
  float tread=0.0;
  vec3 surfaceNormal=inverseTransformDirection(nonPerturbedNormal,viewMatrix);
  // Baked contact is applied before the dynamic wheel shadows and LED
  // spill. The tunnel floor, underside and cap have independent charts.
  ${baked?`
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
    float radius=lamp.w==0.0?.32:abs(lamp.w);
    float r2=rr/(radius*radius);
    contact=max(contact,uLightState[i].w*(1.0-smoothstep(.16,1.4,r2))*(1.0-smoothstep(.04,.17,abs(d.y))));
    if(uLightState[i].w>0. && r2<1.9 && abs(d.y)<.12){
      for(int j=0;j<2;j++){
        vec4 offset=d.xzxz-${axes?'uGroundData[9*i+3+j]':'uWheelPair[2*i+j]'};
        float gap=min(dot(offset.xy,offset.xy),dot(offset.zw,offset.zw));
        tread=max(tread,exp2(-440.0*gap));
      }
    }
    if(lamp.w==0.0)continue;
    float energy=0.0;
    vec4 fi=${axes?'uGroundData[9*i+1]':'uReader[i]'};
    // Fold the receiver into FI02's local quadrant. Two finite line
    // segments are the nearest pair of the four recessed side diffusers.
    if(fi.w>0.0 && rr<1.44){
      vec2 readerOffset=${axes?'uGroundData[9*i+2].xy':'uReaderOffset[i]'};
      vec2 local=d.xz-readerOffset;
      vec2 q=abs(vec2(dot(local,fi.xy),dot(local,vec2(-fi.y,fi.x))));
      vec2 gap=q-vec2(${reader.x},${reader.z});
      vec2 off=max(q.yx-.022,vec2(0.));
      vec2 dist2=gap*gap+off*off;
      vec2 beam=.16+.84*smoothstep(vec2(-.055),vec2(.04),gap);
      vec3 ray=vec3(-local.x,fi.z-d.y,-local.y);
      float incidence=max(0.,dot(surfaceNormal,ray)/max(length(ray),.0001));
      float height=ray.y-.062;
      float falloff=exp2(-19.*height*height)*smoothstep(.0,.034,ray.y);
      float power=dot(beam,exp2(-dist2*25.))*fi.w*falloff*(.32+incidence);
      if(power>.002)energy=power*2.25*lightPath(lamp.xyz+vec3(readerOffset.x,fi.z,readerOffset.y),vFieldPoint);
    }
    vec3 plateEnergy=vec3(0.);
    {
      vec3 reflected=reflect(normalize(vFieldPoint-cameraPosition),surfaceNormal);
      for(int k=0;k<5;k++){
        vec4 source;
        highp int rgb;
        if(k==4){
          source=uHealthSource[i];
          rgb=int(source.w);
          source.w=rgb==0?0.:.54;
        }else{
          source=${axes?'uGroundData[9*i+5+k]':'uPlate[4*i+k]'};
          rgb=int(uPlateRGB[i][k]);
        }
        if(source.w==0.)continue;
        vec3 ray=source.xyz-d;
        float incidence=max(0.0,dot(surfaceNormal,ray));
        float dist2=dot(ray,ray);
        if(incidence<=0. || dist2>2.25)continue;
        // Diffuse light also reaches the rubber between the wheels.
        float beam=.72+.28*smoothstep(-.07,.033,-dot(ray.xz,source.xz));
        float contribution=source.w*beam*incidence*exp2(-5.2*dist2)/(.04+dist2);
        if(contribution<.0001)continue;
        contribution*=lightPath(lamp.xyz+source.xyz,vFieldPoint);
        // Broad brushed reflection along the view ray, bounded at the lens.
        float spec=max(0.,dot(reflected,ray))*inversesqrt(max(.0001,dist2));
        float spec2=spec*spec;
        float spec4=spec2*spec2;
        // The photographed blue reflection has a longer, coloured shoulder
        // outside the tyre shadow. Keep that energy directional.
        contribution*=1.+spec4*(1.45+1.95*spec4);
        vec3 tint=vec3((rgb>>16)&255,(rgb>>8)&255,rgb&255)/255.;
        plateEnergy+=contribution*tint;
      }
    }
    // Sum the incident radiance in linear space before contact and tone mapping.
    float reach=1.-smoothstep(1.44,2.25,rr);
    spill+=reach*(energy*uLightState[i].rgb+.32*plateEnergy)*vec3(.51,.44,.68);
  }
  outgoingLight*=(1.0-.78*contact)*(1.0-.94*tread);
  // Wheels and the chassis interrupt the spill directly under the machine.
  outgoingLight+=spill*(.11+diffuseColor.rgb*1.18)*(1.0-.91*tread)*(1.0-.42*contact);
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

export function CourtLighting({league=false,season,feed,cues,segment,finishStart}:{league?:boolean;season:Season;feed:MutableRefObject<RenderFeed>;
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
      key.current.intensity=(driver?4.05:3.55)*(league?.94:1)*(1-.29*show+.045*accent);
      if(driver)key.current.color.setRGB(.99,1,1);
      else if(league)key.current.color.setRGB(.94,.96,1);
      else key.current.color.setRGB(.81,.855,1);
      key.current.color.lerp(gel,.86*wash.w);
    }
    if(fill.current){
      fill.current.intensity=(simple?1.1:league?.66:.43)*(1+.17*show);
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
export function ArmourHalos({lighting,feed,driver=lighting.cues.uDriverView}:{lighting:ReturnType<typeof fieldLighting>;feed:MutableRefObject<RenderFeed>;driver?:{value:number}}){
  const {scene}=useThree();
  const data=useMemo(()=>({
    // Four plate pairs, LI01 main + auxiliaries, four FI02 windows and
    // both faces of up to two heat displays per robot.
    batch:stripBatch(lighting.capacity*(8+3+4+4),driver),
    pending:false
  }),[lighting,driver]);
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
      lighting.update(feed.current);
      for(const strips of lighting.strips.values())strips.draw(batch);
      // SM01/SM11 keep the real dot grid. Only a faint diffusion layer
      // spans the lit columns, never the grey cells or the opposite face.
      for(const state of lighting.windows.values())for(const mesh of state.windows){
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
