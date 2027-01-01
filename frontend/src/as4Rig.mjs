import * as T from 'three'
export const v=(...a)=>new T.Vector3(...a),pi=Math.PI,tan=Math.tan(pi/24),cos=Math.cos(pi/24),sg=[-1,1]
export const gray=0x788396,light=0xc3cbd6,dark=0x252539,ink=0x10111b,gold=0xf7ab36,purple=0x7850da,cord=0x49e5d2,red=0xe9455e,blue=0x597eff,white=0xe3e6fa
// Share immutable shapes within one deck only. The four mechanisms still
// have independent transforms, visibility, and animation state.
const shapes=new WeakMap()
function part(parent,key,make){
 const pool=shapes.get(parent)
 if(!pool)return make()
 if(!pool.has(key))pool.set(key,make())
 return pool.get(key)
}
export function group(parent,x=0,y=0,z=0){
 const g=new T.Group(),pool=shapes.get(parent)
 if(pool)shapes.set(g,pool)
 g.position.set(x,y,z);parent.add(g);return g
}
export const mats=new Map()
export function mesh(g,geo,col,x,y,z){
 if(!mats.has(col))mats.set(col,new T.MeshStandardMaterial({color:col,metalness:.28,roughness:.44}))
 let m=new T.Mesh(geo,mats.get(col));m.position.set(x,y,z);g.add(m);return m}
export const box=(g,c,x,y,z,w,h,d)=>mesh(g,part(g,'box:'+[w,h,d],()=>new T.BoxGeometry(w,h,d)),c,x,y,z)
export function cyl(g,c,x,y,z,rad,len,axis='z',n=40){
 let m=mesh(g,part(g,'cyl:'+[rad,len,n],()=>new T.CylinderGeometry(rad,rad,len,n)),c,x,y,z)
 if(axis==='z')m.rotation.x=pi/2
 if(axis==='x')m.rotation.z=pi/2
 return m}
export function wire(g,c,points,rad=.6){return mesh(g,part(g,'wire:'+JSON.stringify([points,rad]),()=>new T.TubeGeometry(new T.CatmullRomCurve3(points.map(a=>v(...a))),40,rad,8,false)),c,0,0,0)}
export function bolt(g,x,y,z,s=1){
 cyl(g,light,x,y,z,1.9*s,1.6*s);cyl(g,ink,x,y,z+.82*s,1*s,.1, 'z',6)}


