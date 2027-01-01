import {useMemo,useRef,type MutableRefObject} from 'react';
import {useFrame} from '@react-three/fiber';
import {Color,DoubleSide,MathUtils,type Group,type MeshBasicMaterial} from 'three';
import {terrainHeight} from './terrain';
import {balanceInfantry,inBalanceStance,pilotMask} from './pilotHud';
import {RMUL_MAP,type Court,type CameraMode,type Frame,type RenderFeed,type Robot,type Terrain} from './types';

// Chassis centre at the button press, measured from each upright face.
// Reference approach at 1.42 m/s: Space at 8.71 m, Z at 9.50–9.57 m.
// Keep the paint fixed to the field throughout the run-up, jump and landing.
const steps=[
  {distance:.50,halfWidth:.05},
  {distance:.46,halfWidth:.07},
];
const mint=new Color('#a4f4d7'),light=new Color('#dcfff1');

export function isJumpView(frame:Frame,mode:CameraMode,selected:string,pilot?:string|null){
  return mode==='fpv'&&pilot===selected&&(frame.court.name==='rmuc2027'||frame.court.name===RMUL_MAP)&&
    frame.robots.some(r=>r.id===pilot&&balanceInfantry(r.model_slot));
}

// The first tread flares out towards the second. A bounding box would put
// the ends of both lines over the diagonal edges, in mid-air.
function spanAt(t:Terrain,x:number){
  const points=t.polygon??[];
  let low=Infinity,high=-Infinity;
  for(let i=0;i<points.length;i++){
    const [ax,ay]=points[i],[bx,by]=points[(i+1)%points.length];
    if(ax===bx)continue;
    const u=(x-ax)/(bx-ax);
    if(u< -1e-8||u>1+1e-8)continue;
    const y=ay+(by-ay)*u;
    low=Math.min(low,y);
    high=Math.max(high,y);
  }
  return {low,high};
}

export function jumpLanes(court:Court){
  const lanes=[];
  if(court.name===RMUL_MAP){
    // Both supply-side edges rise by 200 mm. Restrict the existing 200 mm
    // approach guide to each straight face, clear of the tunnel chamfer.
    const {distance,halfWidth}=steps[0];
    for(const side of ['red','blue'] as const){
      const deck=court.terrain.find(t=>t.id===side+'_deck');
      if(!deck)continue;
      const sign=side==='red'?1:-1;
      const edge=sign===1?deck.x:deck.x+deck.w;
      const {low,high}=spanAt(deck,edge);
      if(high>low)lanes.push({id:deck.id,edge,sign,x:edge-sign*distance,halfWidth,low,high,quick:true});
    }
    return lanes;
  }
  if(court.name!=='rmuc2027')return [];
  const field=court as Court & {field_geometry?:{player_terrain?:boolean}};
  const measured=field.field_geometry?.player_terrain===true;
  for(const side of ['red','blue'] as const){
    const sign=side==='red'?1:-1;
    const band=court.terrain.find(t=>t.id==='central_'+side+'_band');
    const rim=court.terrain.find(t=>t.id==='central_'+side+'_rim');
    if(!band||!rim)continue;
    for(const [index,t] of [band,rim].entries()){
      const {distance,halfWidth}=steps[index];
      const edge=sign===1?t.x:t.x+t.w,x=edge-sign*distance;
      let {low,high}=spanAt(t,edge);
      if(t===rim){
        const base=spanAt(band,x-sign*halfWidth);
        low=Math.max(low,base.low);
        high=Math.min(high,base.high);
      }
      if(high>low)lanes.push({id:t.id,edge,sign,x,halfWidth,low,high,quick:measured&&t===band});
    }
  }
  return lanes;
}
type Lane=ReturnType<typeof jumpLanes>[number];
type Point=[number,number,number];
type Paint={position:Float32Array;color:Float32Array};
type Tint=[Color,number];

