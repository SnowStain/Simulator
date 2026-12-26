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

// A CAD export frequently puts the entire transform on a parent joint.
// A leaf at the origin can inherit that matrix directly. Revert immediately
// if a controller takes ownership of the leaf or attaches another object.
const standardWorld=THREE.Object3D.prototype.updateMatrixWorld;
function identityLeaf(o:THREE.Object3D){
  const p=o.position,q=o.quaternion,s=o.scale;
  return o.children.length===0&&o.matrixAutoUpdate&&o.matrixWorldAutoUpdate&&
    p.x===0&&p.y===0&&p.z===0&&q.x===0&&q.y===0&&q.z===0&&q.w===1&&s.x===1&&s.y===1&&s.z===1;
}
function inheritWorld(this:THREE.Object3D,force?:boolean){
  if(!this.parent||!identityLeaf(this)){
    this.updateMatrixWorld=standardWorld;
    standardWorld.call(this,force);
    return;
  }
  this.matrixWorld.copy(this.parent.matrixWorld);
  this.matrixWorldNeedsUpdate=false;
}
function bindIdentityLeaves(root:THREE.Object3D){
  const leaves:THREE.Mesh[]=[];
  root.traverse(o=>{
    if(o instanceof THREE.Mesh&&o.updateMatrixWorld===standardWorld&&identityLeaf(o)){
      o.updateMatrix();
      o.updateMatrixWorld=inheritWorld;
      leaves.push(o);
    }
  });
  return ()=>{for(const o of leaves)if(o.updateMatrixWorld===inheritWorld)o.updateMatrixWorld=standardWorld;};
}

// Keep original mounts for pose and halo updates. The instances perform
// both drawing and picking at their current world transforms.
class MountedInstances extends THREE.InstancedMesh {
  private inverse=new THREE.Matrix4();
  private relative=new THREE.Matrix4();
  constructor(private mounts:THREE.Mesh[],name:string){
    const first=mounts[0];
    super(first.geometry,first.material,mounts.length);
    this.name=name;
    this.receiveShadow=first.receiveShadow;
    this.renderOrder=first.renderOrder;
    this.layers.mask=first.layers.mask;
    this.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    for(const mesh of mounts)mesh.layers.disableAll();
  }

  override updateMatrixWorld(force?:boolean){
    super.updateMatrixWorld(force);
    this.inverse.copy(this.matrixWorld).invert();
    this.count=0;
    for(const mesh of this.mounts){
      let node:THREE.Object3D|null=mesh;
      while(node&&node!==this.parent&&node.visible)node=node.parent;
      if(node!==this.parent)continue;
      this.setMatrixAt(this.count++,this.relative.multiplyMatrices(this.inverse,mesh.matrixWorld));
    }
    this.instanceMatrix.needsUpdate=true;
    this.computeBoundingSphere();
  }

  restore(){
    for(const mesh of this.mounts)mesh.layers.mask=this.layers.mask;
    this.removeFromParent();
    this.dispose();
  }
}

