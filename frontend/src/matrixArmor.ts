import * as T from 'three';
import {frontOnZ} from './robotSignals';
import {armorFace} from './armorLights';
import {occlusionKey} from './robotOcclusion';
import {matrixBody,studioSources,weldedCounts} from './armorChassis';
import plate from './sidePlate.json';
import stepPlate from './stepPlate.json';
import {upperBaseFaces} from './baseStickers';

import type {Rig,buildRig} from './player/privateRig';
import type {robotStrips} from './robotStrips';

// Front view, top row first. Sampled on both teams in the 2027 V1.1.0
// Robot Specification Manual, appendix 3. This is a drawing grid, not
// a hardware resolution. The border has its own row and one dark gutter.
const patterns:Record<string,string[]>={
  base:['00001111110000','00010100101000','00010100101000','00100100100100',
        '00100100100100','00101100110100','00101000010100','11111111111111',
        '10001000010001','10001000010001','10010000001001','11111111111111'],
  outpost:['00001111110000','00001000010000','00001011010000','00001000010000',
           '00001111110000','00001011010000','00001011010000','00001011010000',
           '00010111101000','00100100100100','01001000010010','01111111111110'],
  '1':['00000011100000','00000111100000','00001111100000','00011111100000',
       '00011011100000',...Array(7).fill('00000011100000')],
  '3':['00001111110000','00011111111000','00011000011000','00000000011000',
       '00000000011000','00000111110000','00000111110000','00000000011000',
       '00000000011000','00011000011000','00011111111000','00001111110000'],
  '4':['00000000011000','00000000111000','00000001111000','00000011111000',
       '00000110111000','00001100111000','00011000111000','00110000111000',
       '00111111111100','00111111111100','00000000111000','00000000111000'],
  '7':[...Array(3).fill('00011111111000'),...Array(9).fill('00000000111000')],
};

// One pitch of padding lets the lens scatter light across the cell boundary.
// Bake once per graphic, independent of the current team, power and hit mask.
const pitch=20,width=20*pitch,height=18*pitch;
const baked=new Map<string[],Uint8Array>();
function ledFootprint(){
  // Precompute a single LED's optical footprint. R is its bright centre,
  // G the saturated body, B the much wider scatter under the plastic.
  const radius=3*pitch;
  const footprint:number[]=[];
  for(let y=-radius;y<radius;y++)for(let x=-radius;x<radius;x++){
    const r2=((x+.5)**2+(y+.5)**2)/(pitch*pitch);
    if(r2>9)continue;
    footprint.push(x,y,Math.round(255*Math.exp(-Math.pow(21*r2,2.15))),
      Math.round(230*Math.exp(-5.65*r2)),Math.round(49*Math.exp(-1.62*r2)+10*Math.exp(-.63*r2)));
  }
  return footprint;
}
let kernel:number[]|undefined;
function diodeMap(rows:string[]){
  const cached=baked.get(rows);
  if(cached)return cached;
  const data=new Uint8Array(width*height*4);
  const footprint=kernel??=ledFootprint();
  function stamp(cx:number,cy:number){
    const left=Math.round(cx*pitch),top=Math.round(cy*pitch);
    for(let k=0;k<footprint.length;k+=5){
      const x=left+footprint[k],y=top+footprint[k+1];
      if(x<0||x>=width||y<0||y>=height)continue;
      const i=4*((height-1-y)*width+x);
      data[i]=Math.max(data[i],footprint[k+2]);
      data[i+1]=Math.min(255,data[i+1]+footprint[k+3]);
      data[i+2]=Math.min(255,data[i+2]+footprint[k+4]);
    }
  }
  for(let i=0;i<16;i++){stamp(i+2.5,1.5);stamp(i+2.5,16.5);}
  for(let i=0;i<14;i++){stamp(1.5,i+2.5);stamp(18.5,i+2.5);}
  // The four bevels read as short continuous diagonals in the 2 m footage.
  for(const x of [2,18])for(const y of [2,16])stamp(x,y);
  rows.forEach((row,y)=>{for(let x=0;x<row.length;x++)if(row[x]==='1')stamp(x+3.5,y+3.5);});
  // Contact shading at the inside edge of the recessed window. This affects
  // incident light, including when powered down, never the LED output.
  for(let y=0;y<height;y++)for(let x=0;x<width;x++){
    const dx=Math.abs(x+.5-width/2),dy=Math.abs(y+.5-height/2);
    const edge=Math.min(9.45*pitch-dx,8.45*pitch-dy,(16.65*pitch-dx-dy)*.707);
    data[(y*width+x)*4+3]=Math.round(255-129*Math.exp(-Math.max(0,edge)*.105));
  }
  baked.set(rows,data);
  return data;
}