function paint(){
  const positions:number[]=[],colors:number[]=[];
  function vertex(at:Point,[color,alpha]:Tint){
    positions.push(...at);
    colors.push(color.r,color.g,color.b,alpha);
  }
  return {
    quad(a:Point,b:Point,c:Point,d:Point,from:Tint,to=from){
      vertex(a,from);vertex(b,from);vertex(c,to);
      vertex(a,from);vertex(c,to);vertex(d,to);
    },
    buffers:():Paint=>({position:new Float32Array(positions),color:new Float32Array(colors)}),
  };
}

export function jumpPaint(court:Court,lane:Lane){
  const {x,halfWidth,edge,sign,low,high}=lane;
  const stripe=paint(),arrows=paint();
  const cx=court.width/2,cy=court.height/2;
  const at=(px:number,y:number):Point=>[px-cx,terrainHeight(court,px,y)+.002,y-cy];
  // Keep the floor texture visible through the line and feather its edges.
  const profile:[number,Tint][]=[
    [0,[light,.72]],[.013,[mint,.62]],[.017,[mint,.16]],[halfWidth,[mint,0]],
  ];
  // Split at the crown of the court so the strip follows both floor slopes.
  for(const [a,b] of [[low,Math.min(high,cy)],[Math.max(low,cy),high]]){
    if(a>=b)continue;
    for(let i=1;i<profile.length;i++){
      const [u,from]=profile[i-1],[v,to]=profile[i];
      for(const dir of [-1,1]){
        const l=x+dir*u,r=x+dir*v;
        stripe.quad(at(l,a),at(l,b),at(r,b),at(r,a),from,to);
      }
    }
  }
  // The wheels reach the stripe after it has passed below the cockpit.
  // Put the chevrons on the upper lip so the lower HUD doesn't hide them.
  const count=Math.ceil((high-low)/.4);
  for(let i=0;i<count;i++){
    const y=low+(i+.5)*(high-low)/count;
    const top=(py:number,depth:number)=>at(edge+sign*depth,py);
    for(const dir of [-1,1]){
      const end=y+dir*.06;
      arrows.quad(top(y,.135),top(end,.082),top(end,.055),top(y,.108),[mint,1]);
    }
  }
  return {stripe:stripe.buffers(),arrows:arrows.buffers()};
}

export function jumpHighlight(lane:Lane,r:Robot){
  if(!r.grounded||r.tipped||r.self_righting||r.powered===false||r.y<lane.low||r.y>lane.high)return 0;
  // Space takes 0.20 s to unload both tyres. Advance just the first
  // chevrons by the extra travel during that interval on the faster run-up.
  const speed=lane.sign*r.vx;
  const lead=lane.quick&&speed>1.42?(speed-1.42)*.20:0;
  const gap=Math.abs(r.x+lane.sign*lead-lane.x)-lane.halfWidth;
  return 1-MathUtils.smoothstep(gap,0,.16);
}

// A direct Z jump approaches the diagonal kerb, away from the two
// stair stripes. Draw one static set of chevrons per side on the actual
// tops of the sloped field's kerb sections, including their height changes.
export function diagonalKerbs(court:Court){
  const sides=[];
  if(court.name!=='rmuc2027')return [];
  for(const side of ['red','blue']){
    const id='central_'+side+'_kerb_upper';
    const sections=court.obstacles.filter(w=>w.id===id);
    const angle=sections[0]?.rotation;
    if(angle===undefined||sections.length<2)continue;
    const nx=-Math.sin(angle),ny=Math.cos(angle),arrows=paint();
    let x=0,y=0,width=0;
    for(const w of sections){
      const px=w.x+w.w/2,py=w.y+w.h/2;
      x+=(px-nx*w.h/2)/sections.length;
      y+=(py-ny*w.h/2)/sections.length;
      width+=w.w;
      const at=(along:number,across:number):Point=>[
        px-court.width/2+along*nx+across*ny,(w.bottom??0)+w.height+.002,
        py-court.height/2+along*ny-across*nx,
      ];
      for(const dir of [-1,1]){
        arrows.quad(at(.05,0),at(-.02,dir*.08),at(-.05,dir*.08),at(.02,0),[mint,1]);
      }
    }
    sides.push({id,x,y,nx,ny,width,arrows:arrows.buffers()});
  }
  return sides;
}

