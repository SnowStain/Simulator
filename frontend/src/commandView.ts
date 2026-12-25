import * as THREE from 'three';
import type {Frame,Robot} from './types';

// The HUD reserves identical strips above and below the rendered field.
export const commandStrip=42;
export type StationCamera='hangar'|'wall'|'map';
export type HangarGimbal={yaw:number;pitch:number;mode:StationCamera;indicator?:SVGGElement|null};
export const fleetDown=(r:Robot)=>!!r.drones?.length&&r.drones.every(d=>d.state==='down'||d.state==='disabled'||d.battery_wh<=0);
export const commandChannels=[1,2,3,4] as const;

// All four feeds share the live scene, interpolation, shadow map and drawing buffer.
// The physics quaternion supplies tilt only. Stabilize yaw along the flight path,
// holding the last bearing during hover and looking across the field at launch.
export class CommandView{
  private eyes=commandChannels.map(()=>new THREE.PerspectiveCamera(78,1,.035,160));
  private lens=new THREE.PerspectiveCamera(78,1,.035,160);
  private bearings=new Map<string,number>();
  private last=0;
  private objects=new Map<string,THREE.Object3D>();
  private object(scene:THREE.Scene,name:string){
    const current=this.objects.get(name);
    if(current?.parent)return current;
    const object=scene.getObjectByName(name);
    if(object)this.objects.set(name,object);
    return object;
  }
  private top=new THREE.OrthographicCamera(-1,1,1,-1,.1,160);

  draw(gl:THREE.WebGLRenderer,scene:THREE.Scene,frame:Frame,hangar:Robot,w:number,h:number,gimbal?:HangarGimbal){
    const now=performance.now(),dt=Math.min(.05,(now-this.last)/1000);
    this.last=now;
    const mode=gimbal?.mode??'hangar';
    const map=mode==='map',wall=mode==='wall'&&!fleetDown(hangar);
    const hidden:THREE.Object3D[]=[];
    const hide=(id:string)=>{
      const obj=this.object(scene,id);
      if(obj?.visible){obj.visible=false;hidden.push(obj);}
    };
    if(map){
      hide('command-effects');
      for(const r of frame.robots)if(r.team!==hangar.team){
        hide('robot:'+r.id);
        r.drones?.forEach(d=>hide(d.id));
      }
    }else if(!wall)hide('robot:'+hangar.id);
    try{this.render(gl,scene,frame,hangar,w,h,gimbal,map,wall,dt);}
    finally{for(const obj of hidden)obj.visible=true;}
  }
  private render(gl:THREE.WebGLRenderer,scene:THREE.Scene,frame:Frame,hangar:Robot,w:number,h:number,
    gimbal:HangarGimbal|undefined,map:boolean,wall:boolean,dt:number){
    const height=Math.max(2,h-commandStrip*2);
    if(map){
      const scale=Math.min(w/frame.arena.width,height/frame.arena.height);
      const cam=this.top;
      cam.left=-w/2/scale;cam.right=-cam.left;
      cam.top=h/2/scale;cam.bottom=-cam.top;
      cam.position.set(0,32,0);
      cam.up.set(0,0,-1);
      cam.lookAt(0,0,0);
      cam.updateProjectionMatrix();
      gl.render(scene,cam);
      return;
    }
    if(!wall){
      const eye=this.lens;
      // The hand already integrated the mouse deltas. A second rate limiter
      // here queued up turns that continued after the pointer stopped.
      const pan=gimbal?.yaw??0,pitch=gimbal?.pitch??-.24;
      const roof=Math.max(...hangar.drones!.map(d=>d.dock[2]));
      // Clip the attached gantry upright inside the platform footprint.
      eye.near=2*hangar.radius;
      eye.position.set(hangar.x-frame.arena.width/2,roof+hangar.radius,hangar.y-frame.arena.height/2);
      gimbal?.indicator?.setAttribute('transform','rotate('+(-pan*180/Math.PI)+' 48 48)');
      const yaw=(hangar.team==='red'?0:Math.PI)+pan;
      eye.rotation.set(pitch,-Math.PI/2-yaw,0,'YXZ');
      eye.aspect=w/h;
      eye.updateProjectionMatrix();
      gl.render(scene,eye);
      return;
    }
    const width=w/2,half=height/2;
    gl.clear();
    gl.setScissorTest(true);
    // All four lenses see one physics instant. Update world matrices once.
    const auto=scene.matrixWorldAutoUpdate;
    try{
      if(auto)scene.updateMatrixWorld();
      scene.matrixWorldAutoUpdate=false;
      for(const channel of commandChannels){
        const d=hangar.drones?.find(item=>item.index===channel);
        if(!d||d.state==='disabled'||d.state==='down'||d.battery_wh<=0)continue;
        const body=this.object(scene,d.id);
        if(!body?.visible)continue;
        const i=channel-1,eye=this.eyes[i];
        const speed=Math.hypot(d.vx,d.vy);
        const home=hangar.team==='red'?0:Math.PI;
        const course=speed>.7?Math.atan2(d.vy,d.vx):home;
        const prev=this.bearings.get(d.id);
        let yaw=prev??course;
        if(d.state==='docked')yaw=home;
        else if(speed>.7){
          // Take the shortest arc through ±π. Ignore hover jitter and rate-limit rebounds.
          const delta=Math.atan2(Math.sin(course-yaw),Math.cos(course-yaw));
          yaw+=THREE.MathUtils.clamp(delta*(1-Math.exp(-3*dt)),-1.4*dt,1.4*dt);
        }
        this.bearings.set(d.id,yaw);
        if(prev===undefined||eye.position.distanceToSquared(body.position)>1)eye.position.copy(body.position);
        else eye.position.lerp(body.position,1-Math.exp(-20*dt));
        eye.rotation.set(-.24,-Math.PI/2-yaw,0,'YXZ');
        eye.aspect=width/half;
        eye.updateProjectionMatrix();
        const x=(i%2)*width,y=commandStrip+(i<2?half:0);
        gl.setViewport(x,y,width,half);
        gl.setScissor(x,y,width,half);
        body.visible=false;
        try{gl.render(scene,eye);}finally{body.visible=true;}
      }
    }finally{
      scene.matrixWorldAutoUpdate=auto;
      gl.setScissorTest(false);
      gl.setViewport(0,0,w,h);
      gl.setScissor(0,0,w,h);
    }
  }
}
