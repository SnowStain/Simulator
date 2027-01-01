// Default configurations. Read-only SW tessellation
// from 重装/重装大yaw/yaw总装 and 机械臂总装1.0/大臂总装1201/大臂总装 1201.
// Supply the directory containing yaw.json/.bin and link.json/.bin as argv[3].
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import * as T from 'three';
import {mergeVertices,toCreasedNormals} from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import {MeshoptSimplifier} from 'meshoptimizer';
await MeshoptSimplifier.ready;
import {H01_BASE,H01_YAW,H01_UPPER} from '../frontend/src/heavyFeed.ts';

function source(key){
  const dir=process.argv[3]??'build/h01-native-6294';
  const {report,config}=JSON.parse(readFileSync(join(dir,key+'.json'),'utf8'));
  if(config!=='默认')throw Error(config);
  const buffer=readFileSync(join(dir,key+'.bin'));
  return (name,parent,material,transform,rearMotor=false)=>{
    const part=report.find(x=>x.name===name);
    if(!part||part.suppressed||part.hide||part.mode!=='part'||!part.length)throw Error(name);
    const {offset,length,xf:t}=part;
    const pos=new Float32Array(buffer.buffer,buffer.byteOffset+offset,length).slice();
    const g=new T.BufferGeometry();
    g.setAttribute('position',new T.BufferAttribute(pos,3));
    const m=new T.Matrix4().set(t[0],t[3],t[6],t[9], t[1],t[4],t[7],t[10], t[2],t[5],t[8],t[11], 0,0,0,1);
    g.applyMatrix4(transform.clone().multiply(m));
    if(transform.determinant()<0)for(let i=0;i<pos.length;i+=9)for(let j=i;j<i+3;j++)
      [pos[j],pos[j+3]]=[pos[j+3],pos[j]];
    // Protect the original narrow through bores against two rounds of
    // mesh decimation. Only the low-poly liner gets this radial allowance.
    const elbow=name==='1125弯弹管v1201-1';
    const throat=elbow||['导电滑环传动打印件-1','yaw滑环承载板-1','yaw滑环-1'].includes(name);
    if(throat){
      for(let i=0;i<pos.length;i+=3){
        let y=0,z=0;
        if(elbow){
          const a=Math.max(0,Math.min(Math.PI/2,Math.atan2(pos[i+1]-.055,.050-pos[i+2])));
          y=a===0?pos[i+1]:.055+.050*Math.sin(a);
          z=a===Math.PI/2?pos[i+2]:.050-.050*Math.cos(a);
        }else y=pos[i+1];
        const r=Math.hypot(pos[i],pos[i+1]-y,pos[i+2]-z);
        if(r>.016&&r<.0233){
          const k=.0233/r;
          pos[i]*=k;pos[i+1]=y+(pos[i+1]-y)*k;pos[i+2]=z+(pos[i+2]-z)*k;
        }
      }
    }
    if(name==='主动链轮-2'||name==='从动链轮-1'){
      let x=0,z=0;
      for(let i=0;i<pos.length;i+=3)if(Math.hypot(pos[i],pos[i+2])>.053){
        const angle=25*Math.atan2(pos[i],pos[i+2]);x+=Math.sin(angle);z+=Math.cos(angle);
      }
      g.rotateY((Math.PI-Math.atan2(x,z))/25+(name==='从动链轮-1'?Math.PI:0));
    }
    if(name==='顶梁长铝方-1'||name==='顶梁长铝方-2'){
      for(let i=1;i<pos.length;i+=3)if(Math.abs(pos[i+1]-.27647455)<.00001)pos[i+1]=.27447455;
    }
    // The 98 mm case seats through the side sheets. Open the existing
    // concentric bore without moving the linkage or scaling the motor.
    if(key==='frame'&&(name==='侧板-1'||name==='侧板-2')){
      for(let i=0;i<pos.length;i+=3){
        const x=pos[i]+.13498372,y=pos[i+1]-.20818559,r=Math.hypot(x,y);
        if(r<.056){
          const k=(.050+Math.max(0,r-.04127)*.006/(.056-.04127))/r;
          pos[i]+=(k-1)*x;pos[i+1]+=(k-1)*y;
        }
      }
    }
    const welded=mergeVertices(g,1e-6);
    // The two TB48 cradles are behind the solid rear wall of the hopper.
    // Spend the close-view mesh budget on the exposed fingers and rollers.
    const enclosed=name==='TB48电池架-1';
    const sidePlate=name==='侧板-1'||name==='侧板-2';
    // Keep the slip ring and elbow bore precise. Flat panels tolerate
    // more simplification than the curved silhouettes of the arm.
    const tolerance=rearMotor ? .00085 : enclosed ? .0015 : sidePlate ? .00075 : throat ? .00016 : .00055;
    const target=rearMotor ? 2400 : enclosed ? 0 : Math.floor(length/(throat ? 120 : 270))*3;
    const [ix]=MeshoptSimplifier.simplify(Uint32Array.from(welded.index.array),
      welded.attributes.position.array,3,target,tolerance,['ErrorAbsolute']);
    welded.setIndex(Array.from(ix));
    parent.add(new T.Mesh(toCreasedNormals(welded,Math.PI/5),material));
  };
}
export function fixedShoulder(p,joints,{collar,group,carbon,steel,blue,edge,alloy,black}){
  const yaw=source('yaw'),arm=source('link');
  const base=group(p.body,H01_BASE,H01_YAW,0);
  p.yaw.position.copy(base.position);
  p.endPitch.position.x=H01_UPPER;
  p.pinion.position.x+=H01_UPPER-.22;
  const drive=group(base,-.120,0,0);
  joints.set(drive,'HCYawDrive');
  const {report}=JSON.parse(readFileSync(join(process.argv[3]??'build/h01-native-6294','yaw.json'),'utf8'));
  const origin=name=>new T.Vector3().fromArray(report.find(x=>x.name===name).xf,9);
  const axis=origin('yaw轴承-1'),motor=origin('dm_4340P-1');
  const v=motor.clone().sub(axis);v.z=0;
  if(Math.abs(v.length()-.12)>1e-6)throw Error('Yaw spacing');
  v.normalize();
  const frame=new T.Matrix4().set(-v.x,-v.y,0,0, 0,0,1,0, -v.y,v.x,0,0, 0,0,0,1)
    .multiply(new T.Matrix4().makeTranslation(-axis.x,-axis.y,-axis.z-.001));
  for(const [name,mat] of [['yaw轴承外圈法兰',steel],['yaw轴系承载板',carbon],
    ['yaw电机固定机加件',edge],['yaw电机张紧套',blue],['dm_4340P',black],
    ['yaw滑环承载板',carbon]])yaw(name+'-1',base,mat,frame);
  yaw('yaw电机承载板-1',base,carbon,new T.Matrix4().makeTranslation(0,-.0003,0).multiply(frame));
  // Separate seated races and through-bore slip ring in the display mesh.
  yaw('yaw轴承-1',base,steel,frame);
  collar(base,edge,-.06495,.0595,.0405,.0737,'y');
  collar(p.yaw,blue,-.0425,.0245,.0233,.117,'y');
  collar(p.yaw,black,-.064,.039,.0245,.072,'y');
  for(let i=1;i<=4;i++)yaw('M3铜柱85mm-'+i,base,steel,frame);
  for(const [name,mat] of [['yaw轴承内圈下法兰-1',steel],['yaw链轮下挡圈-1',edge],
    ['主动链轮-2',blue]])yaw(name,p.yaw,mat,frame);
  for(const [name,mat] of [['从动链轮-1',blue],['yaw主动轮挡圈-1',steel]])
    yaw(name,drive,mat,new T.Matrix4().makeTranslation(.120,0,0).multiply(frame));
  // Preserve the 8 mm arm retainer once. Motor side is negative Z.
  const root=new T.Matrix4().set(0,0,1,0, 0,1,0,.105, -1,0,0,-.050, 0,0,0,1);
  for(const [name,mat] of [['同步带轮上挡圈',steel],['link1底板v1201',blue],['link1底板pt21201',carbon],
    ['pitch1侧板 过弹侧v1201',carbon],['pitch1轴承外圈 过弹v1201',steel],['pitch过弹轴承v1201',edge],
    ['pitch1电机侧 1件',carbon],['pitch1主支撑 part2 1110v1201',steel],['大pitch轴承1110v1201',edge],
    ['达妙8009P_RAU50051201',black],['8009支架',steel],['8009支架 连接',edge],['1125弯弹管v1201',blue]])
    arm(name+'-1',p.yaw,mat,root);
  const link=new T.Matrix4().makeRotationZ(-Math.atan2(.28862,.08183))
    .multiply(new T.Matrix4().makeTranslation(0,-.105,0)).multiply(root);
  for(const [name,mat] of [['大臂板电机侧v1201-1',carbon],['大臂板电机侧v1201-2',carbon],
    ['pitch1转接法兰v1201-2',steel],['输出轴法兰1201-1',alloy],['pitch1轴承内圈 电机侧1201-2',edge],
    ['pitch轴承内圈 过弹1v1201-1',edge],['pitch轴承内圈 过弹2v1201-1',steel]])arm(name,p.j1,mat,link);
}

