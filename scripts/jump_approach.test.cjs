const test=require('node:test'),assert=require('node:assert/strict');
const ts=require('typescript'),fs=require('node:fs'),path=require('node:path');
const config=require('../config/rules.json');
function load(file){
  const text=fs.readFileSync(path.join(__dirname,'../frontend/src',file),'utf8');
  const code=ts.transpileModule(text,{compilerOptions:{module:ts.ModuleKind.CommonJS,
    target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX}}).outputText;
  const result={};
  new Function('require','exports',code)(name=>name==='./terrain'?load('terrain.ts'):require(name),result);
  return result;
}
const {PerspectiveCamera,Vector3}=require('three');
const {jumpApproach,JumpApproach,alignJumpApproach,jumpSightFov}=load('jumpApproach.tsx');
const frame={status:'running',arena:config.maps.rmuc2027};
const chassis={model_slot:305,alive:true,powered:true,grounded:true,
  chassis_size_m:config.robot_designs['305'].chassis_size_m};
// Observed Space and Z press frames from scripts/verify_jump_approach.py.
const marks=[
  [1,8.712783256804316,6.980313768341648,0.15770708074657105,-0.001807986906188036,1.4212151247863984,-0.035231765603167806,9.182],
  [2,9.500577795706114,6.922485972566682,0.35649728220996896,-0.0036914513964659435,0.8557797775850347,-0.032081052389530906,9.99],
  [2,9.518802109848187,6.882680562660136,0.356012448658304,0.0011037876353776003,0.44273383682395134,-0.022403667695836956,9.99],
];
function project(robot,edge,pitch=-.26,aspect=16/9,lead=0){
  const {arena}=frame;
  const ui=JumpApproach({frame,robot});
  assert.equal(ui.type,'div');
  assert.equal(ui.props.children,undefined);
  assert.equal(ui.props.style.pointerEvents,'none');
  assert.equal(ui.props.style.background,'#39ff14');
  assert.ok(ui.props.style.width>ui.props.style.height);
  const node={style:{}};
  ui.props.ref(node);
  let fov=64;
  for(let i=0;i<15;i++)fov=jumpSightFov(robot.id,pitch,64,fov,1-Math.exp(-30/60));
  const camera=new PerspectiveCamera(fov,aspect);
  camera.position.set(robot.x-arena.width/2,robot.z+config.robot_designs['305'].muzzle_z_m*1.27,robot.y-arena.height/2);
  camera.position.x+=robot.vx*lead;
  camera.position.z+=robot.vy*lead;
  camera.lookAt(camera.position.clone().add(new Vector3(Math.cos(robot.heading),Math.tan(pitch),Math.sin(robot.heading))));
  alignJumpApproach(camera,robot.id);
  const side=Math.sign(Math.cos(robot.heading))*robot.chassis_size_m[1]*.8;
  const y=robot.y+(edge-robot.x)*Math.tan(robot.heading)+side;
  const lower=load('terrain.ts').terrainHeight(arena,edge-Math.sign(Math.cos(robot.heading))*1e-6,y);
  const foot=new Vector3(edge-arena.width/2,lower,y-arena.height/2).project(camera);
  const res={fov,paint:node.style.background,shown:node.style.display==='block',top:parseFloat(node.style.top),left:parseFloat(node.style.left),
    footTop:(1-foot.y)*50,footLeft:(1+foot.x)*50};
  alignJumpApproach(camera,null);
  assert.equal(node.style.display,'none');
  ui.props.ref(null);
  const restoring=jumpSightFov(robot.id,pitch,64,fov,.5);
  if(fov>64)assert.ok(restoring>64&&restoring<fov);
  return res;
}
test('a single line meets the projected lower edge on both halves at each measured press',()=>{
  for(const [stage,x,y,z,heading,vx,vy,edge] of marks){
    const red={...chassis,id:'red-4',x,y,z,heading,vx,vy};
    const blue={...chassis,id:'blue-4',x:frame.arena.width-x,y:frame.arena.height-y,z,heading:Math.PI+heading,vx:-vx,vy:-vy};
    for(const robot of [red,blue]){
      assert.equal(jumpApproach(frame,robot)?.stage,stage);
      const boundary=robot===red?edge:frame.arena.width-edge;
      for(const aspect of [16/9,4/3])for(const lead of [0,.025]){
        const m=project(robot,boundary,-.26,aspect,lead);
        assert.ok(m.shown&&m.fov>79&&m.fov<=80);
        assert.ok(Math.abs(m.top-m.footTop)<1e-7);
        assert.ok(Math.abs(m.left-m.footLeft)<1e-7);
        assert.ok(m.left>62);
      }
    }
  }
});
test('riser moves through the mark, while speed and looking down change the reference',()=>{
  const robot={...chassis,id:'red-4',x:8.45,y:7,z:marks[0][3],heading:0,vx:1.23,vy:0};
  const edge=marks[0][7],a=project({...robot,x:8.3},edge),b=project({...robot,x:8.80},edge);
  assert.ok(a.footTop<a.top&&b.footTop>b.top);
  assert.ok(Math.abs(a.top-b.top)<1e-7);
  assert.ok(project({...robot,vx:1.6},edge).top<a.top);
  const raised=project(robot,edge,-.22);
  assert.ok(raised.top>a.top);
  const level=project(robot,edge,0);
  assert.equal(level.fov,64);
  assert.ok(level.shown&&level.top===98&&level.paint.includes('repeating-linear-gradient'));
  assert.equal(a.paint,'#39ff14');
  assert.equal(project(robot,edge,.78).shown,false);
});
test('the green reference is visible from rest and throughout a slow approach on either end',()=>{
  // Initial states from quick-first and both[1], including lateral drift at rest.
  for(const [stage,x,y,z,heading,vx,vy,edge] of [
  [1,7.94,7.007214959324252,0.15850835305447664,0.0,0.0,2.1901738793194706e-07,9.182],
  [2,9.455619464529866,6.885980725393008,0.35528766405983675,0.008290103631739527,3.422934224536518e-21,1.3968267617962219e-06,9.99],
  ]){
    for(const sign of [1,-1]){
      const robot={...chassis,id:sign>0?'red-4':'blue-4',x:sign>0?x:frame.arena.width-x,
        y:sign>0?y:frame.arena.height-y,z,heading:sign>0?heading:heading+Math.PI,vx:sign*vx,vy:sign*vy};
      const boundary=sign>0?edge:frame.arena.width-edge;
      assert.equal(jumpApproach(frame,robot)?.stage,stage);
      const initial=project(robot,boundary);
      assert.ok(initial.shown&&initial.top>initial.footTop);
      for(const speed of [0,.02,.1,.3,.44]){
        const creeping={...robot,vx:sign*speed,vy:0};
        const m=project(creeping,boundary);
        assert.ok(m.shown);
        assert.equal(m.top,initial.top);
        assert.ok(project(creeping,boundary,-.26,16/9,.025).shown);
      }
    }
  }
});
test('no approach on flat ground, in reverse, in flight or off the actual lane',()=>{
  const robot={...chassis,x:8.45,y:7.,heading:0,vx:1.23,vy:0};
  for(const change of [{x:6},{x:11},{y:6.4},{y:8.3},{x:9.25,y:8.7},{vx:-1},{vy:2},
    {heading:Math.PI},{grounded:false},{alive:false},{powered:false},{tipped:true},
    {model_slot:2733},{chassis_size_m:undefined}]){
    assert.equal(jumpApproach(frame,{...robot,...change}),null,JSON.stringify(change));
  }
  assert.equal(jumpApproach({status:'running',arena:config.maps.rmuc2026},robot),null);
  assert.equal(jumpApproach({...frame,status:'finished'},robot),null);
});

