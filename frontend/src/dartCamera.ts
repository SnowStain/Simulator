import * as THREE from 'three';
import type {Frame,Robot,TeamId} from './types';

type TargetMark={x:number;y:number;width:number;height:number};
type InstrumentPanel=(pitch:number,heading:number,target:TargetMark|null)=>void;
type Screen={
  ctx:CanvasRenderingContext2D;eye:THREE.PerspectiveCamera;descending:boolean;
  instruments?:InstrumentPanel;pitch:number;heading:number;
};

// Rulebook fig. 4-13: [1] is the strike plate between the two [2] sensors.
// The separate [3] green beacon sits below it. In the STEP export the plate
// shares a mesh with the housing, while both strips share a second mesh.
function detectorFace(base:THREE.Object3D){
  const detector=base.getObjectByName('DartDetector');
  const body=detector?.getObjectByName('DartReceiver');
  const strips=detector?.getObjectByName('ReceiverSensorLights');
  if(!(body instanceof THREE.Mesh)||!(strips instanceof THREE.Mesh))return;
  const {position,color}=body.geometry.attributes;
  if(!color?.normalized||color.itemSize!==4)return;
  // The plate rim in base-crown-rmuc2027.glb is linear RGBA8 (16,17,22,255).
  // Retain its actual sloped profile. A box around the whole carriage would
  // also cover the lamp bracket, side guards and rail.
  const rim:THREE.Vector3[]=[];
  for(let i=0;i<position.count;i++){
    const j=i*4,c=color.array;
    if(c[j]===16&&c[j+1]===17&&c[j+2]===22&&c[j+3]===255)
      rim.push(new THREE.Vector3().fromBufferAttribute(position,i));
  }
  const sides=[new THREE.Box3(),new THREE.Box3()];
  const vertices=strips.geometry.attributes.position;
  for(let i=0;i<vertices.count;i++){
    const v=new THREE.Vector3().fromBufferAttribute(vertices,i);
    sides[v.z<0?0:1].expandByPoint(v);
  }
  if(!rim.length||sides.some(side=>side.isEmpty()))return;
  return {body,strips,rim,centres:sides.map(side=>side.getCenter(new THREE.Vector3()))};
}

// One small lens per in-flight dart. Reuse the arena's WebGL context and depth
// buffer. The HUD copies each exposure before the main station view is drawn.
export class DartCamera {
  private screens=new Map<number,Screen>();
  private look=new THREE.Vector3();
  private face?:ReturnType<typeof detectorFace>;
  private projection=new THREE.Vector3();
  private world=new THREE.Vector3();
  private viewProjection=new THREE.Matrix4();
  private sight=new THREE.Raycaster();
  private hits:THREE.Intersection[]=[];
  private viewport=new THREE.Vector4();
  private scissor=new THREE.Vector4();
  constructor(readonly team:TeamId){}

  connect(fired:number,canvas:HTMLCanvasElement,filter:string,instruments?:InstrumentPanel){
    canvas.hidden=true;
    const ctx=canvas.getContext('2d',{alpha:false});
    if(!ctx)return;
    // Apply the filter at sensor resolution. Reducing the raw RGB image
    // first can blend the small green emitter into its dark housing.
    if('filter' in ctx)ctx.filter=filter;
    else canvas.style.filter=filter;
    const eye=new THREE.PerspectiveCamera(64,canvas.width/canvas.height,.01,80);
    this.screens.set(fired,{ctx,eye,descending:false,instruments,pitch:0,heading:0});
    return ()=>{
      this.screens.delete(fired);
      if(!this.screens.size)this.face=undefined;
    };
  }

  // The mesh origin is the nose. Its interpolated world-space axis is
  // horizontal at the apex. A zero launch sample has no bearing yet.
  track(fired:number,tip:THREE.Vector3,axis:THREE.Vector3){
    const screen=this.screens.get(fired);
    if(!screen)return;
    screen.descending=axis.y<=0&&axis.lengthSq()>0;
    if(!screen.descending)return;
    screen.eye.position.copy(tip);
    screen.eye.lookAt(this.look.addVectors(tip,axis));
    // World X/Z are field X/Y. Positive heading turns clockwise on the
    // tactical map and positive pitch points above the horizon.
    screen.pitch=THREE.MathUtils.radToDeg(Math.atan2(axis.y,Math.hypot(axis.x,axis.z)));
    screen.heading=THREE.MathUtils.euclideanModulo(THREE.MathUtils.radToDeg(Math.atan2(axis.z,axis.x)),360);
  }

