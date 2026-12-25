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
    events:repeat&&!events.length?current.events:events,generation,replay:false,pace};
}

// One subscription per mounted mode. A new connection must receive its own
// static frame, even when both rooms happen to be idle with a null match id.
export function subscribeSnapshots(path:string,accept:(state:ServerState)=>void,onConnection:(online:boolean)=>void):()=>void{
  let socket:WebSocket|undefined,retry:number|undefined,disposed=false;
  const connect=()=>{
    const stream=new WebSocket(`${location.protocol==='https:'?'wss':'ws'}://${location.host}${path}`);
    socket=stream;
    let cached:{match_id:string|null;frame:Partial<Frame>}|undefined;
    let online=false;
    stream.onmessage=event=>{
      if(disposed||stream!==socket)return;
      const message=JSON.parse(event.data);
      if(message.type==='static'){cached=message.state;return;}
      if(message.type!=='snapshot')return;
      const state:ServerState=message.state;
      if(!state.frame.arena){
        // A new match can start between the server's static and live reads.
        // Never render it against the previous map. Reconnect for the full pair.
        if(!cached||cached.match_id!==state.match_id||!cached.frame.arena){stream.close();return;}
        state.frame={...state.frame,...cached.frame};
      }
      accept(state);
      if(!online){online=true;onConnection(true);}
    };
    stream.onerror=()=>stream.close();
    stream.onclose=()=>{
      if(disposed||stream!==socket)return;
      onConnection(false);
      retry=window.setTimeout(connect,1500);
    };
  };
  connect();
  return()=>{disposed=true;window.clearTimeout(retry);socket?.close();};
}

