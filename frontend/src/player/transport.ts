import {sameDifficulty} from './aiDifficulty';
import {privateHardware} from './privateArmor';
import {pressed,roomRigs,seatKey} from './privateRig';
import type {Frame,RMUL_MAP,ServerState,TeamId,TeamLineup} from '../types';
import {subscribeSnapshots} from '../liveSnapshot';
import {networkStats} from './network';

export type ControlMode='ai'|'idle'|'off';
export type LanPlayer={private_mounts?:import('./privateOptics').MountLayout;private_armor?:number[][];rig_id?:string;rig_bytes?:number;rigs_synced?:boolean;has_rig?:boolean;crew?:import('./crew').Crew;friction_wheels?:number;team:TeamId;slot:number;model:number;name:string};
export type Formation={
  test_drive?:boolean;
  ai_difficulty?:import('./aiDifficulty').DifficultySetting;
  detailed_mechanisms?:boolean;
  armor_style?:import('../types').ArmorStyle;
  crew?:import('./crew').Crew;
  spectate?:boolean;
  players?:LanPlayer[];
  map?:typeof RMUL_MAP;
  rmul_series?:import('./leagueSeries').LeagueSeries;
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
  readonly pingSeat?:()=>string;
  commandEnvelope:(()=>Credentials&{sequence:number})&{
    submit?:(command:{team:TeamId;slot:number;request_id:string;action:unknown})=>void;
  };
  watch:(accept:(state:ServerState)=>void,status:(online:boolean)=>void)=>()=>void;
  input:(body:Input,onOrdered?:()=>void,refresh?:boolean)=>Promise<unknown>;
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
// Protocol levels=1. Preserve numeric precision, every release and all
// special actions. A null heading means exactly the same angle as aim.
function packLevels(action:unknown){
  if(!action||typeof action!=='object')return action;
  const {move,aim,pitch,fire,heading,power}=action as Record<string,unknown>;
  if(!Array.isArray(move)||move.length!==2||!move.every(Number.isFinite)||
    !Number.isFinite(aim)||!Number.isFinite(pitch)||typeof fire!=='boolean'||!Number.isFinite(heading)||
    (power!==undefined&&!Number.isFinite(power))||Object.keys(action).length!==(power===undefined?5:6))return action;
  const packet=[move[0],move[1],aim,pitch,fire,heading===aim?null:heading];
  if(power!==undefined)packet.push(power);
  return packet;
}
function steeringStream(network?:ReturnType<typeof networkStats>,onAck?:()=>void){
  const socket=new WebSocket(`${location.protocol==='https:'?'wss':'ws'}://${location.host}/api/drive/input`);
  type Receipt={sequence:number;timer:number;resolve:()=>void;reject:(error:Error)=>void;applied?:boolean};
  const waiting:Receipt[]=[];
  let closed=false,short=false,levels=false,closedAt=Infinity;
  let queued:{message:SteeringMessage;resolve:()=>void;reject:(e:Error)=>void;since:number}|undefined;
  const cancel=()=>{
    if(!queued)return;
    queued.resolve();queued=undefined;network?.coalesce();
  };
  const close=()=>{
    if(closed)return;
    closed=true;
    closedAt=performance.now();
    cancel();
    socket.close();
    for(const item of waiting.splice(0)){
      window.clearTimeout(item.timer);
      if(!item.applied)item.reject(new Error('驾驶指令未确认，已切换至普通连接'));
    }
  };
  socket.onclose=socket.onerror=close;
  socket.onmessage=event=>{
    const item=waiting[0];
    if(!item)return;
    let reply:{sequence?:number;status:number;detail?:string;short?:boolean;levels?:number};
    try{
      const value=JSON.parse(event.data);
      reply=short&&typeof value==='number'?{sequence:value,status:200}:value;
    }catch{close();return;}
    if(!reply||(reply.sequence!==item.sequence&&reply.status!==422)){close();return;}
    if(network&&reply.status===200&&reply.short===true){
      short=true;
      levels=reply.levels===1;
    }
    waiting.shift();
    window.clearTimeout(item.timer);
    if(reply.status===200){onAck?.();network?.accepted(item.sequence);item.resolve();}
    else item.reject(Object.assign(new Error(reply.detail||'请求未通过校验'),{status:reply.status}));
    if(queued&&waiting.length<2){
      const next=queued;queued=undefined;
      if(performance.now()-next.since>140||network?.staleLevel(next.message.tick)){network?.coalesce();next.resolve();}
      else write(next.message,next.resolve,next.reject);
    }
  };
  function write(message:SteeringMessage,resolve:()=>void,reject:(error:Error)=>void){
    // A receipt can arrive after the seven-tick input deadline. Only the
    // server decides if an action arrived in time, not the return trip.
    const expire=()=>{if(!closed){network?.timeout();close();}};
    waiting.push({sequence:message.sequence,timer:window.setTimeout(expire,network?900:350),resolve,reject});
    try{
      let body:unknown=message;
      if(short){
        const {sequence,tick,assist,countdown}=message;
        const action=levels?packLevels(message.action):message.action;
        body=countdown!==undefined?[sequence,tick,action,assist,countdown]:
          assist!==undefined?[sequence,tick,action,assist]:[sequence,tick,action];
      }
      socket.send(JSON.stringify(body));
      network?.sent(message.sequence);
    }catch{close();}
  }
  return {close,cancel,canRetry:(delay:number)=>closed&&performance.now()-closedAt>=delay,
    applied(sequence:number){
      // The simulation reports just the last sampled sequence. This is
      // not cumulative. Keep its FIFO slot for the later socket reply.
      const item=waiting.find(row=>row.sequence===sequence);
      if(!item||item.applied)return;
      item.applied=true;
      network?.sampled();
      item.resolve();
    },
    send(message:SteeringMessage,onOrdered?:()=>void){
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
  let settlementTimer:number|undefined;
  const retainSeat=()=>{
    if(disposed||closed)return;
    void request('/api/lan/state',{player_id:credentials.player_id}).catch(()=>{}).finally(()=>{
      if(!disposed&&!closed)settlementTimer=window.setTimeout(retainSeat,10000);
    });
  };
  let seq=lan?.sequence??0,disposed=false,enabled=false,online=false,closed=false;
  let latest:Frame|null=null,held=true,unwatch:(()=>void)|undefined;
  let pending=new AbortController();
  let steering:ReturnType<typeof steeringStream>|undefined;
  let retryDelay=1000;
  const openSteering=()=>steeringStream(network,()=>{retryDelay=1000;});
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
    matchId:credentials.match_id,network,pingSeat:lan?()=>credentials.player_id:undefined,
    commandEnvelope:envelope,
    watch(accept,status){
      unwatch?.();
      const unsubscribe=subscribeSnapshots('/api/drive/ws',state=>{
        if(disposed||state.match_id!==credentials.match_id)return;
        latest=state.frame;
        if(lan&&!state.busy&&latest.status==='finished'&&latest.reason!=='stopped')retainSeat();
        network?.snapshot(state);
        if(state.input_ack)steering?.applied(state.input_ack.sequence);
        if(sample!==undefined&&(state.prematch?.sample===undefined||state.paused)){
          pending.abort();pending=new AbortController();
        }
        sample=state.prematch?.sample;
        if(state.paused||state.prematch||!state.busy||latest.status!=='running')suspend();
        else if(!held)enabled=true;
        accept(state);
      },connected=>{
        online=connected;
        if(online){retryDelay=1000;steering=openSteering();}
        else{network?.disconnected();suspend();steering?.close();steering=undefined;}
        status(connected);
      // The same projected state and delta decoder serve desktop and touch.
      // A full desktop stream can exceed 1 MB/s on a busy cloud connection.
      },lan?{hello:{...credentials,compact:true,flow:true},mobileDelta:true,expired:()=>{if(!closed)lan.expired();}}:undefined);
      unwatch=()=>{
        unsubscribe();
        online=false;
        suspend();
        steering?.close();steering=undefined;
      };
      return unwatch;
    },
    async input(body,onOrdered,refresh){
      const countdown=sample;
      if(disposed||held||!online||!latest)return;
      if(countdown===undefined&&(!enabled||latest.status!=='running'))return;
      if(body.team!==seat.team||body.slot!==seat.slot)throw new Error('驾驶机位不符');
      // Drop only replaceable samples. The pilot samples the current
      // controls again every 50 ms. Releases and orders keep their lane.
      if(network&&countdown===undefined&&(onOrdered||refresh)&&network.staleLevel()){
        steering?.cancel();
        network.coalesce();
        return;
      }
      const signal=pending.signal;
      try{
        if(lan&&roomRigs.get(seat)?.has(seatKey(seat.team,seat.slot))&&body.action&&typeof body.action==='object'){
          body={...body,action:{...body.action,rig_keys:pressed}};
        }
        const message={...body,...envelope(),tick:latest.tick,countdown};
        // A slow input ACK can close steering while snapshots stay healthy.
        // Probe only on fresh input. Keep POST available during the handshake,
        // and never replay a press, release or purchase from the old socket.
        if(lan&&steering?.canRetry(retryDelay)){
          retryDelay=Math.min(retryDelay*2,8000);
          steering=openSteering();
        }
        const receipt=steering?.send(message,onOrdered);
        if(receipt)return await receipt;
        network?.sent(message.sequence);
        const fallback=lan?new AbortController():undefined;
        const abort=()=>fallback?.abort();
        const timer=fallback?window.setTimeout(abort,1200):undefined;
        if(fallback)signal.addEventListener('abort',abort,{once:true});
        let res:Response;
        try{
          res=await sendRequest('/api/drive/input',message,fallback?.signal??signal);
          if(!res.ok)return await readResponse(res);
        }catch(error){
          if(fallback?.signal.aborted&&!signal.aborted){network?.timeout();throw new Error('驾驶指令未确认');}
          throw error;
        }finally{
          window.clearTimeout(timer);
          signal.removeEventListener('abort',abort);
        }
        // The route sets the action and sequence under the room lock *before* returning
        // success. No drive consumer uses the echoed player. Drain it off the input path.
        network?.accepted(message.sequence);
        void res.text().catch(()=>{});
      }catch(error){
        if(!signal.aborted){
          if(error instanceof Error)network?.rejected(error.message);
          throw error;
        }
      }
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
      window.clearTimeout(settlementTimer);
      suspend();
      unwatch?.();
    },
  };
}

export async function deploy(formation:Formation){
  const hardware=privateHardware(formation);
  const reply=await request<Credentials&Pick<Formation,'ai_difficulty'>>('/api/drive/start',{...formation,...hardware});
  const connection=localConnection({match_id:reply.match_id,player_id:reply.player_id},formation);
  if(formation.ai_difficulty&&!sameDifficulty(formation.ai_difficulty,reply.ai_difficulty)){
    try{await connection.control('stop');}finally{connection.dispose();}
    throw Error('服务端没有确认所选 AI 难度，请更新后重试');
  }
  return connection;
}
