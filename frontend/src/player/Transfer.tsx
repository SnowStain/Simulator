import type {ReactNode} from 'react';
import './transfer.css';

// The matching first paint lives in index.html, before the JS bundle is available.
export function Transfer({title,detail,children,failed=false}:{title:string;detail?:string;children?:ReactNode;failed?:boolean}){
  return <div className="soul-transfer">
    <div className="transfer-inner">
      <div className="transfer-brand">ARTINX<span>Soul</span></div>
      <strong role={failed?'alert':'status'}>{title}</strong>
      {!failed&&<progress aria-label="加载进度"/>}
      <small>{detail}</small><div className="transfer-actions">{children}</div>
    </div>
  </div>;
}
