import {tr} from './options';
import {robotTeam} from './lineupNames';
import {BALANCE_CAD,BALANCE_THREE} from '../rmCad';
import {RMUL_MAP,ROLE_NAMES,competitionTitle,type Frame,type Robot,type RobotHardware,type RobotSkin,type Role,type TeamId,type TeamLineup} from '../types';
import playerModels from '../../../config/player_models_2027.json';
import type {ControlMode,Formation} from './transport';

export type Rules={map?:string;label:string;roles:Record<string,Role>;slots:number[];legal_models:number[];default_lineup:TeamLineup};
export type Hardware={models:Record<string,RobotHardware>;default_season:'2027';seasons:Record<'2027',Rules>;builtin_skins?:RobotSkin[]};
export type Catalog=Hardware&{skins:RobotSkin[];duration:number;version:string;engine:string;simulation_hz:number};
export type Squad={sentryMode?:'automatic'|'semi_automatic';lineup:TeamLineup;skins:Record<string,string>;focus:number;seat:number;modes:Record<string,ControlMode>};
export type Plan={season:'2027';team:TeamId;squads:Record<'2027',Record<TeamId,Squad>>};

export const DOGLEG='/assets/rm27/robot-2771-spec2027.glb';
export const THREE_GIMBAL='dogleg-three';
export const DOGLEG_THREE='/assets/rm27/robot-2771-three.glb';
export const gimbals:Record<number,{two:string;three:string;base:string;alternate:string}>={
  305:{two:'balance',three:'balance-three',base:BALANCE_CAD,alternate:BALANCE_THREE},
  2771:{two:'dogleg',three:THREE_GIMBAL,base:DOGLEG,alternate:DOGLEG_THREE},
};
const identities:Record<string,{name:string;focus:string}>=playerModels;

