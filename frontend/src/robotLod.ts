import * as THREE from 'three';

// Optical error budget for a distant robot, in metres. The baker and viewer
// use this same value; magnifying the scope restores the full-resolution mesh.
export const lodError = .003;
export const farError = .009;
export const PREVIOUS_STEP_FIELD='/assets/map-rmuc2027-play.glb';
export const STEP_FIELD='/assets/map-rmuc2027-terrain.glb';
export const STEP_OUTPOST='/assets/outpost-rmuc2027.glb';
export const fieldDetailNodes=new Set(['CADResource19A','CADResource19B','CADDartMechanism19A','CADDartMechanism19B',
  'CADGantry19A','CADFan19A','CADFan19B','CADDartDrive19A','CADDartDrive19B','StepVentsRed','StepVentsBlue']);

// The input is the *prepared* template, including the joint-local colour
// batches. A rebuilt asset with different positions or topology falls back to
// full detail until its index stream is baked again.
export function lodKey(g:THREE.BufferGeometry){
  const p=g.getAttribute('position');
  if(!(p instanceof THREE.BufferAttribute)||!(p.array instanceof Float32Array)||p.itemSize!==3||
      g.groups.length||g.morphAttributes.position||p.count<128)return;
  const a=new Uint32Array(p.array.buffer,p.array.byteOffset,p.array.length);
  let h=2166136261;
  for(let i=0;i<a.length;i++)h=Math.imul(h^a[i],16777619);
  const indices=g.index?.array;
  if(indices)for(let i=0;i<indices.length;i++)h=Math.imul(h^indices[i],16777619);
  return h>>>0;
}

type Index=Uint16Array|Uint32Array;
export function readLevels(file:ArrayBuffer,offset=0,length=file.byteLength-offset){
  const levels=new Map<number,Index>();
  const words=new Uint32Array(file,offset,length/4);
  for(let i=0;i<words.length;){
    const key=words[i++],wide=words[i++],count=words[i++];
    if(wide>1||!count||count%3!==0)throw Error('Invalid robot detail index');
    const index=wide?new Uint32Array(file,offset+i*4,count):new Uint16Array(file,offset+i*4,count);
    levels.set(key,index);
    i+=Math.ceil(index.byteLength/4);
  }
  return levels;
}
type Level=Map<number,Index>;
const variantsByLevel=new WeakMap<Level,WeakMap<THREE.BufferGeometry,THREE.BufferGeometry|null>>();
function variant(g:THREE.BufferGeometry,levels:Level){
  let variants=variantsByLevel.get(levels);
  if(!variants){variants=new WeakMap();variantsByLevel.set(levels,variants);}
  if(variants.has(g))return variants.get(g);
  const key=lodKey(g);
  const ix=key===undefined?undefined:levels.get(key);
  if(!ix){variants.set(g,null);return null;}
  // Share every original vertex attribute. Each clone chooses its own index
  // without mutating another robot, the hangar model, or the cached GLTF.
  const far=new THREE.BufferGeometry();
  for(const [name,attr] of Object.entries(g.attributes))far.setAttribute(name,attr);
  far.setIndex(new THREE.BufferAttribute(ix,1));
  far.boundingSphere=g.boundingSphere;
  far.boundingBox=g.boundingBox;
  variants.set(g,far);
  return far;
}

function unpack(file:ArrayBuffer){
  const length=new Uint32Array(file,0,1)[0];
  return [readLevels(file,4,length),readLevels(file,4+length)];
}
let pending:Promise<Level[]>|undefined;
export function bindRobotLod(asset:THREE.Object3D){
  const parts:{mesh:THREE.Mesh;levels:THREE.BufferGeometry[]}[]=[];
  let tier=0;
  pending??=fetch(new URL('./robotLod.bin',import.meta.url))
    .then(r=>{if(!r.ok)throw Error(String(r.status));return r.arrayBuffer();})
    .then(unpack).catch(()=>[]);
  void pending.then(levels=>{
    if(!levels.length)return;
    asset.traverse(n=>{
      if(!(n instanceof THREE.Mesh)||n instanceof THREE.SkinnedMesh||Array.isArray(n.material))return;
      const near=n.geometry,mid=variant(near,levels[0])??near;
      const far=variant(near,levels[1]);
      if(mid===near&&!far)return;
      const count=mid.index?.count??mid.attributes.position.count;
      const coarse=far&&far.index!.count<=count?far:mid;
      parts.push({mesh:n,levels:[near,mid,coarse]});
    });
  });
  return (camera:THREE.Camera,position:THREE.Vector3,height:number,own:boolean,radius=0)=>{
    if(!parts.length)return;
    // Use forward depth (rather than radial distance) to account for the
    // edges of wide lenses. A hysteresis band avoids oscillation on bumps.
    const m=camera.matrixWorldInverse.elements;
    const depth=camera.projectionMatrix.elements[15]===0?
      Math.abs(m[2]*position.x+m[6]*position.y+m[10]*position.z+m[14])-radius:1;
    const scale=height*Math.abs(camera.projectionMatrix.elements[5])*.5;
    const next=own?0:depth>farError*scale*(tier===2?1:1.25)?2:
      depth>lodError*scale*(tier>=1?1:1.25)?1:0;
    if(next===tier)return;
    tier=next;
    for(const part of parts)part.mesh.geometry=part.levels[tier];
  };
}
