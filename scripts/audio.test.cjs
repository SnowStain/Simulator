const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),ts=require('typescript');
function compile(name,imports={},extras={}){
 const source=fs.readFileSync(path.join(__dirname,'../frontend/src/'+name+'.ts'),'utf8');
 const code=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
 const scope={exports:{},require:n=>{if(!(n in imports))throw new Error('Unexpected import '+n);return imports[n];},Float32Array,Map,Set,Math,Promise,Error,window:{setTimeout:()=>0},...extras};vm.runInNewContext(code,scope);return scope.exports;
}
const identity=compile('strategyIdentity'),playlist=compile('audioPlaylist'),killAnnouncements=compile('killAnnouncements'),{MUSIC,broadcastMusicCue,audibleEvents}=playlist;
// Constant-level stand-ins for the masters: the shared target, a hot upload and the very quiet MVP
// theme (the shipped file measures about -36 dBFS gated RMS; the stub uses -39 to exercise the same
// path). The last one catches a clamp that would leave a quiet soundtrack inaudible.
const LEVEL_AMPLITUDE=10**(-10/20),HOT_AMPLITUDE=10**(-6/20),QUIET_AMPLITUDE=10**(-39/20);
class Param{value=0;setValueAtTime(v){this.value=v;}setTargetAtTime(v){this.value=v;}exponentialRampToValueAtTime(v){this.value=v;}cancelScheduledValues(){}}
class Node{gain=new Param();frequency=new Param();Q=new Param();playbackRate=new Param();connections=[];connect(node){this.connections.push(node);return node;}disconnect(){}start(at,offset=0){this.started={at,offset};}
  // The browser throws InvalidStateError when a source is stopped before it is started, and the throw
  // escapes into the snapshot handler that queued the cue — so the stub enforces the same order.
  stop(at){if(!this.started)throw new Error('stop() before start(): the browser rejects this and the cue would abort the frame update');this.stopped=at;}}
class Context{
 currentTime=0;state='suspended';sampleRate=1000;destination=new Node();sources=[];
 createPanner(){const n=new Node();for(const p of ['positionX','positionY','positionZ'])n[p]=new Param();return n;}createGain(){return new Node();}createMediaStreamDestination(){return new Node();}createConvolver(){return new Node();}
 createDynamicsCompressor(){const n=new Node();for(const p of ['threshold','knee','ratio','attack','release'])n[p]=new Param();return n;}
 createBuffer(channels,length,rate){return {duration:length/rate,getChannelData:()=>new Float32Array(length)};}
 createBufferSource(){const n=new Node();this.sources.push(n);return n;}createOscillator(){return new Node();}createWaveShaper(){return new Node();}createBiquadFilter(){return new Node();}
 decodeAudioData(data){
  const duration=data.url.includes('/announcer/')?3:data.url.includes('countdown')?5:(data.url.includes('summoning')||data.url.includes('match-theme'))?113.92:32;
  // A real decoded buffer, so the player's loudness pass runs. The default already sits on the
  // shared -10 dBFS target; victory is a hot upload and mvp-theme is the quiet real-world master.
  const amplitude=data.url.includes('victory')?HOT_AMPLITUDE:data.url.includes('mvp-')?QUIET_AMPLITUDE:LEVEL_AMPLITUDE;
  const channel=new Float32Array(Math.max(1,Math.round(duration*1000)));channel.fill(amplitude);
  return Promise.resolve({duration,url:data.url,length:channel.length,sampleRate:1000,numberOfChannels:1,getChannelData:()=>channel});
 }
 resume(){this.state='running';return Promise.resolve();}suspend(){this.state='suspended';return Promise.resolve();}close(){this.state='closed';return Promise.resolve();}
 advance(seconds){if(this.state==='running')this.currentTime+=seconds;}
}
function harness(fetcher=async url=>({ok:true,arrayBuffer:async()=>({url})})){
 const {ArenaAudio}=compile('media',{'./audioPlaylist':playlist,'./killAnnouncements':killAnnouncements,'./strategyIdentity':identity},{AudioContext:Context,fetch:fetcher});return new ArenaAudio();
}
async function flush(){for(let i=0;i<40;i++)await Promise.resolve();}
test('recorded video headings use display names and the actual season and roster',()=>{
 const labels=[],ctx={fillRect(){},drawImage(){},fillText(text){labels.push(text);}};
 const {BroadcastRecorder}=compile('media',{'./audioPlaylist':playlist,'./killAnnouncements':killAnnouncements,'./strategyIdentity':identity},{document:{createElement:()=>({getContext:()=>ctx})}});
 const recorder=new BroadcastRecorder({});recorder.source={width:1920,height:1080};recorder.recorder={state:'recording'};
 const robots=['red','blue'].flatMap(team=>[1,3,4,6,7].map(slot=>({team,slot,role:'infantry',alive:true,hp:100,max_hp:100,heat:0,max_heat:40})));
 const frame={season:'2027',remaining:420,seed:42,status:'running',arena:{name:'rmuc2027'},robots,teams:{red:{score:0},blue:{score:0}},bases:{red:{hp:10000,max_hp:10000},blue:{hp:10000,max_hp:10000}}};
 recorder.draw(frame,{teams:{red:{name:'claude_opus55_xhigh_2027_team',display_name:'赛事基线 2027'},blue:{name:'claude_opus55_xhigh_2027_hold'}}});
 assert.ok(labels.some(t=>t.includes('基线策略 2027')));
 assert.ok(labels.some(t=>t.includes('5v5 / RMUC 2027')));
 assert.doesNotMatch(labels.join('\n'),/rulebook|赛事|6v6|RMUC 2026/i);
});
test('2027 recordings carry both control degrees, which decide timeouts, and 2026 ones do not',()=>{
 const labels=[],ctx={fillRect(){},drawImage(){},fillText(text,x){labels.push([String(text),x]);}};
 const {BroadcastRecorder}=compile('media',{'./audioPlaylist':playlist,'./killAnnouncements':killAnnouncements,'./strategyIdentity':identity},{document:{createElement:()=>({getContext:()=>ctx})}});
 const recorder=new BroadcastRecorder({});recorder.source={width:1920,height:1080};recorder.recorder={state:'recording'};
 const bases={red:{hp:10000,max_hp:10000},blue:{hp:10000,max_hp:10000}};
 recorder.draw({season:'2027',remaining:200,seed:42,status:'running',arena:{name:'rmuc2027'},robots:[],teams:{red:{score:0,control:37.8},blue:{score:0,control:12.2}},bases},null);
 assert.ok(labels.some(([t])=>t==='控制度'));
 assert.ok(labels.some(([t,x])=>t==='37'&&x<960)&&labels.some(([t,x])=>t==='12'&&x>960));
 labels.length=0;
 recorder.draw({remaining:200,seed:42,status:'running',arena:{name:'rmuc2026'},robots:[],teams:{red:{score:0},blue:{score:0}},bases},null);
 assert.ok(!labels.some(([t])=>t==='控制度'));
});
const state={page:'arena',hangar:false,prematch:null,post:null,status:'ready'};

