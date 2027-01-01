import {useLayoutEffect,useRef,useState,type ReactNode,type RefObject} from 'react';
import {createPortal} from 'react-dom';
import {Box,ChevronDown,Hand,MousePointerClick,RotateCcw,SlidersHorizontal} from 'lucide-react';
import type {RobotHardware} from '../types';
import {touch} from '../mobile/device';
import {keyLabel,options,tr,type Action} from './options';
import {balanceInfantry,foldsHead,lowersChassis} from '../pilotHud';
import {strikeSteps} from './galleryFlight';
import {isDemonstration,isCourse} from './galleryMotion';
import {directions,sections,sectionOf,type Section,type galleryArm} from './galleryArm';
import {views,type Stage} from './hangarView';
import {shortcuts,travel,oreSteps,type Clip} from './showMotion';

export function stageHint(parts:boolean){
  if(touch)return parts?tr('拖动部件 · 拖空白转视角','拖動部件 · 拖空白轉視角','Drag parts · Orbit on empty space','部品をドラッグ · 余白で視点回転')
    :tr('拖动旋转与俯仰','拖曳旋轉與俯仰','Drag to orbit','ドラッグで視点移動');
  return parts?tr('左键点选部件 · 右键拖动视角','左鍵點選部件 · 右鍵拖曳視角','Left-click parts · Right-drag to orbit','左クリックで部品選択 · 右ドラッグで視点回転')
    :tr('右键拖动视角','右鍵拖曳視角','Right-drag to orbit','右ドラッグで視点回転');
}

function quickLabel(label:string){
  const names:Record<string,[string,string,string]>={
    '无人机撞击':['無人機撞擊','Strike','衝突'],'四机弹射':['四機彈射','Launch all','一斉発進'],
    '展臂':['展臂','Unfold','展開'],'双臂取矿':['雙臂取礦','Pick up','採取'],'安装模块':['安裝模組','Mount','装着'],
    '取矿':['取礦','Pick up','採取'],'兑矿':['兌礦','Exchange','交換'],'快换':['快換','Swap','換装'],
    '四级兑矿':['四級兌礦','Level 4','レベル4'],
    '机位 1 起降':['一號起降','Launch','離陸'],'平台升降':['平台升降','Lift','昇降'],'旋翼对转':['旋翼對轉','Rotors','ローター'],
    '过洞收展':['過洞收展','Fold','格納'],'四连杆悬挂':['四連桿懸掛','Suspension','サス'],
    '大跳':['大跳','Jump','ジャンプ'],'自行翻正':['自行翻正','Recover','復帰'],'云台横滚':['雲台橫滾','Roll','ロール'],
    '弹链传动':['彈鏈傳動','Feed','給弾'],'小轴微调':['小軸微調','Fine yaw','微調整'],
    '云台瞄准':['雲台瞄準','Aim','照準'],'云台俯仰':['雲台俯仰','Pitch','俯仰'],'底盘行驶':['底盤行駛','Drive','走行'],
    '云台偏航':['雲台偏航','Yaw','旋回'],'摩擦轮':['摩擦輪','Flywheels','ローラー'],'轮腿伸缩':['輪腿伸縮','Legs','脚伸縮'],
    '悬挂压缩':['懸掛壓縮','Suspension','サス'],'舵轮转向':['舵輪轉向','Steering','操舵'],'模块俯仰':['模組俯仰','Pitch','俯仰'],
    '腰部偏航':['腰部偏航','Waist','腰旋回'],'肩部偏航':['肩部偏航','Shoulder yaw','肩旋回'],'肩部抬升':['肩部抬升','Shoulder lift','肩昇降'],
    '基座偏航':['基座偏航','Base yaw','基部旋回'],'大臂俯仰':['大臂俯仰','Arm pitch','上腕俯仰'],'肘部齿轮':['肘部齒輪','Elbow gear','肘ギア'],
    '上臂旋转':['上臂旋轉','Arm roll','上腕回転'],'肘部屈伸':['肘部屈伸','Elbow','肘屈伸'],'前臂旋转':['前臂旋轉','Forearm','前腕回転'],
    '腕部俯仰':['腕部俯仰','Wrist pitch','手首俯仰'],'腕部旋转':['腕部旋轉','Wrist roll','手首回転'],
    '腕部带传动':['腕部帶傳動','Wrist belt','手首ベルト'],'夹爪开合':['夾爪開合','Gripper','グリッパー'],
  };
  return tr(label,...names[label]);
}

