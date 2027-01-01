import * as THREE from 'three';

export const BALANCE_CAD = '/assets/rm27/balance.glb';
export const BALANCE_THREE = '/assets/rm27/balance-three.glb';
export const OMNI_CAD = '/assets/robot-2733-spec2027.glb';
// Chassis-relative simulation yaw. Three's Y rotation has the opposite sign.
export const OMNI_TUNNEL_YAW = THREE.MathUtils.degToRad(-34.70903170169262);
const OMNI_TUNNEL_PITCH = THREE.MathUtils.degToRad(-3);

// Scrubbing and interpolation across the first/last folded snapshot must
// finish slewing at full height. Reverse the same path on the way back.
export function omniTransition(yaw:number,pitch:number,stroke:number,t:number){
  const diff=-OMNI_TUNNEL_YAW-yaw;
  const delta=Math.atan2(Math.sin(diff),Math.cos(diff));
  const align=Math.max(Math.abs(delta)/5.5,Math.abs(pitch)/2.5);
  const elapsed=t*(align+stroke*.8);
  const fraction=align>0?Math.min(1,elapsed/align):1;
  return {yaw:yaw+delta*fraction,pitch:pitch*(1-fraction),fold:Math.max(0,(elapsed-align)/.8)};
}

type XY = [number, number];
const angle = (a:XY,b:XY) => Math.atan2(b[1]-a[1],b[0]-a[0]);
const distance = (a:XY,b:XY) => Math.hypot(b[0]-a[0],b[1]-a[1]);
const turn = ([x,y]:XY,t:number):XY => [x*Math.cos(t)-y*Math.sin(t),x*Math.sin(t)+y*Math.cos(t)];

// Intersect the two pin circles, preserving the assembly side saved in the CAD.
function linkage(origin:THREE.Vector3,first:THREE.Object3D,second:THREE.Object3D,
                 a:XY,b:XY,c:XY,fromEnd=false){
  const r=distance(a,b),s=distance(b,c),ab=angle(a,b),bc=angle(b,c);
  const side=Math.sign(Math.sin(ab-angle(a,c)));
  return (u:XY,w:XY)=>{
    const d=distance(u,w),h=Math.acos(THREE.MathUtils.clamp((d*d+r*r-s*s)/(2*r*d),-1,1));
    const t=angle(u,w)+side*h;
    const v:XY=[u[0]+r*Math.cos(t),u[1]+r*Math.sin(t)];
    first.position.set(origin.x+u[0],origin.y+u[1],origin.z);
    first.rotation.z=t-ab;
    const anchor=fromEnd?w:v;
    second.position.set(origin.x+anchor[0],origin.y+anchor[1],origin.z);
    second.rotation.z=angle(v,w)-bc;
  };
}

export const omniFeedAngle=(rounds:number)=>rounds*(2*Math.PI/9);

// R4P side-feed elbows share the sleeve centreline at z = -133.9 mm.
// End the visible queue inside the two coaxial unions.
const bend=.020,arc=bend*Math.PI/2,lower=.1139-.0887,upper=.1139-.0877;
const ballRadius=.0084,step=2*bend*Math.asin(ballRadius/bend);
export function omniGuide(height:number){
  const straight=height-2*bend,length=lower+2*arc+straight+upper;
  return {length,step,point(s:number,v:THREE.Vector3){
    if(s<lower)return v.set(0,0,-.0887-s);
    s-=lower;
    if(s<arc)return v.set(0,bend*(1-Math.cos(s/bend)),-.1139-bend*Math.sin(s/bend));
    s-=arc;
    if(s<straight)return v.set(0,bend+s,-.1139-bend);
    s-=straight;
    if(s<arc)return v.set(0,height-bend+bend*Math.sin(s/bend),-.1139-bend*Math.cos(s/bend));
    return v.set(0,height,-.1139+s-arc);
  }};
}

