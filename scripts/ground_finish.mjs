// node scripts/ground_finish.mjs — refresh the three CAD rigs from their tracked
// exports. build_heavy_concept.mjs applies the same bake to the fourth rig.
// After changes also bake_robot_lod.ts and refresh robotAssetUrl revisions.
import {execFileSync} from 'node:child_process';
import {writeFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createHash} from 'node:crypto';
import {Color,BufferAttribute,BufferGeometry,Vector3,Ray,DoubleSide} from 'three';
import {MeshBVH} from 'three-mesh-bvh';
import {MeshoptSimplifier as opt} from 'meshoptimizer';
import {dress} from './ground_parts.mjs';
await opt.ready;
opt.useExperimentalFeatures=true;

// Albedo, roughness, metallic. Values matched visually to the competition
// photographs. Preserve the separation between dark anodising and rubber.
const finishes=new Map([
  [0x20232d,[0x24252a,.40,.31]], [0x404653,[0x414249,.36,.52]],
  [0x0c0f16,[0x17171a,.59,.10]], [0x11151d,[0x131315,.72,.04]],
  [0x11151b,[0x272629,.86,.015]],[0x0c1013,[0x17171a,.74,.04]],
  [0x947acb,[0x9071b9,.32,.54]], [0x5f508b,[0x624b83,.36,.52]],
  [0xc9ccd2,[0xcccac3,.32,.74]], [0x89909c,[0x86888c,.34,.69]],
  [0xf6bf63,[0xddbb81,.32,.66]], [0xd39544,[0xaf7943,.36,.64]],
  [0x204564,[0x184860,.14,.27]], [0x112136,[0x142538,.22,.25]],
  [0x234967,[0x235272,.18,.32]], [0x63badd,[0x85d6e4,.17,.37]],
  [0xe3d6af,[0xe6e0bf,.66,.025]],[0xe2e6eb,[0xd5d6d4,.60,.12]],
  [0xfaf9f2,[0xfaf9f2,.76,.015]],
].map(([k,[rgb,r,m]])=>[k,[...new Color(rgb).toArray(),Math.round(255*r)*256+Math.round(255*m)]]));

// Identify whole solids (even across hard-normal seams). Match the exact
// donor's local dimensions, never delete triangles by a world-space crop.
function removeProxies(p,ix,omni){
  const weld=new Map(),parent=[];
  for(let i=0;i<p.length;i+=3){
    const key=p.slice(i,i+3).map(x=>Math.round(x*1e5)).join();
    if(!weld.has(key))weld.set(key,i/3);
    parent.push(weld.get(key));
  }
  const root=i=>parent[i]===i?i:(parent[i]=root(parent[i]));
  for(let j=0;j<ix.length;j+=3){
    const i=root(ix[j]);parent[root(ix[j+1])]=i;parent[root(ix[j+2])]=i;
  }
  const groups=new Map();
  for(const i of ix){
    const r=root(i);
    if(!groups.has(r))groups.set(r,{min:[1,1,1],max:[-1,-1,-1],ids:[]});
    const {min,max,ids}=groups.get(r);
    for(let c=0;c<3;c++){min[c]=Math.min(min[c],p[i*3+c]);max[c]=Math.max(max[c],p[i*3+c]);}
    ids.push(i);
  }
  const discard=new Set(['237,6,127','216,160,5.5','60,19,60','42,24,42','34,3,34','155,26,16','35,9,64','50,39,65']);
  const keep=[];
  let replaced;
  for(const {min,max,ids} of groups.values()){
    const size=max.map((v,k)=>Math.round((v-min[k])*1e4)/10);
    const z=Math.round(Math.abs(max[2]+min[2])*5000)/10;
    if(omni){
      // Only the cable envelope and the approximate mounting plate.
      const center=max.map((v,k)=>Math.round((v+min[k])*5000)/10);
      const solid=[...center,...size].join();
      if(solid==='5,33,-1,136,23,16'||solid==='110,18,-1,60,2,59'){
        if(replaced)throw Error('Duplicate VT03 donor geometry');
        replaced=new Set(ids);
        continue;
      }
    }else if(discard.has(size.join())||((z===34||z===34.9)&&size[0]<=5))continue;
    if(!omni)keep.push(...ids);
  }
  if(omni&&!replaced)throw Error('Missing VT03 donor geometry');
  return omni?ix.filter(i=>!replaced.has(i)):keep;
}

