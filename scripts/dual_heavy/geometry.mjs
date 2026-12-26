import * as T from 'three';
import {RoundedBoxGeometry} from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';
import {mergeGeometries,mergeVertices} from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import {GLTFLoader} from 'three/examples/jsm/loaders/GLTFLoader.js';
import {coreGeometry} from '../../frontend/src/techCoreGeometry.ts';
import {coreFrame,modelName} from './motion.mjs';
import {readFileSync} from 'node:fs';
import {PI,sin,cos,V,pivot,hub,spine,half,upper,fore,tool,dock,handle,span,seat,bay,spec,sides,axis,name,steering} from './motion.mjs';

const metal=(name,color,metalness,roughness,emissive=0)=>new T.MeshStandardMaterial({name,color,metalness,roughness,emissive});
const carbon=metal('Carbon',0x242933,.42,.38),black=metal('Anodized',0x10141c,.48,.33),
  edge=metal('Gunmetal',0x48505b,.66,.31),alu=metal('MachinedAlloy',0xc9cfd6,.77,.26),
  steel=metal('Steel',0x939da7,.8,.29),rubber=metal('Rubber',0x101319,.06,.72),
  copper=metal('Windings',0xbb7040,.6,.38),white=metal('Marking',0xf5f6f8,.08,.39),
  glow=metal('TeamGlow',0x90faff,.12,.21,0x25b9ff),glass=metal('Optics',0x125978,.42,.14);
