const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),ts=require('typescript');
const T=require(path.join(path.dirname(require.resolve('three')),'three.module.js'));
const {GLTFLoader}=require('three/examples/jsm/loaders/GLTFLoader.js');
const rules=require('../config/rules.json');

// Run the actual deck builder with a recording stencil canvas. No WebGL context required.
const circles=[];
const context={
  fillRect(){},fillText(){},beginPath(){},closePath(){},lineTo(){},stroke(){},
  save(){},translate(){},rect(){},clip(){},rotate(){},restore(){},
  arc(x,y){circles.push([x,y]);},
};
const document={createElement:()=>({getContext:()=>context})};
const deps={three:T,'./as4Rig.mjs':require('../frontend/src/as4Rig.mjs'),'./customModels':{},'./mobile/device':{touch:true},'./player/options':{options:{robotDetail:'low'}}};
function load(name,extra=''){
  const scope={exports:{},require:id=>deps[id]??require(id),document};
  const src=fs.readFileSync(path.join(__dirname,'../frontend/src',name),'utf8');
  vm.runInNewContext(ts.transpileModule(src+extra,{compilerOptions:{
    module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX,
  }}).outputText,scope);
  return scope.exports;
}
for(const name of ['lightStrips','world','commandView','teamMaterials','rigidMeshes'])deps['./'+name]=load(name+'.ts');
deps['./player/galleryFlight']=load('player/galleryFlight.ts');
deps['./matrixArmor']={};
const {buildDeck,belowDeck,droneSeatHeight,droneSeatOffset}=load('HangarDeck.tsx','\nexport {buildDeck};');

const {gameDeck,assistHeight,assemble}=deps['./as4Rig.mjs'];
test('both independent four-seat hangars are selectable; vertical lift remains default',()=>{
 const catalog=require('../player/catalog.json');
 const slots=o=>Object.values(o).filter(m=>m.role==='aerial').map(m=>m.slot);
 assert.deepEqual(slots(rules.robot_designs),[2761,2764]);
 assert.deepEqual(slots(catalog['drive/models'].models),[2761,2764]);
 assert.equal(rules.seasons[2027].default_lineup[6],2761);
 assert.deepEqual(catalog.health.seasons[2027].legal_models.filter(id=>id>=2761&&id<=2764),[2761,2764]);
});
test('AS-4 moves all four channels, preserves lift datums and collects the actual aircraft',async()=>{
 const bytes=fs.readFileSync(path.join(__dirname,'../frontend/public/assets/drone-2764-spec2027.glb'));
 const {scene}=await new GLTFLoader().parseAsync(Uint8Array.from(bytes).buffer,'');
 const seat=droneSeatHeight(scene);
 for(const team of ['red','blue']){
  const deck=gameDeck(team);
  assert.equal(deck.pads.length,4);
  const bay=rules.maps.rmuc2027.hangars[team];
  for(const [t,drop] of [[0,.094],[2.85,.094],[2.85,0],[2.85,-.0325],[2.85,0],[0,.094]]){
   deck.pose(t,deck.pads.map(()=>[drop,drop===.094?1:0,0,0]));
   deck.root.updateMatrixWorld(true);
   const size=new T.Box3().setFromObject(deck.root).getSize(new T.Vector3());
   assert.ok(size.x<=(t?.60001:.30001)&&size.y<=(t?.40001:.20001)&&size.z<=.30001,size.toArray().join(','));
   for(const [i,{platform}] of deck.pads.entries()){
    const x=.075+(t?(i<2?.13735:.07735):0)+(.094-drop)*Math.tan(Math.PI/24);
    assert.ok(Math.abs(platform.position.x-(i%2?x:-x))<1e-8);
    assert.equal(platform.position.z,i<2?-.075:.075);
    const d={state:'docked',dock:[0,0,bay.z+.2282]};
    assert.ok(Math.abs(d.dock[2]-drop+droneSeatOffset(d,bay.z,seat)-seat-bay.z-platform.position.y)<1e-8);
   }
  }
  deck.dispose();
 }
});
test('four springs contract during release and two servos operate the four jaws',()=>{
 const sc=new T.Group(),b=assemble(sc);
 const coils=[],servos=[];
 sc.traverse(o=>{
  if(o.geometry?.parameters?.tubularSegments===648)coils.push(o);
  if(o.name==='GripperServo')servos.push(o);
 });
 assert.equal(coils.length,4);assert.equal(servos.length,2);
 b.setLift(106);const initial=coils.map(o=>o.scale.y);
 b.setLift(200);
 assert.ok(coils.every((o,i)=>o.scale.y<initial[i]));
 assert.ok(Math.abs((assistHeight(0)-assistHeight(-1e-6))*1000-1.3)<1e-4);
 assert.equal(assistHeight(.05),232.5);
});

