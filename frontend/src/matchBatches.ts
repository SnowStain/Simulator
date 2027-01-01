import * as THREE from 'three';
import type {RenderItem} from 'three/src/renderers/webgl/WebGLRenderLists.js';
import {mergeGeometries} from 'three/examples/jsm/utils/BufferGeometryUtils.js';
// The gauge rotates as one billboard. The tick marks have fixed relative
// poses and a common animated colour, so they need only one draw.
export function pickupGaugeTicks(){
  const parts=Array.from({length:12},(_,i)=>{
    const a=i*Math.PI/6;
    return new THREE.PlaneGeometry(.014,.12).rotateZ(a+Math.PI/2)
      .translate(Math.cos(a)*1.1,Math.sin(a)*1.1,0);
  });
  const ticks=mergeGeometries(parts);
  for(const part of parts)part.dispose();
  return ticks;
}

// Keep explicit layer ordering, then group opaque materials by their compiled
// shaders. Three uploads light and camera uniforms when the program changes.
// Read renderer properties once during warm-up, never inside the sort loop.
export function sortMatchSurfaces(gl:THREE.WebGLRenderer,scene:THREE.Scene){
  const programs:number[]=[];
  scene.traverse(o=>{
    if(!(o instanceof THREE.Mesh)||Array.isArray(o.material)||o.material.transparent)return;
    const program=(gl.properties.get(o.material) as {currentProgram?:{id:number}}).currentProgram;
    if(program)programs[o.material.id]=program.id;
  });
  type Item=RenderItem&{material:{readonly id:number}};
  gl.setOpaqueSort((a:Item,b:Item)=>{
    const group=a.groupOrder-b.groupOrder||a.renderOrder-b.renderOrder;
    if(group)return group;
    const i=a.material.id,j=b.material.id;
    return i===j?a.z-b.z||a.id-b.id:(programs[i]??-1)-(programs[j]??-1)||i-j;
  });
}

// compileAsync links programs but leaves static texture uploads for the
// first visible draw. Include parked rigs and the sides behind the opener.
export function warmMatchTextures(gl:Pick<THREE.WebGLRenderer,'initTexture'>,scene:THREE.Scene){
  const textures=new Set<THREE.Texture>();
  function add(map:THREE.Texture|null){
    if(map&&map.version>0&&map.image&&map.image.width>0&&!map.isRenderTargetTexture&&
      !(map instanceof THREE.VideoTexture||map instanceof THREE.CanvasTexture||map instanceof THREE.DataTexture))
      textures.add(map);
  }
  function read(m:THREE.Material){
    if(m instanceof THREE.MeshStandardMaterial){
      add(m.normalMap);add(m.emissiveMap);add(m.roughnessMap);add(m.metalnessMap);
    }
    if(m instanceof THREE.MeshStandardMaterial||m instanceof THREE.MeshBasicMaterial){
      add(m.map);add(m.aoMap);add(m.lightMap);add(m.alphaMap);
    }
  }
  scene.traverse(o=>{
    if(!(o instanceof THREE.Mesh))return;
    if(Array.isArray(o.material))o.material.forEach(read);
    else read(o.material);
  });
  for(const texture of textures)gl.initTexture(texture);
}

// A CAD export frequently puts the entire transform on a parent joint.
// An identity node can inherit that matrix directly. Its children still
// update every frame, including pivots moved by an animation controller.
const standardWorld=THREE.Object3D.prototype.updateMatrixWorld;
function identityLocal(o:THREE.Object3D){
  const p=o.position,q=o.quaternion,s=o.scale;
  return o.matrixAutoUpdate&&o.matrixWorldAutoUpdate&&o.updateMatrix===THREE.Object3D.prototype.updateMatrix&&
    p.x===0&&p.y===0&&p.z===0&&q.x===0&&q.y===0&&q.z===0&&q.w===1&&s.x===1&&s.y===1&&s.z===1;
}
export function inheritWorld(this:THREE.Object3D,force?:boolean){
  if(!this.parent||!identityLocal(this)){
    this.updateMatrixWorld=standardWorld;
    standardWorld.call(this,force);
    return;
  }
  this.matrixWorld.copy(this.parent.matrixWorld);
  this.matrixWorldNeedsUpdate=false;
  const children=this.children;
  for(let i=0;i<children.length;i++)children[i].updateMatrixWorld(true);
}
function bindIdentityNodes(root:THREE.Object3D){
  const nodes:THREE.Object3D[]=[];
  root.traverse(o=>{
    if(o.parent&&o.updateMatrixWorld===standardWorld&&
      (o instanceof THREE.Mesh||o instanceof THREE.Group||o.constructor===THREE.Object3D)&&identityLocal(o)){
      o.updateMatrix();
      o.updateMatrixWorld=inheritWorld;
      nodes.push(o);
    }
  });
  return ()=>{for(const o of nodes)if(o.updateMatrixWorld===inheritWorld)o.updateMatrixWorld=standardWorld;};
}

// Project the local box directly onto the six camera planes. Each axis
// contributes its supporting endpoint. This avoids transforming eight
// corners and enclosing a long tilted link in a larger world-axis box.
// Only the colour pass uses this result. Keep the shadow range independent.
function outsidePlane(plane:THREE.Plane,box:THREE.Box3,e:THREE.Matrix4['elements']){
  const {normal:{x,y,z},constant}=plane,{min,max}=box;
  const a=x*e[0]+y*e[1]+z*e[2],b=x*e[4]+y*e[5]+z*e[6],c=x*e[8]+y*e[9]+z*e[10];
  const d=x*e[12]+y*e[13]+z*e[14]+constant;
  return d+a*(a<0?min.x:max.x)+b*(b<0?min.y:max.y)+c*(c<0?min.z:max.z)<-1e-6;
}
export function inHandsetView(lens:THREE.Frustum,box:THREE.Box3,matrix:THREE.Matrix4,hint?:{plane:number}){
  const {min,max}=box,e=matrix.elements;
  // A barrel or wheel behind the driver's eye often stays behind the
  // same plane. Re-test it against today's lens, box and transform.
  if(hint&&hint.plane>=0&&outsidePlane(lens.planes[hint.plane],box,e))return false;
  // A plane cannot reject a box containing a point on its positive side.
  // Use the centre as that witness, then keep the original support test
  // for every plane facing away from it (including grazing links).
  const u=(min.x+max.x)*.5,v=(min.y+max.y)*.5,w=(min.z+max.z)*.5;
  const cx=e[0]*u+e[4]*v+e[8]*w+e[12],cy=e[1]*u+e[5]*v+e[9]*w+e[13],cz=e[2]*u+e[6]*v+e[10]*w+e[14];
  for(let i=0;i<6;i++){
    const {normal:{x,y,z},constant}=lens.planes[i];
    if(x*cx+y*cy+z*cz+constant>=0)continue;
    if(outsidePlane(lens.planes[i],box,e)){
      if(hint)hint.plane=i;
      return false;
    }
  }
  if(hint)hint.plane=-1;
  return true;
}

// The director reuses one frustum, including when switching cameras.
// Test its values, not its identity, and never round the clipping planes.
function sameLens(a:THREE.Frustum,b:THREE.Frustum){
  for(let i=0;i<6;i++)if(!a.planes[i].equals(b.planes[i]))return false;
  return true;
}