function galleryKey(slot:number,label:string){
  const bound=(action:Action)=>({code:options.keys[action],label:keyLabel(action)});
  switch(label){
    case '普通跳':return bound('Space');
    case '大跳':return balanceInfantry(slot)?bound('KeyZ'):undefined;
    case '登阶':return bound('KeyX');
    case '过洞收展':return foldsHead(slot)||lowersChassis(slot)?bound('KeyE'):undefined;
    case '前进':return bound('KeyW');
    case '后退':return bound('KeyS');
    case '左移':return bound('KeyA');
    case '右移':return bound('KeyD');
    case '小陀螺':return {code:'ShiftLeft',label:'Shift'};
    case '自瞄':return {code:undefined,label:'右键'};
    case '发射':return {code:undefined,label:'左键'};
    case '取矿':case '双臂取矿':return {code:'KeyI',label:'I'};
    case '快换':case '安装模块':return {code:'KeyJ',label:'J'};
    case '吊射瞄具':return {code:'KeyR',label:'R'};
  }
}

const caption=(label:string)=>label==='发射'?'射击':label==='兑矿'?'三级兑矿':label;
function GalleryHints({slot,clips,active,choose,section,stage}:{
  stage:Stage;
  slot:number;clips:Clip[];active?:Clip;choose:(clip:Clip)=>void;section?:Section;
}){
  const [expanded,expand]=useState(false);
  const row=useRef<HTMLDivElement>(null);
  const keys=new Map(clips.map(clip=>[clip,galleryKey(slot,clip.label)]));
  const motion=stage.pose.clock.gallery;
  const demos=clips.filter(c=>isDemonstration(c.label));
  const directions=demos.filter(c=>['前进','后退','左移','右移'].includes(c.label));
  const featured=clips.some(c=>c.label==='无人机撞击')?
    clips.filter(c=>['无人机撞击','四机弹射','机位 1 起降','平台升降','旋翼对转'].includes(c.label)):
    section==='机械臂'?[]:section==='发射'?clips.filter(c=>c.label==='安装模块'||c.label==='快换'||c.label==='吊射瞄具'):
    section?clips.filter(c=>!demos.includes(c)):balanceInfantry(slot)?clips.filter(c=>keys.get(c)&&!demos.includes(c)):
    [...new Set([...clips.filter(c=>isCourse(c.label)),...shortcuts(clips)])].slice(0,3);
  const primary=[...demos.filter(c=>!directions.includes(c)),...featured.filter(c=>c.label!=='底盘行驶')];
  const more=clips.filter(c=>!primary.includes(c)&&!directions.includes(c)&&c.label!=='底盘行驶');
  useLayoutEffect(()=>{
    if(expanded)row.current?.querySelector('.pose-more')?.scrollIntoView({block:'nearest'});
  },[expanded]);
  useLayoutEffect(()=>{
    // The import preview also mounts Hangar, but has its own keyboard controls.
    if(!row.current?.closest('.atlas'))return;
    const release=()=>{
      if(motion?.inputs.size){motion.inputs.clear();stage.changed();stage.invalidate();}
    };
    stage.control=(source,label)=>{
      if(!motion)return;
      if(!label){
        if(!motion.inputs.delete(source))return;
      }else{
        if(!clips.some(c=>c.label===label)||motion.inputs.has(source))return;
        if(stage.pose.active&&!isCourse(stage.pose.active.label))stage.pose.set(undefined,0,false);
        if(stage.preset==='工位'||stage.coverOff)stage.select('立体');
        motion.inputs.set(source,label);
        if(label==='发射')motion.pressFire();
      }
      stage.changed();stage.invalidate();
    };
    const modal=()=>{if(row.current?.closest('.atlas')?.querySelector('dialog[open]'))release();};
    const up=(e:KeyboardEvent)=>stage.control(e.code);
    const press=(e:KeyboardEvent)=>{
      if(e.defaultPrevented||e.isComposing||e.ctrlKey||e.metaKey||e.altKey)return;
      if(e.target instanceof Element&&e.target.closest('input:not([type=range]),select,textarea,dialog,[contenteditable]'))return;
      // The picker returns focus to its opener. A bound Space must still jump.
      const code=e.code==='ShiftRight'?'ShiftLeft':e.code;
      const clip=clips.find(c=>keys.get(c)?.code===code);
      if(!clip)return;
      e.preventDefault();
      if(e.repeat)return;
      if(isDemonstration(clip.label))stage.control(e.code,clip.label);
      else{
        choose(clip);
        if(clip.label==='登阶')stage.control(e.code,clip.label);
      }
    };
    window.addEventListener('keydown',press);
    window.addEventListener('keyup',up);
    window.addEventListener('blur',release);document.addEventListener('visibilitychange',release);
    document.addEventListener('focusin',modal);
    return()=>{
      stage.control=()=>{};motion?.inputs.clear();
      window.removeEventListener('keydown',press);window.removeEventListener('keyup',up);
      window.removeEventListener('blur',release);document.removeEventListener('visibilitychange',release);
      document.removeEventListener('focusin',modal);
    };
  },[stage,section,slot]);
  function hint(clip:Clip){
    const key=keys.get(clip);
    const hold=isDemonstration(clip.label);
    const climb=clip.label==='登阶';
    return <button key={clip.label} aria-label={caption(clip.label)} data-hold={hold}
      aria-pressed={hold?motion?.held(clip.label):active===clip}
      onPointerDown={hold||climb||isCourse(clip.label)?e=>{
        if(e.button!==0)return;
        if(!hold)choose(clip);
        if(!hold&&!climb)return;
        e.currentTarget.setPointerCapture(e.pointerId);
        stage.control('pad'+e.pointerId,clip.label);
      }:undefined}
      onPointerUp={hold||climb?e=>stage.control('pad'+e.pointerId):undefined}
      onPointerCancel={hold||climb?e=>stage.control('pad'+e.pointerId):undefined}
      onLostPointerCapture={hold||climb?e=>stage.control('pad'+e.pointerId):undefined}
      onKeyDown={hold?e=>{if(e.code==='Enter'){e.preventDefault();stage.control('Enter',clip.label);}}:undefined}
      onClick={hold?undefined:e=>{
        if(!e.detail||!isCourse(clip.label))choose(clip);
      }}>
      {touch?<Hand aria-hidden size={15}/>:key?<kbd>{key.label}</kbd>:<MousePointerClick aria-hidden size={16}/>}
      {caption(clip.label)}
    </button>;
  }
  return <div ref={row} className="pose-list">
    {!!directions.length&&<div className="pose-drive" aria-label="平动">{directions.map(hint)}</div>}
    <div className={primary.length>4&&!clips.some(c=>c.label==='无人机撞击')?'pose-many':undefined}>{primary.map(hint)}
      {!!more.length&&<button aria-expanded={expanded} onClick={()=>expand(!expanded)}>
        {expanded?'收起':section==='机械臂'?'关节演示':'更多动作'}<ChevronDown aria-hidden size={15}/>
      </button>}
    </div>
    {expanded&&<div className="pose-more">{more.map(hint)}</div>}
  </div>;
}

