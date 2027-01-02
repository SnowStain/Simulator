import type {AgentInfo} from './agents';
export type ControlMode = 'team' | 'robot' | 'squad' | 'distributed' | 'adaptive';
export const MODE_LABELS: Record<ControlMode,string> = {team:'全队统筹',robot:'单机专精',squad:'单机专精组队',distributed:'多机协同',adaptive:''};
// Rules seasons: each has its own field, roster and construction rules (config/rules.json seasons).
export type Season='2026'|'2027';
export const DEFAULT_SEASON:Season='2027';
export const SEASON_SLOTS:Record<Season,readonly number[]>={'2026':[1,2,3,4,6,7],'2027':[1,3,4,6,7]};
export const SEASON_MAPS:Record<Season,string>={'2026':'rmuc2026','2027':'rmuc2027'};
export const RMUL_MAP='rmul2027';
export const isLeague=(frame?:{court?:{name:string}}|null)=>frame?.court?.name===RMUL_MAP;
export const competitionTitle=(season:Season,map?:string)=>map===RMUL_MAP?'RMUL 2027 · 3V3':SEASON_LABELS[season];
export const SEASON_LABELS:Record<Season,string>={'2026':'RMUC 2026','2027':'RMUC 2027'};
export const seasonOfMap=(map?:string|null):Season=>map==='rmuc2026'?'2026':'2027';
export interface SeasonLegality{legal:boolean;role:string;issues:{code:string;zh:string;en:string}[]}
export type TeamId='red'|'blue';
export const PLAYER_TEAM_NAMES:Record<TeamId,string>={red:'ARTINX',blue:'BRTINX'};

