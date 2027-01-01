import {Batch,HallRanges,entrance,header,mark,motto,screen,slogan,white,type Tile,type V} from './hallBatch';
import {circuit,trussLights} from './hallSkin';
import {aisle,gateHalf,netEdge,trackX} from './ucEntrance';

const sides=[-1,1],black=0x151621,trim=0x535565,steel=0x878a99,ink=0x242534;

// A face runs left to right as seen from the lit side. Reversing its
// horizontal vector also reverses its normal, keeping both entrances legible.
function panel(b:Batch,x:number,y:number,z:number,dx:number,h:number,dz:number,tile:Tile,tint=0xffffff,shade=1){
  const p=(u:number,v:number):V=>[x+u*dx,y+v*h,z+u*dz];
  b.quad(p(-.5,-.5),p(.5,-.5),p(.5,.5),p(-.5,.5),tint,tile,shade);
}
function strip(b:Batch,a:V,c:V,r:number,color:number){
  const [x,y,z]=a,[u,v,w]=c;
  b.quad([x-r,y,z],[x+r,y,z],[u+r,v,w],[u-r,v,w],color);
  b.quad([x,y,z-r],[x,y,z+r],[u,v,w+r],[u,v,w-r],color);
}

function entry(b:Batch,s:number,ground:number){
  // The calibrated radar station and the stairs are part of MapDetails.
  // Keep the centre clear above the third tread, including the old net.
  const head=ground+2.15,top=2.29;
  const part=(x:number,y:number,z:number,d:number,h:number,w:number,c:number)=>b.box(s*x,y,z,d,h,w,c);
  b.channel=circuit.house;
  part(14.053,head+.12,0,.127,.269,5.42,black);
  part(15.665,head+.12,0,.054,.264,3.4,black);
  b.channel=circuit.screen;
  panel(b,s*13.987,head+.12,0,0,.255,s*4.34,entrance);
  panel(b,s*15.695,head+.12,0,0,.243,-s*3.361,entrance);
  for(const d of sides){
    part(15.074,head-.012,d*.86,.12,.022,.713,0xfff5dc);
    panel(b,s*15.648,1.458,d*1.495,0,.317,-s*.318,mark);
  }
  b.channel=circuit.house;
  part(trackX,2.326,0,.104,.075,5.39,trim);
  for(const d of sides){
    part(14.064,1.25,d*1.335,.077,2.21,.064,ink);
    part(trackX,1.256,d*2.68,.086,2.16,.05,ink);
    part(14.459,1.23,d*1.344,.09,2.19,.1,trim);
    for(const h of [.262,.605,1.21,2.14])part(14.391,h,d*1.344,.071,.086,.092,steel);
    const length=7.5-netEdge;
    for(let j=1;j<8;j++)part(14.06,.3*j,d*(netEdge+length/2),.014,.012,length,0x282a32);
    // One circuit per direction includes frame, rollers, wire mesh, and
    // handles. Both leaves can meet at z=0 without stretching the seam.
    b.channel=d<0?circuit.gateMinus:circuit.gatePlus;
    const base=ground+.02;
    for(const z of [.025,gateHalf-.025])part(trackX,(base+top)/2,d*z,.046,top-base,.05,0x343641);
    for(const h of [base+.022,.617,top-.022])part(trackX,h,d*gateHalf/2,.048,.044,gateHalf,0x38394a);
    for(const z of [.082,1.194]){
      part(trackX,base+.009,d*z,.059,.042,.116,steel);
      part(trackX,top+.018,d*z,.052,.061,.116,black);
    }
    for(const face of sides){
      for(const h of [.989,1.216])part(trackX+face*.049,h,d*.078,.061,.024,.117,steel);
      part(trackX+face*.073,1.101,d*.125,.025,.25,.024,steel);
    }
    // Thin double-sided ribbons rather than transparent layers over the court.
    for(let j=1;j<12;j++)panel(b,s*trackX,1.258,d*(.04+.101*j),0,1.99,.004,white,0x40414b);
    for(let j=1;j<20;j++)panel(b,s*trackX,.224+.102*j,d*.645,0,.004,1.215,white,0x40414b);
    b.channel=circuit.house;
  }
}

