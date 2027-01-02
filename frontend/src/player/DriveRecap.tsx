import type {ReactNode} from 'react';
import {ControlScore} from '../ControlScore';
import {verdict} from '../matchStats';
import {competitionTitle,isLeague,PLAYER_TEAM_NAMES,type Frame,type Robot,type TeamId,type Season} from '../types';
import {clock} from './formation';
import {difficultyName,type DifficultySetting} from './aiDifficulty';

export function DriveRecap({frame,robot,config,error,result,children}:{
  frame:Frame;robot?:Robot;config:{season:Season;map?:string;team:TeamId;slot:number;spectate?:boolean;ai_difficulty?:DifficultySetting};
  error?:string|null;result:string;children:ReactNode
}){
  return <div className="drive-recap"><div>
      <div className="bay-caption">{competitionTitle(config.season,config.map)}　/　{config.spectate?'纯观战':PLAYER_TEAM_NAMES[config.team]+' '+config.slot+' 号'}{config.ai_difficulty&&'　/　AI '+difficultyName(config.ai_difficulty)}</div>
      <h2>{result}</h2>
      <ControlScore frame={frame}/>
      {isLeague(frame)&&!error&&<p>{verdict(frame).detail}</p>}
      {error&&<p>{error}</p>}
      <div className="drive-stats"><span>对局时间<strong>{clock(frame.time)}</strong></span>
        <span>个人击毁<strong>{robot?.kills}</strong></span><span>个人伤害<strong>{robot&&Math.round(robot.damage)}</strong></span></div>
      {children}
    </div></div>;
}
