import * as THREE from 'three';
import {inheritWorld,inHandsetView,shadowOnlyBatch} from './matchBatches';

const standard=THREE.Object3D.prototype;
const origin=new THREE.Vector3(),unit=new THREE.Vector3(1,1,1),neutral=new THREE.Quaternion();

// Three walks the hierarchy for both colour and shadow draws. The cockpit
// uses a single camera. Once the lighting callback has read all original
// mounts, present only the visible render roots to those two walks.
type DriveView={before:THREE.Scene['onBeforeRender']|null;project:THREE.Scene['onBeforeRender']};
const views=new WeakMap<THREE.Scene,DriveView>();
export function renderDriveFrame(gl:THREE.WebGLRenderer,scene:THREE.Scene,camera:THREE.Camera){
  const view=views.get(scene);
  // Preserve the original scene graph for other passes and scene callbacks.
  if(!view||view.before||gl.xr.enabled||camera instanceof THREE.ArrayCamera||!scene.matrixWorldAutoUpdate||
    scene.onAfterRender!==standard.onAfterRender){gl.render(scene,camera);return;}
  const before=scene.onBeforeRender,children=scene.children;
  view.before=before;
  scene.onBeforeRender=view.project;
  try{gl.render(scene,camera);}
  finally{scene.children=children;scene.onBeforeRender=before;view.before=null;}
}

// Only flat-walk standard transforms and the known CAD identity shortcut.
// A batch, rack or other custom updater owns its entire subtree, even when
// currently hidden. It must run in the same order as Three's traversal.
class Pose{
  readonly matrix:THREE.Matrix4;
  readonly world:THREE.Matrix4;
  readonly p:THREE.Vector3;
  readonly q:THREE.Quaternion;
  readonly s:THREE.Vector3;
  method:THREE.Object3D['updateMatrixWorld'];
  readonly custom:boolean;
  readonly branch:boolean;
  readonly solid:THREE.Mesh|null;
  plane=-1;
  identity:boolean;
  translationOnly:boolean;
  lastP:THREE.Vector3;
  lastQ:THREE.Quaternion;
  lastS:THREE.Vector3;
  moved=true;
  end=0;

  constructor(readonly o:THREE.Object3D,readonly parent:Pose|null){
    this.method=o.updateMatrixWorld;
    this.identity=this.method===inheritWorld;
    this.custom=parent!==null&&(this.method!==standard.updateMatrixWorld&&!this.identity||
      !o.matrixAutoUpdate||!o.matrixWorldAutoUpdate||o.updateMatrix!==standard.updateMatrix);
    this.branch=!this.custom&&(o.constructor===THREE.Object3D||o.constructor===THREE.Group);
    this.solid=!this.custom&&o instanceof THREE.Mesh&&o.constructor===THREE.Mesh&&
      o.material instanceof THREE.MeshStandardMaterial&&o.material.onBeforeCompile===THREE.Material.prototype.onBeforeCompile?o:null;
    this.matrix=o.matrix;this.world=o.matrixWorld;
    this.p=o.position;this.q=o.quaternion;this.s=o.scale;
    this.translationOnly=this.q.equals(neutral)&&this.s.equals(unit);
    this.lastP=this.identity?origin:this.p.clone();
    this.lastQ=this.identity?neutral:this.q.clone();
    this.lastS=this.identity?unit:this.s.clone();
  }
}