export function assemble(sc,source){
const body=group(sc),trans=group(sc),drive=group(sc),flying=group(sc),fork=group(sc),pins=group(sc),plates=group(sc),plug=group(sc),motor=group(sc,-24.8,70,0)
const shaftX=-6*tan
motor.position.x=shaftX-24
const motorX=motor.position.x
// 30 mm shaft spacing, 48:12 speed increase. Schematic teeth.
function gear(x,y,z,n,c){
 let g=group(drive,x,y,z),s=new T.Shape()
 const rad=n/2;s.moveTo((rad-1.25)*Math.cos(-pi/n),(rad-1.25)*Math.sin(-pi/n))
 for(let j=0;j<n;j++)for(let [u,d] of [[-.5,-1.25],[-.31,-1.25],[-.13,1],[.13,1],[.31,-1.25]]){
 let a=(j+u)*2*pi/n;s.lineTo((rad+d)*Math.cos(a),(rad+d)*Math.sin(a))}
 s.closePath()
 if(n>20)for(let j=0;j<6;j++){let h=new T.Path();h.absarc(14*Math.cos(j*pi/3),14*Math.sin(j*pi/3),5,0,pi*2,true);s.holes.push(h)}
 mesh(g,part(g,'gear:'+n,()=>new T.ExtrudeGeometry(s,{depth:4,bevelEnabled:false,curveSegments:16})),c,0,0,-2)
 cyl(g,light,0,0,0,n>20?7:3,6);cyl(g,ink,0,0,3.1,2,.4,'z',6)
 box(g,white,0,rad-2.1,2.05,1.3,1.6,.15)
 return g}
const big=gear(motorX,70,36,48,purple),small=gear(shaftX,52,36,12,gold)
// Output gear runs on a free hub. The sliding dog couples only during downward reset.
cyl(trans,light,shaftX,52,0,1.55,146)
const clutch=group(drive,shaftX,52,0)
cyl(clutch,cord,0,0,0,4.4,2.4)
for(let i=0;i<6;i++){
 const a=i*pi/3
 cyl(clutch,light,2.55*Math.cos(a),2.55*Math.sin(a),1.65,.52,.9)
 cyl(small,gold,2.55*Math.cos(a+pi/6),2.55*Math.sin(a+pi/6),4,.52,1)
}
const collar=group(trans,shaftX,52,47)
cyl(collar,dark,0,0,0,3,4)
box(collar,gold,0,2.7,0,1,1,4)
const latches=[]
for(const q of sg)for(const h of [106,200]){
 const x=(h-106)*tan
 const sn=Math.sin(pi/24)
 const base=group(trans,x-19*cos+3.75*sn,h-48+19*sn+3.75*cos,q*71.45)
 base.rotation.z=-pi/24
 box(base,dark,0,0,0,10,4.4,.78)
 box(base,gray,0,0,0,4,2.5,.85)
 const catchPin=box(base,red,0,0,0,3,2.5,.8)
 catchPin.name='Sear'
 latches.push({catchPin,q,h})
}
for(let z of [-57,57]){
 box(trans,gray,shaftX,51,z,18,14,5)
 cyl(trans,ink,shaftX,52,z,6,6)
 cyl(trans,light,shaftX,52,z,4,6.3)
 for(let q of sg)bolt(trans,shaftX+7*q,48,z+3,.62)}
// Motor envelope, output flange, mounting feet, and a separate ESC.
cyl(motor,gray,0,0,0,13,47)
for(let z of [-23,-19,12,17,22])cyl(motor,z===17?gold:dark,0,0,z,13.7,2)
for(let j=0;j<14;j++){let a=2*pi*j/14
 let m=box(motor,dark,12.9*Math.cos(a),12.9*Math.sin(a),-3,1.5,2,27);m.rotation.z=a}
box(motor,gray,0,0,26,32,32,4);cyl(motor,ink,0,0,28,10,2)
for(let a of sg)for(let b of sg)bolt(motor,a*12,b*12,28.8,.85)
cyl(motor,light,0,0,31,3,12)
for(let z of [-16,24])box(motor,gray,0,-17,z,29,9,6)
box(trans,ink,30,54,-7,47,10,41)
box(trans,0x235d56,30,59.5,-7,46,1.5,40)
for(let j=0;j<9;j++)box(trans,gray,22+2.8*j,63,-8,1.6,6,29)
for(let q of sg)cyl(trans,dark,13,65,-7+q*6,4,10,'y')
for(let j=0;j<3;j++){
 const c=[red,blue,gold][j]
 wire(trans,c,[[motorX+(j-1)*4,70,-24],[motorX+(j-1)*4,69,-36],[-6,68,-43+j*3],[15+j*5,63,-28]],1.05)
 box(trans,dark,15+j*5,63,-28,4.8,6,9)}
// Polarized ESC supply connector shown in the service view.
box(trans,gold,32,62,18,16,10,12)
for(let q of sg){
 cyl(trans,ink,32+q*3.6,62,24,2.55,1)
 cyl(trans,0xb97326,32+q*3.6,62,24.5,1.7,.3)
 cyl(plug,gold,32+q*3.6,62,26,1.45,4)
 box(plug,q<0?red:ink,32+q*3.6,67.15,34,4,.3,6)
 wire(trans,q<0?red:ink,[[32+q*3.6,62,40],[32+q*3.6,62,46],[46+q*3,55,52],[54,49,51+q*3]],1.4).name="lead"+q}
box(plug,gold,32,62,34,16,10,12);box(plug,dark,32,62,41,16,9,3)
box(plug,white,32,67.6,31,2,1.4,13);box(trans,gold,32,68,21,5,2,5)
for(let z of [-50,50]){box(body,gray,0,45,z,146,2,12)}
for(let x of [-59,59])box(body,gray,x,47,0,9,2,144)
// Slotted base ribs and motor mounting crossmembers
for(let z of [-16,24]){
 box(body,gray,-35,45,z,50,2,9)
 box(body,dark,motorX,47.6,z,29,3.2,8)
}
for(let x of [-47,-13,23,47])box(body,gray,x,45,0,5,2,98)
for(let q of sg){
 box(body,dark,30,47.5,q*14-7,43,3,5)
 box(body,gray,0,45,q*59,22,2,14)
 box(body,gray,0,46,q*68,15,4,8)
 for(let a of sg)box(body,gray,a*66,46,q*62,10,4,21)
}
box(body,ink,55,49,51,10,7,12)
for(let q of sg)box(body,q>0?ink:red,55,52.6,51+q*3,5,.5,3)
// Use rail coordinates (u transverse, s up the rail). One continuous rope
// per cheek: upper anchor, lift block, idler, driven sheave, return block, lower anchor.
const elastic=[],guides=[],rigs=[],s0=6/cos,upper=140,returnColor=0xff9870
function makeRig(q){
 const fixed=group(trans,shaftX,52,q*73);fixed.rotation.z=-pi/24
 const trolley=group(fixed)
 const rotors=[],legs=[]
 function sheave(parent,x,y,R,rate,color,over){
  const hub=group(parent,x,y,0),wheel=group(hub)
  cyl(wheel,dark,0,0,0,R-.32,1.2)
  for(const face of sg)cyl(wheel,color,0,0,.72*face,R+.42,.2)
  cyl(wheel,ink,0,0,0,R*.63,1.72)
  cyl(hub,light,0,0,-q*(parent===trolley?.76:.3),1.36,parent===trolley?3.55:2.5)
  box(wheel,white,0,R*.78,q*.88,.86,1.78,.16)
  // A half wrap on the correct side of the wheel, tangent to both straight runs.
  const arc=mesh(hub,part(hub,'arc:'+R,()=>new T.TorusGeometry(R,.40,10,48,pi)),rate>0&&parent===trolley?returnColor:cord,0,0,0)
  if(!over)arc.rotation.z=pi
  rotors.push({wheel,rate})
 }
 sheave(fixed,0,0,6,-2/6,gray,false)
 sheave(fixed,11,upper,5,2/5,light,true)
 sheave(trolley,20.5,0,4.5,-1/4.5,gold,false)
 sheave(trolley,-10.5,0,4.5,1/4.5,returnColor,true)
 function strand(u,from,to,color){
  const bar=cyl(fixed,color,u,0,0,.4,1,'y',12)
  legs.push({from,to,bar})
 }
 strand(25,null,upper,cord)
 strand(16,null,upper,cord)
 strand(6,0,upper,cord)
 strand(-6,0,null,returnColor)
 strand(-15,0,null,returnColor)
 const markers=Array.from({length:7},()=>cyl(fixed,white,6,0,0,.64,2.8,'y',10))
 // Fixed end clamps with travel adjustment at the return end.
 for(const [x,y] of [[25,upper],[-15,0]]){
  box(fixed,gray,x,y,0,3.4,3.4,1.6)
  cyl(fixed,ink,x,y,0,1.5,1.88)
  cyl(fixed,light,x,y,0,.87,2,'z',6)
 }
 box(fixed,gray,17,upper,-q*1.19,24,3.4,.71)
 box(fixed,gray,-15,0,-q*1.25,14,3,.7)
 box(fixed,dark,-23,0,-q*1.25,8,5,.8)
 // Two captured carriages. The channel lips close over the shoe flanges.
 for(const x of [-36,36]){
  for(let k of sg){
   box(fixed,gray,x+k*4.32,69.75,0,1.35,144.5,2.6)
   box(fixed,light,x+k*3.46,69.75,q*1.1,1.8,144.5,.45)
   box(fixed,light,x+k*3.46,69.75,-q*1.1,1.8,144.5,.45)
  }
  for(const y of [-1.8,141.3])box(fixed,dark,x,y,0,8,1.4,2.6)
  box(trolley,gold,x,0,0,6.9,12,1.56)
  box(trolley,dark,x,0,0,4.65,11.6,2.82)
  for(let y of [-3.6,3.6])cyl(trolley,light,x,y,q*1.52,1.12,.3,'z',6)
  box(trolley,gray,x,0,-q*2.3,4.6,8,2.4)
  const center=x/cos
  box(fork,gray,center,-24-x*Math.sin(pi/24)/2,q*69.5,5,48+x*Math.sin(pi/24),2)
 }
 box(trolley,gold,0,0,-q*3.5,109,5,1.7).name='Crossbeam'
 for(const x of [-10.5,20.5])box(trolley,gray,x,0,-q*2.25,5,5,1.4)
 // Four extension springs below travelling sheaves. Pulling the carriage down stretches them.
 for(const side of sg){
  const x=side*46,high=139,turn=group(fixed,x,0,0)
  const top=group(fixed,x+side*5,high,0)
  for(const drum of [turn,top]){
   cyl(drum,dark,0,0,0,2.46,1.35)
   cyl(drum,light,0,0,.78*q,2.69,.19)
   cyl(drum,gold,0,0,.94*q,1,.2)
   box(drum,ink,0,1.73,q*.93,.6,1,.2)
  }
  const foot=2
  box(fixed,gray,x,foot,0,9,2,1.9)
  box(fixed,gray,x+side*2.5,high,-q*1.11,14,2,.64)
  box(fixed,gold,x-side*2.5,high,0,1.5,2,1.8)
  const coil=mesh(fixed,part(fixed,'coil',()=>{
   const spring=[]
   for(let i=0;i<=432;i++){let a=i*pi/6;spring.push(v(1.92*Math.cos(a),i*.1,.63*Math.sin(a)))}
   return new T.TubeGeometry(new T.CatmullRomCurve3(spring),648,.23,6,false)
  }),0xff7046,0,0,0)
  coil.position.set(x,0,0)
  coil.position.y=foot+1
  const springCup=box(fixed,light,x,0,0,4.3,.62,1.7)
  const lines=[-2.5,2.5,7.5].map(d=>cyl(fixed,0xffdf89,x+side*d,0,0,.29,1,'y',10))
  for(const [hub,offset] of [[turn,pi],[top,0]]){
   let rim=mesh(hub,part(hub,'rim',()=>new T.TorusGeometry(2.5,.29,8,30,pi)),0xffdf89,0,0,0);rim.rotation.z=offset
  }
  box(trolley,light,x+7.5*side,0,-q*1.8,1.6,2,3.0)
  elastic.push((stroke,s)=>{
   const pivot=116-stroke*.5
   springCup.position.y=pivot-3;coil.scale.y=(pivot-3.31-coil.position.y)/43.2;turn.position.y=pivot
   for(let i=0;i<3;i++){let y=i===2?s:pivot;lines[i].position.y=(high+y)/2;lines[i].scale.y=high-y}
  })
 }
 // Top brake: travelling shoe and compressible buffer stack backed by a fixed stop.
 const brakeX=-26.8
 box(fixed,gray,brakeX,140,0,8,3,1.9)
 box(trolley,gold,brakeX,0,-q*1.56,4,5,3.3).name='StopShoe'
 const pad=box(fixed,red,brakeX,0,0,5,1.5,1.55)
 pad.name='BufferPad'
 const discs=Array.from({length:10},(_,i)=>box(fixed,i%2?gold:dark,brakeX,0,0,4.6,1,1.55))
 elastic.push((stroke,s)=>{
  let y=Math.max(s,s0+94/cos)+2.5
  pad.position.y=y+.75
  const pitch=(138.5-y-1.5)/10
  discs.forEach((d,i)=>{d.position.y=y+1.5+pitch*(i+.5);d.scale.y=.83*pitch})
 })
 rigs.push({fixed,trolley,rotors,legs,markers})
}
function driveRigs(stroke){
 const s=s0+stroke;for(const update of elastic)update(stroke,s)
 for(const {trolley,rotors,legs,markers} of rigs){
  trolley.position.y=s
  for(const {wheel,rate} of rotors)wheel.rotation.z=stroke*rate
  for(const {from,to,bar} of legs){
   const a=from??s,b=to??s
   bar.position.y=(a+b)/2;bar.scale.y=b-a
  }
  markers.forEach((mark,i)=>{mark.position.y=(i*20+2*upper-2*stroke)%upper;mark.visible=mark.position.y>2&&mark.position.y<upper-2})
 }
}
for(let q of sg){
 const g=group(plates,0,0,q*73)
 let s=new T.Shape()
 ;[[-73,44],[73,44],[73,191],[66,198],[-66,198],[-73,191]].forEach(([x,y],i)=>i?s.lineTo(x,y):s.moveTo(x,y));s.closePath()
 for(const [lo,hi,low,high] of [[-41,-31,48,197.8],[31,41,44.4,191],[-30,28,45,197],[-55,-42,49,195],[42,55,44.5,187]]){
  let hole=new T.Path()
  const left=y=>lo/cos+(y-58)*tan,right=y=>hi/cos+(y-58)*tan
  hole.moveTo(left(low),low);hole.lineTo(right(low),low);hole.lineTo(right(high),high);hole.lineTo(left(high),high)
  hole.closePath();s.holes.push(hole)
 }
 mesh(g,part(g,'sidePlate',()=>new T.ExtrudeGeometry(s,{depth:2,bevelEnabled:false})),purple,0,0,-1)
 makeRig(q)
 // Two skids joined by a transverse bridge, with corner access for charging.
 box(fork,gold,0,-3,q*67,123,6,6)
 for(let x of [-67.5,67.5]){
 for(let k of sg)box(fork,dark,x-Math.sign(x)*.75,-2,q*67.5+2.4*k,5.3,4,1.6)
 box(fork,gold,x-Math.sign(x)*4.7,-2,q*67.5,3.4,4,7)
 }
}
// Open landing frame. Four retractable flares sit below the rim until the empty dock is raised.
for(let side of sg){
 box(fork,gold,side*59,-3,0,9,6,128)
 box(fork,dark,side*66.5,-3,0,6,6,119)
 box(fork,dark,0,-3,side*57,110,6,14)
 for(let s of sg){
  box(fork,dark,side*65,-3,s*61.75,7,5,4.5)
  box(fork,light,side*59,.02,s*54,7,.04,11)
 }
 for(let axis of [0,1]){
  const frame=group(fork);frame.rotation.y=(axis?pi/2:0)+(side<0?pi:0)
  const hinge=group(frame,70.48,-.7,0)
  cyl(hinge,gray,0,0,0,.47,56)
  box(hinge,cord,0,4.3,0,.78,8.6,53)
  guides.push(hinge)
 }
}
function setGuides(open){
 for(const g of guides){
  g.position.y=-9.3+8.6*Math.min(1,open*1.4)
  g.rotation.z=-.33*Math.max(0,(open-.72)/.28)
 }
}
setGuides(0)
// One retractable padded finger per foot. The pairs close along X only after seating.
// Two mirrored micro servos under the travelling deck. A slotted yoke takes
// the crank's transverse component and drives the cams at both ends of a rail.
const linkages=[]
for(const side of sg){
 const g=group(fork);g.scale.x=side
 const servo=group(g,55.5,-15,0);servo.name='GripperServo'
 box(servo,dark,0,0,0,9,8,16)
 box(servo,blue,0,3.3,0,9.3,1.5,16.4)
 box(servo,gray,0,-3.5,0,9.2,1,16.2)
 for(const k of sg){
  box(servo,gray,1,3.15,k*9.55,8,1.2,3)
  box(g,gray,57,-8.6,k*10,4,5.2,2.5)
  cyl(servo,light,1,2.4,k*9.6,1,.6,'y',6)
  box(g,gray,61.5,-9.48,k*40,10,1,3)
  box(g,gray,57,-7.5,k*40,1,3,3)
 }
 cyl(servo,gold,0,4.8,0,2.6,1.5,'y')
 const horn=group(g,55.5,-9.1,0)
 cyl(horn,light,0,0,0,1.95,1.1,'y')
 box(horn,light,0,0,1.75,1.65,1,3.5)
 cyl(horn,gold,0,.75,3.5,.48,2.6,'y')
 const rod=group(g)
 box(rod,gold,6,-7.65,0,1.55,1.4,124)
 for(const k of sg){
  box(rod,light,k*.83,-7.65,2.9,.55,1.35,3.6)
  box(rod,light,0,-7.65,2.9+k*2,2.2,1.35,.45)
  box(rod,gold,5.95,-7.65,k*62,1.55,1.4,1.2)
  // Captive followers run in the paired guide cheeks behind the foot.
  box(g,dark,66.4,-7.1,k*61.5,6,1.3,1.3)
  box(rod,light,6.1,-7.65,k*62.15,1.7,1.85,1)
 }
 const links=sg.map(k=>{
  const link=group(g,0,0,k*62.36)
  box(link,gray,2.22,0,0,4.44,.99,.92)
  box(link,dark,2.22,.57,0,4.44,.15,.92)
  const inner=box(link,gold,0,0,0,1,.55,.54)
  cyl(link,light,0,0,0,.69,1.5)
  const pin=cyl(g,light,0,0,k*62.8,.52,1.65)
  return {link,inner,pin}
 })
 linkages.push({horn,rod,links})
}
// Removable side shields stop below the foot plane. The slotted cheeks
// protect the two remaining faces, leaving the full airborne exit open.
const shields=group(body)
for(const side of sg){
 const shield=group(shields);shield.rotation.y=side<0?pi:0
 box(shield,gray,73.78,70,0,1.24,52,143)
 box(shield,dark,74.52,69,0,.23,41,128)
 for(let k of sg){
  box(shield,purple,74.68,69,k*59,.22,41,8)
  box(shield,gray,69.6,45,k*52,7.2,2,8)
  for(const y of [49,93])cyl(shield,light,74.53,y,k*66,1.5,.48,'x',6)
 }
 for(let j=0;j<6;j++)box(shield,light,74.69,66,6*j-15,.18,18,2.5).rotation.x=.35
 box(shield,gold,74.69,89,0,.18,1.4,84)
}
const fingers=[]
for(const side of sg)for(const end of sg){
 const fixed=group(fork,0,0,end*67.5);fixed.scale.x=side
 box(fixed,gray,66.5,-3.5,0,6,1,1.4).position.z=-end*4.2
 const jaw=group(fixed)
 box(jaw,0xff782d,.76,0,0,.94,3.4,4.5)
 box(jaw,0x2a2a39,.145,.1,0,.29,2.9,3.8)
 for(let k of sg)cyl(jaw,light,1.24,k*.85,0,.32,.1,'x',6)
 // Sliding post behind foot; the pin contact area stays open.
 box(jaw,0xff782d,.77,-.65,-end*2.95,.9,2,1.5)
 box(jaw,gray,.77,-2.45,-end*3.93,.86,5.1,.85)
 const sleeve=box(fixed,gray,0,-3.5,-end*3.93,1,1,1)
 fingers.push({jaw,sleeve})
}
function setClaws(a){
 const stroke=2.65*Math.min(1,a*4)+1.05*Math.min(1,Math.max(0,a*4-1))+2.1*Math.max(0,2*a-1)
 const lift=Math.min(1,Math.max(0,a*4-1))
 const slide=2.45*Math.min(1,a*4,(1-a)*2)
 for(const {horn,rod,links} of linkages){
  horn.rotation.y=Math.asin((stroke-2.9)/3.5)
  rod.position.x=52.6+stroke
  for(const {link,inner,pin} of links){
   const x=rod.position.x+6.1,y=-7.65
   pin.position.x=70.47+slide;pin.position.y=-6.95+3.65*lift
   link.position.x=x;link.position.y=y
   const dx=pin.position.x-x,dy=pin.position.y-y
   link.rotation.z=Math.atan2(dy,dx)
   const len=Math.hypot(dx,dy)
   inner.scale.x=len-3;inner.position.x=(len+3)/2
  }
 }
 // 0 tucked, 0.5 clear and raised, 1 gripping.
 for(const {jaw,sleeve} of fingers){
  let d=2.45*Math.min(1,a*4,(1-a)*2)
  jaw.position.set(69.7+d,-1.95+3.65*Math.min(1,Math.max(0,a*4-1)),0)
  sleeve.scale.x=1.65+d;sleeve.position.x=69.84+d/2
 }
}
setClaws(1)
const tips=[],contacts=[],springs=[]
for(let q of sg)for(let a of sg){
 let x=67.5*a,z=67.5*q
 let seat=group(pins,x,0,z)
 box(seat,dark,0,73,0,6,53,6)
 box(seat,gray,0,99.8,0,5,3,5)
 cyl(seat,gold,0,100,0,1.36,3.8,'y')
 let tip=group(seat);tips.push(tip)
 cyl(tip,0xffcf63,0,-2,0,.84,4,'y')
 cyl(tip,0xffdf77,0,-.26,0,1.05,.52,'y')
 const spring=[]
 for(let j=0;j<=80;j++)spring.push([1.1*Math.sin(j*pi/8),j/80,1.1*Math.cos(j*pi/8)])
 let sp=wire(seat,light,spring,.055);sp.position.y=102;springs.push(sp)
 let pad=box(flying,0xffcf63,x,.085,z,3.2,.17,3.2);contacts.push(pad)
 wire(pins,a<0?red:blue,[[x,60,z],[x,49,z],[a*60,47,z],[a*56,48,q*34]],.8)
}
if(source){
const glb={scene:source.scene.clone(true)}
glb.scene.scale.setScalar(1000);glb.scene.position.y=44.2;flying.add(glb.scene)
}

// Fixed charge-board wiring and upper pulley supports
for(let q of sg){
 box(pins,0x246153,0,47,q*32,116,1.6,4)
 for(let x of [-54,54])box(pins,light,x,48.3,q*32,6,1,4)
 wire(pins,ink,[[50,49,q*33],[55,50,15*q],[54,49,2]],.95)

}

function setLift(h,driveTravel=0,coupled=0,lockLow=0,lockHigh=0){
 const motorPhi=2*driveTravel/(6*cos)
 clutch.position.z=43.5-2.8*coupled
 collar.rotation.z=2*(h-106)/(6*cos)
 clutch.rotation.z=collar.rotation.z
 for(const l of latches)l.catchPin.position.z=-l.q*(1.95*(l.h===106?lockLow:lockHigh))
 const dx=(h-106)*tan, phi=2*(h-106)/(6*cos),angle=Math.atan2(-18,24)
 fork.position.set(dx,h,0)
 small.rotation.z=angle+pi-pi/12-motorPhi
 big.rotation.z=angle+motorPhi/4
 driveRigs((h-106)/cos)
 for(const a of tips)a.position.y=Math.min(107,h)
 for(const a of springs)a.scale.y=Math.min(107,h)-102.65
 return {dx,phi}
}
return {shields,body,trans,drive,flying,fork,pins,plates,plug,motor,rigs,linkages,fingers,setLift,setGuides,setClaws}
}
// Constant spring rate k/m, specified stroke and release speed, in SI.
const a0=17.5,k=2*(a0*.094-.5*1.3**2)/.094**2,omega=Math.sqrt(k)
export const boostTime=Math.acos(1-.094*k/a0)/omega
export function assistHeight(t){
 if(t<0)return 106+1000*a0/k*(1-Math.cos(omega*Math.max(0,t+boostTime)))
 const b=Math.min(t,.05);return 200+1300*b-13000*b*b
}

