// Low-poly redraw of 底盘2.4/底盘2.3.SLDASM, drawings/heavy
// 6b8aa7c56d178e94898e13d721f681eacca8532e. Assembly Z is forward,
// Y is up. Origin halfway between axles, 126.475 mm below the CAD datum.
import * as T from 'three';

export function installChassis(p,kit){
  const {carbon,black,edge,alloy,rubber,blue,steel,group,mesh,box,disk,plate,bar}=kit;
  const frame=p.base,groups=[{},{}],joints=new Map();
  frame.clear();
  const anchors={
    Thigh:[-.06155321,.24043462],Shank:[.07114066,.231416],
    Drive:[-.13498372,.20818559],Tube:[.02828673,.20507915],Rod:[-.13298372,.27318559],
    Rail:[.18027478,.07717455],WheelFront:[.18027478,.07717455],WheelRear:[-.18027478,.07690295],
  };
  for(const side of [0,1])for(const [kind,[x,y]] of Object.entries(anchors)){
    const wheel=kind==='WheelFront'||kind==='WheelRear';
    const group=wheel?p.chassis.wheels[2*side+Number(kind==='WheelRear')]:new T.Group();
    group.clear();
    group.rotation.set(0,0,0);
    group.position.set(x,y,(side?1:-1)*(kind==='WheelFront'?.22395:kind==='WheelRear'?.222925:0));
    frame.add(group);
    groups[side][kind]=group;
    if(!wheel)joints.set(group,'HC'+kind+side);
  }

  // Millimetres in the side view below. Each link is cut about its own
  // bearing, so each end stays on the pin when the suspension changes.
  const point=([x,y])=>new T.Vector2(x*.001,y*.001);
  function bevel(g,m,x,y,z,w,h,d,c=4){
    const a=w/2,b=h/2;
    const profile=[[-a+c,b],[a-c,b],[a,b-c],[a,-b+c],[a-c,-b],[-a+c,-b],[-a,-b+c],[-a,b-c]];
    return plate(g,m,profile.map(([u,v])=>[(x+u)*.001,(y+v)*.001]),d*.001,z*.001);
  }
  function link(g,m,x,y,z,w,d){
    const holder=group(g,0,0,0);holder.rotation.z=Math.atan2(y,x);
    const l=Math.hypot(x,y);
    bevel(holder,m,l/2,0,z,l+w,w,d,w*.27);
  }
  function bearing(g,x,y,z,s,r){
    disk(g,black,x,y,z,r,.012,'z',24);
    disk(g,steel,x,y,z+s*.006,r*.76,.004,'z',24);
    disk(g,blue,x,y,z+s*.009,r*.44,.004,'z',16);
    disk(g,alloy,x,y,z+s*.012,r*.18,.003,'z',8);
  }
  function wheel(g,s,hand){
    disk(g,edge,0,0,0,.058,.033,'z',40);
    for(const sign of [-1,1]){
      disk(g,carbon,0,0,sign*.017,.058,.003,'z',40);
      disk(g,edge,0,0,sign*.019,.047,.003,'z',40);
      disk(g,steel,0,0,sign*.021,.033,.004,'z',32);
    }
    bearing(g,0,0,s*.024,s,.026);
    for(let i=0;i<8;i++){
      const a=i*Math.PI/4;
      disk(g,black,.041*Math.cos(a),.041*Math.sin(a),s*.021,.0045,.002,'z',10);
    }
    // Sixteen canted barrel rollers around the measured 153.8 mm tyre.
    const profile=[[0,-19],[7,-19],[9.4,-12],[10,0],[9.4,12],[7,19],[0,19]].map(point);
    const roller=new T.LatheGeometry(profile,10);
    for(let k=0;k<16;k++){
      const a=k*Math.PI/8;
      const pivot=group(g,.0669*Math.cos(a),.0669*Math.sin(a),0);
      pivot.rotation.z=a;
      mesh(pivot,roller,rubber,0,0,0).rotation.x=hand*Math.PI/4;
    }
  }
  function belt(g,s){
    // Centres from 大带轮 and the two 新小轮2 instances, relative to the
    // front hub. Tangent lines and pulley arcs form both sides of the belt.
    const pulleys=[[-80,-16.82,42.85],[50.47,-23.53,29.8],[131.39,150,29.8]];
    const angles=pulleys.map(([x,y,r],i)=>{
      const [a,b,t]=pulleys[(i+1)%3];
      return Math.atan2(b-y,a-x)-Math.acos((r-t)/Math.hypot(a-x,b-y));
    });
    function contour(inset){
      const path=[];
      pulleys.forEach(([x,y,r],i)=>{
        const start=angles[(i+2)%3],turn=(angles[i]-start+Math.PI*2)%(Math.PI*2);
        const steps=Math.ceil(turn*10);
        for(let k=0;k<=steps;k++){
          const a=start+turn*k/steps;
          path.push(point([x+(r-inset)*Math.cos(a),y+(r-inset)*Math.sin(a)]));
        }
      });
      return path;
    }
    const shape=new T.Shape(contour(0));
    shape.holes.push(new T.Path(contour(6).reverse()));
    mesh(g,new T.ExtrudeGeometry(shape,{depth:.015,bevelEnabled:false}),rubber,0,0,.18625*s-.0075);
    for(const [x,y,r] of pulleys){
      disk(g,edge,x*.001,y*.001,s*.18625,(r-6)*.001,.016,'z',32);
      disk(g,black,x*.001,y*.001,s*.195,(r-10)*.001,.003,'z',24);
    }
    const upright=group(g,.05047,-.02353,0);
    link(upright,carbon,80.92,173.53,s*174,34,9);
    link(upright,edge,80.92,173.53,s*197,19,6);
    link(upright,carbon,-130.47,6.71,s*171,43,12);
    link(g,carbon,0,68,s*172,32,12);
    for(const [x,y] of pulleys)bearing(g,x*.001,y*.001,s*.202,s,.012);
    for(const sign of [-1,1]){
      box(g,edge,sign*.032,.084,s*.165,.013,.049,.01);
      disk(g,steel,sign*.032,.061,s*.172,.005,.055,'y',12);
    }
  }

  // Closed equipment bays replace the internal fasteners, wiring, motor
  // internals and overlapping faces of the manufacturing assembly.
  bevel(frame,black,37,170,0,426,176,292,24);
  box(frame,carbon,.037,.086,0,.432,.015,.302);
  box(frame,black,.037,.269,0,.432,.014,.308);
  box(frame,carbon,.036,.277,0,.266,.005,.286);
  for(const [x,width] of [[-.139,.078],[.212,.078]]){
    box(frame,edge,x,.278,0,width,.008,.286,.003);
    for(const s of [-1,1]){
      box(frame,carbon,x,.282,s*.079,width-.009,.004,.109,.0015);
      for(let i=-2;i<=2;i++)box(frame,black,x+.011*i,.284,s*.079,.004,.001,.072);
    }
  }
  for(const s of [-1,1]){
    bevel(frame,carbon,36,179,154*s,437,194,8,21);
    bevel(frame,edge,35,181,159*s,384,148,3,21);
    bevel(frame,black,35,180,161*s,349,127,2,17);
    // Top side rail, rail guide and upper buffer.
    box(frame,edge,.035,.278,.15*s,.432,.014,.019);
    bevel(frame,carbon,180.3,264,168*s,100,84,14,10);
    bevel(frame,edge,180.3,270,176*s,76,50,3,7);
    for(const side of [-1,1]){
      const x=.1803+side*.032;
      box(frame,steel,x,.206,s*.165,.009,.094,.008);
      disk(frame,black,x,.222,s*.171,.007,.065,'y',16);
    }
    // Plate standoffs and rear equipment tray supports.
    for(const k of [-1,1]){
      box(frame,carbon,.049775+k*.043,.251,.204*s,.014,.021,.101);
      box(frame,edge,.049775+k*.043,.226,.237*s,.014,.087,.016).rotation.x=-s*Math.PI/12;
    }
    box(frame,carbon,.268,.267,s*.043,.059,.021,.014);
    box(frame,edge,-.193,.172,s*.043,.046,.024,.014);
    box(frame,carbon,-.17,.286,.181*s,.032,.019,.108);
    box(frame,edge,-.174,.304,.203*s,.027,.018,.054);
    bar(frame,edge,[-.145,.271,.130*s],[-.18,.31,.19*s],.007);
    bar(frame,edge,[-.164,.26,.147*s],[-.242,.313,.22*s],.008);
    box(frame,carbon,-.229,.315,.205*s,.12,.006,.114,.002);
    disk(frame,black,-.245,.323,.22*s,.052,.01,'y',32);

    const {WheelRear,WheelFront,Rail,Thigh,Shank,Tube,Rod,Drive}=groups[s>0?1:0];
    wheel(WheelRear,s,s);wheel(WheelFront,s,-s);
    belt(Rail,s);
    link(Thigh,edge,132.694,-9.019,168*s,43,12);
    link(Drive,blue,163.27,-3.106,176*s,23,12);
    link(Shank,carbon,-251.415,-154.513,189*s,37,12);
    link(Shank,edge,-251.415,-154.513,196*s,18,3);
    disk(Shank,black,-.251415,-.154513,.185*s,.029,.037);
    bearing(Thigh,0,0,.179*s,s,.021);
    bearing(Drive,0,0,.188*s,s,.022);
    bearing(Shank,0,0,.201*s,s,.022);
    bearing(Tube,0,0,.201*s,s,.015);
    bearing(Rod,0,0,.201*s,s,.014);
    const axis=Math.atan2(.27318559-.20507915,-.13298372-.02828673);
    const sleeve=group(Tube,0,0,.204*s),shaft=group(Rod,0,0,.204*s);
    sleeve.rotation.z=axis;shaft.rotation.z=axis+Math.PI;
    disk(sleeve,blue,.055,0,0,.0075,.094,'x',16);
    disk(sleeve,edge,.100,0,0,.008,.009,'x',16);
    disk(shaft,steel,.072,0,0,.004,.139,'x',12);
  }
  // The saved assembly has one bottom guide on this side.
  link(group(frame,-.001,.136,0),edge,0,-102,166,16,9);
  disk(frame,rubber,-.001,.034,.166,.0225,.016);
  disk(frame,steel,-.001,.034,.175,.008,.003);
  box(frame,edge,-.180,.191,0,.008,.140,.253);
  box(frame,carbon,.252,.172,0,.008,.124,.251);
  for(const s of [-1,1])box(frame,edge,.257,.173,s*.094,.009,.115,.024);
  return joints;
}