// Three keys vertex arrays by geometry and program. Two instanced meshes
// sharing that pair otherwise replace each other's matrix binding every draw.
// The baked LODs share their position attribute, even across index changes.
const mountedStreams=new WeakSet<THREE.BufferAttribute|THREE.InterleavedBufferAttribute>();

// Matrix4.toArray is shared by JS arrays, WebGL uniforms and instance
// streams. Keep this hot copy specific to packed float buffers so V8
// doesn't have to dispatch every element store by destination type.
function writePose(out:THREE.TypedArray,slot:number,pose:THREE.Matrix4){
  const values=pose.elements,start=slot*16;
  for(let j=0;j<16;j++)out[start+j]=values[j];
}

// Keep original mounts for pose and halo updates. The instances perform
// both drawing and picking at their current world transforms.
class MountedInstances extends THREE.InstancedMesh {
  private inverse=new THREE.Matrix4();
  private relative=new THREE.Matrix4();
  private lastWorld=new THREE.Matrix4();
  private tracked=false;
  private readonly slotWorlds:THREE.Matrix4[];
  private stream:THREE.BufferAttribute|THREE.InterleavedBufferAttribute;
  private variants?:Map<THREE.BufferGeometry,THREE.BufferGeometry>;
  constructor(private mounts:THREE.Mesh[],name:string,private lens?:THREE.Frustum){
    const first=mounts[0];
    super(first.geometry,first.material,mounts.length);
    this.slotWorlds=mounts.map(()=>new THREE.Matrix4());
    this.stream=first.geometry.attributes.position;
    if(this.stream){
      if(mountedStreams.has(this.stream)){
        this.variants=new Map();
        this.geometry=this.bindingGeometry(first.geometry);
      }else mountedStreams.add(this.stream);
    }
    this.name=name;
    this.receiveShadow=first.receiveShadow;
    this.renderOrder=first.renderOrder;
    this.layers.mask=first.layers.mask;
    this.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    for(const mesh of mounts)mesh.layers.disableAll();
  }

  private bindingGeometry(source:THREE.BufferGeometry){
    if(!this.variants)return source;
    let geometry=this.variants.get(source);
    if(!geometry){
      // Own the copied buffers so disposing a batch cannot free another
      // vehicle's live attributes. Only the small shared parts need copies.
      geometry=new THREE.BufferGeometry().copy(source);
      this.variants.set(source,geometry);
    }
    return geometry;
  }

  override updateMatrixWorld(force?:boolean){
    super.updateMatrixWorld(force);
    // The baked detail index belongs to the original mount. It can become
    // ready before React has attached this batch. All mounts share one LOD.
    if(this.lens)this.geometry=this.bindingGeometry(this.mounts[0].geometry);
    const moved=!this.lastWorld.equals(this.matrixWorld);
    if(moved)this.inverse.copy(this.lastWorld.copy(this.matrixWorld)).invert();
    const reuse=!moved&&this.tracked;
    this.tracked=!moved;
    const previous=this.count,buffer=this.instanceMatrix.array;
    let changed=this.boundingSphere===null;
    this.count=0;
    for(const mesh of this.mounts){
      let node:THREE.Object3D|null=mesh;
      while(node&&node!==this.parent&&node.visible)node=node.parent;
      if(node!==this.parent)continue;
      if(this.lens){
        if(!mesh.geometry.boundingBox)mesh.geometry.computeBoundingBox();
        if(!inHandsetView(this.lens,mesh.geometry.boundingBox!,mesh.matrixWorld))continue;
      }
      // Hidden mounts compact the instance buffer. Cache by output slot so
      // a visibility swap cannot reuse a matrix from a different position.
      if(!moved){
        const world=this.slotWorlds[this.count];
        if(reuse&&this.count<previous&&world.equals(mesh.matrixWorld)){
          this.count++;
          continue;
        }
        world.copy(mesh.matrixWorld);
      }
      this.relative.multiplyMatrices(this.inverse,mesh.matrixWorld);
      // Both culling and drawing read these Float32 values. Compare at
      // that precision, without a tolerance that could hide small motion.
      if(!changed){
        const start=this.count*16,values=this.relative.elements;
        for(let i=0;i<16;i++)if(buffer[start+i]!==Math.fround(values[i])){
          changed=true;
          break;
        }
      }
      if(changed)writePose(buffer,this.count,this.relative);
      this.count++;
    }
    // The renderer still binds uniforms and VAOs for zero instances.
    // updateMatrixWorld runs even when hidden, so a returning mount is live.
    this.visible=this.count>0;
    if(!changed&&previous===this.count)return;
    if(changed)this.instanceMatrix.needsUpdate=true;
    this.computeBoundingSphere();
  }

  restore(){
    if(this.variants){
      for(const geometry of this.variants.values())geometry.dispose();
      this.variants.clear();
    }else mountedStreams.delete(this.stream);
    for(const mesh of this.mounts)mesh.layers.mask=this.layers.mask;
    this.removeFromParent();
    this.dispose();
  }
}

export function batchSidePlates(root:THREE.Object3D,lens?:THREE.Frustum){
  const groups:THREE.Mesh[][]=[];
  root.traverse(o=>{
    if(!(o instanceof THREE.Mesh)||o instanceof THREE.InstancedMesh||o instanceof THREE.SkinnedMesh||
      o.children.length||o.castShadow||o.layers.mask!==root.layers.mask||
      !(o.name==='SideArmorHousing'||o.name==='SideArmorLamps'||
        (o.parent?.name.startsWith('ArmorNumber')&&o.material instanceof THREE.MeshStandardMaterial&&o.material.map instanceof THREE.CanvasTexture)))return;
    const group=groups.find(([a])=>a.geometry===o.geometry&&a.material===o.material&&
      a.renderOrder===o.renderOrder&&a.receiveShadow===o.receiveShadow);
    if(group)group.push(o);else groups.push([o]);
  });
  const batches=groups.filter(g=>g.length>1).map(g=>new MountedInstances(g,'PlateBatch',lens));
  for(const batch of batches)root.add(batch);
  return ()=>{for(const batch of batches)batch.restore();};
}