test('every cue ships a real theme file, with the MP3 twin as its fallback',()=>{
 const exists=url=>fs.existsSync(path.join(__dirname,'../frontend/public',url));
 const listed=value=>Array.isArray(value)?value:value?[value]:[];
 assert.equal(new Set(Object.values(MUSIC).map(t=>t.url)).size,12);
 assert.equal(Object.keys(MUSIC).filter(cue=>MUSIC[cue].uploadOnly).length,0,'no cue may rely on an operator install');
 for(const cue of Object.keys(MUSIC)){
  const chain=[...listed(MUSIC[cue].override),MUSIC[cue].url,...listed(MUSIC[cue].fallback)];
  // The theme is a project asset: every cue names a file the repository ships, so it is scored out
  // of the box. Only the `<cue>-custom.*` override may be absent.
  assert.ok(exists(MUSIC[cue].url),cue+' has no shipped file: '+MUSIC[cue].url);
  assert.ok(chain.every(url=>!url.includes('-custom.')||listed(MUSIC[cue].override).includes(url)),cue+' names a stray override');
  // The opening is the project's own theme; the sting is what looping falls back to.
  // The in-match music is the new recording; the old sting survives only as its last-resort fallback.
  if(cue==='match'){
   assert.equal(MUSIC.match.url,'/assets/audio/match-bgm.mp3');
   assert.ok(chain.includes('/assets/audio/match-bgm.mp3'));
   assert.ok(chain.includes('/assets/audio/summoning-glory.m4a'),'the old sting is the last resort');
  }
  if(cue==='pick')assert.equal(MUSIC.pick.url,'/assets/audio/pick-bgm.mp3');
  if(cue!=='match')assert.notEqual(MUSIC[cue].url,MUSIC.match.url);
  // Both encodings ship for the cues the player can hand off or loop, so a browser without AAC is
  // never silent where a theme exists.
  if(MUSIC[cue].override)assert.ok(chain.some(url=>url.endsWith('-theme.mp3')),cue+' ships no MP3 twin');
 }
 assert.ok(MUSIC.match_alt.url.includes('summoning-glory'),'the looping hand-off is the repository sting');
});
test('menus, hangar, self-check, pick, countdown and each result screen select their own cue',()=>{
 for(const [stage,cue] of [[{page:'home'},'home'],[{page:'history'},'lobby'],[{hangar:true},'hangar'],[{modal:true},'setup'],[{prematch:'self_check'},'pick'],[{prematch:'self_check',free:true},'self_check_free'],[{prematch:'self_check',picking:true},'pick'],[{prematch:'self_check',free:true,picking:true},'pick'],[{prematch:'countdown'},'match'],[{post:'victory'},null],[{post:'results'},'results'],[{post:'mvp'},'mvp'],[{status:'running'},'match']])assert.equal(broadcastMusicCue({...state,...stage}),cue);
 // The pick screen runs on top of the walk-on, but the countdown still owns the match theme.
 assert.equal(broadcastMusicCue({...state,prematch:'countdown',picking:true}),'match');
 // One track scores the whole match: no opening/sting hand-off any more.
 assert.equal(MUSIC.match.then,undefined);
 assert.equal(MUSIC.match.loop,true);
 // The match states still name one cue: which recording it is gets latched when the match starts.
 assert.equal(broadcastMusicCue({...state,status:'running'}),'match');
 assert.equal(broadcastMusicCue({...state,prematch:'countdown'}),'match');
 assert.equal(MUSIC.pick.override[0],'/assets/audio/pick-custom.m4a');
 assert.equal(MUSIC.pick.url,'/assets/audio/pick-bgm.mp3','the three-minute prep music scores the walk-on');
 assert.equal(broadcastMusicCue({...state,status:'running',page:'leaderboard'}),'lobby');
 assert.equal(broadcastMusicCue({...state,started:true}),'match');
 assert.equal(broadcastMusicCue({...state,busy:true}),'setup');
 // A finished live match hands back to the setup panel with no cue at all; a replay of one still
 // reads as its data panel, and the ceremony keeps its own music until it is dismissed.
 assert.equal(broadcastMusicCue({...state,status:'finished',started:true}),null);
 assert.equal(broadcastMusicCue({...state,status:'finished',replay:true}),'results');
 assert.equal(broadcastMusicCue({...state,status:'finished',post:'results'}),'results');
});
test('the settled setup screen after a finished match plays no music at all',async()=>{
 const a=harness();a.bgm('results','game-1');await a.enable();await flush();
 assert.equal(a.diagnostics.cue,'results');
 a.bgm(broadcastMusicCue({...state,status:'finished'}),'game-1');await flush();
 assert.equal(a.diagnostics.cue,null,'the next-match setup panel is silent');
 assert.equal(a.diagnostics.wanted,null,'and nothing is queued to come back');
});
test('the RM pre-match plays the pick cue while free battles keep their own walk-on track',()=>{
 // The RM pre-match names its own shipped prep theme.
 assert.equal(broadcastMusicCue({...state,prematch:'self_check'}),'pick');
 assert.equal(MUSIC[broadcastMusicCue({...state,prematch:'self_check'})].url,'/assets/audio/pick-bgm.mp3');
 assert.equal(broadcastMusicCue({...state,prematch:'self_check',free:true}),'self_check_free');
 assert.equal(MUSIC.self_check_free.url,'/assets/audio/intro-free.m4a');
 // The 5-4-3-2-1 countdown is already scored with the competition theme: the beeps are layered on it.
 assert.equal(broadcastMusicCue({...state,prematch:'countdown',free:true}),'match');
});
test('the judged plate hit replaces the generic contact, without hiding other impacts',()=>{
 const hit={type:'hit',tick:12,team:'red',x:2,y:3,z:.4},duplicate={...hit,type:'impact'},wall={...duplicate,x:4},later={...duplicate,tick:13};
 const list=audibleEvents([hit,duplicate,wall,later]);assert.equal(list.length,3);assert.ok(!list.includes(duplicate));assert.ok(list.includes(wall));assert.ok(list.includes(later));
});
const mediaModule=compile('media',{'./audioPlaylist':playlist,'./killAnnouncements':killAnnouncements,'./strategyIdentity':identity});
test('every match event recording ships with the app',()=>{
 const dir=path.join(__dirname,'../frontend/public');
 assert.equal(Object.keys(mediaModule.MATCH_CUES).length,18);
 for(const [cue,def] of Object.entries(mediaModule.MATCH_CUES)){
  assert.ok(def.url.startsWith('/assets/audio/match/'),cue+' is outside the match folder: '+def.url);
  assert.ok(fs.existsSync(path.join(dir,def.url)),cue+' has no shipped file: '+def.url);
  assert.ok(def.gain>0&&def.gap>0&&def.send>=0,cue+' has an unusable playback setup');
 }
});
test('each event picks the clip for its rule, and events without one stay synthesised',()=>{
 const cue=e=>mediaModule.matchCueOf({tick:1,...e});
 assert.equal(cue({type:'destroy'}),'robot-destroyed');
 assert.equal(cue({type:'finish',reason:'base_destroyed'}),'base-destroyed');
 // Any other finish is still the end of the match, so it plays the end cue on its own.
 assert.equal(cue({type:'finish',reason:'timeout'}),'game-finish');
 // Losing the robot the viewer is riding with is its own alert, on top of the kill boom.
 assert.equal(cue({type:'own_destroy'}),'dead');
 assert.equal(cue({type:'base_armor_opened',reason:'enemy_fortress'}),'base-open');
 assert.equal(cue({type:'outpost_destroyed'}),'outpost-destroyed');
 assert.equal(cue({type:'rune_activated',mode:'attack'}),'rune-activated');
 // Capture is full control; partial control and losing the point are not an announcement.
 assert.equal(cue({type:'control_changed',control:'full'}),'outpost-captured');
 assert.equal(cue({type:'control_changed',control:'partial'}),null);
 assert.equal(cue({type:'control_changed',control:'none'}),null);
 // 2027 has no dart launcher: the aerial strike borrows the 2026 launch/hit pair.
 assert.equal(cue({type:'drone_strike',valid:true}),'dart-launch');
 assert.equal(cue({type:'drone_hit'}),'dart-hit');
 assert.equal(cue({type:'ammo_purchase'}),'ore-exchange');
 assert.equal(cue({type:'remote_heal'}),'ore-exchange');
 assert.equal(cue({type:'aerial_support'}),'airsupport');
 for(const type of ['shot','hit','impact','collision','outpost_hit','base_hit','level_up','respawn'])assert.equal(cue({type}),null,type+' must stay synthesised');
});
test('a destroyed base booms first and hands over to the end cue',async()=>{
 const a=harness();await a.enable();await flush();
 const before=a.context.sources.length;
 a.play({type:'finish',reason:'base_destroyed',tick:1});
 const added=a.context.sources.slice(before);
 assert.equal(added.length,2,'the boom and the end cue');
 assert.equal(added[0].buffer.url,'/assets/audio/match/base-destroyed.mp3');
 assert.equal(added[1].buffer.url,'/assets/audio/match/game-finish.mp3');
 assert.ok(added[1].started.at-added[0].started.at>1,'the end cue waits for the boom to land');
 // A timeout has no boom to wait for: the end cue plays on its own. The clock moves on first, or the
 // follow-up scheduled a second ago still occupies that cue's throttle slot.
 a.context.advance(5);
 const solo=a.context.sources.length;
 a.play({type:'finish',reason:'timeout',tick:2});
 assert.deepEqual(a.context.sources.slice(solo).map(s=>s.buffer.url),['/assets/audio/match/game-finish.mp3']);
});
test('a multi-kill plays its recorded sting under the announcer line',async()=>{
 for(const [cue,file] of [['first-blood','kill-1'],['double-kill','kill-2'],['triple-kill','kill-3'],['quadra-kill','kill-4'],['penta-kill','kill-5']]){
  // A fresh player per cue: announcements serialize behind the previous voice line.
  const a=harness();await a.enable();await flush();
  const before=a.context.sources.length;
  a.announce(announcement(cue),()=>{});await flush();
  const urls=a.context.sources.slice(before).map(s=>s.buffer?.url);
  assert.ok(urls.includes('/assets/audio/match/'+file+'.mp3'),cue+' played no sting: '+urls.join());
  // The voice line still plays: only the sting is added.
  assert.ok(urls.some(url=>String(url).includes('/announcer/')),cue+' lost its voice line');
 }
 // An ace is voice-only, so it must not borrow a streak sting.
 const solo=harness();await solo.enable();await flush();
 const before=solo.context.sources.length;
 solo.announce(announcement('aced'),()=>{});await flush();
 assert.ok(solo.context.sources.slice(before).every(s=>!String(s.buffer?.url||'').includes('/match/kill-')));
});
test('the end of a match plays one recorded cue, not the old theme over it',async()=>{
 const a=harness();await a.enable();await flush();
 a.bgm('match','game-1');await flush();
 // The victory card no longer selects a theme of its own: the recorded end cue owns that moment.
 assert.equal(broadcastMusicCue({...state,page:'arena',status:'finished',post:'victory'}),null);
 const before=a.context.sources.length;
 a.bgm(broadcastMusicCue({...state,page:'arena',status:'finished',post:'victory'}),'game-1');
 a.play({type:'finish',reason:'base_destroyed',winner:'red',tick:9000});
 const added=a.context.sources.slice(before);
 assert.deepEqual(added.map(s=>s.buffer.url),['/assets/audio/match/base-destroyed.mp3','/assets/audio/match/game-finish.mp3']);
 assert.ok(!added.some(s=>String(s.buffer.url).includes('victory')),'the old victory theme must not start under the end cue');
 // The end cue is twenty seconds long, but the victory card is six: it fades out so the data
 // panel's own theme is not scored underneath it.
 const end=added[1];
 assert.ok(end.stopped-end.started.at<6.2,`the end cue runs ${(end.stopped-end.started.at).toFixed(1)} s into the data panel`);
 assert.ok(end.stopped>end.started.at+4,`the end cue was cut at ${(end.stopped-end.started.at).toFixed(1)} s`);
 // The card hands over to the data panel after 6.2 s; by then the end cue has already faded out, so the
 // two never sound at the same time.
 a.context.advance(6.2);
 assert.ok(a.context.currentTime>=end.stopped,`the data panel appears at ${a.context.currentTime.toFixed(2)} s, before the end cue stops at ${end.stopped.toFixed(2)} s`);
 a.bgm(broadcastMusicCue({...state,page:'arena',status:'finished',post:'results'}),'game-1');await flush();
 assert.equal(a.diagnostics.track,'/assets/audio/results-theme.m4a');
});
test('the killing blow on a base does not also play the structure hit under the explosion',()=>{
 const hit={type:'base_hit',tick:9000,team:'red',target_team:'blue',x:20,y:7,z:.5,damage:400};
 const finish={type:'finish',tick:9000,winner:'red',reason:'base_destroyed'};
 const audible=audibleEvents([hit,finish]);
 assert.deepEqual(audible.map(e=>e.type),['finish']);
 // A base hit mid-match is untouched: only the batch that ends the match drops it.
 assert.deepEqual(audibleEvents([hit]).map(e=>e.type),['base_hit']);
 // A timeout has no explosion to make room for, so any hit keeps its sound.
 assert.deepEqual(audibleEvents([hit,{...finish,reason:'timeout'}]).map(e=>e.type),['base_hit','finish']);
});
test('the base armour opening plays the plate recording on the plates, not a second behind them',async()=>{
 const a=harness();await a.enable();await flush();
 const before=a.context.sources.length;
 a.play({type:'base_armor_opened',tick:10,team:'blue',robot:'red-1',reason:'enemy_fortress'});
 const added=a.context.sources.slice(before);
 assert.deepEqual(added.map(s=>s.buffer.url),['/assets/audio/match/base-open.mp3']);
 // The clip opens with a second of near silence, so it is started past that lead-in: the hit lands
 // with the plates instead of after them.
 assert.ok(added[0].started.offset>=.5,`started at ${added[0].started.offset} s into the clip`);
 assert.ok(added[0].stopped-added[0].started.at<6,`the plate recording runs ${(added[0].stopped-added[0].started.at).toFixed(1)} s`);
});
test('a destroyed outpost plays its own boom, then the base shield going down',async()=>{
 const a=harness();await a.enable();await flush();
 const before=a.context.sources.length;
 a.play({type:'outpost_destroyed',tick:11,team:'blue',by:'red-3'});
 const added=a.context.sources.slice(before);
 assert.deepEqual(added.map(s=>s.buffer.url),['/assets/audio/match/outpost-destroyed.mp3','/assets/audio/match/base-shield-off.mp3']);
 // The boom owns the instant; the sweep follows it rather than stacking on it.
 assert.ok(added[1].started.at-added[0].started.at>.5,'the two recordings are not layered on one instant');
});
test('one death produces one personal alert however often the event is delivered',async()=>{
 const a=harness();await a.enable();await flush();
 const before=a.context.sources.length;
 // The same death can reach the player more than once: a re-delivered snapshot, an event resent with
 // the next poll. The second call inside the guard window must not add a voice.
 for(let i=0;i<5;i++)a.play({type:'own_destroy',tick:120+i});
 assert.deepEqual(a.context.sources.slice(before).map(s=>s.buffer.url),['/assets/audio/match/dead.mp3']);
 // A real second death, minutes later, is heard again.
 a.context.advance(30);a.play({type:'own_destroy',tick:720});
 assert.deepEqual(a.context.sources.slice(before).map(s=>s.buffer.url),['/assets/audio/match/dead.mp3','/assets/audio/match/dead.mp3']);
});
test('one death is one alert, and the personal cue replaces the positional boom',()=>{
 const last=new Map(),event=tick=>({type:'destroy',tick,robot:'red-3',killer:'blue-1',team:'blue'});
 // A re-delivered snapshot or a resent event must not sound twice.
 assert.equal(playlist.ownDeaths([event(100)],'red-3',last).length,1);
 assert.equal(playlist.ownDeaths([event(100)],'red-3',last).length,0,'the same death again');
 assert.equal(playlist.ownDeaths([event(104)],'red-3',last).length,0,'a duplicate a few ticks later');
 // Someone else dying is not the viewer's death.
 assert.equal(playlist.ownDeaths([{...event(120),robot:'red-4'}],'red-4',last).length,1,'another robot is its own alert');
 assert.equal(playlist.ownDeaths([{...event(121),robot:'blue-1'}],'red-3',last).length,0);
 // A real second death, after a respawn, is heard again.
 assert.equal(playlist.ownDeaths([event(900)],'red-3',last).length,1);
 // With no robot being watched, nothing is personal.
 assert.equal(playlist.ownDeaths([event(1000)],null,last).length,0);
});
test('a recorded event plays its clip through the 3D bus',async()=>{
 const a=harness();await a.enable();await flush();
 assert.equal(a.diagnostics.match.loaded,Object.keys(mediaModule.MATCH_CUES).length,'the clips decode before the first kill');
 const before=a.context.sources.length;
 a.play({type:'destroy',tick:1,x:2,y:3,z:.4});
 assert.equal(a.context.sources.length,before+1,'the kill is one recording, not a layered synthesised voice');
 assert.equal(a.context.sources.at(-1).buffer.url,'/assets/audio/match/robot-destroyed.mp3');
 // A hit has no recording, so the procedural voice must still own it.
 a.play({type:'hit',tick:2,x:2,y:3,z:.4,damage:10});
 const added=a.context.sources.slice(before+1);
 assert.ok(added.length>0,'the hit fell silent');
 assert.ok(added.every(s=>!String(s.buffer?.url||'').includes('/match/')),'the hit is synthesised');
});
test('a clip that will not decode leaves the event synthesised instead of silent',async()=>{
 const a=harness(async url=>({ok:!url.includes('/assets/audio/match/'),arrayBuffer:async()=>({url})}));
 await a.enable();await flush();
 assert.equal(a.diagnostics.match.loaded,0);
 assert.match(String(a.diagnostics.match.error),/Match clip unavailable/);
 const before=a.context.sources.length;
 a.play({type:'destroy',tick:1,x:2,y:3,z:.4});
 assert.ok(a.context.sources.length>before,'the kill still makes a sound');
});
test('formal music starts at zero after the countdown and plays the MP3 twin when AAC is refused',async()=>{
 // A browser only serves files it can decode: everything here answers 404 except the MP3 twin, which
 // is exactly what a Chromium build without AAC sees for the shipped theme.
 const a=harness(async url=>({ok:url==='/assets/audio/match-theme.mp3',arrayBuffer:async()=>({url})}));
 a.bgm('countdown','game-1',5);await a.enable();await flush();a.context.advance(2);a.bgm('match','game-1');await flush();
 assert.equal(a.diagnostics.cue,'match');assert.equal(a.diagnostics.startOffset,0);assert.equal(a.diagnostics.track,MUSIC.match.url);
 assert.equal(a.diagnostics.file,'/assets/audio/match-theme.mp3','the shipped MP3 twin is the in-match source here');
 const s=a.context.sources.at(-1);assert.equal(s.loopStart,0);assert.equal(s.loopEnd,113.92);assert.equal(s.playbackRate.value,1);
});
test('decoded scene recordings do not accumulate across live, menus and replays',async()=>{
 const a=harness();a.bgm('home','menu');await a.enable();await flush();
 assert.equal(a.buffers.size,1);
 for(let i=0;i<3;i++){
  a.bgm('pick','game-'+i);await flush();
  assert.ok(a.resolved.has('match'),'live recording is ready during selection');
  assert.equal(a.buffers.size,2);
  a.bgm('match','game-'+i);await flush();assert.equal(a.buffers.size,1);
  assert.equal(a.diagnostics.cue,'match');
  assert.equal(a.resolved.has('pick'),false);
  a.bgm('match_alt','replay-'+i);await flush();assert.equal(a.buffers.size,1);
  assert.equal(a.diagnostics.cue,'match_alt');
  assert.equal(a.resolved.has('match'),false);
 }
 a.bgm(null);assert.equal(a.buffers.size,0);assert.equal(a.loading.size,0);
});
test('the in-match track loops for the whole match without a hand-off',async()=>{
 const a=harness();a.bgm('match','game-1');await a.enable();await flush();
 assert.equal(a.diagnostics.cue,'match');assert.equal(a.diagnostics.track,MUSIC.match.url);
 const track=a.context.sources.at(-1);
 // One recording covers the match: nothing to hand over to, so the source itself loops.
 assert.equal(track.loop,true,'the in-match track is the loop');
 assert.equal(track.loopEnd,32);
 const starts=a.diagnostics.starts;a.context.advance(5);a.bgm('match','game-1',5,4);await flush();
 assert.equal(a.diagnostics.starts,starts,'a speed change must not restart it');
 assert.equal(a.diagnostics.position,5);
 a.bgm('match','game-2');await flush();
 assert.equal(a.diagnostics.startOffset,0,'the next match starts from the front');
});
test('repeated render updates and playback-speed controls do not restart match music',async()=>{
 const a=harness();a.bgm('match','game-1');await a.enable();await flush();const starts=a.diagnostics.starts;a.context.advance(3);
 for(let i=0;i<20;i++)a.bgm('match','game-1',5,8);
 assert.equal(a.diagnostics.starts,starts);assert.equal(a.diagnostics.position,3);assert.equal(a.context.sources.at(-1).playbackRate.value,1);
});
test('a new match or replay generation restarts at zero even when the cue is still match',async()=>{
 const a=harness();a.bgm('match','game-1');await a.enable();a.context.advance(17);const starts=a.diagnostics.starts;
 a.bgm('match','game-2');assert.equal(a.diagnostics.starts,starts+1);assert.equal(a.diagnostics.position,0);assert.equal(a.diagnostics.startOffset,0);
});
test('pause freezes the soundtrack; resume continues without rewinding',async()=>{
 const a=harness();a.bgm('match','game-1');await a.enable();a.context.advance(2.5);const starts=a.diagnostics.starts;
 a.setPaused(true);a.context.advance(60);assert.equal(a.diagnostics.position,2.5);a.setPaused(false);await flush();a.context.advance(1);
 assert.equal(a.diagnostics.position,3.5);assert.equal(a.diagnostics.starts,starts);
});
test('switching sound off really mutes the master and re-enabling match music starts from the head',async()=>{
 const a=harness();a.bgm('match','game-1');await a.enable();a.context.advance(9);a.disable();assert.equal(a.enabled,false);assert.ok(a.master.gain.value<=.001);assert.equal(a.musicPlaying,false);
 await a.enable();assert.equal(a.diagnostics.startOffset,0);assert.equal(a.diagnostics.position,0);
});
test('each post-match stage changes the actual source buffer',async()=>{
 const a=harness();a.bgm('match','game-1');await a.enable();
 for(const cue of ['victory','results','mvp','results']){a.bgm(cue,'game-1');await flush();assert.equal(a.diagnostics.cue,cue);assert.equal(a.diagnostics.track,MUSIC[cue].url);assert.notEqual(a.diagnostics.track,MUSIC.match.url);}
});
test('every cue shares one level trim, and cue changes crossfade',async()=>{
 for(const cue of Object.keys(MUSIC))assert.equal(MUSIC[cue].gain,1,cue+' has an unequal level trim');
 const a=harness();a.bgm('match','game-1');await a.enable();await flush();
 assert.ok(Math.abs(a.source.gain.gain.value-1)<1e-6,'the shipped track lands on the common loudness');
 const first=a.context.sources.at(-1),starts=a.diagnostics.starts;
 a.context.advance(2);a.bgm('victory','game-1');await flush();
 assert.equal(a.diagnostics.cue,'victory');assert.equal(a.diagnostics.starts,starts+1);
 assert.ok(first.stopped>2.5,'the old track keeps playing through the crossfade');
 // `victory` is the hot upload in the stub: -6 dBFS is attenuated to the shared -10 dBFS target.
 assert.ok(a.source.gain.gain.value>.6&&a.source.gain.gain.value<.66,'a hot recording is leveled down');
 // A quiet master (-39 dBFS in the stub) must receive the full normalization and land on the
 // shared level, rather than being clamped back to inaudible.
 a.bgm('mvp','game-1');await flush();
 const mvpGain=a.source.gain.gain.value;
 assert.ok(mvpGain>4,'a quiet master is not clamped back to the old 12 dB ceiling');
 const mvpLevel=mvpGain*QUIET_AMPLITUDE,referenceLevel=LEVEL_AMPLITUDE;
 assert.ok(Math.abs(20*Math.log10(mvpLevel/referenceLevel))<1e-6,'the MVP cue lands on the shared level');
});
test('home and match setup swap music while match, post-match and archive tracks stay original',async()=>{
 const a=harness();a.bgm(broadcastMusicCue({...state,page:'home',post:'mvp',status:'finished'}),'preview');await a.enable();await flush();
 assert.equal(a.diagnostics.track,'/assets/audio/arena-theme.m4a');
 a.bgm(broadcastMusicCue(state),'preview');await flush();assert.equal(a.diagnostics.track,'/assets/audio/home.mp3');
 a.bgm(broadcastMusicCue({...state,page:'history'}),'preview');await flush();assert.equal(a.diagnostics.track,'/assets/audio/arena-theme.m4a');
 // The victory card has no theme of its own any more: the recorded match-end cue scores it, and the
 // data panel's theme takes over from there.
 for(const [post,url] of [[null,MUSIC.match.url],['victory',null],['results','/assets/audio/results-theme.m4a'],['mvp','/assets/audio/mvp-theme.m4a']]){
  a.bgm(broadcastMusicCue({...state,page:'arena',status:'running',post}),'preview');await flush();assert.equal(a.diagnostics.track,url);
 }
});
test('a custom overrides slot wins over the shipped theme, and a browser without AAC keeps the MP3 twin',async()=>{
 // `mvp-custom.mp3` is tried first and wins over the shipped `mvp-theme.*`.
 const b=harness(async url=>({ok:url==='/assets/audio/mvp-custom.mp3',arrayBuffer:async()=>({url})}));
 b.bgm('mvp','result');await b.enable();await flush();
 assert.equal(b.diagnostics.cue,'mvp');
 assert.equal(b.diagnostics.file,'/assets/audio/mvp-custom.mp3');
 // A browser that only decodes MP3 skips every .m4a in the chain; the override slot is empty on this
 // machine, so only the shipped MP3 twin answers.
 const asked=[];const a=harness(async url=>{asked.push(url);return {ok:url.endsWith('.mp3')&&!url.includes('-custom.'),arrayBuffer:async()=>({url})};});
 a.bgm('highlight','reel');await a.enable();await flush();
 assert.equal(a.diagnostics.file,'/assets/audio/highlight-theme.mp3','the shipped MP3 twin is what such a browser plays');
 assert.equal(asked[0],'/assets/audio/highlight-custom.m4a','the override slot is tried before the shipped theme');
 assert.equal(MUSIC.pick.url,'/assets/audio/pick-bgm.mp3','the pre-match screen always has a shipped theme');
});
test('a late asset response cannot replace the requested match with lobby music',async()=>{
 let release;const a=harness(url=>url===MUSIC.lobby.url?new Promise(r=>{release=()=>r({ok:true,arrayBuffer:async()=>({url})});}):Promise.resolve({ok:true,arrayBuffer:async()=>({url})}));
 a.bgm('lobby','game-1');const enabled=a.enable();await flush();a.bgm('match','game-1');await flush();assert.equal(a.diagnostics.cue,'match');release();await enabled;await flush();assert.equal(a.diagnostics.cue,'match');assert.equal(a.diagnostics.startOffset,0);
});
test('paused or hidden playback never queues a stale burst of effects for resume',async()=>{
 const a=harness();a.bgm('match','game-1');await a.enable();a.setPaused(true);const count=a.context.sources.length;
 a.play({type:'hit',damage:200,tick:1});a.countdown(3);assert.equal(a.context.sources.length,count);
});
test('countdown follows a faster referee clock while match playback returns to normal rate',async()=>{
 const a=harness();a.bgm('countdown','game-1',3,2);await a.enable();await flush();assert.equal(a.diagnostics.startOffset,2);assert.equal(a.context.sources.at(-1).playbackRate.value,2);
 a.bgm('match','game-1',0,4);await flush();assert.equal(a.diagnostics.startOffset,0);assert.equal(a.context.sources.at(-1).playbackRate.value,1);
});

