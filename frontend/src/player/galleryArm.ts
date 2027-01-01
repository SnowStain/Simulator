import {Quaternion,Vector3} from 'three';
import {HEAVY_CONCEPT,HEAVY_DUAL,solveHeavyArm,wristFrame} from '../heavyConcept';
import {fore,half,hub,shoulderOffset,sides,solve,tool,upper} from '../dualKinematics';

export const sections=['底盘运动','机械臂','兑矿','发射'] as const;
export type Section=typeof sections[number];
export function sectionOf(label:string):Section{
  switch(label){
    case '前进':case '后退':case '左移':case '右移':case '小陀螺':case '底盘行驶':case '登阶':case '舵轮转向':case '悬挂压缩':return '底盘运动';
    case '取矿':case '兑矿':case '双臂取矿':case '四级兑矿':return '兑矿';
    case '自瞄':case '发射':case '快换':case '安装模块':case '摩擦轮':case '吊射瞄具':
    case '云台偏航':case '云台俯仰':case '腰部偏航':case '模块俯仰':return '发射';
    default:return '机械臂';
  }
}

// Keep the tool level. The two arms share a displacement only when both can
// complete it. No unreachable position accumulates behind a hard stop.
const level=new Quaternion();
// The straight pose is zero bend. Use the same four-degree reserve as H01
// live transfers, with opposite joint signs on the dual and single rigs.
const reserve=4*Math.PI/180;
function continuousPose(s:number,angles:number[],previous:number[]){
  const joint=s?3:2;
  const bend=angles[joint]*(s?1:-1);
  if(!(bend>=reserve&&bend<=Math.PI-reserve))return;
  const near=(q:number[])=>q.map((v,i)=>{
    if(i===joint)return v;
    const d=v-previous[i];
    return previous[i]+Math.atan2(Math.sin(d),Math.cos(d));
  });
  const distance=(q:number[])=>Math.max(...q.map((v,i)=>Math.abs(v-previous[i])));
  // Equivalent X-Z-X wrist solution avoids a half-turn of both roll axes
  // when the wrist pitch passes through zero.
  const a=near(angles),other=angles.slice();
  other[joint+1]+=Math.PI;other[joint+2]*=-1;other[joint+3]+=Math.PI;
  const b=near(other),best=distance(a)<=distance(b)?a:b;
  if(distance(best)<=.18)return best;
}
function inverse(s:number,point:Vector3){
  return s?solve(s,point,level,0,true):solveHeavyArm(point,level);
}
function hand(s:number){
  const home=s?new Vector3(.5,.565,s*.22):new Vector3(.59,.53,0);
  const shoulder=hub().add(shoulderOffset);
  shoulder.z+=s*half;
  const wrist=new Vector3();
  return {
    s,home,point:home.clone(),angles:inverse(s,home),
    step(delta:Vector3){
      const next=this.point.clone().add(delta);
      // Leave room for the deck, mast and the opposite gripper.
      if(s){
        if(next.x<.36||next.y<.39||s*next.z<.1)return;
        wrist.copy(next);wrist.x-=tool;
        if(wrist.distanceTo(shoulder)>upper+fore-.001)return;
      }else if(next.x<.39||next.y<.36)return;
      const angles=inverse(s,next);
      if(!s&&wristFrame(angles).point.distanceTo(next)>.00001)return;
      const continuous=continuousPose(s,angles,this.angles);
      if(!continuous)return;
      return ()=>{this.point.copy(next);this.angles=continuous;};
    },
  };
}
export const directions={KeyW:'前',KeyA:'左',KeyE:'升',KeyS:'后',KeyD:'右',KeyQ:'降'} as const;
export function galleryArm(asset:string){
  if(asset!==HEAVY_CONCEPT&&asset!==HEAVY_DUAL)return;
  const hands=(asset===HEAVY_DUAL?sides:[0]).map(hand);
  const keys=new Set<string>(),delta=new Vector3();
  const held=(code:string)=>Number(keys.has(code));
  return {
    hands,keys,side:0,limited:false,section:sections[0] as Section,
    reset(){
      keys.clear();this.limited=false;
      for(const h of hands){h.point.copy(h.home);h.angles=inverse(h.s,h.home);}
    },
    update(dt:number){
      if(this.section!=='机械臂'||!keys.size)return false;
      delta.set(held('KeyW')-held('KeyS'),held('KeyE')-held('KeyQ'),held('KeyD')-held('KeyA'));
      if(!delta.lengthSq())return false;
      delta.setLength(.22*Math.min(.05,dt));
      const active=hands.filter(h=>!this.side||this.side===h.s);
      // Shorten the shared Cartesian step near a singularity. Never commit
      // just one hand of a paired move or build up an unreachable target.
      for(let i=0;i<7;i++){
        const moves=active.map(h=>h.step(delta));
        if(!moves.includes(undefined)){
          for(const apply of moves)apply!();
          this.limited=false;
          return true;
        }
        delta.multiplyScalar(.5);
      }
      this.limited=true;
      return false;
    },
  };
}