// The four blades are exported in separate local frames. Transforms differ
// on every tick, but their surfaces and topology are identical. Allow only
// the rounding noise introduced when baking the local positions.
function sameRotorGeometry(a:THREE.BufferGeometry,b:THREE.BufferGeometry){
  if(a===b)return true;
  if(!a.index||!b.index||a.index.count!==b.index.count||
    Object.keys(a.attributes).length!==Object.keys(b.attributes).length)return false;
  for(let i=0;i<a.index.count;i++)if(a.index.array[i]!==b.index.array[i])return false;
  for(const [key,attr] of Object.entries(a.attributes)){
    const other=b.attributes[key];
    if(!other||other.itemSize!==attr.itemSize||other.count!==attr.count||other.normalized!==attr.normalized)return false;
    const tolerance=key==='position'?1e-8:0;
    for(let i=0;i<attr.array.length;i++)if(Math.abs(attr.array[i]-other.array[i])>tolerance)return false;
  }
  return true;
}
export function batchDroneRotors(root:THREE.Object3D,rotors:THREE.Object3D[]){
  if(rotors.length!==4)return;
  const blades:THREE.Mesh[]=[];
  for(const rotor of rotors){
    const blade=rotor.children[0];
    if(rotor.children.length!==1||!(blade instanceof THREE.Mesh)||blade.children.length||
      blade.castShadow||!blade.receiveShadow||blade.layers.mask!==root.layers.mask||
      !(blade.material instanceof THREE.MeshStandardMaterial)||blade.material.name!=='MachinedAlloy'||
      !blade.geometry.hasAttribute('aSurface')||!blade.geometry.hasAttribute('aFinish'))return;
    if(blades.length&&!sameRotorGeometry(blades[0].geometry,blade.geometry))return;
    blades.push(blade);
  }
  const batch=new MountedInstances(blades,'RotorBatch');
  // A complete 2027 drone is narrower than the normal 220 mm caster
  // threshold. Use the merged shell and airframe plus the moving instances.
  const casters:THREE.Mesh[]=[];
  root.traverse(o=>{
    if(o instanceof THREE.Mesh&&o.layers.mask===root.layers.mask&&!o.castShadow&&
       o.material instanceof THREE.MeshStandardMaterial&&!o.material.transparent&&
       !o.material.name.startsWith('TeamGlow')){
      casters.push(o);
      o.castShadow=true;
    }
  });
  batch.castShadow=true;
  root.add(batch);
  return ()=>{batch.restore();for(const mesh of casters)mesh.castShadow=false;};
}

export function batchStationUnits(root:THREE.Object3D){
  const units:THREE.Mesh[]=[];
  root.traverse(o=>{
    if(o instanceof THREE.Mesh&&o.name==='CoreEnergyUnit'&&!o.castShadow)units.push(o);
  });
  if(units.length<2||!(units[0].material instanceof THREE.MeshStandardMaterial)||
    units.some(o=>o.geometry!==units[0].geometry||o.material!==units[0].material))return;
  const batch=new MountedInstances(units,'StationUnits');
  // Held units share this source with the station but use a non-instanced
  // program. Keep the two shader variants on separate materials.
  const material=units[0].material.clone();
  material.color=units[0].material.color;
  batch.material=material;
  root.add(batch);
  return ()=>{batch.restore();material.dispose();};
}

// Merge rigid parts in their common parent's coordinates. The rotor also
// changes detail level. Keep its baked vertex streams, and change only the
// index buffer when the source meshes switch LOD.
export function rigidSurface(parent:THREE.Object3D,meshes:THREE.Mesh[],name:string,lod=false){
  const first=meshes[0];
  if(meshes.length<2||meshes.some(o=>o.material!==first.material||!o.geometry.index||
    o.castShadow!==first.castShadow||o.receiveShadow!==first.receiveShadow||
    o.renderOrder!==first.renderOrder||o.layers.mask!==first.layers.mask))return;
  const inverse=parent.matrixWorld.clone().invert();
  const parts=meshes.map(o=>o.geometry.clone().applyMatrix4(
    new THREE.Matrix4().multiplyMatrices(inverse,o.matrixWorld)));
  const geometry=mergeGeometries(parts);
  for(const part of parts)part.dispose();
  if(!geometry)return;
  const batch=new THREE.Mesh(geometry,first.material);
  batch.name=name;
  batch.castShadow=first.castShadow;
  batch.receiveShadow=first.receiveShadow;
  batch.renderOrder=first.renderOrder;
  batch.layers.mask=first.layers.mask;
  if(lod){
    const streams=meshes.map(m=>m.geometry.index!);
    const index=geometry.index!.setUsage(THREE.DynamicDrawUsage);
    batch.updateMatrixWorld=force=>{
      THREE.Mesh.prototype.updateMatrixWorld.call(batch,force);
      for(let i=0;i<streams.length;i++){
        if(streams[i]===meshes[i].geometry.index)continue;
        let count=0,base=0;
        for(let j=0;j<meshes.length;j++){
          const source=meshes[j].geometry;
          const src=(streams[j]=source.index!).array;
          for(let k=0;k<src.length;k++)index.array[count++]=base+src[k];
          base+=source.attributes.position.count;
        }
        geometry.setDrawRange(0,count);
        index.clearUpdateRanges();index.addUpdateRange(0,count);index.needsUpdate=true;
        break;
      }
    };
  }
  for(const mesh of meshes)mesh.visible=false;
  parent.add(batch);
  return ()=>{
    batch.removeFromParent();
    geometry.dispose();
    for(const mesh of meshes)mesh.visible=true;
  };
}

// Fixed sections share a parent and atlas. The gantry, vents, resource
// stations and moving parts still select their own meshes and transforms.
const floorNames=new Set(['StepFloor','CentralDeck','BlueSide','RedSide','AssemblyBed',
  'RedTrapezoid','BlueTrapezoid','RedRoad','BlueRoad','RedFortress','BlueFortress']);
const fieldSurfaces=new Set(['Step27_Powder','MeasuredKerb','EdgeFrame','FieldAlloy']);
export function batchMeasuredFloor(root:THREE.Object3D){
  const groups=new Map<THREE.Material,THREE.Mesh[]>();
  root.updateWorldMatrix(true,true);
  root.traverseVisible(o=>{
    if(!(o instanceof THREE.Mesh)||o.parent?.name!=='CourtChapter4'||o.children.length||
      o.onBeforeShadow!==THREE.Object3D.prototype.onBeforeShadow||
      !(o.material instanceof THREE.MeshStandardMaterial))return;
    if(o.material.name==='MeasuredField'){
      if(!floorNames.has(o.name)||!o.geometry.attributes.uv)return;
    }else if(!fieldSurfaces.has(o.material.name))return;
    const group=groups.get(o.material);
    if(group)group.push(o);else groups.set(o.material,[o]);
  });
  const restore=[...groups].map(([m,parts])=>rigidSurface(parts[0].parent!,parts,
    m.name==='MeasuredField'?'MeasuredFloorBatch':m.name+'Batch'));
  // This GLB holds only the fixed terrain. LOD changes its indices and unit
  // availability changes visibility. All articulated stations are siblings.
  const update=root.updateMatrixWorld,world=new THREE.Matrix4();
  let initialized=false;
  root.updateMatrixWorld=()=>{
    root.updateWorldMatrix(false,false);
    root.matrixWorldNeedsUpdate=false;
    if(initialized&&world.equals(root.matrixWorld))return;
    world.copy(root.matrixWorld);
    initialized=true;
    for(const child of root.children)child.updateMatrixWorld(true);
  };
  return ()=>{root.updateMatrixWorld=update;for(const undo of restore)undo?.();};
}

// Each moving link has its own transform. The surface is encoded in
// RGBA16 on the CAD robots or aFinish and aSurface on the dual arm rig.
// Keep the original nodes for articulation, LOD selection and picking.
// The hardware vertex shader uses six uniform vectors per part, four for
// pose and two for paint. A desktop limit of 1024 leaves 448 vectors for
// Three's camera and shadow state with 96 parts. Keep the original 32
// slots (192 vectors) on the WebGL2 minimum and on handhelds.
const jointLimit=32;
function batchCapacity(maxVertexUniforms:number){
  return maxVertexUniforms>=1024?96:jointLimit;
}

