import * as THREE from 'three';
import {coreGeometry} from './techCoreGeometry';
import {terrainHeight} from './terrain';
import {LED_COLORS} from './teamMaterials';
import type {Arena,Frame,TeamId} from './types';

type Datum = NonNullable<Arena['assembly_frames']>[TeamId];
type CoreFrame = Pick<Frame,'arena'|'assemblies'|'time'>;
interface Progress {
  inserted:number; lifted?:number; flipped?:number; rotation:number;
  target_rotation:number; confirmed?:boolean; step_times?:(number|null)[];
}
interface Assembly extends Progress {
  stage:string; core_spacing_m?:number; current_pose:number[]; pose:number[]; difficulty:number; attempt:number;
  core_units:number; repeat_cooldown_s:number; second?:Progress; started:number;
}
const rad=Math.PI/180, {clamp,lerp}=THREE.MathUtils;
const dark=new THREE.Color(0x202632), white=new THREE.Color(0xf7fbff), green=new THREE.Color(0x2dff71);
const tint={red:new THREE.Color(LED_COLORS.red),blue:new THREE.Color(LED_COLORS.blue)};
const blank:Progress={inserted:0,rotation:0,target_rotation:0};
const tick=(degrees:number)=>clamp(Math.round(degrees/5)+18,0,36);
const interpolate=(a:number|undefined,b:number|undefined,t:number)=>lerp(a??0,b??0,t);
const v=()=>new THREE.Vector3();

// Draw all of a head's local light spill in one pass. The opaque diffusers
// still occlude correctly when the gripper or another head crosses the dial.
type LampRig=Pick<ReturnType<typeof coreGeometry>,'head'|'lamps'|'mark'>;
function halo(rig:LampRig){
  const positions:number[]=[],sizes:number[]=[];
  const {strip,ends}=rig.lamps;
  const p=strip.geometry.getAttribute('position');
  const box=new THREE.Box3(),point=v();
  let start=0;
  for(const end of ends){
    box.makeEmpty();
    for(let j=start;j<end;j++)box.expandByPoint(point.fromBufferAttribute(p,j));
    box.getCenter(point);
    positions.push(box.max.x+.001,point.y,point.z);sizes.push(.069);
    start=end;
  }
  for(const sign of [-1,1])for(let i=-2;i<=2;i++){
    positions.push(.044,-.047+i*.027,sign*.0995);sizes.push(.104);
  }
  const g=new THREE.BufferGeometry(),colors=new THREE.Float32BufferAttribute(new Float32Array(positions.length),3);
  g.setAttribute('position',new THREE.Float32BufferAttribute(positions,3));
  g.setAttribute('diameter',new THREE.Float32BufferAttribute(sizes,1));
  g.setAttribute('color',colors);
  const mat=new THREE.PointsMaterial({transparent:true,vertexColors:true,depthWrite:false,
    blending:THREE.AdditiveBlending,toneMapped:false});
  mat.onBeforeCompile=shader=>{
    shader.vertexShader='attribute float diameter;\n'+shader.vertexShader.replace('#include <logdepthbuf_vertex>',
      'gl_PointSize *= diameter * projectionMatrix[1][1];\n#include <logdepthbuf_vertex>');
    shader.fragmentShader=shader.fragmentShader.replace('#include <opaque_fragment>',
      'diffuseColor.a *= .42 * pow(max(0.,1.-length(2.*gl_PointCoord-1.)),3.);\n#include <opaque_fragment>');
  };
  const points=new THREE.Points(g,mat);points.raycast=()=>{};rig.head.add(points);
  return {paint(i:number,color:THREE.Color){
    const on=color!==dark;
    colors.setXYZ(i,on?color.r:0,on?color.g:0,on?color.b:0);colors.needsUpdate=true;
  },dispose(){points.removeFromParent();g.dispose();mat.dispose();}};
}
export function lightControl(rig:LampRig) {
  const spill=halo(rig);
  const {strip,windows,ends}=rig.lamps;
  const dial=strip.geometry.getAttribute('color'),sides=windows.geometry.getAttribute('color');
  const mark=rig.mark.geometry.getAttribute('color');
  const colors=new Array<THREE.Color>(37);
  let sideColor:THREE.Color|undefined,markColor:THREE.Color|undefined;
  const paint=(attr:THREE.BufferAttribute|THREE.InterleavedBufferAttribute,color:THREE.Color,from=0,to=attr.count)=>{
    for(let k=from;k<to;k++)attr.setXYZ(k,color.r,color.g,color.b);
    attr.needsUpdate=true;
  };
  // Table 5-13. Use the simulation clock, including in paused games and replay seeks.
  function update(team:TeamId,a:Pick<Assembly,'stage'|'repeat_cooldown_s'>,c:Progress,time:number,rotation:number) {
    const color=tint[team], slow=time%1<.5, fast=(time*3)%1<.5;
    const ready=a.stage==='inserting', moving=a.stage==='moving'||a.stage==='unloading';
    // A confirmed side of a pair stays green until the referee starts recovery.
    const recovery=a.stage==='complete'&&a.repeat_cooldown_s>0;
    const seated=c.step_times?.[0]!=null||c.inserted>=.1-1e-8;
    const lifted=c.step_times?.[1]!=null||(c.lifted??0)>=.1-1e-8,flipped=(c.flipped??0)>=90-1e-8;
    // As in nextCoreStep, Q is already active at its starting angle of zero.
    const locked=c.step_times?.[3]!=null,turning=ready&&flipped;
    const lamp=(high:boolean)=> (recovery?fast:!ready||flipped||(high?fast:slow)) ? color : dark;
    const side=lamp(lifted),pin=lamp(seated);
    if(side!==sideColor){
      paint(sides,side);sideColor=side;
      for(let i=37;i<47;i++)spill.paint(i,side);
    }
    if(pin!==markColor){paint(mark,pin);markColor=pin;}
    const sweep=Math.floor(time*26)%37, target=tick(c.target_rotation), current=tick(rotation);
    for(let i=0;i<37;i++) {
      let light=dark;
      if(recovery)light=fast?white:dark;
      else if(moving)light=(sweep-i+37)%37<5?white:dark;
      else if(turning) {
        if(i===target)light=locked?green:color;
        else if(i===current&&!locked)light=white;
      } else if(ready&&slow)light=white;
      if(colors[i]!==light) {
        colors[i]=light;
        spill.paint(i,light);
        paint(dial,light,i===0?0:ends[i-1],ends[i]);
      }
    }
  }
  return {update,dispose:spill.dispose};
}

