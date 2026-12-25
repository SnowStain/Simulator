import * as T from 'three';
import {mergeGeometries,mergeVertices} from 'three/examples/jsm/utils/BufferGeometryUtils.js';

export const SERIAL_INFANTRY='/assets/robot-305-spec2026v4.glb';

// The I-L rig is in metres. Detail drawing coordinates below are millimetres
// relative to each exported joint, +X forward, +Y up. The original wheels,
// number mounts and launcher pivots stay in the GLB's frame. The two photos
// guide the silhouette and finishes, not dimensions of hidden components.
type XYZ=[number,number,number];
const TAU=2*Math.PI, V=T.Vector3;
const ink=0x161619, carbon=0x25252a, edge=0x41404a, silver=0xc7c8c5, steel=0x777880;
const violet=0xa079c6, bronze=0xc68b3c, brass=0xebbb6f, cable=0x100e12;

function assembly(parent:T.Object3D){
  const parts=new Map<number,T.BufferGeometry[]>();
  function part(g:T.BufferGeometry,color:number,[x,y,z]:XYZ){
    g.translate(x,y,z).scale(.001,.001,.001);
    let group=parts.get(color);
    if(!group)parts.set(color,group=[]);
    group.push(g);
  }
  function box(at:XYZ,size:XYZ,color=carbon,turn=0){
    part(new T.BoxGeometry(...size).rotateZ(turn),color,at);
  }
  function bar(x:number,y:number,u:number,v:number,z:number,w:number,t:number,color=carbon){
    box([(x+u)/2,(y+v)/2,z],[Math.hypot(u-x,v-y),w,t],color,Math.atan2(v-y,u-x));
  }
  function disc(at:XYZ,r:number,h:number,color:number,n=16){
    part(new T.CylinderGeometry(r,r,h,n).rotateX(Math.PI/2),color,at);
  }
  function bezel(at:XYZ,inner:number,outer:number,color:number,n=32){
    part(new T.RingGeometry(inner,outer,n),color,at);
  }
  function lead(points:XYZ[],r:number,color=cable){
    part(new T.TubeGeometry(new T.CatmullRomCurve3(points.map(p=>new V(...p))),12,r,5,false),color,[0,0,0]);
  }
  function bolts([x,y,z]:XYZ,pitch:number,count:number,r=2.4,color=silver){
    for(let i=0;i<count;i++){
      const a=i*TAU/count;
      disc([x+pitch*Math.cos(a),y+pitch*Math.sin(a),z],r,2.2,color,6);
    }
  }
  // Through holes with a real cut edge. The backing can be seen between
  // spokes even at a grazing angle, unlike a dark mark on a solid disc.
  function web(at:XYZ,r:number,bore:number,pitch:number,hole:number,count:number,color:number){
    const shape=new T.Shape();
    shape.moveTo(r,0);
    for(let i=1;i<48;i++)shape.lineTo(r*Math.cos(i*TAU/48),r*Math.sin(i*TAU/48));
    shape.closePath();
    for(let i=0;i<=count;i++){
      const a=i*TAU/count,dist=i===count?0:pitch;
      const path=new T.Path();
      path.absarc(dist*Math.cos(a),dist*Math.sin(a),i===count?bore:hole,0,TAU,true);
      shape.holes.push(path);
    }
    const solid=new T.ExtrudeGeometry(shape,{depth:2,bevelEnabled:false,curveSegments:4}).translate(0,0,-1);
    part(mergeVertices(solid),color,at);solid.dispose();
  }
  function build(){
    for(const [color,items] of parts){
      const g=mergeGeometries(items);
      items.forEach(item=>item.dispose());
      const metal=[steel,silver,brass,bronze].includes(color);
      const m=new T.MeshStandardMaterial({name:'RobotHardware',color,side:T.DoubleSide,
        roughness:metal ? .32 : color===ink ? .4 : .54,metalness:metal ? .59 : .22});
      parent.add(new T.Mesh(g,m));
    }
  }
  return {box,bar,disc,bezel,lead,bolts,web,build};
}

