import * as THREE from 'three';

// Match IDs survive replay seeks, reconnects and the post-match camera change.
// The solo engine's simulation seed is constant, so leave it out of this choice.
export const stations=['华南站','重庆站','东北站','华北站'] as const;
type Station=typeof stations[number];
export function leagueStation(matchId:string):Station{
  let hash=0;
  for(let i=0;i<matchId.length;i++)hash=(Math.imul(hash,31)+matchId.charCodeAt(i))>>>0;
  return stations[hash%stations.length];
}

type Point=[number,number,number];
const dark=0x191a24,steel=0x565863,white=0xe7e6eb,red=0xd13952,blue=0x3968cc;
const floor=-.045;
const rgb=new THREE.Color();
class Shell {
  positions:number[]=[];colours:number[]=[];indices:number[]=[];
  lamps=new Set<number>();
  lamp(a:Point,b:Point,c:Point,d:Point,hex:number,low=1,high=1){
    for(let j=0;j<12;j+=3)this.lamps.add(this.positions.length+j);
    this.quad(a,b,c,d,hex,low,high);
  }
  tube(a:Point,b:Point,w:number,hex:number){
    const [x,y,z]=a,[u,v,t]=b;
    this.quad([x-w,y,z],[x+w,y,z],[u+w,v,t],[u-w,v,t],hex,.65,1);
    this.quad([x,y-w,z-w],[x,y+w,z+w],[u,v+w,t+w],[u,v-w,t-w],hex,.54,.89);
  }
  quad(a:Point,b:Point,c:Point,d:Point,hex:number,low=1,high=1){
    rgb.setHex(hex);
    const i=this.positions.length/3;
    this.positions.push(...a,...b,...c,...d);
    for(const k of [low,low,high,high])this.colours.push(rgb.r*k,rgb.g*k,rgb.b*k);
    this.indices.push(i,i+1,i+2,i,i+2,i+3);
  }
  box(x:number,y:number,z:number,w:number,h:number,d:number,hex:number){
    const l=x-w/2,r=x+w/2,b=y-h/2,t=y+h/2,f=z+d/2,a=z-d/2;
    for(const v of [a,f])this.quad([l,b,v],[r,b,v],[r,t,v],[l,t,v],hex,.54,.95);
    for(const u of [l,r])this.quad([u,b,a],[u,b,f],[u,t,f],[u,t,a],hex,.43,.77);
    this.quad([l,t,a],[r,t,a],[r,t,f],[l,t,f],hex,1.13,1.13);
    this.quad([l,b,a],[r,b,a],[r,b,f],[l,b,f],hex,.43,.43);
  }
  // Append directly in local coordinates, then turn the new vertices as one
  // block. The stands, staff and equipment have no per-object scene nodes.
  place(x:number,y:number,z:number,yaw:number,draw:()=>void){
    const p=this.positions,start=p.length,c=Math.cos(yaw),s=Math.sin(yaw);
    draw();
    for(let i=start;i<p.length;i+=3){
      const u=p[i],v=p[i+2];
      p[i]=x+c*u+s*v;p[i+1]+=y;p[i+2]=z-s*u+c*v;
    }
  }
  mesh(){
    const g=new THREE.BufferGeometry();
    g.setAttribute('position',new THREE.Float32BufferAttribute(this.positions,3));
    // Neutral exhibition-hall lighting, softer away from the court.
    const packed=new Uint16Array(this.colours.length);
    for(let i=0;i<packed.length;i+=3){
      const x=Math.abs(this.positions[i]),y=this.positions[i+1],z=Math.abs(this.positions[i+2]);
      const rim=Math.max(x/17.8,z/15.5),lit=this.lamps.has(i);
      const level=(1-.21*THREE.MathUtils.smoothstep(rim,.36,1))*(1-.18*THREE.MathUtils.smoothstep(y,1.4,8.8));
      for(let k=0;k<3;k++){
        const shade=level*(k===0?.97:k===1?.96:1);
        const v=this.colours[i+k];
        packed[i+k]=Math.round(Math.min(1,lit?v:v*shade+.0013*(k+1))*65535);
      }
    }
    g.setAttribute('color',new THREE.BufferAttribute(packed,3,true));
    g.setIndex(this.indices);g.computeBoundingSphere();
    return new THREE.Mesh(g,new THREE.MeshBasicMaterial({vertexColors:true,side:THREE.DoubleSide,toneMapped:false}));
  }
}