test('driving batches follow the four vertical lifts and LEDs without merging top markings or losing shadows',()=>{
  const {batchMobileHardware}=load('matchBatches.ts');
  const scene=new T.Scene(),deck=buildDeck('red',4);
  scene.add(deck.root);
  const lens=new T.Frustum().setFromProjectionMatrix(new T.OrthographicCamera(-1,1,1,-1,.1,6).projectionMatrix);
  deck.root.position.z=-2;
  const all=[];
  deck.root.traverseVisible(o=>{if(o.isMesh)all.push(o);});
  const restore=batchMobileHardware(scene,lens,new Set(),true);
  const batches=scene.children.filter(o=>o.name==='MobileHardware');
  assert.ok(batches.length>=2);
  const finishes=all.filter(o=>o.material.customProgramCacheKey()==='colour-batch-surface');
  assert.equal(finishes.length,4);
  for(const mesh of finishes){
    const batch=batches.find(b=>b.parts.some(p=>p.mesh===mesh));
    assert.ok(batch);
    const {offset}=batch.parts.find(p=>p.mesh===mesh);
    for(const key of ['color','aSurface']){
      const attr=mesh.geometry.attributes[key],dst=batch.geometry.attributes[key];
      const at=offset*attr.itemSize;
      assert.deepEqual([...dst.array.subarray(at,at+attr.array.length)],[...attr.array]);
    }
    const shader={...T.ShaderLib.standard,uniforms:{}};
    batch.material.onBeforeCompile(shader);
    assert.ok(shader.vertexShader.includes('vPaint.w=aSurface.x;vLight.w=aSurface.y;'));
    for(const part of batch.parts)if(!part.geometry.attributes.aSurface){
      assert.equal(batch.geometry.attributes.aSurface.getX(part.offset),-1);
    }
  }
  assert.ok(all.filter(o=>!o.layers.mask).length>=20);
  for(const decal of deck.upward)assert.equal(decal.layers.mask,1);
  const pose=deck.pads[0].platform.position.y;
  for(const dy of [0,.054,.108,0]){
    deck.pads[0].move(pose-dy);
    deck.pads[0].led.emissiveIntensity=1+dy;
    scene.updateMatrixWorld(true);
    assert.equal(deck.pads[1].platform.position.y,pose);
    for(const batch of batches){
      const shader={...T.ShaderLib.standard,uniforms:{}};
      batch.material.onBeforeCompile(shader);
      let length=0;
      batch.parts.forEach(({mesh},i)=>{
        assert.equal(batch.castShadow,mesh.castShadow);
        assert.equal(batch.receiveShadow,mesh.receiveShadow);
        assert.equal(shader.uniforms.uHardware.value[16*i+13],Math.fround(mesh.matrixWorld.elements[13]));
        const m=mesh.material;
        assert.equal(shader.uniforms.uInk.value[8*i+4],Math.fround(m.emissiveIntensity*m.emissive.r));
        length+=mesh.geometry.index?.count??mesh.geometry.attributes.position.count;
      });
      assert.equal(batch.geometry.drawRange.count,length);
    }
  }
  restore();
  assert.ok(all.every(o=>o.layers.mask===1));
  deck.dispose();
});

test('a driving eye clips only aircraft entirely behind a closed well wall',()=>{
  const base=rules.maps.rmuc2027.hangars.red.z;
  assert.equal(belowDeck(base-.4,base,base+.13),true);
  assert.equal(belowDeck(base+.21,base,base+.13),false);
  assert.equal(belowDeck(base-.4,base,base+.2),false);
});

test('distant under-deck mode keeps side strips and restores the configured pad count',()=>{
  const deck=buildDeck('red',4);
  const shown=deck.root.children.map(o=>o.visible);
  deck.setShellOnly(true);
  let lit=0,draws=0;
  deck.root.traverseVisible(o=>{
    if(o.isMesh){draws++;if(o.material.emissive?.getHex())lit++;}
  });
  const strips=deck.root.getObjectByName('StripHalos');
  assert.equal(strips.geometry.instanceCount,4);
  assert.equal(strips.visible,true);
  assert.ok(lit>0&&draws<=3); // Two shell draws plus the four windows in one pass.
  deck.setShellOnly(false);
  assert.deepEqual(deck.root.children.map(o=>o.visible),shown);
  deck.dispose();
});