// The renderer forces every descendant of the scene, including the thousands
// of original mounts behind hardware and joint batches. Track exact local
// poses in traversal order and propagate changes through the parent links.
export function bindDriveMatrices(scene:THREE.Scene,lens?:THREE.Frustum){
  const original=scene.updateMatrixWorld;
  if(original!==standard.updateMatrixWorld)return;
  const poses:Pose[]=[];
  const draw:THREE.Object3D[]=[];
  function select(camera:THREE.Camera,gl:THREE.WebGLRenderer){
    if(stale||scene.updateMatrixWorld!==update)return;
    const mask=camera.layers.mask;
    const shadows=gl.shadowMap;
    const depth=shadows?.enabled&&(shadows.autoUpdate||shadows.needsUpdate);
    let n=0;
    for(let i=1;i<poses.length;){
      const state=poses[i],o=state.o;
      // Plain parents contribute only visibility and group order. Keep
      // ordered groups, LODs, custom updaters and mesh children intact.
      if(o.visible){
        if(state.branch&&o.renderOrder===0){i++;continue;}
        if(o.children.length)draw[n++]=o;
        else if((o.layers.mask&mask)!==0){
          const neededForDepth=depth&&(o.castShadow||o.receiveShadow&&shadows.type===THREE.VSMShadowMap);
          if(!neededForDepth&&state.custom&&shadowOnlyBatch(o)){i=state.end;continue;}
          const mesh=state.solid;
          // Long rails and thin housings have large bounding spheres. Only
          // reject rigid, undeformed leaves. A light can still see them when
          // the pilot cannot, including VSM receivers on a shadow refresh.
          if(mesh&&lens&&!neededForDepth&&mesh.frustumCulled&&mesh.geometry.boundingBox&&
            mesh.geometry.attributes.position instanceof THREE.BufferAttribute&&
            mesh.geometry.attributes.position.usage===THREE.StaticDrawUsage&&mesh.geometry.attributes.position.version===0&&
            mesh.onBeforeRender===standard.onBeforeRender&&!mesh.morphTargetInfluences&&
            mesh.material instanceof THREE.MeshStandardMaterial&&!mesh.material.displacementMap&&
            mesh.material.onBeforeCompile===THREE.Material.prototype.onBeforeCompile&&
            !inHandsetView(lens,mesh.geometry.boundingBox,mesh.matrixWorld,state)){
            i=state.end;continue;
          }
          draw[n++]=o;
        }
      }
      i=state.end;
    }
    draw.length=n;
    return draw;
  }
  const lastRoot=new THREE.Matrix4();
  let stale=true;
  function invalidate(){stale=true;}
  function clear(){
    for(const {o,custom} of poses)if(!custom){
      o.removeEventListener('childadded',invalidate);
      o.removeEventListener('childremoved',invalidate);
    }
    poses.length=0;
  }
  function visit(o:THREE.Object3D,parent:Pose|null){
    const state=new Pose(o,parent);
    poses.push(state);
    if(state.custom){state.end=poses.length;return;}
    o.addEventListener('childadded',invalidate);
    o.addEventListener('childremoved',invalidate);
    for(const child of o.children)visit(child,state);
    state.end=poses.length;
  }
  function update(force?:boolean){
    if(force||scene.parent||!scene.matrixAutoUpdate||!scene.matrixWorldAutoUpdate||scene.updateMatrix!==standard.updateMatrix){
      stale=true;
      original.call(scene,force);
      return;
    }
    if(stale){
      clear();
      original.call(scene,force);
      visit(scene,null);
      lastRoot.copy(scene.matrixWorld);
      stale=false;
      return;
    }
    const root=poses[0];
    scene.updateMatrix();
    // A camera probe may already have evaluated this root, but not its
    // other descendants. Compare against the previous full traversal.
    root.moved=!lastRoot.equals(scene.matrix);
    if(root.moved)lastRoot.copy(scene.matrix);
    scene.matrixWorld.copy(scene.matrix);
    scene.matrixWorldNeedsUpdate=false;
    for(let i=1;i<poses.length;i++){
      const state=poses[i],o=state.o;
      if(state.custom){
        o.updateMatrixWorld(true);
        continue;
      }
      if(o.updateMatrixWorld!==state.method||o.updateMatrix!==standard.updateMatrix||
        o.matrix!==state.matrix||o.matrixWorld!==state.world||
        !o.matrixAutoUpdate||!o.matrixWorldAutoUpdate){
        o.updateMatrixWorld(true);
        i=state.end-1;
        stale=true;
        continue;
      }
      const parent=state.parent!;
      // Most CAD mounts are identity links. Test their live components
      // directly and leave the full comparison path for actual joints.
      if(state.identity){
        const {p,q,s}=state;
        if(p.x===0&&p.y===0&&p.z===0&&q.w===1&&q.x===0&&q.y===0&&q.z===0&&s.x===1&&s.y===1&&s.z===1){
          state.moved=parent.moved||o.matrixWorldNeedsUpdate;
          if(o.matrixWorldNeedsUpdate){
            state.matrix.identity();
            o.matrixWorldNeedsUpdate=false;
          }
          if(state.moved)state.world.copy(parent.world);
          continue;
        }
      }
      const local=state.identity||!state.p.equals(state.lastP)||!state.q.equals(state.lastQ)||!state.s.equals(state.lastS);
      // Explicit mount and camera queries use updateWorldMatrix and can
      // have written an intermediate pose since the previous draw.
      state.moved=local||parent.moved||o.matrixWorldNeedsUpdate;
      if(!state.moved)continue;
      if(local||o.matrixWorldNeedsUpdate){
        if(local&&state.identity){
          // inheritWorld's one-way transition, without rebuilding the
          // entire scene when a resting joint first starts moving.
          state.identity=false;
          state.method=o.updateMatrixWorld=standard.updateMatrixWorld;
          state.lastP=state.p.clone();
          state.lastQ=state.q.clone();
          state.lastS=state.s.clone();
        }else if(local){
          state.lastP.copy(state.p);
          state.lastQ.copy(state.q);
          state.lastS.copy(state.s);
        }
        state.matrix.compose(state.p,state.q,state.s);
        state.translationOnly=state.q.equals(neutral)&&state.s.equals(unit);
        o.matrixWorldNeedsUpdate=false;
      }
      if(state.translationOnly&&state.world.multiplyMatrices===THREE.Matrix4.prototype.multiplyMatrices){
        // A mount with only a local offset inherits all three basis vectors.
        // Include the homogeneous row for custom parents.
        const e=parent.world.elements,t=state.world.copy(parent.world).elements;
        const {x,y,z}=state.p;
        t[12]=e[0]*x+e[4]*y+e[8]*z+e[12];
        t[13]=e[1]*x+e[5]*y+e[9]*z+e[13];
        t[14]=e[2]*x+e[6]*y+e[10]*z+e[14];
        t[15]=e[3]*x+e[7]*y+e[11]*z+e[15];
      }
      else state.world.multiplyMatrices(parent.world,state.matrix);
    }
  }
  scene.updateMatrixWorld=update;
  const view:DriveView={before:null,project(...args){
    view.before!.apply(scene,args);
    const roots=select(args[2],args[0]);
    if(roots)scene.children=roots;
  }};
  views.set(scene,view);
  return ()=>{views.delete(scene);clear();if(scene.updateMatrixWorld===update)scene.updateMatrixWorld=original;};
}