// Live games, highlights and old player replays use the same presentation
// while the original numeric hardware and recording stay untouched.
export function applyPlayerModels(frame:Frame){
  if(frame.season!=='2027')return;
  for(const r of frame.robots){
    const info=identities[r.model_slot??r.slot];
    if(info){r.design_name=info.name;r.design_focus=info.focus;}
    const heads=gimbals[r.model_slot??r.slot];
    if(heads){
      const three=r.friction_wheels===3||r.model_asset===heads.alternate;
      r.model_asset=three?heads.alternate:heads.base;
      if(three)r.design_name=info.name+' · 三摩擦';
    }
  }
}
// This is also applied to a server that is still finishing an older live game.
// All filtering stays in the player catalogue. The strategy catalogue is untouched.
export function playerHardware(hardware:Hardware):Hardware{
  const heavy=hardware.builtin_skins?.find(s=>s.base_model===2711&&s.id==='heavy-concept');
  const dual=hardware.builtin_skins?.find(s=>s.base_model===2712&&s.id==='heavy-dual');
  if(!heavy)throw new Error('缺少六轴快换重装内置外观');
  const models=Object.fromEntries(Object.entries(hardware.models).filter(([,m])=>
    identities[m.slot]&&(m.role!=='heavy'||m.slot===heavy.base_model||m.slot===dual?.base_model)));
  const base=models[heavy.base_model];
  if(!base)throw new Error('缺少六轴快换重装机体');
  models[heavy.base_model]={...base,asset:heavy.asset};
  if(dual&&models[2712])models[2712]={...models[2712],asset:dual.asset};
  if(models[2771])models[2771]={...models[2771],asset:DOGLEG};
  if(models[305])models[305]={...models[305],asset:BALANCE_CAD};
  for(const [id,model] of Object.entries(models))models[id]={...model,...identities[id]};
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

// RMUL 2027 table 3-1. Keep a distinct saved squad so choosing the league
// cannot rewrite a five-robot lineup or its saved driving seat.
export function leagueCatalog(catalog:Catalog):Catalog{
  const rules=catalog.seasons['2027'],slots=[1,3,7];
  const select=<T,>(data:Record<string,T>)=>Object.fromEntries(slots.map(n=>[n,data[n]]));
  return {...catalog,duration:300,seasons:{'2027':{...rules,map:RMUL_MAP,label:competitionTitle('2027',RMUL_MAP),
    slots,roles:select(rules.roles),default_lineup:select(rules.default_lineup),
    legal_models:rules.legal_models.filter(id=>slots.some(n=>catalog.models[id].role===rules.roles[n]))}}};
}
export const canPilot=(rules:Rules,slot:number)=>rules.slots.includes(slot);

export function newPlan(hardware:Hardware):Plan{
  function squad(season:'2027'):Squad{
    const rules=hardware.seasons[season],lineup={...rules.default_lineup};
    const seat=rules.slots.find(slot=>rules.map!==RMUL_MAP&&rules.roles[slot]==='sentry')??rules.slots.find(slot=>rules.roles[slot]==='infantry')!;
    const balance=hardware.builtin_skins?.find(s=>s.base_model===305&&s.id==='balance');
    const skins:Record<string,string>=balance?{305:balance.id}:{};
    if(rules.legal_models.includes(2711))skins[2711]='heavy-concept';
    if(rules.legal_models.includes(2712))skins[2712]='heavy-dual';
    const modes=Object.fromEntries(rules.slots.map(slot=>[slot,'ai' as const]));
    return {lineup,skins,focus:rules.slots[0],seat,modes};
  }
  return {season:hardware.default_season,team:'red',squads:{'2027':{red:squad('2027'),blue:squad('2027')}}};
}

export const PLAN_KEY='soul.player.plan.v3';
export const planKey=(plan:Plan,catalog:Catalog)=>catalog.seasons[plan.season].map===RMUL_MAP?'soul.player.rmul2027.plan.v1':PLAN_KEY;
export const sides:TeamId[]=['red','blue'];
export const modes:ControlMode[]=['ai','idle','off'];
export function playerSeat(rules:Rules,squad:Squad){
  const canDrive=(slot:number)=>canPilot(rules,slot)&&squad.modes[slot]!=='off';
  return canDrive(squad.seat)?squad.seat:rules.slots.find(canDrive);
}

export function savedPlan(catalog:Catalog):Plan{
  const plan=newPlan(catalog),season=plan.season,rules=catalog.seasons[season];
  try{
    const league=rules.map===RMUL_MAP;
    const current=localStorage.getItem(planKey(plan,catalog));
    if(league&&!current)return plan;
    const v2=localStorage.getItem('soul.player.plan.v2');
    const value=current??v2??localStorage.getItem('soul.player.plan.v1');
    if(!value)return plan;
    const saved=JSON.parse(value);
    if(!sides.includes(saved.team))return plan;
    plan.team=saved.team;
    for(const team of sides){
      const old=saved.squads[season];
      const source:Squad=current?old[team]:old;
      const squad=plan.squads[season][team];
      if(rules.slots.includes(source.focus))squad.focus=source.focus;
      if(canPilot(rules,source.seat))squad.seat=source.seat;
      if(source.sentryMode==='semi_automatic')squad.sentryMode=source.sentryMode;
      for(const slot of rules.slots){
        if(modelsFor(catalog,season,slot).some(model=>model.slot===source.lineup[slot]))squad.lineup[slot]=source.lineup[slot];
        if(current&&modes.includes(source.modes[slot]))squad.modes[slot]=source.modes[slot];
      }
      if(league){
        if(squad.modes[7]==='idle')squad.modes[7]='ai';
        if(rules.slots.filter(slot=>squad.modes[slot]!=='off').length<2)for(const slot of rules.slots)squad.modes[slot]='ai';
      }
      if(team===plan.team||rules.slots.every(slot=>squad.modes[slot]==='off')){
        if(squad.modes[squad.seat]==='off')squad.modes[squad.seat]='ai';
      }
      if(current||team===plan.team){
        const skins=Object.fromEntries(catalog.skins.filter(skin=>(skin.base_model!==2771||skin.id===THREE_GIMBAL)&&rules.legal_models.includes(skin.base_model)&&source.skins[skin.base_model]===skin.id).map(skin=>[skin.base_model,skin.id]));
        if(!current&&!v2&&squad.skins[305]&&!skins[305])skins[305]=squad.skins[305];
        if(rules.legal_models.includes(2711))skins[2711]='heavy-concept';
        if(rules.legal_models.includes(2712))skins[2712]='heavy-dual';
        squad.skins=skins;
      }
    }
    return plan;
  }catch{return newPlan(catalog);}
}

export function formation(plan:Plan,catalog:Catalog,spectate=false):Formation{
  const {season,team}=plan,teams=plan.squads[season],{lineup,seat}=teams[team];
  const opponent=team==='red'?'blue':'red';
  function skinsFor(side:TeamId){
    const squad=teams[side],selected:Record<string,string>={};
    for(const [slot,model] of Object.entries(squad.lineup)){
      if(squad.modes[slot]==='off')continue;
      const skin=catalog.skins.find(item=>item.base_model===model&&item.id===squad.skins[model]);
      if(skin)selected[model]=skin.id;
      if(model===2711)selected[model]='heavy-concept';
      if(model===2712)selected[model]='heavy-dual';
      const heads=gimbals[model];
      if(heads)selected[model]=skin?.id===heads.three?heads.three:heads.two;
    }
    return selected;
  }
  const modes={red:{...teams.red.modes},blue:{...teams.blue.modes}};
  if(spectate){
    for(const side of sides)for(const slot of catalog.seasons[season].slots)if(modes[side][slot]!=='off')modes[side][slot]='ai';
  }else delete modes[team][seat];
  return {season,team,lineup,...(spectate?{spectate:true}:{}),...(catalog.seasons[season].map===RMUL_MAP?{map:RMUL_MAP}:{}),...(!spectate&&catalog.seasons[season].roles[seat]==='aerial'?{sentry_mode:teams[team].sentryMode??'automatic'}:{}),opponent_lineup:teams[opponent].lineup,slot:spectate&&modes[team][seat]==='off'?catalog.seasons[season].slots.find(id=>modes[team][id]!=='off')!:seat,modes,
    red_skins:skinsFor('red'),blue_skins:skinsFor('blue')};
}

export function roleTitle(model:Pick<RobotHardware,'role'>){
  switch(model.role){
    case 'aerial':return tr('指挥手','指揮手','Commander','指揮官');
    case 'hero':return tr('英雄','英雄','Hero','ヒーロー');
    case 'infantry':return tr('步兵','步兵','Infantry','歩兵');
    case 'heavy':return tr('重装','重裝','Heavy','重装');
    case 'sentry':return tr('哨兵','哨兵','Sentry','哨兵');
    case 'engineer':return tr('工程','工程','Engineer','工兵');
    case 'scout':return tr('侦察','偵察','Scout','偵察');
    default:return ROLE_NAMES[model.role];
  }
}

export const teamTitle=(team:TeamId)=>team==='red'?tr('红方','紅方','Red','赤'):tr('蓝方','藍方','Blue','青');
export const watchTarget=(r:Robot)=>teamTitle(r.team)+' '+r.slot+' 号 · '+(robotTeam(r)||roleTitle(r));
export {shortName} from './lineupNames';
export const clock=(seconds:number)=>[Math.floor(seconds/60),Math.floor(seconds%60)].map(n=>String(n).padStart(2,'0')).join(':');
