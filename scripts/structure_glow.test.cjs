const {test}=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path');
const {GLTFLoader}=require('three/examples/jsm/loaders/GLTFLoader.js');
const {cloneForTeam}=require('../frontend/src/teamMaterials.ts');
const {structureArmorLights}=require('../frontend/src/armorLights.ts');
const {structureGlow}=require('../frontend/src/structureGlow.ts');
const {mountOutpostMatrix,STEP_ARMOR}=require('../frontend/src/matrixArmor.ts');
async function load(url){
  const bytes=fs.readFileSync(path.join(__dirname,'../frontend/public',url));
  return (await new GLTFLoader().parseAsync(Uint8Array.from(bytes).buffer,'')).scene;
}
for(const [file,base,matrix] of [['base-crown-rmuc2027',true,false],['outpost-rmuc2027',false,false],['outpost-rmuc2027',false,true]]){
  test(file+' LED scatter follows physical faces, blackout and restored power (matrix='+matrix+')',async()=>{
    const root=cloneForTeam(await load('/assets/'+file+'.glb'),'red');
    const mask=structureArmorLights(root);
    const release=matrix?mountOutpostMatrix(root,mask,await load(STEP_ARMOR)):null;
    const rig=structureGlow(root,mask,base);
    const {points,bounce}=rig;
    const {poses,radiance}=points.material.uniforms;
    assert.ok(points.material.depthTest&&!points.material.depthWrite);
    const source=root.getObjectByName(base?'UpperPlateLights':'ArmorLights');
    const lamp=matrix?root.getObjectByName('MatrixArmor1'):source;
    const ids=poses.value.flatMap((p,i)=>p===lamp.matrixWorld?[i]:[]);
    assert.equal(ids.length,matrix?1:3);
    root.updateMatrixWorld(true);
    rig.update(true);
    assert.ok(ids.every(i=>radiance.value[i].w>0));
    assert.ok(bounce.intensity>0&&bounce.color.r>bounce.color.b);
    if(!base)root.getObjectByName('ArmorRotor').rotation.y=.8;
    root.updateMatrixWorld(true);
    mask.value=1<<(base?4:1);
    rig.update(true);
    assert.equal(ids.filter(i=>radiance.value[i].w===0).length,1);
    rig.update(false);
    assert.ok(radiance.value.every(c=>c.w===0));
    assert.equal(bounce.intensity,0);
    mask.value=0;
    source.material.emissive.set('#2f8cff');
    rig.update(true);
    assert.ok(ids.every(i=>radiance.value[i].w>0&&radiance.value[i].z>radiance.value[i].x));
    rig.dispose();release?.();
  });
}
