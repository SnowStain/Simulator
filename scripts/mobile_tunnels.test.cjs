const {test}=require('node:test');
const assert=require('node:assert/strict');
const {robot_designs,rulebook_2027,maps,dt}=require('../config/rules.json');
const {Mission}=require('../frontend/src/mobile/missions.ts');
const {trainingBot}=require('../frontend/src/mobile/training.ts');
const {Navigator,course,tunnelFit,local,dist}=require('../frontend/src/mobile/routes.ts');

const models=[2736,2737,2738,2775,2776];
// Stand in for the worker's private per-seat detector output.
function detected(t){
  return {fire_target:t.id,visible:[t.id],plates:{[t.id]:{id:t.id,face:2,point:[t.x-.2,t.y,t.z+.25]}}};
}
const court=maps.rmuc2027;
function robot(model,team='red',slot=robot_designs[model].role==='infantry'?3:7){
  const d=robot_designs[model],[x,y]=court.spawn_points[team][slot];
  return {id:team+'-'+slot,team,slot,model_slot:model,role:d.role,x,y,z:0,vx:0,vy:0,vz:0,
    radius:Math.hypot(...d.chassis_size_m.slice(0,2))/2,heading:team==='red'?0:Math.PI,
    grounded:true,alive:true,weak:false,speed_reference_mps:d.speed_reference_mps,
    transform_allowed:d.transform_allowed,transform_progress:0,step_climb_m:d.step_climb_m,
    heat:0,max_heat:100,ammo:50,last_raw_zones:[]};
}
function frame(...robots){
  const positions=Object.fromEntries(Object.entries(court.positions).map(([k,p])=>[k,
    {...p,controller:p.owner,control:'full',active:[]}]));
  return {robots,court,positions,time:4,tick:Math.round(4/dt),dt,bases:{red:{},blue:{}},
    robot_models:{...robot_designs},rulebook_rules:{sentry:rulebook_2027.sentry,terrain_geometry:{...rulebook_2027.terrain_geometry}}};
}

test('an accepted rune keeps its firing position through new orders and releases it after activation',()=>{
  for(const team of ['red','blue']){
    const r=robot(2733,team),f=frame(r),m=new Mission();
    const stay=local(court,team,[10.0,3.5]);
    [r.x,r.y]=stay;
    f.runes={[team]:{status:'activating'}};
    const home={job:'base',points:[[3.85,7.5]]};
    for(const job of ['base','open','disrupt','suppress']){
      m.decide(f,r,true,stay,{...home,job});
      assert.equal(m.job,'rune');
      assert.deepEqual(m.goal,stay);
    }
    f.runes[team].status='active';
    m.decide(f,r,false,stay,home);
    assert.equal(m.job,'base');
  }
});

test('mobile route graph requires legal folded height, extended width and a timed transform',()=>{
  for(const model of models){
    const r=robot(model),f=frame(r),d=f.robot_models[model],g=f.rulebook_rules.terrain_geometry;
    const path=()=>course(f,r).plan(r,[17.2,5.65],[]);
    assert.equal(tunnelFit(f,r).seconds,d.transform_time_s);
    assert.ok(path().some(s=>s.link==='tunnel'),String(model));
    for(const change of [
      {folded_height_m:Math.min(...g.tunnel_clearance_m)+.001},
      {extended_m:[d.extended_m[0],g.tunnel_passage_m+.001,d.extended_m[2]]},
      {transform_time_s:0},{capabilities:{...d.capabilities,tunnel:false}}
    ]){
      f.robot_models[model]={...d,...change};
      assert.equal(tunnelFit(f,r),undefined);
      assert.ok(!path().some(s=>s.link==='tunnel'));
    }
    f.robot_models[model]=d;
    assert.ok(path().some(s=>s.link==='tunnel'));
  }
});

test('balance infantry use the small jump on steps and the big jump for direct entry and the far roof',()=>{
  const measured={...court,...require('../config/player_terrain_2027.json')};
  for(const model of [305,2735])for(const team of ['red','blue']){
    const r=robot(model,team,4),f=frame(r);
    f.court=measured;
    const point=p=>local(measured,team,p);
    for(const [kind,start,goal,run,strength] of [
      ['steps',[8.13,7.72],[10.76,7.72],1.05,.25],
      ['stepsDown',[10.76,7.72],[8.13,7.72],.63,.25],
      ['road',[8.25,11.82],[8.25,13.65],1.09,.25],
      ['highland',[8.4,5.3],[12.1,4.65],1.40,.5],
      ['farRoof',[11.5,14.43],[16.35,14.43],2.05,.5],
      ['farRoof',[16.65,14.43],[11.5,14.43],2.05,.5],
    ]){
      [r.x,r.y]=point(start);
      const path=course(f,r).plan(r,point(goal),[]),i=path.findIndex(s=>s.link===kind);
      assert.ok(i>0,JSON.stringify({model,team,kind,path}));
      const a=path[i-1].to,b=path[i].to,d=dist(a,b),ux=(b[0]-a[0])/d,uy=(b[1]-a[1])/d;
      const nav=new Navigator(),v=strength===.5?1.65:1.35;
      const drive=lead=>{
        f.time+=.1;
        Object.assign(r,{x:a[0]+ux*(run-lead),y:a[1]+uy*(run-lead),heading:Math.atan2(uy,ux),vx:v*ux,vy:v*uy});
        return nav.drive(f,r,point(goal));
      };
      f.time=0;
      nav.crossing={a,b,kind};
      Object.assign(r,{powered:true,grounded:true,wheel_loads_n:[100,100,0,0]});
      if(kind==='highland'){
        // At the same normal velocity, the longer run needs two decisions
        // to reach the line. Trim the request so the second isn't late.
        const far=drive(1.02),near=drive(.90);
        const request=m=>r.speed_reference_mps*(m.move[0]*ux+m.move[1]*uy);
        assert.ok(!far.jump&&!near.jump&&!near.climb);
        assert.ok(request(far)<request(near)&&request(far)>=1.55-1e-8&&request(near)<=2.05);
      }else assert.equal(drive(.9).climb,undefined);
      const lead=kind==='highland' ? .70 : kind==='farRoof' ? .60 : kind==='stepsDown' ? .35 :
        kind==='steps'&&model===305 ? .52 : .45;
      r.wheel_loads_n[1]=0;
      assert.equal(drive(lead).jump,undefined);
      r.wheel_loads_n[1]=100;
      const takeoff=drive(lead);
      assert.equal(takeoff.jump,strength);
      assert.equal(takeoff.climb,undefined);
      assert.equal(takeoff.transform,undefined);
      assert.equal(drive(lead).jump,undefined);
      r.grounded=false;
      assert.equal(drive(-.3).climb,undefined);
      r.grounded=true;
      assert.equal(drive(-.1).climb,undefined);
      assert.equal(drive(-.35).climb,kind==='steps'?1:undefined);
      if(kind==='stepsDown'){
        nav.crossing={a,b,kind};
        const lower=drive(-.75);
        assert.ok(!lower.jump&&!lower.climb&&Math.hypot(...lower.move)>0);
      }else if(kind!=='road'){
        nav.crossing={a,b,kind};
        const late=drive(.39);
        assert.ok(nav.crossing.reverse&&!late.jump&&!late.climb);
      }
      if(kind==='highland'||kind==='steps'){
        const before=kind==='highland' ? .79 : .535;
        nav.crossing={a,b,kind};
        assert.equal(drive(before).jump,strength);
        nav.crossing={a,b,kind};
        r.wheel_loads_n[1]=0;
        assert.equal(drive(before).jump,undefined);
        r.wheel_loads_n[1]=100;
        const missed=drive(before-2*dt*v);
        assert.ok(nav.crossing.reverse&&!missed.jump&&!missed.climb);
        if(kind==='steps'&&model===305){
          nav.crossing={a,b,kind};
          assert.equal(drive(.45).jump,undefined);
          assert.ok(nav.crossing.reverse);
        }
      }
    }
  }
});

