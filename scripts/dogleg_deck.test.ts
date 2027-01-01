import {MeshBVH} from 'three-mesh-bvh';
import {Mesh} from 'three';
import pile from '../frontend/src/doglegPile.json';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {DoubleSide,Raycaster,Vector3} from 'three';
import {GLTFLoader} from 'three/examples/jsm/loaders/GLTFLoader.js';
import {prepareRobotScene} from '../frontend/src/customModels';
import {atHeight,bindDogleg,mechanism,radius,savedY} from '../frontend/src/dogleg';

test('2771 cached suspension probes reproduce all 25 bisections on repeated and reversing travel',()=>{
  const rad=Math.PI/180;
  for(const y of [radius,savedY,0,50,-50,90,180,210,50,50.00000001,90,savedY,radius]){
    let low=-50*rad,high=50*rad-Math.acos((85**2+180**2-(190-47)**2)/(2*85*180));
    for(let i=0;i<25;i++){
      const mid=(low+high)/2;
      if(mechanism(mid).wy<y)low=mid;else high=mid;
    }
    assert.deepEqual(atHeight(y),mechanism((low+high)/2));
  }
});

for(const variant of ['spec2027','three']){
  test('2771 '+variant+' deck seating and full magazine',async()=>{
    const url='/assets/rm27/robot-2771-'+variant+'.glb';
    const bytes=readFileSync('frontend/public'+url);
    const {scene}=await new GLTFLoader().parseAsync(Uint8Array.from(bytes).buffer,'');
    const body=scene.getObjectByName('Chassis_CAD')!;
    const panel=body.children[0] as import('three').Mesh<import('three').BufferGeometry,import('three').MeshStandardMaterial>;
    assert.equal(panel.material.name,'RobotMatteGraphite');
    const side=panel.material.side;
    panel.material.side=DoubleSide;
    scene.updateMatrixWorld(true);
    let worst=0;
    for(const x of [-97,97])for(const sign of [-1,1])for(const z of [55,70,85,100,108]){
      const ray=new Raycaster(new Vector3(x,.0,sign*z).multiplyScalar(.001).setY(.30),new Vector3(0,-1,0));
      const hits=ray.intersectObject(panel,false).map(h=>1000*h.point.y);
      const slope=280.79-(z-50.17)*30/70;
      const seat=hits.filter(y=>Math.abs(y-slope)<.03);
      assert.equal(seat.length,2,JSON.stringify({x,sign,z,hits}));
      worst=Math.max(worst,Math.abs(seat[0]-seat[1]));
    }
    console.log(variant,'max gap mm',worst);
    assert.ok(worst<.01);
    panel.material.side=side;
    const robot=prepareRobotScene(scene,url,false);
    robot.updateMatrixWorld(true);
    for(const [sensor,armour,sign] of [['MID360_0','ArmorMount_1',-1],['MID360_1','ArmorMount_3',1]] as const){
      const radar=robot.getObjectByName(sensor)!;
      assert.ok(Math.abs(radar.position.y-.2658493737066231)<1e-8);
      assert.ok(Math.abs(radar.position.z-sign*.18)<1e-8);
      const up=new Vector3(0,1,0).applyQuaternion(radar.quaternion);
      assert.ok(Math.abs(up.z-sign*.5)<1e-7);
      radar.traverse(part=>{
        if(!(part instanceof Mesh))return;
        const tree=new MeshBVH(part.geometry.clone());
        for(const name of [armour,'Chassis_CAD']){
          robot.getObjectByName(name)!.traverse(o=>{
            if(!(o instanceof Mesh))return;
            const transform=part.matrixWorld.clone().invert().multiply(o.matrixWorld);
            const target=new MeshBVH(o.geometry.clone());
            const hit=tree.bvhcast(target,transform,{intersectsTriangles:(a,b)=>a.intersectsTriangle(b)});
            assert.ok(!hit,part.name+' / '+o.name);
          });
        }
      });
    }
    const load=robot.getObjectByName('DoglegMagazine') as import('three').Mesh<import('three').BufferGeometry,import('three').MeshStandardMaterial>;
    assert.equal(load.parent!.name,'Chassis');
    assert.ok(load.geometry.index!.count<6100);
    assert.ok(load.material.normalMap?.generateMipmaps);
    for(const s of [-1,1])for(const front of [true,false]){
      const ray=new Raycaster(new Vector3(front?.29:-.29,front?.216:.109,s*.094),new Vector3(front?-1:1,0,0));
      const x=ray.intersectObject(panel,false)[0].point.x;
      assert.ok(Math.abs(x-(front?.206:-.214))<.00001);
    }
    assert.ok(load.material.map?.generateMipmaps);
  });
}

