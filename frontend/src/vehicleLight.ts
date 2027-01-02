import * as T from 'three';
import type {FieldRelief} from './fieldOcclusion';

// Keep the brightest nearby windows per receiving body. Positions are in
// world metres. Colour stays linear until the normal match exposure.
function receiver(limit:number){
  const data=new Float32Array(limit*12);
  const ranges=Array.from({length:limit+1},(_,i)=>data.subarray(0,Math.max(1,i)*12));
  return {centre:new T.Vector3(),radius:0,present:false,lit:false,
    data,ranges,rank:new Float32Array(limit),count:{value:0},
    uniforms:{uNeighbourLamps:{value:ranges[0]},uReceiver:{value:new T.Vector4()}}};
}
type Body=ReturnType<typeof receiver>;

const incident=/* glsl */`
  if(uNeighbourCount>0){
    vec3 pos=cameraPosition-(vec4(vViewPosition,0.)*viewMatrix).xyz;
    vec3 offset=pos-uReceiver.xyz;
    for(int j=0;j<uNeighbourCount;j++){
      vec4 a=uNeighbourLamps[3*j],n=uNeighbourLamps[3*j+1],rgb=uNeighbourLamps[3*j+2];
      vec3 axis=vec3(a.w,n.w,rgb.w);
      vec3 ray=a.xyz-pos;
      // Nearest point on the actual lit length of a window, including
      // partial HP. Use its centre of energy for distant receivers.
      float t=clamp(-dot(ray,axis)/max(.000001,dot(axis,axis)),-1.,1.);
      ray+=axis*t*(1.-smoothstep(.01,.36,dot(ray,ray)));
      float r2=dot(ray,ray);
      if(r2>=1.44)continue;
      vec3 L=ray*inversesqrt(max(.00001,r2));
      float beam=max(0.,-dot(n.xyz,L));
      vec3 viewL=mat3(viewMatrix)*L;
      if(beam<=0.||dot(viewL,geometryNormal)<=0.)continue;
      // The lower frame shelters the opposite wheels. Raised equipment
      // still receives grazing light and has its own directional CAD AO.
      float farSide=dot(offset.xz,L.xz)/max(.04,uReceiver.w);
      float exposed=mix(smoothstep(-.55,.18,farSide),1.,smoothstep(.16,.52,offset.y));
      float power=beam*exposed*(1.-smoothstep(.49,1.44,r2))/(.017+r2);
      if(power<=0.)continue;
      directLight.visible=true;
      directLight.direction=viewL;
      directLight.color=rgb.rgb*power;
      RE_Direct(directLight,geometryPosition,geometryNormal,geometryViewDir,geometryClearcoatNormal,material,reflectedLight);
    }
  }
`;

