import {RMUL_MAP,type Frame} from '../types';
import type {Formation} from '../player/transport';
import type {Mission,TeamOrder} from './missions';
import type {Point} from './routes';
import {trainingBot} from './training';

// One worker per match. Keep path planning and ballistic searches off the UI
// thread, using the previous tick locally instead of posting it back to Rust.
const memory=new Map<string,Mission>(),bots=new Map<string,ReturnType<typeof trainingBot>>();
let watching=false,ordersUpdated=false;
let frame:Frame,modes:Formation['modes'];
let orders:Record<string,TeamOrder>={};
let runeGoals:Record<string,Point>={};
type ModuleAPI={
  memory:WebAssembly.Memory;
  prepare:(size:number)=>number;
  execute:()=>number;
};
// Vite writes this worker into assets/ below the web player document.
const engine=fetch(import.meta.env.MODE==='web'?'../soul_mobile.wasm':import.meta.env.MODE==='production'?'/assets/guide/engine.bin':'/soul_mobile.wasm').then(async response=>{
  if(!response.ok)throw new Error('无法读取本地仿真引擎');
  const {instance}=await WebAssembly.instantiate(await response.arrayBuffer());
  return instance.exports as unknown as ModuleAPI;
});
const encoder=new TextEncoder(),decoder=new TextDecoder();
function execute(wasm:ModuleAPI,data:MessageEvent['data']){
  if(data.op==='init'){
    modes=data.modes;
    watching=data.driver?.spectate===true;
    memory.clear();bots.clear();orders={};
  }else if(data.op==='step'&&frame.court.name!==RMUL_MAP){
    for(const r of frame.robots){
      if(r.role==='aerial'||modes[r.team][r.slot]!=='ai')continue;
      if(frame.tick%2===0||ordersUpdated){
        if(orders[r.id]?.job==='blind')bots.delete(r.id);
        else bots.set(r.id,trainingBot(frame,r,memory,runeGoals[r.id],orders[r.id]));
      }
      const mission=memory.get(r.id),job=mission?.job;
      if(job==='patrol'||job==='recover'||mission?.nav.crossing||mission?.nav.committed(frame.time))
        (data.rune_busy??={})[r.id]=true;
      data.commands[r.team][r.slot]=bots.get(r.id)??{};
    }
  }
  const bytes=encoder.encode(JSON.stringify(data));
  const start=wasm.prepare(bytes.length);
  new Uint8Array(wasm.memory.buffer,start,bytes.length).set(bytes);
  const size=wasm.execute();
  // Rust may grow linear memory while serializing the answer.
  const address=wasm.prepare(size);
  const reply=JSON.parse(decoder.decode(new Uint8Array(wasm.memory.buffer,address,size)));
  ordersUpdated=!!reply.uc_orders;
  if(reply.uc_orders)orders=reply.uc_orders;
  if(watching&&reply.robots&&frame?.court.name!==RMUL_MAP){
    const routes:NonNullable<Frame['ai_routes']>={};
    for(const r of reply.robots as Frame['robots']){
      if(!r.alive||r.red_card||r.role==='aerial'||modes[r.team][r.slot]!=='ai')continue;
      const m=memory.get(r.id),c=m?.nav.crossing;
      const blind=orders[r.id]?.job==='blind';
      const here:Point=[r.x,r.y];
      const job=blind?'blind':m?.job||'wait';
      const points:Point[]=blind||!m?[here]:m.job==='patrol'?m.patrol.preview():[
        ...(c?[c.reverse?c.a:c.b]:[]),...m.nav.path.map(edge=>edge.to),m.goal??here];
      routes[r.id]={job,points:points.length?points:[here]};
    }
    reply.ai_routes=routes;
  }
  delete reply.uc_orders;
  runeGoals=reply.rune_goals??{};
  delete reply.rune_goals;
  // Only init includes the court and hardware. Keep sending dynamic fields alone.
  if(!reply.error)frame=data.op==='init'?reply:Object.assign(frame,reply);
  return reply;
}
self.onmessage=async({data})=>{
  try{
    const wasm=await engine;
    if(data.op==='warmup'){self.postMessage({ready:true});return;}
    const {extraSteps=0,held,...first}=data;
    let reply=execute(wasm,first);
    // Run delayed steps in sequence, including AI and physics. Only the final
    // copy crosses threads. Keep hits and any countdown boundary violation.
    for(let i=0;i<Math.min(extraSteps,2)&&!reply.error&&frame.status!=='finished';i++){
      const previous=reply;
      reply=execute(wasm,{op:first.op,commands:held});
      if(reply.error)break;
      if(previous.events?.length)reply.events=previous.events.concat(reply.events??[]);
      if(first.op==='countdown_drive')
        reply.countdown_distance=Math.max(previous.countdown_distance??0,reply.countdown_distance??0);
    }
    self.postMessage(reply);
  }catch(error){self.postMessage({error:String(error)});}
};
export {};
