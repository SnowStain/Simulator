const {test}=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path');
const T=require(path.join(path.dirname(require.resolve('three')),'three.module.js'));
const {GLTFLoader}=require('three/examples/jsm/loaders/GLTFLoader.js');
const {prepareRobotScene}=require('../frontend/src/customModels.ts');
const {chassisLighting,cloneForTeam}=require('../frontend/src/teamMaterials.ts');
const {stripBatch}=require('../frontend/src/lightStrips.ts');
const {robotStrips,studioStrips}=require('../frontend/src/robotStrips.ts');
const {armorBlackout,armorLights,structureArmorLights}=require('../frontend/src/armorLights.ts');
const {batchSidePlates}=require('../frontend/src/matchBatches.ts');
const {createTechCore}=require('../frontend/src/techCore.ts');
const rm26=JSON.parse(fs.readFileSync(path.join(__dirname,'../frontend/src/rm26Assets.json'),'utf8'));
const files=[...Object.keys(rm26),'/assets/rm27/NJUST.glb','/assets/rm27/ORIGIN.glb','/assets/rm27/TDT.glb',
  '/assets/rm27/A234.glb','/assets/rm27/balance.glb','/assets/rm27/balance-three.glb',
  '/assets/rm27/robot-2771-spec2027.glb','/assets/rm27/robot-2771-three.glb','/assets/robot-2733-spec2027.glb',
  '/assets/robot-heavy-concept.glb','/assets/robot-heavy-dual.glb','/assets/robot-2711-spec2027.glb',
  '/assets/robot-2712-spec2027.glb','/assets/robot-2771-spec2027.glb'];
async function load(url){
  const bytes=fs.readFileSync(path.join(__dirname,'../frontend/public',url));
  const {scene,animations}=await new GLTFLoader().parseAsync(Uint8Array.from(bytes).buffer,'');
  return prepareRobotScene(scene,url,!!animations.length);
}
const position=(g,name,i)=>new T.Vector3().fromBufferAttribute(g.getAttribute(name),i);
test('Armour stays black for 100 ms after the last hit on each face, including at replay boundaries',()=>{
  assert.equal(armorBlackout(0),0);
  assert.equal(armorBlackout(0,[-1000,0,-1000,-1000]),2);
  assert.equal(armorBlackout(10.099999,[10]),1);
  assert.equal(armorBlackout(10.1,[10]),0);
  const hits=[20,20.05,20.15,20.225,20.275];
  for(let ms=0;ms<375;ms++){
    const time=20+ms/1000;
    const next=hits.findIndex(t=>t>time);
    const now=next<0?hits.at(-1):hits[next],old=next<0?now:hits[next-1];
    assert.equal(armorBlackout(time,[now],[old]),1,'relit at '+ms+' ms');
  }
  assert.equal(armorBlackout(20.375,[hits.at(-1)]),0);
  assert.equal(armorBlackout(20.12,[20.15],[20]),0);
  assert.equal(armorBlackout(20.12,[20.15,20.09,20.07,20.02],[20.05]),7);
  assert.equal(armorBlackout(19.99,[20]),0);
  assert.equal(armorBlackout(20.01,[20]),1);
});
const catalog=require('../player/catalog.json')['drive/models'];
const designs=Object.values(catalog.models).filter(m=>m.role!=='aerial').map(m=>m.asset);
for(const url of new Set([...designs,...catalog.builtin_skins.map(s=>s.asset),...files])){
  test('Armour blackout isolates both lamps and their halos on every face '+url,async()=>{
    const template=await load(url);
    for(const team of ['red','blue']){
      const asset=cloneForTeam(template,team),armor=armorLights(asset);
      const {windows,draw}=robotStrips(asset,url,armor),state=chassisLighting(asset),restore=batchSidePlates(asset);
      const batch=stripBatch(19),g=batch.mesh.geometry;
      asset.updateMatrixWorld(true);
      const plates=windows.filter(w=>w.face!==undefined);
      assert.equal(plates.length,8);
      for(const {mesh,from,face} of plates){
        const point=from.clone().applyMatrix4(mesh.matrixWorld);
        const projection=[point.x,point.z,-point.x,-point.z];
        assert.equal(face,projection.indexOf(Math.max(...projection)),url);
        const shader={...T.ShaderLib.standard,uniforms:{}};
        mesh.material.onBeforeCompile(shader);
        assert.equal(shader.uniforms.uArmorMask,armor.mask);
      }
      state.flash(.25);
      for(let face=0;face<4;face++){
        const hits=[-1000,-1000,-1000,-1000];hits[face]=1;
        armor.mask.value=armorBlackout(1.099,hits);
        draw(batch);batch.commit();
        assert.equal(g.instanceCount,windows.length-2);
        windows.filter(w=>w.face!==face).forEach((w,i)=>{
          assert.ok(position(g,'startPoint',i).distanceTo(w.from.clone().applyMatrix4(w.mesh.matrixWorld))<2e-6);
        });
        armor.mask.value=armorBlackout(1.1,hits);
        draw(batch);batch.commit();
        assert.equal(g.instanceCount,windows.length);
      }
      restore();batch.dispose();
    }
  });
}
test('the dual arm supplies its live LI01 interval to neighbours without a duplicate halo',async()=>{
  const url='/assets/robot-heavy-dual.glb',root=cloneForTeam(await load(url),'red');
  const state=chassisLighting(root),rig=robotStrips(root,url),lit=[];
  const batch=stripBatch(19,undefined,(a,b,w,c)=>lit.push([a.distanceTo(b),c.clone()]));
  try{
    root.updateMatrixWorld(true);
    assert.equal(rig.health.mesh.parent.name,'DualBar');
    for(const hp of [100,25,0]){
      lit.length=0;
      state.power(true,hp,100,hp===25);
      rig.draw(batch);batch.commit();
      assert.equal(batch.mesh.geometry.instanceCount,rig.windows.length);
      assert.equal(lit.length,rig.windows.length+Number(hp>0));
      if(hp){
        assert.ok(Math.abs(lit[0][0]-.243*hp/100)<1e-6);
        assert.equal(lit[0][1].g>lit[0][1].r,hp===25);
      }
    }
  }finally{batch.dispose();}
});