// Low-poly profiles keep the crew in the same vertex-coloured batch as
// their desks. Each profile closes around its vertical axis.
function operator(b:Batch,x:number,y:number,z:number,s:number){
  const rings=[
    [-.18,.061,.078,0x63504b],[-.098,.077,.094,0xb77e69],
    [-.028,.108,.121,0xbd8670],[.056,.113,.117,0x241f27],
    [.122,.093,.102,0x36303c],[.156,0,0,0x342b31],
  ];
  const point=(i:number,j:number):V=>{
    const [h,rx,rz]=rings[i],a=j*Math.PI/4;
    return [x+Math.cos(a)*rz,y+h,z+Math.sin(a)*rx];
  };
  for(let j=0;j<8;j++)for(let i=0;i<rings.length-1;i++){
    b.quad(point(i,j),point(i,j+1),point(i+1,j+1),point(i+1,j),rings[i][3],white,.7);
  }
  for(const d of sides){
    b.box(x,y,z+d*.12,.092,.126,.047,ink);
    b.box(x,y+.075,z+d*.111,.033,.119,.024,trim);
    strip(b,[x,y-.168,z+d*.186],[x-s*.291,y-.363,z+d*.202],.056,0x494856);
  }
}

// One glass-fronted, chamfered booth behind each base. Local depth runs
// away from the playing field. The six workstations are visible in parallax.
function booth(b:Batch,s:number){
  const front=19.28,accent=s<0?0xff652c:0x18ecff,glow=s<0?0xffc397:0xa1ffff;
  const wall=s<0?0xb7452c:0x2095ab;
  const box=(u:number,y:number,d:number,w:number,h:number,l:number,c:number)=>
    b.box(s*(front+d),y,s*u,l,h,w,c);
  const face=(u:number,y:number,d:number,w:number,h:number,tile:Tile,c=0xffffff)=>
    panel(b,s*(front+d),y,s*u,0,h,s*w,tile,c);
  b.channel=circuit.house;
  box(0,1.25,3.12,9.68,3.1,.15,black);
  box(0,-.246,1.765,9.78,.108,2.86,0x3c3b47);
  box(0,2.695,1.72,9.84,.255,2.95,black);
  box(0,2.78,.056,8.32,.55,.39,ink);
  box(0,.15,0,8.31,.893,.17,black);
  for(let i=0;i<5;i++)box(0,.08+i*.09,-.093,8.306,.028,.022,trim);
  b.channel=circuit.screen;
  box(0,1.65,3.024,9.59,2.08,.033,wall);
  face(0,1.932,2.998,8.89,.75,slogan,s<0?0xffaf92:0x92ffff);
  face(0,2.808,-.141,2.95,.336,header,glow);
  box(0,-.081,-.108,8.295,.103,.062,glow);
  box(0,2.581,-.149,8.321,.027,.028,accent);
  for(const u of [-2.8,0,2.8])box(u,2.509,.96,2.15,.038,.163,0xe4fff8);
  for(const d of sides){
    b.channel=circuit.house;
    box(d*4.828,1.27,1.84,.134,3.14,2.57,black);
    box(d*4.44,2.735,.352,.86,.395,.581,ink);
    box(d*4.82,1.28,.58,.185,3.16,.254,ink);
    box(d*4.11,1.546,0,.05,1.943,.063,steel);
    box(d*2.861,2.893,2.5,1.794,.12,.512,trim);
    for(let j=0;j<3;j++)box(d*(4.18+.155*j),2.841,1.68,.051,.065,2.24,0x393b48);
    b.channel=circuit.screen;
    for(const [y,h,c] of [[.14,.875,ink],[-.081,.101,glow],[1.56,1.958,s<0?0x793f37:0x245c6d],[2.58,.038,accent],[2.815,.42,ink]]){
      panel(b,s*(front+.221),y,d*s*4.46,s*d*.509,h,s*.743,white,c,.35);
    }
    box(d*4.903,-.081,1.81,.041,.105,2.49,glow);
    box(d*4.808,1.59,.43,.031,1.921,.068,glow);
    box(d*2.777,2.8,-.152,2.462,.022,.025,accent);
    panel(b,s*(front+2.261),1.57,d*s*4.904,d*s*.815,.734,0,mark);
    box(d*4.911,.943,2.261,.021,.026,.92,accent);
    // Safety bottle and top collar, just off the passage.
    box(d*5.17,.003,.839,.194,.53,.194,0xc63b32);
    box(d*5.17,.313,.839,.128,.094,.117,trim);
    box(d*5.17,.061,.839,.2,.107,.2,0xf1e7cf);
  }
  b.channel=circuit.booth;
  box(0,.595,1.16,8.21,.077,.73,steel);
  for(let j=0;j<6;j++){
    const u=(j-2.5)*1.375;
    if(j)box(u-.688,1.566,-.023,.023,1.957,.051,steel);
    box(u,.87,2.04,.521,1.36,.428,0x24232e);
    box(u,1.11,1.667,.437,.63,.312,0x3a414c);
    operator(b,s*(front+1.623),1.509+.017*(j%3),s*u,s);
    box(u,.779,1.039,.072,.298,.113,trim);
    box(u,1.119,1.018,.882,.526,.086,black);
    box(u,1.137,.964,.29,.017,.011,steel);
    box(u,.65,.672,.503,.042,.18,ink);
    b.channel=circuit.screen;
    face(u,1.118,1.064,-.832,.471,screen);
    box(u+.379,.914,.966,.035,.014,.012,0x5efcdc);
    face(u,2.351,-.033,1.307,.013,white,0xa4b6d7);
    b.channel=circuit.booth;
  }
  b.channel=circuit.house;
}