// A single immutable atlas for all printed boards. Only the central LED wall
// uses a live texture. Padding keeps the strips separate at lower mip levels.
function graphics(){
  const canvas=document.createElement('canvas');canvas.width=1024;canvas.height=1024;
  const c=canvas.getContext('2d')!;
  const uv:number[]=[],p:number[]=[],indices:number[]=[];
  function strip(row:number,title:string,subtitle:string,accent:string,base:string){
    c.save();c.translate(0,row*128);
    const wash=c.createLinearGradient(0,0,1024,0);
    wash.addColorStop(0,accent);wash.addColorStop(.32,base);wash.addColorStop(.72,base);wash.addColorStop(1,accent);
    c.fillStyle=wash;c.fillRect(0,0,1024,128);
    for(let i=0;i<9;i++){
      c.fillStyle='rgba(255,255,255,.1)';
      for(const x of [i*24,824+i*24]){
        c.beginPath();c.moveTo(x-60,128);c.lineTo(x+16,0);c.lineTo(x+33,0);c.lineTo(x-43,128);c.fill();
      }
    }
    c.textAlign='center';c.fillStyle='#fff';
    c.translate(512,0);
    c.scale(row===1||row===2?1.83:row===3?.62:row===7?.77:1,1);
    c.translate(-512,0);
    c.font='900 64px Arial, "Microsoft YaHei", sans-serif';
    c.fillText(title,512,subtitle?76:87,810);
    if(subtitle){c.font='bold 23px Arial, sans-serif';c.fillText(subtitle,512,109);}
    c.restore();
  }
  strip(0,'ROBOMASTER  2027','UNIVERSITY LEAGUE     /     XX站','#8e3b97','#211b3e');
  strip(1,'红 方 操 作 间','','#47232a','#221e23');
  strip(2,'蓝 方 操 作 间','','#22334e','#1e2026');
  strip(3,'RMUL   /   XX站','','#383843','#181a22');
  strip(4,'裁 判 席     /     REFEREE','','#4c5367','#191927');
  strip(5,'入 口     /     ENTRY','','#1c7666','#114842');
  strip(6,'机甲大师高校联盟赛','ROBOMASTER     /     2027','#6746ac','#201d39');
  strip(7,'ROBOMASTER    2027','','#525161','#282836');
  function panel(row:number,x:number,y:number,z:number,w:number,h:number,yaw=0){
    const i=p.length/3,dx=Math.cos(yaw)*w/2,dz=-Math.sin(yaw)*w/2;
    p.push(x-dx,y-h/2,z-dz,x+dx,y-h/2,z+dz,x+dx,y+h/2,z+dz,x-dx,y+h/2,z-dz);
    const top=1-(row*128+5)/1024,bottom=top-118/1024;
    uv.push(.01,bottom,.99,bottom,.99,top,.01,top);
    indices.push(i,i+1,i+2,i,i+2,i+3);
  }
  function mesh(){
    const g=new THREE.BufferGeometry(),map=new THREE.CanvasTexture(canvas);
    map.colorSpace=THREE.SRGBColorSpace;map.anisotropy=4;
    g.setAttribute('position',new THREE.Float32BufferAttribute(p,3));
    g.setAttribute('uv',new THREE.Float32BufferAttribute(uv,2));g.setIndex(indices);
    return new THREE.Mesh(g,new THREE.MeshBasicMaterial({map,toneMapped:false}));
  }
  return {panel,mesh};
}

const shirts=[0x323547,0xd8d5cb,0x363448,0x222632,0x7d92ac,0xb33746,0xebe7e0,0x254b81,0x21202a,0x624896];
// Tapered sections with pre-lit faces. Keep elbows, knees and feet attached
// to the same chair/desk datum even when the spectator leans or turns.
function person(r:Shell,id:number,job:'fan'|'staff'|'operator'|'camera'){
  const seated=job==='fan'||job==='operator',working=job!=='fan',pants=id%4?0x252834:0x455064;
  const shirt=working?(job==='operator'?0x39374c:0x242331):shirts[id%shirts.length];
  const skin=[0xd7a17e,0xffcfa4,0xd6a184,0xe4b995][id%4];
  const hip=seated?.45:.87,neck=hip+.49+(id%5)*.022,lean=job==='operator'?.105:(id%3)*.035;
  function section(y:number,z:number,w:number,d:number,Y:number,Z:number,W:number,D:number,col:number,x=0,X=x,cap=false){
    const a:Point=[x-w,y,z-d],b:Point=[x+w,y,z-d],c:Point=[x+w,y,z+d],e:Point=[x-w,y,z+d];
    const A:Point=[X-W,Y,Z-D],B:Point=[X+W,Y,Z-D],C:Point=[X+W,Y,Z+D],E:Point=[X-W,Y,Z+D];
    r.quad(a,b,B,A,col,.48,.89);r.quad(b,c,C,B,col,.32,.68);
    r.quad(c,e,E,C,col,.55,1);r.quad(e,a,A,E,col,.42,.8);
    if(cap)r.quad(A,B,C,E,col,1.12,1.12);
  }
  section(hip-.045,0,.149,.118,neck-.065,lean,.2,.112,shirt);
  section(neck-.065,lean,.2,.112,neck,lean,.076,.075,shirt);
  const head=lean+.018;
  r.place(0,neck,head,((id*17)%7-3)*(working?.046:.105),()=>{
    const hair=id%6===1?0x49312b:0x211e26;
    section(-.02,0,.056,.056,.064,0,.061,.068,skin);
    section(.037,.019,.058,.069,.169,0,.09,.101,skin);
    section(.157,0,.103,.109,.238,-.012,.071,.078,hair,0,0,true);
    r.quad([-.084,.035,-.063],[.084,.035,-.063],[.103,.166,-.11],[-.103,.166,-.11],hair);
    for(const side of [-1,1]){
      const a=side*.069,b=side*.104;
      r.quad([a,.035,-.064],[a,.061,.019],[b,.167,.089],[b,.166,-.11],hair);
      const u=side*.039,w=id%4?.012:.031;
      r.quad([u-w,.11,.103],[u+w,.11,.103],[u+w,.129,.105],[u-w,.129,.105],0x493834);
    }
    if(!working&&id%5===0)section(-.14,-.107,.096,.049,.17,-.096,.104,.053,hair);
  });
  if(working||id%4===0){
    for(const s of [-1,1])r.quad([0,neck-.26,lean+.121],[s*.019,neck-.26,lean+.121],[s*.111,neck-.02,lean+.093],[s*.09,neck-.02,lean+.093],0xd9494e);
    r.quad([-.049,neck-.36,lean+.123],[.049,neck-.36,lean+.123],[.049,neck-.245,lean+.123],[-.049,neck-.245,lean+.123],white);
  }
  for(const s of [-1,1]){
    const x=s*.095,knee=seated?.31:s*.06;
    section(.065,knee-.055,.055,.058,seated?.46:.87,knee,.073,.076,pants,x,x,true);
    if(seated)section(.418,.18,.076,.19,.527,.18,.07,.19,pants,x,x,true);
    section(0,knee,.068,.123,.092,knee-.024,.061,.093,id%3?0x181921:0xe4e0d8,x,x,true);
    const raised=job==='camera'||(job==='fan'&&id%11===0);
    const elbow=neck-.33,reach=lean+(seated?.165:.088);
    section(elbow,reach,.052,.063,neck-.065,lean,.061,.082,shirt,s*.222,s*.179,true);
    const hand=raised?neck+.07:seated?hip+(working?.36:.11):hip+.019;
    section(elbow,reach,.044,.05,hand,raised?lean+.313:seated?(working?.50:.284):.17,.04,.045,skin,s*.222,s*(raised?.092:.141),true);
  }
  if(job==='operator'){
    r.box(0,neck+.23,head,.24,.037,.048,dark);
    for(const s of [-1,1])r.box(s*.108,neck+.142,head,.051,.147,.104,dark);
  }
  if(job==='fan'&&id%11===0)r.box(0,neck+.12,lean+.35,.17,.092,.022,dark);
}

