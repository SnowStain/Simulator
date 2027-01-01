const {test}=require('node:test')
const assert=require('node:assert/strict')
const {modelTeam,shortName,stripName,panelTeam,robotTeam,labelPrivateRobot,rigLabel}=require('../frontend/src/player/lineupNames.ts')
const {watchTarget,applyPlayerModels}=require('../frontend/src/player/formation.ts')
const {validate,encode,decode}=require('../frontend/src/player/privateRig.ts')
const {models,builtin_skins}=require('../player/catalog.json')['drive/models']
const labels={
   305:'ARTINX',2711:'ARTINX',2712:'Taurus',2733:'ARTINX',2734:'Alliance',
  2735:'ORIGIN',2736:'Taurus',2737:'TCR',2738:'TCR',2761:'ARTINX',2764:'ARTINX',
  2771:'ARTINX',2773:'ARTINX',2774:'TDT',2775:'Taurus',2776:'追梦',
}

test('all player models have the same team on the roster, host panel and replay',()=>{
  assert.deepEqual(Object.keys(models),Object.keys(labels))
  const titles=new Set(),strips=new Set()
  for(const model of Object.values(models)){
    const team=labels[model.slot]
    assert.equal(modelTeam(model),team)
    assert.equal(panelTeam(model.name),team)
    assert.equal(robotTeam({design_name:model.name}),team)
    const robot={model_slot:model.slot,role:model.role,team:'blue',slot:3}
    assert.equal(robotTeam(robot),team)
    assert.ok(watchTarget(robot).endsWith(' · '+team))
    assert.ok(shortName(model).startsWith(team+' · '))
    assert.ok(stripName(model).startsWith(team))
    titles.add(shortName(model))
    strips.add(model.role+' '+stripName(model))
  }
  assert.equal(titles.size,Object.keys(models).length)
  assert.equal(strips.size,titles.size)
})

test('all built-in appearances and archived three-wheel names keep their team',()=>{
  for(const skin of builtin_skins){
    const robot={model_slot:skin.base_model,model_asset:skin.asset}
    applyPlayerModels({season:'2027',robots:[robot]})
    assert.equal(robotTeam(robot),labels[skin.base_model])
    assert.equal(panelTeam(robot.design_name),labels[skin.base_model])
  }
  for(const id of [2771,305])assert.equal(panelTeam(models[id].name+' · 三摩擦'),labels[id])
  const custom=models[2771].name+' 定制'
  assert.equal(panelTeam(custom),custom)
})

test('private names round-trip independently of inventory keys and match data',async()=>{
  const pose={xyz:[0,0,0],rpy:[0,0,0]}
  const joint={...pose,parent:-1,name:'root',axis:[0,0,1],min:0,max:0,gain:1,bias:0,kind:'fixed',source:'zero',velocity:false}
  const visual={...pose,kind:'box',size:[1,1,1],color:[1,1,1]}
  const rig={name:'自定义机体的完整名称',baseModel:2771,lift:0,scale:1,links:[{joint,visuals:[visual]}]}
  assert.equal(rigLabel(validate(rig)),rig.name)
  assert.equal(rigLabel({...rig,displayName:'  '}),rig.name)
  for(const displayName of ['多\n行','1234567890123'])assert.throws(()=>validate({...rig,displayName}),/展示简称/)
  const saved=await decode(await encode({...rig,displayName:'我的哨兵'}))
  assert.equal(saved.name,rig.name)
  const robot=Object.freeze({model_slot:2771})
  labelPrivateRobot(robot,saved)
  assert.equal(robotTeam(robot),'我的哨兵')
  assert.equal(robotTeam({...robot}),'ARTINX')
})
