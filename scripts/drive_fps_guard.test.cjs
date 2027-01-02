const {test}=require('node:test');
const assert=require('node:assert/strict');
const {loadMeter}=require('./drive_fps_guard.cjs');

test('ignore the measured server, allow a parked desktop and yield when play resumes',()=>{
  const sample=loadMeter(7);
  assert.equal(sample({time:1,processes:[[7,200],[12,8100],[13,700]]}),null);
  const idle=sample({time:1001,processes:[[7,1800],[12,8160],[13,795]]});
  assert.equal(idle.busy,false);
  assert.equal(idle.peak,.155);
  const playing=sample({time:2001,processes:[[7,2500],[12,8930],[13,1095]]});
  assert.equal(playing.busy,true);
  assert.equal(playing.peak,1.07);
});

test('opening a client invalidates the run before its first render',()=>{
  const sample=loadMeter(7);
  sample({time:0,processes:[[7,0],[12,5100]]});
  assert.equal(sample({time:1100,processes:[[7,900]]}).busy,false);
  assert.equal(sample({time:2100,processes:[[7,1900],[15,10]]}).busy,true);
});
