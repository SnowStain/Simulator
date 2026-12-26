import {bindDogleg} from './dogleg';
import {batchCoreMetal,batchDroneRotors,batchMatchJoints,batchMeasuredFloor,batchRuneLamps,batchSidePlates,sortMatchSurfaces} from './matchBatches';
import {bindFoldingOmni} from './foldingOmni';
import {bindStockMotion} from './stockMotion';
import {stockMast} from './stockGripper';
import {ResourceStation} from './ResourceStation';
import {SupplyTags} from './SupplyTags';
import {CommandView} from './commandView';
import {DroneWake} from './droneWake';
import {HangarDeck,droneSeatHeight,droneSeatOffset} from './HangarDeck';
import {FortressWarning} from './FortressWarning';
import {Component,Suspense,memo,useEffect,useLayoutEffect,useMemo,useRef,type MutableRefObject,type ReactNode} from 'react';
import {Canvas,useFrame,useThree,type ThreeEvent} from '@react-three/fiber';
import {OrbitControls,useGLTF,useTexture,Html} from '@react-three/drei';
import * as THREE from 'three';
import type {CameraMode,Drone,Frame,RenderFeed,Robot,TeamId} from './types';
import {frameSeason,is42} from './types';
import type {IntroSegment} from './intro';
import {TEAM_COLORS} from './types';
import {terrainHeight} from './terrain';
import {isJumpView,JumpApproach} from './jumpApproach';
import {Effects,pulse} from './effects';
import {CombatText,MechanismHud,PickupHud,RobotHud,RuneBoard,RuneBurst,StructureHud,alignBillboards} from './hud';
import {chassisLighting,cloneForTeam,LED_COLORS,SHELL} from './teamMaterials';
import {assemblyExitLeft} from './pilotHud';
import {Venue} from './venue';
import type {ArenaAudio} from './media';
import {FPV_EYE_LIFT,beginSceneFrame,endSceneFrame,dampFactor,displayRate,feedAlpha,liveAlpha,robotWorld} from './world';
import {fpvResolutionScale} from './logistics';
import {createEyeMount,createShakeState,eyeMountStep,shakeOf,type EyeMount,type ShakeState} from './cockpitMotion';
import {lobScope,pilotAim} from './scope';
import {useSightRenderer,SightRig} from './sight';
import {legRig,poseLegs,applyArmorNumber} from './robotRig';
import {bindBalanceFall} from './balanceFall';
import {bindHeavyConcept,HEAVY_CONCEPT,HEAVY_DUAL,heavyUnit,heavyWorking,poseHeavyFrame} from './heavyConcept';
import {bindDualHeavy} from './dualHeavy';
import {runeActive,runeArmLight} from './runeLights';
import {useRobotScene,isCustomAsset} from './customModels';
import {batchStaticStructure} from './rigidMeshes';
import {bindRobotLod,fieldDetailNodes,STEP_FIELD,STEP_OUTPOST,PREVIOUS_STEP_FIELD} from './robotLod';
import {DART_ASSET,STATION_ASSET,createDartFleet,createDartStation,removeStaticDartStations} from './dartStations';
import {BASE_RECEIVER,bindDartDetector,restoreBaseCrown} from './baseCrown';
import {BASE_STICKER,DETECTOR_STICKER,installBaseStickers} from './baseStickers';
import {updateDartFlights} from './dartScene';
import {MapDetails,StructureDetails} from './fieldDetails';
import {createTechCore} from './techCore';
import {concreteSurface,disposeSurface,floorSurface,type SurfaceSet} from './fieldSurfaces';
import {ArenaLighting,ArmourHalos,fieldLighting} from './arenaLighting';

type Controls=React.ElementRef<typeof OrbitControls>;
// Default framing of the rulebook broadcast: elevated over the long side, field below the scoreboard.
// Every preset eye is 15 % higher than the previous framing: the field reads better from above.
const BROADCAST_EYE:[number,number,number]=[0,20.5,21.3],BROADCAST_TARGET:[number,number,number]=[0,0,-1.2];
// Broadcast uses the 42° lens of the rulebook stream; a pilot gets a 64° field of view
// (80° read as too wide: the field edge pulled the eye off the crosshair).
const BROADCAST_FOV=42,FPV_FOV=64;
// A spectator's eye eases toward the engine turret at up to this rate (rad/s). A pilot's eye takes
// the engine gimbal angle directly, matching the barrel model frame for frame. 9.6 is the old 8 +
// 20 %, so the observer camera keeps a tighter line on the gun without any extra frame cost.
const EYE_RATE=9.6;
// Ceilings are 15 % higher too: the broadcast preset and the first-person eye both look down on
// the field from further up.
const CINEMATIC_EYE=27.6,FOLLOW_EYE=4.4;
// The overhead camera leaves the top of the canvas to the broadcast plates: the field is framed at
// 80 % of the size that would just fit, so its far edge never sits under them.
const TOP_SCAN_SCALE=.8;
// A 2027 heavy robot rides its arm instead of a barrel until the launcher is fitted. The barrel line
// sits at the top of the hull and put the eye a metre up, which read as far too high for an arm view,
// so the arm view is a low camera just ahead of the arm mast: it looks over the reach with the gripper
// at the edge of the frame instead of staring into the tower it is mounted on.
const ARM_EYE_M=0.5,ARM_EYE_FORWARD=.15;
// The boom the working heavy is watched from: the model publishes the lift's world pivot and its reach
// axis every frame, so the view turns with the big arm and is never steered by the wrist or the jaws.
const ARM_BOOM_LOOK=3.2;
// Work camera: while the heavy's arm is mining or feeding a core, the driver watches the machine from
// behind its shoulder instead of from inside it — the gripper's relation to the core is the thing
// being judged, and that is impossible to read from the arm's own eye.
// The chase camera the 跟随 mode and the heavy's mining/feeding view share: this far behind the
// chassis heading, this high above the point of interest.
const FOLLOW_BACK=4;
// How fast the follower's bearing copies the turret. A gun that tracks a target sweeps tens of
// degrees a second even while the hull stands still; the spectator view is meant to read where it
// points, not to be dragged along with every slew, so the bearing is eased at this rate.
const FOLLOW_YAW_RATE=2.2;
// Drones are a fraction of a chassis: the chase eye sits closer and lower so the small body fills
// the frame instead of reading as a dot under a broadcast-wide shot.
const DRONE_FOLLOW_BACK=1.7,DRONE_FOLLOW_EYE=.9;
// Yaw of an engine body quaternion ([i,j,k,w], Z up), used when a drone is slow enough that its
// velocity says nothing about where its nose points.
const droneYaw=(q?:number[])=>{
  if(!q||q.length<4)return 0;
  const [x,y,z,w]=q;
  return Math.atan2(2*(w*z+x*y),1-2*(y*y+z*z));
};
// The drone a hangar's follow camera rides: the one already airborne, else the next best body.
const leadDrone=(r?:Robot|null)=>r?.drones?.find(d=>d.state==='flying')??r?.drones?.find(d=>d.state==='docked')??r?.drones?.find(d=>d.state==='down')??r?.drones?.[0]??null;
const droneHangar=(id:string)=>/-d\d+$/.test(id)?id.slice(0,id.lastIndexOf('-d')):null;
function droneOnField(frame:Frame,id:string){
  for(const robot of frame.robots){
    const drone=robot.drones?.find(d=>d.id===id);
    if(drone)return {robot,drone};
  }
  return null;
}
const workEyeAt=new THREE.Vector3();
// Shared up axis for `setFromUnitVectors`, which only reads its arguments: the rune rigs rebuild
// their beams every frame, so allocating a fresh one there was pure garbage.
const Y_UP=new THREE.Vector3(0,1,0);
// A camera change eases over this long, so switching first person → follow → broadcast reads as one
// move instead of a cut.
const TRANSITION_S=.5;
const armBooms=new Map<string,{at:THREE.Vector3;dir:THREE.Vector3}>();
// Stable tuples: a fresh array on every React render would make R3F resize the renderer each frame.
const BROADCAST_DPR:[number,number]=[1,1.2],FPV_DPR:[number,number]=[.8,1];
// Adaptive resolution trades pixels for frames only when frames are genuinely too slow: below this
// frame time the field keeps its full device-pixel-ratio cap, and a step down never goes past
// `SLOW_FLOOR` of that cap. The thresholds are absolute wall-clock times so they mean the same on a
// 60 Hz and a 240 Hz panel.
const SLOW_FRAME_S=1/45,FAST_FRAME_S=1/70,SLOW_FLOOR=.75,FPV_TARGET=144;
// Zone tints are read every frame; parsing the palette strings there would be pure churn.
const ZONE_TINTS={red:new THREE.Color(TEAM_COLORS.red),blue:new THREE.Color(TEAM_COLORS.blue),neutral:new THREE.Color('#d4b57c')};
const point=(r:{x:number;y:number;z?:number},h=0,width=28,height=15)=>new THREE.Vector3(r.x-width/2,(r.z||0)+h,r.y-height/2);
// Shortest signed difference between two wrapped yaw angles.
// Cockpit eye height: the spring, its dead-band and the sub-stepping live in `eyeLiftStep`. A respawn
// (a new machine, or a teleport-sized jump in the reported height) re-seeds the ride instead of gliding
// across the field, so the lens never sweeps through the world on the way.
const lastEyeRaw={y:0};
const eyeLiftFor=(mount:EyeMount,id:string,target:number,vz:number,dt:number)=>{
  lastEyeRaw.y=target;
  return eyeMountStep(mount,id,target,vz,dt);
};
const yawDelta=(from:number,to:number)=>{const d=(to-from+Math.PI)%(Math.PI*2);return (d<0?d+Math.PI*2:d)-Math.PI;};
// The barrel's world yaw and pitch. The engine reports the gimbal angles in the hull frame, so a
// camera that used them directly would disagree with the barrel whenever the chassis sat on a
// ramp, climbed a step or tipped. Carrying the local angles through the hull attitude keeps the
// first-person lens exactly on the bore line.
// Two results are needed per frame (this sample and the previous one), so the answer is written into
// one of two slots instead of handed back as a fresh object: this runs on every rendered frame.
const barrelSlots=[{yaw:0,pitch:0},{yaw:0,pitch:0}];
const barrelView=(r:Robot,slot=0)=>{
  const out=barrelSlots[slot];
  out.yaw=r.aim??r.heading??0;out.pitch=r.pitch??0;
  const q=r.quaternion;
  if(!q||q.length!==4)return out;
  const localYaw=(r.aim??r.heading??0)-(r.heading??0),pitch=r.pitch??0,cos=Math.cos(pitch);
  const vx=Math.cos(localYaw)*cos,vy=Math.sin(localYaw)*cos,vz=Math.sin(pitch);
  const [qx,qy,qz,qw]=q;
  const tx=2*(qy*vz-qz*vy),ty=2*(qz*vx-qx*vz),tz=2*(qx*vy-qy*vx);
  const x=vx+qw*tx+qy*tz-qz*ty,y=vy+qw*ty+qz*tx-qx*tz,z=vz+qw*tz+qx*ty-qy*tx;
  out.yaw=Math.atan2(y,x);out.pitch=Math.asin(Math.max(-1,Math.min(1,z)));
  return out;
};
const colors={red:new THREE.Color(LED_COLORS.red),blue:new THREE.Color(LED_COLORS.blue)},WHITE=new THREE.Color('#ffffff');
const toHeight=(frame:Frame,x:number,y:number)=>terrainHeight(frame.arena,x,y);
// The diagnostics record republished every frame (see the `arenaMotion` publisher in the director).
const arenaMotion={alpha:1,alphaRaw:1,age:0,pace:null as number|null,aimYaw:0,aimPitch:0,corrYaw:0,cmdYaw:0,mode:'',eyeY:0,eyeRawY:0,  steerRuns:0,steerStep:0,frameNo:0,frame:null as import('./types').Frame|null};

// Structures are static scenery with a few named hinges, so they are merged by material as soon as
// they are cloned: the field and the two bases are most of the draw calls in a broadcast frame.
// The field map is left as loaded: its materials are restyled by name and carry baked contact shadows per material.
// Picked-up energy units are scenery too, and forty tiny parts each; they merge but keep their shadows.
const STRUCTURE_ASSET=/^\/assets\/(?:base-|outpost-|tech-core-|rune-)/,PROP_ASSET=/^\/assets\/energy-unit-/;
function stepMap(frame:Frame|null|undefined){
  const arena=frame?.arena as (Frame['arena'] & {field_geometry?:{player_terrain?:boolean}})|undefined;
  return arena?.field_geometry?.player_terrain===true?STEP_FIELD:PREVIOUS_STEP_FIELD;
}
function hasStepField(frame:Frame){return frame.arena.asset==='/assets/map-rmuc2027.glb'&&!!frame.teams.red.resource_units&&!!frame.teams.blue.resource_units;}
// The three sockets sit on #4449640; #4491234 raises the front seat.
// The real side plate's origin is the face centre. Fit its actual lowest
// point including the housing, instead of reusing the old 12 mm proxy.
function stepLowerArmour(root:THREE.Object3D){
  const lower=new THREE.Group();lower.name='StepLowerArmour';
  const vertex=new THREE.Vector3();
  for(const i of [0,1,2]){
    const mount=root.getObjectByName('LowerArmor_'+i);
    if(!mount)continue;
    let bottom=Infinity;
    for(const mesh of [...mount.children]){
      if(mesh.name.startsWith('WeakSpot')){mount.remove(mesh);continue;}
      if(!(mesh instanceof THREE.Mesh))continue;
      const p=mesh.geometry.getAttribute('position');
      mesh.updateMatrix();
      for(let j=0;j<p.count;j++)bottom=Math.min(bottom,vertex.fromBufferAttribute(p,j)
        .applyMatrix4(mesh.matrix).applyQuaternion(mount.quaternion).y);
    }
    if(Number.isFinite(bottom)){
      const seat=i===0?.281109:.278;
      mount.position.setY(0).setLength(.29924855495773437).setY(seat-bottom);
    }
    lower.add(mount);
  }
  lower.visible=false;
  return batchStaticStructure(lower);
}
function useAsset(url:string,team?:TeamId,part?:THREE.Object3D,originalBase?:THREE.Object3D){
  const scene=useRobotScene(url);
  const asset=useMemo(()=>{const clone=cloneForTeam(scene,team);
    if(url===STEP_FIELD||url===PREVIOUS_STEP_FIELD){
      // Detach from this clone only. The structure renderers pose their own
      // team-tinted copies of these groups using the existing engine transforms.
      removeStaticDartStations(clone);
      for(const name of ['StepBase_red','StepBase_blue','StepOutpost_red','StepOutpost_blue'])clone.getObjectByName(name)?.removeFromParent();
    }
    if(url===STEP_OUTPOST){
      // The STEP meshes are already batched. Only the fixed body faces the
      // other way on blue. Both rotors use the absolute referee azimuth.
      if(team==='blue')clone.getObjectByName('FixedTower')!.rotation.y=Math.PI;
      clone.traverse(o=>{
        if(o instanceof THREE.Mesh&&o.material instanceof THREE.MeshStandardMaterial){
          if(o.material.name==='TeamGlowOutpost'||o.name==='DartGuideLight')o.material.toneMapped=false;
          if(o.material.name==='TeamGlowOutpost')o.material.emissiveIntensity=1;
        }
      });
      return clone;
    }
    if(part&&url==='/assets/base-ch4.glb'){
      const root=clone.getObjectByName('Base');
      if(root){
        const keep=['LowerArmor_0','LowerArmor_1','LowerArmor_2','TopArmor_0','TopArmor_1','TopArmor_2'];
        for(const child of [...root.children])if(!keep.includes(child.name))root.remove(child);
        const lower=part.children.some(n=>n.userData.stepSolid)?stepLowerArmour(root):null;
        const skin=cloneForTeam(part,team);
        if(lower&&originalBase&&team)restoreBaseCrown(root,skin,originalBase,team);
        const rig=batchStaticStructure(clone);
        if(lower)rig.add(lower);
        skin.position.set(0,0,0);skin.quaternion.identity();
        rig.add(skin);
        return rig;
      }
    }
    if(STRUCTURE_ASSET.test(url))return batchStaticStructure(clone);
    if(PROP_ASSET.test(url))return batchStaticStructure(clone,{trimShadows:false});
    return clone;},[scene,team,url,part,originalBase]),gl=useThree(state=>state.gl);
  // A newly loaded caster also invalidates the cached shadow while paused.
  useEffect(()=>{gl.shadowMap.needsUpdate=true;},[gl,asset]);
  return asset;
}