// Local cavity shading only. A moving link never bakes its shadow into the
// adjoining link. The BVH may reorder indices, so trace on a private copy.
function occlude(positions,normals,indices,colors){
  const g=new BufferGeometry();
  g.setAttribute('position',new BufferAttribute(positions,3));
  g.setIndex(new BufferAttribute(indices.slice(),1));
  const bvh=new MeshBVH(g),ray=new Ray(),n=new Vector3();
  const dirs=[];
  for(let i=-1;i<=1;i++)for(let j=-1;j<=1;j++)for(let k=-1;k<=1;k++)
    if(i||j||k)dirs.push(new Vector3(i,j,k).normalize());
  for(let i=0;i<positions.length/3;i++){
    n.fromArray(normals,3*i);
    ray.origin.fromArray(positions,3*i).addScaledVector(n,.00065);
    let blocked=0,total=0;
    for(const dir of dirs){
      const weight=n.dot(dir);if(weight<.1)continue;
      total+=weight;ray.direction.copy(dir);
      const hit=bvh.raycastFirst(ray,DoubleSide,.0005,.055);
      if(hit)blocked+=weight*(1-hit.distance/.055);
    }
    const shade=total?1-.54*blocked/total:1;
    for(let j=0;j<3;j++)colors[4*i+j]=Math.round(colors[4*i+j]*shade);
  }
}

function refinish(id,node,material,doc,p,n,c,indices){
  const head=node==='GunPitch_CAD'&&(id===305||id===2771);
  const omni=id===2733&&node==='GunPitch_CAD';
  let ix=head||omni?removeProxies(p,indices,omni):indices;
  // Recover the hardware budget from tessellated cylinders and sub-mm
  // fasteners. Do this before adding the new cutouts and their hard edges.
  const error=id===305?.00082:id===2711?.00076:.00048;
  // balancePitch.ts splits exactly this original index stream into neck and bridge.
  const neck=id===305&&node==='Turret_CAD'&&material==='RobotMatteGraphite';
  if(!neck&&ix.length>300){
    const source=Uint32Array.from(ix),pos=Float32Array.from(p);
    const [reduced]=opt.simplify(source,pos,3,0,head?Math.min(error,.00035):error,['ErrorAbsolute','Prune']);
    if(reduced.length)ix=Array.from(reduced);
  }
  for(const {g,color} of dress(id,node,material,doc)){
    const base=p.length/3;
    const pigment=new Color(color).toArray();
    for(const v of g.attributes.position.array)p.push(v*.001);
    for(const v of g.attributes.normal.array)n.push(v);
    for(let i=0;i<g.attributes.position.count;i++)c.push(...pigment);
    for(const j of g.index.array)ix.push(j+base);
  }
  const compact=Uint32Array.from(ix);
  const [remap,count]=neck?[Uint32Array.from({length:p.length/3},(_,i)=>i),p.length/3]:opt.compactMesh(compact);
  const positions=new Float32Array(count*3),normals=new Float32Array(count*3);
  const colors=new Uint16Array(count*4),rgb=new Color();
  for(let i=0;i<remap.length;i++){
    const dst=remap[i];if(dst>=count)continue;
    for(let k=0;k<3;k++){
      positions[dst*3+k]=p[i*3+k];normals[dst*3+k]=n[i*3+k];
    }
    let key=rgb.fromArray(c,3*i).getHex();
    // Eight socket heads on the outer face of each heavy drive wheel.
    if(id===2711&&['HCWheel0','HCWheel1','HCWheel2','HCWheel3'].includes(node)&&key===0x0c0f16&&
       Math.hypot(p[i*3],p[i*3+1])>.035)key=0x89909c;
    if(id===2771&&['Wheel_0_CAD','Wheel_1_CAD','Wheel_2_CAD','Wheel_3_CAD'].includes(node)&&
       key===0x0c0f16&&Math.hypot(p[i*3],p[i*3+1])>.040)key=0x89909c;
    const finish=finishes.get(key);
    if(!finish)throw Error('Missing finish '+key.toString(16));
    for(let k=0;k<3;k++)colors[dst*4+k]=Math.round(finish[k]*65535);
    colors[dst*4+3]=finish[3];
  }
  occlude(positions,normals,compact,colors);
  return {positions,normals,colors,indices:count>65535?compact:Uint16Array.from(compact)};
}

