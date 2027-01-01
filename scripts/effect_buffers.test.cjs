const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),ts=require('typescript');
const THREE=require('three');
const deps={three:THREE,'./player/options':{options:{effects:'high'}}};
function load(file,extra=''){
  const source=fs.readFileSync(path.join(__dirname,'../frontend/src',file),'utf8');
  const scope={exports:{},require:id=>deps[id]??require(id),performance};
  vm.runInNewContext(ts.transpileModule(source+extra,{compilerOptions:{
    module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX
  }}).outputText,scope);
  return scope.exports;
}

test('shot lookup shares the snapshot pair and refreshes on a seek or replacement',()=>{
  for(const name of ['types','collisionFlashes','terrain','ricochets','world'])deps['./'+name]=load(name+'.ts');
  const {shotIndex}=load('effects.tsx');
  const shot=(id,source='red-4',role='infantry')=>({id,source,role});
  const feed={previous:{projectiles:[shot(1),shot(2)]}};
  const frame={tick:20,projectiles:[shot(1),shot(3),shot(4,'blue-4'),shot(5),shot(6,'red-1','hero'),shot(7,'blue-1','heavy')]};
  const ref={current:feed};
  const indexShots=(feed,frame)=>shotIndex(ref).update(frame,feed.previous);
  const index=indexShots(feed,frame);
  ref.current={...feed,frame};
  assert.equal(shotIndex(ref),index);
  assert.notEqual(shotIndex({current:feed}),index);
  assert.equal(indexShots(feed,frame),index);
  assert.equal(index.previous.get(1),feed.previous.projectiles[0]);
  assert.deepEqual(Array.from(index.fresh.get('red-4'),p=>p.id),[3,5]);
  assert.equal(index.fresh.get('blue-4')[0],frame.projectiles[2]);
  assert.equal(index.fresh.size,2);
  feed.previous.projectiles=[shot(3)];
  assert.deepEqual(Array.from(indexShots(feed,frame).fresh.get('red-4'),p=>p.id),[1,5]);
  frame.projectiles=[shot(3)];
  assert.equal(indexShots(feed,frame).fresh.get('red-4').length,0);
  assert.equal(indexShots({previous:null},frame).fresh.get('red-4')[0],frame.projectiles[0]);
  feed.previous=null;
  assert.equal(indexShots(feed,frame).previous.size,0);
  assert.equal(index.fresh.get('red-4')[0],frame.projectiles[0]);
});

test('wake shape survives wraparound, tail expiry and high-rate interpolation while ages advance',()=>{
  const {DroneWake}=load('droneWake.ts');
  const wake=new DroneWake('blue'),ribbon=wake.group.children[0];
  const {position,tangentDir,age}=ribbon.geometry.attributes;
  const drone={state:'flying',vx:3,vy:1,vz:0};
  const points=[];
  let moves=0,expired=0,interpolated=0;
  for(let i=0;i<590;i++){
    const now=i/180,point=new THREE.Vector3(3*now,Math.sin(now),-now);
    if(i===480)drone.state='disabled';
    const previous=points.length;
    while(points.length&&now-points.at(-1).time>.64)points.pop();
    const inserted=drone.state==='flying'&&(!points.length||now-points[0].time>=1/72);
    if(inserted)points.unshift({time:now,point});
    points.length=Math.min(48,points.length);
    const version=position.data.version;
    wake.update(drone,point,now,'run');
    assert.equal(ribbon.visible,points.length>1);
    if(!ribbon.visible)continue;
    if(inserted||points.length!==previous){
      assert.equal(position.data.version,version+1);
      if(inserted)moves++;else expired++;
    }else{
      assert.equal(position.data.version,version);interpolated++;
    }
    assert.equal(position.data,tangentDir.data);
    assert.equal(ribbon.geometry.drawRange.count,6*(points.length-1));
    const vector=new THREE.Vector3();
    for(let j=0;j<points.length;j++){
      const direction=new THREE.Vector3().subVectors(points[Math.max(0,j-1)].point,
        points[Math.min(points.length-1,j+1)].point);
      for(const k of [2*j,2*j+1]){
        assert.deepEqual(vector.fromBufferAttribute(position,k).toArray(),points[j].point.toArray().map(Math.fround));
        assert.deepEqual(vector.fromBufferAttribute(tangentDir,k).toArray(),direction.toArray().map(Math.fround));
        assert.equal(age.getX(k),Math.fround((now-points[j].time)/.64));
      }
    }
    const current=age.version;
    wake.update(drone,point,now,'run');
    assert.equal(age.version,current);
  }
  assert.ok(moves>48&&expired>0&&interpolated>48);
  wake.dispose();
});