// WebGLUniforms passes typed arrays directly to uniformMatrix4fv/uniform4fv.
// A clipped batch can have an empty colour range but a live depth prefix.
// Never infer this from arbitrary meshes: an onBeforeRender may fill them.
export function shadowOnlyBatch(o:THREE.Object3D){
  return (o instanceof JointBatch||o instanceof MobileHardware)&&o.geometry.drawRange.count===0;
}

// Keep a single program and stable part IDs, but send no unused suffix. A
// depth pass may still read a part outside the camera, so size by the last
// referenced ID across both passes. Reuse views on repeated camera cuts.
class DrawUniform {
  readonly data:Float32Array;
  readonly uniform:{value:Float32Array};
  private readonly views:Float32Array[]=[];
  constructor(count:number,private readonly stride:number){
    this.data=new Float32Array(count*stride);
    this.uniform={value:this.data};
    this.views[count]=this.data;
  }
  through(last:number){
    // An empty draw can still bind a material. Avoid an empty typed array
    // which Three would treat as a list of Matrix4 or Vector4 objects.
    const count=Math.max(1,last+1);
    this.uniform.value=this.views[count]??=this.data.subarray(0,count*this.stride);
  }
}

// Clipping a link often changes only the end of a long index buffer.
// Keep each immutable stream already in its slot, including the wheels.
class BatchIndices {
  private slots:{stream:Uint16Array|Uint32Array;start:number}[]=[];
  private used=0;
  private first=Infinity;
  private end=0;
  append(index:THREE.BufferAttribute,stream:Uint16Array|Uint32Array,start:number){
    const slot=this.slots[this.used++];
    if(slot?.stream===stream&&slot.start===start)return;
    // Coalesce short gaps to avoid extra WebGL calls. A long unchanged
    // chassis between two moving assemblies need not cross the bus again.
    if(this.end&&(start-this.end)*index.array.BYTES_PER_ELEMENT>=16384){
      this.queue(index);
      this.first=start;
    }
    index.array.set(stream,start);
    if(slot){slot.stream=stream;slot.start=start;}
    else this.slots.push({stream,start});
    this.first=Math.min(this.first,start);
    this.end=start+stream.length;
  }
  private queue(index:THREE.BufferAttribute){
    // Offscreen draws can leave the previous upload pending. Never drop
    // that range when a second visibility or LOD change arrives first.
    const ranges=index.updateRanges;
    let first=this.first,end=this.end,kept=0;
    for(let i=0;i<ranges.length;i++){
      const range=ranges[i],last=range.start+range.count;
      if(last<first||range.start>end){
        ranges[kept++]=range;
        continue;
      }
      first=Math.min(first,range.start);
      end=Math.max(end,last);
    }
    ranges.length=kept;
    index.addUpdateRange(first,end-first);
  }
  commit(index:THREE.BufferAttribute){
    this.slots.length=this.used;
    this.used=0;
    if(!this.end)return;
    this.queue(index);
    index.needsUpdate=true;
    this.first=Infinity;
    this.end=0;
  }
}
// Keep casters in the light pass even outside the camera. Group plain, untextured
// hardware across vehicles and fixtures. Keep detector grids, HP masks,
// decals and any other custom shaders on their original draw paths.
const mobileHardware=new Set(['DetectorShell','LightBarHousing','SideArmorHousing','TeamGlow',
  'Step27_Mechanism','TeamGlowStep27','ReceiverMetal','TeamGlowReceiver','DartGuideGreen',
  'TeamGlowOutpost','OutpostGraphite','FieldStation','WarningAmber','DartHardware','DartCarbonFibre',
  'StatusWhite','TeamPrimaryShell','CameraLens','VentGrid','HangarHardware','HeavySaddle','SightCasting']);
const rigidHardware=new Set(['UW01Cable','UW01','UW01Rack','OmniCrossHarness','OmniBaseHarness']);
type Hardware=THREE.Mesh<THREE.BufferGeometry,THREE.MeshStandardMaterial>;
// The hangar camera bezels, case and H01 saddles bake the per-part PBR
// coefficients in rigidMeshes. Preserve those values across the next merge.
function bakedHardware(m:THREE.MeshStandardMaterial,g:THREE.BufferGeometry){
  const surface=g.attributes.aSurface;
  return (m.name==='HangarHardware'||m.name==='HeavySaddle')&&m.vertexColors&&
    surface instanceof THREE.BufferAttribute&&surface.itemSize===2&&surface.count===g.attributes.position.count&&
    surface.usage===THREE.StaticDrawUsage&&m.customProgramCacheKey()==='colour-batch-surface';
}
// R3F raycasts each clickable robot subtree. Leave source meshes there
// on a picking-only layer. Neither the main camera nor its shadow pass
// sees these meshes a second time, even when swapping spectator modes.
const pickLayer=1;
export function batchMobileHardware(scene:THREE.Scene,lens:THREE.Frustum,variableDetail:ReadonlySet<string>,shadows=false,maxVertexUniforms=0,raycaster?:THREE.Raycaster){
  const groups=new Map<string,Hardware[]>();
  scene.traverseVisible(o=>{
    if(!(o instanceof THREE.Mesh)||o instanceof THREE.InstancedMesh||o instanceof THREE.SkinnedMesh||
      variableDetail.has(o.name)||o.layers.mask!==1||o.renderOrder||o.onBeforeRender!==THREE.Object3D.prototype.onBeforeRender)return;
    const m=o.material,g=o.geometry;
    if(!(m instanceof THREE.MeshStandardMaterial)||m instanceof THREE.MeshPhysicalMaterial)return;
    if(shadows&&o.castShadow&&(o.customDepthMaterial||o.customDistanceMaterial||m.shadowSide!==null||
      o.onBeforeShadow!==THREE.Object3D.prototype.onBeforeShadow||o.onAfterShadow!==THREE.Object3D.prototype.onAfterShadow))return;
    // Mount and saddle boxes, pins and extrusions have face groups but
    // a single material. Like Three, draw the entire stream in this case.
    // Keep the independent follower and coupler transforms.
    const mount=o.userData.uw01Mount===true||o.name==='HCRollPlate'||m.name==='HeavySaddle';
    if((!mobileHardware.has(m.name)&&!mount&&!rigidHardware.has(o.name))||
      (m.onBeforeCompile!==THREE.Material.prototype.onBeforeCompile&&!bakedHardware(m,g))||
      m.transparent||m.alphaTest||m.map||m.normalMap||m.aoMap||m.emissiveMap||m.roughnessMap||
      m.metalnessMap||m.alphaMap||m.bumpMap||m.lightMap||m.displacementMap||m.envMap||
      !m.depthTest||!m.depthWrite||m.polygonOffset||!g.attributes.normal||(!mount&&g.groups.length)||
      g.drawRange.start||g.drawRange.count!==Infinity||Object.keys(g.morphAttributes).length)return;
    // The field, base covers and rails use static vertex paint. Dynamic
    // streams and packed four-channel finishes keep their own shader.
    const c=g.attributes.color;
    if(m.vertexColors&&c&&(!(c instanceof THREE.BufferAttribute)||c.itemSize!==3||
      c.count!==g.attributes.position.count||c.usage!==THREE.StaticDrawUsage))return;
    const key=[m.side,m.toneMapped,m.fog,shadows&&o.receiveShadow,shadows&&o.castShadow].join('/');
    const list=groups.get(key)??[];
    list.push(o as Hardware);groups.set(key,list);
  });
  const batches:MobileHardware[]=[],capacity=batchCapacity(maxVertexUniforms);
  for(const meshes of groups.values())for(let i=0;i+2<meshes.length;i+=capacity){
    const batch=new MobileHardware(meshes.slice(i,i+capacity),lens,shadows&&meshes[i].castShadow,capacity,!!raycaster);
    batches.push(batch);scene.add(batch);
  }
  const restoreLeaves=bindIdentityNodes(scene);
  const enablePicking=raycaster&&!raycaster.layers.isEnabled(pickLayer)&&batches.length>0;
  if(enablePicking)raycaster.layers.enable(pickLayer);
  return ()=>{
    if(enablePicking)raycaster.layers.disable(pickLayer);
    restoreLeaves();
    for(const batch of batches)batch.restore();
  };
}

