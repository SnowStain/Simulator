import {mountMatrixArmor} from './matrixArmor';
import {robotStrips,studioStrips} from './robotStrips';
import {bindLobSight} from './lobSight';
import {bindA234Drive} from './a234';
import {installFeedLight} from './feedLight';
import {bindBalanceDrive} from './balancePitch';
import {bindProvincialDrive} from './allianceSuspension';
import {bindLauncherRollers,wheelChannels} from './robotRig';
import {bindGroundOptics} from './groundOptics';
import {dualAxes,displayLegLength,legMotion,type ShowClock} from './player/showMotion';
import {bindHeadSwap} from './player/headSwap';
import type {Stage} from './player/hangarView';
import {gimbals} from './player/formation';
import {bindDogleg,radius as dogRadius} from './dogleg';
import {bindFoldingOmni} from './foldingOmni';
import {galleryDualYaw,nationalTaurus,sentryTrack} from './sentryYaw';
import {bindOmniInspection,omniTransition} from './rmCad';
import {Component,Suspense,useEffect,useLayoutEffect,useMemo,useRef,useState,type ReactNode} from 'react';
import {Canvas,useFrame,useThree} from '@react-three/fiber';
import {Html,OrbitControls,useGLTF} from '@react-three/drei';
import type {OrbitControls as Controls} from 'three-stdlib';
import * as THREE from 'three';
import {Pause,Play,RotateCw,ScanLine,Wrench} from 'lucide-react';
import {studioRobot} from './studioRobot';
import {LED_COLORS} from './teamMaterials';
import {useRobotScene,isCustomAsset} from './customModels';
import {deckAsset,DeckPreview} from './HangarDeck';
import {applyArmorNumber,legRig,poseLegs} from './robotRig';
import {HEAVY_CONCEPT,HEAVY_DUAL,DEMO_STAGES,robotAssetUrl,heavyDemoShot,poseHeavyShot} from './heavyConcept';
import {bindDualHeavy} from './dualHeavy';
import {dualWorkshop} from './player/dualWorkshop';
import {HeavyPreview,HeavyPreviewRound} from './HeavyPreview';
import {stockClosure,stockMast} from './stockGripper';
import type {ArmHardware,RobotHardware,TeamId} from './types';

export function useReducedMotion(){
  const [reduced,setReduced]=useState(()=>window.matchMedia('(prefers-reduced-motion: reduce)').matches);
  useEffect(()=>{const media=window.matchMedia('(prefers-reduced-motion: reduce)'),update=()=>setReduced(media.matches);media.addEventListener('change',update);return()=>media.removeEventListener('change',update);},[]);
  return reduced;
}

export class PreviewBoundary extends Component<{children:ReactNode;onRetry:()=>void;onFailure?:()=>void},{failed:boolean}>{
  state={failed:false};
  componentDidCatch(){this.props.onFailure?.();}
  static getDerivedStateFromError(){return {failed:true};}
  render(){return this.state.failed?<div className="hangar-preview-failure"><ScanLine size={32}/><p>3D 模型暂时无法加载</p><button onClick={this.props.onRetry}>重新加载</button></div>:this.props.children;}
}

type PreviewProps={matrix?:boolean;clock?:ShowClock;model:RobotHardware;slot:number;team:TeamId;demo:boolean;reduced?:boolean;stage?:Stage};
const deckModel=(model:RobotHardware)=>model.role==='aerial'&&model.drone_count&&model.drone&&!isCustomAsset(model.asset);
function swappableHeads(model:RobotHardware){
  const heads=gimbals[model.slot];
  return heads&&(model.asset===heads.base||model.asset===heads.alternate)?heads:undefined;
}
// The gallery binds both heads up front so the live mechanism can swap without a reload.
export function galleryAssets(model:RobotHardware){
  if(deckModel(model))return [deckAsset(model)];
  const heads=swappableHeads(model);
  return heads?[heads.alternate,heads.base]:[model.asset];
}
export function PreviewModel({matrix,model,slot,team,demo,clock,reduced,stage}:PreviewProps){
  if(deckModel(model)){
    return <DeckPreview model={model} team={team} clock={clock} demo={demo}/>;
  }
  if(clock&&swappableHeads(model)){
    return <SwappablePreview {...{matrix,model,slot,team,demo,clock,reduced,stage}}/>;
  }
  return <VehiclePreview matrix={matrix} model={model} slot={slot} team={team} clock={clock} demo={demo}/>;
}