// Photo layout for the stock support with its 90 mm rear loom. This exceeds
// the simulated stowed width and must not be used as measured CAD geometry.
// The hit plane is mount + 11*cos(15°).
export const SERIAL_SIDE_MOUNT_M=.376;
export const CARRIER_RADIUS_M=.009;
function chassis(root:T.Object3D){
  const a=assembly(root);
  // Replace the welded fairing and horizontal bumper that cross the numbers
  // with an open frame. ArmorPlate and its supports are separate subtrees.
  root.getObjectByName('Chassis_RobotMatteAluminum')?.removeFromParent();
  for(const x of [-148,148])a.box([x,273,0],[10,154,298],ink);
  a.box([0,208,0],[343,45,283],ink);
  a.box([191,200,0],[22,92,86],edge);
  a.box([0,182,0],[366,6,308],carbon);
  for(const s of [-1,1]){
    const out=(z:number)=>s*z;
    const mount=root.getObjectByName(s===1?'ArmorMount_3':'ArmorMount_1')!;
    mount.position.z=s*SERIAL_SIDE_MOUNT_M;
    // Enter the hip on its fixed centreline. An arm crossing in front of
    // the wheel would be clear while tucked but foul the self-righting
    // sweep when the suspension extends to push off the floor.
    const rail=out(SERIAL_SIDE_MOUNT_M*1000-62);
    a.disc([0,300,(out(220)+rail)/2],CARRIER_RADIUS_M*1000,Math.abs(rail)-220,steel);
    a.disc([0,300,rail],17,14,ink);
    a.disc([0,300,rail+out(8)],9,3,steel,8);
    a.disc([0,300,rail+out(11)],5,4,silver,6);
    for(const x of [-47.5,47.5]){
      a.bar(0,300,x,235,rail,13,9,carbon);
      a.bar(0,300,x,161,rail,8,7,edge);
      a.disc([x,235,rail+out(6)],4,3,silver,6);
    }
    a.bar(47.5,161,-47.5,161,rail,12,9,carbon);
    a.box([0,340,out(167)],[369,30,10],ink);
    a.box([0,241,out(161)],[348,11,14],carbon);
    a.box([0,295,out(157)],[343,94,12],ink);
    a.bar(-171,215,-115,335,out(161),15,8);
    a.bar(174,210,122,330,out(161),15,8);
    a.bar(-165,250,-65,340,out(172),14,8,edge);
    for(const x of [-177,177]){
      a.bar(x,237,x*.78,180,out(149),16,8);
      a.bar(x,216,x*1.19,140,out(121),12,8,edge);
      a.bar(x*.72,182,x*1.19,140,out(121),9,8,ink);
      a.disc([x*1.19,140,out(129)],15,11,0xb4a374);
      a.disc([x*1.19,140,out(136)],10,4,ink);
      a.disc([x*1.19,140,out(139)],4,3,silver,8);
      a.disc([x,236,out(158)],5,5,steel,6);
    }
    // Fixed drive case and a chain loop tangent to the two pitch circles.
    a.bar(0,300,128,287,out(174),88,16,carbon);
    a.disc([128,287,out(175)],46,15,edge,32);
    a.disc([128,287,out(184)],42,4,ink,32);
    a.bezel([128,287,out(186.5)],40,43,violet);
    a.web([128,287,out(189)],34,9,23,6.7,8,silver);
    a.disc([128,287,out(191)],10,5,steel);
    a.bolts([128,287,out(192)],13,6,2.2);
    a.disc([0,300,out(212)],41,3,ink,28);
    a.bezel([0,300,out(214)],30,34,steel);
    const angle=Math.atan2(-13,128),len=Math.hypot(128,13),r=36;
    const path=(d:number):[number,number]=>{
      const back=d>len+Math.PI*r;
      if(back)d-=len+Math.PI*r;
      const t=Math.min(d,len),u=Math.max(0,d-len)/r;
      const x=t+r*Math.sin(u),y=r*Math.cos(u);
      const dx=x*Math.cos(angle)-y*Math.sin(angle),dy=x*Math.sin(angle)+y*Math.cos(angle);
      return back?[128-dx,287-dy]:[dx,300+dy];
    };
    const links=48,step=(len+Math.PI*r)*2/links;
    for(let i=0;i<links;i++){
      const [x,y]=path(i*step),[u,v]=path((i+1)*step);
      a.bar(x,y,u,v,out(189),6,5,i%2?bronze:brass);
      a.disc([x,y,out(192)],2.5,2,steel,6);
    }
    a.lead([[185,206,out(47)],[198,164,out(58)],[181,146,out(91)],[136,180,out(113)]],3);
    a.lead([[186,206,out(52)],[201,164,out(63)],[176,153,out(100)],[137,178,out(111)]],1.8,0xb94726);
    a.box([166,173,out(115)],[36,44,17],0xc3c1ae);
    a.box([166,173,out(124)],[21,36,3],0x26719c);
    for(const x of [153,178])a.box([x,173,out(126)],[3,42,3],ink);
    a.lead([[161,194,out(122)],[161,209,out(133)],[114,204,out(143)],[110,186,out(145)]],2);
    a.box([116,358,out(69)],[79,10,63],ink);
    for(let i=0;i<6;i++)a.box([88+i*11,364,out(69)],[5,3,49],edge);
    a.bar(-152,344,-63,344,out(177),8,4,steel);
    for(const x of [-156,-106,-62,75,123,153])a.disc([x,341,out(178)],3,5,silver,6);
    a.lead([[-132,349,out(110)],[-108,372,out(108)],[-50,379,out(92)],[-18,359,out(88)]],3);
  }
  a.build();
}

