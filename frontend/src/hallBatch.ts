import * as THREE from 'three';
import {circuit} from './hallSkin';
import {gateStroke} from './hallCues';

export type V=[number,number,number];
export type Tile=[number,number,number,number];
export const white:Tile=[1820,1950,1860,1990],screen:Tile=[3,1027,1021,1597];
export const entrance:Tile=[875,1691,2036,1770],header:Tile=[875,1930,1653,2030];
export const ring:Tile=[875,1781,2036,1914],mark:Tile=[1670,1928,1775,2032];
export const slogan:Tile=[1032,1464,2036,1570],motto:Tile=[1032,1584,2036,1670];

// Each section owns its vertices. Trim only a contiguous prefix and suffix
// so the surviving triangles keep their original order and a single draw.
export class HallRanges{
  private sections:{start:number;end:number;bounds:THREE.Box3}[]=[];
  private vertex=0;
  mark(b:Batch){
    const start=this.sections.at(-1)?.end??0;
    if(start===b.ix.length)return;
    const bounds=new THREE.Box3(),p=new THREE.Vector3();
    for(;this.vertex<b.channels.length;this.vertex++){
      const id=b.channels[this.vertex];
      bounds.expandByPoint(p.fromArray(b.pos,this.vertex*3));
      if(id===circuit.gateMinus||id===circuit.gatePlus){
        p.z+=id===circuit.gateMinus?-gateStroke:gateStroke;
        bounds.expandByPoint(p);
      }
    }
    this.sections.push({start,end:b.ix.length,bounds:bounds.expandByScalar(.0001)});
  }
  finish(b:Batch){
    this.mark(b);
    const geometry=b.finish(),sections=this.sections;
    const planes=new THREE.Frustum(),vp=new THREE.Matrix4(),previous=new THREE.Matrix4();
    let initialized=false;
    const clip:THREE.Mesh['onBeforeRender']=function(this:THREE.Mesh,_renderer,_scene,camera){
      vp.multiplyMatrices(camera.projectionMatrix,camera.matrixWorldInverse).multiply(this.matrixWorld);
      if(initialized&&vp.equals(previous))return;
      previous.copy(vp);initialized=true;
      planes.setFromProjectionMatrix(vp);
      let first=0,last=sections.length-1;
      while(first<=last&&!planes.intersectsBox(sections[first].bounds))first++;
      while(last>first&&!planes.intersectsBox(sections[last].bounds))last--;
      if(first>last)geometry.setDrawRange(0,0);
      else geometry.setDrawRange(sections[first].start,sections[last].end-sections[first].start);
    };
    return {geometry,clip};
  }
}

// Static, vertex-lit architecture. Each group has its own culling boundary,
// with no shadow casters or material switches inside it.
export class Batch {
  channel:number=circuit.house;
  channels:number[]=[];
  pos:number[]=[];uv:number[]=[];rgb:number[]=[];ix:number[]=[];
  quad(a:V,b:V,c:V,d:V,color:number,tile:Tile=white,shade=1,bottom?:[number,number]){
    const n=this.pos.length/3,[l,t,r,f]=tile;
    this.pos.push(...a,...b,...c,...d);
    this.channels.push(this.channel,this.channel,this.channel,this.channel);
    this.ix.push(n,n+1,n+2,n,n+2,n+3);
    this.uv.push(bottom?.[0]??l,2048-f,bottom?.[1]??r,2048-f,r,2048-t,l,2048-t);
    const col=new THREE.Color(color);
    for(const k of [shade,shade,1,1])this.rgb.push(col.r*k,col.g*k,col.b*k);
  }
  triangle(a:V,b:V,c:V,color:number){
    const n=this.pos.length/3,col=new THREE.Color(color);
    this.pos.push(...a,...b,...c);
    this.channels.push(this.channel,this.channel,this.channel);
    this.ix.push(n,n+1,n+2);
    for(let i=0;i<3;i++){
      this.uv.push(white[0],2048-white[1]);
      this.rgb.push(col.r,col.g,col.b);
    }
  }
  box(x:number,y:number,z:number,w:number,h:number,d:number,color:number){
    const a=x-w/2,b=x+w/2,u=y-h/2,v=y+h/2,p=z-d/2,q=z+d/2;
    const dim=new THREE.Color(color).multiplyScalar(.52).getHex();
    this.quad([a,u,p],[b,u,p],[b,v,p],[a,v,p],color,white,.5);
    this.quad([a,u,q],[b,u,q],[b,v,q],[a,v,q],color,white,.5);
    for(const r of [a,b])this.quad([r,u,p],[r,u,q],[r,v,q],[r,v,p],dim,white,.5);
    this.quad([a,v,p],[b,v,p],[b,v,q],[a,v,q],new THREE.Color(color).multiplyScalar(1.65).getHex());
    this.quad([a,u,p],[b,u,p],[b,u,q],[a,u,q],dim);
  }
  finish(){
    const g=new THREE.BufferGeometry();
    g.setAttribute('position',new THREE.Float32BufferAttribute(this.pos,3));
    g.setAttribute('circuit',new THREE.Uint8BufferAttribute(this.channels,1));
    g.setAttribute('color',new THREE.Float32BufferAttribute(this.rgb,3));
    g.setAttribute('uv',new THREE.Float32BufferAttribute(this.uv.map(x=>x/2048),2));
    g.setIndex(this.ix);g.computeBoundingSphere();return g;
  }
}