function chair(r:Shell,col:number){
  r.quad([-.223,.39,-.2],[.223,.39,-.2],[.223,.39,.209],[-.223,.39,.209],col,.47,.96);
  r.quad([-.223,.33,.209],[.223,.33,.209],[.223,.39,.209],[-.223,.39,.209],col,.4,.8);
  r.quad([-.218,.38,-.195],[.218,.38,-.195],[.235,.83,-.264],[-.235,.83,-.264],col,.42,1);
  r.quad([-.235,.83,-.264],[.235,.83,-.264],[.2,.87,-.278],[-.2,.87,-.278],col,1,1.27);
  for(const s of [-1,1]){
    const x=s*.169;
    r.quad([x,0,-.197],[x,0,-.161],[x,.39,.152],[x,.39,.116],steel);
    r.quad([x,0,.16],[x,0,.198],[x,.39,-.139],[x,.39,-.177],steel);
    r.quad([x-.016,0,.18],[x+.016,0,.18],[x+.016,.39,-.16],[x-.016,.39,-.16],steel);
  }
}

function stands(r:Shell,x:number,z:number,yaw:number,rows:number,bank:number,palette:number[],base:number,density:number){
  const pitch=.62,width=(3*bank+4)*pitch;
  r.place(x,floor,z,yaw,()=>{
    for(let j=0;j<rows;j++){
      const h=base+.35*j,u=-j*.86;
      r.box(0,h/2-.025,u,width,h+.05,.86,0x545462);
      r.box(0,h-.045,u+.429,width,.089,.023,0x2e303d);
      for(const side of [-1,1]){
        const a=side*(bank+2)*pitch/2;
        r.box(a,h+.085,u-.21,1.16,.17,.42,0x79787f);
        r.box(a,h+.151,u+.004,1.13,.036,.015,0xe5c769);
      }
      for(let b=0;b<3;b++)for(let i=0;i<bank;i++){
        const v=((b-1)*(bank+2)+i-(bank-1)/2)*pitch;
        const id=((j+7)*241+b*43+i*13+i*j*7+i*i*3+bank*11+palette[0])%997;
        r.place(v,h,u-.06,0,()=>{
          chair(r,palette[b%palette.length]);
          if((id*37)%100<density)person(r,id,'fan');
        });
      }
    }
    for(const side of [-1,1]){
      const a=side*(width/2+.025);
      for(let j=0;j<rows;j++)r.box(a,base+j*.35+.452,-j*.86,.045,.92,.045,steel);
      for(const y of [.52,.89])r.quad([a,base+y,.03],[a,base+y+.046,.03],
        [a,base+y+.046+(rows-1)*.35,-(rows-1)*.86],[a,base+y+(rows-1)*.35,-(rows-1)*.86],0xb9bbc8);
    }
    if(base>.5){
      r.box(0,base-.45,.452,width,.8,.055,0x252334);
      for(let i=-6;i<=6;i++)r.box(i*width/12,base+.44,.43,.037,.91,.037,steel);
      r.box(0,base+.884,.43,width,.054,.06,0xa7a9b4);
    }
  });
}

