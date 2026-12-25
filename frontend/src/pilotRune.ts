import type {Frame,Robot} from './types';

export const RUNE_HOLD_MS=2000;
export const runeOperator=(robot:Robot)=>robot.role==='infantry'||robot.role==='sentry';

export function runeAvailability(frame:Frame,robot:Robot){
  const state=frame.runes?.[robot.team];
  const large=frame.time>=180;
  const name=large?'大能量机关':'小能量机关';
  const chances=large?state?.large_chances:state?.small_chances;
  if(!runeOperator(robot))return '只有步兵和哨兵可以启动能量机关';
  if(!robot.alive||robot.red_card||frame.status!=='running'||!state)return '比赛开始后才能启动能量机关';
  if(robot.weak)return '虚弱状态不能启动能量机关';
  if(state.status==='activating')return '己方正在激活能量机关';
  if(state.status==='active')return '己方能量机关增益生效中';
  if(!chances){
    const next=[90,180,255,330].find(t=>t>frame.time);
    return next?name+'暂无机会 · '+Math.ceil(next-frame.time)+' 秒后获得新机会':'本局能量机关机会已用完';
  }
  return null;
}

// A key-up exactly at the threshold may precede the next 50 ms transport sample.
// Keep the completed request until the referee leaves idle, even if F is up.
export class RunePress {
  private downAt:number|null=null;
  private sentAt:number|null=null;
  begin(now:number){
    if(this.downAt===null)this.downAt=now;
  }
  clear(){this.downAt=null;this.sentAt=null;}
  progress(now:number){
    return this.downAt===null?null:Math.min(1,(now-this.downAt)/RUNE_HOLD_MS);
  }
  release(now:number){
    if(this.progress(now)!==1)this.clear();
  }
  sample(now:number,frame:Frame,robot:Robot){
    if(this.downAt===null)return false;
    if(runeAvailability(frame,robot)!==null){
      this.clear();
      return false;
    }
    if(this.progress(now)!==1)return false;
    // Bound retries in case snapshots stop arriving.
    this.sentAt??=now;
    if(now-this.sentAt>=2000){this.clear();return false;}
    return true;
  }
}

export function runeWindow(state:{started:number;hit_deadline:number;pair_deadline:number},time:number){
  const end=state.started+20;
  const pair=state.pair_deadline>0;
  return {pair,total:Math.max(0,end-time),left:Math.max(0,Math.min(end,pair?state.pair_deadline:state.hit_deadline)-time)};
}
