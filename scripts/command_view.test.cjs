const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const ts=require('typescript'),THREE=require('three');

function commandView(now){
  const scope={exports:{},require,performance:{now}};
  const src=fs.readFileSync(path.join(__dirname,'../frontend/src/commandView.ts'),'utf8');
  vm.runInNewContext(ts.transpileModule(src,{compilerOptions:{
    module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022
  }}).outputText,scope);
  return new scope.exports.CommandView();
}

function renderer(scene,capture){
  let target=null;
  return {
    extensions:{has:()=>true},
    getRenderTarget:()=>target,
    setRenderTarget:value=>{target=value;},
    clear(){},
    warmups:0,
    compile(world,lens){
      assert.equal(world,scene);
      assert.ok(lens.isPerspectiveCamera);
      this.warmups++;this.warmedTarget=target;
    },
    displays:0,
    render(world,eye){
      if(world===scene)return capture(eye,target);
      assert.equal(target,null);
      this.displays++;
      this.screen=world.children[0];
    }
  };
}

test('hangar lens takes the latest mouse angles on each exposure and never coasts',()=>{
  let now=0;
  const view=commandView(()=>now),scene=new THREE.Scene();
  let pose;
  const gl=renderer(scene,eye=>{pose=[eye.rotation.x,eye.rotation.y];});
  const frame={court:{width:28,height:15},robots:[]};
  for(const team of ['red','blue']){
    const hangar={id:team+'-6',team,x:13,y:8,radius:.2,drones:[{state:'docked',dock:[13,8,2]}]};
    const gimbal={mode:'hangar',yaw:0,pitch:-.24};
    const draw=()=>view.draw(gl,scene,frame,hangar,1440,900,gimbal);
    draw();
    for(const yaw of [2.8,-1.4,0]){
      const held=pose;
      Object.assign(gimbal,{yaw,pitch:yaw/3});
      draw();
      assert.equal(pose,held);
      now+=34;
      draw();
      const expected=[gimbal.pitch,-Math.PI/2-((team==='red'?0:Math.PI)+yaw)];
      assert.deepEqual(pose,expected);
      for(const delta of [8,16,33,550]){
        now+=delta;
        draw();
        assert.deepEqual(pose,expected);
      }
    }
  }
});

test('all three side lenses clear the chassis and posts on either team throughout pan and tilt',()=>{
  const rules=require('../config/rules.json'),court=rules.maps.rmuc2027;

  let now=0;
  const view=commandView(()=>now),scene=new THREE.Scene();
  const posts=court.obstacles.filter(o=>o.id==='rune_post');
  assert.equal(posts.length,2);
  for(const team of ['red','blue']){
    const slot='2761';
    const bay=court.hangars[team],model=rules.robot_designs[slot];
    const [w,d,h]=model.chassis_size_m,roof=bay.z+h+.01+model.drone.radius_m;
    const hangar={...bay,id:team+'-6',team,model_slot:Number(slot),radius:Math.hypot(w,d)/2,
      drones:[{state:'docked',dock:[bay.x,bay.y,roof]}]};
    const mesh=new THREE.Group();
    mesh.name='robot:'+hangar.id;
    scene.add(mesh);
    for(let side=0;side<3;side++){
    let centre;
    const gl=renderer(scene,eye=>{
      assert.ok(mesh.visible);
      if(!centre)centre=eye.position.clone();
      assert.ok(eye.position.equals(centre));
      const x=centre.x+court.width/2,y=centre.z+court.height/2;
      const extent=eye.near*Math.hypot(1,Math.tan(eye.fov*Math.PI/360)*Math.hypot(1,eye.aspect));
      const yaw=bay.yaw+(side-1)*Math.PI/2;
      const out=(x-bay.x)*Math.cos(yaw)+(y-bay.y)*Math.sin(yaw);
      assert.ok(out>Math.max(w,d)/2+extent);
      assert.ok(centre.y>bay.z&&centre.y<bay.z+h);
      const inward=(x-bay.x)*(court.rune.x-bay.x)+(y-bay.y)*(court.rune.y-bay.y);
      assert.ok(inward<.001);
      for(const p of posts)assert.ok(Math.hypot(x-p.x-p.w/2,y-p.y-p.h/2)>Math.hypot(p.w,p.h)/2+extent);
    });
    for(let i=0;i<16;i++)for(const pitch of [-Math.PI/2,-.24,0,Math.PI/2]){
      now+=34;
      view.draw(gl,scene,{court,robots:[hangar]},hangar,2560,1080,{mode:'hangar',side,yaw:i*Math.PI/8,pitch});
    }
    }
    scene.remove(mesh);
  }
});

