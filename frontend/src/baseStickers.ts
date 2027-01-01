import * as THREE from 'three';

// RMUC 2027 construction specification, p. 89, appendix figures 3 and 4.
export const BASE_STICKER='/assets/base-small-armor-2027.png';
export const DETECTOR_STICKER='/assets/base-dart-armor-2027.png';

// The STEP shells carry linear vertex pigment but no UVs. Use the local
// extrusion axis so the finish travels with each cover and detector slide.
// Reuse the court's mipmapped grain (flecks, fine grain, broad variation).
const baseFinish=/* glsl */`
  vec3 panel=vBasePosition;
  vec3 face=abs(cross(dFdx(panel),dFdy(panel)));
  vec2 st=face.y>max(face.x,face.z)?panel.xz:vec2(face.x>face.z?panel.z:panel.x,panel.y);
  vec3 coat=texture2D(uBaseGrain,st*3.2).rgb-.5;
  vec2 satin=texture2D(uBaseGrain,st*vec2(.35,6.2)).gb-.5;
  // The light grey (37/255) shields are satin metal. The graphite inserts
  // and the receiver have a denser, less reflective coating.
  float alloy=smoothstep(.075,.14,min(diffuseColor.r,diffuseColor.b));
  float bottom=1.-smoothstep(.0,.17,panel.y);
  float recess=1.-smoothstep(.0,.095,abs(panel.y-.325));
  float wear=coat.r*.11+coat.g*.10+coat.b*.035+satin.x*.13*alloy;
  diffuseColor.rgb*=mix(vec3(.75,.80,.87),vec3(.71,.77,.85),alloy)
    *(1.+wear)*(1.-.32*bottom-.16*recess);
  metalnessFactor=mix(.24,.55,alloy);
  roughnessFactor=clamp(mix(.56,.38,alloy)+.074*coat.r+.065*coat.g+.065*satin.y,.24,.76);
`;

export function installBaseFinish(asset:THREE.Object3D,grain:{value:THREE.Texture|null}){
  const restore=new Map<THREE.MeshStandardMaterial,()=>void>();
  asset.traverse(o=>{
    if(!(o instanceof THREE.Mesh)||!(o.material instanceof THREE.MeshStandardMaterial))return;
    const m=o.material;
    if(restore.has(m)||!m.vertexColors||!o.geometry.attributes.color||
      (m.name!=='Step27_Mechanism'&&m.name!=='ReceiverMetal'))return;
    const before=m.onBeforeCompile,key=m.customProgramCacheKey,cache=key.call(m);
    m.customProgramCacheKey=()=>cache+'-base-satin';
    m.onBeforeCompile=(shader,renderer)=>{
      before.call(m,shader,renderer);
      shader.uniforms.uBaseGrain=grain;
      const varying='varying vec3 vBasePosition;\n';
      shader.vertexShader=varying+shader.vertexShader.replace('#include <begin_vertex>',
        '#include <begin_vertex>\nvBasePosition=position;');
      shader.fragmentShader=varying+'uniform sampler2D uBaseGrain;\n'+shader.fragmentShader.replace(
        '#include <metalnessmap_fragment>','#include <metalnessmap_fragment>\n'+baseFinish);
    };
    m.needsUpdate=true;
    restore.set(m,()=>{m.onBeforeCompile=before;m.customProgramCacheKey=key;m.needsUpdate=true;});
  });
  return ()=>{for(const reset of restore.values())reset();};
}

// The embedded 767 x 667 artwork has a white paper background. Follow the
// die-cut edge inside the black ink, leaving the two light channels clear.
function stickerGeometry(w:number,h:number,scale:number,edge:number[][],holes:number[][]=[]){
  const shape=new THREE.Shape(edge.map(([x,y])=>new THREE.Vector2(x,h-y)));
  for(const [x,y,r] of holes)shape.holes.push(new THREE.Path().absarc(x,h-y,r,0,Math.PI*2,true));
  const g=new THREE.ShapeGeometry(shape);
  const {position,uv}=g.attributes;
  for(let i=0;i<position.count;i++){
    uv.setXY(i,position.getX(i)/w,position.getY(i)/h);
  }
  return g.center().scale(scale,scale,1);
}
const sticker=stickerGeometry(767,667,.115/747,[
  [54,12],[713,12],[754,53],[754,109],[715,150],[715,517],[754,558],[754,615],
  [713,655],[54,655],[13,615],[13,558],[52,517],[52,150],[13,109],[13,53],
]);
const detectorSticker=stickerGeometry(570,529,.1349/556,[
  [24,10],[544,10],[559,25],[559,124],[533,151],[533,376],[559,402],[559,503],
  [544,518],[24,518],[9,503],[9,402],[34,376],[34,151],[9,124],[9,25],
],[[82,42,25],[485,42,25],[82,485,25],[485,485,25]]);

