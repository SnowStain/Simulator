import type {Frame,ServerState,TeamId,TeamLineup} from '../types';
import {subscribeSnapshots} from '../liveSnapshot';

export type Formation={
  season:'2027';
  team:TeamId;
  lineup:TeamLineup;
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
  watch:(accept:(state:ServerState)=>void,status:(online:boolean)=>void)=>()=>void;
  input:(body:Input,onOrdered?:()=>void)=>Promise<unknown>;
  armor:(selection:unknown)=>Promise<unknown>;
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
function steeringStream(){
  const socket=new WebSocket(`${location.protocol==='https:'?'wss':'ws'}://${location.host}/api/drive/input`);
  type Receipt={sequence:number;timer:number;resolve:()=>void;reject:(error:Error)=>void};
  const waiting:Receipt[]=[];
  let closed=false;
  const close=()=>{
    if(closed)return;
    closed=true;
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
    if(reply.status===200)item.resolve();
    else item.reject(Object.assign(new Error(reply.detail||'请求未通过校验'),{status:reply.status}));
  };
  return {close,send(message:Input&Credentials&{sequence:number;tick:number;countdown?:number},onOrdered?:()=>void){
    if(closed||socket.readyState!==WebSocket.OPEN)return;
    return new Promise<void>((resolve,reject)=>{
      // Do not hold later releases beyond the engine's PLAYER_COAST lease.
      waiting.push({sequence:message.sequence,timer:window.setTimeout(close,350),resolve,reject});
      try{socket.send(JSON.stringify(message));}catch{close();return;}
      // A single queued steering sample leaves room for one immediate change.
      // Never grow a backlog of old poses when the connection is slow.
      if(waiting.length===1)onOrdered?.();
    });
  }};
}

export function localConnection(credentials:Credentials,seat:Formation):DriverConnection{
  let seq=0,disposed=false,enabled=false,online=false,closed=false;
  let latest:Frame|null=null,held=true,unwatch:(()=>void)|undefined;
  let pending=new AbortController();
  let steering:ReturnType<typeof steeringStream>|undefined;
  let sample:number|undefined;
  const envelope=()=>({match_id:credentials.match_id,player_id:credentials.player_id,sequence:++seq});
  const suspend=()=>{
    if(!enabled)return;
    enabled=false;
    pending.abort();
    pending=new AbortController();
  };
  return {
    matchId:credentials.match_id,
    watch(accept,status){
      unwatch?.();
      const unsubscribe=subscribeSnapshots('/api/drive/ws',state=>{
        if(disposed||state.match_id!==credentials.match_id)return;
        latest=state.frame;
        if(sample!==undefined&&(state.prematch?.sample===undefined||state.paused)){
          pending.abort();pending=new AbortController();
        }
        sample=state.prematch?.sample;
        if(state.paused||state.prematch||!state.busy||latest.status!=='running')suspend();
        else if(!held)enabled=true;
        accept(state);
      },connected=>{
        online=connected;
        if(online)steering=steeringStream();
        else{suspend();steering?.close();steering=undefined;}
        status(connected);
      });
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
        const res=await sendRequest('/api/drive/input',message,signal);
        // The route sets the action and sequence under the room lock *before* returning
        // success. No drive consumer uses the echoed player. Drain it off the input path.
        if(!res.ok)return await readResponse(res);
        void res.text().catch(()=>{});
      }catch(error){if(!signal.aborted)throw error;}
    },
    async armor(selection){
      if(disposed||!enabled||held||!online||latest?.status!=='running'||seat.season!=='2027')
        throw new Error('当前驾驶位无法操作装甲');
      return request('/api/drive/armor',{...envelope(),team:seat.team,slot:seat.slot,tick:latest.tick,selection},pending.signal);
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
