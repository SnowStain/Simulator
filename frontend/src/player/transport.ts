import type {Frame,ServerState,TeamId,TeamLineup} from '../types';
import {subscribeSnapshots} from '../liveSnapshot';
import {networkStats} from './network';

export type ControlMode='ai'|'idle'|'off';
export type LanPlayer={team:TeamId;slot:number;model:number;name:string};
export type Formation={
  players?:LanPlayer[];
  season:'2027';
  team:TeamId;
  lineup:TeamLineup;
  opponent_lineup:TeamLineup;
  sentry_mode?:'automatic'|'semi_automatic';
  modes:Record<TeamId,Record<string,ControlMode>>;
  slot:number;
  red_skins:Record<string,string>;
  blue_skins:Record<string,string>;
};
export type Input={team:TeamId;slot:number;action:unknown;assist?:string};
type Credentials={match_id:string;player_id:string};
export type PerformanceProfile={chassis:'hp'|'power';weapon:'burst'|'cooling'}|'melee'|'ranged';
type Command='ready'|'pause'|'resume'|'stop'|'skip_prematch'|'confirm_profile'|'profile';

// The cockpit owns steering only. The transport owns identity, ordering,
// freshness and cancellation. Steering uses an ordered local socket with POST fallback.
export interface DriverConnection {
  readonly matchId:string;
  readonly network?:ReturnType<typeof networkStats>;
  commandEnvelope:()=>Credentials&{sequence:number};
  watch:(accept:(state:ServerState)=>void,status:(online:boolean)=>void)=>()=>void;
  input:(body:Input,onOrdered?:()=>void)=>Promise<unknown>;
  control:(command:Command,profile?:PerformanceProfile)=>Promise<void>;
  dispose:()=>void;
}

function sendRequest(path:string,body?:unknown,signal?:AbortSignal,keepalive=false){
  return fetch(path,body===undefined?{signal}:{
    method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body),signal,keepalive,
  });
}

async function readResponse<T>(res:Response):Promise<T>{
  const value=await res.json();
  if(!res.ok)throw Object.assign(new Error(typeof value.detail==='string'?value.detail:value.error||'请求未通过校验'),{status:res.status});
  return value;
}

export async function request<T>(path:string,body?:unknown,signal?:AbortSignal,keepalive=false):Promise<T>{
  return readResponse<T>(await sendRequest(path,body,signal,keepalive));
}

// One acknowledgement per message in wire order. A broken stream can only
// switch *future* inputs to POST. Replaying a sent order could charge it twice.
type SteeringMessage=Input&Credentials&{sequence:number;tick:number;countdown?:number};
function steeringStream(network?:ReturnType<typeof networkStats>){
  const socket=new WebSocket(`${location.protocol==='https:'?'wss':'ws'}://${location.host}/api/drive/input`);
  type Receipt={sequence:number;timer:number;resolve:()=>void;reject:(error:Error)=>void};
  const waiting:Receipt[]=[];
  let closed=false;
  let queued:{message:SteeringMessage;resolve:()=>void;reject:(e:Error)=>void;since:number}|undefined;
  const cancel=()=>{
    if(!queued)return;
    queued.resolve();queued=undefined;network?.coalesce();
  };
  const close=()=>{
    if(closed)return;
    closed=true;
    cancel();
    socket.close();
    for(const item of waiting.splice(0)){
      window.clearTimeout(item.timer);
      item.reject(new Error('驾驶指令未确认，已切换至普通连接'));
    }
  };
  socket.onclose=socket.onerror=close;
  socket.onmessage=event=>{
    const item=waiting[0];
    if(!item)return;
    let reply:{sequence?:number;status:number;detail?:string};
    try{reply=JSON.parse(event.data);}catch{close();return;}
    if(!reply||(reply.sequence!==item.sequence&&reply.status!==422)){close();return;}
    waiting.shift();
    window.clearTimeout(item.timer);
    if(reply.status===200){network?.accepted(item.sequence);item.resolve();}
    else item.reject(Object.assign(new Error(reply.detail||'请求未通过校验'),{status:reply.status}));
    if(queued&&waiting.length<2){
      const next=queued;queued=undefined;
      if(performance.now()-next.since>140){network?.coalesce();next.resolve();}
      else write(next.message,next.resolve,next.reject);
    }
  };
  function write(message:SteeringMessage,resolve:()=>void,reject:(error:Error)=>void){
    waiting.push({sequence:message.sequence,timer:window.setTimeout(close,350),resolve,reject});
    try{socket.send(JSON.stringify(message));network?.sent(message.sequence);}catch{close();}
  }
  return {close,cancel,send(message:SteeringMessage,onOrdered?:()=>void){
    if(closed||socket.readyState!==WebSocket.OPEN)return;
    return new Promise<void>((resolve,reject)=>{
      // The cockpit only marks continuous, non-edge input as pipelineable.
      // Reserve a lane for immediate presses, releases and one-shot orders.
      cancel();
      if(network&&onOrdered&&waiting.length>=2){
        queued={message,resolve,reject,since:performance.now()};
        onOrdered();
        return;
      }
      write(message,resolve,reject);
      if(!closed&&(network||waiting.length===1))onOrdered?.();
    });
  }};
}

