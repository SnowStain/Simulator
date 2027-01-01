import {use,useEffect,useLayoutEffect,useMemo,useRef} from 'react';
import type {VenueAtlas} from './metalReflections';
import {WorkingLights} from './workingLights';
import {options} from './player/options';
import {useFrame} from '@react-three/fiber';
import * as THREE from 'three';
import type {Court} from './types';
import {hallAtlas} from './hallAtlas';
import {circuit,hallSkin,trussHaze} from './hallSkin';
import type {HallCues} from './hallCues';
import {Batch,HallRanges,ring,screen,white,type Tile,type V} from './hallBatch';
import {finalsFloor} from './finalsHall';
import {entryHeight} from './ucEntrance';

const TAU=Math.PI*2,cos=Math.cos,sin=Math.sin;

// Four straight stands share the same rectangular corners at every height.
// Local u runs left to right as seen from the court, so signs read inwards.
function stands(b:Batch){
  for(const sign of [-1,1])for(const end of [false,true]){
    const half=end?18:24;
    const point=(u:number,y:number,offset:number):V=>end
      ?[sign*(24+offset),y,sign*u]
      :[sign*u,y,-sign*(18+offset)];
    function band(y:number,h:number,r:number,dr:number,color:number,strip?:[number,number],copies=1,shade=1){
      const tile:Tile=strip?[4,strip[0],2044,strip[1]]:white;
      for(let i=0;i<copies;i++){
        const l=2*i/copies-1,t=2*(i+1)/copies-1;
        b.quad(point(l*(half+r),y,r),point(t*(half+r),y,r),
          point(t*(half+r+dr),y+h,r+dr),point(l*(half+r+dr),y+h,r+dr),color,tile,shade);
      }
    }
    function seats(y:number,h:number,r:number,color:number,shade:number){
      // Clip at the diagonal corner aisles. Keep the seat pitch identical
      // from front to back by cropping the UVs of the two outer panels.
      const depth=7,aisle=.92,front=half+r-aisle,back=front+depth;
      const panels=Math.round(2*back/24),width=2*back/panels;
      for(let i=0;i<panels;i++){
        const l=-back+i*width,t=-back+(i+1)*width;
        const a=Math.max(l,-front),c=Math.min(t,front);
        b.quad(point(a,y,r),point(c,y,r),point(t,y+h,r+depth),point(l,y+h,r+depth),
          color,[4,6,2044,505],shade,[4+2040*(a-l)/width,4+2040*(c-l)/width]);
      }
      // Each adjoining side supplies half of the staircase at the corner.
      for(const side of [-1,1])for(let row=0;row<12;row++){
        const u=r+depth*row/12,v=r+depth*(row+1)/12;
        const lo=y+h*row/12,hi=y+h*(row+1)/12;
        const edge=(offset:number,height:number,inset=0)=>point(side*(half+offset-inset),height,offset);
        b.triangle(edge(u,lo,aisle),edge(u,hi,aisle),edge(v,hi,aisle),0x292531);
        b.quad(edge(u,lo),edge(u,lo,aisle),edge(u,hi,aisle),edge(u,hi),0x211e2b);
        b.quad(edge(u,hi),edge(u,hi,aisle),edge(v,hi,aisle),edge(v,hi),0x39343f,white,.68);
      }
    }
    band(-1,2.55,0,0,0x181624,undefined,1,.22);
    band(1.55,.68,0,0,0x69648a,[902,1018],end?3:4);
    b.channel=circuit.crowd;
    seats(2.23,4.62,0,0xc9c4f4,1.02);
    band(6.85,2.27,7,0,0x83729a,[517,760],end?3:4);
    band(9.12,.26,7,-.6,0x161420);
    b.channel=circuit.ribbon;
    band(9.38,.89,6.4,0,0xffffff,[773,891],end?3:4);
    b.channel=circuit.crowd;
    band(10.27,.28,6.4,.6,0x3c3340);
    seats(10.55,4.9,7,0x9088ad,1.2);
    b.channel=circuit.house;
    band(15.45,9,14,0,0x171620,undefined,1,.38);
    for(const y of [2.35,2.81,6.93,7.35,10.77]){
      band(y,.046,y<3?-.06:y<8?6.8:6.97,0,0x696370);
    }
    // Include the start corner only. The next side owns the other post.
    const count=end?20:28;
    for(let i=0;i<count;i++){
      const u=2*i/count-1;
      b.box(...point(u*(half-.06),2.54,-.06),.05,.64,.05,0x57525e);
      b.box(...point(u*(half+13.8),19.7,13.8),.22,8.5,.22,0x34313b);
    }
  }
}

