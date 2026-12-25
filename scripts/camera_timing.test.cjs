const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),ts=require('typescript');
const source=fs.readFileSync(path.join(__dirname,'../frontend/src/world.ts'),'utf8');
const compiled=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}});
// `world.ts` only needs a vector for its screen-space helpers; the camera easing is pure maths.
class Vector3{set(x,y,z){this.x=x;this.y=y;this.z=z;return this;}copy(v){return this.set(v.x,v.y,v.z);}clone(){const v=new Vector3();return v.copy(this);}}
const context={exports:{},require:(id)=>{
  if(id==='three')return {Vector3};
  if(id==='./types')return {};
  throw new Error(`unexpected import ${id}`);
}};
vm.runInNewContext(compiled.outputText,context);
const {dampFactor,displayRate,displayBudget,liveAlpha,resetPlayhead,robotWorld}=context.exports;

test('the camera, robots and effects share one interpolation instant per draw',()=>{
  const {beginSceneFrame,endSceneFrame}=context.exports;
  resetPlayhead();
  const feed={frame:{time:1,dt:.05},received:100,speed:1,paused:false,replay:false,generation:'sync'};
  beginSceneFrame(feed,100);
  const first=liveAlpha(feed);
  for(let i=0;i<64;i++)assert.equal(liveAlpha(feed),first);
  endSceneFrame();
  beginSceneFrame(feed,108);
  assert.ok(liveAlpha(feed)>first);
  endSceneFrame();
  resetPlayhead();
});

const apply=(rate,dt,steps,from=0,to=1)=>{
  let value=from;
  for(let i=0;i<steps;i++)value+=(to-value)*dampFactor(rate,dt);
  return value;
};

test('the same wall-clock time closes the same gap at any frame rate',()=>{
  for(const hz of [60,90,120,144,240]){
    const value=apply(6,1/hz,hz);
    // One second at any refresh leaves the camera within a hair of the target.
    assert.ok(Math.abs(value-1+Math.exp(-6))<1e-9,`${hz} Hz reached ${value}`);
  }
});

test('two half steps equal one full step',()=>{
  for(const rate of [3,6,9,14,30,33]){
    const full=apply(rate,1/60,1),halves=apply(rate,1/120,2);
    assert.ok(Math.abs(full-halves)<1e-12,`rate ${rate}: ${full} vs ${halves}`);
  }
});

test('a 120 Hz panel gets an 8.3 ms budget and a 60 Hz panel keeps 16.7 ms',()=>{
  assert.equal(displayRate(60),60);
  assert.equal(displayRate(59.4),60);
  assert.equal(displayRate(119.4),120);
  assert.equal(displayRate(143),144);
  assert.equal(displayRate(164),165);
  assert.ok(Math.abs(displayBudget(120)*1000-8.33)<.01);
  assert.ok(Math.abs(displayBudget(60)*1000-16.67)<.01);
});

test('a noisy refresh measurement snaps to a real panel rate, never a faster one',()=>{
  // A 60 Hz panel with stray fast frames averages ~78 Hz: it must snap to 75 Hz, not to 90+, so the
  // budget cannot be shrunk below what the display can actually present.
  assert.equal(displayRate(78),75);
  assert.equal(displayRate(62),60);
  assert.equal(displayRate(119.4),120);
  assert.equal(displayRate(100),100);
});

test('a dropped frame does not overshoot the target',()=>{
  // A 50 ms hitch must still land short of the target, never past it: the follow is a decay, not a spring.
  for(const rate of [3,9,33]){
    const value=apply(rate,.05,1);
    assert.ok(value>0&&value<1,`rate ${rate} overshot to ${value}`);
    assert.ok(value>apply(rate,1/60,1),`rate ${rate} a hitch must move further than a normal frame`);
  }
});

// ---- Playhead ------------------------------------------------------------------------------------
// A 20 Hz feed whose packets arrive with the scheduling jitter a browser really has: the socket
// callback, the JSON parse and the React commit each add their own delay, on top of a main thread that
// is also drawing. Arrival times stay monotone, but their spacing wobbles around 50 ms.
const step=.05;
const feedAt=(time,tick,received,generation='live:m1')=>({
  frame:{dt:step,time,tick},previous:{},received,pace:50,speed:1,paused:false,replay:false,
  generation,alpha:1,
});

