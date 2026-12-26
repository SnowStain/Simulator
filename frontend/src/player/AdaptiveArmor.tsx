// Use match time, so the hint survives dropped frames and stops while paused.
export function ArmorNotice({x,y,fraction,age,level}:{x:number;y:number;fraction:number;age:number;level?:number}){
  if(age<0||age>=5)return null;
  const radius=Math.sqrt(135*125*fraction/Math.PI);
  const label=(x<45?'左':x>90?'右':'')+(y>125*2/3?'上':y<125/3?'下':'')||'中央';
  return <div className="radar-notice" role="status" style={{opacity:Math.min(1,(5-age)*2)}}>
    <svg viewBox="0 0 135 125" aria-label="己方装甲加固区域">
      <path d="M45 0V125M90 0V125M0 41.67H135M0 83.33H135" stroke="#527082" strokeWidth="1.5" strokeDasharray="4 4"/>
      <circle cx={x} cy={125-y} r={radius} fill="#47e6c952" stroke="#65f5dc" strokeWidth="2.5"/>
      <circle cx={x} cy={125-y} r="4.5" fill="#fff"/>
    </svg>
    <div><strong>雷达加固 · {label}{level!=null&&<small>干扰波 {level} 级</small>}</strong>
      <div className="radar-dimensions">
        <span>中心 {Math.round(x)} × {Math.round(y)} mm</span>
        <span>半径 {Math.round(radius)} mm</span>
      </div>
      <span>圈内 ×0.5　圈外 ×1.5</span>
    </div>
  </div>;
}