test('2771 squares its side to the two-step descent before rolling down',()=>{
  for(const team of ['red','blue']){
    const r=robot(2771,team),f=frame(r),nav=new Navigator();
    f.court={...court,...require('../config/player_terrain_2027.json')};
    const start=local(f.court,team,[10.76,7.08]),end=local(f.court,team,[8.13,7.08]);
    [r.x,r.y]=start;
    const path=course(f,r).plan(r,end,[]);
    assert.ok(path.some(p=>p.link==='doglegDown'));
    nav.crossing={a:start,b:end,kind:'doglegDown'};
    const align=nav.drive(f,r,end);
    assert.deepEqual(align.move,[0,0]);
    assert.ok(Math.abs(Math.cos(align.heading))<1e-8);
    r.heading=align.heading;
    f.time+=.1;
    const descend=nav.drive(f,r,end);
    assert.equal(descend.move[0],team==='red'?-.54:.54);
    assert.equal(descend.jump,undefined);
    assert.equal(descend.climb,undefined);
  }
});

test('a displaced balance infantry can recover the descent on either side',()=>{
  for(const team of ['red','blue'])for(const model of [305,2735]){
    const r=robot(model,team,4),f=frame(r),nav=new Navigator();
    f.court={...court,...require('../config/player_terrain_2027.json')};
    [r.x,r.y]=local(f.court,team,[9.79,6.60]);
    r.chassis_size_m=robot_designs[model].chassis_size_m;
    nav.drive(f,r,local(f.court,team,[1.65,13.45]));
    assert.equal(nav.crossing?.kind,'stepsDown');
    const [x,y]=local(f.court,team,nav.crossing.b);
    assert.ok(x<9.18&&y>6.64&&y<8.06);
    const ascent=new Navigator();
    [r.x,r.y]=local(f.court,team,[9.3945,6.6364]);
    const motion=ascent.drive(f,r,local(f.court,team,[12.25,4.85]));
    assert.equal(ascent.crossing?.kind,'steps');
    assert.equal(motion.climb,1);
    assert.equal(motion.power,200);
    assert.ok(motion.move[0]*(ascent.crossing.b[0]-r.x)>0);
  }
});

test('paired approach visits the assigned card before proceeding down its lane',()=>{
  for(const team of ['red','blue'])for(const model of [2711,2733]){
    const r=robot(model,team,model===2711?1:4),f=frame(r),mission=new Mission();
    f.court={...court,...require('../config/player_terrain_2027.json')};
    Object.assign(r,{hp:400,max_hp:400,launcher:'installed',ammo:model===2711?5:16});
    [r.x,r.y]=local(f.court,team,[15.58,5.48]);
    const refill_at=[model===2711?16.844:17.024,4.4],lane=[23.55,6.94];
    const order={job:'siege',points:[lane],visible:[]};
    mission.decide(f,r,false,undefined,{...order,refill_at});
    assert.deepEqual(mission.goal,local(f.court,team,refill_at));
    [r.x,r.y]=mission.goal;
    r.ammo+=20;
    mission.decide(f,r,false,undefined,order);
    assert.deepEqual(mission.goal,local(f.court,team,lane));
  }
});
test('installed heavy uses the captured post for ammunition and resumes siege',()=>{
  for(const team of ['red','blue'])for(const model of [2711,2712]){
    const r=robot(model,team,1),f=frame(r),memory=new Map();
    f.court={...court,...require('../config/player_terrain_2027.json')};
    Object.assign(f,{season:'2027',time:237.5,remaining:182.5,teams:{[team]:{resources:1000,purchased_42:0}}});
    Object.assign(r,{hp:600,max_hp:600,launcher:'installed',ammo:0,aim:0,pitch:0});
    [r.x,r.y]=local(f.court,team,[15.58,5.48]);
    const id=team==='red'?'blue_outpost':'red_outpost';
    f.positions[id].controller=team;
    const order={job:'siege',points:[[23.55,6.94]],visible:[]};
    const drive=()=>trainingBot(f,r,memory,undefined,order);
    assert.equal(drive().buy_ammo,undefined);
    const target=memory.get(r.id).goal;
    assert.ok(dist(target,local(f.court,team,[16.844,4.4]))<.01);
    assert.ok(course(f,r).plan(r,target,f.robots).length);
    [r.x,r.y]=memory.get(r.id).goal;
    r.last_raw_zones=[id];
    assert.equal(drive().buy_ammo.remote,false);
    r.ammo=20;
    drive();
    assert.equal(memory.get(r.id).job,'siege');
  }
});

test('a weak 2711 resumes downhill from the outer tread after a respawn',()=>{
  const r=robot(2711,'blue',1),f=frame(r),nav=new Navigator();
  f.court={...court,...require('../config/player_terrain_2027.json')};
  Object.assign(r,{x:18.349,y:7.128,weak:true,hp:45,step_climb_m:.2,chassis_size_m:robot_designs[2711].chassis_size_m});
  const a=nav.drive(f,r,local(f.court,'blue',[1.65,13.45]));
  assert.equal(nav.crossing?.kind,'drop');
  assert.ok(a.move[0]>0);
  assert.equal(a.power,200);
});