test('stock drones seat on the painted lift and clear the shaft throughout travel',async()=>{
  for(const slot of [2761]){
    const design=rules.robot_designs[slot],count=design.drone_count;
    const file=design.asset.replace('/robot-','/drone-');
    const bytes=fs.readFileSync(path.join(__dirname,'../frontend/public',file));
    const {scene}=await new GLTFLoader().parseAsync(Uint8Array.from(bytes).buffer,'');
    const body=deps['./rigidMeshes'].batchFlyingBody(scene);
    const bounds=new T.Box3().setFromObject(body,true),seat=droneSeatHeight(body);
    const edge=new Map(),v=new T.Vector3();
    body.traverse(o=>{
      if(!o.isMesh)return;
      const pos=o.geometry.getAttribute('position');
      for(let i=0;i<pos.count;i++){
        v.fromBufferAttribute(pos,i).applyMatrix4(o.matrixWorld);
        if(Math.max(Math.abs(v.x),Math.abs(v.z))>.06)edge.set(v.x+','+v.z,[v.x,v.z]);
      }
    });
    for(const team of ['red','blue']){
      circles.length=0;
      const bay=rules.maps.rmuc2027.hangars[team],deck=buildDeck(team,count);
      assert.deepEqual(circles,Array.from({length:count},()=>[256,256]));
      // Same seating datum as the Rapier guard including corner pads.
      const top=design.chassis_size_m[2],half=.042+.0022;
      const dock=[bay.x,bay.y,bay.z+top+half];
      const offset=droneSeatOffset({dock,state:'docked'},bay.z,seat);
      const parked=deck.pads.slice(0,count).map(()=>body.clone(true));
      for(const drop of [.108,.054,0]){
        for(const [i,aircraft] of parked.entries()){
          const {platform,move}=deck.pads[i];
          move(.19585-drop);
          assert.equal(platform.name,'DroneBay_'+i);
          const drive=deck.root.getObjectByName('LiftDrive_'+i);
          assert.ok(drive);
          assert.equal(drive.parent.name,'LiftStage_'+i);
          aircraft.position.copy(platform.position);
          aircraft.position.y+=platform.children[0].position.y+seat;
        }
        const envelope=new T.Box3().setFromObject(deck.root,true);
        for(const aircraft of parked)envelope.expandByObject(aircraft,true);
        const size=envelope.getSize(new T.Vector3());
        assert.ok(size.x<=.300001&&size.z<=.300001&&size.y<=(drop===.108?.200001:.400001),
          [slot,team,drop,...size.toArray()].join(' '));
      }
      for(const {platform} of deck.pads)platform.removeFromParent();
      deck.root.updateMatrixWorld(true);
      const ray=new T.Raycaster(new T.Vector3(),new T.Vector3(0,-1,0),0,.12);
      for(const [k,{platform}] of deck.pads.entries()){
        const {x,y,z}=platform.position;
        assert.equal(x,k%2?.075:-.075);
        assert.equal(z,k<2?-.075:.075);
        const marking=platform.children[0];
        assert.equal(marking.position.x,0);
        assert.equal(marking.position.z,0);
        if(k<count){
          for(const drop of [0,.054,.108]){
            const painted=y+marking.position.y-drop;
            const bottom=dock[2]-bay.z-drop+offset+bounds.min.y;
            assert.ok(Math.abs(painted-bottom)<1e-7);
          }
          assert.ok(bounds.max.x<.075&&bounds.min.x>-.075&&bounds.max.z<.075&&bounds.min.z>-.075);
        }
        // Cast through the full stroke against the actual rails, tabs and walls.
        const sweep=(dx,dz)=>{
          ray.ray.origin.set(x+dx,top+.001,z+dz);
          assert.equal(ray.intersectObject(deck.root,true).length,0,
            [slot,team,k,dx,dz].join(' '));
        };
        const pos=platform.geometry.getAttribute('position');
        for(let i=0;i<pos.count;i++)sweep(pos.getX(i),pos.getZ(i));
        if(k<count)for(const [dx,dz] of edge.values())sweep(dx,dz);
      }
      deck.dispose();
    }
  }
});