test('BGM volume adjusts live without restarting music or changing the effects bus',async()=>{
 const a=harness();a.setBgmVolume(.25);a.bgm('match','game-1');await a.enable();a.context.advance(4);
 const starts=a.diagnostics.starts,effects=a.bus.gain.value;assert.equal(a.music.gain.value,.2);
 a.setBgmVolume(0);assert.equal(a.music.gain.value,0);assert.equal(a.diagnostics.position,4);assert.equal(a.diagnostics.starts,starts);assert.equal(a.master.gain.value,.8);assert.equal(a.bus.gain.value,effects);
 a.setBgmVolume(2);assert.equal(a.diagnostics.bgmVolume,1);a.setBgmVolume(NaN);assert.equal(a.diagnostics.bgmVolume,1);
});
test('rotor voices persist during flight, move in space, and stop on landing or leaving the arena',async()=>{
 const a=harness();await a.enable();const drone={id:'red-6',role:'aerial',x:3,y:4,z:1.6,vx:1,vy:0,vz:0,support_active:true,grounded:false,motor_power_w:600};
 const frame={status:'running',arena:{width:28,height:15},robots:[drone]};
 a.drones(frame);assert.equal(a.diagnostics.drones,1);const voice=a.rotorVoices.get('red-6'),count=a.context.sources.length;
 for(let i=0;i<20;i++)a.drones({...frame,robots:[{...drone,x:6}]});assert.equal(a.context.sources.length,count);assert.equal(voice.panner.positionX.value,-8);
 a.setPaused(true);a.drones(frame);assert.equal(a.diagnostics.drones,1);a.setPaused(false);await flush();
 a.drones({...frame,robots:[{...drone,alive:false,support_active:false}]});assert.equal(a.diagnostics.drones,1);
 a.drones({...frame,robots:[{...drone,z:0,support_active:false,grounded:true}]});assert.equal(a.diagnostics.drones,0);assert.ok(voice.noise.stopped>0);
 a.drones(frame);a.drones(null);assert.equal(a.diagnostics.drones,0);a.drones(frame);a.disable();assert.equal(a.diagnostics.drones,0);
});
test('multiple aerial models have separate voices and finished matches stop all rotors',async()=>{
 const a=harness();await a.enable();const drone={role:'aerial',x:3,y:4,z:2,vx:0,vy:0,vz:0,support_active:true};
 const frame={status:'running',arena:{width:28,height:15},robots:[{...drone,id:'red-1'},{...drone,id:'blue-3'}]};
 a.drones(frame);assert.equal(a.diagnostics.drones,2);a.drones({...frame,status:'finished'});assert.equal(a.diagnostics.drones,0);
});


