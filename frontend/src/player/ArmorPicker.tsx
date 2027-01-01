import type {ArmorStyle} from '../types';
import './armorPicker.css';
import {tr} from './options';
import {HomeButton} from './MenuBar';

export function ArmorPicker({value,disabled,onChange,room=false}:{
  value:ArmorStyle;disabled:boolean;onChange:(style:ArmorStyle)=>void;room?:boolean;
}){
  const matrix=value==='matrix';
  const label=tr('新装甲板','新裝甲板','Matrix armor','新型装甲板');
  const current=matrix?label:tr('老装甲板','舊裝甲板','Classic armor','旧型装甲板');
  return <button type="button" role="switch" className="armor-picker" aria-label={label} aria-checked={matrix}
    title={room?tr('房主为全场统一选择装甲板','房主為全場統一選擇裝甲板','The host selects armor for both teams','ホストが全機の装甲板を選択'):current}
    disabled={disabled} onClick={()=>onChange(matrix?'classic':'matrix')}>
    <i aria-hidden="true"/>{current}
  </button>;
}

export function ArmorNavigation({home,...props}:Parameters<typeof ArmorPicker>[0]&{home:()=>void}){
  return <div className="armor-nav">
    <HomeButton onHome={home} busy={props.disabled}/>
    <ArmorPicker {...props}/>
  </div>;
}