glow.emissiveIntensity=1.9;
const turn=2*PI;
function group(parent,key,x=0,y=0,z=0){
  const g=new T.Group();g.name=key;g.position.set(x,y,z);parent.add(g);return g;
}
function mesh(g,m,geo,x,y,z){
  const a=new T.Mesh(geo,m);a.position.set(x,y,z);g.add(a);return a;
}
function box(g,m,x,y,z,l,h,w,r=0){
  return mesh(g,m,r?new RoundedBoxGeometry(l,h,w,1,r):new T.BoxGeometry(l,h,w),x,y,z);
}
function disc(g,m,x,y,z,r,h,dir='z',n=24){
  const a=mesh(g,m,new T.CylinderGeometry(r,r,h,n),x,y,z);
  if(dir==='z')a.rotation.x=PI/2;
  if(dir==='x')a.rotation.z=PI/2;
  return a;
}
function bar(g,m,a,b,r){
  const p=V(...a),q=V(...b);
  const rod=disc(g,m,...p.clone().lerp(q,.5).toArray(),r,p.distanceTo(q),'y',10);
  rod.quaternion.setFromUnitVectors(V(0,1,0),q.sub(p).normalize());
}
function hose(g,points,r=.004){
  mesh(g,rubber,new T.TubeGeometry(new T.CatmullRomCurve3(points.map(a=>V(...a))),22,r,7),0,0,0);
}
function panel(g,m,xy,d,x,y,z,holes=[]){
  const coords=points=>points.map(a=>new T.Vector2(...a));
  const shape=xy instanceof T.Shape?xy:new T.Shape(coords(xy));
  for(const h of holes){
    if(Array.isArray(h[0]))shape.holes.push(new T.Path(coords(h)));
    else{const p=new T.Path();p.absarc(h[0],h[1],h[2],0,turn,true);shape.holes.push(p)}
  }
  const geo=new T.ExtrudeGeometry(shape,{depth:d,bevelEnabled:false,curveSegments:8});
  return mesh(g,m,geo.translate(0,0,-d/2),x,y,z);
}
const oct=(a,b,c)=>[[-a+c,-b],[a-c,-b],[a,-b+c],[a,b-c],[a-c,b],[-a+c,b],[-a,b-c],[-a,-b+c]];
function bolt(g,x,y,z,r=.0025){
  disc(g,alu,x,y,z,r,.002,'z',10);disc(g,black,x,y,z,r*.48,.0024,'z',6);
}
function motor(g,x,y,z,r,h){
  disc(g,black,x,y,z,r,h);
  for(const s of sides){
    disc(g,steel,x,y,z+s*(h*.5-.005),r+.0006,.004);
    disc(g,edge,x,y,z+s*h*.5,r*.85,.003);
    disc(g,black,x,y,z+s*(h*.5+.002),r*.69,.003);
    disc(g,alu,x,y,z+s*(h*.5+.005),r*.29,.009);
    for(let i=0;i<6;i++)bolt(g,x+r*.55*cos(i*turn/6),y+r*.55*sin(i*turn/6),z+s*(h/2+.004),r*.06);
  }
}
function swerve(g,i,x,z){
  const r=spec.wheel_radius_m,w=spec.wheel_width_m;
  const steer=group(g,'SteerModule_'+i,x,r,z),wheel=group(steer,'Wheel_'+i);
  // Lathed rounded tyre and two drilled wheel faces.
  const profile=[[r-.013,-w*.37],[r-.006,-w*.37],[r-.002,-w*.3],[r,-w*.2],[r,w*.2],[r-.002,w*.3],[r-.006,w*.37],[r-.013,w*.37],[r-.013,-w*.37]];
  mesh(wheel,rubber,new T.LatheGeometry(profile.map(a=>new T.Vector2(...a)),44).rotateX(PI/2),0,0,0);
  disc(wheel,edge,0,0,0,r-.012,w*.49);
  for(const s of sides){
    const face=new T.Shape();face.absarc(0,0,r-.01,0,turn);
    const holes=[];
    for(let j=0;j<12;j++)holes.push([.059*cos(j*turn/12),.059*sin(j*turn/12),.009]);
    panel(wheel,alu,face,.004,0,0,s*.018,holes);
    disc(wheel,carbon,0,0,s*.021,.044,.008);
    disc(wheel,steel,0,0,s*.024,.032,.005);
    disc(wheel,black,0,0,s*.027,.021,.004);
    for(let j=0;j<8;j++)bolt(wheel,.038*cos(j*turn/8),.038*sin(j*turn/8),s*.025);
    panel(steer,black,[[-.017,0],[-.022,.077],[-.034,.097],[.034,.097],[.022,.077],[.017,0],[0,-.016]],.005,0,0,s*.032,[[0,.056,.011]]);
    disc(steer,steel,0,0,s*.035,.013,.006,'z',12);
    disc(steer,edge,0,0,s*.039,.007,.004,'z',6);
  }
  box(steer,steel,0,.094,0,.066,.009,.066);
  disc(g,black,x,.204,z,.053,.047,'y');
  for(const h of [.185,.221,.234])disc(g,h===.221?steel:edge,x,h,z,.054,.004,'y',36);
  disc(g,glow,x,.213,z,.0535,.003,'y');
  disc(g,carbon,x,.237,z,.043,.011,'y');
  for(const a of sides)for(const b of sides){
    disc(g,alu,x+.044*a,.217,z+.043*b,.0035,.073,'y',8);
    disc(g,black,x+.044*a,.247,z+.043*b,.005,.007,'y',8);
  }
  return {steer,wheel,...steering(x,z,0,0,1)};
}
function numberTwo(g){
  // Reference vehicle carries 2 on the armour. Independent of the game roster.
  const p=new T.Shape();
  p.moveTo(-.028,.039);p.bezierCurveTo(.023,.071,.058,.021,.004,-.015);
  p.lineTo(-.01,-.028);p.lineTo(.03,-.028);p.lineTo(.027,-.046);p.lineTo(-.033,-.046);
  p.lineTo(-.031,-.033);p.bezierCurveTo(-.025,-.016,.014,.002,.009,.021);
  p.bezierCurveTo(.006,.034,-.012,.034,-.029,.02);p.closePath();
  panel(g,white,p,.001,0,0,.011);
}
function armor(parent,i){
  const a=group(parent,'DualArmorYaw_'+i,0,.202,0);a.rotation.y=i*PI/2;
  const g=group(a,'DualArmorTilt_'+i,0,0,.286);g.rotation.x=-PI/12;
  panel(g,black,oct(.09,.066,.009),.012,0,0,-.007);
  panel(g,carbon,oct(.067,.062,.006),.014,0,0,.003);
  const lamps=group(g,'DualPlate_'+i,0,0,.007);
  lamps.rotation.y=-PI/2;
  for(const s of sides){
    box(g,edge,s*.076,0,0,.013,.084,.011,.003);
    box(lamps,glow,0,0,s*.075,.004,.064,.007,.002);
    for(const h of [-.054,.054])bolt(g,s*.059,h,.011,.0027);
  }
  const label=group(g,'ArmorNumber_'+i,0,0,.011);
  label.rotation.x=PI/2;
  const ink=group(label,'',0,-.011,0);
  ink.rotation.x=-PI/2;
  numberTwo(ink);
}
function chassis(g){
  const wheels=[];
  for(const x of [-1,1])for(const z of sides)wheels.push(swerve(g,wheels.length,x*spec.wheelbase_m/2,z*spec.track_m/2));
  for(let i=0;i<4;i++)armor(g,i);
  box(g,black,0,.207,0,.47,.123,.276,.019);
  box(g,carbon,0,.216,0,.157,.098,.53,.014);
  for(const h of [.181,.249,.266]){
    const a=h===.181?.286:.266,b=h===.181?.295:.282;
    const holes=[];
    for(const s of sides)for(const k of sides){
      if(h!==.181)holes.push([s*.183,k*.216,.049]);
      for(let n=0;n<5;n++)holes.push([s*(.03+.018*n),k*.226,.005]);
    }
    panel(g,h===.249?edge:carbon,oct(a,b,.053),.007,0,h,0,holes).rotation.x=PI/2;
  }
  for(const s of sides){
    for(const a of sides){
      box(g,steel,s*.184,.257,a*.273,.087,.014,.007);
      for(let i=0;i<4;i++)bolt(g,s*(.156+i*.019),.257,a*.277);
      box(g,carbon,s*.068,.23,a*.19,.016,.059,.114);
    }
    box(g,black,0,.275,s*.181,.33,.012,.044,.003);
    for(let i=0;i<7;i++)disc(g,alu,-.14+.047*i,.283,s*.183,.004,.004,'y',8);
  }
  disc(g,steel,0,.278,0,.167,.012,'y',44);
  disc(g,black,0,.29,0,.165,.017,'y',44);
  panel(g,carbon,oct(.236,.19,.04),.012,0,.304,0).rotation.x=PI/2;
  for(const s of sides){
    box(g,alu,0,.303,s*.19,.385,.014,.007);
    for(let i=0;i<19;i++)disc(g,black,-.18+.02*i,.303,s*.194,.0048,.002,'z',10);
    disc(g,black,seat,.332,s*bay,.018,.044,'y');
    disc(g,steel,seat,.352,s*bay,.026,.006,'y');
    disc(g,edge,seat,.356,s*bay,.01,.003,'y');
    for(const x of [-.16,-.11,-.06,.06,.11,.16]){
      disc(g,alu,x,.311,s*.166,.004,.003,'y',8);
      disc(g,black,x,.313,s*.166,.002,.002,'y',6);
    }
    for(let i=0;i<6;i++)box(g,black,-.185+i*.019,.311,s*.109,.009,.002,.048,.001);
    for(const k of sides){
      disc(g,edge,.18*k,.258,.22*s,.041,.038,'y');
      disc(g,black,.18*k,.277,.22*s,.035,.006,'y');
      disc(g,steel,.18*k,.28,.22*s,.023,.002,'y');
      for(let i=0;i<6;i++)disc(g,black,.18*k+.017*cos(i*turn/6),.282,.22*s+.017*sin(i*turn/6),.0028,.002,'y',8);
    }
  }
  const light=group(g,'DualBar',.243,.322,0);light.rotation.z=PI/9;
  box(light,black,0,0,0,.038,.046,.29,.006);
  box(light,glow,.02,.006,0,.003,.021,.254,.001);
  for(const s of sides)box(light,glow,.02,-.01,.098*s,.003,.006,.063);
  motor(g,pivot.x,pivot.y,0,.043,.084);
  for(const s of sides)box(g,black,pivot.x,.342,s*.044,.081,.064,.01,.003);
  // Both rear masts stay with the deck even when the spine lies flat.
  for(const [z,h] of [[-.033,.942],[.06,.75]]){
    const x=-.264;
    box(g,black,x,.37,z,.049,.216,.052,.005);
    disc(g,carbon,x,(.34+h)/2,z,.013,h-.34,'y');
    for(const y of [.462,.67,h-.025]){
      disc(g,black,x,y,z,.017,.02,'y');
      bolt(g,x,y,z+.018,.003);
    }
    if(h>.8){
      box(g,steel,x,h,z-.021,.036,.009,.073,.002);
      box(g,black,x,h+.016,z-.043,.053,.028,.042,.006);
    }else{
      box(g,black,x,h,z,.046,.046,.065,.005);
      disc(g,edge,x+.024,h,z,.018,.014,'x');
      disc(g,glass,x+.032,h,z,.013,.004,'x');
    }
  }
  hose(g,[[-.251,.346,-.054],[-.281,.496,-.049],[-.242,.604,.027],[-.252,.677,.055]]);
  return wheels;
}

