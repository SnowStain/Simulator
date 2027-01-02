import * as T from 'three';

// A single depth-tested pass per structure. Sample the emitting surface in
// local metres once, then follow the actual cover, receiver and rotor matrices.
export function structureGlow(root:T.Object3D,mask:{value:number},base:boolean){
  const lower=root.getObjectByName('StepLowerArmour');
  const positions:number[]=[],normals:number[]=[],indices:number[]=[];
  const sources:{mesh:T.Mesh;face:number;gain:T.Vector4;weight:number;panel:boolean}[]=[];
  const guides=new Map<T.MeshStandardMaterial,{color:T.Color;power:number}>();
  const a=new T.Vector3(),ab=new T.Vector3(),ac=new T.Vector3(),n=new T.Vector3(),p=new T.Vector3();
  const panelNames=Array.from({length:6},(_,i)=>'MatrixArmor'+i);
  root.traverse(mesh=>{
    if(!(mesh instanceof T.Mesh)||!(mesh.material instanceof T.MeshStandardMaterial))return;
    const m=mesh.material,face=panelNames.indexOf(mesh.name),panel=face>=0;
    const team=m.name.startsWith('TeamGlow');
    if(!panel&&!team&&!m.emissive.getHex())return;
    if(!team&&!panel)guides.set(m,{color:m.color.clone(),power:m.emissiveIntensity});
    const crown=mesh.name==='UpperPlateLights';
    const armor=crown||mesh.name==='ArmorLights'||(m.name==='TeamGlow'&&mesh.parent===lower);
    const groups=new Map<number,number>();
    const sample=(f:number,weight:number)=>{
      let id=groups.get(f);
      if(id===undefined){
        groups.set(f,id=sources.length);
        sources.push({mesh,face:f,gain:new T.Vector4(),weight:0,panel});
      }
      sources[id].weight+=weight;
      positions.push(p.x,p.y,p.z);
      normals.push(n.x,n.y,n.z);
      indices.push(id);
    }
    if(panel){
      // The CAD includes a deep metal hub. Only sample the luminous window
      // (6 mm diode spacing), never the back of the rotor or its fasteners.
      n.set(0,0,1);
      const map=m.emissiveMap?.image;
      if(!map?.data)return;
      const data=map.data as Uint8Array;
      for(let y=0;y<18;y++)for(let x=0;x<20;x++){
        const u=(x+.5)/20,v=(y+.5)/18;
        const i=4*(Math.floor(v*map.height)*map.width+Math.floor(u*map.width));
        if(!data[i])continue;
        p.set((u-.5)*.120,(v-.5)*.108,0);
        sample(face,.000036);
      }
      return;
    }
    const g=mesh.geometry,attr=g.getAttribute('position'),idx=g.index;
    const vertex=(i:number)=>idx?idx.getX(i):i;
    // Uniform area, independent of CAD tessellation. Carry fractional samples
    // across triangles so curved narrow diffusers do not overpower flat ones.
    const area=.000064;
    let carry=.5;
    for(let i=0;i<(idx?.count??attr.count);i+=3){
      a.fromBufferAttribute(attr,vertex(i));
      ab.fromBufferAttribute(attr,vertex(i+1)).sub(a);
      ac.fromBufferAttribute(attr,vertex(i+2)).sub(a);
      n.crossVectors(ab,ac);
      carry+=n.length()*.5/area;
      const count=Math.floor(carry);carry-=count;
      if(!count)continue;
      n.normalize();
      for(let k=0;k<count;k++){
        const u=Math.sqrt((k+.5)/count),v=((k+i+1)*.61803398875)%1;
        p.copy(a).addScaledVector(ab,u*(1-v)).addScaledVector(ac,u*v);
        const side=p.x*1.73205081>Math.abs(p.z)?0:p.z>0?1:2;
        sample(armor?side+(crown?3:0):-1,area);
      }
    }
  });
  const geometry=new T.BufferGeometry();
  geometry.setAttribute('position',new T.Float32BufferAttribute(positions,3));
  geometry.setAttribute('normal',new T.Float32BufferAttribute(normals,3));
  geometry.setAttribute('emitter',new T.Float32BufferAttribute(indices,1));
  const viewport=new T.Vector4();
  const material=new T.ShaderMaterial({
    defines:{EMITTERS:Math.max(1,sources.length)},
    uniforms:{poses:{value:sources.map(s=>s.mesh.matrixWorld)},radiance:{value:sources.map(s=>s.gain)},viewport:{value:viewport}},
    vertexShader:`
      uniform mat4 poses[EMITTERS];
      uniform vec4 radiance[EMITTERS];
      uniform vec4 viewport;
      attribute float emitter;
      varying vec3 light;
      void main(){
        int i=int(emitter);
        mat4 mv=viewMatrix*poses[i];
        vec4 q=mv*vec4(position,1.);
        vec3 eye=projectionMatrix[3][3]==0.?normalize(-q.xyz):vec3(0.,0.,1.);
        float facing=max(0.,dot(normalize(mat3(mv)*normal),eye));
        vec4 c=radiance[i];
        gl_Position=vec4(2.,2.,2.,1.);
        gl_PointSize=1.;
        if(facing*c.w<=0.)return;
        q.z+=.003;
        gl_Position=projectionMatrix*q;
        float size=.034*viewport.w*projectionMatrix[1][1]/max(.001,gl_Position.w);
        gl_PointSize=clamp(size,3.,112.);
        light=c.rgb*c.w*facing*min(1.,size*size/9.);
      }`,
    fragmentShader:`
      varying vec3 light;
      void main(){
        vec2 uv=gl_PointCoord*2.-1.;
        float d=dot(uv,uv);
        gl_FragColor=vec4(light*(exp(-6.*d)+.28*exp(-2.8*d))*(1.-smoothstep(.64,1.,d)),1.);
      }`,
    transparent:true,depthWrite:false,toneMapped:false,blending:T.AdditiveBlending,
  });
  const points=new T.Points(geometry,material);
  points.frustumCulled=false;points.raycast=()=>{};
  points.onBeforeRender=renderer=>{renderer.getCurrentViewport(viewport);};
  const bounce=new T.PointLight(0,0,base?3.2:2.4,2);
  bounce.position.y=base?.9:1.2;
  function update(powered:boolean){
    for(const [m,initial] of guides){
      m.emissiveIntensity=powered?initial.power:0;
      if(powered)m.color.copy(initial.color);else m.color.setHex(0x1a1c20);
    }
    let area=0;
    bounce.color.setRGB(0,0,0);
    for(const {mesh,face,gain,weight,panel} of sources){
      gain.set(0,0,0,0);
      if(!powered||(face>=0&&(mask.value&(1<<face))))continue;
      let parent:T.Object3D|null=mesh;
      while(parent&&parent.visible)parent=parent.parent;
      if(parent)continue;
      if(panel)mesh.userData.syncMatrixLamp?.();
      const m=mesh.material as T.MeshStandardMaterial;
      if(!m.visible||!m.emissiveIntensity)continue;
      const c=m.emissive,level=m.emissiveIntensity/(m.emissiveIntensity+.64);
      gain.set(c.r,c.g,c.b,level*(panel?.045:base?.064:.094));
      bounce.color.r+=weight*c.r*level;
      bounce.color.g+=weight*c.g*level;
      bounce.color.b+=weight*c.b*level;
      area+=weight;
    }
    if(area>0)bounce.color.multiplyScalar(1/area);
    bounce.intensity=(base?3.4:1.8)*Math.min(1,area/.025);
  }
  return {points,bounce,update,dispose(){
    points.removeFromParent();bounce.removeFromParent();geometry.dispose();material.dispose();bounce.dispose();
    for(const [m,initial] of guides){m.color.copy(initial.color);m.emissiveIntensity=initial.power;}
  }};
}
