import {Infinity as InfinityIcon,ChevronDown,RotateCcw,X,Zap} from 'lucide-react';
import {useId,useLayoutEffect,useRef,useState,type CSSProperties,type PointerEvent} from 'react';
import {createPortal} from 'react-dom';
import {aiLevels,changeLevel,defaultDifficulty,difficultyName,difficultyPair,isAiDifficulty,isDifficultyPair,
  type AiDifficulty,type DifficultyScope,type DifficultySetting} from './aiDifficulty';
import {tr} from './options';
import './difficultyPicker.css';

function hint(level:AiDifficulty){
  switch(level){
    case 'group':return tr('适合练车，失误后有时间调整','適合練車，失誤後有時間調整','Practice with time to recover from mistakes','練習向け。失敗しても立て直せる');
    case 'top16':return tr('队友会接应，对手会抓落单','隊友會接應，對手會抓落單','Allies back you up. Enemies punish isolated players.','味方が援護し、敵は孤立した機体を狙う');
    case 'top8':return tr('分路夹击，飞镖配合进场','分路夾擊，飛鏢配合進場','Flanking attacks timed with darts','挟撃とダーツを合わせて攻める');
    case 'final':return tr('连续施压，短暂缺口也会被利用','連續施壓，短暫缺口也會被利用','Continuous pressure on even the smallest opening','攻勢が続き、わずかな隙も突かれる');
    case 'infinity':return tr('人机非常智能，遭遇即集火','人機非常智能，遭遇即集火','Highly intelligent AI with immediate focus fire','極めて賢い AI が接敵と同時に集中砲火');
  }
}

type Props={value?:DifficultySetting;teams?:boolean;disabled:boolean;room?:boolean;onChange:(level:DifficultySetting)=>void};
const shortName=(level:AiDifficulty)=>level==='group'?tr('小组赛','小組賽','Group','予選'):difficultyName(level);
function scopeName(scope:DifficultyScope){
  return scope==='both'?tr('双方','雙方','Both','両方'):scope==='red'?tr('红方','紅方','Red','赤'):tr('蓝方','藍方','Blue','青');
}
const last=aiLevels.length-1;
const regular=aiLevels.slice(0,last),final=regular.length-1;
const limit=(n:number)=>Math.min(last,Math.max(0,n));
const holdMs=2000;

