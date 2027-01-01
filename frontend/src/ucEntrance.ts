import * as THREE from 'three';

// Metres in the 28 x 15 m STEP court. The instrument and raised platform
// retain their measured datum. The exterior aisle is below the playing mat.
export const aisle=-.30,gateHalf=1.29,netEdge=1.305,trackX=14.176;
export const entryHeight=(height:number,slope:number)=>height/2*Math.tan(slope*Math.PI/180);

// Open the end nets before the static floor batch is collected. Remove only
// centre uprights and crossing wires. The jambs and shortened returns are
// drawn in the hall batch. Never edit the shared GLTF, physics or floor bake.
export function bindEntryOpenings(root:THREE.Object3D){
  const perimeter=root.getObjectByName('PerimeterAndApron');
  if(!(perimeter instanceof THREE.Mesh))return;
  const source:THREE.BufferGeometry=perimeter.geometry;
  const p=source.getAttribute('position'),index=source.index;
  if(!index)return;
  // The 12 x 15 mm wires are narrower than a shadow texel. Keep them
  // visible, but let the playing surface integrate their projected width.
  // Posts, rails and apron continue to cast through the depth map.
  const kept:number[]=[],wires:number[]=[];
  for(let i=0;i<index.count;i+=3){
    const a=index.getX(i),b=index.getX(i+1),c=index.getX(i+2);
    const x=p.getX(a),y=p.getY(a),z=p.getZ(a);
    if((Math.min(x,p.getX(b),p.getX(c))>13.997||Math.max(x,p.getX(b),p.getX(c))< -13.997)
      &&Math.max(y,p.getY(b),p.getY(c))>.05&&Math.min(y,p.getY(b),p.getY(c))<2.37
      &&Math.min(z,p.getZ(b),p.getZ(c))<netEdge&&Math.max(z,p.getZ(b),p.getZ(c))> -netEdge)continue;
    const dx=Math.round(1000*(Math.max(x,p.getX(b),p.getX(c))-Math.min(x,p.getX(b),p.getX(c))));
    const dy=Math.round(1000*(Math.max(y,p.getY(b),p.getY(c))-Math.min(y,p.getY(b),p.getY(c))));
    const dz=Math.round(1000*(Math.max(z,p.getZ(b),p.getZ(c))-Math.min(z,p.getZ(b),p.getZ(c))));
    const side=Math.abs(Math.abs(z)-7.56)<.008&&
      (dx===12||dx===28000||dx===0)&&(dy===2400||dy===12||dy===0)&&(dz===15||dz===0);
    const end=Math.abs(Math.abs(x)-14.06)<.008&&
      (dz===12||dz===15000||dz===0)&&(dy===2400||dy===12||dy===0)&&(dx===15||dx===0);
    (side||end?wires:kept).push(a,b,c);
  }
  if(kept.length+wires.length===index.count)return;
  const trimmed=source.clone().setIndex(kept.concat(wires));
  const before=perimeter.onBeforeShadow,after=perimeter.onAfterShadow;
  // Lens clearance clones the geometry after batching. Apply the range
  // to the current buffer, not the original trimmed mesh.
  const depthCount=kept.length;
  perimeter.onBeforeShadow=()=>perimeter.geometry.setDrawRange(0,depthCount);
  perimeter.onAfterShadow=()=>perimeter.geometry.setDrawRange(0,Infinity);
  perimeter.geometry=trimmed;
  return ()=>{
    perimeter.onBeforeShadow=before;perimeter.onAfterShadow=after;
    perimeter.geometry=source;trimmed.dispose();
  };
}
