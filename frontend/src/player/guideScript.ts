import {keyLabel} from './options';
import {launcherStage} from '../pilotHud';
import {isLeague,type Frame} from '../types';
import {touch} from '../mobile/device';
import type {RouteCue} from './guideRoute';
import {guideTarget,pilotFor,type Drill} from './guideMatch';

export function briefing(d:Drill,f:Frame,route:RouteCue){
  const r=pilotFor(f,d.scene),l=isLeague(f),enemy=f.robots.find(r=>r.id==='blue-3')!;
  const w=keyLabel('KeyW'),c=keyLabel('KeyC'),start=l?'补给区':'基地';
  const fire='右键辅助瞄准  +  左键开火';
  const aim='瞄准两条灯之间的装甲板。打中车壳会弹开，斜着擦过装甲也可能不扣血。';
  const hit='蓝方 3 号　'+d.initialEnemyHp+' → '+enemy.hp+' HP';
  // [Title, briefing, desktop controls, in-view instrument, success]
  const lines=():[string,string,string,string,string]=>{
    switch(d.scene){
      case 'drive':return [
        r.ammo?'开超电，冲出'+start:'先给步兵买弹',
        r.ammo?'开超电，沿地面虚线和箭头开。别把电用光，记得给撤退留一点。':'我们从红方'+start+'出发。点「+50」，再确认购买 50 发小弹丸。',
        r.ammo?c+' 加速':keyLabel('KeyO')+' 打开购弹面板',
        r.ammo?'超电　'+Math.round(r.supercap_energy_j??0)+' J':start+'　'+r.ammo+' 发',
        '弹药到手！超电能短时加速，赶路、抢点、脱身都用得上。'];
      case 'spin':return ['底盘转，准星稳','小陀螺能让对手更难连续打中同一块装甲。盯住前方，试着让底盘转过半圈。','按住 '+keyLabel('ShiftLeft')+'　'+keyLabel('KeyA')+' / '+keyLabel('KeyD')+' 选方向','底盘已转 '+Math.round(d.turning*180/Math.PI)+'°','看到了吗？底盘在转，云台仍能瞄准。别忘了留意超电余量。'];
      case 'climb':return ['对准路沿，上公路','向公路方向转动云台，正对路沿加速登阶。3 秒内从低处依次压过两张公路卡，就能拿到防御增益。',w+' + '+keyLabel('KeyX')+' 按住登阶',d.climbed?'越过路沿，继续前进':'前方路沿　↑','公路跨越成功！防御 +25%，持续 5 秒，冷却 15 秒。首次完成这一类地形跨越还得 300 经验。'];
      case 'jump':return ['大跳越过第一道凸起','沿箭头助跑，腾空越过减速带第一道凸起再落地。',keyLabel('KeyZ')+' 大跳','公路起跳区','漂亮！平步跨过了减速带。地形增益要按顺序压卡，原地跳不会加成。'];
      case 'rune':return ['点亮五片，激活机关',f.runes.red.status==='activating'?'每亮一片就跟踪、单发。等下一片亮起再打，打到暗片会重置。':'停稳后抬头看机关。切到能量机关自瞄，再长按启动。',
        f.runes.red.status==='activating'?'按住右键追踪　每片点一次左键':keyLabel('KeyQ')+' 切换自瞄　'+keyLabel('KeyF')+' 按住 2 秒',
        '亮片　'+f.runes.red.hit_count+' / 5','机关激活！小能量机关提供 45 秒 25% 防御，经验翻倍。转向公路，沿箭头去登阶。'];
      case 'ore':return ['重装，夹稳这枚矿','对准取矿口了！刹稳，保持车头不动，让机械臂靠近、夹紧，再收进仓。','按住 '+keyLabel('KeyI')+' 取矿','已入仓　'+(r.carried_units??0)+' 枚','矿石入仓！接下来，自己开到中央装配区，把矿交到工位。'];
      case 'exchange':return [d.selected?'一级装配':'把矿交到工位',
        !d.selected?'打开装配菜单，选择一级装配。刹稳车，别让矿石错过插口。':d.coreStep===6?'矿石插到底了。确认装配，看看重装的血量上限。':
          d.coreStep===2?'对准插口了。沿工位的负 X 方向插入，等机械臂停稳。':'机械臂正在卸矿，保持底盘稳定。',
        !d.selected?keyLabel('KeyI')+' 打开装配面板，点选一级':d.waiting?'点选「'+(d.coreStep===2?'沿 −X 插入':'确认装配')+'」':'保持对位','重装生命　'+r.max_hp+' HP','兑矿成功！重装升至 '+r.level+' 级，生命上限 '+r.max_hp+'。队伍获得科技收益，完成三级装配还能提早解锁发射机构。'];
      case 'command':return d.command.copy(f,touch);
      case 'sentry':return ['哨兵，守住这条路','7 号哨兵有移动、防御、进攻三种姿态。赶路用移动，守点用防御，压制敌人用进攻。选防御姿态守住前哨。','按住 '+keyLabel('KeyY')+'　移向防御后松开','哨兵姿态　'+(r.posture==='defense'?'防御':'待切换'),'防御姿态已生效。留意切换冷却，交火前就要想好进退路线。'];
      case 'duel':return ['步兵点射 · 17 mm',aim+' 松开开火键能让枪管冷却。',fire,'蓝方 3 号　'+enemy.hp+' HP',
        '命中！'+hit+'。17 mm 基础伤害 20，实际扣血受装甲和增益影响。控好热量，过热会暂停射击。'];
      case 'outpost':return ['前哨站只剩 40 点','队友已经压低蓝方前哨站血量。瞄准前哨站装甲，补上最后几发，让蓝方失去完全控制。',fire,'蓝方前哨站　'+f.outposts.blue.hp+' HP','蓝方只剩临时控制，基地失去无敌保护。拆掉建筑还没占下阵地，接下来要进点。'];
      case 'point':return ['占下蓝方前哨阵地','你在蓝方中央卡上，稳住 5 秒。双方同时在场会暂停进度，离开会倒退。看上方控制度。','停车守点　Tab 查看战况','占领　'+(f.positions?.blue_outpost.controller==='red'?5:f.positions!.blue_outpost.progress).toFixed(1)+' / 5 秒',
        '我方重建了 500 血的前哨站！同时控制两处前哨阵地，每秒 +1 控制度。同时控制两处基地阵地，每秒再 +3。'];
      case 'fortress':return ['站堡垒，打开基地装甲','开赛满 3 分钟，且我方控制蓝方前哨阵地，才能启用敌方堡垒。站满 10 秒，离开超过 3 秒会清零。','停车守点　Tab 查看战况','堡垒　'+(r.fortress_hold??0).toFixed(1)+' / 10 秒','基地装甲打开了！占领过程中你会更容易受伤，实战要让队友掩护。飞镖也能打开装甲。'];
      case 'fit':return ['装上 42 mm 发射机构',((r.model_slot??r.slot)===2712?'在工作台按住 '+keyLabel('KeyJ')+' 装头 6 秒，随后自动初始化 5 秒。':'在工作台按住 '+keyLabel('KeyJ')+' 拆臂、装头，各需 4 秒。拆完臂可中断，装头后自动初始化 4 秒。')+(l?'完成后试射一发定装。':''),r.launcher==='fitted'?'左键试射定装':launcherStage(r)?.automatic?'可松开 '+keyLabel('KeyJ'):'按住 '+keyLabel('KeyJ')+' 安装',launcherStage(r)?.text??('安装　'+Math.min(100,Math.round((r.launcher_progress??0)*100))+'%'),
        '发射机构已就位，重装生命上限 '+r.max_hp+'。大弹丸单发威力强，射速慢，先瞄准再出手。'];
      case 'heavy':return ['重装追击 · 42 mm','刚才那台蓝方步兵还在，换重装收尾。大弹丸飞得慢，下坠更明显。盯住装甲，持续射击直到击毁。',fire,'蓝方 3 号　'+enemy.hp+' HP',
        hit+'，击毁！42 mm 基础伤害 200。'+(l?'蓝方阵亡一台，扣 10 点控制度。':'对方暂时失去火力，要等复活才能重新参战。趁这段时间进攻基地！')];
      case 'base':return ['绕到侧面，终结比赛','蓝方基地剩 40 血，正面有遮挡。从侧面对准打开的装甲板，把最后几发打进去！',fire,'蓝方基地　'+f.bases.blue.hp+' HP','蓝方基地已摧毁，红方获胜！'];
      case 'league':return ['守住中央，拿下最后 3 点','蓝方只剩 3 点。中央、红高地、蓝高地，独占 5 秒拿下一处，每处每秒扣对方 1 点。双方同时归零是平局。','停车守点　Tab 查看战况','中央　'+(f.zones.central.owner==='red'?'我方控制':f.zones.central.progress+' / 5 秒'),'蓝方控制度归零，红方获胜！'];
    }
  };
  const [title,text,keys,focus,success]=lines();
  if(!r.alive&&d.scene!=='command'&&f.status!=='finished'){
    return {title:'等待复活',text:(l?'我方阵亡一台，控制度扣 10 点。':'机体被击毁了，比赛还在继续。')+'复活后沿箭头回到任务地点。',
      keys:'留意复活进度',focus:'红方 '+r.slot+' 号',success};
  }
  if(route&&!(d.scene==='drive'&&!r.ammo)){
    const g=d.goal(f),turn=Math.abs(route.turn)*180/Math.PI;
    const direction=turn<12?'正前方':(route.turn>0?'向右':'向左')+'转 '+Math.round(turn)+'°';
    if(d.scene==='jump'&&d.arrived){
      const aligned=turn<22,go=r.vx<-.55;
      const keys=d.jumped?'保持方向，等落地':!aligned?(touch?'滑动右侧转向':'移动鼠标对准箭头'):
        go?(touch?'现在点大跳':w+' + '+keyLabel('KeyZ')+' 现在大跳'):(touch?'推摇杆助跑，再点大跳':w+' 助跑 → '+keyLabel('KeyZ')+' 大跳');
      return {title,text,keys,focus:direction,success};
    }
    const aim=touch?'滑动右半屏转向':'点击画面锁鼠，移动鼠标转向';
    const step=route.stairs||d.arrived;
    const target=g.heading!==undefined&&route.total<.55;
    const hint=d.retryJump?'退回平地再试一次。留足助跑距离，用大跳越过第一道凸起。':d.retryClimb?'别掉头！沿虚线倒回助跑区。停稳对正，再登阶连续压过两张卡。':target?'靠近工位时底盘会减速对齐。对准中心后松开移动，等车停稳。':
      step?'先对齐箭头，正对台阶。登阶时保持前进，别在两张卡之间停下来。':
      d.scene==='fortress'?'沿台阶下坡，正对堡垒中间开超电冲坡。驶入堡垒后松开移动，守满 10 秒。':
      d.scene==='drive'?text:!route.final?'沿箭头绕过障碍，沿虚线开到下一处转弯。'+aim+'。':
      d.scene==='point'?'前哨站已经倒下，开到中央卡上才能接管阵地。':
      d.scene==='base'?'绕开正面遮挡，开到基地侧翼再开火。':
      d.scene==='league'?'蓝方只剩 3 点控制度。赶快进中央控制点，停车守住它！':
      d.scene==='fit'?'把重装开回己方工作台，准备安装 42 mm 发射机构。':
      '沿地面虚线和箭头开，到达终点再'+({spin:'练习小陀螺',duel:'瞄准蓝方步兵',rune:'激活小能量机关',climb:'练习登阶',jump:'起跳',ore:'夹取矿石',exchange:'开始兑矿',sentry:'切换防御姿态',outpost:'攻击前哨站',heavy:'瞄准装甲板'} as Record<string,string>)[d.scene]+'。'+aim+'。';
    const button=d.scene==='fortress'?c+' + '+w+' 超电冲坡':step?w+' + '+keyLabel('KeyX')+' 登阶':d.scene==='drive'?c+' + '+route.keys+' 超电加速':route.keys+' 移动';
    return {title:d.arrived?title:'开往'+g.label,text:hint,keys:touch?(step?'向前推摇杆 + 登阶':d.scene==='drive'||d.scene==='fortress'?'点击加速，推动摇杆':'左侧摇杆移动　右侧滑动转向'):button,
      focus:direction+'　'+route.distance.toFixed(1)+' m',success};
  }
  const target=guideTarget(f,d.scene);
  if(!d.done&&target){
    const dx=target[0]+f.court.width/2-r.x,dy=target[2]+f.court.height/2-r.y;
    const delta=Math.atan2(dy,dx)-r.aim;
    const turn=Math.atan2(Math.sin(delta),Math.cos(delta))*180/Math.PI;
    const pitch=Math.atan2(target[1]-r.z-(r.muzzle_height_m??.55),Math.hypot(dx,dy))-r.pitch;
    const direction=Math.abs(turn)>10?(turn>0?'向右':'向左')+'转 '+Math.round(Math.abs(turn))+'°':
      Math.abs(pitch)>.12?(pitch>0?'抬高准星':'压低准星'):'';
    if(direction)return {title,text,keys,focus:direction,success};
  }
  return {title,text,keys,focus,success};
}
