import {balanceInfantry,chassisSpinRate} from '../pilotHud';
import {galleryDualYaw,galleryTrim,nationalTaurus} from '../sentryYaw';
import type {Object3D} from 'three';
import type {RobotHardware} from '../types';
import type {Clip} from './showMotion';
import {galleryArm} from './galleryArm';
import {galleryTerrain,isCourse} from './galleryTerrain';
import type {bindGroundOptics} from '../groundOptics';
import {radius as dogRadius} from '../dogleg';

export const demonstrations:Clip[]=['前进','后退','左移','右移','小陀螺','自瞄'].map(label=>({label,at:0,duration:1}));
export const isDemonstration=(label:string)=>demonstrations.some(clip=>clip.label===label)||label==='发射';
export {isCourse};
const tau=2*Math.PI;
// Match the gallery's control fade. Integrate the ramp even when it ends mid-frame.
const response=3.4;
function ramp(distance:number,dt:number){
  const step=response*dt;
  if(!distance||!step)return {end:distance?0:1,mean:0};
  if(distance<=step)return {end:1,mean:1-distance/(2*step)};
  return {end:step/distance,mean:step/(2*distance)};
}
const wrap=(a:number)=>Math.atan2(Math.sin(a),Math.cos(a));
const clamp=(v:number,a:number,b:number)=>Math.max(a,Math.min(v,b));
export function galleryMotion(m:RobotHardware){
  const arm=galleryArm(m.asset),terrain=galleryTerrain(m);
  const inputs=new Map<string,string>();
  const held=(label:string)=>{for(const value of inputs.values())if(value===label)return true;return false;};
  const large=m.role==='heavy',count=large?1:5,interval=m.trigger_interval_s??.05;
  const launches:number[]=[];
  let pressed=false,elapsed=Infinity,next=count,active=false;
  function updateFire(dt:number){
    launches.length=0;
    const down=held('发射');
    elapsed+=dt;
    // A tap commits the entire burst. Releasing never clears its one-second lockout.
    if((pressed||down)&&elapsed>=1-1e-9){
      elapsed=down&&!pressed&&active&&elapsed<2?Math.max(0,elapsed-1):0;
      active=true;
      next=0;
    }
    pressed=false;
    while(next<count&&elapsed+1e-9>=next*interval){
      launches.push(Math.max(0,elapsed-next*interval));
      next++;
    }
    active=active&&(down||next<count||launches.length>0||large&&elapsed<.48);
    state.fire=active?elapsed:Infinity;
  }
  const state={forward:0,side:0,turn:0,fine:0,yaw:0,pitch:0,grid:0,spin:0,target:0,offset:0,range:1.42,heading:0,guidance:null as {aim:number;pitch:number}|null,hit:false,vx:0,vy:0,
    scrollX:0,scrollY:0,course:0,edge:0,tunnel:false,height:0,step:false,lift:0,rear:0,fire:Infinity};
  const omni=m.chassis_type==='omni',swerve=m.chassis_type==='swerve';
  const spinRate=chassisSpinRate(m.turret_yaw_rate_rad_s,balanceInfantry(m.slot));
  const dualYaw=galleryDualYaw(m),taurus=m.slot===2775||nationalTaurus(m);
  const radius=m.slot===2711?.076903:m.slot===2771?dogRadius/1000:m.wheel_radius_m;
  const rolls=[0,0,0,0],steering=[0,0,0,0];
  let tracking=0,travelX=0,travelY=0,linger=0;
  let forward=0,side=0,rotation=0;
  function stopDrive(){
    forward=side=rotation=state.vx=state.vy=state.spin=state.grid=0;
  }
  function reset(){
    stopDrive();
    active=pressed=false;next=count;launches.length=0;
    inputs.clear();terrain.select('');state.guidance=null;state.hit=false;tracking=travelX=travelY=linger=state.target=0;
    rolls.fill(0);steering.fill(0);
    Object.assign(state,{forward:0,side:0,lift:0,rear:0,turn:0,fine:0,yaw:0,pitch:0,offset:0,range:1.42,heading:0,scrollX:0,scrollY:0,fire:Infinity});
  }
  return {
    get driving(){return !!(forward||side||rotation);},
    state,arm,inputs,held,reset,terrain,model:m,optics:undefined as ReturnType<typeof bindGroundOptics>|undefined,barrel:undefined as Object3D|undefined,
    large,launches,ready:false,pressFire(){pressed=true;},
    finishCourse(dt:number,reduced:boolean){
      const t=terrain.state;
      if(!t.done)return false;
      terrain.leave(dt,reduced);
      const weight=t.remaining;
      state.course=weight;
      if(t.step){
        state.height=t.height*weight;
        state.lift=t.height*(weight-(m.leg_type?1:0));
      }
      if(weight>0)return false;
      travelX=state.scrollX+state.forward;travelY=state.scrollY+state.side;
      state.lift=state.rear=0;
      for(const [key,label] of inputs)if(label==='登阶')inputs.delete(key);
      terrain.select('');
      return true;
    },
    update(action:string,phase:number,dt:number,reduced:boolean){
      // Use elapsed time for the release delay, independently of the motion step cap.
      const aim=held('自瞄');
      linger=aim?3:Math.max(0,linger-dt);
      updateFire(dt);
      dt=Math.min(.05,dt);
      const moving=!action&&arm?.update(dt);
      const path=isCourse(action)?action:'';
      const ground=terrain.state;
      if(ground.kind!==path){
        stopDrive();
        terrain.select(path);
        state.forward=state.side=state.lift=state.rear=state.scrollX=state.scrollY=0;
      }
      const spinning=held('小陀螺')&&(!path||path==='普通跳'||path==='大跳');
      const f=Number(held('前进'))-Number(held('后退')),l=Number(held('左移'))-Number(held('右移'));
      const norm=Math.max(1,Math.hypot(f,l)),tx=f/norm,ty=l/norm;
      const dx=tx-forward,dy=ty-side,dr=Number(spinning)-rotation;
      const move=ramp(Math.hypot(dx,dy),dt),yaw=ramp(Math.abs(dr),dt);
      let vx=(forward+dx*move.mean)*.56*dt,vy=(side+dy*move.mean)*.56*dt;
      const angleStep=(rotation+dr*yaw.mean)*spinRate*dt;
      const drive=!!(f||l||forward||side),spin=spinning||rotation>0;
      forward=move.end===1?tx:forward+dx*move.end;
      side=move.end===1?ty:side+dy*move.end;
      rotation=yaw.end===1?Number(spinning):rotation+dr*yaw.end;
      let fading=false;
      for(const [key,on] of [['grid',!!(f||l||path)],['spin',spinning],['target',linger>0],['course',!!path&&!ground.done]] as const){
        const d=Number(on)-state[key];
        state[key]+=clamp(d,-(reduced?1:dt*response),reduced?1:dt*response);
        if(state[key]!==Number(on))fading=true;
      }
      const old=state.turn;
      if(spin)state.turn+=angleStep;
      else if(m.leg_type&&(vx||vy)&&!ground.air){
        let angle=wrap(Math.atan2(vy,vx)-old);
        if(Math.abs(angle)>Math.PI/2)angle-=Math.sign(angle)*Math.PI;
        state.turn+=clamp(angle,-6*dt,6*dt);
      }
      const c=Math.cos(state.turn),s=Math.sin(state.turn),turn=state.turn-old;
      if(m.leg_type&&drive){
        // Wheel-legged drives can only roll along the axle normal. Pivot
        // first, then roll forward or backward, including on the approach.
        const along=c*vx+s*vy;
        const roll=spin||Math.abs(c*vy-s*vx)<1e-10?along:0;
        vx=Math.abs(c)<1e-10?0:c*roll;vy=Math.abs(s)<1e-10?0:s*roll;
      }
      if(path){
        [vx,vy]=terrain.move(vx,vy,dt,held('登阶'));
        const {lift,rear,height,step}=ground;
        Object.assign(state,{lift,rear,height,step});
      }
      state.vx=dt?vx/dt:0;state.vy=dt?vy/dt:0;
      if(drive||spin){
        const x=c*vx+s*vy,y=c*vy-s*vx;
        for(let i=0;i<4;i++){
          const sx=i<2?-1:1,sy=i%2===0?-1:1;
          const dx=x-sy*turn*m.track_m/2,dy=y+sx*turn*m.wheelbase_m/2;
          if(swerve){
            // Same shortest steering path and rolling projection as physics.rs.
            if(Math.hypot(dx,dy)>.01*dt){
              let delta=wrap(Math.atan2(dy,dx)-steering[i]);
              if(Math.abs(delta)>Math.PI/2)delta-=Math.sign(delta)*Math.PI;
              const limit=Math.min(m.steer_rate_rad_s!,320*tau/60)*dt;
              steering[i]+=clamp(delta,-limit,limit);
            }
            rolls[i]+=(dx*Math.cos(steering[i])+dy*Math.sin(steering[i]))/radius;
          }else rolls[i]+=(m.leg_type?dx:(dx-sx*sy*dy)*(omni?Math.SQRT1_2:1))/radius;
        }
        // Follow long drives with the floor so the robot never leaves the viewer.
        travelX+=vx;travelY+=vy;
        state.forward=clamp(state.forward+vx,-.31,.31);
        state.side=clamp(state.side+vy,-.31,.31);
        state.scrollX=travelX-state.forward;state.scrollY=travelY-state.side;
      }
      if(path){
        state.forward=clamp((ground.x+.82)*.35,-.1,.31);state.side=ground.y;
        state.scrollX=ground.x-state.forward;state.scrollY=0;
        state.edge=-state.scrollX;state.tunnel=ground.tunnel;
      }
      if(state.target>0){
        tracking+=tau*dt/5;
        // The target moves independently. Only a visible plate produces a command.
        const lane=Math.sin(tracking);
        state.offset=(m.slot===2712?.14:.42)*lane;
        state.range=1.42+.19*Math.sin(Math.PI*lane);
        state.heading=tracking*2.5;
      }
      if(aim){
        if(state.guidance){
          const delta=clamp(wrap(state.guidance.aim-state.yaw),-m.turret_yaw_rate_rad_s!*dt,m.turret_yaw_rate_rad_s!*dt);
          if(dualYaw){
            state.fine=galleryTrim(m.slot,state.fine,delta,dt);
          }
          state.yaw+=delta;
          const step=m.turret_pitch_rate_rad_s!*dt;
          const pitch=clamp(state.guidance.pitch,m.pitch_limits_rad![0],m.pitch_limits_rad![1]);
          state.pitch+=clamp(pitch-state.pitch,-step,step);
        }
      }else{state.guidance=null;state.hit=false;}
      if(taurus&&!state.guidance&&state.fine){
        state.fine=galleryTrim(m.slot,state.fine,0,dt);
        if(Math.abs(state.fine)<1e-6)state.fine=0;
      }
      return !!moving||fading||drive||spin||linger>0||Number.isFinite(state.fire)||ground.moving||taurus&&state.fine!==0;
    },
    wheel(channel:number){return rolls[channel];},
    steer(channel:number){return steering[channel];},
  };
}
export type GalleryMotion=ReturnType<typeof galleryMotion>;
