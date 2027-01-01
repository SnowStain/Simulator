import * as T from 'three';
import {heavyShell,studioSources} from './armorChassis';
import {occlusionKey} from './robotOcclusion';
import {cloneForTeam} from './teamMaterials';
import type {TeamId} from './types';
import plate from './sidePlate.json';

// Share the corrected film across gallery and match clones after baked
// occlusion has been associated with the unmodified template.
const cache=new WeakMap<T.BufferGeometry,T.BufferGeometry>();
const panelStarts=new Map<number,number[]>([
  [3154632391,[1464]], // SideArmorHousing
  [1834141427,[1464]], // PlateFace frame
  [4242338937,[0]],    // separate film
  [991810048,[1768,3908,5868,8008]], // dual heavy chassis
  [3244033202,[48,132,216,300]], // TDT chassis
]);
const heavy=heavyShell.key,a234=400461758;
const counts=new Set([84,345,768,1656,19646,heavyShell.count]);

function studioPanel(source:T.BufferGeometry){
  const hit=cache.get(source);
  // A preview can populate this cache before the shared shell gets its bake.
  if(hit&&hit.hasAttribute('aOcclusion')===source.hasAttribute('aOcclusion'))return hit;
  const key=occlusionKey(source);
  const starts=key===undefined?undefined:panelStarts.get(key);
  if(!starts&&key!==heavy&&key!==a234)return source;
  const g=source.clone(),{position,normal,aOcclusion,color}=g.attributes;
  const point=(i:number)=>new T.Vector3().fromBufferAttribute(position,i);
  const axis=(i:number)=>new T.Vector3().fromBufferAttribute(normal,i);
  function flatten(i:number,n:T.Vector3,depth?:number){
    if(depth!==undefined){
      const p=point(i);
      p.addScaledVector(n,depth-p.dot(n));
      position.setXYZ(i,p.x,p.y,p.z);
    }
    normal.setXYZ(i,n.x,n.y,n.z);
    // Do not interpolate the recess shadow across the entire film.
    aOcclusion?.setXYZW(i,0,0,0,0);
  }
  if(starts){
    for(const start of starts){
      // Three coplanar corners from sidePlate.json. The four inset vertices
      // at -0.30 mm also participate in the long triangles across the digit.
      const origin=point(start+1);
      const n=point(start+9).sub(origin).cross(point(start+6).sub(origin)).normalize();
      for(let j=0;j<plate.panel.points.length;j+=3){
        if(plate.panel.points[j]>=-30)flatten(start+j/3,n,n.dot(origin));
      }
    }
  }else if(key===a234){
    // A234 has split vertices in the local +X frame.
    const n=new T.Vector3(1,0,0);
    for(let i=0;i<position.count;i++){
      if(position.getX(i)>=-.000301&&normal.getX(i)>.9)flatten(i,n,0);
    }
  }else{
    // The reduced H01 chassis has four independent films and embossed 1s.
    // Recover each plane from the top and bottom edges of the actual digit.
    // The extrusion in heavy_body.mjs starts at 0.1 mm and ends at 1.1 mm.
    const edges=[0,56,114,170,226];
    for(let faceIndex=0;faceIndex<4;faceIndex++){
      const start=heavyShell.film+edges[faceIndex],end=heavyShell.film+edges[faceIndex+1];
      const digit=heavyShell.digits+42*faceIndex+7;
      const top=point(digit);
      const n=point(digit+6).sub(top).cross(point(digit+4).sub(top)).normalize();
      if(n.dot(axis(digit))<0)n.negate();
      let face=n.dot(top);
      for(let i=start;i<end;i++){
        if(axis(i).dot(n)>.6&&color.getX(i)>.017){
          // Keep the exported relief at the lamp cutouts.
          face=Math.max(face,n.dot(point(i))+.0011);
          flatten(i,n);
          color.setXYZ(i,color.getX(start),color.getY(start),color.getZ(start));
        }
      }
      // The bevel duplicates the seven outline points with side normals.
      const front=Array.from({length:7},(_,i)=>point(digit+i));
      for(let i=digit-7;i<digit+35;i++){
        const p=point(i);
        const depth=front.some(v=>v.equals(p))?face:face-.001;
        p.addScaledVector(n,depth-p.dot(n));
        position.setXYZ(i,p.x,p.y,p.z);
        if(i>=digit&&i<digit+7)normal.setXYZ(i,n.x,n.y,n.z);
      }
    }
  }
  g.computeBoundingBox();
  g.computeBoundingSphere();
  cache.set(source,g);
  studioSources.set(g,source);
  return g;
}

export function studioRobot(scene:T.Object3D,team:TeamId){
  return applyArmorFilm(cloneForTeam(scene,team,true));
}

export function applyArmorFilm(robot:T.Object3D){
  robot.traverse(o=>{
    if(o instanceof T.Mesh&&counts.has(o.geometry.attributes.position.count))o.geometry=studioPanel(o.geometry);
  });
  return robot;
}