test('STEP profile interpolation and lower 2027 second riser agree on both sides',()=>{
  const arena={...frame.arena,...require('../config/player_terrain_2027.json'),field_geometry:{player_terrain:true}};
  const {terrainHeight}=load('terrain.ts');
  const floor=y=>Math.min(y,arena.height-y)*Math.tan(arena.floor_slope_deg*Math.PI/180);
  const close=(a,b)=>assert.ok(Math.abs(a-b)<1e-6,`${a} vs ${b}`);
  close(terrainHeight(arena,14,7.5),.346394);
  close(terrainHeight(arena,12.65,7.25),.596394);
  const profiles=arena.terrain.filter(t=>t.profile_m);
  assert.equal(profiles.length,2);
  for(const t of profiles){
    const y=t.y+t.h/2;
    assert.equal(t.profile_m.length,205);
    for(let i=1;i<t.profile_m.length;i++){
      const [ax,az]=t.profile_m[i-1],[bx,bz]=t.profile_m[i];
      close(terrainHeight(arena,(ax+bx)/2,y),floor(y)+(az+bz)/2);
    }
  }
  const presses=[marks[0],
    [2,9.500578398819865,6.922487155003355,.3564573131160048,-.0036916395936232712,.8557797839839669,-.032081297742523184],
    [2,9.565481417790448,6.889544547019344,.3559210204683678,-.003766886721988117,.31752027953344236,-.021266536888653036],
  ];
  for(const [stage,x,y,z,heading,vx,vy] of presses){
    const red={...chassis,id:'red-4',x,y,z,heading,vx,vy};
    const blue={...chassis,id:'blue-4',x:arena.width-x,y:arena.height-y,z,heading:Math.PI+heading,vx:-vx,vy:-vy};
    for(const robot of [red,blue]){
      assert.equal(jumpApproach({...frame,arena},robot)?.stage,stage);
      const sign=robot===red?1:-1;
      const edge=stage===1?9.18:9.98,boundary=sign>0?edge:arena.width-edge;
      close(jumpApproach({...frame,arena},robot).x+arena.width/2,boundary);
      close(terrainHeight(arena,boundary+sign*1e-6,robot.y)-
            terrainHeight(arena,boundary-sign*1e-6,robot.y),stage===1?.19996:.15005);
    }
  }
});