export type SentryMode='automatic'|'semi_automatic';
export type TeamLineup=Record<string,number>;
export interface ArmHardware {base_m:number[];shoulder_rest_z_m:number;stowed:number[];limits:number[][];workspace_half_m?:number;tool_length_m:number;jaw_travel_m:number;grasp_tolerance_m?:number}
export interface DroneHardware{mass_kg:number;size_m:number;radius_m:number;battery_wh:number;speed_reference_mps:number;impact_integrity:number;rotor_count:number}
export interface RobotHardware {slot:number;role:Role;season?:Season;seasons?:Partial<Record<Season,SeasonLegality>>;base_model?:number;drone?:DroneHardware;drone_count?:number;transform_time_s?:number;launcher?:string;launcher_module_kg?:number;launcher_install_s?:number;step_climb_m?:number;initial_stats_by_season?:Partial<Record<Season,{hp:number;power_w:number;max_heat:number;cooling:number;damage:number;ammo:number}>>;name:string;focus:string;asset:string;bare_mass_kg:number;mass_kg:number;battery_wh:number;stowed_m:number[];extended_m:number[];chassis_type:string;track_m:number;wheelbase_m:number;wheel_radius_m:number;suspension_rest_m:number;arm_count:number;rotor_count:number;deploy_allowed:boolean;transform_allowed:boolean;pitch_limits_rad?:[number,number];muzzle_z_m:number;muzzle_reach_m?:number;muzzle_speed_mps?:number;trigger_interval_s?:number;folded_muzzle_z_m?:number;folded_height_m?:number;capabilities:Record<string,unknown>;speed_reference_mps:number;flight_power_max_w?:number;turret_yaw_rate_rad_s?:number;turret_pitch_rate_rad_s?:number;steer_rate_rad_s?:number;leg_min_m?:number;leg_max_m?:number;hip_height_m?:number;leg_nominal_m?:number;leg_type?:string;hip_speed_rad_s?:number;hero_profile?:string;chassis_profile?:string;weapon_profile?:string;arm?:ArmHardware;arm2?:ArmHardware;initial_stats?:{hp:number;power_w:number;max_heat:number;cooling:number;damage:number;ammo:number}}
export type Role='hero'|'engineer'|'infantry'|'sentry'|'scout'|'aerial'|'heavy';
// 42 mm launchers: the 2026 hero and the 2027 heavy robot.
export const is42=(role?:Role)=>role==='hero'||role==='heavy';
export type FlightTask='attack'|'scout'|'intercept'|'dock';
export interface Drone{id:string;index:number;assignment?:FlightTask|null;lift_drop_m?:number;deck_time?:number;grip?:number;state:'docked'|'flying'|'down'|'disabled';grounded?:boolean;angular_velocity?:number[];x:number;y:number;z:number;vx:number;vy:number;vz:number;quaternion:number[];battery_wh:number;integrity:number;strikes:number;power_w:number;dock:number[];flight_phase?:string;phase_until?:number;land_at?:number}
export type DualLauncher={rise:number;yaw:number;pitch:number;trigger:boolean;ready:boolean};
export type DualCargo={extension:number;bays:[number|null,number|null];hands:[number|null,number|null]};
export function unitsOnBoard(r?:Robot|null){
  if(!r)return 0;
  if(r.dual_cargo)return r.carried_units+Number(r.dual_cargo.hands[0]!=null)+Number(r.dual_cargo.hands[1]!=null);
  return (r.carried_units??0)+Number(r.unit_pickup?.stage==='carrying'&&!r.unit_pickup.from_bay);
}
export function cargoLabel(r:Robot){
  const c=r.dual_cargo;
  return c?`车仓 ${r.carried_units}/2　左${c.hands[0]!=null?'持矿':'空'}　右${c.hands[1]!=null?'持矿':'空'}`:'';
}
export interface Robot {
  chassis_profile?:'hp'|'power';weapon_profile?:'burst'|'cooling';profile?:'melee'|'ranged';profile_locked?:boolean;
  a234_trim_yaw?:number;
  taurus_trim_yaw?:number;
  armor_hit_times?:number[];
  death_time?:number;
  friction_wheels?:number;tdt_major_yaw?:number;dual_launcher?:DualLauncher;dual_cargo?:DualCargo;id:string;slot:number;model_slot?:number;team:TeamId;role:Role;x:number;y:number;z:number;vx:number;vy:number;vz:number;hp:number;max_hp:number;ammo:number;aim:number;pitch:number;heading:number;radius:number;cooldown:number;skill_cooldown:number;shield:number;energy:number;heat:number;overheated:boolean;dash:number;armor:number;level:number;kills:number;damage:number;alive:boolean;upgrades:Record<string,number>;max_heat:number;cooling_rate:number;experience:number;power_limit:number;power_w:number;buffer_energy_j:number;deployed:boolean;weak:boolean;invulnerable:boolean;support_active:boolean;support_time:number;carried_units:number;unit_pickup?:{instance?:string;stage:string;elapsed:number;progress:number;held:boolean;arm?:number;point:number[];direction:number[];from_bay?:boolean};respawn_progress:number;respawn_required:number;fortress_hold?:number;fortress_last_contact?:number;last_raw_zones?:string[];last_shot_time?:number;last_damage_time?:number;design_name?:string;design_focus?:string;model_asset?:string;mass_kg?:number;bare_mass_kg?:number;chassis_size_m?:number[];quaternion?:number[];angular_velocity?:number[];suspension?:number[];rear_slide_m?:number;wheel_loads_n?:number[];wheel_angular_velocity?:number[];grounded?:boolean;motor_power_w?:number;battery_remaining_wh?:number;supercap_energy_j?:number;charging_power_w?:number;arm_extension?:number;arm_joints?:number[];arm_tip?:number[];arm_mode?:string;arm2_joints?:number[];arm2_tip?:number[];arm2_mode?:string;arm_count?:number;steering_angles?:number[];chassis_type?:string;deploy_allowed?:boolean;transform_allowed?:boolean;transform_progress?:number;rescue_target?:string|null;rescue_contact?:boolean;legs?:number[];hip_angle?:number;self_righting?:boolean;armor_side_center_z_m?:number;armor_side_hit_center_m?:[number,number];armor_hit_normals?:[number,number,number][];armor_hit_centers_m?:[number,number,number][];step_climb_m?:number;powered?:boolean;tipped?:boolean;upright?:number;crouched?:boolean;muzzle_height_m?:number;muzzle_reach_m?:number;speed_reference_mps?:number;armor_center_z_m?:number;armor_inset_m?:number;armor_mount_offset_m?:number;armor_hit_face_offset_m?:number;yellow_cards?:number;red_card?:boolean;fpv_blocked_until?:number;assembly_clear_until?:number;overspeed_locked?:boolean;overspeed_permanent_lock?:boolean;heat_permanent_lock?:boolean;launcher_fault?:boolean;launcher?:'locked'|'unlocked'|'installing'|'fitted'|'installed';launcher_progress?:number;posture?:'attack'|'defense'|'move';posture_enhanced?:boolean;posture_time?:number[];posture_enhanced_time?:number[];posture_ready_at?:number;drones?:Drone[];
  sentry_mode?:SentryMode;sentry_manual_confirmation?:boolean;
  commander_marker?:{point:[number,number];time:number}|null;
  pending_heal?:number|null;
  pending_ammo?:[number,number][];
  supply_grants_taken?:number;instant_revives?:number;
  drone_mode?:FlightTask;
  // Final buff values the engine applied this tick (same-kind gains already took the maximum).
  attack_multiplier?:number;defense_buff?:number;vulnerability?:number;cooling_multiplier?:number;cooling_bonus?:number}