for(const url of files)test('Continuous plate pairs, moving mounts and LI01 intervals '+url,async()=>{
  const template=await load(url);
  for(const team of ['red','blue']){
    const asset=cloneForTeam(template,team),state=chassisLighting(asset),restore=batchSidePlates(asset);
    const {windows,draw,centres}=robotStrips(asset,url),plates=windows.filter(w=>!w.mesh.userData.li01Lens&&w.mesh!==state.reader);
    for(const [face,c] of centres.entries()){
      const pair=windows.filter(w=>w.face===face);
      assert.equal(pair.length,2);
      const mean=new T.Vector3();
      for(const w of pair){
        assert.equal(c.mesh,w.mesh);
        mean.add(w.from).add(w.to);
      }
      assert.ok(mean.multiplyScalar(.25).distanceTo(c.point)<1e-6);
    }
    assert.equal(plates.length,8);
    const reader=windows.filter(w=>w.mesh===state.reader);
    assert.equal(reader.length,4);
    for(const {from,to,half} of reader){
      const mid=from.clone().lerp(to,.5);
      assert.ok(Math.abs(from.distanceTo(to)-.044)<1e-6);
      assert.ok(Math.abs(half.y-.0025)<1e-6);
      assert.ok(Math.abs(mid.y)<1e-7&&to.clone().sub(from).cross(half).dot(mid)>0);
    }
    const batch=stripBatch(19),g=batch.mesh.geometry;
    function sample(){
      asset.updateMatrixWorld(true);draw(batch);batch.commit();
      return g.instanceCount;
    }
    const fi=windows.indexOf(reader[0]);
    state.flash(.25,1);sample();
    const full=g.getAttribute('tint').getW(fi);
    state.flash(.25,.24);sample();
    assert.ok(g.getAttribute('tint').getW(fi)<full);
    const main=windows.findIndex(w=>w.level);
    const aux=windows.filter(w=>w.mesh.name==='LightBarAux');
    if(asset.getObjectByName('LightBarMain')){
      assert.equal(aux.length,2);
      for(const w of aux){
        assert.ok(w.from.z*w.to.z>0);
        assert.ok(Math.abs(w.from.distanceTo(w.to)-.049069279)<1e-6);
      }
    }
    state.power(true,50,100);state.flash(.25);
    assert.equal(sample(),windows.length);
    const tint=g.getAttribute('tint'),low=tint.getW(0);
    state.flash(0);sample();assert.ok(tint.getW(0)>low);
    state.flash(.25);sample();
    assert.equal(tint.getX(0)>tint.getZ(0),team==='red');
    if(main>=0){
      const span=()=>position(g,'startPoint',main).distanceTo(position(g,'endPoint',main));
      assert.ok(Math.abs(span()-.1215)<1e-6);
      state.power(true,25,100,true);sample();
      assert.ok(Math.abs(span()-.06075)<1e-6);
      assert.ok(tint.getY(main)>tint.getX(main)&&tint.getY(main)>tint.getZ(main));
      state.power(true,0,100);assert.equal(sample(),windows.length-1);
    }
    state.power(false);assert.equal(sample(),0);
    state.power(true);asset.position.set(7,1,-14);asset.scale.set(1.25,.83,1.7);asset.rotation.y=1.2;
    assert.equal(sample(),windows.length);
    for(const [i,w] of windows.entries()){
      const a=position(g,'startPoint',i),b=position(g,'endPoint',i);
      assert.ok(a.distanceTo(w.from.clone().applyMatrix4(w.mesh.matrixWorld))<2e-6);
      assert.ok(b.distanceTo(w.to.clone().applyMatrix4(w.mesh.matrixWorld))<2e-6);
      assert.ok(w.from.distanceTo(w.to)>.04&&w.from.distanceTo(w.to)<.25);
      assert.ok(position(g,'across',i).length()>.001);
    }
    const parent=plates[0].mesh.parent;
    parent.visible=false;assert.ok(sample()<=windows.length-2);
    parent.visible=true;restore();batch.dispose();
    const scene=new T.Scene();scene.add(asset);
    const clear=studioStrips(scene,asset,url);scene.updateMatrixWorld(true);
    assert.equal(scene.getObjectByName('StripHalos').geometry.instanceCount,windows.length);
    clear();assert.equal(scene.getObjectByName('StripHalos'),undefined);
  }
});
test('The base crown and rotating outpost black out independently from the sensor and tower lights',async()=>{
  for(const [url,name,other,face] of [
    ['/assets/base-crown-rmuc2027.glb','UpperPlateLights','ReceiverSensorLights',5],
    ['/assets/outpost-rmuc2027.glb','ArmorLights','TowerLights',1],
  ]){
    const asset=cloneForTeam(await load(url),'blue'),mask=structureArmorLights(asset);
    const lamp=asset.getObjectByName(name),otherLamp=asset.getObjectByName(other);
    assert.notEqual(lamp.material,otherLamp.material);
    const shader={...T.ShaderLib.standard,uniforms:{}};
    lamp.material.onBeforeCompile(shader);
    const times=Array(6).fill(-1000);times[face]=3;
    mask.value=armorBlackout(3.05,times);
    assert.equal(shader.uniforms.uArmorMask.value,1<<face);
    assert.equal(armorBlackout(3.1,times),0);
  }
});
test('The core keeps 37 independent angular ticks and two contiguous side windows',()=>{
  const rig=createTechCore('red');
  const halo=rig.head.getObjectByName('StripHalos');
  assert.ok(halo.isMesh&&halo.material.depthTest&&!halo.material.depthWrite);
  assert.equal(halo.geometry.getAttribute('startPoint').count,39);
  rig.dispose();assert.equal(rig.head.getObjectByName('StripHalos'),undefined);
});

