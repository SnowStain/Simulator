import {tr} from './options';

export const aiLevels=['group','top16','top8','final','infinity'] as const;
export type AiDifficulty=typeof aiLevels[number];
export type RoomDifficulty={ai_difficulty?:AiDifficulty;difficulty_revision?:number};
export const defaultDifficulty:AiDifficulty='top16';
export const difficultyVersion=1;
const preference='soul.player.ai-difficulty.v1';

export function isAiDifficulty(value:unknown):value is AiDifficulty{
  return aiLevels.some(level=>value===level);
}
export function difficultyName(level?:AiDifficulty){
  switch(level){
    case 'group':return tr('国赛小组赛','國賽小組賽','Group stage','予選');
    case 'top16':return tr('16 强','16 強','Top 16','ベスト16');
    case 'top8':return tr('8 强','8 強','Top 8','ベスト8');
    case 'final':return tr('决赛','決賽','Final','決勝');
    case 'infinity':return tr('无限','無限','Infinity','無限');
    default:return tr('未记录','未記錄','Not recorded','記録なし');
  }
}
export function savedDifficulty():AiDifficulty{
  try{
    const level=localStorage.getItem(preference);
    if(isAiDifficulty(level))return level;
  }catch{/* Session only. */}
  return defaultDifficulty;
}
export function rememberDifficulty(level:AiDifficulty){
  try{localStorage.setItem(preference,level);}catch{/* Session only. */}
}
