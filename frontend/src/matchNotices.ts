import type {Frame,MatchEvent,TeamId} from './types';

export const dartTargets={
  outpost:'前哨站',fixed:'基地固定',random_fixed:'基地随机固定',
  random_moving:'基地随机移动',terminal_moving:'基地末端移动',
} as const;
const side=(team?:TeamId)=>team==='red'?'红方':team==='blue'?'蓝方':'';
function targetName(key?:string){
  if(!key||!Object.hasOwn(dartTargets,key))return '';
  return dartTargets[key as keyof typeof dartTargets]+(key==='outpost'?'':'目标');
}
export const dartHitTitle=(team:TeamId,key?:string)=>side(team)+'飞镖命中'+targetName(key);

// Process updates stay in the log. The decision uses referee fields, never the rendered title.
export function sideNotice(e:MatchEvent){
  switch(e.type){
    case 'respawn':return !e.instant;
    case 'control_changed':return e.control!=='full';
    case 'drone_strike':case 'rune_reset':case 'dart_open':case 'dart_switch':
    case 'dart_launch':case 'dart_miss':return true;
    default:return false;
  }
}

// Public referee results. Do not expose a selected target before impact or a private command payload.
export function publicNotice(e:MatchEvent,f:Frame|null){
  const team=side(e.team);
  const robot=()=>{const r=f?.robots.find(r=>r.id===e.robot);return r?side(r.team)+r.slot+' 号':team};
  const rune=()=>team+(e.mode==='large'?'大':e.mode==='small'?'小':'')+'能量机关';
  switch(e.type){
    case 'destroy':{
      const killer=f?.robots.find(r=>r.id===e.killer);
      return killer?side(killer.team)+killer.slot+' 号击毁'+robot():robot()+'被击毁';
    }
    case 'respawn':return robot()+(e.instant?'满血复活':'复活');
    case 'finish':return e.winner?side(e.winner)+'获胜':'比赛结束';
    case 'outpost_rebuilt':return team+'前哨站重建成功';
    case 'outpost_destroyed':return team+'前哨站被摧毁';
    case 'base_armor_opened':return team+'基地护甲打开';
    case 'control_changed':{
      const area:Record<string,string>={red_base:'红方基地',blue_base:'蓝方基地',red_outpost:'红方前哨',blue_outpost:'蓝方前哨'};
      return team+(e.control==='full'?'完全控制':'临时控制')+(area[e.position??'']??'阵地');
    }
    case 'rune_start':return rune()+'正在激活';
    case 'rune_activated':return rune()+'激活成功';
    case 'rune_timeout':return rune()+'激活超时';
    case 'rune_reset':return rune()+'重置';
    case 'radar_double':return team+'雷达发动双倍易伤';
    case 'assembly_success':return team+(e.difficulty??1)+' 级装配成功'+(e.income_per_10s!=null?' · +'+e.income_per_10s+' 金币/10秒':'');
    case 'yellow_card':return robot()+'黄牌';
    case 'yellow_both':return '双方黄牌';
    case 'red_card':return robot()+'红牌';
    case 'penalty_damage':return robot()+'判罚扣血 '+Math.round(e.damage??0);
    case 'forfeit':return team+'判负';
    case 'launcher_installed':return robot()+'已定装 42 mm 发射机构';
    case 'drone_strike':return team+'无人机撞击'+(e.target==='outpost'?'前哨站':'基地');
    case 'dart_open':return team+'飞镖闸门正在开启';
    case 'dart_switch':return team+'飞镖已改靶';
    case 'dart_launch':return team+'飞镖已发射';
    case 'dart_miss':return team+'飞镖'+(e.drone?'被拦截':'未命中');
    case 'dart_hit':return e.team?dartHitTitle(e.team,e.target):'飞镖命中';
    default:return '';
  }
}

// This channel is shared by teammates. The operator still gets personal hit totals separately.
export function teamNotice(e:MatchEvent,f:Frame,team:TeamId){
  const r=e.robot?f.robots.find(b=>b.id===e.robot):undefined;
  if((r?.team??e.team)!==team&&!(e.type==='income'&&!e.team))return '';
  const who=r?r.slot+' 号':'己方';
  switch(e.type){
    case 'income':return e.coins!=null?'经济到账 +'+e.coins+' 金币':'';
    case 'ammo_refused':return who+'购弹未通过';
    case 'revive_refused':return who+'复活申请未通过';
    case 'heal_refused':return who+'回血申请未通过';
    case 'remote_heal_ordered':return who+'已申请远程回血';
    case 'invalid_action':return who+'操作无效';
    case 'armor_selected':return '己方雷达已选择装甲区域';
    case 'assembly_first_core':return '首个能量单元已装入';
    case 'assembly_refused':return who+'装配申请未通过';
    case 'assembly_unit_extracted':return who+'已取出装配单元';
    case 'assembly_units_recovered':return '装配单元已回收';
    case 'core_overload':return '能量单元过载';
    case 'unit_pickup_started':return who+'开始取能量单元';
    case 'unit_pickup_cancelled':return who+'取消取能量单元';
    case 'unit_pickup_restowed':return who+'已放回能量单元';
    case 'launcher_removed':return who+'已拆下发射机构';
    case 'terrain_buff':return who+'获得地形增益';
    case 'rmul_modules':return who+'模块配置更新';
    case 'rune_hit':return who+'击打能量机关'+(e.valid?'有效':'无效')+(e.ring!=null?' · '+e.ring+' 环':'');
    case 'ammo_delivered':return who+'弹药送达 +'+(e.amount??0)+' 发';
    case 'remote_heal':return who+'回血补给已送达';
    case 'level_up':return who+'升级'+(r?.level?' · LV '+r.level:'');
    case 'overheat':return who+'热量超限';
    case 'unit_pickup':return who+'已取出能量单元';
    case 'unit_returned':return who+'已归还能量单元';
    case 'assembly_start':return who+'开始装配';
    case 'assembly_failed':return who+'装配失败';
    case 'rescue_grip':return who+'救援夹持';
    case 'rescue_complete':return who+'救援完成';
    case 'jump':return who+'起跳';
    case 'overspeed':return who+'弹速超限';
    case 'launcher_speed_rejected':return who+'测速未通过';
    case 'launcher_unlocked':return who+'发射机构解锁';
    case 'launcher_fitted':return who+'发射机构已装入';
    case 'posture':return who+'切换姿态';
    case 'commander_applied':return '指挥指令已执行';
    case 'commander_refused':return '指挥指令未执行';
    case 'drone_hit':return who+'命中无人机';
    case 'radar_wave':return '己方雷达波形已更新';
    default:return '';
  }
}