// The STEP upper faces are already merged into a single mesh. Use the same
// centres and outward normals as field_plates_2027, in Three.js X/Z/Y order.
export const upperBaseFaces=[
  [.1342691839,.8793045332,-.0000397281,.46174861411,.88701083266,-.0000109029],
  [-.0619205588,.8793045332,.1133099655,-.23086486486,.88701083266,.39989148143],
  [-.0619894016,.8793045332,-.1132701824,-.23088374924,.88701083266,-.39988057853],
];

function printMaterial(map:THREE.Texture){
  if(map.colorSpace!==THREE.SRGBColorSpace||map.anisotropy!==8){
    map.colorSpace=THREE.SRGBColorSpace;map.anisotropy=8;map.needsUpdate=true;
  }
  return new THREE.MeshStandardMaterial({map,roughness:.29,metalness:0,
    polygonOffset:true,polygonOffsetFactor:-1,polygonOffsetUnits:-1});
}

export function installBaseStickers(asset:THREE.Object3D,map:THREE.Texture,detectorMap:THREE.Texture){
  const material=printMaterial(map);
  const batches:THREE.InstancedMesh[]=[];
  function attach(parent:THREE.Object3D,poses:THREE.Matrix4[]){
    const batch=new THREE.InstancedMesh(sticker,material,poses.length);
    batch.name='BaseSmallArmorStickers';
    batch.receiveShadow=true;
    poses.forEach((pose,i)=>batch.setMatrixAt(i,pose));
    parent.add(batch);
    batches.push(batch);
  }
  const crown=asset.getObjectByName('BaseUpperPlates');
  const receiver=asset.getObjectByName('DartReceiver');
  const face=receiver&&new THREE.Mesh(detectorSticker,printMaterial(detectorMap));
  if(receiver&&face){
    // Measured front plane of DartReceiver. It moves with the detector slide.
    face.name='DartArmorSticker';
    face.position.set(.00075446,1.12131897,0);
    face.quaternion.setFromRotationMatrix(new THREE.Matrix4().lookAt(
      new THREE.Vector3(.46174568,.8870124,0),new THREE.Vector3(),new THREE.Vector3(0,1,0)));
    face.receiveShadow=true;
    receiver.add(face);
  }
  if(crown){
    const origin=new THREE.Vector3(),up=new THREE.Vector3(0,1,0);
    attach(crown,upperBaseFaces.map(([x,y,z,nx,ny,nz])=>{
      const normal=new THREE.Vector3(nx,ny,nz);
      return new THREE.Matrix4().lookAt(normal,origin,up).setPosition(x,y,z);
    }));
  }
  // Lower mounts already carry the correct pitch and rotation. Their parent
  // also controls visibility when the STEP protective covers open and close.
  for(const prefix of crown?['LowerArmor_']:['LowerArmor_','TopArmor_']){
    const mounts=[0,1,2].map(i=>asset.getObjectByName(prefix+i));
    const parent=mounts[0]?.parent;
    if(!parent||!mounts.every(m=>m?.parent===parent))continue;
    const face=new THREE.Matrix4().makeRotationY(Math.PI/2);
    attach(parent,mounts.map(m=>{
      m!.updateMatrix();
      return m!.matrix.clone().multiply(face);
    }));
  }
  return ()=>{
    if(face){face.removeFromParent();face.material.dispose();}
    for(const batch of batches){batch.removeFromParent();batch.dispose();}
    material.dispose();
  };
}