class MobileHardware extends THREE.Mesh<THREE.BufferGeometry,THREE.MeshStandardMaterial>{
  private indices=new BatchIndices();
  private depthIndices?:BatchIndices;
  private mainCount=0;
  private readonly transforms:DrawUniform;
  private readonly paint:DrawUniform;
  private readonly poses:Float32Array;
  private readonly ink:Float32Array;
  private shadowCount=0;
  private mainStart=0;
  private lastLens=new THREE.Frustum();
  private readonly parts:{mesh:Hardware;offset:number;geometry:THREE.BufferGeometry;shown:boolean;clipped:boolean;world:THREE.Matrix4;
    active:boolean;plane:number;
    streams:WeakMap<THREE.BufferGeometry,Uint16Array|Uint32Array>}[];
  constructor(meshes:Hardware[],private lens:THREE.Frustum,casts:boolean,capacity:number,pickable:boolean){
    const first=meshes[0].material;
    super(new THREE.BufferGeometry(),new THREE.MeshStandardMaterial({side:first.side,toneMapped:first.toneMapped,fog:first.fog}));
    this.transforms=new DrawUniform(meshes.length,16);
    this.paint=new DrawUniform(meshes.length,8);
    this.poses=this.transforms.data;
    this.ink=this.paint.data;
    this.name='MobileHardware';
    this.receiveShadow=meshes[0].receiveShadow;
    this.frustumCulled=false;
    let vertices=0,indices=0;
    this.parts=meshes.map(mesh=>{
      const geometry=mesh.geometry,offset=vertices;
      vertices+=geometry.attributes.position.count;
      indices+=geometry.index?.count??geometry.attributes.position.count;
      // Leave visibility and transforms available to the lamp controllers.
      if(pickable)mesh.layers.set(pickLayer);else mesh.layers.disableAll();
      return {mesh,geometry,offset,shown:false,clipped:false,world:new THREE.Matrix4(),active:false,plane:-1,streams:new WeakMap()};
    });
    const ids=new Uint8Array(vertices);
    for(const name of ['position','normal']){
      const attr=new THREE.BufferAttribute(new Float32Array(vertices*3),3);
      for(const {geometry,offset} of this.parts){
        const src=geometry.attributes[name];
        for(let i=0;i<src.count;i++)attr.setXYZ(offset+i,src.getX(i),src.getY(i),src.getZ(i));
      }
      this.geometry.setAttribute(name,attr);
    }
    if(meshes.some(m=>m.material.vertexColors&&m.geometry.attributes.color)){
      const colors=new THREE.BufferAttribute(new Float32Array(vertices*3).fill(1),3);
      for(const {mesh,geometry,offset} of this.parts){
        const src=geometry.attributes.color;
        if(!mesh.material.vertexColors||!src)continue;
        for(let i=0;i<src.count;i++)colors.setXYZ(offset+i,src.getX(i),src.getY(i),src.getZ(i));
      }
      this.geometry.setAttribute('color',colors);
      this.material.vertexColors=true;
    }
    const baked=meshes.some(m=>bakedHardware(m.material,m.geometry));
    if(baked){
      // A negative roughness selects the live uniform for ordinary parts
      // and lamps. Only the pre-painted surfaces override that uniform.
      const surfaces=new THREE.BufferAttribute(new Float32Array(vertices*2).fill(-1),2);
      for(const {mesh,geometry,offset} of this.parts){
        if(!bakedHardware(mesh.material,geometry))continue;
        const src=geometry.attributes.aSurface;
        for(let i=0;i<src.count;i++)surfaces.setXY(offset+i,src.getX(i),src.getY(i));
      }
      this.geometry.setAttribute('aSurface',surfaces);
    }
    this.parts.forEach(({geometry,offset},i)=>ids.fill(i,offset,offset+geometry.attributes.position.count));
    this.geometry.setAttribute('aPart',new THREE.BufferAttribute(ids,1));
    // Larger desktop batches mix fixed fixtures and moving hardware. Keep
    // a stable depth prefix when the eye turns past individual fixtures.
    // Small mobile batches retain the compact, overlapping ranges.
    if(casts&&capacity>jointLimit){
      this.depthIndices=new BatchIndices();
      this.mainStart=indices;
      indices*=2;
    }
    this.geometry.setIndex(new THREE.BufferAttribute(vertices>65535?new Uint32Array(indices):new Uint16Array(indices),1)
      .setUsage(THREE.DynamicDrawUsage));
    this.geometry.setDrawRange(0,0);
    if(casts){
      // All parts in this group cast. Off-camera parts occupy the prefix
      // used only by the light. Both passes use exactly the same transforms.
      this.castShadow=true;
      const depth=new THREE.MeshDepthMaterial({depthPacking:THREE.RGBADepthPacking});
      depth.customProgramCacheKey=()=>'mobile-hardware-depth-'+capacity;
      depth.onBeforeCompile=shader=>{
        shader.uniforms.uHardware=this.transforms.uniform;
        shader.vertexShader='attribute float aPart; uniform mat4 uHardware['+capacity+'];\n'+shader.vertexShader
          .replace('#include <begin_vertex>','vec3 transformed=(uHardware[int(aPart)]*vec4(position,1.)).xyz;');
      };
      this.customDepthMaterial=depth;
      this.onBeforeShadow=()=>this.geometry.setDrawRange(0,this.shadowCount);
      this.onAfterShadow=()=>this.geometry.setDrawRange(this.mainStart,this.mainCount);
    }
    this.material.customProgramCacheKey=()=>'mobile-hardware-'+capacity+(baked?'-surface':'');
    this.material.onBeforeCompile=shader=>{
      shader.uniforms.uHardware=this.transforms.uniform;
      shader.uniforms.uInk=this.paint.uniform;
      const varying='varying vec4 vPaint; varying vec4 vLight;\n';
      const surface=baked?'attribute vec2 aSurface;\n':'';
      shader.vertexShader=varying+surface+`attribute float aPart; uniform mat4 uHardware[${capacity}]; uniform vec4 uInk[${capacity*2}];\n`+shader.vertexShader
        .replace('#include <beginnormal_vertex>',`
          #include <beginnormal_vertex>
          int part=int(aPart);
          mat4 pose=uHardware[part];
          mat3 axes=mat3(pose);
          objectNormal=axes*(objectNormal/vec3(dot(axes[0],axes[0]),dot(axes[1],axes[1]),dot(axes[2],axes[2])));
          vPaint=uInk[part*2];vLight=uInk[part*2+1];
          ${baked?'if(aSurface.x>=0.){vPaint.w=aSurface.x;vLight.w=aSurface.y;}':''}
        `)
        .replace('#include <begin_vertex>','vec3 transformed=(pose*vec4(position,1.)).xyz;');
      shader.fragmentShader=varying+shader.fragmentShader.replace('#include <metalnessmap_fragment>',`
        diffuseColor.rgb*=vPaint.rgb;
        totalEmissiveRadiance=vLight.rgb;
        roughnessFactor=vPaint.w;
        float metalnessFactor=vLight.w;
      `);
    };
  }
  override updateMatrixWorld(force?:boolean){
    super.updateMatrixWorld(force);
    const stationary=sameLens(this.lens,this.lastLens);
    if(!stationary)this.lastLens.copy(this.lens);
    let changed=false,depthChanged=false;
    // Siblings share every ancestor up to this batch. Never carry that
    // result across an update: a turret can disappear between two draws.
    let owner:THREE.Object3D|null|undefined,attached=false;
    for(let i=0;i<this.parts.length;i++){
      const part=this.parts[i],{mesh}=part,m=mesh.material,g=mesh.geometry;
      if(owner!==mesh.parent){
        let node=owner=mesh.parent;
        while(node&&node!==this.parent&&node.visible)node=node.parent;
        attached=node===this.parent;
      }
      const active=attached&&mesh.visible&&m.visible;
      // On a moving camera the lens test must run anyway. An offscreen
      // non-caster needs neither a matrix comparison nor a saved pose.
      const reuse=active&&part.shown&&part.geometry===g&&part.world.equals(mesh.matrixWorld);
      if(this.depthIndices&&(active!==part.active||part.geometry!==g))depthChanged=true;
      part.active=active;
      if(active&&!g.boundingBox)g.computeBoundingBox();
      const inView=reuse&&stationary?part.shown&&!part.clipped:active&&inHandsetView(this.lens,g.boundingBox!,mesh.matrixWorld,part);
      const clipped=this.castShadow&&active&&!inView;
      const shown=inView||clipped;
      if(shown&&!reuse){
        part.world.copy(mesh.matrixWorld);
        writePose(this.poses,i,mesh.matrixWorld);
      }
      if(shown!==part.shown||clipped!==part.clipped||part.geometry!==g)changed=true;
      part.shown=shown;part.clipped=clipped;part.geometry=g;
      if(!inView)continue;
      const j=i*8,k=m.emissiveIntensity;
      this.ink[j]=m.color.r;this.ink[j+1]=m.color.g;this.ink[j+2]=m.color.b;this.ink[j+3]=m.roughness;
      this.ink[j+4]=m.emissive.r*k;this.ink[j+5]=m.emissive.g*k;this.ink[j+6]=m.emissive.b*k;
      this.ink[j+7]=m.metalness;
    }
    if(!changed)return;
    const index=this.geometry.index!;
    const depth=this.depthIndices;
    if(!depth)this.mainStart=0;
    let n=this.mainStart,shadow=0,lastPose=-1,lastPaint=-1;
    for(let pass=this.castShadow&&!depth?0:1;pass<2;pass++)for(let i=0;i<this.parts.length;i++){
      const part=this.parts[i];
      if(!part.shown||(!depth&&part.clipped!==(pass===0)))continue;
      lastPose=Math.max(lastPose,i);
      if(depth&&!depthChanged&&part.clipped)continue;
      const {geometry,offset,streams}=part;
      let stream=streams.get(geometry);
      if(!stream){
        const a=geometry.index?.array,length=a?.length??geometry.attributes.position.count;
        stream=index.array instanceof Uint16Array?new Uint16Array(length):new Uint32Array(length);
        for(let i=0;i<length;i++)stream[i]=offset+(a?a[i]:i);
        streams.set(geometry,stream);
      }
      if(depth&&depthChanged){
        depth.append(index,stream,shadow);
        shadow+=stream.length;
      }
      if(depth&&part.clipped)continue;
      if(pass===1)lastPaint=i;
      this.indices.append(index,stream,n);
      n+=stream.length;
      if(pass===0)this.mainStart=n;
    }
    if(!depth)this.shadowCount=n;
    else if(depthChanged){
      this.shadowCount=shadow;
      depth.commit(index);
    }
    this.mainCount=n-this.mainStart;
    this.transforms.through(lastPose);
    this.paint.through(lastPaint);
    this.visible=this.shadowCount>0;
    this.geometry.setDrawRange(this.mainStart,this.mainCount);
    this.indices.commit(index);
  }
  override raycast(){}
  restore(){
    for(const {mesh} of this.parts)mesh.layers.mask=1;
    this.customDepthMaterial?.dispose();
    this.removeFromParent();this.geometry.dispose();this.material.dispose();
  }
}
class JointBatch extends THREE.Mesh<THREE.BufferGeometry,THREE.MeshStandardMaterial> {
  private indices=new BatchIndices();
  private inverse=new THREE.Matrix4();
  private relative=new THREE.Matrix4();
  private lastWorld=new THREE.Matrix4();
  private lastLens=new THREE.Frustum();
  private initialized=false;
  private tracked=false;
  private readonly transforms:DrawUniform;
  private readonly poses:Float32Array;
  private shadowCount=0;
  private mainStart=0;
  private mainCount=Infinity;
  private parts:{mesh:THREE.Mesh;geometry:THREE.BufferGeometry;offset:number;shown:boolean;clipped:boolean;pickable:boolean;
    world:THREE.Matrix4;bounds:THREE.Sphere;plane:number;
    streams:WeakMap<THREE.BufferGeometry,Uint16Array|Uint32Array>}[];

