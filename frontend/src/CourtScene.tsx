import {postCamera,type PostShot} from './player/reelDirector';
import {bindPrivateOptics} from './player/privateOptics';
import {buildRig,roomKeys,pressed,seatKey,type Rig} from './player/privateRig';
import {installFeedLight} from './feedLight';
import {options} from './player/options';
import {cachePortraitModel} from './thumbnails';
import {touch,webBuild} from './mobile/device';
import {handsetDpr,MobileFrames} from './mobile/frameBudget';
import {bindBalanceDrive} from './balancePitch';
import {bindProvincialDrive} from './allianceSuspension';
import {bindFoldSuspension,bindLauncherRollers,wheelChannels} from './robotRig';
import {bindDogleg} from './dogleg';
import {bindDriveMatrices} from './driveMatrices';
import {batchCoreMetal,batchDroneRotors,batchMatchJoints,batchMeasuredFloor,batchMobileHardware,batchSidePlates,sortMatchSurfaces,warmMatchTextures} from './matchBatches';
import {bindFoldingOmni} from './foldingOmni';
import {sentryFine} from './sentryYaw';
import {omniFeedAngle,omniTransition} from './rmCad';
import {bindStockMotion} from './stockMotion';
import {stockMast} from './stockGripper';
import {ResourceStation} from './ResourceStation';
import {SupplyTags} from './SupplyTags';
import {CommandView} from './commandView';
import {BROADCAST_FOV,GhostCamera} from './ghostCamera';
import {DroneWake} from './droneWake';
import {HangarDeck,belowDeck,droneEnvelope,droneSeatOffset} from './HangarDeck';
import {FortressWarning} from './FortressWarning';
import {Component,Suspense,memo,use,useCallback,useState,useEffect,useLayoutEffect,useMemo,useRef,type MutableRefObject,type ReactNode} from 'react';
import {Canvas,useFrame,useLoader,useThree,type ThreeEvent} from '@react-three/fiber';
import {OrbitControls,useGLTF,useTexture} from '@react-three/drei';
import * as THREE from 'three';
import type {CameraMode,Drone,Frame,RenderFeed,Robot,TeamId} from './types';
import {frameSeason,is42,isLeague,SEASON_MAPS} from './types';
import {createLeagueField} from './leagueField';
import type {IntroSegment} from './intro';
import {TEAM_COLORS} from './types';
import {isJumpView,JumpApproach} from './jumpApproach';
import {AimMarker,GuideFlight,SeatCamera,type Flight,type GuideTarget,type SeatTransfer} from './player/GuideFlight';
import {GuideCommandCamera} from './player/GuideCommandCamera';
import {Effects,pulse,shieldSurfaceFor,shotIndex,shotOutlets} from './effects';
import {spriteRenderStats} from './spriteRenderer';
import {createSpriteRenderer,preloadFieldGrain,fieldWorker} from './renderWorkers';
import {CombatText,MechanismHud,OrePlate,PickupHud,RobotHud,RuneBoard,StructureHud,alignBillboards} from './hud';
import {chassisLighting,cloneForTeam,LED_COLORS,SHELL} from './teamMaterials';
import {Venue} from './venue';
import {LeagueVenue} from './leagueVenue';
import type {SoulAudio} from './media';
import {FPV_EYE_LIFT,beginSceneFrame,endSceneFrame,dampFactor,displayRate,feedAlpha,liveAlpha,robotWorld,chassisOrientation,beyondDriverRange} from './world';
import {fpvResolutionScale} from './logistics';
import {bindGroundOptics,groundNear,rideLens,visionObstacles,warmSight,type GroundPose} from './groundOptics';
import {bindLensClearance} from './lensClearance';
import {lobScope,pilotAim,tdtSight,groundSight,visionSight} from './scope';
import {detectorFov} from './hikOptics';
import {bindTdtSightMask,tdtClearRadius} from './tdt';
import {useSightRenderer,advanceSight} from './sight';
import {firstPersonBlur} from './firstPersonBlur';
import {matchBloom} from './matchBloom';
import {bindLobSight} from './lobSight';
import {legRig,poseLegs,applyArmorNumber} from './robotRig';
import {bindBalanceFall} from './balanceFall';
import {robotStrips} from './robotStrips';
import {readerPower} from './robotSignals';
import {STEP_ARMOR,alignLowerMount,mountMatrixArmor,mountBaseMatrix,mountOutpostMatrix,mountPrivateMatrix} from './matrixArmor';
import {armorBlackout,armorLights,structureArmorLights} from './armorLights';
import {structureGlow} from './structureGlow';
import {bindHeavyConcept,HEAVY_CONCEPT,HEAVY_DUAL,heavyUnit,poseHeavyFrame,robotAssetUrl} from './heavyConcept';
import {bindDualHeavy} from './dualHeavy';
import {runeViews,type RuneView} from './aiming';
import {runeArmLight} from './runeLights';
import {batchRuneLamps} from './runeDisplay';
import {useRobotScene,isCustomAsset} from './customModels';
import {applyArmorFilm} from './studioRobot';
import {bindVenueMetal} from './metalReflections';
import {batchStaticStructure} from './rigidMeshes';
import {bindRobotLod,fieldDetailNodes,preloadRobotLod,STEP_FIELD,STEP_OUTPOST} from './robotLod';
import {DART_ASSET,STATION_ASSET,createDartFleet,createDartStation,removeStaticDartStations} from './dartStations';
import {BASE_RECEIVER,bindDartDetector,restoreBaseCrown} from './baseCrown';
import {BASE_STICKER,DETECTOR_STICKER,installBaseStickers,installBaseFinish} from './baseStickers';
import {dartShaderVariants,disposeDartFades,updateDartFlights} from './dartScene';
import {MapDetails,StructureDetails} from './fieldDetails';
import {bindEntryOpenings} from './ucEntrance';
import {createTechCore} from './techCore';
import {bindStepFloorPaint,fieldFinish} from './fieldSurfaces';
import {bindFieldBake,preloadFieldBake,preloadLeagueBake} from './fieldBake';
import {CourtLighting,ArmourHalos,activeLights,fieldLighting} from './courtLighting';
import {matchWhiteBalance} from './hallCues';

type Controls=React.ElementRef<typeof OrbitControls>;
// Default framing of the rulebook broadcast: elevated over the long side, field below the scoreboard.
// Every preset eye is 15 % higher than the previous framing: the field reads better from above.
const BROADCAST_EYE:[number,number,number]=[0,20.5,21.3],BROADCAST_TARGET:[number,number,number]=[0,0,-1.2];
// Broadcast uses the 42° lens of the rulebook stream; a pilot gets a 64° field of view
// (80° read as too wide: the field edge pulled the eye off the crosshair).
const FPV_FOV=64;
// Ceilings are 15 % higher too: the broadcast preset and the first-person eye both look down on
// the field from further up.
const CINEMATIC_EYE=27.6,FOLLOW_EYE=4.4;
// The overhead camera leaves the top of the canvas to the broadcast plates: the field is framed at
// 80 % of the size that would just fit, so its far edge never sits under them.
const TOP_SCAN_SCALE=.8;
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
// Shared up axis for `setFromUnitVectors`, which only reads its arguments: the rune rigs rebuild
// their beams every frame, so allocating a fresh one there was pure garbage.
const Y_UP=new THREE.Vector3(0,1,0);
// A camera change eases over this long, so switching first person → follow → broadcast reads as one
// move instead of a cut.
const TRANSITION_S=.5;
// Pose of the selected rig, scoped to one scene and one draw.
const groundLenses=new WeakMap<MutableRefObject<RenderFeed>,GroundPose>();
const sightRigs=new WeakMap<MutableRefObject<RenderFeed>,Map<string,THREE.Object3D>>();
function sightRigMap(feed:MutableRefObject<RenderFeed>){
  let rigs=sightRigs.get(feed);
  if(!rigs)sightRigs.set(feed,rigs=new Map());
  return rigs;
}
const lensClearances=new WeakMap<MutableRefObject<RenderFeed>,ReturnType<typeof bindLensClearance>>();
// Stable tuples: a fresh array on every React render would make R3F resize the renderer each frame.
const BROADCAST_DPR:[number,number]=[1,1.2],FPV_DPR:[number,number]=[.8,1];
const SLOW_FRAME_S=1/45,FPV_TARGET=144;
const point=(r:{x:number;y:number;z?:number},h=0,width=28,height=15)=>new THREE.Vector3(r.x-width/2,(r.z||0)+h,r.y-height/2);
const lastEyeRaw={y:0};
const yawDelta=(from:number,to:number)=>{const d=(to-from+Math.PI)%(Math.PI*2);return (d<0?d+Math.PI*2:d)-Math.PI;};
const colors={red:new THREE.Color(LED_COLORS.red),blue:new THREE.Color(LED_COLORS.blue)};
// The diagnostics record republished every frame (see the `soulMotion` publisher in the director).
const soulMotion={alpha:1,alphaRaw:1,age:0,pace:null as number|null,aimYaw:0,aimPitch:0,corrYaw:0,cmdYaw:0,mode:'',eyeY:0,eyeRawY:0,  steerRuns:0,steerStep:0,frameNo:0,frame:null as import('./types').Frame|null};

