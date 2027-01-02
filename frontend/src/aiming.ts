// Aiming geometry for the cockpit, kept free of React so it can be tested on its own: what the
// assisted lock should pick, and where a lobbed shell lands when the crosshair *is* the impact point.
// Everything here reads the same referee frame the HUD does — obstacle boxes, terrain, armour plates —
// so the assist and the shot can never disagree with the field that is drawn.
import type {Court,Frame,Robot,Structure,TeamId} from './types';
import type {VisionPose} from './scope';
import {terrainHeight} from './terrain';
import {runeOperator} from './pilotRune';
import {sensorWidth,sensorHeight,pixelPitch} from './hikOptics';

export const LOCK_RANGE=12;
type Point=[number,number,number];
const dot=(a:number[],b:number[])=>a[0]*b[0]+a[1]*b[1]+a[2]*b[2];
function projection({eye,forward:f,up:u,focalMm}:VisionPose){
  // Legacy callers without a sensor provide a symmetric aperture.
  const horizontal=focalMm?sensorWidth*pixelPitch/(2*focalMm):Math.tan(Math.PI/6);
  const vertical=focalMm?sensorHeight*pixelPitch/(2*focalMm):horizontal;
  const right=[f[1]*u[2]-f[2]*u[1],f[2]*u[0]-f[0]*u[2],f[0]*u[1]-f[1]*u[0]];
  return (point:Point)=>{
    const d=[point[0]-eye[0],point[1]-eye[1],point[2]-eye[2]];
    const depth=dot(d,f);
    const x=dot(d,right),y=dot(d,u);
    return depth>0&&Math.abs(x)<=depth*horizontal+1e-9&&Math.abs(y)<=depth*vertical+1e-9?Math.atan2(Math.hypot(x,y),depth):null;
  };
}
// Keep sub-pixel visibility and actual range. Quantise the two observed
// coordinates once, before lead and drop compensation, as in vision.rs.
export function measuredPoint({eye,forward:f,up:u,focalMm}:VisionPose,point:Point):Point{
  if(!focalMm)return point;
  const right=[f[1]*u[2]-f[2]*u[1],f[2]*u[0]-f[0]*u[2],f[0]*u[1]-f[1]*u[0]];
  const d=point.map((x,i)=>x-eye[i]),pitch=dot(d,f)*pixelPitch/focalMm;
  if(pitch<=0)return point;
  const error=(x:number)=>Math.sign(x)*Math.round(Math.abs(x)/pitch)*pitch-x;
  const x=error(dot(d,right)),y=error(dot(d,u));
  return point.map((v,i)=>v+x*right[i]+y*u[i]) as Point;
}
// Target retention: a lock that is still visible and still close to the reticle is kept until another
// plate is clearly better, so a spinning or partly covered chassis never makes the lock flicker
// between two neighbours. `KEEP_SLACK` is the extra angular room the held plate gets (radians) and
// `KEEP_SWITCH` the fraction the challenger must beat it by.
export const KEEP_SLACK=.07,KEEP_SWITCH=.85;
// Two plates count as "both under the crosshair" when their angular distance from the reticle is
// within this band: inside it the least occluded face wins, outside it the closer one always does.
// About 4°, which is a couple of plate widths at 10 m — exactly the case where a plate is peeking out
// of cover beside a clean one.
export const LOCK_EXPOSURE_BAND=.07;
const robotPriority=(slot:number)=>slot===1?0:slot===3||slot===4?1:slot===7?2:3;
const FACE_MARGIN=5*Math.PI/180;

export const shortest=(from:number,to:number)=>{const d=(to-from)%(Math.PI*2);return (d>Math.PI?d-Math.PI*2:d<-Math.PI?d+Math.PI*2:d);};

// Prepared sight geometry for one court. `sightBlocked` runs thousands of times per assist tick
// (12 plates × 2 eyes × a grid of samples each, and once per 0.1 m of terrain), and it used to take
// the sine and cosine of every barrier's rotation on every one of those calls. The field never
// changes during a match and the frame's static half is a single object, so the box list is built
// once per court and reused.
interface SightBox {cx:number;cy:number;c:number;s:number;hw:number;hh:number;bottom:number;top:number}
const prepared=new WeakMap<Court,{boxes:SightBox[]}>();
function sightGeometry(court:Court){
  let ready=prepared.get(court);
  if(!ready){
    const boxes:SightBox[]=(court.obstacles??[]).map(w=>{
      const a=w.rotation??0;
      return {cx:w.x+w.w/2,cy:w.y+w.h/2,c:Math.cos(a),s:Math.sin(a),
        hw:w.w/2,hh:w.h/2,bottom:w.bottom??0,top:(w.bottom??0)+(w.height??1)};
    });
    ready={boxes};
    prepared.set(court,ready);
  }
  return ready;
}

