import type {TeamId} from '../types';

export type PointMM = [number, number];
export type ArmorSelection = {center_mm: PointMM; use: number};
export interface ArmorImpact {
  owner: TeamId;
  face: number;
  point_mm: PointMM;
  size_mm: PointMM;
  center_mm: PointMM|null;
  radius_mm: number|null;
  region: 'default'|'reinforced'|'unreinforced';
  multiplier: number;
}
export interface ArmorSide {
  shots: number;
  hits: number;
  sampled_shots: number;
  sigma_mm: number|null;
  accuracy: number|null;
  fraction: number|null;
  center_mm: PointMM|null;
  selected_at: number|null;
  used: number;
  available: number;
  incoming: {tick:number;kind:'hit'|'base_hit'|'outpost_hit';robot:string;damage:number;armor:ArmorImpact}|null;
}
export interface ArmorState {
  pilot: TeamId;
  size_mm: PointMM;
  teams: Record<TeamId, ArmorSide>;
}

export function radiusMM([w,h]:PointMM, fraction:number) {
  return Math.sqrt(w*h*fraction/Math.PI);
}
export function selectPoint(x:number,y:number,[w,h]:PointMM):PointMM|null {
  if(!(x>=0 && x<=w && y>=0 && y<=h))return null;
  return [Math.round(x), Math.round(h-y)];
}
export function unavailableReason(own:ArmorSide,other:ArmorSide) {
  if(own.hits<10)return '己方还需命中 '+(10-own.hits)+' 发';
  if(other.hits<10)return '对方还需命中 '+(10-other.hits)+' 发';
  if(own.fraction===null)return '散布为零或缺少发射记录，等待下次精度更新';
  return '';
}