function desks(r:Shell,x:number,z:number,yaw:number,n:number,team:number,shade:number){
  const width=n*.96;
  r.place(x,floor,z,yaw,()=>{
    const edge=width/2+.12;
    r.quad([-edge,.006,-1.17],[edge,.006,-1.17],[edge,.006,.46],[-edge,.006,.46],shade,1,.78);
    r.box(0,.365,0,width,.73,.76,0x222436);
    r.box(0,.744,0,width+.06,.045,.8,0xdcd5c7);
    r.box(0,.653,.387,width,.034,.019,team);
    for(let i=0;i<n;i++){
      const a=(i-(n-1)/2)*.96;
      r.box(a,1.094,.167,.613,.359,.058,dark);
      r.box(a,1.094,.132,.562,.312,.014,0x354868);
      for(let j=0;j<3;j++){
        const y=1.159-j*.065;
        r.quad([a-.225,y,.123],[a-.061,y,.123],[a-.061,y+.026,.123],[a-.225,y+.026,.123],j===0?team:white);
      }
      r.quad([a+.019,.999,.123],[a+.246,.999,.123],[a+.246,1.194,.123],[a+.019,1.194,.123],0x8a9eb6);
      r.box(a,.896,.213,.064,.241,.055,steel);
      r.box(a,.783,.18,.284,.032,.151,steel);
      r.box(a,.783,-.242,.45,.026,.157,dark);
      r.box(a+.321,.795,-.24,.072,.036,.116,dark);
      r.box(a-.393,.879,-.128,.073,.224,.073,0xbdd6ed);
      r.box(a-.393,1,-.128,.048,.026,.048,team);
      r.place(a,0,-.74,0,()=>{
        chair(r,0x37394b);
        person(r,i+Math.round(Math.abs(x*7)),'operator');
      });
    }
  });
}

function crew(r:Shell,x:number,z:number,yaw:number,camera:boolean,id:number,shade:number){
  r.place(x,floor,z,yaw,()=>{
    r.quad([-.36,.005,-.22],[.38,.005,-.22],[.32,.005,.31],[-.3,.005,.31],shade,.8,1);
    person(r,id,camera?'camera':'staff');
    if(!camera)return;
    const h=1.5+(id%5)*.022;
    r.box(0,h,.43,.245,.204,.38,dark);
    r.box(0,h,.678,.14,.135,.135,steel);
    for(let k=0;k<12;k++){
      const lens=(i:number,z:number,r:number):Point=>[r*Math.sin(i*Math.PI/6),h+r*Math.cos(i*Math.PI/6),z];
      r.quad(lens(k,.71,.093),lens(k+1,.71,.093),lens(k+1,.824,.098),lens(k,.824,.098),0x242633);
      r.quad(lens(k,.824,.098),lens(k+1,.824,.098),lens(k+1,.824,.068),lens(k,.824,.068),steel);
      r.quad(lens(k,.82,.074),lens(k+1,.82,.074),[0,h,.82],[0,h,.82],k<4?0x345070:0x131925);
    }
    r.box(.139,h+.005,.384,.033,.124,.192,steel);
    r.tube([-.06,h-.058,.46],[-.21,h-.17,.24],.019,steel);
    r.tube([.108,h,.42],[.152,.024,.18],.009,dark);
    for(let k=0;k<15;k++){
      const p=(i:number):Point=>[.28+.175*Math.cos(i*.55),.009,.18+.19*Math.sin(i*.55)];
      r.tube(p(k),p(k+1),.009,0x12121a);
    }
    r.box(0,h+.124,.485,.065,.032,.04,red);
    for(let j=0;j<3;j++)r.place(0,0,.45,j*2*Math.PI/3,()=>{
      r.box(0,.032,.366,.072,.064,.07,0x10111c);
      r.box(0,.68,.197,.068,.049,.052,steel);
      r.tube([-.013,.68,.197],[0,.57,0],.012,steel);
      r.quad([-.025,0,.37],[.025,0,.37],[.024,h-.09,0],[-.024,h-.09,0],steel);
      r.quad([0,0,.345],[0,0,.395],[0,h-.09,.025],[0,h-.09,-.025],dark);
    });
  });
}

