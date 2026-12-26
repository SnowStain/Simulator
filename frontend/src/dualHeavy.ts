import * as T from 'three';
import type {Frame,Robot,TeamId} from './types';
import {dualLights} from './dualLights';
import {heavyUnit} from './heavyConcept';
import {axis,bay,deploy,dock,ease,flat,forwardPitch,gripFrame,gripOrientation,hub,mix,mount,name,openPose,relaxed,seat,sides,solve,V,waistLocal,waistReach,reachPitch} from './dualKinematics';

const {lerp,clamp,degToRad}=T.MathUtils;
const UP=V(0,1,0), X=V(1,0,0);
const folded=degToRad(80);
const closed=.030; // Ø60 waist on the same 150 mm unit as the pin and dispenser.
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
    // Keep the two chassis slots separate from the two moving grip frames.
    // Replace the early demo cylinder once. The hollow end points along
    // the pin's +X axis, which is +Y in the two jaw frames.
    if(!unit.getObjectByName('HeavyEnergyUnit')){
      const mineral=heavyUnit();
      mineral.position.set(0,-.075,0);
      mineral.quaternion.copy(gripFrame(s)).invert();
      unit.clear().add(mineral);
    }
    const parked=root.getObjectByName(n+'BayUnit')??unit.clone();
    parked.name=n+'BayUnit';parked.position.set(seat,.431,s*bay);parked.quaternion.identity();
    if(!parked.parent)root.add(parked);
    if(unit.parent!==tcp)tcp.add(unit);
    unit.position.setScalar(0);unit.quaternion.identity();
    parked.visible=unit.visible=false;
    const grip=gripFrame(s);
    function set(q:number[],gap:number){
      joints.forEach((j,k)=>j.quaternion.setFromAxisAngle(axis[k],q[k]));
      pads[0].position.z=gap;pads[1].position.z=-gap;
    }
    return {s,k:s<0?0:1,set,tcp,unit,parked,grip};
  });
  function posture(fold:number,yaw=0){
    waist.rotation.y=yaw;spine.rotation.z=fold;yoke.rotation.z=-fold;
  }
  function attach(t:number,fold=0){
    const state=mount(t,fold);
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
    const fitted=fit(r),cargo=r.dual_cargo,installing=r.launcher==='installing';
    const picking=pick&&pick.stage!=='carrying'?pick:null;
    const working=r.alive&&(active||!!picking);
    const extension=cargo?.extension??Number(working);
    const amount=ease(lerp(old.dual_cargo?.extension??extension,extension,t),0,1);
    light(f.time,r.alive,install(r));
    module.visible=fitted&&!hidden;
    module.position.set(dock,0,0);module.rotation.z=fitted&&!working?pitch:0;
    let stock=r.carried_units;
    for(const [i,a] of arms.entries()){
      a.unit.quaternion.identity();
      a.unit.visible=cargo?cargo.hands[a.k]!=null:pick?.stage==='carrying'&&(pick.arm??0)===a.k;
      a.parked.visible=cargo?cargo.bays[a.k]!=null:i<stock-Number(!!pick?.from_bay);
    }
    if(installing){
      posture(folded);
      attach(6*lerp(install(old),install(r),t),folded);
      return;
    }
    if(!working&&amount===0){
      posture(folded,fitted?yaw:0);
      arms.forEach((a,i)=>a.set(stowed[i],a.unit.visible?closed:.009));
      return;
    }
    const inverse=root.getWorldQuaternion(new T.Quaternion()).invert();
    const local=(v:T.Vector3)=>root.worldToLocal(v.sub(V(f.arena.width/2,0,f.arena.height/2)));
    const time=lerp(previous?.time??f.time,f.time,t);
    const targets=arms.map((a,i)=>{
      const {s,k}=a,left=k===0;
      const tip=left?r.arm_tip:r.arm2_tip,was=left?old.arm_tip:old.arm2_tip;
      const joints=left?r.arm_joints:r.arm2_joints;
      const progress=active&&(left||core.difficulty===4)?(left?core:core.second):null;
      const item=picking&&(picking.arm??0)===k?picking:null;
      const inward=new T.Quaternion().setFromAxisAngle(UP,s*Math.PI/2);
      const point=()=>tip?local(xyz(was??tip).lerp(xyz(tip),t)):null;
      if(progress&&core.stage==='unloading'){
        const u=core.operation_progress;
        const pos=V(seat,.431+.12*ease(u,.6,1),s*bay);
        if(!cargo&&u>=.6&&stock>0){a.unit.visible=true;stock--;}
        return {s,point:pos,orientation:inward,gap:lerp(.043,closed,ease(u,1/3,.6)),weight:ease(u,0,1/3)};
      }
      if(progress){
        const socket=seats?.[left?r.team:r.team==='red'?'blue':'red'];
        const near=core.cores?.[k]?.alignment?.position_error_m<=core.requirements?.tip_tolerance_m;
        const selected=core.assembly_core==null||core.assembly_core===2||core.assembly_core===k;
        const contact=socket&&core.stage==='inserting'&&(near||progress.inserted>0&&selected);
        // During a side change the previous pin supports its own unit. An
        // empty hand that cannot touch it backs off with the pads open.
        if(progress.inserted>0&&!contact&&!selected)return;
        const release=progress.confirmed?ease(time-(progress.step_times?.[4]??time),0,.65):0;
        const orientation=socket?inverse.clone().multiply(socket.getWorldQuaternion(new T.Quaternion())).multiply(a.grip):inward;
        const pos=contact?root.worldToLocal(socket.localToWorld(V(.075,0,0))):point();
        if(!cargo){
          a.unit.visible=!progress.inserted&&!progress.confirmed&&stock>0;
          if(a.unit.visible)stock--;
        }
        if(pos){
          pos.addScaledVector(X.clone().applyQuaternion(orientation),-.069*release);
          return {s,point:pos,orientation,gap:lerp(closed,.043,release),weight:1,contact:!!contact&&!release};
        }
      }
      if(item){
        const pos=point();
        if(!pos)return;
        const orientation=new T.Quaternion().setFromEuler(new T.Euler(-(joints?.[5]??0),-(joints?.[0]??0)-(joints?.[3]??0),-(joints?.[4]??0),'YZX'));
        const source=f.teams[r.team].resource_units?.find(u=>u.instance===item.instance);
        if(source){
          const dir=xyz(source.axis).applyQuaternion(inverse).normalize();
          const approach=xyz(source.feed).applyQuaternion(inverse).normalize();
          const side=approach.clone().cross(dir).normalize();
          orientation.setFromRotationMatrix(new T.Matrix4().makeBasis(dir.clone().cross(side),dir,side));
          if(item.stage==='gripping')pos.copy(local(xyz(source.bore))).addScaledVector(dir,.075);
        }
        if(item.stage==='stowing'){
          const u=ease(item.progress,.75,1);
          const slot=cargo&&cargo.bays[k]!=null?-s:s;
          pos.lerp(V(seat,.431,slot*bay),u);
          orientation.slerp(inward,u);
        }
        a.unit.visible=item.held;
        return {s,point:pos,orientation,gap:item.held?closed:lerp(closed,.043,joints?.[6]??1),weight:1};
      }
    });
    const goals=targets.filter(goal=>goal!=null);
    const touching=goals.filter(g=>g.contact);
    const lean=forwardPitch(touching.length?touching:goals);
    const fold=lerp(folded,touching.length===1?reachPitch(touching[0],lean):lean,amount);
    const turn=fold<0&&touching.length===1?waistReach(touching[0],fold)*amount:0;
    if(turn)for(const goal of goals)waistLocal(goal,turn);
    posture(fold,turn);
    arms.forEach((a,i)=>{
      const goal=targets[i];
      if(!goal){
        a.set(mix(stowed[i],open[i],amount),a.unit.visible?closed:lerp(.009,.028,amount));
      }else{
        const wrist=gripOrientation(goal,fold);
        const q=solve(a.s,goal.point,wrist,fold,true);
        if(a.unit.visible)a.unit.quaternion.copy(wrist).invert().multiply(goal.orientation);
        a.set(mix(stowed[i],q,amount*goal.weight),goal.gap);
      }
      if(!cargo&&active){a.parked.visible=!a.unit.visible&&stock>0;if(a.parked.visible)stock--;}
    });
  }
  return {live,preview,waist,arms,module};
}
