import * as T from 'three';
import {inflateSync,strFromU8} from 'fflate';
import packed from './hikParts.json';
import catalog from '../../player/catalog.json';
import {mergeGeometries} from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import {focalLength} from './hikOptics';

const {models,builtin_skins}=catalog['drive/models'];
const ground=new Map(Object.values(models).filter(m=>m.role!=='aerial').map(m=>[m.asset,m.role]));
for(const skin of builtin_skins){
  const base=models[String(skin.base_model) as keyof typeof models];
  if(base.role!=='aerial')ground.set(skin.asset,base.role);
}

// The 8 mm donor ends in a flat disk. Represent the lens coating with a
// material rather than extra discs, rings or highlights in the geometry.
function coating(key:6|8){
  return new T.ShaderMaterial({
    uniforms:{aperture:{value:key===8?9.25/16.25:1}},
    vertexShader:`
      varying vec2 coord;
      varying vec3 sight;
      void main(){
        coord=2.*uv-1.;
        vec3 eye=(modelViewMatrix*vec4(position,1.)).xyz;
        sight=normalize(-eye);
        gl_Position=projectionMatrix*vec4(eye,1.);
      }`,
    fragmentShader:`
      varying vec2 coord;
      varying vec3 sight;
      uniform float aperture;
      void main(){
        vec2 u=coord/aperture;
        float r=length(u);
        vec3 rim=vec3(.011,.013,.017)+.016*smoothstep(.96,1.,r)*vec3(1.);
        vec3 col=mix(vec3(.001,.003,.008),vec3(.009,.042,.060),smoothstep(.31,.65,r));
        col+=vec3(.06,.048,.15)*pow(max(0.,1.-abs(r-.79)),16.);
        col+=vec3(.025,.105,.13)*pow(max(0.,1.-abs(r-.95)),25.);
        vec2 reflection=(u-vec2(-.29,.4))*.9+sight.xy;
        col+=vec3(.27,.54,.69)*exp(-dot(reflection,reflection)*20.);
        col+=vec3(.16,.23,.35)*exp(-length((u+vec2(-.33,.47))*vec2(1.,2.))*10.);
        gl_FragColor=vec4(mix(col,rim,smoothstep(.97,1.,r)),1.);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`
  });
}


type Style='balance'|'standard6'|'standard8'|'a234'|'heavy'|'origin';
type Data=Record<Style|'lens6'|'lens8',Record<string,T.BufferGeometryJSON['data']>>&{standard:string[],low:string[]};
let parts:Data;
const templates=new Map<string,T.Group>();
function assembly(style:Style,focal:6|8){
  const id=style+focal;
  const existing=templates.get(id);
  if(existing)return existing.clone();
  const loader=new T.BufferGeometryLoader();
  const load=(data:T.BufferGeometryJSON['data'])=>loader.parse({data} as T.BufferGeometryJSON);
  const lens=parts[focal===6?'lens6':'lens8'],frame=parts[style];
  const rig=new T.Group();
  rig.name='HikCamera';
  rig.userData.focalMm=focal;
  const shell=mergeGeometries([load(lens.Shell),load(frame.Shell)]);
  const material=new T.MeshStandardMaterial({name:'RobotMatteGraphite',vertexColors:true});
  const glass=new T.Mesh(load(lens.Coating),coating(focal));
  glass.name='HikCoating';
  rig.add(new T.Mesh(shell,material),glass);
  const cover=new T.Group();
  cover.name='HikAcrylic5mm';
  for(const name of ['PMMA','Polish']){
    const panel=new T.Mesh(load(frame[name]),new T.MeshStandardMaterial({
      name,color:0xd8f8ff,transparent:true,opacity:name==='PMMA'?.085:.44,roughness:.12,
      metalness:0,depthWrite:false,side:T.DoubleSide}));
    panel.renderOrder=3;
    panel.userData.clearOpticalWindow=true;
    cover.add(panel);
  }
  rig.add(cover);
  templates.set(id,rig);
  return rig.clone();
}
// Remove the old objective solids only. The donor combines unrelated hardware
// into one material primitive. Reject partial triangles and leave all other
// indices, vertex data and the source scene intact.
function removeSolids(head:T.Object3D,name:string,regions:number[][]){
  const mesh=head.getObjectByName(name) as T.Mesh;
  const original=mesh.geometry;
  const matrix=new T.Matrix4().copy(head.matrixWorld).invert().multiply(mesh.matrixWorld);
  const p=original.getAttribute('position'), v=new T.Vector3();
  const ids=original.index?.array??Uint32Array.from({length:p.count},(_,i)=>i);
  const selected=new Uint8Array(p.count);
  for(let i=0;i<p.count;i++){
    v.fromBufferAttribute(p,i).applyMatrix4(matrix).multiplyScalar(1000);
    selected[i]=+regions.some(([x,y,z,X,Y,Z])=>v.x>=x&&v.x<=X&&v.y>=y&&v.y<=Y&&v.z>=z&&v.z<=Z);
  }
  const keep:number[]=[];
  for(let i=0;i<ids.length;i+=3){
    const a=ids[i],b=ids[i+1],c=ids[i+2];
    if(!selected[a]||!selected[b]||!selected[c])keep.push(a,b,c);
  }
  if(keep.length===ids.length||original.groups.length)throw Error('相机网格与装配记录不一致 '+name);
  if(!keep.length){mesh.removeFromParent();return;}
  const g=original.clone();
  g.setIndex(keep);
  mesh.geometry=g;
}