export function localConnection(credentials:Credentials,seat:Formation,lan?:{sequence:number;expired:()=>void}):DriverConnection{
  const network=lan?networkStats():undefined;
  let seq=lan?.sequence??0,disposed=false,enabled=false,online=false,closed=false;
  let latest:Frame|null=null,held=true,unwatch:(()=>void)|undefined;
  let pending=new AbortController();
  let steering:ReturnType<typeof steeringStream>|undefined;
  let sample:number|undefined;
  const envelope=()=>({match_id:credentials.match_id,player_id:credentials.player_id,sequence:++seq});
  const suspend=()=>{
    steering?.cancel();
    if(!enabled)return;
    enabled=false;
    pending.abort();
    pending=new AbortController();
  };
  return {
    matchId:credentials.match_id,network,
    commandEnvelope:envelope,
    watch(accept,status){
      unwatch?.();
      const unsubscribe=subscribeSnapshots('/api/drive/ws',state=>{
        if(disposed||state.match_id!==credentials.match_id)return;
        latest=state.frame;
        network?.snapshot(state);
        if(sample!==undefined&&(state.prematch?.sample===undefined||state.paused)){
          pending.abort();pending=new AbortController();
        }
        sample=state.prematch?.sample;
        if(state.paused||state.prematch||!state.busy||latest.status!=='running')suspend();
        else if(!held)enabled=true;
        accept(state);
      },connected=>{
        online=connected;
        if(online)steering=steeringStream(network);
        else{network?.disconnected();suspend();steering?.close();steering=undefined;}
        status(connected);
      },lan?{hello:{...credentials,compact:true,flow:true},expired:()=>{if(!closed)lan.expired();}}:undefined);
      unwatch=()=>{
        unsubscribe();
        online=false;
        suspend();
        steering?.close();steering=undefined;
      };
      return unwatch;
    },
    async input(body,onOrdered){
      const countdown=sample;
      if(disposed||held||!online||!latest)return;
      if(countdown===undefined&&(!enabled||latest.status!=='running'))return;
      if(body.team!==seat.team||body.slot!==seat.slot)throw new Error('驾驶机位不符');
      const signal=pending.signal;
      try{
        const message={...body,...envelope(),tick:latest.tick,countdown};
        const receipt=steering?.send(message,onOrdered);
        if(receipt)return await receipt;
        network?.sent(message.sequence);
        const res=await sendRequest('/api/drive/input',message,signal);
        // The route sets the action and sequence under the room lock *before* returning
        // success. No drive consumer uses the echoed player. Drain it off the input path.
        if(!res.ok)return await readResponse(res);
        network?.accepted(message.sequence);
        void res.text().catch(()=>{});
      }catch(error){if(!signal.aborted)throw error;}
    },
    async control(command,profile){
      if(disposed||closed)return;
      const previous=held;
      held=command==='pause'||command==='stop';
      if(held)suspend();
      if(command==='stop')closed=true;
      const message={...envelope(),command,profile};
      try{
        const response=request('/api/drive/control',message,undefined,command==='stop');
        await response;
      }catch(error){
        if(disposed||seq!==message.sequence)return;
        held=previous;closed=false;
        throw error;
      }
    },
    dispose(){
      disposed=true;
      suspend();
      unwatch?.();
    },
  };
}

export async function deploy(formation:Formation){
  const credentials=await request<Credentials>('/api/drive/start',formation);
  return localConnection(credentials,formation);
}