function link(g,L,s,wide){
  const h=wide?.033:.029;
  disc(g,black,L*.55,0,0,.027,L*.64,'x');
  for(const x of [.052,L-.045])disc(g,steel,x,0,0,.029,.01,'x');
  disc(g,copper,L*.51,0,0,.028,.008,'x');
  disc(g,edge,L*.55,0,0,.028,.013,'x');
  for(const k of sides){
    const outline=[[.011,-h],[L-.035,-h],[L,-.023],[L,.023],[L-.035,h],[.011,h]];
    const holes=[];
    for(let j=0;j<4;j++){
      const x=.039+j*.032;
      holes.push([[x,-.02],[x+.026,-.02],[x+.013,.015]],[[x+.016,.02],[x+.042,.02],[x+.029,-.014]]);
    }
    panel(g,k>0?edge:steel,outline,.004,0,0,k*h,holes);
    for(let j=0;j<5;j++)bolt(g,.03+.034*j,.026,k*(h+.002),.002);
    bar(g,alu,[.023,-h,k*h],[L-.021,-h,k*h],.0025);
    bar(g,black,[.03,h,k*h],[L-.02,h,k*h],.003);
  }
  box(g,rubber,L*.48,0,0,.026,h*2+.006,h*2+.009,.004);
  hose(g,[[.006,.02,0],[.05,.04,.022*s],[.084,.065,.014*s],[.132,.054,-.017*s],[L-.02,.02,0]],.005);
  hose(g,[[.035,-.012,-.02*s],[.064,-.038,-.041*s],[.139,-.024,-.042*s],[L-.012,-.01,-.02*s]],.0036);
}
function arm(chest,s){
  const side=name(s),joints=[];
  let parent=chest;
  for(let j=0;j<7;j++){
    parent=group(parent,side+'J'+(j+1),j===3?upper:j===4?fore:0,0,j===0?s*half:0);
    parent.userData={motionBoundary:true,axis:axis[j].toArray()};
    joints.push(parent);
  }
  const [a,b,c,d,e,f,w]=joints;
  motor(a,0,0,0,.049,.07);
  disc(b,black,.044,0,0,.036,.044,'x');
  disc(b,alu,.054,0,0,.037,.006,'x');
  link(c,upper,s,true);
  motor(d,0,0,0,.032,.069);
  link(d,fore,s,false);
  disc(e,carbon,-.022,0,0,.031,.057,'x');
  disc(e,steel,-.04,0,0,.032,.007,'x');
  motor(f,0,0,0,.027,.062);
  disc(w,black,.032,0,0,.026,.052,'x');
  disc(w,steel,.053,0,0,.027,.007,'x');
  hose(w,[[.049,.021,-.011],[.028,.042,-.02],[-.005,.038,-.04],[-.008,.014,-.029]],.003);
  box(w,edge,.065,0,0,.026,.038,.069,.004);
  for(const k of sides)box(w,glow,.066,0,k*.035,.016,.005,.002,.001);
  for(const k of sides){
    const p=panel(w,k>0?alu:carbon,oct(.021,.036,.006),.003,.066,.021*k,0);p.rotation.x=PI/2;
    for(const z of [-.027,.027])disc(w,black,.072,.023*k,z,.003,.003,'y',8);
  }
  const tcp=group(w,side+'TCP',tool,0,0);
  const jaws=sides.map((k,i)=>{
    const jaw=group(tcp,side+'Pad'+i);
    box(jaw,steel,-.048,0,k*.001,.009,.021,.029,.002);
    box(jaw,rubber,0,0,k*.004,.023,.034,.008,.0015);
    box(jaw,alu,-.006,0,k*.01,.029,.03,.004,.001);
    for(const b of sides){
      bar(jaw,alu,[-.048,b*.013,k*.007],[-.025,b*.013,k*.019],.004);
      bar(jaw,alu,[-.025,b*.013,k*.019],[.004,b*.013,k*.009],.0036);
      for(const x of [-.025,0])disc(jaw,edge,x,b*.015,k*(x===0?.009:.019),.004,.003,'y',8);
    }
    return jaw;
  });
  return {joints,jaws,tcp};
}
function torso(g){
  const belt=group(g,'Waist',...pivot.toArray());
  const lift=group(belt,'SpinePitch');
  for(const k of sides){
    panel(lift,black,[[-.032,.015],[.032,.015],[.031,spine-.04],[-.031,spine-.04]],.008,0,0,k*.026,
      [ .078,.127,.176,.225 ].map(y=>[0,y,.015]));
    for(let j=0;j<5;j++)bolt(lift,.024,.047+.045*j,k*.031,.003);
    bar(lift,steel,[k*.025,.038,0],[k*.025,spine-.04,0],.005);
  }
  box(lift,edge,0,.048,0,.07,.036,.053,.004);
  box(lift,black,0,spine-.061,0,.081,.066,.068,.006);
  const chest=group(lift,'Chest',0,spine,0);
  disc(chest,edge,0,0,0,.048,.231);
  box(chest,black,0,0,0,.129,.141,.134,.015);
  for(const s of sides){
    disc(chest,steel,0,0,.079*s,.053,.008);
    disc(chest,black,0,0,.092*s,.05,.019);
    hose(chest,[[0,.003,.06*s],[.011,.067,.088*s],[.039,.067,.134*s],[.033,.008,.154*s]],.005);
  }
  // Perforated front plate with a flush, concentric chest coupling.
  const face=group(chest,'ChestSeat',dock);face.rotation.y=PI/2;
  const slots=[];
  for(const s of sides)for(const v of [-.044,-.018,.018,.044])slots.push([s*.052,v,.003]);
  panel(face,carbon,oct(.067,.069,.011),.014,0,0,-.016,slots);
  disc(face,edge,0,0,-.006,.048,.007);
  disc(face,black,0,0,-.002,.042,.004);
  for(let j=0;j<6;j++)bolt(face,.037*cos(j*turn/6),.037*sin(j*turn/6),0,.0028);
  for(const s of sides)bar(face,steel,[s*.027,.016,0],[0,-.025,0],.003);
  bar(face,steel,[-.026,.016,0],[.026,.016,0],.003);
  box(face,glow,0,.056,-.008,.058,.004,.003);
  for(const k of sides)box(face,glow,k*.068,0,-.016,.003,.074,.009,.001);
  const yoke=group(chest,'ShoulderLevel');
  return {belt,lift,chest,yoke,arms:sides.map(s=>arm(yoke,s))};
}
function unit(g){
  disc(g,black,0,0,0,.0248,.113,'y');
  for(const h of [-.062,.062]){
    disc(g,carbon,0,h,0,.038,.023,'y');
    disc(g,edge,0,h,0,.039,.007,'y');
  }
  for(const s of sides){
    box(g,white,0,0,s*.024,.026,.094,.002,.001);
    box(g,steel,0,0,s*.025,.005,.086,.002);
  }
}
async function launcher(g){
  const data=readFileSync(new URL('../../frontend/public/assets/robot-heavy-concept.glb',import.meta.url));
  const {scene}=await new GLTFLoader().parseAsync(data.buffer.slice(data.byteOffset,data.byteOffset+data.byteLength),'');
  const body=scene.getObjectByName('HCLauncher');
  body.getObjectByName('HCRound').removeFromParent();
  body.position.set(0,0,0);body.quaternion.identity();
  body.traverse(o=>{if(o.material?.name==='TeamGlow')o.material=glow});
  g.add(body);
  for(const s of sides){
    const z=s*span;
    const grip=group(g,name(s)+'Handle',handle,0,z);
    box(grip,steel,0,0,0,.016,.103,.017,.002);
    for(const y of [-.052,.052]){
      box(g,edge,handle,y,s*.107,.025,.012,.085,.002);
      bar(g,alu,[.02,.03*Math.sign(y),s*.055],[handle,y,z],.006);
      disc(g,black,handle,y+.006*Math.sign(y),z,.005,.004,'y',8);
    }
  }
}
function bench(g){
  const x=pivot.x+.236+.131;
  box(g,edge,x,.39,0,.302,.02,.241,.006);
  box(g,carbon,x,.405,0,.31,.012,.247,.004);
  // The rear flange rests at 0.490 m. The detector's bottom flat is at 0.5168 m.
  box(g,edge,x-.123,.4505,0,.014,.079,.036,.002);
  for(const s of sides){
    box(g,black,x,.195,s*.096,.257,.39,.022,.005);
    box(g,steel,x,.392,s*.121,.217,.006,.002);
    box(g,edge,x+.058,.4639,s*.025,.074,.1058,.018,.003);
  }
}

