import {Home,X} from 'lucide-react';
import type {ReactNode} from 'react';
import {tr} from './options';

export function HomeButton({onHome,busy,className=''}:{onHome:()=>void;busy?:boolean;className?:string}){
  const label=tr('返回首页','返回首頁','Home','ホーム');
  return <button type="button" className={'menu-back '+className} data-sound="back"
    title={label} aria-label={label} disabled={busy} onClick={onHome}><Home size={17}/><span>{label}</span></button>;
}

export function MenuBar({className,title,back,busy,children}:{
  className:string;title:string;back:()=>void;busy?:boolean;children?:ReactNode;
}){
  return <header className={'menu-bar '+className}>
    <HomeButton onHome={back} busy={busy}/>
    <h1>{title}</h1>
    {children}
  </header>;
}

export function MenuHeading({id,title,category,home,close,busy}:{
  id?:string;title:string;category:string;home?:()=>void;close?:()=>void;busy?:boolean;
}){
  return <header className="bay-dialog-head">
    {home&&<HomeButton onHome={home} busy={busy}/>}
    <div><div className="bay-overline"><i/>{category}</div><h2 id={id}>{title}</h2></div>
    {close&&<button type="button" className="menu-close" data-sound="back" aria-label={tr('关闭','關閉','Close','閉じる')} onClick={close}><X size={18}/></button>}
  </header>;
}
