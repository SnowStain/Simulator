import {rigLabel,shortName} from './lineupNames';
import {tr} from './options';
import {GimbalPicker} from './GimbalPicker';
import {useEffect,useMemo,useRef,useState} from 'react';
import {ArrowUpRight,ChevronLeft,ChevronRight,LayoutGrid,X} from 'lucide-react';
import type {ArmorStyle,TeamId} from '../types';
import {PrivateStage} from './PrivateBay';
import {exportRig,useGarage,type StoredRig} from './garage';
import {buttonLabel,keyGroups,motionLabel} from './privateRig';
import {Hangar} from './Hangar';
import {prefetchModel,useGallerySwitch,type Selection} from './GallerySwitch';
import {roleTitle,type Catalog,type Squad} from './formation';
import {robotNotes} from './robotNotes';
import {lineupPortrait} from './lineupPortrait';
import {ArmorNavigation} from './ArmorPicker';
import './robotGallery.css';

export function RobotGallery({armorStyle,onArmorChange,catalog,squad,team,initial,initialSkin,initialRig,close,sound,drive,pending,error}:{
  armorStyle:ArmorStyle;onArmorChange:(style:ArmorStyle)=>void;
  initialSkin?:string;initialRig?:StoredRig;drive:(rig:StoredRig)=>void;pending:boolean;error:string;
  catalog:Catalog;squad:Squad;team:TeamId;initial:number;close:()=>void;
  sound:(id:number)=>void;
}){
  const matrix=armorStyle==='matrix';
  const rules=catalog.seasons[catalog.default_season];
  const ids=useMemo(()=>Array.from(new Set(rules.slots.flatMap(slot=>
    rules.legal_models.filter(id=>catalog.models[id].role===rules.roles[slot])))),[catalog,rules]);
  const {stored}=useGarage();
  const garage=stored.filter(r=>ids.includes(r.baseModel));
  const [variants,setVariants]=useState(initialSkin===undefined?squad.skins:{...squad.skins,[initial]:initialSkin});
  function resolve({id,skin}:Selection){
    const base=catalog.models[id],variant=catalog.builtin_skins?.find(s=>s.base_model===id&&s.id===skin);
    return variant?{...base,asset:variant.asset,focus:variant.id==='taurus-national'?'小 Yaw 微调枪口，大 Yaw 带动后置电脑仓跟进':base.focus}:base;
  }
  const {active,target,select,main,onDraw,failed,prepare,idle}=useGallerySwitch(
    {id:initialRig?.baseModel??initial,name:initialRig?.name,skin:initialRig?undefined:variants[initial]},resolve);
  const {id,name,skin}=active,rig=garage.find(r=>r.name===name);
  const model=useMemo(()=>resolve(active),[catalog,active]);
  const index=rig?garage.indexOf(rig):garage.length+ids.indexOf(id),count=garage.length+ids.length;
  function item(at:number):Selection{
    const pos=(at+count)%count,r=garage[pos];
    const n=r?.baseModel??ids[pos-garage.length];
    return {id:n,name:r?.name,skin:r?undefined:variants[n]};
  }
  function warm(next:Selection){
    if(!next.name)prefetchModel(resolve(next));
  }
  // Limit speculative parses to the two neighbours. The largest single GLB exceeds 24 MB.
  useEffect(()=>{
    if(!idle)return;
    const forward=setTimeout(()=>warm(item(index+1)),180);
    const back=setTimeout(()=>warm(item(index-1)),620);
    return ()=>{clearTimeout(forward);clearTimeout(back);};
  },[idle,index,count,variants,catalog]);
  const [,history,guide,source]=robotNotes[id];
  function displaySlot(n:number){
    return rules.slots.find(s=>squad.lineup[s]===n)??rules.slots.find(s=>rules.roles[s]===catalog.models[n].role)!;
  }
  const overview=useRef<HTMLDialogElement>(null);
  const [hintHost,setHintHost]=useState<HTMLDivElement|null>(null);
  const selected=useRef<HTMLButtonElement>(null);
  const hover=useRef<number>(undefined);
  const cancelHover=()=>window.clearTimeout(hover.current);
  useEffect(()=>cancelHover,[]);
  function anticipate(n:number){
    cancelHover();
    hover.current=window.setTimeout(()=>warm({id:n,skin:variants[n]}),100);
  }
  function browse(){
    overview.current?.showModal();
    selected.current?.focus({preventScroll:true});
    selected.current?.scrollIntoView({block:'nearest'});
  }
  function move(step:number){
    const cursor=target.name?garage.findIndex(r=>r.name===target.name):garage.length+ids.indexOf(target.id);
    const next=item((cursor<0?index:cursor)+step);
    select(next);
    sound(next.id);
  }
  useEffect(()=>{
    const handler=(e:KeyboardEvent)=>{
      if(e.defaultPrevented||e.altKey||e.metaKey||e.ctrlKey||e.target instanceof HTMLSelectElement||e.target instanceof HTMLInputElement)return;
      if(e.key==='ArrowRight'||e.key==='ArrowLeft'){e.preventDefault();move(e.key==='ArrowRight'?1:-1);}
    };
    window.addEventListener('keydown',handler);
    return()=>window.removeEventListener('keydown',handler);
  });
  const specs=model.drone??model;
  return <div className="bay atlas">
    <header className="menu-bar atlas-bar">
      <ArmorNavigation home={close} value={armorStyle} disabled={pending} onChange={onArmorChange}/>
      <h1>{tr('车库','車庫','Garage','ガレージ')}</h1>
      <button className="atlas-browse" aria-haspopup="dialog" onClick={browse}><LayoutGrid size={17}/>全部机体</button>
      <small>{rules.label}</small><b>{String(index+1).padStart(2,'0')} / {count}</b>
    </header>
    <dialog ref={overview} aria-label="全部机体" onKeyDown={e=>e.stopPropagation()}
      onClick={e=>{if(e.target===e.currentTarget)overview.current?.close();}}>
      <div className="atlas-grid-head">全部机体
        <button aria-label="关闭" onClick={()=>overview.current?.close()}><X size={20}/></button>
      </div>
      <nav aria-label="选择机体">
        {garage.map(r=><button key={r.name} ref={rig===r?selected:undefined} aria-pressed={rig===r} data-private={r.name}
          onClick={()=>{select({id:r.baseModel,name:r.name});overview.current?.close();}}>
          <small>私人 · {r.baseModel}</small><span title={r.name}>{rigLabel(r)}</span>
        </button>)}
        {ids.map(n=>{
          const m=catalog.models[n];
          const art=lineupPortrait(team,displaySlot(n),catalog.builtin_skins?.find(s=>s.base_model===n&&s.id===variants[n])?.asset??m.asset,matrix);
          return <button key={n} ref={!rig&&id===n?selected:undefined} aria-pressed={!rig&&id===n} data-sound-model={n}
            title={m.name} onPointerEnter={()=>anticipate(n)} onPointerLeave={cancelHover}
            onFocus={()=>anticipate(n)} onBlur={cancelHover}
            onClick={()=>{select({id:n,skin:variants[n]});overview.current?.close();}}>
            <small>{roleTitle(m)} · {n}</small><i aria-hidden style={art}/><span>{shortName(m)}</span>
          </button>;
        })}
      </nav>
    </dialog>
    <main ref={main} aria-busy={!idle}>
      {prepare}
      {rig?<div className="atlas-view">
        <PrivateStage team={team} matrixSlot={matrix?displaySlot(id):undefined} rig={rig} onDraw={onDraw}/>
        <button aria-label="上一台机体" onClick={()=>move(-1)}><ChevronLeft/></button>
        <button aria-label="下一台机体" onClick={()=>move(1)}><ChevronRight/></button>
      </div>:<Hangar matrix={matrix} wide gallery onDraw={onDraw} onFailure={failed} hintHost={hintHost} team={team} model={model} slot={displaySlot(id)} onInspect={()=>sound(id)}>
        <button aria-label="上一台机体" onClick={()=>move(-1)}><ChevronLeft/></button>
        <button aria-label="下一台机体" onClick={()=>move(1)}><ChevronRight/></button>
      </Hangar>}
    </main>
    <aside key={rig?'rig-'+rig.name:id}>
      {rig?<div>
        <h3>私人　/　{roleTitle(model)}</h3><h2 title={rig.name}>{rigLabel(rig)}</h2>
        <strong title={model.name}>基础机型 · {shortName(model)}</strong><p>驾驶、碰撞和图传沿用基础机型，四面装甲按导入位置判定。</p>
        <button className="rig-drive" disabled={pending} onClick={()=>drive(rig)}>{pending?'正在进入场地…':'试驾'}</button>
        {error&&<p role="alert">{error}</p>}
        <p>单机试驾，场内有一台静止对手。退出后返回车库。</p>
        <button className="rig-export" onClick={()=>exportRig(rig)}>导出 .soulrig</button>
        <p>在其他设备或端口开私人房时，可在机型列表中选择此文件。</p>
        <details><summary>动作与按键</summary>
        {rig.motions?.map(m=><p key={m.key}>{motionLabel(m.key)} · {m.name}</p>)}
        {keyGroups(rig).map((group,i)=>group.size>0&&<p key={i}>第 {i+1} 组　{[...group].map(([k,list])=>buttonLabel(k)+' → '+list.join(' + ')).join('　')}</p>)}
        <p>共 {rig.links.filter(l=>l.joint.kind!=='fixed').length} 个可动关节。可在主菜单「导入机体」打开机体继续编辑。</p>
        </details>
      </div>:<div className="atlas-profile">
        <div className="atlas-number">{id}<small>{roleTitle(model)}</small></div>
        <h2 title={model.name}>{shortName(model)}</h2>
        <div className="atlas-facts">
        <p>{model.focus}</p>
        {model.drone&&<small>单架无人机参数</small>}
        <dl>{[['质量',specs.mass_kg.toLocaleString('en-US',{minimumFractionDigits:2,maximumFractionDigits:2,useGrouping:false}),'kg'],['电量',specs.battery_wh,'Wh'],['参考速度',specs.speed_reference_mps,'m/s']].map(([name,n,unit])=>
          <div key={name}><dt>{name}</dt><dd>{n} <small>{unit}</small></dd></div>)}</dl>
        </div>
        <GimbalPicker catalog={catalog} id={id} skin={skin} choose={head=>{
          setVariants({...variants,[id]:head});
          select({id,skin:head});
        }}/>
        <details>
          <summary>机体档案</summary>
          <strong className="atlas-full-name">{model.name}</strong>
          <h3>模型看点</h3><p>{guide}</p>
          <small>动作仅作机构示意，实际表现以对局为准。</small>
          <h3>赛事背景</h3><p>{history}</p>
          <a href={source[1]} target="_blank" rel="noopener noreferrer">{source[0]} <ArrowUpRight size={14}/></a>
        </details>
        <div ref={setHintHost} className="atlas-hints"/>
      </div>}
    </aside>
  </div>;
}
