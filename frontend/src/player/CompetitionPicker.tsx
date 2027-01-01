import {gameUrl} from '../mobile/device';
import {shortName} from './lineupNames';
import {MenuHeading} from './MenuBar';
import {useLayoutEffect,useRef} from 'react';
import {ArrowRight} from 'lucide-react';
import {RMUL_MAP,SEASON_MAPS} from '../types';
import {tr} from './options';
import type {Catalog,Plan} from './formation';

// Phone and desktop share media from /assets/. Only code is served from /phone/assets/.
const competitions=[
  {map:SEASON_MAPS['2027'],code:'RMUC',view:gameUrl('/assets/rmucWatch.jpg'),size:'5V5',title:()=>tr('超级对抗赛','超級對抗賽','University Championship','大学対抗戦')},
  {map:RMUL_MAP,code:'RMUL',view:gameUrl('/assets/rmulWatch.jpg'),size:'3V3',title:()=>tr('高校联盟赛','高校聯盟賽','University League','大学リーグ戦')},
];

function DriverPreview({plan,catalog}:{plan:Plan;catalog:Catalog}){
  const squad=plan.squads[plan.season][plan.team];
  const model=catalog.models[squad.lineup[squad.seat]];
  return <span className="competition-driver" title={model.name}>
    <small>{tr('驾驶位','駕駛位','Seat','操縦席')} {squad.seat}　{shortName(model)}</small>
  </span>;
}

export function CompetitionMenu({league,catalog,standard,leaguePlan,close,choose}:{
  league:boolean;catalog:Catalog;standard?:Plan;leaguePlan?:Plan;close:()=>void;choose:(league:boolean)=>void;
}){
  const dialog=useRef<HTMLDialogElement>(null),initial=useRef<HTMLButtonElement>(null);
  useLayoutEffect(()=>{
    const el=dialog.current!;
    el.showModal();
    initial.current?.focus();
    return()=>el.close();
  },[]);
  function dismiss(){
    dialog.current!.close();
    close();
  }
  return <dialog className="bay-dialog" ref={dialog} aria-labelledby="competition-title"
    onCancel={event=>{event.preventDefault();dismiss();}} onClick={event=>{if(event.target===dialog.current)dismiss();}}>
    <div>
      <MenuHeading id="competition-title" category="ROBOMASTER 2027" home={dismiss}
        title={tr('选择比赛模式','選擇比賽模式','Choose a mode','試合形式を選択')}/>
      <div className="competition-options" onKeyDown={event=>{
        if(event.repeat&&event.key==='Enter')event.preventDefault();
        const first=event.key==='ArrowLeft'||event.key==='ArrowUp';
        if(!first&&event.key!=='ArrowRight'&&event.key!=='ArrowDown')return;
        event.preventDefault();
        event.currentTarget.querySelectorAll('button')[first?0:1].focus();
      }}>
        {competitions.map(({map,code,size,title,view})=>{
          const plan=map===RMUL_MAP?leaguePlan:standard;
          return <button key={map} ref={league===(map===RMUL_MAP)?initial:undefined} data-sound="confirm"
            aria-label={code+' · '+size} aria-describedby={map} onClick={()=>choose(map===RMUL_MAP)}>
            <span className="competition-label">
              <strong>{size}</strong>
              <span><b>{code}</b><span id={map}>{title()}</span></span>
              <ArrowRight size={22}/>
            </span>
            <span className="competition-view"><img src={view} alt="" draggable={false} width={1152} height={648}/></span>
            {plan&&<DriverPreview plan={plan} catalog={catalog}/>}
          </button>;
        })}
      </div>
    </div>
  </dialog>;
}

export function CompetitionPicker({league,disabled,onChange}:{league:boolean;disabled:boolean;onChange:(league:boolean)=>void}){
  return <select className="competition-picker" aria-label={tr('比赛模式','比賽模式','Competition','試合形式')}
    disabled={disabled} value={league?RMUL_MAP:SEASON_MAPS['2027']} onChange={event=>onChange(event.target.value===RMUL_MAP)}>
    {competitions.map(({map,code,size})=><option key={map} value={map}>{code} · {size}</option>)}
  </select>;
}