test('The number panel keeps its exterior contour through distant and handset LODs',async()=>{
  const {bindRobotLod,preloadRobotLod}=require('../frontend/src/robotLod.ts');
  const oldFetch=globalThis.fetch;
  try{
    globalThis.fetch=async url=>new Response(fs.readFileSync(url));
    assert.equal((await preloadRobotLod()).length,3);
  }finally{globalThis.fetch=oldFetch;}
  const root=applyArmorFilm(cloneForTeam(await load('/assets/robot-2733-spec2027.glb'),'red'));
  const restore=batchSidePlates(root);
  const housing=root.getObjectByName('SideArmorHousing');
  const group=root.children.find(m=>m.name==='PlateBatch'&&m.material===housing.material);
  const camera=new T.PerspectiveCamera(60,1,.01,100);
  let detail='high';
  const change=bindRobotLod(root,true,()=>detail);
  await Promise.resolve();
  const {first,count}=housing.geometry.userData.numberPanel;
  const {start,end}=housing.geometry.userData.numberPanel;
  const near=housing.geometry,depth=near.attributes.position;
  for(let i=start;i<end;i++)if(depth.getX(i)>=-.000301)assert.ok(Math.abs(depth.getX(i))<1e-7);
  const face=housing.geometry.index.array.slice(first,first+count);
  change(camera,new T.Vector3(0,0,-4),900,false);
  const exterior=housing.geometry;
  assert.notEqual(exterior,near);
  assert.equal(exterior.attributes.position,depth);
  assert.deepEqual(exterior.index.array.slice(-count),face);
  change(camera,new T.Vector3(0,0,-60),900,false);
  assert.equal(housing.geometry.index.count,exterior.index.count);
  detail='low';change(camera,new T.Vector3(0,0,-60),900,false);
  assert.equal(housing.geometry.index.count,exterior.index.count);
  assert.equal(group.geometry.index.count,exterior.index.count);
  restore();
});