type FieldLight=ReturnType<typeof fieldLighting>;
function RobotModel({id,role,team,url,feed,selected,onSelect,hidden,bounce}:{bounce:FieldLight;id:string;role:string;team:TeamId;url:string;feed:MutableRefObject<RenderFeed>;selected:string;onSelect:(id:string)=>void;hidden?:boolean}){
  const asset=useAsset(url,team),group=useRef<THREE.Group>(null),body=asset.getObjectByName('Chassis'),turret=asset.getObjectByName('Turret'),pitch=asset.getObjectByName('GunPitch');
  const poseNow=useMemo(()=>new THREE.Quaternion(),[]),poseOld=useMemo(()=>new THREE.Quaternion(),[]),posePos=useMemo(()=>new THREE.Vector3(),[]);
  useLayoutEffect(()=>{
    const clearNumbers=applyArmorNumber(asset,id.slice(id.lastIndexOf('-')+1));
    const clearPlates=isCustomAsset(url)?undefined:batchSidePlates(asset);
    return ()=>{clearPlates?.();clearNumbers();};
  },[asset,id,url]);
  useEffect(()=>()=>{armBooms.delete(id);},[id]);
  const lift=asset.getObjectByName('GunElevator'),shoulder=asset.getObjectByName('ArmShoulder'),forearm=asset.getObjectByName('ArmForearm');
  const arms=useMemo(()=>['','Aux_'].map(prefix=>{const get=(n:string)=>asset.getObjectByName(prefix+n);const slew=get('ArmSlew');return slew?{slew,lift:get('ArmLift')!,stage:get('ArmMastStage')!,reach:get('ArmReach')!,yaw:get('ArmWristYaw')!,pitch:get('ArmWristPitch')!,roll:get('ArmWristRoll')!,jaws:[get('GripperJaw_0'),get('GripperJaw_1')],liftRest:get('ArmLift')!.position.y}:null;}),[asset]);
  // Scratch vectors for the boom the first-person arm view follows.
  const boomAt=useMemo(()=>new THREE.Vector3(),[]),boomDir=useMemo(()=>new THREE.Vector3(),[]),boomQuat=useMemo(()=>new THREE.Quaternion(),[]);
  const steering=useMemo(()=>[0,1,2,3].map(k=>asset.getObjectByName('SteerModule_'+k)),[asset]);
  const foldMasts=useMemo(()=>{const nodes:THREE.Object3D[]=[];asset.traverse(o=>{if(o.name.startsWith('FoldMast_'))nodes.push(o);});return nodes;},[asset]);
  const legs=useMemo(()=>legRig(asset),[asset]);
  const foldOmni=useMemo(()=>bindFoldingOmni(asset),[asset]);
  const dogleg=useMemo(()=>bindDogleg(asset),[asset]);
  const carried=[asset.getObjectByName('CarriedUnit_0'),asset.getObjectByName('CarriedUnit_1')];
  const heldUnit=useRef<THREE.Group>(null),unitAsset=useAsset('/assets/energy-unit-ch4.glb');
  const mast=useMemo(()=>stockMast(url)?bindStockMotion(asset):null,[url,asset]);
  const concept=useMemo(()=>url===HEAVY_CONCEPT?bindHeavyConcept(asset,heavyUnit()):null,[url,asset]);
  const dual=useMemo(()=>url===HEAVY_DUAL?bindDualHeavy(asset):null,[url,asset]);
  const rotorNodes=useMemo(()=>{const nodes:THREE.Object3D[]=[];asset.traverse(o=>{if(o.name.startsWith('Rotor_')&&!(o instanceof THREE.Mesh))nodes.push(o);});return nodes;},[asset]);
  const wheelNodes=useMemo(()=>{const nodes:THREE.Object3D[]=[];asset.traverse(o=>{if(/^Wheel_\d+$/.test(o.name)&&!(o instanceof THREE.Mesh))nodes.push(o);});return nodes.sort((a,b)=>Number(a.name.slice(6))-Number(b.name.slice(6)));},[asset]);
  useEffect(()=>{
    const plates:THREE.Mesh[]=[];
    asset.traverse(o=>{
      if(o instanceof THREE.Mesh&&o.name==='SideArmorLamps'){
        if(!o.geometry.boundingBox)o.geometry.computeBoundingBox();
        plates.push(o);
      }
    });
    bounce.plates.set(id,plates);
    bounce.axles.set(id,concept?.wheels??wheelNodes);
    return ()=>{bounce.axles.delete(id);bounce.plates.delete(id);};
  },[asset,id,bounce,wheelNodes,concept]);
  const ring=useRef<THREE.Mesh>(null),shield=useRef<THREE.Mesh>(null);const lastPosition=useRef(new THREE.Vector3());
  const lighting=useMemo(()=>chassisLighting(asset),[asset]);
  const balanceFall=useMemo(()=>bindBalanceFall(url,asset,legs,wheelNodes),[url,asset,legs,wheelNodes]);
  const updateDetail=useMemo(()=>bindRobotLod(asset),[asset]);
  useLayoutEffect(()=>{
    if(!isCustomAsset(url))return batchMatchJoints(asset,url===HEAVY_DUAL);
  },[asset,url]);
  const gunRest=useMemo(()=>pitch?.position.clone(),[pitch]);
  // RMUC 2027 heavy robots: the modular 42 mm launcher appears once it is fitted at the workbench.
  const launcherModule=asset.getObjectByName('LauncherModule');
  useFrame(({clock,camera,gl},dt)=>{const f=feed.current.frame;if(!f||!group.current)return;const r=f.robots.find(r=>r.id===id);if(!r)return;
    const physicalAlive=r.role==='aerial'||r.alive;
    const old=feed.current.previous?.robots.find(r=>r.id===id)||r;
    const alpha=liveAlpha(feed.current);
    // Same velocity-continuous sampler the first-person eye uses, so the hull under a pilot's lens
    // cannot drift away from the camera by the difference between a straight line and the real path.
    robotWorld(feed.current,r,alpha,posePos);group.current.position.copy(posePos);
    // R3F's viewport.dpr stays fixed when the feed or frame budget changes.
    // Select the mesh for the real drawing buffer, keeping our own rig intact.
    updateDetail(camera,posePos,gl.domElement.height,!!hidden);
    if(r.quaternion){const a=r.quaternion,b=old.quaternion||a;poseNow.set(-a[0],-a[2],-a[1],a[3]).normalize();poseOld.set(-b[0],-b[2],-b[1],b[3]).normalize();
      // `slerp` only normalises its linear branch: a phase past the newest sample (the frame
      // compensation) would otherwise leave a non-unit quaternion, and Three reads that as a scaled
      // rotation matrix, so the hull visibly swelled and skewed for a few frames per packet.
      group.current.quaternion.copy(poseOld.slerp(poseNow,alpha)).normalize();}else group.current.rotation.y=-r.heading;
    // Turret and gun are posed with the same interpolation the first-person eye uses, so the view
    // and the barrel hold an identical yaw and pitch on every rendered frame.
    const aimNow=(old.aim??r.aim??0)+yawDelta(old.aim??r.aim??0,r.aim??0)*alpha;
    const headingNow=(old.heading??r.heading??0)+yawDelta(old.heading??r.heading??0,r.heading??0)*alpha;
    if(turret)turret.rotation.y=-(aimNow-headingNow);
    if(pitch)pitch.rotation.z=(old.pitch??0)+((r.pitch??0)-(old.pitch??0))*alpha;
    foldOmni(r.transform_progress??0);
    if(pitch&&gunRest)pitch.position.x=gunRest.x-pulse('shot:'+id,is42(r.role)?.22:.08)*(is42(r.role)?.06:.015);
    if(launcherModule)launcherModule.visible=r.launcher==='fitted'||r.launcher==='installed';
    if(concept)poseHeavyFrame(concept,f,feed.current.previous,r,old,alpha,headingNow-aimNow,
      old.pitch+(r.pitch-old.pitch)*alpha,!!hidden,displayedSeats.get(feed));
    dual?.live(f,feed.current.previous,r,old,alpha,headingNow-aimNow,
      old.pitch+(r.pitch-old.pitch)*alpha,!!hidden,displayedSeats.get(feed));
    // Mirrored model: engine wheel index k sits at model index k^1 (four wheels) or 1-k (two).
    const hardware=f.robot_models?.[String(r.model_slot??r.slot)];
    // Steering and suspension are drawn with the same phase as everything else. Taken raw they changed
    // only when a snapshot landed, so every wheel of a wheel-legged chassis stepped its angle and its
    // travel 20 times a second — a shake that no other part of the body had.
    const steerAt=(k:number)=>r.steering_angles?(old.steering_angles?old.steering_angles[k]+yawDelta(old.steering_angles[k],r.steering_angles[k])*alpha:r.steering_angles[k]):0;
    const suspAt=(k:number)=>r.suspension?(old.suspension?old.suspension[k]+(r.suspension[k]-old.suspension[k])*alpha:r.suspension[k]):0;
    steering.forEach((node,i)=>{if(node&&r.steering_angles)node.rotation.y=-steerAt(i^1);});
    const twoWheel=wheelNodes.length===2;
    const travel=lastPosition.current.distanceTo(posePos);if(travel<1)for(const [i,node] of wheelNodes.entries()){const k=twoWheel?1-i:i^1;node.rotation.z-=r.wheel_angular_velocity?r.wheel_angular_velocity[k]*dt:travel/(hardware?.wheel_radius_m||((r.model_slot??r.slot)===1?.09:(r.model_slot??r.slot)===2||(r.model_slot??r.slot)===7?.085:(r.model_slot??r.slot)===4?.08:.075));if(legs)continue;if(r.suspension)node.position.y=(hardware?.wheel_radius_m||((r.model_slot??r.slot)===1?.09:(r.model_slot??r.slot)===2||(r.model_slot??r.slot)===7?.085:(r.model_slot??r.slot)===4?.08:.075))+(hardware?.suspension_rest_m||.09)-suspAt(k);if(steering[i]&&r.suspension)node.position.y=-suspAt(k)+(hardware?.suspension_rest_m||.09);}lastPosition.current.copy(posePos);
    dogleg?.live(hardware?.suspension_rest_m??.09,r.suspension?suspAt:null);
    if(legs&&r.legs){
      // Legs follow the frame interpolation; a whole hip turn dropped by the engine is not replayed.
      const was=old.legs??r.legs,turn=(r.hip_angle??0)-(old.hip_angle??r.hip_angle??0),wrapped=turn-Math.round(turn/(2*Math.PI))*2*Math.PI;
      poseLegs(legs,r.legs.map((l,k)=>was[k]+(l-was[k])*alpha),wheelNodes,(r.hip_angle??0)-wrapped*(1-alpha));
    }
    const ext=(old.arm_extension??0)+((r.arm_extension??0)-(old.arm_extension??0))*alpha;
    if(mast)mast.pose(f,feed.current.previous,r,old,alpha);
    else arms.forEach((arm,index)=>{if(!arm)return;const now=(index===0?r.arm_joints:r.arm2_joints),was=(index===0?old.arm_joints:old.arm2_joints);
      // Arm joints follow the same phase as the body: a raw snapshot made the boom and the gripper jump
      // between poses 20 times a second while the chassis they are mounted on slid smoothly.
      const q=now?now.map((v,k)=>was&&was[k]!=null?was[k]+(v-was[k])*alpha:v):[0,0,.22+.48*ext,0,ext>.5?0:-1.57,0,0];
      // Robot GLBs are mirrored across their X-Z plane relative to the engine frame (as the
      // turret's -yaw shows): rotations about vertical and forward axes change sign.
      arm.slew.rotation.y=-q[0];arm.lift.position.y=arm.liftRest+q[1];arm.stage.position.y=q[1]/2;arm.reach.position.x=q[2];arm.yaw.rotation.y=-q[3];arm.pitch.rotation.z=-q[4];arm.roll.rotation.x=-q[5];
      arm.jaws.forEach((jaw,k)=>{if(jaw)jaw.position.z=-(k?1:-1)*(.018+q[6]*.032);});});
    // Publish the boom once the arm is posed: the lift's world pivot and its reach axis (model +x is
    // the direction the reach extends). Only the chassis a pilot sits in needs it, so the extra world
    // matrix update stays on one robot per frame, and the published copy is eased like the view.
    const boom=dual?{lift:dual.waist}:concept?{lift:concept.yaw}:arms[r.unit_pickup?.arm===1?1:0];
    if(boom&&hidden&&role==='heavy'){
      group.current.updateWorldMatrix(true,true);
      boom.lift.getWorldPosition(boomAt);
      boom.lift.getWorldQuaternion(boomQuat);
      boomDir.set(1,0,0).applyQuaternion(boomQuat).normalize();
      const known=armBooms.get(id);
      if(!known)armBooms.set(id,{at:boomAt.clone(),dir:boomDir.clone()});
      else{
        known.at.lerp(boomAt,dampFactor(14,dt));
        known.dir.lerp(boomDir,dampFactor(10,dt)).normalize();
      }
    }
    for(const node of rotorNodes)node.rotation.y+=dt*((r.motor_power_w??(r.z>.5?1000:0))>100?90:0);
    if(body&&!r.quaternion){body.rotation.z=physicalAlive?Math.sin(clock.elapsedTime*8+r.slot)*.006:-.08;body.position.y=physicalAlive?Math.min(.025,r.vx*r.vx*.001):-.08;}
    if(lift)lift.position.y=r.transform_allowed?-(hardware?.muzzle_z_m??.4)+r.muzzle_height_m!:r.crouched?-.265:0;
    for(const node of foldMasts){const rest=node.userData.rest_height_m??.30,height=rest+((node.userData.folded_height_m??.08)-rest)*(r.transform_progress??0);node.scale.y=height/rest;node.position.y=(node.userData.base_z_m??.10)+height/2;}
    if(shoulder)shoulder.rotation.z=ext*.72;
    if(forearm)forearm.rotation.z=ext*2.47;
    if(heldUnit.current){const selectedTip=r.unit_pickup?.arm===1?r.arm2_tip:r.arm_tip;const held=r.unit_pickup?.held&&r.alive&&selectedTip;heldUnit.current.visible=!!held;
      if(held){group.current.updateWorldMatrix(true,false);const tip=point({x:selectedTip![0],y:selectedTip![1],z:selectedTip![2]},0,f.arena.width,f.arena.height);
        heldUnit.current.position.copy(group.current.worldToLocal(tip));
        const q=(r.unit_pickup?.arm===1?r.arm2_joints:r.arm_joints)||[0,0,0,0,0,0,0],yaw=q[0]+q[3],pitch=q[4];
        heldUnit.current.quaternion.setFromUnitVectors(new THREE.Vector3(1,0,0),new THREE.Vector3(Math.cos(yaw)*Math.cos(pitch),-Math.sin(pitch),Math.sin(yaw)*Math.cos(pitch)));}}
    if(!mast)carried.forEach((node,i)=>{if(node)node.visible=i<r.carried_units;});
    lighting.power(physicalAlive,r.hp,r.max_hp);
    // Team light bars breathe slightly and flare on a hit, so they read as running hardware
    // rather than a flat painted stripe.
    const hit=pulse(id,.18),breathe=1+.16*Math.sin(clock.elapsedTime*5.5+id.length);
    if(physicalAlive)for(const g of lighting.lamps){
      g.m.emissive.copy(g.emissive).lerp(WHITE,hit*.7);
      g.m.emissiveIntensity=g.intensity*breathe*(1+hit*3);
    }
    if(ring.current){ring.current.visible=selected===id&&!hidden;ring.current.rotation.z=clock.elapsedTime*.2;}
    if(shield.current){shield.current.visible=r.alive&&r.shield>0&&!hidden;const material=shield.current.material as THREE.MeshBasicMaterial;material.opacity=.08+Math.sin(clock.elapsedTime*8)*.025;}
    // The first-person eye sits in the gimbal, so the turret and its barrel are dropped while the
    // robot is driven from inside; the hull stays on screen, which is what a pilot expects to see
    // when they look down at their own chassis.
    if(turret)turret.visible=!hidden;
    balanceFall?.(group.current,feed.current,r,old,alpha);
    group.current.visible=true;
  });
  const select=(e:ThreeEvent<PointerEvent>)=>{e.stopPropagation();onSelect(id);};
  return <group ref={group} name={'robot:'+id} onPointerDown={select}>
    <primitive object={asset}/>
    {(role==='engineer'||role==='heavy')&&<>{!concept&&!mast&&!dual&&<group ref={heldUnit} visible={false}>
      <primitive object={unitAsset} rotation={[0,0,-Math.PI/2]}/>
    </group>}<PickupHud id={id} feed={feed} hidden={hidden}/></>}
    <mesh ref={ring} rotation={[-Math.PI/2,0,0]} position={[0,.024,0]} visible={selected===id}><ringGeometry args={[.75,.79,48]}/><meshBasicMaterial color="#edc27a" transparent opacity={.9} side={THREE.DoubleSide}/></mesh>
    <mesh ref={shield} position={[0,.47,0]} visible={false}><sphereGeometry args={[.82,20,12]}/><meshBasicMaterial color={TEAM_COLORS[team]} transparent opacity={.1} depthWrite={false}/></mesh>
    {/* The muzzle glow and flash use the shared Effects pool. */}
  </group>;
}

