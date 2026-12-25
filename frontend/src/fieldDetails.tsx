import {useEffect,useMemo} from 'react';
import * as THREE from 'three';
import {radarScene} from './radarScene';
import type {Arena} from './types';

// All dimensions here are metres. The supporting surfaces follow assets/blender/chapter4.py.
// Each fixture gets one opaque vertex-colour mesh. Light guides share the *live* TeamGlow
// of the cloned GLB, so an outpost going dark or changing hands needs no second controller.
const seam=new THREE.Color('#0a1018'), alloy=new THREE.Color('#8799ac'), steel=new THREE.Color('#4c6075');
const enamel=new THREE.Color('#26313e'), white=new THREE.Color('#e1e7ea'), amber=new THREE.Color('#ffbf38');
type Corner=[number,number,number];
const sides=[-1,1];

class Batch {
  positions:number[]=[];
  colours:number[]=[];
  indices:number[]=[];

  // One normal per facet, including the bevels around a hatch.
  polygon(points:Corner[],colour:THREE.Color){
    const first=this.positions.length/3;
    for(const point of points){
      this.positions.push(...point);
      this.colours.push(colour.r,colour.g,colour.b);
    }
    for(let i=2;i<points.length;i++)this.indices.push(first,first+i-1,first+i);
  }

  geometry(){
    const g=new THREE.BufferGeometry();
    g.setAttribute('position',new THREE.Float32BufferAttribute(this.positions,3));
    g.setAttribute('color',new THREE.Float32BufferAttribute(this.colours,3));
    g.setIndex(this.indices);
    g.computeVertexNormals();
    g.computeBoundingSphere();
    return g;
  }
}

// A local face runs to the viewer's right and up. Its apothem can taper with height.
// Positive azimuth points from world +X towards +Z (field +Y).
function face(batch:Batch,azimuth:number,radius:(h:number)=>number,x=0,y=0,z=0){
  const c=Math.cos(azimuth),s=Math.sin(azimuth);
  function point(u:number,h:number,depth:number):Corner{
    const r=radius(h)+depth;
    return [x+c*r+s*u,y+h,z+s*r-c*u];
  }
  function plate(u:number,h:number,w:number,height:number,d:number,colour:THREE.Color,cut=0,bevel=0,topWidth=w){
    function outline(inset:number){
      const a=w/2-inset,b=topWidth/2-inset,lo=h-height/2+inset,hi=h+height/2-inset;
      const xy= cut ? [[-a+cut,lo],[a-cut,lo],[a,lo+cut],[b,hi-cut],[b-cut,hi],[-b+cut,hi],[-b,hi-cut],[-a,lo+cut]]
        : [[-a,lo],[a,lo],[b,hi],[-b,hi]];
      return xy.map(([du,v])=>point(u+du,v,d-bevel+inset));
    }
    const front=outline(bevel);
    batch.polygon(front,colour);
    if(!bevel)return;
    const back=outline(0);
    for(let i=0;i<front.length;i++){
      const j=(i+1)%front.length;
      batch.polygon([back[i],back[j],front[j],front[i]],steel);
    }
  }
  function stud(u:number,h:number,d:number){
    plate(u,h,.018,.018,d,seam,.005);
    plate(u,h,.011,.011,d+.0015,alloy,.003);
  }
  return {plate,stud,point};
}

function base(body:Batch,lights:Batch){
  // CornerPillar is between adjacent pairs of BaseShell hinges. Keep the lower R, the
  // edge strips and the entire swept space of all six half-shells clear.
  const pillar=(h:number)=>.444-(.444-.16)*(h-.12)/(.86-.12);
  for(let i=0;i<3;i++){
    const p=face(body,(2*i+1)*Math.PI/3,pillar);
    p.plate(0,.553,.264,.438,.008,enamel,.026,.006,.112);
    for(const sign of sides){
      p.stud(sign*.106,.367,.011);
      p.stud(sign*.043,.745,.011);
    }
  }
  // BaseFoot uses base_outline(.49,.29) -> base_outline(.475,.285). The three
  // short faces between the armour directions have their own apothem.
  for(let i=0;i<6;i++){
    const r=(h:number)=>{const a=.49-.015*h/.07;return i%2?a/2+Math.sqrt(3)*(.29-.005*h/.07)/2:a;};
    const p=face(body,i*Math.PI/3,r),led=face(lights,i*Math.PI/3,r);
    p.plate(0,.035,.472,.052,.007,enamel,.013,.005);
    p.plate(0,.035,.354,.032,.009,seam,.008);
    for(const sign of sides){
      led.plate(sign*.088,.035,.145,.012,.011,white,.004);
      p.stud(sign*.209,.035,.009);
    }
  }
}