test('spark reuse resets the complete flight, tint and floor and retains emission order',()=>{
  for(const name of ['types','collisionFlashes','terrain','ricochets','world'])deps['./'+name]=load(name+'.ts');
  const {SparkPool}=load('effects.tsx','\nexport {SparkPool};');
  const pool=new SparkPool(2,0),fresh=new SparkPool(2,0);
  const spawn=()=>({p:new THREE.Vector3(0,1,0),v:new THREE.Vector3(1,0,0)});
  pool.add({...spawn(),floor:20,c0:[1,1,1],c1:[0,0,0],drag:9,g:1,life:.01,a:.5,tail:.9,w:.1});
  const expired=pool.items[0];
  pool.step(.02);pool.add(spawn());fresh.add(spawn());
  assert.equal(pool.items[0],expired);
  assert.deepEqual(pool.items,fresh.items);
  pool.add(spawn());const next=pool.items[1];pool.add(spawn());
  assert.equal(pool.items[0],next);assert.equal(pool.items[1],expired);
});

test('particle slots own both vectors, reset smoke fields, and never edit a packed worker page',()=>{
  for(const name of ['types','collisionFlashes','terrain','ricochets','world'])deps['./'+name]=load(name+'.ts');
  const {SpritePool,SparkPool}=load('effects.tsx','\nexport {SpritePool,SparkPool};');
  const {appendSprites,spritePage}=load('spriteVertices.ts');
  const p=new THREE.Vector3(1,2,3),v=new THREE.Vector3(4,5,6);
  const smoke=new SpritePool(2,0),sparks=new SparkPool(2,0),page=spritePage(2);
  smoke.add({p,v,life:.25,seed:.1,g:3,drag:2,fadeIn:.9,age:.05,c0:[0,0,0],s1:.91});
  sparks.add({p,v,life:.01});
  const old=smoke.items[0],spark=sparks.items[0],position=old.p,velocity=old.v;
  p.set(6,2,4);v.set(1,0,0);
  for(const slot of [old,spark]){
    assert.deepEqual(slot.p.toArray(),[1,2,3]);assert.deepEqual(slot.v.toArray(),[4,5,6]);
  }
  smoke.recycleBirths();appendSprites(page,smoke.items);const bytes=page.state.slice();
  smoke.add({p,seed:.6});const fresh=new SpritePool(2,0);fresh.add({p,seed:.6});
  assert.equal(smoke.items[0],old);assert.equal(old.p,position);assert.equal(old.v,velocity);
  assert.deepEqual(smoke.items,fresh.items);assert.deepEqual(page.state,bytes);
  sparks.step(.02);sparks.add({p,v});
  assert.equal(sparks.items[0],spark);assert.deepEqual(spark.p.toArray(),[6,2,4]);
  smoke.step(.6);smoke.commit();smoke.step(.01);smoke.commit();
  assert.equal(smoke.items.length,0);smoke.add({p});assert.equal(smoke.items[0],old);
});

test('live and rebounding balls keep identity rotation and exact Three.js instance transforms',()=>{
  for(const name of ['types','collisionFlashes','terrain','ricochets','world'])deps['./'+name]=load(name+'.ts');
  const {FxWorld}=load('effects.tsx','\nexport {FxWorld};');
  const fx=new FxWorld(),balls=new THREE.InstancedMesh(new THREE.BufferGeometry(),new THREE.MeshBasicMaterial(),320);
  const court={width:28,height:15,obstacles:[],terrain:[]};
  const frame={court,robots:[],projectiles:[],dt:.05};
  const dummy=new THREE.Object3D(),expected=new Float32Array(320*16);
  const rebound={x:10,y:7,z:.61,vx:2,vy:-.5,vz:.8,radius:.0084,age:.04};
  fx.rebounds.count=1;
  Object.assign(fx.rebounds.slots[0],rebound);
  for(const n of [0,1,320,5,0,319]){
    frame.projectiles=Array.from({length:n},(_,i)=>({
      x:i*.07,y:i*.01,z:.62,vx:22,vy:.3,vz:.8,id:i,radius:i%2?.02125:.0084,role:i%2?'heavy':'infantry'
    }));
    fx.tracers({frame,previous:null},1,balls);
    fx.sparks.commit();fx.glow.commit();
    const ordered=[...frame.projectiles,rebound].slice(0,320);
    assert.equal(balls.count,ordered.length);
    assert.equal(balls.instanceMatrix.updateRanges[0].count,ordered.length*16);
    ordered.forEach((p,i)=>{
      dummy.position.set(p.x-court.width/2,p.z,p.y-court.height/2);
      dummy.scale.setScalar(p.radius);dummy.updateMatrix();dummy.matrix.toArray(expected,i*16);
    });
    assert.deepEqual(balls.instanceMatrix.array.subarray(0,balls.count*16),expected.subarray(0,balls.count*16));
  }
});