function SwappablePreview(props:PreviewProps){
  const heads=gimbals[props.model.slot];
  const scene=useRobotScene(heads.alternate);
  return <VehiclePreview {...props} alternate={scene}/>;
}

function VehiclePreview({matrix,model,slot,team,demo,clock,alternate,reduced,stage}:PreviewProps&{alternate?:THREE.Object3D}){
  const scene=useRobotScene(alternate?gimbals[model.slot].base:model.asset),body=useRef<THREE.Group>(null);
  const asset=useMemo(()=>{const robot=studioRobot(scene,team);installFeedLight(robot);return robot;},[scene,team]);
  const studio=useThree(state=>state.scene);
  useLayoutEffect(()=>isCustomAsset(model.asset)?undefined:studioStrips(studio,asset,model.asset),[studio,asset,model.asset]);
  const dual=useMemo(()=>model.asset===HEAVY_DUAL?bindDualHeavy(asset,true):null,[asset,model.asset]);
  const sight=useMemo(()=>dual?bindLobSight(asset,false):null,[asset,dual]);
  const workshop=useMemo(()=>dual&&clock?dualWorkshop(dual,team):null,[dual,clock,team]);
  useEffect(()=>workshop?.dispose,[workshop]);
  const baseBounds=useMemo(()=>{
    // Read the unmounted template. The live clone inherits the turntable transform.
    const box=new THREE.Box3().setFromObject(scene);
    // The dual rig's wheel centres are one tyre radius above local zero.
    // Unused ore meshes parked at the origin would lower the floor.
    if(dual)box.min.y=0;
    // The exported 305 has extended legs. The preview poses them at nominal
    // length and lifts the body by the change in extension each frame.
    if(model.slot===305||clock&&model.slot===2735)box.min.y=model.hip_height_m!-displayLegLength(model)-model.wheel_radius_m;
    return {center:box.getCenter(new THREE.Vector3()),size:box.getSize(new THREE.Vector3()),floor:box.min.y};
  },[scene,dual,model,clock]);
  const sizing=useMemo(()=>{
    const {center,size,floor}=baseBounds;
    if(clock)return {scale:1,center,floor};
    const legTravel=demo?(model.leg_max_m??0)-(model.leg_nominal_m??0):0;
    const extent=Math.max(size.x,size.z,size.y+Math.max(0,legTravel),...(demo&&model.arm_count?model.extended_m:[]));
    // Fit the diagonal swept by the projecting front drive and the aft wheels.
    const span=asset.getObjectByName('Chassis')?.userData.rm27==='dogleg'?Math.max(extent,Math.hypot(size.x,size.z)):extent;
    return {scale:1.8/span,center,floor};
  },[baseBounds,model,demo,asset,clock]);
  const initialScale=useRef(sizing.scale);
  const national=nationalTaurus(model);
  const foldOmni=useMemo(()=>bindFoldingOmni(asset,national),[asset,national]);
  const yawCover=useMemo(()=>{
    const cover=asset.getObjectByName('OmniYawCover');
    if(!cover)return;
    // The FI02 underneath obscures the driven pulley from the service view.
    const reader=asset.getObjectByName('FI02');
    return (open:boolean)=>{cover.visible=!open;if(reader)reader.visible=!open;};
  },[asset]);
  const inspectOmni=useMemo(()=>bindOmniInspection(asset),[asset]);
  useEffect(()=>()=>{
    if(!inspectOmni)return;
    const rounds=asset.getObjectByName('OmniInspectionRounds');
    rounds?.traverse(node=>{
      if(node instanceof THREE.InstancedMesh){node.dispose();node.geometry.dispose();}
    });
  },[asset,inspectOmni]);
  const dogleg=useMemo(()=>bindDogleg(asset),[asset]);
  const rig=useMemo(()=>{
    const arms=['','Aux_'].map(prefix=>{const get=(name:string)=>asset.getObjectByName(prefix+name),lift=get('ArmLift');return lift?{slew:get('ArmSlew')!,lift,stage:get('ArmMastStage')!,reach:get('ArmReach')!,yaw:get('ArmWristYaw')!,pitch:get('ArmWristPitch')!,roll:get('ArmWristRoll')!,jaws:[get('GripperJaw_0'),get('GripperJaw_1')],rest:lift.position.y}:null;});
    const rotors:THREE.Object3D[]=[],masts:THREE.Object3D[]=[],wheels:THREE.Object3D[]=[];
    asset.traverse(node=>{if(node.name.startsWith('Rotor_')&&!(node instanceof THREE.Mesh))rotors.push(node);if(node.name.startsWith('FoldMast_')&&!(node instanceof THREE.Mesh))masts.push(node);if(/^Wheel_\d+$/.test(node.name)&&!(node instanceof THREE.Mesh))wheels.push(node);if(node.name.startsWith('CarriedUnit_'))node.visible=false;});
    wheels.sort((a,b)=>Number(a.name.slice(6))-Number(b.name.slice(6)));
    return {provincial:bindProvincialDrive(asset),channels:wheelChannels(asset,wheels),drivePitch:bindBalanceDrive(asset),rollers:bindLauncherRollers(asset),optics:bindGroundOptics(asset),minor:asset.getObjectByName('SmallYaw'),arms,rotors,masts,wheels,legs:legRig(asset),turret:asset.getObjectByName('Turret'),pitch:asset.getObjectByName('GunPitch'),lift:asset.getObjectByName('GunElevator'),steering:[0,1,2,3].map(i=>asset.getObjectByName('SteerModule_'+i))};
  },[asset]);
  useLayoutEffect(()=>{
    if(matrix&&!isCustomAsset(model.asset)){
      const release=mountMatrixArmor(robotStrips(asset,model.asset),String(slot));
      if(release)return release;
    }
    return applyArmorNumber(asset,String(slot));
  },[asset,model.asset,slot,matrix]);
  useEffect(()=>()=>{asset.traverse(node=>{if(node instanceof THREE.Mesh)(Array.isArray(node.material)?node.material:[node.material]).forEach(m=>m.dispose());});},[asset]);
  const shot=useRef<THREE.Mesh>(null),step=useRef<THREE.Mesh>(null);
  const bounds=useMemo(()=>new THREE.Box3(),[]);
  const cadPitch=useMemo(()=>asset.getObjectByName('GunPitch_CAD'),[asset]);
  const yawDrive=useMemo(()=>bindA234Drive(asset),[asset]);
  const muzzle=useMemo(()=>asset.getObjectByName('Bore')??(asset.getObjectByName('FeedFluorescence')?asset.getObjectByName('MuzzleSpeedModule'):undefined),[asset]);
  const three=!!alternate&&model.asset===gimbals[model.slot].alternate;
  const exchange=useMemo(()=>{
    if(!alternate)return;
    const donor=studioRobot(alternate,team);
    const optics=bindGroundOptics(donor),swap=bindHeadSwap(asset,donor,three);
    return {donor,swap,optics};
  },[asset,alternate,team]);
  const invalidate=useThree(s=>s.invalidate);
  useLayoutEffect(()=>{
    if(!exchange)return;
    exchange.swap.attach();
    if(stage)stage.swap=exchange.swap;
    return ()=>{
      if(stage)stage.swap=undefined;
      exchange.swap.detach();
    };
  },[exchange,stage]);
  useLayoutEffect(()=>{invalidate();},[invalidate,three,reduced]);
  useEffect(()=>()=>{
    if(exchange)exchange.donor.dispatchEvent({type:'removed'});
  },[exchange]);
  const elapsed=useRef(0);
  useFrame((_,dt)=>{
    elapsed.current=demo?elapsed.current+Math.min(dt,.05):0;const t=clock?.current??elapsed.current;
    const p=clock?.phase??0,action=clock?.action,drive=action==='底盘行驶',held=clock?.held;
    const gallery=clock?.gallery,galleryState=gallery?.state;
    const firing=Number.isFinite(galleryState?.fire);
    const fireTime=firing?galleryState!.fire:0;
    const turn=galleryState?Math.atan2(Math.sin(galleryState.turn),Math.cos(galleryState.turn)):0;
    if(galleryState)asset.rotation.y=turn;
    if(dual&&galleryState)for(let i=0;i<2;i++)dual.travel(i,galleryState.rear);
    const wave=Math.sin(p*Math.PI*2),cycle=(1-Math.cos(p*Math.PI*2))/2;
    const axis=action?dualAxes.indexOf(action):-1;
    let shotAge=Infinity;
    if(workshop?.update(action,p)){/* Both wrists follow the active fixture. */}
    else if(dual&&gallery?.arm?.section==='机械臂'&&!action){
      dual.workshopPose(0,0);
      for(const arm of dual.arms){
        arm.unit.visible=arm.parked.visible=false;
        arm.set(gallery.arm.hands.find(h=>h.s===arm.s)!.angles,.043);
      }
    }
    else if(dual&&galleryState&&!action&&(gallery?.arm?.section==='发射'||
      gallery?.arm?.section==='底盘运动'&&(gallery.held('自瞄')||firing||galleryState.target>0))){
      shotAge=dual.preview(12.5,{yaw:galleryState.yaw-turn,pitch:galleryState.pitch,age:galleryState.fire});
    }
    else if(dual&&axis>=0)dual.demonstrateAxis(axis,cycle);
    else if(dual&&action==='发射')shotAge=dual.preview(12.5,{yaw:0,...heavyDemoShot(t)});
    else if(action==='模块俯仰'||action==='腰部偏航'||action==='摩擦轮'||action==='吊射瞄具'){
      dual?.preview(12.5,{yaw:action==='腰部偏航'?.08*wave:0,pitch:action==='模块俯仰'?.18*cycle:0});
    }else if(dual)shotAge=dual.preview(drive||action==='舵轮转向'||action==='登阶'?0:t);
    sight?.(action==='吊射瞄具'?cycle:0);
    if(dual&&shot.current)poseHeavyShot(shot.current,dual.module,body.current!,firing?Infinity:shotAge);
    if(clock&&!rig.provincial){
      const roll=held?.['底盘行驶']??(drive?p:0);
      for(const [i,wheel] of rig.wheels.entries()){
        const {forward,channel}=rig.channels[i];
        wheel.rotation.z=forward*(8*Math.PI*roll+(gallery?.wheel(rig.steering[i]?i:channel)??0));
      }
    }
    yawCover?.(!!stage?.coverOff);
    const feed=held?.['弹链传动'];
    inspectOmni?.(action==='弹链传动'||feed!==undefined,action==='发射'||firing,feed??(firing?fireTime%1:p));
    const trim=action==='小轴微调',aim=action==='云台瞄准';
    const tracking=galleryDualYaw(model)&&(aim||model.slot===2774&&action==='云台偏航'||(!clock&&demo))
      ?sentryTrack(model.slot,clock?p:(t%5)/5):undefined;
    const pan=held?.['云台偏航']??(aim||action==='云台偏航'?wave:0);
    const tilt=held?.['云台俯仰']??(action==='云台俯仰'?wave:0);
    const limits=model.pitch_limits_rad;
    const angle=limits?tilt*(tilt<0?-limits[0]:limits[1]):tilt*.36;
    const yaw=(tracking?.yaw??(clock?pan*.9+(trim?wave*.16:0):demo?Math.sin(t*.65)*.5:0))+(galleryState?.yaw??0)-turn;
    if(rig.turret)rig.turret.rotation.y=yaw;
    const spin=firing?fireTime*Math.PI*16:dual&&!clock&&shotAge<.5?shotAge*Math.PI*16:
      (held?.['摩擦轮']??(action==='摩擦轮'||action==='发射'?p:0))*Math.PI*16;
    if(!dual||action==='摩擦轮'||action==='发射'||firing)rig.rollers(spin);
    if(rig.pitch)rig.pitch.rotation.z=clock?(aim?cycle*.36:angle)+(galleryState?.pitch??0):model.slot===2774?-19*Math.PI/180:demo&&!model.transform_allowed?Math.sin(t*.8)*.13:0;
    let folded=clock?held?.['过洞收展']??(action==='过洞收展'?cycle:0):model.transform_allowed&&demo?(1-Math.cos(t*.9))/2:0;
    // TDT's rear bay only follows the major yaw. The roll, trim and pitch
    // linkage are all posed together by the same tdtAxes call as CourtScene.
    if(model.slot===2774&&clock){
      const roll=held?.['云台横滚']??(action==='云台横滚'?cycle:0);
      folded=action==='过洞收展'&&gallery?gallery.terrain.state.fold:action==='云台横滚'||action==='过洞收展'?1-Math.abs(2*p-1):Math.max(folded,roll);
    }
    if(model.slot===2733&&folded>0&&rig.turret&&rig.pitch){
      const pose=omniTransition(yaw,rig.pitch.rotation.z,1,folded);
      rig.turret.rotation.y=pose.yaw;
      rig.pitch.rotation.z=pose.pitch;
      folded=pose.fold;
    }
    const motion=clock&&model.leg_type?legMotion(model,clock):null;
    const elevation=rig.pitch?.rotation.z??0;
    rig.drivePitch(elevation);
    const swapping=exchange?.swap.update(three,dt,!!reduced,spin);
    if(swapping)invalidate();
    foldOmni(folded,motion?[motion.length,motion.length]:undefined,motion?.hip,tracking?.fine??(aim||trim?wave*.16:galleryState?.fine??0));
    if(rig.minor&&rig.turret&&(trim||action==='云台偏航')){
      rig.minor.rotation.y=trim?yaw:0;
      yawDrive?.(rig.minor.rotation.y);
      rig.turret.rotation.y=trim?0:yaw;
    }
    rig.optics.steer(model.slot===2733&&rig.turret?rig.turret.rotation.y:yaw,elevation);
    if(dogleg&&galleryState&&action==='登阶'){
      asset.rotation.z=0;asset.position.setScalar(0);
      for(let i=0;i<2;i++)dogleg.pose(i,dogRadius-1000*galleryState.rear,dogRadius);
    }else dogleg?.demo(clock?held?.['四连杆悬挂']??(action==='四连杆悬挂'?cycle:0):demo?(1-Math.cos(t*.9))/2:0);
    if(rig.lift)rig.lift.position.y=-(model.muzzle_z_m-(model.folded_muzzle_z_m??model.muzzle_z_m))*folded;
    for(const mast of rig.masts){const rest=mast.userData.rest_height_m,height=rest+(mast.userData.folded_height_m-rest)*folded;mast.scale.y=height/rest;mast.position.y=mast.userData.base_z_m+height/2;}
    rig.arms.forEach((arm,i)=>{
      const d:ArmHardware|undefined=i===0?model.arm:model.arm2;if(!arm||!d)return;
      const phase=t*.75+i*Math.PI*.75,q=[...d.stowed];
      if(demo){q[0]=model.arm_count===2?(i?1:-1)*(.65+.2*Math.sin(phase)):.55*Math.sin(phase);q[1]=.13+.11*Math.sin(phase);q[2]=Math.min(d.limits[2][1],d.workspace_half_m?d.workspace_half_m-d.tool_length_m-.04:.46);q[3]=.3*Math.sin(phase);q[4]=-.55+.3*Math.sin(phase);q[6]=(.5+.5*Math.sin(phase*2));}
      arm.slew.rotation.y=-q[0];arm.lift.position.y=(stockMast(model.asset)?d.shoulder_rest_z_m-d.base_m[2]:arm.rest)+q[1];arm.stage.position.y=q[1]/2;arm.reach.position.x=q[2];arm.yaw.rotation.y=-q[3];arm.pitch.rotation.z=-q[4];arm.roll.rotation.x=-q[5];
      if(stockMast(model.asset))stockClosure(arm.jaws,q[6],d.jaw_travel_m);
      else arm.jaws.forEach((jaw,k)=>{if(jaw)jaw.position.z=-(k?1:-1)*(.018+q[6]*d.jaw_travel_m);});
    });
    if(rig.provincial){
      const roll=held?.['底盘行驶']??(drive?p:undefined);
      const manual=held?.['舵轮转向']??(action==='舵轮转向'?wave:undefined);
      rig.provincial(galleryState?galleryState.forward+galleryState.scrollX:0,
        galleryState?-(galleryState.side+galleryState.scrollY):0,-turn,dt,false,
        manual!==undefined?manual*Math.PI/2:roll!==undefined?0:undefined,
        roll!==undefined?8*Math.PI*roll:undefined);
    }
    // Gallery +side is -Z. Module 0 sits at +Z, matching gallery channel 0.
    rig.steering.forEach((node,i)=>{if(node)node.rotation.y=clock?(action==='舵轮转向'?wave*.65:0)+(gallery?.steer(i)??0):demo?Math.sin(t*.9)*.65:0;});
    const nominal=model.leg_nominal_m??.2;let length=demo&&rig.legs?nominal+(model.leg_max_m!-nominal)*(1-Math.cos(t*1.2))*.5:nominal,hip=0,lift=length-nominal;
    if(motion){
      ({length,hip,lift}=motion);
      asset.rotation.z=motion.tilt;
      if(step.current){
        step.current.visible=action==='登阶';
        step.current.position.x=.5-.46*THREE.MathUtils.smoothstep(p,.38,.65);
        step.current.position.y=sizing.floor-lift+(model.step_climb_m??0)/2;
      }
    }else if(clock)lift=0;
    else if(demo&&rig.legs?.kind==='serial'){
      // Serial legs, 8 s cycle: the legs pump for 5 s, then tuck while the hips make one full turn.
      const cycle=t%8;length=cycle<5?nominal+(model.leg_max_m!-nominal)*(1-Math.cos(cycle*Math.PI*.8))*.5:nominal;lift=length-nominal;
      if(cycle>=5){const s=(cycle-5)/3,tuck=Math.min(1,s/.15,(1-s)/.15);length=nominal+((model.leg_min_m??.12)-nominal)*tuck;
        const p=Math.max(0,Math.min(1,(s-.12)/.76));hip=-Math.PI*2*p*p*(3-2*p);lift=0;}
    }
    if(rig.legs)poseLegs(rig.legs,[length,length],rig.wheels,hip);
    if(motion&&action==='自行翻正'){
      const parent=body.current!;
      parent.updateWorldMatrix(true,false);
      const floor=bounds.setFromObject(asset).min.y;
      const matrix=parent.matrixWorld.elements;
      lift=sizing.floor+(matrix[13]-floor)/matrix[5];
    }
    for(const rotor of rig.rotors)if(demo&&!clock)rotor.rotation.y+=dt*24;
    const head=three?exchange?.swap:undefined;
    const gun=head?.gun??cadPitch??rig.pitch;
    if(gallery){
      gallery.optics=swapping?undefined:three?exchange?.optics:rig.optics;
      gallery.barrel=dual?.module??gun;
      gallery.ready=!swapping&&(dual?Number.isFinite(shotAge):!!gun);
    }
    if(clock&&!dual&&shot.current&&gun){
      const age=(p*4)%1;
      shot.current.visible=!swapping&&!firing&&action==='发射'&&age<.65;
      if(shot.current.visible){
        const v=shot.current.position,outlet=head?head.muzzle:muzzle;
        gun.updateWorldMatrix(true,false);
        if(outlet)outlet.getWorldPosition(v);
        else v.set(model.muzzle_reach_m??0,model.slot===2774?.01:0,0).applyMatrix4(gun.matrixWorld);
        v.addScaledVector(shot.current.up.set(1,0,0).transformDirection(gun.matrixWorld),age*1.4);
        body.current!.worldToLocal(v);
      }
    }
    if(body.current){const scale=THREE.MathUtils.damp(body.current.scale.x,sizing.scale,5,dt);body.current.scale.setScalar(scale);body.current.position.set(-sizing.center.x*scale*(1-(galleryState?.course??0)),(-sizing.floor+(rig.legs||motion?lift:0))*scale+(model.role==='aerial'&&demo?.08+.035*Math.sin(t):0),-sizing.center.z*scale);}
  },-.5);
  return <group ref={body} scale={initialScale.current} position={[-sizing.center.x*sizing.scale,-sizing.floor*sizing.scale,-sizing.center.z*sizing.scale]}><primitive object={asset}/>
    {workshop&&<primitive object={workshop.root}/>}
    {clock&&!clock.gallery&&!!model.step_climb_m&&<mesh ref={step} visible={false} receiveShadow>
      <boxGeometry args={[.56,model.step_climb_m,.64]}/><meshStandardMaterial color="#504267"/>
    </mesh>}
    {dual?<HeavyPreviewRound ball={shot}/>:clock&&<mesh ref={shot} visible={false}><sphereGeometry args={[.0085,12,8]}/><meshBasicMaterial color={model.role==='infantry'||model.role==='sentry'?'#baff52':'#ffcc79'}/></mesh>}</group>;
}

