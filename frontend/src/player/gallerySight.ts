import {Vector3,type Object3D} from 'three';
import {plateSight} from '../aiming';
import {lowArc} from '../lowArc';
import type {GroundPose} from '../groundOptics';
import type {VisionPose} from '../scope';
import type {Court,RobotHardware} from '../types';
import type {GalleryMotion} from './galleryMotion';
import {displayScale} from './hangarView';


type Point=VisionPose['eye'];
const clear:Court={name:'车库',width:4,height:4,asset:'',obstacles:[],terrain:[],zones:[]};

// Convert the independent vision sensor, not the viewer camera, to field axes.
export function gallerySight(rotation:number,m:RobotHardware){
  const forward=new Vector3(Math.cos(rotation),0,-Math.sin(rotation));
  const left=new Vector3(-Math.sin(rotation),0,-Math.cos(rotation));
  function read(v:Vector3,scale=displayScale):Point{
    return [v.dot(forward)/scale,v.dot(left)/scale,v.y/scale];
  }
  const center=new Vector3(),axis=new Vector3();
  const speed=m.muzzle_speed_mps??(m.role==='heavy'?15.6:25);
  const robot={role:m.role,launcher:'installed' as const,muzzle_reach_m:m.muzzle_reach_m,muzzle_height_m:m.muzzle_z_m};
  const dual=m.slot===2712?{rise:0,yaw:0,pitch:0,trigger:false,ready:true}:undefined;
  return {forward,left,speed,robot,
    acquire(lens:GroundPose,panels:Object3D[],motion:GalleryMotion){
      if(!lens.detectorReady)return null;
      const s=motion.state,t=motion.terrain.state;
      const eye=read(lens.vision),muzzle=read(lens.muzzle);
      const court=t.kind?{...clear,obstacles:[{kind:t.kind,x:-s.scrollX-(t.step||t.tunnel?0:.0425),
        y:-.52,w:t.tunnel?.55:t.step?1.02:.085,h:1.04,bottom:t.tunnel?.25:0,height:t.tunnel?.055:t.height}]}:clear;
      const sight=plateSight(court,{eye,muzzle,focalMm:lens.focalMm,forward:read(lens.visionForward,1),up:read(lens.visionUp,1)});
      for(let face=0;face<panels.length;face++){
        const point=read(panels[face].getWorldPosition(center));
        const normal=read(panels[face].getWorldDirection(axis),1);
        if((eye[0]-point[0])*normal[0]+(eye[1]-point[1])*normal[1]<=0)continue;
        sight.consider('3',point,normal,face,0,.135,.125);
      }
      const lock=sight.resolve(s.guidance?'3':null);
      if(!lock?.plate)return null;
      const [x,y,z]=read(lens.base);
      return lowArc(speed,{...robot,model_slot:m.slot,x,y,z,vx:s.vx,vy:s.vy,vz:0,dual_launcher:dual},lock.plate.point);
    },
  };
}