test('Number ink is upright and centred on its own bounds, with an unrotated mount',()=>{
  const vm=require('node:vm'),ts=require('typescript');
  const source=fs.readFileSync(path.join(__dirname,'../frontend/src/robotRig.ts'),'utf8');
  const calls=[],ctx={scale:(x,y)=>calls.push([x,y]),measureText:()=>({actualBoundingBoxLeft:28,actualBoundingBoxRight:26,
    actualBoundingBoxAscent:41,actualBoundingBoxDescent:35,width:64}),fillText:(...args)=>calls.push(args)};
  const scope={exports:{},require:()=>T,document:{createElement:()=>({getContext:()=>ctx})}};
  vm.runInNewContext(ts.transpileModule(source,{compilerOptions:{
    module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,scope);
  const root=new T.Group(),mount=new T.Group();
  root.userData.whiteArmorDigits=true;mount.name='ArmorNumber0';mount.rotation.x=Math.PI/2;root.add(mount);
  const second=mount.clone();second.name='ArmorNumber1';root.add(second);
  const release=scope.exports.applyArmorNumber(root,'4');
  assert.equal(ctx.font,'bold 120px Arial');assert.deepEqual(calls,[[4,4],['4',65,67,118]]);
  root.updateMatrixWorld(true);
  const label=mount.children[0];
  assert.ok(label.material.isMeshStandardMaterial);
  assert.equal(label.material.roughness,.29);
  assert.equal(label.material.map.image.width,512);
  assert.equal(label.material.map.anisotropy,8);
  assert.ok(new T.Vector3(0,0,-1).transformDirection(label.matrixWorld).y>.99999);
  const restore=batchSidePlates(root);
  const batch=root.getObjectByName('PlateBatch');
  assert.equal(batch.count,2);
  assert.equal(batch.material,label.material);
  assert.ok(batch.receiveShadow);
  restore();release();assert.equal(mount.children.length,0);
});

const {mountMatrixArmor,mountOutpostMatrix,mountPrivateMatrix}=require('../frontend/src/matrixArmor.ts');
const {studioRobot,applyArmorFilm}=require('../frontend/src/studioRobot.ts');
const {frontOnZ}=require('../frontend/src/robotSignals.ts');
test('Outpost panels rotate with the rotor and track ownership and hit flashes',async()=>{
  const asset=cloneForTeam(await load('/assets/outpost-rmuc2027.glb'),'red');
  const lamp=asset.getObjectByName('ArmorLights'),rotor=asset.getObjectByName('ArmorRotor');
  const step=await load(require('../frontend/src/matrixArmor.ts').STEP_ARMOR);
  const release=mountOutpostMatrix(asset,{value:2},step);
  assert.equal(rotor.getObjectByName('MovingSteel').visible,false);
  lamp.material.emissive.set('#2f8cff');
  rotor.rotation.y=.41;
  asset.updateMatrixWorld(true);
  for(let i=0;i<3;i++){
    const plate=rotor.getObjectByName('MatrixArmor'+i);
    const normal=new T.Vector3(0,0,1).transformDirection(plate.matrixWorld);
    const p=new T.Vector3().setFromMatrixPosition(plate.matrixWorld);
    assert.equal(plate.userData.stepSolidId,2420107);
    assert.equal(plate.geometry,step.getObjectByName('Rotor'+i).geometry);
    assert.ok(Math.abs(p.y-[1.111825,1.218223,1.317953][i])<1e-6);
    assert.ok(Math.abs(Math.hypot(p.x,p.z)-[.283567,.278621,.283614][i])<.00001);
    assert.ok(normal.x*p.x+normal.z*p.z>.26&&Math.abs(normal.y+Math.sin(Math.PI/12))<.0001);
    plate.onBeforeRender();
    assert.equal(plate.material.emissiveIntensity===0,i===1);
    assert.ok(plate.material.emissive.equals(lamp.material.emissive));
  }
  assert.ok(!lamp.visible);
  release();
  assert.ok(lamp.visible&&rotor.getObjectByName('MovingSteel').visible&&!rotor.getObjectByName('MatrixArmor0'));
});
test('Private panels use the inspected link frame and preserve physical dimensions',()=>{
  const root=new T.Group(),link=new T.Group();
  root.add(link);root.scale.setScalar(.001);
  const rig={scale:.001,armor:[0,1,2,3].map(()=>({link:0,xyz:[200,0,100],normal:[1,0,0],up:[0,0,1]}))};
  const release=mountPrivateMatrix(rig,{root,nodes:[link]},'3',new T.MeshStandardMaterial());
  root.updateMatrixWorld(true);
  const box=new T.Box3().setFromObject(link,true);
  assert.ok(Math.abs(box.max.x-.206)<1e-6);
  assert.ok(Math.abs(box.max.y-box.min.y-.14086)<1e-6);
  release();assert.equal(link.children.length,0);
});
for(const url of new Set([...designs,...catalog.builtin_skins.map(s=>s.asset),...files])){
  test('Matrix panels face outward and release cleanly on '+url,async()=>{
    const template=await load(url);
    for(const team of ['red','blue']){
      const root=team==='red'?studioRobot(template,team):applyArmorFilm(cloneForTeam(template,team));
      const strips=robotStrips(root,url,armorLights(root)),state=chassisLighting(root);
      const old=strips.windows.filter(w=>w.face!==undefined);
      const classic=new Map();
      root.traverse(o=>{if(o.isMesh)classic.set(o,[o.geometry,o.visible]);});
      assert.equal(old.length,8,url);
      for(const [slot,count] of [['1',44],['3',54],['4',60],['7',51]]){
        state.power(true);
        const dispose=mountMatrixArmor(strips,slot);
        assert.ok(dispose,url);
        root.updateMatrixWorld(true);
        const panels=Array.from({length:4},(_,face)=>root.getObjectByName('MatrixArmor'+face));
        for(const [mesh,[,visible]] of classic){
          if(frontOnZ(mesh)||mesh.name==='SideArmorHousing'||mesh.material.name==='SideArmorHousing'||
             mesh.parent.name.startsWith('ArmorNumber')||
             (url==='/assets/rm27/A234.glb'&&old.some(w=>w.mesh.parent===mesh.parent))||
             (url==='/assets/rm27/TDT.glb'&&mesh.parent.name==='Chassis'&&mesh.material.name==='Marking')){
            assert.equal(mesh.visible,false,url+' old '+mesh.name);
          }else if(mesh.material.name==='TeamGlow'&&!old.some(w=>w.mesh===mesh)){
            assert.equal(mesh.visible,visible,url+' accessory '+mesh.name);
          }
        }
        const {data,width}=panels[0].material.emissiveMap.image;
        let dots=0;
        // A one-pitch guard around the grid contains only the spill.
        for(let y=3;y<15;y++)for(let x=3;x<17;x++)if(data[4*((20*y+10)*width+20*x+10)])dots++;
        assert.equal(dots,count,slot);
        for(let i=0;i<4;i++){
          const panel=panels[i],normal=new T.Vector3(0,0,1).transformDirection(panel.matrixWorld);
          const up=new T.Vector3(0,1,0).transformDirection(panel.matrixWorld);
          assert.ok([normal.x,normal.z,-normal.x,-normal.z][i]>.8,url+' face '+i+' '+normal.toArray());
          assert.ok(up.y>.8,url);
          if(slot==='4'){
            const position=panel.geometry.attributes.position;
            assert.equal(panel.userData.stepSolidId,4846161);
            const uv=panel.geometry.attributes.uv,window=new T.Box3();
            let rear=Infinity;
            for(let j=0;j<position.count;j++){
              rear=Math.min(rear,position.getZ(j));
              if(uv.getX(j)>0)window.expandByPoint(new T.Vector3().fromBufferAttribute(position,j));
            }
            const size=window.getSize(new T.Vector3());
            assert.ok(Math.abs(size.x-.115)<.0001&&Math.abs(size.y-.1)<.0001&&size.z<1e-6);
            const back=new T.Vector3(0,0,rear).applyMatrix4(panel.matrix);
            const lamp=old.find(w=>w.face===i).mesh;
            if(lamp.parent.name!=='Chassis'){
              const local=back.applyMatrix4(lamp.matrix.clone().invert());
              assert.ok(Math.abs((frontOnZ(lamp)?local.z-.009:local.x)+.019)<1e-6,url+' rear seat '+i);
            }
            // The light window must clear the side keepers at the two
            // lower corners, the top crossbar and the upper left retaining lip.
            const points=url==='/assets/rm27/TCR4Leg.glb'&&i===2?[[0,53],[54,53]]:
              url==='/assets/rm27/DreamChaser7.glb'&&i===3?[[-60,52],[60,52]]:
              (url==='/assets/rm27/robot-2771-spec2027.glb'||url==='/assets/rm27/robot-2771-three.glb')&&i%2?[[-48,-52],[48,-52]]:[];
            for(const [x,y] of points){
              const origin=new T.Vector3(x/1000,y/1000,.02).applyMatrix4(panel.matrixWorld);
              const ray=new T.Raycaster(origin,normal.clone().negate(),0,.03);
              const hits=[];
              root.traverseVisible(o=>{if(o.isMesh)o.raycast(ray,hits);});
              assert.ok(hits.sort((a,b)=>a.distance-b.distance)[0]?.object===panel,url+' keeper '+i);
            }
          }
          const w=old.find(w=>w.face===i);
          assert.equal(w.mesh.visible,false);
          strips.mask.value=1<<i;
          panels.forEach((p,j)=>{p.onBeforeRender();assert.equal(p.material.emissiveIntensity===0,i===j);});
        }
        strips.mask.value=0;
        state.power(false);
        for(const p of panels){p.onBeforeRender();assert.equal(p.material.emissiveIntensity,0);}
        dispose();
        for(const p of panels)assert.equal(p.parent,null);
        assert.ok(old.every(w=>w.mesh.visible));
        for(const [o,[g,visible]] of classic){
          assert.ok(o.geometry===g&&o.visible===visible,url+' restore '+o.name);
        }
      }
    }
  });
}

test('New armor shares one light bake per design without coupling power or hit masks',async()=>{
  const url='/assets/rm27/balance.glb',model=await load(url);
  const [red,blue]=['red','blue'].map(team=>{
    const root=cloneForTeam(model,team),strips=robotStrips(root,url,armorLights(root));
    const release=mountMatrixArmor(strips,'4');
    return {root,strips,release,material:root.getObjectByName('MatrixArmor0').material};
  });
  const texture=red.material.emissiveMap;
  assert.equal(texture,blue.material.emissiveMap);
  assert.notEqual(red.material,blue.material);
  assert.equal(red.material.metalness,0);
  assert.ok(red.material.specularIntensity>0&&red.material.specularIntensity<.5);
  const {width,height,data}=texture.image;
  const pixel=(x,y,k)=>data[4*((height-1-y)*width+x)+k];
  // On the top border the bright centres separate but the spill joins.
  assert.ok(pixel(110,30,0)>245&&pixel(120,30,0)<5);
  assert.ok(pixel(120,30,1)>80&&pixel(120,30,2)>50);
  assert.ok(pixel(40,40,0)>240);
  assert.ok(pixel(110,30,3)<pixel(110,130,3));
  assert.equal(pixel(110,130,3),255);
  let disposed=0;texture.addEventListener('dispose',()=>disposed++);
  red.strips.mask.value=1;
  for(const {root} of [red,blue])root.getObjectByName('MatrixArmor0').onBeforeRender();
  assert.equal(red.material.emissiveIntensity,0);
  assert.ok(blue.material.emissiveIntensity>0);
  red.release();assert.equal(disposed,0);
  blue.release();assert.equal(disposed,1);
});

test('live matrix optics sample the drawn face despite a stale number pivot or a turning chassis',async()=>{
  const {visionObstacles}=require('../frontend/src/groundOptics.ts');
  const {plateSight}=require('../frontend/src/aiming.ts');
  const xyz=p=>[p.x,p.z,p.y];
  for(const [slot,model] of [[1,2712],[3,2733],[4,2735],[7,2773]]){
    const url=catalog.models[model].asset;
    const root=applyArmorFilm(cloneForTeam(await load(url),'blue'));
    const strips=robotStrips(root,url,armorLights(root)),release=mountMatrixArmor(strips,String(slot));
    root.updateMatrixWorld(true);
    const id='blue-'+slot,rigs=new Map([[id,root]]);
    const scan=visionObstacles(rigs,'red-3');
    for(let face=0;face<4;face++){
      const panel=strips.plates[face],center=panel.getWorldPosition(new T.Vector3());
      const n=new T.Vector3(0,0,1).transformDirection(panel.matrixWorld);
      const eye=center.clone().addScaledVector(n,5);eye.y=.55;
      const forward=center.clone().sub(eye).normalize();
      const up=new T.Vector3(0,1,0).projectOnPlane(forward).normalize();
      const lens={eye:xyz(eye),muzzle:xyz(eye),forward:xyz(forward),up:xyz(up)};
      const sample=()=>{
        const sight=plateSight({obstacles:[],terrain:[]},{...lens,blocked:scan({vision:eye},0,0)});
        const normal=n.clone().applyAxisAngle(new T.Vector3(0,1,0),.18);
        sight.consider(id,xyz(center.clone().addScaledVector(n,-.0031)),xyz(normal),face,0,.135,.125);
        return sight.resolve(id,face);
      };
      assert.ok(sample()?.exposure>.9,model+' face '+face);
      const cover=new T.Mesh(new T.BoxGeometry(.5,.5,.5));
      cover.position.lerpVectors(eye,center,.5);cover.updateMatrixWorld(true);
      rigs.set('red-4',cover);
      assert.equal(sample(),null);
      rigs.delete('red-4');
      cover.geometry.dispose();cover.material.dispose();
    }
    release();
  }
});
