import * as THREE from 'three';
import {mergeGeometries} from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import type {Arena,TeamId} from './types';

type Corner=[number,number,number];
const sides=[-1,1];
// Reference photo, front = local +Z. All the little fittings share one draw call.
function instrument(){
  const parts:THREE.BufferGeometry[]=[];
  const black=0x16191e, carbon=0x252930, joint=0x343840, metal=0xa9b3bc, foil=0xd3d6d9,
    red=0xdf2624, brass=0xe2ad51, blue=0x337cc8;
  const v=(p:Corner)=>new THREE.Vector3(...p);
  function add(g:THREE.BufferGeometry,tint:number){
    const c=new THREE.Color(tint),colors=new Float32Array(g.attributes.position.count*3);
    for(let i=0;i<colors.length;i+=3)c.toArray(colors,i);
    g.setAttribute('color',new THREE.BufferAttribute(colors,3));
    parts.push(g);
  }
  function box(c:number,p:Corner,w:number,h:number,d:number){
    add(new THREE.BoxGeometry(w,h,d).translate(...p),c);
  }
  function rod(c:number,start:Corner,end:Corner,r:number,r2=r,n=8){
    const a=v(start),b=v(end),axis=b.clone().sub(a),mid=a.lerp(b,.5);
    const g=new THREE.CylinderGeometry(r2,r,axis.length(),n);
    g.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0,1,0),axis.normalize()));
    add(g.translate(mid.x,mid.y,mid.z),c);
  }
  function cable(c:number,r:number,...path:Corner[]){
    add(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(path.map(v)),path.length*4,r,5,false),c);
  }
  // Floor spreader, three padded feet, telescoping leg sets and flip locks.
  rod(black,[0,.012,0],[0,.037,0],.058);
  for(let k=0;k<3;k++){
    const a=k*Math.PI*2/3,dx=Math.sin(a),dz=-Math.cos(a);
    const p=(r:number,h:number,t=0):Corner=>[dx*r-dz*t,h,dz*r+dx*t];
    const leg=(h:number,t=0)=>p(.5-(h-.05)*.36,h,t);
    for(const t of [-.012,.012])rod(carbon,p(0,.022,t),p(.50,.022,t),.015,.015,4);
    rod(black,p(.504,0),p(.504,.019),.059,.055,12);
    rod(joint,p(.5,.018),p(.5,.079),.039,.027);
    rod(metal,p(.5,.053,-.03),p(.5,.053,.03),.009);
    rod(black,leg(.05),leg(.58),.015);
    for(const t of [-.021,0,.021])rod(black,leg(.55,t),leg(1.135,t),.011);
    for(const h of [.525,.575,1.08])rod(joint,leg(h),leg(h+.03),.039);
    rod(red,leg(.535),leg(.554),.041);
    rod(red,leg(.542),p(.36,.565),.009);
    rod(foil,leg(1.065),leg(1.15),.047,.039);
    rod(carbon,leg(1.142),p(.05,1.188),.036);
  }
  rod(metal,[0,1.07,0],[0,1.165,0],.098,.079,12);
  rod(black,[0,1.165,0],[0,1.195,0],.085,.07,16);
  box(red,[0,1.195,0],.107,.009,.084);
  // Lower imager, gimbal and open truss to camera right.
  box(carbon,[0,1.222,0],.106,.05,.075);
  rod(blue,[0,1.235,0],[0,1.244,0],.091,.091,16);
  rod(joint,[0,1.244,0],[0,1.315,0],.049,.042,16);
  for(const h of [1.26,1.302])box(black,[.044,h,-.028],.245,.009,.068);
  for(let j=0;j<4;j++)rod(black,[j*.048,1.26,0],[j*.048+.021,1.302,0],.006);
  box(black,[.08,1.34,-.035],.012,.159,.068);
  rod(black,[.08,1.352,-.025],[.025,1.302,-.025],.012);
  rod(0x673967,[0,1.309,0],[0,1.407,0],.021);
  for(const h of [1.32,1.38])rod(black,[0,h,0],[0,h+.009,0],.026);
  function camera(y:number,s:number,z:number){
    box(black,[0,y,z],.12*s,.088*s,.083*s);
    box(joint,[0,y,z+.042*s],.109*s,.078*s,.006*s);
    for(const [i,r] of [.036,.033,.034,.03,.025,.017].entries())
      rod([black,carbon,black,joint,0x102037,0x080e18][i],[0,y,z+(.045+i*.006)*s],[0,y,z+(.051+i*.006)*s],r*s,r*s,20);
    for(const x of [-.048,.048])for(const h of [-.033,.033])
      rod(metal,[x*s,y+h*s,z+.045*s],[x*s,y+h*s,z+.048*s],.003*s);
    rod(0x759fbd,[-.008*s,y+.008*s,z+.081*s],[-.008*s,y+.008*s,z+.082*s],.004*s);
  }
  camera(1.22,.58,.057);camera(1.46,1.06,0);
  for(const x of [-.075,.075]){
    box(black,[x,1.46,0],.014,.105,.097);
    rod(joint,[x,1.46,0],[x*1.23,1.46,0],.027);
    for(const h of [1.415,1.502])rod(metal,[x,h,.048],[x,h,.052],.003);
  }
  box(carbon,[0,1.402,0],.165,.012,.1);
  cable(red,.003,[.063,1.49,0],[.095,1.555,0],[.046,1.568,.01],[.07,1.43,.044],[.095,1.406,0],[.08,1.34,-.03]);
  for(const [i,c] of [black,red,brass].entries()){
    const d=i*.009;
    cable(c,.002,[-.074,1.49,d],[-.122,1.462,d],[-.115,1.39+d,d],[-.065,1.425,d],[-.04,1.27,d],[-.032,1.211,.08],[0,1.22,.06]);
  }
  cable(black,.004,[.021,1.218,.059],[.163,1.231,.03],[.224,1.164,0],[.12,1.09,.02],[.208,.724,.123],[.43,.046,.25]);
  const antennaStart=parts.length;
  // Separate anodised antenna boom and folded dipole on the equipment case.
  box(0xbc9066,[.735,.105,0],.322,.21,.227);
  box(0xd6ad7a,[.735,.215,0],.325,.01,.23);
  for(const x of [.593,.876])for(const h of [.025,.19])
    rod(metal,[x,h,.113],[x,h,.118],.004);
  box(metal,[.655,.576,0],.024,.734,.019);
  for(let i=0;i<6;i++){
    const w=i<2?.19:.123,y=.28+.128*i;
    rod(foil,[.655-w,y,.014],[.655+w,y,.014],.005);
    for(const sign of sides)rod(black,[.655+sign*w,y,.014],[.655+sign*(w+.012),y,.014],.006);
  }
  cable(foil,.004,[.645,.408,.017],[.482,.408,.017],[.466,.408,-.013],[.655,.408,-.026],[.844,.408,-.013],[.828,.408,.017],[.665,.408,.017]);
  // Turn the separate receiver towards the left of the tripod, as in the photo.
  for(const part of parts.slice(antennaStart))part.translate(-1.47,0,0);
  cable(black,.004,[.43,.046,.25],[.47,.013,.34],[.29,.008,.42],[-.4,.008,.402],[-.56,.008,.2],[-.59,.056,.088]);
  const merged=mergeGeometries(parts);
  parts.forEach(g=>g.dispose());
  return merged;
}

export function radarScene(arena:Arena){
  const group=new THREE.Group();
  const model=instrument(),finish=new THREE.MeshStandardMaterial({vertexColors:true,roughness:.47,metalness:.31});
  const ground=arena.height/2*Math.tan(arena.floor_slope_deg!*Math.PI/180);
  for(const team of ['red','blue'] as TeamId[]){
    const sign=team==='red'?1:-1;
    const sensor=new THREE.Mesh(model,finish);
    sensor.name=team+'-9';
    sensor.rotation.y=sign*Math.PI/2;
    sensor.position.set(-sign*(arena.width/2+.06+.425+.55),ground+2.4,0);
    sensor.castShadow=sensor.receiveShadow=true;
    group.add(sensor);
  }
  return group;
}
