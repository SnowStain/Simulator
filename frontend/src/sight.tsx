import {useThree} from '@react-three/fiber';
import {useEffect,useMemo,useRef} from 'react';
import * as THREE from 'three';
import {lobScope} from './scope';
import {sightSlope} from './lobSight';
import {renderDriveFrame} from './driveMatrices';

// Advance once before posing the selected robot. Hold the glass on axis
// until the zoom has run down, including when R is tapped twice.
export function advanceSight(dt:number,roll=false){
  const extend=lobScope.active||lobScope.optic>.03;
  // Give the half-turn the same travel time in both directions.
  const duration=roll ? .52 : extend ? .26 : .1;
  lobScope.sight=THREE.MathUtils.clamp(lobScope.sight+(extend?dt:-dt)/duration,0,1);
}

function apertureRadius(fovDeg:number){
  return .5*sightSlope/Math.tan(fovDeg*Math.PI/360);
}
// The arena always renders to the canvas. Switching the whole scene to an
// offscreen target on R would compile a second set of material programs.
export function createLensPass(){
  const size=new THREE.Vector2(),origin=new THREE.Vector2();
  let image:THREE.FramebufferTexture|undefined;
  const uniforms={
    tDiffuse:{value:null as THREE.Texture|null},
    uScale:{value:new THREE.Vector2()},
    uEdge:{value:new THREE.Vector2()},
    uZoom:{value:1},uMix:{value:0},
  };
  const material=new THREE.ShaderMaterial({
    uniforms,depthTest:false,depthWrite:false,toneMapped:false,
    vertexShader:`
      uniform vec2 uScale;
      varying vec2 vUv;
      void main(){
        vUv=uv;
        gl_Position=vec4(position.xy*uScale,0.0,1.0);
      }
    `,
    // Both samples are already in canvas color space. Do not encode again.
    fragmentShader:`
      uniform sampler2D tDiffuse;
      uniform vec2 uEdge;
      uniform float uZoom;
      uniform float uMix;
      varying vec2 vUv;
      void main(){
        vec2 p=vUv-0.5;
        float r=length(p*uEdge);
        if(r>=1.0)discard;
        float mask=1.0-smoothstep(0.985,1.0,r);
        vec4 plain=texture2D(tDiffuse,vUv);
        vec4 zoomed=texture2D(tDiffuse,0.5+p/uZoom);
        gl_FragColor=mix(plain,zoomed,mask*uMix);
      }
    `,
  });
  const quad=new THREE.Mesh(new THREE.PlaneGeometry(2,2),material);
  quad.frustumCulled=false;
  const scene=new THREE.Scene(),camera=new THREE.OrthographicCamera(-1,1,1,-1,0,1);
  scene.add(quad);
  function draw(gl:THREE.WebGLRenderer,fov:number,mix:number){
    gl.getDrawingBufferSize(size);
    if(size.x<2||size.y<2)return;
    const radius=size.y*apertureRadius(fov);
    // Symmetric integer crop, including an extra texel for linear filtering.
    origin.set(Math.max(0,Math.floor(size.x/2-radius)-1),Math.max(0,Math.floor(size.y/2-radius)-1));
    const w=size.x-2*origin.x,h=size.y-2*origin.y;
    if(!image||image.image.width!==w||image.image.height!==h){
      image?.dispose();
      image=new THREE.FramebufferTexture(w,h);
      image.minFilter=image.magFilter=THREE.LinearFilter;
      uniforms.tDiffuse.value=image;
    }
    gl.copyFramebufferToTexture(image,origin);
    uniforms.uScale.value.set(w/size.x,h/size.y);
    uniforms.uEdge.value.set(w/radius,h/radius);
    uniforms.uZoom.value=1+(lobScope.zoom-1)*mix;
    uniforms.uMix.value=mix;
    const clear=gl.autoClear;
    gl.autoClear=false;
    try{gl.render(scene,camera);}finally{gl.autoClear=clear;}
  }
  return {draw,warm:(gl:THREE.WebGLRenderer)=>gl.compileAsync(scene,camera),dispose(){
    image?.dispose();image=undefined;uniforms.tDiffuse.value=null;
    material.dispose();quad.geometry.dispose();
  }};
}

export function useSightRenderer(piloting:boolean,bloom:(gl:THREE.WebGLRenderer)=>void) {
  const gl=useThree(s=>s.gl);
  const pass=useMemo(createLensPass,[gl]);
  useEffect(()=>{
    if(piloting)void pass.warm(gl);
    return ()=>pass.dispose();
  },[gl,pass,piloting]);
  const optics=useRef({mix:0,at:0});
  return (scene:THREE.Scene,camera:THREE.PerspectiveCamera,fov:number,enabled:boolean,drive=false)=>{
    // The glass has to be square on the eye before the glass can magnify, so the optics run their own
    // 0.18 s ramp once the flip has landed, and fold out before the carrier leaves.
    const o = optics.current;
    const now = performance.now();
    const dt = Math.min(0.1, (now - (o.at || now)) / 1000);
    o.at = now;
    const want = enabled && lobScope.active && lobScope.sight === 1 ? 1 : 0;
    o.mix = Math.max(0, Math.min(1, o.mix + Math.sign(want - o.mix) * Math.min(dt / 0.18, Math.abs(want - o.mix))));
    lobScope.optic = o.mix;
    const mix = o.mix * o.mix * (3 - 2 * o.mix);
    gl.setRenderTarget(null);
    if(drive)renderDriveFrame(gl,scene,camera);
    else gl.render(scene,camera);
    bloom(gl);
    if(mix>.002)pass.draw(gl,fov,mix);
  };
}