test('interface sounds are distinct, throttled, and independent of paused match audio',async()=>{
 const a=harness();await a.enable();a.setPaused(true);
 a.ui('click');await flush();assert.equal(a.diagnostics.interfaceSounds,1);assert.equal(a.diagnostics.interfaceCue,'click');
 assert.equal(a.context.state,'suspended');assert.equal(a.interfaceContext.state,'running');
 a.ui('click');assert.equal(a.diagnostics.interfaceSounds,1);
 a.ui('confirm');assert.equal(a.diagnostics.interfaceSounds,2);assert.equal(a.diagnostics.interfaceCue,'confirm');
 a.interfaceContext.advance(.2);a.ui('hover');a.ui('hover');assert.equal(a.diagnostics.interfaceSounds,3);
 a.ui('select');assert.equal(a.diagnostics.interfaceSounds,4);
 a.disable();a.interfaceContext.advance(1);a.ui('open');assert.equal(a.diagnostics.interfaceSounds,4);assert.ok(a.interfaceGain.gain.value<.001);
 a.dispose();assert.equal(a.interfaceContext.state,'closed');
});
test('muting during audio unlock cancels pending interface feedback',async()=>{
 const a=harness();await a.enable();a.ui('confirm');a.disable();await flush();assert.equal(a.diagnostics.interfaceSounds,0);
});