function CameraRig({rotate,reset,framing=1,side=false}:{rotate:boolean;reset:number;framing?:number;side?:boolean}){
  const controls=useRef<Controls>(null),{camera,size}=useThree();
  useLayoutEffect(()=>{
    const distance=framing*Math.max(2.9,2.65/Math.max(size.width/size.height,.6));
    if(side)camera.position.set(-distance*.43,distance*.60,distance*1.10);
    else camera.position.set(distance*.8,distance*.52,distance*.9);
    camera.lookAt(0,.8,0);controls.current?.target.set(0,.8,0);controls.current?.update();
  },[camera,size.width,size.height,reset,framing,side]);
  return <OrbitControls ref={controls} makeDefault target={[0,.8,0]} autoRotate={rotate} autoRotateSpeed={.75} enablePan={false} minDistance={2.4} maxDistance={7} minPolarAngle={.3} maxPolarAngle={Math.PI*.48}/>;
}

export function RobotPreview({model,slot,framing=1}:{model:RobotHardware;slot:number;framing?:number}){
  const [team,setTeam]=useState<TeamId>('red'),[rotate,setRotate]=useState(true),[demo,setDemo]=useState(false),[reset,setReset]=useState(0),[attempt,setAttempt]=useState(0),reduced=useReducedMotion();
  const animated=model.role!=='engineer'||model.arm_count>0;
  const concept=model.asset===HEAVY_CONCEPT,playhead=useRef(0),[stage,setStage]=useState(0),[playing,setPlaying]=useState(true);
  return <section className="hangar-preview" aria-label={`${model.name}动态3D展示`}>
    <div className="hangar-preview-top"><span><i/> LIVE MODEL <b>{String(model.slot).padStart(3,'0')}</b></span><div className="hangar-team-switch">{(['red','blue'] as const).map(t=><button key={t} className={team===t?'active':''} aria-label={`${t==='red'?'红':'蓝'}方模型配色`} aria-pressed={team===t} onClick={()=>setTeam(t)} style={{'--team-led':LED_COLORS[t]} as React.CSSProperties}>{t==='red'?'RED':'BLUE'}</button>)}</div></div>
    <PreviewBoundary key={model.asset+attempt} onRetry={()=>{useGLTF.clear(robotAssetUrl(model.asset));setAttempt(n=>n+1);}}><Canvas shadows dpr={[1,1.5]} camera={{fov:33,near:.01,far:40}} gl={{antialias:true,alpha:true}}>
      <hemisphereLight args={['#f3f4ff','#aea59b',1.28]}/>
      <directionalLight position={[3,5,4]} intensity={4.4} castShadow shadow-mapSize={[1024,1024]}
        shadow-camera-left={-1.65} shadow-camera-right={1.65} shadow-camera-top={2.1} shadow-camera-bottom={-1.6}
        shadow-camera-near={3} shadow-camera-far={11} shadow-bias={-.00012} shadow-normalBias={.002}/>
      <directionalLight position={[-3,2,-2]} intensity={2.2} color="#d8e4ff"/>
      <pointLight position={[0,.35,-1]} color={LED_COLORS[team]} intensity={.45}/>
      <mesh position={[0,-.065,0]} receiveShadow><cylinderGeometry args={[1.12,1.18,.12,64]}/><meshStandardMaterial color="#162735" metalness={.6} roughness={.42}/></mesh>
      <mesh rotation={[-Math.PI/2,0,0]} position={[0,.001,0]}><ringGeometry args={[1.01,1.018,96]}/><meshBasicMaterial color="#80dced" transparent opacity={.55}/></mesh>
      <mesh rotation={[-Math.PI/2,0,0]} position={[0,-.002,0]} receiveShadow><circleGeometry args={[1.11,64]}/><meshStandardMaterial color="#13222e" metalness={.45} roughness={.65}/></mesh>
      <gridHelper args={[6,40,'#213f50','#152a37']} position={[0,-.13,0]}/>
      <Suspense fallback={<Html center><div className="hangar-model-loading"><ScanLine size={24}/><span>装载构型…</span></div></Html>}>
        {concept?<HeavyPreview key={team} team={team} demo={demo} playing={playing} playhead={playhead} onStage={setStage}/>
          :<PreviewModel key={model.asset+team} model={model} slot={slot} team={team} demo={demo&&!reduced}/>}
      </Suspense>
      <CameraRig rotate={rotate&&!reduced} reset={reset+model.slot} framing={framing} side={concept&&demo}/>
    </Canvas></PreviewBoundary>
    {concept&&<div className="hc-stages" role="group" aria-label="重装动作演示">{DEMO_STAGES.map(({at,label},i)=>
      <button key={label} aria-pressed={demo&&stage===i} onClick={()=>{playhead.current=at;setStage(i);setPlaying(true);setRotate(false);setDemo(true);}}>{label}</button>)}
      {demo&&<button aria-label={playing?'暂停演示':'继续演示'} onClick={()=>setPlaying(!playing)}>{playing?<Pause size={14}/>:<Play size={14}/>}</button>}
    </div>}
    <div className="hangar-preview-bottom"><span>拖动旋转 · 滚轮缩放{demo?' · 机构动作演示':''}</span><div>
      <button aria-label="自动旋转" aria-pressed={rotate} className={rotate?'active':''} onClick={()=>setRotate(!rotate)}><RotateCw size={15}/></button>
      <button aria-label="机构演示" aria-pressed={demo} disabled={!animated} className={demo?'active':''} onClick={()=>{if(concept){playhead.current=0;setStage(0);setPlaying(true);setRotate(false);}setDemo(!demo);}}><Wrench size={15}/></button>
      <button aria-label="重置3D视角" onClick={()=>setReset(n=>n+1)}><ScanLine size={15}/></button>
    </div></div>
  </section>;
}