// Sight line from the gimbal eye to a point, through the field the pilot sees: the same obstacle
// boxes and terrain the renderer draws, so a plate behind a wall or a deck never locks.
// One conservative horizontal corridor for every ray to this plate. A
// rotated barrier fits inside its circumscribed circle. Terrain bounds use
// the same axis-aligned rectangle as terrainHeight.
function sightCorridor(court:Court,from:Point,to:Point,radius:number){
  const dx=to[0]-from[0],dy=to[1]-from[1],len2=dx*dx+dy*dy;
  const near=(x:number,y:number,hw:number,hh:number)=>{
    const a=x-from[0],b=y-from[1];
    const t=len2?Math.max(0,Math.min(1,(a*dx+b*dy)/len2)):0;
    return (a-t*dx)**2+(b-t*dy)**2<=(radius+Math.hypot(hw,hh)+1e-8)**2;
  };
  // Flat decks and ramps below every ray cannot obscure the plate.
  // Bound the pitched floor at both ends and at its ridge. Leave custom
  // planes and profiles to terrainHeight, including their floor offsets.
  const slope=Math.tan((court.floor_slope_deg??(court.name==='rmuc2026'?1.5:0))*Math.PI/180);
  const low=Math.min(from[1],to[1]-radius),high=Math.max(from[1],to[1]+radius);
  const floor=(y:number)=>Math.min(y,court.height-y)*slope;
  const top=Math.max(floor(low),floor(high),floor(Math.max(low,Math.min(high,court.height/2))));
  const clearance=Math.min(from[2],to[2]-radius)-top-1e-8;
  const terrain=court.terrain.filter(t=>{
    if(t.x>Math.max(from[0],to[0]+radius)+1e-8||t.x+t.w<Math.min(from[0],to[0]-radius)-1e-8||
       t.y>high+1e-8||t.y+t.h<low-1e-8)return false;
    if(!t.plane_m&&!t.profile_m&&Math.max(t.base_elevation??0,t.elevation)+Math.abs(t.bump_height??0)<clearance)return false;
    return near(t.x+t.w/2,t.y+t.h/2,t.w/2,t.h/2);
  });
  return {boxes:sightGeometry(court).boxes.filter(w=>near(w.cx,w.cy,w.hw,w.hh)),terrain,
    aboveFloor:clearance>0&&!terrain.length};
}
export function sightBlocked(court:Court,from:Point,to:Point,terrainClearance=.12,region?:ReturnType<typeof sightCorridor>){
  const dx=to[0]-from[0],dy=to[1]-from[1],dz=to[2]-from[2];
  // Exact segment/box test for every barrier. Walking the ray in fixed steps could step over a
  // 0.15 m wall and report a plate behind it as visible. The boxes arrive with their rotation
  // already resolved (see `sightGeometry`), which is the difference between a 12 ms and a 1 ms
  // assist tick.
  for(const w of region?.boxes??sightGeometry(court).boxes){
    const ax=from[0]-w.cx,ay=from[1]-w.cy,bx=to[0]-w.cx,by=to[1]-w.cy;
    const x0=ax*w.c+ay*w.s,y0=-ax*w.s+ay*w.c,x1=bx*w.c+by*w.s,y1=-bx*w.s+by*w.c;
    let t0=0,t1=1;
    const slab=(p0:number,p1:number,lo:number,hi:number)=>{
      const d=p1-p0;
      if(Math.abs(d)<1e-9)return p0>=lo&&p0<=hi;
      let near=(lo-p0)/d,far=(hi-p0)/d;
      if(near>far){const swap=near;near=far;far=swap;}
      t0=Math.max(t0,near);t1=Math.min(t1,far);
      return t0<=t1;
    };
    if(slab(x0,x1,-w.hw,w.hw)&&slab(y0,y1,-w.hh,w.hh)&&slab(from[2],to[2],w.bottom,w.top))return true;
  }
  // Terrain has no simple box form, so sample it; the step is small enough for the 0.15 m rims.
  if(region?.aboveFloor&&terrainClearance>=0)return false;
  const length=Math.hypot(dx,dy,dz),steps=Math.max(1,Math.ceil(length/.1));
  for(let i=1;i<steps;i++){
    const t=i/steps,x=from[0]+dx*t,y=from[1]+dy*t,z=from[2]+dz*t;
    if(terrainHeight(court,x,y,region?.terrain)>z+terrainClearance)return true;
  }
  return false;
}

