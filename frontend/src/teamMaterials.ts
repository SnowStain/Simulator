import * as THREE from 'three';
import type {Robot,TeamId} from './types';

// Same physical LEDs in both windows. Pitch and diameter are visual
// measurements of the supplied SM01 photograph, in millimetres.
const pitchX=4.2,pitchY=3,diameter=2.1;
const heatDisplays=new WeakMap<THREE.Object3D,{value:number}>();
export const detectorLevel=(root:THREE.Object3D)=>heatDisplays.get(root);
const detectorGrids=new WeakMap<THREE.Mesh,{grid:THREE.Vector4,pitch:number}>();
function detectorDisplay(mesh:THREE.Mesh,material:THREE.MeshStandardMaterial,level:{value:number}){
  const g=mesh.geometry;
  if(!g.boundingBox)g.computeBoundingBox();
  const {min,max}=g.boundingBox!;
  // Use the common flat span inside the sloping front and rear bevels.
  const heavy=(max.y-min.y)>.02;
  const left=min.x*1000+(heavy?2.5:0),right=max.x*1000-(heavy?13.5:7.9);
  const columns=1+Math.floor((right-left-diameter+.001)/pitchX);
  const rows=Math.floor(((max.y-min.y)*1000-(heavy?8:2)+.001)/pitchY);
  const grid=new THREE.Vector4((left+right)/2,(min.y+max.y)*500,columns,rows);
  detectorGrids.set(mesh,{grid,pitch:pitchX});
  const nominal=material.emissiveIntensity;
  material.toneMapped=false;
  material.customProgramCacheKey=()=> 'referee-detector-dots';
  material.onBeforeCompile=shader=>{
    shader.uniforms.detectorLevel=level;
    shader.uniforms.detectorGrid={value:grid};
    shader.vertexShader='varying vec2 vDetector;\n'+shader.vertexShader.replace(
      '#include <begin_vertex>','#include <begin_vertex>\nvDetector=position.xy*1000.0;');
    shader.fragmentShader='varying vec2 vDetector; uniform float detectorLevel; uniform vec4 detectorGrid;\n'+
      shader.fragmentShader.replace('#include <opaque_fragment>',`
        vec2 stepMM=vec2(${pitchX.toFixed(2)},${pitchY.toFixed(2)});
        vec2 cell=(vDetector-detectorGrid.xy)/stepMM+detectorGrid.zw*0.5;
        vec2 indexLED=floor(cell);
        vec2 spacing=fwidth(cell);
        float farMix=smoothstep(0.32,1.0,max(spacing.x,spacing.y));
        float radius=length((fract(cell)-0.5)*stepMM);
        float dotLED=1.0-smoothstep(0.72,${(diameter/2+.33).toFixed(2)},radius);
        float haze=exp(-0.62*radius*radius);
        float inside=step(0.0,min(indexLED.x,indexLED.y))*
          step(indexLED.x+1.0,detectorGrid.z)*step(indexLED.y+1.0,detectorGrid.w);
        float lit=step(indexLED.x+0.5,detectorLevel*detectorGrid.z);
        float activeLED=inside*lit*step(0.001,max(emissive.r,emissive.b));
        vec3 hue=detectorLevel>1.0?vec3(1.0,0.045,0.38):emissive/max(0.001,max(emissive.r,emissive.b));
        vec3 diffuser=vec3(0.038,0.042,0.046)+vec3(inside*mix(0.115*dotLED,0.03,farMix));
        float intensity=mix(0.075+1.22*dotLED+0.55*haze,0.86,farMix);
        outgoingLight=diffuser*(1.0-activeLED*0.8)+activeLED*hue*intensity*(max(emissive.r,emissive.b)/${nominal.toFixed(4)});
        #include <opaque_fragment>`);
  };
}

// Broadcast palette: saturated referee-light colours for LEDs and HUD fills; TEAM_COLORS stays the softer UI tint.
export const LED_COLORS:Record<TeamId,string>={red:'#ff3b30',blue:'#2f8cff'};
export const SHELL:Record<TeamId,string>={red:'#1c1517',blue:'#131922'};
// Smallest geometry radius that still casts a shadow: below this a part only costs a draw in every
// shadow refresh, and the field never shows its shadow anyway.
const SHADOW_CASTER_RADIUS=.22;

