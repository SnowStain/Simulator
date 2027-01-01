import * as THREE from 'three';
import {robotSurface} from './robotFinish';

// Project the reflected ray onto the venue planes, in world metres. The
// existing IBL supplies diffuse light and broad highlights. Only the actual
// emissive panels need parallax. Never render an extra view of other players.
const finals=/* glsl */`
  vec2 wall=vec2(30.4,24.4)-sign(ray.xz)*pos.xz;
  vec2 range=abs(ray.xz)/max(wall,vec2(.1));
  float invDist=max(.0001,max(range.x,range.y));
  float width=.445*invDist+rough;
  float delta=(ray.y-(9.825-pos.y)*invDist)/width;
  float ribbon=exp2(-delta*delta)*(.89*invDist/width);
  // Same four side-wall spans and three end-wall spans as stands().
  vec2 hit=pos.xz+ray.xz/invDist;
  float u=range.x>range.y?(sign(ray.x)*hit.y/48.8+.5)*3.:(-sign(ray.z)*hit.x/60.8+.5)*4.;
  vec2 uv=vec2(4.+2040.*fract(u),1216.+43.*clamp(delta,-1.,1.));
  vec3 poster=textureLod(uVenueAtlas,uv/2048.,clamp(2.+rough*24.,2.,5.)).rgb;
  vec3 reflected=vec3(.092,.093,.104)*(1.-smoothstep(-.46,.08,ray.y))
                 +(vec3(2.85,2.8,2.72)+poster*3.8)*ribbon;
  if(ray.y>.04){
    // Underside of the hanging scoreboard. Edge softness grows with
    // angular roughness and distance from the reflecting surface.
    float distanceToBoard=(7.98-pos.y)/ray.y;
    vec2 board=pos.xz+ray.xz*distanceToBoard;
    float blur=max(.015,rough*abs(distanceToBoard));
    float cover=step(0.,distanceToBoard)*(1.-smoothstep(4.015-blur,4.015+blur,max(abs(board.x),abs(board.y))));
    vec2 tile=vec2(430.,218.)+vec2(405.,185.)*clamp(board/4.015,-1.,1.);
    vec3 face=textureLod(uVenueAtlas,tile/2048.,clamp(2.+blur*4.,2.,5.)).rgb;
    reflected=mix(reflected,face*1.85,cover);
  }
  #ifdef ROBOT_FINISH
    reflected+=radiance;
  #endif
`;
const league=/* glsl */`
  vec3 reflected=vec3(.095,.08,.064)*(1.-smoothstep(-.5,.03,ray.y));
  if(ray.y>.05){
    float t=(8.88-pos.y)/ray.y;
    vec2 p=pos.xz+t*ray.xz;
    vec2 panel=vec2(6.,3.38)*clamp(round(p/vec2(6.,3.38)),vec2(-2.,-4.),vec2(2.,4.));
    vec2 extent=vec2(.7,.23)+max(.02,t*rough);
    vec2 q=(p-panel)/extent;
    reflected+=vec3(4.,3.94,3.7)*exp2(-dot(q,q))*.161/(extent.x*extent.y);
  }
`;

export type VenueAtlas={value:THREE.Texture|null};
const metal=new Set(['FieldAlloy','EdgeFrame','VentGrid']);
export function bindVenueMetal(root:THREE.Object3D,atlas:VenueAtlas,rmul:boolean,field=false,lights?:string){
  const originals=new Map<THREE.MeshStandardMaterial,()=>void>();
  root.traverse(o=>{
    if(!(o instanceof THREE.Mesh)||!(o.material instanceof THREE.MeshStandardMaterial))return;
    const m=o.material;
    if(originals.has(m)||(field?!metal.has(m.name):!robotSurface(o)))return;
    const previous=m.onBeforeCompile,key=m.customProgramCacheKey,cache=key.call(m);
    const finish=field?'float alloyResponse=.72;':'';
    m.customProgramCacheKey=()=>cache+(rmul?'-league':'-finals')+(field?'-trim':'-metal')+(lights?'-active-lights':'');
    m.onBeforeCompile=(shader,renderer)=>{
      previous.call(m,shader,renderer);
      // Joint batches delegate to the source material, which may have
      // installed the same uniforms already.
      if(shader.uniforms.uVenueAtlas)return;
      if(lights)shader.fragmentShader=shader.fragmentShader.replace('#include <lights_fragment_begin>',lights);
      shader.uniforms.uVenueAtlas=atlas;
      shader.fragmentShader=(rmul?'':'uniform sampler2D uVenueAtlas;\n')+shader.fragmentShader
        .replace('#include <lights_fragment_maps>',`
          #include <lights_fragment_maps>
          #if defined(USE_ENVMAP) && defined(RE_IndirectSpecular) ${field?'':'&& defined(ROBOT_FINISH)'}
            ${finish}
            if(alloyResponse>0.){
              vec3 ray=inverseTransformDirection(reflect(-geometryViewDir,geometryNormal),viewMatrix);
              vec3 pos=cameraPosition-(vec4(vViewPosition,0.)*viewMatrix).xyz;
              float rough=material.roughness*material.roughness;
              ${rmul?league:finals}
              radiance+=alloyResponse*reflected;
            }
          #endif
        `);
    };
    m.needsUpdate=true;
    originals.set(m,()=>{m.onBeforeCompile=previous;m.customProgramCacheKey=key;m.needsUpdate=true;});
  });
  return ()=>{for(const restore of originals.values())restore();};
}
