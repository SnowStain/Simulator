import {useLayoutEffect,useMemo,type MutableRefObject} from 'react';
import {useFrame,useThree} from '@react-three/fiber';
import * as THREE from 'three';
import type {RenderFeed,Season} from './types';
import {liveAlpha,robotWorld} from './world';
import {terrainHeight} from './terrain';

// The capture is only used by standard materials. Nothing is added above the
// play area where it would obstruct the broadcast and top-down cameras.
function hallReflections(gl:THREE.WebGLRenderer){
  const studio=new THREE.Scene(),panel=new THREE.PlaneGeometry();
  studio.background=new THREE.Color('#232735');
  const overhead=new THREE.MeshBasicMaterial({color:new THREE.Color(14,13.8,13.6),toneMapped:false});
  const side=new THREE.MeshBasicMaterial({color:new THREE.Color(12.6,13.5,16),toneMapped:false});
  const generator=new THREE.PMREMGenerator(gl);
  try{
    for(const sign of [-1,1]){
      for(const x of [-8,0,8]){
        const light=new THREE.Mesh(panel,overhead);
        light.scale.set(5.6,.86,1);
        light.position.set(x,9,sign*4);
        light.lookAt(0,0,0);
        studio.add(light);
      }
      const strip=new THREE.Mesh(panel,side);
      strip.scale.set(22,.76,1);
      strip.position.set(0,2,sign*10);
      strip.lookAt(0,0,0);
      studio.add(strip);
    }
    return generator.fromScene(studio,0,.1,40,{size:128});
  }finally{
    generator.dispose();panel.dispose();overhead.dispose();side.dispose();
  }
}

// Apply to the actual receiving surfaces. The shadow map and contact occlusion
// attenuate hall light only. Armour irradiance is added afterwards in linear
// space, including on painted lines, kerbs and the sides of steps.
export function fieldLighting(capacity:number){
  const span=Math.max(1,capacity),centres=Array.from({length:span},()=>new THREE.Vector4());
  const active={value:0},point=new THREE.Vector3(),centre=new THREE.Vector3();
  const plates=new Map<string,THREE.Mesh[]>();
  const axles=new Map<string,THREE.Object3D[]>();
  const tyres=Array.from({length:span*2},()=>new THREE.Vector4());
  function update(feed:RenderFeed){
    active.value=0;
    const f=feed.frame;
    if(!f)return;
    const alpha=liveAlpha(feed),a=f.arena;
    for(const r of f.robots){
      if(r.role==='aerial'||r.grounded===false||active.value===span)continue;
      robotWorld(feed,r,alpha,point);
      const h=terrainHeight(a,point.x+a.width/2,point.z+a.height/2);
      if(Math.abs(h-point.y)>.16)continue;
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
      // Signed radius encodes the team. Zero keeps contact for unpowered robots.
      centres[active.value++].set(point.x,h,point.z,r.alive?r.radius*(r.team==='red'?1:-1):0);
    }
  }
  function bind(m:THREE.MeshStandardMaterial){
    const projected=m.name==='MeasuredKerb'||m.name==='MeasuredSide';
    const atlas=m.name==='MeasuredField'&&!!m.map;
    m.customProgramCacheKey=()=>'field-light-'+span+'-'+(projected?'wall':atlas?'atlas':'plain');
    m.onBeforeCompile=shader=>{
      // STEP wall exports have no UVs. Project aggregate onto their dominant plane.
      if(projected)shader.fragmentShader=shader.fragmentShader.replace('#include <map_fragment>',`
        vec3 faceNormal=abs(cross(dFdx(vFieldPoint),dFdy(vFieldPoint)));
        vec2 st=faceNormal.y>max(faceNormal.x,faceNormal.z)?vFieldPoint.xz:
          (faceNormal.x>faceNormal.z?vFieldPoint.zy:vFieldPoint.xy);
        diffuseColor.rgb*=texture2D(map,st*.29).rgb;
      `);
      // The floor atlas includes paint and baked shadows. Compress only the
      // two grey bands around their measured linear values, before lighting.
      if(atlas)shader.fragmentShader=shader.fragmentShader.replace('#include <map_fragment>',`
        #include <map_fragment>
        vec3 fieldColor=diffuseColor.rgb;
        float chroma=max(max(fieldColor.r,fieldColor.b),fieldColor.g)-min(min(fieldColor.r,fieldColor.b),fieldColor.g);
        float grey=1.0-smoothstep(.018,.045,chroma);
        float ground=smoothstep(.0,.013,fieldColor.g)*(1.0-smoothstep(.17,.24,fieldColor.g));
        vec3 base=mix(vec3(.033,.032,.027),vec3(.125,.122,.112),smoothstep(.048,.092,fieldColor.g));
        diffuseColor.rgb=mix(fieldColor,base,.78*grey*ground);
      `);
      shader.uniforms.uWheelPair={value:tyres};
      shader.uniforms.uGroundCount=active;
      shader.uniforms.uGroundCentre={value:centres};
      const varying='varying vec3 vFieldPoint;\n';
      shader.vertexShader=varying+shader.vertexShader.replace('#include <project_vertex>',
        '#include <project_vertex>\nvFieldPoint=(modelMatrix*vec4(transformed,1.0)).xyz;');
      shader.fragmentShader=varying+'uniform vec4 uWheelPair['+(2*span)+'];\nuniform int uGroundCount;\nuniform vec4 uGroundCentre['+span+'];\n'+
        shader.fragmentShader.replace('#include <opaque_fragment>',bounce+'\n#include <opaque_fragment>');
    };
  }
  return {update,bind,axles,plates,capacity:span};
}

