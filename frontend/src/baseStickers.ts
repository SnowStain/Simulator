import * as THREE from 'three';

// RMUC 2027 construction specification, p. 89, appendix figures 3 and 4.
export const BASE_STICKER='/assets/base-small-armor-2027.png';
export const DETECTOR_STICKER='/assets/base-dart-armor-2027.png';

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
const upper=[
  [.1342691839,.8793045332,-.0000397281,.46174861411,.88701083266,-.0000109029],
  [-.0619205588,.8793045332,.1133099655,-.23086486486,.88701083266,.39989148143],
  [-.0619894016,.8793045332,-.1132701824,-.23088374924,.88701083266,-.39988057853],
];

function printMaterial(map:THREE.Texture){
  if(map.colorSpace!==THREE.SRGBColorSpace||map.anisotropy!==4){
    map.colorSpace=THREE.SRGBColorSpace;map.anisotropy=4;map.needsUpdate=true;
  }
  return new THREE.MeshStandardMaterial({map,roughness:.83,metalness:0,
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
    attach(crown,upper.map(([x,y,z,nx,ny,nz])=>{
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