// RMUC 2027 aerial robots: each hangar's drones fly as separate bodies (robot.drones). A drone is
// its own follow target: clicking it selects `<hangar>-d<index>`, and selecting the hangar lights
// every body it launched so the viewer can pick one of them from the field.
function DroneModel({robot,droneId,index,team,url,feed,selected,onSelect}:{robot:string;droneId:string;index:number;team:TeamId;url:string;feed:MutableRefObject<RenderFeed>;selected:string;onSelect:(id:string)=>void}){
  const asset=useAsset(url,team),group=useRef<THREE.Group>(null),now=useMemo(()=>new THREE.Quaternion(),[]),was=useMemo(()=>new THREE.Quaternion(),[]);
  const id=droneId,ring=useRef<THREE.Mesh>(null);
  const seat=useMemo(()=>isCustomAsset(url)?null:droneSeatHeight(asset),[asset,url]);
  const wake=useMemo(()=>new DroneWake(team),[team]);
  const spin=useRef({time:0,speed:0});
  useEffect(()=>()=>wake.dispose(),[wake]);
  const rotors=useMemo(()=>{const nodes:THREE.Object3D[]=[];asset.traverse(o=>{if(o.name.startsWith('Rotor_')&&!(o instanceof THREE.Mesh))nodes.push(o);});return nodes;},[asset]);
  useLayoutEffect(()=>{
    if(!isCustomAsset(url))return batchDroneRotors(asset,rotors);
  },[asset,rotors,url]);
  const lighting=useMemo(()=>chassisLighting(asset),[asset]);
  useFrame(({clock},dt)=>{const f=feed.current.frame;if(!f||!group.current)return;const r=f.robots.find(r=>r.id===robot),d=r?.drones?.[index];if(!d){group.current.visible=false;return;}
    const old:Drone=feed.current.previous?.robots.find(o=>o.id===robot)?.drones?.[index]||d,alpha=liveAlpha(feed.current);
    const bay=f.arena.hangars?.[team];
    if(bay&&seat!==null)asset.position.y=THREE.MathUtils.lerp(
      droneSeatOffset(old,bay.z,seat),droneSeatOffset(d,bay.z,seat),alpha);
    group.current.visible=true;group.current.position.copy(point(d,0,f.arena.width,f.arena.height)).lerp(point(old,0,f.arena.width,f.arena.height),1-alpha);
    const a=d.quaternion,b=old.quaternion||a;now.set(-a[0],-a[2],-a[1],a[3]).normalize();was.set(-b[0],-b[2],-b[1],b[3]).normalize();group.current.quaternion.copy(was.slerp(now,alpha)).normalize();
    const before=feed.current.previous?.time??f.time;
    const time=THREE.MathUtils.lerp(before,f.time,alpha);
    wake.update(d,group.current.position,time,feed.current.generation);
    const step=THREE.MathUtils.clamp(time-spin.current.time,0,.1);
    spin.current.time=time;
    const spooling=d.state==='docked'&&d.flight_phase==='dispatch'&&d.lift_drop_m===0;
    spin.current.speed+=((d.state==='flying'?120:spooling?62:0)-spin.current.speed)*dampFactor(10,step);
    for(const [k,node] of rotors.entries())node.rotation.y+=step*spin.current.speed*(k%2?1:-1);
    lighting.power(d.state!=='disabled');
    // The hangar paints all of its drones, whether the hangar itself or one of them is followed;
    // the body the camera rides gets a brighter pulsing ring.
    const own=selected===id,family=!own&&(selected===robot||droneHangar(selected)===robot);
    if(ring.current){
      ring.current.visible=own||family;
      const material=ring.current.material as THREE.MeshBasicMaterial;
      material.color.set(own?'#edc27a':TEAM_COLORS[team]);material.opacity=own?.95:family?.55:0;
      ring.current.scale.setScalar(own?1+.1*Math.sin(clock.elapsedTime*8):1);
    }
  });
  return <group ref={group} name={id}>
    <primitive object={asset}/>
    <primitive object={wake.group}/>
    <mesh ref={ring} rotation={[-Math.PI/2,0,0]} position={[0,-.02,0]} visible={false}><ringGeometry args={[.16,.19,32]}/><meshBasicMaterial transparent opacity={.9} depthWrite={false}/></mesh>
    {/* A drone is small enough that the ring alone is hard to hit: this invisible sphere widens the
        click target without drawing anything on top of the model. */}
    <mesh onPointerDown={e=>{e.stopPropagation();onSelect(id);}}><sphereGeometry args={[.16,12,8]}/><meshBasicMaterial visible={false}/></mesh>
  </group>;
}

function BaseModel({team,feed,url,measured}:{team:TeamId;feed:MutableRefObject<RenderFeed>;url:string;measured:boolean}){
  const field=useRobotScene(measured?stepMap(feed.current.frame):url);
  const part=measured?field.getObjectByName('StepBase_'+team):undefined;
  const receiver=measured&&feed.current.frame?.bases[team]?.step_base_armor;
  const original=useGLTF(receiver?BASE_RECEIVER:url).scene;
  const asset=useAsset(url,team,part,original),group=useRef<THREE.Group>(null),opening=useRef(0);
  const [sticker,detectorSticker]=useTexture([BASE_STICKER,DETECTOR_STICKER]);
  useLayoutEffect(()=>url==='/assets/base-ch4.glb'?installBaseStickers(asset,sticker,detectorSticker):undefined,
    [asset,sticker,detectorSticker,url]);
  const poseDetector=useMemo(()=>bindDartDetector(asset,team),[asset,team]);
  // The three complete STEP solids carry their own ribs and lamps. The open
  // transform is fitted to the two views in fig. 4-12, in each base's local frame.
  const {covers,hinges,lower}=useMemo(()=>{
    const covers:{node:THREE.Object3D;rest:THREE.Vector3;slide:THREE.Vector3;axis:THREE.Vector3;angle:number}[]=[];
    const hinges:{node:THREE.Object3D;original:THREE.Quaternion;swing:number}[]=[];
    asset.traverse(node=>{
      const m=node.userData;
      if(part&&m.stepSolid)covers.push({node,rest:node.position.clone(),slide:new THREE.Vector3().fromArray(m.slide),
        axis:new THREE.Vector3().fromArray(m.pitchAxis),angle:m.tipRad});
      else if(node.name.startsWith('BaseShell_'))hinges.push({node,original:node.quaternion.clone(),swing:Number(m.swing)||1});
    });
    return {covers,hinges,lower:asset.getObjectByName('StepLowerArmour')};
  },[asset,part]);
  // The lamps are resolved once: walking the whole base model every frame just to find a dozen
  // TeamGlow materials is pure overhead on the render thread.
  const glows=useMemo(()=>{const list:THREE.MeshStandardMaterial[]=[];asset.traverse(o=>{if(o instanceof THREE.Mesh)for(const m of Array.isArray(o.material)?o.material:[o.material])if(m instanceof THREE.MeshStandardMaterial&&m.name.startsWith('TeamGlow'))list.push(m);});return list;},[asset]);
  const rotation=useMemo(()=>new THREE.Quaternion(),[]),up=useMemo(()=>new THREE.Vector3(0,1,0),[]);
  useFrame(({clock},dt)=>{
    const {frame,previous}=feed.current;
    if(!frame||!group.current)return;
    const b=frame.bases[team];
    group.current.position.copy(point(b,0,frame.arena.width,frame.arena.height));
    // The structure's own turn: blue's base faces the field, half a turn from the asset's own axes.
    group.current.rotation.y=-(b.yaw??(team==='blue'?Math.PI:0));
    poseDetector?.(frame,previous,liveAlpha(feed.current));
    opening.current=b.armor_open_progress??THREE.MathUtils.damp(opening.current,b.armor_open?1:0,5,dt);
    const progress=THREE.MathUtils.clamp(opening.current,0,1);
    // Full visual travel matches the selected blue base pose at half stroke.
    const travel=progress*.5;
    for(const c of covers){
      c.node.position.copy(c.rest).addScaledVector(c.slide,travel);
      c.node.quaternion.setFromAxisAngle(c.axis,c.angle*travel);
    }
    if(lower)lower.visible=progress>0;
    // Older assets retain their original rig. STEP groups contain no hinges.
    for(const h of hinges)h.node.quaternion.copy(h.original).multiply(rotation.setFromAxisAngle(up,h.swing*progress*1.15));
    const glow=1.1+Math.sin(clock.elapsedTime*2)*.15+pulse('base-'+team,.25)*2.5;for(const m of glows)m.emissiveIntensity=glow;});
  return <group ref={group}><primitive object={asset}/>{!part&&<StructureDetails asset={asset} url={url}/>}<pointLight color={LED_COLORS[team]} intensity={2.2} distance={3.2} decay={2} position={[0,.9,0]}/></group>;
}

// A 2027 outpost rebuilt by the other team carries that team's lights and shell tint.
function OutpostModel({team,feed,url,measured}:{team:TeamId;feed:MutableRefObject<RenderFeed>;url:string;measured:boolean}){
  const asset=useAsset(measured?STEP_OUTPOST:url,team),group=useRef<THREE.Group>(null),rotor=asset.getObjectByName('ArmorRotor');
  const detail=useMemo(()=>measured?bindRobotLod(asset):null,[asset,measured]);
  // Same as the base: the glowing and tinted materials are collected once instead of walking the
  // whole outpost model on every frame.
  const tinted=useMemo(()=>{const glow:THREE.MeshStandardMaterial[]=[],primary:THREE.MeshStandardMaterial[]=[];asset.traverse(o=>{if(!(o instanceof THREE.Mesh))return;for(const m of Array.isArray(o.material)?o.material:[o.material]){if(!(m instanceof THREE.MeshStandardMaterial))continue;if(m.name.startsWith('TeamGlow'))glow.push(m);else if(m.name.startsWith('TeamPrimary'))primary.push(m);}});return {glow,primary};},[asset]);
  useFrame(({camera,gl})=>{const f=feed.current.frame,b=f?.outposts?.[team];if(!b||!group.current)return;
    group.current.position.set(b.x-f!.arena.width/2,b.z??0,b.y-f!.arena.height/2);
    detail?.(camera,group.current.position,gl.domElement.height,false,1.578);
    const was=feed.current.previous?.outposts?.[team]?.rotation??b.rotation??0,turn=(b.rotation||0)-was;
    if(rotor)rotor.rotation.y=-(was+Math.atan2(Math.sin(turn),Math.cos(turn))*liveAlpha(feed.current));const held=b.owner??team;
    for(const m of tinted.glow){m.emissiveIntensity=b.hp>0?(m.userData.glow??=m.emissiveIntensity)*(1+pulse('outpost-'+team,.25)*2.5):0;m.color.set(b.hp>0?LED_COLORS[held]:'#1a1c20');m.emissive.set(LED_COLORS[held]);}
    for(const m of tinted.primary)m.color.set(SHELL[held]);});
  return <group ref={group}><primitive object={asset}/>{!measured&&<StructureDetails asset={asset} url={url}/>}</group>;
}


const RUNE_OFF=new THREE.Color('#1b2126');
const RUNE_HIT=new THREE.Color('#ffc247'),RUNE_IMPACT=new THREE.Color('#ffffff');
function lamp(m:THREE.MeshStandardMaterial,on:boolean,color:THREE.Color,intensity=2){m.color.copy(on?color:RUNE_OFF);m.emissive.copy(color);m.emissiveIntensity=on?intensity:0;}

const STEP_RUNE='/assets/rune-rmuc2027.glb';
function runeAsset(frame:Frame){
  const arena=frame.arena as Frame['arena'] & {field_geometry?:{player_terrain?:boolean}};
  return arena.field_geometry?.player_terrain===true&&arena.structure_assets?.rune==='/assets/rune-ch4v2.glb'
    ?STEP_RUNE:arena.structure_assets?.rune;
}

