// Offline only. All coordinates in mm, in the exported joint's local axes.
import {readFileSync} from 'node:fs';
import * as T from 'three';
const profiles=JSON.parse(readFileSync(new URL('./balance_profiles.json',import.meta.url)));
const graphite='RobotMatteGraphite',alloy='MachinedAlloy';
const sides=[-1,1];

// Section loops from 平衡小车总装 / 平衡小头-交-1. In the frame of the
// right plate, +X = -Z, +Y = Y and +Z = X. Datum is the 6/12 flange bearing.
// Outer contour at Y=31.15, through windows at Y=24.05, cheeks at Z=+/-30.25.
// Keep the main openings only. Omit the milled recesses, fasteners and slots.
// Separate normals at each machined edge prevent triangular specular streaks.
function web(paths,depth){
  const loops=paths.map((path,k)=>{
    const ring=path.map(([x,y])=>new T.Vector2(x,y));
    if(T.ShapeUtils.isClockWise(ring)!==(k>0))ring.reverse();
    return ring;
  });
  const faces=T.ShapeUtils.triangulateShape(loops[0],loops.slice(1));
  const xy=loops.flat(),pos=[],ix=[];
  for(const s of sides)for(const p of xy)pos.push(p.x,p.y,s*depth/2);
  let area=0;
  for(const [a,b,c] of faces){
    ix.push(c,b,a);
    ix.push(a+xy.length,b+xy.length,c+xy.length);
    area+=T.ShapeUtils.area([xy[a],xy[b],xy[c]]);
  }
  if(Math.abs(area-loops.reduce((s,l)=>s+T.ShapeUtils.area(l),0))>.01)throw Error('Invalid web triangulation');
  for(const ring of loops)ring.forEach((p,i)=>{
    const q=ring[(i+1)%ring.length],a=pos.length/3;
    for(const s of sides)pos.push(p.x,p.y,s*depth/2,q.x,q.y,s*depth/2);
    ix.push(a,a+1,a+2,a+2,a+1,a+3);
  });
  const g=new T.BufferGeometry();
  g.setAttribute('position',new T.Float32BufferAttribute(pos,3));
  g.setIndex(ix);g.computeVertexNormals();
  return g;
}

// Distance variants use a subset of the original outline points. Keep the
// large windows and both motor openings even on the coarsest version.
function outline(paths,error){
  if(!error)return paths;
  const far=error>.005;
  return paths.filter((r,i)=>{
    const box=new T.Box2().setFromPoints(r.map(p=>new T.Vector2(...p)));
    const size=box.getSize(new T.Vector2());
    return !i||Math.min(size.x,size.y)>(far?25:18);
  }).map(path=>{
    const r=path.slice();
    while(r.length>4){
      let best=path===paths[0]?1.65:2.3,drop=-1;
      for(let j=0;j<r.length;j++){
        const a=new T.Vector3(...r[(j+r.length-1)%r.length]),b=new T.Vector3(...r[(j+1)%r.length]);
        const p=new T.Vector3(...r[j]),foot=new T.Line3(a,b).closestPointToPoint(p,true,new T.Vector3());
        const d=p.distanceTo(foot);
        if(d<best){drop=j;best=d;}
      }
      if(drop<0)break;
      r.splice(drop,1);
    }
    return r;
  });
}
export function plates(error=0){
  return [
    web(outline(profiles.deck,error),10).rotateX(Math.PI/2).translate(0,28.6,0),
    web(outline(profiles.right,error),6).translate(0,0,31),
    web(outline(profiles.left,error),6).translate(0,0,-31),
  ];
}

