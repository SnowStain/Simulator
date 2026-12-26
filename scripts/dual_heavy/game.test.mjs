import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,writeFileSync,unlinkSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {build} from 'esbuild';
import {GLTFLoader} from 'three/examples/jsm/loaders/GLTFLoader.js';
import {Color} from 'three';
import {V,name,sides,upper,fore,coreFrame,exchange,timing,datum,demoPose} from './motion.mjs';

const bundle=await build({stdin:{resolveDir:fileURLToPath(new URL('../../frontend/src/',import.meta.url)),contents:[
  "export {bindDualHeavy} from './dualHeavy'",
  "export {finishRobot} from './robotFinish'",
  "export {batchRigidMeshes} from './rigidMeshes'",
  "export {chassisLighting,cloneForTeam} from './teamMaterials'",
  "export {pairedStep,coreInput,pairDeadlines} from './pilotHud'",
  "export {coreGeometry} from './techCoreGeometry'"
].join('\n')},external:['three','three/*'],bundle:true,write:false,platform:'node',format:'esm'});
const moduleFile=new URL('./.dual-check-'+process.pid+'.mjs',import.meta.url);
writeFileSync(moduleFile,bundle.outputFiles[0].contents);
const api=await import(moduleFile.href).finally(()=>unlinkSync(moduleFile));
const {bindDualHeavy,finishRobot,batchRigidMeshes,cloneForTeam,chassisLighting,coreInput,pairedStep,pairDeadlines,coreGeometry}=api;
const asset='/assets/robot-heavy-dual.glb';
const bytes=readFileSync(new URL('../../frontend/public'+asset,import.meta.url));
const {scene,animations}=await new GLTFLoader().parseAsync(bytes.buffer.slice(bytes.byteOffset,bytes.byteOffset+bytes.length),'');
const model=finishRobot(scene,asset,batchRigidMeshes);
const near=(x,y)=>assert.ok(Math.abs(x-y)<1e-6,x+' != '+y);