test('2764 uses one central lens for multiple turns before, during and after deployment',()=>{
  const court=require('../config/rules.json').maps.rmuc2027;
  let now=0;
  const view=commandView(()=>now),scene=new THREE.Scene();
  for(const team of ['red','blue']){
    const bay=court.hangars[team],drone={state:'docked',deck_time:0};
    const hangar={...bay,id:team+'-6',team,model_slot:2764,drones:[drone]};
    const centre=new THREE.Vector3(bay.x-court.width/2-.0095*Math.cos(bay.yaw),
      bay.z+.287,bay.y-court.height/2-.0095*Math.sin(bay.yaw));
    let exposures=0;
    for(const t of [0,2.44,2.85])for(let i=-24;i<=24;i++){
      const yaw=i*Math.PI/6,pitch=.32*Math.cos(yaw);
      const gl=renderer(scene,eye=>{
        exposures++;
        assert.ok(eye.position.distanceTo(centre)<1e-9);
        assert.ok(Math.abs(eye.rotation.y+Math.PI/2+bay.yaw+yaw)<1e-9);
        assert.equal(eye.rotation.x,pitch);
      });
      now+=34;
      drone.deck_time=t;
      view.draw(gl,scene,{court,robots:[hangar]},hangar,1440,900,{mode:'hangar',side:Math.abs(i)%3,yaw,pitch});
    }
    assert.equal(exposures,147);
  }
});

test('the stabilized video lens stays inside the guard through a sharp rebound',()=>{
  let now=0;
  const scene=new THREE.Scene(),view=commandView(()=>now),body=new THREE.Group();
  body.name='red-6-d1';
  scene.add(body);
  const hangar={team:'red',drones:[{id:body.name,index:1,battery_wh:1,state:'flying',vx:4,vy:0}]};
  let exposures=0;
  const gl=renderer(scene,eye=>{
    exposures++;
    assert.ok(!body.visible);
    assert.ok(eye.position.equals(body.position));
  });
  for(const x of [-.3,-.2,-.13,-.22]){
    body.position.set(x,2.2,.4);
    view.draw(gl,scene,{court:require('../config/rules.json').maps.rmuc2027},hangar,1440,900,{mode:'wall'});
    assert.ok(body.visible);
    now+=67;
  }
  assert.equal(exposures,4);
});

function flyingFleet(scene){
  const hangar=new THREE.Group();
  hangar.name='robot:red-6';
  scene.add(hangar);
  return {id:'red-6',team:'red',drones:[1,2,3,4].map(index=>{
    const body=new THREE.Group();
    body.name='red-6-d'+index;
    body.position.x=index;
    scene.add(body);
    return {id:body.name,index,battery_wh:1,state:'flying',vx:4,vy:0};
  })};
}

