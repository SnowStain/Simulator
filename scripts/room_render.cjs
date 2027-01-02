'use strict';
const assert=require('node:assert/strict');
// Count completed main scene submissions, excluding offscreen passes.
module.exports=async function sample(page,deadline,capacity){
  await page.waitForFunction(()=>window.soulDiagnostics?.().tick>=10&&window.soulDebug?.gl);
  const info=await page.evaluate(()=>{
    const {gl,camera,scene}=window.soulDebug,render=gl.render;
    const context=gl.getContext(),ext=context.getExtension('WEBGL_debug_renderer_info');
    const times=[],start=performance.now(),before=soulDiagnostics();
    gl.render=function(s,c){
      const main=s===scene&&c===camera&&!this.getRenderTarget();
      const result=render.apply(this,arguments);
      if(main)times.push(performance.now()-start);
      return result;
    };
    window.readMain=()=>{
      const d=soulDiagnostics(),elapsed=performance.now()-start;
      const network=Object.fromEntries(['snapshots','inputCount','inputTimeouts','staleInputs','reconnects']
        .map(k=>[k,d.network[k]-before.network[k]]));
      return {elapsed,times,tick:d.tick,status:d.status,network};
    };
    return {robots:before.robots,slot:before.slot,viewport:[gl.domElement.width,gl.domElement.height],
      gpu:ext&&context.getParameter(ext.UNMASKED_RENDERER_WEBGL)};
  });
  console.log(info);
  assert.equal(info.robots,capacity);
  assert.equal(info.slot,3);
  for(let i=0;deadline?performance.now()<deadline:i<15;i++){
    const state=await page.evaluate(()=>{
      const {tick,status,network:{inputTimeouts,staleInputs,reconnects}}=soulDiagnostics();
      return {tick,status,inputTimeouts,staleInputs,reconnects};
    });
    if(state.status==='finished')break;
    if(i%30===0)console.log('render',JSON.stringify(state));
    if(i===0)await page.keyboard.down('w');
    if(i===3)await page.keyboard.up('w');
    if(i%6===1)await page.keyboard.down('ArrowRight');
    if(i%6===2)await page.keyboard.up('ArrowRight');
    if(i%6===4)await page.keyboard.down('ArrowLeft');
    if(i%6===5)await page.keyboard.up('ArrowLeft');
    await page.waitForTimeout(1000);
  }
  const {times,elapsed,...result}=await page.evaluate(()=>window.readMain());
  if(deadline)assert.equal(result.status,'finished');
  assert(times.length>0&&result.network.inputCount>0);
  const gaps=times.map((t,i)=>t-(times[i-1]??0)).sort((a,b)=>a-b);
  const windows=Array(Math.floor(times.at(-1)/5000)).fill(0);
  for(const t of times)if(t<windows.length*5000)windows[Math.floor(t/5000)]++;
  console.log({...result,seconds:elapsed/1000,fps:+(times.length*1000/times.at(-1)).toFixed(2),
    minFiveSec:Math.min(...windows)/5,p95:gaps[Math.floor(.95*gaps.length)],p99:gaps[Math.floor(.99*gaps.length)],
    max:gaps.at(-1),over100:gaps.filter(n=>n>100).length});
};