function makeTexture(rows:string[]){
  const texture=new T.DataTexture(diodeMap(rows),width,height);
  texture.generateMipmaps=true;
  texture.minFilter=T.LinearMipmapLinearFilter;
  texture.magFilter=T.LinearFilter;
  texture.anisotropy=4;
  texture.needsUpdate=true;
  return texture;
}

// One texture fetch for the lens and the light. Linear mipmaps integrate
// the small bright centres with their glow as the plate recedes.
function lensShader(shader:Parameters<T.Material['onBeforeCompile']>[0]){
  shader.fragmentShader=shader.fragmentShader.replace('#include <emissivemap_fragment>',`
    vec4 lens=texture2D(emissiveMap,vEmissiveMapUv);
    float windowMask=step(.001,vEmissiveMapUv.x);
    diffuseColor.rgb*=mix(1.,lens.a,windowMask);
    // Preserve the live linear RGB through the diffuser. The clear die
    // reflects more white than the coloured skirt between adjacent LEDs.
    float power=max(emissive.g,max(emissive.r,emissive.b));
    vec3 hue=emissive/max(.001,power);
    vec3 core=mix(vec3(.32,.68,.26),hue,.16);
    vec3 body=hue*mix(vec3(1.94),vec3(1.28,.62,1.28),hue.b);
    vec3 scatter=hue*mix(.50,.30,hue.b);
    float gain=min(1.,power)*(.95+.05*min(3.,power));
    totalEmissiveRadiance=(core*lens.r+body*lens.g+scatter*lens.b)*gain*windowMask;
  `);
}

// STEP #4846161. The lens is at z=0, the perimeter is 2.5 mm proud
// and the feet are 22.1 mm behind it. One immutable mesh for every team,
// chassis, preview and base. Only the actual window has nonzero UVs.
function panelGeometry(){
  const geometry=new T.BufferGeometry();
  const positions=new T.Float32BufferAttribute(stepPlate.positions.map(x=>x/100000),3);
  const uv=new T.BufferAttribute(new Float32Array(positions.count*2),2);
  const colors=new T.BufferAttribute(new Uint8Array(positions.count*3),3,true);
  for(let i=0;i<positions.count;i++){
    const window=i>=stepPlate.window;
    const c=(window?2:positions.getZ(i)>-.022?5:11)/255;
    colors.setXYZ(i,c,c,c);
    if(window)uv.setXY(i,.5+positions.getX(i)/.120,.5+positions.getY(i)/.108);
  }
  geometry.setAttribute('position',positions);
  geometry.setAttribute('uv',uv);
  geometry.setAttribute('color',colors);
  geometry.setAttribute('normal',new T.Float32BufferAttribute(stepPlate.normals.map(x=>x/127),3));
  geometry.setIndex(stepPlate.indices);
  geometry.userData.stepSolidId=stepPlate.stepSolidId;
  return geometry;
}
const moduleGeometry=panelGeometry();

const shared=new Map<string[],{texture:T.DataTexture;users:number}>();
type Strips=ReturnType<typeof robotStrips>;
type Mask={value:number};
function panelSet(rows:string[],mask:Mask,strips?:Strips){
  let entry=shared.get(rows);
  if(!entry){
    entry={texture:makeTexture(rows),users:0};
    shared.set(rows,entry);
  }
  const resource=entry;
  resource.users++;
  const texture=resource.texture;
  const originals=new Map<T.Object3D,boolean>(),plates=strips?.plates.slice();
  const panels:T.Mesh<T.BufferGeometry,T.MeshStandardMaterial>[]=[];
  function hide(object:T.Object3D){
    if(!originals.has(object))originals.set(object,object.visible);
    object.visible=false;
  }
  function attach(parent:T.Object3D,pose:T.Matrix4,face:number,source:T.MeshStandardMaterial,step?:T.Mesh){
    const geometry=step?.geometry??moduleGeometry;
    const material=new T.MeshPhysicalMaterial({vertexColors:true,roughness:.49,metalness:0,ior:1.49,specularIntensity:.32,
      emissive:source.emissive,emissiveMap:texture,toneMapped:false});
    material.onBeforeCompile=lensShader;
    const panel=new T.Mesh(geometry,material);
    Object.assign(panel.userData,step?.userData??geometry.userData);
    panel.receiveShadow=true;
    panel.name='MatrixArmor'+face;
    panel.matrixAutoUpdate=false;
    panel.matrix.copy(pose);
    // Ground spill is collected before Three visits individual meshes,
    // including those outside the camera frustum.
    panel.userData.syncMatrixLamp=panel.onBeforeRender=()=>{
      material.emissive.copy(source.emissive);
      material.emissiveIntensity=mask.value&(1<<face)?0:source.emissiveIntensity;
    };
    if(strips)strips.plates[face]=panel;
    parent.add(panel);
    panels.push(panel);
  }
  function release(){
    if(strips&&plates)strips.plates.splice(0,strips.plates.length,...plates);
    for(const [object,visible] of originals)object.visible=visible;
    for(const panel of panels){panel.removeFromParent();panel.material.dispose();}
    if(--resource.users===0){shared.delete(rows);texture.dispose();}
  }
  return {hide,attach,release};
}

