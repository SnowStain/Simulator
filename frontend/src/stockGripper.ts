import * as THREE from 'three';

// The shipped mast tool pivots at ArmWristRoll. Its centre of contact stays
// 150 mm along +X (arm.tool_length_m). +X is the lateral approach, +/-Y the
// jaw slides. The axial opening of a gripped unit faces +Z, clear of the palm.
const stock=new Set(['/assets/robot-2711-spec2027.glb','/assets/robot-2712-spec2027.glb','/assets/robot-2713-spec2027.glb']);
const fitted=new WeakMap<THREE.Object3D,THREE.Object3D>();
const material=(color:number,metalness:number,roughness:number)=>new THREE.MeshStandardMaterial({color,roughness,metalness});
const rubber=material(0x191c21,.05,.84),alloy=material(0xc3c9cd,.68,.35),gold=material(0xc28432,.56,.39),shell=material(0x343945,.52,.38);
const block=(parent:THREE.Object3D,m:THREE.Material,x:number,y:number,z:number,w:number,h:number,d:number)=>{
  const mesh=new THREE.Mesh(new THREE.BoxGeometry(w,h,d),m);
  mesh.position.set(x,y,z);
  parent.add(mesh);
};

// Figure 4-39. Make a recess for the pair of 7 mm rails either side of
// each central pad. The full 36 mm band contacts only the 57–93 mm waist.
const rail=.0325*Math.cos(Math.PI/6)+.0035;
const half=[[0,.030],[.011,.030],[.013,rail],[.01625,rail],[.020,rail],[.023,.026],[.028,.019]];
const inner=[...half.slice(1).reverse().map(([z,y])=>[-z,y]),...half];
function shoe(jaw:THREE.Object3D,sign:number,lo:number,hi:number,width:number,m:THREE.Material){
  const profile=(offset:number)=>inner.map(([z,y])=>new THREE.Vector2(z,sign*(y+offset)));
  const shape=new THREE.Shape([...profile(lo),...profile(hi).reverse()]);
  const geometry=new THREE.ExtrudeGeometry(shape,{depth:width,bevelEnabled:false});
  geometry.translate(.15,0,-width/2);
  const band=new THREE.Mesh(geometry,m);
  band.name=lo===0?'ContactPad':'FingerBack';
  jaw.add(band);
}

export function stockMast(url:string){return stock.has(url);}
export function stockTool(source:THREE.Object3D,url:string){
  if(!stockMast(url))return source;
  const cached=fitted.get(source);if(cached)return cached;
  const scene=source.clone(true);
  for(const prefix of ['','Aux_']){
    const roll=scene.getObjectByName(prefix+'ArmWristRoll');
    if(!roll)continue;
    // Blender exported -Y in model Z. The scene places simulation +Y
    // on world +Z. Mirror both mast pivots once, before animation/batching.
    const slew=scene.getObjectByName(prefix+'ArmSlew')!;
    slew.position.z=-slew.position.z;
    slew.rotation.y=-slew.rotation.y;
    const jaws=[0,1].map(i=>roll.getObjectByName(prefix+'GripperJaw_'+i)!);
    const motor=roll.getObjectByName(prefix+'WristRollMotor')!;
    // The original suction cone and palm are baked together in the GLB.
    // Replace them before rigid batching so no old jaw remains in a batch.
    roll.clear();
    roll.add(motor,...jaws);
    block(roll,shell,.063,0,0,.030,.043,.038);
    block(roll,alloy,.078,0,0,.016,.103,.030);
    block(roll,shell,.078,0,0,.017,.144,.021);
    block(roll,alloy,.087,0,0,.008,.149,.010);
    jaws.forEach((jaw,i)=>{
      const s=i?1:-1;
      jaw.clear();jaw.position.set(0,0,0);
      block(jaw,gold,.094,s*.04,0,.024,.016,.027);
      block(jaw,alloy,.114,s*.035,0,.041,.012,.022);
      shoe(jaw,s,0,.0035,.036,rubber);
      shoe(jaw,s,.0035,.011,.039,gold);
    });
  }
  fitted.set(source,scene);
  return scene;
}
export function stockClosure(jaws:(THREE.Object3D|undefined)[],opening:number,travel:number){
  jaws.forEach((jaw,i)=>{if(jaw)jaw.position.y=(i?1:-1)*travel*THREE.MathUtils.clamp(opening,0,1);});
}