// Two-link inverse kinematics with the shoulder on the pedestal, and a wrist
// attached to the rear flange. The link proportions reproduce figure 5-6.
// This is the field mechanism only; it never writes robot joints or contacts.
function mount(rig:ReturnType<typeof coreGeometry>) {
  const {foot,head,upper,lower}=rig;
  const shoulder=v(),wrist=v(),elbow=v(),dir=v(),pole=v(),normal=v(),axis=v(),side=v();
  const outward=v(),radial=v(),tangent=v();
  const basis=new THREE.Matrix4(), length1=.625,length2=.580;
  function link(group:THREE.Group,start:THREE.Vector3,end:THREE.Vector3,length:number) {
    axis.subVectors(end,start);
    group.scale.y=axis.length()/length;
    axis.normalize();
    side.crossVectors(axis,normal);
    group.quaternion.setFromRotationMatrix(basis.makeBasis(side,axis,normal));
    group.position.copy(start);
  }
  return (owner:TeamId,datum:Datum,borrowed:boolean)=>{
    const [yx,yy]=datum.y_axis;
    // RMUC2027_V1.0.0.stp 1751944 / 1751931. Apply the instance transforms
    // and the field datum to the turntable centre (-100,-470.8,84) mm.
    // Keep the measured offsets. Only the moving face is driven by E.
    if(owner==='red')foot.position.set(.2998061,.8581944,-.8259008);
    else foot.position.set(-.2955778,.8581944,.8301434);
    foot.rotation.y=-Math.atan2(datum.x_axis[1],datum.x_axis[0]);
    shoulder.copy(foot.position); shoulder.y+=.202;
    wrist.set(-.136,0,0).applyQuaternion(head.quaternion).add(head.position);
    dir.subVectors(wrist,shoulder);
    const d=Math.max(1e-6,dir.length());
    dir.divideScalar(d);
    pole.set(yx,1,yy);
    pole.addScaledVector(dir,-pole.dot(dir));
    if(pole.lengthSq()<1e-6)pole.set(yy,0,-yx);
    pole.normalize();
    const along=clamp((length1**2-length2**2+d*d)/(2*d),0,length1);
    const radius=Math.sqrt(Math.max(0,length1**2-along**2));
    elbow.copy(shoulder).addScaledVector(dir,along);
    // Intersect the elbow circle with the back of the wrist. An unconstrained
    // upright pole puts the forearm through the slot on near-vertical poses.
    outward.set(1,0,0).applyQuaternion(head.quaternion);
    const dot=outward.dot(dir);
    radial.copy(outward).addScaledVector(dir,-dot);
    const span=radial.length()*radius;
    if(span>1e-7) {
      radial.normalize();
      const limit=clamp((d-along)*dot/span,-1,1);
      // The physical elbow has one bending direction. Switching to the other
      // intersection as the face crosses vertical flips the entire linkage.
      tangent.crossVectors(radial,dir);
      const bend=Math.min(pole.dot(radial),limit);
      const sign=borrowed&&tangent.dot(pole)<0?-1:1;
      pole.copy(radial).multiplyScalar(bend).addScaledVector(tangent,sign*Math.sqrt(Math.max(0,1-bend*bend)));
    }
    elbow.addScaledVector(pole,radius);
    normal.crossVectors(dir,pole).normalize();
    link(upper,shoulder,elbow,length1);
    link(lower,elbow,wrist,length2);
  };
}