export function diagonalHighlight(edge:ReturnType<typeof diagonalKerbs>[number],r:Robot,radius:number){
  if(!r.grounded||r.tipped||r.self_righting||r.powered===false||
      (r.wheel_loads_n?.[0]??0)<=0||(r.wheel_loads_n?.[1]??0)<=0)return 0;
  const {nx,ny}=edge,dx=edge.x-r.x,dy=edge.y-r.y;
  const speed=r.vx*nx+r.vy*ny,drift=r.vx*ny-r.vy*nx;
  if(speed<1.35||Math.abs(drift)>speed*Math.tan(.12))return 0;
  const distance=dx*nx+dy*ny;
  if(distance<=0||Math.abs(dx*ny-dy*nx-drift*distance/speed)>edge.width/2-.4)return 0;
  // 120 Hz traces put the apex at 43–45 steps. Allow a tyre diameter
  // for crossing the lip. This indication never sends a jump command.
  const error=(distance-2*radius)/speed-44/120;
  return 1-MathUtils.smoothstep(Math.abs(error),.04,.12);
}

function PaintGeometry({position,color}:Paint){
  return <bufferGeometry>
    <bufferAttribute attach="attributes-position" args={[position,3]}/>
    <bufferAttribute attach="attributes-color" args={[color,4]}/>
  </bufferGeometry>;
}

export function jumpDriver({frame,replay,prematch,paused}:RenderFeed,pilot:string){
  if(replay||prematch||paused||frame?.status!=='running')return null;
  const r=frame.robots.find(r=>r.id===pilot);
  return r&&balanceInfantry(r.model_slot)&&inBalanceStance(r)&&r.alive&&!pilotMask(r,frame.time)?r:null;
}

export function JumpApproach({court,feed,pilot,enabled}:{
  court:Court;feed:MutableRefObject<RenderFeed>;pilot:string;enabled:MutableRefObject<boolean>;
}){
  const root=useRef<Group>(null),lights=useRef<(MeshBasicMaterial|null)[]>([]);
  const lanes=useMemo(()=>jumpLanes(court).map(lane=>({...lane,...jumpPaint(court,lane)})),[court]);
  const edges=useMemo(()=>diagonalKerbs(court),[court]);
  useFrame(()=>{
    if(!root.current)return;
    const r=enabled.current&&jumpDriver(feed.current,pilot);
    root.current.visible=!!r;
    if(!r)return;
    for(let i=0;i<lanes.length;i++){
      const material=lights.current[i];
      if(material)material.opacity=.22+.56*jumpHighlight(lanes[i],r);
    }
    const radius=feed.current.frame?.robot_models?.[String(r.model_slot)]?.wheel_radius_m;
    for(let i=0;i<edges.length;i++){
      const material=lights.current[lanes.length+i];
      if(material)material.opacity=.22+(radius ? .56*diagonalHighlight(edges[i],r,radius) : 0);
    }
  });
  return <group name="JumpApproach" ref={root} visible={false}>
    {edges.map(({id,arrows},i)=><mesh key={id} name={id}>
      <PaintGeometry {...arrows}/>
      <meshBasicMaterial ref={m=>{lights.current[lanes.length+i]=m;}} vertexColors toneMapped={false} transparent depthWrite={false} side={DoubleSide} forceSinglePass/>
    </mesh>)}
    {lanes.map(({id,stripe,arrows},i)=><group key={id} name={id}>
      <mesh>
        <PaintGeometry {...stripe}/>
        <meshBasicMaterial vertexColors toneMapped={false} transparent depthWrite={false} side={DoubleSide} forceSinglePass/>
      </mesh>
      <mesh>
        <PaintGeometry {...arrows}/>
        <meshBasicMaterial ref={m=>{lights.current[i]=m;}} vertexColors toneMapped={false} transparent depthWrite={false} side={DoubleSide} forceSinglePass/>
      </mesh>
    </group>)}
  </group>;
}