function outpost(body:Batch,lights:Batch){
  // Hexagonal OutpostSkirt and OutpostTower. The lowest rotating part starts at 1.065 m.
  const skirt=(h:number)=>.19-.02*(h-.05)/.52,tower=(h:number)=>.15-.05*(h-.57)/.87;
  for(let i=0;i<6;i++){
    const a=i*Math.PI/3,p=face(body,a,skirt),t=face(body,a,tower);
    // The +X SkirtPanel has a badge centred at .40 m and a vertical light above it.
    if(i!==0)p.plate(0,.284,.165,.367,.009,enamel,.024,.006,.147);
    for(const sign of sides){
      p.stud(sign*.06,.126,.011);
      p.stud(sign*.058,.438,.013);
    }
    p.plate(0,.515,.182,.066,.01,steel,.01,.007);
    p.plate(0,.515,.161,.046,.012,seam,.008);
    face(lights,a,skirt).plate(0,.515,.134,.018,.014,white,.004);
    if(i!==0){
      t.plate(0,.806,.061,.372,.006,seam,.014,.004);
      const led=face(lights,a,tower);
      led.plate(0,.836,.025,.264,.008,white,.008);
      led.plate(0,.668,.025,.041,.008,white,.006);
    }
    if(i!==0)t.plate(0,1.022,.12,.043,.009,steel,.008,.005);
    for(const sign of sides){
      if(i===0)t.plate(sign*.043,1.022,.041,.043,.009,steel,.007,.005);
      t.stud(sign*.043,1.022,.011);
    }
  }
}

interface Gantry {
  kind:'rune_gantry';
  hub_height_m:number;
  post_size_m:number;
  post_center_m:number;
  foot_half_depth_m:number;
  foot_height_m:number;
  foot_outer_m:number;
  pedestal_half_length_m:number;
  pedestal_half_depth_m:number;
  crossbeam_depth_m:number;
  crossbeam_height_m:number;
}
type Field=Arena & {field_geometry?:{player_terrain?:boolean;fixtures:{kind:string}[]}};

function gantry(batch:Batch,arena:Field){
  // 2026 retains RuneGantry. The 2027 exporter bakes it into the map, so use the
  // shared shaft datum and the original fixture rather than a particular mesh pivot.
  const r=arena.rune,g=arena.field_geometry?.fixtures?.find((f):f is Gantry=>f.kind==='rune_gantry');
  if(!g||!r||r.axis_yaw===undefined)return;
  const x=r.x-arena.width/2,z=r.y-arena.height/2,y=r.z-g.hub_height_m,a=r.axis_yaw;
  const c=Math.cos(a),s=Math.sin(a),L=g.pedestal_half_length_m,inner=g.post_center_m-g.post_size_m/2;
  for(const angle of [a,a+Math.PI]){
    const beam=face(batch,angle,()=>g.crossbeam_depth_m/2,x,y,z);
    const doors=face(batch,angle,()=>g.pedestal_half_depth_m,x,y,z);
    for(const side of sides){
      const postOffset=side*g.post_center_m,footOffset=side*(L+g.foot_outer_m)/2;
      const post=face(batch,angle,()=>g.post_size_m/2,x-s*postOffset,y,z+c*postOffset);
      const foot=face(batch,angle,()=>g.foot_half_depth_m,x-s*footOffset,y,z+c*footOffset);
      const h=g.foot_height_m/2;
      foot.plate(0,h,.288,.282,.011,enamel,.027,.009,.225);
      foot.plate(0,h,.213,.126,.013,seam,.012);
      for(const sign of sides){
        foot.stud(sign*.096,h-.106,.014);
        foot.stud(sign*.079,h+.106,.014);
      }
      // Index the post without crossing the hangar brackets or the cable conduit.
      post.plate(0,.523,.138,.191,.01,enamel,.016,.006);
      post.plate(0,.523,.112,.105,.012,amber,.008);
      post.plate(0,g.hub_height_m,.147,.296,.012,steel,.02,.008);
      post.plate(0,g.hub_height_m,.113,.118,.014,enamel,.012);
      for(const j of [-1,1])for(const k of [-1,1])post.stud(k*.04,g.hub_height_m+j*.104,.015);
      // Keep the rib caps exposed at the ends of each bay.
      for(let k=1;k<5;k++){
        const u=side*inner*(k+.5)/5;
        beam.plate(u,g.hub_height_m,inner/5-.026,g.crossbeam_height_m-.04,.005,seam,.012,.004);
      }
      // PedestalAccessPanel is in the map at the same height in both seasons.
      for(const offset of [.2,.6]){
        const u=side*offset*L;
        doors.plate(u,.14,.299,.106,.011,enamel,.014,.006);
        doors.plate(u,.14,.178,.065,.013,seam,.008);
        for(const j of sides)doors.stud(u+j*.123,.14,.013);
      }
    }
  }
}