test('a 2771 straddling the lip steers side-on but does not indefinitely block the gun',()=>{
  for(const team of ['red','blue']){
    const r=robot(2771,team,7),f=frame(r),nav=new Navigator();
    f.court={...court,...require('../config/player_terrain_2027.json')};
    [r.x,r.y]=local(f.court,team,[9.92,7.28]);
    r.step_climb_m=.2;
    r.chassis_size_m=robot_designs[2771].chassis_size_m;
    const goal=local(f.court,team,[4.45,8.06]);
    const first=nav.drive(f,r,goal);
    assert.equal(nav.crossing?.kind,'doglegDown');
    assert.deepEqual(first.move,[0,0]);
    f.time+=.5;
    const roll=nav.drive(f,r,goal);
    assert.equal(roll.heading,first.heading);
    assert.equal(roll.power,200);
    assert.ok(roll.move[0]*(goal[0]-r.x)>0);
  }
});

test('a heavy returning uphill keeps the climb command after sidestepping',()=>{
  const r=robot(2711,'blue',1),other=robot(305,'red',4),f=frame(r,other),nav=new Navigator();
  f.court={...court,...require('../config/player_terrain_2027.json')};
  Object.assign(r,{x:9.56,y:7.06,heading:0,step_climb_m:.2,chassis_size_m:robot_designs[2711].chassis_size_m});
  Object.assign(other,{x:10.07,y:6.49});
  const goal=[17.2,7.35];
  nav.drive(f,r,goal);
  f.time+=.5;
  const side=nav.drive(f,r,goal);
  assert.ok(side.move[1]>0);
  r.y=nav.crossing.sidestep[1];
  f.time+=.5;
  const up=nav.drive(f,r,goal);
  assert.ok(up.move[0]>0);
  assert.equal(up.climb,1);
});

test('a stalled 2711 changes lanes on the lower tread and follows that exit',()=>{
  for(const team of ['red','blue']){
    const r=robot(2711,team,1),other=robot(2771,team==='red'?'blue':'red',7);
    const f=frame(r,other),nav=new Navigator();
    f.court={...court,...require('../config/player_terrain_2027.json')};
    [r.x,r.y]=local(f.court,team,[9.8415,7.0378]);
    [other.x,other.y]=local(f.court,team,[9.3586,6.8905]);
    other.alive=false;
    r.chassis_size_m=robot_designs[2711].chassis_size_m;
    r.step_climb_m=.2;
    const goal=local(f.court,team,[1.4,13]);
    nav.drive(f,r,goal);
    f.time+=.5;
    const side=nav.drive(f,r,goal);
    assert.equal(side.move[0],0);
    assert.ok(side.move[1]*(r.y-other.y)>0);
    r.y=nav.crossing.sidestep[1];
    f.time+=.5;
    const down=nav.drive(f,r,goal);
    assert.equal(down.power,200);
    assert.ok(down.move[0]*(goal[0]-r.x)>0);
    assert.equal(nav.crossing.b[1],r.y);
  }
});

test('front refill uses a fully held outpost and releases it on control loss or healing',()=>{
  for(const team of ['red','blue']){
    const r=robot(305,team,4),f=frame(r),m=new Mission();
    f.court={...court,...require('../config/player_terrain_2027.json')};
    [r.x,r.y]=local(f.court,team,[15.5817,5.4753]);
    const away=f.positions[team==='red'?'blue_outpost':'red_outpost'];
    away.controller=team;
    m.decide(f,r,true);
    assert.ok(dist(m.goal,local(f.court,team,[17.024,4.4]))<.01);
    away.control='temporary';
    m.decide(f,r,true);
    assert.ok(dist(m.goal,local(f.court,team,[11,10.6]))<.04);
    away.control='full';
    m.healing=true;
    m.decide(f,r,true);
    assert.deepEqual(m.goal,local(f.court,team,[1.65,13.45]));
  }
});

test('a reserved wallet keeps an armed infantry on task and a dry rifle waits for settlement',()=>{
  const r=robot(305,'red',4),f=frame(r),memory=new Map();
  f.court={...court,...require('../config/player_terrain_2027.json')};
  Object.assign(f,{season:'2027',time:115,remaining:305,duration:420,teams:{red:{resources:300,purchased_17:0}}});
  Object.assign(r,{x:17.02,y:4.4,hp:160,max_hp:200,ammo:20,aim:0,pitch:0});
  f.positions.blue_outpost.controller='red';
  const cmd={job:'screen',points:[[10.8,9.35]],visible:[],defer_reload:true};
  const act=()=>trainingBot(f,r,memory,undefined,cmd);
  for(const z of ['blue_outpost','blue_central','blue_outpost','blue_central']){
    r.last_raw_zones=[z];
    assert.equal(act().buy_ammo,undefined);
    assert.equal(memory.get(r.id).job,'screen');
    f.time+=.1;
  }
  cmd.defer_reload=false;
  f.teams.red.resources+=100;
  act();
  assert.equal(memory.get(r.id).job,'recover');
  r.last_raw_zones=['blue_outpost'];
  r.ammo=0;
  for(let i=0;i<2;i++){
    assert.equal(act().buy_ammo.remote,false);
    assert.equal(memory.get(r.id).job,'recover');
    f.time+=.1;
  }
  r.ammo=50;
  act();
  assert.equal(memory.get(r.id).job,'screen');
});

test('UC stair traffic uses the free lane or waits briefly for the full width to clear',()=>{
  const measured={...court,...require('../config/player_terrain_2027.json')};
  for(const [team,slot,model,start,guard,obstruction,goal,kind] of [
    ['red',3,305,[8.162,8.044],2773,[10.702,7.58],[10.76,7.72],'steps'],
    ['red',4,305,[8.378,7.965],2773,[10.703,7.579],[10.76,7.72],'steps'],
    ['blue',1,2711,[16.809,7.493],2771,[18.529,7.990],[19.87,7.92],'drop']
  ]){
    const r=robot(model,team,slot),other=robot(guard,team,7);
    [r.x,r.y]=start;[other.x,other.y]=obstruction;
    r.chassis_size_m=robot_designs[model].chassis_size_m;
    r.step_climb_m=.2;
    other.alive=kind==='steps';
    const f=frame(r,other),nav=new Navigator();
    f.court=measured;
    const motion=nav.drive(f,r,goal);
    assert.ok(Math.hypot(...motion.move)>0,JSON.stringify(nav.path));
    const [first,second]=nav.path;
    assert.equal(second.link,kind);
    assert.equal(first.to[1],second.to[1]);
    assert.ok(Math.abs(first.to[1]-other.y)>r.chassis_size_m[1]/2+other.radius);
    [r.x,r.y]=first.to;
    f.time+=1;
    nav.drive(f,r,goal);
    assert.equal(nav.crossing?.kind,kind);
    [r.x,r.y]=start;other.y=7.5;
    const waiting=new Navigator();
    assert.deepEqual(waiting.drive(f,r,goal).move,[0,0]);
    assert.equal(waiting.path[1].link,kind);
    f.time+=.2;f.robots=[r];
    assert.ok(Math.hypot(...waiting.drive(f,r,goal).move)>0);
    assert.equal(waiting.path[1].link,kind);
    assert.ok(dist(waiting.path[1].to,goal)<1e-6);
    const blocked=new Navigator();
    f.robots=[r,other];blocked.drive(f,r,goal);
    f.time+=.7;blocked.drive(f,r,goal);
    assert.equal(blocked.path.length,0);
  }
});

