import catalog from '../../../config/player_models_2027.json';
import type {Robot,RobotHardware} from '../types';
import type {Rig} from './privateRig';

// Model numbers identify the design team, independently of the red/blue match side.
// The second label disambiguates designs when choosing a robot.
const names={
  305:['ARTINX','平衡步兵'],
  2711:['ARTINX','六轴快换重装'],
  2712:['Taurus','双臂重装'],
  2733:['ARTINX','过洞步兵'],
  2734:['Alliance','主动悬挂步兵'],
  2735:['ORIGIN','串联腿平衡步兵'],
  2736:['Taurus','过洞步兵'],
  2737:['TCR','折叠全向步兵'],
  2738:['TCR','四腿压缩步兵'],
  2761:['ARTINX','四机机库'],
  2764:['ARTINX','云隼 AS-4'],
  2771:['ARTINX','狗腿哨兵'],
  2773:['ARTINX','大小 Yaw 哨兵'],
  2774:['TDT','四轴越隧哨兵'],
  2775:['Taurus','过洞哨兵'],
  2776:['追梦','变形哨兵'],
} as const satisfies Record<keyof typeof catalog,readonly [string,string]>;

const byModel=new Map(Object.entries(names).map(([id,pair])=>[Number(id),pair]));
// The host panel and some archived frames only carry the full catalogue name.
const byName=new Map(Object.entries(catalog).map(([id,item])=>[item.name,Number(id)]));
for(const id of [305,2771] as const)byName.set(catalog[id].name+' · 三摩擦',id);

// In a single role's thumbnail strip only same-team designs need a qualifier.
const variants=new Map<number,string>([
  [305,'平衡'],[2733,'过洞'],[2737,'折叠'],[2738,'四腿'],
  [2761,'机库'],[2764,'云隼'],[2771,'狗腿'],[2773,'过洞'],
]);
type Model=Pick<RobotHardware,'slot'|'name'>;
type PrivateName=Pick<Rig,'name'|'displayName'>;

export function shortName(model:Model){
  return byModel.get(model.slot)?.join(' · ')??model.name;
}
export function modelTeam(model:Model){
  return byModel.get(model.slot)?.[0]??model.name;
}
export function stripName(model:Model){
  const variant=variants.get(model.slot);
  return variant?modelTeam(model)+' · '+variant:modelTeam(model);
}
export function panelTeam(name:string){
  const id=byName.get(name);
  return id===undefined?name:byModel.get(id)?.[0]??name;
}
export function rigLabel(rig:PrivateName){
  return rig.displayName?.trim()||rig.name;
}

// Keep the private display label out of the hardware, saved match and transport.
const privateLabels=new WeakMap<Robot,string>();
export function labelPrivateRobot(robot:Robot,rig:PrivateName){
  privateLabels.set(robot,rigLabel(rig));
}
export function robotTeam(robot:Robot){
  return privateLabels.get(robot)??(robot.model_slot===undefined?undefined:byModel.get(robot.model_slot)?.[0])
    ??panelTeam(robot.design_name??'');
}