const announcement=(cue,key=cue)=>({cue,key,team:'red',killer:'red-3',victim:'blue-3',at:1,count:2});
function finishVoice(a){const voice=a.announcementVoice;assert.ok(voice);a.context.advance(voice.node.buffer.duration);voice.node.onended();}
test('each kill cue decodes and plays the user-supplied original clip',async()=>{
 const a=harness();await a.enable();await flush();assert.equal(a.diagnostics.announcer.loaded,6);
 for(const cue of Object.keys(killAnnouncements.KILL_CUES)){
  let started=0;a.announce(announcement(cue),()=>started++);
  assert.equal(a.announcementVoice.node.buffer.url,killAnnouncements.KILL_CUES[cue].url);assert.equal(started,1);finishVoice(a);
 }
 assert.equal(a.diagnostics.announcer.starts,6);
});
test('announcements serialize, upgrade pending multi-kills, and play ace after penta',async()=>{
 const a=harness();await a.enable();await flush();const shown=[];
 for(const cue of Object.keys(killAnnouncements.KILL_CUES))a.announce(announcement(cue),()=>shown.push(cue));
 assert.deepEqual(shown,['first-blood']);assert.deepEqual(Array.from(a.diagnostics.announcer.queued),['penta-kill','aced']);
 finishVoice(a);assert.deepEqual(shown,['first-blood','penta-kill']);finishVoice(a);assert.deepEqual(shown,['first-blood','penta-kill','aced']);finishVoice(a);
 assert.equal(a.diagnostics.announcer.cue,null);assert.equal(a.diagnostics.announcer.starts,3);
});
test('all kill announcements leave music volume, playback and the user volume control independent',async()=>{
 const a=harness();a.bgm('match','game-1');await a.enable();await flush();const starts=a.diagnostics.starts;
 for(const cue of Object.keys(killAnnouncements.KILL_CUES)){
  const volume=a.music.gain.value;a.announce(announcement(cue),()=>{});assert.equal(a.music.gain.value,volume);
  a.setBgmVolume(.4);assert.ok(Math.abs(a.music.gain.value-.8*.4)<1e-10);finishVoice(a);
  assert.ok(Math.abs(a.music.gain.value-.8*.4)<1e-10);assert.equal(a.diagnostics.starts,starts);assert.equal(a.bus.gain.value,.58);
 }
 const volume=a.music.gain.value;a.announce(announcement('first-blood'),()=>{});a.cancelAnnouncements();assert.equal(a.music.gain.value,volume);
});
test('music does not share the compressor driven by gunfire and announcer peaks',async()=>{
 const a=harness();await a.enable();await flush();
 const musicLimiter=a.music.connections[0],effectsLimiter=a.bus.connections[0];
 assert.notEqual(musicLimiter,effectsLimiter);assert.equal(a.announcementBus.connections[0],effectsLimiter);
 assert.equal(musicLimiter.connections[0],a.master);assert.equal(effectsLimiter.connections[0],a.master);
 assert.equal(musicLimiter.threshold.value,-3,'music keeps a true-peak ceiling, not a -9 dB squash');
 assert.equal(effectsLimiter.threshold.value,-9);
});
test('pause freezes the current speech and does not accumulate new paused announcements',async()=>{
 const a=harness();await a.enable();await flush();a.announce(announcement('first-blood'),()=>{});a.context.advance(1);
 a.setPaused(true);a.context.advance(30);a.announce(announcement('double-kill'),()=>assert.fail('Paused cue must be ignored'));
 assert.equal(a.context.currentTime,1);assert.deepEqual(Array.from(a.diagnostics.announcer.queued),[]);assert.ok(!a.announcementVoice.node.stopped);
 a.setPaused(false);await flush();finishVoice(a);assert.equal(a.diagnostics.announcer.starts,1);
});
test('seek or match replacement invalidates late clip responses before sound or animation starts',async()=>{
 let release;const first=killAnnouncements.KILL_CUES['first-blood'].url;
 const a=harness(url=>url===first?new Promise(resolve=>{release=()=>resolve({ok:true,arrayBuffer:async()=>({url})});}):Promise.resolve({ok:true,arrayBuffer:async()=>({url})}));
 await a.enable();await flush();let shown=0;a.announce(announcement('first-blood'),()=>shown++);a.cancelAnnouncements();release();await flush();
 assert.equal(shown,0);assert.equal(a.diagnostics.announcer.starts,0);assert.deepEqual(Array.from(a.diagnostics.announcer.queued),[]);
});
test('muting cancels active and queued speech while muted kills retain their visual cue',async()=>{
 const a=harness();await a.enable();await flush();a.announce(announcement('first-blood'),()=>{});const node=a.announcementVoice.node;
 a.announce(announcement('double-kill'),()=>assert.fail('Muted queue must not resume'));a.disable();assert.notEqual(node.stopped,undefined);
 assert.equal(a.diagnostics.announcer.cue,null);assert.deepEqual(Array.from(a.diagnostics.announcer.queued),[]);
 let shown=0;a.announce(announcement('quadra-kill'),()=>shown++);assert.equal(shown,1);await a.enable();await flush();assert.equal(a.diagnostics.announcer.starts,1);
});
test('an unavailable announcer asset still presents the visual and drains its failed request',async()=>{
 const a=harness(async url=>({ok:!url.endsWith('aced.mp3'),arrayBuffer:async()=>({url})}));await a.enable();await flush();let shown=0;
 a.announce(announcement('aced'),()=>shown++);await flush();assert.equal(shown,1);assert.deepEqual(Array.from(a.diagnostics.announcer.queued),[]);assert.match(a.diagnostics.announcer.error,/aced/);
});
test('seeking while paused stops the active source before the suspended clock can resume it',async()=>{
 const a=harness();await a.enable();await flush();a.announce(announcement('first-blood'),()=>{});a.context.advance(1);const node=a.announcementVoice.node;
 a.setPaused(true);a.cancelAnnouncements();assert.equal(node.stopped,1);
 assert.equal(a.diagnostics.announcer.cue,null);a.setPaused(false);await flush();assert.equal(a.diagnostics.announcer.starts,1);
});

