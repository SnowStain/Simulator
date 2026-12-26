import {readFileSync} from 'node:fs';
import {installChassis} from './heavy_chassis.mjs';
import * as T from 'three';
import {RoundedBoxGeometry} from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';

const {PI,sin,cos}=Math;
const finish=(color,metalness=.5,roughness=.42)=>new T.MeshStandardMaterial({color,metalness,roughness});
// Linear vertex colours select the same RM27 finishes as the other CAD rigs.
const carbon=finish(0x20232d),black=finish(0x0c0f16),edge=finish(0x404653),alloy=finish(0xc9ccd2);
const white=finish(0xfaf9f2),steel=finish(0x89909c),blue=finish(0x5f508b),rubber=finish(0x11151b);
const group=(parent,x,y,z)=>{const g=new T.Group();g.position.set(x,y,z);parent.add(g);return g;};
function mesh(parent,geo,mat,x,y,z){
  const m=new T.Mesh(geo,mat);m.position.set(x,y,z);parent.add(m);return m;
}
const box=(g,m,x,y,z,w,h,d,b=0)=>mesh(g,b?new RoundedBoxGeometry(w,h,d,2,b):new T.BoxGeometry(w,h,d),m,x,y,z);
function disk(g,m,x,y,z,r,len,axis='z',n=32){
  const a=mesh(g,new T.CylinderGeometry(r,r,len,n),m,x,y,z);
  if(axis==='z')a.rotation.x=PI/2;
  if(axis==='x')a.rotation.z=-PI/2;
  return a;
}
function bar(g,m,a,b,r){
  const p=new T.Vector3(...a),q=new T.Vector3(...b),mid=p.clone().lerp(q,.5);
  const s=disk(g,m,...mid.toArray(),r,p.distanceTo(q),'y',12);
  s.quaternion.setFromUnitVectors(new T.Vector3(0,1,0),q.sub(p).normalize());
  return s;
}
function plate(g,m,outline,thickness,z){
  const path=new T.Shape(outline.map(([x,y])=>new T.Vector2(x,y)));
  const geo=new T.ExtrudeGeometry(path,{depth:thickness,bevelEnabled:false});
  return mesh(g,geo,m,0,0,z-thickness/2);
}
const sidePlate=JSON.parse(readFileSync(new URL('../frontend/src/sidePlate.json',import.meta.url),'utf8'));
function armor(g,glow,x,y,z,yaw){
  const a=group(g,x,y,z);a.rotation.y=yaw;
  const face=group(a,0,0,0);face.rotation.x=-PI/12;
  const holder=group(face,0,0,0);holder.rotation.y=-PI/2;
  for(const [key,material] of Object.entries({body:black,panel:carbon,bolts:edge,lamp:glow})){
    const {points,indices}=sidePlate[key],geo=new T.BufferGeometry();
    geo.setAttribute('position',new T.Float32BufferAttribute(points.map(v=>v/100000),3));
    geo.setIndex(indices);geo.computeVertexNormals();mesh(holder,geo,material,0,0,0);
  }
  const digit=group(face,0,0,.0006);
  plate(digit,white,[[-.019,.032],[.003,.055],[.018,.055],[.008,-.055],[-.011,-.055],[-.003,.028],[-.019,.015]],.001,0);
}

function chassis(p){
  const g=p.base,glow=p.chassis.lamps;
  const joints=installChassis(p,{carbon,black,edge,alloy,steel,blue,rubber,group,mesh,box,disk,plate,bar});
  // The simulator translates the bearing during tool exchange. Use a
  // telescoping seat between the deck and the moving shoulder plate.
  const seat=group(g,.12,.279,0);
  joints.set(seat,'HCLift');
  disk(seat,carbon,0,.0135,0,.075,.027,'y',48);
  disk(seat,steel,0,.019,0,.0755,.003,'y',48);
  disk(seat,edge,0,.003,0,.085,.006,'y',48);
  for(const s of [-1,1]){
    // Face centres in the vehicle frame, shared with physics::armor_axes.
    armor(g,glow,.049775,.227564,s*.266972,s>0?0:PI);
  }
  armor(g,glow,.305247,.267564,0,PI/2);
  armor(g,glow,-.228697,.172564,0,-PI/2);
  return joints;
}

