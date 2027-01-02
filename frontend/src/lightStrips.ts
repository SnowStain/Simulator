import * as T from 'three';

// Each instance is one physical window, from A to B. The third vector
// points across its face, with cross(B-A, across) pointing out of it.
// Project in the current camera and viewport, including secondary views.
const vertexShader=/* glsl */`
  attribute vec3 startPoint, endPoint, across;
  attribute vec4 tint;
  uniform vec4 viewport;
  varying vec2 offset;
  varying vec3 profile;
  varying vec4 light;
  void main(){
    vec3 a=(modelViewMatrix*vec4(startPoint,1.)).xyz;
    vec3 b=(modelViewMatrix*vec4(endPoint,1.)).xyz;
    vec3 w=mat3(modelViewMatrix)*across;
    vec3 n=cross(b-a,w);
    vec3 eye=projectionMatrix[3][3]==0.?-a:vec3(0.,0.,1.);
    float facing=dot(n,eye)/max(1.e-12,length(n)*length(eye));
    gl_Position=vec4(2.,2.,2.,1.);
    if(facing<=0.)return;
    // Clip the centre line before dividing by w when driving past a lamp.
    // A shallow optical spill reaches the adjacent bezel. Keep the
    // offset below the depth of the housing and proportional to scale.
    float lift=min(.004,length(w)*.95);
    a.z+=lift;b.z+=lift;
    vec4 A=projectionMatrix*vec4(a,1.), B=projectionMatrix*vec4(b,1.);
    float da=A.z+A.w, db=B.z+B.w;
    if(max(da,db)<=0.)return;
    if(da<0.)A=mix(A,B,da/(da-db));
    if(db<0.)B=mix(B,A,db/(db-da));
    vec2 px=.5*viewport.zw;
    vec2 axis=(B.xy/B.w-A.xy/A.w)*px;
    float span=length(axis);
    if(span<.01)return;
    axis/=span;
    vec2 side=vec2(-axis.y,axis.x);
    vec4 centre=mix(A,B,uv.x);
    vec4 dw=projectionMatrix*vec4(w,0.);
    vec2 stepWidth=(dw.xy-centre.xy*dw.w/centre.w)*px/centre.w;
    float halfWidth=abs(dot(side,stepWidth));
    float radius=max(.68,halfWidth);
    float falloff=clamp(1.38*halfWidth,.95,15.);
    float pad=3.*falloff+1.;
    vec2 extra=vec2((2.*uv.x-1.)*pad,uv.y*(radius+pad));
    // The quad extends past both end points. Continue the projected depth
    // gradient into the padding or the near end clips against its own lens.
    float alongZ=(B.z/B.w-A.z/A.w)/span;
    float widthZ=(dw.z-centre.z*dw.w/centre.w)/centre.w;
    float sideZ=(widthZ-alongZ*dot(axis,stepWidth))/max(.5,halfWidth);
    gl_Position=centre;
    gl_Position.xy+=(extra.x*axis+extra.y*side)/px*centre.w;
    gl_Position.z+=(extra.x*alongZ+extra.y*sideZ)*centre.w;
    offset=(vec2(uv.x*span,0.)+extra)*centre.w;
    profile=vec3(span,radius,falloff);
    light=vec4(tint.rgb,tint.a*smoothstep(0.,.18,facing)*smoothstep(.01,1.,span));
  }
`;
const fragmentShader=/* glsl */`
  uniform float uDriverView;
  varying vec2 offset;
  varying vec3 profile;
  varying vec4 light;
  void main(){
    vec2 p=offset*gl_FragCoord.w;
    float endDist=max(-p.x,p.x-profile.x);
    float edge=abs(p.y)-profile.y;
    float outside=length(max(vec2(endDist,edge),0.));
    // A gentler shoulder within the original three-radius cutoff.
    float distanceToLens=outside/profile.z;
    float bloom=(.79*exp(-1.22*distanceToLens)+.21*exp(-.48*distanceToLens))
      *(1.-smoothstep(2.,3.,distanceToLens));
    float core=(1.-smoothstep(-.5,.5,endDist))*(1.-smoothstep(-.55,.55,edge));
    float centre=1.-smoothstep(.18,1.,abs(p.y)/profile.y);
    float fine=1.-smoothstep(.7,2.,profile.y);
    vec3 hue=light.rgb/max(.001,max(light.r,max(light.g,light.b)));
    hue=mix(hue*hue,hue,.42);
    // A tinted edge and a brighter centre, with bounded coverage over
    // the physical emitter. Only the narrow skirt adds light to the bezel.
    float coverage=mix(.08,.9,fine)*core*light.a;
    vec3 ink=mix(hue,vec3(1.),centre*(.96-.87*fine)*light.a);
    // 200% preview setting. Boost the coloured fringe independently of
    // the core so the plate, number and the gaps between lenses stay dark.
    vec3 spill=hue*(.55-.05*uDriverView)*1.16*bloom*(1.-.24*core)*light.a;
    // Confine the pale centre to the resolved diffuser, leaving a
    // saturated outline on narrow windows and no white dots at distance.
    float shine=(.28+.24*hue.b)*light.a*centre*core*(1.-fine);
    vec3 lift=light.a*core*(.105+.215*centre)*mix(vec3(1.),hue,.08+.48*fine);
    gl_FragColor=vec4(ink*coverage+spill+vec3(shine)+lift,coverage);
  }
`;

