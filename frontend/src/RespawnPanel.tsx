import {Check,Coins,Power} from 'lucide-react';
import type {Robot} from './types';
import './pilot.css';

/**
 * The pilot's respawn card, laid out like the referee client's: a title with the countdown, the
 * free-revive bar, and the two ways back side by side — buy the revive now, or take the free one
 * when the bar fills. A red-carded chassis never returns, so it gets its own wording instead of a
 * countdown that would never finish.
 */
export function RespawnPanel({robot,respawnLeft,respawnShare,gold,reviveCost,freePicked=false,fast=false,notice,onBuy,onFree}:{
  robot:Robot;respawnLeft:number;respawnShare:number;gold:number;reviveCost:number;freePicked?:boolean;
  fast?:boolean;notice?:string;
  onBuy:()=>void;onFree:()=>void;
}){
  const penalised=!!robot.red_card;
  const manual=robot.role==='sentry'&&!!robot.sentry_manual_confirmation;
  const ready=robot.respawn_progress+1e-8>=robot.respawn_required;
  const seconds=Math.max(0,respawnLeft);
  const share=Math.min(1,Math.max(0,respawnShare));
  return <div className={`pilot-respawn team-${robot.team}${penalised?' penalised':''}`} role="status"
    data-respawn-panel={robot.team} aria-label={penalised?'已判罚离场':'等待复活'}>
    <div className="respawn-head">
      {/* The dot doubles as a second progress readout, so the card reads at a glance from either end. */}
      <svg className="respawn-ring" viewBox="0 0 20 20" aria-hidden="true" fill="none" strokeWidth="3">
        <circle cx="10" cy="10" r="8" stroke="#33434e"/>
        <circle cx="10" cy="10" r="8" stroke="currentColor" pathLength="100" strokeDasharray="100"
          strokeDashoffset={100-Math.round(share*100)} transform="rotate(-90 10 10)"/>
      </svg>
      <strong>{penalised?'判罚离场':'复活中'}</strong>
      {!penalised&&fast&&<span className="respawn-fast">进度 ×4</span>}
      <em>{penalised?'红牌':manual&&ready&&!freePicked?'待确认':seconds>0?`${seconds}s`:manual&&!ready?'读条中':'返场中'}</em>
    </div>
    {penalised
      ? <div className="respawn-tips"><div>
          <p>本局无法复活。按 P 打开驾驶菜单。</p>
        </div></div>
      : <>
        <div className="respawn-tally"><span>免费复活进度 {Math.round(share*100)}%</span><span>队伍金币 {Math.floor(gold)}</span></div>
        <div className={`respawn-bar${freePicked?' chosen':''}`} role="progressbar" aria-label="免费复活进度" aria-valuemin={0} aria-valuemax={100}
          aria-valuenow={Math.round(share*100)} title={`免费复活进度 ${Math.round(share*100)}%`}>
          <i style={{width:`${share*100}%`}}/>
        </div>
        <div className="respawn-choice">
          <button className="respawn-buy" disabled={gold<reviveCost} onClick={onBuy}
            aria-label={gold<reviveCost?`金币不足：立即复活需 ${reviveCost} 金币`:`花费 ${reviveCost} 金币立即复活`}>
            <Coins size={14}/><b>{gold<reviveCost?`${reviveCost} 金币不足`:`立即复活 · ${reviveCost} 金币`}</b>
          </button>
          <span className="respawn-split" aria-hidden="true"/>
          <button className={`respawn-free${freePicked?' picked':''}`} disabled={manual&&(!ready||freePicked)} aria-pressed={freePicked} aria-keyshortcuts="Y" onClick={onFree}>
            {freePicked?<Check size={13}/>:<Power size={13}/>}<b>{manual?'确认复活':'免费复活'}</b><kbd>Y</kbd>
          </button>
        </div>
        <div className="respawn-tips">
          <p>{manual?'进度满后按 Y 确认免费复活，无指挥费。':'进度满后自动复活。'}恢复 10% 血量，返回己方补给区或基地解除虚弱。</p>
          <p>花费金币可立即满血复活，获得 3 秒无敌和 4 秒功率加成。</p>
        </div>
        {notice&&<small className="respawn-note">{notice}</small>}
      </>}
  </div>;
}