// One hollow detector on the barrel axis. Keep the enlarged housing's flats,
// LED span and exit plane from heavySpeedModule.ts, without a second sleeve.
function detector(parent,glow){
  const g=group(parent,0,0,0),shell=edge;
  const start=.146,end=.304,half=.0217*42.5/17;
  function housing(m,from,to,w,h,corner,bore){
    const profile=new T.Shape([
      [-w+corner,-h],[w-corner,-h],[w,-h+corner],[w,h-corner],
      [w-corner,h],[-w+corner,h],[-w,h-corner],[-w,-h+corner],
    ].map(a=>new T.Vector2(...a)));
    const aperture=new T.Path();
    aperture.absarc(0,0,bore,0,2*PI,true);
    profile.holes.push(aperture);
    const bevel=.0012;
    const geo=new T.ExtrudeGeometry(profile,{depth:to-from-2*bevel,curveSegments:16,
      bevelThickness:bevel,bevelSize:bevel,bevelSegments:1});
    mesh(g,geo.rotateY(PI/2),m,from+bevel,0,0);
  }
  housing(shell,start,end-.012,half-.0012,.047,.014,.025);
  housing(carbon,end-.012,end-.003,.051,.045,.013,.029);
  const lip=[[.023,.292],[.029,.292],[.029,.302],[.027,end],[.024,end],[.023,.303],[.023,.292]];
  mesh(g,new T.LatheGeometry(lip.map(a=>new T.Vector2(...a)),64).rotateZ(-PI/2),edge,0,0,0);
  for(const s of [-1,1]){
    const mid=(start+end)/2-.005;
    box(g,black,mid,0,s*(half+.001),end-start-.037,.017,.004,.002);
    box(g,glow,mid,0,s*(half+.003),end-start-.046,.008,.002,.001);
    for(const y of [-.031,.031])disk(g,alloy,end-.002,y,s*.032,.003,.002,'x',8);
  }
  return g;
}

