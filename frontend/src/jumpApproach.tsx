import {useMemo,useRef,type MutableRefObject} from 'react';
import {useFrame} from '@react-three/fiber';
import {Color,DoubleSide,MathUtils,type Group,type MeshBasicMaterial} from 'three';
import {terrainHeight} from './terrain';
import {pilotMask} from './pilotHud';
import type {Arena,CameraMode,Frame,RenderFeed,Robot,Terrain} from './types';

// Chassis centre at the button press, measured from each upright face.
// verify_jump_approach.py --player-terrain: Space at 8.71 m, Z at 9.50–9.57 m.
// Keep the paint fixed to the field throughout the run-up, jump and landing.
const steps=[
  {distance:.50,halfWidth:.05},
  {distance:.46,halfWidth:.07},
];
const mint=new Color('#a4f4d7'),light=new Color('#dcfff1');

export function isJumpView(frame:Frame,mode:CameraMode,selected:string,pilot?:string|null){
  return mode==='fpv'&&pilot===selected&&frame.arena.name==='rmuc2027'&&
    frame.robots.some(r=>r.id===pilot&&r.model_slot===305);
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

export function jumpLanes(arena:Arena){
  const lanes=[];
  if(arena.name!=='rmuc2027')return [];
  for(const side of ['red','blue'] as const){
    const sign=side==='red'?1:-1;
    const band=arena.terrain.find(t=>t.id==='central_'+side+'_band');
    const rim=arena.terrain.find(t=>t.id==='central_'+side+'_rim');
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
      if(high>low)lanes.push({id:t.id,edge,sign,x,halfWidth,low,high});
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

export function jumpPaint(arena:Arena,lane:Lane){
  const {x,halfWidth,edge,sign,low,high}=lane;
  const stripe=paint(),arrows=paint();
  const cx=arena.width/2,cy=arena.height/2;
  const at=(px:number,y:number):Point=>[px-cx,terrainHeight(arena,px,y)+.002,y-cy];
  // Keep the floor texture visible through the line and feather its edges.
  const profile:[number,Tint][]=[
    [0,[light,.72]],[.013,[mint,.62]],[.017,[mint,.16]],[halfWidth,[mint,0]],
  ];
  // Split at the crown of the arena so the strip follows both floor slopes.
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
  const gap=Math.abs(r.x-lane.x)-lane.halfWidth;
  return 1-MathUtils.smoothstep(gap,0,.16);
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
  return r?.model_slot===305&&r.alive&&!pilotMask(r,frame.time)?r:null;
}

export function JumpApproach({arena,feed,pilot,enabled}:{
  arena:Arena;feed:MutableRefObject<RenderFeed>;pilot:string;enabled:MutableRefObject<boolean>;
}){
  const root=useRef<Group>(null),lights=useRef<(MeshBasicMaterial|null)[]>([]);
  const lanes=useMemo(()=>jumpLanes(arena).map(lane=>({...lane,...jumpPaint(arena,lane)})),[arena]);
  useFrame(()=>{
    if(!root.current)return;
    const r=enabled.current&&jumpDriver(feed.current,pilot);
    root.current.visible=!!r;
    if(!r)return;
    for(let i=0;i<lanes.length;i++){
      const material=lights.current[i];
      if(material)material.opacity=.22+.56*jumpHighlight(lanes[i],r);
    }
  });
  return <group name="JumpApproach" ref={root} visible={false}>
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