// One coaxial lamp face per team (5.5.2): red faces the red half, blue the blue half.
function RuneFace({team,feed,url}:{team:TeamId;feed:MutableRefObject<RenderFeed>;url:string}){
  const asset=useAsset(url,team),group=useRef<THREE.Group>(null),rotor=asset.getObjectByName('RuneRotor');
  const detail=useMemo(()=>{
    const frame=feed.current.frame;
    if(!frame||(url!==STEP_RUNE&&(url!=='/assets/rune-ch4v2.glb'||!hasStepField(frame))))return null;
    const sphere=new THREE.Box3().setFromObject(asset).getBoundingSphere(new THREE.Sphere());
    return {select:bindRobotLod(asset),radius:sphere.radius};
  },[asset,url,feed]);
  const arms=useMemo(()=>{
    const list=[0,1,2,3,4].map(()=>({frame:[] as THREE.MeshStandardMaterial[],target:[] as THREE.MeshStandardMaterial[],ring:[] as THREE.MeshStandardMaterial[],arrows:[[],[],[],[]] as THREE.MeshStandardMaterial[][]}));
    const logo:THREE.MeshStandardMaterial[]=[];
    asset.traverse(o=>{if(!(o instanceof THREE.Mesh))return;let m=o.material as THREE.MeshStandardMaterial;
      let node:THREE.Object3D|null=o,arm=-1,arrow=-1;while(node){const a=/^RuneArm_(\d)$/.exec(node.name),b=/^RuneArrow_\d_(\d)$/.exec(node.name);if(a&&arm<0)arm=+a[1];if(b&&arrow<0)arrow=+b[1];node=node.parent;}
      // GLB material instances are shared across arms. A trailing unlit arm must
      // never overwrite the lit target or an independently animated arrow.
      if(m.name.startsWith('TeamRuneLogo'))logo.push(m);
      if(arm<0)return;const slot=list[arm];
      if(m.name.startsWith('TeamRune'))m=o.material=m.clone();
      if(m.name.startsWith('TeamRuneArrow')&&arrow>=0)slot.arrows[arrow].push(m);else if(m.name.startsWith('TeamRuneTarget'))slot.target.push(m);else if(m.name.startsWith('TeamRuneRing'))slot.ring.push(m);else if(m.name.startsWith('TeamRuneFrame'))slot.frame.push(m);});
    return {list,logo};
  },[asset]);
  useLayoutEffect(()=>{
    if(url===STEP_RUNE&&rotor)return batchRuneLamps(rotor);
  },[rotor,url]);
  const color=useMemo(()=>new THREE.Color(team==='red'?'#ff3424':'#2f86ff'),[team]),local=useMemo(()=>new THREE.Vector3(),[]),inverse=useMemo(()=>new THREE.Matrix4(),[]);
  useFrame(({camera,gl})=>{const f=feed.current.frame,rune=f?.arena.rune,state=f?.runes?.[team];if(!f||!rune||!state||!group.current||!rotor)return;
    const yaw=rune.axis_yaw||0,sign=team==='red'?-1:1,offset=rune.face_offset_m??.35;
    group.current.position.set(rune.x+sign*offset*Math.cos(yaw)-f.arena.width/2,rune.z,rune.y+sign*offset*Math.sin(yaw)-f.arena.height/2);
    detail?.select(camera,group.current.position,gl.domElement.height,false,detail.radius);
    group.current.rotation.set(0,Math.atan2(-sign*Math.sin(yaw),sign*Math.cos(yaw)),0);group.current.updateWorldMatrix(true,false);
    const targets=(state.targets||[]) as {x:number;y:number;z:number;arm:number}[];
    inverse.copy(group.current.matrixWorld).invert();
    const blend=liveAlpha(feed.current),previous=feed.current.previous?.runes?.[team]?.targets||[];
    const angles=targets.map(t=>{const old=previous.find((o:{arm:number})=>o.arm===t.arm)||t,px=old.x+(t.x-old.x)*blend,py=old.y+(t.y-old.y)*blend,pz=old.z+(t.z-old.z)*blend;
      // Inline of `point(x, y, z, 0)`: this runs for five arms on each of the two faces every frame.
      local.set(px-f.arena.width/2,pz,py-f.arena.height/2).applyMatrix4(inverse);return Math.atan2(local.z,local.y);});
    if(angles.length)rotor.rotation.x=angles[0];
    // Map each modelled arm to the engine arm it covers after the rotation.
    const active=runeActive(state,f.time),activating=state.status==='activating';
    arms.list.forEach((slot,node)=>{
      let engineArm=node;
      if(angles.length){const want=angles[0]+node*Math.PI*2/5;let best=1e9;angles.forEach((a,k)=>{const d=Math.abs(Math.atan2(Math.sin(a-want),Math.cos(a-want)));if(d<best){best=d;engineArm=targets[k].arm??k;}});}
      const light=runeArmLight(state,engineArm,f.time),held=light==='active'||light==='hit'||light==='impact',target=light==='target';
      const tint=light==='hit'?RUNE_HIT:light==='impact'?RUNE_IMPACT:color;
      slot.frame.forEach(m=>lamp(m,held,tint,1.1));slot.ring.forEach(m=>lamp(m,held,tint,1.3));
      slot.target.forEach(m=>lamp(m,held||target,tint,held?1.4:1.4+Math.sin(f.time*14)*.4));
      // Four intermediate group markers along each arm. The fifth group
      // switches the whole face on. Keep the moving cue brighter than progress.
      const completed=activating&&state.mode==='large'?state.rounds:0;
      slot.arrows.forEach((list,k)=>{
        const on=held||(target&&((f.time*6-k)%4+4)%4<1.6);
        list.forEach(m=>lamp(m,on||k<completed,on?tint:RUNE_HIT,on?1.4:0.55));
      });
    });
    arms.logo.forEach(m=>lamp(m,true,color,active?1.4:activating?1:.5));
  });
  return <group ref={group}><primitive object={asset}/></group>;
}

function RuneModel({team,feed}:{team:TeamId;feed:MutableRefObject<RenderFeed>}){
  const frame=feed.current.frame,url=frame&&runeAsset(frame);
  return url?<RuneFace team={team} feed={feed} url={url}/>:<LegacyRuneModel team={team} feed={feed}/>;
}

// Publish the actual pin nodes before RobotModel solves the gripper this frame.
const displayedSeats=new WeakMap<MutableRefObject<RenderFeed>,Partial<Record<TeamId,THREE.Object3D>>>();
type TechCoreProps={team:TeamId;feed:MutableRefObject<RenderFeed>;url:string};
function TechCore(props:TechCoreProps){
  const arena=props.feed.current.frame?.arena;
  return arena?.asset==='/assets/map-rmuc2027.glb'&&arena.layout_revision==='chapter4-2027-v2'&&props.url==='/assets/tech-core-ch4v2.glb'
    ? <TechCore2027 {...props}/> : <LegacyTechCore {...props}/>;
}
function TechCore2027({team,feed}:TechCoreProps){
  const rig=useMemo(()=>createTechCore(team),[team]);
  useLayoutEffect(()=>batchCoreMetal(rig.root),[rig]);
  useEffect(()=>()=>{
    const seats=displayedSeats.get(feed);
    if(seats?.[team]===rig.unit)delete seats[team];
    rig.dispose();
  },[rig,feed,team]);
  useFrame(()=>{
    const {frame,previous}=feed.current;
    if(!frame)return;
    rig.update(frame,previous,liveAlpha(feed.current));
    let seats=displayedSeats.get(feed);
    if(!seats)displayedSeats.set(feed,seats={});
    seats[team]=rig.unit;
  },-1);
  return <primitive object={rig.root}/>;
}

// The 2026 fixture uses a lateral slide instead of P and Q.
function LegacyTechCore({team,feed,url}:TechCoreProps){
  const asset=useAsset(url,team),group=useRef<THREE.Group>(null);
  const nodes=useMemo(()=>({carriage:asset.getObjectByName('CoreCarriage'),lift:asset.getObjectByName('CoreLift'),yaw:asset.getObjectByName('CoreYaw'),pitch:asset.getObjectByName('CorePitch'),roll:asset.getObjectByName('CoreRoll'),unit:asset.getObjectByName('CoreUnit')}),[asset]);
  const lamps=useMemo(()=>{const list:THREE.MeshStandardMaterial[]=[];asset.traverse(o=>{if(o instanceof THREE.Mesh&&(o.material as THREE.Material).name.startsWith('TeamCoreLamp'))list.push(o.material as THREE.MeshStandardMaterial);});return list;},[asset]);
  const color=useMemo(()=>new THREE.Color(LED_COLORS[team]),[team]),rotation=useMemo(()=>new THREE.Euler(0,0,0,'YZX'),[]),offset=useMemo(()=>new THREE.Vector3(),[]);
  const unitRest=useMemo(()=>nodes.unit?.position.clone(),[nodes]);
  useFrame(({clock})=>{const f=feed.current.frame,frame=f?.arena.assembly_frames?.[team],state=f?.assemblies?.[team];if(!f||!frame||!group.current||!nodes.carriage||!nodes.lift||!nodes.yaw||!nodes.pitch||!nodes.roll)return;
    const [ox,oy]=frame.origin,[ax,ay]=frame.x_axis,floor=Math.min(oy,f.arena.height-oy)*Math.tan(1.5*Math.PI/180);
    group.current.position.set(ox-f.arena.width/2,floor+(frame.z0_m||.5),oy-f.arena.height/2);group.current.rotation.set(0,Math.atan2(-ay,ax),0);
    const previous=feed.current.previous?.assemblies?.[team],blend=liveAlpha(feed.current);
    const old=previous?.attempt===state.attempt?previous:state;
    const lerp=(key:string)=>(old[key]||0)+((state[key]||0)-(old[key]||0))*blend;
    const current=(state?.current_pose||state?.pose||frame.initial_pose) as number[],prior=(old.current_pose||current) as number[];
    const pose=current.map((v,i)=>prior[i]+(v-prior[i])*blend),[x,y,z,theta,phi,alpha]=pose,rad=Math.PI/180;
    // E = pivot + R·(0.10, 0, 0), R = Ry(-theta)·Rz(90-phi)·Rx(alpha), local Y up and Z = assembly +Y.
    rotation.set(alpha*rad,-theta*rad,(90-phi)*rad,'YZX');offset.set(.10,0,0).applyEuler(rotation);
    const pivot=[x-offset.x,z-offset.y,y-offset.z];
    nodes.carriage.position.set(pivot[0],.30,pivot[2]);nodes.lift.position.y=pivot[1]-.40;
    nodes.yaw.rotation.y=-theta*rad;nodes.pitch.rotation.z=(90-phi)*rad;nodes.roll.rotation.x=alpha*rad;
    const stage=state?.stage||'idle',ready=stage==='inserting'||stage==='buffered',moving=stage==='moving';
    if(nodes.unit&&unitRest){nodes.unit.visible=(ready||stage==='complete')&&(state.inserted||0)>0;nodes.unit.position.set(unitRest.x+.06-lerp('inserted'),unitRest.y,unitRest.z+lerp('translated'));nodes.unit.rotation.x=lerp('rotation')*rad;}
    lamps.forEach(m=>lamp(m,ready||(moving&&Math.sin(clock.elapsedTime*10)>0),color,ready?2.2:1.4));
  });
  return <group ref={group}><primitive object={asset}/></group>;
}

function LegacyRuneModel({team,feed}:{team:TeamId;feed:MutableRefObject<RenderFeed>}){
  const heads=useRef<Array<THREE.Group|null>>([]),cards=useRef<Array<THREE.Mesh|null>>([]),beams=useRef<Array<THREE.Mesh|null>>([]);
  const direction=useMemo(()=>new THREE.Vector3(),[]),beamCenter=useMemo(()=>new THREE.Vector3(),[]),beamTarget=useMemo(()=>new THREE.Vector3(),[]);
  useFrame(()=>{const f=feed.current.frame,state=f?.runes?.[team],targets=state?.targets;if(!f||!targets?.length)return;
    const center=beamCenter.set(targets.reduce((s:number,t:any)=>s+t.x,0)/5-f.arena.width/2,targets.reduce((s:number,t:any)=>s+t.z,0)/5,targets.reduce((s:number,t:any)=>s+t.y,0)/5-f.arena.height/2);
    const yaw=f.arena.rune?.axis_yaw||0;
    const blend=liveAlpha(feed.current),previous=feed.current.previous?.runes?.[team]?.targets||[];
    targets.forEach((t:any,i:number)=>{const old=previous.find((o:{arm:number})=>o.arm===t.arm)||t;const x=old.x+(t.x-old.x)*blend,y=old.y+(t.y-old.y)*blend,z=old.z+(t.z-old.z)*blend,target=beamTarget.set(x-f.arena.width/2,z,y-f.arena.height/2),head=heads.current[i],card=cards.current[i];
      if(head){head.position.copy(target);head.rotation.y=Math.PI/2-yaw;}
      const light=runeArmLight(state,t.arm??i,f.time),tint=light==='hit'?RUNE_HIT:light==='impact'?RUNE_IMPACT:colors[team];
      if(card)lamp(card.material as THREE.MeshStandardMaterial,light!=='off',tint,1.4);
      const beam=beams.current[i];if(beam){direction.copy(target).sub(center);beam.position.copy(center).add(target).multiplyScalar(.5);beam.scale.y=direction.length();beam.quaternion.setFromUnitVectors(Y_UP,direction.normalize());}
      if(beam)lamp(beam.material as THREE.MeshStandardMaterial,['active','hit','impact'].includes(light),tint,1.1);
    });
  });
  return <group>{[0,1,2,3,4].map(i=><group key={i}><group ref={e=>{heads.current[i]=e;}}><mesh><boxGeometry args={[.35,.35,.045]}/><meshStandardMaterial color="#172027" metalness={.65} roughness={.4}/></mesh><mesh ref={e=>{cards.current[i]=e;}} position={[0,0,.027]}><circleGeometry args={[.15,32]}/><meshStandardMaterial color={TEAM_COLORS[team]} emissive={TEAM_COLORS[team]} side={THREE.DoubleSide} metalness={.35} roughness={.55}/></mesh>{[.05,.10,.146].map(radius=><mesh key={radius} position={[0,0,.029]}><ringGeometry args={[radius-.003,radius,32]}/><meshBasicMaterial color="#283039" side={THREE.DoubleSide}/></mesh>)}</group><mesh ref={e=>{beams.current[i]=e;}}><boxGeometry args={[.065,1,.04]}/><meshStandardMaterial color="#364149" metalness={.7} roughness={.45}/></mesh></group>)}</group>;
}

// Tileable concrete for the field (UV = world metres x 0.4): the highland's grey camouflage patches and the floor's grain.
function concreteTexture(base:string,patches:string[],grain:number,blobs:number,seed:number){
  const size=1024,canvas=document.createElement('canvas');canvas.width=canvas.height=size;const ctx=canvas.getContext('2d')!;let s=seed;const r=()=>{s=(s*16807)%2147483647;return s/2147483647;};
  ctx.fillStyle=base;ctx.fillRect(0,0,size,size);
  for(let i=0;i<blobs;i++){const x=r()*size,y=r()*size,radius=50+r()*190,color=patches[Math.floor(r()*patches.length)],alpha=.12+r()*.22,squash=.45+r()*.55,turn=r()*Math.PI;
    for(const dx of [-size,0,size])for(const dy of [-size,0,size]){ctx.save();ctx.translate(x+dx,y+dy);ctx.rotate(turn);ctx.scale(1,squash);const g=ctx.createRadialGradient(0,0,0,0,0,radius);g.addColorStop(0,color);g.addColorStop(.45,color);g.addColorStop(1,'rgba(128,128,128,0)');ctx.globalAlpha=alpha;ctx.fillStyle=g;ctx.fillRect(-radius,-radius,radius*2,radius*2);ctx.restore();}}
  ctx.globalAlpha=1;const image=ctx.getImageData(0,0,size,size);for(let i=0;i<image.data.length;i+=4){const n=(r()-.5)*grain;image.data[i]+=n;image.data[i+1]+=n;image.data[i+2]+=n;}ctx.putImageData(image,0,0);
  const t=new THREE.CanvasTexture(canvas);t.colorSpace=THREE.SRGBColorSpace;t.wrapS=t.wrapT=THREE.RepeatWrapping;t.repeat.set(.25,.25);t.anisotropy=8;return t;
}

function DartStations({feed,arena}:{feed:MutableRefObject<RenderFeed>;arena:Frame['arena']}){
  const [station,launcher]=useGLTF([STATION_ASSET,DART_ASSET]);
  const bays=useMemo(()=>(['red','blue'] as const).map(team=>{
    const bay=createDartStation(team,station.scene,launcher.scene,arena);
    const bounds=new THREE.Box3().setFromObject(bay.root).getBoundingSphere(new THREE.Sphere());
    return {...bay,bounds,select:bindRobotLod(bay.root)};
  }),[station.scene,launcher.scene,arena.height,arena.floor_slope_deg]);
  useFrame(({camera,gl})=>{
    const {frame,previous,prematch}=feed.current;
    if(!frame)return;
    const alpha=liveAlpha(feed.current);
    for(const bay of bays){
      bay.update(frame,previous,alpha,prematch);
      bay.select(camera,bay.bounds.center,gl.domElement.height,false,bay.bounds.radius);
    }
  });
  return <>{bays.map(bay=><primitive key={bay.root.name} object={bay.root}/>)}</>;
}

