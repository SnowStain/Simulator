const {test}=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),ts=require('typescript'),vm=require('node:vm');
const source=fs.readFileSync(path.join(__dirname,'../frontend/src/player/armorState.ts'),'utf8');
const scope={exports:{},require};
vm.runInNewContext(ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,scope);
const {selectPoint,radiusMM,unavailableReason}=scope.exports;
test('detector origin, edges and millimetre rounding',()=>{
  const size=[135,125];
  assert.deepEqual([...selectPoint(0,125,size)],[0,0]);
  assert.deepEqual([...selectPoint(135,0,size)],[135,125]);
  assert.deepEqual([...selectPoint(66.9,63.3,size)],[67,62]);
  assert.equal(selectPoint(136,0,size),null);
  assert.equal(selectPoint(NaN,1,size),null);
  for(const width of [135,170,230]){
    assert.ok(Math.abs(radiusMM([width,125],1/3)**2*Math.PI-width*125/3)<1e-9);
  }
});
test('no preview until both sampled accuracies exist',()=>{
  const ready={hits:10,fraction:1/3};
  assert.match(unavailableReason({hits:9},ready),/己方/);
  assert.match(unavailableReason(ready,{hits:9}),/对方/);
  assert.match(unavailableReason({...ready,fraction:null},ready),/散布/);
  assert.equal(unavailableReason(ready,ready),'');
});
