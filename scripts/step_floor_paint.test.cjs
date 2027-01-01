const {test}=require('node:test'),assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {GLTFLoader}=require('three/examples/jsm/loaders/GLTFLoader.js');
const {cloneForTeam}=require('../frontend/src/teamMaterials.ts');
const {removeStaticDartStations}=require('../frontend/src/dartStations.ts');
const {bindStepFloorPaint}=require('../frontend/src/fieldSurfaces.ts');
const {batchMeasuredFloor}=require('../frontend/src/matchBatches.ts');
const {fieldParts,readFieldBake}=require('../frontend/src/fieldBake.ts');
const {STEP_FIELD}=require('../frontend/src/robotLod.ts');

test('the terrain request invalidates the old JPEG without changing the replay asset path',()=>{
  const {robotAssetUrl}=require('../frontend/src/heavyConcept.ts');
  const bytes=readFileSync('frontend/public'+STEP_FIELD);
  const version=require('node:crypto').createHash('sha256').update(bytes).digest('hex').slice(0,12);
  assert.equal(robotAssetUrl(STEP_FIELD),STEP_FIELD+'?v='+version);
});

test('STEP spawn stripes keep only the printed floor, retaining both base returns and upper pads',async()=>{
  const T=await import('three');
  const loader=new GLTFLoader().register(()=>({name:'geometryOnly',loadTexture:async()=>new T.Texture()}));
  const bytes=readFileSync('frontend/public'+STEP_FIELD);
  const {scene}=await loader.parseAsync(Uint8Array.from(bytes).buffer,'');
  const root=cloneForTeam(scene);
  removeStaticDartStations(root);
  for(const name of ['StepBase_red','StepBase_blue','StepOutpost_red','StepOutpost_blue'])root.getObjectByName(name)?.removeFromParent();
  assert.equal(root.getObjectByName('StepFloor').userData.stepInstance,38564);
  const bake=readFieldBake(readFileSync('frontend/src/fieldBake.bin'));
  const white=root.getObjectByName('CourtChapter4_WhiteFieldPaint').geometry;
  const sections=[];
  root.traverse(m=>{if(m.material?.name==='MeasuredField')sections.push(m.geometry);});
  assert.equal(sections.length,11);
  const originalCount=sections.reduce((count,g)=>count+g.index.count,0);
  const checks=['RedFieldPaint','BlueFieldPaint'].map(name=>{
    const mesh=root.getObjectByName('CourtChapter4_'+name),source=mesh.geometry;
    const {index,attributes:{position}}=source,kept=[],bars=new Map();
    let upper=0,returns=0;
    for(let i=0;i<index.count;i+=3){
      const tri=[index.getX(i),index.getX(i+1),index.getX(i+2)];
      const height=tri.map(j=>position.getY(j));
      if(Math.max(...height)<.3){
        const z=tri.map(j=>position.getZ(j));
        const centre=Math.round(500*(Math.max(...z)+Math.min(...z)));
        bars.set(centre,(bars.get(centre)||0)+1);
      }else{
        if(Math.min(...height)>.8)upper++;else returns++;
        kept.push(...tri);
      }
    }
    assert.deepEqual([...bars].sort((a,b)=>a[0]-b[0]),[[-200,22],[0,22],[200,22]]);
    assert.deepEqual([upper,returns],[152,4]);
    return {mesh,source,kept,material:mesh.material};
  });
  for(let pass=0;pass<2;pass++){
    const restore=bindStepFloorPaint(root);
    assert.equal(fieldParts(root).key,bake.key);
    const undo=batchMeasuredFloor(root);
    try{
      assert.equal(root.getObjectByName('StepFloor').visible,false);
      const batch=root.getObjectByName('MeasuredFloorBatch');
      assert.equal(batch.geometry.index.count,originalCount);
      assert.equal(batch.geometry.attributes.color.count,batch.geometry.attributes.position.count);
      assert.equal(batch.material.vertexColors,true);
      assert.equal(batch.material.map,null);
      assert.equal(root.getObjectByName('CourtChapter4_WhiteFieldPaint').geometry,white);
      for(const {mesh,source,kept,material} of checks){
        assert.equal(mesh.material,material);
        assert.deepEqual([...mesh.geometry.index.array],kept);
        assert.equal(scene.getObjectByName(mesh.name).geometry,source);
        assert.equal(source.index.count,666);
      }
    }finally{undo();restore();}
    for(const {mesh,source} of checks)assert.equal(mesh.geometry,source);
  }
});

