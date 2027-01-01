const {test}=require('node:test');
const assert=require('node:assert/strict');
const {robot_designs,rulebook_2027,maps,dt}=require('../config/rules.json');
const {Mission}=require('../frontend/src/mobile/missions.ts');
const {trainingBot}=require('../frontend/src/mobile/training.ts');
const {Navigator,course,tunnelFit,local,dist}=require('../frontend/src/mobile/routes.ts');

const models=[2736,2737,2738,2775,2776];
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
    robot_models:{...robot_designs},rulebook_rules:{terrain_geometry:{...rulebook_2027.terrain_geometry}}};
}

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
    assert.equal(trainingBot(f,r,memory).fire,true);
    const command={job:'pin_low',points:[[12.25,4.85],[13.85,4.8]],focus:target.id,watch:[target.x,target.y],visible:[]};
    assert.equal(trainingBot(f,r,new Map(),undefined,command).fire,false,'a report alone cannot authorize fire');
    assert.equal(trainingBot(f,r,new Map(),undefined,{...command,visible:[target.id]}).fire,true);
    if(r.role==='infantry'){
      Object.assign(f,{remaining:300,teams:{[team]:{purchased_17:800}}});
      r.last_shot_time=f.time-.1;
      assert.equal(trainingBot(f,r,memory).fire,false);
      f.remaining=20;
      assert.equal(trainingBot(f,r,memory).fire,true);
      target.invulnerable=true;
      assert.ok(!trainingBot(f,r,memory).fire);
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
  Object.assign(f,{season:'2027',teams:{red:{resources:800,purchased_17:0}}});
  r.ammo=0;
  for(const [time,id] of [[0,'red_supply'],[40,'red_outpost'],[62,'red_outpost']]){
    Object.assign(f,{time,tick:time/dt});
    r.last_raw_zones=[id];
    assert.equal(trainingBot(f,r,memory).buy_ammo,undefined);
  }
  assert.equal(memory.get(r.id).job,'recover');
  r.supply_grants_taken=1;
  trainingBot(f,r,memory);
  assert.notEqual(memory.get(r.id).job,'recover');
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
  assert.equal(act(a).revive,true);
  team.resources=479;
  assert.equal(act(a).revive,undefined);
  team.resources=800;
  a.respawn_progress=15;
  assert.equal(act(a).revive,undefined);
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
    assert.ok(Math.abs(sample(7.8).yaw_rate-6.16)<1e-8);
    assert.ok(Math.abs(sample(9).yaw_rate-2.64)<1e-8);
    const left=sample(6.3).move,right=sample(7.7).move;
    assert.ok(left[0]>0&&right[0]>0&&left[1]>0&&right[1]<0,JSON.stringify({left,right}));
  }
});

test('sentries sweep while searching, then stop the scan on contact',()=>{
  for(const model of [2771,2773,2774,2775,2776]){
    const r=robot(model),f=frame(r),memory=new Map();
    Object.assign(r,{x:4.9,y:5.75,aim:0,hp:200,max_hp:200});
    const act=t=>{f.time=t;return trainingBot(f,r,memory);};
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
  const start=trainingBot(f,r,memory);
  assert.equal(start.fire,false);
  assert.equal(start.scan_trim_yaw,0);
  r.aim=0;
  const lock=trainingBot(f,r,memory);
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
  }
});