function leg(thigh:T.Object3D,shank:T.Object3D,wheel:T.Object3D,s:number){
  const a=assembly(thigh),b=assembly(shank),w=assembly(wheel);
  // The stock thigh points down its local -Y. Axis offsets come from
  // serial_legs in the Blender exporter, with the shank 14 mm outboard.
  const length=-shank.position.y*1000;
  a.bar(0,0,0,-length,s*13,35,6,ink);
  a.bar(0,-10,-26,-37,s*12,12,5,carbon);
  a.bar(-26,-37,-26,10-length,s*12,9,5,silver);
  a.bar(-26,10-length,0,-length,s*12,12,5,carbon);
  a.disc([0,0,s*15],29,5,carbon,24);
  a.bezel([0,0,s*18],16,24,steel);
  a.bolts([0,0,s*19],20,6,2.6);
  for(const y of [-37,10-length]){
    a.disc([-26,y,s*14],9,6,ink);
    a.disc([-26,y,s*18],5,4,brass,8);
  }
  b.bar(0,0,0,-170,s*7,32,4,ink);
  for(let i=0;i<4;i++)b.bar(-8,-33-i*30,8,-48-i*30,s*9,6,2,edge);
  b.disc([0,0,s*9],27,5,carbon,24);
  b.web([0,0,s*13],23,8,15,3.7,6,silver);
  b.disc([0,0,s*14],9,5,ink);
  b.disc([0,0,s*18],4,4,brass,6);
  b.lead([[0,0,s*16],[9,-25,s*10],[15,-85,s*6],[0,-169,s*5]],2.7);
  // Keep the 100 mm tyre, tread and axle. Recess the hub under the drilled rim.
  for(const o of [...wheel.children]){
    if(o instanceof T.Mesh&&['MotorCapSilver','MachinedAlloy'].includes(o.material.name))o.removeFromParent();
  }
  // Keep the fastener heads within the original ±28 mm hub cap plane.
  w.disc([0,0,s*26],59,1.5,ink,36);
  w.web([0,0,s*26.3],83,50,67,11,12,silver);
  w.bezel([0,0,s*27.5],80,85,steel,48);
  w.bezel([0,0,s*27.5],46,52,steel);
  w.bolts([0,0,s*26.9],51,8,3.4,ink);
  w.disc([0,0,s*27],25,1,carbon,24);
  w.bolts([0,0,s*26.9],33,6,4.5,steel);
  a.build();b.build();w.build();
}