test('30 Hz colour gimbal and four synchronized 15 Hz monochrome feeds keep fixed pixel sizes',()=>{
  const court=require('../config/rules.json').maps.rmuc2027;
  for(const hz of [60,75,144])for(const wall of [false,true]){
    let now=0,darts=0;
    const scene=new THREE.Scene(),view=commandView(()=>now),hangar=flyingFleet(scene);
    const shots=[[],[],[],[]],targets=new Set();
    const gl=renderer(scene,(eye,target)=>{
      targets.add(target);
      assert.deepEqual([target.width,target.height],wall?[384,216]:[1280,720]);
      assert.equal(eye.aspect,16/9);
      assert.equal(target.scissorTest,wall);
      const i=wall?eye.position.x-1:0;
      shots[i].push(now);
      const rect=wall?[i%2*192,i<2?108:0,192,108]:[0,0,1280,720];
      assert.deepEqual(target.viewport.toArray(),rect);
      if(wall)assert.deepEqual(target.scissor.toArray(),rect);
    });
    const gimbal={mode:wall?'wall':'hangar',yaw:0,pitch:0,dartCamera:{draw(_gl,_scene,_frame,_hangar,ms){
      assert.equal(ms,now);
      darts++;
    }}};
    for(let i=0;i<hz*2;i++){
      now=i*1000/hz;
      view.draw(gl,scene,{court},hangar,i<hz?2560:960,i<hz?1080:600,gimbal);
    }
    assert.equal(targets.size,1);
    assert.equal(gl.warmups,1);
    assert.ok(targets.has(gl.warmedTarget));
    assert.equal(gl.displays,2*hz);
    assert.equal(gl.screen.material.uniforms.wall.value,wall);
    assert.equal(gl.screen.material.uniforms.picture.value,gl.warmedTarget.texture);
    assert.equal(darts,2*hz);
    assert.equal(shots[0].length,wall?30:60);
    if(wall)for(const other of shots.slice(1))assert.deepEqual(other,shots[0]);
    const disposed=[];
    for(const resource of [...targets,gl.screen.geometry,gl.screen.material]){
      resource.addEventListener('dispose',()=>disposed.push(resource));
    }
    view.dispose();
    assert.equal(disposed.length,3);
  }
});

test('map keeps the same light count without exposing impacts and restores effects after the cut',()=>{
  const view=commandView(()=>0),scene=new THREE.Scene(),group=new THREE.Group();
  group.name='command-effects';
  const plume=new THREE.Object3D(),empty=new THREE.Object3D(),flash=new THREE.PointLight(0xffffff,2.75);
  empty.visible=false;group.add(plume,empty,flash);scene.add(group);
  const frame={court:{width:28,height:15},robots:[]},hangar={id:'red-6',team:'red'};
  for(const fail of [false,true]){
    const gl=renderer(scene,()=>{
      const lights=[];scene.traverseVisible(o=>{if(o.isLight)lights.push(o);});
      assert.deepEqual(lights,[flash]);assert.equal(flash.intensity,0);
      assert.equal(plume.visible,false);assert.equal(empty.visible,false);
      if(fail)throw Error('map render interrupted');
    });
    const draw=()=>view.draw(gl,scene,frame,hangar,1440,900,{mode:'map'});
    if(fail)assert.throws(draw,/map render interrupted/);else draw();
    assert.equal(flash.intensity,2.75);assert.equal(plume.visible,true);assert.equal(empty.visible,false);
  }
});

test('cuts and fleet loss refresh immediately, map and deck bypass the video clock',()=>{
  const court=require('../config/rules.json').maps.rmuc2027;
  let now=0;
  const scene=new THREE.Scene(),view=commandView(()=>now),hangar=flyingFleet(scene);
  const shots=[];
  const gl=renderer(scene,(eye,target)=>shots.push(target?target.viewport.z:eye.fov??'map'));
  const draw=(mode,side=0)=>view.draw(gl,scene,{court,robots:[hangar]},hangar,1440,900,{mode,side,yaw:0,pitch:0});
  draw('hangar');draw('hangar');draw('hangar',1);
  draw('wall');draw('wall');
  for(const drone of hangar.drones)drone.state='disabled';
  draw('wall',1);
  assert.equal(gl.screen.material.uniforms.wall.value,false);
  draw('map');draw('map');draw('hangar',1);draw('deck');draw('deck');draw('hangar',1);
  assert.deepEqual(shots,[1280,1280,192,192,192,192,1280,'map','map',1280,52,52,1280]);
  now=10000;
  draw('hangar',1);draw('hangar',1);
  assert.equal(shots.length,14);
});

