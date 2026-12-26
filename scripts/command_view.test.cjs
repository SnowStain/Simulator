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

test('hangar lens uses the current mouse angles on the first draw and never coasts',()=>{
  let now=0;
  const view=commandView(()=>now),scene=new THREE.Scene();
  let pose;
  const gl={render:(_,eye)=>{pose=[eye.rotation.x,eye.rotation.y];}};
  const frame={arena:{width:28,height:15},robots:[]};
  for(const team of ['red','blue']){
    const hangar={id:team+'-6',team,x:13,y:8,radius:.2,drones:[{state:'docked',dock:[13,8,2]}]};
    const gimbal={mode:'hangar',yaw:0,pitch:-.24};
    const draw=()=>view.draw(gl,scene,frame,hangar,1440,900,gimbal);
    draw();
    for(const yaw of [2.8,-1.4,0]){
      now+=8;
      Object.assign(gimbal,{yaw,pitch:yaw/3});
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
  const rules=require('../config/rules.json'),arena=rules.maps.rmuc2027;

  const view=commandView(()=>10),scene=new THREE.Scene();
  const posts=arena.obstacles.filter(o=>o.id==='rune_post');
  assert.equal(posts.length,2);
  for(const team of ['red','blue'])for(const slot of ['2761','2762','2763']){
    const bay=arena.hangars[team],model=rules.robot_designs[slot];
    const [w,d,h]=model.chassis_size_m,roof=bay.z+h+.01+model.drone.radius_m;
    const hangar={...bay,id:team+'-6',team,radius:Math.hypot(w,d)/2,
      drones:[{state:'docked',dock:[bay.x,bay.y,roof]}]};
    const mesh=new THREE.Group();
    mesh.name='robot:'+hangar.id;
    scene.add(mesh);
    for(let side=0;side<3;side++){
    let centre;
    const gl={render:(_,eye)=>{
      assert.ok(mesh.visible);
      if(!centre)centre=eye.position.clone();
      assert.ok(eye.position.equals(centre));
      const x=centre.x+arena.width/2,y=centre.z+arena.height/2;
      const extent=eye.near*Math.hypot(1,Math.tan(eye.fov*Math.PI/360)*Math.hypot(1,eye.aspect));
      const yaw=bay.yaw+(side-1)*Math.PI/2;
      const out=(x-bay.x)*Math.cos(yaw)+(y-bay.y)*Math.sin(yaw);
      assert.ok(out>Math.max(w,d)/2+extent);
      assert.ok(centre.y>bay.z&&centre.y<bay.z+h);
      const inward=(x-bay.x)*(arena.rune.x-bay.x)+(y-bay.y)*(arena.rune.y-bay.y);
      assert.ok(inward<.001);
      for(const p of posts)assert.ok(Math.hypot(x-p.x-p.w/2,y-p.y-p.h/2)>Math.hypot(p.w,p.h)/2+extent);
    }};
    for(let i=0;i<16;i++)for(const pitch of [-Math.PI/2,-.24,0,Math.PI/2]){
      view.draw(gl,scene,{arena,robots:[hangar]},hangar,2560,1080,{mode:'hangar',side,yaw:i*Math.PI/8,pitch});
    }
    }
    scene.remove(mesh);
  }
});

test('the stabilized video lens stays inside the guard through a sharp rebound',()=>{
  let now=0;
  const scene=new THREE.Scene(),view=commandView(()=>now),body=new THREE.Group();
  body.name='red-6-d1';
  scene.add(body);
  const hangar={team:'red',drones:[{id:body.name,index:1,battery_wh:1,state:'flying',vx:4,vy:0}]};
  const gl={clear(){},setScissorTest(){},setViewport(){},setScissor(){},render:(_,eye)=>{
    assert.ok(!body.visible);
    assert.ok(eye.position.equals(body.position));
  }};
  for(const x of [-.3,-.2,-.13,-.22]){
    body.position.set(x,2.2,.4);
    view.draw(gl,scene,{arena:require('../config/rules.json').maps.rmuc2027},hangar,1440,900,{mode:'wall'});
    assert.ok(body.visible);
    now+=16;
  }
});

test('deck camera keeps each climbing rotor below the scoreboard',()=>{
  const rules=require('../config/rules.json'),arena=rules.maps.rmuc2027;
  const scene=new THREE.Scene(),radius=rules.robot_designs[2761].drone.radius_m;
  for(const team of ['red','blue']){
    let now=0,cam;
    const bay=arena.hangars[team],view=commandView(()=>now);
    const gl={render:(_,eye)=>{cam=eye;}};
    const drone={state:'docked',flight_phase:'dispatch',phase_until:1};
    const hangar={team,drones:[drone]};
    for(let i=1;i<=60;i++){
      now=i*1000/60;
      view.draw(gl,scene,{arena,time:now/1000},hangar,1440,900,{mode:'deck'});
    }
    cam.updateMatrixWorld();
    const sn=Math.sin(bay.yaw),cs=Math.cos(bay.yaw);
    for(const x of [-.075,.075])for(const y of [-.075,.075])for(let i=0;i<16;i++){
      const angle=i*Math.PI/8;
      const top=new THREE.Vector3(
        bay.x-arena.width/2+x*sn+y*cs+radius*Math.cos(angle),
        2.25+.4*radius,
        bay.y-arena.height/2-x*cs+y*sn+radius*Math.sin(angle)
      ).project(cam);
      assert.ok(top.y<.66 && top.y>-.95 && Math.abs(top.x)<.98,JSON.stringify(top));
    }
  }
});