// Structures are static scenery with a few named hinges, so they are merged by material as soon as
// they are cloned: the field and the two bases are most of the draw calls in a broadcast frame.
// The field map is left as loaded: its materials are restyled by name and carry baked contact shadows per material.
// Picked-up energy units are scenery too, and forty tiny parts each; they merge but keep their shadows.
const STRUCTURE_ASSET=/^\/assets\/(?:base-|outpost-|tech-core-|rune-)/,PROP_ASSET=/^\/assets\/energy-unit-/;
// The three sockets sit on #4449640; #4491234 raises the front seat.
// Match both finishes to the matrix lens centre in field_plates_2027.
function stepLowerArmour(root:THREE.Object3D){
  const lower=new THREE.Group();lower.name='StepLowerArmour';
  for(const i of [0,1,2]){
    const mount=root.getObjectByName('LowerArmor_'+i);
    if(!mount)continue;
    for(const mesh of [...mount.children])if(mesh.name.startsWith('WeakSpot'))mount.remove(mesh);
    alignLowerMount(mount,i);
    lower.add(mount);
  }
  lower.visible=false;
  return batchStaticStructure(lower);
}
function useAsset(url:string,team?:TeamId,part?:THREE.Object3D,originalBase?:THREE.Object3D){
  const scene=useRobotScene(url);
  const asset=useMemo(()=>{const clone=cloneForTeam(scene,team);
    if(url===STEP_FIELD){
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
          if(o.material.name==='TeamGlowOutpost')o.material.emissiveIntensity=1.48;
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
    installFeedLight(clone);
    return team&&!isCustomAsset(url)?applyArmorFilm(clone):clone;},[scene,team,url,part,originalBase]),gl=useThree(state=>state.gl);
  // A newly loaded caster also invalidates the cached shadow while paused.
  useEffect(()=>{gl.shadowMap.needsUpdate=true;},[gl,asset]);
  return asset;
}

type FieldLight=ReturnType<typeof fieldLighting>;
function RobotModel({matrixArmor,exterior,privateRig,keyId,localRig,groundView,mobile,lens,id,role,team,url,feed,selected,onSelect,hidden,bounce,lowCockpit}:{matrixArmor?:boolean;exterior?:boolean;privateRig?:Rig;keyId:string;localRig:boolean;groundView:boolean;lens?:THREE.Frustum;mobile:MobileFrames|null;lowCockpit:boolean;bounce:FieldLight;id:string;role:string;team:TeamId;url:string;feed:MutableRefObject<RenderFeed>;selected:string;onSelect:(id:string)=>void;hidden?:boolean}){
  const asset=useAsset(url,team),group=useRef<THREE.Group>(null),body=asset.getObjectByName('Chassis'),turret=asset.getObjectByName('Turret'),pitch=asset.getObjectByName('GunPitch');
  const custom=useMemo(()=>privateRig?buildRig(privateRig,asset,team):undefined,[privateRig,asset,team]);
  const applyMounts=useMemo(()=>privateRig&&custom?bindPrivateOptics(privateRig,custom):undefined,[privateRig,custom]);
  useEffect(()=>()=>custom?.dispose(),[custom]);
  const poseNow=useMemo(()=>new THREE.Quaternion(),[]),poseOld=useMemo(()=>new THREE.Quaternion(),[]),posePos=useMemo(()=>new THREE.Vector3(),[]);
  const optics=useMemo(()=>bindGroundOptics(asset),[asset]);
  const outlet=useMemo(()=>asset.getObjectByName('MuzzleSpeedModule'),[asset]);
  const exitPoint=useMemo(()=>new THREE.Vector3(),[]);
  const launches=useMemo(()=>shotIndex(feed),[feed]);
  useEffect(()=>{
    const rigs=sightRigMap(feed);
    rigs.set(id,asset);
    return ()=>{rigs.delete(id);};
  },[feed,id,asset]);
  const gunElevator=asset.getObjectByName('GunElevator'),shoulder=asset.getObjectByName('ArmShoulder'),forearm=asset.getObjectByName('ArmForearm');
  const arms=useMemo(()=>['','Aux_'].map(prefix=>{const get=(n:string)=>asset.getObjectByName(prefix+n);const slew=get('ArmSlew');return slew?{slew,lift:get('ArmLift')!,stage:get('ArmMastStage')!,reach:get('ArmReach')!,yaw:get('ArmWristYaw')!,pitch:get('ArmWristPitch')!,roll:get('ArmWristRoll')!,jaws:[get('GripperJaw_0'),get('GripperJaw_1')],liftRest:get('ArmLift')!.position.y}:null;}),[asset]);
  const steering=useMemo(()=>[0,1,2,3].map(k=>asset.getObjectByName('SteerModule_'+k)),[asset]);
  const foldMasts=useMemo(()=>{const nodes:THREE.Object3D[]=[];asset.traverse(o=>{if(o.name.startsWith('FoldMast_'))nodes.push(o);});return nodes;},[asset]);
  const legs=useMemo(()=>legRig(asset),[asset]);
  const drivePitch=useMemo(()=>bindBalanceDrive(asset),[asset]);
  const feedLight=useMemo(()=>asset.getObjectByName('FeedFluorescence'),[asset]);
  const rollers=useMemo(()=>bindLauncherRollers(asset),[asset]);
  const foldOmni=useMemo(()=>bindFoldingOmni(asset),[asset]);
  const sampledWheelPose=useMemo(()=>Array.isArray(asset.getObjectByName('Chassis')?.userData.foldTracks),[asset]);
  const dogleg=useMemo(()=>bindDogleg(asset),[asset]);
  const privateLight=useMemo(()=>custom&&matrixArmor?new THREE.MeshStandardMaterial({emissive:LED_COLORS[team]}):undefined,[custom,matrixArmor,team]);
  useEffect(()=>()=>privateLight?.dispose(),[privateLight]);
  const {lighting,strips}=useMemo(()=>{
    const root=custom?.root??asset;
    const strips=isCustomAsset(url)?undefined:robotStrips(root,url,armorLights(root));
    return {strips,lighting:chassisLighting(root)};
  },[asset,url,custom]);
  const carried=[asset.getObjectByName('CarriedUnit_0'),asset.getObjectByName('CarriedUnit_1')];
  const heldUnit=useRef<THREE.Group>(null),unitAsset=useAsset('/assets/energy-unit-ch4.glb');
  const mast=useMemo(()=>stockMast(url)?bindStockMotion(asset):null,[url,asset]);
  const concept=useMemo(()=>url===HEAVY_CONCEPT?bindHeavyConcept(asset,heavyUnit(),batchStaticStructure):null,[url,asset]);
  const dual=useMemo(()=>url===HEAVY_DUAL?bindDualHeavy(asset):null,[url,asset]);
  const rotorNodes=useMemo(()=>{const nodes:THREE.Object3D[]=[];asset.traverse(o=>{if(o.name.startsWith('Rotor_')&&!(o instanceof THREE.Mesh))nodes.push(o);});return nodes;},[asset]);
  const wheelNodes=useMemo(()=>{const nodes:THREE.Object3D[]=[];asset.traverse(o=>{if(/^Wheel_\d+$/.test(o.name)&&!(o instanceof THREE.Mesh))nodes.push(o);});return nodes.sort((a,b)=>Number(a.name.slice(6))-Number(b.name.slice(6)));},[asset]);
  const channels=useMemo(()=>wheelChannels(asset,wheelNodes),[asset,wheelNodes]);
  const provincialDrive=useMemo(()=>bindProvincialDrive(asset),[asset]);
  const foldSuspension=useMemo(()=>bindFoldSuspension(asset,wheelNodes),[asset,wheelNodes]);
  useEffect(()=>{
    if(strips){
      bounce.strips.set(id,strips);
      bounce.plates.set(id,strips.plates);
    }
    bounce.windows.set(id,lighting);
    bounce.axles.set(id,concept?.wheels??wheelNodes);
    return ()=>{bounce.windows.delete(id);bounce.strips.delete(id);bounce.axles.delete(id);bounce.plates.delete(id);};
  },[id,bounce,wheelNodes,concept,strips,lighting]);
  const ring=useRef<THREE.Mesh>(null),shield=useRef<THREE.Mesh>(null);const lastPosition=useRef(new THREE.Vector3());
  const shieldSurface=useMemo(()=>shieldSurfaceFor(team),[team]);
  const balanceFall=useMemo(()=>bindBalanceFall(url,asset,legs,wheelNodes),[url,asset,legs,wheelNodes]);
  const handsetLens=!!mobile&&!!lens;
  const finals=!!feed.current.frame&&!isLeague(feed.current.frame);
  const maxVertexUniforms=useThree(s=>mobile?0:s.gl.capabilities.maxVertexUniforms);
  const updateDetail=useRef<ReturnType<typeof bindRobotLod>|null>(null);
  useLayoutEffect(()=>{
    const slot=id.slice(id.lastIndexOf('-')+1);
    const panel=privateLight&&privateRig&&custom?mountPrivateMatrix(privateRig,custom,slot,privateLight,strips)
      :matrixArmor&&strips?mountMatrixArmor(strips,slot):undefined;
    const clearNumbers=panel??applyArmorNumber(asset,slot);
    const uploaded=isCustomAsset(url);
    const clearPlates=panel||custom||uploaded?undefined:batchSidePlates(asset,lens);
    // A preloaded LOD can resolve before React commits the chassis. Bind
    // only after swapping the plates, before allocating the joint indices.
    const select=bindRobotLod(asset,handsetLens,uploaded?undefined:()=>options.robotDetail,!touch,!finals);
    updateDetail.current=select;
    const unbatch=uploaded?undefined:batchMatchJoints(asset,url===HEAVY_DUAL,lens,maxVertexUniforms);
    const restore=!uploaded&&options.effects!=='low'&&bindVenueMetal(asset,bounce.atlas,!finals,false,finals&&!touch?activeLights:undefined);
    const releaseLight=bounce.vehicles.bind(id,custom?.root??asset);
    if(group.current)bounce.casters.set(id,group.current);
    return ()=>{
      bounce.casters.delete(id);
      updateDetail.current=null;
      releaseLight();
      if(restore)restore();
      unbatch?.();select.reset();clearPlates?.();clearNumbers();
    };
  },[asset,id,url,lens,custom,matrixArmor,strips,privateLight,privateRig,handsetLens,finals,bounce,maxVertexUniforms]);
  const clearSight=useMemo(()=>({value:0}),[]);
  useLayoutEffect(()=>{
    if(body?.userData.rm27==='TDT')return bindTdtSightMask(asset,clearSight);
  },[asset,body,clearSight]);
  const feedRotor=useMemo(()=>asset.getObjectByName('OmniFeedRotor'),[asset]);
  const gunRest=useMemo(()=>pitch?.position.clone(),[pitch]);
  // RMUC 2027 heavy robots: the modular 42 mm launcher appears once it is fitted at the workbench.
  const launcherModule=asset.getObjectByName('LauncherModule');
  const sight=useMemo(()=>concept||dual?bindLobSight(asset,!!concept):null,[asset,concept,dual]);
  useFrame(({clock,camera,gl},dt)=>{
    // Keep the local optical pose current for controls, but never animate
    // all eight chassis for an image the compositor cannot display.
    if(mobile&&!hidden){
      if(!mobile.drawing)return;
      dt=mobile.drawDelta;
    }
    const f=feed.current.frame;if(!f||!group.current)return;const r=f.robots.find(r=>r.id===id);if(!r)return;
    const physicalAlive=r.role==='aerial'||r.alive;
    const previous=feed.current.previous?.robots.find(o=>o.id===id);
    const respawn=previous&&!previous.alive&&r.alive;
    const old=respawn?r:previous??r;
    const alpha=liveAlpha(feed.current);
    // Same velocity-continuous sampler the first-person eye uses, so the hull under a pilot's lens
    // cannot drift away from the camera by the difference between a straight line and the real path.
    if(respawn)posePos.set(r.x-f.court.width/2,r.z,r.y-f.court.height/2);
    else robotWorld(feed.current,r,alpha,posePos);
    group.current.position.copy(posePos);
    // R3F's viewport.dpr stays fixed when the feed or frame budget changes.
    // Select the mesh for the real drawing buffer, keeping our own rig intact.
    const driverFar=finals&&!touch&&groundView&&!hidden&&!lobScope.active&&lobScope.optic===0&&beyondDriverRange(camera,posePos);
    updateDetail.current?.(camera,posePos,gl.domElement.height,!!hidden,0,driverFar);
    if(r.quaternion)group.current.quaternion.copy(chassisOrientation(r.quaternion,old.quaternion,alpha,poseOld,poseNow));
    else group.current.rotation.y=-r.heading;
    // Turret and gun are posed with the same interpolation the first-person eye uses, so the view
    // and the barrel hold an identical yaw and pitch on every rendered frame.
    const aimNow=(old.aim??r.aim??0)+yawDelta(old.aim??r.aim??0,r.aim??0)*alpha;
    const headingNow=(old.heading??r.heading??0)+yawDelta(old.heading??r.heading??0,r.heading??0)*alpha;
    let yaw=headingNow-aimNow;
    let elevation=THREE.MathUtils.lerp(old.pitch??0,r.pitch??0,alpha);
    const from=old.transform_progress??0,to=r.transform_progress??0;
    let fold=THREE.MathUtils.clamp(THREE.MathUtils.lerp(from,to,alpha),0,1);
    if(r.model_slot===2733&&(from===0)!==(to===0)){
      const up=from===0?old:r;
      const pose=omniTransition((up.heading??0)-(up.aim??0),up.pitch??0,Math.max(from,to),from===0?alpha:1-alpha);
      yaw=pose.yaw;
      elevation=pose.pitch;
      fold=pose.fold;
    }
    if(turret&&turret.rotation.y!==yaw)turret.rotation.y=yaw;
    if(pitch&&pitch.rotation.z!==elevation)pitch.rotation.z=elevation;
    drivePitch(elevation);
    if(r.model_slot===2734||r.model_slot===2735){
      const lengths=r.model_slot===2735?r.legs?.map((l,k)=>l+((old.legs?.[k]??l)-l)*(1-alpha)):undefined;
      const hip=r.hip_angle??0,was=old.hip_angle??hip;
      // A lethal hit after the last physics substep still carries the live
      // suspension reading. The next substep publishes the released linkage.
      foldOmni(fold,lengths,was+yawDelta(was,hip)*alpha,undefined,r.powered===false||(!r.alive&&r.powered!==true),
        lengths?{court:f.court,position:posePos,rotation:group.current.quaternion,old,now:r,alpha}:undefined);
    }else foldOmni(fold,undefined,undefined,sentryFine(old,r,alpha));
    // Visual phase only. A complete number of turns ends at the rest pose.
    const sampleTime=THREE.MathUtils.lerp(feed.current.previous?.time??f.time,f.time,alpha);
    const shotAge=sampleTime-(r.last_shot_time??-Infinity);
    rollers(r.alive&&r.last_shot_time&&shotAge>=0&&shotAge<.5?shotAge*Math.PI*16:0);
    optics.steer(yaw,elevation);
    // A rigid dual-pivot feed has no linear recoil joint. Index the discs
    // from the interpolated ammo count so replay seeks never accumulate drift.
    if(feedRotor)feedRotor.rotation.y=omniFeedAngle(-THREE.MathUtils.lerp(old.ammo,r.ammo,alpha));
    else if(pitch&&gunRest&&is42(r.role))pitch.position.x=gunRest.x-pulse('shot:'+id,.22)*.06;
    if(launcherModule)launcherModule.visible=r.launcher==='fitted'||r.launcher==='installed';
    const lobLift=hidden&&r.alive&&(r.launcher==='fitted'||r.launcher==='installed')?lobScope.sight:0;
    lighting.heat(r);
    if(concept)poseHeavyFrame(concept,f,feed.current.previous,r,old,alpha,headingNow-aimNow,
      old.pitch+(r.pitch-old.pitch)*alpha,!!hidden&&r.alive,displayedSeats.get(feed),lobLift);
    if(feedLight)feedLight.visible=r.alive&&r.powered!==false&&r.ammo>0;
    if(privateLight)privateLight.emissiveIntensity=physicalAlive?1:0;
    lighting.power(physicalAlive,r.hp,r.max_hp,r.invulnerable);
    lighting.flash(sampleTime,readerPower(r,f.time));
    // A predicted pose can run ahead of the next confirmed contact.
    if(strips)strips.mask.value=armorBlackout(Math.min(sampleTime,f.time),r.armor_hit_times,old.armor_hit_times);
    dual?.live(f,feed.current.previous,r,old,alpha,headingNow-aimNow,
      old.pitch+(r.pitch-old.pitch)*alpha,!!hidden&&r.alive,displayedSeats.get(feed));
    // Mirrored model: engine wheel index k sits at model index k^1 (four wheels) or 1-k (two).
    const hardware=f.robot_models?.[String(r.model_slot??r.slot)];
    // Steering and suspension are drawn with the same phase as everything else. Taken raw they changed
    // only when a snapshot landed, so every wheel of a wheel-legged chassis stepped its angle and its
    // travel 20 times a second — a shake that no other part of the body had.
    const steerAt=(k:number)=>r.steering_angles?(old.steering_angles?old.steering_angles[k]+yawDelta(old.steering_angles[k],r.steering_angles[k])*alpha:r.steering_angles[k]):0;
    const suspAt=(k:number)=>r.suspension?(old.suspension?old.suspension[k]+(r.suspension[k]-old.suspension[k])*alpha:r.suspension[k]):0;
    if(hardware&&r.suspension)foldSuspension?.(hardware.suspension_rest_m,suspAt);
    if(r.steering_angles)for(let i=0;i<steering.length;i++){
      const node=steering[i];
      if(!node)continue;
      const angle=-steerAt(i^1);
      if(node.rotation.y!==angle)node.rotation.y=angle;
    }
    const travel=lastPosition.current.distanceTo(posePos);
    if(provincialDrive)provincialDrive(posePos.x,posePos.z,headingNow,dt,!!respawn||travel>=1);
    else if(travel<1&&wheelNodes.length){
      const slot=r.model_slot??r.slot;
      const radius=hardware?.wheel_radius_m||(slot===1?.09:slot===2||slot===7?.085:slot===4?.08:.075);
      for(let i=0;i<wheelNodes.length;i++){
        const node=wheelNodes[i];
        const {channel:k,forward}=channels[i];
        const angle=r.wheel_angular_velocity?r.wheel_angular_velocity[k]*dt:travel/radius;
        if(angle!==0)node.rotation.z+=forward*angle;
        if(legs||sampledWheelPose||!r.suspension)continue;
        node.position.y=(steering[i]?0:radius)+(hardware?.suspension_rest_m||.09)-suspAt(k);
      }
    }
    lastPosition.current.copy(posePos);
    // Only the rear steering pods slide. The pneumatic command
    // already contributes to rear suspension length. Keep tyre compression
    // local to the wheel without adding the lift twice.
    if(dual&&r.suspension)for(let i=0;i<2;i++){
      const stroke=suspAt(i^1)-(hardware?.suspension_rest_m??.09);
      const actual=dual.travel(i,stroke);
      wheelNodes[i].position.y=actual-stroke;
    }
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
    for(const node of rotorNodes)node.rotation.y+=dt*((r.motor_power_w??(r.z>.5?1000:0))>100?90:0);
    // Older replays omit the body quaternion. Sampled rigs already carry their deck height and tilt.
    if(body&&!sampledWheelPose&&!r.quaternion){body.rotation.z=physicalAlive?Math.sin(clock.elapsedTime*8+r.slot)*.006:-.08;body.position.y=physicalAlive?Math.min(.025,r.vx*r.vx*.001):-.08;}
    if(gunElevator){
      const travel=(state:Robot)=>state.transform_allowed?(state.muzzle_height_m??hardware?.muzzle_z_m??0)-(hardware?.muzzle_z_m??0):state.crouched?-.265:0;
      gunElevator.position.y=THREE.MathUtils.lerp(travel(old),travel(r),alpha);
    }
    for(const node of foldMasts){const rest=node.userData.rest_height_m??.30,height=rest+((node.userData.folded_height_m??.08)-rest)*fold;node.scale.y=height/rest;node.position.y=(node.userData.base_z_m??.10)+height/2;}
    if(shoulder)shoulder.rotation.z=ext*.72;
    if(forearm)forearm.rotation.z=ext*2.47;
    if(heldUnit.current){const selectedTip=r.unit_pickup?.arm===1?r.arm2_tip:r.arm_tip;const held=r.unit_pickup?.held&&r.alive&&selectedTip;heldUnit.current.visible=!!held;
      if(held){group.current.updateWorldMatrix(true,false);const tip=point({x:selectedTip![0],y:selectedTip![1],z:selectedTip![2]},0,f.court.width,f.court.height);
        heldUnit.current.position.copy(group.current.worldToLocal(tip));
        const q=(r.unit_pickup?.arm===1?r.arm2_joints:r.arm_joints)||[0,0,0,0,0,0,0],yaw=q[0]+q[3],pitch=q[4];
        heldUnit.current.quaternion.setFromUnitVectors(new THREE.Vector3(1,0,0),new THREE.Vector3(Math.cos(yaw)*Math.cos(pitch),-Math.sin(pitch),Math.sin(yaw)*Math.cos(pitch)));}}
    if(!mast)carried.forEach((node,i)=>{if(node)node.visible=i<r.carried_units;});
    if(ring.current){ring.current.visible=selected===id&&!hidden;ring.current.rotation.z=clock.elapsedTime*.2;}
    if(shield.current){shield.current.visible=r.alive&&r.shield>0&&!hidden;shieldSurface.uniforms.uTime.value=f.time;}
    // Only the optical cover is inside the camera. Keep the articulated rig.
    optics.cockpit(!!hidden);
    balanceFall?.(group.current,feed.current,r,old,alpha);
    clearSight.value=hidden&&lowCockpit?tdtClearRadius:0;
    group.current.visible=true;
    sight?.(lobLift,lobScope.active?lobScope:undefined);
    custom?.update(sampleTime,r,localRig?pressed:roomKeys[keyId]??0,undefined,fold);
    // Sample the outlet in the same draw as the chassis, pitch and recoil.
    const shots=f.projectiles.length?launches.update(f,feed.current.previous).fresh.get(id):undefined;
    if(shots?.length){
      if(custom&&privateRig?.mounts?.speed&&applyMounts){
        const pose=optics.sample(r,yaw,elevation);
        applyMounts(pose);
        exitPoint.copy(pose.muzzle);
        for(const p of shots)shotOutlets.set(p,exitPoint);
      }else if(!custom&&outlet){
        outlet.getWorldPosition(exitPoint);
        for(const p of shots)shotOutlets.set(p,exitPoint);
      }
    }
    if(hidden&&role!=='aerial'){
      const pose=optics.sample(r,yaw,elevation);
      applyMounts?.(pose);
      groundLenses.set(feed,pose);
    }
  },-.5);
  const select=(e:ThreeEvent<PointerEvent>)=>{e.stopPropagation();onSelect(id);};
  return <group ref={group} name={'robot:'+id} onPointerDown={select}>
    {custom?<group visible={false}><primitive object={asset}/></group>:<primitive object={asset}/>}
    {custom&&<primitive object={custom.root} visible={!hidden||!!exterior}/>}
    {(role==='engineer'||role==='heavy')&&!concept&&!mast&&!dual&&<group ref={heldUnit} visible={false}>
      <primitive object={unitAsset} rotation={[0,0,-Math.PI/2]}/>
    </group>}
    {role==='engineer'&&<PickupHud id={id} feed={feed} hidden={hidden}/>}
    <mesh ref={ring} rotation={[-Math.PI/2,0,0]} position={[0,.024,0]} visible={selected===id}><ringGeometry args={[.75,.79,48]}/><meshBasicMaterial color="#edc27a" transparent opacity={.9} side={THREE.DoubleSide}/></mesh>
    <mesh ref={shield} position={[0,.47,0]} visible={false}><sphereGeometry args={[.82,20,12]}/><shaderMaterial {...shieldSurface}/></mesh>
  </group>;
}

// RMUC 2027 aerial robots: each hangar's drones fly as separate bodies (robot.drones). A drone is
// its own follow target: clicking it selects `<hangar>-d<index>`, and selecting the hangar lights
// every body it launched so the viewer can pick one of them from the field.
function DroneModel({robot,droneId,index,team,url,feed,selected,onSelect,groundView}:{robot:string;droneId:string;index:number;team:TeamId;url:string;feed:MutableRefObject<RenderFeed>;selected:string;onSelect:(id:string)=>void;groundView:boolean}){
  const asset=useAsset(url,team),group=useRef<THREE.Group>(null),now=useMemo(()=>new THREE.Quaternion(),[]),was=useMemo(()=>new THREE.Quaternion(),[]);
  const id=droneId,ring=useRef<THREE.Mesh>(null);
  const envelope=useMemo(()=>isCustomAsset(url)?null:droneEnvelope(asset),[asset,url]);
  const wake=useMemo(()=>new DroneWake(team),[team]);
  const spin=useRef({time:0,speed:0});
  useEffect(()=>()=>wake.dispose(),[wake]);
  const rotors=useMemo(()=>{const nodes:THREE.Object3D[]=[];asset.traverse(o=>{if(o.name.startsWith('Rotor_')&&!(o instanceof THREE.Mesh))nodes.push(o);});return nodes;},[asset]);
  useLayoutEffect(()=>{
    if(!isCustomAsset(url))return batchDroneRotors(asset,rotors);
  },[asset,rotors,url]);
  const lighting=useMemo(()=>chassisLighting(asset),[asset]);
  useFrame(({clock,camera},dt)=>{const f=feed.current.frame;if(!f||!group.current)return;const r=f.robots.find(r=>r.id===robot),d=r?.drones?.[index];if(!d){group.current.visible=false;return;}
    const old:Drone=feed.current.previous?.robots.find(o=>o.id===robot)?.drones?.[index]||d,alpha=liveAlpha(feed.current);
    const bay=f.court.hangars?.[team];
    if(bay&&envelope)asset.position.y=THREE.MathUtils.lerp(
      droneSeatOffset(old,bay.z,envelope.seat),droneSeatOffset(d,bay.z,envelope.seat),alpha);
    group.current.visible=true;group.current.position.copy(point(d,0,f.court.width,f.court.height)).lerp(point(old,0,f.court.width,f.court.height),1-alpha);
    // The same opaque well shields both desktop and handset ground cameras.
    // Keep the launch transition, multi-camera station and overhead views live.
    asset.visible=!(groundView&&bay&&envelope&&d.state==='docked'&&old.state==='docked'&&
      belowDeck(camera.position.y,bay.z,group.current.position.y+asset.position.y+envelope.top));
    const a=d.quaternion,b=old.quaternion||a;now.set(-a[0],-a[2],-a[1],a[3]).normalize();was.set(-b[0],-b[2],-b[1],b[3]).normalize();group.current.quaternion.copy(was.slerp(now,alpha)).normalize();
    const before=feed.current.previous?.time??f.time;
    const time=THREE.MathUtils.lerp(before,f.time,alpha);
    wake.update(d,group.current.position,time,feed.current.generation);
    const step=THREE.MathUtils.clamp(time-spin.current.time,0,.1);
    spin.current.time=time;
    const spooling=d.state==='docked'&&d.flight_phase==='dispatch'&&(r?.model_slot===2764?(d.phase_until??0)-time<.85:d.lift_drop_m===0);
    spin.current.speed+=((d.state==='flying'?120:spooling?62:0)-spin.current.speed)*dampFactor(10,step);
    const turn=step*spin.current.speed;
    if(turn!==0)for(let k=0;k<rotors.length;k++)rotors[k].rotation.y+=turn*(k%2?1:-1);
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

function BaseModel({matrixArmor,team,feed,url,bounce}:{matrixArmor:boolean;team:TeamId;feed:MutableRefObject<RenderFeed>;url:string;bounce:FieldLight}){
  const field=useRobotScene(STEP_FIELD);
  const part=field.getObjectByName('StepBase_'+team);
  const receiver=feed.current.frame?.bases[team]?.step_base_armor;
  const original=useGLTF(receiver?BASE_RECEIVER:url).scene;
  const asset=useAsset(url,team,part,original),group=useRef<THREE.Group>(null),opening=useRef(0);
  const [sticker,detectorSticker]=useTexture([BASE_STICKER,DETECTOR_STICKER]);
  useLayoutEffect(()=>part&&url==='/assets/base-ch4.glb'?installBaseFinish(asset,bounce.grain):undefined,[asset,part,url,bounce]);
  useLayoutEffect(()=>url==='/assets/base-ch4.glb'?installBaseStickers(asset,sticker,detectorSticker):undefined,
    [asset,sticker,detectorSticker,url]);
  const poseDetector=useMemo(()=>bindDartDetector(asset,team),[asset,team]);
  const armor=useMemo(()=>structureArmorLights(asset),[asset]);
  useLayoutEffect(()=>matrixArmor?mountBaseMatrix(asset,armor):undefined,[matrixArmor,asset,armor]);
  const halo=useRef<ReturnType<typeof structureGlow>|null>(null);
  useLayoutEffect(()=>{
    const rig=structureGlow(asset,armor,true);
    halo.current=rig;
    group.current!.add(rig.points,rig.bounce);
    return ()=>{halo.current=null;rig.dispose();};
  },[asset,armor,matrixArmor]);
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
  useFrame((_,dt)=>{
    const {frame,previous}=feed.current;
    if(!frame||!group.current)return;
    const b=frame.bases[team];
    group.current.position.copy(point(b,0,frame.court.width,frame.court.height));
    // The structure's own turn: blue's base faces the field, half a turn from the asset's own axes.
    group.current.rotation.y=-(b.yaw??(team==='blue'?Math.PI:0));
    const alpha=liveAlpha(feed.current);
    poseDetector?.(frame,previous,alpha);
    const time=THREE.MathUtils.lerp(previous?.time??frame.time,frame.time,Math.min(1,alpha));
    armor.value=armorBlackout(time,b.armor_hit_times,previous?.bases[team]?.armor_hit_times);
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
    const glow=b.hp>0?1.1+Math.sin(time*2)*.15:0;
    for(const m of glows){
      m.emissiveIntensity=glow;
      m.color.set(b.hp>0?LED_COLORS[team]:'#1a1c20');
    }
    halo.current?.update(b.hp>0);
  });
  return <group ref={group}><primitive object={asset}/>{!part&&<StructureDetails asset={asset} url={url}/>}</group>;
}

// A 2027 outpost rebuilt by the other team carries that team's lights and shell tint.
function OutpostModel({matrixArmor,team,feed}:{matrixArmor:boolean;team:TeamId;feed:MutableRefObject<RenderFeed>}){
  const asset=useAsset(STEP_OUTPOST,team),group=useRef<THREE.Group>(null),rotor=asset.getObjectByName('ArmorRotor');
  const armor=useMemo(()=>structureArmorLights(asset),[asset]);
  const step=useGLTF(matrixArmor?STEP_ARMOR:STEP_OUTPOST).scene;
  useLayoutEffect(()=>matrixArmor?mountOutpostMatrix(asset,armor,step):undefined,[matrixArmor,asset,armor,step]);
  const halo=useRef<ReturnType<typeof structureGlow>|null>(null);
  useLayoutEffect(()=>{
    const rig=structureGlow(asset,armor,false);
    halo.current=rig;
    group.current!.add(rig.points,rig.bounce);
    return ()=>{halo.current=null;rig.dispose();};
  },[asset,armor,matrixArmor,step]);
  const detail=useMemo(()=>bindRobotLod(asset,touch),[asset]);
  // Same as the base: the glowing and tinted materials are collected once instead of walking the
  // whole outpost model on every frame.
  const tinted=useMemo(()=>{const glow:THREE.MeshStandardMaterial[]=[],primary:THREE.MeshStandardMaterial[]=[];asset.traverse(o=>{if(!(o instanceof THREE.Mesh))return;for(const m of Array.isArray(o.material)?o.material:[o.material]){if(!(m instanceof THREE.MeshStandardMaterial))continue;if(m.name.startsWith('TeamGlow'))glow.push(m);else if(m.name.startsWith('TeamPrimary'))primary.push(m);}});return {glow,primary};},[asset]);
  useFrame(({camera,gl})=>{const f=feed.current.frame,b=f?.outposts?.[team];if(!b||!group.current)return;
    group.current.position.set(b.x-f!.court.width/2,b.z??0,b.y-f!.court.height/2);
    detail?.(camera,group.current.position,gl.domElement.height,false,1.578);
    const previous=feed.current.previous,old=previous?.outposts?.[team],alpha=liveAlpha(feed.current);
    const time=THREE.MathUtils.lerp(previous?.time??f!.time,f!.time,Math.min(1,alpha));
    armor.value=armorBlackout(time,b.armor_hit_times,old?.armor_hit_times);
    const was=old?.rotation??b.rotation??0,turn=(b.rotation||0)-was;
    if(rotor)rotor.rotation.y=-(was+Math.atan2(Math.sin(turn),Math.cos(turn))*alpha);const held=b.owner??team;
    for(const m of tinted.glow){m.emissiveIntensity=b.hp>0?(m.userData.glow??=m.emissiveIntensity):0;m.color.set(b.hp>0?LED_COLORS[held]:'#1a1c20');m.emissive.set(LED_COLORS[held]);}
    for(const m of tinted.primary)m.color.set(SHELL[held]);
    halo.current?.update(b.hp>0);
  });
  return <group ref={group}><primitive object={asset}/></group>;
}


const RUNE_OFF=new THREE.Color('#1b2126');
function lamp(m:THREE.MeshStandardMaterial,on:boolean,color:THREE.Color,intensity=2){m.color.copy(on?color:RUNE_OFF);m.emissive.copy(color);m.emissiveIntensity=on?intensity:0;}

const STEP_RUNE='/assets/rune-rmuc2027.glb';
function runeAsset(frame:Frame){
  return frame.court.rune?STEP_RUNE:undefined;
}

// One coaxial lamp face per team (5.5.2): red faces the red half, blue the blue half.
function useRuneView(feed:MutableRefObject<RenderFeed>,team:TeamId){
  const view=useMemo<RuneView>(()=>({points:new Map(),hit_deadline:0,pair_deadline:0}),[]);
  useLayoutEffect(()=>{
    const sides=runeViews.get(feed)??{};
    runeViews.set(feed,sides);
    sides[team]=view;
    return ()=>{if(sides[team]===view)delete sides[team];};
  },[feed,team,view]);
  return view;
}

function RuneFace({team,feed,url}:{team:TeamId;feed:MutableRefObject<RenderFeed>;url:string}){
  const view=useRuneView(feed,team);
  const asset=useAsset(url,team),group=useRef<THREE.Group>(null),rotor=asset.getObjectByName('RuneRotor');
  const detail=useMemo(()=>{
    if(url!==STEP_RUNE)return null;
    const sphere=new THREE.Box3().setFromObject(asset).getBoundingSphere(new THREE.Sphere());
    return {select:bindRobotLod(asset,touch),radius:sphere.radius};
  },[asset,url]);
  const lamps=useRef<ReturnType<typeof batchRuneLamps>|null>(null);
  useLayoutEffect(()=>{
    if(!rotor)return;
    const display=batchRuneLamps(rotor,LED_COLORS[team]);
    lamps.current=display;
    return ()=>{lamps.current=null;display.dispose();};
  },[rotor,team]);
  const armIds=useMemo(()=>[0,1,2,3,4],[]);
  const angles=useMemo<number[]>(()=>[],[]);
  const local=useMemo(()=>new THREE.Vector3(),[]),inverse=useMemo(()=>new THREE.Matrix4(),[]);
  useFrame(({camera,gl})=>{view.points.clear();const f=feed.current.frame,rune=f?.court.rune,state=f?.runes?.[team];if(!f||!rune||!state||!group.current||!rotor)return;
    const yaw=rune.axis_yaw||0,sign=team==='red'?-1:1,offset=rune.face_offset_m??.35;
    const cos=Math.cos(yaw),sin=Math.sin(yaw);
    group.current.position.set(rune.x+sign*offset*cos-f.court.width/2,rune.z,rune.y+sign*offset*sin-f.court.height/2);
    detail?.select(camera,group.current.position,gl.domElement.height,false,detail.radius);
    const facing=Math.atan2(-sign*sin,sign*cos);
    if(group.current.rotation.y!==facing)group.current.rotation.set(0,facing,0);
    group.current.updateWorldMatrix(true,false);
    const targets=(state.targets||[]) as {x:number;y:number;z:number;arm:number}[];
    inverse.copy(group.current.matrixWorld).invert();
    const blend=liveAlpha(feed.current),previous=feed.current.previous?.runes?.[team]?.targets||[];
    view.hit_deadline=state.hit_deadline;
    view.pair_deadline=state.pair_deadline;
    angles.length=targets.length;
    for(let i=0;i<targets.length;i++){
      const t=targets[i];
      let old=t;
      for(let k=0;k<previous.length;k++)if(previous[k].arm===t.arm){old=previous[k];break;}
      const px=old.x+(t.x-old.x)*blend,py=old.y+(t.y-old.y)*blend,pz=old.z+(t.z-old.z)*blend;
      if(lamps.current&&runeArmLight(state,t.arm,f.time)==='target')view.points.set(t.arm,[px,py,pz]);
      // Inline of `point(x, y, z, 0)`: this runs for five arms on each of the two faces every frame.
      local.set(px-f.court.width/2,pz,py-f.court.height/2).applyMatrix4(inverse);
      angles[i]=Math.atan2(local.z,local.y);
    }
    if(angles.length)rotor.rotation.x=angles[0];
    // Map each modelled arm to the engine arm it covers after the rotation.
    for(let node=0;node<5;node++){
      const want=angles[0]+node*Math.PI*2/5;
      let best=Infinity;
      armIds[node]=node;
      for(let k=0;k<angles.length;k++){
        // Both angles are already in radians. Reduce to the nearest full
        // turn instead of three transcendental calls for every pair of arms.
        const diff=angles[k]-want,d=Math.abs(diff-Math.round(diff/(2*Math.PI))*(2*Math.PI));
        if(d<best){best=d;armIds[node]=targets[k].arm;}
      }
    }
    const prior=feed.current.previous?.time??f.time;
    lamps.current?.update(state,f.time,armIds,prior+(f.time-prior)*blend);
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
  const court=props.feed.current.frame?.court;
  return court?.layout_revision==='chapter4-2027-v2'&&props.url==='/assets/tech-core-ch4v2.glb'
    ? <TechCore2027 {...props}/> : <LegacyTechCore {...props}/>;
}
function TechCore2027({team,feed}:TechCoreProps){
  const rig=useMemo(()=>createTechCore(team),[team]);
  const detail=useMemo(()=>touch?bindRobotLod(rig.root,true):null,[rig]);
  useLayoutEffect(()=>batchCoreMetal(rig.root),[rig]);
  useEffect(()=>()=>{
    const seats=displayedSeats.get(feed);
    if(seats?.[team]===rig.unit)delete seats[team];
    rig.dispose();
  },[rig,feed,team]);
  useFrame(({camera,gl})=>{
    const {frame,previous}=feed.current;
    if(!frame)return;
    rig.update(frame,previous,liveAlpha(feed.current));
    detail?.(camera,rig.head.position,gl.domElement.height,false,1);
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
  useFrame(({clock})=>{const f=feed.current.frame,frame=f?.court.assembly_frames?.[team],state=f?.assemblies?.[team];if(!f||!frame||!group.current||!nodes.carriage||!nodes.lift||!nodes.yaw||!nodes.pitch||!nodes.roll)return;
    const [ox,oy]=frame.origin,[ax,ay]=frame.x_axis,floor=Math.min(oy,f.court.height-oy)*Math.tan(1.5*Math.PI/180);
    group.current.position.set(ox-f.court.width/2,floor+(frame.z0_m||.5),oy-f.court.height/2);group.current.rotation.set(0,Math.atan2(-ay,ax),0);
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
  const view=useRuneView(feed,team);
  useFrame(()=>{view.points.clear();const f=feed.current.frame,state=f?.runes?.[team],targets=state?.targets;if(!f||!targets?.length)return;
    view.hit_deadline=state.hit_deadline;
    view.pair_deadline=state.pair_deadline;
    const center=beamCenter.set(targets.reduce((s:number,t:any)=>s+t.x,0)/5-f.court.width/2,targets.reduce((s:number,t:any)=>s+t.z,0)/5,targets.reduce((s:number,t:any)=>s+t.y,0)/5-f.court.height/2);
    const yaw=f.court.rune?.axis_yaw||0;
    const blend=liveAlpha(feed.current),previous=feed.current.previous?.runes?.[team]?.targets||[];
    targets.forEach((t:any,i:number)=>{const old=previous.find((o:{arm:number})=>o.arm===t.arm)||t;const x=old.x+(t.x-old.x)*blend,y=old.y+(t.y-old.y)*blend,z=old.z+(t.z-old.z)*blend,target=beamTarget.set(x-f.court.width/2,z,y-f.court.height/2),head=heads.current[i],card=cards.current[i];
      if(head){head.position.copy(target);head.rotation.y=Math.PI/2-yaw;}
      const light=runeArmLight(state,t.arm??i,f.time),tint=colors[team];
      if(card&&light==='target')view.points.set(t.arm??i,[x,y,z]);
      if(card)lamp(card.material as THREE.MeshStandardMaterial,light!=='off',tint,1.4);
      const beam=beams.current[i];if(beam){direction.copy(target).sub(center);beam.position.copy(center).add(target).multiplyScalar(.5);beam.scale.y=direction.length();beam.quaternion.setFromUnitVectors(Y_UP,direction.normalize());}
      if(beam)lamp(beam.material as THREE.MeshStandardMaterial,light==='active'||light==='hit',tint,1.1);
    });
  });
  return <group>{[0,1,2,3,4].map(i=><group key={i}><group ref={e=>{heads.current[i]=e;}}><mesh><boxGeometry args={[.35,.35,.045]}/><meshStandardMaterial color="#172027" metalness={.65} roughness={.4}/></mesh><mesh ref={e=>{cards.current[i]=e;}} position={[0,0,.027]}><circleGeometry args={[.15,32]}/><meshStandardMaterial color={TEAM_COLORS[team]} emissive={TEAM_COLORS[team]} side={THREE.DoubleSide} metalness={.35} roughness={.55}/></mesh>{Array.from({length:10},(_,k)=>(k+1)*.015).map(radius=><mesh key={radius} position={[0,0,.029]}><ringGeometry args={[radius-.003,radius,32]}/><meshBasicMaterial color="#283039" side={THREE.DoubleSide}/></mesh>)}</group><mesh ref={e=>{beams.current[i]=e;}}><boxGeometry args={[.065,1,.04]}/><meshStandardMaterial color="#364149" metalness={.7} roughness={.45}/></mesh></group>)}</group>;
}


function DartStations({feed,court}:{feed:MutableRefObject<RenderFeed>;court:Frame['court']}){
  const [station,launcher]=useGLTF([STATION_ASSET,DART_ASSET]);
  const bays=useMemo(()=>(['red','blue'] as const).map(team=>{
    const bay=createDartStation(team,station.scene,launcher.scene,court);
    const bounds=new THREE.Box3().setFromObject(bay.root).getBoundingSphere(new THREE.Sphere());
    const bound={...bay,team,bounds,select:bindRobotLod(bay.root,touch),ready:false};
    void preloadRobotLod().then(()=>{bound.ready=true;});
    return bound;
  }),[station.scene,launcher.scene,court.height,court.floor_slope_deg]);
  useFrame(({camera,gl})=>{
    const {frame,previous,prematch}=feed.current;
    if(!frame)return;
    const alpha=liveAlpha(feed.current);
    for(const bay of bays){
      // The command director parks the spectator camera above the field.
      // Only the selected team's close-up should request the original index.
      const lens=feed.current.hangarGimbal;
      bay.select(camera,bay.bounds.center,gl.domElement.height,
        lens?.mode==='launcher'&&lens.team===bay.team,bay.bounds.radius);
      bay.update(frame,previous,alpha,prematch,bay.ready);
    }
  });
  return <>{bays.map(bay=><primitive key={bay.root.name} object={bay.root}/>)}</>;
}

function LeagueMap({frame,feed,bounce}:{bounce:FieldLight;frame:Frame;feed:MutableRefObject<RenderFeed>}){
  const grain=preloadFieldGrain(options.effects!=='low');
  if(grain)use(grain);
  const court=frame.court;
  const bake=use(preloadLeagueBake());
  const field=useMemo(()=>createLeagueField(court),[court.layout_revision,court.width,court.height]);
  useLayoutEffect(()=>{
    const atlas=bindFieldBake(field.root,bake);
    const finish=fieldFinish(field.root,court.width,court.height,options.effects!=='low');
    if(finish)for(const [material,kind] of finish.surfaces){
      bounce.bind(material,{...finish,stepFloor:true,league:true,markings:field.markings},kind);
      material.needsUpdate=true;
    }
    const clearance=bindLensClearance(field.root,court.width,court.height);
    lensClearances.set(feed,clearance);
    return ()=>{
      lensClearances.delete(feed);clearance.dispose();
      atlas?.dispose();finish?.dispose();
    };
  },[bounce,court.width,court.height,feed,field,bake]);
  useEffect(()=>()=>field.dispose(),[field]);
  useFrame(()=>field.update(feed.current.frame?.zones));
  return <primitive object={field.root}/>;
}

function CourtMap({frame,feed,bounce}:{bounce:FieldLight;frame:Frame;feed:MutableRefObject<RenderFeed>}){
  // A replay's asset URL, its terrain flag and the teams' station snapshots
  // are never inputs to map selection. Use one terrain for the whole match.
  const grain=preloadFieldGrain(options.effects!=='low');
  const asset=useAsset(STEP_FIELD);
  const bake=use(preloadFieldBake());
  if(grain)use(grain);
  const finish=useMemo(()=>fieldFinish(asset,frame.court.width,frame.court.height,options.effects!=='low'),
    [asset,frame.court.width,frame.court.height]);
  useEffect(()=>()=>finish?.dispose(),[finish]);
  useLayoutEffect(()=>finish?.stepFloor?bindStepFloorPaint(asset):undefined,[asset,finish?.stepFloor]);
  // Bind before the static batch copies the secondary texture coordinates.
  useLayoutEffect(()=>{
    const map=bindFieldBake(asset,bake);
    return ()=>map?.dispose();
  },[asset,bake]);
  useLayoutEffect(()=>{
    if(!finish)return;
    for(const [material,kind] of finish.surfaces){
      bounce.bind(material,finish,kind,frame.court.layout_revision==='chapter4-2027-v2');
      material.needsUpdate=true;
    }
  },[bounce,finish,frame.court.layout_revision]);
  useLayoutEffect(()=>{
    if(options.effects!=='low')return bindVenueMetal(asset,bounce.atlas,false,true);
  },[asset,bounce]);
  useLayoutEffect(()=>{
    const restoreNet=frame.court.layout_revision==='chapter4-2027-v2'?bindEntryOpenings(asset):undefined;
    const restore=batchMeasuredFloor(asset);
    const clearance=bindLensClearance(asset,frame.court.width,frame.court.height);
    lensClearances.set(feed,clearance);
    return ()=>{lensClearances.delete(feed);clearance.dispose();restore();restoreNet?.();};
  },[asset,feed,frame.court.width,frame.court.height,frame.court.layout_revision]);
  // Small field props (plate edges, bolts, sign posts) cast shadows nobody can see, and every caster
  // is a full draw in the shadow pass. The terrain and the big masses keep theirs.
  useEffect(()=>{asset.traverse(o=>{if(!(o instanceof THREE.Mesh)||!o.castShadow)return;if(!o.geometry.boundingSphere)o.geometry.computeBoundingSphere();const radius=o.geometry.boundingSphere?.radius??0;if(radius>0&&radius<.45)o.castShadow=false;});},[asset]);
  // Only fixed batches. The units, tags, core and
  // articulated bases have their own transforms and never enter this list.
  const fieldDetail=useMemo(()=>{
    asset.updateWorldMatrix(true,true);
    return [...fieldDetailNodes].flatMap(name=>{
      const node=asset.getObjectByName(name);
      if(!(node instanceof THREE.Mesh))return [];
      if(!node.geometry.boundingSphere)node.geometry.computeBoundingSphere();
      const bounds=node.geometry.boundingSphere.clone().applyMatrix4(node.matrixWorld);
      return [{bounds,select:bindRobotLod(node,touch)}];
    });
  },[asset]);
  useFrame(({camera,gl})=>{
    for(const {bounds,select} of fieldDetail)select(camera,bounds.center,gl.domElement.height,false,bounds.radius);
  });
  return <group><primitive object={asset}/>
    <DartStations court={frame.court} feed={feed}/>
    <SupplyTags court={frame.court} asset={asset}/>
    <ResourceStation team="red" frame={frame} feed={feed}/>
    <ResourceStation team="blue" frame={frame} feed={feed}/>
    <MapDetails court={frame.court}/></group>;
}

// A lineup-intro camera cut: the overlay names the segment, the camera frames it for `length` seconds.
export type IntroShot={key:string;segment:IntroSegment;length:number};
const ease=(u:number)=>u*u*(3-2*u);
function introCamera(shot:IntroShot,u:number,frame:Frame,camera:THREE.Camera,look:THREE.Vector3){
  const s=shot.segment,e=ease(u);
  if(isLeague(frame)&&s.kind==='team'){
    const dir=s.team==='red'?1:-1;
    const zone=frame.court.zones.find(z=>z.id===s.team+'_supply')!;
    const x=zone.x-frame.court.width/2,z=zone.y-frame.court.height/2;
    camera.position.set(x+dir*(3.3-e),2.3-e*.7,z+dir*(2.2+e));
    look.set(x,.3,z);
  }
  else if(s.kind==='open'){const a=-1.05+e*1.25,r=7+e*15,h=(1.6+e*14)*1.15;camera.position.set(Math.sin(a)*r,h,Math.cos(a)*r);look.set(0,1.4*(1-e),-.4*e);}
  else if(s.kind==='team'){const side=s.team==='red'?1:-1;camera.position.set(side*(-3.2-2.8*e),(3.6-1.1*e)*1.15,side*(4.8-1.6*e));look.set(side*-11.2,.35,side*.4);}
  else if(s.kind==='faceoff'){camera.position.set(0,(17.5-3*e)*1.15,21.5-3.5*e);look.set(0,0,-.9);}
  else{
    const r=frame.robots.find(r=>r.id===s.id);if(!r)return;
    const hw=frame.robot_models?.[String(r.model_slot??r.slot)],dims=hw?.stowed_m||[.6,.6,.5],size=Math.max(dims[0],dims[1]),tall=dims[2]||.5;
    const p=point(r,0,frame.court.width,frame.court.height),a=r.heading+.8-e*.6,d=(1.35+size*1.9)*(1.12-.22*e),h=Math.max(.6,tall*1.05)+.3*e;
    camera.position.set(p.x+Math.cos(a)*d,p.y+h,p.z+Math.sin(a)*d);
    const half={x:frame.court.width/2+1.5,z:frame.court.height/2+1.5};camera.position.x=THREE.MathUtils.clamp(camera.position.x,-half.x,half.x);camera.position.z=THREE.MathUtils.clamp(camera.position.z,-half.z,half.z);
    look.set(p.x,p.y+tall*.42,p.z);
  }
  if(isLeague(frame)&&(s.kind==='open'||s.kind==='faceoff'))camera.position.multiplyScalar(.53);
  // The command station can leave this camera in its overhead orientation during loading.
  camera.up.set(0,1,0);
  camera.lookAt(look);
}
function Director({exteriorAngle,aimPreview,mode,selected,feed,audio,onCanvas,onRender,shot,pilot,mobile,driverLens,driverLight,guide,transfer}:{exteriorAngle?:number;aimPreview?:boolean;mode:CameraMode;selected:string;feed:MutableRefObject<RenderFeed>;audio?:SoulAudio;onCanvas:(canvas:HTMLCanvasElement)=>void;onRender:()=>void;shot?:IntroShot|PostShot|null;pilot?:string|null;mobile:MobileFrames|null;driverLens?:THREE.Frustum;driverLight?:FieldLight['cues']['uDriverView'];guide?:GuideTarget;transfer?:SeatTransfer}){
  const {camera,gl,size}=useThree(),controls=useRef<Controls>(null),target=useMemo(()=>new THREE.Vector3(),[]);const previousMode=useRef('');
  const bloom=useMemo(()=>matchBloom(options.effects==='low'||touch),[gl]);
  useEffect(()=>{bloom.warm(gl);return ()=>bloom.dispose();},[gl,bloom]);
  const renderSight=useSightRenderer(!!pilot,bloom.draw);
  const blur=useMemo(()=>firstPersonBlur(options.motionBlur),[gl]);
  const reduced=useMemo(()=>window.matchMedia('(prefers-reduced-motion: reduce)'),[]);
  useEffect(()=>{
    if(!reduced.matches)blur.warm(gl);
    return ()=>blur.dispose();
  },[blur,gl,reduced]);
  const projection=useMemo(()=>new THREE.Matrix4(),[]);
  useEffect(()=>{
    if(!mobile)return;
    const reset=()=>mobile.reset();
    gl.domElement.addEventListener('webglcontextlost',reset);
    return()=>{gl.domElement.removeEventListener('webglcontextlost',reset);reset();};
  },[gl,mobile]);
  const ghost=useMemo(()=>new GhostCamera(),[]);
  useEffect(()=>{
    if(mode==='ghost'&&!pilot&&!shot)return ghost.attach(gl.domElement);
  },[gl,ghost,mode,pilot,shot]);
  const station=useMemo(()=>pilot&&feed.current.frame?.robots.some(r=>r.id===pilot&&r.drones?.length)?new CommandView():null,[pilot,feed]);
  useEffect(()=>()=>station?.dispose(),[station]);
  const seatCamera=useMemo(()=>guide?new SeatCamera():null,[guide]);
  const commandCamera=useMemo(()=>guide&&station?new GuideCommandCamera():null,[guide,station]);
  // Read the final pose after the bullet chase and before frustum culling.
  // The same WebGL camera and drawing budget cover the whole move.
  useFrame(({camera,scene},dt)=>{
    if(!seatCamera||mobile&&!mobile.drawing)return;
    const cam=camera as THREE.PerspectiveCamera;
    const {frame,hangarGimbal,paused}=feed.current;
    if(!frame)return;
    const hangar=station&&frame.robots.find(r=>r.id===pilot);
    if(!transfer){
      if(station&&hangar&&commandCamera){
        commandCamera.update(cam,scene,frame,hangar,station,hangarGimbal,guide?.commandCamera,paused?0:mobile?.drawDelta??dt);
      }
      seatCamera.remember(commandCamera?.active?cam:station?.outgoingLens(hangarGimbal)??cam);
      return;
    }
    const lens=station&&hangar?station.hangarLens(frame,hangar,hangarGimbal):cam;
    seatCamera.fly(cam,lens,transfer,frame.court,mobile?.drawDelta??dt);
  },.55);
  useFrame(({gl},dt)=>{
    mobile?.plan(gl.getContext(),dt,document.hidden);
    if(pilot)advanceSight(dt,feed.current.frame?.robots.find(r=>r.id===pilot)?.model_slot===2711);
    beginSceneFrame(feed.current);groundLenses.delete(feed);
  },-100);
  useEffect(()=>warmSight(sightRigMap(feed),pilot??''),[feed,pilot]);
  const visionBlockers=useMemo(()=>visionObstacles(sightRigMap(feed),pilot??''),[feed,pilot]);
  useEffect(()=>()=>{if(pilot){
    if(groundSight.id===pilot)groundSight.id='';
    if(visionSight.id===pilot){visionSight.id='';visionSight.blocked=undefined;visionSight.hasRig=undefined;}
  }},[pilot]);
  useEffect(()=>endSceneFrame,[]);
  const shadow=useRef({slot:-1,frame:null as Frame|null,generation:'',paused:false,shown:0,meshes:0,casters:0,geometries:-1});
  // Time the frame independently from the chosen rendering resolution.
  const perf=useRef({time:0,frames:0,ratio:1,shadow:1,mode:'',hz:60,fastFrames:0,highRefresh:false,
    link:1,applied:1,changes:0,feed:'',lastLink:-1,lastRatio:-1});
  const look=useMemo(()=>new THREE.Vector3(),[]),cut=useRef({key:'',at:0});
  const ear=useMemo(()=>new THREE.Vector3(),[]),ahead=useMemo(()=>new THREE.Vector3(),[]),up=useMemo(()=>new THREE.Vector3(),[]),origin=useMemo(()=>new THREE.Vector3(),[]);
  const sightRay=useMemo(()=>new THREE.Vector3(),[]);
  // Third-person work camera for the heavy's arm, eased so entering and leaving the work view glides.
  // Camera-mode change: the pose the old mode left behind, eased into the new mode's pose.
  const blend=useRef({fromPos:new THREE.Vector3(),fromQuat:new THREE.Quaternion(),t:1});
  const blendTo=useMemo(()=>new THREE.Quaternion(),[]);
  // Scratch for the follow cameras: the chasing pose is rebuilt every rendered frame, so allocating
  // there handed the collector a small vector per frame for no change in the picture.
  const followFocus=useMemo(()=>new THREE.Vector3(),[]),followFrom=useMemo(()=>new THREE.Vector3(),[]),followWanted=useMemo(()=>new THREE.Vector3(),[]);
  // Audience follow: once the pointer takes the camera, `followOrbit` hands the pose to OrbitControls,
  // which keeps the audience's own offset while the target rides the chassis.
  const followOrbit=useRef(false),followId=useRef('');
  const outside=useRef<number|undefined>(undefined);
  // Bearing the follow lens takes: a low-passed copy of the turret yaw (see the `follow` branch).
  const followYaw=useRef({ready:false,id:'',yaw:0});
  const eye=useRef({yaw:0,pitch:0,corrYaw:0});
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
    if(pilot)groundSight.id='';
    // Restore the normal depth range even on a cut to the intro or commander view.
    const {frame,prematch}=feed.current;
    const driving=mode==='fpv'&&!station&&!shot?frame:null;
    const driver=driving?.robots.find(r=>r.id===selected);
    const cam=camera as THREE.PerspectiveCamera;
    const lens=driver?groundLenses.get(feed):undefined;
    const inspecting=exteriorAngle!==undefined&&!!lens&&!!driver&&mode==='fpv'&&pilot===selected;
    // Set the hall before any camera returns early. Lighting never enables cockpit effects.
    if(driverLight)driverLight.value=shot||inspecting?0:
      matchWhiteBalance(frame?.status,prematch?.stage,!!driver);
    // Publish the detector before the video camera is leveled or scoped.
    if(pilot){
      visionSight.id='';
      if(lens?.detectorReady&&driving&&driver?.id===pilot&&driver.alive){
        const dx=driving.court.width/2,dz=driving.court.height/2;
        const {eye,forward,up,muzzle}=visionSight;
        visionSight.focalMm=lens.focalMm;
        eye[0]=lens.vision.x+dx;eye[1]=lens.vision.z+dz;eye[2]=lens.vision.y;
        forward[0]=lens.visionForward.x;forward[1]=lens.visionForward.z;forward[2]=lens.visionForward.y;
        up[0]=lens.visionUp.x;up[1]=lens.visionUp.z;up[2]=lens.visionUp.y;
        muzzle[0]=lens.muzzle.x+dx;muzzle[1]=lens.muzzle.z+dz;muzzle[2]=lens.muzzle.y;
        visionSight.blocked=visionBlockers(lens,dx,dz);
        visionSight.hasRig=id=>sightRigMap(feed).get(id)?.visible===true;
        visionSight.id=pilot;
      }
    }
    const maxNear=mode==='ghost' ? .025 : groundNear(driver);
    const clearance=lensClearances.get(feed);
    if(!lens)clearance?.reset();
    const near=lens&&clearance?clearance(lens.base,lens.position,FPV_FOV,cam.aspect,maxNear):maxNear;
    if(cam.near!==near){cam.near=near;cam.updateProjectionMatrix();}
    if(station){
      firstPerson.current=mode==='fpv';
      previousMode.current='command';
      camera.position.set(0,32,0);
      camera.up.set(0,0,-1);
      camera.lookAt(0,0,0);
      return;
    }
    // The intro owns the camera; the chosen broadcast mode resumes from its default framing afterwards.
    if(shot){
      if('kind' in shot){
        if(cam.fov!==BROADCAST_FOV||cam.far!==220){cam.fov=BROADCAST_FOV;cam.far=220;cam.updateProjectionMatrix();}
        if(previousMode.current!==shot.kind)cut.current={key:shot.kind,at:clock.elapsedTime};
        postCamera(shot,clock.elapsedTime-cut.current.at,cam,look);
        previousMode.current=shot.kind;
      }else{
        const f=feed.current.frame;
        if(cut.current.key!==shot.key)cut.current={key:shot.key,at:clock.elapsedTime};
        if(f)introCamera(shot,Math.min(1,(clock.elapsedTime-cut.current.at)/Math.max(.2,shot.length)),f,camera,look);
        previousMode.current='intro';
      }
      return;
    }
    let boreReference:THREE.Vector3|undefined;
    const scoped=mode==='fpv'&&driver?.alive&&lobScope.active;
    const inspectAim=aimPreview&&mode==='fpv'&&lens?.detectorReady&&pilot===selected;
    const fov=inspecting?35:inspectAim&&lens?.focalMm?detectorFov(lens.focalMm,cam.aspect):mode==='fpv'?FPV_FOV:BROADCAST_FOV;
    const far=mode==='fpv'?160:220;
    if(cam.fov!==fov||cam.far!==far){cam.fov=fov;cam.far=far;cam.updateProjectionMatrix();}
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
      if(mode==='orbit'&&!isLeague(feed.current.frame)){
        camera.position.set(...BROADCAST_EYE);
        controls.current?.target.set(...BROADCAST_TARGET);
      }
    }
    // Reset spectator controls after leaving a rolled cockpit.
    if(mode!=='top'&&mode!=='fpv')camera.up.set(0,1,0);
    // settle() interpolates from the last view on every frame. Give it a
    // fixed end pose until the blend completes, then hand back free orbit.
    if(mode==='orbit'&&isLeague(feed.current.frame)&&blendQ.t<1){
      camera.position.set(0,7.6,14);
      controls.current?.target.set(0,.74,-1.5);
      camera.lookAt(0,.74,-1.5);
    }
    if(mode==='ghost'&&!pilot&&feed.current.frame){
      blendQ.t=1;
      ghost.step(camera,feed.current.frame.court,dt);
    }
    // The top view is written every frame, not once on the switch: the transition eases from the
    // previous pose back over the new one, so a one-shot pose would be pulled away and the camera
    // would park at the old angle. The distance fits the whole court on whichever axis is tighter,
    // so the overhead view looks the same in every window shape.
    if(mode==='top'){
      const court=feed.current.frame?.court;
      const w=court?.width??28,h=court?.height??15;
      const tanV=Math.tan(THREE.MathUtils.degToRad(cam.fov)/2),tanH=tanV*Math.max(.2,cam.aspect);
      // The overhead scan frames the field at `TOP_SCAN_SCALE` of the largest size that fits: the
      // broadcast plates sit along the top of the canvas, so a field that just touched the frame edge
      // had its far half behind them.
      const dist=Math.max((h/2+1.6)/tanV,(w/2+1.6)/tanH,6)/TOP_SCAN_SCALE;
      camera.position.set(0,dist,0);
      camera.up.set(0,0,-1);
      camera.lookAt(0,0,0);
    }
    if(mode==='cinematic'){const a=clock.elapsedTime*.052;camera.position.set(Math.sin(a)*26,CINEMATIC_EYE,Math.cos(a)*24);if(isLeague(feed.current.frame))camera.position.multiplyScalar(.53);camera.lookAt(0,0,0);}
    // The selected rig has already posed its joints, suspension and recovery for this draw.
    if(mode==='fpv'){const f=driving,r=driver;if(f&&r){
      // Wrecks still move. Keep riding the posed lens through the entire fall.
      const own=pilot&&pilot===r.id;
      const was=feed.current.previous?.robots.find(o=>o.id===r.id)||r,alpha=liveAlpha(feed.current);
      firstPerson.current=true;
      if(lens){
        // No second smoothing, world-up lookAt or extra pitch shake on a rigid mount.
        blendQ.t=1;
        rideLens(camera,lens,own&&scoped?lobScope:undefined,r.alive&&r.role==='heavy');
        lastEyeRaw.y=camera.position.y;
        camera.getWorldDirection(sightRay);
        eye.current.yaw=Math.atan2(sightRay.z,sightRay.x);
        eye.current.pitch=Math.atan2(sightRay.y,Math.hypot(sightRay.x,sightRay.z));
        if(own){
          const dx=f.court.width/2,dz=f.court.height/2;
          groundSight.id=r.id;
          groundSight.yaw=eye.current.yaw;
          groundSight.pitch=eye.current.pitch;
          groundSight.eye[0]=camera.position.x+dx;
          groundSight.eye[1]=camera.position.z+dz;
          groundSight.eye[2]=camera.position.y;
          groundSight.muzzle[0]=lens.muzzle.x+dx;
          groundSight.muzzle[1]=lens.muzzle.z+dz;
          groundSight.muzzle[2]=lens.muzzle.y;
          if(r.model_slot===2774)boreReference=lens.reference;
        }
      }else if(r.role==='aerial'){
        // Legacy aerial observer. The command station and drone feeds use their own director.
        const yaw=was.aim+yawDelta(was.aim,r.aim)*alpha;
        const pitch=THREE.MathUtils.lerp(was.pitch,r.pitch,alpha);
        camera.up.set(0,1,0);
        robotWorld(feed.current,r,alpha,camera.position);
        camera.position.y+=(r.muzzle_height_m??.5)*FPV_EYE_LIFT;
        camera.lookAt(sightRay.set(Math.cos(yaw)*Math.cos(pitch),Math.sin(pitch),Math.sin(yaw)*Math.cos(pitch)).add(camera.position));
      }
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
          const focus=followFocus.set(drone.x-f.court.width/2,drone.z||0,drone.y-f.court.height/2).lerp(followFrom.set(previous.x-f.court.width/2,previous.z||0,previous.y-f.court.height/2),1-alpha);
          target.lerp(focus,dampFactor(8,dt));
          if(orbiting){controls.current?.target.copy(target);}
          else{
            const speed=Math.hypot(drone.vx,drone.vy),angle=speed>.15?Math.atan2(drone.vy,drone.vx):droneYaw(drone.quaternion);
            const desired=followWanted.copy(target);desired.x-=Math.cos(angle)*DRONE_FOLLOW_BACK;desired.y+=DRONE_FOLLOW_EYE;desired.z-=Math.sin(angle)*DRONE_FOLLOW_BACK;
            desired.x=THREE.MathUtils.clamp(desired.x,-f.court.width/2+.6,f.court.width/2-.6);
            desired.z=THREE.MathUtils.clamp(desired.z,-f.court.height/2+.6,f.court.height/2-.6);
            camera.position.lerp(desired,dampFactor(4,dt));camera.lookAt(target);
          }
        }else{
          const r=f.robots.find(r=>r.id===selected);
          if(r){
            target.lerp(followFocus.set(r.x-f.court.width/2,(r.z||0)+.40,r.y-f.court.height/2),dampFactor(6,dt));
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
              desired.x=THREE.MathUtils.clamp(desired.x,-f.court.width/2+.6,f.court.width/2-.6);
              desired.z=THREE.MathUtils.clamp(desired.z,-f.court.height/2+.6,f.court.height/2-.6);
              camera.position.lerp(desired,dampFactor(3,dt));camera.lookAt(target);
            }
          }
        }
      }
    }
    if(inspecting){
      // Keep the physical detector, video and muzzle feeds untouched. Only the trial
      // render camera moves. Track the contact plane rather than the moving turret.
      const goal=driver.heading+exteriorAngle;
      const prev=outside.current??goal;
      const angle=outside.current=prev+yawDelta(prev,goal)*dampFactor(7,dt);
      const height=Math.max(.22,(driver.muzzle_height_m??.4)*.56);
      const radius=Math.max(1.48,height*5.4)*Math.max(1,1.15/cam.aspect);
      look.copy(lens.base);look.y+=height;
      camera.position.set(Math.cos(angle)*radius,.32*radius,Math.sin(angle)*radius).add(look);
      camera.up.set(0,1,0);
      camera.lookAt(look);
      boreReference=undefined;
      firstPerson.current=false;
    }else outside.current=undefined;
    if(inspectAim&&lens){
      camera.position.copy(lens.vision);
      camera.up.copy(lens.visionUp);
      camera.lookAt(look.copy(lens.vision).add(lens.visionForward));
    }
    settle();
    const marker=tdtSight.marker;
    if(marker){
      if(boreReference){
        camera.updateMatrixWorld();
        const pos=boreReference.project(camera);
        const visible=Math.abs(pos.x)<1&&Math.abs(pos.y)<1&&Math.abs(pos.z)<1;
        marker.style.visibility=visible?'visible':'hidden';
        if(visible){
          marker.style.left=((1+pos.x)*50).toFixed(3)+'%';
          marker.style.top=((1-pos.y)*50).toFixed(3)+'%';
        }
      }else marker.style.visibility='hidden';
    }
  });
  // The camera can return early while mining. Apply the match link separately.
  useFrame(({gl},dt)=>{
    const p=perf.current;
    // Table 5-19: a damaged own base lowers the *first-person feed* to λ² of its pixels, so each side
    // of the canvas backing store scales by λ. Only the cockpit lens carries that feed: the broadcast,
    // follow cameras, the intro shots and the heavy's third-person mining/feeding chase view
    // all keep full clarity, and the cockpit HUD is DOM above the canvas so it is never scaled either.
    const fpvFrame=feed.current.frame,fpvTeam=fpvFrame?.robots.find(r=>r.id===selected)?.team;
    const link=mode==='fpv'&&firstPerson.current&&fpvTeam?fpvResolutionScale(fpvFrame,fpvTeam):1;
    if(mobile&&!mobile.drawing)return;
    if(mobile)dt=mobile.drawDelta;
    // Keep the live base resolution through the verdict. A resize here stalls
    // the GPU behind the final cockpit frame. The signal penalty still clears.
    if(!(shot&&'kind' in shot&&shot.kind==='finish'))p.ratio=touch?handsetDpr(window.devicePixelRatio,options.quality):
      options.quality==='performance'?.8:mode==='fpv'?FPV_DPR[1]:options.quality==='balanced'?1.0625:BROADCAST_DPR[1];
    const applied=p.ratio*link;
    // Limit reallocations while the base takes damage. A healthy feed is exact.
    const target=link===1?applied:Math.round(applied*32)/32;
    if(Math.abs(gl.getPixelRatio()-target)>.005){gl.setPixelRatio(target);p.changes++;}
    p.applied=applied;p.link=link;
    // Published for diagnostics, and only when it changes: writing canvas attributes every frame
    // dirties the element (and its accessibility node) a hundred times a second for no reason.
    // `fpvFeed` names the lens ('fpv' is the cockpit), while `fpvScale` carries the 5.6.1 factor, so
    // a full-health cockpit reads `fpv` with `1.000` rather than looking like a third-person view.
    const feedKind=mode==='fpv'&&firstPerson.current?'fpv':'other';
    if(feedKind!==p.feed||link!==p.lastLink||applied!==p.lastRatio){
      p.feed=feedKind;p.lastLink=link;p.lastRatio=applied;
      gl.domElement.dataset.fpvFeed=feedKind;
      gl.domElement.dataset.fpvScale=link.toFixed(3);
      gl.domElement.dataset.renderDpr=applied.toFixed(3);
    }
    if(p.mode!==mode){p.mode=mode;p.time=p.frames=p.fastFrames=0;p.highRefresh=false;p.shadow=mode==='fpv'?2:1;}
    // Count sustained overload, but discard a suspended tab or a loading stall.
    if(dt>.25){p.time=0;p.frames=0;p.fastFrames=0;}
    else{
      p.time+=dt;p.frames++;
      if(dt>1/400&&dt<1/100)p.fastFrames++;
    }
    if(p.time>=1){
      const avg=p.time/p.frames;
      p.hz=1/avg;
      // Learn whether the compositor can present high refresh, then target a steady
      // 144 in the cockpit. Keep the original thresholds on slower displays.
      if(touch){
        p.time=p.frames=p.fastFrames=0;
        p.shadow=mode==='fpv'?2:1;
        return;
      }
      if(p.fastFrames>p.frames/5)p.highRefresh=true;
      p.time=0;p.frames=0;p.fastFrames=0;
      const high=mode==='fpv'&&p.highRefresh;
      // The shadow pass is the first cost to give up when frames are already slow, but only down to
      // every fourth frame: a map refreshed a few times a second leaves each robot's shadow trailing a
      // step behind it, which reads as lag rather than as a cheaper picture. The thresholds are
      // absolute milliseconds so they mean the same thing on a 60 Hz and a 240 Hz panel.
      p.shadow=mode==='fpv'?(high&&p.hz>=90?3:2):
        avg>.026?Math.min(4,p.shadow+1):avg<.018?Math.max(1,p.shadow-1):p.shadow;
      // Keep the moving shadow near 36 Hz on fast displays, with full-rate poses.
      if(options.quality!=='high'&&!touch)
        p.shadow=Math.max(p.shadow,Math.min(4,Math.round(p.hz/(options.quality==='performance'?25:36))));
    }
  });
  // Per-frame publish of the interpolation phase, so a stutter can be read off the live page
  // (`soulMotion.alpha` / `age`) instead of guessed at from a screen recording. The record is
  // reused: this runs every frame, so it must not hand the collector an object per frame. `frame` is
  // the live snapshot itself (a reference, not a copy) so a cockpit experiment can read the same
  // robots and fixtures the HUD does.
  useFrame(()=>{
    const m=soulMotion;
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
    (window as unknown as {soulMotion?:unknown}).soulMotion=m;
    endSceneFrame();
  },2);
  useFrame(()=>{if(!audio?.enabled)return;const focus=mode==='orbit'?controls.current?.target||origin:mode==='follow'?target:origin;ear.copy(camera.position).sub(focus);ear.setLength(Math.min(ear.length(),9)).add(focus);camera.getWorldDirection(ahead);up.set(0,1,0).applyQuaternion(camera.quaternion);audio.listen(ear,ahead,up,feed.current.frame?.court);});
  const rotorSample=useRef<Frame|null>(null);
  useFrame(()=>{
    if(!audio)return;
    const frame=feed.current.frame;
    if(mobile&&frame&&frame===rotorSample.current)return;
    rotorSample.current=audio.enabled&&audio.context?.state==='running'?frame:null;
    audio.drones(frame);
  },-2);
  // A fixed directional light does not need new shadows for camera motion, only for moving casters.
  // At 144 Hz refresh moving shadows at 48 Hz, with full-rate pose interpolation.
  // Still refresh on generation, pause and seek, even when the camera is static.
  useFrame(({gl,scene,camera})=>{
    if(mobile&&!mobile.drawing)return;
    const f=feed.current,s=shadow.current;
    // Close inspection exposes even a one-frame lag on the moving links.
    const inspecting=exteriorAngle!==undefined;
    const cadence=inspecting?1:perf.current.shadow;
    const slot=(s.slot+1)%cadence;
    if(inspecting||f.generation!==s.generation||f.paused!==s.paused||(f.paused?f.frame!==s.frame:slot===0)){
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
    let motionBlur=false;
    if(station&&hangar&&f.frame&&!transfer&&!commandCamera?.active){
      blur.reset();
      const single=f.hangarGimbal?.mode!=='wall'&&f.hangarGimbal?.mode!=='map';
      bloom.begin(single);
      station.draw(gl,scene,f.frame,hangar,size.width,size.height,f.hangarGimbal);
      // Keep the four independent monochrome feeds isolated at their seams.
      if(single)bloom.draw(gl);
    }
    else {
      if(driverLens){
        camera.updateMatrixWorld();
        driverLens.setFromProjectionMatrix(projection.multiplyMatrices(camera.projectionMatrix,camera.matrixWorldInverse));
      }
      const driving=!touch&&!!pilot&&mode==='fpv'&&firstPerson.current&&!station&&!shot&&!transfer&&!!f.frame&&!isLeague(f.frame);
      bloom.begin(true);
      renderSight(scene as THREE.Scene,camera as THREE.PerspectiveCamera,FPV_FOV,mode==='fpv'&&!transfer,driving);
      const moving=firstPerson.current&&!station&&!shot&&!transfer&&blend.current.t===1&&!reduced.matches&&
        !lobScope.active&&lobScope.optic===0&&!document.hidden;
      motionBlur=blur.draw(gl,camera as THREE.PerspectiveCamera,f,moving?selected:'',performance.now());
    }
    mobile?.submitted(gl.getContext());
    if(mobile&&!webBuild){
      if(f.paused||!f.frame?.tick)mobile.stats.reset();
      else {
        const report=mobile.stats.draw(performance.now());
        if(report)console.info('SOUL_DRAW',JSON.stringify(report));
      }
    }
    // Draw-call accounting for the diagnostics panel: it is the cheapest way to tell an aliasing
    // bound frame from a geometry bound one without a profiler. The scene census (how many meshes,
    // materials and textures the court is built from) is what says whether a frame is bound by draw
    // calls rather than by shading, so it rides along with the same sample.
    if((s.shown=(s.shown??0)+1)%30===0){
      const r=gl.info.render;
      if(s.geometries!==gl.info.memory.geometries||s.shown%240===0){
        s.geometries=gl.info.memory.geometries;s.meshes=0;s.casters=0;
        scene.traverse(o=>{if((o as THREE.Mesh).isMesh){s.meshes++;if(o.castShadow)s.casters++;}});
      }
      const {meshes,casters}=s,high=mode==='fpv'&&perf.current.highRefresh;
      (window as unknown as {soulRender?:unknown}).soulRender={calls:r.calls,triangles:r.triangles,frame:r.frame,dpr:perf.current.ratio,motionBlur,
        fieldWorker,spriteWorker:spriteRenderStats.get(gl.domElement),
        feedScale:perf.current.link,effectiveDpr:perf.current.applied,ratioChanges:perf.current.changes,
        refreshHz:Math.round(perf.current.hz),targetHz:high?FPV_TARGET:displayRate(perf.current.hz),
        budgetMs:Math.round((high?1/FPV_TARGET:SLOW_FRAME_S)*100000)/100,slowFloor:1,probeWait:0,
        meshes,shadowCasters:casters,materials:gl.info.memory.geometries,textures:gl.info.memory.textures,shadowEvery:cadence,
        eye:[camera.position.x,camera.position.y,camera.position.z].map(v=>Math.round(v*100)/100),up:[camera.up.x,camera.up.y,camera.up.z]};
      // Same census, but the live objects behind it: an ablation in the console (hide the robots,
      // turn the shadow pass off) is the quickest way to tell what a slow frame is actually paying for.
      (window as unknown as {soulDebug?:unknown}).soulDebug={gl,scene,camera};
    }
    // Copy the just-rendered frame synchronously, before WebGL releases its buffer.
    onRender();
  },1);
  return <><primitive object={bloom.gate}/>
    <OrbitControls ref={controls} enabled={(mode==='orbit'||(mode==='follow'&&!pilot))&&!shot} enablePan={mode!=='follow'} onStart={()=>{if(mode==='follow'&&!pilot){followOrbit.current=true;blend.current.t=1;controls.current?.target.copy(target);}}} enableDamping dampingFactor={.075} maxPolarAngle={Math.PI*.47} minDistance={1.5} maxDistance={72} target={BROADCAST_TARGET}/></>;
}

class SceneBoundary extends Component<{children:ReactNode;onRetry:()=>void;audio?:SoulAudio},{failed:boolean}>{
  state={failed:false};
  static getDerivedStateFromError(){return {failed:true};}
  componentDidCatch(){this.props.audio?.drones(null);}
  render(){return this.state.failed?<div className="scene-recovery"><p>战场模型暂时无法加载</p><button onClick={()=>{this.props.onRetry();this.setState({failed:false});}}>重新加载战场</button></div>:this.props.children;}
}
// Everything the scene tree is built from, as one comparable string: the 20 Hz frame updates only
// move robots inside `feed`, so rebuilding the React tree for each of them is wasted work.
function sceneSignature(frame:Frame){
  // The native referee supplies station poses on the first simulation step.
  let key=`${frame.armor_style??''}|${frame.bases.red.step_base_armor?BASE_RECEIVER:''}|${frame.teams.red.resource_units?.length??0},${frame.teams.blue.resource_units?.length??0}|${runeAsset(frame)??''}|${frame.season??''}|${frame.rules}|${frame.court.layout_revision??''}|${frame.court.width}x${frame.court.height}|${frame.court.structure_assets?.base??''}|${frame.court.structure_assets?.core??''}|${frame.court.assembly_frames?'a':''}${frame.runes?'r':''}${frame.outposts?'o':''}`;
  for(const r of frame.robots)key+=`|${r.id},${r.team},${r.role},${r.model_slot},${r.model_asset??''},${r.drones?.length??0}`;
  return key;
}

function DriveBatches({lens,signature}:{lens:THREE.Frustum;signature:string}){
  const scene=useThree(s=>s.scene);
  const maxVertexUniforms=useThree(s=>touch?0:s.gl.capabilities.maxVertexUniforms);
  const raycaster=useThree(s=>s.raycaster);
  useLayoutEffect(()=>touch?undefined:bindDriveMatrices(scene,lens),[scene,lens,signature]);
  useLayoutEffect(()=>batchMobileHardware(scene,lens,fieldDetailNodes,options.effects!=='low',maxVertexUniforms,raycaster),[scene,lens,signature,maxVertexUniforms,raycaster]);
  return null;
}
// Use the same loader keys (including the grouped launcher and stickers) as the live scene.
const fieldAssets=[STEP_FIELD,STEP_OUTPOST,STEP_RUNE,BASE_RECEIVER,'/assets/base-ch4.glb',
  '/assets/tech-core-ch4v2.glb','/assets/energy-unit-ch4.glb',DART_ASSET];
function WarmItem({url,next}:{url?:string;next:()=>void}){
  useEffect(()=>{
    const frame=requestAnimationFrame(next);
    return()=>cancelAnimationFrame(frame);
  },[next]);
  return url?<WarmModel url={url}/>:<WarmDetails/>;
}
function WarmModel({url}:{url:string}){
  const source=useRobotScene(url);
  useEffect(()=>{if(!touch&&!fieldAssets.includes(url))cachePortraitModel(url,source);},[url,source]);
  return null;
}
function WarmDetails(){
  useGLTF([STATION_ASSET,DART_ASSET]);
  useLoader(THREE.TextureLoader,[BASE_STICKER,DETECTOR_STICKER]);
  return null;
}
export function WarmCourt({robots,complete}:{robots:string[];complete:(ready:boolean)=>void}){
  const urls=useMemo(()=>[...new Set([...robots,...fieldAssets])],[robots]);
  const [index,setIndex]=useState(0),[textures,setTextures]=useState(false);
  const next=useCallback(()=>setIndex(i=>i+1),[]);
  useEffect(()=>{
    let active=true;
    Promise.all([preloadFieldBake(),preloadRobotLod(),preloadFieldGrain(options.effects!=='low')])
      .then(()=>{if(active)setTextures(true);});
    return()=>{active=false;};
  },[]);
  useEffect(()=>{
    if(textures&&index>urls.length)complete(true);
  },[textures,index,urls,complete]);
  // Give the canvas a paint between CAD assemblies. Preload just the next GLB
  // while the current assembly is being fitted, keeping peak decode work bounded.
  useEffect(()=>{
    if(index+1<urls.length)useGLTF.preload(robotAssetUrl(urls[index+1]));
  },[index,urls]);
  return index>urls.length?null:<Suspense key={index} fallback={null}>
    <WarmItem url={urls[index]} next={next}/>
  </Suspense>;
}

// Shader programs are built on the first frame that draws a material. With a full court and a
// dozen robots that first frame is a long stall, and it used to land exactly when the match
// started. `compileAsync` walks the tree and compiles every program through the parallel shader
// compiler, so the work happens off the critical path during the pre-match countdown instead of
// dropping a one-second frame on the first rendered tick.
function Prewarm({feed,onReady,mobile,guide}:{feed:MutableRefObject<RenderFeed>;onReady?:()=>void;mobile:MobileFrames|null;guide:boolean}){
  const {gl,scene,camera}=useThree(),done=useRef('');
  const compiled=useRef('');
  useFrame(()=>{
    const generation=feed.current.generation;
    if(mobile)mobile.prepared=generation;
    if(!generation||generation===done.current)return;
    done.current=generation;
    // Seat changes reset interpolation, but keep this court and its rigs.
    // A second compile would poll materials removed during the flyover.
    if(guide&&shown.current){compiled.current=generation;return;}
    // WebView can implement compileAsync synchronously. Only compile visible
    // materials on first draw instead of blocking on every off-screen rig.
    if(touch)return;
    void gl.compileAsync(scene,camera).then(()=>{
      if(done.current!==generation)return;
      sortMatchSurfaces(gl,scene);
      warmMatchTextures(gl,scene);
    }).catch(()=>undefined).then(()=>{if(done.current===generation)compiled.current=generation;});
  });
  // Suspense mounts this component together with all the GLBs. Wait until the director
  // has actually drawn them (priority 1) before allowing the player clock to start.
  const shown=useRef('');
  useFrame(()=>{
    const {generation,frame}=feed.current;
    if(!onReady||!frame||!generation||shown.current===generation||gl.getContext().isContextLost())return;
    if(!touch&&compiled.current!==generation)return;
    if(mobile&&mobile.completed!==generation)return;
    if(mobile)sortMatchSurfaces(gl,scene);
    shown.current=generation;
    onReady();
  },3);
  return null;
}

interface CourtSceneProps {
  matchId?:string;
  flight?:Flight;
  transfer?:SeatTransfer;
  guideTarget?:GuideTarget;
  rigs?:Map<string,Rig>;driverKey?:string;exteriorAngle?:number;aimPreview?:boolean;
  frame:Frame;
  feed:MutableRefObject<RenderFeed>;
  mode:CameraMode;
  selected:string;
  audio?:SoulAudio;
  onSelect:(id:string)=>void;
  onCanvas:(canvas:HTMLCanvasElement)=>void;
  onRender:()=>void;
  onReady?:()=>void;
  shot?:IntroShot|PostShot|null;
  pilot?:string|null;
  jumpMarks?:MutableRefObject<boolean>;
}

function DartFlights({feed}:{feed:MutableRefObject<RenderFeed>}){
  const launcher=useGLTF(DART_ASSET).scene;
  const fleet=useMemo(()=>createDartFleet(launcher),[launcher]);
  const warmed=useRef<THREE.Group|null>(null);
  useEffect(()=>()=>{warmed.current=null;disposeDartFades(fleet);},[fleet]);
  useFrame(({gl,scene,camera})=>{
    const {frame,previous}=feed.current;
    if(!frame)return;
    if(warmed.current!==fleet){
      // Queue both opaque and fade programs before the first launch. Three
      // gathers the actual light and shadow counts from the target scene.
      gl.compile(dartShaderVariants(fleet,gl),camera,scene);
      warmed.current=fleet;
    }
    updateDartFlights(fleet,frame,previous,liveAlpha(feed.current),feed.current.hangarGimbal?.dartCamera);
  });
  return <primitive object={fleet}/>;
}

function CourtSceneView({matchId,exteriorAngle,aimPreview,rigs,driverKey,frame,feed,mode,selected,audio,onSelect,onCanvas,onRender,onReady,shot,pilot,jumpMarks,flight,guideTarget,transfer}:CourtSceneProps){
  const mobile=useMemo(()=>touch?new MobileFrames():null,[]);
  const frustum=useMemo(()=>new THREE.Frustum(),[]);
  useEffect(()=>{if(mobile)void preloadRobotLod();},[mobile]);
  // A pilot sees the field through a first-person HUD, so the broadcast plates — enemy health bars,
  // structure bars, mechanism prompts — are switched off with the same flag.
  const post=shot&&'kind' in shot?shot:null;
  const hud=!pilot&&!post,league=isLeague(frame);
  const matrixArmor=(league||frame.court.name===SEASON_MAPS['2027'])&&frame.armor_style==='matrix';
  const commander=pilot?frame.robots.find(r=>r.id===pilot&&r.drones?.length):null;
  // Keep models mounted. CommandView masks bodies per lens without rebuilding assets.
  const bodies=frame.robots;
  // All single-camera views can share the same batches across cuts.
  // Picking still hits the source meshes. A commander's simultaneous
  // views must not clip parts to the frustum of a single camera.
  // Keep the last live batching layout through the victory shot and reel.
  // Director updates this frustum from the actual camera before each draw.
  const liveLens=commander?undefined:frustum;
  const lastLens=useRef(liveLens);
  useLayoutEffect(()=>{if(!post)lastLens.current=liveLens;},[post,liveLens]);
  const driverLens=post?lastLens.current:liveLens;
  const bounce=useMemo(()=>fieldLighting(frame.robots.length),[frame.robots.length]);
  function retry(){useGLTF.clear([STATION_ASSET,DART_ASSET]);for(const url of new Set([STEP_FIELD,STEP_OUTPOST,BASE_RECEIVER,runeAsset(frame)??STEP_RUNE,...Object.values(frame.court.structure_assets||{}),...frame.robots.map(r=>r.model_asset||`/assets/robot-${r.role}.glb`),...frame.robots.filter(r=>r.drones?.length&&r.model_asset).map(r=>r.model_asset!.replace('/robot-','/drone-'))]))useGLTF.clear(robotAssetUrl(url));}
  // Select once per quality preset. A camera cut must keep the shadow
  // program compiled during warm-up, including when a new caster appears.
  const antialias=options.quality==='high'||(!touch&&options.quality==='balanced');
  const shadows=options.effects!=='low'&&(antialias?'soft':'percentage');
  // Director owns resolution changes after mount. Changing Canvas.dpr as
  // well would resize the drawing buffer twice on the same camera cut.
  const initialDpr=useRef(mode==='fpv'?FPV_DPR:BROADCAST_DPR);
  const dpr=touch?handsetDpr(window.devicePixelRatio,options.quality):initialDpr.current;
  // The court always fills its canvas. Only the DOM instruments above it
  // need alpha. Allow an opaque surface on the mobile compositor.
  return   <SceneBoundary onRetry={retry} audio={audio}><Canvas shadows={shadows} dpr={dpr} camera={{position:BROADCAST_EYE,fov:42,near:.1,far:220}} gl={{alpha:!touch,antialias,powerPreference:'high-performance',stencil:false}} onCreated={({gl,scene})=>{gl.shadowMap.autoUpdate=false;gl.toneMapping=THREE.ACESFilmicToneMapping;gl.toneMappingExposure=1.03;scene.background=new THREE.Color('#05070b');scene.fog=new THREE.Fog('#05070b',55,150);
    // Where the draw calls come from, on demand: the render tree is deeply nested, so a flat mesh
    // count says nothing about which subtree to attack. Bucketing by the nearest named ancestor (or the
    // top-level child) is what turns "1175 calls" into "the venue is 400 of them", and the name-stem
    // histogram breaks the leftover "(unnamed)" bucket down by the mesh names the assets actually use.
    (window as unknown as {courtScene?:THREE.Scene}).courtScene=scene;
    (window as unknown as {soulCensus?:()=>unknown}).soulCensus=()=>{      const buckets=new Map<string,{meshes:number;casters:number;tris:number}>();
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
    <CourtLighting league={league} season={frameSeason(frame)} feed={feed} cues={bounce.cues} castMatrix={bounce.castMatrix}
      segment={shot&&'segment' in shot?shot.segment:undefined} finishStart={post?.kind==='finish'?post.start:undefined}/>
    <ArmourHalos lighting={bounce} feed={feed}/>
    {league?<LeagueVenue light={bounce.screen} matchId={matchId??''} feed={feed} cues={bounce.cues}/>:<Venue season={frameSeason(frame)} court={frame.court} cues={bounce.cues} atlas={bounce.atlas}/>}
    {!shot&&!transfer&&jumpMarks&&isJumpView(frame,mode,selected,pilot)&&
      <JumpApproach court={frame.court} feed={feed} pilot={selected} enabled={jumpMarks}/>}
    <Suspense fallback={null}><Prewarm mobile={mobile} feed={feed} onReady={onReady} guide={!!guideTarget}/>
      {league?<LeagueMap frame={frame} feed={feed} bounce={bounce}/>:<>
        <CourtMap frame={frame} feed={feed} bounce={bounce}/><BaseModel bounce={bounce} matrixArmor={matrixArmor} team="red" feed={feed} url={frame.court.structure_assets?.base||'/assets/base.glb'}/><BaseModel bounce={bounce} matrixArmor={matrixArmor} team="blue" feed={feed} url={frame.court.structure_assets?.base||'/assets/base.glb'}/>{frame.outposts&&<><OutpostModel matrixArmor={matrixArmor} team="red" feed={feed}/><OutpostModel matrixArmor={matrixArmor} team="blue" feed={feed}/></>}{frame.runes&&<><RuneModel team="red" feed={feed}/><RuneModel team="blue" feed={feed}/></>}{frame.court.structure_assets?.core&&frame.court.assembly_frames&&<><TechCore team="red" feed={feed} url={frame.court.structure_assets.core}/><TechCore team="blue" feed={feed} url={frame.court.structure_assets.core}/></>}
      </>}
      {bodies.map(r=>r.drones?.length&&frame.court.hangars?.[r.team]&&!isCustomAsset(r.model_asset||'')
      ?<HangarDeck key={r.id} robot={r} feed={feed} onSelect={onSelect} scope={lobScope} groundView={mode==='fpv'&&!commander&&!shot}/>
      :<RobotModel matrixArmor={matrixArmor} exterior={exteriorAngle!==undefined&&r.id===selected} privateRig={rigs?.get(seatKey(r.team,r.slot))} keyId={seatKey(r.team,r.slot)} localRig={driverKey===seatKey(r.team,r.slot)} groundView={mode==='fpv'&&!commander&&!shot} lens={driverLens} mobile={mobile} lowCockpit={r.model_slot===2774} bounce={bounce} key={r.id} id={r.id} role={r.role} team={r.team} url={r.model_asset||`/assets/robot-${r.role}.glb`} feed={feed} selected={commander?'':selected} onSelect={onSelect} hidden={mode==='fpv'&&r.id===selected&&!commander}/>)}{bodies.filter(r=>r.drones?.length&&r.model_asset).flatMap(r=>r.drones!.map((d,k)=><DroneModel groundView={mode==='fpv'&&!commander&&!shot} key={d.id} robot={r.id} droneId={d.id} index={k} team={r.team} url={r.model_asset!.replace('/robot-','/drone-')} feed={feed} selected={commander&&mode==='fpv'?'':selected} onSelect={onSelect}/>))}
      {driverLens&&!rigs?.size&&!bodies.some(r=>isCustomAsset(r.model_asset||''))&&
        <DriveBatches lens={driverLens} signature={sceneSignature(frame)}/>}
      {/* Both base lights must be mounted before the dart programs are compiled. */}
      {!league&&frame.darts&&<DartFlights feed={feed}/>}
    </Suspense>
    {/* The world-space plates are DOM overlays (drei `Html`): a pilot has none of them, so they
        are unmounted rather than hidden, which saves both the per-frame DOM updates and the
        broadcast readouts a pilot must not see. */}
    {hud&&<group visible={!shot}>{frame.robots.map(r=><RobotHud key={r.id} id={r.id} team={r.team} feed={feed} focus={selected===r.id} onSelect={onSelect}/>)}
    {!league&&(['red','blue'] as const).map(team=><group key={team}><StructureHud team={team} kind="base" feed={feed}/>{frame.outposts&&<StructureHud team={team} kind="outpost" feed={feed}/>}</group>)}</group>}
    {(hud||post?.kind==='reel')&&<CombatText feed={feed}/>}{hud&&!league&&frame.runes&&<RuneBoard feed={feed}/>}
    {/* Replay FPV has no pilot. Gate on the lens itself so nobody else's progress reaches that view. */}
    {mode!=='fpv'&&!commander&&(!shot||post?.kind==='reel')&&frame.court.name==='rmuc2027'&&
      bodies.map(r=>r.role==='heavy'&&<OrePlate key={r.id} id={r.id} feed={feed}/>)}
    {hud&&!league&&(['red','blue'] as const).map(team=><MechanismHud key={team} team={team} kind="outpost" feed={feed}/>)}
    {/* The capture plate belongs to the world rather than the broadcast furniture: a pilot in a
        third-person view still sees the base-armour countdown on the enemy plateau, and the first
        person lens (or an intro shot) hides it. */}
    {!league&&(!mobile||mode!=='fpv')&&(['red','blue'] as const).map(team=><FortressWarning key={team} defender={team} feed={feed} hidden={mode==='fpv'||!!shot||!!commander}/>)}
    <group name="command-effects"><Effects feed={feed} createRenderer={createSpriteRenderer}/></group>
    {flight&&<GuideFlight flight={flight}/>}
    {guideTarget&&!flight&&!transfer&&<AimMarker target={guideTarget}/>}
    <Director exteriorAngle={exteriorAngle} aimPreview={aimPreview} mobile={mobile} driverLens={driverLens} mode={mode} selected={selected} feed={feed} audio={audio} onCanvas={onCanvas} onRender={onRender} shot={shot} pilot={pilot}
      driverLight={bounce.cues.uDriverView} guide={guideTarget} transfer={transfer}/>
  </Canvas></SceneBoundary>;
}
// The scene only needs a new React pass when its structure changes (match, lineup, camera mode);
// per-tick robot motion is read from `feed` inside the render loop.
export const CourtScene=memo(CourtSceneView,(a,b)=>
  a.matchId===b.matchId&&a.exteriorAngle===b.exteriorAngle&&a.aimPreview===b.aimPreview&&a.rigs===b.rigs&&a.driverKey===b.driverKey&&a.feed===b.feed&&a.mode===b.mode&&a.selected===b.selected&&a.pilot===b.pilot&&a.shot===b.shot
  &&a.onReady===b.onReady&&a.jumpMarks===b.jumpMarks&&a.flight===b.flight&&a.guideTarget===b.guideTarget&&a.transfer===b.transfer
  &&a.audio===b.audio&&a.onSelect===b.onSelect&&a.onCanvas===b.onCanvas&&a.onRender===b.onRender
  &&sceneSignature(a.frame)===sceneSignature(b.frame));
if(!webBuild)for(const role of ['hero','engineer','infantry','aerial'])useGLTF.preload('/assets/robot-'+role+'.glb');
