import type {ReactNode} from 'react';

export function Mark(){
  return <svg className="bay-mark" viewBox="0 0 60 54" aria-hidden>
    <path fill="currentColor" d="M0 53 26 1h8l26 52H47L30 18 13 53Z"/>
    <path fill="var(--signal)" d="M22 43l5-10h13l-5 10Z"/>
  </svg>;
}

export function Wordmark(){
  return <svg className="soul-word" viewBox="0 0 521 92" aria-hidden>
    <defs><linearGradient id="soul-light" x2="0" y2="1">
      <stop stopColor="#fff"/><stop offset=".5" stopColor="#e3dbfc"/><stop offset="1" stopColor="#a884ff"/>
    </linearGradient></defs>
    <g transform="translate(17 2) skewX(-10)" fill="url(#soul-light)">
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

export function Loading({message,step=0,detail,children,complete=false}:{
  message:string;step?:number;detail?:string;children?:ReactNode;complete?:boolean;
}){
  return <div className={'bay-wait soul-load'+(complete?' is-ready':'')} role="status" aria-live="polite">
    <div className="soul-orbit" aria-hidden><span/><span/><span/><Mark/></div>
    <div className="soul-load-copy">
      <div className="soul-load-label">ARTINX-Soul <span>{detail??'ROBOTICS SIMULATOR'}</span></div>
      <strong>{message}</strong>
      <div className="soul-track" aria-hidden>{[1,2,3,4].map(i=><span key={i} className={i<=step?'done':i===step+1?'active':''}/>)}</div>
      <div className="soul-load-actions">{children}</div>
    </div>
  </div>;
}