function LevelSlider({value:setting,onChange,room,teams,close,title}:Pick<Props,'onChange'|'room'|'teams'>&{
  value:DifficultySetting;close:()=>void;title:string
}){
  const pair=difficultyPair(setting);
  const [scope,setScope]=useState<DifficultyScope>(pair.red===pair.blue?'both':'red');
  const merging=scope==='both'&&pair.red!==pair.blue;
  const value=scope==='blue'?pair.blue:merging&&pair.red==='infinity'?pair.blue:pair.red;
  const rail=useRef<HTMLDivElement>(null);
  const special=useRef<HTMLButtonElement>(null);
  const drag=useRef<{id:number;left:number;width:number;offset:number;extra:number;special:boolean;since:number|null}|null>(null);
  const frame=useRef(0);
  const [preview,setPreview]=useState<number|null>(null);
  const [confirm,setConfirm]=useState(false);
  const prompting=useRef(false);
  useLayoutEffect(()=>{
    if(prompting.current&&!confirm)special.current?.focus({preventScroll:true});
    prompting.current=confirm;
  },[confirm]);
  const index=aiLevels.indexOf(value),position=preview??index;
  const merge=Math.max(0,position-final);
  const charging=drag.current?.since!=null&&position<last;
  const selected=aiLevels[Math.round(position)],description=useId();
  const previous=useRef(index),sweep=useRef<HTMLSpanElement>(null);
  useLayoutEffect(()=>{
    const next=aiLevels.indexOf(selected);
    if(sweep.current&&next!==previous.current)
      sweep.current.dataset.direction=next>previous.current?'up':'down';
    previous.current=next;
  },[selected]);
  useLayoutEffect(()=>{
    const reset=()=>cancel();
    window.addEventListener('blur',reset);
    return()=>{
      window.removeEventListener('blur',reset);
      cancelAnimationFrame(frame.current);
      drag.current=null;
    };
  },[]);
  function charge(since:number){
    const progress=Math.min(1,(performance.now()-since)/holdMs);
    return progress>=1?last:final+.15+.32*progress*progress;
  }
  function advance(){
    const since=drag.current?.since;
    if(since==null)return;
    const n=charge(since);
    setPreview(n);
    if(n<last)frame.current=requestAnimationFrame(advance);
  }
  function point(e:PointerEvent){
    const d=drag.current;
    if(!d||e.pointerId!==d.id)return null;
    const x=e.clientX-d.left-d.offset;
    const t=Math.min(1,(x-d.width)/d.extra);
    // Only a pull from the regular track needs a hold. Keep a small gap
    // between start and release thresholds so finger jitter doesn't restart it.
    if(!d.special&&index!==last&&t>=(d.since===null ? .68 : .56)){
      if(d.since===null){
        d.since=performance.now();
        frame.current=requestAnimationFrame(advance);
      }
      return charge(d.since);
    }
    if(d.since!==null){cancelAnimationFrame(frame.current);d.since=null;}
    if(t<=0)return limit(x*final/d.width);
    return final+(d.special||index===last?t:Math.min(.15,t*.23));
  }
  function cancel(){
    cancelAnimationFrame(frame.current);
    drag.current=null;
    setPreview(null);
  }
  function select(next:AiDifficulty){
    cancel();
    setConfirm(false);
    if(merging||next!==value)onChange(changeLevel(setting,scope,next));
  }
  function start(e:PointerEvent<HTMLElement>){
    if(!e.isPrimary||e.button!==0||drag.current||!rail.current||!special.current)return;
    const {left,width}=rail.current.getBoundingClientRect();
    const end=special.current.getBoundingClientRect(),extra=end.left+end.width/2-left-width;
    if(width<=0||extra<=0)return;
    setConfirm(false);
    e.currentTarget.setPointerCapture(e.pointerId);
    e.currentTarget.focus({preventScroll:true});
    const direct=e.currentTarget===special.current;
    const offset=direct?e.clientX-end.left-end.width/2:
      (e.target as Element).closest('.ai-level-thumb')?e.clientX-left-index*width/final:0;
    drag.current={id:e.pointerId,left,width,offset,extra,special:direct,since:null};
    if(!direct)setPreview(point(e));
  }
  return <section data-level={selected} onKeyDown={e=>{
    e.stopPropagation();
    if(e.key==='Escape'&&drag.current){e.preventDefault();cancel();}
    else if(e.key==='Escape'&&confirm){e.preventDefault();setConfirm(false);}
  }}>
    <header inert={confirm}>
      <span className="ai-level-caption"><Zap size={17} aria-hidden/>{title}</span>
      <h2 key={selected}>{merging&&preview===null?tr('统一设置','統一設定','Set both','一括設定'):difficultyName(selected)}</h2>
      <div className="ai-level-actions"><button type="button" className="ai-level-reset" disabled={!merging&&value===defaultDifficulty}
        title={tr('恢复默认难度','恢復預設難度','Reset difficulty','既定の難易度に戻す')+' · '+difficultyName(defaultDifficulty)}
        onClick={()=>select(defaultDifficulty)}><RotateCcw size={19} aria-hidden/></button>
        <button type="button" className="ai-level-close" aria-label={tr('关闭','關閉','Close','閉じる')} onClick={close}><X size={20}/></button></div>
    </header>
    {teams&&<div className="ai-level-teams" role="group" inert={confirm} aria-label={tr('设置对象','設定對象','Apply to','対象')}>
      {(['both','red','blue'] as const).map(side=><button key={side} type="button" data-side={side}
        aria-pressed={scope===side} onClick={()=>{cancel();setScope(side);}}>
        <span>{scopeName(side)}</span>{side!=='both'&&<b>{shortName(pair[side])}</b>}
      </button>)}
    </div>}
    <p id={description} className="ai-level-hint" aria-live="polite"><span key={selected}>{charging
      ?tr('拉住 2 秒，解锁无限','拉住 2 秒，解鎖無限','Hold for 2 seconds to unlock Infinity','2 秒間押し続けると無限を解放')
      :merging&&preview===null?tr('选一档，同时应用到红蓝双方','選一檔，同時套用到紅藍雙方','Choose a level for both teams','両チームに設定する難易度を選択'):hint(selected)}</span></p>
    <div className="ai-level-controls" inert={confirm} data-charging={charging}
      onPointerMove={e=>{const n=point(e);if(n!==null&&(!drag.current?.special||n<final+.5))setPreview(n);}}
      onPointerUp={e=>{
        const n=point(e);
        if(n===null)return;
        if(drag.current?.special&&Math.round(n)===last&&value!=='infinity'){
          cancel();setConfirm(true);
        }else select(aiLevels[Math.round(n)]);
      }}
      onLostPointerCapture={e=>{if(drag.current?.id===e.pointerId)cancel();}}
      onPointerCancel={e=>{if(drag.current?.id===e.pointerId)cancel();}}>
      <div className="ai-level-track" role="slider" tabIndex={0} aria-label={teams?scopeName(scope)+' · '+title:title}
        aria-valuemin={1} aria-valuemax={aiLevels.length} aria-valuenow={Math.round(position)+1}
        aria-valuetext={difficultyName(selected)} aria-describedby={description}
        data-dragging={preview!==null} style={{'--merge':merge,'--stretch':Math.min(merge/.115,(1-merge)/.885),
          '--progress':'calc('+Math.min(position/final,1)*100+'% + var(--merge) * (var(--knob) + var(--gap)))'} as CSSProperties}
        onPointerDown={start}
        onKeyDown={e=>{
          if(e.key==='Enter'||e.key===' '){e.preventDefault();close();return;}
          const next=({ArrowLeft:index-1,ArrowDown:index-1,ArrowRight:index+1,ArrowUp:index+1,
            Home:0,End:last} as Record<string,number>)[e.key];
          if(typeof next==='number'){e.preventDefault();select(aiLevels[limit(next)]);}
        }}>
        <div ref={rail} className="ai-level-rail" aria-hidden>
          <div className="ai-level-fill"><span ref={sweep} key={selected}/></div>
          {regular.map((level,i)=><i key={level} style={{left:i/final*100+'%'}}/>)}
          <div className="ai-level-thumb"/>
        </div>
      </div>
      <button ref={special} className="ai-level-infinity" type="button" data-ai-level="infinity"
        aria-label={difficultyName('infinity')} aria-pressed={selected==='infinity'} onPointerDown={start}
        onClick={e=>{if(!e.detail&&value!=='infinity')setConfirm(true);}}>
        <InfinityIcon size={26} strokeWidth={1.4} aria-hidden/>
        {charging&&<svg className="ai-level-charge" viewBox="0 0 48 48" aria-hidden>
          <circle cx="24" cy="24" r="22" pathLength="1" strokeDasharray="1"
            strokeDashoffset={1-Math.sqrt(Math.max(0,(merge-.15)/.32))}/>
        </svg>}
      </button>
      <div className="ai-level-stops">
        {regular.map((level,i)=><button key={level} type="button" data-ai-level={level}
          style={{left:i/final*100+'%'}} aria-pressed={selected===level} aria-label={difficultyName(level)}
          onClick={()=>select(level)}>{shortName(level)}</button>)}
      </div>
    </div>
    {confirm&&<div className="ai-level-confirm" role="alertdialog" aria-labelledby={description+'-ask'}>
      <strong id={description+'-ask'}>{tr('人机非常智能，真的要解锁无限难度嘛','人機非常智能，真的要解鎖無限難度嘛','The AI is extremely smart. Unlock Infinity?','AI は極めて賢いです。無限を解放しますか？')}</strong>
      <button type="button" autoFocus onClick={()=>setConfirm(false)}>{tr('取消','取消','Cancel','キャンセル')}</button>
      <button type="button" className="ai-level-unlock" onClick={()=>select('infinity')}>{tr('解锁无限','解鎖無限','Unlock Infinity','無限を解放')}</button>
    </div>}
    <p className="ai-level-note">{room?tr('房主更改后，所有玩家需重新准备。','房主更改後，所有玩家需重新準備。','Everyone must ready up again after a change.','変更後は全員が再度準備する必要があります。'):
      tr('难度仅影响 AI，开赛后锁定。','難度僅影響 AI，開賽後鎖定。','Only affects AI. Locked at match start.','AI のみ対象。試合開始後の変更はできません。')}</p>
  </section>;
}

