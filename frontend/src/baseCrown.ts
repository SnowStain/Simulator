import * as THREE from 'three';
import {cloneForTeam,LED_COLORS} from './teamMaterials';
import type {Frame,TeamId} from './types';

export const BASE_RECEIVER='/assets/base-crown-rmuc2027.glb';

export function bindDartDetector(asset:THREE.Object3D,team:TeamId){
  const detector=asset.getObjectByName('DartDetector');
  if(!detector)return;
  // The firing team reports displacement along field Y (world Z).
  // Blue's base turns through pi, reversing the rail's local Z axis.
  const attacker=team==='red'?'blue':'red',sign=team==='red'?1:-1;
  const center=detector.position.z;
  return (frame:Frame,previous:Frame|null,alpha:number)=>{
    const offset=frame.darts?.[attacker]?.offset;
    if(offset==null){detector.position.z=center;return;}
    const from=previous?.darts?.[attacker]?.offset??offset;
    detector.position.z=center+sign*THREE.MathUtils.lerp(from,offset,THREE.MathUtils.clamp(alpha,0,1));
  };
}

// In the radial STEP export the graphite neck of base-ch4 is packed into
// BaseHousing along with the horizontal dart receiver. The latter crosses
// the two rear hit centres at radius 204 mm (the hit radius is only 95 mm).
// Retain the neck, and use the original lightweight dart assembly above
// the three original panels. Keep the STEP clone and its openable solids
// independent of the cached field geometry.
function housing(source:THREE.BufferGeometry,seat:number){
  const g=source.clone(),p=g.getAttribute('position'),c=g.getAttribute('color');
  if(!g.index||!c||!c.normalized||c.itemSize!==4)return source;
  const idx=g.index.array,kept:number[]=[];
  // The neck is the radial export's #35373c inner graphite. Its sRGB
  // colour is stored as linear RGBA8 (9,10,12,255). There is a clean gap
  // between the 884 mm moving shells and the 901 mm receiver.
  const neck=(v:number)=>c.array[4*v]===9&&c.array[4*v+1]===10&&c.array[4*v+2]===12;
  let top=-Infinity;
  for(let i=0;i<idx.length;i+=3){
    const a=idx[i],b=idx[i+1],d=idx[i+2];
    const low=Math.min(p.getY(a),p.getY(b),p.getY(d));
    if(low>=.900&&!neck(a))continue;
    kept.push(a,b,d);
    if(neck(a))top=Math.max(top,p.getY(a),p.getY(b),p.getY(d));
  }
  if(!Number.isFinite(top)||kept.length===idx.length)return source;
  // Carry the old neck's end cap and bevel up to the underside of the bar.
  for(let i=0;i<p.count;i++)if(neck(i)&&p.getY(i)>.900)p.setY(i,p.getY(i)+seat-top);
  g.setIndex(kept);g.computeBoundingBox();g.computeBoundingSphere();
  return g;
}

export function restoreBaseCrown(root:THREE.Object3D,skin:THREE.Object3D,original:THREE.Object3D,team:TeamId){
  const shell=skin.getObjectByName('BaseHousing_'+team),bar=original.getObjectByName('DartModule');
  // Figures 4-11 to 4-13. The three base plates are independent of the
  // detector carriage. Its green lens is not driven by the team's HP lamps.
  if(shell instanceof THREE.Mesh&&original.getObjectByName('BaseCrown2027')){
    const crown=cloneForTeam(original,team);
    const rail=crown.getObjectByName('ReceiverRail')!;
    const seat=new THREE.Box3().setFromObject(rail,true).min.y;
    shell.geometry=housing(shell.geometry,seat);
    for(const i of [0,1,2])root.getObjectByName('TopArmor_'+i)?.removeFromParent();
    crown.traverse(node=>{
      if(!(node instanceof THREE.Mesh))return;
      const m=node.material;
      if(m.name==='DartGuideGreen'){
        m.color.set('#11fa10');
        m.emissive.set('#11fa10');
        m.emissiveIntensity=1;
        m.toneMapped=false;
      }else if(m.name==='TeamGlowReceiver')m.toneMapped=false;
    });
    skin.add(crown);
    return;
  }
  if(!(shell instanceof THREE.Mesh)||!bar)return;
  const mounts=[0,1,2].map(i=>original.getObjectByName('TopArmor_'+i));
  if(!mounts.every((m):m is THREE.Object3D=>!!m))return;
  const crown=new THREE.Group(),beam=cloneForTeam(bar,team);
  let seat=-Infinity;
  for(const [i,source] of mounts.entries()){
    const mount=cloneForTeam(source,team);
    const plate=mount.children.find(n=>n instanceof THREE.Mesh&&n.material.name==='BaseInnerPanel');
    if(!(plate instanceof THREE.Mesh))return;
    plate.geometry.computeBoundingBox();plate.updateMatrix();
    const bounds=plate.geometry.boundingBox!.clone().applyMatrix4(plate.matrix);
    // The original pivot lies at mid thickness. Put the *front* of the
    // 12 mm shell exactly on that pivot; keep the lamps attached to it.
    for(const n of mount.children)n.position.x-=bounds.max.x;
    plate.material.color.set(LED_COLORS[team]);
    const angle=i*Math.PI*2/3;
    const radius=Math.hypot(source.position.x,source.position.z);
    mount.position.set(radius*Math.cos(angle),source.position.y,radius*Math.sin(angle));
    mount.rotation.set(0,-angle,0);
    seat=Math.max(seat,mount.position.y+bounds.max.y);
    crown.add(mount);
  }
  const geo=housing(shell.geometry,seat);
  if(geo===shell.geometry)return;
  shell.geometry=geo;
  beam.position.y+=seat-new THREE.Box3().setFromObject(beam,true).min.y;
  for(const mount of crown.children)root.getObjectByName(mount.name)?.removeFromParent();
  root.add(...crown.children,beam);
}
