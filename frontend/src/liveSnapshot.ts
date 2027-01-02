import type {Frame,MatchEvent,RenderFeed,ServerState} from './types';
import {inflateSync} from 'fflate';

// One independent raw DEFLATE stream per projected update. No history is
// shared between seats. The two little-endian sizes bound inflate and JSON.
const poseKeys=['robots','outposts','runes','projectiles','radar'];
export function binarySnapshots(){
  const decoder=new TextDecoder('utf-8',{fatal:true});
  const bits=new DataView(new ArrayBuffer(8));
  let scratch=new Uint8Array(0);
  // A binary patch only replaces existing values. Reuse the exact wire key
  // order along that chain. New objects (including literal replacements)
  // have a new identity and must establish their own order.
  const columns=new WeakMap<object,string[]>();
  return (wire:ArrayBuffer)=>{
    const size=new DataView(wire).getUint32(0,true);
    if(size<5||size>1024*1024||wire.byteLength>2*1024*1024)throw Error('snapshot size');
    if(scratch.length<size+1)scratch=new Uint8Array(Math.max(16384,size+1));
    const data=inflateSync(new Uint8Array(wire,4),{out:scratch.subarray(0,size+1)});
    if(data.length!==size)throw Error('snapshot length');
    const view=new DataView(data.buffer,data.byteOffset,size);
    let at=4;
    function literal(len:number){
      if(at+len>size)throw Error('snapshot literal');
      const start=at;
      at+=len;
      return JSON.parse(decoder.decode(data.subarray(start,at)));
    }
    function uint(){
      let value=0;
      for(let shift=0;shift<=21&&at<size;shift+=7){
        const b=data[at++];
        value+=(b&127)<<shift;
        if(b<128)return value;
      }
      throw Error('snapshot integer');
    }
    function number(){
      const n=view.getFloat64(at,true);
      at+=8;
      if(!Number.isFinite(n))throw Error('snapshot number');
      return n;
    }
    function patch(old:any,depth:number):any{
      if(!old||typeof old!=='object'||depth>32)throw Error('snapshot base');
      const array=Array.isArray(old);
      const keys=depth===0?poseKeys:array?null:columns.get(old)??Object.keys(old).sort();
      const copy:any=depth===0?{}:array?old.slice():{...old};
      if(depth&&keys)columns.set(copy,keys);
      let index=0;
      for(let tag=uint();tag;tag=uint()){
        index+=Math.floor(tag/8);
        if(index>=(keys?keys.length:old.length))throw Error('snapshot index');
        const key=keys?keys[index]:index;
        if(key==='__proto__')throw Error('snapshot key');
        index++;
        switch(tag%8){
          case 1:copy[key]=literal(uint());break;
          case 2:copy[key]=patch(old[key],depth+1);break;
          case 3:copy[key]=number();break;
          case 4:
            if(!Array.isArray(old[key])||old[key].length*8>size-at)throw Error('snapshot vector');
            copy[key]=old[key].map(number);break;
          case 5:case 6:case 7:{
            // Reuse only identical high bytes. No interpolation or rounding.
            const width=tag%8;
            if(!Number.isFinite(old[key])||at+width>size)throw Error('snapshot prefix');
            bits.setFloat64(0,old[key],true);
            bits.setUint32(0,view.getUint32(at,true),true);
            for(let i=4;i<width;i++)bits.setUint8(i,data[at+i]);
            at+=width;
            const n=bits.getFloat64(0,true);
            if(!Number.isFinite(n))throw Error('snapshot number');
            copy[key]=n;break;
          }
          default:throw Error('snapshot tag');
        }
      }
      return copy;
    }
    const message=literal(view.getUint32(0,true));
    if(message.type!=='snapshot'||message.state?.base_revision===undefined)throw Error('snapshot header');
    return {message,apply(previous:Frame):Partial<Frame>{
      const result=patch(previous,0);
      if(at!==size)throw Error('snapshot tail');
      return result;
    }};
  };
}

// Snapshots behind the live pace slope. Twenty-four is about 1.2 s of stream: long enough for the
// slope's arrival noise to fall under a percent, short enough to follow a real speed change.
const PACE_WINDOW=24;
export type PaceMark={t:number;tick:number};

