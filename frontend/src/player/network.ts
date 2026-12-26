import type {ServerState} from '../types';

// Browser performance.now for both ends of a measurement. No clock synchronization required.
export function networkStats(){
  const sent=new Map<number,number>(),ticks:{tick:number;now:number}[]=[];
  let fps:number|null=null,frameCount=0,frameStart:number|null=null,lastDraw:number|null=null;
  let last:number|null=null,lastTick=-1,snapshotGapMs:number|null=null,tickHz:number|null=null;
  let inputSequence:number|null=null,acceptedSequence:number|null=null,appliedSequence:number|null=null;
  let appliedTick:number|null=null,appliedMs:number|null=null,rttMs:number|null=null;
  let snapshots=0,deltaSnapshots=0,inputCount=0,coalesced=0,snapshotChars=0,reconnects=0;
  let jitterMs=0;
  return {
    draw(){
      const now=performance.now();
      lastDraw=now;
      if(frameStart===null){frameStart=now;return;}
      frameCount++;
      if(now-frameStart>=1000){
        fps=frameCount*1000/(now-frameStart);frameCount=0;frameStart=now;
      }
    },
    sent(seq:number){
      inputSequence=seq;inputCount++;
      sent.set(seq,performance.now());
      if(sent.size>128)sent.delete(sent.keys().next().value!);
    },
    accepted(seq:number){
      const start=sent.get(seq);
      if(start===undefined||seq<=(acceptedSequence??-1))return;
      acceptedSequence=seq;rttMs=performance.now()-start;
    },
    coalesce(){coalesced++;},
    disconnected(){
      reconnects++;ticks.length=0;sent.clear();lastTick=-1;last=null;
      tickHz=snapshotGapMs=rttMs=appliedMs=null;
      jitterMs=0;
    },
    snapshot(s:ServerState){
      const now=performance.now(),tick=s.frame.tick;
      snapshots++;
      if(s.base_revision!==undefined)deltaSnapshots++;
      snapshotChars+=s.wireChars??0;
      if(tick!==lastTick){
        if(last!==null){
          snapshotGapMs=now-last;
          const variation=Math.abs(snapshotGapMs-(tick-lastTick)*(s.frame.dt??.05)*1000);
          jitterMs+=.125*(Math.min(100,variation)-jitterMs);
        }
        last=now;lastTick=tick;
        ticks.push({tick,now});
        while(ticks.length>2&&now-ticks[1].now>=1000)ticks.shift();
        const first=ticks[0];
        if(now-first.now>=500)tickHz=(tick-first.tick)*1000/(now-first.now);
      }
      const ack=s.input_ack;
      if(ack&&ack.sequence>(appliedSequence??-1)){
        appliedSequence=ack.sequence;appliedTick=ack.tick;
        const start=sent.get(ack.sequence);
        appliedMs=start===undefined?null:now-start;
      }
      s.jitterMs=jitterMs;
    },
    read(){
      const now=performance.now();
      return {rttMs,appliedMs,inputSequence,acceptedSequence,appliedSequence,appliedTick,
        snapshotAgeMs:last===null?null:now-last,snapshotGapMs,jitterMs,
        tickHz:last!==null&&now-last>1500?0:tickHz,fps:lastDraw!==null&&now-lastDraw>1500?0:fps,
        snapshots,deltaSnapshots,snapshotChars,inputCount,coalesced,reconnects};
    },
  };
}
