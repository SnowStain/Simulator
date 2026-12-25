import {useEffect,useMemo} from 'react';
import * as THREE from 'three';
import type {Arena} from './types';

// RMUC 2027 fig. 4-24, read from each supply zone (fig. 5-5). Rows run top
// to bottom. These are two distinct printed patterns, never mirrored.
const plates=[
  {node:'CADSupplyWallRedA',edge:[3499.988811,14994.048029,.155851],sign:1,
    rows:['0000000','0001000','0011110','0111110','0000110','0000110','0000000']},
  {node:'CADSupplyWallBlueA',edge:[24499.996776,5.951970,.155851],sign:-1,
    rows:['0000000','0111100','0100010','0111100','0100000','0100000','0000000']},
] as const;

// Lower right wall corners in arena XYZ (mm), STEP faces 3797076 and 3812898.
// The dimensions on the drawing are in each inclined wall's own coordinates.
export function supplyTagGeometry(arena:Arena,asset:THREE.Object3D){
  if(arena.asset!=='/assets/map-rmuc2027.glb'||arena.layout_revision!=='chapter4-2027-v2'||
    arena.floor_slope_deg!==1.5)return null;
  const slope=arena.floor_slope_deg*Math.PI/180,s=Math.sin(slope),c=Math.cos(slope);
  const positions:number[]=[],colors:number[]=[],indices:number[]=[];
  for(const {node,edge:[x,y,z],sign,rows} of plates){
    const wall=asset.getObjectByName(node);
    if(!wall||!(wall as THREE.Mesh).isMesh)continue;
    const origin=new THREE.Vector3(x/1000-arena.width/2,z/1000,y/1000-arena.height/2);
    // Only the datum follows the sloping bottom edge. Fig. 4-24 gives
    // the plate centre 2970+170 mm left and 400+170 mm up. Both STEP
    // faces are constant-X planes, so world-up is tangent to each.
    const center=origin.addScaledVector(new THREE.Vector3(0,-s,sign*c),-3.14)
      .addScaledVector(new THREE.Vector3(0,c,sign*s),.57);
    const point=(u:number,v:number)=>new THREE.Vector3(center.x,
      center.y+(v-170)/1000,center.z+sign*(u-170)/1000);
    // A node name alone is insufficient. Check all four corners against the
    // loaded surface once, allowing for glTF float precision. No per-frame work.
    wall.updateWorldMatrix(true,false);
    const inward=new THREE.Vector3(sign,0,0);
    const supported=[[0,0],[340,0],[340,340],[0,340]].every(([u,v])=>{
      const p=point(u,v);
      const probe=new THREE.Raycaster(p.clone().addScaledVector(inward,-.01),inward,0,.02);
      return probe.intersectObject(wall,false).some(hit=>hit.point.distanceTo(p)<1e-5);
    });
    if(!supported)continue;
    // One layer of coplanar, non-overlapping rectangles. The depth bias is
    // for rasterisation only. No invented board thickness or physical contact.
    function rect(left:number,bottom:number,width:number,height:number,ink:number){
      const i=positions.length/3;
      for(const p of [point(left,bottom),point(left+width,bottom),
        point(left+width,bottom+height),point(left,bottom+height)]){
        positions.push(p.x,p.y,p.z);
        colors.push(ink,ink,ink);
      }
      indices.push(i,i+1,i+2,i,i+2,i+3);
    }
    rect(0,0,340,30,1);rect(0,310,340,30,1);
    rect(0,30,30,280,1);rect(310,30,30,280,1);
    rows.forEach((row,j)=>{
      for(let i=0;i<row.length;){
        const start=i++;
        while(i<row.length&&row[i]===row[start])i++;
        rect(30+40*start,270-40*j,40*(i-start),40,Number(row[start]));
      }
    });
  }
  if(!indices.length)return null;
  const geometry=new THREE.BufferGeometry();
  geometry.setAttribute('position',new THREE.Float32BufferAttribute(positions,3));
  geometry.setAttribute('color',new THREE.Float32BufferAttribute(colors,3));
  geometry.setIndex(indices);
  return geometry;
}

export function SupplyTags({arena,asset}:{arena:Arena;asset:THREE.Object3D}){
  const geometry=useMemo(()=>supplyTagGeometry(arena,asset),[arena,asset]);
  useEffect(()=>()=>geometry?.dispose(),[geometry]);
  if(!geometry)return null;
  return <mesh name="SupplyVisualTags" geometry={geometry}>
    <meshBasicMaterial vertexColors toneMapped={false} polygonOffset polygonOffsetFactor={-1} polygonOffsetUnits={-1}/>
  </mesh>;
}