test('a heavy can descend beside a wreck on the wider upper tread in either direction',()=>{
  const measured={...court,...require('../config/player_terrain_2027.json')};
  for(const team of ['red','blue']){
    const r=robot(2711,team,1),wreck=robot(2771,team==='red'?'blue':'red',7);
    [r.x,r.y]=local(measured,team,[16.9857,7.4279]);
    [wreck.x,wreck.y]=local(measured,team,[18.0724,7.8668]);
    wreck.alive=false;
    r.chassis_size_m=robot_designs[2711].chassis_size_m;
    r.step_climb_m=.2;
    const f=frame(r,wreck),nav=new Navigator();
    f.court=measured;
    const goal=local(measured,team,[23.55,6.94]);
    const motion=nav.drive(f,r,goal);
    assert.ok(Math.hypot(...motion.move)>0,JSON.stringify(nav.path));
    const [entry,exit]=nav.path;
    assert.equal(exit.link,'drop',JSON.stringify(nav.path));
    assert.equal(entry.to[1],exit.to[1]);
    assert.ok(Math.abs(entry.to[1]-wreck.y)>r.radius+wreck.radius);
    [r.x,r.y]=entry.to;
    f.time+=1;
    nav.drive(f,r,goal);
    assert.equal(nav.crossing?.kind,'drop');
  }
});

test('mobile mixed infantry select the quicker fold, then clearance and seat',()=>{
  for(const team of ['red','blue'])for(const [first,second,lead] of [
    [2736,2738,4],[2736,2737,3],[2737,2736,4],[2737,2737,3],[305,2736,4],[2733,2734,3]
  ]){
    const a=robot(first,team,3),b=robot(second,team,4),f=frame(b,a);
    for(const r of f.robots){
      const m=new Mission();
      m.decide(f,r);
      assert.equal(m.job==='capture',r.slot===lead,team+' '+first+' '+second);
    }
  }
});

test('home defense retakes the base card on both sides and stays for five seconds',()=>{
  for(const team of ['red','blue']){
    const r=robot(2776,team),f=frame(r),m=new Mission(),base=f.positions[team+'_base'];
    base.controller=team==='red'?'blue':'red';base.control='temporary';
    m.decide(f,r);
    assert.equal(m.job,'base');
    assert.deepEqual(m.goal,court.spawn_points[team][1]);
    [r.x,r.y]=m.goal;
    m.decide(f,r);
    f.time+=4.95;
    m.decide(f,r);
    assert.deepEqual(m.goal,court.spawn_points[team][1]);
  }
});

test('a flank reaches support through one tunnel and reinforces until control is restored',()=>{
  for(const team of ['blue','red']){
    const wing=robot(2737,team,4),guard=robot(2776,team),lead=robot(2738,team);
    const f=frame(wing,guard,lead),m=new Mission(),post=f.positions[team+'_outpost'];
    const opponent=team==='blue'?'red':'blue';
    m.decide(f,wing);
    assert.equal(m.job,'flank');
    assert.deepEqual(m.goal,local(court,team,[15.35,10.1]));
    assert.equal(m.nav.path.filter(leg=>leg.link==='tunnel').length,1);
    [wing.x,wing.y]=m.goal;
    post.active=[opponent];
    m.decide(f,wing);
    assert.equal(m.job,'relieve');
    assert.ok(!m.nav.path.some(leg=>leg.link==='tunnel'));
    const objective=m.goal;
    post.controller=opponent;post.control='temporary';
    for(const zones of [post.zones,[],post.zones]){
      guard.last_raw_zones=zones;
      f.time+=1;
      m.decide(f,wing);
      assert.equal(m.job,'relieve');
      assert.deepEqual(m.goal,objective);
    }
    post.controller=team;post.control='full';post.active=[team];
    m.decide(f,wing);
    assert.equal(m.job,'flank');
  }
});

test('mobile sentries support only with cover, then protect the outpost or base',()=>{
  for(const model of [2775,2776]){
    const r=robot(model),ally=robot(2736),f=frame(r,ally),m=new Mission();
    const decide=()=>{m.decide(f,r);return m.job};
    f.positions.blue_outpost.active=['red'];
    assert.equal(decide(),'defend');
    ally.last_raw_zones=['red_central'];
    assert.equal(decide(),'support');
    f.positions.blue_outpost.controller='red';
    f.bases.blue.armor_open=true;
    assert.equal(decide(),'siege');
    f.positions.red_outpost.active=['blue'];
    assert.equal(decide(),'defend');
    f.positions.red_base.active=['blue'];
    assert.equal(decide(),'base');
    r.weak=true;
    assert.equal(decide(),'recover');
  }
});