// One quad and four instanced attributes. No texture, scene copy or
// per-camera CPU culling. Positions may be local to a rig or world space.
export function stripBatch(capacity:number,driver={value:0},
  emit?:(a:T.Vector3,b:T.Vector3,w:T.Vector3,c:T.Color,gain:number)=>void){
  const g=new T.InstancedBufferGeometry();
  // Keep the unit quad out of CAD bounds, including precise vertex queries.
  g.setAttribute('position',new T.BufferAttribute(new Float32Array(12),3));
  g.setAttribute('uv',new T.Float32BufferAttribute([0,-1,1,-1,1,1,0,1],2));
  g.setIndex([0,1,2,0,2,3]);
  // The four attributes are always consumed together. Submit the active
  // prefix in a single upload, preserving all 13 float components per lens.
  const stride=13,values=new Float32Array(capacity*stride);
  const stream=new T.InstancedInterleavedBuffer(values,stride).setUsage(T.DynamicDrawUsage);
  g.setAttribute('startPoint',new T.InterleavedBufferAttribute(stream,3,0));
  g.setAttribute('endPoint',new T.InterleavedBufferAttribute(stream,3,3));
  g.setAttribute('across',new T.InterleavedBufferAttribute(stream,3,6));
  g.setAttribute('tint',new T.InterleavedBufferAttribute(stream,4,9));
  const viewport=new T.Vector4();
  const mat=new T.ShaderMaterial({uniforms:{viewport:{value:viewport},uDriverView:driver},
    vertexShader,fragmentShader,blending:T.CustomBlending,blendSrc:T.OneFactor,
    blendDst:T.OneMinusSrcAlphaFactor,transparent:true,depthWrite:false,toneMapped:false});
  const mesh=new T.Mesh(g,mat);
  mesh.name='StripHalos';
  mesh.frustumCulled=false;
  mesh.raycast=()=>{};
  mesh.onBeforeRender=renderer=>{renderer.getCurrentViewport(viewport);};
  g.instanceCount=0;
  const a=new T.Vector3(),b=new T.Vector3(),w=new T.Vector3();
  let count=0;
  function add(matrix:T.Matrix4,from:T.Vector3,to:T.Vector3,halfWidth:T.Vector3,c:T.Color,gain:number,halo=true){
    if(gain<=0||(!halo&&!emit))return;
    a.copy(from).applyMatrix4(matrix);
    b.copy(to).applyMatrix4(matrix);
    w.addVectors(from,halfWidth).applyMatrix4(matrix).sub(a);
    emit?.(a,b,w,c,gain);
    if(!halo||count>=capacity)return;
    const i=count++*stride;
    values[i]=a.x;values[i+1]=a.y;values[i+2]=a.z;
    values[i+3]=b.x;values[i+4]=b.y;values[i+5]=b.z;
    values[i+6]=w.x;values[i+7]=w.y;values[i+8]=w.z;
    values[i+9]=c.r;values[i+10]=c.g;values[i+11]=c.b;values[i+12]=gain;
  }
  function commit(){
    g.instanceCount=count;
    if(count){
      stream.clearUpdateRanges();
      stream.addUpdateRange(0,count*stride);
      stream.needsUpdate=true;
    }
    count=0;
  }
  return {mesh,add,commit,dispose(){mesh.removeFromParent();g.dispose();mat.dispose();}};
}
export type StripBatch=ReturnType<typeof stripBatch>;