// How much of an armour plate is actually exposed, 0 (nothing) to 1 (the whole face). A plate that
// is half behind a barrier still passes a centre-point line test, so two plates at almost the same
// angle from the reticle used to be ordered by whichever happened to be a hair closer to the
// crosshair — and the assist could lock onto the sliver peeking out of cover while the fully exposed
// one beside it stayed unhittable. The face is sampled on a grid instead, so "least occluded" is a
// measurement rather than a guess.
export function plateExposure(court:Court,eye:[number,number,number],center:[number,number,number],normal:number[],width=.27,height=.25,inside?:(point:Point,u:number,v:number)=>boolean){
  const region=sightCorridor(court,eye,center,Math.hypot(width,height)/2);
  const len=Math.hypot(...normal)||1,h=Math.hypot(normal[0],normal[1]);
  const rx=h?normal[1]/h:1,ry=h?-normal[0]/h:0;
  const ux=ry*normal[2]/len,uy=-rx*normal[2]/len,uz=h/len;
  const grid=(n:number)=>{
    let count=0;
    for(let i=0;i<n;i++)for(let j=0;j<n;j++){
      // Stagger the fine grid across 100 distinct horizontal and vertical
      // positions so a straight cover edge at 51% cannot pass as half.
      const a=n===4?.5:((i*3+j)%n+.5)/n,b=n===4?.5:((j*7+i)%n+.5)/n;
      const u=((i+a)/n-.5)*width,v=((j+b)/n-.5)*height;
      const p:Point=[center[0]+rx*u+ux*v,center[1]+ry*u+uy*v,center[2]+uz*v];
      if(!sightBlocked(court,eye,p,0,region)&&(!inside||inside(p,u,v)))count++;
    }
    return count/(n*n);
  };
  const fraction=grid(4);
  return fraction>=.375&&fraction<=.625?grid(10):fraction;
}

// Quaternion rotation of a vector, matching the engine's `_rotate` in the public SDK.
export const rotateVector=(q:number[],v:[number,number,number]):[number,number,number]=>{
  const [x,y,z,w]=q,[vx,vy,vz]=v;
  const tx=2*(y*vz-z*vy),ty=2*(z*vx-x*vz),tz=2*(x*vy-y*vx);
  return [vx+w*tx+y*tz-z*ty,vy+w*ty+z*tx-x*tz,vz+w*tz+x*ty-y*tx];
};

// Face order, mounting offsets and moving centres match physics::armor_axes.
type Face={point:Point;normal:Point;score:number;face:number};
export function robotFaces(robot:Robot,eye:Point){
  const size=robot.chassis_size_m,q=robot.quaternion;
  const faces:Face[]=[];
  if(!size||!q||q.length!==4||robot.role==='aerial')return faces;
  for(let face=0;face<4;face++){
    const angle=face*Math.PI/2,nx=Math.cos(angle),ny=Math.sin(angle);
    const side=face%2?robot.armor_side_hit_center_m:undefined;
    const reach=side?.[0]??(size[face%2]/2-(robot.armor_inset_m??.032)+(robot.armor_mount_offset_m??0));
    const height=side?.[1]??(face%2?robot.armor_side_center_z_m:undefined)??robot.armor_center_z_m??.3;
    const axis:Point=robot.armor_hit_normals?.[face]??[nx*Math.cos(Math.PI/12),ny*Math.cos(Math.PI/12),Math.sin(Math.PI/12)];
    const shift=side?0:robot.armor_hit_face_offset_m??0;
    const offset=rotateVector(q,robot.armor_hit_centers_m?.[face]??
      [nx*reach+axis[0]*shift,ny*reach+axis[1]*shift,height+axis[2]*shift]);
    const point:Point=[robot.x+offset[0],robot.y+offset[1],(robot.z||0)+offset[2]];
    const normal=rotateVector(q,axis);
    const d=[eye[0]-point[0],eye[1]-point[1],eye[2]-point[2]];
    const score=dot(normal,d)/Math.max(.001,Math.hypot(...d));
    faces.push({point,normal,score,face});
  }
  return faces.sort((a,b)=>b.score-a.score);
}