export interface MatchEvent {
  strength?:number;
  previous?:TeamId;previous_control?:ControlPosition['control'];
  total?:number;
  coins?:number;amount?:number;remote?:boolean;
  fired?:number;blind_s?:number;difficulty?:number;income_per_10s?:number;until?:number;
  armor?:import('./player/armorState').ArmorImpact;
  mode?:string;detected?:boolean;ring?:number;min_ring?:number;distance_m?:number;hit_count?:number;ring_sum?:number;
  type:string;tick:number;slots?:number[]|null;control?:string;position?:string;disabled?:boolean;consecutive_timeouts?:number;instant?:boolean;cost?:number;time?:number;id?:string;target?:string;x?:number;y?:number;z?:number;robot?:string;killer?:string;team?:TeamId;role?:Role;zone?:string;message?:string;reason?:string;branch?:string;damage?:number;angle?:number;pitch?:number;radius?:number;winner?:TeamId|null;target_team?:TeamId;weakspot?:boolean;impulse_n_s?:number;muzzle_origin?:boolean;
  request_id?:string;kind?:string;fee?:number;
  // Optional outgoing velocity of the spent ball, in court coordinates (m/s).
  rebound?:{vx:number;vy:number;vz:number};
  // 2027 event attribution: `source` is the shooter of a `hit`, `robot` on a structure hit is the
  // attacker, and `drone` (with `valid`/`by`) identifies the aerial body that struck or was hit.
  source?:string;drone?:string;by?:string;valid?:boolean}