test('live chassis retains its joints, two handle frames, four team lamps and power state after batching',()=>{
  assert.equal(animations.length,0);
  assert.equal(model.getObjectByName('Level4Station'),undefined);
  for(const team of ['red','blue']){
    const robot=cloneForTeam(model,team),rig=bindDualHeavy(robot),lights=chassisLighting(robot);
    const pos=n=>robot.getObjectByName(n).getWorldPosition(V());
    const tick=(r,t,yaw=0,pitch=0)=>rig.live({time:t,arena:{width:28,height:15}},null,r,r,1,yaw,pitch,false);
    const r={team,alive:true,carried_units:0};
    tick(r,0);
    assert.ok(!rig.module.visible&&rig.arms.every(a=>!a.unit.visible));
    assert.ok(pos('Chest').y<.45);
    for(const a of rig.arms){
      const n=name(a.s);
      near(pos(n+'J1').distanceTo(pos(n+'J4')),upper);
      near(pos(n+'J4').distanceTo(pos(n+'J5')),fore);
    }
    for(const t of [1.6,2.55,3.85,4.15]){
      tick({...r,launcher:'installing',launcher_progress:t/6},t);
      assert.ok(rig.module.visible);
      for(const s of sides)near(pos(name(s)+'TCP').distanceTo(pos(name(s)+'Handle')),0);
    }
    tick({...r,launcher:'installed'},6,.3,.14);
    near(pos('ChestModule').distanceTo(pos('ChestSeat')),0);
    near(rig.module.rotation.z,.14);
    near(rig.waist.rotation.y,.3);
    const halo=robot.getObjectByName('DualGlow').material.uniforms;
    const lamps=robot.getObjectsByProperty('name','SideArmorLamps');
    assert.equal(lamps.length,4);
    for(const alive of [true,false,true]){
      tick({...r,alive},7);
      lights.power(alive);
      assert.equal(halo.energy.value>0,alive);
      for(const lamp of lamps){
        assert.ok(lamp.material.emissive.equals(new Color(team==='red'?'#ff2015':'#005aff')));
        assert.equal(lamp.material.emissiveIntensity>0,alive);
      }
    }
  }
});
test('four distinct slots travel folded, including playback, yaw and fitted or idle states',()=>{
  for(const team of ['red','blue']){
    const bot=cloneForTeam(model,team),rig=bindDualHeavy(bot);
    const pos=n=>bot.getObjectByName(n).getWorldPosition(V());
    const wheels=[0,1,2,3].map(i=>pos('Wheel_'+i));
    const frame={time:30,arena:{width:28,height:15},teams:{[team]:{resource_units:[]}}};
    const r={team,alive:true,vx:1,vy:0,arm_mode:'stow',carried_units:2,
      dual_cargo:{bays:[1,2],hands:[3,4],extension:0}};
    const stow=()=>near(bot.getObjectByName('SpinePitch').rotation.z,80*Math.PI/180);
    const inspect=()=>{
      const centres=[];
      for(const a of rig.arms){
        assert.ok(a.unit.visible&&a.parked.visible);
        const centre=obj=>obj.getObjectByName('HeavyEnergyUnit').localToWorld(V(.075,0,0));
        near(centre(a.unit).distanceTo(a.tcp.getWorldPosition(V())),0);
        near(centre(a.parked).distanceTo(V(.19,.431,a.s*.108)),0);
        centres.push(centre(a.unit),centre(a.parked));
        const side=name(a.s);
        near(pos(side+'J1').distanceTo(pos(side+'J4')),upper);
        near(pos(side+'J4').distanceTo(pos(side+'J5')),fore);
      }
      wheels.forEach((v,i)=>near(pos('Wheel_'+i).distanceTo(v),0));
      return centres;
    };
    for(const launcher of ['locked','unlocked','fitted','installed']){
      const travelling={...r,launcher};
      rig.live(frame,null,travelling,travelling,1,.3,.04,false);
      stow();
      const centres=inspect();
      for(let i=0;i<4;i++)for(const other of centres.slice(i+1))assert.ok(centres[i].distanceTo(other)>.095);
    }
    const reach={...r,arm_mode:'assembly',last_raw_zones:[team+'_assembly'],arm_tip:[14.53,7.02,.86],
      arm2_tip:[14.45,7.92,.64],dual_cargo:{...r.dual_cargo,extension:1}};
    const work={...frame,assemblies:{[team]:{difficulty:4,stage:'moving',second:{}}}};
    for(const alpha of [0,.25,.5,.75,1,.5,0,1]){
      rig.live(work,frame,reach,r,alpha,0,0,false);
      inspect();
      const angle=bot.getObjectByName('SpinePitch').rotation.z;
      assert.ok(angle>=-Math.PI/6-1e-7);
      if(alpha===1)assert.ok(angle<0);
    }
    rig.live(frame,work,r,reach,1,0,0,false);
    stow();inspect();
  }
});

