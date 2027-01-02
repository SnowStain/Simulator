// bun scripts/hik/bake.ts. Keep the simplified CAD in metres and prepare
// synchronous, shared geometry for previews, match rendering and both bakers.
import * as T from 'three';
import {GLTFLoader} from 'three/examples/jsm/loaders/GLTFLoader.js';
import {mergeGeometries,mergeVertices} from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import {camera,disc,box,black,steel,edge,carbon,plate,oct} from '../tunnel_trio/parts.mjs';
import {deflateSync,strToU8} from 'fflate';
const parts=new Map<string,T.Group>();
for(const key of ['6','8','plate','connector']){
  const bytes=await Bun.file(new URL('./'+key+'.glb',import.meta.url)).arrayBuffer();
  const {scene}=await new GLTFLoader().parseAsync(bytes,'');
  parts.set(key,scene);
}
function physical(key:string){
  const obj=parts.get(key)!.clone();
  obj.scale.setScalar(1000);
  return obj;
}
const clear=new T.MeshStandardMaterial({name:'PMMA',color:0xd8f8ff,transparent:true,opacity:.085,
  roughness:.12,metalness:0,depthWrite:false,side:T.DoubleSide});
const polish=clear.clone();
polish.opacity=.44;

function shield(root:T.Object3D,x:number,w:number,h:number,dy=0){
  const shape=new T.Shape();
  const a=w/2,b=h/2,c=3;
  shape.moveTo(-a+c,-b);
  for(const [u,v] of [[a-c,-b],[a,-b+c],[a,b-c],[a-c,b],[-a+c,b],[-a,b-c],[-a,-b+c]])shape.lineTo(u,v);
  shape.closePath();
  const mounts=new T.Group();
  for(const s of [-1,1])for(const t of [-1,1]){
    const y=s*(b-5),z=t*(a-5);
    const hole=new T.Path();
    hole.absarc(-z,y,1.8,0,2*Math.PI,true);
    shape.holes.push(hole);
    disc(mounts,steel,x+2.5,y+dy,z,1.48,5,'x',16);
    disc(mounts,steel,x+5.6,y+dy,z,2.55,1.2,'x',20);
    disc(mounts,black,x+6.23,y+dy,z,1.25,.1,'x',6);
  }
  const g=new T.ExtrudeGeometry(shape,{depth:5,bevelEnabled:false,curveSegments:8});
  g.rotateY(Math.PI/2);
  const cover=new T.Mesh(g,[clear,polish]);
  cover.name='HikAcrylic5mm';
  cover.position.set(x,dy,0);
  cover.renderOrder=3;

  root.add(cover,mounts);
}


