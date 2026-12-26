import {writeFileSync,mkdirSync} from 'node:fs';
import * as T from 'three';
import {GLTFExporter} from 'three/examples/jsm/exporters/GLTFExporter.js';
import {rig} from './geometry.mjs';
import {sample,clips} from './motion.mjs';

const out=new URL('../../build/dual-heavy/',import.meta.url);
mkdirSync(new URL('views/',out),{recursive:true});
const {scene,tracks,apply}=await rig();
const animations=clips.map(clip=>{
  const times=[],values=tracks.map(()=>[]);
  for(let i=0;i<=Math.round(clip.seconds*60);i++){
    times.push(i/60);
    apply(sample(clip,i/60));
    tracks.forEach(([node,key],j)=>{
      const data=values[j],p=node[key].toArray();
      // Keep consecutive quaternions in one hemisphere for portable interpolation.
      if(p.length===4&&i&&p.reduce((v,x,k)=>v+x*data[data.length-4+k],0)<0)
        for(let k=0;k<4;k++)p[k]*=-1;
      data.push(...p);
    });
  }
  const keys=tracks.map(([node,key],j)=>{
    const K=key==='quaternion'?T.QuaternionKeyframeTrack:T.VectorKeyframeTrack;
    return new K(node.name+'.'+key,times,values[j]).optimize();
  });
  return new T.AnimationClip(clip.name,clip.seconds,keys);
});
apply(sample(clips[0],0));
globalThis.FileReader=class{
  async readAsArrayBuffer(blob){this.result=await blob.arrayBuffer();this.onloadend()}
};
const glb=await new GLTFExporter().parseAsync(scene,{binary:true,trs:true,animations});
const target=new URL('../../frontend/public/assets/robot-heavy-dual.glb',import.meta.url);
writeFileSync(new URL('robot-heavy-dual.glb',out),new Uint8Array(glb));
// The field owns its fixtures. Ship a rig with no demonstration geometry or
// animation buffers. Live joints are driven by the simulation clock.
for(const n of ['Station','Level4Station'])scene.getObjectByName(n).removeFromParent();
for(const [node] of tracks)node.userData.motionBoundary=true;
for(const key of ['DualBar','ChestSeat'])scene.getObjectByName(key).userData.motionBoundary=true;
for(const n of ['ChestModule','LeftUnit','RightUnit'])scene.getObjectByName(n).scale.setScalar(1);
const runtime=await new GLTFExporter().parseAsync(scene,{binary:true,trs:true});
writeFileSync(target,new Uint8Array(runtime));
let faces=0,parts=0;
scene.traverse(o=>{if(o.isMesh){parts++;faces+=(o.geometry.index??o.geometry.attributes.position).count/3}});
console.log({parts,faces,bytes:glb.byteLength,runtime:runtime.byteLength,animations:animations.map(c=>c.name)});
