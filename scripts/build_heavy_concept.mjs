// node scripts/build_heavy_concept.mjs <path to HeavyConcept_Interactive_Simulator.html>
// Export once, offline. The viewer only loads the resulting articulated, self-contained GLB.
import {readFileSync,writeFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {runInNewContext} from 'node:vm';
import * as THREE from 'three';
import {RoundedBoxGeometry} from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';
import {mergeGeometries,mergeVertices} from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import {GLTFExporter} from 'three/examples/jsm/exporters/GLTFExporter.js';
import {MeshoptSimplifier} from 'meshoptimizer';
import {dressHeavyConcept} from './heavy_body.mjs';
import {bakeGround} from './ground_finish.mjs';

const html=readFileSync(process.argv[2],'utf8');
if(createHash('sha256').update(html).digest('hex')!=='082727d652d295565dfedcda87a76178e54f0b154de88ff73bceba28fa5494fe')
  throw Error('HeavyConcept source changed. Review the geometry and joint bindings before exporting.');
// Only the reviewed forward kinematics and geometry constructors, including the embedded STEP
// vertex buffers. Omit the web app, controls, renderer, telemetry and bundled copy of Three.
const kinematics=html.slice(html.indexOf('var wt='),html.indexOf('function nD(i,A)'));
const geometry=html.slice(html.indexOf('var rD='),html.indexOf('function wD(i)'))
  .replace('wheels:Y,tracks:oA','lamps:Q,trim:p,panels:N,wheels:Y,tracks:oA')
  .replace('contact:G0','contact:G0,base:qA.group,pinion:MA,roll:V,wrist:X,tool:NA,pulley:GA,jaws:rn,locks:kA,rotors:O0');
const robot=runInNewContext(kinematics+geometry+';PD(three)',{
  three:THREE,ZA:THREE.BufferGeometry,l0:THREE.BufferAttribute,lt:RoundedBoxGeometry,atob,console,Float32Array,Uint32Array,
},{timeout:30000});
const p=robot.parts;
robot.update({module:'forearm',q:[0,75,-120,0,15,0].map(THREE.MathUtils.degToRad),opening:.4,armorNumber:1});
const {detector,ball,joints:chassisJoints}=dressHeavyConcept(p);
p.contact.removeFromParent();
p.launcher.visible=true;
p.chassis.lamps.name='TeamGlow';
p.chassis.trim.name='TeamPrimaryTrim';
p.chassis.panels.name='TeamPrimaryPanel';
p.qc.getObjectByName('QC status ring').material.name='HCStatus';
const breech=new THREE.Group();
breech.position.copy(ball.position);
ball.position.set(0,0,0);
p.launcher.add(breech);
breech.add(ball);

// Leave the modules with independent roots so they can sit on the workbench in world space.
// Bake fixed children in their joint frames. Keep the detector identifiable
// as a single assembly for inspection of the finished launcher.
const joints=new Map([
  ...chassisJoints,
  [robot.group,'HeavyConcept'],[p.base,'Chassis'],[p.body,'HCMount'],[p.yaw,'HCYaw'],
  [p.j1,'HCRootPitch'],[p.endPitch,'HCEndPitch'],[p.pinion,'HCPinion'],[p.qc,'HCConnector'],
  [p.forearm,'HCForearm'],[p.roll,'HCInputRoll'],[p.wrist,'HCWristPitch'],[p.tool,'HCWristRoll'],
  [p.pulley,'HCPulley'],[p.gripper,'HCSideGrip'],[p.launcher,'HCLauncher'],[breech,'HCRound'],
  [detector,'MuzzleSpeedModule'],
]);
// In the source, -Z front, -Z rear, +Z front, +Z rear. In physics.rs, rear before front.
p.chassis.wheels.forEach((wheel,i)=>joints.set(wheel,'HCWheel'+[2,0,3,1][i]));
p.jaws.forEach(({g},i)=>joints.set(g,'HCJaw'+i));
p.locks.forEach(({g},i)=>joints.set(g,'HCLock'+i));
p.rotors.forEach((rotor,i)=>joints.set(rotor,'HCSpin'+i));
robot.group.add(p.base);
robot.group.updateMatrixWorld(true);
const nodes=new Map(),batches=new Map();
function collect(node,parent){
  if(!node.visible)return;
  if(joints.has(node)){
    const joint=new THREE.Group();
    joint.name=joints.get(node);
    joint.userData.motionBoundary=true;
    if(parent){
      const local=parent.matrixWorld.clone().invert().multiply(node.matrixWorld);
      local.decompose(joint.position,joint.quaternion,joint.scale);
      nodes.get(parent).add(joint);
    }
    nodes.set(node,joint);
    batches.set(node,new Map());
    parent=node;
  }
  if(node.isMesh){
    const local=parent.matrixWorld.clone().invert().multiply(node.matrixWorld);
    const groups=batches.get(parent),material=node.material;
    if(!groups.has(material))groups.set(material,[]);
    for(let i=0;i<(node.isInstancedMesh?node.count:1);i++){
      const transform=new THREE.Matrix4();
      if(node.isInstancedMesh)node.getMatrixAt(i,transform);
      const g=node.geometry.index?node.geometry.toNonIndexed():node.geometry.clone();
      g.deleteAttribute('uv');
      groups.get(material).push(g.applyMatrix4(transform.premultiply(local)));
    }
  }
  for(const child of node.children)collect(child,parent);
}
collect(robot.group,null);
if(nodes.size!==joints.size)throw Error('Missing HeavyConcept motion node');
await MeshoptSimplifier.ready;
let triangles=0;
// As on the 2771, keep just two vertex-colour batches per joint, with
// separate materials for referee lamps, the coupler status and the ball.
const graphite=new THREE.MeshStandardMaterial({name:'RobotMatteGraphite',vertexColors:true,metalness:.26,roughness:.56});
const metal=new THREE.MeshStandardMaterial({name:'MachinedAlloy',vertexColors:true,metalness:.62,roughness:.32});
const paint=new Map([
  [0x15618e,0x5f508b],[0x47cfdd,0x947acb],[0xf07828,0x5f508b],
  [0x1b2329,0x20232d],[0x252d33,0x404653],[0x070b0d,0x0c0f16],
  [0x7e8b91,0x89909c],[0x9eacb2,0x89909c],[0xb18c45,0x89909c],
]);
for(const [parent,groups] of batches){
  const surfaces=new Map();
  for(const [material,parts] of groups){
    const rgb=material.color.getHex();
    const pigment=paint.get(rgb)??rgb;
    const separate=material.name==='TeamGlow'||material.name==='HCStatus'||parent===breech;
    const finish=separate?material:([0xc9ccd2,0x89909c].includes(pigment)?metal:graphite);
    if(!surfaces.has(finish))surfaces.set(finish,[]);
    if(!separate){
      const color=new THREE.Color(pigment);
      for(const geo of parts){
        const values=new Float32Array(geo.attributes.position.count*3);
        for(let j=0;j<values.length;j+=3)color.toArray(values,j);
        geo.setAttribute('color',new THREE.BufferAttribute(values,3));
      }
    }
    surfaces.get(finish).push(...parts);
  }
  for(const [material,parts] of surfaces)emit(parent,material,parts);
}
function emit(parent,material,parts){
  const source=mergeVertices(mergeGeometries(parts),1e-6);
  const indices=Uint32Array.from(source.index.array);
  // Preserve the circular outlines seen end-on and during wheel rotation.
  const tolerance=(parent===detector||p.rotors.includes(parent)) ? .0001 : .0007;
  const [simple]=MeshoptSimplifier.simplify(indices,source.attributes.position.array,3,
    Math.max(3,Math.floor(indices.length/30)*3),tolerance,['ErrorAbsolute']);
  if(!simple.length)return;
  const [remap,count]=MeshoptSimplifier.compactMesh(simple);
  const mesh=new THREE.BufferGeometry();
  for(const key of Object.keys(source.attributes)){
    const values=new Float32Array(3*count),old=source.attributes[key].array;
    for(let i=0;i<remap.length;i++)if(remap[i]<count)values.set(old.subarray(i*3,i*3+3),remap[i]*3);
    mesh.setAttribute(key,new THREE.BufferAttribute(values,3));
  }
  mesh.setIndex(Array.from(simple));
  mesh.normalizeNormals();
  triangles+=simple.length/3;
  nodes.get(parent).add(new THREE.Mesh(mesh,material));
}
// The binary exporter only needs FileReader for converting a Blob to an ArrayBuffer.
globalThis.FileReader=class{
  async readAsArrayBuffer(blob){this.result=await blob.arrayBuffer();this.onloadend();}
};
const glb=await new GLTFExporter().parseAsync(nodes.get(robot.group),{binary:true,trs:true});
console.log({joints:nodes.size,triangles,bytes:glb.byteLength});
writeFileSync(new URL('../frontend/public/assets/robot-heavy-concept.glb',import.meta.url),bakeGround(glb,2711));