// Training controllers also accept legacy frames without plate geometry.
export function robotPlate(robot:Robot,eye:Point){
  const best=robotFaces(robot,eye)[0];
  if(best)return best;
  const point:Point=[robot.x,robot.y,(robot.z||0)+(robot.armor_center_z_m??.3)];
  return {point,normal:[eye[0]-robot.x,eye[1]-robot.y,0]};
}

export type PlateCandidate={id:string;angle:number;distance:number;priority:number;exposure:number;side?:TeamId;
  /** The face the exposure was measured on; filled in by `lockTarget` before ranking. */
  plate?:{point:Point;normal:number[];face:number;width:number;height:number}};

export type RuneLock={arm:number;hit_deadline:number;pair_deadline:number};
// A network update can arrive between draws. Only use lamps already drawn
// for this feed, at the same interpolated positions as the rotor.
export type RuneView={hit_deadline:number;pair_deadline:number;points:Map<number,Point>};
export const runeViews=new WeakMap<object,Partial<Record<TeamId,RuneView>>>();
export function lockRune(robot:Robot,frame:Frame,vision:VisionPose,keep:RuneLock|null,view:RuneView|undefined):RuneLock|null{
  const rune=frame.court.rune,state=frame.runes?.[robot.team];
  if(!rune||rune.axis_yaw===undefined||state?.status!=='activating'||!runeOperator(robot)||!robot.alive||robot.red_card||robot.weak)return null;
  if(!view||state.relight_at!=null||view.hit_deadline!==state.hit_deadline||view.pair_deadline!==state.pair_deadline)return null;
  const {eye}=vision,project=projection(vision);
  const sign=robot.team==='red'?1:-1;
  let result:RuneLock|null=null,best=Infinity;
  for(const t of state.targets){
    const drawn=view.points.get(t.arm);
    if(!t.lit||!drawn||project(drawn)===null||sightBlocked(frame.court,eye,drawn,0)||vision.blocked?.(drawn))continue;
    const dx=t.x-eye[0],dy=t.y-eye[1];
    if(sign*(dx*Math.cos(rune.axis_yaw)+dy*Math.sin(rune.axis_yaw))<=0)continue;
    const point:Point=[t.x,t.y,t.z],error=project(point);
    if(error===null||sightBlocked(frame.court,eye,point,0)||vision.blocked?.(point))continue;
    const lock={arm:t.arm,hit_deadline:state.hit_deadline,pair_deadline:state.pair_deadline};
    if(keep&&keep.arm===lock.arm&&keep.hit_deadline===lock.hit_deadline&&keep.pair_deadline===lock.pair_deadline)return lock;
    if(error<best){best=error;result=lock;}
  }
  return result;
}

// Only a visible centre may be sent to the solver. A covered front plate
// can give way to a visible side plate on the same chassis.
export function plateSight(court:Court,vision:VisionPose){
  const hits:PlateCandidate[]=[];
  const {eye,muzzle}=vision;
  const project=projection(vision);
  const consider=(id:string,point:Point,normal:number[],face:number,priority:number,width:number,height:number,side?:TeamId)=>{
    const distance=Math.hypot(point[0]-eye[0],point[1]-eye[1]);
    if(distance>LOCK_RANGE||distance<.05)return false;
    const angle=project(point);
    if(angle===null)return false;
    hits.push({id,angle,distance,priority,exposure:0,side,plate:{point,normal,face,width,height}});
    return true;
  };
  function resolve(keep?:string|null,heldFace?:number){
    const eligible:PlateCandidate[]=[];
    const incidence=(h:PlateCandidate)=>{
      const {point,normal}=h.plate!;
      const d=eye.map((x,i)=>x-point[i]);
      return Math.acos(Math.min(1,Math.max(-1,dot(normal,d)/Math.hypot(...d))))-
        (h.id===keep&&h.plate!.face===heldFace?FACE_MARGIN:0);
    };
    const groups=new Map<string,PlateCandidate[]>();
    for(const h of hits){
      if(!groups.has(h.id))groups.set(h.id,[]);
      groups.get(h.id)!.push(h);
    }
    const nearest=(group:PlateCandidate[])=>Math.min(...group.map(c=>c.angle));
    let closest=Infinity;
    for(const group of [...groups.values()].sort((a,b)=>nearest(a)-nearest(b))){
      if(nearest(group)>closest+LOCK_EXPOSURE_BAND)break;
      for(const c of group.sort((a,b)=>incidence(a)-incidence(b))){
        const {point,normal,width,height}=c.plate!;
        if(sightBlocked(court,muzzle,point,0,sightCorridor(court,muzzle,point,0)))continue;
        // The rendered number can be offset from the physics face. Its
        // first sample plus one full diagonal covers the translated grid.
        // Keep this corridor local to one face and one observation.
        let rendered:ReturnType<typeof sightCorridor>|undefined;
        const drawn=(p:Point)=>{
          if(project(p)===null)return false;
          rendered??=sightCorridor(court,eye,p,Math.hypot(width,height));
          return !sightBlocked(court,eye,p,0,rendered);
        };
        if(!drawn(point)||vision.blocked?.(point,c.id,drawn,point,c.plate!.face,0,0))continue;
        c.exposure=plateExposure(court,eye,point,normal,width,height,
          (p,u,v)=>project(p)!==null&&!vision.blocked?.(p,c.id,drawn,point,c.plate!.face,u,v));
        if(c.exposure<.5)continue;
        closest=Math.min(closest,c.angle);
        eligible.push(c);
        break;
      }
    }
    const lock=pickPlate(eligible,keep);
    if(lock?.plate)lock.plate.point=measuredPoint(vision,lock.plate.point);
    return lock;
  }
  return {consider,resolve};
}