export function createTechCore(owner:TeamId) {
  const rig=coreGeometry(), {root,head,q,p,slide,unit}=rig;
  const opposite=owner==='red'?'blue':'red';
  root.name='TechCore2027-'+owner;
  const orient=new THREE.Euler(0,0,0,'YZX'), home=new THREE.Quaternion();
  const offset=v(),rest=v(),pose=new Array<number>(6);
  const down=new THREE.Quaternion(),eject=new THREE.Quaternion(),normal=v(),vertical=v().set(0,-1,0);
  const ease=(x:number)=>{const t=clamp(x,0,1);return t*t*(3-2*t);};
  const poseMount=mount(rig),lamps=lightControl(rig);
  let recovered:Progress|undefined, recoveryStart=0, recoveryAttempt=0;

  function entry(arena:Arena,datum:Datum,values:number[],deltaY:number,point:THREE.Vector3,rotation:THREE.Quaternion,paired=false) {
    const [x,y,z,theta,phi,alpha]=values,[ox,oy]=datum.origin,[xx,xy]=datum.x_axis,[yx,yy]=datum.y_axis;
    const floor=Math.min(oy,arena.height-oy)*Math.tan(arena.floor_slope_deg!*rad);
    point.set(ox+xx*x+yx*(y+deltaY)-arena.width/2,floor+datum.z0_m+z,oy+xy*x+yy*(y+deltaY)-arena.height/2);
    // Looking from +X toward E, screen right is -Y in either alliance frame.
    // Only the paired mounting changes. P, Q and both requested Q angles
    // remain local to their own right-handed heads. Do not reflect the mesh.
    const right=paired&&deltaY<0;
    const yaw=paired?(right?1:-1)*Math.abs(theta):theta;
    const roll=right?-alpha:alpha;
    rotation.setFromEuler(orient.set(roll*rad,-Math.atan2(xy,xx)-yaw*rad,(90-phi)*rad,'YZX'));
  }

  function update(f:CoreFrame,previous:CoreFrame|null,alpha:number) {
    const {arena,assemblies}=f,frames=arena.assembly_frames;
    if(!frames||arena.floor_slope_deg==null||!assemblies?.[owner]){root.visible=false;return;}
    root.visible=true;
    const other:Assembly=assemblies[opposite],own:Assembly=assemblies[owner];
    // Level 4 always renders both physical heads. The accepted assembly_core
    // controls the gripper, not which occupied socket is visible.
    const active=own.stage==='moving'||own.stage==='inserting'||own.stage==='unloading';
    const borrowed=!active&&other?.difficulty===4&&other.stage!=='idle'&&other.stage!=='unloading'&&
      (other.stage!=='complete'||other.repeat_cooldown_s>0);
    const team=borrowed?opposite:owner, a=borrowed?other:own;
    const datum=frames[team],initial=datum.initial_pose;
    const last:Assembly|undefined=previous?.assemblies[team];
    const old=last&&last.attempt===a.attempt&&last.difficulty===a.difficulty?last:a;
    const t=clamp(alpha,0,1);
    const time=previous&&old!==a?lerp(previous.time,f.time,t):f.time;
    let distance=0,total=0;
    for(let i=0;i<6;i++){
      pose[i]=lerp(old.current_pose[i],a.current_pose[i],t);
      // Same linear / angular rates as Engine::arm_goals. This fraction also
      // holds the borrowed arm still when the core path is blocked.
      const speed=i<3?.25:90;
      distance=Math.max(distance,Math.abs(pose[i]-initial[i])/speed);
      total=Math.max(total,Math.abs(a.pose[i]-initial[i])/speed);
    }
    const travel=total>0?clamp(distance/total,0,1):0;
    const returning=a.stage==='complete'||a.stage==='failed';
    const success=a.stage==='complete'&&a.repeat_cooldown_s>0;
    // A single simulation clock drives workshop controls, lighting, replay and
    // the robot's .85 s release. Completion has already credited the team.
    const elapsed=success?5-lerp(old.stage==='complete'?old.repeat_cooldown_s:5,a.repeat_cooldown_s,t):0;
    if(borrowed){
      entry(arena,frames[owner],frames[owner].initial_pose,0,rest,home);
      entry(arena,datum,a.pose,-(a.core_spacing_m??.35),head.position,head.quaternion,true);
      head.position.lerp(rest,1-travel);
      head.quaternion.slerp(home,1-travel);
    }else entry(arena,datum,pose,0,head.position,head.quaternion,a.difficulty===4);
    // The frame gives E at the free end of the pin, not the shell centre.
    head.position.sub(offset.set(.169,-.208,0).applyQuaternion(head.quaternion));
    // The recovery event clears second and the inventory in one packet. Keep
    // only the last mechanical pose while the empty socket travels home.
    if(!borrowed||a.stage!=='failed'||travel===0||!previous||previous.time>f.time||
       recoveryAttempt!==a.attempt||recoveryStart!==a.started)recovered=undefined;
    if(borrowed&&a.stage==='failed'&&a.core_units===0&&old.second&&!a.second){
      recovered=old.second;
      recoveryStart=a.started;
      recoveryAttempt=a.attempt;
    }
    const c=borrowed?a.second??recovered??blank:a, before=borrowed?old.second??recovered??blank:old;
    const depth=clamp(interpolate(before.inserted,c.inserted,t),0,.1);
    let lift=clamp(interpolate(before.lifted,c.lifted,t),0,.1);
    let flip=clamp(interpolate(before.flipped,c.flipped,t),0,90);
    let angle=clamp(interpolate(before.rotation,c.rotation,t),-90,90);
    let falling=false,fall=0;
    if(success){
      // The wrist clears first. Return only the actuators that actually
      // moved. L1/L2 do not acquire a fictitious 90 degree flip.
      const rewind=1-ease((elapsed-.85)/.75);
      angle*=rewind;flip*=rewind;lift*=rewind;
      // Rotate the housing about its mount, leaving the foot on the deck.
      // As the outlet turns down, keep the same local bore and shell; after
      // release the unit slides off the pin and falls under gravity.
      const tip=ease((elapsed-1.6)/1.1)*(1-ease((elapsed-3.15)/.65));
      normal.set(1,0,0).applyQuaternion(head.quaternion);
      down.setFromUnitVectors(normal,vertical);
      eject.copy(down).multiply(head.quaternion);
      head.quaternion.slerp(eject,tip);
      if(elapsed>=2.7&&elapsed<3.15){
        const origin=offset.set(.169-depth,-.208,0).applyQuaternion(head.quaternion).add(head.position);
        const floor=terrainHeight(arena,origin.x+arena.width/2,origin.z+arena.height/2);
        const travel=Math.max(0,origin.y-floor-.15);
        fall=.5*9.81*(elapsed-2.7)**2;
        falling=fall<=travel;
      }
    }else if(returning&&a.core_units===0){
      // Return through the same mechanical stops in reverse. The simulator
      // controls the total travel and when the unit leaves the fixture.
      const slideStroke=lift/.1,hingeStroke=flip/90;
      const remaining=travel*(slideStroke+hingeStroke+Math.abs(angle)/90);
      angle=Math.sign(angle)*90*Math.max(0,remaining-slideStroke-hingeStroke);
      flip=90*clamp(remaining-slideStroke,0,hingeStroke);
      lift=.1*Math.min(remaining,slideStroke);
    }
    // Local Z is horizontal P. The Q bearing is 15 mm above P. At full
    // lift and flip, the MARK plane is exactly 69-15 = 54 mm above Q.
    slide.position.y=-.208+lift;
    p.rotation.z=flip*rad;
    q.rotation.x=angle*rad;
    unit.position.x=.169-depth+(falling?fall:0);
    const retained=success?(elapsed<2.7||falling):a.core_units>0;
    unit.visible=retained && c.inserted>0 && (!borrowed||!!a.second);
    poseMount(owner,frames[owner],borrowed);
    lamps.update(borrowed&&returning&&travel===0?owner:team,a,c,time,angle);
  }
  return {...rig,update,dispose(){lamps.dispose();rig.dispose();}};
}