function cube(){
  const b=new Batch();
  b.box(0,10.41,0,8.05,4.84,8.05,0x14141d);
  const side=(i:number,u:number,y:number,r:number):V=>{
    const a=i*Math.PI/2;
    return [u*cos(a)+r*sin(a),y,r*cos(a)-u*sin(a)];
  };
  for(let i=0;i<4;i++){
    const p=(u:number,y:number)=>side(i,u,y,4.044);
    b.channel=circuit.screen;
    b.quad(p(-3.94,8.15),p(3.94,8.15),p(3.94,12.59),p(-3.94,12.59),0xffffff,screen);
    b.channel=circuit.house;
    for(let k=-2;k<=2;k++){
      const [x,,z]=side(i,k*1.49,0,3.95);
      b.box(x,7.93,z,.19,.24,.19,0x282838);
      b.box(x,7.798,z,.115,.025,.115,k%2?0x434459:0xfff2d3);
    }
    const [x,,z]=side(i,3.96,0,3.96);
    b.box(x,17.76,z,.046,9.9,.046,0x555160);
  }
  b.channel=circuit.screen;
  b.quad([-4.015,7.98,-4.015],[4.015,7.98,-4.015],[4.015,7.98,4.015],[-4.015,7.98,4.015],0xffffff,[5,1625,855,2034]);
  for(let i=0;i<64;i++){
    const p=(j:number,y:number,r=5.78):V=>[r*sin((j-8)*TAU/64),y,r*cos((j-8)*TAU/64)];
    const width=(ring[2]-ring[0])/16,x=ring[0]+width*(i%16);
    b.channel=circuit.ribbon;
    b.quad(p(i,13),p(i+1,13),p(i+1,14.26),p(i,14.26),0xfffaff,[x,ring[1],x+width,ring[3]]);
    b.channel=circuit.house;
    for(const y of [12.89,14.26,14.46])b.quad(p(i,y),p(i+1,y),p(i+1,y+.11),p(i,y+.11),0x302e3d);
    b.quad(p(i,12.89),p(i+1,12.89),p(i+1,12.89,4.0),p(i,12.89,4.0),0x242333);
  }
  return b.finish();
}

// Longitudinal catwalks, diagonal truss webs, suspended loudspeakers and banners.
function rafters(){
  const b=new Batch(),lamps:number[]=[],beams:number[]=[];
  const ranges=new HallRanges();
  b.quad([-42,23,-36],[-42,23,36],[42,23,36],[42,23,-36],0x15151e);
  for(let z=-30;z<=30;z+=3)b.box(0,22.85,z,76,.19,.12,0x33313a);
  for(let x=-36;x<=36;x+=3)b.box(x,22.75,0,.15,.2,64,0x2e2b36);
  for(const x of [-24,-16,-10,-5,0,5,10,16,24]){
    ranges.mark(b);
    const y=Math.abs(x)>18?19:17.4;
    for(const s of [-1,1]){
      const u=x+s*.29;
      for(const h of [y,y+.61])b.box(u,h,0,.078,.08,49,0x383644);
      for(let z=-24;z<24;z++){
        const v=y+(z%2?.61:0),w=y+(z%2?0:.61);
        b.quad([u,v-.035,z],[u,w-.035,z+1],[u,w+.035,z+1],[u,v+.035,z],0x41404b);
      }
    }
    for(let z=-24;z<=24;z+=4){
      b.box(x,y,z,.63,.08,.07,0x343242);
      if(z%8===0)b.box(x,(22.8+y)/2,z,.052,22.8-y,.052,0x454052);
      if(Math.abs(x)>18||Math.abs(z)>16)continue;
      b.box(x,y-.21,z,.38,.4,.38,0x2a2936);
      b.box(x,y-.42,z,.25,.025,.25,0xfffbea);
      lamps.push(x,y-.48,z);
      if((Math.abs(x)===10&&Math.abs(z)===8)||([5,16].includes(Math.abs(x))&&Math.abs(z)===4))beams.push(x,y-.48,z);
    }
  }
  for(const s of [-1,1]){
    ranges.mark(b);
    for(const x of [-11,11]){
      b.box(x,16.6,s*8,.054,6.2,.054,0x424250);
      for(let i=0;i<6;i++)b.box(x,13.97-.33*i,s*(8-.015*i*i),.85,.315,.6,0x272735);
    }
    for(const side of [-1,1])for(let k=0;k<5;k++){
      const x=side*14.175+(k-2)*2.24,z=s*16.163;
      const u=1032+104*k;
      b.box(x,15.54,z,2.08,.075,.097,0x6b6774);
      for(const sign of [-1,1])b.box(x+sign*.84,16.734,z,.017,2.356,.017,0x534d58);
      b.channel=circuit.screen;
      b.quad([x+s*.96,11.05,z],[x-s*.96,11.05,z],[x-s*.96,15.51,z],[x+s*.96,15.51,z],0xffffff,[u,1029,u+98,1300],.75);
      b.triangle([x-.96,11.05,z],[x+.96,11.05,z],[x,10.45,z],k%2?0xbc7a24:0x1756aa);
      b.box(x,15.58,z,.42,.061,.213,0xf6f6ff);
      b.channel=circuit.house;
    }
  }
  const points=new THREE.BufferGeometry();
  points.setAttribute('position',new THREE.Float32BufferAttribute(lamps,3));
  const {geometry:structure,clip}=ranges.finish(b);
  return {structure,clip,points,beams};
}