function fence(batch:Batch,arena:Arena){
  // c4_fence uses 70 mm uprights outside the 28 x 15 m play area. Reflectors
  // stay inside the post width, leaving all of the original mesh openings clear.
  function markers(angle:number,x:number,z:number){
    const post=face(batch,angle,()=>0,x,0,z);
    post.plate(0,.566,.065,.095,.004,alloy);
  }
  for(const sign of sides){
    for(let i=1;i<14;i++)markers(-sign*Math.PI/2,i*2-arena.width/2,sign*(arena.height/2+.01));
    for(let i=1;i<8;i++)markers(sign>0?Math.PI:0,sign*(arena.width/2+.01),i*1.875-arena.height/2);
  }
}

// The two 600 mm boundary kerbs differ in length between years. Index the
// inward faces in field X (metres), aligned with the existing 2 m fence posts.
function kerbMarkers(batch:Batch,arena:Arena){
  const segments=['abcdef','bc','abdeg','abcdg','bcfg','acdfg','acdefg','abc','abcdefg','abcdfg'];
  for(const wall of arena.obstacles as (Arena['obstacles'][number]&{id:string})[]){
    if(wall.id!=='red_kerb_0'&&wall.id!=='blue_kerb_0')continue;
    if(wall.bottom===undefined||wall.rotation===undefined)continue;
    const mid=wall.x+wall.w/2,dir=Math.cos(wall.rotation);
    const p=face(batch,wall.rotation+Math.PI/2,()=>wall.h/2,mid-arena.width/2,wall.bottom,wall.y+wall.h/2-arena.height/2);
    const h=wall.height-.141;
    for(let x=2;x<arena.width;x+=2){
      if(Math.abs(x-mid)>wall.w/2-.24)continue;
      const u=dir*(x-mid);
      p.plate(u,h,.415,.204,.011,seam,.029,.008);
      for(const sign of sides)p.stud(u+sign*.178,h,.013);
      for(const [j,digit] of Array.from(String(x).padStart(2,'0')).entries()){
        const v=u+.108*(j-.5),active=segments[Number(digit)];
        for(const [k,id] of ['a','g','d'].entries())if(active.includes(id))p.plate(v,h+(1-k)*.062,.058,.016,.013,white);
        for(const [k,id] of ['f','b','e','c'].entries())if(active.includes(id))
          p.plate(v+(k%2?.036:-.036),h+(k<2?.031:-.031),.016,.047,.013,white);
      }
    }
  }
}

