import * as T from 'three';
import {inflateSync} from 'fflate';

// Only fixed surfaces participate. Match the complete layout, including the
// transforms of neighbours casting onto a panel, before using its UV stream.
const fixed=new Set(['Step27_Powder','MeasuredField','MeasuredKerb','MeasuredSide']);
export function fieldParts(root:T.Object3D){
  const solids:T.Mesh[]=[],panels:T.Mesh<T.BufferGeometry,T.MeshStandardMaterial>[]=[];
  let key=2166136261;
  const add=(value:number)=>{key=Math.imul(key^value,16777619);};
  root.updateWorldMatrix(true,true);
  root.traverseVisible(o=>{
    if(!(o instanceof T.Mesh)||!(o.material instanceof T.MeshStandardMaterial)||!fixed.has(o.material.name))return;
    const panel=o.material.name==='Step27_Powder'||o.userData.leagueBake===true;
    solids.push(o);
    if(panel)panels.push(o);
    const {position,normal}=o.geometry.attributes;
    add(panel?1:0);
    for(const array of [position.array,normal.array,new Float32Array(o.matrixWorld.elements)]){
      const bytes=new Uint8Array(array.buffer,array.byteOffset,array.byteLength);
      for(let i=0;i<bytes.length;i++)add(bytes[i]);
    }
    const ix=o.geometry.index?.array;
    if(ix)for(let i=0;i<ix.length;i++)add(ix[i]);
  });
  return {solids,panels,key:key>>>0};
}

export function readFieldBake(bytes:Uint8Array){
  const data=inflateSync(bytes);
  const [key,width,height,count]=new Uint32Array(data.buffer,data.byteOffset,4);
  if(data.length!==16+4*count+width*height||!width||!height)throw Error('Invalid field shadow atlas');
  return {key,width,height,uv:new Uint16Array(data.buffer,data.byteOffset+16,count*2),
    pixels:data.subarray(16+4*count)};
}
type Bake=ReturnType<typeof readFieldBake>;
let pending:Promise<Bake|null>|undefined;
export function preloadFieldBake(){
  return pending??=fetch(new URL('./fieldBake.bin',import.meta.url))
    .then(async r=>r.ok?readFieldBake(new Uint8Array(await r.arrayBuffer())):null)
    .catch(()=>null);
}

let leaguePending:Promise<Bake|null>|undefined;
export function preloadLeagueBake(){
  return leaguePending??=fetch(new URL('./leagueBake.bin',import.meta.url))
    .then(async r=>r.ok?readFieldBake(new Uint8Array(await r.arrayBuffer())):null)
    .catch(()=>null);
}

export function bindFieldBake(root:T.Object3D,bake:Bake|null){
  if(!bake)return;
  const {panels,key}=fieldParts(root);
  if(key!==bake.key||panels.reduce((n,m)=>n+m.geometry.attributes.position.count*2,0)!==bake.uv.length)return;
  const map=new T.DataTexture(bake.pixels,bake.width,bake.height,T.RedFormat);
  map.channel=1;
  map.minFilter=map.magFilter=T.LinearFilter;
  map.needsUpdate=true;
  let at=0;
  // Red and blue stations can instance one GLB geometry. Their neighbours
  // differ, so neither the other side nor the cached template may inherit UVs.
  const originals=panels.map(m=>({m,geometry:m.geometry,previous:m.material.aoMap}));
  for(const {m,geometry} of originals){
    const end=at+m.geometry.attributes.position.count*2;
    m.geometry=geometry.clone();
    m.geometry.setAttribute('uv1',new T.BufferAttribute(bake.uv.subarray(at,end),2,true));
    m.material.aoMap=map;
    at=end;
  }
  return {map,dispose(){
    for(const {m,geometry,previous} of originals){
      m.geometry.dispose();
      m.geometry=geometry;
      m.material.aoMap=previous;
    }
    map.dispose();
  }};
}
