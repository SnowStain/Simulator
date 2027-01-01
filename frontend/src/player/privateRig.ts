import * as T from 'three';
import {isNjust,isAimControl} from './privateOptics';
import {teamMaterial} from '../teamMaterials';
import {li01Parts} from '../li01Geometry';
import type {Robot,TeamId} from '../types';

type Vec=[number,number,number];
type Pose={xyz:Vec;rpy:Vec};
type Visual=Pose&{size:Vec;color:Vec;kind:string;mesh?:string;light?:string};
export type Joint=Pose&{name:string;kind:string;parent:number;axis:Vec;min:number;max:number;source:string;reverse?:string;bank?:number;gain:number;bias:number;velocity:boolean};
export type Motion={name:string;key:string;body:boolean;seconds:number;targets:{joint:string;value:number;start:number;end:number}[]};
export const armorSides=['front','right','rear','left'];
export type Plate={link:number;xyz:Vec;normal:Vec;up:Vec};
export const mountKeys=['aim','vt03','speed'] as const;
export type MountKey=typeof mountKeys[number];
export type Rig={displayName?:string;baseModel?:number;exitOffset?:number;mounts?:Partial<Record<MountKey,Plate>>;armor?:(Plate|null)[];motions?:Motion[];name:string;links:{joint:Joint;visuals:Visual[]}[];lift:number;scale:number};
export const sources:Record<string,string>={template:'原机同名节点姿态',zero:'固定位置',yaw:'云台相对偏航',pitch:'俯仰',fold:'变形进度 0–1',forward:'前进速度',left:'左移速度',shot:'射击脉冲',time:'比赛时间',constant:'常量 1'};
for(let n=0;n<4;n++)sources['wheel'+n]='轮速 '+(n+1);
for(let n=0;n<7;n++)sources['arm'+n]='机械臂关节 '+(n+1);
export const keys=Array.from({length:10},(_,i)=>'Numpad'+i).concat(Array.from('UIOPJKLNM',l=>'Key'+l));
const punctuation:Record<string,string>={Comma:',',Period:'.',Semicolon:';',Quote:"'",Slash:'/'};
keys.push(...Object.keys(punctuation));
export const buttonLabel=(k:string)=>punctuation[k]??(k.startsWith('Key')?k.slice(3):'小键盘 '+k.slice(6));
keys.forEach(k=>sources[k]='按住 '+buttonLabel(k));
export const motionKeys=[...keys,'KeyV','KeyB','KeyG','KeyT','KeyR','KeyY','KeyH','KeyF','KeyZ','KeyX','KeyC','KeyQ','KeyE','Digit1','Digit2','Digit3','Digit4','Digit5','Digit6','Digit7','Digit8','Digit9','Digit0'];
export const motionLabel=(key:string)=>keys.includes(key)?buttonLabel(key):key.startsWith('Digit')?key.slice(5):key.slice(3);
export const banks=[0,1,2,3];
export function keyGroups(rig:Rig){
  const groups=banks.map(()=>new Map<string,string[]>());
  for(const {joint:j} of rig.links){
    if(j.kind==='fixed'||!keys.includes(j.source))continue;
    const group=groups[j.bank??0];
    for(const k of [j.source,j.reverse])if(k){
      const list=group.get(k)??[];
      list.push((k===j.reverse?'−':'')+j.name);
      group.set(k,list);
    }
  }
  return groups;
}
export const seatKey=(team:string,slot:number)=>team+'-'+slot;
export const activeRigs=new Map<string,Rig>();
export const roomRigs=new WeakMap<object,Map<string,Rig>>();
export const roomKeys:Record<string,number>={};
export let pressed=0;
export function toggleMotion(i:number){
  pressed^=1<<(26+i);
  return !!(pressed&(1<<(26+i)));
}
// Bits 0..23 are held keys, bits 24..25 select a bank. Changing banks
// releases every held input, including on remote clients.
export function bindKeys(rig:Rig|undefined,onBank:(n:number)=>void){
  pressed=0;
  if(!rig)return;
  const groups=keyGroups(rig),used=banks.filter(i=>groups[i].size);
  if(!used.length)return ()=>{pressed=0;};
  let current=0;
  const reset=()=>{pressed=(pressed&0x7c000000)|(used[current]<<24);};
  reset();onBank(used[current]);
  const change=(e:KeyboardEvent)=>{
    if(e.type==='keydown'){
      if(e.repeat||e.ctrlKey||e.altKey||e.metaKey||e.target instanceof HTMLInputElement||
        e.target instanceof HTMLTextAreaElement||e.target instanceof HTMLSelectElement)return;
      if(e.code==='BracketLeft'||e.code==='BracketRight'){
        current=(current+used.length+(e.code==='BracketLeft'?-1:1))%used.length;
        reset();onBank(used[current]);return;
      }
    }
    if(!groups[used[current]].has(e.code))return;
    const bit=1<<keys.indexOf(e.code);
    if(e.type==='keydown')pressed|=bit;
    else pressed&=~bit;
  };
  window.addEventListener('keydown',change);
  window.addEventListener('keyup',change);
  window.addEventListener('blur',reset);
  return ()=>{pressed=0;window.removeEventListener('keydown',change);window.removeEventListener('keyup',change);window.removeEventListener('blur',reset);};
}
function check(ok:unknown,msg='机体数据格式或数值超限'):asserts ok{if(!ok)throw Error(msg);}
const finite=(n:number)=>Number.isFinite(n)&&Math.abs(n)<=1e5;
const vec=(v:Vec)=>Array.isArray(v)&&v.length===3&&v.every(finite);
const pose=(p:Pose)=>vec(p.xyz)&&vec(p.rpy);
export function base64(bytes:Uint8Array){
  let s='';
  for(let i=0;i<bytes.length;i+=16384)s+=String.fromCharCode(...bytes.subarray(i,i+16384));
  return btoa(s);
}
function bytes(s:string){return Uint8Array.from(atob(s),c=>c.charCodeAt(0));}
function positions(s:string){return new Float32Array(bytes(s).buffer);}
export function validate(r:Rig){
  check(r.baseModel===undefined||Number.isSafeInteger(r.baseModel),'基础机型编号无效');
  check(r.displayName===undefined||(typeof r.displayName==='string'&&r.displayName.length<=12&&!/[\r\n]/.test(r.displayName)),'展示简称最多 12 个字符，请使用单行文字');
  check(typeof r.name==='string'&&r.name.trim().length>0&&r.name.length<=100&&finite(r.lift)&&finite(r.scale)&&r.scale>0);
  check(Array.isArray(r.links)&&r.links.length>0&&r.links.length<=128,'最多支持 128 个连杆');
  let count=0,triangles=0;
  const names=new Set<string>();
  r.links.forEach(({joint:j,visuals},i)=>{
    check(Number.isInteger(j.parent)&&(i===0?j.parent===-1:j.parent>=0&&j.parent<i));
    check(typeof j.name==='string'&&j.name.length<=128&&!names.has(j.name)&&pose(j)&&vec(j.axis)&&Math.hypot(...j.axis)>0);
    names.add(j.name);
    check(['fixed','continuous','revolute','prismatic'].includes(j.kind)&&typeof j.source==='string'&&Object.hasOwn(sources,j.source)&&typeof j.velocity==='boolean');
    check(j.bank===undefined||banks.includes(j.bank));
    check(j.reverse===undefined||(keys.includes(j.reverse)&&keys.includes(j.source)&&j.reverse!==j.source));
    check([j.min,j.max,j.gain,j.bias].every(finite)&&j.min<=j.max);
    check(Array.isArray(visuals));
    for(const v of visuals){
      check(++count<=256&&pose(v)&&vec(v.color)&&vec(v.size)&&v.size.every(x=>x>0)&&v.color.every(x=>x>=0&&x<=1));
      check(v.light===undefined||['li01','armor','team'].includes(v.light),'未知灯光类型');
      check(['box','sphere','cylinder','mesh'].includes(v.kind));
      if(v.kind==='mesh'){
        check(typeof v.mesh==='string');
        const a=positions(v.mesh);
        triangles+=a.length/9;
        check(a.length>0&&a.length%9===0&&triangles<=300000&&a.every(finite),'网格无效或超过 30 万个三角面');
      }
    }
  });
  if(r.armor!==undefined){
    check(Array.isArray(r.armor)&&r.armor.length===4,'装甲配置须对应前右后左四面');
    for(const p of r.armor)if(p!==null){
      check(Number.isInteger(p.link)&&p.link>=0&&p.link<r.links.length&&vec(p.xyz)&&vec(p.normal)&&vec(p.up),'装甲安装坐标无效');
      check(Math.abs(Math.hypot(...p.normal)-1)<1e-6&&Math.abs(Math.hypot(...p.up)-1)<1e-6&&
        Math.abs(new T.Vector3(...p.normal).dot(new T.Vector3(...p.up)))<1e-6,'装甲法向和上方向须为正交单位向量');
    }
  }
  check(r.exitOffset===undefined||(finite(r.exitOffset)&&r.exitOffset>=0&&r.exitOffset<=.1),'弹心前移范围为 0 至 100 mm');
  if(r.mounts!==undefined){
    check(r.mounts&&typeof r.mounts==='object'&&!Array.isArray(r.mounts),'相机配置无效');
    for(const [key,p] of Object.entries(r.mounts)){
      check(mountKeys.includes(key as MountKey)&&p&&Number.isInteger(p.link)&&p.link>=0&&p.link<r.links.length&&
        vec(p.xyz)&&vec(p.normal)&&vec(p.up),'模块类型、位置或挂点无效');
      check(Math.abs(Math.hypot(...p.normal)-1)<1e-6&&Math.abs(Math.hypot(...p.up)-1)<1e-6&&
        Math.abs(new T.Vector3(...p.normal).dot(new T.Vector3(...p.up)))<1e-6,'模块朝向和上方向须为正交单位向量');
    }
  }
  if(r.motions!==undefined){
    check(Array.isArray(r.motions)&&r.motions.length<=5,'最多五个动作');
    const assigned=new Set<string>(),occupied=new Set<string>();
    let body=false;
    for(const m of r.motions){
      check(typeof m.name==='string'&&m.name.trim()&&m.name.length<=40,'请填写动作名');
      check(motionKeys.includes(m.key)&&!assigned.has(m.key)&&!r.links.some(l=>l.joint.source===m.key||l.joint.reverse===m.key),'动作键未设置或已被其他动作、关节使用');
      assigned.add(m.key);
      check(typeof m.body==='boolean'&&(!m.body||!body),'同一机体只能配置一个底盘变形动作');
      body||=m.body;
      check(finite(m.seconds)&&m.seconds>=.05&&m.seconds<=30,'动作时长范围为 0.05 至 30 秒');
      check(Array.isArray(m.targets)&&m.targets.length<=128&&(m.body||m.targets.length),'请至少添加一个动作关节');
      for(const t of m.targets){
        const j=r.links.find(l=>l.joint.name===t.joint)?.joint;
        check(j&&j.kind!=='fixed'&&!occupied.has(t.joint),'动作关节无效或重复占用');
        check(finite(t.value)&&(j.kind==='continuous'||(t.value>=j.min&&t.value<=j.max)),'目标超出关节限位');
        check(finite(t.start)&&finite(t.end)&&0<=t.start&&t.start<t.end&&t.end<=1,'动作区间需要满足 0 ≤ 开始 < 结束 ≤ 100%');
        occupied.add(t.joint);
      }
    }
  }
  check(count,'缺少可见几何体');
  return r;
}
export async function encode(r:Rig){
  validate(r);
  const b=new Blob([JSON.stringify(r)]);
  check(b.size<16000000,'机体数据超过 16 MB');
  return base64(new Uint8Array(await new Response(b.stream().pipeThrough(new CompressionStream('gzip'))).arrayBuffer()));
}
export async function decode(s:string){
  check(s.length<=2800000,'联机机体超过 2.8 MB');
  const reader=new Blob([bytes(s)]).stream().pipeThrough(new DecompressionStream('gzip')).getReader();
  const chunks:Uint8Array<ArrayBuffer>[]=[];
  let total=0;
  try{
    while(true){
      const {done,value}=await reader.read();
      if(done)break;
      check((total+=value.length)<16000000);
      chunks.push(new Uint8Array(value));
    }
    return validate(JSON.parse(await new Blob(chunks).text()));
  }finally{await reader.cancel();}
}
function place(obj:T.Object3D,p:Pose){
  obj.position.fromArray(p.xyz);
  obj.rotation.set(...p.rpy,'ZYX');
}
export function buildRig(r:Rig,template?:T.Object3D,team:TeamId='red'){
  const root=new T.Group(),nodes:T.Group[]=[],axes:T.Vector3[]=[];
  root.name='URDF '+r.name;
  root.rotation.x=-Math.PI/2;
  root.position.y=r.lift;
  root.scale.setScalar(r.scale);
  for(const {joint:j,visuals} of r.links){
    const origin=new T.Group(),node=new T.Group();
    place(origin,j);
    (nodes[j.parent]??root).add(origin);
    origin.add(node);nodes.push(node);axes.push(new T.Vector3(...j.axis).normalize());
    for(const v of visuals){
      if(v.light==='li01'){
        const light=teamMaterial(new T.MeshStandardMaterial({name:'TeamGlow'}),team);
        for(const part of li01Parts(light)){
          part.geometry=part.geometry.clone();
          if(!part.userData.li01Lens)part.material=part.material.clone();
          part.userData.rigLink=nodes.length-1;
          place(part,v);part.scale.fromArray(v.size);node.add(part);
        }
        light.dispose();
        continue;
      }
      let g:T.BufferGeometry;
      if(v.kind==='mesh'){
        g=new T.BufferGeometry();
        g.setAttribute('position',new T.BufferAttribute(positions(v.mesh!),3));
        g.computeVertexNormals();
      }else if(v.kind==='cylinder')g=new T.CylinderGeometry(1,1,1,32).rotateX(Math.PI/2);
      else if(v.kind==='sphere')g=new T.SphereGeometry(1,24,16);
      else g=new T.BoxGeometry();
      const mesh=new T.Mesh(g,new T.MeshStandardMaterial({color:new T.Color(...v.color),metalness:.25,roughness:.55,side:T.DoubleSide}));
      if(v.light){
        mesh.material.name='TeamGlow';
        mesh.material=teamMaterial(mesh.material,team);
        mesh.userData.rigArmor=v.light==='armor';
      }
      mesh.userData.rigLink=nodes.length-1;
      mesh.castShadow=mesh.receiveShadow=true;
      place(mesh,v);mesh.scale.fromArray(v.size);node.add(mesh);
    }
  }
  // Exact local frames only, for a model exported with the same hierarchy.
  // The built-in mechanism already solves coupled and closed-loop linkages.
  const motions=r.motions??[],progress=motions.map(()=>0);
  const tracks=r.links.map(({joint:j})=>{
    const index=motions.findIndex(m=>m.targets.some(t=>t.joint===j.name));
    return index<0?undefined:{index,target:motions[index].targets.find(t=>t.joint===j.name)!};
  });
  const followBody=motions.some(m=>m.body);
  const njust=isNjust(r);
  const bindings=r.links.map(({joint:j},i)=>(njust&&j.name==='Chassis')||(!tracks[i]||isAimControl(r,j))&&(j.source==='template'||(followBody&&j.source==='zero'))?template?.getObjectByName(j.name):undefined);
  const integrated=nodes.map(()=>0);
  let last=0;
  function update(time:number,robot?:Robot,mask=0,preview?:number[],stroke=robot?.transform_progress??0){
    const dt=Math.max(0,Math.min(.2,time-last));last=time;
    motions.forEach((m,i)=>{
      progress[i]=m.body?stroke:T.MathUtils.clamp(progress[i]+((mask&(1<<(26+i)))?1:-1)*dt/m.seconds,0,1);
    });
    const h=robot?.heading??0;
    const signals:Record<string,number>={zero:0,constant:1,time,yaw:robot?Math.atan2(Math.sin(h-robot.aim),Math.cos(h-robot.aim)):0,
      pitch:robot?.pitch??0,fold:robot?.transform_progress??0,shot:robot?.last_shot_time&&time-robot.last_shot_time<.15?1:0,
      forward:robot?robot.vx*Math.cos(h)+robot.vy*Math.sin(h):0,left:robot?robot.vx*Math.sin(h)-robot.vy*Math.cos(h):0};
    nodes.forEach((node,i)=>{
      const j=r.links[i].joint;
      if(j.kind==='fixed'&&!bindings[i])return;
      const original=bindings[i];
      if(original){
        const origin=node.parent!;
        origin.position.copy(original.position);
        origin.quaternion.copy(original.quaternion);
        return;
      }
      const k=keys.indexOf(j.source);
      const held=((mask>>>24)&3)===(j.bank??0)?mask:0;
      const signal=k>=0?(held>>k)&1:j.source.startsWith('wheel')?robot?.wheel_angular_velocity?.[Number(j.source.slice(5))]:
        j.source.startsWith('arm')?robot?.arm_joints?.[Number(j.source.slice(3))]:signals[j.source];
      const reverse=j.reverse?(held>>keys.indexOf(j.reverse))&1:0;
      const input=((signal??0)-reverse)*j.gain;
      const limit=(x:number)=>j.kind==='continuous'?x:T.MathUtils.clamp(x,j.min,j.max);
      if(j.velocity)integrated[i]=limit(integrated[i]+input*dt+j.bias)-j.bias;
      let value=j.bias+(j.velocity?integrated[i]:input);
      const track=tracks[i];
      if(track){
        const {index,target}=track;
        const amount=T.MathUtils.clamp((progress[index]-target.start)/(target.end-target.start),0,1);
        value=T.MathUtils.lerp(value,target.value,amount);
      }
      const q=limit(preview?.[i]??value);
      if(j.kind==='prismatic')node.position.copy(axes[i]).multiplyScalar(q);
      else node.quaternion.setFromAxisAngle(axes[i],q);
    });
  }
  update(0);
  return {root,nodes,update,dispose:()=>root.traverse(n=>{if(n instanceof T.Mesh){n.geometry.dispose();n.material.dispose();}})};
}
