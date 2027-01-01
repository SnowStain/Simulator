import {useState} from 'react';
import {Check,Keyboard,Languages,Maximize2,Minimize2,Monitor,Users,Volume2,VolumeX} from 'lucide-react';
import {touch} from '../mobile/device';
import {actions,assign,choices,codeLabel,defaults,effectLevels,graphics,languages,motionLevels,options,readMusic,robotDetails,saveOptions,tr,type Action,type Language,type OptionsChange} from './options';

export type SettingsProps={
  onSound:()=>void;sound:boolean;effects:number;setEffects:(value:number)=>void;
  hud:number;setHud:(value:number)=>void;onMusic:(value:number)=>void;onLanguage:(value:Language)=>void;
};
function actionNames():Record<Action,string>{
  return {
    KeyW:tr('前进','前進','Forward','前進'),KeyS:tr('后退','後退','Reverse','後退'),
    KeyA:tr('左移','左移','Move left','左移動'),KeyD:tr('右移','右移','Move right','右移動'),
    ShiftLeft:tr('底盘自旋','底盤自旋','Spin','旋回'),KeyC:tr('超电加速','超電加速','Boost','加速'),KeyX:tr('登阶','登階','Climb','段差越え'),
    Space:tr('跳跃 / 开火','跳躍 / 開火','Jump / Fire','ジャンプ / 射撃'),KeyZ:tr('大跳','大跳','High jump','大ジャンプ'),
    KeyF:tr('启动能量机关','啟動能量機關','Activate rune','ルーン起動'),KeyQ:tr('切换自瞄 / 重装头尾跟随','切換自瞄 / 重裝頭尾跟隨','Switch aim / heavy front or rear','照準切替 / 重装の前後切替'),
    KeyE:tr('变形','變形','Transform','変形'),KeyU:tr('起跳线','起跳線','Jump guide','踏切線'),
    KeyO:tr('本地购弹','本地購彈','Buy ammo','弾薬購入'),KeyH:tr('远程补给','遠端補給','Resupply','遠隔補給'),
    KeyI:tr('取矿 / 装配 / 拆除','取礦 / 裝配 / 拆除','Mine / Assemble / Remove','採掘 / 組立 / 取外し'),
    KeyJ:tr('安装发射机构','安裝發射機構','Install launcher','発射機構の取付け'),
    KeyR:tr('吊射瞄具','吊射瞄具','Lob sight','曲射照準器'),
    KeyY:tr('姿态轮盘 / 免费复活','姿態輪盤 / 免費復活','Stance / Free revive','姿勢選択 / 無料復活'),
    ArrowUp:tr('云台上仰','雲台上仰','Aim up','上を向く'),ArrowDown:tr('云台下俯','雲台下俯','Aim down','下を向く'),
    ArrowLeft:tr('云台左转','雲台左轉','Aim left','左を向く'),ArrowRight:tr('云台右转','雲台右轉','Aim right','右を向く')
  };
}
const tabIcons=[Monitor,Volume2,Keyboard,Languages,Users];
function Volume({name,value,change,disabled}:{name:string;value:number;change:(v:number)=>void;disabled:boolean}){
  const percent=Math.round(value*100);
  return <label className="bay-setting bay-effects"><strong>{name}</strong>
    <input type="range" min="0" max="100" step="1" aria-label={name} disabled={disabled}
      style={{backgroundSize:percent+'% 5px,100% 5px'}} value={percent} onChange={e=>change(e.currentTarget.valueAsNumber/100)}/>
    <output>{percent}%</output>
  </label>;
}
export function Settings({sound,onSound,effects,setEffects,hud,setHud,onMusic,onLanguage,full,toggleFull}:SettingsProps&{full:boolean;toggleFull:()=>void}){
  const [tab,setTab]=useState(0),[music,setMusic]=useState(readMusic),[saved,setSaved]=useState(true);
  const [prefs,setPrefs]=useState(options);
  function update(change:OptionsChange){
    setSaved(saveOptions(change));
    setPrefs(options);
    onLanguage(options.language);
  }
  const tabs=[tr('画质','畫質','Graphics','画質'),tr('声音','聲音','Audio','サウンド'),tr('按键','按鍵','Controls','キー設定'),
    tr('语言','語言','Language','言語'),tr('鸣谢','鳴謝','Credits','謝辞')];
  const quality=[tr('流畅','流暢','Fast','軽量'),tr('均衡','均衡','Balanced','標準'),tr('高画质','高畫質','High','高画質')];
  const low=tr('精简','精簡','Low','軽量');
  const details=[low,tr('完整','完整','Full','フル')];
  const levels=[low,tr('标准','標準','Medium','標準'),tr('丰富','豐富','High','高')];
  function graphic<T extends string>(name:string,values:readonly T[],labels:string[],chosen:T,apply:(value:T)=>void,hint?:string){
    return <div className="bay-setting prefs-render" role="group" aria-label={name}>
      <strong>{name}</strong>
      <div>{values.map((v,i)=><button key={v} aria-pressed={chosen===v} onClick={()=>apply(v)}>
        {chosen===v&&<Check size={15} aria-hidden/>}{labels[i]}</button>)}</div>
      {hint&&<p>{hint}</p>}
    </div>;
  }
  const names=actionNames();
  return <>
    <nav className="prefs-tabs">{tabs.map((label,i)=>{
      const Icon=tabIcons[i];
      return <button key={i} aria-pressed={tab===i} onClick={()=>setTab(i)}><Icon size={17} aria-hidden/>{label}</button>;
    })}</nav>
    <section className="prefs-body" key={tab} aria-label={tabs[tab]}>
      {tab===0&&<>
        {graphic(tr('比赛画质','比賽畫質','Match quality','試合画質'),graphics,quality,prefs.quality,q=>update({quality:q}))}
        {graphic(tr('机器人细节','機器人細節','Robot detail','ロボットの精細度'),robotDetails,details,prefs.robotDetail,v=>update({robotDetail:v}),
          tr('精简会减少内部零件和线束，保留机械动作与装甲灯。','精簡會減少內部零件與線束，保留機械動作及裝甲燈。',
            'Low hides internal parts and wiring. Moving mechanisms and armor lights stay visible.',
            '軽量では内部部品と配線を減らします。機構の動きと装甲ランプは維持します。'))}
        {graphic(tr('战斗特效','戰鬥特效','Combat effects','戦闘エフェクト'),effectLevels,levels,prefs.effects,v=>update({effects:v}),
          tr('精简会减少烟尘、火花和动态光，保留弹道与命中提示。','精簡會減少煙塵、火花和動態光，保留彈道與命中提示。',
            'Low reduces smoke, sparks and lighting. Tracers and hit indicators stay visible.',
            '軽量では煙、火花、動的な光を減らします。弾道と命中表示は維持します。'))}
        {graphic(tr('第一视角运动模糊','第一視角動態模糊','First-person motion blur','一人称視点のモーションブラー'),motionLevels,
          [tr('关闭','關閉','Off','オフ'),tr('轻微','輕微','Light','弱'),levels[1]],prefs.motionBlur,v=>update({motionBlur:v}))}
        <div className="bay-setting prefs-render prefs-mechanisms">
          <strong id="mechanism-label">{tr('开启物理模拟','開啟物理模擬','Enable physics simulation','物理シミュレーションを有効化')}</strong>
          <button type="button" role="switch" aria-labelledby="mechanism-label" aria-describedby="mechanism-warning"
            aria-checked={prefs.detailedMechanisms} onClick={()=>update({detailedMechanisms:!prefs.detailedMechanisms})}>
            {prefs.detailedMechanisms?tr('已开启','已開啟','On','オン'):tr('已关闭','已關閉','Off','オフ')}<i aria-hidden/>
          </button>
          <p id="mechanism-warning"><b>{tr('物理模拟非常不稳定','物理模擬非常不穩定','Physics simulation is very unstable','物理シミュレーションは非常に不安定です')}</b>
            {tr('。仅控制精细机构仿真。关闭后保留底盘、外部碰撞和命中判定。联机由房主决定。','。僅控制精細機構模擬。關閉後保留底盤、外部碰撞及命中判定。連線由房主決定。',
              '. Only detailed mechanisms are optional. Chassis, external collisions and hit detection stay active. The host decides in multiplayer.',
              '。詳細な機構のみが対象です。オフでも車体、外部衝突、命中判定は有効です。対戦時はホストが設定します。')}</p>
        </div>
        <p>{tr('以上设置在下场比赛生效。','以上設定於下一場比賽生效。','These settings apply from the next match.','上記の設定は次の試合から反映されます。')}</p>
        {(touch||document.fullscreenEnabled)&&<div className="bay-setting"><strong>{tr('显示模式','顯示模式','Display','表示')}</strong>
          {!document.fullscreenEnabled?<span>全屏 · 系统控制</span>:
          <button onClick={toggleFull}>{full?<Minimize2 size={17}/>:<Maximize2 size={17}/>}{full?tr('退出全屏','退出全螢幕','Exit fullscreen','全画面解除'):tr('进入全屏','進入全螢幕','Fullscreen','全画面')}</button>}</div>}
        <div className="bay-setting"><strong>{tr('界面大小','介面大小','UI size','UI サイズ')}</strong>
          <div>{[.85,1,1.1].map((size,i)=><button key={size} aria-pressed={hud===size} onClick={()=>setHud(size)}>
            {hud===size&&<Check size={15}/>}{[tr('紧凑','精簡','Small','小'),tr('标准','標準','Normal','中'),tr('大','大','Large','大')][i]}</button>)}</div></div>
        <p>{tr('界面大小同时调整菜单、联机房间和驾驶仪表。','介面大小同時調整選單、連線房間與駕駛儀表。','UI size applies to menus, multiplayer rooms and the driving HUD.','メニュー、対戦ルーム、操縦画面の計器をまとめて調整します。')}</p>
      </>}
      {tab===1&&<>
        <div className="bay-setting"><strong>{tr('游戏声音','遊戲聲音','Game audio','ゲーム音声')}</strong>
          <button data-sound="none" aria-pressed={sound} onClick={onSound}>{sound?<Volume2 size={17}/>:<VolumeX size={17}/>}{sound?tr('已开启','已開啟','On','オン'):tr('已关闭','已關閉','Off','オフ')}</button></div>
        <Volume name={tr('音乐音量','音樂音量','Music','音楽')} value={music} change={v=>{setMusic(v);onMusic(v);}} disabled={!sound}/>
        <Volume name={tr('音效音量','音效音量','Effects','効果音')} value={effects} change={setEffects} disabled={!sound}/>
      </>}
      {tab===2&&<>
        <p>{tr('驾驶键位 · 选择已用按键会交换两个动作。','駕駛按鍵 · 選擇已用按鍵會交換兩個動作。','Driving controls · Choosing a key in use swaps the two actions.','操縦キー · 使用中のキーを選ぶと割り当てが入れ替わります。')}</p>
        <div className="prefs-keys">{actions.map(a=><label key={a}>{names[a]}
          <select value={prefs.keys[a]} onChange={e=>update(latest=>({keys:assign(latest.keys,a,e.currentTarget.value)}))}>
            {choices.map(code=><option key={code} value={code}>{codeLabel(code)}</option>)}
          </select></label>)}</div>
        <button onClick={()=>update({keys:defaults})}>{tr('恢复默认键位','還原預設按鍵','Reset controls','初期設定に戻す')}</button>
      </>}
      {tab===3&&<div className="prefs-languages">{(Object.keys(languages) as Language[]).map(lang=>
        <button key={lang} lang={lang} aria-pressed={prefs.language===lang} onClick={()=>update({language:lang})}>
          {prefs.language===lang&&<Check size={16}/>}{languages[lang]}</button>)}</div>}
      {tab===4&&<div className="prefs-credits">
        <h3>ARENA-1</h3>
        <p>{tr('感谢 RM-Arena 团队和每一位贡献者。','感謝 RM-Arena 團隊和每一位貢獻者。',
          'Thank you to the RM-Arena team and all contributors.','RM-Arena チームと貢献者の皆さんに感謝します。')}</p>
        <p>{tr(
          '开发 ARTINX-Soul 时，我们借鉴了你们的仿真设计思路和软件架构。',
          '開發 ARTINX-Soul 時，我們借鑑了你們的模擬設計思路和軟體架構。',
          'Your approach to simulation and your software architecture helped shape ARTINX-Soul.',
          'ARTINX-Soul の開発にあたり、シミュレーションの設計思想とソフトウェアアーキテクチャを参考にしました。'
        )}</p>
      </div>}
      {!saved&&<p role="alert">{tr('当前设置仅本次有效','目前設定僅本次有效','Settings apply to this session only','設定は今回のみ有効です')}</p>}
    </section>
  </>;
}