const bounce=/* glsl */`
{
  float contact=0.0;
  vec3 spill=vec3(0.0);
  float tread=0.0;
  for(int i=0;i<uGroundCount;i++){
    vec4 lamp=uGroundCentre[i];
    vec3 d=vFieldPoint-lamp.xyz;
    float rr=dot(d.xz,d.xz);
    if(rr>1.21 || abs(d.y)>.8)continue;
    float radius=lamp.w==0.0?.32:abs(lamp.w);
    float r2=rr/(radius*radius);
    contact=max(contact,(1.0-smoothstep(.05,1.45,r2))*(1.0-smoothstep(.04,.17,abs(d.y))));
    if(r2<1.9 && abs(d.y)<.12){
      for(int j=0;j<2;j++){
        vec4 offset=d.xzxz-uWheelPair[2*i+j];
        float gap=min(dot(offset.xy,offset.xy),dot(offset.zw,offset.zw));
        tread=max(tread,exp2(-440.0*gap));
      }
    }
    if(lamp.w==0.0)continue;
    // Soft reflected footprint below the four armour faces, with a short
    // vertical falloff. Reject the other side of walls and lower storeys.
    vec3 toLamp=vec3(-d.x,.23-d.y,-d.z);
    float facing=dot(normal,mat3(viewMatrix)*toLamp);
    float energy=smoothstep(-.02,.18,facing)*exp2(-1.32*r2-18.0*d.y*d.y);
    spill+=energy*(lamp.w>0.0?vec3(.36,.004,.001):vec3(.006,.018,.54));
  }
  outgoingLight*=(1.0-.65*contact)*(1.0-.91*tread);
  // The tyre itself blocks the LED in its small contact patch.
  outgoingLight+=spill*(.21+diffuseColor.rgb*1.25)*(1.0-.88*tread);
}
`;


export function ArenaLighting({season}:{season:Season}){
  const {gl,scene}=useThree();
  useLayoutEffect(()=>{
    const previous=scene.environment,intensity=scene.environmentIntensity;
    let target=hallReflections(gl);
    scene.environment=target.texture;scene.environmentIntensity=.62;
    const restore=()=>{
      target.dispose();target=hallReflections(gl);
      scene.environment=target.texture;gl.shadowMap.needsUpdate=true;
    };
    gl.domElement.addEventListener('webglcontextrestored',restore);
    return ()=>{
      gl.domElement.removeEventListener('webglcontextrestored',restore);
      scene.environment=previous;scene.environmentIntensity=intensity;target.dispose();
    };
  },[gl,scene]);
  // A rear key throws the gantry shadow towards the broadcast camera.
  // The slight diagonal needs extra vertical coverage at the far corners.
  // Keep the same shadow texture on camera changes.
  const width=season==='2027'?2048:1536;
  return <>
    <hemisphereLight args={['#ebeafa','#b9a9a0',.49]}/>
    <directionalLight key={width} color="#fff6ee" position={[4.5,23,-12]} intensity={2.06}
      castShadow shadow-mapSize={[width,width*5/8]} shadow-camera-near={12} shadow-camera-far={39}
      shadow-camera-left={-16} shadow-camera-right={16} shadow-camera-top={11} shadow-camera-bottom={-11}
      shadow-bias={-.00038} shadow-normalBias={.021} shadow-radius={2.35}/>
    <directionalLight position={[-3,5,9]} color="#dce1ff" intensity={.51}/>
    {/* Short throw keeps the two side fills off the centre of the raised deck. */}
    {[-9,9].map(x=><pointLight key={x} position={[x,6,1.6]} color="#f4f3ff" intensity={128} distance={12} decay={2}/>)}
  </>;
}

