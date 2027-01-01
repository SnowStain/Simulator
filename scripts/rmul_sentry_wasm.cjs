// Run after building the offline engine. Check the same JSON boundary as engine.worker.
const assert=require('node:assert/strict');
const fs=require('node:fs');
const {default_lineup,slots,map}=require('../player/catalog.json').health.seasons['2027'];
const binary=fs.readFileSync('android/engine/target/wasm32-unknown-unknown/release/soul_mobile.wasm');
const wasm=new WebAssembly.Instance(new WebAssembly.Module(binary)).exports;
function run(data){
  const bytes=Buffer.from(JSON.stringify(data)),ptr=wasm.prepare(bytes.length);
  new Uint8Array(wasm.memory.buffer,ptr,bytes.length).set(bytes);
  const n=wasm.execute(),address=wasm.prepare(n);
  const result=JSON.parse(Buffer.from(wasm.memory.buffer,address,n).toString());
  assert.equal(result.error,undefined,result.error);
  return result;
}
const lineup=[1,3,7].map(slot=>({slot,model:default_lineup[slot]}));
const bots={1:'ai',3:'ai',7:'ai'};
for(const team of ['red','blue']){
  const modes={red:bots,blue:bots,[team]:{1:'ai',3:'ai'}};
  const start=run({op:'init',map:'rmul2027',duration:300,seed:42,lineups:{red:lineup,blue:lineup},
    modes,driver:{team,slot:7},skins:{}});
  const sentry=(frame,side)=>frame.robots.find(r=>r.team===side&&r.slot===7);
  const distance=(frame,side)=>{
    const a=sentry(start,side),b=sentry(frame,side);
    return Math.hypot(a.x-b.x,a.y-b.y);
  };
  let frame=start;
  const step=action=>run({op:'step',commands:{red:{},blue:{},player_drive:true,player_field:true,[team]:{7:action}}});
  for(let i=0;i<20;i++)frame=step({move:[0,0],brake:true,fire:false});
  const idle=distance(frame,team),bot=distance(frame,team==='red'?'blue':'red');
  assert.ok(idle<0.1 && bot>0.1,JSON.stringify({team,idle,bot}));
  assert.equal(sentry(frame,team).ammo,750);
  for(let i=0;i<20;i++)frame=step({move:[team==='red'?1:-1,0],fire:true});
  const driven=distance(frame,team),ammo=sentry(frame,team).ammo;
  console.log({team,idle,bot,driven,ammo});
  assert.ok(driven>0.1 && ammo<750);
}