export function mountGalleryPlate(parent:T.Group,blue:boolean,graphic:'3'|'base'='3'){
  const set=panelSet(patterns[graphic],{value:0});
  const light=new T.MeshStandardMaterial({emissive:blue?0x008aff:0xff3020});
  set.attach(parent,new T.Matrix4(),0,light);
  return ()=>{set.release();light.dispose();};
}

// H01 uses the same front planes as physics.rs H01_PLATES. Its reduced
// display mesh has distorted lenses, so their extents cannot define a pose.
const heavyCenters=[[.305247,.267564,0],[.049775,.227564,.266972],
  [-.228697,.172564,0],[.049775,.227564,-.266972]];
function vehiclePose(lamp:T.Mesh,face:number,url:string){
  if(lamp.parent!.name!=='Chassis'){
    // PlateFace exports place the impact skin 9 mm along +Z. SideArmor,
    // DualPlate and A234 use +X and put the origin directly on the skin.
    if(lamp.matrixAutoUpdate)lamp.updateMatrix();
    const local=frontOnZ(lamp)?new T.Matrix4().makeTranslation(0,0,.009)
      :new T.Matrix4().makeRotationY(Math.PI/2);
    return local.premultiply(lamp.matrix);
  }
  const pose=new T.Matrix4().makeRotationY((1-face)*Math.PI/2)
    .multiply(new T.Matrix4().makeRotationX(-Math.PI/12));
  if(url==='/assets/robot-heavy-concept.glb')return pose.setPosition(new T.Vector3(...heavyCenters[face]));
  // The other welded GLBs retain the exact sidePlate vertex order. Recover
  // the origin from the first CAD point of the matching pair of windows.
  const [x,y,z]=plate.lamp.points,position=lamp.geometry.attributes.position;
  const reference=new T.Vector3(-z,y,x).multiplyScalar(.00001).applyMatrix4(pose);
  for(let i=0;i<position.count;i+=plate.lamp.points.length/3){
    const p=new T.Vector3().fromBufferAttribute(position,i);
    if(armorFace(p.x,p.z)===face)return pose.setPosition(p.sub(reference));
  }
  throw Error('Missing armor mount '+url+' '+face);
}

export function mountMatrixArmor(strips:Strips,slot:string){
  const rows=patterns[slot];
  if(!rows)return;
  const pairs=Array.from({length:4},(_,face)=>strips.windows.filter(w=>w.face===face));
  if(!pairs.every(([a,b,...rest])=>a&&b&&!rest.length&&a.mesh===b.mesh&&a.mesh.parent&&!a.mesh.userData.rigArmor))return;
  const set=panelSet(rows,strips.mask,strips);
  const originals=new Map<T.Mesh,T.BufferGeometry>();
  const markers=new Map<T.Object3D,T.Vector3>();
  const mounts=new Set(pairs.map(([a])=>a.mesh.parent!));
  strips.root.traverse(o=>{
    if(o.name.startsWith('ArmorNumber')){
      // Retain the optical reference node, remove its original printed mesh.
      o.children.forEach(set.hide);
    }
    if(!(o instanceof T.Mesh))return;
    if(o.material.name==='SideArmorHousing'||o.name==='SideArmorHousing')set.hide(o);
    if(!o.parent||!mounts.has(o.parent))return;
    if(frontOnZ(o)||strips.url==='/assets/rm27/A234.glb'){
      set.hide(o);
    }
  });
  const chassis=strips.root.getObjectByName('Chassis');
  for(const part of chassis?.children??[]){
    if(!(part instanceof T.Mesh))continue;
    const source=studioSources.get(part.geometry)??part.geometry;
    if(strips.url==='/assets/rm27/TDT.glb'&&part.material.name==='Marking'&&occlusionKey(source)===257107050){
      set.hide(part); // fixed white badges
    }
    if(!weldedCounts.has(source.attributes.position.count))continue;
    const body=matrixBody(source,occlusionKey(source));
    if(body){
      originals.set(part,part.geometry);
      part.geometry=body;
    }
  }
  pairs.forEach(([a],face)=>{
    const lamp=a.mesh;
    set.hide(lamp);
    // Match the original rear mounting plane (-19 mm). The STEP lens
    // clears the side retainers without stretching the housing or its rim.
    const pose=vehiclePose(lamp,face,strips.url);
    const shift=new T.Vector3(0,0,.0221-.019).applyQuaternion(new T.Quaternion().setFromRotationMatrix(pose));
    pose.multiply(new T.Matrix4().makeTranslation(0,0,.0221-.019));
    for(const node of lamp.parent!.children)if(node.name.startsWith('ArmorNumber')){
      markers.set(node,node.position.clone());
      node.position.add(shift);
      node.updateMatrix();
    }
    set.attach(lamp.parent!,pose,face,lamp.material as T.MeshStandardMaterial);
  });
  return ()=>{
    for(const [part,g] of originals)part.geometry=g;
    for(const [node,p] of markers){node.position.copy(p);node.updateMatrix();}
    set.release();
  };
}

