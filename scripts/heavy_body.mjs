import {readFileSync} from 'node:fs';
// HeavyConcept, +X forward. The reference photos supply proportions and finishes.
// The existing 2711 envelope and the HTML yaw bearing define the absolute scale.
import * as T from 'three';
import {RoundedBoxGeometry} from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';

const {PI,sin,cos}=Math;
const finish=(color,metalness=.5,roughness=.42)=>new T.MeshStandardMaterial({color,metalness,roughness});
const carbon=finish(0x151821,.38),black=finish(0x090d14,.34),edge=finish(0x353944,.76),alloy=finish(0xb8c3c9,.72,.3);
const tread=finish(0x363944,.06,.75),white=finish(0xf4f5fc,0,.62),purple=finish(0x8972d2,.35),lime=finish(0xc2e25d,.22);
const gold=finish(0xf3a526,.7),blue=finish(0x315eb3,.62),rubber=finish(0x0b0f16,.04,.9);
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
function ring(g,m,x,y,z,r,b,axis='z'){
  const a=mesh(g,new T.TorusGeometry(r,b,8,40),m,x,y,z);
  if(axis==='x')a.rotation.y=PI/2;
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
  const face=group(a,0,0,0);face.rotation.x=-.103;
  const holder=group(face,0,0,.0035);holder.rotation.y=-PI/2;
  for(const [key,material] of Object.entries({body:black,panel:carbon,bolts:edge,lamp:glow})){
    const {points,indices}=sidePlate[key],geo=new T.BufferGeometry();
    geo.setAttribute('position',new T.Float32BufferAttribute(points.map(v=>v/100000),3));
    geo.setIndex(indices);geo.computeVertexNormals();mesh(holder,geo,material,0,0,0);
  }
  const digit=group(face,0,0,.004);
  plate(digit,white,[[-.019,.032],[.003,.055],[.018,.055],[.008,-.055],[-.011,-.055],[-.003,.028],[-.019,.015]],.001,0);
  for(const s of [-1,1])box(a,edge,s*.0475,.018,-.036,.012,.022,.068,.003);
}
function mecanum(wheel,x,z,sign){
  const r=.07689;
  wheel.clear();wheel.position.set(x,r,z);wheel.rotation.set(0,0,-PI/2);
  disk(wheel,black,0,0,0,.035,.043);
  disk(wheel,edge,0,0,0,.019,.056);
  for(const side of [-1,1]){
    ring(wheel,black,0,0,side*.019,.056,.004);
    disk(wheel,carbon,0,0,side*.025,.017,.006,'z',10);
    disk(wheel,alloy,0,0,side*.029,.005,.004,'z',6);
    for(let i=0;i<8;i++){
      const spoke=group(wheel,0,0,side*.018);
      spoke.rotation.z=PI*i/4;
      box(spoke,carbon,.037,0,0,.044,.012,.007,.002);
      disk(spoke,alloy,.052,0,side*.005,.0025,.004,'z',8);
    }
  }
  for(let i=0;i<16;i++){
    const a=i*PI/8,roll=group(wheel,.06689*cos(a),.06689*sin(a),0);
    roll.quaternion.setFromUnitVectors(new T.Vector3(0,1,0),new T.Vector3(-sin(a),cos(a),sign).normalize());
    mesh(roll,new T.LatheGeometry([[.003,-.02],[.008,-.016],[.01,0],[.008,.016],[.003,.02]].map(p=>new T.Vector2(...p)),12),tread,0,0,0);
    for(const side of [-1,1])disk(roll,alloy,0,side*.019,0,.004,.005,'y',8);
  }
}
function trackedCorner(g,s){
  const z=s*.166,a=[.202,.07689,z],b=[.27,.229,z];
  plate(g,carbon,[[.158,.071],[.186,.056],[.25,.182],[.267,.222],[.24,.224],[.184,.118]],.014,z);
  bar(g,edge,a,b,.011);
  for(const u of [-1,1]){
    bar(g,rubber,[a[0]+u*.031,a[1],z],[b[0]+u*.018,b[1],z],.007);
    for(let i=1;i<18;i++){
      const p=i/18;
      box(g,black,.202+.068*p+u*(.031-.013*p),.07689+.15211*p,z,.014,.004,.023).rotation.z=-.42;
    }
  }
  for(const [x,y,r] of [[.202,.07689,.032],[.27,.229,.018]]){
    disk(g,edge,x,y,z,r,.023);ring(g,rubber,x,y,z,r,.005);
    disk(g,gold,x,y,z+s*.013,r*.73,.004);disk(g,alloy,x,y,z+s*.018,.006,.008);
  }
  bar(g,edge,[.27,.229,z],[.18,.207,z],.006);
  bar(g,edge,[.27,.229,z],[.19,.14,z],.006);
}
function spring(g,s,x){
  const z=s*.183,lo=[x,.119,z],hi=[x-(x>0?.018:-.055),.239,z];
  const start=new T.Vector3(...lo),dir=new T.Vector3(...hi).sub(start);
  const spring=group(g,...lo);spring.quaternion.setFromUnitVectors(new T.Vector3(0,1,0),dir.clone().normalize());
  const len=dir.length(),curve=[];
  disk(spring,alloy,0,len*.5,0,.005,len,'y');
  for(let k=0;k<=72;k++)curve.push(new T.Vector3(.010*cos(k*PI/6),.028+(len-.05)*k/72,.010*sin(k*PI/6)));
  mesh(spring,new T.TubeGeometry(new T.CatmullRomCurve3(curve),72,.00165,6,false),alloy,0,0,0);
  for(const y of [.027,len-.023])disk(spring,blue,0,y,0,.013,.01,'y');
  for(const y of [0,len])disk(spring,edge,0,y,0,.012,.021);
}
function chassis(p){
  const g=p.base,glow=p.chassis.lamps;
  g.clear();
  box(g,carbon,-.014,.083,0,.483,.021,.28,.006);
  box(g,black,-.014,.167,0,.414,.152,.277,.018);
  box(g,carbon,-.012,.267,0,.486,.026,.339,.01);
  box(g,edge,-.009,.282,0,.466,.007,.321,.003);
  box(g,black,.009,.294,0,.429,.019,.285,.006);
  disk(g,edge,.12,.303,0,.093,.007,'y',48);
  box(g,carbon,-.145,.312,0,.152,.018,.302,.006);
  for(const s of [-1,1]){
    disk(g,black,-.17,.323,.09*s,.052,.01,'y');
    const side=s*.161;
    for(const x of [-.202,.202]){
      const wheel=p.chassis.wheels[(s===1?2:0)+(x<0?1:0)];
      mecanum(wheel,x,.211*s,s*Math.sign(x));g.add(wheel);
      disk(g,edge,x,.07689,side,.016,.094);
      bar(g,carbon,[x,.07689,side],[x*.52,.166,side],.015);
      bar(g,edge,[x,.07689,side],[x*.14,.116,side],.009);
      spring(g,s,x*.89);
    }
    trackedCorner(g,s);
    for(const y of [.111,.239])box(g,carbon,-.007,y,side,.424,.019,.021,.004);
    for(let i=-3;i<=3;i++)box(g,edge,i*.054,.18,side,.014,.144,.017,.003).rotation.z=.48;
    for(const x of [-.222,-.15,-.075,0,.075,.15,.204])disk(g,alloy,x,.26,side+s*.011,.003,.008,'z',8);
    armor(g,glow,-.012,.143,s*.244,s>0?0:PI);
    armor(g,glow,s*.271,.202,0,s*PI/2);
  }
}

