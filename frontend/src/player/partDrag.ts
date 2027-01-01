import {MathUtils,Mesh,Raycaster,Vector2,type Camera,type Object3D,type Vector3} from 'three';
import {dualAxes,heavyAxes,travel,type Clip} from './showMotion';
import type {Stage} from './hangarView';
import {sectionOf} from './galleryArm';

export type Handle={x?:Clip;y?:Clip;down?:boolean};

// Match the nearest joint in the assembled tree. For example the launcher
// belongs to the folding arm, but gripping it should aim the head.
export function partHandles(root:Object3D,clips:Clip[]){
  const handles=new Map<string,Handle>();
  const byLabel=new Map(clips.map(c=>[c.label,c]));
  function bind(names:string[],horizontal:string,vertical='',down=false){
    const x=byLabel.get(horizontal),y=byLabel.get(vertical);
    if(!x&&!y)return;
    const handle={x,y,down};
    for(const name of names)handles.set(name,handle);
  }
  const tracks=root.getObjectByName('Chassis')?.userData.foldTracks as [string,number[]][]|undefined;
  const links=tracks?.map(([name])=>name).filter(name=>name!=='Chassis')??[];
  bind([...links,'FoldArm','PitchCrank','PitchCoupler','AntennaCarrier','AntennaLink',
    'LiftScrew','RearLiftScrew','TaurusLiftMotor'],'','过洞收展',true);
  bind(['Turret','OmniYawInput','OmniYawOutput','YawMotorPulley'],'云台偏航');
  bind(['GunPitch','TaurusPitchRod','TaurusPitchCrank','TdtPitchLink','TdtPitchDrive'],'云台偏航','云台俯仰');
  if(root.getObjectByName('Gooseneck'))bind(['PitchCrank','PitchCoupler','PitchOutput','Pitch4310','PitchMG4010E'],'云台偏航','云台俯仰');
  bind(['SmallYaw','TrimYaw','PitchMount'],'小轴微调');
  bind(['Roll','TdtRollInput','TdtRollBelt'],'云台横滚');
  bind(['OmniFeedRotor','OmniFeedStand','OmniFeedHousing','OmniInspectionRounds'],'弹链传动','弹链传动');
  bind(['LeftRoller','RightRoller','DriveLeft','DriveRight','OriginLeftRoller','OriginRightRoller',
    'TdtFriction0','TdtFriction1','TdtFriction2','DoglegRoller0','DoglegRoller1','DoglegRoller2',
    'HCSpin0','HCSpin1','HCSpin2'],'摩擦轮');
  bind(['LegR_Thigh','LegL_Thigh','LegR_Shank','LegL_Shank'],'','轮腿伸缩');
  for(const i of [0,1]){
    bind(['Thigh_','Shank_','DriveLink_','Cylinder_','Piston_','Slider_'].map(n=>n+i),'','四连杆悬挂',true);
    bind(['HCThigh','HCShank','HCDrive','HCTube','HCRod','HCRail'].map(n=>n+i),'','悬挂压缩',true);
  }
  for(const i of [0,1,2,3]){
    bind(['Wheel_'+i,'HCWheel'+i],'底盘行驶');
    bind(['SteerModule_'+i,'ProvincialSteer'+i],'舵轮转向');
    bind(['Rotor_'+i],'旋翼对转');
    bind(['DroneBay_'+i,'LiftStage_'+i,'LiftDrive_'+i],'','平台升降',true);
  }
  bind(['HCLauncher'],'云台偏航','云台俯仰');
  bind(['Waist','SpinePitch','ChestModule'],'腰部偏航','模块俯仰');
  function axis(names:string[],label:string,vertical:boolean){
    if(vertical)bind(names,'',label);
    else bind(names,label);
  }
  const single=['HCYaw','HCRootPitch','HCEndPitch','HCForearm','HCWristPitch','HCWristRoll'];
  single.forEach((name,i)=>axis([name],heavyAxes[i],i===1||i===2||i===4));
  bind(['HCJaw0','HCJaw1','HCSideGrip'],'夹爪开合');
  for(const side of ['Right','Left']){
    dualAxes.slice(0,7).forEach((label,i)=>axis([side+'J'+(i+1)],label,i%2===1));
    bind([side+'Pad0',side+'Pad1',side+'TCP'],'夹爪开合');
  }

  const feed=handles.get('OmniFeedRotor');
  return (node:Object3D,point:Vector3)=>{
    for(let o:Object3D|null=node;o&&o!==root;o=o.parent){
      // The two elbows and guide share a CAD batch with the arm. Their
      // exposed run lies outboard of the first union of omniGuide().
      if(feed&&o.name==='FoldArm'&&o.worldToLocal(point.clone()).z<-.0887)return feed;
      const handle=handles.get(o.name);
      if(handle)return handle;
    }
  };
}