// Figs. 4-4, 4-18, 4-19. The radar decks are outside the fence and are
// scenery only. Local u goes towards the stairs, d away from the field.
// Both coordinate axes reverse together on blue so the stairs stay outboard.
function radarDecks(batch:Batch,arena:Arena){
  if(arena.floor_slope_deg===undefined)return;
  const ground=arena.height/2*Math.tan(arena.floor_slope_deg*Math.PI/180);
  const dark=new THREE.Color('#282d34'),tread=new THREE.Color('#474e58');
  const edge=arena.width/2+.06+.425; // c4_fence centre line and fig. 4-19 gap
  const half=3.4/2,end=half+1.21,depth=1.16,deck=2.4,landing=deck-.25;
  const foot=deck-2.7,top=deck+1.1,rail=.04;
  for(const sign of sides){
    const at=(u:number,h:number,d:number):Corner=>[-sign*(edge+d),ground+h,sign*u];
    // A rigid section between two elevations, also used for the stair rails.
    function block(l:number,r:number,f:number,b:number,lo:number,hi:number,color:THREE.Color,rise=0){
      const A=at(l,lo,f),B=at(r,lo,f),C=at(r,hi,f),D=at(l,hi,f);
      const E=at(l,lo+rise,b),F=at(r,lo+rise,b),G=at(r,hi+rise,b),H=at(l,hi+rise,b);
      batch.polygon([A,D,C,B],color);batch.polygon([E,F,G,H],color);
      batch.polygon([A,E,H,D],color);batch.polygon([B,C,G,F],color);
      batch.polygon([D,H,G,C],color);batch.polygon([A,B,F,E],color);
    }
    // Venue's aisle is lower than the manual's reference floor. Extend only
    // the foundation to the existing floor without changing the deck datum.
    const floor=-.86-ground;
    block(-half,end,0,depth,floor,foot,dark);
    // Leave the centre gate open. Two piers carry the sensor deck.
    block(-half,-half+.4,0,depth,foot,landing,dark);
    block(half-.4,half,0,depth,foot,landing,dark);
    block(-half,half,0,depth,landing,deck,tread);
    block(-half,-half+.426,.23,.23+.509,deck,deck+.19,enamel);
    block(-half,-half+.426,.23-rail,.23,deck,deck+.19,steel);
    // The drawing shows the compute shelves on the entrance-facing pier.
    const inset=(depth-.9)/2;
    for(const h of [foot+.2,foot+1.1]){
      block(half-.4-rail,half-.4,inset,depth-inset,h,h+rail,steel);
    }
    // 150 mm cable opening in the landing. Bridge the square patch to
    // a circular rim instead of drawing a black disc on a solid plate.
    const u=(half+end)/2,d=.235,r=.075;
    block(half,u-r,0,depth,foot,landing,dark);
    block(u+r,end,0,depth,foot,landing,dark);
    block(u-r,u+r,0,d-r,foot,landing,dark);
    block(u-r,u+r,d+r,depth,foot,landing,dark);
    function rim(i:number){
      const angle=i*Math.PI/8,x=Math.cos(angle),z=Math.sin(angle);
      const k=r/Math.max(Math.abs(x),Math.abs(z));
      return [at(u+x*k,landing,d+z*k),at(u+x*r,landing,d+z*r),at(u+x*r,foot,d+z*r)];
    }
    for(let i=0;i<16;i++){
      const [a,b,c]=rim(i),[e,f,g]=rim(i+1);
      batch.polygon([a,b,f,e],dark);
      batch.polygon([b,c,g,f],seam);
    }
    // Nine treads before the landing, 10 equal rises through 2450 mm.
    const run=.25,rise=(landing-foot)/10;
    block(half,end,depth,depth+9*run,floor,foot,dark);
    for(let i=0;i<9;i++){
      const h=landing-(i+1)*rise;
      block(half,end,depth+i*run,depth+(i+1)*run,foot,h,tread);
    }
    // Keep the passage from deck to stairs free of crossbars.
    for(const z of [0,depth-rail]){
      block(-half,half,z,z+rail,top-rail,top,dark);
      for(let i=0;i<=17;i++){
        const x=-half+(3.4-rail)*i/17;
        block(x,x+rail,z,z+rail,deck,top-rail,dark);
      }
    }
    block(half,end,0,rail,top-rail,top,dark);
    for(let i=1;i<6;i++){
      const x=half+(1.21-rail)*i/6;
      block(x,x+rail,0,rail,landing,top-rail,dark);
    }
    for(const x of [-half,end-rail]){
      block(x,x+rail,rail,depth-rail,top-rail,top,dark);
      for(let i=1;i<6;i++){
        const z=(depth-rail)*i/6;
        block(x,x+rail,z,z+rail,x<0?deck:landing,top-rail,dark);
      }
    }
    block(end-rail,end,0,rail,landing,top-rail,dark);
    block(end-rail,end,depth-rail,depth,landing,top-rail,dark);
    for(const x of [half,end-rail]){
      block(x,x+rail,depth,depth+9*run,top-rail,top,dark,-9*rise);
      for(let i=1;i<=9;i++){
        const z=depth+i*run;
        block(x,x+rail,z-rail,z,landing-i*rise,top-i*rise-rail,dark);
      }
    }
  }
}

interface Details {
  body:THREE.BufferGeometry;
  lamps?:{geometry:THREE.BufferGeometry;material:THREE.MeshStandardMaterial};
}

export function structureDetails(asset:THREE.Object3D,url:string):Details|null{
  const build=url==='/assets/base-ch4.glb'?base:url==='/assets/outpost-ch4.glb'?outpost:null;
  if(!build||!asset.getObjectByName(build===base?'Base':'Outpost'))return null;
  let light:THREE.MeshStandardMaterial|undefined;
  asset.traverse(o=>{
    if(o instanceof THREE.Mesh&&o.material instanceof THREE.MeshStandardMaterial&&o.material.name==='TeamGlow')light=o.material;
  });
  const body=new Batch(),lamps=new Batch();
  build(body,lamps);
  return {body:body.geometry(),lamps:light?{geometry:lamps.geometry(),material:light}:undefined};
}