function inspectionRounds(asset:THREE.Object3D){
  const guide=omniGuide(asset.getObjectByName('GunPitch')!.position.y);
  const existing=asset.getObjectByName('OmniInspectionRounds');
  const capacity=Math.ceil(guide.length/step);
  const balls=existing instanceof THREE.InstancedMesh?existing:new THREE.InstancedMesh(new THREE.SphereGeometry(ballRadius,16,10),
    new THREE.MeshStandardMaterial({color:0xbaff52,roughness:.52}),capacity);
  balls.name='OmniInspectionRounds';
  // The guide is opaque. Mark just the centres behind it, sharing the
  // physical queue's transforms and leaving every CAD surface intact.
  const markers=balls.children[0] instanceof THREE.InstancedMesh?balls.children[0]:
    new THREE.InstancedMesh(new THREE.SphereGeometry(ballRadius*.42,10,8),new THREE.MeshBasicMaterial({
      color:0xafff00,transparent:true,opacity:.76,depthFunc:THREE.GreaterDepth,depthWrite:false,toneMapped:false,
    }),capacity);
  markers.instanceMatrix=balls.instanceMatrix;
  if(!markers.parent)balls.add(markers);
  // Prepare the instanced material with the rest of the model. An empty
  // batch draws nothing, and the first drag needs no new shader program.
  balls.count=markers.count=0;
  balls.frustumCulled=markers.frustumCulled=false;
  if(!balls.parent)asset.getObjectByName('FoldArm')!.add(balls);
  const p=new THREE.Vector3(),m=new THREE.Matrix4();
  return (turns:number|undefined)=>{
    if(turns===undefined){balls.count=markers.count=0;return;}
    let count=0;
    for(let s=(turns%1)*step;s<guide.length;s+=step){
      balls.setMatrixAt(count++,m.makeTranslation(guide.point(s,p)));
    }
    balls.count=markers.count=count;
    balls.instanceMatrix.needsUpdate=true;
  };
}

export function bindOmniInspection(asset:THREE.Object3D){
  const rotor=asset.getObjectByName('OmniFeedRotor');
  if(!rotor)return;
  const animate=inspectionRounds(asset);
  return (inspect:boolean,firing:boolean,phase:number)=>{
    // One complete revolution for inspection, four rounds in the firing clip.
    const rounds=phase*(inspect?9:firing?4:0);
    rotor.rotation.y=omniFeedAngle(rounds);
    animate(inspect?rounds:undefined);
  };
}

export function bindFoldingOmni(asset:THREE.Object3D):(progress:number)=>void {
  if(asset.getObjectByName('Chassis')?.userData.rm27!=='omni')return ()=>{};
  const get=(name:string)=>{
    const node=asset.getObjectByName(name);
    if(!node)throw new Error('Missing RM27 joint '+name);
    return node;
  };
  const arm=get('FoldArm'),pitch=get('GunPitch'),gun=get('GunPitch_CAD');
  const [motor,crank,drive,carrier,joint,foot]=arm.userData.pins as XY[];
  const height=pitch.position.y;
  const driveOffset:XY=[drive[0],drive[1]-height];
  const pitchLink=linkage(arm.position,get('PitchCrank'),get('PitchCoupler'),motor,crank,drive);
  const antenna=linkage(arm.position,get('AntennaCarrier'),get('AntennaLink'),carrier,joint,foot,true);
  const upper:XY=[0,height],zero:XY=[0,0];
  const a=distance(motor,upper),b=distance(zero,driveOffset),reach=distance(motor,crank)+distance(crank,drive);
  // Tangency of the pitch crank and coupler is the last reachable forward angle.
  const maxRelative=angle(motor,upper)-angle(zero,driveOffset)-Math.acos((reach*reach-a*a-b*b)/(2*a*b));
  const yaw=get('Turret'),input=asset.getObjectByName('OmniYawInput');
  const harness=input?bindOmniHarness(arm,height):undefined;
  const travel=arm.userData.travel;
  return progress=>{
    const fold=-THREE.MathUtils.clamp(progress,0,1)*travel;
    if(fold<0)yaw.rotation.y=-OMNI_TUNNEL_YAW;
    // Two 48-tooth pulleys. Only the output is carried by the turntable.
    if(input)input.rotation.y=yaw.rotation.y;
    arm.rotation.z=fold;
    // Existing controls keep writing the requested world pitch. Compensate at
    // the child mesh so calling this twice at one replay time is idempotent.
    const aim=Math.min(fold<0?-fold/travel*OMNI_TUNNEL_PITCH:pitch.rotation.z,maxRelative+fold);
    gun.rotation.z=aim-pitch.rotation.z-fold;
    harness?.(fold,aim-fold);
    const upperNow=turn(upper,fold),lug=turn(driveOffset,aim);
    pitchLink(turn(motor,fold),[upperNow[0]+lug[0],upperNow[1]+lug[1]]);
    antenna(turn(carrier,fold),foot);
  };
}