export function DifficultyPicker({value,disabled,room,teams,onChange}:Props){
  const dialog=useRef<HTMLDialogElement>(null);
  const trigger=useRef<HTMLButtonElement>(null);
  const [opened,setOpened]=useState(false);
  const noun=tr('难度','難度','difficulty','難易度'),title='AI '+noun;
  const available=isAiDifficulty(value)||isDifficultyPair(value);
  const label=available?difficultyName(value):tr('需更新服务端','需更新服務端','Update server','サーバー更新が必要');
  const readOnly=disabled||!available;
  useLayoutEffect(()=>{
    if(readOnly){setOpened(false);return;}
    const button=trigger.current,panel=dialog.current;
    if(!opened||!panel||!button)return;
    panel.showModal();
    function place(){
      if(!button||!panel?.open)return;
      const b=button.getBoundingClientRect(),p=panel.getBoundingClientRect();
      const zoom=p.width/parseFloat(getComputedStyle(panel).width)||1;
      const gap=8,top=b.top-gap-p.height,bottom=b.bottom+gap;
      const x=Math.min(innerWidth-p.width-gap,b.left+(b.width-p.width)/2);
      const y=top>=gap||b.top>innerHeight-b.bottom?top:bottom;
      panel.style.left=Math.max(gap,x)/zoom+'px';
      panel.style.top=Math.max(gap,Math.min(innerHeight-gap-p.height,y))/zoom+'px';
    }
    place();
    const observer=new ResizeObserver(place);
    observer.observe(panel);
    observer.observe(button);
    window.addEventListener('resize',place);
    window.addEventListener('scroll',place,true);
    panel.querySelector<HTMLElement>('[role=slider]')?.focus({preventScroll:true});
    return()=>{
      observer.disconnect();
      window.removeEventListener('resize',place);
      window.removeEventListener('scroll',place,true);
    };
  },[opened,readOnly]);
  return <>
    <button ref={trigger} className="ai-level-trigger" data-level={isDifficultyPair(value)?'split':value} type="button" disabled={readOnly} aria-haspopup="dialog"
      aria-label={title+' · '+label} title={isAiDifficulty(value)?hint(value):label} onClick={()=>setOpened(true)}>
      <span>AI{!isDifficultyPair(value)&&<span> {noun}</span>}</span>
      {isDifficultyPair(value)?<b className="ai-level-split">{(['red','blue'] as const).map(side=>
        <span key={side} data-side={side}>{scopeName(side)} {shortName(value[side])}</span>)}</b>:<b>{label}</b>}
      {!readOnly&&<ChevronDown size={15} aria-hidden/>}
    </button>
    {opened&&!readOnly&&typeof document!=='undefined'&&createPortal(<dialog ref={dialog} className="ai-level-sheet" aria-label={title}
      onClose={()=>setOpened(false)} onClick={event=>{if(event.target===dialog.current)dialog.current?.close();}}>
      <LevelSlider value={value} teams={teams||isDifficultyPair(value)} room={room} title={title} close={()=>dialog.current?.close()} onChange={onChange}/>
    </dialog>,document.body)}
  </>;
}