function ArenaMap({frame,feed,bounce}:{bounce:FieldLight;frame:Frame;feed:MutableRefObject<RenderFeed>}){
  const measured=hasStepField(frame);
  const url=measured?stepMap(frame):frame.arena.asset||`/assets/map-${frame.arena.name}.glb`;
  const asset=useAsset(url),season=frameSeason(frame);
  useLayoutEffect(()=>{
    if(url===STEP_FIELD)return batchMeasuredFloor(asset);
  },[asset,url]);
  const concrete=useMemo(()=>season==='2027'?null:{highland:concreteTexture('#86898d',['#6a6d71','#5a5e62','#9a9da0','#77797d'],18,150,2026),floor:concreteTexture('#2c2e32',['#232528','#36383c','#1e2023'],12,110,7)},[season]);
  // 2027 follows manual figures 4-1 to 4-3: mottled grey concrete highlands and kerbs, a near-black speckled floor and
  // matt paint. Colour, bump and roughness maps per surface; the GLB adds baked contact shadows (aoMap, second UV set).
  const surfaces=useMemo<{highland:SurfaceSet;floor:SurfaceSet}|null>(()=>season==='2027'?{highland:concreteSurface('#77736e',2027),floor:floorSurface('#35353a',7)}:null,[season]);
  useEffect(()=>()=>{if(concrete){concrete.highland.dispose();concrete.floor.dispose();}if(surfaces){disposeSurface(surfaces.highland);disposeSurface(surfaces.floor);}},[concrete,surfaces]);
  useMemo(()=>{
    const seen=new Set<THREE.Material>();
    asset.traverse(o=>{if(!(o instanceof THREE.Mesh))return;for(const m of (Array.isArray(o.material)?o.material:[o.material]) as THREE.MeshStandardMaterial[]){
    if(seen.has(m))continue;
    seen.add(m);
    if(['RedFieldPaint','BlueFieldPaint','WhiteFieldPaint','FieldBlack','HighlandAsphalt','ProtectiveMetal','ConcreteSide','MeasuredField','MeasuredKerb','MeasuredSide','PadEnamel_red','PadEnamel_blue'].some(name=>m.name.startsWith(name))){
      bounce.bind(m);m.needsUpdate=true;
    }
    if(surfaces){
      if(m.name==='MeasuredField'&&m.map){m.map.anisotropy=8;continue;}
      if(m.name==='MeasuredKerb'||m.name==='MeasuredSide'){
        m.map=surfaces.highland.map;m.color.setScalar(m.name==='MeasuredKerb'?1.34:.86);continue;
      }
      const surface=(set:SurfaceSet,tint:number,rough:number)=>{m.map=set.map;m.bumpMap=set.bump;m.bumpScale=.56;m.roughnessMap=set.rough;m.roughness=rough;m.metalness=0;m.color.setScalar(tint);m.needsUpdate=true;};
      if(m.name.startsWith('RedFieldPaint')){m.color.set('#b8352d');m.emissive.set('#b8352d');m.emissiveIntensity=.18;m.roughness=.55;m.metalness=0;}
      else if(m.name.startsWith('BlueFieldPaint')){m.color.set('#2c55b6');m.emissive.set('#2c55b6');m.emissiveIntensity=.2;m.roughness=.55;m.metalness=0;}
      else if(m.name.startsWith('WhiteFieldPaint')){m.color.set('#cfcfcb');m.emissive.set('#ffffff');m.emissiveIntensity=.03;m.roughness=.6;m.metalness=0;}
      else if(m.name.startsWith('HighlandAsphalt'))surface(surfaces.highland,1,1);
      else if(m.name.startsWith('FieldBlack'))surface(surfaces.floor,.94,.85);
      else if(m.name.startsWith('ProtectiveMetal')){surface(surfaces.highland,1.14,.86);m.metalness=.42;}
      else if(m.name.startsWith('ConcreteSide'))surface(surfaces.highland,.86,1);
      continue;
    }
    if(m.name.startsWith('RedFieldPaint')){m.color.set('#cf362b');m.emissive.copy(m.color);m.emissiveIntensity=.22;m.roughness=.58;}
    else if(m.name.startsWith('BlueFieldPaint')){m.color.set('#265ac7');m.emissive.copy(m.color);m.emissiveIntensity=.24;m.roughness=.58;}
    else if(m.name.startsWith('WhiteFieldPaint')){m.emissive.set('#ffffff');m.emissiveIntensity=.22;}
    else if(m.name.startsWith('HighlandAsphalt')){m.map=concrete!.highland;m.color.set('#ffffff');m.roughness=.84;m.needsUpdate=true;}
    else if(m.name.startsWith('FieldBlack')){m.map=concrete!.floor;m.color.set('#ffffff');m.roughness=.72;m.needsUpdate=true;}
    else if(m.name.startsWith('ProtectiveMetal')){m.color.multiplyScalar(1.25);}
    else if(m.name.startsWith('ConcreteSide')){m.map=concrete!.highland;m.color.set('#8a8c8e');m.roughness=.9;m.needsUpdate=true;}
  }});},[asset,bounce,concrete,surfaces]);
  // Small field props (plate edges, bolts, sign posts) cast shadows nobody can see, and every caster
  // is a full draw in the shadow pass. The terrain and the big masses keep theirs.
  useEffect(()=>{asset.traverse(o=>{if(!(o instanceof THREE.Mesh)||!o.castShadow)return;if(!o.geometry.boundingSphere)o.geometry.computeBoundingSphere();const radius=o.geometry.boundingSphere?.radius??0;if(radius>0&&radius<.45)o.castShadow=false;});},[asset]);
  // Only fixed batches. The units, tags, core and
  // articulated bases have their own transforms and never enter this list.
  const fieldDetail=useMemo(()=>{
    if(!measured)return [];
    asset.updateWorldMatrix(true,true);
    return [...fieldDetailNodes].flatMap(name=>{
      const node=asset.getObjectByName(name);
      if(!(node instanceof THREE.Mesh))return [];
      if(!node.geometry.boundingSphere)node.geometry.computeBoundingSphere();
      const bounds=node.geometry.boundingSphere.clone().applyMatrix4(node.matrixWorld);
      return [{bounds,select:bindRobotLod(node)}];
    });
  },[asset,measured]);
  useFrame(({camera,gl})=>{
    for(const {bounds,select} of fieldDetail)select(camera,bounds.center,gl.domElement.height,false,bounds.radius);
  });
  const units=useMemo(()=>(['red','blue'] as const).map(team=>{
    const node=asset.getObjectByName('AvailableUnit_'+team);
    if(node&&frame.arena.asset==='/assets/map-rmuc2027.glb'){
      const ready=node.getObjectByName(team==='red'?'ReadyUnit':'ReadyUnit001');
      if(ready){
        const staged=heavyUnit();
        staged.position.copy(ready.position);
        node.remove(ready);
        node.add(staged);
        return {team,node:staged};
      }
      return {team,node:node.getObjectByName('HeavyEnergyUnit')};
    }
    return {team,node};
  }),[asset,frame.arena.asset]);
  useFrame(()=>{
    const f=feed.current.frame;if(!f)return;
    for(const {team,node} of units)if(node){
      const held=f.robots.some(r=>r.team===team&&r.unit_pickup?.held&&r.unit_pickup.stage!=='carrying');
      node.visible=!held&&((f.teams[team] as {energy_units_left?:number|null}).energy_units_left??1)>0;
    }
  });
  return <group><primitive object={asset}/>{measured&&<>
    <DartStations arena={frame.arena} feed={feed}/>
    <SupplyTags arena={frame.arena} asset={asset}/>
    <ResourceStation team="red" frame={frame} feed={feed}/>
    <ResourceStation team="blue" frame={frame} feed={feed}/>
  </>}<MapDetails arena={frame.arena} measured={!!asset.getObjectByName('CADGantry19A')}/>{frame.arena.zones.filter(z=>!z.id.includes('_road_')&&!z.id.includes('_highland_')&&!z.id.includes('_tunnel_')&&!z.id.includes('_fly_')).map(z=><Zone key={z.id} id={z.id} x={z.x} y={z.y} radius={z.radius} elevation={toHeight(frame,z.x,z.y)} feed={feed} floorOnly={!!frame.arena.layout_revision}/>)}</group>;
}
function Zone({id,x,y,radius,elevation,feed,floorOnly}:{id:string;x:number;y:number;radius:number;elevation:number;feed:MutableRefObject<RenderFeed>;floorOnly:boolean}){
  const ring=useRef<THREE.Mesh>(null),pad=useRef<THREE.Mesh>(null),beacon=useRef<THREE.Mesh>(null),tint=useMemo(()=>new THREE.Color(),[]);
  useFrame(({clock})=>{const zone=feed.current.frame?.zones[id];if(!zone)return;const color=tint.copy(zone.owner?ZONE_TINTS[zone.owner]:ZONE_TINTS.neutral);
    if(ring.current)(ring.current.material as THREE.MeshBasicMaterial).color.copy(color);if(pad.current){const m=pad.current.material as THREE.MeshBasicMaterial;m.color.copy(color);m.opacity=.035+Math.abs(zone.progress)*.07;}
    if(beacon.current){const m=beacon.current.material as THREE.MeshStandardMaterial;m.color.copy(color);m.emissive.copy(color);m.emissiveIntensity=zone.contested?1+Math.sin(clock.elapsedTime*12)*.7:.7;}
  });
  return <group position={[x-14,elevation+.016,y-7.5]}><mesh ref={ring} visible={!floorOnly} rotation={[-Math.PI/2,0,0]}><ringGeometry args={[radius-.06,radius,64]}/><meshBasicMaterial color="#d4b57c" transparent opacity={.7} side={THREE.DoubleSide}/></mesh><mesh ref={pad} rotation={[-Math.PI/2,0,0]}><circleGeometry args={[radius-.1,48]}/><meshBasicMaterial color="#d4b57c" transparent opacity={.05} depthWrite={false}/></mesh>{!floorOnly&&<><mesh position={[0,.19,0]}><cylinderGeometry args={[.19,.25,.38,12]}/><meshStandardMaterial color="#71848b" metalness={.7} roughness={.4}/></mesh><mesh ref={beacon} position={[0,.54,0]}><cylinderGeometry args={[.085,.085,.35,12]}/><meshStandardMaterial color="#d4b57c" emissive="#d4b57c"/></mesh></>}</group>;
}

