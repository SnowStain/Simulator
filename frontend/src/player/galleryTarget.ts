import * as T from 'three';
import {mergeGeometries} from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import {mountGalleryPlate} from '../matrixArmor';
import {insertSidePlate} from '../sidePlate';
import {applyArmorNumber} from '../robotRig';
import {displayScale} from './hangarView';

// One vertex-coloured chassis batch and four independently lit scoring faces.
export function galleryTarget(blue:boolean,height:number){
  const root=new T.Group(),parts:T.BufferGeometry[]=[];
  root.scale.setScalar(displayScale);
  const trim=blue?0x449cff:0xff4940;
  function part(g:T.BufferGeometry,color:number,x:number,y:number,z:number){
    const c=new T.Color(color),n=g.getAttribute('position').count;
    const colors=new Float32Array(n*3);
    for(let i=0;i<n;i++)c.toArray(colors,i*3);
    g.setAttribute('color',new T.BufferAttribute(colors,3));
    parts.push(g.translate(x,y,z));
  }
  const deck=(y:number,r:number,h:number,color:number)=>
    part(new T.CylinderGeometry(r,r,h,8).rotateY(Math.PI/8),color,0,y,0);
  deck(.102,.21,.07,0x262338);
  deck(.144,.195,.015,trim);
  deck(.164,.18,.025,0x908ca8);
  deck(height,.154,.126,0x252335);
  deck(height+.07,.164,.014,trim);
  deck(height+.087,.14,.019,0xbab6d0);
  deck(height+.11,.066,.032,0x322e46);
  for(const a of [-1,1])for(const b of [-1,1]){
    const x=a*.124,z=b*.157;
    part(new T.CylinderGeometry(.067,.067,.051,16).rotateX(Math.PI/2),0x11111b,x,.07,z);
    part(new T.CylinderGeometry(.039,.039,.056,12).rotateX(Math.PI/2),trim,x,.07,z);
    part(new T.BoxGeometry(.024,height-.154,.024),0x79778a,x*.61,(height+.154)/2,z*.49);
  }
  const shell=new T.Mesh(mergeGeometries(parts),new T.MeshStandardMaterial({vertexColors:true,roughness:.62,transparent:true}));
  root.add(shell);
  const panels=Array.from({length:4},(_,i)=>{
    const panel=new T.Group();
    panel.rotation.y=i*Math.PI/2;
    panel.translateZ(.174);panel.position.y=height;
    root.add(panel);
    return panel;
  });
  const faces:T.MeshStandardMaterial[][]=[];
  function mountClassic(){
    root.userData.whiteArmorDigits=true;
    const digits=panels.map(panel=>{
      // CAD +X points outwards. The scoring plane and the face both use local +Z.
      const seat=new T.Group();
      seat.rotation.y=-Math.PI/2;
      const {housing,led}=insertSidePlate(seat,0);
      housing.material=housing.material.clone();
      led.material=led.material.clone();
      led.material.emissive.setHex(blue?0x008aff:0xff3020);
      led.material.color.setHex(0x101010);
      housing.material.transparent=led.material.transparent=true;
      const digit=new T.Group();
      digit.name='ArmorNumber';
      digit.rotation.x=Math.PI/2;
      digit.position.z=.0005;
      panel.add(seat,digit);
      faces.push([housing.material,led.material]);
      return digit;
    });
    const release=applyArmorNumber(root,'3');
    const ink=(digits[0].children[0] as T.Mesh<T.PlaneGeometry,T.MeshStandardMaterial>).material;
    return {ink,release(){
      release();
      for(const materials of faces)for(const mat of materials)mat.dispose();
      for(const panel of panels)panel.clear();
    }};
  }
  let label:T.MeshStandardMaterial|undefined;
  function mount(matrix:boolean){
    faces.length=0;
    if(!matrix){
      const classic=mountClassic();
      label=classic.ink;
      return ()=>{label=undefined;classic.release();};
    }
    const release=mountGalleryPlate(panels[0],blue);
    const first=panels[0].children[0] as T.Mesh<T.BufferGeometry,T.MeshStandardMaterial>;
    first.material.transparent=true;
    faces.push([first.material]);
    const copies=panels.slice(1).map(panel=>{
      const copy=new T.Mesh(first.geometry,first.material.clone());
      copy.material.onBeforeCompile=first.material.onBeforeCompile;
      copy.material.customProgramCacheKey=first.material.customProgramCacheKey;
      panel.add(copy);
      faces.push([copy.material]);
      return copy;
    });
    return ()=>{for(const copy of copies){copy.removeFromParent();copy.material.dispose();}
      release();};
  }
  function light(alpha:number,hit:number){
    shell.material.opacity=alpha;
    if(label)label.opacity=alpha;
    faces.forEach(([surface,lamp],i)=>{
      surface.opacity=alpha;surface.color.setScalar(hit===i?9:1);
      if(lamp){lamp.opacity=alpha;lamp.emissiveIntensity=hit===i?3:1;}
    });
  }
  function dispose(){shell.geometry.dispose();shell.material.dispose();}
  return {root,panels,mount,light,dispose};
}