// VT03. The part tessellation in the donor only included the connectors.
// The visible housing, window and lens are sheet bodies. Their local extrema
// agree in both SLDPRTs. Origin here is the back edge of the foot on the
// mounting plane, on the optical centreline, in GunPitch_CAD millimetres.
function vt03(add,omni,error=0){
  // 图传VT03-2 on 云台纵向铝板-11月v2-4 and 图传模块发送端VT03-标准件-0517-1
  // on 图传固定板-哨ver-0517-1, respectively. Dogleg uses the 305 head.
  const [x,y,z]=omni?[75.9225,18.7,-.99934]:[50.06,33.6,0];
  const put=(g,col,dx=0,dy=0,dz=0)=>add(g,col,x+dx,y+dy,z+dz);
  const shell=0x20232d,edge=0x404653,black=0x0c0f16;
  if(error){
    // One side outline through the feet, body and brow. Reuse the original
    // corner coordinates at each width, including the recessed front.
    const profile=[[0,0,19.81],[78.505,0,21.86],[78.505,1.8,21.86],
      [71.676,1.8,21.86],[71.676,27.05,24.031],[78.505,27.05,24.031],
      [78.505,30.10,24.031],[70,37.55,24.031],[56.9,37.55,24.031],
      [44.78,31.55,22.03],[3.71,31.55,22.03],[0,4.05,22.03]];
    const body=web([profile],2),p=body.attributes.position;
    for(let i=0;i<p.count;i++){
      const corner=profile.find(([a,b])=>Math.fround(a)===p.getX(i)&&Math.fround(b)===p.getY(i));
      p.setZ(i,p.getZ(i)*corner[2]);
    }
    put(body,shell);
  }else{
    // Two pairs of mounting ears. Keep the base continuous across the gun.
    const half=[[0,19.81],[3,22.03],[8.96,22.03],[11.83,28.21],[17.3,28.21],
      [21.23,22.03],[44.78,22.03],[56,24.03],[60.04,30.212],[66.61,30.212],
      [68.51,24.03],[75.59,24.03],[78.505,21.86]];
    const foot=[...half,...half.slice().reverse().map(([u,v])=>[u,-v])];
    put(web([foot],1.8).rotateX(Math.PI/2),edge,0,.9);
    put(new T.BoxGeometry(71.676,2.25,43.72),black,35.838,2.925);
    // Low ribbed rear, raised brow, and short cheek pieces either side of the
    // inset 34 x 25 window. No keep-out volume, hidden cables or extra camera.
    const back=[[0,4.05],[46,4.05],[46,32.65],[44.78,31.55],[3.71,31.55],[1.13,28.4]];
    put(web([back],44.06),shell);
    const hood=[[46,4.05],[71.676,4.05],[71.676,27.05],[78.505,27.05],
      [78.505,30.10],[70,37.55],[56.9,37.55],[46,32.65]];
    put(web([hood],48.062),shell);
  }
  for(const sign of sides){
    put(new T.BoxGeometry(6.829,25.25,7.031),shell,75.0905,14.425,20.5155*sign);
    if(!error)for(const offset of [5.07,10.14,15.21])
      put(new T.BoxGeometry(43,1,3.2),edge,26.5,32.05,offset*sign);
  }
  // Ø15 optic, axis 13.9504 above the foot. Model the dark recess as
  // opaque geometry so it stays in the same vertex-colour draw.
  const steps=error?8:16;
  const aperture=Array.from({length:steps},(_,i)=>[8.4*Math.cos(i*2*Math.PI/steps),8.4*Math.sin(i*2*Math.PI/steps)]);
  const frame=[[-17,-11.9],[17,-11.9],[17,13.1],[-17,13.1]];
  put(web([frame,aperture],5.328).rotateY(Math.PI/2),black,74.34,13.9504);
  const glass=(g,color,u,dy=0,dz=0)=>put(g.rotateY(Math.PI/2),color,u,13.9504+dy,dz);
  if(!error)glass(new T.RingGeometry(7.03,8.4,16),edge,72.975);
  glass(new T.CircleGeometry(7.03,steps),0x204564,73.602);
  if(error>.005)return;
  glass(new T.CircleGeometry(3.55,12),0x112136,73.614);
  if(!error)glass(new T.CircleGeometry(1.15,8),0x63badd,73.628,2.8,2.4);
}

export function vt03Profiles(omni,error=0){
  const parts=[];
  vt03((g,col,x,y,z)=>parts.push(g.translate(x,y,z)),omni,error);
  return parts;
}