export const strokeFor=row=>row<0?137.35:77.35
const pressure=pi/9,pitch=10,baseRadius=pitch*Math.cos(pressure)
function solid(g,shape,depth,col){
 shape.closePath()
 return mesh(g,new T.ExtrudeGeometry(shape,{depth,bevelEnabled:false,curveSegments:24}),col,0,0,-depth/2)
}
function pinion(g){
 const shape=new T.Shape(),P=(a,r)=>shape.lineTo(r*Math.cos(a),r*Math.sin(a))
 const half=r=>{let t=Math.acos(baseRadius/r);return pi/40+Math.tan(pressure)-pressure-Math.tan(t)+t}
 shape.moveTo(8.75*Math.cos(-pi/20),8.75*Math.sin(-pi/20))
 for(let j=0;j<20;j++){
  const a=j*pi/10
  P(a-half(baseRadius),8.75)
  for(let k=0;k<=14;k++){let rad=baseRadius+(11-baseRadius)*k/14;P(a-half(rad),rad)}
  for(let k=14;k>=0;k--){let rad=baseRadius+(11-baseRadius)*k/14;P(a+half(rad),rad)}
  P(a+half(baseRadius),8.75);P(a+pi/20,8.75)
 }
 for(let k=0;k<5;k++){let a=k*2*pi/5,h=new T.Path();h.absarc(6*Math.cos(a),6*Math.sin(a),1.6,0,2*pi);shape.holes.push(h)}
 solid(g,shape,6,gold);cyl(g,dark,0,0,0,3.6,7.8);box(g,white,0,2,4,1,2,.2)
}
function rack(g,side,count){
 const part=group(g,0,18.5,0),shape=new T.Shape()
 if(side<0)part.rotation.z=pi
 const a=pi/4-.06,b=a+1.25*Math.tan(pressure),c=a-Math.tan(pressure)
 shape.moveTo(-count*pi,14);shape.lineTo(-count*pi,11.25)
 for(let k=-count;k<4;k++){
  let x=(k+.5)*pi
  for(let [dx,y] of [[-b,11.25],[-c,9],[c,9],[b,11.25]])shape.lineTo(x+dx,y)
 }
 shape.lineTo(4*pi,11.25);shape.lineTo(4*pi,14)
 solid(part,shape,7,side>0?cord:0xbb97ff)
}
function socket(g,x,y,z,w,h,d,r,c){
 const shape=new T.Shape();shape.moveTo(-w/2,-h/2);shape.lineTo(w/2,-h/2);shape.lineTo(w/2,h/2);shape.lineTo(-w/2,h/2)
 let hole=new T.Path();hole.absarc(0,0,r,0,2*pi);shape.holes.push(hole)
 const part=solid(group(g,x,y,z),shape,d,c);part.name="LockSleeve";return part
}
export function buildBase(sc){
 const base=group(sc),rows=[],belt=group(base),cover=group(base)
 box(cover,ink,0,1.5,0,298,3,298)
 for(let j of [-147,0,147]){
  box(cover,dark,0,17,j,296,28,3)
  box(cover,purple,0,22,j,298,16,4)
 }
 for(let q of sg){
  for(let x of [-125,-107,107,125])box(cover,light,x,21,q*149.2,8,11,.35).rotation.z=-.3

 }
 for(const row of sg){
  const root=group(belt,0,0,75*row),fixed=group(root),spin=group(root,0,18.5,0),parts=[]
  pinion(spin)
  cyl(fixed,gray,0,18.5,-22,11,31)
  for(let z of [-36,-32,-15,-10])cyl(fixed,dark,0,18.5,z,11.6,2)
  cyl(fixed,light,0,18.5,-5.2,2.5,2.6)
  for(let j of [-31,-13])box(fixed,gray,0,5.25,j,27,4.5,5)
  for(let a of sg)wire(fixed,a>0?gold:ink,[[a*3,18.5,-37],[a*6,12,-40],[a*18,7,-39],[a*31,6,-34]],.85)
  for(let side of sg){
   const slide=group(root),moving=group(root),X=side*7.5,end=side*(7.5+strokeFor(row))
   rack(moving,side,row<0?46:27)
   // Lower rack wraps around the other rack on a separate plane.
   if(side>0)box(moving,gray,X,35.25,0,7,5.5,6)
   else{
    box(moving,gray,X,5.6,6.75,7,2.1,6.5)
    box(moving,gray,X,22.32,8.5,7,31.34,3)
   }
   box(moving,gray,X,39.25,0,8,2.5,80)
   for(let k of sg){
    box(moving,gray,X,41.25,k*38,8,1.5,4)
    box(moving,gray,X,43,k*41,8,2,10)
   }
   box(moving,gold,X,35,21,8,6,6)
   socket(moving,X,25,21,8,14,6,2.05,gold)
   // Double shear lock with separate fixed cheeks and translating plunger.
   for(let z of [15,27]){
    socket(fixed,end,25,z,8,10,4,2.05,light)
    box(fixed,dark,end,11.5,z,8,17,4)
   }
   socket(fixed,end,25,35,8,9,12,2.06,purple)
   box(fixed,gray,end,11.75,35,8,17.5,10)
   const pin=group(root,end,25,0);pin.name="LockBolt"
   cyl(pin,0x63fbc7,0,0,0,1.8,17).material=new T.MeshBasicMaterial({color:0x70ffe0})
   cyl(pin,ink,0,0,8.8,2,.55)
   for(let z of [-50,50]){
    box(fixed,gray,side*75,17.5,z,146,29,15)
    box(fixed,dark,side*75,36.25,z,146,8.5,15)
    box(slide,light,side*75,41.25,z,146,1.5,12)
    box(moving,gray,side*75,43,z,144,2,8)
   }
   parts.push({side,moving,slide,pin,end})
  }
  rows.push({root,row,fixed,spin,parts})
 }
 function pose(f,lock){
  for(let {row,spin,parts} of rows){
   const d=strokeFor(row)*f
   spin.rotation.z=-d/pitch
   for(let {side,slide,moving,pin} of parts){
    moving.position.x=d*side;slide.position.x=d*side/2
    pin.position.z=33.25-lock*11.75
   }
  }
 }
 return {base,rows,pose,cover}
}