function runArrivals(jitter, hz=120, packets=40, seed=7){
  resetPlayhead();
  let state=seed;
  const random=()=>{state=(state*1103515245+12345)%2147483648;return state/2147483648;};
  const frameMs=1000/hz;
  // Sample n exists at n*step of engine time and reaches the client at n*50 ms plus jitter.
  const arrivals=[];
  for(let n=0;n<=packets;n++)arrivals.push(Math.max(1,n*50+(random()*2-1)*jitter));
  const rows=[];
  let tick=0;
  for(let time=arrivals[0];time<=arrivals.at(-1);time+=frameMs){
    while(tick+1<arrivals.length&&arrivals[tick+1]<=time)tick++;
    const f=feedAt(tick*step,tick,arrivals[tick]);
    rows.push({tick,time,phase:liveAlpha(f,time)});
  }
  return rows;
}

test('the playhead moves at exactly real time while the packets themselves jitter',()=>{
  const rows=runArrivals(6);
  // Phase advance per frame, in sample steps. 120 Hz drawing against a 50 ms step is 1/6 step a frame.
  const nominal=1/6;
  const speeds=[];
  for(let i=1;i<rows.length;i++){
    // A packet boundary moves the phase back by one step; adding it back leaves the real motion.
    const boundary=rows[i].tick!==rows[i-1].tick?1:0;
    speeds.push((rows[i].phase-rows[i-1].phase+boundary)/nominal);
  }
  const body=speeds.slice(10);
  const spread=Math.max(...body)-Math.min(...body);
  // 40 packets of ±6 ms jitter used to move the picture ?25 % faster and slower; the band keeps it at 1.
  assert.ok(spread<0.07,`playhead speed spread ${spread.toFixed(3)}x`);
});

test('the playhead never rewinds and stays within one step of the newest sample',()=>{
  const rows=runArrivals(8);
  let rewinds=0,worstLag=0;
  for(let i=1;i<rows.length;i++){
    const boundary=rows[i].tick!==rows[i-1].tick?1:0;
    if(rows[i].phase-rows[i-1].phase+boundary<0)rewinds++;
    worstLag=Math.max(worstLag,1-rows[i].phase);
  }
  assert.equal(rewinds,0,'the drawn phase ran backwards');
  assert.ok(worstLag>-0.4&&worstLag<1.0,`drew ${worstLag.toFixed(2)} steps behind the newest sample`);
});

test('a long packet gap is covered by the extrapolated tail instead of a freeze',()=>{
  resetPlayhead();
  // One packet, then 120 ms of silence: two and a half steps with nothing new to interpolate.
  const feed=feedAt(0,0,10);
  liveAlpha(feed,10);
  let phase=0;
  for(let t=10;t<=130;t+=8.33)phase=liveAlpha(feed,t);
  assert.ok(phase>1.1,`parked at ${phase.toFixed(2)} while the packet was late`);
  assert.ok(phase<=1.6,`ran away to ${phase.toFixed(2)}`);
});

// The server publishes one snapshot per engine tick, but a tick that overruns its 50 ms budget (a
// loaded machine, a big frame) pushes the next publish out. Engine time then advances more slowly than
// wall time, and a playhead locked to wall time walks ahead of the data until it hits its clamp and the
// field sits still until the next packet: the stutter a pilot reports on a busy machine.
function runTimeline({publishMs,engineStep=step,speed=1,hz=120,packets=40}){
  resetPlayhead();
  const frameMs=1000/hz;
  const arrivals=[];
  for(let n=0;n<=packets;n++)arrivals.push(Math.max(1,n*publishMs));
  const rows=[];
  let tick=0;
  for(let time=arrivals[0];time<=arrivals.at(-1);time+=frameMs){
    while(tick+1<arrivals.length&&arrivals[tick+1]<=time)tick++;
    const f={frame:{dt:engineStep,time:tick*engineStep,tick},previous:{},received:arrivals[tick],
      pace:publishMs,speed,paused:false,replay:false,generation:'live:m1',alpha:1};
    rows.push({tick,time,phase:liveAlpha(f,time)});
  }
  // Per-frame motion in engine steps: a packet boundary moves the phase back by one step, so adding it
  // back leaves the real motion. Summing a packet's frames gives the steps that packet advanced.
  const advance=[],perPacket=[];
  let acc=0;
  for(let i=1;i<rows.length;i++){
    const boundary=rows[i].tick!==rows[i-1].tick?1:0;
    const d=rows[i].phase-rows[i-1].phase+boundary;
    advance.push(d);
    acc+=d;
    if(boundary){perPacket.push(acc);acc=0;}
  }
  return {rows,advance,perPacket};
}

