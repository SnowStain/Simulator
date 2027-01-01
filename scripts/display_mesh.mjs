import {randomInt} from 'node:crypto';
import {H01_BAY} from '../frontend/src/heavyFeed.ts';
// Bake the display geometry once. Do not ship the knots, pristine buffers
// or a runtime inverse. Retain the game rig and the standard accessories.
export function displayMesh(bytes,id){
  const src=Buffer.from(bytes),end=20+src.readUInt32LE(12);
  const doc=JSON.parse(src.toString('utf8',20,end)),bin=src.subarray(end+8);
  if(doc.buffers.length!==1||doc.asset.generator==='ARTINX display'||
     doc.buffers[0].byteLength!==bin.length||doc.animations||doc.skins)throw Error('Unexpected rig');
  const heavy=id===2711;
  if(heavy?doc.nodes[0].name!=='HeavyConcept':id!==2773||doc.nodes[1].extras.rm27!=='A234')throw Error('Rig mismatch');
  doc.asset.generator='ARTINX display';
  delete doc.nodes[0].extras.source;
  const parents=new Map(),seen=new Set(),fields=new Map(),stats=[];
  for(const node of doc.nodes)for(const child of node.children??[])parents.set(child,node.name);
  // Random, strictly ordered stations. Separate profiles per axis and
  // assembly retain symmetry and keep nearby faces on the same surface.
  function profile(step){
    const points=[0];
    for(let i=1;i<=96;i++)points.push(step*(i+randomInt(-280,281)/1000));
    return v=>{
      const t=Math.abs(v)/step,k=Math.floor(t);
      if(k>=96)throw Error('Unexpected bounds');
      return Math.sign(v)*(points[k]+(points[k+1]-points[k])*(t-k));
    };
  }
  // One axial profile across both halves of the joint keeps bearing
  // shoulders seated. Offset is zero at the deck and link root.
  const datum=heavy?doc.nodes.find(n=>n.name==='HCYaw').translation[1]:0;
  const axial=[[-.11,0],[-.087,.004],[-.06,-.003],[-.043,.001],[-.028,-.001],
    [-.017,0],[-.01,.001],[-.002,-.0004],[.004,0],[.015,0],[.024,.001],[.035,0]];
  function shift(y){
    for(let j=1;j<axial.length;j++){
      const [a,u]=axial[j-1],[b,v]=axial[j];
      if(y>=a&&y<=b)return u+(v-u)*(y-a)/(b-a);
    }
    return 0;
  }
  for(const [i,node] of doc.nodes.entries()){
    if(node.mesh===undefined||node.name==='HCRollPlate')continue;
    const group=parents.get(i);
    // fitWheels already seats each public roller mesh at its own axle
    // height. A second coordinate profile would move the tyre contact.
    if(heavy&&['HCWheel0','HCWheel1','HCWheel2','HCWheel3'].includes(group))continue;
    if(!heavy&&['Turret_Black','GunPitch_Rubber','GunPitch_Black','GunPitch_Steel','VT03Inverted','LightBarMain','GunPitch_Lens','GunPitch_Optic'].includes(node.name))continue;
    if(heavy?['HCFeedDisk','HCFeedTray','HCConnector','VT03','HCCameraDeck','HCCameraServo','HCCameraFollower','HCLock0','HCLock1','HCLock2','HCPinion','HCSpin0','HCSpin1','HCSpin2','HCRound','MuzzleSpeedModule','HCSideGrip','HCJaw0','HCJaw1'].includes(group):
        !['Chassis','Turret','GunPitch','FoldArm','SmallYaw'].includes(group))continue;
    if(!fields.has(group)){
      const step=group==='Chassis'?.029:heavy?.012:.022;
      fields.set(group,[profile(step),profile(step*.89),profile(step*1.13)]);
    }
    const field=fields.get(group);
    for(const {attributes,targets} of doc.meshes[node.mesh].primitives){
      if(targets)throw Error('Morph data');
      const a=doc.accessors[attributes.POSITION],b=doc.bufferViews[a.bufferView];
      if(seen.has(a))continue;
      seen.add(a);
      if(a.componentType!==5126||a.type!=='VEC3'||a.sparse||(b.byteStride??12)!==12)throw Error('Position layout');
      const offset=(b.byteOffset??0)+(a.byteOffset??0);
      a.min=[Infinity,Infinity,Infinity];a.max=[-Infinity,-Infinity,-Infinity];
      for(let k=0;k<a.count;k++){
        const at=offset+12*k;
        const p=[0,4,8].map(d=>bin.readFloatLE(at+d));
        let weight=1;
        if(heavy){
          const [x,y,z]=p;
          // Preserve the projectile passage, rotating fits and tool seats.
          if(group==='HCLauncher')weight=x>.042&&x<.146?0:.10;
          if(group==='HCYaw')weight=y<.035?0:.12;
          if(group==='HCMount')weight=y>.243&&y<.274&&Math.abs(z)>.06?.55:0;
          if(group==='HCYawDrive')weight=0;
          if(group==='HCRootPitch')weight=z<-.074||x>.215||x<.065?0:.55;
          if(group==='HCEndPitch')weight=z<-.085?0:.15;
          if(group==='HCForearm')weight=x>=.0383?0:.18;
          if(group==='HCInputRoll'&&x<.016)weight=0;
          if(group==='Chassis'&&Math.abs(z)<.135&&x<.09)weight=0;
          // Keep the front electrical tray flush with its sill and sockets.
          if(group==='Chassis'&&x>=.09&&x<=.25&&Math.abs(z)<.135&&y<.237)weight=0;
          if(group==='Chassis'&&y>.245)weight*=.14;
          // Keep the seats concentric with the runtime energy-unit bores.
          if(group==='Chassis'&&y>=H01_BAY.y-.013&&Math.hypot(x-H01_BAY.x,Math.abs(z)-H01_BAY.z)<.053)weight=0;
        }
        let d2=0;
        for(let axis=0;axis<3;axis++){
          const v=p[axis];let u=weight===0?v:Math.round((v+weight*(field[axis](v)-v))*5000)/5000;
          if(heavy&&axis===1&&['HCYaw','HCMount','HCYawDrive'].includes(group))
            u+=shift(group==='HCMount'?v-datum:v);
          bin.writeFloatLE(u,at+4*axis);
          const r=bin.readFloatLE(at+4*axis);
          a.min[axis]=Math.min(a.min[axis],r);a.max[axis]=Math.max(a.max[axis],r);
          d2+=(v-r)**2;
        }
        stats.push(1000*Math.sqrt(d2));
      }
    }
  }
  stats.sort((a,b)=>a-b);
  console.log(id,stats.length,'vertices, mm p50 p90 max',...[.5,.9,1].map(f=>stats[Math.floor((stats.length-1)*f)].toFixed(2)));
  const json=Buffer.from(JSON.stringify(doc)),len=(json.length+3)&~3;
  const header=Buffer.alloc(28+len,32);src.copy(header,0,0,20);
  header.writeUInt32LE(header.length+bin.length,8);header.writeUInt32LE(len,12);
  json.copy(header,20);src.copy(header,20+len,end,end+8);
  return Buffer.concat([header,bin]);
}