export function partPicker(root:Object3D,clips:Clip[]){
  const handle=partHandles(root,clips);
  const ray=new Raycaster(),ndc=new Vector2(),meshes:Mesh[]=[];
  return (camera:Camera,x:number,y:number)=>{
    ray.setFromCamera(ndc.set(x,y),camera);
    meshes.length=0;
    root.traverseVisible(o=>{if(o instanceof Mesh)meshes.push(o);});
    const hit=ray.intersectObjects(meshes,false)[0];
    if(hit)return {...hit,handle:handle(hit.object,hit.point)};
  };
}

// Lock the axis after the first deliberate displacement. Relative deltas
// make reversing at a joint limit immediate, even past the canvas edge.
export function partDrag(stage:Stage,handle:Handle,size:number){
  const {pose}=stage;
  const span=MathUtils.clamp(size*.36,82,240);
  let clip:Clip|undefined,horizontal=false;
  return (dx:number,dy:number)=>{
    if(!clip){
      horizontal=!!handle.x&&(!handle.y||Math.abs(dx)>Math.abs(dy));
      clip=horizontal?handle.x:handle.y;
    }
    if(!clip)return;
    const delta=(horizontal?dx:handle.down?dy:-dy)/span;
    const start=pose.active===clip?pose.position:pose.clock.held?.[clip.label]??0;
    // One span of the pointer is one turn. The automatic clips turn
    // the wheels four times and the rotors / flywheels eight times.
    const turns=clip.label==='弹链传动'?1:clip.label==='底盘行驶'?4:
      clip.label==='摩擦轮'||clip.label==='旋翼对转'?8:0;
    const change=pose.active!==clip||pose.playing;
    pose.drag(clip,turns?MathUtils.euclideanModulo(start+delta/turns,1):start+delta);
    if(change)stage.changed();
    stage.readout();stage.invalidate();
  };
}