// Split the paint clocks. The scene and pilot read live data on every draw,
// while a passive ground HUD needs just the latest sample about every 100 ms.
// Accumulate effects for ONE display interval only, never for the HUD interval.
export function mobileSnapshotView(commit:(state:ServerState)=>void,passive=commit){
  let ticket:number|undefined,latest:ServerState|undefined,last=-Infinity;
  let effects:MatchEvent[]|undefined;
  function cancel(){
    if(ticket!==undefined)window.cancelAnimationFrame(ticket);
    ticket=latest=effects=undefined;
    last=-Infinity;
  }
  function paint(now:number){
    ticket=undefined;
    effects=undefined;
    if(!latest)return;
    // The margin lets three 30 Hz (or six 60 Hz) refreshes cover one update.
    if(now-last<90){ticket=window.requestAnimationFrame(paint);return;}
    last=now;
    const next=latest;
    latest=undefined;
    passive(next);
  }
  function push(state:ServerState,events:MatchEvent[],urgent=false){
    if(document.hidden||state.paused||state.loading||state.prematch||!state.busy||state.frame.status!=='running'){
      cancel();
      commit(state);
      return events;
    }
    if(events.length)effects=effects?effects.concat(events):events;
    if(urgent){
      latest=undefined;
      commit(state);
    }else latest=state;
    ticket??=window.requestAnimationFrame(paint);
    return effects??events;
  }
  return {push,cancel};
}

// A control change or a reconnect can deliver another snapshot of the same
// physics tick. Keep the two distinct poses and their original arrival clock.
export function liveSnapshotFeed(current:RenderFeed,state:ServerState,events:MatchEvent[],marks:PaceMark[],now:number):RenderFeed{
  const {frame,speed}=state,generation='live:'+state.match_id;
  const prior=!current.replay&&current.generation===generation?current.frame:null;
  const paused=state.paused||frame.status!=='running';
  const rolling=!!prior&&!paused&&!current.paused;
  const repeat=rolling&&prior.tick===frame.tick;
  if(repeat&&speed===current.speed&&!events.length)return current;
  if(!rolling||speed!==current.speed)marks.length=0;
  if(!paused&&!repeat){
    marks.push({t:now,tick:frame.tick});
    if(marks.length>PACE_WINDOW)marks.shift();
  }
  // A skipped snapshot spans several ticks. Measure milliseconds per engine
  // tick over the window so the playhead keeps its rate across the gap.
  const first=marks[0],last=marks[marks.length-1];
  const pace=marks.length>2&&last.tick>first.tick
    ?Math.min(400,Math.max(8,(last.t-first.t)/(last.tick-first.tick)))
    :(frame.dt??.05)*1000/speed;
  const previous=repeat?current.previous:prior&&frame.tick>prior.tick?prior:null;
  return {frame,previous,received:repeat?current.received:now,speed,paused,
    events:repeat&&!events.length?current.events:events,generation,replay:false,pace,jitterMs:state.jitterMs};
}

// A reset needs no dictionary: all indices
// refer to the previous projected frame on this ordered connection only.
export function unpackPose(previous:Frame,changes:Record<string,unknown[]>):Partial<Frame>{
  const result:Record<string,unknown>={};
  for(const [field,packet] of Object.entries(changes)){
    if(!['robots','outposts','runes','projectiles','radar'].includes(field))throw Error('pose field');
    const bytes=atob(packet[0] as string);
    let pos=0,literal=1;
    function uint(){
      let n=0;
      for(let factor=1;factor<=2**49&&pos<bytes.length;factor*=128){
        const b=bytes.charCodeAt(pos++);
        n+=(b&127)*factor;
        if(b<128&&Number.isSafeInteger(n))return n;
      }
      throw Error('pose integer');
    }
    function patch(base:any):unknown{
      const array=Array.isArray(base),keys=array?null:Object.keys(base).sort();
      const copy=array?base.slice():{...base};
      let index=0;
      for(let tag=uint();tag;tag=uint()){
        index+=Math.floor(tag/8);
        const code=tag%8;
        if(index>=(keys?keys.length:base.length)||code<1||code>5)throw Error('pose index');
        const key=keys?keys[index]:index,old=base[key];
        index++;
        if(code===1)copy[key]=packet[literal++];
        else if(code===2)copy[key]=patch(old);
        else{
          const scale=code===3?10000:code===4?1000:100;
          const read=(v:number)=>{
            const n=uint(),delta=n%2?-(n+1)/2:n/2;
            return (Math.floor(v*scale+.5)+delta)/scale;
          };
          copy[key]=Array.isArray(old)?old.map(read):read(old);
        }
      }
      return copy;
    }
    result[field]=patch(previous[field as keyof Frame]);
    if(pos!==bytes.length||literal!==packet.length)throw Error('pose length');
  }
  return result;
}

type StaticFrame={match_id:string|null;frame:Partial<Frame>};
export type SnapshotResult={type:'static';state:StaticFrame;offered:boolean}|
  {type:'snapshot';state:ServerState;reuseMetadata?:true}|{type:'binaryError'|'invalid'}|undefined;