test('live left and right grippers follow their respective inclined sockets after a team switch',()=>{
  for(const team of ['red','blue']){
    const bot=cloneForTeam(model,team),rig=bindDualHeavy(bot);
    const other=team==='red'?'blue':'red';
    const robot={team,alive:true,carried_units:0,last_raw_zones:[team+'_assembly']};
    const fixtures=[-1,1].map(s=>{
      const g=coreGeometry(),{center,rot}=coreFrame(s);
      g.head.position.copy(center);g.head.quaternion.copy(rot);
      return g;
    });
    const seats={[team]:fixtures[0].unit,[other]:fixtures[1].unit};
    for(const time of [1,2.6,3.3,4.1,4.93,5.5,5.76]){
      const progress=fixtures.map((g,i)=>{
        const {core}=exchange(time,i===0?-1:1);
        g.slide.position.y=core.slide;g.q.rotation.x=core.q;g.p.rotation.z=core.p;
        g.unit.position.x=core.depth;
        return {inserted:.169-core.depth};
      });
      const state={...progress[0],difficulty:4,stage:'inserting',second:progress[1]};
      rig.live({time,assemblies:{[team]:state}},null,robot,robot,1,0,0,false,seats);
      for(const arm of rig.arms){
        const expected=seats[arm.s<0?team:other].localToWorld(V(.075,0,0));
        near(arm.tcp.getWorldPosition(V()).distanceTo(expected),0);
        assert.equal(arm.unit.visible,false);
      }
    }
    fixtures.forEach(g=>g.dispose());
  }
});
test('paired Q commands use two angles and the finished side waits for explicit step 6',()=>{
  const robot={team:'red',alive:true,arm_count:2,last_raw_zones:['red_assembly']};
  const travel=()=>({inserted:.1,lifted:.1,flipped:90,step_times:[188.2,194.8,null,null,null]});
  const state={...travel(),stage:'inserting',attempt:3,difficulty:4,ready_at:186,retry_at:0,second:travel(),
    cores:timing.targets.map((target_rotation,core)=>({core,operation:'rotating',target_rotation,rotation:0,confirmed:false}))};
  const send=step=>coreInput(state,robot,200,0,{core:0,attempt:3,paired:true,step});
  assert.equal(pairedStep(state,robot),5);
  assert.deepEqual(send(5),{assembly_core:2,assembly_rotate:-25,assembly_rotate2:-5});
  state.second.step_times[3]=198;
  state.cores[1].operation='complete';
  assert.equal(pairedStep(state,robot),null);
  assert.deepEqual(send(5),{assembly_core:0,assembly_rotate:-25});
  assert.deepEqual(pairDeadlines(state,0,200),[{step:5,left:3}]);
  state.step_times[3]=200;
  state.cores[0].operation='complete';
  assert.equal(pairedStep(state,robot),6);
  assert.deepEqual(send(5),{});
  assert.equal(coreInput(state,robot,200,0,null).assembly_confirm,undefined);
  assert.deepEqual(send(6),{assembly_core:2,assembly_confirm:true});
  state.retry_at=201;
  assert.equal(send(6).assembly_confirm,undefined);
});
test('demo uses permitted E coordinates, inclined face normals, paired deadlines and a clear base plane',()=>{
  const [x,y,z,theta,phi,alpha]=demoPose;
  assert.ok(x>=-.1&&x<=0&&y>=.1&&y<=.3&&z>=.5&&z<=.7);
  assert.ok(Math.abs(theta)<=90&&phi>=0&&phi<90&&Math.abs(alpha)<=45);
  const a=coreFrame(1).entry,b=coreFrame(-1).entry;
  near(a.x,b.x);near(a.y,b.y);near(a.z-b.z,.35);
  assert.equal(timing.limit,45);assert.equal(timing.window,5);
  assert.ok(timing.hold>=.3&&timing.hold<=.5);
  for(const step of [2,3,5,6]){
    const [l,r]=timing.done.map(times=>times[step-2]);
    assert.ok(Math.abs(l-r)<=timing.window&&Math.max(l,r)<timing.limit);
  }
  for(const s of sides){
    const {rot,center}=coreFrame(s);
    const normal=V(1,0,0).applyQuaternion(rot);
    near(normal.y,Math.cos(phi*Math.PI/180));
    const rig=coreGeometry();
    rig.unit.visible=false;
    rig.head.position.copy(center);rig.head.quaternion.copy(rot);
    let clearance=Infinity;
    const vertex=V();
    for(const t of [0,...timing.done.flat()]){
      const {core}=exchange(t,s);
      rig.slide.position.y=core.slide;rig.q.rotation.x=core.q;rig.p.rotation.z=core.p;
      rig.head.updateMatrixWorld(true);
      rig.head.traverseVisible(o=>{
        if(!o.isMesh)return;
        const points=o.geometry.getAttribute('position');
        for(let i=0;i<points.count;i++){
          vertex.fromBufferAttribute(points,i).applyMatrix4(o.matrixWorld);
          clearance=Math.min(clearance,vertex.x-datum.x,s*vertex.z);
        }
      });
    }
    assert.ok(clearance>=0,'clearance '+clearance);
    rig.dispose();
  }
});
