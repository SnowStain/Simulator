import {tr} from './options';

export const aiLevels=['group','top16','top8','final','infinity'] as const;
export type AiDifficulty=typeof aiLevels[number];
export type DifficultyPair={red:AiDifficulty;blue:AiDifficulty};
export type DifficultySetting=AiDifficulty|DifficultyPair;
export type DifficultyScope='both'|keyof DifficultyPair;
export type RoomDifficulty={ai_difficulty?:DifficultySetting;difficulty_revision?:number;team_difficulty?:boolean};
export const defaultDifficulty:AiDifficulty='top16';
export const difficultyVersion=1;
const preference='soul.player.ai-difficulty.v1';

export function isAiDifficulty(value:unknown):value is AiDifficulty{
  return aiLevels.some(level=>value===level);
}
export function isDifficultyPair(value:unknown):value is DifficultyPair{
  return typeof value==='object'&&value!==null&&!Array.isArray(value)&&Object.keys(value).length===2
    &&'red' in value&&'blue' in value&&isAiDifficulty(value.red)&&isAiDifficulty(value.blue);
}
export function difficultyPair(value:DifficultySetting):DifficultyPair{
  return isAiDifficulty(value)?{red:value,blue:value}:value;
}
export function changeLevel(value:DifficultySetting,scope:DifficultyScope,next:AiDifficulty):DifficultySetting{
  if(scope==='both')return next;
  const result={...difficultyPair(value),[scope]:next};
  return result.red===result.blue?result.red:result;
}
export function sameDifficulty(a:DifficultySetting,b:unknown){
  if(!isAiDifficulty(b)&&!isDifficultyPair(b))return false;
  const left=difficultyPair(a),right=difficultyPair(b);
  return left.red===right.red&&left.blue===right.blue;
}
export function difficultyName(level?:DifficultySetting):string{
  if(isDifficultyPair(level)){
    if(level.red===level.blue)return difficultyName(level.red);
    return tr('红','紅','Red','赤')+' '+difficultyName(level.red)+' / '+tr('蓝','藍','Blue','青')+' '+difficultyName(level.blue);
  }
  switch(level){
    case 'group':return tr('国赛小组赛','國賽小組賽','Group stage','予選');
    case 'top16':return tr('16 强','16 強','Top 16','ベスト16');
    case 'top8':return tr('8 强','8 強','Top 8','ベスト8');
    case 'final':return tr('决赛','決賽','Final','決勝');
    case 'infinity':return tr('无限','無限','Infinity','無限');
    default:return tr('未记录','未記錄','Not recorded','記録なし');
  }
}
export function savedDifficulty():DifficultySetting{
  try{
    const level=localStorage.getItem(preference);
    if(isAiDifficulty(level))return level;
    if(level){
      const pair:unknown=JSON.parse(level);
      if(isDifficultyPair(pair))return pair.red===pair.blue?pair.red:pair;
    }
  }catch{/* Session only. */}
  return defaultDifficulty;
}
export function rememberDifficulty(level:DifficultySetting){
  try{localStorage.setItem(preference,isAiDifficulty(level)?level:JSON.stringify(level));}catch{/* Session only. */}
}