export function lockTarget(robot:Robot,robots:Robot[],court:Court,vision:VisionPose,frame:Frame,keep?:string|null,heldFace?:number){
  if(!robot.alive||robot.red_card)return null;
  const {eye}=vision;
  const {consider,resolve}=plateSight(court,vision);
  for(const other of robots){
    if(other.team===robot.team||!other.alive||other.red_card||other.role==='aerial'||vision.hasRig?.(other.id)===false)continue;
    for(const p of robotFaces(other,eye)){
      if(p.score<=0)break;
      consider(other.id,p.point,p.normal,p.face,robotPriority(other.slot),.135,.125);
    }
  }
  const structure=(id:string,b:Structure|undefined,side:TeamId,priority:number)=>{
    if(!b||b.hp<=0||side===robot.team)return;
    const plates=(b.armor_plates??[]).filter(p=>!p.heavy_only||robot.role==='heavy');
    const weak=b.armor_open&&plates.some(p=>p.weakspot);
    const facing=(p:typeof plates[number])=>dot(p.normal,[eye[0]-p.center[0],eye[1]-p.center[1],eye[2]-p.center[2]]);
    for(const p of plates.sort((a,b)=>facing(b)-facing(a))){
      if(facing(p)<=0)break;
      if(weak&&!p.weakspot)continue;
      consider(id,p.center as Point,p.normal,p.face,priority,p.width,p.height,side);
    }
  };
  const enemy=robot.team==='red'?'blue':'red';
  structure(enemy+'_base',frame.bases?.[enemy],enemy,4);
  for(const team of ['red','blue'] as const){
    const post=frame.outposts?.[team];
    structure(team+'_outpost',post,post?.owner??team,5);
  }
  return resolve(keep,heldFace);
}

// Restrict priority and retention to the operator’s current line of aim.
export function pickPlate<T extends PlateCandidate>(candidates:T[],keep?:string|null,band=LOCK_EXPOSURE_BAND):T|null{
  if(!candidates.length)return null;
  const bestAngle=Math.min(...candidates.map(c=>c.angle));
  const near=candidates.filter(c=>c.angle<=bestAngle+band);
  near.sort((a,b)=>a.priority-b.priority||b.exposure-a.exposure||a.angle-b.angle||a.distance-b.distance);
  const best=near[0];
  if(!keep)return best;
  const held=near.find(c=>c.id===keep&&c.priority===best.priority);
  if(!held)return best;
  if(best.id===held.id)return held;
  // A newly exposed plate still takes over, which is why the exposure gap is checked before the
  // angular slack.
  if(best.exposure>held.exposure+.15)return best;
  if(held.angle<=best.angle+KEEP_SLACK||best.angle>held.angle*KEEP_SWITCH)return held;
  return best;
}