  constructor(source:THREE.MeshStandardMaterial,meshes:THREE.Mesh[],private lens?:THREE.Frustum,capacity=jointLimit,
    keepVisible?:ReadonlySet<THREE.Mesh>){
    super(mergeGeometries(meshes.map(m=>m.geometry)),source.clone());
    const poseAttributes='attribute float aJoint; uniform mat4 uPose['+capacity+'];\n';
    this.name='JointBatch';
    // Keep a common shader, but upload only matrices addressed by aJoint.
    this.transforms=new DrawUniform(meshes.length,16);
    this.poses=this.transforms.data;
    this.receiveShadow=meshes[0].receiveShadow;
    this.layers.mask=meshes[0].layers.mask;
    const ids=new Uint8Array(this.geometry.attributes.position.count);
    let first=0;
    this.parts=meshes.map((mesh,i)=>{
      const geometry=mesh.geometry,offset=first;
      if(!geometry.boundingSphere)geometry.computeBoundingSphere();
      first+=geometry.attributes.position.count;
      ids.fill(i,offset,first);
      // Keep individually targetable surfaces in traverseVisible for
      // optical probes. The batch takes over their screen picking below.
      const pickable=keepVisible?.has(mesh)??false;
      if(pickable)mesh.layers.disableAll();
      else mesh.visible=false;
      return {mesh,geometry,offset,pickable,shown:true,clipped:false,plane:-1,world:new THREE.Matrix4(),bounds:new THREE.Sphere(),streams:new WeakMap()};
    });
    this.geometry.setAttribute('aJoint',new THREE.BufferAttribute(ids,1));
    this.geometry.boundingSphere=new THREE.Sphere();
    if(!this.geometry.index){
      const sequential=new Uint32Array(first);
      for(let i=0;i<first;i++)sequential[i]=i;
      this.geometry.setIndex(new THREE.BufferAttribute(sequential,1));
    }
    this.geometry.index!.setUsage(THREE.DynamicDrawUsage);
    // Casters form a prefix of the same index buffer. The directional depth
    // pass reads the same poses while skipping the non-casting hardware.
    if(meshes[0].castShadow){
      this.castShadow=true;
      for(const m of meshes)if(m.castShadow)this.shadowCount+=m.geometry.index!.count;
      const depth=new THREE.MeshDepthMaterial({depthPacking:THREE.RGBADepthPacking});
      depth.customProgramCacheKey=()=>'match-joint-depth-'+capacity;
      depth.onBeforeCompile=shader=>{
        shader.uniforms.uPose=this.transforms.uniform;
        shader.vertexShader=poseAttributes+shader.vertexShader.replace('#include <begin_vertex>',
          '#include <begin_vertex>\ntransformed=(uPose[int(aJoint)]*vec4(transformed,1.)).xyz;');
      };
      this.customDepthMaterial=depth;
      this.onBeforeShadow=()=>this.geometry.setDrawRange(0,this.shadowCount);
      this.onAfterShadow=()=>this.geometry.setDrawRange(this.mainStart,this.mainCount);
    }
    // Power loss tints the original material. Keep its live colour and
    // surface decoder, which Three does not copy when cloning a material.
    this.material.color=source.color;
    this.material.customProgramCacheKey=()=>source.customProgramCacheKey()+'-joints-'+capacity;
    this.material.onBeforeCompile=(shader,renderer)=>{
      source.onBeforeCompile(shader,renderer);
      shader.uniforms.uPose=this.transforms.uniform;
      shader.vertexShader='#define ROBOT_JOINT\n'+poseAttributes+shader.vertexShader
        .replace('#include <beginnormal_vertex>',`
          #include <beginnormal_vertex>
          mat4 pose=uPose[int(aJoint)];
          mat3 axes=mat3(pose);
          objectNormal=axes*(objectNormal/vec3(dot(axes[0],axes[0]),dot(axes[1],axes[1]),dot(axes[2],axes[2])));
        `)
        .replace('#include <begin_vertex>','#include <begin_vertex>\ntransformed=(pose*vec4(transformed,1.)).xyz;');
    };
  }

