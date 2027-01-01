import {equipped,useGarage} from './garage';
import type {Rig} from './privateRig';
import {rigLabel,shortName,stripName} from './lineupNames';
import {useEffect,useRef,useState,type PointerEvent} from 'react';
import {Check,ChevronDown,ChevronLeft,ChevronRight,Layers} from 'lucide-react';
import {robotImage} from '../thumbnails';
import type {RobotHardware,TeamId} from '../types';
import {roleTitle,type Catalog,type Squad} from './formation';
import {tr} from './options';
import {lineupPortrait} from './lineupPortrait';

type Portrait={matrix?:boolean;asset:string;team:TeamId;slot:number};
export function UnitArt(props:Portrait){
  const {asset,team,slot}=props;
  const portrait=lineupPortrait(team,slot,asset,props.matrix);
  return <div className="bay-art" aria-hidden>
    {portrait?<i style={portrait}/>:<CustomArt key={asset} {...props}/>}
  </div>;
}

// Only a new model or a player-supplied appearance needs a live card render.
function CustomArt({matrix,asset,team,slot}:Portrait){
  const [src,setSrc]=useState<string>();
  useEffect(()=>{
    let current=true;
    robotImage(asset,team,'card',slot,matrix).then(url=>{if(current)setSrc(url);}).catch(()=>{});
    return()=>{current=false;};
  },[asset,team,slot,matrix]);
  return src?<img src={src} alt="" draggable={false}/>:null;
}

export function portraitAsset(catalog:Catalog,squad:Squad,item:RobotHardware){
  return catalog.skins.find(s=>s.base_model===item.slot&&s.id===squad.skins[item.slot])?.asset??item.asset;
}