// Bake light pools and the broad contact shadows into the single room
// batch. Extra rows straddle the stage, kerb, booths and desk footprints.
function apron(room:Shell,carpet:number,stageZ:number,paired:boolean){
  const base=new THREE.Color(carpet);
  const xHalf=[0,1.6,2.8,3.4,4.1,5.2,5.85,6.28,6.52,6.94,7.24,7.62,8,9.2,9.98,10.5,11.35,11.92,13.8,15.95,17.8,19];
  const xs=[...xHalf.slice(1).reverse().map(v=>-v),...xHalf];
  const zs=[-16,-15.28,stageZ-1.2,stageZ,stageZ+1.85,stageZ+2.12,stageZ+2.68,stageZ+3.54,
    -8.62,-7.82,-6.78,-6.44,-5.88,-4.95,-4.6,-4.28,-2.99,-2.4,-2.06,-1.4,0,1.4,2.06,2.4,2.99,
    4.28,4.6,4.95,5.65,6.2,7.6,8,9.1,10.86,11.4,13.18,13.9,15.28,16].sort((a,b)=>a-b);
  for(let row=0;row<zs.length;row++)for(let col=0;col<xs.length;col++){
    const z=zs[row],x=xs[col],a=Math.abs(x),b=Math.abs(z),i=room.positions.length/3;
    const pool=(u:number,v:number)=>Math.exp(-u*u-v*v);
    const box=(u:number,v:number)=>pool(Math.max(0,u)*2.7,Math.max(0,v)*2.7);
    const contact=Math.max(box(a-6.3,b-4.3),paired?box(Math.abs(a-3.84)-2.11,Math.abs(z+5.9)-1.17):box(Math.abs(a-8.79)-1.17,b-2.11),
      box(a-5.86,Math.abs(z-stageZ-.37)-1.48),box(Math.abs(a-8.51)-1.94,Math.abs(z+7.42)-.75),
      box(a-3.36,Math.abs(z-6.92)-.72),box(Math.abs(a-8.53)-.57,Math.abs(z-6.63)-1.2),
      box(Math.abs(a-5.84)-1.65,Math.abs(z-12.28)-.956),box(11.92-a,b-6.82));
    const light=(.76+.2*pool(x/14,z/12)+.08*pool((a-6)/2.4,z/7))*(1-.42*contact);
    const led=.028*pool((a-3.18)/2.37,(z-stageZ-2.1)/1.85);
    room.positions.push(x,floor,z);
    room.colours.push(base.r*light+led*(x<0?1:.15),base.g*light+led*.24,base.b*light+led*(x>0?1:.25));
    if(row&&col){
      const j=i-xs.length;
      room.indices.push(j-1,i-1,i,j-1,i,j);
    }
  }
}

// Small, depth-tested halos, batched into one draw. No bloom pass or
// additional lights per fixture. The upper rows follow roof visibility.
function fixtureGlow(display:THREE.Vector3){
  const positions:number[]=[],offsets:number[]=[],indices:number[]=[],colors:number[]=[];
  function emitter(x:number,y:number,z:number,w:number,h:number,tint:number){
    const i=positions.length/3;
    rgb.setHex(tint);
    for(const [u,v] of [[-1,-1],[1,-1],[1,1],[-1,1]]){
      positions.push(x,y,z);offsets.push(u,v,w,h);colors.push(rgb.r,rgb.g,rgb.b);
    }
    indices.push(i,i+1,i+2,i,i+2,i+3);
  }
  for(let j=-5;j<=5;j++)emitter(j*.92,display.y+2.325,display.z+.285,.46,.38,j<0?0xff918a:0x78b4ff);
  const lower=indices.length;
  for(let i=-4;i<=4;i++)for(const x of [-12,-6,0,6,12])emitter(x,8.83,i*3.38,1.43,.99,0xe9edff);
  const g=new THREE.BufferGeometry();
  g.setAttribute('position',new THREE.Float32BufferAttribute(positions,3));
  g.setAttribute('offset',new THREE.Float32BufferAttribute(offsets,4));
  g.setAttribute('tint',new THREE.Float32BufferAttribute(colors,3));
  g.setIndex(indices);
  const mat=new THREE.ShaderMaterial({
    blending:THREE.AdditiveBlending,transparent:true,depthWrite:false,toneMapped:false,
    vertexShader:`
      attribute vec4 offset;
      attribute vec3 tint;
      varying vec2 point;
      varying vec3 hue;
      void main(){
        vec4 p=modelViewMatrix*vec4(position,1.);
        point=offset.xy;
        hue=tint*smoothstep(.35,1.75,-p.z);
        p.xy+=point*offset.zw;
        gl_Position=projectionMatrix*p;
      }`,
    fragmentShader:`
      varying vec2 point;
      varying vec3 hue;
      void main(){
        float r=dot(point,point);
        float core=exp2(-43.*r);
        gl_FragColor=vec4(mix(hue,vec3(max(hue.r,max(hue.g,hue.b))),.16*core),
          (.135*exp2(-5.*r)+.36*core)*(1.-smoothstep(.64,1.,r)));
      }`,
  });
  const mesh=new THREE.Mesh(g,mat);
  mesh.onBeforeRender=(_renderer,_scene,camera)=>g.setDrawRange(0,camera.position.y<6.45?indices.length:lower);
  mesh.raycast=()=>{};
  return mesh;
}