  // Attached last, so the original joint world matrices are already current.
  // This also runs before Three uploads geometry for the first camera.
  override updateMatrixWorld(force?:boolean){
    super.updateMatrixWorld(force);
    const moved=!this.initialized||!this.lastWorld.equals(this.matrixWorld);
    if(moved)this.inverse.copy(this.lastWorld.copy(this.matrixWorld)).invert();
    const stationary=!this.lens||sameLens(this.lens,this.lastLens);
    if(this.lens&&!stationary)this.lastLens.copy(this.lens);
    // While driving, all links need new relative poses. Fit the sphere
    // in that same pass and avoid saving a world matrix per moving link.
    const sphere=this.geometry.boundingSphere!;
    const full=moved||!this.tracked;
    if(full)sphere.makeEmpty();
    let refit=false;
    let changed=false;
    let owner:THREE.Object3D|null|undefined,attached=false;
    for(let i=0;i<this.parts.length;i++){
      const part=this.parts[i],mesh=part.mesh;
      if(owner!==mesh.parent){
        let parent=owner=mesh.parent;
        while(parent&&parent!==this.parent&&parent.visible)parent=parent.parent;
        attached=parent===this.parent;
      }
      const shown=attached&&(!part.pickable||mesh.visible);
      const replaced=shown!==part.shown||mesh.geometry!==part.geometry;
      if(replaced)changed=true;
      part.shown=shown;
      part.geometry=mesh.geometry;
      if(!shown)continue;
      const reuse=!full&&!replaced&&part.world.equals(mesh.matrixWorld);
      if(reuse&&stationary)continue;
      if(!moved&&!reuse)part.world.copy(mesh.matrixWorld);
      // A camera inside its own rig can see the barrel while the wheels
      // and the entire feed mechanism are behind it. Preserve their
      // shadow indices, but do not run the colour pass on hidden links.
      if(this.lens){
        if(!part.geometry.boundingBox)part.geometry.computeBoundingBox();
        const clipped=!inHandsetView(this.lens,part.geometry.boundingBox!,mesh.matrixWorld,part);
        const revealed=part.clipped&&!clipped&&!mesh.castShadow;
        if(clipped!==part.clipped)changed=true;
        part.clipped=clipped;
        // Neither pass references this transform. Recompute it on the first
        // frame in view, along with the draw range and the bounding sphere.
        if(clipped&&!mesh.castShadow)continue;
        if(reuse&&!revealed)continue;
      }
      if(!part.geometry.boundingSphere)part.geometry.computeBoundingSphere();
      writePose(this.poses,i,this.relative.multiplyMatrices(this.inverse,mesh.matrixWorld));
      part.bounds.copy(part.geometry.boundingSphere!).applyMatrix4(this.relative);
      if(full)sphere.union(part.bounds);
      else refit=true;
    }
    this.initialized=true;
    this.tracked=!moved;
    if(!full&&(refit||changed)){
      sphere.makeEmpty();
      for(const part of this.parts)if(part.shown&&(!part.clipped||part.mesh.castShadow))sphere.union(part.bounds);
    }
    // All LODs reference the very same vertex streams. Only repack indices
    // on a level/visibility change, never re-upload vertices during motion.
    if(changed){
      const index=this.geometry.index!;
      let count=0,lastPose=-1;
      this.shadowCount=0;
      // The existing order is casters then non-casters. Move shadow-only
      // links to the front, so two ranges can still share one index buffer.
      this.mainStart=0;
      for(let pass=this.lens?0:1;pass<2;pass++)for(let i=0;i<this.parts.length;i++){
        const part=this.parts[i];
        if(!part.shown||(pass===0?(!part.clipped||!part.mesh.castShadow):part.clipped))continue;
        lastPose=Math.max(lastPose,i);
        // Each LOD has immutable local indices. Rebase once per part and
        // level, then copy whole spans even when a preceding joint hides.
        let stream=part.streams.get(part.geometry);
        if(!stream){
          const src=part.geometry.index?.array;
          const size=src?.length??part.geometry.attributes.position.count;
          stream=index.array instanceof Uint16Array?new Uint16Array(size):new Uint32Array(size);
          for(let i=0;i<size;i++)stream[i]=(src?src[i]:i)+part.offset;
          part.streams.set(part.geometry,stream);
        }
        this.indices.append(index,stream,count);
        count+=stream.length;
        if(pass===0)this.mainStart=count;
        if(part.mesh.castShadow)this.shadowCount=count;
      }
      this.mainCount=count-this.mainStart;
      this.transforms.through(lastPose);
      // Count includes off-camera casters. Keep those in the depth pass.
      this.visible=count>0;
      this.geometry.setDrawRange(this.mainStart,this.mainCount);
      this.indices.commit(index);
    }
  }