// A lineup-intro camera cut: the overlay names the segment, the camera frames it for `length` seconds.
export type IntroShot={key:string;segment:IntroSegment;length:number};
const ease=(u:number)=>u*u*(3-2*u);
function introCamera(shot:IntroShot,u:number,frame:Frame,camera:THREE.Camera,look:THREE.Vector3){
  const s=shot.segment,e=ease(u);
  if(s.kind==='open'){const a=-1.05+e*1.25,r=7+e*15,h=(1.6+e*14)*1.15;camera.position.set(Math.sin(a)*r,h,Math.cos(a)*r);look.set(0,1.4*(1-e),-.4*e);}
  else if(s.kind==='team'){const side=s.team==='red'?1:-1;camera.position.set(side*(-3.2-2.8*e),(3.6-1.1*e)*1.15,side*(4.8-1.6*e));look.set(side*-11.2,.35,side*.4);}
  else if(s.kind==='faceoff'){camera.position.set(0,(17.5-3*e)*1.15,21.5-3.5*e);look.set(0,0,-.9);}
  else{
    const r=frame.robots.find(r=>r.id===s.id);if(!r)return;
    const hw=frame.robot_models?.[String(r.model_slot??r.slot)],dims=hw?.stowed_m||[.6,.6,.5],size=Math.max(dims[0],dims[1]),tall=dims[2]||.5;
    const p=point(r,0,frame.arena.width,frame.arena.height),a=r.heading+.8-e*.6,d=(1.35+size*1.9)*(1.12-.22*e),h=Math.max(.6,tall*1.05)+.3*e;
    camera.position.set(p.x+Math.cos(a)*d,p.y+h,p.z+Math.sin(a)*d);
    const half={x:frame.arena.width/2+1.5,z:frame.arena.height/2+1.5};camera.position.x=THREE.MathUtils.clamp(camera.position.x,-half.x,half.x);camera.position.z=THREE.MathUtils.clamp(camera.position.z,-half.z,half.z);
    look.set(p.x,p.y+tall*.42,p.z);
  }
  // The command station can leave this camera in its overhead orientation during loading.
  camera.up.set(0,1,0);
  camera.lookAt(look);
}
function Director({mode,selected,feed,audio,onCanvas,onRender,shot,pilot}:{mode:CameraMode;selected:string;feed:MutableRefObject<RenderFeed>;audio?:ArenaAudio;onCanvas:(canvas:HTMLCanvasElement)=>void;onRender:()=>void;shot?:IntroShot|null;pilot?:string|null}){
  const {camera,gl,size}=useThree(),controls=useRef<Controls>(null),target=useMemo(()=>new THREE.Vector3(),[]);const previousMode=useRef('');
  const renderSight=useSightRenderer();
  const station=useMemo(()=>pilot&&feed.current.frame?.robots.some(r=>r.id===pilot&&r.drones?.length)?new CommandView():null,[pilot,feed]);
  useFrame(()=>beginSceneFrame(feed.current),-100);
  useEffect(()=>endSceneFrame,[]);
  const shadow=useRef({slot:-1,frame:null as Frame|null,generation:'',paused:false,shown:0,meshes:0,casters:0,geometries:-1});
  // Adaptive resolution: the scene is heavy enough that a fixed pixel ratio is wrong on both a
  // 4K desktop and a small laptop. Frame time is sampled and the renderer trades resolution for
  // frame rate inside a narrow band so the pilot sees a steady image either way.
  // `shadow`: the shadow map is refreshed on every n-th rendered frame while the field moves.
  // Sustained frame rate and fast-frame counts are independent. A 60 Hz compositor
  // must not lose pixels just because it is unable to present 120 frames/s.
  const perf=useRef({time:0,frames:0,ratio:1.3,ceiling:1.3,shadow:1,fast:0,cool:0,mode:'',stepFrom:1.3,stepAvg:0,verify:false,hz:60,fastFrames:0,highRefresh:false,link:1,applied:1.3,stamp:'',changes:0,miss:0,feed:'',quiet:0,probeWait:4});
  const look=useMemo(()=>new THREE.Vector3(),[]),cut=useRef({key:'',at:0});
  const ear=useMemo(()=>new THREE.Vector3(),[]),ahead=useMemo(()=>new THREE.Vector3(),[]),up=useMemo(()=>new THREE.Vector3(),[]),origin=useMemo(()=>new THREE.Vector3(),[]);
  const eyePoint=useMemo(()=>new THREE.Vector3(),[]),eyeLook=useMemo(()=>new THREE.Vector3(),[]);
  // Heavy-robot arm camera: latched per robot with the last blended tool position and view point.
  // Latched look target of the heavy's arm view: the eye is positional but the aim eases, so a core
  // that jumps from one socket to the next does not snap the camera.
  const armEye=useRef({id:'',look:null as THREE.Vector3|null});
  // Third-person work camera for the heavy's arm, eased so entering and leaving the work view glides.
  const workEye=useRef({id:'',eye:new THREE.Vector3(),look:null as THREE.Vector3|null});
  // Camera-mode change: the pose the old mode left behind, eased into the new mode's pose.
  const blend=useRef({fromPos:new THREE.Vector3(),fromQuat:new THREE.Quaternion(),t:1});
  const blendTo=useMemo(()=>new THREE.Quaternion(),[]);
  // Scratch for the follow cameras: the chasing pose is rebuilt every rendered frame, so allocating
  // there handed the collector a small vector per frame for no change in the picture.
  const followFocus=useMemo(()=>new THREE.Vector3(),[]),followFrom=useMemo(()=>new THREE.Vector3(),[]),followWanted=useMemo(()=>new THREE.Vector3(),[]);
  // Audience follow: once the pointer takes the camera, `followOrbit` hands the pose to OrbitControls,
  // which keeps the audience's own offset while the target rides the chassis.
  const followOrbit=useRef(false),followId=useRef('');
  // Bearing the follow lens takes: a low-passed copy of the turret yaw (see the `follow` branch).
  const followYaw=useRef({ready:false,id:'',yaw:0});
  // True between a pilot's death and their respawn, when the rules hold the camera pose.
  const dead=useRef(false);
  // The rendered turret angles: eased toward the engine's reported ones every frame, so 20 Hz
  // simulation steps do not turn into 20 Hz camera steps. `corrYaw`/`corrPitch` carry the small
  // standing difference between the pilot's own command and the engine's echo of it.
  // `sYaw`/`sPitch` are the angles actually drawn: the commanded ones with sub-degree chatter filtered
  // out (see the first-person block).
  const eye=useRef({id:'',yaw:0,pitch:0,corrYaw:0,corrPitch:0,sYaw:0,sPitch:0});
  // Cockpit vibration state (see `shakeOf` in `cockpitMotion`).
  const shake=useRef<ShakeState>(createShakeState());
  // The pilot's eye height. `eyeStable` keeps the id + the ride itself, so a respawn (a whole new
  // pose) re-seeds the filter instead of gliding across the field; the spring, the dead-band and the
  // sub-stepping live in `eyeLiftStep`.
  const eyeStable=useRef<EyeMount>(createEyeMount());
  // The engine's echo of the bore, low-passed before the pilot's lens is eased onto it: the echo
  // carries the hull's attitude at 20 Hz, and easing the lens straight onto that put the chassis'
  // pitching straight into the picture at a third of its amplitude. The mean is unchanged, so the
  // lens still converges on where the gun really points.
  // Whether the camera this frame is the cockpit's own lens. Only that feed carries the 5.6.1 picture:
  // the broadcast and follow cameras show the field to spectators, and the heavy's mining and
  // feeding steps are deliberately watched from a third-person chase view, so none of those may be
  // degraded when the team's base takes damage.
  const firstPerson=useRef(false);
  useEffect(()=>onCanvas(gl.domElement),[gl,onCanvas]);
  // Fullscreen resizes the canvas, and three's own `setSize` re-applies the store's pixel ratio.
  // Clearing the bookkeeping makes the next frame hand the resolved feed ratio back to the renderer
  // straight away instead of waiting for the comparison below to notice it. The frame-time window is
  // dropped as well: the transition itself is a long frame, and averaging it in used to buy a step
  // down the resolution ladder for nothing.
  useEffect(()=>{const sync=()=>{perf.current.applied=-1;perf.current.time=0;perf.current.frames=0;};document.addEventListener('fullscreenchange',sync);return()=>document.removeEventListener('fullscreenchange',sync);},[]);
  useEffect(()=>{const restore=()=>{gl.shadowMap.needsUpdate=true;};gl.domElement.addEventListener('webglcontextrestored',restore);return()=>gl.domElement.removeEventListener('webglcontextrestored',restore);},[gl]);
  useFrame(({clock},dt)=>{
    // Reset first: every branch below either leaves the camera on a spectator/third-person pose or
    // marks it as the cockpit lens, so the resolution controller reads the truth for this frame.
    firstPerson.current=false;
    if(station){
      firstPerson.current=mode==='fpv';
      previousMode.current='command';
      camera.position.set(0,32,0);
      camera.up.set(0,0,-1);
      camera.lookAt(0,0,0);
      return;
    }
    // The intro owns the camera; the chosen broadcast mode resumes from its default framing afterwards.
    if(shot){const f=feed.current.frame;if(cut.current.key!==shot.key)cut.current={key:shot.key,at:clock.elapsedTime};if(f)introCamera(shot,Math.min(1,(clock.elapsedTime-cut.current.at)/Math.max(.2,shot.length)),f,camera,look);previousMode.current='intro';return;}
    // The sight line the reticle points along. A pilot who has the lobbed-fire sight up looks where
    // they aim, not down the barrel, so the camera takes the cockpit angles and the launcher
    // elevates on its own underneath. The lens itself keeps the plain first-person fov: only the
    // aperture is magnified, by the sight pass at the end of the frame.
    const scoped=mode==='fpv'&&lobScope.active;
    const fov=mode==='fpv'?FPV_FOV:BROADCAST_FOV;
    const far=mode==='fpv'?160:220;
    {
      const cam=camera as THREE.PerspectiveCamera;
      if(cam.fov!==fov||cam.far!==far){cam.fov=fov;cam.far=far;cam.updateProjectionMatrix();}
    }
    // Every mode below writes its own camera pose; `settle` then eases out of the pose the previous
    // mode left behind, so first person → follow → broadcast is one continuous move, not a cut.
    const blendQ=blend.current;
    const settle=()=>{
      if(blendQ.t>=1)return;
      blendQ.t=Math.min(1,blendQ.t+dt/TRANSITION_S);
      const a=blendQ.t*blendQ.t*(3-2*blendQ.t);
      camera.position.lerp(blendQ.fromPos,1-a);
      blendTo.copy(camera.quaternion);
      camera.quaternion.copy(blendQ.fromQuat).slerp(blendTo,a);
    };
    // Restarting the ease is what makes moves *inside* one mode (the heavy's shoulder camera) glide
    // too: the branch below swaps the pose, and the blend carries the eye across from where it was.
    const restart=()=>{blendQ.fromPos.copy(camera.position);blendQ.fromQuat.copy(camera.quaternion);blendQ.t=0;};
    if(previousMode.current!==mode){
      // The camera still holds the old mode's pose here, so that is what the move starts from.
      // A new driving session opens directly on the lens. Never reveal the spectator camera.
      if(!previousMode.current&&pilot)blendQ.t=1;
      else restart();
      previousMode.current=mode;
      followOrbit.current=false;
      // Entering the follow mode takes the turret's bearing as it is instead of easing across every
      // aim change that happened while another camera was live.
      followYaw.current.ready=false;
      if(mode==='orbit'){camera.position.set(...BROADCAST_EYE);controls.current?.target.set(...BROADCAST_TARGET);}}
    // Only the top view leans the world over; every other mode wants the normal world up, and the
    // orbit controls derive their own gimbal from it.
    if(mode!=='top')camera.up.set(0,1,0);
    // The top view is written every frame, not once on the switch: the transition eases from the
    // previous pose back over the new one, so a one-shot pose would be pulled away and the camera
    // would park at the old angle. The distance fits the whole arena on whichever axis is tighter,
    // so the overhead view looks the same in every window shape.
    if(mode==='top'){
      const arena=feed.current.frame?.arena,cam=camera as THREE.PerspectiveCamera;
      const w=arena?.width??28,h=arena?.height??15;
      const tanV=Math.tan(THREE.MathUtils.degToRad(cam.fov)/2),tanH=tanV*Math.max(.2,cam.aspect);
      // The overhead scan frames the field at `TOP_SCAN_SCALE` of the largest size that fits: the
      // broadcast plates sit along the top of the canvas, so a field that just touched the frame edge
      // had its far half behind them.
      const dist=Math.max((h/2+1.6)/tanV,(w/2+1.6)/tanH,6)/TOP_SCAN_SCALE;
      camera.position.set(0,dist,0);
      camera.up.set(0,0,-1);
      camera.lookAt(0,0,0);
    }
    if(mode==='cinematic'){const a=clock.elapsedTime*.052;camera.position.set(Math.sin(a)*26,CINEMATIC_EYE,Math.cos(a)*24);camera.lookAt(0,0,0);}
    // First person is the gun: the eye sits at the barrel and looks along the same gimbal the model
    // draws, so the crosshair and the barrel can never disagree in yaw or pitch. The angles come
    // from the engine frame (interpolated between 20 Hz samples), and a fast follow keeps the view
    // continuous while a pilot's input is in flight.
    if(mode==='fpv'){const f=feed.current.frame,r=f?.robots.find(r=>r.id===selected);if(f&&r){
      // A heavy clearing an interrupted assembly still has its gimbal during the grace period.
      if(!r.alive&&!assemblyExitLeft(r,f.time)){dead.current=true;eyeStable.current.id='';settle();return;}
      const own=pilot&&pilot===r.id;
      const was=feed.current.previous?.robots.find(o=>o.id===r.id)||r,alpha=liveAlpha(feed.current);
      robotWorld(feed.current,r,alpha,eyePoint);
      // 27 % above the muzzle line: the eye clears the gun without leaving its line of sight. A heavy
      // with no launcher has no gun to ride, so the arm view below places its own low eye instead.
      // Both fitted and installed count: the lens changes over the moment the module is bolted on, so
      // a heavy never keeps the arm camera after its barrel is installed.
      const heavy=r.role==='heavy';
      const hd=(was.heading??r.heading??0)+yawDelta(was.heading??r.heading??0,r.heading??0)*alpha;
      const core=f.assemblies?.[r.team];
      const concept=r.model_asset===HEAVY_CONCEPT||r.model_asset===HEAVY_DUAL;
      const swapping=concept&&r.launcher==='installing';
      // Mining and feeding a core cannot be read from inside the machine, so those steps are watched
      // in the same third-person chase view as the 跟随 camera. `carrying` is deliberately left out:
      // once the gripper holds its unit and the robot drives off the pad the cockpit takes over again,
      // which is what the third unit riding in the jaws needs.
      if(heavy&&(heavyWorking(r,f)||swapping)){
        const view=workEye.current;
        if(view.id!==r.id){restart();view.id=r.id;view.look=null;view.eye.copy(camera.position);}
        const focus=point(r,.40,f.arena.width,f.arena.height);
        if(!view.look)view.look=focus.clone();
        else view.look.lerp(focus,dampFactor(6,dt));
        const bearing=hd+(concept?.75:0),back=concept?1.65:FOLLOW_BACK;
        workEyeAt.set(view.look.x-Math.cos(bearing)*back,view.look.y+(concept?1.15:FOLLOW_EYE),view.look.z-Math.sin(bearing)*back);
        workEyeAt.x=THREE.MathUtils.clamp(workEyeAt.x,-f.arena.width/2+.6,f.arena.width/2+.6);
        workEyeAt.z=THREE.MathUtils.clamp(workEyeAt.z,-f.arena.height/2+.6,f.arena.height/2+.6);
        view.eye.lerp(workEyeAt,dampFactor(3,dt));
        camera.position.copy(view.eye);
        camera.up.set(0,1,0);camera.lookAt(view.look);
        dead.current=false;
        settle();
        return;
      }
      if(workEye.current.id){restart();workEye.current.id='';}
      // Past this point the camera is the cockpit's own lens (arm camera or barrel), which is the
      // feed table 5-19 describes.
      firstPerson.current=true;
      const armView=heavy&&!['fitted','installed'].includes(r.launcher??'');
      if(!armView)eyePoint.y+=(r.muzzle_height_m??.5)*FPV_EYE_LIFT;
      if(armView){
        const arm=armEye.current;
        if(arm.id!==r.id){arm.id=r.id;arm.look=null;}
        // The eye sits on the chassis centreline a little ahead of the arm mast and at the height of
        // the model's own arm camera, taken from the same interpolated pose as the hull so it cannot
        // twitch between 20 Hz samples. The mast then reads as a column at the edge of the lens.
        eyePoint.x+=Math.cos(hd)*ARM_EYE_FORWARD;
        eyePoint.z+=Math.sin(hd)*ARM_EYE_FORWARD;
        eyePoint.y+=ARM_EYE_M;
        const yaw=barrelView(r,0).yaw;
        // The arm lens is close to the deck, so it inherits the same suspension chatter as the gun
        // lens: the eye rides the filtered height and the look target is taken from that same height,
        // so the ripple cannot tilt the boom either.
        const lift=eyeLiftFor(eyeStable.current,r.id,eyePoint.y,r.vz??0,dt);
        const working=!!core&&['unloading','moving','inserting','buffered','verifying'].includes(core.stage);
        const workbench=working?(f.arena.assembly_frames as Record<string,{origin?:number[];z0_m?:number}>|undefined)?.[r.team]:undefined;
        const boom=armBooms.get(r.id);
        if(boom&&working){
          // Idle arm work that the grip camera cannot cover (verifying a core) still follows the boom's
          // reach axis, which is what a driver watches. The wrist keeps its own pitch and roll, so the
          // lens is never steered by the jaws the way following the gripper would.
          eyeLook.copy(boom.at).addScaledVector(boom.dir,ARM_BOOM_LOOK);
        }else if(workbench?.origin){
          const origin=workbench.origin,plinth=point({x:origin[0],y:origin[1]} as Robot,0,f.arena.width,f.arena.height);
          eyeLook.set(plinth.x,plinth.y+(workbench.z0_m??.4)+.05,plinth.z);
        }else eyeLook.set(eyePoint.x+Math.cos(yaw)*5,lift-.35,eyePoint.z+Math.sin(yaw)*5);
        if(!arm.look)arm.look=eyeLook.clone();
        else arm.look.lerp(eyeLook,dampFactor(9,dt));
        camera.position.copy(eyePoint);camera.position.y=lift;
        camera.up.set(0,1,0);camera.lookAt(arm.look);
        dead.current=false;
        settle();
        return;
      }
      // The barrel's own world angles, interpolated between the 20 Hz samples exactly like the
      // model's turret and gun, so the view pitch is the barrel pitch on flat ground, ramps and
      // while the hull is climbing.
      const nowView=barrelView(r,0),wasView=barrelView(was,1);
      const targetYaw=(wasView.yaw+yawDelta(wasView.yaw,nowView.yaw)*alpha+Math.PI*2)%(Math.PI*2);
      const targetPitch=wasView.pitch+(nowView.pitch-wasView.pitch)*alpha;
      const view=eye.current;
      // A respawn teleports the chassis, so the new pose is taken as-is — but the lens still *glides*
      // to it (`restart` re-arms the mode blend) instead of cutting, which is the difference between
      // "the camera was thrown" and "the picture jumped".
      if(view.id!==r.id||dead.current){if(view.id===r.id)restart();view.id=r.id;view.yaw=targetYaw;view.pitch=targetPitch;view.corrYaw=view.corrPitch=0;view.sYaw=targetYaw;view.sPitch=targetPitch;eyeStable.current.id='';dead.current=false;}
      // A player's sight is the locally commanded world ray. The simulated turret
      // still slews towards it, and keeps authority over every projectile.
      if(own){
        const local=scoped?lobScope:pilotAim.live?pilotAim:null;
        view.yaw=local?local.yaw:targetYaw;
        view.pitch=local?local.pitch:targetPitch;
        view.corrYaw=view.corrPitch=0;
      }else if(scoped){
        view.yaw=lobScope.yaw;view.pitch=lobScope.pitch;
      }else{
        const maxStep=EYE_RATE*dt;
        view.yaw=(view.yaw+Math.max(-maxStep,Math.min(maxStep,yawDelta(view.yaw,targetYaw))))%(Math.PI*2);
        view.pitch+=Math.max(-maxStep,Math.min(maxStep,targetPitch-view.pitch));
      }
      view.pitch=Math.max(-1.45,Math.min(1.45,view.pitch));
      // Sub-degree chatter — the hull breathing on its suspension and legs between 20 Hz samples —
      // is filtered off the lens, while any real aim change passes straight through: below 0.6° the
      // drawn angle eases toward the commanded one, above it the new angle is taken on the same
      // frame, so a flick of the mouse is never delayed. This is the layer that removes the residual
      // "micro-shake" a pilot sees while holding the reticle still.
      const gate=.0105,dyDraw=yawDelta(view.sYaw,view.yaw),dpDraw=view.pitch-view.sPitch;
      view.sYaw=!own&&Math.abs(dyDraw)<gate?view.sYaw+dyDraw*dampFactor(30,dt):view.yaw;
      view.sPitch=!own&&Math.abs(dpDraw)<gate?view.sPitch+dpDraw*dampFactor(30,dt):view.pitch;
      const vib=shakeOf(shake.current,r,Math.min(.05,dt));
      // The eye rides the spring-filtered height, so suspension chatter is one soft heave instead of a
      // buzz. The sight line is built from the same filtered height, so the ripple cannot tilt the lens
      // either; the horizontal pose stays exact so the lens never leaves the bore line.
      const lift=eyeLiftFor(eyeStable.current,r.id,eyePoint.y,r.vz??0,dt);
      camera.position.copy(eyePoint);
      camera.position.y=lift+vib.y;
      eyeLook.set(eyePoint.x+Math.cos(view.sYaw)*Math.cos(view.sPitch),lift+Math.sin(view.sPitch),eyePoint.z+Math.sin(view.sYaw)*Math.cos(view.sPitch));
      camera.up.set(0,1,0);camera.lookAt(eyeLook);
      // The vibration rides on the lens, after the sight line is set: the reticle stays on the point
      // the pilot aimed at while the picture around it shakes with the machine.
      if(vib.pitch)camera.rotateX(vib.pitch);
      if(vib.roll)camera.rotateZ(vib.roll);
    }}
    if(mode==='follow'){
      const f=feed.current.frame;
      if(f){
        // Audience grab: from the first drag or wheel the pose belongs to OrbitControls, which keeps
        // the audience's own angle and distance around the chassis instead of the scripted chase.
        if(followId.current!==selected){followId.current=selected;followOrbit.current=false;}
        const orbiting=followOrbit.current&&!pilot;
        // A drone is followed as a body of its own. Selecting the hangar does not park the camera on
        // the hangar either: it rides the lead drone, while every drone of that hangar is ringed.
        const onField=droneOnField(f,selected);
        const hangar=onField?null:f.robots.find(r=>r.id===selected&&r.role==='aerial');
        const drone=onField?.drone??leadDrone(hangar);
        if(drone){
          const owner=onField?.robot??hangar!;
          const previous=feed.current.previous?.robots.find(r=>r.id===owner.id)?.drones?.find(d=>d.id===drone.id)||drone;
          const alpha=liveAlpha(feed.current);
          const focus=followFocus.set(drone.x-f.arena.width/2,drone.z||0,drone.y-f.arena.height/2).lerp(followFrom.set(previous.x-f.arena.width/2,previous.z||0,previous.y-f.arena.height/2),1-alpha);
          target.lerp(focus,dampFactor(8,dt));
          if(orbiting){controls.current?.target.copy(target);}
          else{
            const speed=Math.hypot(drone.vx,drone.vy),angle=speed>.15?Math.atan2(drone.vy,drone.vx):droneYaw(drone.quaternion);
            const desired=followWanted.copy(target);desired.x-=Math.cos(angle)*DRONE_FOLLOW_BACK;desired.y+=DRONE_FOLLOW_EYE;desired.z-=Math.sin(angle)*DRONE_FOLLOW_BACK;
            desired.x=THREE.MathUtils.clamp(desired.x,-f.arena.width/2+.6,f.arena.width/2-.6);
            desired.z=THREE.MathUtils.clamp(desired.z,-f.arena.height/2+.6,f.arena.height/2-.6);
            camera.position.lerp(desired,dampFactor(4,dt));camera.lookAt(target);
          }
        }else{
          const r=f.robots.find(r=>r.id===selected);
          if(r){
            target.lerp(followFocus.set(r.x-f.arena.width/2,(r.z||0)+.40,r.y-f.arena.height/2),dampFactor(6,dt));
            if(orbiting){controls.current?.target.copy(target);}
            else{
              // The follow lens rides the gimbal, not the hull. A robot spinning its chassis (小陀螺)
              // turns its `heading` for seconds at a time and a camera keyed to it orbits the machine
              // for as long as the spin lasts; `aim` is the absolute turret yaw, so the view only
              // turns when the gun is re-aimed. The turret itself still sweeps at up to a few tens of
              // degrees a second while it tracks a target through a spin, so the bearing the camera
              // takes is a low-passed copy of it: the spectator sees where the gun is pointing
              // without the picture chasing every slew.
              const angle=r.aim??r.heading;
              if(!followYaw.current.ready||followYaw.current.id!==r.id){
                followYaw.current={ready:true,id:r.id,yaw:angle};
              }else{
                followYaw.current.yaw+=yawDelta(followYaw.current.yaw,angle)*dampFactor(FOLLOW_YAW_RATE,dt);
              }
              const yaw=followYaw.current.yaw,desired=followWanted.copy(target);
              desired.x-=Math.cos(yaw)*FOLLOW_BACK;desired.y+=FOLLOW_EYE;desired.z-=Math.sin(yaw)*FOLLOW_BACK;
              desired.x=THREE.MathUtils.clamp(desired.x,-f.arena.width/2+.6,f.arena.width/2-.6);
              desired.z=THREE.MathUtils.clamp(desired.z,-f.arena.height/2+.6,f.arena.height/2-.6);
              camera.position.lerp(desired,dampFactor(3,dt));camera.lookAt(target);
            }
          }
        }
      }
    }
    settle();
  });
  // Adaptive resolution and the 5.6.1 logistics link run in their own frame callback. The first-person
  // arm and mining views return early from the camera director, but they show the same FPV feed, so
  // the resolution trade and the base-damage degradation have to apply to every one of them.
  useFrame(({gl},dt)=>{
    // Sample ~1 s of frames and move the pixel ratio one notch toward the frame-time target.
    const p=perf.current;
    // Table 5-19: a damaged own base lowers the *first-person feed* to λ² of its pixels, so each side
    // of the canvas backing store scales by λ. Only the cockpit lens carries that feed: the broadcast,
    // follow cameras, the intro shots and the heavy's third-person mining/feeding chase view
    // all keep full clarity, and the cockpit HUD is DOM above the canvas so it is never scaled either.
    // `p.ratio` keeps the link-independent adaptive quality and λ multiplies what is actually drawn:
    // capping the ceiling alone made the damage invisible on a client that had already stepped down
    // for frame time.
    const fpvFrame=feed.current.frame,fpvTeam=fpvFrame?.robots.find(r=>r.id===selected)?.team;
    const link=mode==='fpv'&&firstPerson.current&&fpvTeam?fpvResolutionScale(fpvFrame,fpvTeam):1;
    p.ceiling=mode==='fpv'?FPV_DPR[1]:BROADCAST_DPR[1];
    if(p.ratio>p.ceiling)p.ratio=p.ceiling;
    const applied=p.ratio*link;
    // The buffer is set on the renderer directly, never through R3F's `setDpr`: the store's dpr is
    // compared against the `<Canvas dpr>` prop on *every* React render, and this tree re-renders about
    // eight times a second while a snapshot stream is running — each of those renders put the sharp
    // prop value back over the degraded one, so the picture only looked blurred for a moment at a
    // time. Leaving `viewport.dpr` at the prop's own value means `configure()` never disagrees with
    // it, and nothing but a canvas resize (which three handles through `setPixelRatio`) changes the
    // ratio underneath us. `setPixelRatio` also re-applies the drawing-buffer size, so the CSS size
    // stays the viewport's and the browser scales the smaller buffer up with linear filtering.
    // The target is quantized to 1/32 of a device pixel: a fraction of a per-cent from the link or
    // the frame-time controller must not rebuild the drawing buffer, because every rebuild is a fresh
    // GPU allocation that lands as a dropped frame.
    const setRatio=(value:number)=>{
      const target=Math.round(value*32)/32;
      if(Math.abs(gl.getPixelRatio()-target)>.005){gl.setPixelRatio(target);p.changes++;}
    };
    setRatio(applied);
    p.applied=applied;p.link=link;
    // Published for diagnostics, and only when it changes: writing canvas attributes every frame
    // dirties the element (and its accessibility node) a hundred times a second for no reason.
    // `fpvFeed` names the lens ('fpv' is the cockpit), while `fpvScale` carries the 5.6.1 factor, so
    // a full-health cockpit reads `fpv` with `1.000` rather than looking like a third-person view.
    const feedKind=mode==='fpv'&&firstPerson.current?'fpv':'other';
    const stamp=`${feedKind}/${link.toFixed(3)}/${applied.toFixed(3)}`;
    if(stamp!==p.stamp){
      p.stamp=stamp;
      gl.domElement.dataset.fpvFeed=feedKind;
      gl.domElement.dataset.fpvScale=link.toFixed(3);
      gl.domElement.dataset.renderDpr=applied.toFixed(3);
    }
    // A camera-mode change (or a hidden window resuming) leaves a window of samples that belong to a
    // different workload; starting fresh keeps the first decision of a mode from being made on the
    // previous mode's frame times. A hitch (fullscreen resize, shader compile, a replay snapshot being
    // decoded) poisons the window it lands in, so that window is thrown away instead of averaged: the
    // only thing a transition used to accomplish here was one step down the resolution ladder.
    if(p.mode!==mode){p.mode=mode;p.time=0;p.frames=0;p.fastFrames=0;p.fast=0;p.cool=0;p.verify=false;p.highRefresh=false;p.shadow=mode==='fpv'?2:1;p.miss=0;}
    if(dt>.1){p.time=0;p.frames=0;p.fastFrames=0;}
    else{
      p.time+=dt;p.frames++;
      if(dt>1/400&&dt<1/100)p.fastFrames++;
    }
    if(p.time>=1){
      const avg=p.time/p.frames;
      p.hz=1/avg;
      // Learn whether the compositor can present high refresh, then target a steady
      // 144 in the cockpit. Keep the original thresholds on slower displays.
      if(p.fastFrames>p.frames/5)p.highRefresh=true;
      p.time=0;p.frames=0;p.fastFrames=0;
      const high=mode==='fpv'&&p.highRefresh;
      const slow=high?1/140:SLOW_FRAME_S,fast=high?.88/FPV_TARGET:FAST_FRAME_S;
      if(p.cool>0)p.cool-=1;
      // Pixels are only one of the ways to miss the budget. A frame that is bound by draw submission
      // (or by the browser's own compositing) runs just as slow at half the resolution, so the window
      // after a step down is checked: when it is not measurably faster the sharper ratio comes back
      // and further steps wait out a cool-down instead of blurring the field for nothing.
      if(p.verify){
        p.verify=false;
        if(avg>p.stepAvg*.9){
          p.ratio=Math.min(p.stepFrom,p.ceiling);setRatio(p.ratio*link);p.applied=p.ratio*link;p.cool=20;p.fast=0;
          // The sharper ratio was not faster in practice: wait longer before probing again.
          p.probeWait=Math.min(32,p.probeWait*2);
        }
      }
      const floor=p.ceiling*SLOW_FLOOR;
      let next=p.ratio;
      // A single slow window (a snapshot decode, a shader compile, a hitched transition) is never worth
      // rebuilding the drawing buffer for, in any view: two consecutive windows have to miss.
      p.miss=avg>slow?p.miss+1:0;
      if(p.cool>0)p.fast=0;
      else if(avg>slow&&p.miss>=2){p.fast=0;p.cool=1;next=Math.max(floor,p.ratio-(avg>slow*1.6?.2:.1));}
      else if(avg<fast){if(++p.fast>=2){p.fast=0;next=Math.min(p.ceiling,p.ratio+.08);}}
      else p.fast=0;
      // A ratio between the two thresholds is neither slow nor fast enough to move, so a step down
      // taken during an earlier hitch would keep the picture soft forever. Every few quiet windows one
      // step is tried on its own; a failed attempt doubles the wait, so a machine that really cannot
      // afford the pixels settles instead of stepping up and down in a loop.
      p.quiet=avg>slow?0:p.quiet+1;
      if(next<=p.ratio&&p.ratio<p.ceiling-.01&&p.quiet>=p.probeWait){next=Math.min(p.ceiling,p.ratio+.08);p.quiet=0;}
      if(Math.abs(next-p.ratio)>.01){
        if(next<p.ratio){p.stepFrom=p.ratio;p.stepAvg=avg;p.verify=true;}
        if(next>p.ratio)p.probeWait=4;
        p.ratio=next;setRatio(next*link);p.applied=next*link;
      }
      // The shadow pass is the first cost to give up when frames are already slow, but only down to
      // every fourth frame: a map refreshed a few times a second leaves each robot's shadow trailing a
      // step behind it, which reads as lag rather than as a cheaper picture. The thresholds are
      // absolute milliseconds so they mean the same thing on a 60 Hz and a 240 Hz panel.
      p.shadow=mode==='fpv'?(p.hz>=120?3:2):
        avg>.026?Math.min(4,p.shadow+1):avg<.018?Math.max(1,p.shadow-1):p.shadow;
    }
  });
  // Per-frame publish of the interpolation phase, so a stutter can be read off the live page
  // (`arenaMotion.alpha` / `age`) instead of guessed at from a screen recording. The record is
  // reused: this runs every frame, so it must not hand the collector an object per frame. `frame` is
  // the live snapshot itself (a reference, not a copy) so a cockpit experiment can read the same
  // robots and fixtures the HUD does.
  useFrame(()=>{
    const m=arenaMotion;
    // `alpha` is the playhead the picture is drawn at; `alphaRaw` is the phase the packets alone would
    // give. Their difference on a live page is exactly how much arrival jitter the playhead absorbed.
    m.alpha=liveAlpha(feed.current);m.alphaRaw=feedAlpha(feed.current);
    m.age=Math.round(performance.now()-feed.current.received);m.pace=feed.current.pace??null;
    m.aimYaw=eye.current.yaw;m.aimPitch=eye.current.pitch;m.corrYaw=eye.current.corrYaw;m.cmdYaw=pilotAim.yaw;m.mode=mode;
    // The drawn eye height next to the height the engine reported: a cockpit that still feels like it
    // is bobbing can be read off these two numbers (`eyeY` vs `eyeRawY`) instead of a screen recording.
    m.eyeY=camera.position.y;m.eyeRawY=lastEyeRaw.y;
    m.steerRuns=pilotAim.runs;m.steerStep=pilotAim.step;m.frameNo=(m.frameNo??0)+1;
    m.frame=feed.current.frame;
    (window as unknown as {arenaMotion?:unknown}).arenaMotion=m;
    endSceneFrame();
  },2);
  useFrame(()=>{if(!audio?.enabled)return;const focus=mode==='orbit'?controls.current?.target||origin:mode==='follow'?target:origin;ear.copy(camera.position).sub(focus);ear.setLength(Math.min(ear.length(),9)).add(focus);camera.getWorldDirection(ahead);up.set(0,1,0).applyQuaternion(camera.quaternion);audio.listen(ear,ahead,up,feed.current.frame?.arena);});
  useFrame(()=>{audio?.drones(feed.current.frame);},-2);
  // A fixed directional light does not need new shadows for camera motion, only for moving casters.
  // At 144 Hz refresh moving shadows at 48 Hz, with full-rate pose interpolation.
  // Still refresh on generation, pause and seek, even when the camera is static.
  useFrame(({gl,scene,camera})=>{
    const f=feed.current,s=shadow.current;
    const slot=(s.slot+1)%perf.current.shadow;
    if(f.generation!==s.generation||f.paused!==s.paused||(f.paused?f.frame!==s.frame:slot===0)){
      gl.shadowMap.needsUpdate=true;s.frame=f.frame;s.generation=f.generation;s.paused=f.paused;
    }
    s.slot=slot;
    // The plates are billboards, and this is the only point in the frame where the camera pose is
    // final: the director above has just written it, and nothing else touches it until the draw. The
    // size of a plate is fitted against that same pose, so a follow camera never scales a bar with a
    // frame-old distance.
    alignBillboards(camera,size);
    // The frame is drawn either straight to the canvas or, with the lobbed-fire sight on the eye,
    // through the lens pass that magnifies the aperture and keeps the rest of the field plain.
    const hangar=station&&f.frame?.robots.find(r=>r.id===pilot);
    if(station&&hangar&&f.frame)station.draw(gl,scene,f.frame,hangar,size.width,size.height,f.hangarGimbal);
    else renderSight(scene as THREE.Scene,camera as THREE.PerspectiveCamera,size.width,size.height,FPV_FOV,mode==='fpv');
    // Draw-call accounting for the diagnostics panel: it is the cheapest way to tell an aliasing
    // bound frame from a geometry bound one without a profiler. The scene census (how many meshes,
    // materials and textures the arena is built from) is what says whether a frame is bound by draw
    // calls rather than by shading, so it rides along with the same sample.
    if((s.shown=(s.shown??0)+1)%30===0){
      const r=gl.info.render;
      if(s.geometries!==gl.info.memory.geometries||s.shown%240===0){
        s.geometries=gl.info.memory.geometries;s.meshes=0;s.casters=0;
        scene.traverse(o=>{if((o as THREE.Mesh).isMesh){s.meshes++;if(o.castShadow)s.casters++;}});
      }
      const {meshes,casters}=s,high=mode==='fpv'&&perf.current.highRefresh;
      (window as unknown as {arenaRender?:unknown}).arenaRender={calls:r.calls,triangles:r.triangles,frame:r.frame,dpr:perf.current.ratio,
        feedScale:perf.current.link,effectiveDpr:perf.current.applied,ratioChanges:perf.current.changes,
        refreshHz:Math.round(perf.current.hz),targetHz:high?FPV_TARGET:displayRate(perf.current.hz),
        // The frame time the resolution controller reacts to, not the panel rate it used to chase.
        budgetMs:Math.round((high?1/FPV_TARGET:SLOW_FRAME_S)*100000)/100,slowFloor:SLOW_FLOOR,probeWait:perf.current.probeWait,
        meshes,shadowCasters:casters,materials:gl.info.memory.geometries,textures:gl.info.memory.textures,shadowEvery:perf.current.shadow,
        eye:[camera.position.x,camera.position.y,camera.position.z].map(v=>Math.round(v*100)/100),up:[camera.up.x,camera.up.y,camera.up.z]};
      // Same census, but the live objects behind it: an ablation in the console (hide the robots,
      // turn the shadow pass off) is the quickest way to tell what a slow frame is actually paying for.
      (window as unknown as {arenaDebug?:unknown}).arenaDebug={gl,scene,camera};
    }
    // Copy the just-rendered frame synchronously, before WebGL releases its buffer.
    onRender();
  },1);
  return <OrbitControls ref={controls} enabled={(mode==='orbit'||(mode==='follow'&&!pilot))&&!shot} enablePan={mode!=='follow'} onStart={()=>{if(mode==='follow'&&!pilot){followOrbit.current=true;blend.current.t=1;controls.current?.target.copy(target);}}} enableDamping dampingFactor={.075} maxPolarAngle={Math.PI*.47} minDistance={1.5} maxDistance={72} target={BROADCAST_TARGET}/>;
}