export function batchSidePlates(root:THREE.Object3D){
  const groups:THREE.Mesh[][]=[];
  root.traverse(o=>{
    if(!(o instanceof THREE.Mesh)||o instanceof THREE.InstancedMesh||o instanceof THREE.SkinnedMesh||
      o.children.length||o.castShadow||o.layers.mask!==root.layers.mask||
      !(o.name==='SideArmorHousing'||o.name==='SideArmorLamps'||
        (o.parent?.name.startsWith('ArmorNumber')&&o.material instanceof THREE.MeshBasicMaterial)))return;
    const group=groups.find(([a])=>a.geometry===o.geometry&&a.material===o.material&&
      a.renderOrder===o.renderOrder&&a.receiveShadow===o.receiveShadow);
    if(group)group.push(o);else groups.push([o]);
  });
  const batches=groups.filter(g=>g.length>1).map(g=>new MountedInstances(g,'PlateBatch'));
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
  root.add(batch);
  return ()=>batch.restore();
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
function rigidSurface(parent:THREE.Object3D,meshes:THREE.Mesh[],name:string,lod=false){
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
    if(!(o instanceof THREE.Mesh)||o.parent?.name!=='ArenaChapter4'||o.children.length||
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
// 32 mat4s leave room for the camera, shadows and lighting on WebGL2.
const jointLimit=32;
const poseAttributes='attribute float aJoint; uniform mat4 uPose['+jointLimit+'];\n';
class JointBatch extends THREE.Mesh<THREE.BufferGeometry,THREE.MeshStandardMaterial> {
  private inverse=new THREE.Matrix4();
  private relative=new THREE.Matrix4();
  private bounds=new THREE.Sphere();
  private poses=new Float32Array(jointLimit*16);
  private shadowCount=0;
  private mainCount=Infinity;
  private parts:{mesh:THREE.Mesh;geometry:THREE.BufferGeometry;offset:number;shown:boolean}[];

  constructor(source:THREE.MeshStandardMaterial,meshes:THREE.Mesh[]){
    super(mergeGeometries(meshes.map(m=>m.geometry)),source.clone());
    this.name='JointBatch';
    this.receiveShadow=meshes[0].receiveShadow;
    const ids=new Uint8Array(this.geometry.attributes.position.count);
    let first=0;
    this.parts=meshes.map((mesh,i)=>{
      const geometry=mesh.geometry,offset=first;
      if(!geometry.boundingSphere)geometry.computeBoundingSphere();
      first+=geometry.attributes.position.count;
      ids.fill(i,offset,first);
      mesh.visible=false;
      return {mesh,geometry,offset,shown:true};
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
      depth.customProgramCacheKey=()=>'match-joint-depth';
      depth.onBeforeCompile=shader=>{
        shader.uniforms.uPose={value:this.poses};
        shader.vertexShader=poseAttributes+shader.vertexShader.replace('#include <begin_vertex>',
          '#include <begin_vertex>\ntransformed=(uPose[int(aJoint)]*vec4(transformed,1.)).xyz;');
      };
      this.customDepthMaterial=depth;
      this.onBeforeShadow=()=>this.geometry.setDrawRange(0,this.shadowCount);
      this.onAfterShadow=()=>this.geometry.setDrawRange(0,this.mainCount);
    }
    // Power loss tints the original material. Keep its live colour and
    // surface decoder, which Three does not copy when cloning a material.
    this.material.color=source.color;
    this.material.customProgramCacheKey=()=>source.customProgramCacheKey()+'-joints';
    this.material.onBeforeCompile=(shader,renderer)=>{
      source.onBeforeCompile(shader,renderer);
      shader.uniforms.uPose={value:this.poses};
      shader.vertexShader=poseAttributes+shader.vertexShader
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
    this.inverse.copy(this.matrixWorld).invert();
    const sphere=this.geometry.boundingSphere!.makeEmpty();
    let changed=false;
    for(let i=0;i<this.parts.length;i++){
      const part=this.parts[i],mesh=part.mesh;
      let parent=mesh.parent;
      while(parent&&parent!==this.parent&&parent.visible)parent=parent.parent;
      const shown=parent===this.parent;
      if(shown!==part.shown||mesh.geometry!==part.geometry)changed=true;
      part.shown=shown;
      part.geometry=mesh.geometry;
      if(!shown)continue;
      if(!part.geometry.boundingSphere)part.geometry.computeBoundingSphere();
      this.relative.multiplyMatrices(this.inverse,mesh.matrixWorld).toArray(this.poses,i*16);
      sphere.union(this.bounds.copy(part.geometry.boundingSphere!).applyMatrix4(this.relative));
    }
    // All LODs reference the very same vertex streams. Only repack indices
    // on a level/visibility change, never re-upload vertices during motion.
    if(changed){
      const index=this.geometry.index!;
      let count=0;
      this.shadowCount=0;
      for(const part of this.parts)if(part.shown){
        const src=part.geometry.index?.array;
        if(src)for(let i=0;i<src.length;i++)index.array[count++]=src[i]+part.offset;
        else for(let i=0;i<part.geometry.attributes.position.count;i++)index.array[count++]=i+part.offset;
        if(part.mesh.castShadow)this.shadowCount=count;
      }
      this.mainCount=count;
      this.geometry.setDrawRange(0,count);
      index.clearUpdateRanges();
      if(count){index.addUpdateRange(0,count);index.needsUpdate=true;}
    }
  }

  override raycast(){} // the original meshes still supply precise intersections
  dispose(){
    for(const {mesh} of this.parts)mesh.visible=true;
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

export function batchMatchJoints(root:THREE.Object3D,dual=false){
  const sets=new Map<THREE.MeshStandardMaterial,THREE.Mesh[]>();
  const surfaces=new Map<THREE.Side,THREE.MeshStandardMaterial>();
  const cad=new Map<THREE.Side,THREE.MeshStandardMaterial>();
  root.traverse(o=>{
    if(!(o instanceof THREE.Mesh)||o instanceof THREE.SkinnedMesh||o instanceof THREE.InstancedMesh||
      o.children.length||!o.visible||!o.receiveShadow||o.renderOrder!==0||o.layers.mask!==root.layers.mask)return;
    const m=o.material,g=o.geometry,c=g.attributes.color;
    if(!(m instanceof THREE.MeshStandardMaterial)||m.transparent||!m.vertexColors||!m.visible||
      !g.index||g.groups.length||!g.attributes.normal||!c||Object.keys(g.morphAttributes).length||
      g.drawRange.start!==0||g.drawRange.count!==Infinity)return;
    let material=m;
    // The per-link batches carry colour, roughness and metalness in vertex
    // attributes. Only the common power tint remains on the material.
    if(dual&&!o.castShadow&&m.customProgramCacheKey()==='robot-finish-batch'&&m.color.getHex()===0xffffff&&
      !m.map&&!m.emissive.getHex()&&g.hasAttribute('aFinish')&&g.hasAttribute('aSurface')&&
      Object.keys(g.attributes).length===5){
      material=surfaces.get(m.side)??m;
      surfaces.set(m.side,material);
    }else{
      if((m.name!=='RobotMatteGraphite'&&m.name!=='MachinedAlloy')||
        c.itemSize!==4||!c.normalized||!(c.array instanceof Uint16Array)||Object.keys(g.attributes).length!==3)return;
      if(m.customProgramCacheKey()==='rm27-cad-finish'&&m.color.getHex()===0xffffff&&
        !m.map&&!m.emissive.getHex()&&!m.alphaTest&&!m.displacementMap&&!o.customDepthMaterial&&m.shadowSide===null){
        material=cad.get(m.side)??m;
        cad.set(m.side,material);
      }else if(o.castShadow)return;
    }
    let group=sets.get(material);
    if(!group){group=[];sets.set(material,group);}
    group.push(o);
  });
  const batches:JointBatch[]=[];
  for(const [material,meshes] of sets){
    meshes.sort((a,b)=>Number(b.castShadow)-Number(a.castShadow));
    for(let i=0;i+2<meshes.length;i+=jointLimit){
      const batch=new JointBatch(material,meshes.slice(i,i+jointLimit));
      batches.push(batch);
      root.add(batch);
    }
  }
  const restoreLeaves=bindIdentityLeaves(root);
  return ()=>{restoreLeaves();for(const batch of batches){batch.removeFromParent();batch.dispose();}};
}

// The STEP face has one rigid rotor. Its 36 light surfaces share the same
// finish, but the animated arrows, rings and targets have independent colours.
// Upload one vec4 per lamp instead of submitting a separate draw for each.
const lightNames=new Set(['TeamRuneLogo','TeamRuneTarget','TeamRuneFrame','TeamRuneRing','TeamRuneArrow']);
export function batchRuneLamps(rotor:THREE.Object3D){
  const lamps:THREE.Mesh<THREE.BufferGeometry,THREE.MeshStandardMaterial>[]=[];
  const metal:THREE.Mesh[]=[],plates:THREE.Mesh[]=[];
  rotor.updateWorldMatrix(true,true);
  rotor.traverseVisible(o=>{
    if(o instanceof THREE.Mesh&&o.material instanceof THREE.MeshStandardMaterial&&
      lightNames.has(o.material.name)&&!o.castShadow&&!o.children.length)lamps.push(o);
    if(o instanceof THREE.Mesh&&!o.children.length){
      if(o.material.name==='RuneCadMetal')metal.push(o);
      if(o.material.name==='RuneScorePlate')plates.push(o);
    }
  });
  if(lamps.length<2)return;
  const inverse=rotor.matrixWorld.clone().invert();
  const parts=lamps.map((lamp,i)=>{
    const g=lamp.geometry.clone().applyMatrix4(new THREE.Matrix4().multiplyMatrices(inverse,lamp.matrixWorld));
    g.setAttribute('aLamp',new THREE.Float32BufferAttribute(new Float32Array(g.attributes.position.count).fill(i),1));
    return g;
  });
  const geometry=mergeGeometries(parts);
  for(const g of parts)g.dispose();
  if(!geometry)return;
  const values=lamps.map(()=>new THREE.Vector4());
  const material=lamps[0].material.clone();
  material.customProgramCacheKey=()=>'rune-lamps-'+values.length;
  material.onBeforeCompile=shader=>{
    shader.uniforms.uLamps={value:values};
    shader.vertexShader='attribute float aLamp; uniform vec4 uLamps['+values.length+']; varying vec4 vLamp;\n'+
      shader.vertexShader.replace('#include <begin_vertex>','#include <begin_vertex>\nvLamp=uLamps[int(aLamp)];');
    shader.fragmentShader='varying vec4 vLamp;\n'+shader.fragmentShader.replace('#include <color_fragment>',
      '#include <color_fragment>\ndiffuseColor.rgb=vLamp.rgb; totalEmissiveRadiance=vLamp.rgb*vLamp.a;');
  };
  const batch=new THREE.Mesh(geometry,material);
  batch.name='RuneLamps';
  batch.receiveShadow=lamps[0].receiveShadow;
  batch.onBeforeRender=()=>{
    for(let i=0;i<lamps.length;i++){
      const {color,emissiveIntensity}=lamps[i].material;
      values[i].set(color.r,color.g,color.b,emissiveIntensity);
    }
  };
  for(const lamp of lamps)lamp.visible=false;
  rotor.add(batch);
  const restoreMetal=rigidSurface(rotor,metal,'RuneMetalBatch',true);
  const restorePlates=rigidSurface(rotor,plates,'RunePlateBatch');
  return ()=>{
    restoreMetal?.();restorePlates?.();
    for(const lamp of lamps)lamp.visible=true;
    batch.removeFromParent();
    geometry.dispose();
    material.dispose();
  };
}
