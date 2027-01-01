import * as THREE from 'three';
import {inflateSync} from 'fflate';
import {robotSurface} from './robotFinish';
import {robotFinishes} from './teamMaterials';
import {matrixBody} from './armorChassis';

// Use the prepared link, after the weapon rollers and fixed hardware have
// been separated. Split normals need different samples even at the same point.
export function occlusionKey(g:THREE.BufferGeometry){
  let hash=2166136261;
  for(const a of [g.attributes.position,g.attributes.normal]){
    if(!(a instanceof THREE.BufferAttribute)||!(a.array instanceof Float32Array)||a.itemSize!==3)return;
    const words=new Uint32Array(a.array.buffer,a.array.byteOffset,a.array.length);
    for(let i=0;i<words.length;i++)hash=Math.imul(hash^words[i],16777619);
  }
  const index=g.index?.array;
  if(index)for(let i=0;i<index.length;i++)hash=Math.imul(hash^index[i],16777619);
  return hash>>>0;
}

export function readOcclusion(bytes:Uint8Array){
  const data=inflateSync(bytes),view=new DataView(data.buffer,data.byteOffset,data.byteLength);
  const links=new Map<number,THREE.BufferAttribute>();
  for(let at=0;at<data.length;){
    const key=view.getUint32(at,true),count=view.getUint32(at+4,true);
    at+=8;
    if(!count||at+4*count>data.length||links.has(key))throw Error('Invalid robot occlusion');
    links.set(key,new THREE.BufferAttribute(new Int8Array(data.buffer,data.byteOffset+at,count*4),4));
    at+=4*count;
  }
  return links;
}

let pending:Promise<ReturnType<typeof readOcclusion>>|undefined;
export function preloadRobotOcclusion(){
  return pending??=fetch(new URL('./robotOcclusion.bin',import.meta.url))
    .then(async r=>{if(!r.ok)throw Error(String(r.status));return readOcclusion(new Uint8Array(await r.arrayBuffer()));})
    .catch(()=>new Map<number,THREE.BufferAttribute>());
}

const prepared=new WeakSet<THREE.Object3D>();
export function attachRobotOcclusion(root:THREE.Object3D,links:ReturnType<typeof readOcclusion>){
  const finish=robotFinishes.get(root);
  if(!finish||prepared.has(root)||!links.size)return root;
  root.traverse(mesh=>{
    if(!(mesh instanceof THREE.Mesh)||!robotSurface(mesh)||mesh.geometry.hasAttribute('aOcclusion'))return;
    const g=mesh.geometry,key=occlusionKey(g);
    const samples=key===undefined?undefined:links.get(key);
    // A fresh export or a completely open surface shares the same layout
    // with the rest of the joint batch, with no light blocked.
    const count=g.attributes.position.count;
    g.setAttribute('aOcclusion',samples?.count===count?samples:new THREE.BufferAttribute(new Int8Array(count*4),4));
    const body=matrixBody(g,key);
    if(body){
      const matrixSamples=links.get(occlusionKey(body)!);
      body.setAttribute('aOcclusion',matrixSamples&&matrixSamples.count===count?matrixSamples:new THREE.BufferAttribute(new Int8Array(count*4),4));
    }
  });
  robotFinishes.set(root,(material,geometry,team)=>{
    finish(material,geometry,team);
    if(!geometry.hasAttribute('aOcclusion'))return;
    const surface=material.onBeforeCompile,key=material.customProgramCacheKey();
    material.customProgramCacheKey=()=>key+'-occlusion';
    material.onBeforeCompile=(shader,renderer)=>{
      surface.call(material,shader,renderer);
      shader.vertexShader=varying+'attribute vec4 aOcclusion;\n'+shader.vertexShader
        .replace('#include <defaultnormal_vertex>',transform);
      shader.fragmentShader=varying+shader.fragmentShader
        .replace('#include <lights_physical_pars_fragment>',direct)
        .replace('#include <aomap_fragment>',indirect);
    };
  });
  prepared.add(root);
  return root;
}

const varying='varying vec4 vOcclusion;\n';
// The tangent moment follows the same local axes as the surface. Remove
// scale (including the gallery fit) without normalising away its magnitude.
const transform=/* glsl */`
  #include <defaultnormal_vertex>
  mat3 linkToView=mat3(modelViewMatrix);
  #ifdef ROBOT_JOINT
    linkToView=linkToView*axes;
  #endif
  #ifdef USE_INSTANCING
    linkToView=linkToView*mat3(instanceMatrix);
  #endif
  vec3 unitScale=inversesqrt(max(vec3(1e-10),vec3(
    dot(linkToView[0],linkToView[0]),dot(linkToView[1],linkToView[1]),dot(linkToView[2],linkToView[2]))));
  vOcclusion=vec4(linkToView*(aOcclusion.xyz*unitScale),aOcclusion.w)/64.;
`;

// Live shadows still clip each light. Reduce the direct term mainly when
// that light shines from the blocked side, leaving the open rim intact.
const direct=/* glsl */`
  #include <lights_physical_pars_fragment>
  void robotDirect(IncidentLight light, vec3 p, vec3 n, vec3 eye, vec3 coat,
                   PhysicalMaterial surface, inout ReflectedLight energy) {
    // A light outside its range contributes zero. Clearcoat can still
    // catch a highlight on a separate normal when the base faces away.
    if(!light.visible)return;
    #ifndef USE_CLEARCOAT
      if(dot(n,light.direction)<=0.)return;
    #endif
    float blocked=clamp(.52*vOcclusion.w+1.55*dot(vOcclusion.xyz,light.direction),0.,.82);
    light.color*=1.-blocked;
    RE_Direct_Physical(light,p,n,eye,coat,surface,energy);
  }
  #undef RE_Direct
  #define RE_Direct robotDirect
`;
const indirect=/* glsl */`
  #include <aomap_fragment>
  reflectedLight.indirectDiffuse*=1.-.82*vOcclusion.w;
  vec3 bounce=reflect(-geometryViewDir,geometryNormal);
  float cover=clamp(.76*vOcclusion.w+1.25*dot(vOcclusion.xyz,bounce),0.,.91);
  reflectedLight.indirectSpecular*=1.-cover;
`;
