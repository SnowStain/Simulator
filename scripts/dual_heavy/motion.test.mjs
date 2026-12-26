import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import * as T from 'three';
import {GLTFLoader} from 'three/examples/jsm/loaders/GLTFLoader.js';
import {clips,spec,upper,fore,tool,V,name,sides,axis,steering} from './motion.mjs';

const bytes=readFileSync(new URL('../../build/dual-heavy/robot-heavy-dual.glb',import.meta.url));
const {scene,animations}=await new GLTFLoader().parseAsync(bytes.buffer.slice(bytes.byteOffset,bytes.byteOffset+bytes.length),'');
const get=n=>{const node=scene.getObjectByName(n);assert.ok(node,n);return node};
const pos=n=>get(n).getWorldPosition(V());
const near=(x,y,tol=1e-6)=>assert.ok(Math.abs(x-y)<tol,'actual '+x+' vs '+y);
function sweep(i,check){
  const mixer=new T.AnimationMixer(scene);
  const action=mixer.clipAction(animations[i]);action.setLoop(T.LoopOnce,1);action.clampWhenFinished=true;action.play();
  for(let k=0;k<=clips[i].seconds*120;k++){
    const t=k/120;mixer.setTime(t);scene.updateMatrixWorld(true);
    check(t);
  }
  action.stop();
}
test('six independently seekable clips and fourteen revolute joints in the GLB',()=>{
  assert.equal(get('华农26双臂魔改').userData.displayName,'华农26双臂魔改');
  assert.deepEqual(animations.map(a=>a.name),clips.map(c=>c.name));
  near(animations[3].duration,spec.launcher_install_s);
  for(const s of sides)axis.forEach((a,k)=>{
    const j=get(name(s)+'J'+(k+1));assert.deepEqual(j.userData.axis,a.toArray());
    if(k)assert.equal(j.parent.name,name(s)+'J'+k);
  });
  for(const [i,clip] of animations.entries()){
    const prev=new Map();
    sweep(i,()=>{
      for(const s of sides){
        const prefix=name(s),j=k=>pos(prefix+'J'+k);
        near(j(1).distanceTo(j(4)),upper);near(j(4).distanceTo(j(5)),fore);
        near(j(5).distanceTo(pos(prefix+'TCP')),tool);
        for(let k=1;k<=7;k++){
          const node=get(prefix+'J'+k),q=node.quaternion;
          near(q.length(),1);
          if(prev.has(node))assert.ok(prev.get(node).angleTo(q)<.055,clip.name+' '+node.name);
          prev.set(node,q.clone());
        }
      }
      assert.equal(get('Station').scale.x,i===3?1:0);
      assert.equal(get('ChestModule').scale.x,i===3?1:0);
      assert.equal(get('LeftUnit').scale.x,i===2?1:0);
      assert.equal(get('Level4Station').scale.x,i===5?1:0);
    });
  }
});
test('folding, opening order, and symmetric horizontal span',()=>{
  let low;
  sweep(0,t=>{
    if(t===0)low=pos('Chest').y;
    if(t<=.6)near(pos('Chest').y,low);
    if(t===.4)assert.ok(pos('RightTCP').z-pos('LeftTCP').z>.95);
    if(t===2)assert.ok(pos('Chest').y>low+.2);
  });
  sweep(1,t=>{
    if(t<1.2)return;
    const r=pos('RightTCP'),l=pos('LeftTCP'),c=pos('Chest');
    near(r.y,c.y);near(l.y,c.y);near(r.x,c.x);near(l.x,c.x);near(r.z,-l.z);
  });
});
test('carry one module at two handles, seat it before release and keep it on the chest',()=>{
  let miss=0,seatGap=0,finalShift=0,initial;
  sweep(3,t=>{
    const origin=pos('ChestModule');
    if(t>=3.85){
      if(!initial)initial=origin;
      seatGap=Math.max(seatGap,origin.distanceTo(pos('ChestSeat')));
      finalShift=Math.max(finalShift,origin.distanceTo(initial));
    }
    for(const s of sides){
      const n=name(s),grip=pos(n+'Handle'),hand=pos(n+'TCP');
      if(t>=1.6&&t<=4.15){
        miss=Math.max(miss,hand.distanceTo(grip));
        near(get(n+'Pad0').position.z,.008);near(get(n+'Pad1').position.z,-.008);
        const normal=V(0,0,1).transformDirection(get(n+'TCP').matrixWorld);
        near(normal.x,s,1e-5);
      }
      if(t>=5.14)assert.ok(hand.distanceTo(grip)>.07);
    }
  });
  console.log('Max handle gap (mm)',miss*1000,'max seat gap (mm)',seatGap*1000);
  assert.ok(miss<.0001&&seatGap<.000001&&finalShift>.01);
});
test('two independent energy units follow their respective hands until seated',()=>{
  const parked=[];
  let miss=0;
  sweep(2,t=>{
    for(const [i,s] of sides.entries()){
      const n=name(s),p=pos(n+'Unit');
      if(t<=3.04)miss=Math.max(miss,p.distanceTo(pos(n+'TCP')));
      if(t===3)parked[i]=p;
      if(t>3)near(parked[i].distanceTo(p),0);
      if(t>3.59)assert.ok(p.distanceTo(pos(n+'TCP'))>.037);
    }
  });
  console.log('Max unit gap (mm)',miss*1000);
  assert.ok(miss<.00025);
});
test('swerve bearings turn first and wheels roll tangentially at the configured radius',()=>{
  for(const [vx,vz,w] of [[1,0,0],[0,1,0],[0,0,1],[.18,.43,-1.3]]){
    for(let j=0;j<4;j++){
      const {x,z}=get('SteerModule_'+j).position;
      const {yaw,speed}=steering(x,z,vx,vz,w);
      near(Math.cos(yaw)*speed*spec.wheel_radius_m,vx+z*w);
      near(-Math.sin(yaw)*speed*spec.wheel_radius_m,vz-x*w);
    }
  }
  sweep(4,t=>{
    for(let j=0;j<4;j++){
      const a=get('SteerModule_'+j),b=get('Wheel_'+j);
      near(pos(a.name).y,spec.wheel_radius_m);
      if(t<=.65)near(b.quaternion.w,1);
      if(t>=.65&&t<=4.15){
        const dir=V(1,0,0).applyQuaternion(a.quaternion);
        near(dir.dot(a.position),0);
      }
    }
  });
});