function tube(g,m,start,end,bore,outer){
  const p=[[bore,start],[outer,start],[outer,end],[bore,end],[bore,start]].map(([r,x])=>new T.Vector2(r,x));
  mesh(g,new T.LatheGeometry(p,48).rotateZ(-PI/2),m,0,0,0);
}
function launcher(p){
  const g=p.launcher;
  // A continuous rifling-free visual sleeve through the guide rings. Keep the
  // exit at the physical firing origin by retargeting the arm in heavyConcept.ts.
  tube(g,edge,.146,.304,.023,.0265);
  tube(g,black,.153,.23,.0266,.034);
  tube(g,carbon,.243,.286,.0266,.031);
  tube(g,purple,.248,.255,.031,.033);
  tube(g,alloy,.287,.302,.0266,.031);
  tube(g,black,.302,.304,.023,.032);
  box(g,purple,.107,.127,0,.18,.012,.127,.005);
  box(g,purple,.088,-.108,0,.137,.012,.113,.005);
  for(const s of [-1,1]){
    const z=s*.093;
    plate(g,carbon,[[.009,.052],[.044,.119],[.167,.119],[.201,.075],[.17,.053]],.012,z*.7);
    for(let k=0;k<4;k++)disk(g,edge,.047+k*.034,.092,z*.79,.012,.004,'z',12);
    box(g,lime,.083,0,z,.064,.039,.016,.007);
    for(const x of [.054,.112]){
      disk(g,lime,x,0,z,.026,.018);
      disk(g,carbon,x,0,z+s*.011,.015,.005);
      disk(g,edge,x,0,z+s*.014,.011,.005);
      disk(g,alloy,x,0,z+s*.018,.004,.003,'z',6);
    }
    box(g,purple,.061,-.054,z*.96,.107,.025,.021,.008);
    plate(g,carbon,[[.005,-.078],[.034,-.108],[.147,-.108],[.176,-.058],[.143,-.029],[.032,-.031]],.009,s*.058);
    for(const x of [.039,.069,.099,.129]){
      disk(g,edge,x,-.078,s*.064,.009,.004,'z',12);
      disk(g,black,x,-.078,s*.067,.006,.003,'z',12);
    }
    for(const x of [.037,.167])box(g,black,x,.113,s*.056,.015,.025,.012,.002);
    for(const x of [.034,.137])box(g,edge,x,-.098,s*.048,.016,.024,.018,.003);
    box(g,black,.025,.062,z*.84,.041,.033,.026,.003);
    box(g,p.chassis.lamps,.004,.062,z*.84,.005,.018,.024,.002);
  }
}
function jaws(p){
  // The two fingers approach across the circular face. Every shoe is centred
  // at the same station 75 mm from the bore. The 6 rails in figure 4-39 are
  // indexed at 30 degrees. Seat against both rails and the Ø60 waist between.
  // Fixed offset yoke. Index the wrist on the side of the input shaft so
  // it can follow both hinge arcs within the original ±100° pitch range.
  const base=p.gripper;
  const tool=new T.Quaternion().setFromEuler(new T.Euler(0,50*PI/180,80*PI/180,'YZX'));
  const frame=group(p.tool,0,0,0);
  frame.quaternion.copy(tool).invert();
  frame.position.set(-.16,-.16,-.13).applyQuaternion(frame.quaternion);
  frame.position.x-=.035;
  frame.add(base);
  base.position.set(0,0,.13);
  base.rotation.set(0,PI/2,0);
  const mount=new T.Vector3(.065,0,0).applyQuaternion(tool).add(new T.Vector3(.16,.16,.13));
  box(p.tool,black,.029,0,0,.035,.052,.052,.005);
  for(const s of [-1,1]){
    const z=.13+s*.016;
    bar(frame,edge,[mount.x,mount.y,mount.z+s*.016],[.117,.042,z],.009);
    bar(frame,edge,[.117,.042,z],[.016,.006,z],.009);
    disk(frame,alloy,.117,.042,z,.012,.007);
  }
  box(frame,black,.014,.007,.13,.037,.036,.052,.004);
  bar(frame,carbon,[mount.x,mount.y,mount.z],[.014,.007,.13],.009);
  // grip axes in the local wrist frame are +Z feed, +/-Y closure, -X bore.
  for(const [i,{g}] of p.jaws.entries()){
    const s=i?1:-1;
    g.clear();
    box(g,gold,.037,s*.026,0,.059,.013,.027,.002);
    box(g,edge,.085,s*.03,0,.071,.012,.023,.003);
    const rail=.0325*cos(PI/6)+.0035;
    const half=[[0,.030],[.011,.030],[.013,rail],[.020,rail],[.023,.026],[.028,.019]];
    const inner=[...half.slice(1).reverse().map(([x,y])=>[-x,y]),...half];
    const band=(material,low,high,width)=>{
      const profile=off=>inner.map(([x,y])=>[.13+x,s*(y-.014+off)]);
      plate(g,material,[...profile(low),...profile(high).reverse()],width,0);
    };
    band(rubber,0,.0035,.036);
    band(gold,.0035,.011,.039);
    for(const x of [.114,.146])disk(g,edge,x,s*.025,.0195,.003,.002,'z',10);
    disk(g,alloy,.058,s*.03,.014,.0026,.005,'z',10);
  }
}
export function dressHeavyConcept(p){chassis(p);launcher(p);jaws(p);}
