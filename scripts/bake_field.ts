// bun scripts/bake_field.ts
import {readFile,writeFile} from 'node:fs/promises';
import {availableParallelism} from 'node:os';
import * as T from 'three';
import {GLTFLoader} from 'three/examples/jsm/loaders/GLTFLoader.js';
import {deflateSync} from 'fflate';
import {fieldParts} from '../frontend/src/fieldBake';
import {removeStaticDartStations} from '../frontend/src/dartStations';

// bun scripts/bake_field.ts --rmul uses the two STEP batches, never the
// control indicators, robots or venue. Keep the UC input and output separate.
const league=process.argv.includes('--rmul');
async function source(){
  if(league){
    const {createLeagueField}=await import('../frontend/src/leagueField');
    const court=JSON.parse(await readFile('config/rmul2027.json','utf8'));
    return createLeagueField(court).root;
  }
  const loader=new GLTFLoader().register(()=>({name:'geometryOnly',loadTexture:async()=>new T.Texture()}));
  const bytes=await readFile('frontend/public/assets/map-rmuc2027-terrain.glb');
  const {scene}=await loader.parseAsync(Uint8Array.from(bytes).buffer,'');
  // These have separate renderers in CourtMap and can move during the match.
  removeStaticDartStations(scene);
  for(const name of ['StepBase_red','StepBase_blue','StepOutpost_red','StepOutpost_blue'])scene.getObjectByName(name)?.removeFromParent();
  return scene;
}
const scene=await source();
const {solids,panels,key}=fieldParts(scene);
const points:T.Vector3[]=[],indices:number[]=[];
const charts:{tri:number[];coords:Map<number,T.Vector2>;w:number;h:number;left:number;top:number}[]=[];
let panelCount=0;
const density=league?80:72,pad=3;
for(const mesh of [...panels,...solids.filter(o=>!panels.includes(o))]){
  const base=points.length,pos=mesh.geometry.attributes.position,index=mesh.geometry.index!;
  const ids=Array.from(index.array,i=>base+i);
  for(let i=0;i<pos.count;i++)points.push(new T.Vector3().fromBufferAttribute(pos,i).applyMatrix4(mesh.matrixWorld));
  for(const i of ids)indices.push(i);
  if(!panels.includes(mesh))continue;
  panelCount=points.length;
  // The CAD export splits vertices at hard edges. Give each connected
  // surface its own planar chart. No changes to indices or source GLB.
  const parent=new Map<number,number>();
  function root(i:number):number{
    const p=parent.get(i);
    if(p===undefined)return i;
    const r=root(p);parent.set(i,r);return r;
  }
  for(let j=0;j<ids.length;j+=3)for(const k of [1,2]){
    const a=root(ids[j]),b=root(ids[j+k]);
    if(a!==b)parent.set(b,a);
  }
  const groups=new Map<number,number[]>();
  for(const i of ids){
    const r=root(i);
    if(!groups.has(r))groups.set(r,[]);
    groups.get(r)!.push(i);
  }
  for(const tri of groups.values()){
    const normal=new T.Vector3(),face=new T.Triangle();
    let largest=0;
    for(let i=0;i<tri.length;i+=3){
      face.set(points[tri[i]],points[tri[i+1]],points[tri[i+2]]);
      if(face.getArea()>largest){largest=face.getArea();face.getNormal(normal);}
    }
    if(largest<1e-10)continue;
    const u=Math.abs(normal.y)>.95?new T.Vector3(1,0,0):new T.Vector3(0,1,0);
    u.cross(normal).normalize();
    const v=new T.Vector3().crossVectors(normal,u);
    const coords=new Map<number,T.Vector2>(),box=new T.Box2();
    for(const j of new Set(tri)){
      const p=points[j],st=new T.Vector2(u.dot(p),v.dot(p)).multiplyScalar(density);
      coords.set(j,st);box.expandByPoint(st);
    }
    const size=box.getSize(new T.Vector2());
    // Put the first ray half a texel inside a panel. A ray starting
    // exactly on a perpendicular neighbour can miss it and leave a lit seam.
    const w=Math.ceil(size.x),h=Math.ceil(size.y);
    if(!w||!h)continue;
    const scale=new T.Vector2(w/size.x,h/size.y);
    for(const st of coords.values())st.sub(box.min).multiply(scale).addScalar(pad-.5);
    charts.push({tri,coords,w:w+2*pad,h:h+2*pad,left:0,top:0});
  }
}
const width=1536;
let left=0,top=0,row=0;
for(const chart of charts.sort((a,b)=>b.h-a.h)){
  if(chart.w>width)throw Error('Oversize field chart');
  if(left+chart.w>width){left=0;top+=row;row=0;}
  chart.left=left;chart.top=top;left+=chart.w;row=Math.max(row,chart.h);
}
const height=top+row;
const uv=new Uint16Array(panelCount*2),used=new Uint8Array(width*height);
const samples:number[]=[],face=new T.Triangle(),n=new T.Vector3(),p=n.clone();
let area=0,folded=0;
for(const {left,top,tri,coords} of charts){
  for(const [i,s] of coords){
    uv[2*i]=Math.round((s.x+left+.5)*65535/width);
    uv[2*i+1]=Math.round((s.y+top+.5)*65535/height);
  }
  for(let j=0;j<tri.length;j+=3){
    const [a,b,c]=tri.slice(j,j+3),A=coords.get(a)!,B=coords.get(b)!,C=coords.get(c)!;
    face.set(points[a],points[b],points[c]);face.getNormal(n);
    const e=B.clone().sub(A),f=C.clone().sub(A),det=e.cross(f);
    area+=face.getArea();
    if(det<=1e-8){folded+=face.getArea();continue;}
    const box=new T.Box2().setFromPoints([A,B,C]);
    for(let y=Math.ceil(box.min.y);y<=box.max.y;y++)for(let x=Math.ceil(box.min.x);x<=box.max.x;x++){
      const k=(y+top)*width+x+left;
      if(used[k])continue;
      const v=((x-A.x)*f.y-(y-A.y)*f.x)/det,w=(e.x*(y-A.y)-e.y*(x-A.x))/det;
      if(v< -1e-6||w< -1e-6||v+w>1.000001)continue;
      p.copy(face.a).multiplyScalar(1-v-w).addScaledVector(face.b,v).addScaledVector(face.c,w);
      samples.push(p.x,p.y,p.z,n.x,n.y,n.z,k);used[k]=1;
    }
  }
}
console.log({key,panels:panels.length,charts:charts.length,width,height,area,folded,samples:samples.length/7});
const position=Float32Array.from(points.flatMap(v=>v.toArray())),index=Uint32Array.from(indices);
const pixels=new Uint8Array(width*height).fill(255);
const workers=Math.min(6,availableParallelism());
const part=7*Math.ceil(samples.length/(7*workers));
await Promise.all(Array.from({length:workers},async(_,i)=>{
  const batch=Float32Array.from(samples.slice(i*part,(i+1)*part));
  const worker=new Worker(new URL('./field_bake_worker.ts',import.meta.url));
  try{
    const shade=await new Promise<Uint8Array>((resolve,reject)=>{
      worker.onmessage=e=>resolve(e.data);
      worker.onerror=e=>reject(Error(e.message));
      worker.postMessage({position,index,samples:batch,reach:league?.68:.36});
    });
    shade.forEach((value,j)=>pixels[batch[7*j+6]]=value);
    console.log('Baked',i,shade.length);
  }finally{worker.terminate();}
}));
// Dilate before filtering, so opposite sides of a step never bleed together.
for(let pass=1;pass<=pad;pass++){
  for(let j=0;j<pixels.length;j++)if(!used[j]){
    for(const d of [-1,1,-width,width]){
      const k=j+d;
      if(used[k]&&used[k]<=pass){pixels[j]=pixels[k];used[j]=pass+1;break;}
    }
  }
}
const smooth=pixels.slice();
for(let j=width+1;j<pixels.length-width-1;j++)if(used[j]){
  const value=4*pixels[j]+2*(pixels[j-1]+pixels[j+1]+pixels[j-width]+pixels[j+width])
    +pixels[j-width-1]+pixels[j-width+1]+pixels[j+width-1]+pixels[j+width+1];
  smooth[j]=Math.round(value/16);
}
const header=new Uint32Array([key,width,height,panelCount]);
const file=deflateSync(Buffer.concat([Buffer.from(header.buffer),Buffer.from(uv.buffer),smooth]),{level:9});
await writeFile(league?'frontend/src/leagueBake.bin':'frontend/src/fieldBake.bin',file);
console.log('Atlas bytes',file.length);