test('mobile crossing locks fire, waits for alignment, yields and unfolds past the exit',()=>{
  for(const model of models)for(const team of ['red','blue']){
    const r=robot(model,team),f=frame(r),m=new Mission(),memory=new Map([[r.id,m]]);
    f.time=2;f.tick=Math.round(f.time/f.dt);
    m.goal=local(court,team,[17.2,5.65]);
    const path=course(f,r).plan(r,m.goal,[]),i=path.findIndex(p=>p.link==='tunnel');
    assert.ok(i>0);
    const a=path[i-1].to,b=path[i].to,d=dist(a,b),ux=(b[0]-a[0])/d,uy=(b[1]-a[1])/d;
    const place=(p,k)=>Object.assign(p,{x:a[0]+ux*k,y:a[1]+uy*k});
    m.nav.crossing={a,b,kind:'tunnel'};
    const step=()=>{
      const move=trainingBot(f,r,memory);
      assert.equal(move.fire,false);
      assert.equal(move.pitch,0);
      assert.equal(move.aim,move.heading??r.heading);
      if(r.role==='sentry')assert.equal(move.posture,'move');
      return move;
    };
    place(r,0);
    r.heading=Math.atan2(uy,ux)+Math.PI/2;
    assert.equal(step().transform,true);
    r.transform_progress=1;
    assert.deepEqual(step().move,[0,0]);
    r.heading=Math.atan2(uy,ux);
    r.transform_progress=.9;
    assert.deepEqual(step().move,[0,0]);
    r.transform_progress=1;
    const fit=tunnelFit(f,r),offset=(fit.passage-fit.width)/2+.01;
    r.x-=uy*offset;r.y+=ux*offset;
    const nudge=step().move;
    assert.ok(Math.abs(nudge[0]*ux+nudge[1]*uy)<1e-8);
    assert.ok(nudge[1]*ux-nudge[0]*uy<0);
    place(r,0);
    const action=step();
    assert.ok(action.move[0]*ux+action.move[1]*uy>0);
    place(r,d/2);
    const ahead=robot(2736,team,4);
    place(ahead,d/2+r.radius+ahead.radius+.04);
    f.robots.push(ahead);
    for(const direction of [1,-1]){
      ahead.vx=direction*ux;ahead.vy=direction*uy;
      assert.equal(step().brake,true);
    }
    f.robots.pop();
    assert.equal(step().transform,true);
    place(r,d);
    assert.equal(step().transform,false);
    r.transform_progress=.5;
    assert.equal(step().transform,false);
    r.transform_progress=0;
    const target=robot(2736,team==='red'?'blue':'red');
    place(target,d+1);
    f.robots.push(target);
    assert.equal(trainingBot(f,r,memory).fire,false,'no camera sample');
    const command={job:'pin_low',points:[[12.25,4.85],[13.85,4.8]],focus:target.id,watch:[target.x,target.y],visible:[]};
    assert.equal(trainingBot(f,r,new Map(),undefined,command).fire,false,'a report alone cannot authorize fire');
    assert.equal(trainingBot(f,r,new Map(),undefined,{...command,visible:[target.id]}).fire,false,'only the chassis is visible');
    const seen={...command,...detected(target)};
    const acquired=trainingBot(f,r,new Map(),undefined,seen);
    assert.equal(acquired.fire,true);
    assert.deepEqual(acquired.plate_lock,{id:target.id,face:2});
    if(r.role==='infantry'){
      Object.assign(f,{remaining:300,teams:{[team]:{purchased_17:800}}});
      r.last_shot_time=f.time-.1;
      assert.equal(trainingBot(f,r,memory,undefined,seen).fire,false);
      f.remaining=20;
      assert.equal(trainingBot(f,r,memory,undefined,seen).fire,true);
      target.invulnerable=true;
      assert.ok(!trainingBot(f,r,memory,undefined,seen).fire);
    }
  }
});

test('a blocked entrance stops overriding a detour with combat movement',()=>{
  const r=robot(2736),other=robot(2737,'red',4),f=frame(r,other),m=new Mission();
  const goal=[17.2,5.65],path=course(f,r).plan(r,goal,[]);
  const i=path.findIndex(p=>p.link==='tunnel');
  assert.ok(i>0);
  const a=path[i-1].to,b=path[i].to;
  [r.x,r.y]=a;
  other.x=(a[0]+b[0])/2;other.y=(a[1]+b[1])/2;
  m.nav.path=path.slice(i-1);
  m.nav.goal=goal;
  assert.deepEqual(m.nav.drive(f,r,goal).move,[0,0]);
  assert.ok(m.nav.committed(f.time));
  f.time+=3;
  const motion=m.nav.drive(f,r,goal);
  assert.ok(!m.nav.path.some(leg=>leg.to===b&&leg.link==='tunnel'));
  assert.ok(!m.nav.crossing&&motion.move.every(Number.isFinite));
});

test('a blocked RM26 chassis backs out folded even past the normal retry timeout',()=>{
  for(const model of models){
    const r=robot(model),f=frame(r),m=new Mission(),memory=new Map([[r.id,m]]);
    m.goal=[17.2,5.65];
    const path=course(f,r).plan(r,m.goal,[]),i=path.findIndex(p=>p.link==='tunnel');
    const a=path[i-1].to,b=path[i].to;
    m.nav.crossing={a,b,kind:'tunnel'};
    r.x=(a[0]+b[0])/2;r.y=(a[1]+b[1])/2;
    r.transform_progress=1;
    trainingBot(f,r,memory);
    f.time+=8;
    const retry=trainingBot(f,r,memory);
    assert.equal(retry.transform,true);
    assert.equal(retry.fire,false);
    assert.ok(retry.move[0]*(b[0]-a[0])+retry.move[1]*(b[1]-a[1])<0);
    [r.x,r.y]=a;
    assert.equal(trainingBot(f,r,memory).transform,false);
    assert.equal(m.nav.crossing,undefined);
  }
});

test('sentry collects only free supply, including after emptying at an outpost',()=>{
  const r=robot(2775),f=frame(r,robot(2736,'blue')),memory=new Map();
  Object.assign(f,{season:'2027',duration:420,teams:{red:{resources:800,purchased_17:0}}});
  r.ammo=0;
  for(const [time,id] of [[0,'red_supply'],[40,'red_outpost'],[62,'red_outpost']]){
    Object.assign(f,{time,tick:time/dt});
    r.last_raw_zones=[id];
    assert.equal(trainingBot(f,r,memory).buy_ammo,undefined);
    assert.equal(memory.get(r.id).job,'recover');
  }
  r.supply_grants_taken=1;
  r.ammo=rulebook_2027.sentry.supply_grant.amount;
  trainingBot(f,r,memory);
  assert.notEqual(memory.get(r.id).job,'recover');
});

test('dry sentries prioritize the supply card but respect patrols, live reserve and the last grant',()=>{
  for(const team of ['red','blue'])for(const model of [2771,2773,2774,2775,2776]){
    const r=robot(model,team),f=frame(r),memory=new Map();
    Object.assign(f,{season:'2027',duration:420,teams:{[team]:{resources:800,purchased_17:0}}});
    Object.assign(r,{hp:400,max_hp:400,ammo:0,supply_grants_taken:1});
    [r.x,r.y]=local(court,team,[4.9,5.75]);
    const decide=(job,time,reserve=0)=>{
      Object.assign(f,{time,tick:Math.round(time/dt),remaining:f.duration-time});
      const action=trainingBot(f,r,memory,undefined,{job,points:[[10.8,6.25]],visible:[],reserve});
      assert.equal(action.buy_ammo,undefined);
      return memory.get(r.id).job;
    };
    for(const job of ['escort','disrupt','suppress','base','recover_post','siege']){
      assert.equal(decide(job,70),'recover');
      assert.deepEqual(memory.get(r.id).goal,local(court,team,[2.1,12.48]));
    }
    r.commander_marker={time:71,point:local(court,team,[4,6])};
    assert.equal(decide('base',71),'patrol');
    delete r.commander_marker;
    assert.equal(decide('fortress',72,1),'fortress');
    assert.equal(decide('fortress',73),'recover');
    r.supply_grants_taken=5;
    assert.equal(decide('base',370),'recover');
    r.supply_grants_taken=6;
    assert.equal(decide('base',371),'base');
  }
});