// Material.clone() does not copy onBeforeCompile. Only the prepared robot
// templates opt in, so structures, uploaded skins and their lights stay stock.
type RobotFinish=(material:THREE.MeshStandardMaterial,geometry:THREE.BufferGeometry,team?:TeamId)=>void;
export const robotFinishes=new WeakMap<THREE.Object3D,RobotFinish>();

// Real robots, bases and outposts are black machines whose team identity is carried by light strips and armour lights.
export function teamMaterial(source:THREE.Material,team?:TeamId){
  const material=source.clone() as THREE.MeshStandardMaterial;
  if(!team||!material.name.startsWith('Team'))return material;
  if(material.name.startsWith('TeamPrimary')){material.color.set(SHELL[team]);material.metalness=Math.max(material.metalness,.35);material.roughness=Math.min(material.roughness,.55);material.emissive?.set('#000000');}
  else{
    material.color.set(LED_COLORS[team]);material.emissive?.set(LED_COLORS[team]);
    // The light bars are the only team colour on a black machine, so they are driven well past
    // the shell's response: at 30 m a pale tint reads as grey, a saturated bar reads as the team.
    material.emissiveIntensity=Math.max(material.emissiveIntensity||1,3.4);
  }
  return material;
}

// Small status lenses have no separate halo mesh. Scatter towards a pale
// core normal to the diffuser, retaining the live spectrum at grazing angles.
export function statusLens(material:THREE.MeshStandardMaterial){
  material.onBeforeCompile=shader=>{
    shader.fragmentShader=shader.fragmentShader.replace('#include <emissivemap_fragment>',`
      #include <emissivemap_fragment>
      float peak=max(totalEmissiveRadiance.r,max(totalEmissiveRadiance.g,totalEmissiveRadiance.b));
      float face=max(0.,dot(normal,normalize(vViewPosition)));
      float lobe=face*face;
      totalEmissiveRadiance=mix(totalEmissiveRadiance,vec3(peak),.22*lobe*lobe);
    `);
  };
}

// Only dedicated LI01 main lenses carry HP. The original four unprepared
// RM27 templates can also be rendered directly by the asset tools.
const barLevels=new WeakMap<THREE.MeshStandardMaterial,{value:number}>();
function healthBar(asset:THREE.Object3D){
  const bar=asset.getObjectByName('LightBarMain');
  if(!(bar instanceof THREE.Mesh))return;
  const model=asset.getObjectByName('Chassis')?.userData.rm27;
  const li01=bar.userData.li01Lens===true;
  if(!li01){
    if(model!=='omni'&&model!=='A234'&&model!=='balance'&&model!=='dogleg')return;
    if(bar.parent?.name!==((model==='omni'||model==='A234')?'Turret':model==='dogleg'?'Chassis':'ArmorMount_2'))return;
  }
  const m=bar.material;
  if(!(m instanceof THREE.MeshStandardMaterial)||m.name!=='TeamGlow')return;
  const existing=barLevels.get(m);
  if(existing)return {m,level:existing};
  let shared=false;
  asset.traverse(o=>{if(o!==bar&&o instanceof THREE.Mesh&&o.material===m)shared=true;});
  if(shared)return;
  if(!bar.geometry.boundingBox)bar.geometry.computeBoundingBox();
  const bounds=bar.geometry.boundingBox;
  if(!bounds||!(bounds.max.z>bounds.min.z))return;
  // Viewed face-on, +Z is the left end of the +X-facing LI01. Two
  // original meshes used +Y as their normal with +Z pointing right.
  const reversed=!li01&&(model==='omni'||model==='dogleg');
  const left=reversed?bounds.min.z:bounds.max.z,right=reversed?bounds.max.z:bounds.min.z;
  const level=bar.userData.li01Level??{value:1};
  barLevels.set(m,level);
  m.customProgramCacheKey=()=>'rm27-main-light';
  m.onBeforeCompile=shader=>{
    shader.uniforms.barLevel=level;
    shader.uniforms.barExtent={value:new THREE.Vector2(left,right-left)};
    shader.vertexShader='varying float vBarZ;\n'+shader.vertexShader.replace(
      '#include <begin_vertex>','#include <begin_vertex>\nvBarZ=position.z;');
    // 0% at the left edge, 100% at the right. As HP drops the right
    // edge recedes leftwards. The dark portion remains opaque.
    shader.fragmentShader='varying float vBarZ; uniform float barLevel; uniform vec2 barExtent;\n'+
      shader.fragmentShader.replace('#include <opaque_fragment>',`
        float fraction=(vBarZ-barExtent.x)/barExtent.y;
        float edge=max(fwidth(fraction)*.5,.0001);
        float onLevel=barLevel>=1.?1.:(barLevel<=0.?0.:1.-smoothstep(barLevel-edge,barLevel+edge,fraction));
        outgoingLight=mix(vec3(.005),outgoingLight,onLevel);
        #include <opaque_fragment>`);
  };
  return {m,level};
}

