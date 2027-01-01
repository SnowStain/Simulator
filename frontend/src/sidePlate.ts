import * as THREE from 'three';
import raw from './sidePlate.json';

// Mesh 27, 小装甲板+干涉凸台. Origin at centre of front skin; +X is the normal.
// All hulls share the same buffers. A/B, number and referee lights stay independent.
function geometry(keys:(keyof typeof raw)[]){
  const p:number[]=[],ix:number[]=[],colors:number[]=[];
  for(const name of keys){
    const {points,indices}=raw[name],start=p.length/3;
    const ink=new THREE.Color({body:0x0e1115,panel:0x18191c,bolts:0x5d6268,lamp:0xffffff}[name]);
    for(const n of indices)ix.push(start+n);
    for(const v of points)p.push(v/100000);
    for(let i=0;i<points.length;i+=3)colors.push(ink.r,ink.g,ink.b);
  }
  const g=new THREE.BufferGeometry();
  g.setAttribute('position',new THREE.Float32BufferAttribute(p,3));
  if(keys[0]!=='lamp')g.setAttribute('color',new THREE.Float32BufferAttribute(colors,3));
  g.setIndex(ix);g.computeVertexNormals();g.computeBoundingSphere();return g;
}
const shell=geometry(['body','panel','bolts']),lights=geometry(['lamp']);
// The cut-outs alongside the digits must stay clear of the lamp lenses
// even when the housing is simplified. Keep their CAD index range.
shell.userData.numberPanel={
  start:raw.body.points.length/3,end:(raw.body.points.length+raw.panel.points.length)/3,
  first:raw.body.indices.length,count:raw.panel.indices.length,
};
// The film is flat. Shared rim vertices otherwise bend the reflection
// across the two lamp recesses and the screw holes.
const {position,normal}=shell.attributes;
for(let i=shell.userData.numberPanel.start;i<shell.userData.numberPanel.end;i++){
  if(position.getX(i)===0)normal.setXYZ(i,1,0,0);
}
const black=new THREE.MeshStandardMaterial({vertexColors:true,roughness:.64,metalness:.13,name:'SideArmorHousing'});
const glow=new THREE.MeshStandardMaterial({name:'TeamGlow',emissive:0xffffff});
export function insertSidePlate(mount:THREE.Object3D,x:number){
  const housing=new THREE.Mesh(shell,black),led=new THREE.Mesh(lights,glow);
  housing.name='SideArmorHousing';led.name='SideArmorLamps';
  housing.position.x=led.position.x=x;
  mount.add(housing,led); return {housing,led};
}
const prepared=new WeakMap<THREE.Object3D,THREE.Object3D>();
export function withSidePlates(original:THREE.Object3D){
  const cached=prepared.get(original);if(cached)return cached;
  const root=original.clone(true);
  prepared.set(original,root);
  // Standard robot GLBs carry an ArmorNumber pivot under the tilted plate.
  // In the hand-drawn rigs the mount itself already has the 15 degree tilt.
  const mounts:THREE.Object3D[]=[];
  root.traverse(o=>{if(o.children.some(c=>c.name.startsWith('ArmorNumber')))mounts.push(o);});
  for(const mount of mounts){
    const number=mount.children.find(o=>o.name.startsWith('ArmorNumber'))!;
    const cad=mount.name.startsWith('ArmorMount_');
    const sticker=mount.children.find(o=>o.name.startsWith('ArmorSticker'));
    if(!cad&&!sticker)continue;
    for(const child of [...mount.children]){
      if(child===number||child.name==='LightBarMain')continue;
      if(!cad||child.name.startsWith('ArmorPlate_')||child.name===mount.name+'_LED')mount.remove(child);
    }
    insertSidePlate(mount,sticker?.position.x??0);
    root.userData.whiteArmorDigits=true;
  }
  for(const i of [0,1,2]){
    for(const prefix of ['TopArmor_','LowerArmor_','OutpostTopArmor_','OutpostArmor_']){
      const mount=root.getObjectByName(prefix+i);if(!mount)continue;
      const spot=mount.children.find(c=>c.name.startsWith('WeakSpot'));
      const rotating=prefix==='OutpostArmor_',lower=prefix==='LowerArmor_';
      // Use the published dimensions in structures::plates; keep the white
      // centre on the rotating module and preserve the parent's motion.
      const radius=rotating?.2965:lower?.34:.095;
      const y=mount.position.y;
      mount.position.setY(0).setLength(radius).setY(y);
      mount.clear();
      insertSidePlate(mount,0);
      if(spot){spot.position.x=0;mount.add(spot);}
    }
  }
  return root;
}
