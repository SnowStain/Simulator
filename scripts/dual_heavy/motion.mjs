import {PI,sin,cos,atan2,hypot,V,axis,sides,name,hub,deploy,mix,ease,openPose,flat,solve,mount,gripFrame,bay,seat} from '../../frontend/src/dualKinematics.ts';
export * from '../../frontend/src/dualKinematics.ts';
import * as T from 'three';
import {readFileSync} from 'node:fs';

const rules=JSON.parse(readFileSync(new URL('../../config/rules.json',import.meta.url),'utf8'));
export const spec=rules.robot_designs['2712'];
export const modelName='华农26双臂魔改';
const Q=()=>new T.Quaternion(),X=V(1,0,0),Y=V(0,1,0),Z=V(0,0,1);
const rad=T.MathUtils.degToRad, {lerp,clamp}=T.MathUtils;
const at=(p,q,u)=>p.clone().lerp(q,u);
export const clips=[
  {name:'Unfold',seconds:2.4},
  {name:'Span',seconds:1.6},
  {name:'StowUnits',seconds:3.6},
  {name:'ChestMount',seconds:spec.launcher_install_s},
  {name:'Swerve',seconds:4.8},
  {name:'Level4',seconds:7.6},
];
// The two cylinders in the overhead shot remain independent. Use a separate time
// origin, 24.60 s, and leave them on the two deck posts when the jaws withdraw.
function storeUnits(t,s,fold){
  const lead=s>0?0:.16;
  const start=V(.394,.595,s*.276),apart=V(.27,.537,s*.392),above=V(seat,.552,s*bay);
  const spin=rad(s*70)*(1-ease(t,lead+.42,lead+1.86));
  const point=at(at(at(start,apart,ease(t,lead,lead+.73)),above,ease(t,.73+lead,2.18)),V(seat,.431,s*bay),ease(t,2.18,3));
  const yaw=rad(s*lerp(8,90,ease(t,.91+lead,2.12)));
  const orientation=Q().setFromAxisAngle(Y,yaw).multiply(Q().setFromAxisAngle(X,spin));
  const release=ease(t,3.04,3.32);
  const q=solve(s,point.clone().add(V(0,0,s*.038*ease(t,3.32,3.6))),orientation,fold);
  return {q,point,orientation,gap:.025+.015*release};
}
export function steering(x,z,vx,vz,omega){
  const dx=vx+omega*z,dz=vz-omega*x;
  const sign=dx<0?-1:1;
  return {yaw:atan2(-sign*dz,sign*dx),speed:sign*hypot(dx,dz)/spec.wheel_radius_m};
}
// Same two E points and local Q / P / lift hierarchy as techCore.ts.
// The -25 and -5 degree pair is the fixture in scripts/pilot_hud.test.cjs.
const assembly=rules.rulebook_2027.assembly,sim=rules.simulation_assumptions;
const overrides=rules.seasons['2027'].simulation_overrides;
const inserted=.6+assembly.insert_depth_m/sim.arm_insert_speed_mps;
const raised=inserted+assembly.lift_m/overrides.arm_lift_speed_mps;
const flipped=raised+assembly.flip_deg/overrides.arm_flip_speed_deg_s;
const hold=overrides.assembly_difficulties[3].confirm_hold_s;
const targets=[-25,-5];
const prompts=targets.map(angle=>flipped+Math.abs(angle)/sim.arm_rotate_speed_deg_s+hold);
// Leave the two green targets visible for one extra 0.4 s before manual confirmation.
const held=Math.round(1e6*(Math.max(...prompts)+.4))/1e6;
export const demoPose=[-.04,.19,.5,25,70,15];
export const datum=V(.313,0,.015);
export const timing={
  limit:assembly.difficulty_4_time_limit_s,window:assembly.difficulty_4_pair_window_s,
  steps:assembly.steps['4'],paired:[2,3,5,6],hold,targets,pose:demoPose,
  done:prompts.map(at=>[inserted,raised,flipped,at,held]),
};
export function coreFrame(s,pose=demoPose){
  const [x,y,z,theta,phi,alpha]=pose;
  const rot=Q().setFromEuler(new T.Euler(rad(-s*alpha),PI-s*rad(Math.abs(theta)),rad(90-phi),'YZX'));
  const entry=datum.clone().add(V(-x,z,-y+(s>0?.35:0)));
  return {rot,entry,center:entry.clone().sub(V(.169,-.208,0).applyQuaternion(rot))};
}
export function exchange(t,s,pose=demoPose){
  const {rot,center}=coreFrame(s,pose),target=targets[s<0?0:1];
  const stroke=(a,b)=>clamp((t-a)/(b-a),0,1);
  const slide=-.208+assembly.lift_m*stroke(inserted,raised);
  const depth=.169+.06*(1-ease(t,0,.6))-assembly.insert_depth_m*stroke(.6,inserted);
  const p=rad(assembly.flip_deg*stroke(raised,flipped));
  const q=rad(target*stroke(flipped,flipped+Math.abs(target)/sim.arm_rotate_speed_deg_s));
  const turnQ=Q().setFromAxisAngle(X,q),turnP=Q().setFromAxisAngle(Z,p);
  const gp=V(depth+.075,slide,0).applyQuaternion(turnP).sub(V(0,.015,0))
    .applyQuaternion(turnQ).add(V(0,.015,0)).applyQuaternion(rot).add(center);
  const local=gripFrame(s);
  const orientation=rot.multiply(turnQ).multiply(turnP).multiply(local);
  const letGo=held+(s>0?.4:0);
  const goal=gp.addScaledVector(X.clone().applyQuaternion(orientation),-.069*ease(t,letGo+.24,letGo+.82));
  return {q:solve(s,goal,orientation),gap:.03+.013*ease(t,letGo,letGo+.24),
    core:{slide,depth,p,q,confirmed:t>=held}};
}
export function sample(clip,time){
  const t=clamp(time,0,clip.seconds),mode=clip.name;
  const state={fold:0,yaw:0,arms:[],turn:0,align:0};
  switch(mode){
    case 'Unfold':
      state.fold=rad(80)*(1-ease(t,.66,1.96));
      state.arms=sides.map(s=>({q:deploy(t,s),gap:.009+ease(t,.15,.6)*.01}));
      break;
    case 'Span':
      state.arms=sides.map(s=>({q:mix(openPose(s),flat(s),ease(t,0,1.2)),gap:.019-.011*ease(t,0,1.2)}));
      break;
    case 'StowUnits':
      state.fold=rad(51)*ease(t,1,2.92);
      state.arms=sides.map(s=>storeUnits(t,s,state.fold));
      break;
    case 'ChestMount':
      Object.assign(state,mount(t));
      // A small turn after release makes the rigid attachment visible.
      state.yaw=rad(12)*ease(t,5.2,6);
      break;
    case 'Swerve':
      state.align=ease(t,0,.65)-ease(t,4.15,4.8);
      state.turn=2*PI*ease(t,.65,4.15);
      state.arms=sides.map(s=>({q:deploy(0,s),gap:.009}));
      state.fold=rad(80);
      break;
    case 'Level4':
      state.arms=sides.map(s=>exchange(t,s));
      break;
    default:throw Error(mode);
  }
  return state;
}