// Central, folding telescopic camera mast in the gap between the bearing beams.
export function buildCommand(sc){
 const root=group(sc,0,18,-9.5),hinge=group(root)
 box(root,gray,0,-13.5,0,23,3,15)
 for(const q of sg){
  box(root,dark,0,-6,q*6.6,13,12,1.6)
  cyl(root,purple,0,0,q*6.65,6.3,1.6)
  cyl(root,light,0,0,q*7.34,2.5,.12)
 }
 cyl(hinge,gold,0,0,0,4,12)
 // Folding gearmotor drives the hinge sector in the plane of the centre beam.
 const drive=group(root,-17,0,0)
 cylinderMotor(drive,0,0,-2.8,5.4,8.6,'z')
 box(drive,gray,0,-9,0,13,6,9)
 cyl(drive,light,0,0,2.7,1.75,3)
 const pinion=group(drive,0,0,4.78)
 function spur(g,r,n){
  cyl(g,gold,0,0,0,r-.39,1.55)
  for(let i=0;i<n;i++){
   const a=i*2*pi/n
   box(g,gold,r*Math.cos(a),r*Math.sin(a),0,.97,.72,1.55).rotation.z=a
  }
  cyl(g,dark,0,0,.78,1.9,.4)
 }
 function cylinderMotor(g,x,y,z,r,length,axis){
  cyl(g,dark,x,y,z,r,length,axis)
  for(const q of sg){
   const offset=q*(length*.5-.6)
   cyl(g,q>0?light:purple,x+(axis==='x'?offset:0),y+(axis==='y'?offset:0),z+(axis==='z'?offset:0),r+.17,1,axis)
  }
 }
 spur(pinion,5,10)
 const sector=group(hinge,0,0,4.78)
 spur(sector,12,24)
 // Telescopic mast capstan and guide rollers inside the lower tube.
 cylinderMotor(hinge,0,18,0,3.5,7.2,'z')
 cyl(hinge,gold,0,18,4,3.05,.8)
 const tube=(p,r,col)=>{
  const g=group(p)
  for(const q of sg){
   const trim=p===hinge?13:0
   box(g,col,q*(r-.32),48+trim/2,0,.64,96-trim,2*r)
   const cut=q>0?trim:0
   box(g,col,0,48+cut/2,q*(r-.32),2*r-1.28,96-cut,.64)
  }
  if(p===hinge)box(g,gray,0,7,-1,6.9,14,6)
  box(g,gold,0,92,r+.08,2*r,.95,.16)
  return g
 }
 const mast=tube(hinge,5,gray),mid=tube(mast,4,dark),tip=tube(mid,3,light)
 cylinderMotor(tip,0,100,0,5.45,8,'y')
 cyl(tip,light,0,104,0,3.1,2,'y')
 const yaw=group(tip,0,106,0),head=group(yaw,0,9,0)
 cyl(yaw,purple,0,0,0,5.8,4,'y')
 box(yaw,gray,0,2.5,0,14,1,7)
 for(const q of sg){
  box(yaw,dark,q*6.35,6,0,1.3,8,6)
  cyl(yaw,gold,q*6.35,9,0,3,2.5,'x')
  cyl(yaw,ink,q*7.66,9,0,1.25,.18,'x',6)
 }
 cylinderMotor(yaw,-11.4,9,0,3.85,8,'x')
 box(yaw,gray,-10,3,0,8,2,6)
 cyl(yaw,light,-7,9,0,1.3,4,'x')
 box(head,ink,0,0,-.7,10.5,8,7.7)
 cyl(head,gray,0,0,3.6,3.6,1.1)
 cyl(head,ink,0,0,4.55,3,.8)
 cyl(head,0x448dde,0,0,5,2.4,.18)
 cyl(head,cord,-.68,.6,5.13,.7,.09)
 box(head,cord,3.9,2,3.2,1,.55,.26)
 const ease=t=>{let x=Math.max(0,Math.min(1,t));return x*x*(3-2*x)}
 function pose(t){
  const flip=ease((t-2)/.44)*(1-ease((t-17.06)/.44))
  const extend=ease((t-2.44)/.38)*(1-ease((t-16.68)/.38))
  hinge.rotation.z=(flip-1)*pi/2
  pinion.rotation.z=pi/10-hinge.rotation.z*2.4
  mid.position.y=tip.position.y=extend*77
  const scan=ease((t-2.82)/.45)*(1-ease((t-16.23)/.45))
  yaw.rotation.y=scan*(.52+.68*Math.sin((t-3)*1.45))
  head.rotation.x=scan*(.21+.15*Math.cos(t*2))
  return {flip,extend}
 }
 pose(0)
 return {root,hinge,head,yaw,pose}
}