function launcher(p){
  const g=p.launcher,adapter=g.getObjectByName('launcher rear adapter');
  const ball=g.getObjectByName('42.5 mm projectile visual');
  if(adapter?.parent!==g||ball?.parent!==g||p.rotors.length!==3)throw Error('Unexpected launcher assembly');
  g.clear().add(ball);
  flange(g);
  collar(g,edge,.030,.059,.027,.025,'x');
  const urethane=finish(0xe3d6af,.03,.69),carrier=edge;
  for(const rotor of p.rotors){
    // Preserve each source wheel's tangent frame. Only the tyre and hub spin.
    const frame=rotor.parent;
    frame.clear().add(rotor);
    g.add(frame);
    rotor.clear();
    const tyre=[[.020,-.013],[.0335,-.013],[.0353,-.0123],[.036,-.0105],
      [.036,.0105],[.0353,.0123],[.0335,.013],[.020,.013],[.020,-.013]];
    mesh(rotor,new T.LatheGeometry(tyre.map(a=>new T.Vector2(...a)),32).rotateX(PI/2),urethane,0,0,0);
    disk(rotor,carbon,0,0,0,.020,.027);
    for(const s of [-1,1]){
      disk(rotor,steel,0,0,s*.014,.012,.002,'z',20);
      // Off-centre hub fasteners make the spin visible without painted stripes.
      for(let j=0;j<3;j++){
        const a=j*2*PI/3;
        disk(rotor,alloy,.016*cos(a),.016*sin(a),s*.014,.0019,.001,'z',8);
      }
      // The two fork cheeks seat on the rear flange and detector shoulder.
      plate(frame,carrier,[[-.051,-.019],[-.041,-.019],[-.010,-.010],[.010,-.010],
        [.045,-.021],[.057,-.021],[.057,-.012],[.010,.010],[-.010,.010],[-.051,-.005]],.006,s*.019);
      disk(frame,blue,0,0,s*.019,.013,.008,'z',20);
    }
    disk(frame,steel,0,0,.024,.007,.003,'z',16);
    disk(frame,black,0,0,.026,.0035,.0015,'z',6);
    disk(frame,carbon,0,0,-.035,.018,.026);
    disk(frame,edge,0,0,-.049,.015,.003);
  }
  return {detector:detector(g,p.chassis.lamps),ball};
}
// Hollow, low-segment races. Positive and negative faces share the same bore.
function collar(g,m,at,r,bore,w,axis){
  const a=w/2;
  const shape=new T.Shape();
  shape.absarc(0,0,r,0,2*PI,false);
  const hole=new T.Path();
  hole.absarc(0,0,bore,0,2*PI,true);shape.holes.push(hole);
  const solid=new T.ExtrudeGeometry(shape,{depth:w,curveSegments:20,bevelEnabled:false});
  solid.translate(0,0,-a).rotateX(-PI/2);
  if(axis==='x')solid.rotateZ(-PI/2);
  if(axis==='z')solid.rotateX(PI/2);
  return mesh(g,solid,m,axis==='x'?at:0,axis==='y'?at:0,axis==='z'?at:0);
}
function flange(g){
  collar(g,carbon,.008,.075,.027,.016,'x');
  collar(g,steel,.017,.070,.027,.004,'x');
  for(let i=0;i<6;i++){
    const a=i*PI/3;
    disk(g,blue,.020,.061*sin(a),.061*cos(a),.004,.004,'x',8);
  }
}
function redrawArm(p){
  // Keep every HTML transform, including both module roots and the six
  // locking jaws. Redraw the fixed parts of each joint in its local frame.
  const status=p.qc.getObjectByName('QC status ring').material;
  const moving=new Set([p.base,p.yaw,p.j1,p.endPitch,p.pinion,p.qc,p.forearm,p.roll,
    p.wrist,p.tool,p.pulley,p.gripper,p.launcher,...p.locks.map(a=>a.g)]);
  const strip=g=>{
    for(const child of [...g.children]){
      if(moving.has(child))continue;
      if(child.isMesh)child.removeFromParent();
      else strip(child);
    }
  };
  for(const g of [p.body,p.yaw,p.j1,p.endPitch,p.pinion,p.qc,p.forearm])strip(g);
  const mount=group(p.body,.12,0,0);
  box(mount,edge,0,.314,0,.171,.016,.191,.005);
  collar(mount,carbon,.332,.071,.023,.022,'y');
  collar(mount,steel,.341,.068,.023,.006,'y');
  box(p.yaw,carbon,0,.006,0,.151,.012,.171,.004);
  for(const s of [-1,1]){
    plate(p.yaw,carbon,[[-.071,.011],[.071,.011],[.071,.122],[.034,.167],
      [-.034,.167],[-.071,.122]],.014,s*.074);
    disk(p.yaw,edge,0,.105,s*.087,.050,.015);
    disk(p.yaw,steel,0,.105,s*.096,.042,.005);
    disk(p.yaw,carbon,0,.105,s*.1,.034,.005);
    const web=[[-.056,-.032],[-.027,-.059],[.03,-.059],[.16,-.046],[.195,-.064],
      [.246,-.064],[.284,-.030],[.284,.030],[.246,.064],[.195,.064],
      [.16,.046],[.03,.059],[-.027,.059],[-.056,.032]];
    plate(p.j1,blue,web,.011,s*.063);
    plate(p.j1,carbon,[[-.039,-.026],[0,-.049],[.22,-.042],[.264,-.022],
      [.264,.022],[.22,.042],[0,.049],[-.039,.026]],.004,s*.070);
    box(p.j1,edge,.110,0,s*.073,.12,.043,.003);
    for(const x of [.053,.167])disk(p.j1,steel,x,0,s*.076,.004,.004,'z',8);
    for(const y of [-.043,.043])bar(p.j1,edge,[.041,y,s*.048],[.173,y,s*.048],.007);
    collar(p.endPitch,edge,s*.062,.050,.026,.040,'z');
    collar(p.endPitch,steel,s*.084,.045,.026,.006,'z');
    collar(p.endPitch,carbon,s*.089,.037,.026,.005,'z');
    bar(p.endPitch,carbon,[0,-.034,s*.037],[.095,-.043,s*.037],.011);
    bar(p.endPitch,edge,[0,.034,s*.037],[.095,.043,s*.037],.009);
  }
  disk(p.yaw,edge,0,.105,-.114,.043,.030);
  disk(p.yaw,blue,0,.105,-.131,.028,.005);
  disk(p.j1,edge,.170,.050,-.110,.029,.071);
  disk(p.j1,steel,.170,.050,-.146,.025,.005);
  disk(p.pinion,blue,0,0,.004,.0295,.009);
  disk(p.pinion,steel,0,0,.010,.011,.004,'z',12);
  // The 60 mm feed bends follow the HTML centre line. A smooth outer
  // sweep replaces the separately tessellated interior and roller cages.
  const path=[];
  for(let k=0;k<=12;k++){
    const a=k*PI/24;
    path.push(new T.Vector3(.060-.060*cos(a),0,.086+.060*sin(a)));
  }
  for(let k=0;k<=12;k++){
    const a=k*PI/24;
    path.push(new T.Vector3(.16+.060*sin(a),0,.086+.060*cos(a)));
  }
  mesh(p.j1,new T.TubeGeometry(new T.CatmullRomCurve3(path),32,.024,20,false),edge,0,0,0);
  for(const x of [.060,.160])disk(p.j1,steel,x,0,.146,.026,.009,'x',24);
  collar(p.j1,edge,.035,.036,.024,.105,'z');
  box(p.endPitch,carbon,.068,.063,0,.080,.024,.043,.004);
  box(p.endPitch,black,.109,.063,0,.005,.018,.033);
  disk(p.endPitch,finish(0x204564),.113,.063,0,.007,.004,'x',16);
  collar(p.endPitch,edge,.043,.034,.024,.092,'x');
  collar(p.qc,edge,-.017,.071,.026,.028,'x');
  collar(p.qc,carbon,-.008,.075,.026,.013,'x');
  collar(p.qc,status,-.020,.072,.069,.004,'x').name='QC status ring';
  flange(p.forearm);
  disk(p.forearm,edge,.048,0,0,.043,.064,'x');
  for(const s of [-1,1])box(p.forearm,carbon,.046,.000,s*.054,.06,.048,.012);
  disk(p.forearm,carbon,.071,0,0,.067,.011,'x');
  disk(p.forearm,blue,.084,0,0,.045,.015,'x');
}