  override raycast(ray:THREE.Raycaster,hits:THREE.Intersection[]){
    // Mesh.raycast returns the original mesh as the hit object. All other
    // sources are already visited by Three's normal layer traversal.
    for(const part of this.parts)if(part.pickable&&part.shown)part.mesh.raycast(ray,hits);
  }
  dispose(){
    for(const {mesh,pickable} of this.parts){
      if(pickable)mesh.layers.mask=this.layers.mask;
      else mesh.visible=true;
    }
    this.customDepthMaterial?.dispose();
    this.geometry.dispose();
    this.material.dispose();
  }
}

// Only the opaque metalwork shares a finish. Glass, status marks, point
// lights and the transferable energy unit stay on their original nodes.
export function batchCoreMetal(root:THREE.Object3D){
  const housing=root.getObjectByName('CoreHousing');
  if(!(housing instanceof THREE.Mesh)||!(housing.material instanceof THREE.MeshStandardMaterial))return;
  const meshes:THREE.Mesh[]=[];
  root.traverseVisible(o=>{
    if(o instanceof THREE.Mesh&&o.material===housing.material&&o.name!=='CoreEnergyUnit'&&
      !o.castShadow&&!o.receiveShadow&&!o.children.length&&!o.geometry.index)meshes.push(o);
  });
  if(meshes.length<2||meshes.length>jointLimit)return;
  const batch=new JointBatch(housing.material,meshes);
  root.add(batch);
  return ()=>{batch.removeFromParent();batch.dispose();};
}

// These finishes derive their surface from the link's original position.
// Within one material instance all parts also share power, tint and BRDF.
const namedFinishes=new Set(['rm27-part-1','rm27-part-2','rm27-part-3','rm27-part-6']);
const occludedFinishes=new Set(Array.from(namedFinishes,key=>key+'-occlusion'));
export function batchMatchJoints(root:THREE.Object3D,dual=false,lens?:THREE.Frustum,maxVertexUniforms=0){
  const sets=new Map<string,{material:THREE.MeshStandardMaterial;meshes:THREE.Mesh[]}>();
  const surfaces=new Map<THREE.Side,THREE.MeshStandardMaterial>();
  const cad=new Map<string,THREE.MeshStandardMaterial>();
  const keepVisible=new Set<THREE.Mesh>();
  const individual=new Map<THREE.MeshStandardMaterial,THREE.Mesh[]>();
  const capacity=batchCapacity(maxVertexUniforms),desktop=capacity>jointLimit;
  root.traverse(o=>{
    if(!(o instanceof THREE.Mesh)||o instanceof THREE.SkinnedMesh||o instanceof THREE.InstancedMesh||
      o.children.length||!o.visible||!o.receiveShadow||o.renderOrder!==0||o.layers.mask!==root.layers.mask)return;
    const m=o.material,g=o.geometry,c=g.attributes.color;
    if(!(m instanceof THREE.MeshStandardMaterial)||m.transparent||!m.visible||
      !g.index||g.groups.length||!g.attributes.normal||Object.keys(g.morphAttributes).length||
      g.drawRange.start!==0||g.drawRange.count!==Infinity)return;
    let material=m;
    const baked=g.hasAttribute('aOcclusion'),suffix=baked?'-occlusion':'';
    const attributes=Object.keys(g.attributes).length-(baked?1:0);
    const key=m.customProgramCacheKey();
    const plain=!m.map&&!m.emissive.getHex()&&!m.alphaTest&&!m.displacementMap&&!o.customDepthMaterial&&m.shadowSide===null;
    const named=desktop&&plain&&!m.vertexColors&&!c&&attributes===2&&
      (namedFinishes.has(key)||baked&&occludedFinishes.has(key));
    // RM26 frames store a linear RGB palette. Keep its exact float values
    // and decoder, separate from the packed RGBA wheel and roller surfaces.
    // Only parts of the same material instance share this batch.
    const linear=desktop&&plain&&m.name==='RobotMatteGraphite'&&m.vertexColors&&attributes===3&&
      (key==='rm27-cad-finish'||baked&&key==='rm27-cad-finish-occlusion')&&
      c instanceof THREE.BufferAttribute&&c.itemSize===3&&!c.normalized&&c.array instanceof Float32Array&&
      c.count===g.attributes.position.count&&c.usage===THREE.StaticDrawUsage&&
      !o.customDistanceMaterial&&o.onBeforeRender===THREE.Object3D.prototype.onBeforeRender&&
      o.onAfterRender===THREE.Object3D.prototype.onAfterRender&&o.onBeforeShadow===THREE.Object3D.prototype.onBeforeShadow&&
      o.onAfterShadow===THREE.Object3D.prototype.onAfterShadow;
    // The per-link batches carry colour, roughness and metalness in vertex
    // attributes. Only the common power tint remains on the material.
    if(named||linear){
      keepVisible.add(o);
    }else if(!m.vertexColors||!c)return;
    else if(dual&&!o.castShadow&&key==='robot-finish-batch'+suffix&&m.color.getHex()===0xffffff&&
      !m.map&&!m.emissive.getHex()&&g.hasAttribute('aFinish')&&g.hasAttribute('aSurface')&&
      attributes===5){
      material=surfaces.get(m.side)??m;
      surfaces.set(m.side,material);
    }else{
      if((m.name!=='RobotMatteGraphite'&&m.name!=='MachinedAlloy')||
        c.itemSize!==4||!c.normalized||!(c.array instanceof Uint16Array)||attributes!==3)return;
      // A cached template can carry aOcclusion even when the active
      // material uses the plain CAD program. Match both independently.
      const plainCad=desktop&&baked&&key==='rm27-cad-finish';
      if((key==='rm27-cad-finish'+suffix||plainCad)&&m.color.getHex()===0xffffff&&plain){
        const layout=key+'/'+m.side+'/'+baked;
        material=cad.get(layout)??m;
        cad.set(layout,material);
        if(plainCad){
          // Previously the casters and any short material tails drew on
          // their own. Retain those original optical probe targets.
          if(o.castShadow)keepVisible.add(o);
          else{
            const links=individual.get(m)??[];
            links.push(o);individual.set(m,links);
          }
        }
      }else if(o.castShadow)return;
    }
    // A shared original material can also appear on a newly generated
    // part which has no baked stream. Never merge unlike layouts.
    const groupKey=material.uuid+'/'+attributes+'/'+baked+'/'+linear;
    let group=sets.get(groupKey);
    if(!group){group={material,meshes:[]};sets.set(groupKey,group);}
    group.meshes.push(o);
  });
  function keepTail(links:THREE.Mesh[]){
    const n=links.length%jointLimit;
    if(n<3)for(let i=links.length-n;i<links.length;i++)keepVisible.add(links[i]);
  }
  for(const links of individual.values())keepTail(links);
  const batches:JointBatch[]=[];
  for(const {material,meshes} of sets.values()){
    meshes.sort((a,b)=>Number(b.castShadow)-Number(a.castShadow));
    if(desktop&&!individual.has(material))keepTail(meshes);
    for(let i=0;i+2<meshes.length;i+=capacity){
      const batch=new JointBatch(material,meshes.slice(i,i+capacity),lens,capacity,keepVisible);
      batches.push(batch);
      root.add(batch);
    }
  }
  const restoreLeaves=bindIdentityNodes(root);
  return ()=>{restoreLeaves();for(const batch of batches){batch.removeFromParent();batch.dispose();}};
}