type Choice={id:number;rig?:Rig};
const value=(v:Choice)=>v.rig?'private/'+v.rig.name:String(v.id);
export type BrowseProps={
  matrix?:boolean;
  preview?:Choice;setPreview:(model?:Choice)=>void;sound:(id:number)=>void;pending:boolean;
};
type Props=BrowseProps&{
  team:TeamId;slot:number;catalog:Catalog;squad:Squad;variants:RobotHardware[];
  choose:(id:number,rig?:Rig)=>void;stepSeat:(direction:number)=>void;
};
export function ModelStrip({matrix,team,slot,catalog,squad,variants,choose,stepSeat,preview,setPreview,sound,pending}:Props){
  const {stored}=useGarage();
  const choices:Choice[]=[...variants.map(m=>({id:m.slot})),...stored.filter(r=>variants.some(m=>m.slot===r.baseModel)).map(r=>({id:r.baseModel,rig:r}))];
  const current=squad.lineup[slot],selected=value({id:current,rig:equipped(catalog.seasons[catalog.default_season],team,slot,current)});
  const index=choices.findIndex(v=>value(v)===selected);
  const model=catalog.models[current],command=model.role==='aerial',count=choices.length;
  const selectedButton=useRef<HTMLButtonElement>(null);
  useEffect(()=>{selectedButton.current?.scrollIntoView({block:'nearest',inline:'nearest'});},[selected,count]);
  const label=command?tr('无人机库','無人機庫','Hangar','格納庫'):tr('可选型号','可選型號','Models','機種');
  const caption=(item:RobotHardware)=>item.name+(command?' · '+item.drone_count+tr(' 架',' 架',' UAVs',' 機'):'');
  const choiceLabel=(v:Choice)=>v.rig?'私人 · '+rigLabel(v.rig):shortName(catalog.models[v.id]);
  const title=(v:Choice)=>v.rig?'私人 · '+v.rig.name:caption(catalog.models[v.id]);
  const next=(step:number)=>choices[((index+step)%count+count)%count];
  const hoverTimer=useRef<number>(undefined);
  const swipe=useRef<{x:number;id:number;step:number;width:number}>(undefined);
  const moved=useRef(false);
  function clear(){
    clearTimeout(hoverTimer.current);
    setPreview(undefined);
  }
  function select(v:Choice,play=false){
    clear();
    if(pending||selected===value(v))return;
    if(play)sound(v.id);
    choose(v.id,v.rig);
  }
  useEffect(()=>{
    if(pending)clear();
    window.addEventListener('blur',clear);
    return()=>{clearTimeout(hoverTimer.current);window.removeEventListener('blur',clear);};
  },[pending]);
  useEffect(()=>{
    if(pending)return;
    const key=(e:KeyboardEvent)=>{
      if(e.altKey||e.metaKey||e.ctrlKey||e.shiftKey||e.isComposing||e.defaultPrevented||
         (e.target instanceof Element&&e.target.closest('select,input,textarea,[contenteditable]')))return;
      const horizontal=e.key==='ArrowLeft'||e.key==='ArrowRight';
      if(!horizontal&&e.key!=='ArrowUp'&&e.key!=='ArrowDown')return;
      e.preventDefault();
      const step=e.key==='ArrowLeft'||e.key==='ArrowUp'?-1:1;
      if(horizontal){
        const id=next(step);
        select(id,e.isTrusted&&!e.repeat);
        if(e.target instanceof HTMLElement&&e.target.closest('.bay-models')){
          e.target.closest('.bay-models')?.querySelectorAll<HTMLButtonElement>('button')[choices.indexOf(id)]?.focus({preventScroll:true});
        }
      }else if(!e.repeat)stepSeat(step);
    };
    window.addEventListener('keydown',key);
    return()=>window.removeEventListener('keydown',key);
  });
  function hover(e:PointerEvent,id:Choice){
    if(pending||e.pointerType!=='mouse'||e.buttons!==0||swipe.current)return;
    moved.current=false;
    clearTimeout(hoverTimer.current);
    if(value(id)===selected){clear();return;}
    hoverTimer.current=window.setTimeout(()=>setPreview(id),110);
  }
  function down(e:PointerEvent<HTMLDivElement>){
    if(!e.isPrimary||e.button!==0||pending)return;
    moved.current=false;
    swipe.current={x:e.clientX,id:e.pointerId,step:0,width:e.currentTarget.scrollWidth/count};
  }
  function move(e:PointerEvent<HTMLDivElement>){
    const drag=swipe.current;
    if(!drag||drag.id!==e.pointerId)return;
    const distance=drag.x-e.clientX;
    if(!moved.current&&Math.abs(distance)<12)return;
    if(!moved.current){e.currentTarget.setPointerCapture(e.pointerId);clearTimeout(hoverTimer.current);}
    moved.current=true;
    const step=Math.abs(distance)<12?0:Math.sign(distance)*Math.max(1,Math.round(Math.abs(distance)/drag.width));
    if(step!==drag.step){drag.step=step;setPreview(step?next(step):undefined);}
  }
  return <>
    <div className="bay-index">
      <label title={label}>
        <Layers size={17}/>{label}<b>{String(index+1).padStart(2,'0')}</b> / {String(count).padStart(2,'0')}<ChevronDown size={15}/>
        <select data-model-picker="" aria-label={command?label:roleTitle(model)+tr('型号','型號',' model','の機種')}
          value={selected} onChange={e=>select(choices[e.target.selectedIndex])}>
          {choices.map(v=><option key={value(v)} value={value(v)}>{choiceLabel(v)}</option>)}
        </select>
      </label>
      <small>{tr('滚轮缩放　← → 换车','滾輪縮放　← → 換車','Wheel zoom · ← → models','ホイールで拡大縮小　← → 機種変更')}</small>
      <small>{tr('↑ ↓ 切换机位','↑ ↓ 切換機位','↑ ↓ for slots','↑ ↓ で機体切替')}</small>
    </div>
    <div className="bay-picker">
      <button aria-label={tr('上一型号','上一型號','Previous model','前の機種')} data-sound-model={next(-1).id} onClick={()=>select(next(-1))} disabled={count<2}><ChevronLeft/></button>
      <div className="bay-models" role="group" aria-label={tr('选择机体','選擇機體','Choose a model','機種選択')}
        onPointerDown={down} onPointerMove={move}
        onPointerUp={e=>{
          const drag=swipe.current;
          if(drag?.id!==e.pointerId)return;
          swipe.current=undefined;
          if(moved.current)select(next(drag.step),e.isTrusted);
        }}
        onPointerCancel={()=>{swipe.current=undefined;clear();}}
        onPointerLeave={()=>{if(!swipe.current||!moved.current){swipe.current=undefined;clear();}}}
        onClickCapture={e=>{if(moved.current&&e.detail){e.preventDefault();e.stopPropagation();}}}>
        {choices.map((v,i)=>{
          const item=catalog.models[v.id];
          return <button key={value(v)} ref={index===i?selectedButton:null} data-model={v.rig?undefined:v.id} data-private={v.rig?.name} data-sound-model={v.id}
            aria-label={title(v)} title={title(v)} aria-pressed={index===i} data-preview={!!preview&&value(preview)===value(v)}
            onPointerEnter={e=>hover(e,v)} onClick={()=>select(v)}>
            {v.rig?<b>私人</b>:<UnitArt matrix={matrix&&!command} asset={portraitAsset(catalog,squad,item)} team={team} slot={slot}/>}
            <span>{v.rig?rigLabel(v.rig):stripName(item)}</span>
            {index===i&&<Check size={15} strokeWidth={3} aria-hidden/>}
          </button>;
        })}
      </div>
      <button aria-label={tr('下一型号','下一型號','Next model','次の機種')} data-sound-model={next(1).id} onClick={()=>select(next(1))} disabled={count<2}><ChevronRight/></button>
    </div>
  </>;
}
