import * as THREE from 'three';
import type {Court,Frame} from './types';
import {TEAM_COLORS} from './types';
import {terrainHeight} from './terrain';
import step from './leagueStep.json';

const controlIds=new Set(['red_highland','central','blue_highland']);
const red='#ff574b',blue='#4ca6ff';
export function leagueZoneTint(id:string,state?:Frame['zones'][string]){
  if(controlIds.has(id))return state?.contested?'#ffd36b':state?.owner?TEAM_COLORS[state.owner]:'#77e8a0';
  return id==='red_supply'||id==='red_tunnel'?red:blue;
}

// Baked directly from RMUL2027_3V3_V1.0.0.stp. Each colour run is a
// [source face, STEP colour, exclusive end vertex] triple. Vertices are
// shared within one face only, keeping both hard edges and holes intact.
function surface(data:typeof step.top){
  const geometry=new THREE.BufferGeometry();
  const points=new THREE.Float32BufferAttribute(data.position,3);
  for(let i=0;i<points.array.length;i++)points.array[i]*=.001;
  const palette:Record<number,number[]>=step.palette;
  const rgb=new THREE.Color(),colors=new Float32Array(data.position.length);
  const gloss=new Uint8Array(points.count);
  let start=0;
  for(let i=0;i<data.colours.length;i+=3){
    const [r,g,b]=palette[data.colours[i+1]],end=data.colours[i+2];
    rgb.setRGB(r,g,b,THREE.SRGBColorSpace);
    // Face IDs in the pinned export, independent of the player or viewpoint.
    const face=data.colours[i],roof=face===27487||face===29118,bench=face===31810||face===30255;
    gloss.fill(roof?255:bench?174:data.colours[i+1]===66?113:0,start,end);
    for(;start<end;start++)rgb.toArray(colors,3*start);
  }
  geometry.setAttribute('position',points);
  geometry.setAttribute('leagueGloss',new THREE.BufferAttribute(gloss,1,true));
  geometry.setAttribute('color',new THREE.BufferAttribute(colors,3));
  geometry.setIndex(data.index);
  geometry.computeVertexNormals();
  return geometry;
}

export function leagueGeometry(court:Court){
  const top=surface(step.top),side=surface(step.side);
  top.computeBoundingBox();
  const margin=Math.round((top.boundingBox!.max.x-court.width/2)*1000)/1000;
  return {top,side,margin};
}

export function createLeagueField(court:Court){
  const root=new THREE.Group();root.name='RMUL 2027 · 3V3';
  root.userData.credit=step.credit;
  const {top,side}=leagueGeometry(court);
  const rubber=new THREE.MeshStandardMaterial({name:'MeasuredField',vertexColors:true});
  // Keep neutral white CAD faces below clipping under the broadcast lights.
  rubber.color.setScalar(.405);
  const trim=new THREE.MeshStandardMaterial({name:'MeasuredSide',vertexColors:true});
  for(const mesh of [new THREE.Mesh(top,rubber),new THREE.Mesh(side,trim)]){
    mesh.userData.leagueBake=true;
    mesh.receiveShadow=mesh.castShadow=true;root.add(mesh);
  }
  const signals=court.zones.filter(z=>controlIds.has(z.id)).map(z=>{
    const geo=new THREE.RingGeometry(z.radius-.018,z.radius,4,1,Math.PI/4);
    geo.scale(Math.SQRT2,Math.SQRT2,1);
    const mat=new THREE.MeshBasicMaterial({toneMapped:false});
    const ring=new THREE.Mesh(geo,mat);
    ring.rotation.x=-Math.PI/2;
    ring.position.set(z.x-court.width/2,terrainHeight(court,z.x,z.y)+.002,z.y-court.height/2);
    root.add(ring);return {id:z.id,mat,geo};
  });
  function update(zones?:Frame['zones']){
    for(const s of signals)s.mat.color.set(leagueZoneTint(s.id,zones?.[s.id]));
  }
  function dispose(){
    rubber.dispose();trim.dispose();top.dispose();side.dispose();
    for(const s of signals){s.mat.dispose();s.geo.dispose();}
  }
  update();
  return {root,update,dispose};
}
