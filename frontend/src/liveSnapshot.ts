import type {Frame,MatchEvent,RenderFeed,ServerState} from './types';

// Snapshots behind the live pace slope. Twenty-four is about 1.2 s of stream: long enough for the
// slope's arrival noise to fall under a percent, short enough to follow a real speed change.
const PACE_WINDOW=24;
export type PaceMark={t:number;tick:number};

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

// One subscription per mounted mode. A new connection must receive its own
// static frame, even when both rooms happen to be idle with a null match id.
export function subscribeSnapshots(path:string,accept:(state:ServerState)=>void,onConnection:(online:boolean)=>void,
  subscription?:{hello:object;expired:()=>void}):()=>void{
  let socket:WebSocket|undefined,retry:number|undefined,disposed=false;
  const connect=()=>{
    const stream=new WebSocket(`${location.protocol==='https:'?'wss':'ws'}://${location.host}${path}`);
    socket=stream;
    let cached:{match_id:string|null;frame:Partial<Frame>}|undefined;
    let online=false,base:ServerState|undefined;
    if(subscription)stream.onopen=()=>{if(!disposed)stream.send(JSON.stringify(subscription.hello));};
    stream.onmessage=event=>{
      if(disposed||stream!==socket)return;
      const message=JSON.parse(event.data);
      if(message.type==='static'){cached=message.state;return;}
      if(message.type!=='snapshot')return;
      const state:ServerState=message.state;
      if(subscription){
        state.wireChars=event.data.length;
        if(message.input_ack)state.input_ack=message.input_ack;
        if(state.base_revision!==undefined){
          if(!base||base.revision!==state.base_revision||base.match_id!==state.match_id||
              base.frame.robots.length!==state.frame.robots.length){stream.close();return;}
          const robots=base.frame.robots.map((robot,i)=>{
            const change=message.state.frame.robots[i];
            return change.replace??{...robot,...change.patch};
          });
          state.metadata=base.metadata;
          state.frame={...base.frame,...state.frame,robots};
        }
        // Keep a pristine wire baseline apart from local presentation overrides.
        base={...state};
        state.frame={...state.frame,robots:state.frame.robots.map(robot=>({...robot}))};
      }
      if(!state.frame.arena){
        // A new match can start between the server's static and live reads.
        // Never render it against the previous map. Reconnect for the full pair.
        if(!cached||cached.match_id!==state.match_id||!cached.frame.arena){stream.close();return;}
        state.frame={...state.frame,...cached.frame};
      }
      accept(state);
      if(subscription&&state.busy&&stream.readyState===WebSocket.OPEN){
        stream.send(JSON.stringify({seen:state.revision}));
      }
      if(subscription&&!state.busy){
        // A completed LAN session must not follow a new match into another lobby.
        disposed=true;stream.close();return;
      }
      if(!online){online=true;onConnection(true);}
    };
    stream.onerror=()=>stream.close();
    stream.onclose=event=>{
      if(disposed||stream!==socket)return;
      if(subscription&&event.code===1008){subscription.expired();return;}
      onConnection(false);
      retry=window.setTimeout(connect,1500);
    };
  };
  connect();
  return()=>{disposed=true;window.clearTimeout(retry);socket?.close();};
}

