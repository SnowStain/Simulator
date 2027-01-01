const {test}=require('node:test')
const assert=require('node:assert/strict')
const {createElement}=require('react')
const {renderToStaticMarkup}=require('react-dom/server')
const {newPlan,formation,modelsFor,playerHardware,shortName,applyPlayerModels}=require('../frontend/src/player/formation.ts')
const {trainingSetup}=require('../frontend/src/mobile/training.ts')
const {TouchControls}=require('../frontend/src/mobile/TouchControls.tsx')
const {DriveStart,FoldStatus}=require('../frontend/src/DriveHud.tsx')
const {directFold,nextFold}=require('../frontend/src/pilotHud.ts')
const raw=require('../player/catalog.json')
const hardware=playerHardware(raw['drive/models'])
const catalog={...raw.health,...hardware,skins:hardware.builtin_skins}
const labels={2736:['折叠','展开'],2737:['折叠','展开'],2738:['降姿','复位'],2775:['折叠','展开'],2776:['降台','升台']}
const controls=robot=>renderToStaticMarkup(createElement(TouchControls,{pilot:{current:null},robot}))

test('305 keeps the CAD rig when the lobby or replay supplies a stale model URL',()=>{
  const {BALANCE_CAD}=require('../frontend/src/rmCad.ts')
  const server=structuredClone(raw['drive/models'])
  server.models[305].asset=''
  assert.equal(playerHardware(server).models[305].asset,BALANCE_CAD)
  assert.equal(server.models[305].asset,'')
  const frame={season:'2027',robots:[{model_slot:305,model_asset:''},{model_slot:2735,model_asset:catalog.models[2735].asset}]}
  applyPlayerModels(frame)
  assert.equal(frame.robots[0].model_asset,BALANCE_CAD)
  assert.equal(frame.robots[1].model_asset,catalog.models[2735].asset)
})

for(const id of [2736,2737,2738,2775,2776]){
  const model=catalog.models[id]
  const seats=id<2775?[3,4]:[7]
  test('RM26 '+id+' can be piloted or assigned to AI on either side, including mobile training',()=>{
    assert.equal(shortName(model),{
      2736:'Taurus · 过洞步兵',2737:'TCR · 折叠全向步兵',2738:'TCR · 四腿压缩步兵',
      2775:'Taurus · 过洞哨兵',2776:'追梦 · 变形哨兵',
    }[id])
    const available=catalog.seasons['2027'].slots.filter(slot=>modelsFor(catalog,'2027',slot).some(m=>m.slot===id))
    assert.deepEqual(available,seats)
    for(const team of ['red','blue'])for(const slot of seats){
      const plan=newPlan(catalog),squads=plan.squads['2027'],opponent=team==='red'?'blue':'red'
      plan.team=team
      squads[team].seat=slot
      squads[team].lineup[slot]=squads[opponent].lineup[slot]=id
      const drive=formation(plan,catalog)
      assert.equal(drive.slot,slot)
      assert.equal(drive.lineup[slot],id)
      assert.equal(drive.opponent_lineup[slot],id)
      assert.equal(drive.modes[team][slot],undefined)
      assert.equal(drive.modes[opponent][slot],'ai')
      const {init,metadata}=trainingSetup(drive,catalog)
      assert.equal(metadata.driver.team,team)
      assert.equal(metadata.driver.slot,slot)
      for(const side of ['red','blue'])assert.equal(init.lineups[side].find(r=>r.slot===slot).model,id)
      squads[team].seat=slot===7?3:7
      assert.equal(formation(plan,catalog).modes[team][slot],'ai')
      squads[team].modes[slot]='off'
      assert.ok(!trainingSetup(formation(plan,catalog),catalog).init.lineups[team].some(r=>r.slot===slot))
    }
  })

  test('RM26 '+id+' preserves the recorded model and stroke and exposes the next legal touch action',()=>{
    const robot={team:'red',slot:seats[0],role:model.role,model_slot:id,model_asset:model.asset,alive:true,
      transform_allowed:model.transform_allowed,transform_progress:.5}
    applyPlayerModels({season:'2027',robots:[robot]})
    assert.equal(robot.design_name,model.name)
    assert.equal(robot.design_focus,model.focus)
    assert.equal(robot.model_asset,model.asset)
    assert.equal(robot.transform_progress,.5)
    assert.equal(directFold(robot),true)
    assert.equal(nextFold(robot,null),null)
    assert.ok(controls(robot).includes('aria-label="调整中"'))
    const brief=renderToStaticMarkup(createElement(DriveStart,{robot,countdown:3}))
    const guide=id===2776?'降下 / 升起云台':id===2738?'降姿过洞 / 复位':'折叠 / 展开云台'
    assert.ok(brief.includes('E '+guide))
    if(id===2776){
      const status=renderToStaticMarkup(createElement(FoldStatus,{robot:{...robot,transform_progress:1},wanted:false}))
      assert.ok(status.includes('等待升台 · 留意上方净空'))
    }
    for(const [index,label] of labels[id].entries()){
      robot.transform_progress=index?1-1e-10:1e-10
      assert.equal(nextFold(robot,null),index===0)
      assert.equal(nextFold(robot,index===0),null)
      assert.ok(controls(robot).includes('aria-label="'+label+'"'))
      assert.ok(!controls({...robot,transform_allowed:false}).includes('aria-label="'+label+'"'))
      assert.equal(nextFold({...robot,alive:false},null),null)
    }
  })
}