function flare(){
  const canvas=document.createElement('canvas');
  canvas.width=canvas.height=128;
  const c=canvas.getContext('2d')!,g=c.createRadialGradient(64,64,0,64,64,64);
  for(const [r,a] of [[0,1],[.04,1],[.075,.43],[.16,.19],[.4,.057],[1,0]])
    g.addColorStop(r,'rgba(255,251,236,'+a+')');
  c.fillStyle=g;c.fillRect(0,0,128,128);
  return new THREE.CanvasTexture(canvas);
}

let screenStill:Promise<HTMLImageElement|null>|undefined;
function finalsStill(){
  return screenStill??=new THREE.ImageLoader().loadAsync(new URL('./finalsScreen.webp',import.meta.url).href)
    .catch(()=>null);
}

export function Venue({season,court,cues,atlas}:{season:string;court?:Court;cues:HallCues;atlas:VenueAtlas}){
  // The scene is keyed by layout in CourtScene. A live snapshot replaces
  // the court object even though its floor plan hasn't changed.
  const still=court?.layout_revision==='chapter4-2027-v2'?use(finalsStill()):null;
  const map=useMemo(()=>hallAtlas(season,court,still),[season,still,court?.asset,court?.layout_revision,court?.width,court?.height]);
  useLayoutEffect(()=>{atlas.value=map;return ()=>{atlas.value=null;};},[map,atlas]);
  const ground=court?.layout_revision==='chapter4-2027-v2'&&court.floor_slope_deg!==undefined
    ?entryHeight(court.height,court.floor_slope_deg):null;
  const bowl=useMemo(()=>finalsFloor(ground,stands),[ground]);
  const roof=useMemo(rafters,[]),board=useMemo(cube,[]),glow=useMemo(flare,[]);
  const high=useRef<THREE.Group>(null),led=useRef<THREE.Mesh>(null);
  const skin=useMemo(()=>hallSkin(map,cues),[map,cues]);
  const haze=useMemo(()=>trussHaze(cues),[cues]);
  const bulbs=useRef<THREE.PointsMaterial>(null);
  useFrame(({camera})=>{
    // Use the final pose after the director, before the sight and main passes.
    if(high.current)high.current.visible=camera.position.y<10.8;
    if(led.current)led.current.visible=camera.position.y<7.5;
    haze.visible=cues.uHallCue.value.y>0||cues.uFinalWash.value.w>0;
    if(bulbs.current){
      const {y:show,w:accent}=cues.uHallCue.value,wash=cues.uFinalWash.value;
      bulbs.current.opacity=.77-.34*show+.2*accent;
      bulbs.current.color.setRGB(1.-wash.w*(1.-wash.x),1.-wash.w*(1.-wash.y),1.-wash.w*(1.-wash.z));
    }
  },.5);
  useEffect(()=>()=>map.dispose(),[map]);
  useEffect(()=>()=>skin.dispose(),[skin]);
  useEffect(()=>()=>{haze.geometry.dispose();haze.material.dispose();},[haze]);
  useEffect(()=>()=>bowl.geometry.dispose(),[bowl]);
  useEffect(()=>()=>{roof.structure.dispose();roof.points.dispose();board.dispose();glow.dispose();},[roof,board,glow]);
  return <group name="Court hall">
    {/* Opaque architecture goes behind the court's depth writes. The
        additive fixtures still follow the ordinary transparent pass. */}
    <mesh name="Finals stands" geometry={bowl.geometry} material={skin} renderOrder={1} onBeforeRender={bowl.clip} raycast={()=>{}}/>
    <primitive object={haze}/>
    {options.effects!=='low'&&<WorkingLights lamps={roof.beams} cues={cues} ceiling={10.8}/>}
    <group ref={high} name="Ceiling">
      <mesh geometry={roof.structure} material={skin} renderOrder={1} onBeforeRender={roof.clip}/>
      <points geometry={roof.points} raycast={()=>{}}>
        <pointsMaterial ref={bulbs} map={glow} size={7.5} transparent depthWrite={false} blending={THREE.AdditiveBlending} toneMapped={false}/>
      </points>
      <mesh ref={led} name="Score cube" geometry={board} material={skin} renderOrder={1}/>
    </group>
  </group>;
}