export function vehicleLight(simple:boolean){
  const limit=simple?8:16;
  const bodies=new Map<string,Body>();
  let source:Body|undefined,terrain:FieldRelief|undefined;
  const mid=new T.Vector3(),axis=new T.Vector3(),normal=new T.Vector3(),delta=new T.Vector3();
  const a=new T.Vector3(),b=new T.Vector3(),w=new T.Vector3();
  function bind(id:string,root:T.Object3D){
    const body=receiver(limit);
    bodies.set(id,body);
    const restore=new Map<T.MeshStandardMaterial,()=>void>();
    root.traverse(o=>{
      if(!(o instanceof T.Mesh))return;
      for(const m of Array.isArray(o.material)?o.material:[o.material]){
        if(!(m instanceof T.MeshStandardMaterial)||restore.has(m)||m.transparent||
           (m.emissive.getHex()!==0&&!m.emissiveMap))continue;
        const compile=m.onBeforeCompile,key=m.customProgramCacheKey,cache=key.call(m);
        m.customProgramCacheKey=()=>cache+'-neighbours-'+limit;
        m.onBeforeCompile=(shader,gl)=>{
          compile.call(m,shader,gl);
          // Joint batches call the original material's hook as well.
          if(shader.uniforms.uNeighbourCount)return;
          Object.assign(shader.uniforms,body.uniforms,{uNeighbourCount:body.count});
          shader.fragmentShader=`uniform int uNeighbourCount;
            uniform highp vec4 uNeighbourLamps[${3*limit}],uReceiver;\n`+
            shader.fragmentShader.replace('#include <lights_fragment_end>',incident+'\n#include <lights_fragment_end>');
        };
        m.needsUpdate=true;
        restore.set(m,()=>{m.onBeforeCompile=compile;m.customProgramCacheKey=key;m.needsUpdate=true;});
      }
    });
    return ()=>{
      for(const reset of restore.values())reset();
      if(bodies.get(id)===body)bodies.delete(id);
    };
  }
  function reset(){
    source=undefined;
    for(const body of bodies.values()){
      body.present=false;body.count.value=0;
      body.uniforms.uNeighbourLamps.value=body.ranges[0];
    }
  }
  function pose(id:string,p:T.Vector3,radius:number,lit:boolean){
    const body=bodies.get(id);
    if(!body)return;
    body.present=true;body.lit=lit;body.radius=radius;body.centre.copy(p);
    body.uniforms.uReceiver.value.set(p.x,p.y,p.z,radius);
  }
  function select(id:string){
    const body=bodies.get(id);
    source=body?.present&&body.lit?body:undefined;
  }
  // Test the short path to the near edge of the chassis against the same
  // measured field used for floor spill. Ignore a shared tunnel ceiling.
  function blocked(body:Body,d:number){
    const reach=Math.max(0,1-.75*body.radius/Math.max(.001,d));
    if(terrain){
      const {map,scale}=terrain,{data,width,height}=map.image;
      const steps=Math.ceil(d*reach*32);
      let under=false;
      for(let k=0;k<=steps;k++){
        const t=steps?k*reach/steps:0;
        const x=Math.floor(((mid.x+t*delta.x)*scale.x+.5)*width);
        const z=Math.floor(((mid.z+t*delta.z)*scale.z+.5)*height);
        if(x<0||x>=width||z<0||z>=height)continue;
        const cover=data[z*width+x]*scale.y/255>mid.y+t*delta.y+.027;
        if(k&&cover&&!under)return true;
        under=cover;
      }
    }
    for(const other of bodies.values()){
      if(!other.present||other===source||other===body)continue;
      const dx=other.centre.x-mid.x,dz=other.centre.z-mid.z;
      const t=(dx*delta.x+dz*delta.z)/Math.max(.0001,delta.x*delta.x+delta.z*delta.z);
      if(t<=0||t>=reach)continue;
      const h=mid.y+t*delta.y-other.centre.y;
      if(h>.045&&h<.32&&(dx-t*delta.x)**2+(dz-t*delta.z)**2<(.78*other.radius)**2)return true;
    }
    return false;
  }
  function emit(start:T.Vector3,end:T.Vector3,across:T.Vector3,c:T.Color,gain:number){
    if(!source||gain<=0)return;
    mid.lerpVectors(start,end,.5);
    axis.subVectors(end,start).multiplyScalar(.5);
    normal.crossVectors(axis,across).normalize();
    const area=4*axis.length()*across.length();
    const flux=.072*gain*Math.min(2.4,area/.00048);
    if(!flux)return;
    for(const body of bodies.values()){
      if(body===source||!body.present)continue;
      delta.subVectors(body.centre,mid);
      delta.y+=.17;
      const d2=delta.lengthSq();
      if(d2>(1.2+body.radius)**2||delta.dot(normal)<-body.radius)continue;
      const d=Math.sqrt(d2);
      const score=flux*Math.max(.01,(delta.dot(normal)+body.radius)/(d+body.radius))/(d2+.017);
      const count=body.count.value;
      let slot=count;
      if(count===limit){
        slot=0;
        for(let k=1;k<count;k++)if(body.rank[k]<body.rank[slot])slot=k;
        if(score<=body.rank[slot])continue;
      }
      if(blocked(body,d))continue;
      if(count<limit)body.uniforms.uNeighbourLamps.value=body.ranges[++body.count.value];
      body.rank[slot]=score;
      const data=body.data,i=slot*12;
      mid.toArray(data,i);data[i+3]=axis.x;
      normal.toArray(data,i+4);data[i+7]=axis.y;
      data[i+8]=flux*c.r;data[i+9]=flux*c.g;data[i+10]=flux*c.b;data[i+11]=axis.z;
    }
  }
  function panel(matrix:T.Matrix4,m:T.MeshStandardMaterial){
    // The matrix module has its lens at local Z=0, facing +Z.
    a.set(-.06,0,0).applyMatrix4(matrix);
    b.set(.06,0,0).applyMatrix4(matrix);
    w.set(-.06,.054,0).applyMatrix4(matrix).sub(a);
    emit(a,b,w,m.emissive,m.emissiveIntensity/(m.emissiveIntensity+.64));
  }
  return {bind,reset,pose,select,emit,panel,relief(value:FieldRelief){terrain=value;}};
}