class SceneBoundary extends Component<{children:ReactNode;onRetry:()=>void;audio?:ArenaAudio},{failed:boolean}>{
  state={failed:false};
  static getDerivedStateFromError(){return {failed:true};}
  componentDidCatch(){this.props.audio?.drones(null);}
  render(){return this.state.failed?<div className="scene-recovery"><p>战场模型暂时无法加载</p><button onClick={()=>{this.props.onRetry();this.setState({failed:false});}}>重新加载战场</button></div>:this.props.children;}
}
// Everything the scene tree is built from, as one comparable string: the 20 Hz frame updates only
// move robots inside `feed`, so rebuilding the React tree for each of them is wasted work.
function sceneSignature(frame:Frame){
  // The native referee supplies station poses on the first simulation step.
  let key=`${frame.bases.red.step_base_armor?BASE_RECEIVER:''}|${hasStepField(frame)?stepMap(frame):''}|${runeAsset(frame)??''}|${frame.season??''}|${frame.rules}|${frame.arena.layout_revision??''}|${frame.arena.asset}|${frame.arena.width}x${frame.arena.height}|${frame.arena.structure_assets?.base??''}|${frame.arena.structure_assets?.outpost??''}|${frame.arena.structure_assets?.core??''}|${frame.arena.assembly_frames?'a':''}${frame.runes?'r':''}${frame.outposts?'o':''}`;
  for(const r of frame.robots)key+=`|${r.id},${r.team},${r.role},${r.model_slot},${r.model_asset??''},${r.drones?.length??0}`;
  return key;
}