  private targetMark(scene:THREE.Scene,{eye}:Screen):TargetMark|null{
    if(!this.face){
      const base=scene.getObjectByName(this.team==='red'?'StepBase_blue':'StepBase_red');
      if(base)this.face=detectorFace(base);
    }
    if(!this.face)return null;
    const {body,strips,rim,centres}=this.face;
    if(!body.visible||!strips.visible)return null;
    for(let node:THREE.Object3D|null=strips;node!==scene;node=node.parent){
      if(!node?.visible)return null;
    }
    // The 520 nm view suppresses the team-coloured strips. Test their two
    // sight lines in the 3D scene independently of the filtered image.
    const p=this.projection,view=this.viewProjection.multiplyMatrices(eye.projectionMatrix,eye.matrixWorldInverse);
    const {sight,hits}=this;
    let left=1,right=-1,top=-1,bottom=1;
    for(const centre of centres){
      this.world.copy(centre).applyMatrix4(strips.matrixWorld);
      p.copy(this.world).applyMatrix4(view);
      if(Math.abs(p.x)>1||Math.abs(p.y)>1||Math.abs(p.z)>1)return null;
      left=Math.min(left,p.x);right=Math.max(right,p.x);
      sight.ray.origin.copy(eye.position);
      sight.ray.direction.subVectors(this.world,eye.position);
      sight.near=eye.near;sight.far=sight.ray.direction.length();
      sight.ray.direction.normalize();
      hits.length=0;
      scene.traverseVisible(node=>{
        if(hits.length||node===body||node.parent===body||node===strips||!(node instanceof THREE.Mesh)||!node.layers.test(eye.layers))return;
        const m=node.material;
        if(!Array.isArray(m)&&(!m.visible||!m.depthWrite||m.opacity===0))return;
        node.raycast(sight,hits);
      });
      if(hits.length)return null;
    }
    view.multiply(body.matrixWorld);
    for(const v of rim){
      p.copy(v).applyMatrix4(view);
      if(Math.abs(p.z)>1)return null;
      left=Math.min(left,p.x);right=Math.max(right,p.x);
      bottom=Math.min(bottom,p.y);top=Math.max(top,p.y);
    }
    return {x:(left+right+2)/4,y:(2-top-bottom)/4,width:(right-left)/2,height:(top-bottom)/2};
  }

  draw(gl:THREE.WebGLRenderer,scene:THREE.Scene,frame:Frame,hangar:Robot){
    if(!this.screens.size)return;
    const darts=frame.darts?.[this.team];
    const blocked=hangar.team!==this.team||hangar.red_card||!darts||darts.phase==='disabled'||
      Math.max(darts.blind_until,hangar.fpv_blocked_until??0)>frame.time;
    for(const [fired,screen] of this.screens){
      const {ctx,eye}=screen,{canvas}=ctx;
      if(blocked||!screen.descending||!darts.flights.some(f=>f.fired===fired)){
        if(!canvas.hidden)canvas.hidden=true;
        continue;
      }
      const source=gl.domElement,ratio=gl.getPixelRatio();
      const scale=Math.min(1,source.width/canvas.width,source.height/canvas.height);
      const w=Math.round(canvas.width*scale),h=Math.round(canvas.height*scale);
      if(!w||!h)continue;
      gl.getViewport(this.viewport);
      gl.getScissor(this.scissor);
      const test=gl.getScissorTest();
      try{
        gl.setScissorTest(true);
        gl.setViewport(0,0,w/ratio,h/ratio);
        gl.setScissor(0,0,w/ratio,h/ratio);
        gl.render(scene,eye);
        ctx.drawImage(source,0,source.height-h,w,h,0,0,canvas.width,canvas.height);
        screen.instruments?.(screen.pitch,screen.heading,this.targetMark(scene,screen));
        if(canvas.hidden)canvas.hidden=false;
      }finally{
        gl.setScissorTest(test);
        gl.setViewport(this.viewport);
        gl.setScissor(this.scissor);
      }
    }
  }
}
