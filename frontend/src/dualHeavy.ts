import * as T from 'three';
import type {Frame,Robot,TeamId} from './types';
import {dualLights} from './dualLights';
import {axis,bay,deploy,dock,ease,flat,gripFrame,hub,mix,mount,name,openPose,relaxed,seat,sides,solve,V} from './dualKinematics';

const {lerp,clamp,degToRad}=T.MathUtils;
const UP=V(0,1,0), X=V(1,0,0);
const folded=degToRad(80);
const stowed=sides.map(s=>deploy(0,s));
const open=sides.map(openPose);
const rest=sides.map(relaxed);
const fit=(r:Robot)=>r.launcher==='installed'||r.launcher==='fitted';
const install=(r:Robot)=>fit(r)?1:r.launcher==='installing'?r.launcher_progress??0:0;
const xyz=([x,y,z]:number[])=>V(x,z,y);
type Seats=Partial<Record<TeamId,T.Object3D>>;

// +Z is the robot's right side. Arm 0 is the left arm in 2712's chassis
// coordinates. It always works on the home core, even if the pilot selects 1.
export function bindDualHeavy(root:T.Object3D,studio=false){
  const light=dualLights(root,studio);
  const get=(key:string)=>{
    const o=root.getObjectByName(key);
    if(!o)throw Error('华农26双臂魔改缺少节点 '+key);
    return o;
  };
  const waist=get('Waist'),spine=get('SpinePitch'),yoke=get('ShoulderLevel'),module=get('ChestModule');
  module.visible=false;
  if(studio)for(let i=0;i<4;i++)get('Wheel_'+i).traverse(o=>{
    if(o instanceof T.Mesh&&o.material instanceof T.MeshStandardMaterial&&o.material.name==='Rubber')o.castShadow=true;
  });
  const arms=sides.map(s=>{
    const n=name(s),joints=axis.map((_,i)=>get(n+'J'+(i+1))),pads=[get(n+'Pad0'),get(n+'Pad1')];
    const tcp=get(n+'TCP'),unit=get(n+'Unit');
    unit.visible=false;
    const grip=gripFrame(s);
    function set(q:number[],gap:number){
      joints.forEach((j,k)=>j.quaternion.setFromAxisAngle(axis[k],q[k]));
      pads[0].position.z=gap;pads[1].position.z=-gap;
    }
    function park(){
      unit.visible=true;unit.position.set(seat,.431,s*bay);unit.quaternion.identity();
    }
    return {s,set,tcp,unit,park,grip};
  });
  function posture(fold:number,yaw=0){
    waist.rotation.y=yaw;spine.rotation.z=fold;yoke.rotation.z=-fold;
  }
  function attach(t:number){
    const state=mount(t);
    module.visible=true;module.position.copy(state.origin).sub(hub());module.quaternion.identity();
    arms.forEach((a,i)=>a.set(state.arms[i].q,state.arms[i].gap));
  }
  function preview(seconds:number){
    // Keep the same rig at both ends of the loop. No physics clock in the garage.
    const t=seconds%16;
    light(t,true,t<13.25?clamp((t-5.8)/6,0,1):0);
    module.visible=false;
    const unfold=clamp(Math.min(t-.35,15.65-t),0,2.4);
    posture(folded*(1-ease(unfold,.66,1.96)));
    if(t>=5.8&&t<11.8){attach(t-5.8);return;}
    arms.forEach(({s,set},i)=>{
      let q=deploy(unfold,s);
      if(t>=2.75&&t<5.8){
        const reach=mix(open[i],flat(s),ease(t,2.75,3.8)-ease(t,4,5));
        q=mix(reach,rest[i],ease(t,5,5.8));
      }else if(t>=11.8&&t<13.25)q=mix(rest[i],open[i],ease(t,11.8,13.25));
      set(q,.009+.01*ease(unfold,.15,.6));
    });
    if(t>=11.8&&t<13.25){
      module.position.set(dock,0,0);module.visible=true;
      module.rotation.z=.18*Math.sin((t-11.8)*Math.PI/1.45);
    }
  }
  function live(f:Frame,previous:Frame|null,r:Robot,old:Robot,phase:number,yaw:number,pitch:number,hidden:boolean,seats?:Seats){
    const t=clamp(phase,0,1),core=f.assemblies?.[r.team],pick=r.unit_pickup;
    const active=!!(r.alive&&core&&r.last_raw_zones?.includes(r.team+'_assembly')&&
      ['unloading','moving','inserting','buffered'].includes(core.stage));
    const fitted=fit(r),working=active||!!pick||[r.arm_mode,r.arm2_mode].some(m=>m==='manual'||m==='rescue');
    const installing=r.launcher==='installing';
    light(f.time,r.alive,install(r));
    const upright=working||fitted||installing||r.carried_units>0;
    posture(upright?0:folded,fitted&&!working?yaw:0);
    module.visible=fitted&&!hidden;
    module.position.set(dock,0,0);module.rotation.z=fitted&&!working?pitch:0;
    for(const a of arms)a.unit.visible=false;
    let stock=r.carried_units;
    if(installing){
      attach(6*lerp(install(old),install(r),t));
    }else if(!working){
      arms.forEach((a,i)=>a.set(fitted?rest[i]:upright?open[i]:stowed[i],upright?.022:.009));
    }else{
      const inverse=root.getWorldQuaternion(new T.Quaternion()).invert();
      const local=(v:T.Vector3)=>root.worldToLocal(v.sub(V(f.arena.width/2,0,f.arena.height/2)));
      const time=lerp(previous?.time??f.time,f.time,t);
      for(const [i,a] of arms.entries()){
        const left=a.s===-1,k=left?0:1;
        const tip=left?r.arm_tip:r.arm2_tip,was=left?old.arm_tip:old.arm2_tip;
        const joints=left?r.arm_joints:r.arm2_joints;
        const point=tip?local(xyz(was??tip).lerp(xyz(tip),t)):undefined;
        const progress=active&&(left||core.difficulty===4)?(left?core:core.second):null;
        const picking=pick&&(pick.arm??0)===k;
        let q=fitted?rest[i]:open[i],gap=.028,held=false;
        if(progress&&core.stage==='unloading'){
          const u=core.operation_progress;
          const grip=new T.Quaternion().setFromAxisAngle(UP,a.s*Math.PI/2);
          const pos=V(seat,.431+.12*ease(u,.6,1),a.s*bay);
          q=mix(q,solve(a.s,pos,grip,0,true),ease(u,0,1/3));
          gap=lerp(.043,.025,ease(u,1/3,.6));
          held=u>=.6&&stock>0;
        }else if(progress){
          const socket=seats?.[left?r.team:r.team==='red'?'blue':'red'];
          const near=core.cores?.[k]?.alignment?.position_error_m<=core.requirements?.tip_tolerance_m;
          const contact=socket&&core.stage==='inserting'&&(near||progress.inserted>0);
          const release=progress.confirmed?ease(time-(progress.step_times?.[4]??time),0,.65):0;
          const rot=socket?inverse.clone().multiply(socket.getWorldQuaternion(new T.Quaternion())).multiply(a.grip)
            :new T.Quaternion().setFromAxisAngle(UP,a.s*Math.PI/2);
          const target=contact?root.worldToLocal(socket.localToWorld(V(.075,0,0))):point;
          if(target){
            target.addScaledVector(X.clone().applyQuaternion(rot),-.069*release);
            q=solve(a.s,target,rot,0,true);
          }
          held=!progress.inserted&&!progress.confirmed&&stock>0;
          gap=lerp(.03,.043,release);
        }else if(point&&(picking||(left?r.arm_mode:r.arm2_mode)==='manual'||(left?r.arm_mode:r.arm2_mode)==='rescue')){
          const rot=new T.Quaternion().setFromEuler(new T.Euler(-(joints?.[5]??0),-(joints?.[0]??0)-(joints?.[3]??0),-(joints?.[4]??0),'YZX'));
          const item=picking&&f.teams[r.team].resource_units?.find(u=>u.instance===pick.instance);
          if(item){
            const dir=xyz(item.axis).applyQuaternion(inverse).normalize();
            const approach=xyz(item.feed).applyQuaternion(inverse).normalize();
            const side=approach.clone().cross(dir).normalize();
            rot.setFromRotationMatrix(new T.Matrix4().makeBasis(approach,dir,side));
            if(pick.stage==='gripping')point.copy(local(xyz(item.bore))).addScaledVector(dir,.075);
          }
          if(picking&&pick.stage==='stowing'){
            const u=ease(pick.progress,0,.85);
            point.lerp(V(seat,.431,a.s*bay),u);
            rot.slerp(new T.Quaternion().setFromAxisAngle(UP,a.s*Math.PI/2),u);
          }
          q=solve(a.s,point,rot,0,true);
          held=!!(picking&&pick.held);
          gap=held?.025:lerp(.025,.043,joints?.[6]??1);
        }
        a.set(q,gap);
        if(held){
          if(!picking||pick.from_bay)stock--;
          a.unit.visible=true;
          a.unit.position.copy(root.worldToLocal(a.tcp.getWorldPosition(V())));
          a.unit.quaternion.copy(inverse).multiply(a.tcp.getWorldQuaternion(new T.Quaternion()));
        }
      }
    }
    for(const a of arms)if(!a.unit.visible&&stock>0){a.park();stock--;}
  }
  return {live,preview,waist,arms,module};
}
