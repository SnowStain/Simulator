import type {Drone,Role,TeamId} from './types';

export type Seat={team:TeamId;slot:number;role:Role;model:string;name:string|null;left:boolean;ready:boolean;loaded:boolean};
export type Unit={id:string;team:TeamId;slot:number;role:Role;hp:number;max_hp:number;level:number;experience:number;
  ammo:number;heat:number;max_heat:number;cooling_rate:number;buffer_energy_j:number;alive:boolean;weak:boolean;
  red_card:boolean;yellow_cards:number;powered:boolean;fpv_blocked_until:number;power_cutoff_until:number;
  invulnerable_until:number;kills:number;damage:number;drones?:Drone['state'][]};
export type Side={resources:number;kills:number;level_cap:number;energy_units_left:number;fortress_ammo:number;
  fortress_capacity:number;attack_damage:number;base:number;outpost:number;max_experience:number};
export type Decision={kind:string;team?:TeamId;robot?:string;reason?:string;values?:Record<string,number|boolean>;set?:number;delta?:number};
export type Report={type:string;reason?:string;before?:unknown;after?:unknown};
export type Entry={index:number;command:Decision;tick:number|null;events:Report[]};
export type Live={match_id:string;tick:number;time:number;winner:TeamId|null;reason:string|null;
  teams:Record<TeamId,Side>;robots:Unit[];running:boolean;log:Entry[]};
export type Panel={url:string;stage:string;busy:boolean;seats:Seat[];total:number;ready:number;
  remaining:number|null;error:string|null;match:Live|null};
export const secondsLeft=(until:number,time:number)=>Math.max(0,Math.ceil(until-time));