test('a server publishing slower than its step never parks the picture against the clamp',()=>{
  // 62 ms of wall time per 50 ms engine step: the feed delivers 0.81 engine seconds per second.
  const {rows,advance}=runTimeline({publishMs:62,packets:120});
  const pinned=rows.filter(r=>r.phase>1.3).length;
  assert.equal(pinned,0,`${pinned} of ${rows.length} frames were pinned near the clamp`);
  const stalled=advance.filter(d=>d<=0).length;
  assert.ok(stalled<=1,`the field stood still for ${stalled} frames`);
  // And it must not run slow either: over the run the drawn time tracks the engine time that arrived.
  const drawn=advance.reduce((a,b)=>a+b,0);
  const arrived=(rows.at(-1).time-rows[0].time)/62;
  assert.ok(Math.abs(drawn-arrived)/arrived<0.02,`drew ${drawn.toFixed(2)} of ${arrived.toFixed(2)} steps`);
});

test('playing faster than real time still advances one sample per packet',()=>{
  // At 2x the packets come every 25 ms, so each one must move the phase by exactly one step. Measuring
  // the phase in `dt/speed` units instead made that two steps, i.e. permanently clipped.
  const {rows,perPacket}=runTimeline({publishMs:25,speed:2});
  const pinned=rows.filter(r=>r.phase>1.3).length;
  assert.equal(pinned,0,`${pinned} of ${rows.length} frames were pinned near the clamp`);
  const body=perPacket.slice(4);
  assert.ok(Math.min(...body)>0.9,`a packet advanced ${Math.min(...body).toFixed(2)} steps`);
  assert.ok(Math.max(...body)<1.1,`a packet advanced ${Math.max(...body).toFixed(2)} steps`);
});

test('a playback-speed change does not park the field against the clamp',()=>{
  resetPlayhead();
  // 4x for 150 ms, then 1x while the measured pace still reads 12.5 ms: the playhead briefly integrates
  // 1.45x faster than the data advances. It must not bank that lead ? the servo would need ten seconds
  // to pay it back, nine of them pinned at the clamp.
  const rows=[];
  let received=1,tick=0,pace=12.5;
  const draw=(speed,dtMs)=>{
    const f={frame:{dt:step,time:tick*step,tick},previous:{},received,pace,speed,
      paused:false,replay:false,generation:'live:m1',alpha:1};
    rows.push(liveAlpha(f,received));received+=dtMs;tick++;
  };
  for(let n=0;n<12;n++)draw(4,12.5);
  const change=rows.length;
  for(let n=0;n<40;n++){pace=pace*.82+50*.18;draw(1,50);}
  // The pace estimate needs about ten packets to agree with the new cadence, and while it disagrees the
  // playhead legitimately sits at the front of the band. What may not happen is staying there: without
  // the clamp the phase never leaves 1.60 again for the rest of the match.
  const settled=rows.slice(change+14);
  assert.ok(Math.max(...settled)<1.56,`peak phase ${Math.max(...settled).toFixed(2)} after the change`);
});

test('a paused feed parks the playhead and a new match reseeds it',()=>{
  resetPlayhead();
  const paused={...feedAt(0,0,10),paused:true};
  liveAlpha(paused,10);
  // Resuming seeds at the current sample instead of replaying the gap.
  const resumed=feedAt(5*step,5,900);
  const alpha=liveAlpha(resumed,900);
  assert.ok(alpha>0&&alpha<1,`resumed at ${alpha.toFixed(2)}`);
  // A different match is a different timeline: the playhead must not carry the old phase over.
  const other=feedAt(0,0,1000,'live:m2');
  const first=liveAlpha(other,1000);
  assert.ok(first>=0&&first<1,`new match started at ${first.toFixed(2)}`);
});