// Subset of 底盘2.3.SLDASM in extraction order. Mirror the single saved
// suspension and armor carrier across the chassis centre plane.
export function frameDetails(frame,groups,{carbon,edge,steel,blue,black}){
  const part=source('frame'),arm=source('link');
  // Link CAD datum to the centre of the output face. Keep the can on the
  // fixed chassis and the coupler on the crank, in the existing GLB batches.
  for(const [i,{Drive}] of groups.entries()){
    const sign=i?1:-1;
    const mount=new T.Matrix4().set(0,0,1,Drive.position.x,
      0,1,0,Drive.position.y, -sign,0,0,sign*(.16698+.026), 0,0,0,1);
    arm('达妙8009P_RAU50051201-1',frame,black,mount,true);
  }
  const {report}=JSON.parse(readFileSync(join(process.argv[3]??'build/h01-native-6294','frame.json'),'utf8'));
  const map=new T.Matrix4().set(0,0,1,-.178725217205,0,1,0,.12647455,-1,0,0,0,0,0,0,1);
  const links=['Thigh','Drive','Shank','Thigh','Thigh','Thigh','Shank','Shank'];
  if(report.length!==49||report[41].name.split('/').pop()!=='四连杆大腿20114-1')throw Error('frame manifest');
  report.forEach(({name},i)=>{
    const mat=[0,1,2,10,13,20,26,28,30,31,34,38,39,43].includes(i)?carbon:
      [24,29,32,33,36,40,44,46,47].includes(i)?steel:[42,45,48].includes(i)?blue:i===21?black:edge;
    const mirror=(i>=9&&i<=23)||i===27||i>=41||[4,6,7,8,25].includes(i);
    for(const side of mirror?[1,-1]:[1]){
      const node=i>=41?groups[side>0?1:0][links[i-41]]:frame;
      const xf=new T.Matrix4().makeScale(1,1,side).multiply(map);
      if(node!==frame)xf.premultiply(new T.Matrix4().makeTranslation(-node.position.x,-node.position.y,0));
      part(name,node,mat,xf);
    }
  });
}