test('level 4 drives two hollow units on separate pins with a staggered release',()=>{
  let peak=0;
  sweep(5,t=>{
    if(t===0){
      const tips=sides.map(s=>get(name(s)+'CoreHead').localToWorld(V(.169,-.208,0)));
      near(tips[0].distanceTo(tips[1]),.35);
    }
    for(const s of sides){
      const n=name(s),u=get(n+'CoreUnit'),point=u.localToWorld(V(.075,0,0));
      const dist=pos(n+'TCP').distanceTo(point);
      if(t<6.15)peak=Math.max(peak,dist);
      if(t>=2.6)near(u.position.x,.069);
      if(t>=3.95)near(get(n+'CoreLift').position.y,-.108);
      if(t>=4.95)near(get(n+'CoreP').rotation.z,Math.PI/2);
      if(t>=5.36)near(get(n+'CoreQ').rotation.x,(s<0?-25:-5)*Math.PI/180);
      if(t>=5.76)assert.equal(get(n+'CoreAngleIndicators').userData.segmentEnds.length,37);
      if(t>=6.52&&t<=6.54){
        if(s<0)assert.ok(dist>.007);
        else near(dist,0);
      }
      if(t>=7.4)near(dist,.069);
    }
  });
  console.log('Max dual-core gap (mm)',peak*1000);
  assert.ok(peak<.0002);
});
