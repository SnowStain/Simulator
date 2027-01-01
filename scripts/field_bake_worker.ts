import * as T from 'three';
import {MeshBVH} from 'three-mesh-bvh';

// Stratify a cosine-weighted hemisphere. Decorrelate neighbouring samples
// with a deterministic rotation to avoid stair-stepping along long joints.
const count=72;
const disk=Array.from({length:count},(_,i)=>{
  const r=Math.sqrt((i+.5)/count),a=i*Math.PI*(3-Math.sqrt(5));
  return new T.Vector3(r*Math.cos(a),r*Math.sin(a),Math.sqrt(1-r*r));
});
self.onmessage=({data:{position,index,samples,reach=.36}})=>{
  const geo=new T.BufferGeometry();
  geo.setAttribute('position',new T.BufferAttribute(position,3));
  geo.setIndex(new T.BufferAttribute(index,1));
  const tree=new MeshBVH(geo),ray=new T.Ray(),n=new T.Vector3(),x=n.clone(),y=n.clone();
  const shade=new Uint8Array(samples.length/7);
  for(let i=0,k=0;i<samples.length;i+=7,k++){
    n.fromArray(samples,i+3);
    x.set(0,1,0);
    if(Math.abs(n.y)>.95)x.set(1,0,0);
    x.cross(n).normalize();
    y.crossVectors(n,x);
    ray.origin.fromArray(samples,i).addScaledVector(n,.0012);
    const angle=samples[i+6]*2.3999632297,s=Math.sin(angle),c=Math.cos(angle);
    let cover=0;
    for(const d of disk){
      ray.direction.copy(n).multiplyScalar(d.z).addScaledVector(x,c*d.x-s*d.y).addScaledVector(y,s*d.x+c*d.y);
      const hit=tree.raycastFirst(ray,T.DoubleSide,.0003,reach);
      if(!hit)continue;
      const t=1-hit.distance/reach;
      cover+=t*t*(3-2*t);
    }
    shade[k]=Math.round(255*(1-cover/count));
  }
  postMessage(shade);
};
