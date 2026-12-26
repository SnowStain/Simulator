import type {Frame,MatchEvent,Robot,Season,SentryMode,TeamId} from './types';
import {disengageWait,inSupply,postureWindow,remoteHealCostFor,reviveCostFor,type AmmoEconomy} from './pilotHud';

export type SentrySetup=Record<TeamId,{mode:SentryMode;manual:boolean}>;
export const defaultSentries:SentrySetup={
  red:{mode:'automatic',manual:false},blue:{mode:'automatic',manual:false},
};
export function sentryStartOptions(season:Season,sides:SentrySetup){
  if(season!=='2027')return {};
  return {
    sentry_modes:{red:sides.red.mode,blue:sides.blue.mode},
    sentry_manual_confirmation:{red:sides.red.manual,blue:sides.blue.manual},
  };
}
export const commandFee=(mode:SentryMode)=>mode==='automatic'?50:0;
export type SentryAction=
  |{marker:[number,number]}
  |{buy_ammo:{amount:number;remote:boolean}}
  |{remote_heal:true}
  |{confirm_revive:true}
  |{revive:true}
  |{posture:NonNullable<Robot['posture']>;posture_enhanced:boolean};
export type SentryOrder={match_id:string;team:TeamId;slot:number;request_id:string;action:SentryAction};
export type SentryReply={ok:true;queued:boolean;request_id:string;result:MatchEvent|null};

export function makeOrder(matchId:string,robot:Robot,action:SentryAction):SentryOrder{
  // getRandomValues is available even in an HTTP preview served over a LAN.
  const request_id=crypto.getRandomValues(new Uint32Array(4)).join('-');
  return {match_id:matchId,team:robot.team,slot:robot.slot,request_id,action};
}

export type FleetOrder=Omit<SentryOrder,'action'>&{action:
  {drone_mode:NonNullable<Robot['drone_mode']>}|{drone_order:{index:number;mode:NonNullable<Robot['drone_mode']>}}};
export type CommandEnvelope=import('./player/transport').DriverConnection['commandEnvelope'];
export async function postOrder(order:SentryOrder|FleetOrder|{match_id:string;team:TeamId;slot:8;request_id:string;action:import('./dartScene').DartAction},envelope?:CommandEnvelope){
  const response=await fetch('/api/commander',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({...order,...envelope?.()})});
  const data=await response.json();
  if(!response.ok){
    if(response.status>=500)throw new Error('未收到回执');
    return {error:typeof data.detail==='string'?data.detail:'指挥请求未通过校验。'};
  }
  const reply=data as SentryReply;
  if(reply.request_id!==order.request_id||!reply.ok||(!reply.queued&&reply.result?.request_id!==order.request_id))throw new Error('回执不符');
  return {result:reply.result};
}

// All figures are a preview. The receipt carries the settled cost at the rule tick.
export function quoteOrder(frame:Frame,robot:Robot,mode:SentryMode,action:SentryAction,prices:AmmoEconomy['ammo']['17mm']){
  const team=frame.teams[robot.team],fee=commandFee(mode);
  let cost=0,reason='';
  if('buy_ammo' in action){
    const {remote,amount}=action.buy_ammo;
    const rate=remote?prices.remote:prices.local;
    if(!Number.isInteger(amount)||amount<=0||amount%rate.batch!==0)reason=`每批 ${rate.batch} 发，请选择整批数量。`;
    else{
      cost=amount/rate.batch*rate.cost;
      if((team.purchased_17??0)+amount>rate.cap)reason='本队剩余购买额度不足。';
      else if(!remote&&robot.weak)reason='虚弱状态不能本地购弹。';
      else if(!remote&&!inSupply(robot,frame,true))reason='本地购弹需在己方补给区、基地或完全控制的前哨站。';
    }
  }else if('remote_heal' in action){
    cost=remoteHealCostFor(frame);
    if(robot.pending_heal!=null)reason='回血已在配送中。';
  }else if('revive' in action)cost=reviveCostFor(frame,robot);
  else if('confirm_revive' in action){
    if(!robot.sentry_manual_confirmation)reason='本局读条结束后自动复活。';
    else if(!reviveReady(robot))reason='复活进度未满。';
  }else if('posture' in action){
    const window=postureWindow(robot,action.posture,frame.time);
    if(window.cooldown>0)reason=`姿态切换还需 ${window.cooldown.toFixed(1)} 秒。`;
    else if(action.posture_enhanced&&window.enhancedLeft===0)reason='该姿态强化时间已用尽。';
    else if(action.posture===robot.posture&&action.posture_enhanced===!!robot.posture_enhanced)reason='已处于该姿态。';
  }else{
    const [x,y]=action.marker;
    if(!Number.isFinite(x)||!Number.isFinite(y)||x<0||x>frame.arena.width||y<0||y>frame.arena.height)reason='请在小地图上选择场内标记点。';
  }
  const remote='remote_heal' in action||('buy_ammo' in action&&action.buy_ammo.remote);
  if(remote&&!reason){
    const wait=disengageWait(frame,robot);
    if(wait>0)reason=`还需脱战 ${Math.ceil(wait)} 秒。`;
  }
  const revive='confirm_revive' in action||'revive' in action;
  if(robot.red_card)reason='红牌离场，无法下达指令。';
  else if(revive&&robot.alive)reason='哨兵仍在场。';
  else if(!revive&&!robot.alive&&!('marker' in action))reason='哨兵已阵亡，请使用复活指令。';
  else if(!reason&&team.resources<cost+fee)reason='金币不足。';
  return {cost,fee,total:cost+fee,reason};
}

export function reviveReady(robot:Robot){
  return !robot.alive&&!robot.red_card&&robot.respawn_progress+1e-8>=robot.respawn_required;
}

// The command map uses the same top-left origin and axis orientation as MiniMap.
export function mapPoint(arena:Frame['arena'],rect:Pick<DOMRect,'left'|'top'|'width'|'height'>,x:number,y:number):[number,number]{
  const metres=(n:number,max:number)=>Math.min(max,Math.max(0,Math.round(n*max*100)/100));
  return [metres((x-rect.left)/rect.width,arena.width),metres((y-rect.top)/rect.height,arena.height)];
}

// Only scan events appended since this order. The cockpit and socket publish at
// different rates, so a result can arrive between two React renders.
export function orderReceipt(events:MatchEvent[],start:number,id:string){
  for(let i=events.length-1;i>=start;i--){
    const e=events[i];
    if(e.request_id===id&&(e.type==='commander_applied'||e.type==='commander_refused'))return e;
  }
  return null;
}