// Keep the original node graph, extras, materials and pivots byte-for-byte
// in meaning, replacing only the four geometry streams of painted primitives.
export function bakeGround(input,id){
  const b=Buffer.from(input),length=b.readUInt32LE(12);
  const doc=JSON.parse(b.toString('utf8',20,length+20));
  const {accessors,bufferViews}=doc;
  if(new Set(accessors.map(a=>a.bufferView)).size!==accessors.length||doc.buffers.length!==1)throw Error('Shared or external streams');
  const streams=bufferViews.map(v=>b.subarray(28+length+v.byteOffset,28+length+v.byteOffset+v.byteLength));
  function values(i){
    const a=accessors[i],s=streams[a.bufferView];
    if(a.byteOffset||a.normalized)throw Error('Expected unbaked CAD stream');
    const type=({5126:Float32Array,5123:Uint16Array,5125:Uint32Array})[a.componentType];
    return Array.from(new type(s.buffer,s.byteOffset,a.count*(a.type==='SCALAR'?1:3)));
  }
  function update(i,data,size){
    const a=accessors[i],v=bufferViews[a.bufferView];
    a.type=size===1?'SCALAR':size===4?'VEC4':'VEC3';
    a.count=data.length/size;
    a.componentType=data instanceof Float32Array?5126:data instanceof Uint32Array?5125:5123;
    if(size===4)a.normalized=true;
    if(v.byteStride)v.byteStride=size*data.BYTES_PER_ELEMENT;
    if(a.min||a.max){
      a.min=Array(size).fill(Infinity);a.max=Array(size).fill(-Infinity);
      data.forEach((x,j)=>{const k=j%size;a.min[k]=Math.min(a.min[k],x);a.max[k]=Math.max(a.max[k],x);});
    }
    streams[a.bufferView]=Buffer.from(data.buffer,data.byteOffset,data.byteLength);
  }
  // The dogleg has the same head vertex stream as the 305 after the first
  // three bearing cylinders (1152 indices) and shim (384). Apply the same
  // split as balancePitch.ts at export, adding no motion nodes or draws.
  const components=new Map();
  if(id===2771){
    const get=name=>doc.nodes.find(n=>n.name===name);
    const pitch=get('GunPitch').translation;
    for(const from of doc.meshes[get('Turret_CAD').mesh].primitives){
      const alloy=doc.materials[from.material].name==='MachinedAlloy';
      const offset=alloy?384:1152,idx=values(from.indices);
      if(idx.length!==offset+(alloy?3576:8952))throw Error('Dogleg head topology changed');
      const moving=[],fixed=[];
      idx.forEach((v,i)=>{
        const t=i-offset;
        (t<0||(!alloy&&(t<600||(t>=3072&&t<3384)))?fixed:moving).push(v);
      });
      components.set(from,{ix:fixed});
      const to=doc.meshes[get('GunPitch_CAD').mesh].primitives.find(p=>p.material===from.material);
      const attrs=from.attributes;
      components.set(to,{ix:values(to.indices),moving,
        p:values(attrs.POSITION).map((x,i)=>x-pitch[i%3]),n:values(attrs.NORMAL),c:values(attrs.COLOR_0)});
    }
  }
  let triangles=0,vertices=0;
  for(const node of doc.nodes){
    if(node.mesh===undefined)continue;
    const key=node.name||doc.nodes.find(n=>n.children?.includes(doc.nodes.indexOf(node))).name;
    for(const p of doc.meshes[node.mesh].primitives){
      const mat=doc.materials[p.material].name;
      const {POSITION,NORMAL,COLOR_0}=p.attributes;
      if(id===2711&&mat==='TeamGlow'){
        const [lamp]=opt.simplify(Uint32Array.from(values(p.indices)),Float32Array.from(values(POSITION)),
          3,0,key==='Chassis'?.0012:.00045,['ErrorAbsolute']);
        if(lamp.length)update(p.indices,Uint16Array.from(lamp),1);
      }
      if(mat==='RobotMatteGraphite'||mat==='MachinedAlloy'){
        const part=components.get(p);
        const pos=values(POSITION),norm=values(NORMAL),rgb=values(COLOR_0),ix=part?.ix??values(p.indices);
        if(part?.moving){
          const base=pos.length/3;
          ix.push(...part.moving.map(i=>base+i));
          pos.push(...part.p);norm.push(...part.n);rgb.push(...part.c);
        }
        const mesh=refinish(id,key,mat,doc,pos,norm,rgb,ix);
        update(POSITION,mesh.positions,3);update(NORMAL,mesh.normals,3);
        update(COLOR_0,mesh.colors,4);update(p.indices,mesh.indices,1);
      }
      triangles+=accessors[p.indices].count/3;vertices+=accessors[POSITION].count;
    }
  }
  let size=0;
  const chunks=[];
  bufferViews.forEach((v,i)=>{
    v.byteOffset=size;v.byteLength=streams[i].length;
    chunks.push(streams[i],Buffer.alloc((-v.byteLength)&3));
    size+=(v.byteLength+3)&~3;
  });
  doc.buffers[0].byteLength=size;
  const json=Buffer.from(JSON.stringify(doc)),pad=Buffer.alloc((-json.length)&3,32);
  const jl=json.length+pad.length;
  const header=Buffer.from(new Uint32Array([0x46546c67,2,jl+size+28,jl,0x4e4f534a]).buffer);
  const bin=Buffer.from(new Uint32Array([size,0x004e4942]).buffer);
  const output=Buffer.concat([header,json,pad,bin,...chunks]);
  console.log(id,triangles,'triangles',vertices,'vertices',output.length,'bytes',createHash('sha256').update(output).digest('hex').slice(0,12));
  return output;
}

if(process.argv[1]&&fileURLToPath(import.meta.url)===resolve(process.argv[1])){
  for(const [id,file] of [[305,'rm27/balance.glb'],[2733,'robot-2733-spec2027.glb'],[2771,'rm27/robot-2771-spec2027.glb']]){
    const path='frontend/public/assets/'+file;
    const src=execFileSync('git',['show','c651a3845dd47783f8f1ed578888cfab9b1176d4:'+path],{maxBuffer:8<<20});
    writeFileSync(path,bakeGround(src,id));
  }
}
