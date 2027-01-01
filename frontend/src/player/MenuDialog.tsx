import {MenuHeading} from './MenuBar';
import {Settings,type SettingsProps} from './Settings';
import {tr,keyLabel,movement,aimKeys} from './options';
import {useEffect,useRef,useState} from 'react';
import {touch} from '../mobile/device';
import {TouchHelp} from '../mobile/TouchControls';
import {roleTitle} from './formation';
import {runeOperator} from '../pilotRune';
import {balanceInfantry,foldsHead,lowersChassis,foldGuide} from '../pilotHud';
import type {RobotHardware} from '../types';

export type MenuKind='help'|'settings';

export function MenuDialog({kind,model,close,onHome,league,...settings}:SettingsProps&{
  onHome:()=>void;league?:boolean;kind:MenuKind;model:RobotHardware;close:()=>void;
}){
  const ref=useRef<HTMLDialogElement>(null);
  const [full,setFull]=useState(!!document.fullscreenElement),[error,setError]=useState('');
  const help=kind==='help';
  const ammo=model.initial_stats_by_season?.['2027']?.ammo;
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
      <MenuHeading id="bay-dialog-title" category={help?'CONTROLS':'SETTINGS'} home={onHome} close={close}
        title={help?(model.role==='aerial'?tr('指挥手操作','指揮手操作','Command controls','指揮操作'):tr('驾驶操作','駕駛操作','Driving controls','操縦方法')):tr('游戏设置','遊戲設定','Settings','設定')}/>
      {help?<><div className="bay-caption">{model.name}　/　{roleTitle(model)}</div>
        {league&&<p>每方 600 点控制度，开局先在己方补给区购弹。独占中央或高地 5 秒完成占领，每控制一处，对方每秒扣 1 点。己方每阵亡一台扣 10 点。率先归零的一方落败，时间耗尽依次比较剩余控制度、攻击伤害、总剩余血量。</p>}
        {touch?<TouchHelp mast={model.slot===2764} league={league} air={model.role==='aerial'} heavy={model.role==='heavy'} sentry={model.role==='sentry'}/>:model.role==='aerial'?<>
          <div className="bay-bindings">
            <span><kbd>V / 右键</kbd>指挥菜单</span>{model.slot===2764?<span><kbd>鼠标 / 方向键</kbd>水平旋转 360°</span>:<span><kbd>Q / E</kbd>三侧云台与四分屏轮切</span>}
            <span><kbd>{tr('按住 Tab','按住 Tab','Hold Tab','Tab 長押し')}</kbd>{league?'双方战况与占领进度':tr('双方战况与雷达情报','雙方戰況與雷達情報','Scoreboard & radar','戦況とレーダー')}</span>
            <span><kbd>H</kbd>甲板近景</span><span><kbd>M / N</kbd>战术地图 / 四机图传</span>
            <span><kbd>J</kbd>哨兵指挥</span><span><kbd>I</kbd>飞镖选靶</span>
            <span><kbd>K</kbd>飞镖架近景 / 返回</span>
            <span><kbd>L</kbd>开舱 / 发射</span><span><kbd>P / Esc</kbd>{tr('暂停与菜单','暫停與選單','Pause / Menu','一時停止・メニュー')}</span>
          </div>
          <p>开局在库待命。呼出菜单，用 ← → 选机号或全队，按 1 进攻、2 侦察、3 反导、4 召回。{model.slot===2764?'全队出击时四机同步弹射，返航时依次降落。左键接管云台，':'全队出击时按机号逐架升台起飞，返航时逐架下降。左键接管云台，滚轮换侧，'}打开菜单时滚轮选择、左键确认。按 L 后用 1 至 5 选靶，再按 L 确认开舱。全开后按 L 发射。命中前哨站后按 I，可改选一次基地目标。</p>
        </>:<>
        <div className="bay-bindings">
          <span><kbd>{movement()}</kbd>{tr('移动底盘','移動底盤','Move','移動')}</span><span><kbd>{tr('鼠标','滑鼠','Mouse','マウス')} / {aimKeys()}</kbd>{tr('转动云台','轉動雲台','Aim','照準')}</span>
          <span><kbd>{keyLabel('ShiftLeft')}</kbd>{tr('底盘自旋','底盤自旋','Spin','旋回')}</span>
          {((model.step_climb_m??0)>0||model.slot===2771||model.slot===2711||model.slot===2712)&&<span><kbd>按住 {keyLabel('KeyX')}</kbd>抵住台阶登阶</span>}
          {!league&&runeOperator(model)&&<><span><kbd>长按 {keyLabel('KeyF')} 2 秒</kbd>启动能量机关</span>
            <span><kbd>{keyLabel('KeyQ')}</kbd>{tr('装甲板 / 能量机关自瞄','裝甲板 / 能量機關自瞄','Armor / rune aim','装甲・ルーン照準')}</span></>}
          {model.role!=='engineer'&&<>
            <span><kbd>{tr('左键','左鍵','Left click','左クリック')}</kbd>{tr('开火','開火','Fire','射撃')}</span><span><kbd>{tr('按住右键','按住右鍵','Hold right click','右長押し')}</kbd>{tr('辅助瞄准','輔助瞄準','Aim assist','照準補助')}</span>
            <span><kbd>{keyLabel('KeyO')}</kbd>{tr('本地购弹','本地購彈','Buy ammo','弾薬購入')}</span>
          </>}
          {!league&&<span><kbd>{keyLabel('KeyH')}</kbd>{tr('远程补给','遠端補給','Resupply','遠隔補給')}</span>}
          <span><kbd>{tr('按住 Tab','按住 Tab','Hold Tab','Tab 長押し')}</kbd>{league?'双方战况与占领进度':tr('双方战况与雷达情报','雙方戰況與雷達情報','Scoreboard & radar','戦況とレーダー')}</span>
          {model.transform_allowed&&(lowersChassis(model.slot)||foldsHead(model.slot))&&<span><kbd>{keyLabel('KeyE')}</kbd>{tr(...foldGuide(model.slot))}</span>}
          {model.leg_type&&<span><kbd>{keyLabel('Space')}</kbd>{tr('跳跃','跳躍','Jump','ジャンプ')}</span>}
          {balanceInfantry(model.slot)&&<span><kbd>{keyLabel('KeyZ')}</kbd>大跳 · 松开可再跳</span>}
          {balanceInfantry(model.slot)&&<span><kbd>{keyLabel('KeyU')}</kbd>{tr('显示 / 隐藏起跳线','顯示 / 隱藏起跳線','Toggle jump guide','踏切線切替')}</span>}
          {model.role==='sentry'&&!league&&<span><kbd>按住 {keyLabel('KeyY')}</kbd>鼠标选姿态，松开确认</span>}
          {model.role==='heavy'&&<>
            {league?<span><kbd>{keyLabel('KeyI')}</kbd>工作台拆除发射机构</span>:<><span><kbd>按住 {keyLabel('KeyI')}</kbd>在矿区取矿</span><span><kbd>{keyLabel('KeyI')}</kbd>装配区选级</span></>}
            <span><kbd>按住 {keyLabel('KeyJ')}</kbd>工位安装发射模块</span><span><kbd>{keyLabel('KeyR')}</kbd>切换吊射瞄具</span>
            {model.slot===2712&&<span><kbd>{keyLabel('KeyE')}</kbd>起身 / 收起</span>}
          </>}
          <span><kbd>P / Esc</kbd>{tr('暂停与菜单','暫停與選單','Pause / Menu','一時停止・メニュー')}</span>
        </div>
        {!league&&model.role!=='engineer'&&ammo!==undefined&&<p>
          {ammo===0?tr('初始无弹，开局先购弹','初始無彈，開局先購彈','Buy ammo at the start','開始時に弾薬を購入'):
            tr('初始 '+ammo+' 发','初始 '+ammo+' 發','Start with '+ammo+' rounds','初期弾数 '+ammo+' 発')}
          {' · '}{tr('雷达自动加固装甲','雷達自動加固裝甲','Automatic radar armor upgrade','レーダーで装甲自動強化')}
        </p>}
        <p>进入比赛后点击场地锁定鼠标。松开 {movement()} 减速。换机后可在暂停菜单查看该机型的操作。</p>
        </>}
      </>:<>
        <Settings {...settings} full={full} toggleFull={toggleFull}/>
        {error&&<p role="alert">{error}</p>}
      </>}
      <button className="bay-action" data-sound="back" onClick={close}>{tr('返回','返回','Back','戻る')}</button>
    </div>
  </dialog>;
}