function jaws(p){
  // The folded forearm sweeps the rear 3 mm of the palm. Keep its front
  // face at X=61 mm and all wrist, slide and fingertip frames unchanged.
  const palm=p.gripper.children.find(m=>m.position.x===.03&&m.position.y===0&&m.position.z===0);
  palm.geometry=new RoundedBoxGeometry(.058,.052,.062,3,.006);
  palm.position.x=.032;
  for(const {g,s} of p.jaws){
    // Trim the rear of the HTML finger, leaving the front edge and pivot in place.
    // The exported wrist cheek extends to X=34 mm in the roll frame.
    const root=g.children.find(m=>m.position.x===.035&&m.position.y===s*.023);
    root.geometry=new RoundedBoxGeometry(.028,.012,.028,2,.002);
    root.position.x=.049;
    // Opposite slide tongues run in separate tracks inside the palm.
    box(g,root.material,.043,s*.004,s*.006,.012,.028,.008);
    // The original pad starts at 22 mm. A 6 mm liner contacts the Ø60 waist
    // at the 100 mm TCP with the finger origins at ±14 mm, between the rails.
    box(g,rubber,.100,s*.019,0,.020,.006,.022);
  }
}
export function dressHeavyConcept(p){
  const joints=chassis(p);
  redrawArm(p);
  jaws(p);
  return {...launcher(p),joints};
}