test('infantry pace shared purchases, deliveries and paid revivals',()=>{
  const a=robot(2736),b=robot(2737,'red',4),f=frame(a,b),team={resources:800,purchased_17:0};
  Object.assign(f,{season:'2027',duration:420,time:0,tick:0,remaining:420,teams:{red:team}});
  const memory=new Map(),act=r=>trainingBot(f,r,memory);
  for(const r of [a,b]){
    Object.assign(r,{ammo:0,last_raw_zones:['red_supply']});
    assert.deepEqual(act(r).buy_ammo,{remote:false,amount:100});
  }
  team.purchased_17=200;
  a.ammo=100;
  assert.equal(act(a).buy_ammo,undefined);
  Object.assign(f,{time:120,tick:120/dt,remaining:300});
  Object.assign(a,{ammo:10,last_raw_zones:[],last_shot_time:115});
  assert.equal(act(a).buy_ammo,undefined);
  assert.equal(memory.get(a.id).job,'recover');
  a.last_shot_time=114;
  a.ammo=0;
  assert.equal(act(a).buy_ammo,undefined);
  assert.equal(memory.get(a.id).job,'recover');
  Object.assign(f,{time:138,tick:138/dt,remaining:282});
  assert.deepEqual(act(a).buy_ammo,{remote:true,amount:100});
  a.last_raw_zones=['red_base'];
  assert.deepEqual(act(a).buy_ammo,{remote:false,amount:100});
  a.last_raw_zones=[];
  Object.assign(f,{time:120,tick:120/dt,remaining:300});
  a.pending_ammo=[[126,100]];
  assert.equal(act(a).buy_ammo,undefined);
  Object.assign(a,{alive:false,death_time:118.05,respawn_required:22,respawn_progress:1.95,level:1});
  assert.equal(act(a).revive,undefined);
  Object.assign(a,{death_time:118,respawn_progress:2});
  assert.equal(act(a).revive,undefined);
  const instructed=job=>trainingBot(f,a,memory,undefined,{job,points:[],visible:[]});
  assert.equal(instructed('revive_paid').revive,true);
  assert.equal(instructed('revive_free').revive,undefined);
  assert.equal(instructed('revive_confirm').confirm_revive,true);
  a.red_card=true;
  assert.equal(instructed('revive_paid').revive,undefined);
});

test('short supplies keep both infantry able to fight and preserve a return reserve',()=>{
  const a=robot(2736),b=robot(2737,'red',4),f=frame(a,b),memory=new Map();
  const team={resources:500,purchased_17:200};
  Object.assign(f,{season:'2027',duration:420,time:0,tick:0,remaining:420,teams:{red:team}});
  const act=r=>trainingBot(f,r,memory);
  Object.assign(a,{ammo:26,last_raw_zones:[]});
  b.ammo=60;
  assert.equal(act(a).buy_ammo,undefined);
  assert.equal(memory.get(a.id).job,'recover');
  a.last_raw_zones=['red_supply'];
  assert.deepEqual(act(a).buy_ammo,{remote:false,amount:10});
  Object.assign(f,{time:360,remaining:60,tick:360/dt});
  team.purchased_17=940;
  Object.assign(a,{ammo:0});
  Object.assign(b,{ammo:0,last_raw_zones:['red_base']});
  assert.deepEqual(act(a).buy_ammo,{remote:false,amount:30});
  assert.equal(act(b).buy_ammo,undefined);
  team.purchased_17+=30;
  a.ammo=30;
  f.tick+=2;
  assert.deepEqual(act(b).buy_ammo,{remote:false,amount:30});
  team.purchased_17+=30;
  assert.equal(act(b).buy_ammo,undefined);
});

test('UC upper plate burst needs a real measurement and releases the post for the push',()=>{
  const r=robot(2711,'blue',1),f=frame(r),memory=new Map();
  Object.assign(r,{x:11.003,y:9.672,z:.416,hp:493,max_hp:600,ammo:9,max_heat:300,
    launcher:'installed',last_raw_zones:['red_central'],aim:-2.89,pitch:.18});
  Object.assign(f,{time:355,remaining:65,season:'2027',duration:420,teams:{blue:{resources:0,purchased_42:0}}});
  Object.assign(f.bases.red,{x:2.411,y:7.5,hp:5575,armor_open:false});
  const order={job:'siege',points:[[23.55,6.94]],visible:[],watch:[2.411,7.5],fire_target:'red_base',plates:{}};
  const act=()=>trainingBot(f,r,memory,undefined,order);
  assert.equal(act().plate_lock,undefined);
  order.plates.red_base={id:'red_base',face:3,point:[2.545,7.5,.879]};
  assert.equal(act().plate_lock,undefined);
  f.positions.red_outpost.controller='blue';
  const acquire=act();
  assert.equal(acquire.plate_lock.face,3);
  assert.equal(acquire.brake,true);
  Object.assign(r,{aim:acquire.aim,pitch:acquire.pitch});
  assert.equal(act().fire,true);
  f.time+=3;
  assert.notEqual(act().brake,true);
  delete order.plates.red_base;
  assert.equal(act().fire,false);
});

test('an infantry on the base card corrects a blocked angle once and holds it through fire',()=>{
  for(const team of ['red','blue']){
    const r=robot(2733,team,4),f=frame(r),m=new Mission(),enemy=team==='red'?'blue':'red';
    const card=enemy+'_base',lane=[23.55,6.94];
    const order={job:'siege',points:[lane],visible:[],fire_target:card};
    f.bases[enemy].armor_open=true;
    f.positions[enemy+'_outpost'].controller=team;
    f.time=304;
    [r.x,r.y]=local(f.court,team,[23.5973,6.8112]);
    Object.assign(r,{ammo:16,last_raw_zones:[card],last_shot_time:303.9});
    const act=()=>m.decide(f,r,false,undefined,order);
    act();
    assert.deepEqual(m.goal,local(f.court,team,lane));
    f.time+=2;
    const move=act().move;
    const sight=local(f.court,team,[23.98,7.28]);
    assert.ok(Math.hypot(...move)>0);
    assert.deepEqual(m.goal,sight);
    [r.x,r.y]=sight;
    r.last_shot_time=f.time;
    act();
    assert.deepEqual(m.goal,sight);
    m.decide(f,r,false,undefined,{job:'base',points:[[3.85,7.5]],visible:[]});
    assert.equal(m.job,'base');
  }
});

