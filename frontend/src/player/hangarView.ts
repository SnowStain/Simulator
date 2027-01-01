import {MathUtils,Vector3,type Object3D,type PerspectiveCamera} from 'three';
import {createPose,type Clip} from './showMotion';
import type {Handle,partPicker} from './partDrag';
import type {bindHeadSwap} from './headSwap';

export type ViewName='立体'|'正面'|'侧面'|'俯视'|'工位'|'拆盖';
export const views:ViewName[]=['立体','正面','侧面','俯视'];
// All three display bays use metres. Only the available viewport changes the lens.
export const displayScale=2;
const limit=Math.PI/2-.001;

export function createStage(air:boolean,clips:Clip[]=[]){
  const rotation=air?-.43:-2.31;
  const front=Math.PI/2+rotation;
  const pitch=air?.54:.205;
  return {
    rotation,clips,pose:createPose(),yaw:0,pitch,zoom:1,preset:'立体' as ViewName|undefined,
    pick:undefined as ReturnType<typeof partPicker>|undefined,
    hover:undefined as Handle|undefined,
    inspect:()=>{},
    control:(_source:string,_label?:string)=>{},
    swap:undefined as ReturnType<typeof bindHeadSwap>|undefined,
    pulse:0,coverOff:false,
    detail:undefined as {node:Object3D;point:Vector3}|undefined,
    invalidate:()=>{},changed:()=>{},readout:()=>{},
    select(name:ViewName){
      this.pulse++;
      this.preset=name;
      this.coverOff=name==='拆盖';
      if(this.coverOff){this.detail=undefined;this.zoom=1.65;}
      const yaw=this.coverOff?front-Math.PI/2:name==='工位'?front+2.42:name==='立体'?0:name==='侧面'?front+Math.PI/2:front;
      const delta=yaw-this.yaw;
      this.yaw+=Math.atan2(Math.sin(delta),Math.cos(delta));
      this.pitch=this.coverOff?-1.17:name==='工位'?.58:name==='立体'?pitch:name==='俯视'?limit:0;
      if(name==='立体'||name==='工位'){this.detail=undefined;this.zoom=1;}
      this.changed();this.invalidate();
    },
    orbit(dx:number,dy:number,size:number){
      const scale=Math.PI/MathUtils.clamp(size,300,650);
      this.yaw-=dx*scale;
      this.pitch=MathUtils.clamp(this.pitch+dy*scale,-limit,limit);
      if(this.preset){this.preset=undefined;this.changed();}
      this.invalidate();
    },
    magnify(zoom:number){
      this.zoom=MathUtils.clamp(zoom,.7,3);
      this.changed();this.invalidate();
    },
  };
}
export type Stage=ReturnType<typeof createStage>;

// Latitude and longitude move the eye on a sphere. Neither drag axis moves
// the centre, the platform or the joints. Keep a stable up vector at the poles.
export function orbitCamera(camera:PerspectiveCamera,target:Vector3,radius:number,yaw:number,pitch:number){
  camera.position.setFromSphericalCoords(radius,Math.PI/2-pitch,yaw).add(target);
  camera.lookAt(target);
}