function equipment(b:Batch,x:number,z:number){
  b.box(x,.021,z,.792,.611,.56,0x242534);
  for(const y of [-.235,.21,.32])b.box(x,y,z,.807,.021,.574,steel);
  for(const d of sides){
    b.box(x+d*.384,.026,z,.017,.598,.572,steel);
    b.box(x,.025,z+d*.29,.134,.048,.016,steel);
  }
}
function sideline(b:Batch,s:number){
  b.channel=circuit.house;
  b.box(0,-.163,s*7.735,28.56,.271,.129,ink);
  b.box(0,-.036,s*7.76,28.59,.029,.27,steel);
  b.box(0,aisle+.005,s*10.54,28,.008,.022,0xe8e2d1);
  for(let k=-12;k<=12;k++)b.box(k*1.16,-.114,s*7.881,.315,.016,.02,0xffdc85);
  for(const d of sides){
    for(let k=0;k<3;k++){
      const y=aisle+(k+1)*.092,z=s*(8.607-k*.278);
      b.box(d*9.63,y-.052,z,1.89,.103,.315,0x404150);
      b.box(d*9.63,y-.012,z+s*.152,1.876,.029,.015,steel);
    }
    b.channel=circuit.arrows;
    panel(b,d*5.49,-.16,s*7.804,5.96,.159,0,white);
    b.channel=circuit.house;
    for(const x of [6.21,7.14])equipment(b,d*x,s*8.649);
    equipment(b,d*14.76,s*7.67);
    for(const dz of [.31,.477,.54])b.box(5.06*d,aisle+.011,s*(7.76+dz),7.7,.018,.019,black);
    // Broadcast camera, pan head, screen and three raked legs.
    for(const x of [2.35,8.019]){
      const u=d*x,z=s*(x<3?8.578:8.82),h=x<3?.957:1.297;
      for(let i=0;i<3;i++){
        const a=i*2*Math.PI/3;
        strip(b,[u+.351*Math.cos(a),aisle,z+.351*Math.sin(a)],[u,h-.241,z],.017,steel);
      }
      b.box(u,h-.163,z,.11,.233,.118,trim);
      b.box(u,h,z,.251,.212,.419,ink);
      b.box(u,h,z-s*.249,.164,.172,.146,black);
      b.box(u+.1,h+.061,z-s*.21,.029,.024,.013,0xff4b43);
      b.channel=circuit.screen;
      panel(b,u,h,z+s*.216,.216*s,.132,0,screen);
      b.channel=circuit.house;
    }
    for(const x of [1.8,3.8,6.8,8.8,12.88]){
      b.box(d*x,2.47,s*7.576,.229,.143,.17,ink);
      b.box(d*x,2.46,s*7.446,.111,.098,.139,black);
    }
    for(const [offset,distance] of trussLights){
      const x=d*offset,z=s*distance;
      b.box(x,1.38,z,.23,3.36,.22,ink);
      b.box(x,2.91,z,.432,.177,.412,trim);
      b.box(x,3.06,z,.313,.167,.33,ink);
      b.channel=circuit.portal;
      b.box(x,3.145,z,.225,.031,.22,0xffffff);
      b.channel=circuit.house;
    }
    const u=d*(s<0?4.4:4.58),z=s*(s<0?10.98:11.4);
    b.box(u,.1,z,2.37,.757,.688,ink);
    b.box(u,.528,z,2.46,.079,.852,trim);
    panel(b,u,.153,z-s*.352,-s*2.247,.234,0,header);
    for(const j of [-1,0,1]){
      const v=u+j*.722;
      b.box(v,.711,z+s*.174,.05,.275,.09,trim);
      b.box(v,.893,z+s*.174,.63,.397,.069,black);
      b.channel=circuit.screen;
      panel(b,v,.893,z+s*.132,-s*.602,.342,0,screen);
      b.channel=circuit.house;
    }
    for(const dir of sides){
      const v=u+dir*.529,w=z-s*.963;
      b.box(v,-.04,w,.056,.46,.064,steel);
      b.box(v,.181,w,.47,.082,.45,ink);
      b.box(v,.434,w-s*.205,.457,.503,.071,ink);
    }
  }
}

