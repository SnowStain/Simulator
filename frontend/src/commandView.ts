import * as THREE from 'three';
import type {Frame,Robot} from './types';

export type StationCamera='hangar'|'wall'|'map'|'deck';
export type HangarGimbal={yaw:number;pitch:number;mode:StationCamera;team?:Robot['team'];side?:number;views?:{yaw:number;pitch:number}[];indicator?:SVGGElement|null;dartCamera?:import('./dartCamera').DartCamera};
export const sideNames=['进攻侧','外场侧','防守侧'] as const;
export function sideAngles(side:number,g?:HangarGimbal){
  const pose=side===(g?.side??0)?g:g?.views?.[side];
  return {pan:(side===1?0:-.55)+(pose?.yaw??0),pitch:pose?.pitch??-.17};
}
export function cycleSide(g:HangarGimbal,step:number){
  const old=g.side??0;
  g.views??=[];
  g.views[old]={yaw:g.yaw,pitch:g.pitch};
  g.side=(old+step+3)%3;
  g.yaw=g.views[g.side]?.yaw??0;
  g.pitch=g.views[g.side]?.pitch??-.17;
  return g.side;
}
export const fleetDown=(r:Robot)=>!!r.drones?.length&&r.drones.every(d=>d.state==='down'||d.state==='disabled'||d.battery_wh<=0);
export const commandChannels=[1,2,3,4] as const;

// All four feeds share the live scene, interpolation, shadow map and drawing buffer.
// Track the interpolated airframe with a stabilized camera. Legacy replays
// have no angular rates and use course over ground for heading.
export class CommandView{
  private eyes=commandChannels.map(()=>new THREE.PerspectiveCamera(78,1,.01,160));
  private lens=new THREE.PerspectiveCamera(78,1,.01,160);
  private deck=new THREE.PerspectiveCamera(52,1,.006,160);
  private deckWide=0;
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
    // Sample before the map masks enemy bodies and before the main view clears the buffer.
    gimbal?.dartCamera?.draw(gl,scene,frame,hangar);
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
    }
    if(!map&&!wall&&mode!=='deck')hide('Gimbal-'+hangar.team+'-'+(gimbal?.side??0));
    try{this.render(gl,scene,frame,hangar,w,h,gimbal,map,wall,dt);}
    finally{for(const obj of hidden)obj.visible=true;}
  }
  private render(gl:THREE.WebGLRenderer,scene:THREE.Scene,frame:Frame,hangar:Robot,w:number,h:number,
    gimbal:HangarGimbal|undefined,map:boolean,wall:boolean,dt:number){
    const height=Math.max(2,h);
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
    const bay=frame.arena.hangars?.[hangar.team];
    if(gimbal?.mode==='deck'&&bay){
      const cam=this.deck;
      const x=bay.x-frame.arena.width/2,z=bay.y-frame.arena.height/2;
      // Leave room above the aircraft for the scoreboard throughout the climb.
      // Ease back in after the aircraft clears the pad, or settles onto it.
      const wide=hangar.drones?.some(d=>d.flight_phase==='launch'||
        (d.state==='docked'&&d.flight_phase==='dispatch'&&(d.phase_until??0)-frame.time<1)||
        d.flight_phase==='align'||(d.flight_phase==='descend'&&d.z>d.dock[2]+.05));
      this.deckWide=THREE.MathUtils.damp(this.deckWide,wide?1:0,wide?4:2.5,dt);
      const scale=Math.max(1,1.3*h/w)*(1+.56*this.deckWide);
      const azimuth=bay.yaw+.32;
      cam.position.set(x+.36*scale*Math.cos(azimuth),bay.z+.18+.42*scale,z+.36*scale*Math.sin(azimuth));
      cam.lookAt(x,bay.z+.166+.175*this.deckWide,z);
      cam.aspect=w/h;
      cam.updateProjectionMatrix();
      gl.render(scene,cam);
      return;
    }
    if(!wall){
      const eye=this.lens,side=gimbal?.side??0;
      // The lens is on the fixed outer edge of each side. Pan and tilt rotate
      // the optical axis without ever orbiting the camera through the housing.
      const mount=bay?bay.yaw+(side-1)*Math.PI/2:(hangar.team==='red'?0:Math.PI);
      const {pan,pitch}=bay?sideAngles(side,gimbal):{pan:gimbal?.yaw??0,pitch:gimbal?.pitch??-.24};
      if(bay){
        eye.position.set(bay.x-frame.arena.width/2+.208*Math.cos(mount),bay.z+.156,
          bay.y-frame.arena.height/2+.208*Math.sin(mount));
      }else{
        eye.position.set(hangar.x-frame.arena.width/2,Math.max(...hangar.drones!.map(d=>d.dock[2]))+hangar.radius,
          hangar.y-frame.arena.height/2);
      }
      gimbal?.indicator?.setAttribute('transform','rotate('+(-pan*180/Math.PI)+' 48 48)');
      eye.rotation.set(pitch,-Math.PI/2-mount-pan,0,'YXZ');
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
        if(!d||d.state!=='flying'||d.battery_wh<=0)continue;
        const body=this.object(scene,d.id);
        if(!body?.visible)continue;
        const i=channel-1,eye=this.eyes[i];
        const speed=Math.hypot(d.vx,d.vy);
        const home=hangar.team==='red'?0:Math.PI;
        const q=body.quaternion;
        const course=d.angular_velocity?Math.atan2(2*(q.x*q.z-q.w*q.y),1-2*(q.y*q.y+q.z*q.z)):
          speed>.7?Math.atan2(d.vy,d.vx):home;
        const prev=this.bearings.get(d.id);
        let yaw=prev??course;
        if(d.angular_velocity||speed>.7){
          // Take the shortest arc through ±π. Ignore hover jitter and rate-limit rebounds.
          const delta=Math.atan2(Math.sin(course-yaw),Math.cos(course-yaw));
          yaw+=THREE.MathUtils.clamp(delta*(1-Math.exp(-3*dt)),-1.4*dt,1.4*dt);
        }
        this.bearings.set(d.id,yaw);
        // The body already follows interpolated physics. A second position
        // filter leaves the lens trailing through obstacles after a rebound.
        eye.position.copy(body.position);
        eye.rotation.set(-.24,-Math.PI/2-yaw,0,'YXZ');
        eye.aspect=width/half;
        eye.updateProjectionMatrix();
        const x=(i%2)*width,y=i<2?half:0;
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
