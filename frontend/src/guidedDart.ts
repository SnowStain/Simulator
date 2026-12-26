import * as THREE from 'three';
import {mergeGeometries} from 'three/examples/jsm/utils/BufferGeometryUtils.js';

// Visual model in local art coordinates. The origin is the front lip and
// +Y is the view axis used by DartFlights. The four vanes share one template.
const purple=0x8b3dff,highlight=0xb08aff,black=0x12131b,metal=0x9096a4;
const finish=new THREE.MeshStandardMaterial({vertexColors:true,roughness:.46,metalness:.27});
type Part=THREE.BufferGeometry;
function paint(g:Part,tint:number){
  const n=g.attributes.position.count,c=new THREE.Color(tint),colors=new Float32Array(n*3);
  for(let i=0;i<n;i++)c.toArray(colors,3*i);
  g.setAttribute('color',new THREE.BufferAttribute(colors,3));
  return g;
}
function box(w:number,h:number,d:number,x:number,y:number,z:number,tint:number){
  return paint(new THREE.BoxGeometry(w,h,d).translate(x,y,z),tint);
}
function collar(r:number,back:number,y:number,length:number,tint:number,sides=16){
  return paint(new THREE.CylinderGeometry(r,back,length,sides).translate(0,y,0),tint);
}
function sheet(points:number[][],thickness:number,bevel=.35){
  const g=new THREE.ExtrudeGeometry(new THREE.Shape(points.map(([x,y])=>new THREE.Vector2(x,y))),{
    depth:thickness,bevelSegments:1,bevelSize:bevel,bevelThickness:bevel,steps:1,
  }).translate(0,0,-thickness/2);
  const uv=g.attributes.uv;
  for(let i=0;i<uv.count;i++)uv.setXY(i,uv.getX(i)/9,uv.getY(i)/9);
  return g;
}
function batch(name:string,parts:Part[],material:THREE.Material){
  const mesh=new THREE.Mesh(mergeGeometries(parts.map(g=>g.index?g.toNonIndexed():g))!,material);
  mesh.name=name;
  mesh.receiveShadow=true;
  return mesh;
}