// Shader programs are built on the first frame that draws a material. With a full arena and a
// dozen robots that first frame is a long stall, and it used to land exactly when the match
// started. `compileAsync` walks the tree and compiles every program through the parallel shader
// compiler, so the work happens off the critical path during the pre-match countdown instead of
// dropping a one-second frame on the first rendered tick.
function Prewarm({feed,onReady}:{feed:MutableRefObject<RenderFeed>;onReady?:()=>void}){
  const {gl,scene,camera}=useThree(),done=useRef('');
  useFrame(()=>{
    const generation=feed.current.generation;
    if(!generation||generation===done.current)return;
    done.current=generation;
    void gl.compileAsync(scene,camera).then(()=>{
      if(done.current===generation)sortMatchSurfaces(gl,scene);
    }).catch(()=>undefined);
  });
  // Suspense mounts this component together with all the GLBs. Wait until the director
  // has actually drawn them (priority 1) before allowing the player clock to start.
  const shown=useRef('');
  useFrame(()=>{
    const {generation,frame}=feed.current;
    if(!onReady||!frame||!generation||shown.current===generation||gl.getContext().isContextLost())return;
    shown.current=generation;
    onReady();
  },3);
  return null;
}

interface ArenaSceneProps {
  frame:Frame;
  feed:MutableRefObject<RenderFeed>;
  mode:CameraMode;
  selected:string;
  audio?:ArenaAudio;
  onSelect:(id:string)=>void;
  onCanvas:(canvas:HTMLCanvasElement)=>void;
  onRender:()=>void;
  onReady?:()=>void;
  shot?:IntroShot|null;
  pilot?:string|null;
  jumpMarks?:MutableRefObject<boolean>;
}

function DartFlights({feed}:{feed:MutableRefObject<RenderFeed>}){
  const launcher=useGLTF(DART_ASSET).scene;
  const fleet=useMemo(()=>createDartFleet(launcher),[launcher]);
  useFrame(()=>{
    const {frame,previous}=feed.current;
    if(!frame)return;
    updateDartFlights(fleet,frame,previous,liveAlpha(feed.current),feed.current.hangarGimbal?.dartCamera);
  });
  return <primitive object={fleet}/>;
}

function ArenaSceneView({frame,feed,mode,selected,audio,onSelect,onCanvas,onRender,onReady,shot,pilot,jumpMarks}:ArenaSceneProps){
  // A pilot sees the field through a first-person HUD, so the broadcast plates — enemy health bars,
  // structure bars, mechanism prompts — are switched off with the same flag.
  const hud=!pilot;
  const commander=pilot?frame.robots.find(r=>r.id===pilot&&r.drones?.length):null;
  // Keep models mounted. CommandView masks bodies per lens without rebuilding assets.
  const bodies=frame.robots;
  const bounce=useMemo(()=>fieldLighting(frame.robots.length),[frame.robots.length]);
  function retry(){useGLTF.clear([STATION_ASSET,DART_ASSET]);for(const url of new Set([...(hasStepField(frame)?[stepMap(frame),STEP_OUTPOST,BASE_RECEIVER,runeAsset(frame)??STEP_RUNE]:[frame.arena.asset]),...Object.values(frame.arena.structure_assets||{}),...frame.robots.map(r=>r.model_asset||`/assets/robot-${r.role}.glb`),...frame.robots.filter(r=>r.drones?.length&&r.model_asset).map(r=>r.model_asset!.replace('/robot-','/drone-'))]))useGLTF.clear(url);}
  // Resolution is the largest single cost in this scene: the arena fills the screen with merged
  // geometry, so capping the device pixel ratio near 1.25 cuts fragment work by roughly 40%
  // versus the previous 1.6 ceiling without a visible change at normal viewing distance.
  // Keep R3F's shadow type identical across the ceremony / pilot switch.
  // The boolean default reapplies PCFSoft on configure, invalidating the
  // PCF programs warmed at mount when off-screen chassis enter the view.
  const dpr=mode==='fpv'?FPV_DPR:BROADCAST_DPR;
  return   <SceneBoundary onRetry={retry} audio={audio}><Canvas shadows="percentage" dpr={dpr} camera={{position:BROADCAST_EYE,fov:42,near:.1,far:220}} gl={{antialias:true,powerPreference:'high-performance',stencil:false}} onCreated={({gl,scene})=>{gl.shadowMap.autoUpdate=false;gl.toneMapping=THREE.ACESFilmicToneMapping;gl.toneMappingExposure=1.03;scene.background=new THREE.Color('#05070b');scene.fog=new THREE.Fog('#05070b',55,150);
    // Where the draw calls come from, on demand: the render tree is deeply nested, so a flat mesh
    // count says nothing about which subtree to attack. Bucketing by the nearest named ancestor (or the
    // top-level child) is what turns "1175 calls" into "the venue is 400 of them", and the name-stem
    // histogram breaks the leftover "(unnamed)" bucket down by the mesh names the assets actually use.
    (window as unknown as {arenaScene?:THREE.Scene}).arenaScene=scene;
    (window as unknown as {arenaCensus?:()=>unknown}).arenaCensus=()=>{      const buckets=new Map<string,{meshes:number;casters:number;tris:number}>();
      const stems=new Map<string,number>();
      const add=(map:Map<string,{meshes:number;casters:number;tris:number}>,key:string,mesh:THREE.Mesh,tris:number)=>{
        const b=map.get(key)??{meshes:0,casters:0,tris:0};
        b.meshes++;if(mesh.castShadow)b.casters++;b.tris+=tris;map.set(key,b);
      };
      scene.traverse(o=>{
        const mesh=o as THREE.Mesh;if(!mesh.isMesh)return;
        const tris=mesh.geometry.index?mesh.geometry.index.count/3:(mesh.geometry.attributes.position?.count??0)/3;
        let named:THREE.Object3D|null=null;
        for(let p:THREE.Object3D|null=mesh;p;p=p.parent)if(p.name){named=p;break;}
        add(buckets,named?.name??'(unnamed)',mesh,tris);
        stems.set(mesh.name.replace(/\d+$/,'#')||'(empty)',(stems.get(mesh.name.replace(/\d+$/,'#')||'(empty)')??0)+1);
      });
      return {
        ancestors:[...buckets].map(([name,b])=>({name,meshes:b.meshes,casters:b.casters,tris:Math.round(b.tris)})).sort((a,b)=>b.meshes-a.meshes).slice(0,20),
        names:[...stems].sort((a,b)=>b[1]-a[1]).slice(0,20),
      };
    };}}>
    <ArenaLighting season={frameSeason(frame)}/>
    <ArmourHalos lighting={bounce} feed={feed}/>
    <Venue season={frameSeason(frame)} arena={frame.arena}/>
    {!shot&&jumpMarks&&isJumpView(frame,mode,selected,pilot)&&
      <JumpApproach arena={frame.arena} feed={feed} pilot={selected} enabled={jumpMarks}/>}
    <Suspense fallback={pilot?null:<Html center><div className="scene-loading">加载 Blender / glTF 资产…</div></Html>}><Prewarm feed={feed} onReady={onReady}/><ArenaMap frame={frame} feed={feed} bounce={bounce}/><BaseModel measured={hasStepField(frame)} team="red" feed={feed} url={frame.arena.structure_assets?.base||'/assets/base.glb'}/><BaseModel measured={hasStepField(frame)} team="blue" feed={feed} url={frame.arena.structure_assets?.base||'/assets/base.glb'}/>{frame.outposts&&<><OutpostModel measured={hasStepField(frame)} team="red" feed={feed} url={frame.arena.structure_assets?.outpost||'/assets/outpost.glb'}/><OutpostModel measured={hasStepField(frame)} team="blue" feed={feed} url={frame.arena.structure_assets?.outpost||'/assets/outpost.glb'}/></>}{frame.runes&&<><RuneModel team="red" feed={feed}/><RuneModel team="blue" feed={feed}/></>}{frame.arena.structure_assets?.core&&frame.arena.assembly_frames&&<><TechCore team="red" feed={feed} url={frame.arena.structure_assets.core}/><TechCore team="blue" feed={feed} url={frame.arena.structure_assets.core}/></>}{bodies.map(r=>r.drones?.length&&frame.arena.hangars?.[r.team]&&!isCustomAsset(r.model_asset||'')
      ?<HangarDeck key={r.id} robot={r} feed={feed} onSelect={onSelect} groundView={mode==='fpv'&&!commander&&!shot}/>
      :<RobotModel bounce={bounce} key={r.id} id={r.id} role={r.role} team={r.team} url={r.model_asset||`/assets/robot-${r.role}.glb`} feed={feed} selected={commander?'':selected} onSelect={onSelect} hidden={mode==='fpv'&&r.id===selected&&!commander}/>)}{bodies.filter(r=>r.drones?.length&&r.model_asset).flatMap(r=>r.drones!.map((d,k)=><DroneModel key={d.id} robot={r.id} droneId={d.id} index={k} team={r.team} url={r.model_asset!.replace('/robot-','/drone-')} feed={feed} selected={commander&&mode==='fpv'?'':selected} onSelect={onSelect}/>))}</Suspense>
    {/* The world-space plates are DOM overlays (drei `Html`): a pilot has none of them, so they
        are unmounted rather than hidden, which saves both the per-frame DOM updates and the
        broadcast readouts a pilot must not see. */}
    {hud&&<group visible={!shot}>{frame.robots.map(r=><RobotHud key={r.id} id={r.id} team={r.team} feed={feed} focus={selected===r.id} onSelect={onSelect}/>)}
    {(['red','blue'] as const).map(team=><group key={team}><StructureHud team={team} kind="base" feed={feed}/>{frame.outposts&&<StructureHud team={team} kind="outpost" feed={feed}/>}</group>)}</group>}
    {hud&&<CombatText feed={feed}/>}{hud&&frame.runes&&<><RuneBoard feed={feed}/><RuneBurst feed={feed}/></>}
    {hud&&(['red','blue'] as const).map(team=><MechanismHud key={team} team={team} kind="outpost" feed={feed}/>)}
    {/* The capture plate belongs to the world rather than the broadcast furniture: a pilot in a
        third-person view still sees the base-armour countdown on the enemy plateau, and the first
        person lens (or an intro shot) hides it. */}
    {(['red','blue'] as const).map(team=><FortressWarning key={team} defender={team} feed={feed} hidden={mode==='fpv'||!!shot||!!commander}/>)}
    {frame.darts&&<DartFlights feed={feed}/>}<SightRig/><group name="command-effects"><Effects feed={feed}/></group><Director mode={mode} selected={selected} feed={feed} audio={audio} onCanvas={onCanvas} onRender={onRender} shot={shot} pilot={pilot}/>
  </Canvas></SceneBoundary>;
}
// The scene only needs a new React pass when its structure changes (match, lineup, camera mode);
// per-tick robot motion is read from `feed` inside the render loop.
export const ArenaScene=memo(ArenaSceneView,(a,b)=>
  a.feed===b.feed&&a.mode===b.mode&&a.selected===b.selected&&a.pilot===b.pilot&&a.shot===b.shot
  &&a.onReady===b.onReady&&a.jumpMarks===b.jumpMarks
  &&a.audio===b.audio&&a.onSelect===b.onSelect&&a.onCanvas===b.onCanvas&&a.onRender===b.onRender
  &&sceneSignature(a.frame)===sceneSignature(b.frame));
for(const role of ['hero','engineer','infantry','aerial'])useGLTF.preload('/assets/robot-'+role+'.glb');