// Transparency changes the GPU program for each PBR material. Keep the original
// shader, depth and alpha modes throughout a kill/revive cycle, and restore the
// exact colours of the current skin (including shared materials) on revival.
const white=new THREE.Color(0xffffff);
export function chassisLighting(asset:THREE.Object3D){
  const windows:THREE.Mesh[]=[];
  let reader:THREE.Mesh|undefined;
  const materials=new Set<THREE.MeshStandardMaterial>(),lenses=new Set<THREE.MeshStandardMaterial>();
  asset.traverse(o=>{
    if(!(o instanceof THREE.Mesh))return;
    if(o.parent?.name==='FI02'&&o.name==='FI02Windows'&&o.material instanceof THREE.MeshStandardMaterial){
      reader=o;
      lenses.add(o.material);
    }
    if(o.userData.li01Lens===true||detectorGrids.has(o)){
      if(!o.geometry.boundingBox)o.geometry.computeBoundingBox();
      windows.push(o);
    }
    for(const m of Array.isArray(o.material)?o.material:[o.material])
      if(m instanceof THREE.MeshStandardMaterial){
        materials.add(m);
        if(o.userData.li01Lens===true)lenses.add(m);
      }
  });
  const parts=Array.from(materials,m=>({m,color:m.color.clone(),emissive:m.emissive.clone(),intensity:m.emissiveIntensity}));
  const bar=healthBar(asset);
  const lamps=parts.filter(p=>p.m!==bar?.m&&p.m.name.startsWith('TeamGlow'));
  const main=bar&&parts.find(p=>p.m===bar.m);
  let disabled=false,protectedBar=false;
  function power(alive:boolean,hp=1,maxHp=1,invulnerable=false){
    if(bar)bar.level.value=alive&&maxHp>0?THREE.MathUtils.clamp(hp/maxHp,0,1):0;
    // LI01's main diffuser carries the state colour and the HP mask together.
    // Team ID stays on the auxiliary lenses, armour and FI02.
    const green=alive&&invulnerable;
    if(main&&protectedBar!==green){
      protectedBar=green;
      if(green){
        main.m.emissiveIntensity=main.intensity;
        main.m.color.set('#056735');
        main.m.emissive.set('#32ff76');
      }else{
        main.m.color.copy(main.color);
        main.m.emissive.copy(main.emissive);
      }
    }
    if(disabled===!alive)return;
    disabled=!alive;
    for(const {m,color,emissive,intensity} of parts){
      if(!protectedBar||m!==main?.m){
        m.color.copy(color);
        m.emissive.copy(emissive);
      }
      if(disabled){
        // LI01 lenses have dedicated materials. Extinguish the team-coloured
        // base as well as emission on both auxiliary lenses.
        if(lenses.has(m))m.color.setScalar(.005);
        else m.color.multiplyScalar(.32);
      }
      m.emissiveIntensity=disabled?0:intensity;
    }
  }
  const display=heatDisplays.get(asset);
  function heat(r:Pick<Robot,'heat'|'max_heat'|'overheated'>){
    if(display)display.value=r.overheated?2:r.max_heat>0?THREE.MathUtils.clamp(r.heat/r.max_heat,0,1):0;
  }
  const signals=main?[...lamps,main]:lamps;
  function flash(time:number,card=1){
    if(disabled)return;
    // Armour hits only interrupt the struck pair, never the other signals.
    const peak=.5+.5*Math.cos(time*4*Math.PI);
    const gain=.84+.10*peak;
    const highlight=.018*peak;
    for(const g of signals){
      if(g===main&&protectedBar)continue;
      g.m.emissive.copy(g.emissive).lerp(white,highlight);
      g.m.emissiveIntensity=g.intensity*gain;
      if(g.m===reader?.material){
        g.m.emissiveIntensity*=card;
        g.m.color.copy(g.color).multiplyScalar(card);
      }
    }
  }
  return {lamps,power,heat,flash,reader,windows,display,detectorGrid:(mesh:THREE.Mesh)=>detectorGrids.get(mesh)};
}

