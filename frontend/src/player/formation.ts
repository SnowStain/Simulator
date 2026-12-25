import {ROLE_NAMES,type RobotHardware,type RobotSkin,type Role,type TeamId,type TeamLineup} from '../types';
import type {Formation} from './transport';

export type Rules={label:string;roles:Record<string,Role>;slots:number[];legal_models:number[];default_lineup:TeamLineup};
export type Hardware={models:Record<string,RobotHardware>;default_season:'2027';seasons:Record<'2027',Rules>;builtin_skins?:RobotSkin[]};
export type Catalog=Hardware&{skins:RobotSkin[];duration:number;version:string;engine:string;simulation_hz:number};
export type Squad={lineup:TeamLineup;skins:Record<string,string>;focus:number;seat:number};
export type Plan={season:'2027';team:TeamId;squads:Record<'2027',Squad>};

export const DOGLEG='/assets/rm27/robot-2771-spec2027.glb';
// This is also applied to a server that is still finishing an older live game.
// All filtering stays in the player catalogue. The strategy catalogue is untouched.
export function playerHardware(hardware:Hardware):Hardware{
  const heavy=hardware.builtin_skins?.find(s=>s.base_model===2711&&s.id==='heavy-concept');
  if(!heavy)throw new Error('缺少六轴快换重装内置外观');
  const models=Object.fromEntries(Object.entries(hardware.models).filter(([,m])=>
    m.role==='infantry'?m.slot===305||m.slot===2733:m.role==='sentry'?m.slot===2771:m.role!=='heavy'||m.slot===heavy.base_model));
  const base=models[heavy.base_model];
  if(!base)throw new Error('缺少六轴快换重装机体');
  models[heavy.base_model]={...base,name:heavy.name,asset:heavy.asset};
  if(models[2771])models[2771]={...models[2771],name:'狗腿哨兵',focus:'平衡小头、双侧四连杆、双 MID360',asset:DOGLEG};
  const season=(id:'2027')=>{
    const rules=hardware.seasons[id];
    const default_lineup={...rules.default_lineup};
    for(const slot of rules.slots)if(rules.roles[slot]==='sentry')default_lineup[slot]=2771;
    return {...rules,default_lineup,legal_models:rules.legal_models.filter(model=>!!models[model])};
  };
  return {...hardware,models,seasons:{'2027':season('2027')}};
}

export function modelsFor(hardware:Hardware,season:'2027',slot:number){
  const rules=hardware.seasons[season];
  return rules.legal_models.map(id=>hardware.models[id]).filter(model=>model.role===rules.roles[slot]);
}

export function newPlan(hardware:Hardware):Plan{
  function squad(season:'2027'):Squad{
    const rules=hardware.seasons[season],lineup={...rules.default_lineup};
    const seat=rules.slots.find(slot=>rules.roles[slot]==='sentry')??rules.slots.find(slot=>rules.roles[slot]==='infantry')!;
    const balance=hardware.builtin_skins?.find(s=>s.base_model===305&&s.id==='balance');
    const skins:Record<string,string>=balance?{305:balance.id}:{};
    if(rules.legal_models.includes(2711))skins[2711]='heavy-concept';
    return {lineup,skins,focus:rules.slots[0],seat};
  }
  return {season:hardware.default_season,team:'red',squads:{'2027':squad('2027')}};
}

export function savedPlan(catalog:Catalog):Plan{
  const defaults=newPlan(catalog);
  try{
    const value=localStorage.getItem('arena.player.plan.v2')??localStorage.getItem('arena.player.plan.v1');
    if(!value)return defaults;
    const saved:Plan=JSON.parse(value);
    if(!['red','blue'].includes(saved.team))return defaults;
    // Older local plans stored both seasons. Keep the 2027 squad and discard the old selector.
    const season='2027';
    const rules=catalog.seasons[season],squad=saved.squads[season];
    if(!rules.slots.includes(squad.seat)||rules.roles[squad.seat]==='aerial'||!rules.slots.includes(squad.focus))return defaults;
    const lineup={...rules.default_lineup};
    if(!localStorage.getItem('arena.player.plan.v2')&&defaults.squads[season].skins[305]&&!squad.skins[305])
      squad.skins[305]=defaults.squads[season].skins[305];
    for(const slot of rules.slots){
      if(modelsFor(catalog,season,slot).some(model=>model.slot===squad.lineup[slot]))lineup[slot]=squad.lineup[slot];
    }
    squad.lineup=lineup;
    squad.skins=Object.fromEntries(catalog.skins.filter(skin=>skin.base_model!==2771&&rules.legal_models.includes(skin.base_model)&&squad.skins[skin.base_model]===skin.id).map(skin=>[skin.base_model,skin.id]));
    if(rules.legal_models.includes(2711))squad.skins[2711]='heavy-concept';
    return {season,team:saved.team,squads:{'2027':squad}};
  }catch{return defaults;}
}

export function formation(plan:Plan,catalog:Catalog):Formation{
  const {season,team}=plan,{lineup,seat,skins}=plan.squads[season];
  const selected:Record<string,string>={};
  for(const model of Object.values(lineup)){
    const skin=catalog.skins.find(item=>item.base_model===model&&item.id===skins[model]);
    if(skin)selected[model]=skin.id;
  }
  // Both teams use the same six-axis module. Keep other personal skins local.
  const opponent:Record<string,string>={};
  if(Object.values(lineup).includes(2711))selected[2711]=opponent[2711]='heavy-concept';
  if(Object.values(lineup).includes(2771)&&catalog.builtin_skins?.some(s=>s.base_model===2771&&s.id==='dogleg'))
    selected[2771]=opponent[2771]='dogleg';
  return {season,team,lineup,slot:seat,red_skins:team==='red'?selected:opponent,blue_skins:team==='blue'?selected:opponent};
}

export function roleTitle(model:RobotHardware){
  if(model.role==='heavy')return '重装';
  if(model.role==='aerial')return model.drone_count?'无人机库':'无人机';
  return ROLE_NAMES[model.role];
}

export const teamTitle=(team:TeamId)=>team==='red'?'红方':'蓝方';
export const shortName=(model:RobotHardware)=>model.name.split(' ').slice(1).join(' ')||model.name;
export const clock=(seconds:number)=>[Math.floor(seconds/60),Math.floor(seconds%60)].map(n=>String(n).padStart(2,'0')).join(':');
