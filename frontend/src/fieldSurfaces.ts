import * as THREE from 'three';
import {fieldRelief} from './fieldOcclusion';
import {touch} from './mobile/device';
import {normalPixels,renderGrain,type GrainPixels} from './fieldGrain';

export type FieldSurface='rubber'|'aggregate'|'powder'|'solid';

// The raised STEP faces carry the three inner bars on each side of #38564.
// The GLB also draws narrower strips above them. Their meshes continue up
// the base and around the high platforms, so remove only the floor triangles.
export function bindStepFloorPaint(root:THREE.Object3D){
  const restore:(()=>void)[]=[];
  const point=new THREE.Vector3();
  root.updateWorldMatrix(true,true);
  root.traverse(mesh=>{
    if(!(mesh instanceof THREE.Mesh)||!(mesh.material instanceof THREE.MeshStandardMaterial))return;
    if(mesh.material.name!=='RedFieldPaint'&&mesh.material.name!=='BlueFieldPaint')return;
    const source:THREE.BufferGeometry=mesh.geometry;
    const {index,attributes:{position}}=source;
    if(!index)return;
    // The old 920 mm overlays sit inside the longer V1.1 stripes. Include the legacy 8 mm
    // stand-off from the sloping mat, but never trim a face rising off it.
    const onMat=new Uint8Array(position.count);
    for(let i=0;i<position.count;i++){
      const {x,y,z}=point.fromBufferAttribute(position,i).applyMatrix4(mesh.matrixWorld);
      if(Math.abs(Math.abs(x)-10.27470)>.460)continue;
      const row=-Math.sign(x)*z-.020;
      const bar=THREE.MathUtils.clamp(Math.round(row/.201),-1,1);
      if(Math.abs(row-bar*.201)>.040)continue;
      const floor=.19639441*(1-Math.abs(z)/7.5);
      if(Math.abs(y-floor)<.010)onMat[i]=1;
    }
    const keep:number[]=[];
    for(let i=0;i<index.count;i+=3){
      const a=index.getX(i),b=index.getX(i+1),c=index.getX(i+2);
      if(!onMat[a]||!onMat[b]||!onMat[c])keep.push(a,b,c);
    }
    if(keep.length===index.count)return;
    // Colour and shadow passes must see the same index. Leave the cached
    // GLTF geometry untouched for other matches, replays and remounts.
    const trimmed=source.clone().setIndex(keep);
    mesh.geometry=trimmed;
    restore.push(()=>{mesh.geometry=source;trimmed.dispose();});
  });
  return ()=>{for(const undo of restore)undo();};
}

// Keep the STEP face colours and the league floor map intact.
export function setFieldSurface(m:THREE.MeshStandardMaterial):FieldSurface|undefined{
  switch(m.name){
    case 'MeasuredField':
      if(m.map)m.map.anisotropy=touch?4:8;
      m.roughness=.96;m.metalness=0;return 'rubber';
    case 'MeasuredKerb':case 'MeasuredSide':
      m.color.set(m.name==='MeasuredKerb'?'#908e90':'#767477');
      m.roughness=.91;m.metalness=0;return 'aggregate';
    case 'Step27_Powder':
      // Keep the CAD faces visible from both sides. Only the far face of
      // each solid writes depth, so the lit face never shadows itself.
      m.shadowSide=THREE.BackSide;
      m.color.setScalar(.68);m.roughness=.81;return 'powder';
    case 'RedFieldPaint':case 'BlueFieldPaint':case 'WhiteFieldPaint':case 'WarningAmber':
    case 'PadEnamel_red':case 'PadEnamel_blue':return 'solid';
  }
}

export function fieldFinish(root:THREE.Object3D,width:number,depth:number,reliefDetail:boolean){
  const surfaces=new Map<THREE.MeshStandardMaterial,FieldSurface>();
  root.traverse(mesh=>{
    if(!(mesh instanceof THREE.Mesh))return;
    for(const m of Array.isArray(mesh.material)?mesh.material:[mesh.material]){
      if(!(m instanceof THREE.MeshStandardMaterial)||surfaces.has(m))continue;
      const kind=setFieldSurface(m);
      if(kind)surfaces.set(m,kind);
    }
  });
  if(!surfaces.size)return;
  const stepFloor=root.getObjectByName('StepFloor')?.userData.stepInstance===38564;
  const {grain,normal}=fieldGrain(reliefDetail),relief=fieldRelief(root,width,depth);
  return {surfaces,relief,grain,normal,stepFloor,dispose(){
    relief.map.dispose();grain.dispose();normal?.dispose();
  }};
}

// Ground markings are independent of the grain. Only the procedural
// microtexture needs a smaller backing buffer on touch devices.
const SIZE=touch?512:1024;
export function grainNormals(heights:Float32Array,size:number){
  return normalTexture(normalPixels(heights,size),size);
}
function normalTexture(pixels:Uint8ClampedArray,size:number){
  const map=new THREE.DataTexture(new Uint8Array(pixels.buffer),size,size);
  map.flipY=true;map.wrapS=map.wrapT=THREE.RepeatWrapping;
  map.generateMipmaps=true;map.minFilter=THREE.LinearMipmapLinearFilter;
  map.magFilter=THREE.LinearFilter;map.anisotropy=touch?2:4;map.needsUpdate=true;
  return map;
}

// Keep the original pigment independent of the normal and AO channels.
let cachedGrain:THREE.CanvasTexture|undefined,cachedNormal:THREE.DataTexture|undefined;
export function cacheFieldGrain({pigment,normal}:GrainPixels){
  const canvas=document.createElement('canvas');
  canvas.width=canvas.height=SIZE;
  canvas.getContext('2d')!.putImageData(new ImageData(pigment,SIZE,SIZE),0,0);
  const t=new THREE.CanvasTexture(canvas);
  t.colorSpace=THREE.NoColorSpace;t.wrapS=t.wrapT=THREE.RepeatWrapping;t.anisotropy=touch?2:8;
  cachedGrain=t;
  if(normal)cachedNormal=normalTexture(normal,SIZE);
}
function fieldGrain(detail:boolean){
  if(!cachedGrain||(detail&&!cachedNormal))cacheFieldGrain(renderGrain(touch,detail));
  return {grain:cachedGrain!.clone(),normal:detail?cachedNormal?.clone():undefined};
}
