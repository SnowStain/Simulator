import * as THREE from 'three';
import type {Arena} from './types';

// Single static atlas for the entire building. No second render of the
// match and no live enemy positions on the overhead screens.
export function hallAtlas(year:string,arena?:Arena){
  const canvas=document.createElement('canvas');
  canvas.width=canvas.height=2048;
  const c=canvas.getContext('2d')!;
  let seed=739;
  const rand=()=>((seed=(1664525*seed+1013904223)>>>0)/4294967296);
  function fill(x:number,y:number,w:number,h:number,color:string|CanvasGradient){
    c.fillStyle=color;c.fillRect(x,y,w,h);
  }
  function label(text:string,x:number,y:number,size:number,color:string,italic=false){
    c.fillStyle=color;c.textAlign='center';c.textBaseline='middle';
    c.font=(italic?'italic ':'')+'900 '+size+'px "Arial","Microsoft YaHei",sans-serif';
    c.fillText(text,x,y);
  }
  function fade(y:number,h:number,top:string,bottom:string){
    const g=c.createLinearGradient(0,y,0,y+h);
    g.addColorStop(0,top);g.addColorStop(1,bottom);
    return g;
  }
  function dot(x:number,y:number,r:number,color:string){
    c.beginPath();c.arc(x,y,r,0,Math.PI*2);c.fillStyle=color;c.fill();
  }
  fill(0,0,2048,2048,'#12121a');
  // Seat backs, risers, aisle lights and the audience are viewed from
  // across the arena. Keep their detail in mipmaps rather than thousands of boxes.
  for(let row=0;row<12;row++){
    const y=row*42+5;
    fill(0,y,2048,42,fade(y,42,'#0c0b11','#272027'));
    for(let k=0;k<48;k++){
      const x=4+k*42.6;
      if(k%24<3){
        fill(x,y,44,39,'#2c2630');fill(x,y+3,44,3,'#574f4d');
        if(k%24===0&&row%2===0)fill(x+3,y+4,10,3,'#e1af74');
        continue;
      }
      const v=Math.round(53+rand()*46);
      fill(x,y+5,37,34,'rgb('+v+',24,29)');
      fill(x,y+5,37,2,'#a54b48');fill(x,y+29,37,7,'#341820');
      if(rand()<.62){
        const dx=x+17+(rand()-.5)*8,dy=y+11+rand()*6;
        dot(dx,dy+23,16,['#181724','#0f101a','#463947','#252334','#393146'][Math.floor(rand()*5)]);
        dot(dx,dy,9,'#171319');dot(dx,dy+3,6,'#594042');
        if(rand()<.045)fill(dx+6,dy+12,3,5,'#b6d7ff');
      }
    }
  }
  fill(0,0,2048,512,fade(0,512,'#08061594','#190e201f'));
  // Glazed concourse, doorways and glass rail.
  fill(0,512,2048,256,fade(512,256,'#453c41','#151319'));
  for(let i=0;i<8;i++){
    const x=i*256;
    fill(x+8,546,234,180,fade(546,180,'#15131a','#343339'));
    fill(x+8,546,234,6,'#7e6d62');fill(x,530,14,222,'#62565b');
    fill(x+119,550,8,176,'#16121c');
    if(i%2===0){
      fill(x+32,587,187,140,'#090b10');fill(x+99,578,46,7,'#52cc9c');
      fill(x+61,714,141,7,'#766567');
    }else for(let j=0;j<8;j++)fill(x+17+rand()*205,615+rand()*80,12,4,'#746363');
  }
  for(const y of [668,706,737])fill(0,y,2048,5,'#625f69');
  for(let x=0;x<2048;x+=64)fill(x,668,3,79,'#29252b');
  // Midnight blue and gold in the supplied finals photograph.
  fill(0,768,2048,128,fade(768,128,'#5d5186','#272856'));
  for(const y of [775,885])fill(0,y,2048,4,'#ffda95');
  label('ROBOMASTER  '+year,429,837,76,'#fff9ef',true);
  fill(862,795,457,74,'#ffcf7e');label('THE FINALS',1086,836,61,'#242140',true);
  label('机器人大师赛',1667,834,68,'#ffdc97',true);
  fill(0,896,2048,128,fade(896,128,'#233553','#11172c'));
  for(let i=0;i<2;i++){
    label('ROBOMASTER',335+i*1024,963,74,'#afc2e4',true);
    label(year,820+i*1024,963,83,'#ba945d',true);
  }

  // Score cube. Draw the actual season geometry, including ramps and walls.
  c.save();c.translate(0,1024);
  fill(0,0,1024,576,fade(0,576,'#23263e','#080b1a'));
  fill(0,0,513,66,'#b43037');fill(512,0,512,66,'#215bab');
  label('RED',105,36,35,'#fff7f1',true);label('BLUE',918,36,35,'#f4f9ff',true);
  fill(281,0,462,66,'#181927');label('ROBOMASTER  '+year,512,36,31,'#f8deb3',true);
  if(arena){
  c.save();c.translate(99,77);c.scale(826/arena.width,422/arena.height);
  fill(0,0,arena.width,arena.height,'#4e5469');
  c.lineWidth=.042;c.strokeStyle='#f2ebe1';
  for(const t of arena.terrain){
    if(t.elevation<=0)continue;
    c.fillStyle=t.kind==='ramp'?'#828496':'#a0a3b0';c.beginPath();
    if(t.polygon)t.polygon.forEach(([x,y])=>c.lineTo(x,y));
    else c.rect(t.x,t.y,t.w,t.h);
    c.closePath();c.fill();c.stroke();
  }
  for(const w of arena.obstacles){
    c.save();c.translate(w.x+w.w/2,w.y+w.h/2);c.rotate(w.rotation||0);
    fill(-w.w/2,-w.h/2,w.w,w.h,'#24293a');c.strokeRect(-w.w/2,-w.h/2,w.w,w.h);c.restore();
  }
  for(const z of arena.zones){
    if(!z.radius||z.radius>3)continue;
    c.strokeStyle=z.x<arena.width/2?'#ff9481':'#94caff';
    c.lineWidth=.1;c.beginPath();c.arc(z.x,z.y,z.radius,0,Math.PI*2);c.stroke();
  }
  c.restore();
  }else label('RM',512,278,170,'#ffda96',true);
  for(let i=0;i<6;i++){
    const y=82+69*i;
    for(const x of [14,943]){
      fill(x,y,66,59,x===14?'#842f43':'#284e8d');
      for(let k=0;k<3;k++)fill(x+9,y+12+k*13,42-k*8,6,'#d7deeb');
    }
  }
  label('RMUC     /     THE FINALS',512,541,31,'#ffda96',true);
  c.restore();
  // Pennants and underside medallion.
  for(let i=0;i<2;i++){
    const x=1056+240*i;
    fill(x,1024,210,640,fade(1024,640,i?'#c99448':'#3564a5',i?'#774021':'#142952'));
    c.strokeStyle='#eddfbf';c.lineWidth=4;c.strokeRect(x+10,1034,190,620);
    label('RM',x+105,1114,68,'#fff7e4',true);
    [...(i?'冠军':'大师赛')].forEach((ch,k)=>label(ch,x+105,1232+k*83,70,'#fff2d1'));
    label(year,x+105,1558,67,'#ffe6b5',true);
    label('UNIVERSITY',x+105,1610,24,'#fff6dc');
  }
  fill(0,1620,860,420,fade(1620,420,'#202552','#514579'));
  for(let i=0;i<6;i++){
    c.beginPath();c.ellipse(430,1830,309+i*19,125+i*11,0,0,Math.PI*2);
    c.strokeStyle=i===2?'#e2b363':'#776689';c.lineWidth=i===2?6:2;c.stroke();
  }
  label('RM',430,1801,174,'#ffc762',true);label('THE FINALS',430,1910,52,'#fff0bf',true);
  fill(1670,1700,360,332,'#ffffff');
  const map=new THREE.CanvasTexture(canvas);map.colorSpace=THREE.SRGBColorSpace;
  map.anisotropy=4;
  return map;
}
