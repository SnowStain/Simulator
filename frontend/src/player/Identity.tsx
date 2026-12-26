import {memo,useId,type ReactNode} from 'react';

export function Mark(){
  return <svg className="bay-mark" viewBox="0 0 60 54" aria-hidden>
    <path fill="currentColor" d="M0 53 26 1h8l26 52H47L30 18 13 53Z"/>
    <path fill="var(--signal)" d="M22 43l5-10h13l-5 10Z"/>
  </svg>;
}

export function Wordmark(){
  const id=useId();
  return <svg className="soul-word" viewBox="0 0 521 92" aria-hidden>
    <defs><linearGradient id={id} x2="0" y2="1">
      <stop stopColor="#fff"/><stop offset=".5" stopColor="#e3dbfc"/><stop offset="1" stopColor="#a884ff"/>
    </linearGradient></defs>
    <g transform="translate(17 2) skewX(-10)" fill={'url(#'+id+')'}>
      <path d="M0 88 44 0H64L108 88H82L54 29 25 88Z"/>
      <path fill="#afff00" d="M39 73 48 55H73L64 73Z"/>
      <path d="M104 37H143V54H104Z"/>
      <path d="M238 0H165L148 17V42L161 54H213V67H148V88H222L238 72V46L225 34H173V21H238Z"/>
      <path fillRule="evenodd" d="M262 0H324L341 17V71L324 88H262L245 71V17ZM275 21 270 26V62L275 67H311L316 62V26L311 21Z"/>
      <path d="M349 0H374V62L379 67H405L410 62V0H435V71L418 88H366L349 71Z"/>
      <path d="M444 0H469V67H517V88H444Z"/>
    </g>
  </svg>;
}

// Brush lettering for the team signature, separate from the simulator's title.
export function Signature(){
  return <svg className="soul-sign" viewBox="0 0 600 116" aria-label="ARTINX" role="img">
    <g fill="currentColor" fillRule="evenodd">
      <path d="M1 68 98 17 66 37 112 13 111 18 121 14 130 27 129 34 138 52 132 81 125 87 119 78 103 75 83 76 11 111 5 108 0 99 12 88 61 47ZM53 84 85 68 73 70ZM88 55 118 58 114 38Z"/>
      <path d="M146 41 152 32 151 28 168 25Q208 11 225 26L228 33 223 43 181 60 218 81 221 89 212 93 166 73 162 80 150 83 147 75 150 57 144 54ZM171 40 168 49 204 35Z"/>
      <path d="M237 31 246 24 308 18 303 24 316 24 309 33 280 39 268 73 260 76 246 73 254 43 233 45 232 37Z"/>
      <path d="M310 38 323 24 355 17 351 26 357 26 351 34 338 38 329 61 345 61 337 72 299 79 297 68 309 64 319 39Z"/>
      <path d="M360 73 358 67 386 25 394 19 399 23 412 50 440 20 453 16 451 23 456 25 448 37 417 69 406 68 393 44 371 75Z"/>
      <path d="M465 22 526 8 495 18 535 7 529 13 501 26 514 30 564 13 562 17 573 21 563 28 536 36Q580 46 596 61L598 75 589 80Q480 68 371 87L380 82 206 101 216 94 428 67 476 42 455 31ZM471 62 564 61 512 47Z"/>
    </g>
  </svg>;
}

// Orthographic latitude and longitude lines with the pole tipped towards the viewer.
export const Orbit=memo(function Orbit(){
  return <svg className="soul-globe" viewBox="-310 -310 620 620" fill="none" aria-hidden>
    <g transform="rotate(24)" stroke="currentColor" strokeWidth=".65">
      <circle r="222"/>
      {Array.from({length:17},(_,i)=>{
        const a=Math.PI*(i-8)/18,r=222*Math.cos(a);
        return <ellipse key={i} cy={211*Math.sin(a)} rx={r} ry={r*.31}/>;
      })}
      {Array.from({length:20},(_,i)=>{
        const a=Math.PI*i/20;
        return <circle key={i} r="222" transform={`matrix(${Math.cos(a)} ${.31*Math.sin(a)} 0 .95 0 0)`}/>;
      })}
      <circle r="235" strokeDasharray=".7 6" strokeWidth="3"/>
      <circle r="251" strokeDasharray="18 6 1 6 1 6 93 12" strokeWidth="1"/>
    </g>
    <g transform="rotate(-24)" stroke="currentColor">
      <ellipse rx="319" ry="94"/>
      <ellipse rx="332" ry="105" strokeDasharray="2 6"/>
      <path className="orbit-trace" d="M-319 0a319 94 0 1 0 638 0 319 94 0 1 0-638 0" pathLength="100"/>
      <path fill="var(--signal)" stroke="none" d="M319-12 322-3 331 0 322 3 319 12 316 3 307 0 316-3Z"/>
    </g>
  </svg>;
});

export function Backdrop(){
  return <div className="soul-sky" aria-hidden>
    <div className="soul-beams"/><Orbit/><div className="soul-dust"/><div className="soul-horizon"/>
  </div>;
}

export function Loading({message,step=0,detail,children,complete=false}:{
  message:string;step?:number;detail?:string;children?:ReactNode;complete?:boolean;
}){
  return <div className={'bay-wait soul-load'+(complete?' is-ready':'')} role="status" aria-live="polite">
    <Backdrop/>
    <div className="soul-load-brand" aria-hidden><Mark/><Signature/></div>
    <div className="soul-load-copy">
      <div className="soul-load-label">ARTINX-Soul <span>{detail??'ROBOTICS SIMULATOR'}</span></div>
      <strong>{message}</strong>
      <div className="soul-track" aria-hidden>{[1,2,3,4].map(i=><span key={i} className={i<=step?'done':i===step+1?'active':''}/>)}</div>
      <div className="soul-load-actions">{children}</div>
    </div>
  </div>;
}