// Each socket owns its wire baseline, separately from the skinned display state.
export function snapshotDecoder(projected:boolean,binary:boolean,isolated=false){
  let decode:ReturnType<typeof binarySnapshots>|undefined;
  let base:ServerState|undefined,offered=false,fullPacket:string|undefined,deltaStream=false;
  function invalidDelta():SnapshotResult{return {type:'invalid'};}
  return (wire:string|ArrayBuffer):SnapshotResult=>{
    let packet:ReturnType<ReturnType<typeof binarySnapshots>>|undefined;
    if(typeof wire!=='string'){
      if(!binary)return invalidDelta();
      try{packet=(decode??=binarySnapshots())(wire);}
      catch{return {type:'binaryError'};}
    }
    const message=typeof wire==='string'?JSON.parse(wire):packet!.message;
    if(message.type==='static'){offered=message.pose_version===1;return {type:'static',state:message.state,offered};}
    if(message.type!=='snapshot')return;
    const state:ServerState=message.state;
    if(projected){
      state.wireChars=typeof wire==='string'?wire.length:wire.byteLength;
      if(message.rig_keys)state.rig_keys=message.rig_keys;
      if(message.input_ack)state.input_ack=message.input_ack;
      if(state.base_revision!==undefined){
        // Older hosts may start sending deltas without advertising pose v1.
        // Restore the first baseline from the original, unmodified message.
        if(fullPacket!==undefined){base=JSON.parse(fullPacket).state;fullPacket=undefined;}
        deltaStream=true;
        if(!base||base.revision!==state.base_revision||base.match_id!==state.match_id)return invalidDelta();
        state.metadata=base.metadata;
        if(packet){
          try{state.frame={...base.frame,...state.frame,...packet.apply(base.frame)};}
          catch{return {type:'binaryError'};}
        }else if(message.state.pose){
          try{
            state.frame={...base.frame,...state.frame,...unpackPose(base.frame,message.state.pose)};
            state.events??=state.frame.events;
            delete message.state.pose;
          }catch{return invalidDelta();}
        }else{
          const changes=message.state.frame?.robots,original=base.frame.robots;
          if(!Array.isArray(changes)||original.length!==changes.length)return invalidDelta();
          const robots=[];
          for(let i=0;i<original.length;i++){
            const change=changes[i];
            if(change?.replace&&typeof change.replace==='object'&&!Array.isArray(change.replace))
              robots.push(change.replace);
            else if(change?.patch&&typeof change.patch==='object'&&!Array.isArray(change.patch))
              robots.push({...original[i],...change.patch});
            else return invalidDelta();
          }
          state.frame={...base.frame,...state.frame,robots};
        }
      }
      // postMessage already isolates the renderer's mutable copy.
      if(isolated)base=state;
      // Defer the baseline copy until the peer actually sends a delta.
      else if(!offered&&!deltaStream&&typeof wire==='string')fullPacket=wire;
      else{
        base={...state};
        state.frame={...state.frame,robots:state.frame.robots.map(robot=>({...robot}))};
        // The opening-field preview fills these in locally before tick 1.
        if(!state.frame.tick&&state.frame.bases&&state.frame.teams){
          const {bases,teams}=state.frame;
          state.frame.bases={red:{...bases.red},blue:{...bases.blue}};
          state.frame.teams={red:{...teams.red},blue:{...teams.blue}};
        }
      }
    }
    return {type:'snapshot',state};
  };
}

let makeDecoder:(()=>Worker)|undefined;
export function installSnapshotWorker(create:()=>Worker){makeDecoder=create;}

