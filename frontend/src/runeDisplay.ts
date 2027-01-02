import * as THREE from 'three';
import {mergeGeometries} from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import {rigidSurface} from './matchBatches';
import {runeActive,runeArmLight,runeProgress,type RuneLightState} from './runeLights';

// RMUC 2027 figs. 4-32 and 5-17 through 5-22. Coordinates in the arm's
// plane are millimetres, outward along y, transverse along z. All five
// faceplates, strips and CAD bezels share a single draw on the rotor.
const fragment=`
uniform vec3 uTeam;
uniform float uPhase;
uniform float uProgress;
uniform float uLogo;
varying vec3 vPanel;
varying vec3 vState;

float runeBand(float d, float halfWidth, float aa){
  return 1.0-smoothstep(halfWidth-aa,halfWidth+aa,abs(d));
}

vec3 runePanel(vec3 base){
  vec2 p=vPanel.xy;
  float on=0.0;
  float core=0.0, scatter=0.0;
  float relief=1.0;
  bool target=vState.x>0.5;
  bool hit=vState.y>0.5;
  bool activated=vState.z>0.5;
  float pixel=max(0.1,0.5*max(fwidth(p.x),fwidth(p.y)));
  if(vPanel.z<0.5){
    on=uLogo;
  }else if(vPanel.z<1.5){
    // Ten 15 mm annuli plus the 4 mm non-scoring rim of the 308 mm plate.
    float r=length(p);
    float edge=abs(r-15.0*clamp(floor(r/15.0+0.5),1.0,10.0));
    float groove=runeBand(edge,0.9,min(1.6,pixel));
    float shade=mix(groove,0.12,smoothstep(2.0,6.0,pixel));
    base*=1.0-0.86*shade;
    // Keep the same ten machined boundaries visible through the lit mask.
    relief=1.0-0.45*shade;
    if(target){
      // 20 mm strokes with outer diameters 70, 150 and 270. Four
      // spokes span 100 mm, tapering by 7 degrees per side from 35 mm.
      float dist=min(abs(r-25.0),min(abs(r-65.0),abs(r-125.0)));
      float along=max(abs(p.x),abs(p.y));
      float across=min(abs(p.x),abs(p.y));
      float spoke=max(max(50.0-along,r-150.0),across-17.5+(150.0-along)*tan(radians(7.0)));
      float gap=min(dist-10.0,spoke);
      on=1.0-smoothstep(-pixel,pixel,gap);
      core=1.0-smoothstep(-10.0,0.0,gap);
      scatter=exp2(-.24*max(0.0,gap));
    }else if(hit||activated){
      float distanceToRing=abs(r-(hit?142.5:33.0));
      float width=hit?7.5:5.0;
      on=runeBand(distanceToRing,width,pixel);
      core=1.0-smoothstep(0.0,width,distanceToRing);
      scatter=exp2(-.32*max(0.0,distanceToRing-width));
    }
  }else if(vPanel.z<2.5&&target){
    // Eleven chevrons across the 330 mm diffuser in fig. 5-19.
    // Integrate to their mean coverage when smaller than a pixel.
    float d=abs(mod(p.x+abs(p.y)*0.666667-uPhase*30.0,30.0)-15.0);
    on=mix(runeBand(d,4.0,min(pixel,4.0)),8.0/30.0,smoothstep(4.0,12.0,pixel));
    core=1.0-smoothstep(0.0,4.0,d);
    scatter=exp2(-.48*max(0.0,d-4.0));
  }else if(activated){
    on=1.0;
  }else if(!target){
    // Only the fully activated face lights the two housings around a plate.
    float endMM=hit?506.0:175.0+330.0*uProgress;
    if(hit||uProgress>0.0)on=1.0-smoothstep(endMM-pixel,endMM+pixel,p.x);
  }
  // Work in panel millimetres so the fringe never spreads across unlit
  // arms. Fade the narrow highlights as the camera loses the line detail.
  float detail=1.0-smoothstep(2.0,7.0,pixel);
  float centre=mix(.045,.19*core,detail);
  vec3 lens=mix(uTeam*1.85,vec3(1.6),centre);
  vec3 spill=uTeam*(.29*scatter*detail);
  return mix(base+spill*relief,lens*relief,on);
}
`;

// Light returned by the metal lips in rotor space, in metres. This stays
// on the CAD even at an oblique angle. The lens halo is applied separately.
const metalSpill=`
uniform vec3 uStates[5],uTeam;
uniform float uProgress,uLogo;
varying vec3 vRotor;
vec3 bezelLight(){
  float r=length(vRotor.yz);
  float badge=length(vec2(max(0.,r-.038),vRotor.x-.13583));
  float spill=uLogo*.16*exp2(-47.*badge);
  if(r>.12&&vRotor.x>-.055){
    float stepAngle=6.28318530718/5.;
    float k=floor(atan(vRotor.z,vRotor.y)/stepAngle+.5);
    vec2 axis=vec2(cos(k*stepAngle),sin(k*stepAngle));
    vec2 arm=vec2(dot(vRotor.yz,axis),dot(vRotor.yz,vec2(-axis.y,axis.x)));
    vec3 s=uStates[int(mod(k,5.))];
    float disk=length(arm-vec2(.7,0.));
    float edge=length(vec2(max(disk-.15,0.),vRotor.x));
    float ring=(.18*s.x+.12*s.y)*exp2(-38.*edge);
    float rail=s.z>.5?.886:s.y>.5||s.x>.5?.505:.175+.33*uProgress;
    float gain=s.x>.5?.07:(s.y+s.z+uProgress>0.?.135:0.);
    float lateral=s.x>.5?.03:.107;
    vec2 gap=max(vec2(0.),vec2(max(.175-arm.x,arm.x-rail),abs(arm.y)-lateral));
    float strip=length(vec3(gap,vRotor.x-.0111));
    float rim=s.z*exp2(-48.*abs(disk-.184))*.12;
    spill+=(ring+gain*exp2(-40.*strip)+rim)*smoothstep(-.055,0.,vRotor.x);
  }
  return uTeam*spill;
}
`;

