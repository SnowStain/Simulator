import {useEffect,useRef,useState} from 'react';
import {Check,Maximize2,Minimize2,Volume2,VolumeX,X} from 'lucide-react';
import {roleTitle} from './formation';
import type {RobotHardware} from '../types';

export type MenuKind='help'|'settings';

export function MenuDialog({kind,model,close,onSound,sound,hud,setHud}:{
  kind:MenuKind;model:RobotHardware;close:()=>void;onSound:()=>void;sound:boolean;hud:number;setHud:(value:number)=>void;
}){
  const ref=useRef<HTMLDialogElement>(null);
  const [full,setFull]=useState(!!document.fullscreenElement),[error,setError]=useState('');
  const help=kind==='help';
  useEffect(()=>{
    const element=ref.current!;
    const previous=document.activeElement;
    element.showModal();
    const update=()=>setFull(!!document.fullscreenElement);
    document.addEventListener('fullscreenchange',update);
    return()=>{
      document.removeEventListener('fullscreenchange',update);
      element.close();
      if(previous instanceof HTMLElement)previous.focus({preventScroll:true});
    };
  },[]);
  async function toggleFull(){
    try{
      if(full)await document.exitFullscreen();
      else await document.documentElement.requestFullscreen();
    }catch(e){setError((e as Error).message);}
  }
  return <dialog className="bay-dialog" ref={ref} aria-labelledby="bay-dialog-title"
    onCancel={event=>{event.preventDefault();close();}} onClick={e=>{if(e.target===ref.current)close();}}>
    <div>
      <div className="bay-dialog-head"><h2 id="bay-dialog-title">{help?(model.role==='aerial'?'指挥手操作':'驾驶操作'):'游戏设置'}</h2><button aria-label="关闭" onClick={close}><X size={19}/></button></div>
      {help?<><div className="bay-caption">{model.name}　/　{roleTitle(model)}</div>
        {model.role==='aerial'?<>
          <div className="bay-bindings">
            <span><kbd>M / N</kbd>战术地图 / 四机图传</span><span><kbd>J</kbd>哨兵指挥</span>
            <span><kbd>I</kbd>选择飞镖目标</span><span><kbd>L</kbd>消耗机会开舱</span>
            <span><kbd>P / Esc</kbd>暂停与菜单</span>
          </div>
          <p>选择 AS-4 可看满四路图传。可切换进攻、侦察、反导。点击机库画面锁定鼠标，移动鼠标或按方向键转动云台。按 M、N、J、I 自动释放，回到云台后恢复锁定。在战术地图上点击目标点，核对费用后下达指令。飞镖舱门全开后点击发射。</p>
        </>:<>
        <div className="bay-bindings">
          <span><kbd>W A S D</kbd>移动底盘</span><span><kbd>鼠标</kbd>转动云台</span>
          <span><kbd>Shift</kbd>底盘自旋</span>
          {((model.step_climb_m??0)>0||model.slot===2771)&&<span><kbd>按住 X</kbd>抵住台阶登阶</span>}
          {(model.role==='infantry'||model.role==='sentry')&&<span><kbd>长按 F 2 秒</kbd>启动能量机关</span>}
          {model.role==='infantry'&&<span><kbd>Q</kbd>装甲板 / 能量机关自瞄</span>}
          {model.role!=='engineer'&&<>
            <span><kbd>左键</kbd>开火</span><span><kbd>按住右键</kbd>辅助瞄准</span>
            <span><kbd>O</kbd>本地购弹</span>
          </>}
          <span><kbd>H</kbd>远程补给</span>
          {model.slot===2733&&model.transform_allowed&&<span><kbd>E</kbd>折叠 / 展开云台</span>}
          {model.leg_type&&<span><kbd>空格</kbd>跳跃</span>}
          {model.slot===305&&<span><kbd>Z</kbd>大跳 · 松开可再跳</span>}
          {model.role==='sentry'&&<span><kbd>Y</kbd>姿态选择与强化</span>}
          {model.role==='heavy'&&<>
            <span><kbd>按住 I</kbd>在矿区取矿</span><span><kbd>I</kbd>装配区选级</span>
            <span><kbd>按住 J</kbd>工位安装发射模块</span><span><kbd>R</kbd>切换吊射瞄具</span>
          </>}
          <span><kbd>P / Esc</kbd>暂停与菜单</span>
        </div>
        <p>进入比赛后点击场地锁定鼠标。松开 WASD 减速。换机后可在暂停菜单查看该机型的操作。</p>
        </>}
      </>:<>
        <div className="bay-setting"><strong>驾驶音效</strong><button aria-pressed={sound} onClick={onSound}>
          {sound?<Volume2 size={17}/>:<VolumeX size={17}/>}{sound?'已开启':'已关闭'}</button></div>
        {document.fullscreenEnabled&&<div className="bay-setting"><strong>显示模式</strong>
          <button onClick={()=>void toggleFull()}>{full?<Minimize2 size={17}/>:<Maximize2 size={17}/>}{full?'退出全屏':'进入全屏'}</button></div>}
        <div className="bay-setting"><strong>驾驶仪表大小</strong>
          <div>{[.85,1,1.1].map((size,index)=><button key={size} aria-pressed={hud===size} onClick={()=>setHud(size)}>
            {hud===size&&<Check size={15}/>}{['紧凑','标准','大'][index]}</button>)}</div></div>
        {error&&<p role="alert">{error}</p>}
        <p>驾驶设置独立保存。编队和机位会在下次打开单人游戏时恢复。</p>
      </>}
      <button className="bay-action" onClick={close}>返回</button>
    </div>
  </dialog>;
}