test('the last close-range burst waits for the gun to settle except for a finish',()=>{
  const r=robot(2711,'red',1),f=frame(r),memory=new Map();
  Object.assign(r,{x:19.9,y:7.5,vx:.6,hp:600,max_hp:600,ammo:4,max_heat:300,
    launcher:'installed',aim:0,pitch:0});
  Object.assign(f,{time:300,remaining:120,season:'2027',duration:420,teams:{red:{resources:0,purchased_42:0}}});
  f.positions.blue_outpost.controller='red';
  Object.assign(f.bases.blue,{x:25.589,y:7.5,hp:5000,armor_open:true});
  const order={job:'siege',points:[[23.05,7.416]],visible:[],fire_target:'blue_base',
    plates:{blue_base:{id:'blue_base',face:1,point:[25.455,7.5,.25]}}};
  const act=()=>trainingBot(f,r,memory,undefined,order);
  const aligned=()=>{
    const {aim,pitch}=act();
    Object.assign(r,{aim,pitch});
    return act().fire;
  };
  assert.equal(aligned(),false);
  f.remaining=6;
  assert.equal(aligned(),true);
  f.remaining=120;
  f.bases.blue.hp=200;
  assert.equal(aligned(),true);
  f.bases.blue.hp=5000;
  r.x=23.05;
  r.last_raw_zones=['blue_base'];
  assert.equal(aligned(),false);
  r.vx=0;
  assert.equal(aligned(),true);
});

test('UC refuses an unassigned plate and never substitutes a nearer robot',()=>{
  const r=robot(2733),near=robot(2736,'blue'),far=robot(2774,'blue'),f=frame(r,near);
  Object.assign(r,{x:4.9,y:5.75,hp:300,max_hp:300,aim:0,pitch:0});
  Object.assign(near,{x:6.5,y:5.75,id:'blue-3'});
  Object.assign(far,{x:8.5,y:5.75,id:'blue-7'});
  f.robots.push(far);
  Object.assign(f,{remaining:300,teams:{red:{purchased_17:0,resources:100}}});
  const order={job:'push',points:[[17.2,5.65]],visible:[near.id,far.id],plates:detected(near).plates};
  const act=()=>trainingBot(f,r,new Map(),undefined,order);
  assert.equal(act().fire,false);
  order.fire_target=far.id;
  assert.equal(act().fire,false);
  assert.equal(act().plate_lock,undefined);
  Object.assign(order.plates,detected(far).plates);
  assert.equal(act().plate_lock.id,far.id);
  order.fire_target=near.id;
  assert.equal(act().plate_lock.id,near.id);
});

test('UC balance infantry spin in place, turn to pursue and retreat on low health',()=>{
  for(const model of [305,2735]){
    const r=robot(model),target=robot(2736,'blue'),f=frame(r,target);
    Object.assign(r,{x:4.9,y:5.75,hp:300,max_hp:300,aim:0,pitch:0,armor_hit_times:[4]});
    Object.assign(target,{x:7.9,y:5.75,hp:300,max_hp:300});
    Object.assign(f,{remaining:300,teams:{red:{purchased_17:0,resources:100}}});
    const order={job:'capture',points:[[17.2,5.65]],watch:null,...detected(target),focus:target.id};
    const act=()=>trainingBot(f,r,new Map(),undefined,order);
    r.supercap_energy_j=900;
    const spin=act();
    assert.deepEqual(spin.move,[0,0]);
    assert.equal(spin.yaw_rate,12);
    assert.equal(spin.yaw_boost,1);
    assert.equal(spin.power,200);
    r.supercap_energy_j=0;
    assert.equal(act().yaw_boost,undefined);
    assert.equal(act().power,undefined);
    order.pursue=target.id;
    const chase=act();
    assert.ok(chase.move[0]>.5&&chase.yaw_rate===undefined);
    r.hp=50;
    const leave=act();
    assert.ok(leave.move[1]>0&&leave.yaw_rate===undefined);
  }
});

test('UC squad holds its assigned stop across supply and pursuit pressure until released',()=>{
  for(const team of ['red','blue']){
    const r=robot(305,team),foe=robot(2736,team==='red'?'blue':'red'),f=frame(r,foe),memory=new Map();
    Object.assign(f,{season:'2027',duration:420,time:250,remaining:170,teams:{[team]:{resources:500,purchased_17:200}}});
    Object.assign(r,{hp:300,max_hp:300,aim:r.heading,pitch:0,ammo:22});
    [r.x,r.y]=local(court,team,[4.9,5.75]);
    [foe.x,foe.y]=local(court,team,[7.9,5.75]);
    const points=[[4.9,5.75],[17.2,5.65]],order={points,pursue:foe.id,...detected(foe)};
    for(const job of ['rally','regroup','push','cover','capture','hold','disrupt','escort']){
      for(const dt of [0,6,21]){
        f.time+=dt;
        const a=trainingBot(f,r,memory,undefined,{job,...order});
        assert.deepEqual(memory.get(r.id).goal,[r.x,r.y],team+' '+job);
        assert.equal(memory.get(r.id).job,job);
        assert.deepEqual(a.move,[0,0]);
        assert.equal(a.buy_ammo,undefined);
      }
    }
    const released=trainingBot(f,r,memory,undefined,{...order,job:'push',points:[points[1]]});
    assert.deepEqual(memory.get(r.id).goal,local(court,team,points[1]));
    assert.ok(Math.hypot(...released.move)>.5);
    r.ammo=0;
    for(const job of ['disrupt','escort'])for(const zones of [[],[team+'_supply']]){
      r.last_raw_zones=zones;
      const a=trainingBot(f,r,memory,undefined,{job,...order});
      assert.equal(memory.get(r.id).job,job);
      assert.equal(a.buy_ammo,undefined);
    }
  }
});

test('UC artillery navigates without local purchases, spin or target diversion',()=>{
  for(const model of [2711,2712]){
    const r=robot(model,'red',1),foe=robot(2736,'blue'),f=frame(r,foe),memory=new Map();
    Object.assign(f,{season:'2027',time:280,remaining:140,teams:{red:{resources:1000,purchased_42:0}},assemblies:{red:{stage:'idle'}}});
    Object.assign(r,{x:4.9,y:5.75,hp:600,max_hp:600,launcher:'installed',ammo:2,
      aim:0,pitch:0,armor_hit_times:[280],last_raw_zones:['red_base']});
    Object.assign(foe,{x:7.5,y:5.75});
    const points=[[8.4,10.5]];
    const a=trainingBot(f,r,memory,undefined,{job:'artillery',points,...detected(foe)});
    assert.equal(memory.get(r.id).job,'artillery');
    assert.deepEqual(memory.get(r.id).goal,points[0]);
    assert.ok(Math.hypot(...a.move)>0);
    assert.equal(a.buy_ammo,undefined);
    assert.equal(a.yaw_rate,undefined);
    assert.equal(a.fire,false);
    r.ammo=20;
    const b=trainingBot(f,r,memory,undefined,{job:'screen',points,visible:[]});
    assert.equal(b.yaw_rate,undefined);
    r.hp=100;
    trainingBot(f,r,memory,undefined,{job:'artillery',points,...detected(foe)});
    assert.equal(memory.get(r.id).job,'recover');
  }
});