test('recording renders lineup credits, the actual data panel and MVP stats into the video canvas',()=>{
 const labels=[],ctx={fillRect(){},drawImage(){},fillText(text){labels.push(text);},save(){},restore(){}};
 const {BroadcastRecorder}=compile('media',{'./audioPlaylist':playlist,'./killAnnouncements':killAnnouncements,'./strategyIdentity':identity},{document:{createElement:()=>({getContext:()=>ctx})}});
 const r=new BroadcastRecorder({});r.source={width:1920,height:1080};r.recorder={state:'recording'};
 const f={remaining:0,seed:42,status:'finished',season:'2027',arena:{name:'rmuc2027'},robots:[],teams:{red:{score:50},blue:{score:20}},bases:{red:{hp:10000,max_hp:10000},blue:{hp:10000,max_hp:10000}}};
 r.overlay={kind:'intro',title:'红方阵容介绍',sub:'测试策略',lines:['3号 串联腿 · Model A']};r.draw(f,null);
 assert.ok(labels.includes('红方阵容介绍'));assert.ok(labels.includes('3号 串联腿 · Model A'));
 r.overlay={kind:'results',headline:'基地剩余血量判胜',rows:[{label:'总伤害量',red:'1234',blue:'567'}]};r.draw(f,null);
 assert.ok(labels.includes('赛后数据面板'));assert.ok(labels.includes('1234'));assert.ok(labels.includes('567'));
 r.overlay={kind:'mvp',name:'3号 步兵',team:'红方',lines:['击毁机器人  7']};r.draw(f,null);
 assert.ok(labels.includes('MVP'));assert.ok(labels.includes('击毁机器人  7'));
});
test('the MVP card theme plays once for the match and never restarts itself',async()=>{
 const a=harness();a.bgm('mvp','live:m1');await a.enable();await flush();
 assert.equal(a.diagnostics.starts,1);
 assert.equal(a.source.loop,false,'the MVP theme is not a loop');
 // The panel re-renders many times a second; none of those restarts the track.
 a.bgm('mvp','live:m1');await flush();assert.equal(a.diagnostics.starts,1);
 a.source.node.onended();await flush();
 assert.equal(a.musicPlaying,false,'after its one play the card stays silent');
 a.bgm('mvp','live:m1');await flush();assert.equal(a.diagnostics.starts,1,'returning to the card does not replay it');
 a.bgm('mvp','live:m2');await flush();assert.equal(a.diagnostics.starts,2,'the next match is a new scope and may play it again');
});