export function dress(id,node,material,doc){
  const added=[];
  const add=(g,color,x,y,z)=>added.push({g:g.translate(x,y,z),color});
  const box=(x,y,z,w,h,d,col)=>add(new T.BoxGeometry(w,h,d),col,x,y,z);
  const cap=(x,y,z,r,h,col,n=8)=>add(new T.CylinderGeometry(r,r,h,n),col,x,y,z);
  const socket=(x,y,z,r=3.5)=>{
    add(new T.CircleGeometry(r,8).rotateX(-Math.PI/2),0x89909c,x,y+.16,z);
    add(new T.CircleGeometry(r*.48,6).rotateX(-Math.PI/2),0x0c0f16,x,y+.30,z);
  };
  const rim=(x,y,z,r,w,color)=>add(new T.RingGeometry(r-w,r,28).rotateX(-Math.PI/2),color,x,y,z);
  const head=(id===305||id===2771)&&node==='GunPitch_CAD';
  const omni=id===2733&&node==='GunPitch_CAD';
  if((head||omni)&&material===graphite)vt03(add,omni);
  if(omni&&material===alloy)box(115.15255,17.95,-1,60,1.5,60,0x89909c);
  if(head&&material===alloy){
    // 云台纵向铝板-11月v2-4. The narrow tail fits between the two 6 mm cheeks.
    for(const g of plates())added.push({g,color:0x89909c});
    for(const sign of sides){
      // 3508 rotor shoulders and the exposed centre through the motor bore.
      const z=sign*36.75;
      cap(70.37,17.4,z,20.9,12.4,0x404653,24);
      cap(70.37,24.8,z,13.05,2.5,0x89909c,20);
      cap(70.37,28,z,2.5,7.8,0xc9ccd2,10);
      rim(70.37,26.1,z,11,2,0x20232d);
    }
  }
  if(head&&material===graphite){
    for(const sign of sides){
      const z=36.75*sign;
      cap(70.37,0,z,30,22,0xe3d6af,32);
      cap(70.37,-10.9,z,19.8,1.2,0x20232d,20);
      cap(70.37,16,z,21.1,3.2,0x5f508b,24);
    }
    box(1.37,80.6,0,35,10,64,0x404653);
    box(119.77,3.95,0,50.2,39.3,64.84,0x20232d);
    box(24.56,0,0,41.12,47.2,16,0x20232d);
    for(const s of sides)box(24.56,0,s*23.5,22,47.2,9,0x404653);
  }
  if(id===305&&node==='Chassis_CAD'&&material===graphite){
    // withSidePlates removes the donor housing, including the main lamp's brackets.
    // Seat them on the chassis at the original mount transform. The bar remains
    // on ArmorMount_2, so it still has its own HP shader.
    const mount=doc.nodes.find(n=>n.name==='ArmorMount_2');
    const xf=new T.Matrix4().compose(new T.Vector3(...mount.translation).multiplyScalar(1000),
      new T.Quaternion(...mount.rotation),new T.Vector3(1,1,1));
    box(-10,80,0,22,26,279,0x20232d);
    box(1,80,0,2,23,243,0x0c0f16);
    for(const s of sides){
      box(-10,80,134.5*s,26,30,16,0x404653);
      box(-11,65,50*s,14,12,4,0x89909c);
    }
    added.forEach(({g})=>g.applyMatrix4(xf));
  }
  // Flush cover hardware inside the existing deck and sensor batches.
  if(material===alloy){
    if(id===305&&node==='Chassis_CAD')for(const s of sides){
      const cx=s*105;
      for(const z of sides)for(const x of sides)socket(cx+56*x,358.5,z*82);
      for(const z of sides){
        box(cx,359,z*59,86,1.35,26,0x20232d);
        for(let j=-4;j<=4;j++)add(new T.PlaneGeometry(3,18).rotateX(-Math.PI/2),0x0c0f16,cx+8*j,359.9,z*59);
      }
      box(cx,358.9,0,3,1,88,0x20232d);
    }
    if(id===2733&&node==='Turret_CAD'){
      for(const s of sides){
        box(-127,248.7,88*s,112,1.6,78,0x20232d);
        for(let j=-3;j<=3;j++)box(-127,249.8,88*s+j*9,92,1,4,0x0c0f16);
        for(const x of [-195,-70])for(const z of [16,120])socket(x,248,s*z);
        box(-126,249,s*157,85,2,8,0x89909c);
      }
    }
    if(id===2771&&node==='Chassis_CAD')for(const s of sides){
      for(const x of [-98,-47,47,98])socket(x,253,s*155);
      box(0,254,s*151,76,2.2,16,0x20232d);
      for(let j=-3;j<=3;j++)box(9*j,255.2,s*151,4,.7,12,0x0c0f16);
    }
    if(id===2771&&(node==='MID360_0'||node==='MID360_1')){
      rim(0,12.15,0,42.1,1.7,0x404653);
      rim(0,12.2,0,40.3,.85,0xc9ccd2);
      for(const s of sides)for(const t of sides)socket(s*33,-25.9,t*33,2.7);
    }
    if(id===2711&&node==='Chassis')for(const s of sides){
      for(const x of [-83,-34,106,155])socket(x,279.5,s*130);
      box(36,280,s*113,218,1.5,10,0x404653);
      for(const x of [-62,134]){
        box(x,280,s*71,42,1.5,68,0x404653);
        for(let j=-3;j<=3;j++)box(x,281,s*71+8*j,34,1,4,0x0c0f16);
      }
    }
  }
  return added;
}
