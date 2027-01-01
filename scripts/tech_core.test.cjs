const test=require('node:test'),assert=require('node:assert/strict');
const path=require('node:path'),fs=require('node:fs'),ts=require('typescript'),vm=require('node:vm');
const THREE=require('three');
const {maps:{rmuc2027:court}}=require('../config/rules.json');
const modules={three:THREE};
for(const name of ['teamMaterials','terrain','lightStrips','techCoreGeometry','techCore']){
  const source=fs.readFileSync(path.join(__dirname,'../frontend/src/'+name+'.ts'),'utf8');
  const out=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}});
  const context={exports:{},require:key=>modules[key]};
  vm.runInNewContext(out.outputText,context);
  modules['./'+name]=context.exports;
}
const {createTechCore}=modules['./techCore'];
function checkTeam(attr,index,owner){
  const color=new THREE.Color(modules['./teamMaterials'].LED_COLORS[owner]);
  near(attr.getX(index),color.r);near(attr.getY(index),color.g);near(attr.getZ(index),color.b);
}
const v=(x,y,z)=>new THREE.Vector3(x,y,z);
const near=(a,b)=>assert.ok(Math.abs(a-b)<1e-7,a+' != '+b);
const pose=[-.04,.19,.63,25,45,-44],home=court.assembly_frames.red.initial_pose;
const rest={attempt:0,difficulty:0,stage:'idle',current_pose:home,pose:home,core_units:0,inserted:0,rotation:0,target_rotation:0,repeat_cooldown_s:0};
const state=(red,time=30,blue=rest)=>({court,time,assemblies:{red:{...rest,...red},blue}});
const ready={stage:'inserting',attempt:1,difficulty:3,pose,current_pose:pose,target_rotation:-70};
const local=(rig,obj,x=0)=>rig.head.worldToLocal(obj.localToWorld(v(x,0,0)));
const full={...ready,inserted:.1,lifted:.1,flipped:90,core_units:1};
test('Initial pin E matches both assembly frames and the MARK spans 80 mm',()=>{
  for(const team of ['red','blue']){
    const rig=createTechCore(team);
    rig.update(state(rest),null,1);
    const {origin:[ox,oy],x_axis:[xx,xy],y_axis:[yx,yy],z0_m}=court.assembly_frames[team];
    const E=rig.unit.getWorldPosition(v());
    near(E.x,ox-.2*xx+.2*yx-court.width/2);
    near(E.z,oy-.2*xy+.2*yy-court.height/2);
    near(E.y,Math.min(oy,court.height-oy)*Math.tan(court.floor_slope_deg*Math.PI/180)+z0_m+.8);
    const b=rig.mark.geometry;b.computeBoundingBox();
    near(b.boundingBox.getSize(v()).y,.08);near(b.boundingBox.getSize(v()).z,.08);
    assert.equal(rig.unit.visible,false);assert.equal(rig.lamps.ends.length,37);
    rig.dispose();
  }
});
test('100 mm along the pin, 100 mm lift, +90° around P and ±90° around eccentric Q',()=>{
  const rig=createTechCore('red');
  for(const [inserted,lifted,flipped,rotation] of [[.05,0,0,0],[.1,.1,0,0],[.1,.1,45,0],[.1,.1,90,0],[.1,.1,90,-90],[.1,.1,90,90]]){
    const f=state({...full,inserted,lifted,flipped,rotation});
    rig.update(f,null,1);
    const p=flipped*Math.PI/180,q=rotation*Math.PI/180;
    for(const x of [0,.075,.15]){
      const point=local(rig,rig.unit,x),u=.169-inserted+x,h=lifted-.208;
      const lever=Math.sin(p)*u+Math.cos(p)*h-.015;
      near(point.x,Math.cos(p)*u-Math.sin(p)*h);
      near(point.y,.015+Math.cos(q)*lever);near(point.z,Math.sin(q)*lever);
    }
    if(flipped===90&&rotation===0)near(local(rig,rig.unit).y-rig.q.position.y,.054);
  }
  rig.dispose();
});
test('Pausing, seeking, handoff and replay interpolation use frame data without advancing the mechanism',()=>{
  const rig=createTechCore('red');
  const a=state({...ready,inserted:0}),b=state({...ready,inserted:.1,core_units:1},30.05);
  rig.update(a,null,1);assert.equal(rig.unit.visible,false);
  rig.update(b,a,.5);near(rig.unit.position.x,.119);assert.equal(rig.unit.visible,true);
  const before=rig.unit.getWorldPosition(v());
  rig.update(b,a,.5);near(rig.unit.getWorldPosition(v()).distanceTo(before),0);
  rig.update(state({...full,stage:'complete',core_units:0,current_pose:home}),b,1);
  assert.equal(rig.unit.visible,false);near(rig.p.rotation.z,0);near(rig.slide.position.y,-.208);
  rig.update(state({...full,stage:'failed',inserted:0,core_units:0}),b,1);assert.equal(rig.unit.visible,false);
  rig.update(a,null,1);near(rig.unit.position.x,.169);
  rig.dispose();
});
test('Both sides honor 400 mm player spacing and fall back to 350 mm for older replays',()=>{
  const rigs=['red','blue'].map(owner=>createTechCore(owner));
  const entry=r=>r.head.localToWorld(v(.169,-.208,0));
  for(const owner of ['red','blue']){
    const other=owner==='red'?'blue':'red';
    const [x,y]=court.assembly_frames[owner].y_axis;
    for(const spacing of [.4,undefined,.4]){
      const a={...ready,difficulty:4,core_spacing_m:spacing,second:{inserted:0,rotation:0}};
      const frame={court,time:30,assemblies:{[owner]:a,[other]:rest}};
      for(const rig of rigs)rig.update(frame,null,1);
      const [home,away]=owner==='red'?rigs:[rigs[1],rigs[0]];
      const d=spacing??.35;
      near(entry(away).sub(entry(home)).distanceTo(v(-d*x,0,-d*y)),0);
    }
  }
  for(const rig of rigs)rig.dispose();
});
test('Level four moves the two physical heads to E and E minus 350 mm, with independent ownership and recovery',()=>{
  const rigs=['red','blue'].map(team=>createTechCore(team));
  const second={inserted:.1,lifted:.1,flipped:90,rotation:35,target_rotation:60};
  const red={...ready,difficulty:4,core_units:1,second};
  const apply=frame=>rigs.forEach(r=>r.update(frame,null,1));
  apply(state(red));
  const [a,b]=rigs;
  const [x,y]=court.assembly_frames.red.y_axis;
  // Different outward directions move the shell centres. The reference
  // distance is between the free pin ends E before lift and insertion.
  const entry=r=>r.head.localToWorld(v(.169,-.208,0));
  near(entry(b).sub(entry(a)).distanceTo(v(-.35*x,0,-.35*y)),0);
  const lateral=r=>v(1,0,0).applyQuaternion(r.head.quaternion).dot(v(x,0,y));
  assert.ok(lateral(a)<0&&lateral(b)>0);near(lateral(a),-lateral(b));
  assert.equal(a.unit.visible,false);assert.equal(b.unit.visible,true);
  near(a.q.rotation.x,0);near(b.q.rotation.x,35*Math.PI/180);
  apply(state({...red,stage:'failed',recover_in_s:2.5}));
  assert.equal(b.unit.visible,true);near(b.p.rotation.z,Math.PI/2);
  apply(state({...red,stage:'failed',core_units:0,second:undefined,current_pose:home}));
  assert.equal(b.unit.visible,false);near(b.p.rotation.z,0);
  for(const r of rigs)r.dispose();
});
test('Player level four points both pins 30 degrees up and 45 degrees inward from either team',()=>{
  const target=[-.042,.2,.5,45,60,0];
  for(const team of ['red','blue']){
    const active={...rest,...ready,difficulty:4,pose:target,current_pose:target,core_spacing_m:.4,second:rest};
    const frame=state(team==='red'?active:rest,30.1,team==='blue'?active:rest);
    const {x_axis:[xx,xz],y_axis:[yx,yz]}=court.assembly_frames[team];
    for(const owner of ['red','blue']){
      const r=createTechCore(owner),side=owner===team?1:-1;
      r.update(frame,null,1);
      const axis=v(1,0,0).applyQuaternion(r.head.quaternion);
      const pin=r.head.localToWorld(v(.169,-.208,0));
      const lateral=v(yx,0,yz);
      const [ox,oz]=court.assembly_frames[team].origin;
      near(pin.sub(v(ox-court.width/2,0,oz-court.height/2)).dot(lateral),side*.2);
      near(axis.y,.5);
      near(Math.atan2(axis.dot(lateral),axis.dot(v(xx,0,xz))),-side*45*Math.PI/180);
      checkTeam(r.lamps.windows.geometry.getAttribute('color'),0,owner);
      checkTeam(r.mark.geometry.getAttribute('color'),0,owner);
      r.dispose();
    }
  }
});
test('The green target requires the step 5 timestamp. Steady and flashing lamps follow table 5-13',()=>{
  const rig=createTechCore('red'),led=rig.lamps.strip.geometry.getAttribute('color');
  const index=rig.lamps.ends[3]; // -70° is the fifth segment from the right.
  const pin=rig.mark.geometry.getAttribute('color'),side=rig.lamps.windows.geometry.getAttribute('color');
  const halo=rig.mark.getObjectByName('CorePinHalos');
  assert.ok(halo.material.depthTest&&!halo.material.depthWrite);
  rig.update(state({...ready,inserted:.1,core_units:1},30.2),null,1);
  assert.ok(pin.getX(0)<.1&&side.getX(0)>.9&&led.getX(0)>.9);
  assert.equal(halo.geometry.instanceCount,0);
  rig.update(state({...full,rotation:-35}),null,1);
  assert.equal(halo.geometry.instanceCount,14);
  const {startPoint,endPoint,across,tint}=halo.geometry.attributes;
  for(let i=0;i<14;i++){
    checkTeam(tint,i,'red');
    const a=v().fromBufferAttribute(startPoint,i),b=v().fromBufferAttribute(endPoint,i);
    const normal=b.sub(a).cross(v().fromBufferAttribute(across,i)).normalize();
    if(i<4)near(normal.dot(a),.01815);
    else{near(normal.x,1);near(a.x,.0698);}
  }
  assert.ok(led.getX(index)>.9&&led.getY(index)<.2);
  rig.update(state({...full,rotation:-66,step_times:[1,2,null,3,null]}),null,1);
  assert.ok(led.getY(index)>.9&&led.getX(index)<.2);
  rig.dispose();
  assert.equal(halo.parent,null);
});
test('Step 5 shows each target and white Q=0 immediately after the flip, including a zero target',()=>{
  const rigs=['red','blue'].map(team=>createTechCore(team));
  const head={...full,rotation:0,difficulty:4,core_units:2,step_times:[1,2,null,null,null]};
  const second={...head,target_rotation:35};
  for(const time of [30.1,30.7])for(const [k,r] of rigs.entries()){
    r.update(state({...head,second},time),null,1);
    const strip=r.lamps.strip.geometry.getAttribute('color');
    const at=degrees=>r.lamps.ends[17+degrees/5];
    assert.ok(strip.getX(at(0))>.9&&strip.getY(at(0))>.9);
    const target=at(k?35:-70);
    checkTeam(strip,target,k?'blue':'red');
    assert.ok(strip.getX(at(10))<.1);
    r.update(state({...head,target_rotation:0,second:{...second,target_rotation:0}},time),null,1);
    checkTeam(strip,at(0),k?'blue':'red');
  }
  rigs.forEach(r=>r.dispose());
});
test('Either first confirmation stays green until joint recovery, then both heads flash at 3 Hz',()=>{
  const rigs=['red','blue'].map(team=>createTechCore(team));
  for(const lead of [0,1]){
    const parts=[-25,35].map((q,i)=>({...full,rotation:q,target_rotation:q,confirmed:i===lead,
      step_times:[1,2,null,3,i===lead?4:null]}));
    const red={...parts[0],difficulty:4,core_units:2,second:parts[1]};
    for(const [k,r] of rigs.entries()){
      const strip=r.lamps.strip.geometry.getAttribute('color'),side=r.lamps.windows.geometry.getAttribute('color');
      const target=r.lamps.ends[17+parts[k].target_rotation/5];
      for(const t of [30.1,30.2,30.6,30.9]){
        r.update(state(red,t),null,1);
        assert.ok(strip.getX(target)<.2&&strip.getY(target)>.9&&strip.getX(0)<.1);
        checkTeam(side,0,k?'blue':'red');checkTeam(r.mark.geometry.getAttribute('color'),0,k?'blue':'red');
      }
      for(let j=0;j<6;j++){
        const dt=(j+.5)/6;
        r.update(state({...red,stage:'complete',confirmed:true,second:{...red.second,confirmed:true},
          repeat_cooldown_s:5-dt},30+dt),null,1);
        assert.equal(strip.getY(target)>.9,j%2===0);
        assert.equal(strip.getX(0)>.9,j%2===0);
        if(j%2===0)checkTeam(side,0,k?'blue':'red');else assert.ok(side.getX(0)<.1&&side.getZ(0)<.1);
      }
    }
  }
  rigs.forEach(r=>r.dispose());
});
test('No elbow branch flip or reach through the face as the normal approaches vertical',()=>{
  const rig=createTechCore('red'),vertical=[-.034,.112,.519,-20.23,1.05,-12.81];
  let last;
  for(let k=0;k<=40;k++){
    const current_pose=home.map((s,i)=>s+Math.sign(vertical[i]-s)*Math.min(Math.abs(vertical[i]-s),k*(i<3?.0125:4.5)));
    rig.update(state({...ready,stage:'moving',current_pose,pose:vertical}),null,1);
    if(last)assert.ok(last.distanceTo(rig.lower.position)<.18);
    last=rig.lower.position.clone();
    near(rig.lower.scale.y,1);near(rig.upper.scale.y,1);
    assert.ok(rig.head.worldToLocal(last.clone()).x<-.10);
  }
  rig.dispose();
});
test('The two STEP spindle datums stay fixed through level four and both shoulders turn at the measured height',()=>{
  for(const [owner,x,z] of [['red',.2998061,-.8259008],['blue',-.2955778,.8301434]]){
    const r=createTechCore(owner);
    const axis=v(x,.8581944,z);
    for(const f of [state(rest),state({...full,difficulty:4,second:full,core_units:2})]){
      r.update(f,null,1);
      near(r.foot.position.distanceTo(axis),0);
      near(r.upper.position.distanceTo(axis.clone().add(v(0,.202,0))),0);
      near(r.lower.scale.y,1);near(r.upper.scale.y,1);
    }
    r.dispose();
  }
});
test('An occupied borrowed socket stays still until recovery, then returns empty without a sudden reset',()=>{
  const r=createTechCore('blue'),idleBlue=state(rest).assemblies.blue;
  const second={inserted:.1,lifted:.1,flipped:90,rotation:35,target_rotation:60};
  const failed={...ready,difficulty:4,started:186,stage:'failed',second,core_units:1};
  const occupied=state(failed,196.2);
  const empty={...failed,second:undefined,core_units:0};
  const cleared=state(empty,196.25);
  const path=f=>pose.map((x,i)=>home[i]+(x-home[i])*f);
  const moving=state({...empty,current_pose:path(.5)},196.5);
  const parked=state({...empty,current_pose:home},197);
  r.update(occupied,null,1);
  const bore=r.unit.getWorldPosition(v());
  assert.equal(r.unit.visible,true);
  r.update(cleared,occupied,1);
  near(r.unit.getWorldPosition(v()).distanceTo(bore),0);
  assert.equal(r.unit.visible,false);
  r.update(moving,cleared,1);near(r.q.rotation.x,0);
  assert.ok(r.p.rotation.z>0&&r.p.rotation.z<Math.PI/2);
  assert.equal(r.unit.visible,false);
  r.update(parked,moving,1);near(r.p.rotation.z,0);near(r.slide.position.y,-.208);
  const light=r.mark.geometry.getAttribute('color');
  assert.ok(light.getZ(0)>light.getX(0));
  r.update(state(rest,197.05,idleBlue),parked,1);
  assert.equal(r.unit.visible,false);
  r.dispose();
});