// The scene draws every body on a Hermite through the two newest samples, with the sample velocities as
// tangents. Those tangents are derivatives with respect to the blend phase, so they are the velocity of
// one *engine* step. Scaling them by the measured wall interval instead made the curve's tangents as
// much as 20 % longer than the spacing between its endpoints whenever the server ran behind its 50 ms
// budget, and a Hermite in that state is not monotone: the body surged and lolled inside every step,
// which is the 前后/上下 shake reported on a loaded match.
// A body that has just been stopped by a wall publishes a velocity that still points down the old
// course: `v*step` is then far longer than the distance between the two samples, and a Hermite with
// those tangents leaves its own segment — the chassis is drawn through the wall and snapped back on the
// next packet. The Fritsch–Carlson bound keeps the curve inside the samples without touching ordinary
// motion, where the tangents already match the segment.
test('a gap of multiple ticks keeps both the requested lag and the velocity of the pair',()=>{
  const arena={width:28,height:15};
  const at=time=>({arena,dt:step,time,robots:[{id:'red-3',x:6+time*2,y:7.5,vx:2,vy:0}]});
  for(const length of [1,2,3,6]){
    resetPlayhead();
    const feed={frame:at(1),previous:at(1-length*step),received:100,speed:1,pace:50,
      generation:'gap',paused:false,replay:false};
    for(const now of [100,108,116]){
      const alpha=liveAlpha(feed,now),out=new Vector3();
      robotWorld(feed,feed.frame.robots[0],alpha,out);
      const expected=6+2*(1-context.exports.PLAYHEAD_LAG*step+(now-100)*.001)-arena.width/2;
      assert.ok(Math.abs(out.x-expected)<1e-8,`gap ${length} drew ${out.x} at ${now} instead of ${expected}`);
    }
  }
  resetPlayhead();
});

test('a stopped body is never drawn past the sample that stopped it',()=>{
  const arena={width:28,height:15};
  const at=(tick,time,x,vx)=>({arena,dt:step,time,tick,robots:[{id:'red-3',x,y:7.5,z:.1,vx,vy:0,vz:0}]});
  // 2 m/s into a wall: the last step moves only 1 cm while the reported velocity is unchanged.
  const feed={frame:at(2,2*step,10.01,0),previous:at(1,step,10,2),received:0,pace:50,events:[],
    generation:'live:m1',paused:false,replay:false,alpha:1};
  const out=new Vector3(),from=10-arena.width/2,to=10.01-arena.width/2;
  for(const alpha of [0,.25,.5,.75,1,1.1,1.25,1.6]){
    robotWorld(feed,feed.frame.robots[0],alpha,out);
    if(alpha>=1)assert.ok(Math.abs(out.x-to)<1e-9);
    assert.ok(out.x>=from-1e-9&&out.x<=to+1e-9,`alpha ${alpha} drew ${out.x}, outside ${from}..${to}`);
  }
});
test('a body in constant motion is drawn at a constant speed whatever pace the stream reports',()=>{
  const arena={width:28,height:15};
  const sample=(tick,time)=>({arena,dt:step,time,tick,robots:[{id:'red-3',x:6+3*time,y:7.5,z:.2,vx:3,vy:0,vz:0}]});
  for(const pace of [16,50,62,80]){
    const feed={frame:sample(2,2*step),previous:sample(1,step),received:0,pace,events:[],generation:'live:m1',paused:false,replay:false,alpha:1};
    const out=new Vector3(),from=6+3*step-arena.width/2,travel=3*step;
    // The phase sweeps past the newest sample too: the tail has to continue the same straight line.
    for(const alpha of [0,.25,.5,.75,1,1.25,1.5]){
      robotWorld(feed,feed.frame.robots[0],alpha,out);
      assert.ok(Math.abs(out.x-from-alpha*travel)<1e-9,`pace ${pace}: alpha ${alpha} drew ${out.x} instead of ${from+alpha*travel}`);
      assert.ok(Math.abs(out.y-.2)<1e-9,`pace ${pace}: height drifted to ${out.y}`);
    }
  }
});