export function cloneForTeam(scene:THREE.Object3D,team?:TeamId,studio=false){
  const clone=scene.clone(true);
  const level={value:0};
  let detectorShell:THREE.MeshStandardMaterial|undefined;
  // The dogleg camera bridge now travels in the pitch batch. Preserve the
  // two original sub-threshold casters' policy after merging their bounds.
  const compactHead=clone.getObjectByName('Chassis')?.userData.rm27==='dogleg'
    ?clone.getObjectByName('GunPitch_CAD'):null;
  // One tinted clone per source material, shared by every mesh that used it: a team swap used to
  // hand each mesh its own material, which multiplied state changes, defeated batching and made the
  // renderer sort the whole field one draw at a time.
  const tinted=new Map<string,THREE.Material>(),finish=robotFinishes.get(scene);
  const tint=(m:THREE.Material,geometry:THREE.BufferGeometry)=>{
    const hit=tinted.get(m.uuid);if(hit)return hit;
    const made=teamMaterial(m,team);
    if(finish&&made instanceof THREE.MeshStandardMaterial)finish(made,geometry,team);
    tinted.set(m.uuid,made);
    return made;
  };
  clone.traverse(o=>{
    if(!(o instanceof THREE.Mesh))return;
    // Only parts big enough to read on the floor throw a shadow: forcing every bolt and light bar to
    // cast one doubled the shadow pass for shadows nobody can see from a broadcast camera.
    if(!o.geometry.boundingSphere)o.geometry.computeBoundingSphere();
    const radius=o.geometry.boundingSphere?.radius??0;
    // The gallery frames one vehicle. Include its wheels, uprights and head
    // in the close light frustum without adding casters to a ten-robot match.
    o.castShadow=studio&&finish&&o.material instanceof THREE.MeshStandardMaterial
      ?radius>=.035&&!o.material.transparent&&!o.material.emissive.getHex()&&!o.material.name.startsWith('TeamGlow')
      :o.parent!==compactHead&&(radius===0||radius>=SHADOW_CASTER_RADIUS);
    o.receiveShadow=true;
    const list=Array.isArray(o.material)?o.material as THREE.Material[]:[o.material as THREE.Material];
    if(o.parent?.name==='MuzzleSpeedModule'&&o.material instanceof THREE.MeshStandardMaterial&&
       o.material.name!=='TeamGlow'){
      detectorShell??=new THREE.MeshStandardMaterial({name:'DetectorShell',color:0x191b20,roughness:.64,metalness:.19});
      o.material=detectorShell;
      tinted.set(detectorShell.uuid,detectorShell);
      return;
    }
    // The GLB can share TeamGlow with armour and LI01. Give only the
    // detector a separate program and one level uniform per vehicle.
    if(o.parent?.name==='MuzzleSpeedModule'&&
       o.material instanceof THREE.MeshStandardMaterial&&o.material.name==='TeamGlow'){
      const lamp=teamMaterial(o.material,team);
      finish?.(lamp,o.geometry,team);
      detectorDisplay(o,lamp,level);
      heatDisplays.set(clone,level);
      tinted.set(lamp.uuid,lamp);
      o.material=lamp;
      return;
    }
    const shared=list.map(m=>tint(m,o.geometry));
    o.material=Array.isArray(o.material)?shared:shared[0];
  });
  // Fiber leaves a <primitive> to its owner. Release only the materials this
  // clone created. The geometry and maps still belong to the GLTF template.
  if(finish)clone.addEventListener('removed',()=>tinted.forEach(m=>m.dispose()));
  return clone;
}