export interface Projectile {id:number;team:TeamId;source:string;role:Role;x:number;y:number;z:number;vx:number;vy:number;vz:number;radius:number;remaining:number;damage:number}
export interface RebuildProgress {robot:string;elapsed:number;required:number;progress:number}
export interface Structure {armor_hit_times?:number[];step_base_armor?:boolean;x:number;y:number;hp:number;max_hp:number;radius:number;owner?:TeamId|null;z?:number;armor_open?:boolean;armor_open_progress?:number;armor_plates?:{face:number;center:number[];normal:number[];width:number;height:number;heavy_only:boolean;weakspot:boolean}[];shield_hp?:number;rotation?:number;yaw?:number;rotation_stopped?:boolean;ever_destroyed?:boolean;rebuild?:RebuildProgress|null}
export interface Terrain{x:number;y:number;w:number;h:number;kind:string;elevation:number;direction:number;axis:string;speed_multiplier:number;polygon?:number[][];ramp_start?:number[];ramp_end?:number[];base_elevation?:number;edge_ramp_m?:number;bump_pitch?:number;bump_height?:number;profile_m?:[number,number][];plane_m?:[number,number,number];id?:string}
export interface ControlPosition{owner:TeamId;kind:'outpost'|'base';zones:string[];controller:TeamId;control:'full'|'temporary';progress:number;active:TeamId[]}
export interface Court{name:string;width:number;height:number;asset:string;layout_revision?:string;season?:Season;floor_slope_deg?:number;hangars?:Record<TeamId,{x:number;y:number;z:number;yaw:number}>;structure_assets?:{base:string;outpost:string;rune?:string;core?:string};rune?:{x:number;y:number;z:number;axis_yaw?:number;face_offset_m?:number;arm_radius_m?:number};assembly_frames?:Record<TeamId,{origin:number[];x_axis:number[];y_axis:number[];z0_m:number;initial_pose:number[]}>;obstacles:{id?:string;x:number;y:number;w:number;h:number;height:number;kind:string;rotation?:number;bottom?:number}[];terrain:Terrain[];zones:{id:string;x:number;y:number;radius:number;polygon?:number[][]}[]}
export const CURRENT_SLOTS=[1,2,3,4,6,7] as const;
export const frameSeason=(f?:{season?:string;court?:{name:string}}|null):Season=>f?.season==='2027'||f?.court?.name==='rmuc2027'||isLeague(f)?'2027':'2026';
export const formatControl=(value?:number|null)=>value==null?'—':String(Math.trunc(value));
// The base's outpost protection: in 2026 while its outpost stands (5.5.1); in 2027 while the team
// fully controls its own outpost position (5.6.1), which an outpost rebuilt by the enemy does not give.
export const baseProtected=(f:{season?:string;court?:{name:string};positions?:Record<string,ControlPosition>;outposts?:Record<TeamId,Structure>},team:TeamId)=>{
  if(frameSeason(f)==='2027'){const p=f.positions?.[`${team}_outpost`];return !!p&&p.controller===team&&p.control==='full';}
  return (f.outposts?.[team]?.hp??0)>0;
};
// 2027 outposts change hands when destroyed (5.6.1): the team that holds the one on `team`'s half.
export const outpostHolder=(f:{outposts?:Record<TeamId,Structure>},team:TeamId):TeamId=>f.outposts?.[team]?.owner??team;
export interface RadarContact {
  hp:number;point?:[number,number];ammo?:number;state?:'down'|'immune'|'weak'|'alive';
  attack?:number;defense?:number;vulnerability?:number;cooling?:number;regen?:number;
  posture?:Robot['posture'];enhanced?:boolean;
}
export interface RadarWave {
  tick:number;robots:Record<string,RadarContact>;coins:number;total:number;zones:string[];
  control:Record<string,ControlPosition['control']>;
  armor?:{center_mm:[number,number];radius_mm:number};
  hit?:{tick:number;point_mm:[number,number];region:'default'|'reinforced'|'unreinforced'};
}
export interface RadarStation {
  online:boolean;sent_off:boolean;blocked:boolean;level:number;until:number;used:number;seconds:number;
  automatic:boolean;double:number;wave?:RadarWave|null;
  tracks:Record<string,{p?:number;point:[number,number]|null;marked:boolean;vulnerability:number}>;
}
export type ArmorStyle='classic'|'matrix';
export interface Frame {
  ai_routes?:Record<string,{job:string;points:[number,number][]}>;
  armor_style?:ArmorStyle;
  player_seats?:[team:TeamId,slot:number,ping?:import('./player/Latency').LinkSample][];
  darts?:Record<TeamId,import('./dartScene').DartState>;
  radar?:Partial<Record<TeamId,RadarStation>>;
  adaptive_armor?:import('./player/armorState').ArmorState;
  simulation_assumptions?:{ground_camera_fov_deg?:{horizontal:number;vertical:number}};
  api_version:number;engine:string;rules:string;season?:Season;positions?:Record<string,ControlPosition>;tick:number;time:number;dt:number;remaining:number;duration:number;seed:number;outposts:Frame['bases'];runes:Record<TeamId,any>;assemblies:Record<TeamId,any>;rulebook_rules:any;roster?:number[]|Record<TeamId,number[]>;status:'ready'|'running'|'finished';winner:TeamId|null;reason:string|null;court:Court;robots:Robot[];robot_models?:Record<string,RobotHardware>;bases:Record<TeamId,Structure>;teams:Record<TeamId,{resource_units?:ResourceUnit[];resource_target?:string|null;score:number;resources:number;kills:number;captured_seconds:number;control?:number|null;attack_damage?:number;launcher_unlock_s?:number|null;completed_difficulties?:number[];next_tech_income?:number;tech_income?:number;purchased_17?:number;purchased_42?:number}>;zones:Record<string,{owner:TeamId|null;progress:number;contested:boolean;capture?:Record<TeamId,number>;occupants?:string[]}>;projectiles:Projectile[];events:MatchEvent[]}
export interface Metadata {armor_style?:ArmorStyle;driver?:{spectate?:boolean;players?:import('./player/transport').LanPlayer[];season:Season;team:TeamId;slot:number;lineup:TeamLineup};battle_settings?:Record<string,number>;save_mp4?:boolean;match_mode?:'standard'|'deck';season?:Season;roster?:number[]|Record<TeamId,number[]>;lineups?:Record<TeamId,{slot:number;model:number}[]>;team_lineup?:TeamLineup;red_lineup?:TeamLineup;blue_lineup?:TeamLineup;seed:number;duration:number;map:string;dt?:number;match_id?:string;engine?:string;rules?:string;teams:Record<TeamId,{name:string;version:string;mode:ControlMode;agent?:AgentInfo|null;display_name?:string;cards?:{name:string;version:string;model:number;agent?:AgentInfo|null}[]}>;
  ai_difficulty?:import('./player/aiDifficulty').DifficultySetting;ai_difficulty_version?:number;
  sentry_modes?:Partial<Record<TeamId,SentryMode>>;sentry_manual_confirmation?:Partial<Record<TeamId,boolean>>;
  // Per deployed robot: the agent that generated its strategy, keyed by deployment slot.
  agents?:Record<TeamId,Record<string,AgentInfo&{strategy?:string}>>;
  // Uploaded robot appearances, keyed by hardware model number.
  skins?:Record<TeamId,Record<string,RobotSkin>>}