// One subscription per mounted mode. A new connection must receive its own
// static frame, even when both rooms happen to be idle with a null match id.
export function subscribeSnapshots(path:string,accept:(state:ServerState)=>void,onConnection:(online:boolean)=>void,
  subscription?:{hello:object;expired:()=>void;mobileDelta?:boolean}):()=>void{
  let socket:WebSocket|undefined,retry:number|undefined,disposed=false;
  let watchdog:number|undefined;
  let mobileDelta=subscription?.mobileDelta===true;
  let binary=mobileDelta;
  let background=path==='/api/drive/ws'?makeDecoder:undefined;
  let worker:Worker|undefined;
  const release=()=>{worker?.terminate();worker=undefined;};
  const connect=()=>{
    if(disposed)return;
    const stream=new WebSocket(`${location.protocol==='https:'?'wss':'ws'}://${location.host}${path}`);
    socket=stream;
    if(binary)stream.binaryType='arraybuffer';
    // A cloud socket can remain OPEN even after snapshots stop. Once the
    // seven-tick input window has elapsed, waiting on TCP recovery can freeze
    // the entire field for seconds. Rejoin with a fresh static/dynamic pair.
    function arm(delay:number){
      window.clearTimeout(watchdog);
      watchdog=window.setTimeout(()=>{
        if(disposed||socket!==stream)return;
        release();
        socket=undefined;
        onConnection(false);
        stream.close();
        connect();
      },delay);
    }
    if(subscription?.mobileDelta)arm(5000);
    let cached:StaticFrame|undefined;
    let metadata:ServerState['metadata']=null,metadataMatch:string|null=null;
    let online=false,offered=false,packed=false;
    // A legacy host ignores the capability. After a broken delta chain ask
    // for ordinary snapshots on reconnect instead of repeating the failure.
    function invalidDelta(){mobileDelta=false;stream.close();}
    const localDrive=!subscription&&path==='/api/drive/ws';
    if(localDrive)stream.onopen=()=>{
      if(!disposed&&socket===stream)stream.send(JSON.stringify({flow:true}));
    };
    if(subscription)stream.onopen=()=>{
      if(!disposed&&socket===stream)stream.send(JSON.stringify(mobileDelta?
        {...subscription.hello,mobile_delta:1,binary_delta:binary?1:undefined,pose_version:binary?2:undefined}:subscription.hello));
    };
    const deliver=(message:SnapshotResult)=>{
      if(!message||disposed||stream!==socket)return;
      if(message.type==='binaryError'){binary=false;stream.close();return;}
      if(message.type==='invalid')return invalidDelta();
      if(message.type==='static'){cached=message.state;offered=message.offered;metadata=null;return;}
      if(message.type!=='snapshot')return;
      const state=message.state;
      if(message.reuseMetadata){
        if(!metadata||metadataMatch!==state.match_id){stream.close();return;}
        state.metadata=metadata;
      }else if(!subscription){
        metadata=state.metadata;
        metadataMatch=state.match_id;
      }
      if(!state.frame.court){
        // A new match can start between the server's static and live reads.
        // Never render it against the previous map. Reconnect for the full pair.
        if(!cached||cached.match_id!==state.match_id||!cached.frame.court){stream.close();return;}
        state.frame={...state.frame,...cached.frame};
      }
      if(subscription){
        window.clearTimeout(watchdog);
        if(state.busy&&!state.paused&&!state.loading&&!state.prematch&&state.frame.status==='running')arm(1200);
      }
      // The wire baseline is complete. Release the sender's slot before
      // React, audio or scene updates can occupy this WebView turn.
      if(localDrive&&state.busy&&state.prematch&&stream.readyState===WebSocket.OPEN){
        stream.send(JSON.stringify(state.revision));
      }
      if(subscription&&state.busy&&stream.readyState===WebSocket.OPEN){
        stream.send(JSON.stringify(packed?state.revision:
          offered?{seen:state.revision,packed:true}:{seen:state.revision}));
        packed=offered;
      }
      accept(state);
      if(subscription&&!state.busy){
        // A completed LAN session must not follow a new match into another lobby.
        disposed=true;release();stream.close();return;
      }
      if(!online){online=true;onConnection(true);}
    };
    // Use one ordered decoder. A failed job must reconnect for a fresh
    // baseline before switching back to local decoding.
    const decode=snapshotDecoder(!!subscription,binary&&mobileDelta);
    const failed=()=>{
      if(disposed||stream!==socket)return;
      background=undefined;release();stream.close();
    };
    if(background){
      try{
        worker=background();
        worker.onmessage=event=>deliver(event.data);
        worker.onerror=worker.onmessageerror=(event:Event)=>{event.preventDefault();failed();};
        worker.postMessage({projected:!!subscription,binary:binary&&mobileDelta});
      }catch{release();background=undefined;}
    }
    stream.onmessage=event=>{
      if(disposed||stream!==socket)return;
      const data=event.data;
      if(!worker){deliver(decode(data));return;}
      try{worker.postMessage(data,typeof data==='string'?[]:[data]);}catch{failed();}
    };
    stream.onerror=()=>stream.close();
    stream.onclose=event=>{
      if(disposed||stream!==socket)return;
      socket=undefined;
      release();
      window.clearTimeout(watchdog);
      if(subscription&&event.code===1008){subscription.expired();return;}
      onConnection(false);
      retry=window.setTimeout(connect,subscription&&online?180:1500);
    };
  };
  connect();
  return()=>{disposed=true;release();window.clearTimeout(watchdog);window.clearTimeout(retry);socket?.close();};
}