// Compare actual vertices in the old camera frame with the exported guard.
// No name-based removal of the parent: NJUST and TDT share it with the gun.
const references=new Map<string,Set<string>>();
function removeGuard(parent:T.Object3D,origin:T.Vector3,low:boolean){
  const key=low?'low':'standard';
  if(!references.has(key))references.set(key,new Set(parts[key]));
  const points=references.get(key)!;
  const inverse=parent.matrixWorld.clone().invert();
  const meshes:T.Mesh[]=[];
  parent.traverse(o=>{if(o instanceof T.Mesh)meshes.push(o);});
  let removed=0;
  for(const mesh of meshes){
    const mat=inverse.clone().multiply(mesh.matrixWorld);
    const src=mesh.geometry,p=src.attributes.position,v=new T.Vector3();
    const index=src.index?.array??Uint32Array.from({length:p.count},(_,i)=>i);
    const mask=new Uint8Array(p.count);
    for(let i=0;i<p.count;i++){
      v.fromBufferAttribute(p,i).applyMatrix4(mat).sub(origin).multiplyScalar(1000);
      if(v.x< -87.1||v.x>5.3||Math.abs(v.y)>19.1||Math.abs(v.z)>19.1)continue;
      const x=Math.round(v.x*100),y=Math.round(v.y*100),z=Math.round(v.z*100);
      // GLB positions are stored as float32 metres. Tolerate one last
      // decimal of the 0.01 mm reference after transformation.
      outer:for(const dx of [0,1,-1])for(const dy of [0,1,-1])for(const dz of [0,1,-1])
        if(points.has([x+dx,y+dy,z+dz].join(','))){mask[i]=1;break outer;}
    }
    const keep:number[]=[];
    for(let i=0;i<index.length;i+=3){
      const a=index[i],b=index[i+1],c=index[i+2];
      if(mask[a]&&mask[b]&&mask[c])removed++;
      else keep.push(a,b,c);
    }
    if(keep.length===index.length)continue;
    if(!keep.length)mesh.removeFromParent();
    else{
      if(src.groups.length)throw Error('Unexpected camera material groups');
      mesh.geometry=src.clone();
      mesh.geometry.setIndex(keep);
    }
  }
  if(!removed)throw Error('Missing source guard '+parent.name);
}

export function installHik(asset:T.Object3D,url:string){
  const role=ground.get(url);
  if(!role||asset.getObjectByName('HikCamera'))return asset;
  parts??=JSON.parse(strFromU8(inflateSync(Uint8Array.from(atob(packed),c=>c.charCodeAt(0)))));
  const focal=focalLength(role);
  const get=(name:string)=>asset.getObjectByName(name);
  asset.updateWorldMatrix(true,true);
  const kind=get('Chassis')?.userData.rm27,launcher=get('HCLauncher'),cad=get('GunPitch_CAD');
  const pitch=get('GunPitch')!;
  function mount(parent:T.Object3D,style:Style,x=0,y=0,z=0){
    const rig=assembly(style,focal);
    rig.position.set(x*.001,y*.001,z*.001);
    parent.add(rig);
  }
  if(launcher){
    const pivot=new T.Group();
    pivot.name='HeavyAimLens';
    pivot.position.set(.282,-.055,0);
    launcher.add(pivot);
    mount(pivot,'heavy');
  }else if(cad&&(kind==='balance'||kind==='dogleg')){
    // Upper objective and old 60 x 48 x 3 shield. The VT03 below tops out at 71.15.
    removeSolids(cad,'GunPitch_CAD_1',[[22.49,82.99,-18.51,63.41,119.01,18.51],
      [69.49,75.99,-30.01,72.51,124.01,30.01]]);
    removeSolids(cad,'GunPitch_CAD_2',[[59.49,87.99,-13.01,62.51,114.01,13.01]]);
    mount(cad,'balance',64.4,101,0);
  }else if(kind==='A234'){
    removeSolids(pitch,'GunPitch_Black',[[106.78,-10.82,-77.43,164.20,18.22,-48.36],
      [160.16,-15.82,-82.15,206.20,23.22,-43.42]]);
    get('GunPitch_Optic')!.removeFromParent();
    get('GunPitch_Lens')!.removeFromParent();
    mount(pitch,'a234',206.18,3.7,-62.9);
  }else if(kind==='omni'&&cad){
    // Barrel in the shipped 2733 mesh, measured in the pitch frame.
    removeSolids(cad,'GunPitch_CAD_1',[[82.21,27.13,-79.30,139.63,56.17,-50.24],
      [135.59,22.21,-84.26,181.63,61.09,-45.28]]);
    mount(cad,'standard6',181.613,41.65,-64.77);
  }else{
    const origin=kind==='ORIGIN';
    const node=origin?get('OriginAimLens')!:kind==='NJUST'?get('OpticFrame')!:kind==='TDT'?pitch:get('AimCamera')!;
    const offset=kind==='NJUST'?new T.Vector3(.031,-.001,0):kind==='TDT'?new T.Vector3(.155,-.029,0):new T.Vector3();
    removeGuard(origin?get('OriginAimCamera')!:node,origin?node.position:offset,origin);
    // Keep the wide barrel ahead of the stepped bridge and the knob
    // beside the VT03 foot. Only this carrier has the low folding roof.
    if(origin){
      node.position.add(new T.Vector3(.036,0,-.00365));
      mount(node,'origin');
    }else mount(node,focal===6?'standard6':'standard8',offset.x*1000,offset.y*1000,offset.z*1000);
  }
  return asset;
}