test('launcher cuts stay team-local and live during loading while keeping the flight monitor connected',()=>{
  const court=require('../config/rules.json').maps.rmuc2027;
  const scene=new THREE.Scene(),view=commandView(()=>0);
  const teams=['red','blue'],bays={};
  for(const team of teams){
    const station=bays[team]=new THREE.Group();
    station.name='DartStation_'+team;
    station.rotation.set(-.026,team==='red'?0:-Math.PI,0,'YXZ');
    station.position.set(team==='red'?-13:13,.23,team==='red'?-6:6);
    scene.add(station);
  }
  let eye,frames=0,feeds=0;
  const gl=renderer(scene,(lens,target)=>{assert.equal(target,null);eye=lens;frames++;});
  gl.toneMappingExposure=1.03;
  for(const team of teams){
    const gimbal={mode:'launcher',yaw:.45,pitch:-.2,side:1,dartCamera:{draw(){feeds++}}};
    const hangar={team,drones:[{state:'disabled'}]};
    const draw=(gate,w,h)=>view.draw(gl,scene,{court,darts:{[team]:{gate,phase:'opening'}}},hangar,w,h,gimbal);
    const station=bays[team];
    draw(.25,1440,900);
    assert.ok(station.worldToLocal(eye.position.clone()).x>1);
    for(const [w,h] of [[1440,900],[896,414],[1024,768]]){
      draw(1,w,h);
      assert.equal(gl.toneMappingExposure,1.03);
      eye.updateMatrixWorld();
      const local=station.worldToLocal(eye.position.clone());
      assert.ok(local.x<0&&local.z>0);
      for(const point of [[-.276,.574,0],[-.267,.432,0],[-.123,.49,0],[-.38,.35,0]]){
        const p=station.localToWorld(new THREE.Vector3(...point)).project(eye);
        assert.ok(Math.abs(p.x)<.8&&Math.abs(p.y)<.8&&p.z>-1&&p.z<1,JSON.stringify(p));
      }
    }
    assert.deepEqual([gimbal.yaw,gimbal.pitch,gimbal.side],[.45,-.2,1]);
  }
  assert.equal(frames,8);
  assert.equal(feeds,frames);
  assert.equal(gl.displays,0);
});

test('deck camera keeps each climbing rotor below the scoreboard',()=>{
  const rules=require('../config/rules.json'),court=rules.maps.rmuc2027;
  const scene=new THREE.Scene(),radius=rules.robot_designs[2761].drone.radius_m;
  for(const team of ['red','blue']){
    let now=0,cam;
    const bay=court.hangars[team],view=commandView(()=>now);
    const gl={render:(_,eye)=>{cam=eye;}};
    const drone={state:'docked',flight_phase:'dispatch',phase_until:1};
    const hangar={team,drones:[drone]};
    for(let i=1;i<=60;i++){
      now=i*1000/60;
      view.draw(gl,scene,{court,time:now/1000},hangar,1440,900,{mode:'deck'});
    }
    cam.updateMatrixWorld();
    const sn=Math.sin(bay.yaw),cs=Math.cos(bay.yaw);
    for(const x of [-.075,.075])for(const y of [-.075,.075])for(let i=0;i<16;i++){
      const angle=i*Math.PI/8;
      const top=new THREE.Vector3(
        bay.x-court.width/2+x*sn+y*cs+radius*Math.cos(angle),
        2.25+.4*radius,
        bay.y-court.height/2-x*cs+y*sn+radius*Math.sin(angle)
      ).project(cam);
      assert.ok(top.y<.66 && top.y>-.95 && Math.abs(top.x)<.98,JSON.stringify(top));
    }
  }
});