// A private rig's inspected face is in the link frame before URDF unit conversion.
export function mountPrivateMatrix(rig:Rig,model:ReturnType<typeof buildRig>,slot:string,
  light:T.MeshStandardMaterial,strips?:Strips){
  if(!patterns[slot]||!rig.armor?.every(p=>p))return;
  const set=panelSet(patterns[slot],strips?.mask??{value:0},strips);
  model.root.traverse(o=>{if(o.userData.rigArmor)set.hide(o);});
  rig.armor.forEach((p,face)=>{
    if(!p)return;
    const normal=new T.Vector3(...p.normal),up=new T.Vector3(...p.up);
    const right=up.clone().cross(normal).normalize();
    const center=new T.Vector3(...p.xyz).addScaledVector(normal,(.006-.0025)/rig.scale);
    const pose=new T.Matrix4().makeBasis(right,up,normal).scale(new T.Vector3().setScalar(1/rig.scale));
    set.attach(model.nodes[p.link],pose.setPosition(center),face,light);
  });
  return set.release;
}

export const STEP_ARMOR='/assets/structure-armor-v11.glb';
export const lowerSeats=[.281109,.278,.278] as const;
export function alignLowerMount(mount:T.Object3D,i:number){
  mount.position.setY(0).setLength(.29924855495773437).setY(lowerSeats[i]+.067814713);
}

export function mountBaseMatrix(asset:T.Object3D,mask:Mask){
  const crown=asset.getObjectByName('UpperPlateLights'),upper=asset.getObjectByName('BaseUpperPlates');
  const lower=asset.getObjectByName('StepLowerArmour');
  if(!(crown instanceof T.Mesh)||!upper?.parent||!lower)return;
  const light=lower.getObjectsByProperty('isMesh',true).find(o=>o instanceof T.Mesh&&o.material.name==='TeamGlow');
  if(!(light instanceof T.Mesh))return;
  const set=panelSet(patterns.base,mask);
  set.hide(crown);
  set.hide(upper);
  // Lower shells and lights may have been batched separately. Replace the
  // entire contents but let the cover animation keep controlling this group.
  for(const child of lower.children)set.hide(child);
  for(const [i,matrix] of stepPlate.crown.entries()){
    const [x,y,z]=upperBaseFaces[i];
    set.attach(upper.parent,new T.Matrix4().fromArray(matrix).setPosition(x,y,z),i+3,crown.material);
    // The field STEP supplies bare lower seats. Use its upper module on the
    // original mounting axis with the lowest housing vertex on the seat.
    const mount=lower.getObjectByName('LowerArmor_'+[0,2,1][i])!;
    mount.updateMatrix();
    const pose=mount.matrix.clone().multiply(new T.Matrix4().makeRotationY(Math.PI/2));
    const p=moduleGeometry.getAttribute('position'),vertex=new T.Vector3();
    let bottom=Infinity;
    for(let j=0;j<p.count;j++)bottom=Math.min(bottom,vertex.fromBufferAttribute(p,j).applyMatrix4(pose).y);
    pose.elements[13]+=lowerSeats[i]-bottom;
    set.attach(lower,pose,i,light.material);
  }
  return set.release;
}

export function mountOutpostMatrix(asset:T.Object3D,mask:Mask,step:T.Object3D){
  const rotor=asset.getObjectByName('ArmorRotor'),lamp=rotor?.getObjectByName('ArmorLights');
  if(!rotor||!(lamp instanceof T.Mesh))return;
  const parts=[0,1,2].map(i=>{
    const mesh=step.getObjectByName('Rotor'+i);
    if(!(mesh instanceof T.Mesh))throw new Error(STEP_ARMOR+' / Rotor'+i);
    return mesh;
  });
  const set=panelSet(patterns.outpost,mask);
  // The V1.1 rotor includes the hub and all three arms in the same solid.
  for(const child of rotor.children)set.hide(child);
  for(const [i,part] of parts.entries())set.attach(rotor,part.matrix,i,lamp.material,part);
  return set.release;
}