// Centre walk-on tunnel on the broadcast side, separate from both gates.
function tunnel(b:Batch){
  b.box(0,3.268,15.1,4.48,.148,6.59,ink);
  b.box(0,1.434,17.91,4.18,3.491,.073,0x070611);
  b.box(0,3.31,11.88,4.57,.59,.19,0x1a142b);
  b.channel=circuit.screen;
  panel(b,0,3.309,11.773,-4.42,.51,0,header);
  b.channel=circuit.house;
  for(let i=0;i<21;i++)b.box(0,3.147,12.056+i*.277,4.18,.129,.067,0x373444);
  for(const s of sides){
    b.box(s*2.2,1.475,15.11,.28,3.55,6.79,ink);
    panel(b,s*2.051,2.276,14.89,0,1.021,s*5.933,slogan);
    panel(b,s*2.051,.606,14.89,0,.811,s*5.933,header);
    for(let j=0;j<4;j++)b.box(s*(2.44+j*.52),1.306,11.939,.497,3.216,.301,ink);
    b.channel=circuit.portal;
    b.box(s*1.991,-.124,15.061,.066,.052,6.44,0xffffff);
    b.channel=circuit.house;
    b.box(s*1.827,-.27,15.11,.021,.013,6.2,steel);
  }
}

function end(b:Batch,s:number,ground:number|null,ranges:HallRanges){
  if(ground!==null)entry(b,s,ground);
  ranges.mark(b);
  booth(b,s);
  ranges.mark(b);
  for(const d of sides){
    equipment(b,s*15.584,d*4.589);
    equipment(b,s*21.93,d*5.404);
    ranges.mark(b);
  }
  b.box(26.66*s,12.69,0,.29,5.65,9.64,black);
  b.channel=circuit.screen;
  panel(b,s*26.5,12.69,0,0,5.29,s*9.41,screen);
  panel(b,s*28.02,5.15,0,0,.881,s*11.86,motto);
  b.channel=circuit.house;
  for(const d of sides)b.box(26.66*s,17.69,4.22*d,.066,4.49,.066,trim);
}

function centre(b:Batch){
  b.channel=circuit.lane;
  b.quad([-46,aisle,-38],[46,aisle,-38],[46,aisle,38],[-46,aisle,38],0xffffff,[1562,1030,2022,1410]);
  b.channel=circuit.house;
  b.box(0,-.217,0,28.42,.198,15.42,ink);
  for(const s of sides)sideline(b,s);
  tunnel(b);
  // Video wall above the production desks, facing the walk-on tunnel.
  b.box(0,2.881,-16.47,12.83,3.163,.379,black);
  b.channel=circuit.screen;
  for(const j of [-1,0,1])panel(b,j*4.13,2.886,-16.274,4.032,2.27,0,screen);
  b.channel=circuit.house;
  for(const x of [-6.219,6.219])b.box(x,.518,-16.464,.137,1.632,.135,trim);
}

// Keep both ends contiguous in the one draw. When looking away from a
// booth the GPU skips its seats, staircase fittings and both door leaves.
export function finalsFloor(ground:number|null,stands?:(b:Batch)=>void){
  const b=new Batch(),ranges=new HallRanges();
  end(b,-1,ground,ranges);
  ranges.mark(b);
  stands?.(b);
  ranges.mark(b);
  centre(b);
  ranges.mark(b);
  end(b,1,ground,ranges);
  return ranges.finish(b);
}