test('raised STEP print has a single coloured cap and a closed edge on both tunnel approaches',async()=>{
  const T=await import('three');
  const bytes=readFileSync('frontend/public'+STEP_FIELD);
  const {scene}=await new GLTFLoader().parseAsync(Uint8Array.from(bytes).buffer,'');
  scene.updateMatrixWorld(true);
  const ray=new T.Raycaster(new T.Vector3(),new T.Vector3(0,-1,0));
  function sample(name,x,z,ink){
    ray.ray.origin.set(x,1,z);
    const hits=ray.intersectObject(scene.getObjectByName(name),false);
    assert.equal(hits.length,1,name+' '+x+','+z);
    const {face,object,point}=hits[0],attr=object.geometry.attributes.color;
    const rgb=new T.Color().fromBufferAttribute(attr,face.a);
    if(ink){
      const expected=scene.getObjectByName('CourtChapter4_'+ink+'FieldPaint').material.color;
      assert.ok(rgb.toArray().every((c,i)=>Math.abs(c-expected.toArray()[i])<.00001));
    }else assert.ok(Math.max(...rgb.toArray())<.13);
    return point.y;
  }
  for(const s of [1,-1]){
    const side=s===1?'RedSide':'BlueSide',team=s===1?'Red':'Blue';
    const ramp=scene.getObjectByName(side);
    const {index,attributes:{position,color}}=ramp.geometry;
    const edges=new Map();
    for(let i=0;i<index.count;i+=3){
      const ids=[index.getX(i),index.getX(i+1),index.getX(i+2)];
      const points=ids.map(j=>new T.Vector3().fromBufferAttribute(position,j).toArray().join(','));
      for(let j=0;j<3;j++){
        assert.equal(color.getX(ids[j]),color.getX(ids[0]));
        const edge=[points[j],points[(j+1)%3]].sort().join('/');
        edges.set(edge,(edges.get(edge)??0)+1);
      }
    }
    // An edge in the interior of this 1 m wide ramp must have two neighbours.
    for(const [edge,count] of edges){
      const inside=edge.split('/').every(p=>{
        const [x,,z]=p.split(',').map(Number);
        return s*x> -5.17&&s*x< -4.20&&s*z>4.70&&s*z<5.04;
      });
      if(inside)assert.equal(count,2,edge);
    }
    for(const [x,z] of [[-4.65342,4.87535],...[-5.11645,-4.25605].flatMap(x=>
      [4.7555,4.8461,4.9669].map(z=>[x,z]))]){
      const cap=sample(side,s*x,s*z,'White'),mat=sample(side,s*-4.39,s*z);
      assert.ok(Math.abs((cap-mat)*.97237-.001)<.000003);
    }
    sample(side,s*-5.11645,s*4.80);
    sample(team+'Road',s*-4.65342,s*5.81504,'White');
    sample('CentralDeck',s*-3.4632,s*2.81145,team);
    sample('CentralDeck',s*-2.45575,s*4.53484,'White');
    // V1.1: the narrow stair is a separate part with two strips.
    for(const y of [.08,1.063])sample(team+'Trapezoid',s*-3,s*(y-7.5),team);
    sample('StepFloor',s*-8.9,s*.020,team);
    sample('StepFloor',s*(5.96-14),s*(6.32-7.5),team);
    sample('StepFloor',s*-8.7,s*0.020);
    sample('StepFloor',s*-8.7,s*0.221,team);
    // #38564 inner bars retain their 40 mm width and 201 mm pitch.
    for(const offset of [-.201,0,.201])for(const dz of [-.021,-.019,.019,.021]){
      sample('StepFloor',s*-10.27,s*(.020+offset+dz),Math.abs(dz)<.020?team:null);
    }
  }
  // The chamfers have different angles on the two mats.
  sample('StepFloor',5-14,6.31-7.5,'White');
  sample('StepFloor',23-14,8.64-7.5,'White');
});

test('V1.1 outpost feet, stair guards and far roof match both sides of the field',async()=>{
  const T=await import('three');
  const bytes=readFileSync('frontend/public'+STEP_FIELD);
  const {scene}=await new GLTFLoader().parseAsync(Uint8Array.from(bytes).buffer,'');
  scene.updateMatrixWorld(true);
  const ray=new T.Raycaster();
  for(const sign of [1,-1]){
    const team=sign===1?'Red':'Blue';
    const foot=scene.getObjectByName('CADOutpostFoot18'+(sign===1?'A':'B'));
    const x=foot.geometry.attributes.position;
    const inner=new T.Vector3();
    let edge=0;
    for(let i=0;i<x.count;i++){
      inner.fromBufferAttribute(x,i).applyMatrix4(foot.matrixWorld);
      const mm=14000+sign*inner.x*1000;
      if(Math.abs(mm-10731.918)<.02)edge++;
      assert.ok(Math.abs(mm-10803.918)>1);
    }
    assert.ok(edge>=8);
    for(const [mesh,count,x,y,d] of [['Trapezoid',6,10.28,1.24,-1],['Road',3,8.05,12.81,1]]){
      const part=scene.getObjectByName(team+mesh);
      assert.equal(part.userData.stepScreens.length,count);
      ray.ray.origin.set(sign*(x-14),.1+Math.min(y,15-y)*.02618,sign*(y-7.5));
      ray.ray.direction.set(0,0,sign*d);
      assert.ok(ray.intersectObject(part,false)[0]?.distance<.1);
    }
    for(const y of [.105,1.031]){
      ray.ray.origin.set(0,.42,sign*(y-7.5));
      ray.ray.direction.set(0,1,0);
      const hit=ray.intersectObject(scene.getObjectByName('StepSideFaces'),false)[0];
      assert.ok(hit&&Math.abs(hit.point.y-(.450154254+y*Math.tan(Math.PI/120)))<.00001);
    }
  }
});

test('paint filtering uses world positions and keeps details between the bars',async()=>{
  const T=await import('three');
  const root=new T.Group();
  const g=new T.BufferGeometry(),m=new T.MeshStandardMaterial({name:'RedFieldPaint'});
  g.setAttribute('position',new T.Float32BufferAttribute([
    0,0,0, .1,0,0, 0,0,.01, 0,.18,0, 0,0,.10, .1,0,.10, .1,0,.11,
  ],3));
  g.setIndex([4,5,6, 0,1,2, 0,1,3]);
  const paint=new T.Mesh(g,m),other=new T.Mesh(g,m);
  paint.position.set(-10.25,.2,0);
  root.add(paint,other);
  const undo=bindStepFloorPaint(root);
  assert.deepEqual([...paint.geometry.index.array],[4,5,6,0,1,3]);
  assert.equal(other.geometry,g);
  undo();
  assert.equal(paint.geometry,g);
  g.dispose();m.dispose();
});