function ArmPad({stage,arm,readout}:{stage:Stage;arm:NonNullable<ReturnType<typeof galleryArm>>;readout:RefObject<HTMLOutputElement|null>}){
  const row=useRef<HTMLDivElement>(null);
  const {pose}=stage;
  function change(code:string,down:boolean){
    if(down){
      if(pose.active)pose.set(undefined,0,false);
      arm.keys.add(code);
      // A tap can start and end between two frames. Always take one small step.
      arm.update(1/60);
    }else arm.keys.delete(code);
    stage.changed();stage.invalidate();
  }
  useLayoutEffect(()=>{
    if(!row.current?.closest('.atlas'))return;
    const release=()=>{arm.keys.clear();stage.changed();};
    function key(e:KeyboardEvent){
      if(!Object.hasOwn(directions,e.code))return;
      if(e.type==='keydown'){
        if(e.defaultPrevented||e.ctrlKey||e.altKey||e.metaKey||e.isComposing||e.repeat)return;
        if(e.target instanceof Element&&e.target.closest('input:not([type=range]),select,textarea,dialog,[contenteditable]'))return;
        e.preventDefault();
      }
      change(e.code,e.type==='keydown');
    }
    const modal=()=>{if(row.current?.closest('.atlas')?.querySelector('dialog[open]'))release();};
    window.addEventListener('keydown',key);window.addEventListener('keyup',key);
    window.addEventListener('blur',release);document.addEventListener('visibilitychange',release);
    document.addEventListener('focusin',modal);
    return()=>{
      window.removeEventListener('keydown',key);window.removeEventListener('keyup',key);
      window.removeEventListener('blur',release);document.removeEventListener('visibilitychange',release);
      document.removeEventListener('focusin',modal);arm.keys.clear();
    };
  },[stage,arm]);
  return <div ref={row} className="pose-list arm-pad" role="group" aria-label="机械臂末端">
    <div className={arm.hands.length===1?'arm-single':undefined}>
      {arm.hands.length===2&&[[-1,'左臂'],[0,'双臂'],[1,'右臂']].map(([side,label])=>
        <button key={side} aria-pressed={arm.side===side} onClick={()=>{
          arm.side=Number(side);pose.set(undefined,0,false);stage.changed();stage.invalidate();
        }}>{label}</button>)}
      {!pose.active&&<button onClick={()=>{arm.reset();stage.changed();stage.invalidate();}}><RotateCcw size={15}/>复位</button>}
    </div>
    <output ref={readout}/>
    <div className="arm-directions">{Object.entries(directions).map(([code,label])=>
      <button key={code} data-sound="none" aria-label={'末端'+label} aria-pressed={arm.keys.has(code)}
        onPointerDown={e=>{if(e.button===0){e.currentTarget.setPointerCapture(e.pointerId);change(code,true);}}}
        onPointerUp={()=>change(code,false)}
        onPointerCancel={()=>change(code,false)}
        onLostPointerCapture={()=>{if(arm.keys.has(code))change(code,false);}}
        onClick={e=>{if(!e.detail){change(code,true);change(code,false);}}}>
        {!touch&&<kbd>{code.slice(3)}</kbd>}{touch?({前:'前进',后:'后退',左:'左移',右:'右移',降:'下降',升:'上升'})[label]:label}
      </button>)}</div>
  </div>;
}