export interface Prematch {skipped?:boolean;confirmed?:boolean;stage:'self_check'|'countdown';remaining:number;duration:number;lineup?:boolean;sample?:number;outside?:boolean;
  profiles?:Record<string,Record<string,{hp?:number;power_w?:number;max_heat?:number;cooling?:number}>>;
  selection?:{chassis:'hp'|'power';weapon:'burst'|'cooling'}|'melee'|'ranged'|null}
export interface ServerState {rig_keys?:Record<string,number>;input_ack?:{sequence:number;tick:number};base_revision?:number;wireChars?:number;jitterMs?:number;loading?:{loaded:number;total:number};frame:Frame;revision:number;paused:boolean;speed:number;error:string|null;metadata:Metadata|null;sandbox:string;match_id:string|null;events:MatchEvent[];busy:boolean;prematch?:Prematch|null;strategy_version?:string|null}
export interface Replay {format:'rmuc-replay-v1'|'rmuc-replay-v2'|'rmuc-replay-v3'|'rmuc-replay-v4';static?:Partial<Frame>;metadata:Metadata;frames:Frame[];actions:unknown[];diagnostics:unknown[];result:{winner:TeamId|null;reason:string;time:number;digest:string;policy_errors:number}}
export interface CatalogEntry{name:string;version:string;mode:ControlMode;season?:Season;robot?:number;model_name?:string;role?:Role;preset?:{id:'balanced'|'assault'|'guard';name:string;description:string};team_lineup?:TeamLineup;agent?:AgentInfo;display_name?:string}
// Display sidecars of a submission: the upload questionnaire and the agent-written showcase.json.
export type Tactic='balanced'|'assault'|'siege'|'guard'|'economy';
export type StrategyTag='rune'|'assembly'|'rescue'|'aerial'|'sniping'|'mobility'|'comms'|'focus_fire'|'outpost_rush'|'base_rush';
export interface StrategyProfile{format:'rmuc-strategy-profile-v1';agent:AgentInfo;tactic:Tactic;tags:StrategyTag[];display_name?:string;author?:string;github?:string;description?:string;created_at?:number}
export type StyleKey='aggression'|'defense'|'economy'|'objective'|'teamwork'|'adaptability';
export interface Showcase{format:'rmuc-showcase-v1';title:string;tagline:string;summary:string;style:Record<StyleKey,number>;phases:{from:number;to:number;title:string;goal:string;focus:'attack'|'defense'|'economy'|'objective'|'support'}[];units:{name:string;role:string;task:string;route:number[][];anchor?:number[]}[];rules:{when:string;then:string}[];priorities:string[];strengths:string[];weaknesses:string[];generated_by?:AgentInfo}
export interface StrategySummary extends CatalogEntry{key:string;bundled:boolean;profile:StrategyProfile;showcase:Pick<Showcase,'title'|'tagline'|'style'>|null;standing?:{rating:number;games:number;wins:number;losses:number;draws:number};created_at?:number}
export interface StrategyDetail extends Omit<StrategySummary,'showcase'>{showcase:Showcase|null;files:{name:string;bytes:number;lines:number;sha256:string}[]}
// An uploaded robot appearance: a GLB shown in place of its hardware model, which keeps the physics.
export interface RobotSkin{id:string;name:string;base_model:number;forward:'+x'|'-x'|'+z'|'-z';asset:string;author?:string;bytes?:number;created_at?:number}
export interface MatchRecord{read_only?:boolean;has_video?:boolean;video_bytes?:number;video_status?:string|null;video_error?:string|null;id:string;created_at:string;status:string;metadata:Metadata;result:Replay['result']|null;has_replay:boolean;replay_bytes?:number;error:string|null}
export interface Standing{identity:string;name:string;version:string;mode:ControlMode;rating:number;games:number;wins:number;losses:number;draws:number}
export type CameraMode='orbit'|'top'|'follow'|'fpv'|'cinematic'|'ghost';
// A pilot's live view angles; the scene reads them every frame instead of the frame data,
// so the camera answers the mouse without waiting for the next snapshot.
export interface PilotView{yaw:number;pitch:number}
export interface RenderFeed{jitterMs?:number;prematch?:Prematch|null;hangarGimbal?:import('./commandView').HangarGimbal;frame:Frame|null;previous:Frame|null;received:number;speed:number;paused:boolean;events:MatchEvent[];generation:string;replay:boolean;alpha?:number;pace?:number}
export const ROLE_NAMES:Record<Role,string>={hero:'英雄',engineer:'工程',infantry:'步兵',sentry:'哨兵',scout:'侦察',aerial:'空中',heavy:'重装'};
export const TEAM_COLORS={red:'#e27c6d',blue:'#77bce2'};

export interface ResourceUnit {instance:string;bore:number[];axis:number[];feed:number[];available:boolean}