// Display harness in mm. The moving runs use the fixed bearing bracket (314),
// both cheeks (324 and 277) and the upper shroud (156).
// Solve the free loop depth for constant length instead of stretching
// either cable when the fold arm rotates relative to the other frames.
function bindOmniHarness(arm:THREE.Object3D,height:number){
  bridgeWiring(arm,true);bridgeWiring(arm,false);
  const segments=36,sides=8,tracks=6;
  const count=(segments+1)*sides*tracks;
  const geometry=new THREE.BufferGeometry();
  const position=new THREE.BufferAttribute(new Float32Array(count*3),3).setUsage(THREE.DynamicDrawUsage);
  const normal=new THREE.BufferAttribute(new Float32Array(count*3),3).setUsage(THREE.DynamicDrawUsage);
  const color=new THREE.BufferAttribute(new Float32Array(count*3),3);
  geometry.setAttribute('position',position);geometry.setAttribute('normal',normal);geometry.setAttribute('color',color);
  const indices:number[]=[];
  const jacket=new THREE.Color(0x20232c),lead=new THREE.Color(0xd66b36),boot=new THREE.Color(0x141521);
  const clamp=new THREE.Color(0xa7a8b2),tag=new THREE.Color(0xe6b55e);
  for(let t=0;t<tracks;t++)for(let j=0;j<=segments;j++){
    const end=Math.min(j,segments-j);
    const tint=end===2?clamp:end<=3?boot:end===5?tag:t%2&&end<12?lead:jacket;
    const start=(t*(segments+1)+j)*sides;
    for(let k=0;k<sides;k++){
      const a=start+k,b=start+(k+1)%sides;
      color.setXYZ(a,tint.r,tint.g,tint.b);
      if(j<segments)indices.push(a,b,a+sides,b,b+sides,a+sides);
    }
  }
  geometry.setIndex(indices);
  const loom=new THREE.Mesh(geometry,new THREE.MeshStandardMaterial({vertexColors:true,roughness:.53,metalness:.17}));
  loom.name='OmniLinkHarness';
  const previous=arm.getObjectByName(loom.name);
  previous?.removeFromParent();
  arm.add(loom);
  const path=Array.from({length:segments+1},()=>new THREE.Vector3());
  const axis=new THREE.Vector3(),u=new THREE.Vector3(),v=new THREE.Vector3();
  const start=new THREE.Vector3(),end=new THREE.Vector3();
  const circle=Array.from({length:sides},(_,k)=>[Math.cos(2*Math.PI*k/sides),Math.sin(2*Math.PI*k/sides)]);
  // Each segment is a fixed fraction of the terminal displacement plus
  // a bend along Z. Only the final depth needs a full path of vectors.
  const along=new Float64Array(segments+1),bend=new Float64Array(segments+1);
  const step=new Float64Array(segments+1),rise=new Float64Array(segments+1);
  for(let j=1;j<=segments;j++){
    const t=j/segments;
    along[j]=t*t*(3-2*t);bend[j]=4*t*(1-t);
    step[j]=along[j]-along[j-1];rise[j]=bend[j]-bend[j-1];
  }
  const planar=new Float64Array(segments+1);
  const pairBoxes=[new THREE.Box3(),new THREE.Box3(),new THREE.Box3()];
  const stride=(segments+1)*sides;
  function pair(first:number,length:number,outward=1){
    const x=end.x-start.x,y=end.y-start.y,z=end.z-start.z,xy=x*x+y*y;
    u.set(-y,x,0).normalize();
    // Both terminals point out from the plate. Short straight boots at
    // the ends and two silver collars keep the bend away from the panel.
    for(let j=1;j<=segments;j++)planar[j]=xy*step[j]*step[j];
    let lo=0,hi=length,depth=0;
    for(let pass=0;pass<14;pass++){
      depth=(lo+hi)/2;
      let sum=0;
      for(let j=1;j<=segments;j++){
        const dz=z*step[j]+outward*depth*rise[j];
        sum+=Math.sqrt(planar[j]+dz*dz);
      }
      if(sum<length)lo=depth;else hi=depth;
    }
    for(let j=0;j<=segments;j++){
      path[j].lerpVectors(start,end,along[j]);
      path[j].z+=outward*depth*bend[j];
    }
    // The two jackets have identical cross-section normals. Write both
    // rings together and keep the bounds of the unchanged pair intact.
    const box=pairBoxes[first/2].makeEmpty(),p=position.array,n=normal.array;
    for(let j=0;j<=segments;j++){
      axis.subVectors(path[Math.min(j+1,segments)],path[Math.max(j-1,0)]).normalize();
      v.crossVectors(axis,u).normalize();
      const d=Math.min(j,segments-j),boot=d===2?.65:d<4?.35:d===5?.18:0;
      const a=3.05+boot,b=2.35+boot,centre=path[j];
      const ax=centre.x-2.65*u.x,ay=centre.y-2.65*u.y;
      const bx=centre.x+3.35*u.x,by=centre.y+3.35*u.y;
      let i=(first*stride+j*sides)*3;
      for(let k=0;k<sides;k++,i+=3){
        const l=i+stride*3,c=circle[k][0],s=circle[k][1];
        const nx=u.x*c+v.x*s,ny=u.y*c+v.y*s,nz=v.z*s;
        n[i]=n[l]=nx;n[i+1]=n[l+1]=ny;n[i+2]=n[l+2]=nz;
        p[i]=(ax+a*nx)*.001;p[i+1]=(ay+a*ny)*.001;p[i+2]=(centre.z+a*nz)*.001;
        p[l]=(bx+b*nx)*.001;p[l+1]=(by+b*ny)*.001;p[l+2]=(centre.z+b*nz)*.001;
      }
    }
    const limit=(first+2)*stride*3,min=box.min,max=box.max;
    for(let i=first*stride*3;i<limit;i+=3){
      min.x=Math.min(min.x,p[i]);min.y=Math.min(min.y,p[i+1]);min.z=Math.min(min.z,p[i+2]);
      max.x=Math.max(max.x,p[i]);max.y=Math.max(max.y,p[i+1]);max.z=Math.max(max.z,p[i+2]);
    }
  }
  let lastFold=NaN,lastHead=NaN;
  return (fold:number,relative:number)=>{
    if(!loom.visible)return;
    if(fold===lastFold&&relative===lastHead)return;
    const base=fold!==lastFold,head=relative!==lastHead;
    lastFold=fold;lastHead=relative;
    if(base){
      start.set(...turn([0,0],-fold),96);
      end.set(-28,41,95);
      pair(0,57);
    }
    if(head){
      start.set(-42,86,94);
      end.set(...turn([-20,16],relative),94);
      end.y+=height*1000;
      pair(2,68);
      start.set(-24,69,-115);
      end.set(...turn([-31,36],relative),-97);
      end.y+=height*1000;
      pair(4,121,-1);
    }
    // Accumulate pending spans if the cable is outside the camera frustum.
    const split=2*(segments+1)*sides*3;
    for(const attr of [position,normal]){
      const prior=attr.updateRanges[0];
      const from=base||prior?.start===0?0:split;
      const to=head||(prior&&prior.start+prior.count>split)?count*3:split;
      attr.clearUpdateRanges();
      attr.addUpdateRange(from,to-from);
    }
    position.needsUpdate=normal.needsUpdate=true;
    const bounds=geometry.boundingBox??=new THREE.Box3();
    bounds.copy(pairBoxes[0]).union(pairBoxes[1]).union(pairBoxes[2]);
    bounds.getBoundingSphere(geometry.boundingSphere??=new THREE.Sphere());
  };
}