test('all ground models separate after an armour hit and TDT weaves on approach',()=>{
  const {Defense}=require('../frontend/src/mobile/defense.ts');
  for(const model of require('../player/catalog.json').health.seasons['2027'].legal_models){
    const role=robot_designs[model].role;
    if(role==='aerial')continue;
    const r=robot(model,'red',role==='heavy'?1:role==='sentry'?7:3);
    const target=robot(2733,'blue'),f=frame(r,target),defense=new Defense();
    Object.assign(r,{x:4.9,y:5.75,armor_hit_times:[4],death_time:-1000});
    Object.assign(target,{x:6.5,y:5.75});
    const a=defense.react(f,r,[.8,0],target,model===2712);
    assert.ok(a.move[0]<0&&a.yaw_rate>0,model+' '+JSON.stringify(a));
    if(model===2712)assert.equal(a.fire,false);
    f.time=6;
    assert.equal(defense.react(f,r,[.8,0],undefined,false).yaw_rate,undefined);
    if(model!==2774)continue;
    target.x=r.x+6;
    const sample=t=>{f.time=t;return defense.react(f,r,[.8,0],target,false);};
    assert.ok(Math.abs(sample(7.8).yaw_rate-12)<1e-8);
    assert.ok(Math.abs(sample(9).yaw_rate-7.2)<1e-8);
    const left=sample(6.3).move,right=sample(7.7).move;
    assert.ok(left[0]>0&&right[0]>0&&left[1]>0&&right[1]<0,JSON.stringify({left,right}));
  }
});

test('sentries sweep while searching, then stop the scan on contact',()=>{
  for(const model of [2771,2773,2774,2775,2776]){
    const r=robot(model),f=frame(r),memory=new Map();
    Object.assign(r,{x:4.9,y:5.75,aim:0,hp:200,max_hp:200});
    const act=t=>{f.time=t;return trainingBot(f,r,memory,undefined,f.robots[1]&&{job:'screen',points:[[4.9,5.75]],...detected(f.robots[1])});};
    act(4);
    const first=act(4.3),second=act(4.6);
    assert.ok(first.aim>.4&&!first.fire);
    if([2773,2774,2775].includes(model)){
      assert.equal(first.scan_trim_yaw,0);
      assert.equal(first.pitch,0);
      assert.ok(second.scan_trim_yaw>.05&&second.pitch>.04);
    }
    f.robots.push({...robot(2733,'blue'),x:6.5,y:5.75});
    const lock=act(4.7);
    assert.equal(lock.scan_trim_yaw,undefined);
    assert.ok(lock.move[0]<0,model+' '+JSON.stringify(lock));
    r.hp=20;
    act(4.8);
    assert.equal(memory.get(r.id).job,'recover');
  }
});

test('sentry must actually sweep into the target before locking it',()=>{
  const r=robot(2774),target=robot(2733,'blue'),f=frame(r,target),memory=new Map();
  Object.assign(r,{x:4.9,y:5.75,aim:Math.PI/2,pitch:0,hp:200,max_hp:200});
  Object.assign(target,{x:6.5,y:5.75});
  f.simulation_assumptions=require('../config/rules.json').simulation_assumptions;
  const order={job:'screen',points:[[4.9,5.75]],visible:[target.id]};
  const start=trainingBot(f,r,memory,undefined,order);
  assert.equal(start.fire,false);
  assert.equal(start.scan_trim_yaw,0);
  r.aim=0;
  const lock=trainingBot(f,r,memory,undefined,{...order,...detected(target)});
  assert.equal(lock.scan_trim_yaw,undefined);
  assert.ok(lock.yaw_rate>0);
});
test('loaded heavy waits at home for level three and reuses the outbound travel time',()=>{
  for(const team of ['red','blue']){
    const r=robot(2711,team,1),f=frame(r),mission=new Mission();
    const rack=court.field_geometry.fixtures.find(s=>s.kind==='resource'&&s.team===team);
    const [x,y]=rack.pick_point.map((v,i)=>v-.6*rack.pick_dir[i]);
    Object.assign(r,{arm_count:1,carried_units:2,launcher:'locked',x,y});
    const core={stage:'idle',repeat_cooldown_s:0};
    f.assemblies={[team]:core};
    f.teams={[team]:{completed_difficulties:[],energy_units_left:3}};
    f.rulebook_rules.assembly=rulebook_2027.assembly;
    const step=time=>{f.time=time;return mission.decide(f,r)};
    step(15);
    const dock=mission.goal;
    const [fx,fy]=court.assembly_frames[team].x_axis;
    r.x=dock[0]+.3*fx;
    r.y=dock[1]+.3*fy;
    const approach=step(25);
    assert.equal(approach.heading,Math.atan2(fy,fx));
    assert.ok(approach.move[0]*fx+approach.move[1]*fy<0);
    [r.x,r.y]=dock;
    assert.equal(step(25).assembly,1);
    f.teams[team].completed_difficulties=[1];
    core.stage='complete';
    for(const hand of [false,true]){
      Object.assign(r,{carried_units:hand?0:1,unit_pickup:hand?{stage:'carrying',from_bay:false}:null});
      assert.deepEqual(step(35).move,[0,0]);
      assert.deepEqual(mission.goal,[r.x,r.y]);
    }
    assert.equal(step(rulebook_2027.assembly.unlock_times_s[1]).assembly,2);
    Object.assign(r,{x,y,carried_units:1,unit_pickup:null});
    f.teams[team].completed_difficulties=[1,2];
    core.stage='complete';
    const unlock=rulebook_2027.assembly.unlock_times_s[2];
    assert.deepEqual(step(unlock-11).move,[0,0]);
    assert.deepEqual(mission.goal,[x,y]);
    step(unlock-10);
    assert.equal(mission.job,'assembly');
    assert.ok(dist(mission.goal,[x,y])>1);
    [r.x,r.y]=mission.goal;
    assert.equal(step(unlock-1).assembly,undefined);
    assert.equal(step(unlock).assembly,3);
    Object.assign(core,{difficulty:3,stage:'inserting',operation:'flipping',attempt:1,operation_progress:.9,
      rotation:0,confirm_progress_s:0,current_pose:[-.042,.299,.5,1.677,88.406,2.394],
      inserted:.1,lifted:.1,flipped:81,cores:[{target_rotation:85}],blocked_reason:'arm_out_of_reach'});
    step(unlock+1);
    const correction=step(unlock+2.6);
    assert.ok(Math.hypot(...correction.move)>0);
    core.blocked_reason=null;
    const resumed=step(unlock+2.7);
    assert.deepEqual(resumed.move,[0,0]);
    assert.equal(resumed.assembly_flip,true);
  }
});
