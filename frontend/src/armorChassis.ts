import * as T from 'three';

// Half-open vertex ranges of complete components, keyed by the prepared
// geometry (positions, normals and topology). Never trim the mounting rails
// or suspension by proximity to a plate.
type Ranges=readonly [number,number][];
// H01's studio film and match replacement use the same prepared chassis.
export const heavyShell={key:718649405,film:37882,digits:49355,count:49523};
const cuts=new Map<number,Ranges>([
  // H01 reduced chassis: films, fasteners, housings, extruded numerals.
  [heavyShell.key,[[heavyShell.film,38108],[48661,48967],[12045,15252],[heavyShell.digits,heavyShell.count]]],
  // DualPlate: each complete sidePlate shell spans 1464 + 84 + 108 vertices.
  [991810048,[[304,1960],[2444,4100],[4404,6060],[6544,8200]]],
  // TDT splits films, fasteners and housings by material.
  [3244033202,[[48,384]]],
  [2051794102,[[48,480]]],
  [1318754802,[[0,5856]]],
]);
const stripped=new WeakMap<T.BufferGeometry,T.BufferGeometry>();
const sources=new WeakMap<T.BufferGeometry,{source:T.BufferGeometry;ranges:Ranges}>();
export const studioSources=new WeakMap<T.BufferGeometry,T.BufferGeometry>();
export const weldedCounts=new Set([heavyShell.count,19646,768,2016,8570]);

export function matrixIndices(index:ArrayLike<number>,ranges:Ranges){
  const keep:number[]=[];
  const cut=(v:number)=>ranges.some(([a,b])=>v>=a&&v<b);
  for(let i=0;i<index.length;i+=3){
    if(!cut(index[i])&&!cut(index[i+1])&&!cut(index[i+2]))keep.push(index[i],index[i+1],index[i+2]);
  }
  return keep;
}

export function matrixBody(g:T.BufferGeometry,key:number|undefined){
  const ranges=key===undefined?undefined:cuts.get(key);
  if(!ranges||!g.index)return;
  let body=stripped.get(g);
  if(!body){
    body=new T.BufferGeometry();
    for(const [name,a] of Object.entries(g.attributes))body.setAttribute(name,a);
    body.setIndex(matrixIndices(g.index.array,ranges));
    stripped.set(g,body);
    sources.set(body,{source:g,ranges});
  }
  return body;
}

// The distance streams index the same vertices as the full-detail chassis.
export function matrixDetail(g:T.BufferGeometry){
  return sources.get(g);
}