export function hall(station:Station){
  const room=new Shell(),ceiling=new Shell(),beams:number[]=[],print=graphics();
  const south=station==='华南站',north=station==='华北站',east=station==='东北站',cq=station==='重庆站';
  // Use the South venue's pale floor in every hall, including the shadows
  // under the tables and the tripods. Only the fixtures vary by venue.
  const carpet=0xe6dfd0,shade=0xaba597;
  const wall=south?0xd2a368:north?0xc6c0af:east?0xcfa378:0x706d6b;
  const pier=south?0x845930:north?0xeae5ce:east?0x83513c:0xb86634;
  // The two portable black partitions flank a central access aisle on the
  // far fence in the gym and red-carpet hall. End booths leave the stage
  // unobstructed in the other layouts (see docs/RMUL_FIELD.md).
  const paired=cq||east;
  // Place the two most expensive banks at the ends of one index buffer.
  // Either invisible bank can be skipped without another draw or CPU upload.
  const right=Math.PI/2;
  if(north)stands(room,-12.35,0,right,2,6,[0x345c9e],.14,60);
  else stands(room,-12.35,0,right,east?3:5,6,[south?0xc33248:east?0x399065:0x274b84],cq?2.27:.16,64);
  const leftEnd=room.indices.length;
  if(north)stands(room,0,-10.98,0,5,12,[0x3975be,0xe4bb4f,0xb03246],3.51,16);
  const stageX=0,stageZ=north?-9.82:east?-14:-13.24,stageY=paired?3.67:north?2.95:2.59;
  apron(room,carpet,stageZ,paired);
  // Four walls, with an acoustic upper gallery and paired access doors.
  for(let side=0;side<4;side++){
    const yaw=side*Math.PI/2,depth=side%2?17.8:15.5,half=side%2?16:18;
    room.place(-Math.sin(yaw)*depth,0,-Math.cos(yaw)*depth,yaw,()=>{
      room.box(0,5.55,0,half*2,11.3,.26,0x45414a);
      for(let i=-half;i<half;i++){
        const x=i+.5;
        room.quad([x-.491,0,.15],[x+.491,0,.15],[x+.491,8.73,.15],[x-.491,8.73,.15],wall,.45,i%4?.96:.85);
        room.quad([x-.48,8.8,.15],[x+.48,8.8,.15],[x+.48,11,.15],[x-.48,11,.15],0x606068,.87,.48);
      }
      if(north||cq)room.box(0,1.45,.19,half*2,3,.06,north?0x903b39:0x34333b);
      for(let i=-15;i<=15;i+=5){
        room.box(i,5.35,.27,.29,10.85,.25,pier);
        for(let j=0;j<6;j++)room.box(i+2.5,5.65+j*.078,.197,1.39,.056,.05,0x57545a);
      }
      for(const y of [.18,3.22,8.76])room.box(0,y,.28,half*2,.14,.29,steel);
      for(const k of [-1,1]){
        room.box(7.5*k,1.34,.34,3.12,2.78,.26,dark);
        for(const d of [-1,1]){
          room.box(7.5*k+d*.72,1.266,.47,1.39,2.61,.087,cq?0xa5572a:0x674d43);
          room.box(7.5*k+d*.72,1.62,.527,.414,.708,.025,0x354045);
          room.box(7.5*k+d*.14,1.07,.55,.047,.411,.085,0xbdbab4);
        }
        room.box(7.5*k,2.927,.45,1.55,.289,.118,0x439976);
      }
    });
    for(const k of [-1,1]){
      const d=depth-.523;
      print.panel(5,Math.cos(yaw)*k*7.5-Math.sin(yaw)*d,2.927,-Math.sin(yaw)*k*7.5-Math.cos(yaw)*d,1.54,.282,yaw);
    }
  }

  const stageWidth=10.4;
  room.place(stageX,0,stageZ,0,()=>{
    for(const side of [-1,1]){
      // Portable stage steps.
      for(let j=0;j<3;j++){
        const u=side*3.95,h=.54-j*.185,z=1.84+j*.306;
        room.box(u,h/2-.045,z,2.11,h,.314,0x363945);
        room.box(u,h-.053,z+.158,2.11,.014,.012,0xcdd7eb);
      }
    }
    if(!north){
      room.box(0,2.97,-1.03,11.94,6.05,.25,0x1b1b27);
      for(let j=-29;j<=29;j++){
        const x=j*.2;
        room.quad([x,0,-.90],[x+.116,0,-.802],[x+.116,6,-.802],[x,6,-.9],0x363449,.41,.91);
      }
    }
    room.box(0,stageY,-.42,stageWidth,4.52,.39,0x181722);
    room.box(0,.24,.53,stageWidth,.55,2.26,0x333543);
    room.box(0,.057,1.87,stageWidth,.202,.447,0x646473);
    for(const s of [-1,1]){
      room.box(s*3.99,stageY,-.13,1.21,3.78,.156,0x181925);
      // Two dark title columns either side of the portable display.
      for(let j=0;j<5;j++){
        const x=3.99*s,v=stageY-.68+j*.27;
        room.quad([x-.53,v,-.044],[x+.53,v+.48,-.044],[x+.53,v+.542,-.044],[x-.53,v+.062,-.044],s<0?0x663144:0x324670,.4,.94);
      }
      room.box(s*3.369,stageY,-.05,.035,3.82,.13,white);
      for(const k of [-1,1])room.box(s*4.89+.16*k,stageY/2+1.18,.021,.057,stageY+2.39,.069,steel);
      for(let j=0;j<16;j++){
        const step=(stageY+2.31)/16,v=j*step,x=s*4.89+(j%2?.16:-.16),u=2*s*4.89-x;
        room.quad([x,v,0],[x,v+.055,0],[u,v+step+.055,0],[u,v+step,0],0x83818a);
      }
      room.box(s*5.52,1.47,1.09,.66,3.03,.65,0x101118);
      for(let j=0;j<6;j++)room.box(s*5.52,2.721-j*.476,1.44,.592,.435,.062,0x2c2d37);
      room.box(s*5.52,-.022,1.07,1.08,.04,1.12,shade);
    }
    room.box(0,stageY+2.09,-.109,8.94,.48,.12,dark);
    room.box(0,stageY+2.39,0,10.26,.098,.12,steel);
    for(let j=-5;j<=5;j++){
      room.box(.92*j,stageY+2.352,.10,.32,.186,.25,dark);
      const x=.92*j,y=stageY+2.325;
      room.lamp([x-.12,y-.044,.25],[x+.12,y-.044,.25],[x+.12,y+.044,.25],[x-.12,y+.044,.25],j<0?0xffdacd:0xc5dfff);
    }
    room.box(0,stageY-2.04,-.102,8.94,.34,.128,dark);
    for(const y of [stageY+1.92,stageY-1.9])room.box(0,y,-.022,6.72,.025,.032,0xabcaff);
    if(stageY>3)for(const s of [-1,1])room.box(3*s,.93,-.46,.24,1.88,.31,steel);
  });
  print.panel(3,stageX,stageY+2.094,stageZ-.038,7.21,.456);
  print.panel(7,stageX,.27,stageZ+1.672,5.76,.463);

  // The secondary wall and courtside wayfinding are printed once.
  room.box(0,4.74,14.88,12.35,1.89,.28,dark);
  // Cable ramp, barrier line and media riser on the production side.
  room.box(0,-.027,12.46,17.8,.033,.218,dark);
  for(const side of [-1,1]){
    room.box(side*5.84,.35,12.28,3.3,.786,1.91,0x30313e);
    room.box(side*5.84,.76,12.28,3.36,.055,1.96,0x646374);
    room.place(0,.84,0,0,()=>crew(room,side*5.84,12.29,Math.PI+side*.34,true,side+7,0x484954));
    for(let j=0;j<5;j++){
      const x=side*(1.19+j*2.27);
      room.box(x,.407,10.98,.047,.891,.047,steel);
      room.box(x,.002,10.98,.28,.085,.28,steel);
      if(j<4)room.box(x+side*1.135,.787,10.98,2.27,.072,.025,0x493774);
    }
  }
  print.panel(6,0,4.74,14.72,12.14,1.71,Math.PI);
  for(const s of [-1,1]){
    if(north||south){
      room.box(s*17.15,6.09,0,.28,2.72,9.76,dark);
      print.panel(0,s*16.99,6.09,0,9.56,2.54,-s*right);
    }
    const team=s<0?red:blue;
    desks(room,s*8.51,-7.12,0,4,0x846bbc,shade);
    print.panel(4,s*8.51,.393,-6.724,3.61,.408);
    for(let j=0;j<8;j++){
      const v=-7.56+j*2.16;
      room.box(s*10.97,.391,v,.047,.866,.047,steel);
      room.box(s*10.97,-.018,v,.267,.05,.267,dark);
      if(j<7)room.box(s*10.97,.747,v+1.08,.03,.06,2.16,team);
    }
    // Camera lane between the team tables and the mesh.
    crew(room,7.42*s,3.32,-s*1.94,true,s+4,shade);
    crew(room,7.384*s,-3.04,-s*1.34,false,s+6,shade);
    crew(room,9.385*s,4.46,-s*1.81,false,s+8,shade);
    crew(room,9.895*s,5.075,-s*1.6,false,s+2,shade);
    for(let j=0;j<3;j++){
      const v=5.8+.83*j;
      room.box(s*8.53,.32,v,1.12,.694,.788,0x282a36);
      for(const y of [.055,.562,.656])room.box(s*8.53,y,v,1.15,.034,.81,0x888998);
      for(const k of [-1,1])room.box(s*8.53,.32,v+k*.34,1.14,.668,.037,steel);
      for(const k of [-1,1]){
        room.box(s*7.953,.54,v+k*.219,.025,.105,.062,0xc3c5cf);
        room.box(s*7.951,.276,v+k*.109,.032,.137,.022,steel);
      }
      room.box(s*7.947,.326,v,.04,.024,.22,0xacafbc);
      print.panel(7,s*7.939,.432,v,.61,.098,-s*right);
    }
    // Low cable covers and the access lane between field and equipment.
    room.box(s*7.056,-.024,5.44,.173,.042,3.84,0x191921);
    for(let k=0;k<22;k++)room.box(s*7.056,0,3.64+k*.17,.135,.009,.044,0xefbb42);
    for(let j=0;j<15;j++)room.box(s*6.764,-.032,-4.9+j*.7,.146,.008,.036,0xf6d893);
    for(let j=0;j<4;j++){
      const x=s*(1.48+j*1.38);
      for(const z of [-4.38,4.38])room.box(x,.06,z,.07,.2,.11,steel);
    }
    room.box(s*6.844,-.034,0,.042,.018,10.31,0xe3bd5a);
    for(const end of [-1,1])room.box(s*4.4,-.034,end*4.86,4.84,.018,.037,0xe3bd5a);
  }
  crew(room,-.363,-5.36,.21,false,4,shade);
  desks(room,0,6.59,Math.PI,7,0x6858a3,shade);
  print.panel(7,0,.35,6.59-.394,5.9,.46,Math.PI);
  // Three seats behind each opaque printed partition. Access is from
  // the outer aisle. The field-facing wall and returns stay solid in FPV.
  for(const s of [-1,1]){
    const x=(paired?3.84:7.62)*s,z=paired?-4.73:0,yaw=paired?0:-s*right,team=s<0?red:blue;
    room.place(x,0,z,yaw,()=>{
      room.box(0,1.04,0,4.22,2.17,.112,dark);
      room.box(0,2.142,0,4.26,.09,.161,0x272833);
      room.box(0,.098,.063,4.22,.161,.046,steel);
      room.box(0,2.115,-1.165,4.21,.08,2.32,0x27272c);
      // Matte partitions and aluminium edge channels. No emissive trim.
      for(let j=0;j<3;j++)room.box(-1.33+1.33*j,2.165,-1.14,.036,.028,2.22,steel);
      for(const k of [-1,1]){
        room.box(k*2.047,1.033,-1.17,.118,2.156,2.34,0x2c2c39);
        room.box(k*2.047,2.136,-1.17,.124,.091,2.34,steel);
        room.box(k*1.988,1.06,.066,.038,2.114,.031,team);
        room.box(k*2.111,.296,-1.17,.018,.097,2.34,team);
        for(const v of [-.08,-1.17,-2.295])room.box(k*2.11,1.036,v,.022,2.16,.048,steel);
        for(let j=0;j<4;j++)room.box(k*2.113,1.73-j*.105,-1.55,.024,.054,.88,dark);
      }
    });
    print.panel(s<0?1:2,x+Math.sin(yaw)*.072,1.08,z+Math.cos(yaw)*.072,3.806,.86,yaw);
    print.panel(7,x+Math.sin(yaw)*.064,1.91,z+Math.cos(yaw)*.064,2.49,.184,yaw);
    desks(room,x-Math.sin(yaw)*.642,z-Math.cos(yaw)*.642,yaw,3,team,shade);
  }
  const rightStart=room.indices.length;
  if(cq||east)stands(room,12.35,0,-right,east?3:5,6,[cq?0x274b84:0x338e66],cq?2.27:.16,45);
  else stands(room,12.35,0,-right,south?1:2,6,[north?0xb44150:0x434253],.14,53);
  // Independently culled at elevated camera positions.
  ceiling.box(0,11.12,0,36,.28,31,0x42434b);
  for(let i=-4;i<=4;i++){
    const z=i*3.38;
    for(const y of [9.18,10.52])ceiling.box(0,y,z,35.8,.14,.16,0x848389);
    for(let j=-12;j<12;j++){
      const x=1.46*j,v=j%2===0?9.2:10.51,u=19.71-v;
      ceiling.quad([x,v-.058,z],[x+1.46,u-.058,z],[x+1.46,u+.058,z],[x,v+.058,z],0x939195);
    }
    for(const x of [-12,-6,0,6,12]){
      ceiling.box(x,9,z,1.56,.22,.59,steel);
      ceiling.lamp([x-.7,8.88,z-.23],[x+.7,8.88,z-.23],[x+.7,8.88,z+.23],[x-.7,8.88,z+.23],0xfffdf2);
      if(Math.abs(x)===6&&Math.abs(i)===1)beams.push(x,8.88,z);
    }
  }
  for(let i=-8;i<=8;i++)ceiling.box(i*2,9.82,0,.095,.13,31,0x77777a);
  const signs=print.mesh(),display=new THREE.Vector3(stageX,stageY,stageZ);
  return {room:cullStands(room.mesh(),leftEnd,rightStart),roof:ceiling.mesh(),beams,signs,display,glow:fixtureGlow(display)};
}

// Use the actual submitted camera, including replays and secondary views.
// The bounds come from the baked vertices, including railings and people.
function cullStands(mesh:ReturnType<Shell['mesh']>,leftEnd:number,rightStart:number){
  const geometry=mesh.geometry,indices=geometry.index!,vertices=geometry.getAttribute('position');
  const bounds=(start:number,end:number)=>{
    const box=new THREE.Box3(),v=new THREE.Vector3();
    for(let i=start;i<end;i++)box.expandByPoint(v.fromBufferAttribute(vertices,indices.getX(i)));
    return box;
  };
  const left=bounds(0,leftEnd),right=bounds(rightStart,indices.count);
  const frustum=new THREE.Frustum(),matrix=new THREE.Matrix4();
  mesh.onBeforeRender=(_renderer,_scene,camera)=>{
    matrix.multiplyMatrices(camera.projectionMatrix,camera.matrixWorldInverse).multiply(mesh.matrixWorld);
    frustum.setFromProjectionMatrix(matrix);
    const begin=frustum.intersectsBox(left)?0:leftEnd;
    const end=frustum.intersectsBox(right)?indices.count:rightStart;
    geometry.setDrawRange(begin,end-begin);
  };
  return mesh;
}