test('Only complete assemblies turn down and release on the simulation clock, including both grade four units',()=>{
  const tools=['red','blue'].map(team=>createTechCore(team));
  for(const difficulty of [1,2,3,4]){
    const last={...full,difficulty,flipped:difficulty<3?0:90,rotation:difficulty<3?0:35,confirmed:true};
    const second=difficulty===4?{...last,rotation:-25}:undefined;
    const success=elapsed=>state({...last,second,stage:'complete',core_units:0,repeat_cooldown_s:5-elapsed},100+elapsed);
    const sample=(frame)=>tools.forEach(r=>r.update(frame,null,1));
    sample(state({...last,second,core_units:second?2:1}));
    const points=tools.map(r=>r.unit.getWorldPosition(v()));
    sample(success(.5));
    tools.forEach((r,k)=>{if(k&&!second)return;assert.ok(r.unit.visible);near(points[k].distanceTo(r.unit.getWorldPosition(v())),0);});
    sample(success(2.7));
    const starts=tools.map(r=>r.unit.getWorldPosition(v()));
    tools.forEach((r,k)=>{if(k&&!second)return;near(v(1,0,0).applyQuaternion(r.head.quaternion).y,-1);near(r.p.rotation.z,0);});
    sample(success(2.85));
    tools.forEach((r,k)=>{if(k&&!second)return;assert.ok(r.unit.visible);near(starts[k].y-r.unit.getWorldPosition(v()).y,.5*9.81*.15*.15);});
    sample(success(3.2));tools.forEach(r=>assert.equal(r.unit.visible,false));
    sample(success(2.7));tools.forEach((r,k)=>{if(k&&!second)return;near(r.unit.getWorldPosition(v()).distanceTo(starts[k]),0);});
    sample(state({...last,stage:'complete',current_pose:home,core_units:0,repeat_cooldown_s:0}));
    tools.forEach(r=>assert.equal(r.unit.visible,false));
  }
  tools.forEach(r=>r.dispose());
});