function assembly(focal:6|8,style:string){
  const rig=new T.Group();
  if(style==='lens')rig.add(physical(String(focal)));
  else if(style==='balance'){
    rig.add(physical('plate'),physical('connector'));
    const screws=new T.Group();
  // Four Ø3.2 through holes in the balance head's original acrylic plate.
  for(const y of [-11,9])for(const z of [-25,25]){
    disc(screws,steel,7.6,y,z,1.5,5,'x',12);
    disc(screws,steel,10.75,y,z,2.6,1.3,'x',16);
    disc(screws,black,11.42,y,z,1.3,.08,'x',6);
  }

    rig.add(screws);
  }else{
    // Ø39 and Ø34 barrels. Each side has 0.5 mm radial clearance.
    // The wider focusing knob protrudes through the right side slot.
    const wide=focal===6,b=wide?21.5:19,inner=b-1.5,origin=style==='origin';
    const back=origin?-48:-83;
    for(const s of [-1,1]){
      box(rig,edge,(back+2)/2,s*(b-.75),0,2-back,1.5,2*b,.5);
      if(wide&&s===1){
        for(const sign of [-1,1])box(rig,carbon,(back+2)/2,sign*13,b-.75,2-back,14,1.5);
      }else box(rig,carbon,(back+2)/2,0,s*(b-.75),2-back,inner*2,1.5,.5);
      if(origin){
        box(rig,carbon,-65.5,-1.25,s*15.25,35,32.5,1.5);
      }else{
        box(rig,black,-62,s*(14.5+inner)/2,0,25,inner-14.5,29);
        box(rig,black,-62,0,s*(14.5+inner)/2,25,29,inner-14.5);
      }
    }
    if(origin){
      box(rig,edge,-65.5,15.75,0,35,1.5,32);
      box(rig,edge,-65.5,-18.25,0,35,1.5,32);
      box(rig,black,-62,-16,0,25,3,29);
    }
    // Leave the cable outlet open behind the 8 mm camera.
    const w=style==='a234'?54:b*2;
    plate(rig,edge,3,0,0,oct(w/2,b,3),2,[[0,0,15]]).rotation.y=Math.PI/2;
    if(style==='heavy')box(rig,edge,-54,21,0,80,4,24);
    shield(rig,4,w,2*b);
  }
  rig.updateMatrixWorld(true);
  const groups=new Map<string,T.BufferGeometry[]>();
  rig.traverse(mesh=>{
    if(!(mesh instanceof T.Mesh))return;
    const src=mesh.geometry;
    for(const group of Array.isArray(mesh.material)?src.groups:[null]){
      const m=group?mesh.material[group.materialIndex!]:mesh.material;
      const name=m===polish||m.name==='Polish'?'Polish':m.transparent?'PMMA':m.name==='Coating'?'Coating':'Shell';
      const g=src.clone().applyMatrix4(mesh.matrixWorld).scale(.001,.001,.001);
      if(group)g.setIndex(Array.from({length:group.count},(_,i)=>group.start+i));
      if(!g.index)g.setIndex(Array.from({length:g.attributes.position.count},(_,i)=>i));
      g.clearGroups();
      for(const k of Object.keys(g.attributes))if(k!=='position'&&k!=='normal'&&!(k==='uv'&&name==='Coating'))g.deleteAttribute(k);
      if(name==='Shell'){
        const c=new T.Uint16BufferAttribute(new Uint16Array(g.attributes.position.count*4),4,true);
        const code=(Math.round(m.roughness*255)*256+Math.round(m.metalness*255))/65535;
        for(let i=0;i<c.count;i++)c.setXYZW(i,m.color.r,m.color.g,m.color.b,code);
        g.setAttribute('color',c);
      }
      if(!groups.has(name))groups.set(name,[]);
      groups.get(name)!.push(g);
    }
  });
  return Object.fromEntries([...groups].map(([name,geos])=>{
    const g=mergeVertices(mergeGeometries(geos),1e-7);
    return [name,g.toJSON().data];
  }));
}
// Reference vertices in the old 8 mm guard, including its low ORIGIN roof.
// Use these to cut only that assembly out of the merged pitch meshes.
function reference(low:boolean){
  const root=camera(new T.Group(),0,0,0,low),points=new Set<string>();
  root.updateMatrixWorld(true);
  root.traverse((m:T.Object3D)=>{
    if(!(m instanceof T.Mesh))return;
    const p=m.geometry.attributes.position;
    for(let i=0;i<p.count;i++)points.add(new T.Vector3().fromBufferAttribute(p,i).applyMatrix4(m.matrixWorld).toArray().map(x=>Math.round(x*100)).join(','));
  });
  return [...points];
}
const data={standard6:assembly(6,'standard'),standard8:assembly(8,'standard'),
  lens6:assembly(6,'lens'),lens8:assembly(8,'lens'),balance:assembly(8,'balance'),
  origin:assembly(6,'origin'),heavy:assembly(8,'heavy'),a234:assembly(8,'a234'),standard:reference(false),low:reference(true)};
const encoded=Buffer.from(deflateSync(strToU8(JSON.stringify(data)),{level:9})).toString('base64');
await Bun.write('frontend/src/hikParts.json',JSON.stringify(encoded)+'\n');



