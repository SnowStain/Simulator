const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),ts=require('typescript');
// `aiming.ts` deliberately has no React or three imports, so it loads in a bare VM with the same
// transpile trick the rigid-mesh test uses.
function load(){
  const context={exports:{},require:name=>{
    if(name==='./terrain')return terrain;
    if(name==='./pilotRune')return runeCtx.exports;
    if(name==='./hikOptics')return require('../frontend/src/hikOptics.ts');
    throw new Error('unexpected require '+name);
  }};
  const terrainSrc=fs.readFileSync(path.join(__dirname,'../frontend/src/terrain.ts'),'utf8');
  const terrainCtx={exports:{},require:()=>({})};
  vm.runInNewContext(ts.transpileModule(terrainSrc,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,terrainCtx);
  const terrain=terrainCtx.exports;
  const runeCtx={exports:{}};
  const runeSrc=fs.readFileSync(path.join(__dirname,'../frontend/src/pilotRune.ts'),'utf8');
  vm.runInNewContext(ts.transpileModule(runeSrc,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,runeCtx);
  const src=fs.readFileSync(path.join(__dirname,'../frontend/src/aiming.ts'),'utf8');
  vm.runInNewContext(ts.transpileModule(src,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,context);
  return context.exports;
}
const aiming=load();
test('the player heavy uses separate front, side and rear armour centres',()=>{
  const centers=[[.305247,0,.267564],[.049775,.266972,.227564],[-.228697,0,.172564],[.049775,-.266972,.227564]];
  const r={role:'heavy',x:0,y:0,z:0,chassis_size_m:[.55,.55,.115],quaternion:[0,0,0,1],armor_hit_centers_m:centers};
  for(const [i,eye] of [[2,0,0],[0,2,0],[-2,0,0],[0,-2,0]].entries()){
    assert.deepEqual(Array.from(aiming.robotPlate(r,eye).point),centers[i]);
  }
});

// A flat 28 × 15 m field with no terrain relief unless a test adds it.
const court=(obstacles=[],terrain=[])=>({width:28,height:15,obstacles,terrain,zones:[],name:'test',asset:''});
const box=(x,y,w,h,height=1.2,bottom=0)=>({x,y,w,h,height,bottom,kind:'barrier'});
// A chassis on the field, facing +x, with the fields the assist reads.
const chassis=(over)=>({id:'blue-3',slot:3,team:'blue',role:'infantry',x:10,y:7.5,z:0,vx:0,vy:0,vz:0,hp:100,max_hp:100,
  alive:true,quaternion:[0,0,0,1],chassis_size_m:[.5,.5,.5],armor_center_z_m:.3,armor_side_center_z_m:.3,
  muzzle_height_m:.5,aim:0,pitch:0,heading:0,...over});
const shooter=chassis({id:'red-3',slot:3,team:'red',x:2,y:7.5,role:'infantry'});
function lensAt(yaw=0,pitch=0){
  const c=Math.cos(yaw),s=Math.sin(yaw),cp=Math.cos(pitch),sp=Math.sin(pitch);
  return {eye:[2,7.5,.635],muzzle:[2,7.5,.58],forward:[c*cp,s*cp,sp],up:[-c*sp,-s*sp,cp]};
}
const frame=(extra={})=>({court:court(),bases:{red:{hp:10000,max_hp:10000,x:2,y:2,armor_plates:[]},blue:{hp:10000,max_hp:10000,x:26,y:13,armor_plates:[]}},
  outposts:{},robots:[],teams:{red:{},blue:{}},...extra});

test('armour needs a front-facing centre inside both 30 degree edges, even on a held lock',()=>{
  const eye=[2,7.5,4],lens={eye,muzzle:eye,forward:[1,0,0],up:[0,0,1]};
  const pick=(h,v,normal=[-1,0,0],depth=4)=>{
    const center=[eye[0]+depth,eye[1]+depth*Math.tan(h*Math.PI/180),eye[2]+depth*Math.tan(v*Math.PI/180)];
    const plate={face:4,center,normal,width:.135,height:.125};
    const f=frame({bases:{blue:{hp:10,armor_plates:[plate]}}});
    return aiming.lockTarget(shooter,[],f.court,lens,f,'blue_base');
  };
  for(const sign of [-1,1]){
    assert.equal(pick(sign*30,sign*30),null); // quarter of the face in frame
    assert.equal(pick(sign*30,0)?.plate.face,4);
    assert.equal(pick(sign*30.01,0),null);
    assert.equal(pick(0,sign*30.01),null);
  }
  assert.equal(pick(0,0,[1,0,0]),null);
  assert.equal(pick(0,0,[1,0,0],-4),null);
  assert.equal(pick(0,0,undefined,12.01),null);
  lens.up=[0,Math.SQRT1_2,Math.SQRT1_2];
  assert.equal(pick(25,25),null);
  assert.ok(pick(35,0));
});

test('a barrier at the vision lens, a shallow ridge or another rig releases a held robot',()=>{
  const other=chassis({}),f=frame({robots:[other]});
  const vision={eye:[2,7.35,.3],muzzle:[2,7.5,.3],forward:[1,0,0],up:[0,0,1]};
  const lock=()=>aiming.lockTarget(shooter,f.robots,f.court,vision,f,other.id);
  assert.equal(lock().plate.face,2);
  f.court=court([box(2.3,7.32,.04,.07)]);
  assert.equal(lock(),null);
  f.court=court([],[{x:4,y:7,w:.3,h:1,elevation:.31}]);
  assert.equal(lock(),null);
  f.court=court();
  vision.blocked=(_,id)=>id===other.id;
  assert.equal(lock(),null);
  vision.blocked=(_p,_id,_drawn,_center,_face,u,v)=>u===0&&v===0;
  assert.equal(lock(),null,'a narrow obstruction through the centre cancels a held face');
  vision.blocked=()=>false;
  assert.equal(lock().id,other.id);
});

test('covering the preferred plate sends the face number of the exposed side',()=>{
  const other=chassis({x:6,y:9.5}),f=frame({robots:[other]});
  const eye=[2,7.5,.3],lens={eye,muzzle:eye,forward:[1,0,0],up:[0,0,1]};
  const lock=()=>aiming.lockTarget(shooter,f.robots,f.court,lens,f,null);
  assert.equal(lock().plate.face,2);
  f.court=court([box(5.7,9.4,.06,.2)]);
  assert.equal(lock().plate.face,3);
});

test('a half-hidden plate loses the lock to the clean plate beside it',()=>{
  const near=chassis({id:'blue-3',slot:3,x:7.0,y:6.4});
  const clear=chassis({id:'blue-4',slot:4,x:7.0,y:8.6});
  // A wall that covers the left chassis' near face but leaves the right one in the open.
  const wall=box(4.6,5.0,.6,2.6,1.4);
  const field=frame({court:court([wall]),robots:[near,clear]});
  // The reticle sits between the two, so both are valid candidates at almost the same angle.
  const view=lensAt(0,-.02);
  const eye=[2,7.5,(shooter.muzzle_height_m)*1.27];
  assert.equal(aiming.sightBlocked(field.court,eye,[7.0,6.4,.3]),true,'the wall hides the near chassis');
  assert.equal(aiming.sightBlocked(field.court,eye,[7.0,8.6,.3]),false,'the far chassis stays visible');
  const pick=aiming.lockTarget(shooter,[near,clear],field.court,view,field,null);
  assert.ok(pick,'something has to lock');
  assert.equal(pick.id,'blue-4','the exposed plate takes the lock, not the sliver behind the wall');
  assert.ok(pick.exposure>0.9,'the chosen plate is fully exposed');
});

test('a plate dead under the reticle still beats a cleaner one further out',()=>{
  const centre=chassis({id:'blue-3',slot:3,x:7.0,y:7.5});
  const offside=chassis({id:'blue-4',slot:4,x:7.0,y:10.2});
  const wall=box(4.6,9.4,.6,3.0,1.4);
  const field=frame({court:court([wall]),robots:[centre,offside]});
  const pick=aiming.lockTarget(shooter,[centre,offside],field.court,lensAt(),field,null);
  assert.equal(pick.id,'blue-3','angular distance decides outside the exposure band');
});

test('a lock is kept until the challenger is clearly better',()=>{
  const a=chassis({id:'blue-3',slot:3,x:7.0,y:7.2});
  const b=chassis({id:'blue-4',slot:4,x:7.0,y:7.9});
  const field=frame({court:court(),robots:[a,b]});
  const first=aiming.lockTarget(shooter,[a,b],field.court,lensAt(),field,null);
  const kept=aiming.lockTarget(shooter,[a,b],field.court,lensAt((b.y-7.5)/9),field,first.id);
  assert.equal(kept.id,first.id,'the held plate is not traded away by a small angle change');
});

test('the lobbed shell lands on the barrier under the reticle, not the ground behind it',()=>{
  const wall=box(4,6.0,.6,3.0,1.4);
  const field=frame({court:court([wall])});
  // Aim level at the wall's inward face; the old code returned the floor behind it.
  const hit=aiming.lobPoint({...shooter},field,0,0,.0127+1.27);
  assert.ok(hit,'the reticle meets something solid');
  assert.ok(Math.abs(hit[0]-4.0)<.05,`impact x should sit on the wall face, got ${hit[0]}`);
  assert.ok(hit[1]>6.0&&hit[1]<9.0,'the impact stays within the wall footprint');
});

test('a lobbed shell over a wall still drops on the terrain the view meets',()=>{
  const field=frame({court:court([box(4,6.0,.6,3.0,.2)])});
  // A shallow lob clears that low kerb and comes down on the floor past it: nothing solid is under
  // the reticle, so the impact point is the ground the sight line finally meets.
  const hit=aiming.lobPoint({...shooter},field,0,-.1,.0127+1.27);
  assert.ok(hit,'a lob over cover still has an impact point');
  assert.ok(hit[0]>5,`it lands past the kerb, got x=${hit[0]}`);
  assert.equal(hit[2],0,'and on the floor');
});

test('an armour plate is preferred over the barrier it stands behind',()=>{
  const plate={center:[10,7.5,.6],normal:[-1,0,.05],width:.28,height:.26};
  const field=frame({court:court([]),bases:{red:{hp:1,max_hp:1,x:0,y:0,armor_plates:[]},blue:{hp:9000,max_hp:10000,x:10,y:7.5,armor_plates:[plate]}}});
  const near=box(7.0,6.0,.6,3.0,1.4);
  field.court.obstacles=[near];
  const blocked=aiming.lobPoint({...shooter},field,0,0,.0127+1.27);
  assert.ok(blocked[0]<8,`the nearer barrier wins, got ${blocked[0]}`);
  field.court.obstacles=[];
  const through=aiming.lobPoint({...shooter},field,0,0,.0127+1.27);
  assert.ok(Math.abs(through[0]-10)<.05,'with the barrier gone the shell reaches the base plate');
});

test('rune assist holds a lit arm through a pair and drops expired, hidden and backside targets',()=>{
  const field=frame({court:{...court(),rune:{axis_yaw:0}},runes:{red:{
    status:'activating',hit_deadline:183,pair_deadline:0,
    targets:[{arm:0,x:11,y:7.5,z:2,lit:true},{arm:1,x:11,y:8.2,z:2,lit:true}]
  }}});
  const view={hit_deadline:183,pair_deadline:0,points:new Map()};
  const pick=(keep=null,robot=shooter)=>aiming.lockRune(robot,field,lensAt(0,.15),keep,view);
  assert.equal(pick(),null);
  view.points.set(0,[11,14,2]);
  assert.equal(pick(),null);
  view.points.set(0,[11,7.5,2]);
  const held=pick();
  assert.equal(held.arm,0);
  assert.equal(aiming.lockRune(shooter,field,{...lensAt(0,.15),blocked:()=>true},held,view),null);
  view.points.clear();
  assert.equal(pick(held),null);
  view.points.set(0,[11,7.5,2]);
  view.points.set(1,[11,8.2,2]);
  assert.equal(pick().arm,0);
  assert.equal(aiming.lockRune(shooter,field,lensAt(-.6,.15),null,view),null);
  const lock={arm:1,hit_deadline:183,pair_deadline:0};
  assert.equal(pick(lock).arm,1);
  field.runes.red.pair_deadline=182;
  assert.equal(pick(lock),null);
  view.pair_deadline=182;
  field.runes.red.targets[1].lit=false;
  assert.equal(pick(lock).arm,0);
  const sentry={...shooter,role:'sentry'};
  assert.equal(pick(lock,sentry).arm,0);
  assert.equal(pick(null,{...sentry,weak:true}),null);
  assert.equal(pick(null,{...sentry,red_card:true}),null);
  assert.equal(pick(null,{...shooter,role:'heavy'}),null);
  assert.equal(pick(null,{...shooter,weak:true}),null);
  field.court={...field.court,rune:{axis_yaw:Math.PI}};
  assert.equal(pick(),null);
  field.court={...court([box(5,6,1,3,4)]),rune:{axis_yaw:0}};
  assert.equal(pick(),null);
  assert.equal(pick(null,sentry),null);
  field.court={...court(),rune:{axis_yaw:0}};
  field.runes.red.status='idle';
  assert.equal(pick(),null);
});

test('rendered plate samples check shifted cover again on each acquisition',()=>{
  const eye=[2,7.5,.3],wall=box(5.99,7.53,.02,.1);
  const field=court([wall]);
  let offset=0;
  const lens={eye,muzzle:eye,forward:[1,0,0],up:[0,0,1],
    blocked:([x,y,z],id,visible)=>!visible([x,y+offset,z])};
  for(const shift of [0,.13,0]){
    offset=shift;
    const sight=aiming.plateSight(field,lens);
    sight.consider('blue-3',[10,7.5,.3],[-1,0,0],2,0,.135,.125);
    assert.equal(!!sight.resolve('blue-3'),shift===0);
  }
});

test('plate corridor agrees with full field rays on slopes, ridges and steps',()=>{
  const field=require('../config/rules.json').maps.rmuc2027;
  for(let i=0;i<160;i++){
    const eye=[1+i*7%25,1+i*11%13,.15+i%7*.15];
    const center=[1+i*17%25,1+i*3%13,.12+i%9*.12];
    let clear=0;
    for(let u=0;u<4;u++)for(let v=0;v<4;v++){
      const p=[center[0],center[1]+((u+.5)/4-.5)*.135,center[2]+((v+.5)/4-.5)*.125];
      if(!aiming.sightBlocked(field,eye,p,0))clear++;
    }
    // Close calls switch to the fine grid, so compare the coarse rays
    // only when the full-field result is outside the refinement band.
    if(clear<6||clear>10)assert.equal(aiming.plateExposure(field,eye,center,[-1,0,0],.135,.125),clear/16);
  }
});

test('a held lock requires half of one face through the live camera',()=>{
  const eye=[2,7.5,.3],other=chassis({}),f=frame({robots:[other]});
  const lens={eye,muzzle:eye,forward:[1,0,0],up:[0,0,1]};
  for(const keep of [null,other.id]){
    for(const [cover,expected] of [[.49,true],[.5,true],[.51,false],[.6,false],[1,false],[0,true]]){
      lens.blocked=p=>p[1]<7.5+(cover-.5)*.135;
      const hit=aiming.lockTarget(shooter,f.robots,f.court,lens,f,keep);
      assert.equal(!!hit,expected);
      if(cover===.5)assert.equal(hit.exposure,.5);
    }
  }
});

test('nearby target tiers override a held central lock and skip blocked targets',()=>{
  const structure=y=>({hp:10,armor_plates:[{center:[9,y,.4],normal:[-1,0,0],face:0,width:.135,height:.125}]});
  const robots=[7,4,3,1].map(slot=>chassis({id:'blue-'+slot,slot,y:slot===1?7.9:slot===3?7.8:7.5}));
  const f=frame({robots,bases:{blue:structure(7.3)},outposts:{blue:structure(7.5)}});
  const hidden=new Set(),lens={...lensAt(),blocked:(_,id)=>hidden.has(id)};
  for(const id of ['blue-1','blue-4','blue-3','blue-7','blue_base','blue_outpost']){
    assert.equal(aiming.lockTarget(shooter,robots,f.court,lens,f,'blue_outpost')?.id,id);
    hidden.add(id);
  }
  assert.equal(aiming.lockTarget(shooter,robots,f.court,lens,f),null);
});

test('one chassis retains the observed face through small diagonal oscillations',()=>{
  const t=chassis({}),f=frame(),lens=lensAt();
  let face;
  for(const deg of [40,46,44,46,44,50]){
    const a=deg*Math.PI/360;
    t.quaternion=[0,0,Math.sin(a),Math.cos(a)];
    face=aiming.lockTarget(shooter,[t],f.court,lens,f,t.id,face).plate.face;
    assert.equal(face,deg===50?1:2);
  }
});

test('both spin directions pre-aim a currently back-facing plate and release after reset',()=>{
  const {LocalPlateTrack}=require('../frontend/src/mobile/training.ts');
  for(const sign of [-1,1]){
    const w=sign*6,a=-sign*10*Math.PI/360;
    const t=chassis({x:7,angular_velocity:[0,0,w],quaternion:[0,0,Math.sin(a),Math.cos(a)]});
    const f=frame({robots:[t],time:0}),track=new LocalPlateTrack(),r={...shooter};
    const observed=aiming.lockTarget(r,[t],f.court,lensAt(),f);
    assert.equal(observed.plate.face,2);
    const sample=()=>track.sample(f,r,t.id,observed.plate.point,lensAt().muzzle);
    const shot=sample();
    assert.equal(shot.plannedFace,sign>0?1:3);
    assert.ok(aiming.robotFaces(t,lensAt().eye).find(p=>p.face===shot.plannedFace).score<0);
    assert.equal(shot.ready,false);
    r.aim=shot.aim;
    assert.equal(sample().ready,true);
    f.court=court([box(4,7,.5,1)]);
    assert.equal(sample().ready,false);
    track.reset();
    f.court=court();
    assert.equal(sample().ready,false);
  }
});

test('continuous spin hands off once per quarter turn in either direction',()=>{
  const {LocalPlateTrack}=require('../frontend/src/mobile/training.ts');
  for(const sign of [-1,1]){
    const w=sign*2*Math.PI,r={...shooter},t=chassis({x:7,angular_velocity:[0,0,w]});
    const f=frame({robots:[t]}),track=new LocalPlateTrack(),lens=lensAt();
    let face,planned,changes=0,early=0,ready=0;
    for(let i=0;i<=60;i++){
      f.time=i*.05;
      const a=w*f.time/2;
      t.quaternion=[0,0,Math.sin(a),Math.cos(a)];
      const lock=aiming.lockTarget(r,[t],f.court,lens,f,t.id,face);
      face=lock.plate.face;
      const shot=track.sample(f,r,t.id,lock.plate.point,lens.muzzle);
      if(planned!==undefined&&planned!==shot.plannedFace){
        assert.equal(shot.plannedFace,(planned+4-sign)%4);
        changes++;
        if(aiming.robotFaces(t,lens.eye).find(p=>p.face===shot.plannedFace).score<0)early++;
      }
      planned=shot.plannedFace;
      r.aim=shot.aim;
      if(shot.ready)ready++;
    }
    assert.equal(changes,12);
    assert.equal(early,12);
    assert.ok(ready>0);
  }
});

test('raising the reticle to an outpost releases the lower base even if both are visible',()=>{
  const structure=z=>({hp:10,armor_plates:[{center:[9,7.5,z],normal:[-1,0,0],face:0,width:.135,height:.125}]});
  const f=frame({bases:{blue:structure(.4)},outposts:{blue:structure(2)}});
  const pick=(pitch,held)=>aiming.lockTarget(shooter,[],f.court,lensAt(0,pitch),f,held).id;
  assert.equal(pick(0,'blue_outpost'),'blue_base');
  assert.equal(pick(Math.atan2(2-.635,7),'blue_base'),'blue_outpost');
});

test('leaning 305 and 2771 keep the offline shot centred with transverse velocity',()=>{
  const {lowArc}=require('../frontend/src/lowArc.ts');
  const {LocalPlateTrack}=require('../frontend/src/mobile/training.ts');
  const speed=24.6;
  for(const model_slot of [305,2771])for(const sign of [-1,1]){
    const r={...shooter,model_slot,quaternion:[Math.sin(.12),0,0,Math.cos(.12)],vy:sign*2,muzzle_reach_m:.28};
    const timing={flight:0,reachable:false},p=[7,7.5,.3],{aim,pitch}=lowArc(speed,r,p,timing);
    const [ox,oy,oz]=aiming.rotateVector(r.quaternion,[0,0,r.muzzle_height_m]);
    const axis=[Math.cos(aim)*Math.cos(pitch),Math.sin(aim)*Math.cos(pitch),Math.sin(pitch)];
    const pos=[r.x+ox,r.y+oy,r.z+oz].map((v,i)=>v+axis[i]*r.muzzle_reach_m);
    const v=axis.map((n,i)=>speed*n+[r.vx,r.vy,r.vz][i]);
    for(let t=0;t<timing.flight;t+=1/120){
      const dt=Math.min(1/120,timing.flight-t),drag=-.5*1.225*.47*Math.PI*.0084**2/.0032*Math.hypot(...v);
      for(let i=0;i<3;i++){
        const a=drag*v[i]-(i===2?9.81:0);
        pos[i]+=v[i]*dt+.5*a*dt*dt;v[i]+=a*dt;
      }
    }
    assert.ok(timing.reachable&&Math.hypot(...pos.map((x,i)=>x-p[i]))<.002);
    const track=new LocalPlateTrack(),target=chassis({x:7,vy:1});
    const shot=track.sample(frame({robots:[target],time:0,robot_models:{[model_slot]:{muzzle_speed_mps:speed}}}),r,target.id,p);
    assert.equal(shot.range,5);
    assert.equal(shot.ready,false);
    assert.ok(Math.abs(shot.aim-lowArc(speed,r,[7,7.5+timing.flight,.3]).aim)<.001);
  }
});