// Fixed runs share one geometry per rigid frame. Coordinates are millimetres
// from the lower hinge. The upper run rides on the cross stay (304), the
// lower one stays with the two yaw brackets while the arm sweeps past it.
function bridgeWiring(arm:THREE.Object3D,moving:boolean){
  const parent=moving?arm:arm.parent!;
  const name=moving?'OmniCrossHarness':'OmniBaseHarness';
  if(parent.getObjectByName(name))return;
  const positions:number[]=[],normals:number[]=[],colors:number[]=[],indices:number[]=[];
  const black=0x171923,grey=0x424653,copper=0xcf6031,alloy=0xa5a7b3,gold=0xe7ae52;
  function add(g:THREE.BufferGeometry,tint:number){
    const rgb=new THREE.Color(tint),base=positions.length/3;
    for(const n of g.attributes.position.array)positions.push(n*.001);
    for(const n of g.attributes.normal.array)normals.push(n);
    for(let i=0;i<g.attributes.position.count;i++)colors.push(rgb.r,rgb.g,rgb.b);
    for(const index of g.index!.array)indices.push(base+index);
  }
  type Point=[number,number,number];
  function wire(points:Point[],r:number,tint:number){
    const path=new THREE.CatmullRomCurve3(points.map(p=>new THREE.Vector3(...p)));
    add(new THREE.TubeGeometry(path,36,r,8,false),tint);
  }
  function block(x:number,y:number,z:number,w:number,h:number,d:number,tint:number){
    add(new THREE.BoxGeometry(w,h,d).translate(x,y,z),tint);
  }
  function ferrule(x:number,y:number,z:number,r:number,d:number,tint:number){
    add(new THREE.CylinderGeometry(r,r,d,12).rotateX(Math.PI/2).translate(x,y,z),tint);
  }
  if(moving){
    // Three conductors from the feed cheek to the actuator side.
    for(const [dy,r,tint] of [[0,3.8,black],[6.5,2.25,copper],[-6.5,2.35,grey]]){
      wire([[32,72+dy,-111],[33,72+dy,-87],[36,65+dy,-57],[36,65+dy,-22],
        [36,65+dy,0],[34,65+dy,33],[22,67+dy,57],[21,67+dy,78]],r,tint);
    }
    for(const [x,y,z] of [[36,65,-57],[34,65,33]]){
      block(x,y,z,10,21,5,black);
      block(x+5,y,z,1.6,20,4,alloy);
      block(x-3,(y+80)/2,z,5,80-y,5,grey);
      block(x-2,80,z,8,3,6,grey);
      block(x-2,79,z,9,1.6,4,alloy);
    }
    for(const [y,z] of [[72,-114],[67,71]]){
      block(z<0?32:21,y,z,12,22,13,grey);
      block(z<0?32:21,y,z,12.5,23,3,gold);
    }
    // Return along the back of the thin cheek to the upper service loop.
    wire([[-24,69,-107],[-24,66,-103],[-16,55,-102],[4,53,-102],[18,59,-102],[21,66,-103]],2.8,black);
    // Motor board lead and the lower strain relief on the drive side.
    wire([[19,68,69],[18,58,61],[16,46,48],[1,37,44],[-17,35,43],[-32,42,46],[-36,54,51]],2.9,black);
    for(const [x,y,z] of [[-28,41,95],[-42,86,94],[-24,69,-115]]){
      ferrule(x,y,z,7,5,grey);
      ferrule(x,y,z+Math.sign(z)*2,6.5,2,alloy);
    }
  }else{
    // A separate slack return on the stationary frame clears the yaw bearing.
    for(const [dy,r,tint] of [[0,3.6,black],[6,2.1,copper],[-6,2.1,grey]]){
      wire([[32,-48+dy,-92],[32,-48+dy,-75],[38,-50+dy,-58],[46,-58+dy,-27],
        [47,-59+dy,0],[42,-54+dy,33],[32,-45+dy,51],[28,-43+dy,59],[28,-43+dy,76]],r,tint);
    }
    for(const [x,y,z] of [[38,-57,-58],[42,-60,33]]){
      block(x,y,z,10,20,5,black);
      block(x+5,y,z,1.6,18,4,alloy);
    }
    for(const [x,z] of [[32,-86],[28,68]]){
      block(x,x===32?-48:-43,z,13,22,z<0?21:19,grey);
      block(x,x===32?-48:-43,z-Math.sign(z)*10,11,19,5,black);
      block(x,x===32?-48:-43,z,13.5,23,3,gold);
    }
    ferrule(0,0,96,7,5,grey);
    ferrule(0,0,96,6.5,2,alloy);
  }
  const g=new THREE.BufferGeometry();
  for(const [key,data] of [['position',positions],['normal',normals],['color',colors]] as const)
    g.setAttribute(key,new THREE.Float32BufferAttribute(data,3));
  g.setIndex(indices);
  const mesh=new THREE.Mesh(g,new THREE.MeshStandardMaterial({vertexColors:true,roughness:.53,metalness:.17}));
  mesh.name=name;
  if(!moving)mesh.position.copy(arm.position);
  parent.add(mesh);
}