function buildModel(carbon:THREE.Material){
  const model=new THREE.Group();
  model.name='GuidedDart';
  // Match DartRound1's lip-to-tail extent in both the rack and flight.
  model.scale.setScalar(.2374052/244);
  // Recessed glass, pale bezel, luminous transponder and dark retaining band.
  const frame=[
    collar(8.1,8.1,-3,1.5,0x07101f),collar(5.6,5.6,-2,1,0x163552),
    collar(19.7,21,-17,3,metal),collar(21,21,-21,5,black),
    collar(20.8,20.8,-24,1.4,metal),collar(19.8,18,-28,7,black,8),
    collar(17.6,16.2,-64,68,black,8),collar(16,7.4,-108,22,black,8),
    collar(7.4,6.5,-155,83,0x20212a,12),collar(8.3,8.3,-127,5,metal),
    collar(8,8,-181,3,metal),collar(12,15,-194,18,black,8),
    collar(15,15,-208,12,0x30323d,8),collar(15,12,-226,24,black,8),
    collar(10,9,-240,5,metal),collar(7,7,-243,2,black),
  ];
  // The coloured outer barrel leaves a dark aperture in the centre.
  const barrel=new THREE.CylinderGeometry(17.6,19.8,15.7,32,1,true).translate(0,-8,0);
  const lip=new THREE.RingGeometry(8.3,17.6,32).rotateX(-Math.PI/2).translate(0,-.15,0);
  const lens=new THREE.CylinderGeometry(8.3,8.3,3,32,1,true).scale(-1,1,1).translate(0,-1.65,0);
  const shell=mergeGeometries([barrel,lip,lens])!;
  const rim=new THREE.TorusGeometry(17.7,.65,6,32).rotateX(Math.PI/2).translate(0,-.8,0);
  frame.push(paint(rim,0xe7e6ef));
  for(let i=0;i<4;i++){
    const a=i*Math.PI/2;
    // Chamfered purple shells with a recessed seam and contrasting fasteners.
    const fairing=[[-10,-26],[10,-26],[13,-32],[13,-86],[8,-97],[-8,-97],[-13,-86],[-13,-32]];
    const panel=paint(sheet(fairing,3,.9).translate(0,0,16),purple);
    const strip=paint(sheet([[-11,-38],[-8,-35],[-8,-71],[-11,-75]],.32,.1).translate(0,0,18.52),0x3a1470);
    const pieces=[panel,strip,box(1.1,25,.4,-9.5,-52,18.9,highlight),
      box(9,1.5,.55,3,-84,18.6,black),box(7,1.5,.55,4,-88,18.6,black),
      box(2.4,51,2.2,0,-152,7,0x0c0c10),box(1,46,.9,0,-152,8.2,0xb97545),
      box(19,26,9,0,-214,13,black),box(16,19,3,0,-217,18,metal),
      box(12,11,1,0,-218,20,0x171922),box(8,3,1,0,-218,20.6,0x78af70)];
    for(const x of [-8,8])pieces.push(paint(new THREE.CylinderGeometry(1.25,1.25,.7,8)
      .rotateX(Math.PI/2).translate(x,-32,18.65),metal));
    frame.push(...pieces.map(g=>g.rotateY(a)));
  }
  model.add(batch('GuidedFuselage',frame,finish));

  // The wing, thin outer rail and rear support surround an open bay. The
  // coloured control surface is a separate child at the trailing hinge.
  const wing=new THREE.Group();
  wing.name='GuidedWing';
  const main=sheet([[13,-62],[22,-76],[27,-91],[34,-96],[73,-99],[79,-104],
    [79,-127],[74,-131],[9,-132],[6,-116],[10,-89]],2.2);
  const brace=sheet([[7,-172],[17,-190],[75,-193],[79,-196],[79,-212],[11,-212],[7,-202]],2.3);
  const rail=sheet([[76,-106],[80,-106],[80,-240],[76,-240]],5.2);
  wing.add(batch('GuidedCarbonWing',[main,brace,rail],carbon));
  const fittings=[
    box(1.6,19,5,80.5,-119,0,purple),box(1.6,20,5,80.5,-157,0,purple),
    box(1.6,18,5,80.5,-192,0,purple),box(5,32,3,21,-113,0,black),
    box(3,16,4,19,-113,0,metal),box(56,2,3,47,-209.5,0,black),
    paint(new THREE.CylinderGeometry(1.3,1.3,61,8).rotateZ(Math.PI/2).translate(46,-213,0),metal),
  ];
  for(const x of [22,48,72]){
    fittings.push(paint(new THREE.CylinderGeometry(2.1,2.1,7,10).rotateZ(Math.PI/2).translate(x,-213,0),black));
    fittings.push(paint(new THREE.CylinderGeometry(1.5,1.5,3.3,8).rotateX(Math.PI/2).translate(x,-202,0),metal));
  }
  wing.add(batch('GuidedTrim',fittings,finish));
  const rudder=new THREE.Group();
  rudder.name='TailRudder';
  rudder.position.y=-213;
  rudder.add(batch('RudderCarbon',[sheet([[17,-1.8],[75,-1.8],[75,-27],[70,-30],[18,-30],[15,-26]],2.1)],carbon));
  const trim=[[20,-3.5],[73,-3.5],[73,-25],[69,-27],[20,-27],[18,-24]];
  rudder.add(batch('RudderSkin',[paint(sheet(trim,.45,.12).translate(0,0,1.69),purple),
    paint(sheet(trim,.45,.12).translate(0,0,-1.69),purple)],finish));
  wing.add(rudder);
  for(let i=0;i<4;i++){
    const vane=wing.clone();
    vane.rotation.y=(2*i+1)*Math.PI/4;
    model.add(vane);
  }
  return {model,shell};
}

let template:ReturnType<typeof buildModel>|undefined;
export function createGuidedDart(carbon:THREE.Material,trigger:THREE.Material){
  template??=buildModel(carbon);
  const model=template.model.clone();
  const lamp=new THREE.Mesh(template.shell,trigger);
  lamp.name='DartTrigger';
  model.add(lamp);
  return model;
}
