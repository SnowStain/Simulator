const {test}=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),ts=require('typescript'),vm=require('node:vm');
function load(name,imports={}){
  const source=fs.readFileSync(path.join(__dirname,'../frontend/src',name+'.ts'),'utf8');
  const js=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}});
  const scope={exports:{},require:id=>imports[id]};
  vm.runInNewContext(js.outputText,scope);
  return scope.exports;
}
const terrain=load('terrain');
const {Ricochets,REBOUND_CAP}=load('ricochets',{'./terrain':terrain});
const field={terrain:[],width:28,height:15,obstacles:[]};
const event={x:8,y:6,z:.12,radius:.0084,rebound:{vx:5,vy:0,vz:1.3}};

test('spent balls reuse a bounded set of slots through bursts, pause, expiry and reset',()=>{
  const pool=new Ricochets(),original=new Set(pool.slots);
  pool.add({type:'impact'});assert.equal(pool.count,0);
  for(let n=0;n<10000;n++)pool.add(event);
  assert.equal(pool.count,REBOUND_CAP);
  pool.step(field,0);assert.equal(pool.slots[0].x,event.x);
  for(let i=0;i<200;i++)pool.step(field,1/120);
  assert.equal(pool.count,0);
  assert.equal(new Set(pool.slots).size,REBOUND_CAP);
  assert.ok(pool.slots.every(b=>original.has(b)));
  pool.add(event);pool.clear();assert.equal(pool.count,0);
});

test('gravity and ground loss give consistent bounce on 30, 60 and 120 Hz displays',()=>{
  for(const hz of [30,60,120]){
    const pool=new Ricochets();pool.add(event);
    for(let i=0;i<hz*.4;i++)pool.step(field,1/hz);
    assert.equal(pool.count,1);
    const b=pool.slots[0];assert.equal(b.bounces,1);assert.equal(b.vx,3);
    assert.ok(b.z>=event.radius&&b.z<.12);assert.ok(b.x>9.8&&b.x<10);
  }
});

test('a fast ball cannot cross a thin angled wall or get stuck on its exiting face',()=>{
  const w={x:8.3,y:5.5,w:.01,h:1,height:1,rotation:Math.PI/4};
  const arena={...field,obstacles:[w]};
  const pool=new Ricochets();
  pool.add({...event,rebound:{vx:17,vy:0,vz:0}});pool.step(arena,1/30);
  assert.equal(pool.count,1);
  const b=pool.slots[0];
  assert.equal(b.bounces,1);
  // Crossing the world x of the centre is valid when moving down a diagonal.
  // Check signed distance and normal velocity in the wall's local space.
  const nx=Math.cos(w.rotation),ny=Math.sin(w.rotation);
  assert.ok((b.x-w.x-w.w/2)*nx+(b.y-w.y-w.h/2)*ny<=-w.w/2+1e-8);
  assert.ok(b.vx*nx+b.vy*ny<0&&b.vy<0);
  assert.ok(Math.hypot(b.vx,b.vy)<17);
  pool.clear();pool.add({...event,x:8.31});pool.step({...field,obstacles:[{...w,rotation:0}]},1/30);
  assert.equal(pool.count,1);
  pool.clear();pool.add({...event,x:27.98});pool.step(field,.05);assert.equal(pool.count,0);
});

test('multiple wall contacts stop at the work limit even inside a narrow channel',()=>{
  const wall={y:5,h:2,w:.01,height:1};
  const a={...field,obstacles:[{...wall,x:7.97},{...wall,x:8.02}]};
  const pool=new Ricochets();pool.add({...event,rebound:{vx:16,vy:0,vz:0}});
  for(let i=0;i<24;i++)pool.step(a,1/120);
  assert.equal(pool.count,0);
});

test('tile seams, long replay segments and a replaced field keep all collisions',()=>{
  const pool=new Ricochets();
  const wall={x:10.1,y:5,w:.01,h:2,height:1};
  const arena={...field,obstacles:[wall]};
  pool.add({...event,x:9.99,rebound:{vx:17,vy:0,vz:0}});
  pool.step(arena,1/120);
  assert.ok(pool.slots[0].vx<0);
  pool.clear();
  pool.add({...event,x:7.99,z:.8,rebound:{vx:18,vy:0,vz:0}});
  pool.step(arena,.36);
  assert.equal(pool.slots[0].bounces,1);
  assert.ok(pool.slots[0].vx<0);
  pool.clear();
  pool.add({...event,x:9.99,z:.2,rebound:{vx:3,vy:0,vz:-1}});
  const raised={...arena,obstacles:[],terrain:[{x:10,y:5,w:1,h:2,elevation:.19,kind:'flat'}]};
  pool.step(raised,1/120);assert.ok(pool.slots[0].vz>0);
});

test('polygon ramps, overlaps and the sloped floor preserve the maximum terrain height',()=>{
  const ramp={x:0,y:0,w:2,h:2,polygon:[[0,0],[2,0],[0,2]],kind:'flat',edge_ramp_m:.5,elevation:1};
  const arena={...field,terrain:[ramp,{x:0,y:0,w:1,h:1,elevation:.2,kind:'flat'}]};
  assert.equal(terrain.terrainHeight(arena,.25,.25),.5);
  assert.equal(terrain.terrainHeight(arena,.05,.05),.2);
  assert.equal(terrain.terrainHeight(arena,1.9,1.9),0);
  assert.ok(Math.abs(terrain.terrainHeight({...field,floor_slope_deg:1.5},1,1)-Math.tan(Math.PI/120))<1e-10);
});