// Keep the articulated hierarchy off scene. Draw repeated fittings with shared
// instances; put reflection on the batch parent, never on an instance matrix.
export function gameDeck(team,multiDraw=false){
 const root=new T.Group(),model=new T.Group()
 shapes.set(model,new Map())
 const base=buildBase(model),mast=buildCommand(model)
 root.name='Hangar'
 const pads=[]
 for(const row of sg)for(const side of sg){
  const carrier=group(model,75*side,0,75*row)
  carrier.scale.x=side
  const bay=assemble(carrier)
  const platform=group(root)
  platform.name='DroneBay_'+pads.length
  for(let k of sg){
   box(carrier,dark,0,48,k*74.28,127,4,.35)
   box(carrier,team==='red'?0xff4239:0x417aff,0,48,k*74.6,102,2.5,.25)
   for(let x of [-68,68])box(carrier,gray,x,112,k*73,4,134,2.45)
  }
  pads.push({bay,carrier,platform,side,row})
 }
 const buckets=new Map(),geos=new Set(),batches=[]
 const block=new T.BoxGeometry(),round=new T.CylinderGeometry(1,1,1,16)
 const surface=new T.MeshStandardMaterial({name:'AS4',metalness:.29,roughness:.46})
 const domains=new Map([[base.base,1],[mast.root,2]])
 pads.forEach(({carrier},i)=>domains.set(carrier,4<<i))
 model.updateMatrixWorld(true)
 model.traverse(o=>{
  if(!o.isMesh)return
  const g=o.geometry,p=g.parameters
  geos.add(g)
  const reverse=o.matrixWorld.determinant()<0
  let shape=g,key=g.uuid,scale=null
  if(g.type==='BoxGeometry'){
   shape=block;key='box';scale=v(p.width,p.height,p.depth)
  }else if(g.type==='CylinderGeometry'){
   shape=round;key='cyl';scale=v(p.radiusTop,p.height,p.radiusTop)
  }else if(g.type==='TorusGeometry')key='ring'+[p.radius,p.tube,p.arc].join('/')
  else if(g.type==='TubeGeometry'&&p.tubularSegments===648)key='coil'
  else if(g.type==='TubeGeometry')key='wire'+JSON.stringify(p.path.points)+p.radius
  else if(g.type==='ExtrudeGeometry')key='profile'+JSON.stringify(p.shapes.extractPoints(12))+p.options.depth
  key+=reverse?'-':'+'
  if(!buckets.has(key))buckets.set(key,{shape,reverse,items:[]})
  let branch=o
  while(branch.parent!==model)branch=branch.parent
  buckets.get(key).items.push({o,scale,domain:domains.get(branch),slot:-1})
 })
 geos.add(block);geos.add(round)
 const matrix=new T.Matrix4(),mirror=new T.Matrix4().makeScale(-1,1,1)
 // High multiplicity boxes/cylinders stay instanced. Combine the remaining
 // small sets by handedness and index format on multi-draw capable GPUs.
 const fittings=new Map(),packed=[],detailSwaps=[],reduced=new Map()
 function prepareDetail(shape,swap){
  let far=reduced.get(shape)
  if(!far){
   const p=shape.parameters
   if(shape===round)far=new T.CylinderGeometry(1,1,1,8)
   else if(shape.type==='TubeGeometry'){
    // Six samples per spring revolution preserve the windings and both seats.
    far=new T.TubeGeometry(p.path,p.tubularSegments===648?216:16,p.radius,3,p.closed)
   }else if(shape.type==='TorusGeometry')far=new T.TorusGeometry(p.radius,p.tube,4,12,p.arc)
   else return
   reduced.set(shape,far);geos.add(far)
  }
  detailSwaps.push(low=>swap(low?far:shape))
 }
 const fineFittings=[]
 const fine=shape=>shape.type==='TubeGeometry'||shape.type==='TorusGeometry'
 let distant=false,hiddenFittings=false
 function selectDetail(camera,height,driverFar=false){
  if(hiddenFittings!==driverFar){
   for(const obj of fineFittings)obj.visible=!driverFar
   hiddenFittings=driverFar
  }
  const projection=camera.projectionMatrix.elements,m=camera.matrixWorldInverse.elements
  const {x,y,z}=root.position
  const depth=-(m[2]*x+m[6]*(y+.2)+m[10]*z+m[14])-.45
  const low=projection[15]===0&&depth>height*Math.abs(projection[5])*(distant?.0016:.002)
  if(low===distant)return
  distant=low
  for(const swap of detailSwaps)swap(low)
 }
 for(const bucket of buckets.values()){
  const {shape,reverse,items}=bucket
  if(multiDraw&&shape!==block&&shape!==round){
   const key=2*Number(reverse)+Number(!!shape.index)
   if(!fittings.has(key))fittings.set(key,[])
   fittings.get(key).push(bucket)
   continue
  }
  const obj=new T.InstancedMesh(shape,surface,items.length)
  if(fine(shape))fineFittings.push(obj)
  prepareDetail(shape,g=>{obj.geometry=g;obj.boundingBox=null})
  obj.scale.set(reverse?-.001:.001,.001,.001)
  obj.receiveShadow=true;obj.castShadow=shape===block
  if(!shape.boundingSphere)shape.computeBoundingSphere()
  obj.boundingSphere=new T.Sphere(v(),0)
  const reach=shape.boundingSphere.center.length()+shape.boundingSphere.radius
  const mask=items.reduce((bits,item)=>bits|item.domain,0)
  obj.instanceMatrix.setUsage(T.DynamicDrawUsage)
  items.forEach(({o},i)=>obj.setColorAt(i,o.material.color))
  root.add(obj);batches.push({obj,items,reverse,mask,reach})
 }
 const finish=fittings.size?surface.clone():null
 for(const group of fittings.values()){
  const {reverse}=group[0],items=[]
  const obj=new T.BatchedMesh(group.reduce((n,b)=>n+b.items.length,0),
   group.reduce((n,b)=>n+b.shape.attributes.position.count,0),
   group.reduce((n,b)=>n+(b.shape.index?.count??0),0),finish)
  if(group.every(b=>fine(b.shape)))fineFittings.push(obj)
  obj.scale.set(reverse?-.001:.001,.001,.001)
  obj.receiveShadow=true
  obj.sortObjects=false;obj.perObjectFrustumCulled=false
  for(const bucket of group){
   const geometry=obj.addGeometry(bucket.shape)
   prepareDetail(bucket.shape,g=>{
    obj.setGeometryAt(geometry,g)
    obj.boundingBox=null;obj.boundingSphere=null
   })
   for(const item of bucket.items){
    item.slot=obj.addInstance(geometry)
    obj.setColorAt(item.slot,item.o.material.color)
    items.push(item)
   }
  }
  root.add(obj)
  packed.push({obj,items,reverse,mask:items.reduce((bits,item)=>bits|item.domain,0)})
 }
 let lastTravel,lastLock,lastT,lastPan,lastPitch
 const previous=new Float64Array(4*pads.length).fill(NaN)
 function pose(t,states,pan=0,pitch=0){
  const smooth=x=>T.MathUtils.smoothstep(x,0,1)
  const travel=smooth(t/1.8),lock=smooth((t-1.8)/.2)
  let dirty=0
  if(travel!==lastTravel||lock!==lastLock){
   dirty|=1
   base.pose(travel,lock)
   base.base.updateMatrixWorld(true)
   lastLock=lock
  }
  if(t!==lastT||pan!==lastPan||pitch!==lastPitch){
   dirty|=2
   mast.pose(t)
   mast.yaw.rotation.y=-Math.atan2(Math.sin(pan),Math.cos(pan))*smooth((t-2.44)/.38)
   mast.head.rotation.x=-pitch*smooth((t-2.44)/.38)
   mast.root.updateMatrixWorld(true)
   lastT=t;lastPan=pan;lastPitch=pitch
  }
  pads.forEach(({bay,carrier,platform,side,row},i)=>{
   const [drop,grip,guide,reset]=states[i]
   const k=4*i
   if(travel===lastTravel&&drop===previous[k]&&grip===previous[k+1]&&
      guide===previous[k+2]&&reset===previous[k+3])return
   dirty|=4<<i
   previous[k]=drop;previous[k+1]=grip;previous[k+2]=guide;previous[k+3]=reset
   const h=200-drop*1000
   carrier.position.x=side*(75+travel*strokeFor(row))
   bay.setLift(h,reset? h-232.5:0,reset?1:0,grip===1&&h<106.01?1:0,guide)
   bay.setGuides(guide);bay.setClaws(grip)
   carrier.updateMatrixWorld(true)
   platform.position.set((carrier.position.x+side*(h-106)*tan)*.001,h*.001,row*.075)
  })
  lastTravel=travel
  if(!dirty)return
  for(const {obj,items,reverse,mask} of packed){
   if(!(dirty&mask))continue
   for(const {o,domain,slot} of items){
    if(!(dirty&domain))continue
    matrix.copy(o.matrixWorld)
    if(reverse)matrix.premultiply(mirror)
    obj.setMatrixAt(slot,matrix)
    obj.setVisibleAt(slot,o.visible)
   }
   obj.boundingSphere=null;obj.boundingBox=null
  }
  for(const {obj,items,reverse,mask,reach} of batches){
   if(!(dirty&mask))continue
   let i=0
   const data=obj.instanceMatrix.array
   for(const item of items){
    const {o,scale,domain}=item
    // Belt markers can hide and shift other branches' compacted instance slots.
    if(!o.visible){item.slot=-1;continue}
    const slot=i++
    if(!(domain&dirty)&&item.slot===slot)continue
    item.slot=slot
    matrix.copy(o.matrixWorld)
    if(reverse)matrix.premultiply(mirror)
    if(scale)matrix.scale(scale)
    const k=slot*16
    for(let j=0;j<16;j++)data[k+j]=matrix.elements[j]
    // Bound every written pose, including reflections and nonuniform scales.
    // The Frobenius norm bounds stretch without revisiting unchanged instances.
    let norm=0
    for(let j=k;j<k+12;j++)norm+=data[j]*data[j]
    const x=data[k+12],y=data[k+13],z=data[k+14]
    obj.boundingSphere.radius=Math.max(obj.boundingSphere.radius,Math.sqrt(x*x+y*y+z*z)+reach*Math.sqrt(norm))
   }
   obj.count=i;obj.instanceMatrix.needsUpdate=true
   obj.boundingBox=null
  }
 }
 pose(0,pads.map(()=>[.094,1,0,0]))
 return {root,pads,pose,selectDetail,model,dispose(){
  for(const {obj} of batches)obj.dispose()
  for(const {obj} of packed)obj.dispose()
  finish?.dispose()
  surface.dispose()
  for(const g of geos)g.dispose()
 }}
}