// One depth-tested sprite batch for the twin diffusers on each side plate.
// Follow the actual posed mounts. Never re-light a disabled or hidden plate.
export function ArmourHalos({lighting,feed}:{lighting:ReturnType<typeof fieldLighting>;feed:MutableRefObject<RenderFeed>}){
  const {scene,camera}=useThree();
  const data=useMemo(()=>{
    const geo=new THREE.BufferGeometry(),n=lighting.capacity*4*2*3;
    const positions=new THREE.BufferAttribute(new Float32Array(n*3),3).setUsage(THREE.DynamicDrawUsage);
    const colors=new THREE.BufferAttribute(new Float32Array(n*3),3).setUsage(THREE.DynamicDrawUsage);
    geo.setAttribute('position',positions);geo.setAttribute('color',colors);
    return {geo,positions,colors,p:new THREE.Vector3(),v:new THREE.Vector3(),pending:false};
  },[lighting]);
  useLayoutEffect(()=>()=>data.geo.dispose(),[data]);
  // Three calls scene.onBeforeRender after posing the entire hierarchy, but
  // before it uploads the point buffers. Reuse those matrices instead of
  // walking every axle and lamp's parent chain again. All lenses share a tick.
  useFrame(()=>{data.pending=true;},.4);
  useLayoutEffect(()=>{
    const previous=scene.onBeforeRender;
    scene.onBeforeRender=function(...args){
      previous.apply(this,args);
      if(!data.pending)return;
      data.pending=false;
      lighting.update(feed.current);
      updateHalos();
    };
    return ()=>{scene.onBeforeRender=previous;};
    function updateHalos(){
      const {geo,positions,colors,p,v}=data;
      let n=0;
      for(const plates of lighting.plates.values())for(const plate of plates){
        const m=plate.material;
        if(!(m instanceof THREE.MeshStandardMaterial)||!m.emissiveIntensity)continue;
        let parent:THREE.Object3D|null=plate;
        while(parent&&parent.visible)parent=parent.parent;
        if(parent)continue;
        p.setFromMatrixPosition(plate.matrixWorld);
        v.subVectors(camera.position,p);
        if(v.lengthSq()>144||v.dot(p.setFromMatrixColumn(plate.matrixWorld,0))<=0)continue;
        const box=plate.geometry.boundingBox!;
        const intensity=Math.min(1.75,m.emissiveIntensity*.72);
        for(const sign of [-1,1])for(let k=-1;k<=1;k++){
          if(n===positions.count)break;
          p.set(box.max.x+.002,k*box.max.y*.63,sign*box.max.z*.94).applyMatrix4(plate.matrixWorld);
          positions.setXYZ(n,p.x,p.y,p.z);
          colors.setXYZ(n++,m.emissive.r**2*intensity,m.emissive.g**2*intensity,m.emissive.b**2*intensity);
        }
      }
      geo.setDrawRange(0,n);
      if(n)positions.needsUpdate=colors.needsUpdate=true;
    }
  },[scene,camera,lighting,feed,data]);
  return <points geometry={data.geo} frustumCulled={false} raycast={()=>{}}>
    <pointsMaterial vertexColors transparent depthWrite={false} blending={THREE.AdditiveBlending}
      toneMapped={false} size={.14} onBeforeCompile={haloShader}/>
  </points>;
}

function haloShader(shader:THREE.WebGLProgramParametersWithUniforms){
  shader.vertexShader=shader.vertexShader.replace('#include <logdepthbuf_vertex>',
    'gl_PointSize *= projectionMatrix[1][1];\n#include <logdepthbuf_vertex>');
  shader.fragmentShader=shader.fragmentShader.replace('#include <opaque_fragment>',`
    vec2 xy=gl_PointCoord*2.0-1.0;
    float r=length(xy);
    float glow=pow(max(1.0-r,0.0),3.0);
    diffuseColor.a=glow*.46;
    outgoingLight+=vec3(.80)*exp2(-46.0*r*r);
    #include <opaque_fragment>
  `);
}

