const {test}=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),ts=require('typescript'),vm=require('node:vm');
const THREE=require('three');
const source=fs.readFileSync(path.join(__dirname,'../frontend/src/teamMaterials.ts'),'utf8');
const js=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}});
const scope={exports:{},require};
vm.runInNewContext(js.outputText,scope);
const {chassisLighting,cloneForTeam}=scope.exports;

test('kill and revive reuse opaque programs, reset hit flashes and preserve shared skin materials',()=>{
  const template=new THREE.Group(),box=new THREE.BoxGeometry();
  const hull=new THREE.MeshStandardMaterial({name:'TeamPrimary',color:0xffffff});
  const lamp=new THREE.MeshStandardMaterial({name:'TeamGlow',color:0xffffff,emissive:0xffffff});
  const glass=new THREE.MeshStandardMaterial({transparent:true,opacity:.4,color:0x876543});
  template.add(new THREE.Mesh(box,[hull,lamp,glass]),new THREE.Mesh(box,lamp));
  const robot=cloneForTeam(template,'blue');
  const materials=robot.children[0].material;
  const light=chassisLighting(robot);
  assert.equal(light.lamps.length,1);
  assert.equal(robot.children[1].material,materials[1]);
  assert.notEqual(materials[1],lamp);
  const renderState=m=>[m.uuid,m.version,m.transparent,m.opacity,m.depthWrite,m.alphaTest];
  const colors=m=>[...m.color.toArray(),...m.emissive.toArray(),m.emissiveIntensity];
  const states=materials.map(renderState),original=materials.map(colors);
  for(let frame=0;frame<1000;frame++){
    materials[1].emissive.set(0xffffff);
    materials[1].emissiveIntensity=10;
    light.power(false);
    light.power(false);
    assert.equal(materials[1].emissiveIntensity,0);
    assert.equal(materials[1].color.b,original[1][2]*.32);
    assert.deepEqual(materials.map(renderState),states);
    light.power(true);
    assert.deepEqual(materials.map(colors),original);
    assert.deepEqual(materials.map(renderState),states);
  }
  assert.equal(lamp.emissiveIntensity,1);
  assert.equal(hull.color.getHex(),0xffffff);
});
