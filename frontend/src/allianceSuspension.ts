import type {Object3D} from 'three';

// Millimetres in the Alliance 省赛 最大‘ configuration. The rod ends are
// POS5 centres, the guide runs parallel to the upper arm at Y = -10.25.
export function screwPose(theta:number,nut:Object3D,rod:Object3D,units:number){
  const c=Math.cos(theta),s=Math.sin(theta);
  const u=5*c-75*s,v=-5*s-75*c;
  const x=u+Math.sqrt(Math.max(0,80**2-(v+10.25)**2));
  nut.position.x=(x-130.0186971)*units;
  rod.rotation.z=Math.atan2(x*s-10.25*c+75,x*c+10.25*s-5)+.358531484526;
}

// The provincial skin shares the national omni physics. Recover each pod's
// motion from the displayed chassis pose and the live parallelogram reach.
export function bindProvincialDrive(asset:Object3D){
  if(!asset.getObjectByName('ProvincialSteer0'))return;
  const pods=[0,1,2,3].map(i=>{
    const steer=asset.getObjectByName('ProvincialSteer'+i)!;
    const fork=steer.parent!,shoulder=fork.parent!;
    const mount=steer.getObjectByName('WheelBase'+i)!;
    const wheel=mount.getObjectByName('Wheel_'+i)!;
    // Use the transformed X axis. Euler Y folds back beyond 90 degrees.
    const {y,w}=shoulder.quaternion;
    const c=1-2*y*y,s=-2*w*y;
    return {steer,fork,shoulder,wheel,c,s,zero:Math.atan2(s,c)-mount.rotation.y,
      x:0,z:0,angle:0};
  });
  let lastX=0,lastZ=0,lastHeading=0,ready=false;
  return (x:number,z:number,heading:number,dt:number,reset=false,manual?:number,roll?:number)=>{
    const dx=x-lastX,dz=z-lastZ;
    const turn=Math.atan2(Math.sin(heading-lastHeading),Math.cos(heading-lastHeading));
    const skip=!ready||reset||Math.hypot(dx,dz)>=1;
    const mid=heading-turn/2,c=Math.cos(mid),s=Math.sin(mid);
    const forward=c*dx+s*dz,side=c*dz-s*dx;
    const a=Math.cos(turn/2),b=Math.sin(turn/2);
    // Same visual steering speed as the gallery's 5 rad/s swerve drive.
    const limit=5*Math.min(.1,Math.max(0,dt));
    for(const p of pods){
      const reach=p.fork.position.x+p.steer.position.x;
      const px=p.shoulder.position.x+p.c*reach-p.s*p.steer.position.z;
      const pz=p.shoulder.position.z+p.s*reach+p.c*p.steer.position.z;
      const u=forward+a*(px-p.x)-b*(pz+p.z);
      const v=side+a*(pz-p.z)+b*(px+p.x);
      p.x=px;p.z=pz;
      if(reset){p.angle=0;p.wheel.rotation.z=0;}
      if(manual!==undefined)p.angle=manual;
      else if(!skip&&Math.hypot(u,v)>.000001){
        // Reverse the tyre instead of swinging the fork by half a turn.
        const along=u*Math.cos(p.angle)+v*Math.sin(p.angle);
        const across=v*Math.cos(p.angle)-u*Math.sin(p.angle);
        const delta=Math.atan2(along<0?-across:across,Math.abs(along));
        p.angle+=Math.max(-limit,Math.min(limit,delta));
        p.wheel.rotation.z-=(u*Math.cos(p.angle)+v*Math.sin(p.angle))/.055;
      }
      if(roll!==undefined)p.wheel.rotation.z=-roll;
      p.steer.rotation.y=p.zero-p.angle;
    }
    lastX=x;lastZ=z;lastHeading=heading;ready=true;
  };
}
