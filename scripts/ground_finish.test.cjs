const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path');
const T=require(path.join(path.dirname(require.resolve('three')),'three.module.js'));
const {GLTFLoader}=require('three/examples/jsm/loaders/GLTFLoader.js');
const budgets=[
  ['rm27/balance.glb',35020,42706],
  ['rm27/robot-2771-spec2027.glb',68860,76486],
  ['robot-2733-spec2027.glb',48848,51620],
  ['robot-heavy-concept.glb',54829,65482],
];

// SW sheet bodies 5 (lens), 31 (hood) and 47 (foot). All probes use mm
// from the upper pitch pivot. A second camera exists above or to the side.
for(const [file,x,y,z] of [
  ['rm27/balance.glb',50.06,33.6,0],
  ['rm27/robot-2771-spec2027.glb',50.06,33.6,0],
  ['robot-2733-spec2027.glb',75.9225,18.7,-.99934],
]){
  test('VT03 mounting plane, envelope and lens on pitch: '+file,async()=>{
    const b=fs.readFileSync(path.join(__dirname,'../frontend/public/assets',file));
    const root=(await new GLTFLoader().parseAsync(Uint8Array.from(b).buffer,'')).scene;
    const head=root.getObjectByName('GunPitch_CAD');
    assert.equal(head.parent.name,'GunPitch');
    assert.deepEqual(head.children.map(o=>o.material.name),['RobotMatteGraphite','MachinedAlloy']);
    const camera=head.children[0];
    const probe=(point,axis,expected)=>{
      const origin=head.localToWorld(new T.Vector3(...point).multiplyScalar(.001));
      const dir=new T.Vector3(...axis).transformDirection(head.matrixWorld);
      const hits=new T.Raycaster(origin,dir,0,.1).intersectObject(camera);
      assert.ok(hits.length&&Math.abs(hits[0].distance*1000-expected)<.01,point.join(','));
    };
    for(const angle of [-.31,0,.48]){
      head.parent.rotation.z=angle;
      root.updateMatrixWorld(true);
      // The inset lens faces +X and is not blocked by the 34 x 25 front window.
      probe([x+90,y+18.6,z+1],[-1,0,0],90-73.602);
      probe([x+90,y+15,z+19],[-1,0,0],90-78.505);
      probe([x+61,y+42,z+2],[0,-1,0],42-37.55);
      for(const side of [-1,1]){
        probe([x+63,y+.8,z+side*34],[0,0,-side],34-30.212);
        probe([x+63,y-1,z+side*27],[0,1,0],1);
      }
    }
  });
}

for(const [file,faces,vertices] of budgets){
  test('baked ground finish and original mesh budget: '+file,async()=>{
    const b=fs.readFileSync(path.join(__dirname,'../frontend/public/assets',file));
    const root=(await new GLTFLoader().parseAsync(Uint8Array.from(b).buffer,'')).scene;
    const finishes=new Set();
    let triangles=0,points=0;
    root.traverse(o=>{
      if(!o.isMesh)return;
      const g=o.geometry,{color,position}=g.attributes;
      triangles+=g.index.count/3;
      points+=position.count;
      assert.ok(g.index.array.every(i=>i<position.count));
      if(!['RobotMatteGraphite','MachinedAlloy'].includes(o.material.name))return;
      assert.equal(color.itemSize,4);
      assert.equal(color.count,position.count);
      assert.ok(color.normalized&&color.array instanceof Uint16Array);
      for(let i=3;i<color.array.length;i+=4)finishes.add(color.array[i]);
    });
    assert.ok(triangles<=faces&&points<=vertices);
    assert.ok(finishes.size>=7);
    if(!file.startsWith('rm27/'))return;
    const pitch=root.getObjectByName('GunPitch'),head=pitch.getObjectByName('GunPitch_CAD');
    // Local Y=33.6 mm is the top of the shared longitudinal aluminium plate.
    // Isolate its top skin from the bearing, camera housing and motor hubs.
    root.updateMatrixWorld(true);
    const down=new T.Vector3(0,-1,0);
    const solid=(x,z,y=.034)=>{
      const origin=pitch.localToWorld(new T.Vector3(x/1000,y,z/1000));
      const ray=new T.Raycaster(origin,down.clone().transformDirection(pitch.matrixWorld),0,.0008);
      return ray.intersectObject(head,true).length>0;
    };
    assert.ok(solid(-49,0),'bridge between the two rear windows');
    assert.ok(solid(-110,0),'back rail');
    for(const x of [-79,-19])assert.equal(solid(x,0),false,'rear cutout');
    for(const sign of [-1,1]){
      assert.equal(solid(-65,sign*46),false,'no rectangular overhang');
      assert.ok(solid(-73,sign*15),'keep the side rails around the windows');
      assert.ok(solid(-78.63,sign*19.5),'omit the row of small slots');
      assert.equal(solid(70.37,sign*36.75),false,'motor bore');
    }
    for(const angle of [-.31,0,.48]){
      pitch.rotation.z=angle;root.updateMatrixWorld(true);
      const origin=pitch.localToWorld(new T.Vector3(-.049,.034,0));
      const ray=new T.Raycaster(origin,down.clone().transformDirection(pitch.matrixWorld),0,.0008);
      assert.ok(ray.intersectObject(head,true).length>0);
    }
  });
}