test('2771 settled stock keeps 1000 separate round centres',()=>{
  assert.equal(pile.length,1000);
  let least=Infinity;
  for(let i=0;i<pile.length;i++)for(let j=0;j<i;j++){
    const [x,y,z]=pile[i],p=pile[j];
    least=Math.min(least,(x-p[0])**2+(y-p[1])**2+(z-p[2])**2);
  }
  console.log('minimum centre distance mm',Math.sqrt(least)/100);
  assert.ok(Math.sqrt(least)/100>16.98);
});

for(const variant of ['spec2027','three']){
  test('2771 '+variant+' upper gas spring eye seats on spacer throughout travel',async()=>{
    const bytes=readFileSync('frontend/public/assets/rm27/robot-2771-'+variant+'.glb');
    const {scene}=await new GLTFLoader().parseAsync(Uint8Array.from(bytes).buffer,'');
    const rig=bindDogleg(scene)!;
    scene.traverse(o=>{if(o instanceof Mesh)o.material.side=DoubleSide;});
    for(const [i,sign] of [[0,1],[1,-1]]){
      const arm=scene.getObjectByName('Thigh_'+i)!,tube=scene.getObjectByName('Cylinder_'+i)!;
      for(let j=0;j<=60;j++){
        rig.pose(i,savedY+(radius-savedY)*j/60,radius);
        scene.updateMatrixWorld(true);
        const seat=arm.localToWorld(new Vector3(.034*Math.cos(.3*Math.PI),.034*Math.sin(.3*Math.PI),sign*.02345));
        const eye=tube.localToWorld(new Vector3(0,0,-sign*.005));
        assert.ok(seat.distanceTo(eye)<1e-7);
        const ray=new Raycaster(seat.clone().add(new Vector3(.00425,0,-sign*.025)),new Vector3(0,0,sign),0,.026);
        const hits=ray.intersectObject(arm,true);
        for(const [d,count] of [[.025-.01745,2],[.025,1]]){
          assert.ok(hits.filter(h=>Math.abs(h.distance-d)<1e-7).length>=count,JSON.stringify({i,j,d,hits:hits.map(h=>h.distance)}));
        }
        assert.ok(ray.intersectObject(tube,true).some(h=>Math.abs(h.distance-.025)<1e-7));
      }
    }
  });
}
for(const variant of ['spec2027','three']){
  test('2771 '+variant+' carbon yaw plate seats on all four roof spacers',async()=>{
    const bytes=readFileSync('frontend/public/assets/rm27/robot-2771-'+variant+'.glb');
    const {scene}=await new GLTFLoader().parseAsync(Uint8Array.from(bytes).buffer,'');
    scene.traverse(o=>{if(o instanceof Mesh)o.material.side=DoubleSide;});
    scene.updateMatrixWorld(true);
    const mount=scene.getObjectByName('DoglegYawMount')!,deck=scene.getObjectByName('Chassis_CAD')!;
    for(const x of [-98,98])for(const sign of [-1,1])for(let j=0;j<8;j++){
      const a=(j+.5)*Math.PI/4,z=sign*40+(x<0?1.68108:0);
      const ray=new Raycaster(new Vector3(x+5*Math.cos(a),300,z+5*Math.sin(a)).multiplyScalar(.001),new Vector3(0,-1,0),0,.021);
      const surface=ray.intersectObject(deck,true).map(h=>h.point.y);
      const faces=ray.intersectObject(mount,true).map(h=>h.point.y);
      assert.equal(faces.length,4,JSON.stringify({x,z,j,surface,faces}));
      assert.ok(Math.abs(faces[1]-faces[2])<1e-7);
      assert.ok(Math.abs(faces[2]-faces[3]-.007)<1e-7);
      // The original washer has no hidden underside. Check its 2 mm top
      // face separately from the actual spacer-to-roof contact.
      assert.ok(surface.some(v=>Math.abs(v-faces[0]-.002)<1e-7));
      assert.ok(surface.some(v=>Math.abs(v-faces[3])<1e-7),JSON.stringify({x,z,j,surface,faces}));
    }
  });
}