// The point under the crosshair for lobbed fire: the crosshair *is* the impact point, so the cockpit
// has to hand the server a world point rather than an angle.
//
// Everything solid the reticle can meet is a candidate and the *nearest* one wins: enemy armour
// plates (ray against the plate plane, inside its outline), then any barrier box in the field — a
// wall, a deck, a barrier, the plinth — and finally the terrain or the court floor. Without the
// boxes, aiming at the wall between the shooter and the target put the round on the ground behind
// it, which is not where the crosshair was.
export const lobPoint=(robot:Robot,frame:Frame,yaw:number,pitch:number,eyeLift:number,opticalCenter?:[number,number,number]):[number,number,number]|null=>{
  const eye:[number,number,number]=opticalCenter??[robot.x,robot.y,(robot.z??0)+(robot.muzzle_height_m??.5)*eyeLift];
  const dir:[number,number,number]=[Math.cos(yaw)*Math.cos(pitch),Math.sin(yaw)*Math.cos(pitch),Math.sin(pitch)];
  // Every solid the ray meets, so the nearest one wins regardless of the order they were tested in.
  const hits:{t:number;point:[number,number,number]}[]=[];
  const keep=(t:number,point:[number,number,number])=>{if(t>1)hits.push({t,point});};
  const structures=[...Object.entries(frame.bases??{}),...Object.entries(frame.outposts??{})];
  for(const [team,structure] of structures){
    if(team===robot.team)continue;
    for(const plate of (structure as {armor_plates?:{center:number[];normal:number[];width?:number;height?:number}[]}).armor_plates??[]){
      const n=plate.normal,c=plate.center;
      const denom=dir[0]*n[0]+dir[1]*n[1]+dir[2]*n[2];
      if(Math.abs(denom)<1e-6)continue;
      const t=((c[0]-eye[0])*n[0]+(c[1]-eye[1])*n[1]+(c[2]-eye[2])*n[2])/denom;
      const hit:[number,number,number]=[eye[0]+dir[0]*t,eye[1]+dir[1]*t,eye[2]+dir[2]*t];
      const along=(hit[0]-c[0])*-n[1]+(hit[1]-c[1])*n[0];
      const across=hit[2]-c[2];
      // A small margin: the shell has a 21 mm bore and the pilot is aiming with a reticle, not a laser.
      if(Math.abs(along)>(plate.width??.135)/2+.12||Math.abs(across)>(plate.height??.125)/2+.12)continue;
      keep(t,hit);
    }
  }
  // Solid barriers, as the same rotated boxes the renderer and the sight test use. The ray is taken
  // into each box's own frame and clipped against its three slabs, so a shot grazing the top edge
  // lands on the top face instead of passing through the corner.
  for(const w of frame.court.obstacles){
    const a=w.rotation??0,c=Math.cos(a),s=Math.sin(a);
    const cx=w.x+w.w/2,cy=w.y+w.h/2;
    const ax=eye[0]-cx,ay=eye[1]-cy;
    const ox=ax*c+ay*s,oy=-ax*s+ay*c;
    const dx=dir[0]*c+dir[1]*s,dy=-dir[0]*s+dir[1]*c;
    const bottom=w.bottom??0,top=bottom+(w.height??1);
    let t0=0,t1=60;
    const slab=(p0:number,p1:number,lo:number,hi:number)=>{
      if(Math.abs(p1)<1e-9)return p0>=lo&&p0<=hi;
      let near=(lo-p0)/p1,far=(hi-p0)/p1;
      if(near>far){const swap=near;near=far;far=swap;}
      t0=Math.max(t0,near);t1=Math.min(t1,far);
      return t0<=t1;
    };
    if(!slab(ox,dx,-w.w/2,w.w/2))continue;
    if(!slab(oy,dy,-w.h/2,w.h/2))continue;
    if(!slab(eye[2],dir[2],bottom,top))continue;
    if(t0<=0||t0>60)continue;
    keep(t0,[eye[0]+dir[0]*t0,eye[1]+dir[1]*t0,eye[2]+dir[2]*t0]);
  }
  if(hits.length){hits.sort((a,b)=>a.t-b.t);return hits[0].point;}
  for(let t=1;t<=45;t+=.25){
    const x=eye[0]+dir[0]*t,y=eye[1]+dir[1]*t,z=eye[2]+dir[2]*t;
    if(x<0||y<0||x>frame.court.width||y>frame.court.height)return null;
    const ground=terrainHeight(frame.court,x,y);
    if(z<=ground)return [x,y,ground];
  }
  return null;
};