// Combine decorative submeshes per rigid node. No baking across a joint or tool frame.
function batch(g){
  const buckets=new Map();
  function visit(o,parent){
    o.updateMatrix();
    const rel=parent.clone().multiply(o.matrix);
    if(o.isMesh){
      let geo=o.geometry.index?o.geometry.toNonIndexed():o.geometry.clone();
      geo.deleteAttribute('uv');geo.deleteAttribute('uv1');
      geo=geo.applyMatrix4(rel);
      if(!buckets.has(o.material))buckets.set(o.material,[]);
      buckets.get(o.material).push(geo);
    }else{
      for(const child of o.children)visit(child,rel);
    }
  }
  for(const o of [...g.children]){
    if(!o.isMesh&&o.name){batch(o);continue}
    visit(o,new T.Matrix4());o.removeFromParent();
  }
  for(const [mat,geos] of buckets){
    const geo=mergeVertices(mergeGeometries(geos),1e-6);
    const part=new T.Mesh(geo,mat);g.add(part);
  }
}

function exchangeStation(parent,s,tracks){
  const {head,q,p,slide,unit,lamps}=coreGeometry();
  const {center,rot}=coreFrame(s);
  const prefix=name(s);
  parent.add(head);head.position.copy(center);head.quaternion.copy(rot);
  head.traverse(o=>{o.name=prefix+o.name});
  lamps.strip.userData.segmentEnds=lamps.ends;
  // Show the two panel faces, pins and original hollow units on a static stand.
  const flange=V(-.136,0,0).applyQuaternion(rot).add(center);
  const {x,y,z}=flange;
  box(parent,black,x+.1,y/2,z,.065,y,.084,.006);
  box(parent,edge,x+.05,y,z,.155,.045,.08,.006);
  box(parent,edge,x+.1,.015,z,.192,.03,.192,.006);
  tracks.push([q,'quaternion'],[p,'quaternion'],[unit,'position'],[slide,'position']);
  return state=>{
    q.rotation.x=state?.q??0;p.rotation.z=state?.p??0;
    slide.position.y=state?.slide??-.208;unit.position.x=state?.depth??.169;
  };
}
export async function rig(){
  const scene=new T.Group();scene.name=modelName;scene.userData.displayName=modelName;
  const body=group(scene,'Chassis'),wheels=chassis(body);
  const {belt,lift,chest,yoke,arms}=torso(body);
  const station=group(scene,'Station'),module=group(chest,'ChestModule');
  bench(station);await launcher(module);
  const units=sides.map(s=>{const u=group(scene,name(s)+'Unit');unit(u);return u});
  batch(scene);
  const tracks=[[body,'quaternion'],[belt,'quaternion'],[lift,'quaternion'],[yoke,'quaternion'],
    [station,'scale'],[module,'scale'],[module,'position'],[module,'quaternion']];
  for(const {wheel,steer} of wheels)tracks.push([wheel,'quaternion'],[steer,'quaternion']);
  for(const {joints,jaws} of arms){
    for(const joint of joints)tracks.push([joint,'quaternion']);
    for(const jaw of jaws)tracks.push([jaw,'position']);
  }
  for(const u of units)tracks.push([u,'position'],[u,'quaternion'],[u,'scale']);
  const cores=group(scene,'Level4Station');
  tracks.push([cores,'scale']);
  const moveCores=sides.map(s=>exchangeStation(cores,s,tracks));
  const apply=state=>{
    const {align,turn,fold,origin}=state;
    body.rotation.y=turn;belt.rotation.y=state.yaw;
    lift.rotation.z=fold;yoke.rotation.z=-fold;
    for(const {wheel,steer,yaw,speed} of wheels){
      steer.rotation.y=yaw*align;wheel.rotation.z=-speed*turn;
    }
    for(let i=0;i<2;i++){
      const {q,gap,point,orientation}=state.arms[i],u=units[i];
      moveCores[i](state.arms[i].core);
      arms[i].joints.forEach((j,k)=>j.quaternion.setFromAxisAngle(axis[k],q[k]));
      arms[i].jaws.forEach((jaw,j)=>jaw.position.z=sides[j]*gap);
      u.scale.setScalar(point?1:0);
      u.position.copy(point??V());u.quaternion.copy(orientation??new T.Quaternion());
    }
    cores.scale.setScalar(state.arms[0].core?1:0);
    station.scale.setScalar(origin?1:0);
    module.scale.setScalar(origin?1:0);
    if(origin)module.position.copy(origin).sub(hub());
    else module.position.set(0,0,0);
    module.quaternion.identity();
    scene.updateMatrixWorld(true);
  };
  return {scene,tracks,apply};
}