export function StageControls({model,stage,reduced,gallery,hintHost,children}:{
  hintHost?:HTMLDivElement|null;
  model:RobotHardware;stage:Stage;reduced:boolean;gallery:boolean;children?:ReactNode;
}){
  const {clips,pose,hover}=stage;
  const motion=pose.clock.gallery,arm=motion?.arm,section=arm?.section;
  const course=!!motion&&!!pose.active&&isCourse(pose.active.label);
  const status=useRef<HTMLSpanElement>(null);
  const running=motion?[...new Set(motion.inputs.values())].map(caption):[];
  const driveAndFire=section==='底盘运动'||section==='发射';
  const visible=section?clips.filter(c=>sectionOf(c.label)===section||driveAndFire&&isDemonstration(c.label)):clips;
  const [expanded,expand]=useState(false);
  const [,refresh]=useState(0);
  const dial=useRef<HTMLInputElement>(null),value=useRef<HTMLOutputElement>(null);
  const readout=useRef<HTMLOutputElement>(null);
  const steps=useRef<HTMLDivElement>(null);
  const hint=hover?[
    hover.x&&hover.x!==hover.y?'↔ '+quickLabel(hover.x.label):'',
    hover.y?'↕ '+quickLabel(hover.y.label):'',
  ].filter(Boolean).join('　'):'';
  useLayoutEffect(()=>{
    if(reduced&&pose.playing)pose.set(pose.active,pose.position,false);
  },[reduced,pose]);
  const operation=pose.active&&(pose.active.label==='无人机撞击'?strikeSteps:oreSteps[pose.active.label]);
  useLayoutEffect(()=>{
    stage.changed=()=>refresh(n=>n+1);
    stage.readout=()=>{
      if(arm&&readout.current){
        const display=arm.hands.filter(h=>!arm.side||h.s===arm.side).map(h=>{
          const {point,home}=h;
          return [point.x-home.x,point.z-home.z,point.y-home.y].map(v=>Math.round(v*1000)).join(' / ');
        });
        const offset=display.length===2&&display[0]!==display[1]?'右 '+display[0]+'　左 '+display[1]:display[0];
        const text=pose.active?'按下方向提示，继续控制末端':(arm.limited?'到达边界':'前 / 右 / 高')+'　'+offset+' mm';
        if(readout.current.value!==text)readout.current.value=text;
      }
      if(status.current&&motion){
        const terrain=motion.terrain.state;
        const message=motion.held('自瞄')?(motion.state.hit?'命中':motion.state.guidance?'已锁定':'搜索中'):
          terrain.kind?terrain.notice:'';
        if(status.current.textContent!==message)status.current.textContent=message;
      }
      const n=Math.round(pose.position*1000);
      if(dial.current&&dial.current.valueAsNumber!==n)dial.current.valueAsNumber=n;
      const text=Math.round(n/10)+'%';
      if(value.current&&value.current.value!==text)value.current.value=text;
      if(steps.current&&operation&&pose.active){
        const time=pose.position*pose.active.duration;
        const index=operation.findIndex(([,end])=>time<=end+.001);
        const selected=steps.current.children[index];
        if(selected&&!selected.hasAttribute('aria-current')){
          steps.current.querySelector('[aria-current]')?.removeAttribute('aria-current');
          selected.setAttribute('aria-current','step');
        }
      }
    };
    stage.readout();
    return()=>{stage.changed=stage.readout=()=>{};};
  },[stage,pose,pose.active,section,hintHost]);
  function choose(clip?:Clip){
    arm?.keys.clear();
    const same=clip===pose.active;
    if(gallery){
      if(clip&&motion&&isCourse(clip.label)){
        if(!same){
          const inputs=[...motion.inputs];
          motion.reset();motion.terrain.select(clip.label);
          for(const [key,label] of inputs)if(label!=='登阶')motion.inputs.set(key,label);
          pose.set(clip,0,false);
          if(stage.coverOff||stage.preset==='工位')stage.select('立体');
        }else if(clip.label!=='登阶'||balanceInfantry(model.slot))motion.terrain.trigger();
        stage.changed();stage.invalidate();return;
      }
      motion?.reset();
      if(!clip)pose.set(undefined,0,false);
      else{
        if(!same&&clip.label==='四级兑矿'&&stage.preset==='立体')stage.select('工位');
        if(same&&pose.playing&&operation)pose.set(clip,pose.position,false);
        else if(!same||!pose.playing)pose.play(clip,true);
      }
    }else if(!clip||same)pose.set(undefined,0,!reduced);
    else if(!reduced)pose.play(clip);
    else pose.set(clip,travel(clip).stop,false);
    stage.pulse++;
    stage.changed();stage.invalidate();
  }
  if(!gallery){
    const button=(clip:Clip)=><button key={clip.label} aria-pressed={pose.active===clip} data-ore={!!oreSteps[clip.label]}
      onClick={()=>choose(clip)}>{quickLabel(clip.label)}</button>;
    const reset=tr('重置视角和姿态','重設視角與姿態','Reset view and pose','視点と姿勢をリセット');
    const actions=tr('机体动作','機體動作','Mechanisms','機構操作');
    const compact=!touch&&model.role!=='heavy';
    const clickTip=hover&&!reduced
      ?pose.playing&&pose.active===(hover.x??hover.y)?tr('单击暂停','點擊暫停','Click to pause','クリックで停止')
        :tr('单击播放','點擊播放','Click to play','クリックで再生'):'';
    return <div className="bay-quick" role="group" aria-label={actions}>
        {!!clips.length&&compact&&<button className="bay-toggle" title={actions} aria-label={actions} aria-expanded={expanded}
          onClick={()=>expand(!expanded)}><SlidersHorizontal size={16}/></button>}
        {!compact||expanded?shortcuts(clips).map(button):!!clips.length&&
          <span className="bay-drag-hint" data-active={!!hover||!!pose.active}>{hint||(pose.active?quickLabel(pose.active.label):
            stageHint(true))}{clickTip&&'　·　'+clickTip}</span>}
        <button title={reset} aria-label={reset} onClick={()=>{choose();stage.select('立体');}}><RotateCcw size={16}/></button>
      </div>;
  }
  const actions=<section className="atlas-pose" aria-label="机构操控">
    {hintHost&&<h3>操作提示</h3>}
    {arm&&section==='机械臂'&&<ArmPad stage={stage} arm={arm} readout={readout}/>}
    <GalleryHints stage={stage} key={model.slot+(section??'')} slot={model.slot} clips={visible} active={pose.active} choose={choose} section={section}/>
    {hintHost&&<small>{course?'按住前进接近地形，再按对应动作键':section==='机械臂'?'按住移动末端，松开保持姿态':section==='兑矿'?'点按演示，再点暂停或继续':driveAndFire?'移动、小陀螺、自瞄和射击可同时按住':motion?'按住移动、旋转或射击，可组合操作':'点按演示动作'}
      <br/>{touch?'拖动空白处旋转视角':'中键拖动视角　·　滚轮缩放'}</small>}
  </section>;
  return <>
    <div className="atlas-tools">
      <div role="group" aria-label="观察角度">{views.map(name=>
        <button key={name} aria-pressed={stage.preset===name} onClick={()=>stage.select(name)}>
          {name==='立体'&&<Box size={15}/>}{name}</button>)}
        {model.slot===2733&&<button aria-pressed={stage.coverOff} onClick={()=>stage.select(stage.coverOff?'立体':'拆盖')}>{stage.coverOff?'装回护盖':'拆盖查看'}</button>}
        {model.role==='heavy'&&<button aria-pressed={stage.preset==='工位'} onClick={()=>stage.select('工位')}>工位</button>}
      </div>
      <div role="group" aria-label="模型缩放">
        <button aria-label="缩小" disabled={stage.zoom<=.7} onClick={()=>stage.magnify(stage.zoom-.2)}>−</button>
        <button aria-label="还原大小" title="还原大小" onClick={()=>{stage.detail=undefined;stage.magnify(1);}}>{Math.round(stage.zoom*100)}%</button>
        <button aria-label="放大" disabled={stage.zoom>=3} onClick={()=>stage.magnify(stage.zoom+.2)}>＋</button>
      </div>
    </div>
    {arm&&<div className="atlas-sections" role="group" aria-label="重装演示">
      {sections.map(name=><button key={name} aria-pressed={section===name} onClick={()=>{
        if(name===section)return;
        arm.keys.clear();arm.section=name;motion?.reset();
        pose.set(undefined,0,false);
        stage.hover=undefined;
        stage.select('立体');
      }}>{name}</button>)}
    </div>}
    <section className="atlas-view">
      {children}
      {operation?<div ref={steps} className="atlas-steps" role="group" aria-label={pose.active?.label==='无人机撞击'?'飞行阶段':'装配步骤'}>
        {operation.map(([name,end])=><button key={name} onClick={()=>{
          const clip=pose.active!;
          pose.set(clip,end/clip.duration,false);stage.readout();stage.invalidate();
        }}>{name}</button>)}
      </div>:null}
    </section>
    <div className="atlas-playback">
      {(!pose.active||course)&&motion&&section!=='机械臂'&&<div className="pose-tools pose-live">
        <span>{course?pose.active!.label:running.join(' ＋ ')}</span>
        {course&&<button className="terrain-action"
          onPointerDown={e=>{
            if(e.button!==0)return;
            if(pose.active!.label!=='登阶'||balanceInfantry(model.slot)){
              choose(pose.active);return;
            }
            e.currentTarget.setPointerCapture(e.pointerId);
            stage.control('climb'+e.pointerId,'登阶');
          }} onPointerUp={e=>stage.control('climb'+e.pointerId)}
          onPointerCancel={e=>stage.control('climb'+e.pointerId)}
          onLostPointerCapture={e=>stage.control('climb'+e.pointerId)}
          onClick={e=>{if(!e.detail)choose(pose.active);}}>
          {pose.active!.label==='过洞收展'?(motion.terrain.state.low?'展开':'收车'):
            pose.active!.label==='登阶'&&!balanceInfantry(model.slot)?'按住登阶':'起跳'}
        </button>}
        <span ref={status} aria-live="polite"/>
        <button onClick={()=>choose()}><RotateCcw size={15}/>复位</button>
      </div>}
      {pose.active&&!course&&<div className="pose-tools">
        <label>
          <span>{caption(pose.active.label)}</span>
          <input type="range" data-sound="none" aria-label="调整姿态" min={travel(pose.active).min*1000} max="1000"
            defaultValue={Math.round(pose.position*1000)} ref={dial}
            onInput={e=>{
              const value=e.currentTarget.valueAsNumber/1000;
              if(pose.clock.held&&pose.active)pose.drag(pose.active,value);
              else pose.set(pose.active,value,false);
              stage.readout();stage.invalidate();
            }}/>
          <output ref={value}/>
        </label>
        <button onClick={()=>choose()}><RotateCcw size={15}/>复位</button>
      </div>}
    </div>
    {hintHost?createPortal(actions,hintHost):actions}
  </>;
}