function gimbal(turret:T.Object3D,pitch:T.Object3D){
  const a=assembly(turret),b=assembly(pitch);
  const y=pitch.position.y*1000;
  // A dark rectangular speed-module shroud, retaining the actual muzzle.
  b.box([135,0,0],[117,37,40],ink);
  b.box([194,0,0],[49,39,55],ink);
  b.box([219,0,0],[3,26,36],cable);
  b.box([152,0,0],[17,45,58],edge);
  b.box([26,45,0],[65,41,78],ink);
  b.box([63,47,0],[22,33,58],carbon);
  b.box([76,45,0],[5,40,57],0xd8d3be);
  b.box([79,45,0],[4,30,46],ink);
  for(const s of [-1,1]){
    const z=(n:number)=>n*s;
    b.box([29,21,z(80)],[101,7,9],violet);
    b.box([123,0,z(21)],[31,14,3],steel);
    for(let i=0;i<6;i++)b.box([165+i*8,0,z(28)],[4,14,2],edge);
    b.box([152,0,z(30)],[10,18,3],ink);
    b.lead([[77,33,z(29)],[57,35,z(52)],[62,26,z(69)],[39,23,z(74)]],2.3,0xe2b439);
    a.bar(-38,y-61,4,y-94,z(48),22,13,ink);
    a.bar(27,y-61,4,y-94,z(48),17,11,carbon);
    a.bar(-73,y+57,-104,y-22,z(89),26,8,carbon);
    a.box([-20,y+7,z(96)],[92,123,10],ink);
    a.box([-28,y+77,z(78)],[81,40,20],ink);
    for(const sign of [-1,1]){
      a.box([-28,y+77+sign*18,z(90)],[58,5,5],0xe2dbc2);
      a.box([-28+sign*27,y+77,z(90)],[5,38,5],0xe2dbc2);
    }
    a.disc([-28,y+77,z(91)],13,4,edge);
    a.disc([-28,y+77,z(94)],9,3,0x101923);
    a.lead([[-62,y+66,z(85)],[-80,y+57,z(93)],[-83,y+18,z(106)],[-45,y-35,z(96)]],3);
    a.lead([[3,y+70,z(87)],[28,y+57,z(93)],[37,y+21,z(108)],[8,y-27,z(104)]],2,0x984121);
    // Stand the guards off the pitch motor. The three raised chevrons
    // belong to the yaw frame, leaving the launcher free to pitch.
    a.box([-12,y,z(135)],[96,116,5],ink);
    for(let i=0;i<6;i++)for(let j=0;j<7;j++)
      a.disc([-49+i*14+5*(j%2),y-44+j*15,z(138)],6,2,edge,6);
    for(let i=0;i<3;i++){
      const x=29-24*i,h=i===2?29:50;
      for(const sign of [-1,1])a.bar(x,y,x-h*.61,y+sign*h,z(142),11,6,violet);
    }
    for(const x of [-54,29])for(const sign of [-1,1])a.disc([x,y+sign*52,z(140)],3,4,silver,6);
  }
  a.box([-53,y+66,0],[65,53,101],ink);
  a.box([-51,y+97,0],[49,10,55],carbon);
  a.build();b.build();
}

export function dressSerialInfantry(scene:T.Object3D){
  const get=(name:string)=>scene.getObjectByName(name)!;
  chassis(get('Chassis'));
  leg(get('LegR_Thigh'),get('LegR_Shank'),get('Wheel_0'),1);
  leg(get('LegL_Thigh'),get('LegL_Shank'),get('Wheel_1'),-1);
  gimbal(get('Turret'),get('GunPitch'));
}