export function bindStagePointer(canvas:HTMLCanvasElement,camera:Camera,stage:Stage,
  size:()=>number,orbit:(dx:number,dy:number)=>void,{wide,gallery,reduced}:{wide:boolean;gallery:boolean;reduced:boolean}){
  type Hit=ReturnType<NonNullable<Stage['pick']>>;
  let drag:{id:number;x:number;y:number;hit:Hit;move?:(dx:number,dy:number)=>void}|undefined;
  let frame=0,latest:PointerEvent;
  let dragged=false;
  const pick=(e:MouseEvent)=>{
    const rect=canvas.getBoundingClientRect();
    const hit=stage.pick?.(camera,2*(e.clientX-rect.left)/rect.width-1,1-2*(e.clientY-rect.top)/rect.height);
    const arm=stage.pose.clock.gallery?.arm,clip=hit?.handle?.x??hit?.handle?.y;
    if(hit&&arm&&clip&&sectionOf(clip.label)!==arm.section)hit.handle=undefined;
    return hit;
  };
  function hover(handle?:Handle){
    if(stage.hover===handle)return;
    stage.hover=handle;
    canvas.style.cursor=!handle?'':handle.x&&handle.y?'move':handle.x?'ew-resize':'ns-resize';
    stage.changed();
  }
  function down(e:PointerEvent){
    const mouse=e.pointerType==='mouse',right=mouse&&e.button===2;
    if(mouse&&gallery)return;
    if(!e.isPrimary||(!right&&e.button!==0)||drag)return;
    cancelAnimationFrame(frame);frame=0;
    // Decide once at press time. Right drag never picks a joint, even over a moving part.
    const hit=right?undefined:pick(e);
    const handle=!mouse&&wide&&!gallery?undefined:hit?.handle;
    dragged=false;
    hover(handle);
    const move=handle?partDrag(stage,handle,size()):right||!mouse?orbit:undefined;
    drag={id:e.pointerId,x:e.clientX,y:e.clientY,hit,move};
    if(right)canvas.style.cursor='grabbing';
    canvas.setPointerCapture(e.pointerId);
  }
  function move(e:PointerEvent){
    if(!drag){
      if(!gallery&&e.pointerType==='mouse'&&!e.buttons&&stage.clips.length){
        latest=e;
        if(!frame)frame=requestAnimationFrame(()=>{frame=0;hover(pick(latest)?.handle);});
      }
      return;
    }
    if(e.pointerId!==drag.id)return;
    const dx=e.clientX-drag.x,dy=e.clientY-drag.y;
    if(!dragged){
      if(Math.hypot(dx,dy)<=3)return;
      dragged=true;
    }
    drag.move?.(dx,dy);
    drag.x=e.clientX;drag.y=e.clientY;
  }
  function up(e:PointerEvent){
    if(!drag||drag.id!==e.pointerId)return;
    const {hit,move}=drag;
    drag=undefined;
    if(move===orbit)canvas.style.cursor='';
    if(e.pointerType!=='mouse'||e.type!=='pointerup')hover();
    if(dragged||!hit||e.type!=='pointerup'||!e.isTrusted||e.button!==0)return;
    const {pose}=stage,handle=hit.handle;
    const clip=handle?.x??handle?.y;
    if(clip&&(e.pointerType==='mouse'||(!wide&&clip.label==='弹链传动'&&!reduced))){
      const same=pose.active===clip;
      // Select in place in the gallery so a second click still hits the same detail.
      if(gallery)pose.drag(clip,same?pose.position:pose.clock.held?.[clip.label]??0);
      else if(reduced)pose.drag(clip,same&&pose.position?0:travel(clip).stop);
      else if(same&&pose.playing)pose.drag(clip,pose.position);
      else pose.play(clip);
      stage.changed();
    }
    stage.pulse++;stage.invalidate();stage.inspect();
  }
  // Pointer events only report the first button down and the last button up.
  // Mouse events give each edge of a chord independently.
  let middle:{x:number;y:number}|undefined;
  function press(e:MouseEvent){
    if(e.button>2)return;
    e.preventDefault();
    if(e.button===1){
      middle={x:e.clientX,y:e.clientY};canvas.style.cursor='grabbing';
    }else stage.control('mouse'+e.button,e.button===0?'发射':'自瞄');
  }
  function rotate(e:MouseEvent){
    if(!(e.buttons&1))stage.control('mouse0');
    if(!(e.buttons&2))stage.control('mouse2');
    if(!middle)return;
    if(!(e.buttons&4)){middle=undefined;canvas.style.cursor='';return;}
    orbit(e.clientX-middle.x,e.clientY-middle.y);
    middle.x=e.clientX;middle.y=e.clientY;
  }
  function release(e:MouseEvent){
    if(e.button===1){middle=undefined;canvas.style.cursor='';}
    else if(e.button===0||e.button===2)stage.control('mouse'+e.button);
  }
  function leave(){
    cancelAnimationFrame(frame);frame=0;
    if(!drag)hover();
  }
  function cancel(){
    if(middle){middle=undefined;canvas.style.cursor='';}
    if(drag&&canvas.hasPointerCapture(drag.id))canvas.releasePointerCapture(drag.id);
    if(drag?.move===orbit)canvas.style.cursor='';
    drag=undefined;leave();
  }
  const contextMenu=(e:MouseEvent)=>e.preventDefault();
  canvas.addEventListener('contextmenu',contextMenu);
  canvas.addEventListener('pointerdown',down);
  canvas.addEventListener('pointermove',move);
  canvas.addEventListener('pointerleave',leave);
  canvas.addEventListener('pointerup',up);
  canvas.addEventListener('pointercancel',up);
  canvas.addEventListener('lostpointercapture',up);
  window.addEventListener('blur',cancel);
  if(gallery){
    canvas.addEventListener('mousedown',press);
    window.addEventListener('mousemove',rotate);
    window.addEventListener('mouseup',release);
  }
  return ()=>{
    canvas.removeEventListener('contextmenu',contextMenu);
    canvas.removeEventListener('pointerdown',down);
    canvas.removeEventListener('pointermove',move);
    canvas.removeEventListener('pointerleave',leave);
    canvas.removeEventListener('pointerup',up);
    canvas.removeEventListener('pointercancel',up);
    canvas.removeEventListener('lostpointercapture',up);
    window.removeEventListener('blur',cancel);
    canvas.removeEventListener('mousedown',press);
    window.removeEventListener('mousemove',rotate);
    window.removeEventListener('mouseup',release);
    cancel();
  };
}
