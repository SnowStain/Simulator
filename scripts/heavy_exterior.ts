import * as THREE from 'three';

// A visibility bake for a single rigid material batch. Each HC motion node
// is independent: the arm can never occlude the chassis in this pass, nor
// can a closed jaw remove the opposite finger. Work in the node's frame.
// The reduced index only applies beyond the optical threshold. Close views
// (including the workbench) keep the complete internal assembly.
export function exterior(g:THREE.BufferGeometry,indices:Uint32Array,error:number){
  const pos=g.getAttribute('position');
  const visible=new Uint8Array(indices.length/3);
  const x=new Float64Array(pos.count),y=x.slice(),z=x.slice();
  const forward=new THREE.Vector3(),right=forward.clone(),up=forward.clone();
  const point=forward.clone();
  if(!g.boundingSphere)g.computeBoundingSphere();
  const sphere=g.boundingSphere!;
  // At least two samples per pixel of error, measured at the LOD boundary.
  const scale=2/error,mid=Math.ceil(sphere.radius*scale)+1,w=mid*2;
  const depth=new Float64Array(w*w),face=new Int32Array(w*w);
  for(let i=-1;i<=1;i++)for(let j=-1;j<=1;j++)for(let k=-1;k<=1;k++){
    if(!i&&!j&&!k)continue;
    forward.set(i,j,k).normalize();
    up.set(0,i||k?1:0,i||k?0:1);
    right.crossVectors(forward,up).normalize();
    up.crossVectors(right,forward);
    for(let v=0;v<pos.count;v++){
      point.fromBufferAttribute(pos,v).sub(sphere.center);
      x[v]=mid+scale*right.dot(point);
      y[v]=mid+scale*up.dot(point);
      z[v]=forward.dot(point);
    }
    depth.fill(-Infinity);face.fill(-1);
    for(let t=0;t<indices.length;t+=3){
      const a=indices[t],b=indices[t+1],c=indices[t+2];
      const ax=x[a],ay=y[a],az=z[a];
      const dx=x[b]-ax,dy=y[b]-ay,ex=x[c]-ax,ey=y[c]-ay;
      const area=dx*ey-dy*ex;
      if(!area)continue;
      const left=Math.ceil(Math.min(ax,x[b],x[c])),end=Math.floor(Math.max(ax,x[b],x[c]));
      const low=Math.ceil(Math.min(ay,y[b],y[c])),high=Math.floor(Math.max(ay,y[b],y[c]));
      for(let r=low;r<=high;r++)for(let s=left;s<=end;s++){
        const u=((s-ax)*ey-(r-ay)*ex)/area;
        if(u<0||u>1)continue;
        const v=((r-ay)*dx-(s-ax)*dy)/area;
        if(v<0||u+v>1)continue;
        const d=az+u*(z[b]-az)+v*(z[c]-az),at=r*w+s;
        if(d>depth[at]){depth[at]=d;face[at]=t/3;}
      }
    }
    for(let n=0;n<face.length;n++)if(face[n]>=0)visible[face[n]]=1;
  }
  return indices.filter((_,i)=>visible[Math.floor(i/3)]!==0);
}