export function batchRuneLamps(rotor:THREE.Object3D,teamColor:string){
  const states=Array.from({length:5},()=>new THREE.Vector3());
  const phase={value:0},progress={value:0},logo={value:0};
  const sources={uStates:{value:states},uTeam:{value:new THREE.Color(teamColor)},uProgress:progress,uLogo:logo};
  const material=new THREE.MeshStandardMaterial({
    name:'RuneLamps',color:'#47484a',roughness:.65,metalness:.02,side:THREE.DoubleSide,toneMapped:false
  });
  material.customProgramCacheKey=()=> 'rune-display';
  material.onBeforeCompile=shader=>{
    Object.assign(shader.uniforms,sources,{uPhase:phase});
    shader.vertexShader=`
      attribute vec4 aPanel;
      uniform vec3 uStates[5];
      varying vec3 vPanel;
      varying vec3 vState;
    `+shader.vertexShader.replace('#include <begin_vertex>',`
      #include <begin_vertex>
      vPanel=aPanel.xyz;
      vState=uStates[int(aPanel.w)];
    `);
    shader.fragmentShader=fragment+shader.fragmentShader.replace('#include <opaque_fragment>',`
      outgoingLight=runePanel(outgoingLight);
      #include <opaque_fragment>
    `);
  };

  rotor.updateWorldMatrix(true,true);
  const parts:THREE.BufferGeometry[]=[],metal:THREE.Mesh[]=[],replaced:THREE.Mesh[]=[];
  function add(g:THREE.BufferGeometry,arm:number,kind:number,matrix:THREE.Matrix4){
    const p=g.attributes.position,local=new THREE.BufferAttribute(new Float32Array(4*p.count),4);
    for(let i=0;i<p.count;i++)local.setXYZW(i,p.getY(i)*1000-(kind===1?700:0),p.getZ(i)*1000,kind,arm);
    g.setAttribute('aPanel',local);
    g.deleteAttribute('uv');
    parts.push(g.applyMatrix4(matrix));
  }
  const badge=rotor.getObjectByName('RuneLogo') as THREE.Mesh;
  add(badge.geometry.clone(),0,0,badge.matrix);
  for(let i=0;i<5;i++){
    const arm=rotor.getObjectByName('RuneArm_'+i)!;
    const rim=arm.getObjectByName('RuneRim_'+i) as THREE.Mesh;
    add(new THREE.CircleGeometry(.154,96).rotateY(Math.PI/2).translate(0,.7,0),i,1,arm.matrix);
    add(new THREE.PlaneGeometry(.06,.33).rotateY(Math.PI/2).translate(.0115,.34,0),i,2,arm.matrix);
    add(rim.geometry.clone(),i,3,arm.matrix.clone().multiply(rim.matrix));
  }
  const geometry=mergeGeometries(parts);
  for(const part of parts)part.dispose();
  const batch=new THREE.Mesh(geometry,material);
  batch.name='RuneLamps';
  batch.receiveShadow=badge.receiveShadow;
  rotor.traverseVisible(o=>{
    if(!(o instanceof THREE.Mesh))return;
    if(o.material.name==='RuneCadMetal')metal.push(o);
    else replaced.push(o);
  });
  for(const mesh of replaced)mesh.visible=false;
  const restoreMetal=rigidSurface(rotor,metal,'RuneMetalBatch',true);
  const bezel=rotor.getObjectByName('RuneMetalBatch') as THREE.Mesh<THREE.BufferGeometry,THREE.MeshStandardMaterial>|undefined;
  // The original STEP material can be shared by both teams and other LODs.
  const finish=bezel?.material.clone();
  if(bezel&&finish){
    bezel.material=finish;
    finish.customProgramCacheKey=()=> 'rune-bezel';
    finish.onBeforeCompile=shader=>{
      Object.assign(shader.uniforms,sources);
      shader.vertexShader='varying vec3 vRotor;\n'+shader.vertexShader.replace('#include <begin_vertex>',
        '#include <begin_vertex>\nvRotor=position;');
      shader.fragmentShader=metalSpill+shader.fragmentShader.replace('#include <opaque_fragment>',
        'outgoingLight+=bezelLight();\n#include <opaque_fragment>');
    };
  }
  rotor.add(batch);

  return {
    update(state:RuneLightState,time:number,armIds:readonly number[],motionTime=time){
      logo.value=Number(runeActive(state,time)||state.status==='activating');
      progress.value=runeProgress(state);
      // Retain the simulator's six steps per second as continuous phase.
      phase.value=(motionTime*6)%1;
      for(let i=0;i<5;i++){
        const light=runeArmLight(state,armIds[i],time);
        states[i].set(Number(light==='target'),Number(light==='hit'),Number(light==='active'));
      }
    },
    dispose(){
      restoreMetal?.();
      finish?.dispose();
      for(const mesh of replaced)mesh.visible=true;
      batch.removeFromParent();
      geometry.dispose();
      material.dispose();
    }
  };
}
