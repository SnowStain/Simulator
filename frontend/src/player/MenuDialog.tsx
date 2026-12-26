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
      <div className="bay-dialog-head"><div><div className="bay-overline"><i/>{help?'CONTROLS':'SETTINGS'}</div>
        <h2 id="bay-dialog-title">{help?(model.role==='aerial'?'指挥手操作':'驾驶操作'):'游戏设置'}</h2></div><button aria-label="关闭" onClick={close}><X size={19}/></button></div>
      {help?<><div className="bay-caption">{model.name}　/　{roleTitle(model)}</div>
        {model.role==='aerial'?<>
          <div className="bay-bindings">
            <span><kbd>V / 右键</kbd>指挥菜单</span><span><kbd>Q / E</kbd>三侧云台与四分屏轮切</span>
            <span><kbd>按住 Tab</kbd>双方战况与雷达情报</span>
            <span><kbd>H</kbd>甲板近景</span><span><kbd>M / N</kbd>战术地图 / 四机图传</span>
            <span><kbd>J</kbd>哨兵指挥</span><span><kbd>I</kbd>飞镖选靶</span>
            <span><kbd>L</kbd>开舱 / 发射</span><span><kbd>P / Esc</kbd>暂停与菜单</span>
          </div>
          <p>开局在库待命。呼出菜单，用 ← → 选机号或全队，按 1 进攻、2 侦察、3 反导、4 召回。全队出击时按机号逐架升台起飞，返航时逐架下降。左键接管云台，滚轮换侧，打开菜单时滚轮选择、左键确认。按 I 后用 1 至 5 选靶，按 L 开舱，全开后再按 L 发射。可全程保持云台锁定。</p>
        </>:<>
        <div className="bay-bindings">
          <span><kbd>W A S D</kbd>移动底盘</span><span><kbd>鼠标</kbd>转动云台</span>
          <span><kbd>Shift</kbd>底盘自旋</span>
          {((model.step_climb_m??0)>0||model.slot===2771||model.slot===2711)&&<span><kbd>按住 X</kbd>抵住台阶登阶</span>}
          {(model.role==='infantry'||model.role==='sentry')&&<span><kbd>长按 F 2 秒</kbd>启动能量机关</span>}
          {model.role==='infantry'&&<span><kbd>Q</kbd>装甲板 / 能量机关自瞄</span>}
          {model.role!=='engineer'&&<>
            <span><kbd>左键</kbd>开火</span><span><kbd>按住右键</kbd>辅助瞄准</span>
            <span><kbd>O</kbd>本地购弹</span>
          </>}
          <span><kbd>H</kbd>远程补给</span>
          <span><kbd>按住 Tab</kbd>双方战况与雷达情报</span>
          {model.slot===2733&&model.transform_allowed&&<span><kbd>E</kbd>折叠 / 展开云台</span>}
          {model.leg_type&&<span><kbd>空格</kbd>跳跃</span>}
          {model.slot===305&&<span><kbd>Z</kbd>大跳 · 松开可再跳</span>}
          {model.slot===305&&<span><kbd>U</kbd>显示 / 隐藏起跳线</span>}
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
