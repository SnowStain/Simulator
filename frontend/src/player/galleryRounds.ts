import {Vector3,type Object3D} from 'three';
import type {GroundPose} from '../groundOptics';
import {REBOUND_LIFE} from '../ricochets';
import {displayScale} from './hangarView';

// World positions in metres. Only the first incoming intersection can score.
export function galleryRounds(radius:number){
  const balls=Array.from({length:5*Math.ceil(REBOUND_LIFE)},()=>({p:new Vector3(),v:new Vector3(),age:Infinity,contacts:0,first:false}));
  const center=new Vector3(),normal=new Vector3(),contact=new Vector3(),up=new Vector3(0,1,0),local=new Vector3();
  let cursor=0,flash=0,face=-1;
  return {
    radius,capacity:balls.length,get hit(){return flash>0?face:-1;},
    fire(age:number,lens:Pick<GroundPose,'muzzle'|'direction'>,speed:number,forward:Vector3,left:Vector3,vx:number,vy:number){
      const b=balls[cursor];
      cursor=(cursor+1)%balls.length;
      b.p.copy(lens.muzzle).divideScalar(displayScale);
      b.v.copy(lens.direction).multiplyScalar(speed).addScaledVector(forward,vx).addScaledVector(left,vy);
      b.age=age;b.contacts=0;b.first=true;
    },
    step(dt:number,panels:Object3D[],meshes:Object3D[]){
      dt=Math.min(.05,dt);
      flash=Math.max(0,flash-dt);
      let moving=false;
      for(let i=0;i<balls.length;i++){
        const b=balls[i],{p,v}=b,mesh=meshes[i];
        mesh.visible=false;
        if(b.age>=REBOUND_LIFE)continue;
        let remaining=b.first?b.age:dt;
        if(!b.first)b.age+=dt;
        b.first=false;
        while(remaining>0){
          const floor=(v.y+Math.sqrt(v.y*v.y+19.62*Math.max(0,p.y-radius)))/9.81;
          let time=Math.min(remaining,floor),surface=time===floor?up:null;
          for(let j=0;!b.contacts&&j<panels.length;j++){
            const plate=panels[j];
            plate.getWorldDirection(normal);
            const approach=-v.dot(normal);
            if(approach<=0)continue;
            const hit=(p.dot(normal)-plate.getWorldPosition(center).dot(normal)/displayScale-radius)/approach;
            if(hit>=0&&hit<=time){
              local.copy(p).addScaledVector(v,hit);local.y-=4.905*hit*hit;
              plate.worldToLocal(local.multiplyScalar(displayScale));
              if(Math.abs(local.x)<=.0675&&Math.abs(local.y)<=.0625){
                time=hit;surface=contact.copy(normal);flash=.15;face=j;
              }
            }
          }
          p.addScaledVector(v,time);p.y-=4.905*time*time;v.y-=9.81*time;
          remaining-=time;
          if(!surface)break;
          // Same normal restitution and tangent retention as rebound_velocity and Ricochets.
          const vn=v.dot(surface);
          v.multiplyScalar(.60).addScaledVector(surface,-.95*vn);
          if(surface===up)p.y=radius;
          if(++b.contacts>3||surface===up&&v.y*v.y<19.62*radius){b.age=Infinity;break;}
        }
        if(b.age>=REBOUND_LIFE||p.lengthSq()>16){b.age=Infinity;continue;}
        mesh.position.copy(p).multiplyScalar(displayScale);
        mesh.visible=moving=true;
      }
      return moving||flash>0;
    },
  };
}