// End caps in s27_wall are perpendicular cuts. Join only the adjacent
// pieces of the same rail. Leave the central rim and both ramp lanes open.
function joinDeckRails(batch:Batch,arena:Arena){
  const walls=new Map((arena.obstacles as (Arena['obstacles'][number]&{id:string})[]).map(w=>[w.id,w]));
  for(const team of ['red','blue']){
    const rail=(name:string)=>walls.get('central_'+team+'_kerb_'+name);
    for(const [a,b] of [['upper','strip_0'],['strip_1','lower'],['lower','outpost'],['outpost','end']]){
      const left=rail(a),right=rail(b);
      if(!left||!right||left.bottom===undefined||right.bottom!==left.bottom||left.height!==right.height)continue;
      const base=left.bottom,top=base+left.height;
      for(const cap of [false,true]){
        const pair=[left,right].map(w=>{
          const u=new THREE.Vector2(Math.cos(w.rotation??0),Math.sin(w.rotation??0));
          const mid=new THREE.Vector2(w.x+(w.w-arena.width)/2,w.y+(w.h-arena.height)/2);
          const half=(w.h+(cap?.01:0))/2;
          return [1,-1].map(s=>({end:mid.clone().addScaledVector(u,s*w.w/2),edge:new THREE.Vector2(-u.y,u.x).multiplyScalar(s*half)}));
        });
        const [i,j]=pair[0].flatMap(i=>pair[1].map(j=>[i,j])).sort(([a,b],[c,d])=>a.end.distanceToSquared(b.end)-c.end.distanceToSquared(d.end))[0];
        if(i.end.distanceTo(j.end)>Math.min(left.h,right.h))continue;
        const det=i.edge.cross(j.edge);
        if(Math.abs(det)<1e-10)continue;
        const joint=i.end.clone().addScaledVector(i.edge,j.end.clone().sub(i.end).cross(j.edge)/det);
        // The two open ends coincide at the inside corner. Bridge the
        // triangular notch from that corner to the two outside ends.
        const outer=(e:typeof i)=>e.end.clone().addScaledVector(e.edge,e.end.clone().sub(joint).dot(e.edge)>0?1:-1);
        let u=outer(i),v=outer(j);
        if(u.clone().sub(joint).cross(v.clone().sub(joint))>0)[u,v]=[v,u];
        const xyz=(pt:THREE.Vector2,y:number):Corner=>[pt.x,y,pt.y];
        const lo=cap?top:base,hi=cap?top+.012:top;
        batch.polygon([xyz(joint,hi),xyz(u,hi),xyz(v,hi)],steel);
        batch.polygon([xyz(u,hi),xyz(u,lo),xyz(v,lo),xyz(v,hi)],cap?steel:alloy);
      }
    }
  }
}
export function mapDetails(arena:Field,measured=false):Details|null{
  if(!(arena.asset==='/assets/map-rmuc2026-ch4v3.glb'&&arena.layout_revision==='chapter4-2026-v3')&&
     !(arena.asset==='/assets/map-rmuc2027.glb'&&arena.layout_revision==='chapter4-2027-v2'))return null;
  const batch=new Batch();
  if(!measured)gantry(batch,arena);
  fence(batch,arena);
  kerbMarkers(batch,arena);
  if(measured&&!arena.field_geometry?.player_terrain)joinDeckRails(batch,arena);
  if(arena.asset==='/assets/map-rmuc2027.glb')radarDecks(batch,arena);
  return {body:batch.geometry()};
}

function Trim({details}:{details:Details|null}){
  useEffect(()=>()=>{details?.body.dispose();details?.lamps?.geometry.dispose();},[details]);
  if(!details)return null;
  return <>
    <mesh name="FieldDetail" geometry={details.body} receiveShadow>
      <meshStandardMaterial vertexColors metalness={.34} roughness={.54}/>
    </mesh>
    {details.lamps&&<mesh name="FieldDetailLights" geometry={details.lamps.geometry} material={details.lamps.material}/>}
  </>;
}

export function StructureDetails({asset,url}:{asset:THREE.Object3D;url:string}){
  const details=useMemo(()=>structureDetails(asset,url),[asset,url]);
  return <Trim details={details}/>;
}

export function MapDetails({arena,measured=false}:{arena:Arena;measured?:boolean}){
  const details=useMemo(()=>mapDetails(arena,measured),[arena,measured]);
  const sensors=useMemo(()=>details&&arena.asset==='/assets/map-rmuc2027.glb'&&arena.floor_slope_deg!==undefined?radarScene(arena):null,[details,arena]);
  useEffect(()=>()=>{const model=sensors?.children[0];if(model instanceof THREE.Mesh){model.geometry.dispose();model.material.dispose();}},[sensors]);
  return <><Trim details={details}/>{sensors&&<primitive object={sensors}/>}</>;
}
