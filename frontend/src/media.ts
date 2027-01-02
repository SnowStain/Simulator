import {robotTeam} from './player/lineupNames';
import {formatControl,frameSeason,type Drone,type Robot,type Frame,type Metadata,type MatchEvent} from './types';
import {soundBuffer,type InterfaceCue} from './interactionSound';
import {strategyDisplayName} from './strategyIdentity';
import {MATCH_BODY,MUSIC,type BgmCue} from './audioPlaylist';
import {gameUrl,touch,webBuild} from './mobile/device';
import {KILL_CUES,type KillCue,type KillAnnouncement,type KillHighlight} from './killAnnouncements';
export type {BgmCue} from './audioPlaylist';
export const clock=(s:number)=>{s=Math.ceil(Math.max(0,s));return `${String(Math.floor(s/60)).padStart(2,'0')}:${String(s%60).padStart(2,'0')}`;};
export function download(blob:Blob,name:string){const url=URL.createObjectURL(blob);const link=document.createElement('a');link.href=url;link.download=name;document.body.append(link);link.click();link.remove();setTimeout(()=>URL.revokeObjectURL(url),10000);}

type Vec={x:number;y:number;z:number};
const THROTTLE:Record<string,number>={'shot':.02,'shot-hero':.06,impact:.035,hit:.025,'hit-heavy':.05,collision:.07,base_hit:.05,outpost_hit:.05,overheat:.25,ammo_purchase:.1,unit_pickup:.1,level_up:.15,respawn:.1};
const IMPORTANT=new Set(['destroy','explosion','finish','respawn','rune_activated','base_hit','outpost_hit','level_up',
  'assembly_success','radar_double','outpost_destroyed','control_changed','base_armor_opened','own_destroy',
  'dart_gate_open','dart_launch','dart_hit']);
const rand=(a:number,b:number)=>a+Math.random()*(b-a);

// Recorded events replace their procedural fallback once decoded. Spoken streaks
// belong to the announcer queue only, including the legacy match/kill-* recordings.
export type MatchCue='match-start'|'start-countdown'|'robot-destroyed'|'base-destroyed'|'game-finish'|'dead'|'base-open'|'base-shield-off'|'outpost-destroyed'|'rune-activated'|'outpost-captured'
  |'dart-open'|'dart-launch'|'dart-hit'|'dart-terminal-hit'|'airsupport'|'field-notice';
const structureSound='/assets/audio/match/structure-destroyed.wav';
export const MATCH_CUES:Record<MatchCue,{url:string;gain:number;send:number;gap:number;trim?:{offset?:number;play:number;fade:number};then?:{cue:MatchCue;after:number}}>={
  'match-start':{url:'/assets/audio/match/match-start.wav',gain:1.14,send:0,gap:1},
  'start-countdown':{url:'/assets/audio/match/start-countdown.mp3',gain:1.2,send:0,gap:1},
  'robot-destroyed':{url:'/assets/audio/match/robot-destroyed.mp3',gain:1.05,send:.24,gap:.4},
  // The base explosion owns the moment; the end sting follows it instead of stacking on the boom.
  'base-destroyed':{url:structureSound,gain:1.05,send:.24,gap:2,then:{cue:'game-finish',after:1.1}},
  'game-finish':{url:'/assets/audio/match/game-finish.mp3',gain:.95,send:.3,gap:3},
  // The viewer's own robot went down: a personal alert, not a positional boom.
  dead:{url:'/assets/audio/match/dead.mp3',gain:.9,send:.12,gap:2.5},
  // Holding the enemy fortress for ten seconds opens its base's armour (2027 rules 5.6 / fortress
  // buff), and the plates finish opening in about that first second — but the recording opens with a
  // full second of near silence. Starting it at that lead-in's end puts its hit on the plates instead
  // of a second after them; the tail is trimmed so the cue stays one moment, not a soundscape.
  'base-open':{url:'/assets/audio/match/base-open.mp3',gain:.95,send:.3,gap:3,trim:{offset:.85,play:4.6,fade:.8}},
  'base-shield-off':{url:'/assets/audio/match/base-shield-off.mp3',gain:.42,send:.16,gap:3},
  'outpost-destroyed':{url:structureSound,gain:.94,send:.2,gap:1},
  'rune-activated':{url:'/assets/audio/match/rune-activated.mp3',gain:.9,send:.32,gap:1.2},
  'outpost-captured':{url:'/assets/audio/match/outpost-captured.mp3',gain:.9,send:.3,gap:1.2},
  'dart-open':{url:'/assets/audio/match/dart-open.wav',gain:.8,send:.08,gap:.5},
  'dart-launch':{url:'/assets/audio/match/dart-launch.mp3',gain:.85,send:.22,gap:.6},
  'dart-terminal-hit':{url:'/assets/audio/match/dart-terminal-hit.wav',gain:.92,send:.1,gap:.5},
  'dart-hit':{url:'/assets/audio/match/dart-hit.mp3',gain:.9,send:.26,gap:.6},
  airsupport:{url:'/assets/audio/match/airsupport.wav',gain:.85,send:.3,gap:6},
  'field-notice':{url:'/assets/audio/match/field-notice.wav',gain:.62,send:.08,gap:.35},
};
// The player derives aerial_support and own_destroy from flight state and seat.
export function matchCueOf(e:MatchEvent):MatchCue|null{
  switch(e.type){
    case 'destroy':return 'robot-destroyed';
    case 'own_destroy':return 'dead';
    case 'finish':return e.reason==='stopped'?null:e.reason==='base_destroyed'?'base-destroyed':'game-finish';
    case 'base_armor_opened':return 'base-open';
    case 'rune_activated':return 'rune-activated';
    case 'outpost_destroyed':return 'outpost-destroyed';
    case 'assembly_success':case 'radar_double':return 'field-notice';
    case 'control_changed':
      if(e.position!=='red_outpost'&&e.position!=='blue_outpost')return null;
      if(e.control==='full')return 'outpost-captured';
      // 2027 §5.6.1: only full control by the original owner protects its base.
      return e.control==='temporary'&&e.previous_control==='full'&&e.position===`${e.previous}_outpost`?'base-shield-off':null;
    // Drone collisions already emit a positional structure hit when they do
    // damage. Projectiles striking a drone also emit their own impact.
    case 'dart_gate_open':return 'dart-open';
    case 'dart_launch':return 'dart-launch';
    case 'dart_hit':return e.target==='terminal_moving'?'dart-terminal-hit':'dart-hit';
    case 'aerial_support':return 'airsupport';
  }
  return null;
}

// Every soundtrack is leveled to the same integrated loudness (-10 dBFS gated RMS) before playback,
// so moving between cues (or through the court's own hand-off) never jumps in volume. The measurement
// is the gated RMS of 400 ms blocks: quiet intros and silence between phrases are excluded, which is
// close to the LUFS mastering target without pulling an OfflineAudioContext into the hot path.
const MUSIC_TARGET_DB=-10,MUSIC_CROSSFADE=1.4,MUSIC_SEEK_FADE=.22;
function loopPosition(position:number,start:number,end:number){
  return position<end?position:start+(position-end)%(end-start);
}
function trackLevel(buffer:AudioBuffer):number|null{
  if(typeof (buffer as {getChannelData?:unknown}).getChannelData!=='function')return null;
  const rate=buffer.sampleRate||48000;
  if(!(buffer.length>0)||!(rate>0))return null;
  const channels=Math.max(1,buffer.numberOfChannels||1),stride=Math.max(1,Math.floor(rate/8000));
  const window=Math.max(1,Math.round(rate*.4)),hop=Math.max(1,Math.round(rate*.5)),energies:number[]=[];
  for(let start=0;start<buffer.length;start+=hop){
    const end=Math.min(buffer.length,start+window);let sum=0,count=0;
    for(let ch=0;ch<channels;ch++){
      const data=buffer.getChannelData(ch);if(!data)continue;
      for(let i=start;i<end;i+=stride){const v=data[i]??0;sum+=v*v;count++;}
    }
    if(count)energies.push(sum/count);
  }
  if(!energies.length)return null;
  const db=(energy:number)=>10*Math.log10(energy+1e-12);
  const audible=energies.filter(energy=>db(energy)>-70);
  if(!audible.length)return null;
  const mean=audible.reduce((a,b)=>a+b,0)/audible.length;
  const gated=audible.filter(energy=>db(energy)>db(mean)-10);
  const kept=gated.length?gated:audible;
  return db(kept.reduce((a,b)=>a+b,0)/kept.length);
}

type Music={node:AudioBufferSourceNode;gain:GainNode;offset:number;startedAt:number;cue:BgmCue;scope:string;rate:number;duration:number;loop:boolean};
type MusicRequest={cue:BgmCue;scope:string;remaining:number;rate:number;at:number;matchTime?:number|null};
type DroneVoice={gain:GainNode;panner:PannerNode;noise:AudioBufferSourceNode;oscillators:OscillatorNode[];nodes:AudioNode[]};
type AnnouncementRequest={announcement:KillAnnouncement;started:(seconds:number)=>void;queuedAt:number};
type AnnouncementVoice={node:AudioBufferSourceNode;gain:GainNode;request:AnnouncementRequest};
const ANNOUNCEMENT_DURATION:Record<KillCue,number>={'first-blood':3.142,'double-kill':3.671,'triple-kill':1.6,'quadra-kill':2.646,'penta-kill':3.650,aced:2.793};
export type {InterfaceCue} from './interactionSound';

// Procedural match audio: layered noise/tone voices, 3D panned around the camera, with a shared room reverb and limiter.
export class SoulAudio {
  enabled=false;context:AudioContext|null=null;master!:GainNode;destination!:MediaStreamAudioDestinationNode;
  private bus!:GainNode;private roomInput?:ConvolverNode;private wet?:GainNode;private noise!:AudioBuffer;private last=new Map<string,number>();private voices:number[]=[];private court={width:28,height:15};
  private music!:GainNode;private buffers=new Map<string,AudioBuffer>();private loading=new Map<BgmCue,Promise<void>>();private resolved=new Map<BgmCue,string>();private levels=new Map<string,number>();private failures=new Map<BgmCue,string[]>();private source:Music|null=null;private saturation!:Float32Array<ArrayBuffer>;private musicError:string|null=null;private musicStarts=0;
  // During the live countdown matchTime is null. Preload without starting the recording.
  private wanted:MusicRequest|null=null;private paused=false;private closingSecond=0;
  private signalGain:GainNode|null=null;
  private resyncMatch=false;
  // Which cue already played its opening recording out, per match/screen, so the hand-off to the
  // looping track happens exactly once and survives speed changes, pause and re-renders.
  private handedOver:{cue:BgmCue;scope:string}|null=null;
  // A `once` cue (the MVP card) has already been heard for this scope; the crossfade owner never
  // restarts it, however often the caller re-renders.
  private playedOnce:{cue:BgmCue;scope:string}|null=null;
  private bgmVolume=.6;private rotorVoices=new Map<string,DroneVoice>();
  private announcementBus!:GainNode;private announcementBuffers=new Map<KillCue,AudioBuffer>();
  private announcementLoads=new Map<KillCue,Promise<boolean>>();private announcementQueue:AnnouncementRequest[]=[];
  private announcementVoice:AnnouncementVoice|null=null;private announcementStarts=0;private announcementEpoch=0;private announcementError:string|null=null;
  private matchBuffers=new Map<MatchCue,AudioBuffer>();private matchLoads=new Map<string,Promise<AudioBuffer>>();private matchError:string|null=null;
  private finishNode:AudioBufferSourceNode|null=null;
  // Interface feedback stays available while playback is paused, and follows the same sound switch.
  private interfaceContext:AudioContext|null=null;private interfaceGain:GainNode|null=null;
  private interfaceLast=new Map<InterfaceCue,number>();private interfaceCount=0;private interfaceCue:InterfaceCue|null=null;
  private menuEnabled=false;private menuCue:'guide'|'home'|'pick'|null=null;private effectsVolume=1;private stageGain!:GainNode;
  private fadingMenu=new Map<BgmCue,AudioBufferSourceNode>();
  private clips=new Map<InterfaceCue,AudioBuffer>();
  private activeClip:AudioBufferSourceNode|null=null;
  private pendingClip=0;
  setMenuEnabled(value:boolean){
    this.menuEnabled=value;
    if(!value){this.silenceInterface();this.stopMenuMusic();}
  }
  setEffectsVolume(value:number){
    if(!Number.isFinite(value))return;
    const v=this.effectsVolume=Math.max(0,Math.min(1,value));
    if(this.context&&this.bus){
      const t=this.context.currentTime;
      this.bus.gain.cancelScheduledValues(t);
      this.bus.gain.setValueAtTime(.58*v*(this.announcementVoice?.7:1),t);
      this.announcementBus.gain.setValueAtTime(.65*v,t);
      this.wet?.gain.setValueAtTime(.34*v,t);
      this.stageGain.gain.setValueAtTime(v,t);
    }
    if(!v)this.silenceInterface();
    else if(this.interfaceGain&&this.interfaceContext)this.interfaceGain.gain.setValueAtTime(.22*v,this.interfaceContext.currentTime);
  }
  silenceInterface(){
    this.pendingClip++;
    this.interfaceLast.clear();
    this.activeClip?.stop();
    this.activeClip=null;
    if(this.interfaceGain&&this.interfaceContext)this.interfaceGain.gain.setValueAtTime(0,this.interfaceContext.currentTime);
  }
  ui(cue:InterfaceCue){
    const allowed=()=>this.effectsVolume>0&&(this.menuEnabled||this.enabled)&&
      (typeof document==='undefined'||(!document.hidden&&document.hasFocus()&&navigator.userActivation?.hasBeenActive!==false));
    if(!allowed()||typeof AudioContext==='undefined')return;
    // Do not initialize the 3D mixer, load tracks or fetch recordings for a menu gesture.
    try{
      const c=this.interfaceContext??(this.interfaceContext=new AudioContext({latencyHint:'interactive'}));
      if(!this.interfaceGain){this.interfaceGain=c.createGain();this.interfaceGain.connect(c.destination);}
      const gap=cue==='step'||cue==='paw'?.24:cue==='click'||cue==='select'?.065:.105;
      if(c.currentTime-(this.interfaceLast.get(cue)??-1)<gap)return;
      this.interfaceLast.set(cue,c.currentTime);
      const request=++this.pendingClip;
      const play=()=>{
        if(request!==this.pendingClip||!allowed()||c.state!=='running')return;
        let buffer=this.clips.get(cue);
        if(!buffer){buffer=soundBuffer(c,cue);this.clips.set(cue,buffer);}
        const source=c.createBufferSource();
        source.buffer=buffer;
        const gain=c.createGain(),t=c.currentTime;
        this.interfaceGain!.gain.setValueAtTime(.22*this.effectsVolume,t);
        source.connect(gain).connect(this.interfaceGain!);
        const old=this.activeClip;
        if(old){
          const oldGain=this.clipGain!;
          oldGain.gain.setTargetAtTime(0,t,.002);
          old.stop(t+.012);
        }
        source.onended=()=>{source.disconnect();gain.disconnect();if(this.activeClip===source)this.activeClip=null;};
        source.start(t);this.activeClip=source;this.clipGain=gain;
        this.interfaceCount++;this.interfaceCue=cue;
      };
      if(c.state==='running')play();else void c.resume().then(play).catch(()=>{});
    }catch{/* An unavailable output device must not interrupt an input or a frame. */}
  }
  private clipGain:GainNode|null=null;
  setBgmVolume(value:number){
    if(!Number.isFinite(value))return;
    this.bgmVolume=Math.max(0,Math.min(1,value));
    if(this.context&&this.music){const t=this.context.currentTime;this.music.gain.cancelScheduledValues(t);this.music.gain.setTargetAtTime(.8*this.bgmVolume,t,.025);}
  }
  private limitedBus(c:AudioContext,threshold:number,knee:number,ratio:number){
    const limiter=c.createDynamicsCompressor();
    limiter.threshold.value=threshold;limiter.knee.value=knee;limiter.ratio.value=ratio;
    limiter.attack.value=.002;limiter.release.value=.2;limiter.connect(this.master);
    return limiter;
  }
  // The launcher only needs the leveled music bus. Build the room, effects and recording
  // destination on demand when a match or replay actually opens.
  private musicOutput(){
    if(!this.context){
      const c=this.context=new AudioContext({latencyHint:'interactive'});
      this.master=c.createGain();this.master.gain.value=.8;this.master.connect(c.destination);
      this.music=c.createGain();this.music.gain.value=.8*this.bgmVolume;
      this.music.connect(this.limitedBus(c,-3,0,20));
    }
    const t=this.context.currentTime;
    this.master.gain.cancelScheduledValues(t);this.master.gain.setTargetAtTime(.8,t,.025);
    return this.context;
  }
  async prepareMenu(){
    if(typeof AudioContext==='undefined')return;
    try{this.musicOutput();}catch{return;}
    await Promise.all([
      ...(this.bgmVolume?[this.loadTrack('home'),...(!webBuild?[this.loadTrack('pick')]:[])]:[]),
      ...Object.keys(KILL_CUES).map(cue=>this.loadAnnouncement(cue as KillCue)),
      ...Object.keys(MATCH_CUES).map(cue=>this.loadMatchCue(cue as MatchCue)),
    ]);
  }
  playMenuMusic(cue:'guide'|'home'|'pick'){
    if(!this.menuEnabled||(!this.bgmVolume&&!this.menuCue)||typeof AudioContext==='undefined')return;
    try{
      if(this.menuCue!==cue){
        this.musicOutput();
        this.menuCue=cue;
        this.bgm(cue,'launcher');
      }
      // An autoplay restriction can leave resume() pending until a trusted gesture.
      const c=this.context;
      if(c&&c.state!=='running')void c.resume().catch(()=>{});
    }catch{/* A missing audio device must not block the menu. */}
  }
  pauseMenuMusic(){
    if(this.menuCue&&this.context)void this.context.suspend().catch(()=>{});
  }
  stopMenuMusic(){
    if(!this.menuCue)return;
    const transfer=this.menuCue==='pick'&&this.enabled;
    this.menuCue=null;
    // Launch promotes the menu output to a full mixer before the scene is loaded.
    // Keep both a playing source and a pending decode alive across that boundary.
    if(transfer)return;
    this.wanted=null;
    this.fadeOut(.32);this.trimTracks();
  }
  recordingOutput(){
    if(!this.destination){
      this.destination=this.context!.createMediaStreamDestination();
      this.master.connect(this.destination);
    }
    return this.destination;
  }
  async enable(guide=false){
    if(this.menuCue==='home'||this.menuCue==='guide'&&!guide)this.stopMenuMusic();
    const c=this.musicOutput();
    if(!touch&&!guide&&!this.destination)this.recordingOutput();
    if(!this.bus){
      const limiter=this.limitedBus(c,-9,8,6);
      this.bus=c.createGain();this.bus.gain.value=.58*this.effectsVolume;this.bus.connect(limiter);
      this.stageGain=c.createGain();this.stageGain.gain.value=this.effectsVolume;this.stageGain.connect(this.master);
      // On WebView the long stereo room tail starts extra convolution
      // threads. Keep spatial panning and the limiter on the direct path.
      if(!touch){
        // Volume belongs on the return so mute also cuts a tail already in the room.
        this.roomInput=c.createConvolver();this.roomInput.buffer=this.room(c,1.25);
        this.wet=c.createGain();this.wet.gain.value=.34*this.effectsVolume;
        this.roomInput.connect(this.wet).connect(limiter);
      }
      this.noise=c.createBuffer(1,c.sampleRate*2,c.sampleRate);const data=this.noise.getChannelData(0);for(let i=0;i<data.length;i++)data[i]=Math.random()*2-1;
      // Leave headroom when speech is added over a full-volume, unchanged BGM.
      this.announcementBus=c.createGain();this.announcementBus.gain.value=.65*this.effectsVolume;this.announcementBus.connect(limiter);
      this.saturation=new Float32Array(2048);for(let i=0;i<this.saturation.length;i++){const x=i/(this.saturation.length-1)*2-1;this.saturation[i]=Math.tanh(x*1.45)/Math.tanh(1.45);}
    }
    this.enabled=true;
    if(this.paused)await c.suspend();else await c.resume();
    if(guide)return;
    const cue=this.wanted?.cue;if(cue)await this.loadTrack(cue);
    this.prepareTransition();this.sync();
    for(const cue of Object.keys(KILL_CUES) as KillCue[])void this.loadAnnouncement(cue);
    for(const cue of Object.keys(MATCH_CUES) as MatchCue[])void this.loadMatchCue(cue);
    this.syncAnnouncements();
  }
  disable(){this.setMenuEnabled(false);this.disableMatch();}
  disableMatch(){
    this.stopCountdownVoice();
    this.enabled=false;this.fadeOut(.08);this.stopDrones();this.cancelAnnouncements();this.cancelFinish();
    if(this.context){const t=this.context.currentTime;this.master.gain.cancelScheduledValues(t);this.master.gain.setTargetAtTime(.0001,t,.025);}
  }
  setPaused(paused:boolean){
    if(paused===this.paused)return;this.paused=paused;
    if(!this.context||!this.enabled)return;
    if(paused)void this.context.suspend();else void this.context.resume().then(()=>{this.sync();this.syncAnnouncements();});
  }
  stopMusic(scope:string){
    if(this.wanted?.scope===scope)this.bgm(null);
  }
  bgm(cue:BgmCue|null,scope='default',remaining=5,rate=1,matchTime?:number|null){
    // The old track keeps playing until the new file is decoded: `sync` then crossfades the two, so
    // a slow decode never leaves a silent gap and every cue change is gradual.
    if(cue===null){this.wanted=null;this.fadeOut(this.source?.cue==='match' ? .08 : MUSIC_CROSSFADE);this.trimTracks();return;}
    const changed=this.wanted?.cue!==cue||this.wanted?.scope!==scope;
    // Only the selection screen can hand its running clock to a new match.
    if(cue==='pick'&&this.source?.cue==='pick'&&this.source.scope==='launcher')this.source.scope=scope;
    if(changed){this.closingSecond=0;this.resyncMatch=false;}
    else if(cue==='match'&&this.wanted?.rate!==1&&rate===1)this.resyncMatch=true;
    if(changed||cue==='countdown'||matchTime!==undefined)this.wanted={cue,scope,remaining,rate,matchTime,at:this.context?.currentTime??0};
    if(cue==='match'&&matchTime===null)this.fadeOut(.2);
    if(this.enabled||this.menuCue){void this.loadTrack(cue);if(changed)this.prepareTransition();this.sync();}
  }
  get musicPlaying(){return !!this.source;}
  get diagnostics(){return {state:this.context?.state??'none',cue:this.source?.cue??null,wanted:this.wanted?.cue??null,
    track:this.source?MUSIC[this.source.cue].url:null,file:this.source?this.resolved.get(this.source.cue)??null:null,
    failed:this.source?this.failures.get(this.source.cue)??[]:[],
    scope:this.source?.scope??null,startOffset:this.source?.offset??null,
    position:this.source&&this.context?Math.round(this.position(this.source)*100)/100:null,starts:this.musicStarts,error:this.musicError,bgmVolume:this.bgmVolume,drones:this.rotorVoices.size,effectsVolume:this.effectsVolume,interfaceSounds:this.interfaceCount,interfaceCue:this.interfaceCue,
    announcer:{cue:this.announcementVoice?.request.announcement.cue??null,starts:this.announcementStarts,queued:this.announcementQueue.map(r=>r.announcement.cue),loaded:this.announcementBuffers.size,error:this.announcementError},match:{loaded:this.matchBuffers.size,expected:Object.keys(MATCH_CUES).length,error:this.matchError}};}
  announce(announcement:KillAnnouncement,started:(seconds:number)=>void){
    if(this.paused)return;
    if(!this.enabled||!this.context||this.context.state!=='running'){started(Math.max(3.4,ANNOUNCEMENT_DURATION[announcement.cue]+.2));return;}
    // Keep the current voice intact. Pending multi-kills upgrade to the newest
    // count for that robot; an ACE remains separate and follows the PENTA.
    if(KILL_CUES[announcement.cue].rank>=2&&KILL_CUES[announcement.cue].rank<=5)
      this.announcementQueue=this.announcementQueue.filter(r=>r.announcement.killer!==announcement.killer||KILL_CUES[r.announcement.cue].rank<2||KILL_CUES[r.announcement.cue].rank>5);
    this.announcementQueue.push({announcement,started,queuedAt:this.context.currentTime});
    if(this.announcementQueue.length>4){const rank=Math.min(...this.announcementQueue.map(r=>KILL_CUES[r.announcement.cue].rank));this.announcementQueue.splice(this.announcementQueue.findIndex(r=>KILL_CUES[r.announcement.cue].rank===rank),1);}
    this.syncAnnouncements();
  }
  cancelAnnouncements(){
    this.announcementEpoch++;this.announcementQueue=[];
    const voice=this.announcementVoice;this.announcementVoice=null;
    if(voice&&this.context){voice.gain.gain.cancelScheduledValues(this.context.currentTime);voice.gain.gain.setValueAtTime(.0001,this.context.currentTime);voice.node.stop(this.context.currentTime);}
    this.updateEffectsMix();
  }
  private updateEffectsMix(){
    if(!this.context||!this.bus)return;const t=this.context.currentTime,duck=!!this.announcementVoice;
    this.bus.gain.cancelScheduledValues(t);this.bus.gain.setTargetAtTime(.58*this.effectsVolume*(duck?.7:1),t,.08);
  }
  private loadAnnouncement(cue:KillCue):Promise<boolean>{
    if(this.announcementBuffers.has(cue))return Promise.resolve(true);
    const pending=this.announcementLoads.get(cue);if(pending)return pending;if(!this.context)return Promise.resolve(false);
    const load=fetch(gameUrl(KILL_CUES[cue].url)).then(r=>{if(!r.ok)throw new Error(`Announcer unavailable: ${cue}`);return r.arrayBuffer();})
      .then(data=>this.context!.decodeAudioData(data)).then(buffer=>{this.announcementBuffers.set(cue,buffer);return true;})
      .catch(error=>{this.announcementError=String(error.message||error);this.announcementLoads.delete(cue);return false;});
    this.announcementLoads.set(cue,load);return load;
  }
  // Clips are decoded as soon as the audio context exists: a match starts seconds after the
  // page loads, and a first kill that beat the decoder would otherwise fall back to synthesis.
  private loadMatchCue(cue:MatchCue):Promise<boolean>{
    if(this.matchBuffers.has(cue))return Promise.resolve(true);
    if(!this.context)return Promise.resolve(false);
    // Both buildings use the same impact. Decode once, keep separate timing and follow-ups.
    const url=MATCH_CUES[cue].url;
    let load=this.matchLoads.get(url);
    if(!load){
      load=fetch(gameUrl(url)).then(r=>{if(!r.ok)throw new Error(`Match clip unavailable: ${cue}`);return r.arrayBuffer();})
        .then(data=>this.context!.decodeAudioData(data));
      this.matchLoads.set(url,load);
    }
    return load.then(buffer=>{this.matchBuffers.set(cue,buffer);return true;})
      .catch(error=>{this.matchError=String(error.message||error);this.matchLoads.delete(url);return false;});
  }
  private playSample(e:MatchEvent,cue:MatchCue,after=0):boolean{
    const buffer=this.matchBuffers.get(cue),c=this.context;if(!buffer||!c)return false;
    const def=MATCH_CUES[cue],t=c.currentTime+.005+after;
    // The recording replaces the synthesised voice for this event, and takes its throttle slot too, so a
    // burst of kills cannot stack clips on top of one another. The sentinel is -Infinity, not -1: the
    // context clock starts near zero, so "never played" must compare as infinitely long ago or the
    // first cue (the end sting, an air-support call) is swallowed for the first few seconds of the page.
    if(t-(this.last.get('clip:'+cue)??-Infinity)<def.gap)return true;
    this.last.set('clip:'+cue,t);
    // The voice has to outlive the recording: `life` is only the disconnect timer, and a clip longer
    // than it — a kill sting, the end cue — would be cut off mid-phrase.
    // `trim.offset` starts the clip past a silent lead-in; `play` is how much of what is left is used
    // before the fade, and the fade is what keeps the cue from being cut off mid-phrase.
    const trim=def.trim,offset=trim?.offset??0,left=Math.max(0,buffer.duration-offset);
    const span=trim?Math.min(left,trim.play):left;
    const finish=cue==='game-finish';
    const out=this.voice(e,def.gain,def.send,finish?null:span+after+(trim?.fade??0)),node=c.createBufferSource();
    node.buffer=buffer;node.connect(out);
    node.onended=()=>{
      node.disconnect();
      if(finish)out.disconnect();
      if(this.finishNode===node)this.finishNode=null;
    };
    // Start first, schedule the stop second: `stop()` on a source that has not been started throws
    // InvalidStateError, and this runs inside the snapshot handler — one trimmed cue (the end sting,
    // the base plates) was enough to abort the whole update, so the match finished with no ceremony.
    node.start(t,offset);
    if(finish)this.finishNode=node;
    if(trim&&span<left){
      out.gain.setValueAtTime(def.gain,t+span);
      out.gain.exponentialRampToValueAtTime(.0001,t+span+trim.fade);
      node.stop(t+span+trim.fade);
    }
    // A cue may hand over to a follow-up (the end sting after the base explosion) once its own moment
    // has landed, instead of stacking both recordings on the same instant.
    if(def.then)this.playSample(e,def.then.cue,after+def.then.after);
    return true;
  }
  // Match the short and sustained signals in the master on the start clock's effects bus.
  private refereeSignal(long:boolean){
    const c=this.context!;
    this.signalGain?.disconnect();
    const out=this.signalGain=c.createGain(),t=c.currentTime+.005;
    out.connect(this.stageGain);
    const hold=long ? .9 : .12,span=hold+(long ? .32 : .24);
    out.gain.setValueAtTime(.0001,t);
    out.gain.exponentialRampToValueAtTime(.48,t+.006);
    out.gain.setValueAtTime(.48,t+hold);
    out.gain.exponentialRampToValueAtTime(.0001,t+span);
    for(const [multiple,level] of [[1,1],[3,.28],[5,.1]]){
      const osc=c.createOscillator(),partial=c.createGain();
      osc.type='sine';osc.frequency.value=(long?786:393)*multiple;
      partial.gain.value=level;osc.connect(partial).connect(out);
      osc.onended=()=>{osc.disconnect();partial.disconnect();};
      osc.start(t);osc.stop(t+span);
    }
  }
  cancelFinish(){
    this.signalGain?.disconnect();this.signalGain=null;
    const node=this.finishNode;
    this.finishNode=null;
    if(node)node.stop();
    this.last.delete('clip:game-finish');
    this.last.delete('clip:base-destroyed');
  }
  // A terminal snapshot may arrive without its event after a reconnect. The
  // ceremony owns the one live finish, including the delay after a base loss.
  victory(frame:Frame,done:()=>void){
    this.cancelAnnouncements();
    this.cancelFinish();
    let active=true;
    const complete=()=>{if(active){active=false;done();}};
    // Keep the original silent animation length when there is no playable clip.
    const fallback=window.setTimeout(complete,6200);
    const start=()=>{
      if(!active||!this.enabled||!this.effectsVolume||this.context?.state!=='running')return;
      try{
        if(frame.reason==='timeout')this.refereeSignal(true);
        const event:MatchEvent={type:'finish',tick:frame.tick,reason:frame.reason??undefined,winner:frame.winner};
        if(frame.reason==='base_destroyed'&&!this.matchBuffers.has('base-destroyed')&&this.matchBuffers.has('game-finish')){
          this.playSample(event,'game-finish');
        }else this.play(event);
        const node=this.finishNode;
        if(!node)return;
        node.addEventListener('ended',complete,{once:true});
        window.clearTimeout(fallback);
      }catch{/* A failed audio device must not strand the player on the badge. */}
    };
    if(this.enabled&&this.context&&this.effectsVolume){
      this.setPaused(false);
      const clips:MatchCue[]=frame.reason==='base_destroyed'?['base-destroyed','game-finish']:['game-finish'];
      const resume=this.context.state==='running'?Promise.resolve():this.context.resume();
      void Promise.all([resume,...clips.map(cue=>this.loadMatchCue(cue))]).then(start).catch(()=>{});
    }
    return ()=>{active=false;window.clearTimeout(fallback);this.cancelFinish();};
  }
  private syncAnnouncements(){const c=this.context;if(!this.enabled||!c||this.paused||c.state!=='running'||this.announcementVoice)return;
    // Use the HUD's four-second queue limit. A wipe has a second slot
    // following the three-second kill animation.
    this.announcementQueue=this.announcementQueue.filter(r=>c.currentTime-r.queuedAt<=(r.announcement.cue==='aced'?7:4));
    const request=this.announcementQueue[0];if(!request)return;
    const buffer=this.announcementBuffers.get(request.announcement.cue);
    if(!buffer){const epoch=this.announcementEpoch;void this.loadAnnouncement(request.announcement.cue).then(ok=>{
      if(epoch!==this.announcementEpoch||this.announcementQueue[0]!==request)return;
      if(!ok){this.announcementQueue.shift();if(!this.paused)request.started(Math.max(3.4,ANNOUNCEMENT_DURATION[request.announcement.cue]+.2));}
      this.syncAnnouncements();
    });return;}
    this.announcementQueue.shift();const node=c.createBufferSource(),gain=c.createGain();node.buffer=buffer;gain.gain.value=KILL_CUES[request.announcement.cue].gain;
    node.connect(gain).connect(this.announcementBus);const voice={node,gain,request};this.announcementVoice=voice;this.announcementStarts++;this.updateEffectsMix();
    node.onended=()=>{node.disconnect();gain.disconnect();if(this.announcementVoice!==voice)return;this.announcementVoice=null;this.updateEffectsMix();this.syncAnnouncements();};
    node.start(c.currentTime);request.started(Math.max(3.4,buffer.duration+.2));
  }
  // A decoded buffer is cached per file (several cues can share one soundtrack) but the *choice* of
  // file is cached per cue: `results` and `pick` both fall back to `home.mp3`, and a shared key
  // would let the first one's fallback answer for the second and hide its own uploaded track.
  // A decoded match can exceed 150 MB. Keep the active track, and only prepare
  // the real next transition. Replays use their own cue and never need live BGM.
  private nextTrack(cue:BgmCue){
    // Only the solo launcher goes straight from home to selection. Warm the
    // configured pick track on its existing output, without starting a source.
    if(!webBuild&&cue==='home'&&this.menuCue==='home')return 'pick';
    // Don't compete with the selection track for bandwidth or allocate a match buffer until launch.
    if(cue==='pick'&&!this.enabled)return;
    if(cue==='pick'||cue==='self_check_free'||cue==='countdown'||cue==='setup')return 'match';
    return MUSIC[cue].then;
  }
  private prepareTransition(){
    const cue=this.wanted?.cue,next=cue&&this.nextTrack(cue);
    if(next)void this.loadTrack(next);
    this.trimTracks();
  }
  private keepTrack(cue:BgmCue){
    const want=this.wanted?.cue;
    // Back and re-entry should swap the same two decoded menu buffers.
    // A direct entry into selection does not request home. Launch frees it.
    if(want==='guide'&&(cue==='home'||cue==='pick'))return true;
    if(cue==='home'&&want==='pick'&&this.menuCue==='pick'&&!this.enabled)return true;
    return cue===want||cue===this.source?.cue||(!!want&&cue===this.nextTrack(want));
  }
  private trimTracks(){
    for(const cue of this.resolved.keys())if(!this.keepTrack(cue))this.resolved.delete(cue);
    // Distinct cues can intentionally use the very same fallback recording.
    for(const file of this.buffers.keys()){
      let active=false;
      for(const url of this.resolved.values())if(file===url){active=true;break;}
      if(!active){this.buffers.delete(file);this.levels.delete(file);}
    }
  }
  private loadTrack(cue:BgmCue):Promise<void>{
    const chosen=this.resolved.get(cue);
    if(chosen&&this.buffers.has(chosen))return Promise.resolve();
    const pending=this.loading.get(cue);if(pending)return pending;
    if(!this.context)return Promise.resolve();
    const url=MUSIC[cue].url;
    // A cue may name a file that is not shipped (`highlight.m4a`, `<cue>-theme.*`): try it, then fall
    // back to what the repository does ship, and remember the winner for this cue.
    const fetchTrack=(source:string)=>fetch(gameUrl(source)).then(r=>{if(!r.ok)throw new Error(`Music unavailable: ${cue}`);return r.arrayBuffer();}).then(data=>this.context!.decodeAudioData(data));
    const listed=(value:string|string[]|undefined)=>Array.isArray(value)?value:value?[value]:[];
    // Walk the chain in order: an uploaded track, then the shipped one, then a format this browser
    // can actually decode. `used` remembers which file won and `failures` why the others did not, so
    // a track that silently falls back can be explained in the diagnostics panel.
    let used=url;
    this.failures.delete(cue);
    const attempt=(sources:string[]):Promise<AudioBuffer>=>{
      const [next,...rest]=sources;
      if(!next)return Promise.reject(new Error(`Music unavailable: ${cue}`));
      return fetchTrack(next).then(track=>{used=next;return track;}).catch(e=>{
        const list=this.failures.get(cue)??[];list.push(`${next} → ${String((e as Error)?.message||e).slice(0,90)}`);this.failures.set(cue,list);
        return attempt(rest);
      });
    };
    const load=attempt([...(webBuild?[]:listed(MUSIC[cue].override)),url,...listed(MUSIC[cue].fallback)])
      .then(track=>{
        if(!this.keepTrack(cue))return;
        this.buffers.set(used,track);
        const level=trackLevel(track);if(level!==null)this.levels.set(used,level);
        this.resolved.set(cue,used);this.musicError=null;this.sync();
      })
      .catch(e=>{
        if(!this.keepTrack(cue))return;
        this.musicError=String(e.message||e);
        if(this.wanted?.cue===cue)this.fadeOut(MUSIC_CROSSFADE);
      })
      .finally(()=>{this.loading.delete(cue);this.trimTracks();});
    this.loading.set(cue,load);return load;
  }
  private position(m:Music){
    const p=m.offset+(this.context!.currentTime-m.startedAt)*m.rate;
    if(!m.loop)return Math.min(p,m.duration);
    return loopPosition(p,m.node.loopStart,m.node.loopEnd);
  }
  // The track a cue is currently scoring with. A cue with a hand-off target (`match` → the repository
  // sting) plays its own recording **once**, and from its end the target takes over on loop; a machine
  // that has no installed recording at all falls straight through to the target instead of going quiet.
  private scoring(want:MusicRequest):BgmCue{
    const then=MUSIC[want.cue].then;
    if(!then)return want.cue;
    const handedOver=this.handedOver?.cue===want.cue&&this.handedOver.scope===want.scope;
    const missing=!this.resolved.has(want.cue)&&!this.loading.has(want.cue);
    return handedOver||missing?then:want.cue;
  }
  private sync(){
    const want=this.wanted;if((!this.enabled&&!this.menuCue)||!this.context||!want||this.paused)return;
    const cue=this.scoring(want);
    if(cue==='match'&&want.matchTime===null)return;
    if(cue==='match'&&want.matchTime!=null&&this.enabled){
      const second=want.remaining>0&&want.remaining<=5?Math.ceil(want.remaining):0;
      if(second&&(!this.closingSecond||second<this.closingSecond)){
        this.closingSecond=second;
        this.refereeSignal(false);
      }
    }
    if(MUSIC[cue].once&&this.playedOnce?.cue===cue&&this.playedOnce.scope===want.scope)return;
    const chosen=this.resolved.get(cue);
    const buffer=chosen?this.buffers.get(chosen):undefined;if(!buffer)return;
    const countdown=cue==='countdown',rate=countdown?Math.max(.5,Math.min(8,want.rate)):1;
    const body=cue==='match'&&chosen===MUSIC.match.url&&buffer.duration>=MATCH_BODY.loopEnd;
    const loopStart=body?MATCH_BODY.loopStart:0,loopEnd=body?MATCH_BODY.loopEnd:buffer.duration;
    const elapsed=this.context.currentTime-want.at;
    const target=countdown?Math.max(0,Math.min(buffer.duration-.001,5-Math.max(0,want.remaining-elapsed*rate))):
      body?loopPosition(MATCH_BODY.start+(want.matchTime??0)+elapsed,loopStart,loopEnd):0;
    const s=this.source,same=!!s&&s.cue===cue&&s.scope===want.scope;
    const resync=this.resyncMatch&&want.rate===1;
    this.resyncMatch=false;
    if(same){
      const drift=Math.abs(this.position(s)-target);
      // Keep the music at normal pitch through fast-forward. Resync once on return to 1×.
      const seek=body&&resync&&want.matchTime!=null&&Math.min(drift,Math.abs(drift-(loopEnd-loopStart)))>1.5;
      if(!seek&&(!countdown||drift<.35&&s.rate===rate))return;
    }
    // A cue change crossfades both recordings over the same window; seeking inside one countdown
    // uses a shorter fade so the pips stay in step with the referee clock.
    const fade=same?MUSIC_SEEK_FADE:MUSIC_CROSSFADE;
    if(s)this.retire(s,fade);
    const c=this.context,node=c.createBufferSource(),gain=c.createGain();node.buffer=buffer;
    // A hand-off cue runs to its end once, so the loop that follows is the other recording.
    node.loop=MUSIC[cue].loop&&!MUSIC[cue].then;
    if(node.loop){node.loopStart=loopStart;node.loopEnd=loopEnd;}
    node.playbackRate.value=rate;
    const t=c.currentTime,level=Math.max(.0001,this.cueGain(cue));
    gain.gain.setValueAtTime(.0001,t);
    if(this.menuCue||cue==='pick')gain.gain.setTargetAtTime(level,t,.055);
    else gain.gain.exponentialRampToValueAtTime(level,t+fade);
    node.connect(gain).connect(this.music);
    // A quick return can beat the previous menu source's fade-out.
    this.fadingMenu.get(cue)?.disconnect();this.fadingMenu.delete(cue);
    node.start(t,target);
    if(MUSIC[cue].once)this.playedOnce={cue,scope:want.scope};
    const current:Music={node,gain,offset:target,startedAt:t,cue,scope:want.scope,rate,duration:buffer.duration,loop:node.loop};this.source=current;this.musicStarts++;this.trimTracks();
    node.onended=()=>{node.disconnect();gain.disconnect();if(this.fadingMenu.get(cue)===node)this.fadingMenu.delete(cue);if(this.source!==current)return;
      this.source=null;
      if(!MUSIC[cue].then)return;
      this.handedOver={cue,scope:want.scope};
      this.sync();
    };
  }
  // The playback gain for a cue: its shared trim scaled so the decoded recording lands on the same
  // measured loudness as every other cue. Without a measurement (an older browser, a test stub) the
  // trim alone is used, which keeps the same relative levels including the MVP boost.
  private cueGain(cue:BgmCue){
    const trim=MUSIC[cue].gain,file=this.resolved.get(cue),level=file?this.levels.get(file):undefined;
    if(level===undefined)return trim;
    // The ceiling is +40 dB because real soundtracks here are mastered far below the target
    // (mvp-theme is about -36 dBFS gated RMS); a four-times ceiling left them inaudible. Clamp only
    // the measurement, so the shared trim stays exactly the same for every cue.
    const scale=Math.max(.05,Math.min(100,10**((MUSIC_TARGET_DB-level)/20)));
    return Math.max(.0001,trim*scale);
  }
  private retire(source:Music,seconds:number){
    if(this.source===source)this.source=null;
    if(!this.context)return;
    const t=this.context.currentTime,gain=source.gain.gain;
    if(this.context.state!=='running'){source.node.stop(t);source.node.disconnect();return;}
    if(source.cue==='pick'||source.cue==='home'||source.cue==='guide')this.fadingMenu.set(source.cue,source.node);
    gain.cancelScheduledValues(t);gain.setValueAtTime(Math.max(.0001,gain.value),t);
    gain.exponentialRampToValueAtTime(.0001,t+seconds);
    try{source.node.stop(t+seconds+.02);}catch{}
  }
  private fadeOut(seconds:number){const s=this.source;if(s)this.retire(s,seconds);}
  dispose(){this.setMenuEnabled(false);this.clips.clear();this.enabled=false;this.wanted=null;this.fadeOut(.02);this.fadingMenu.clear();this.trimTracks();this.stopDrones();this.cancelAnnouncements();this.cancelFinish();void this.context?.close();void this.interfaceContext?.close();}
  // Persistent rotor voices follow the flight state, rather than triggering every frame.
  drones(frame:Frame|null){
    if(!frame||frame.status!=='running'){this.stopDrones();return;}
    if(!this.enabled||!this.context||this.paused||this.context.state!=='running')return;
    this.court=frame.court;const c=this.context,t=c.currentTime;
    // In 2027 the aerial robot is a stationary hangar. Each deployed body
    // has its own position, velocity and motor load. Keep legacy aircraft intact.
    const flying:(Robot|Drone)[]=[];
    for(const r of frame.robots){
      if(r.role!=='aerial')continue;
      if(r.drones){
        for(const drone of r.drones)if(drone.state==='flying')flying.push(drone);
      }else if(r.powered!==false&&(r.support_active||r.z>.25)&&r.grounded!==true)flying.push(r);
    }
    const active=new Set(flying.map(r=>r.id));
    for(const id of this.rotorVoices.keys())if(!active.has(id))this.stopDrone(id);
    for(const r of flying){
      let voice=this.rotorVoices.get(r.id);
      if(!voice){
        const gain=c.createGain(),panner=c.createPanner();gain.gain.value=0;
        panner.panningModel='equalpower';panner.distanceModel='inverse';panner.refDistance=5;panner.rolloffFactor=1;panner.maxDistance=60;gain.connect(panner).connect(this.bus);
        const noise=c.createBufferSource(),filter=c.createBiquadFilter(),wind=c.createGain();noise.buffer=this.noise;noise.loop=true;filter.type='bandpass';filter.frequency.value=650;filter.Q.value=.55;wind.gain.value=.17;noise.connect(filter).connect(wind).connect(gain);noise.start(t);
        const oscillators:OscillatorNode[]=[],nodes:AudioNode[]=[filter,wind];
        for(const [i,level] of [.35,.11,.045].entries()){const motor=c.createOscillator(),partial=c.createGain();motor.type=i===0?'triangle':'sine';partial.gain.value=level;motor.connect(partial).connect(gain);motor.frequency.value=115*(i+1);motor.start(t);oscillators.push(motor);nodes.push(partial);}
        voice={gain,panner,noise,oscillators,nodes};this.rotorVoices.set(r.id,voice);
      }
      const power='role' in r?r.motor_power_w:r.power_w;
      const load=Math.min(1,Math.max(.15,(power??400)/900)),speed=Math.hypot(r.vx,r.vy,r.vz);
      voice.gain.gain.setTargetAtTime((.18+load*.12)/Math.sqrt(Math.max(1,flying.length)),t,.18);
      voice.oscillators.forEach((o,i)=>o.frequency.setTargetAtTime((100+load*50+Math.min(speed,4)*7)*(i+1)+(i%2?1.7:0),t,.12));
      voice.panner.positionX.value=r.x-frame.court.width/2;voice.panner.positionY.value=r.z;voice.panner.positionZ.value=r.y-frame.court.height/2;
    }
  }
  private stopDrone(id:string){
    const voice=this.rotorVoices.get(id);if(!voice||!this.context)return;this.rotorVoices.delete(id);
    const t=this.context.currentTime;voice.gain.gain.cancelScheduledValues(t);voice.gain.gain.setTargetAtTime(0,t,.09);
    const sources=[voice.noise,...voice.oscillators];sources.forEach(o=>o.stop(t+.35));
    voice.noise.onended=()=>{sources.forEach(o=>o.disconnect());voice.nodes.forEach(n=>n.disconnect());voice.gain.disconnect();voice.panner.disconnect();};
  }
  private stopDrones(){for(const id of this.rotorVoices.keys())this.stopDrone(id);}
  // Each referee tick selects one spoken digit, including when joining mid-countdown.
  private countdownVoice:AudioBufferSourceNode|null=null;
  private stopCountdownVoice(){
    this.countdownVoice?.stop();
    this.countdownVoice=null;
  }
  countdown(n:number){
    if(!this.enabled||!this.context||this.paused||this.context.state!=='running')return;const c=this.context,t=c.currentTime+.005,o=c.createGain();o.gain.value=.5;o.connect(this.stageGain);window.setTimeout(()=>o.disconnect(),2500);
    this.stopCountdownVoice();
    const cue=n===0?'match-start':'start-countdown';
    const buffer=this.matchBuffers.get(cue);
    if(buffer&&n>=0&&n<=5){
      const voice=this.countdownVoice=c.createBufferSource(),level=c.createGain();
      voice.buffer=buffer;
      level.gain.value=MATCH_CUES[cue].gain;
      voice.connect(level).connect(this.stageGain);
      voice.onended=()=>{
        if(this.countdownVoice===voice)this.countdownVoice=null;
        voice.disconnect();level.disconnect();
      };
      if(n===0)voice.start(t);else voice.start(t,5-n,1);
      o.gain.value=n===0?.06:.2;
    }
    if(n>0){this.tone(o,t,'sine',n<=3?1320:880,n<=3?1320:880,.16,.5,.004);this.tone(o,t,'triangle',n<=3?2640:1760,n<=3?2640:1760,.08,.12,.002);}
    else{for(const f of [523.25,659.25,783.99,1046.5])this.tone(o,t,'sawtooth',f,f,.9,.07,.02);this.tone(o,t,'sine',130,65,.7,.6,.004);this.hiss(o,t,'bandpass',2600,5200,.5,.18,1,.01);}
  }
  // Lineup intro cuts: a swell and boom for the opening, a whoosh and hit for each team card and robot shot.
  sting(kind:'open'|'team'|'robot'|'faceoff'){
    if(!this.enabled||!this.context||this.paused||this.context.state!=='running')return;const c=this.context,t=c.currentTime+.005,o=c.createGain();o.gain.value=.42;o.connect(this.stageGain);window.setTimeout(()=>o.disconnect(),3500);
    if(kind==='robot'){this.hiss(o,t,'bandpass',1400,6200,.28,.22,1.4,.04);this.tone(o,t+.16,'square',1900,1250,.05,.07,.002);this.tone(o,t+.16,'sine',96,52,.3,.5,.004);return;}
    if(kind==='team'){this.hiss(o,t,'bandpass',260,3600,.5,.3,1.1,.18);this.tone(o,t+.38,'sine',120,46,.7,.75,.004);this.tone(o,t+.38,'sawtooth',220,180,.35,.07,.01);this.hiss(o,t+.38,'lowpass',900,140,.5,.25);return;}
    this.hiss(o,t,'bandpass',300,5200,kind==='open'?1.1:.6,.26,1,kind==='open'?.9:.4);const hit=t+(kind==='open'?.95:.45);
    this.tone(o,hit,'sine',78,36,1.4,.9,.004);this.hiss(o,hit,'lowpass',1200,120,.9,.35);
    for(const f of kind==='open'?[146.83,220,293.66,440]:[164.81,246.94,329.63,493.88])this.tone(o,hit,'sawtooth',f,f,1.2,.05,.02);
  }
  listen(p:Vec,forward:Vec,up:Vec,court?:{width:number;height:number}){
    if(!this.context)return;if(court)this.court=court;const l=this.context.listener;
    if(l.positionX){l.positionX.value=p.x;l.positionY.value=p.y;l.positionZ.value=p.z;l.forwardX.value=forward.x;l.forwardY.value=forward.y;l.forwardZ.value=forward.z;l.upX.value=up.x;l.upY.value=up.y;l.upZ.value=up.z;}
    else{l.setPosition(p.x,p.y,p.z);l.setOrientation(forward.x,forward.y,forward.z,up.x,up.y,up.z);}
  }
  play(e:MatchEvent,frame?:Frame){
    if(e.type==='finish'&&e.reason==='stopped')return;
    if(!this.enabled||!this.context||this.paused||this.context.state!=='running')return;const c=this.context,t=c.currentTime+.005,v=1+(Math.random()-.5)*.1;
    this.voices=this.voices.filter(end=>end>c.currentTime);if(this.voices.length>40&&!IMPORTANT.has(e.type))return;
    const heavyHit=(e.damage??0)>=60,key=e.type==='shot'&&(e.role==='hero'||e.role==='heavy')?'shot-hero':e.type==='hit'&&heavyHit?'hit-heavy':e.type,gap=THROTTLE[key];
    if(gap!==undefined){if(t-(this.last.get(key)??-Infinity)<gap)return;this.last.set(key,t);}
    const cue=matchCueOf(e);
    if(cue&&this.playSample(e,cue)){
      // Legacy games gate protection on outpost HP. 2027 sends the actual
      // loss of control separately, including changes with no explosion.
      if(cue==='outpost-destroyed'&&frameSeason(frame)==='2026')this.playSample(e,'base-shield-off',.9);
      return;
    }
    if(e.type==='shot'&&(e.role==='hero'||e.role==='heavy')){
      const o=this.voice(e,1,.22,.5);
      this.hiss(o,t,'highpass',2400,2400,.009,.18,.7);this.tone(o,t,'sine',125*v,40,.3,.9,.002);this.hiss(o,t,'lowpass',1600,240,.22,.6,.7);
      this.tone(o,t+.035,'square',240*v,170,.035,.05);this.hiss(o,t+.03,'bandpass',900,600,.08,.12,2);
    }else if(e.type==='shot'){
      const o=this.voice(e,.7,.08,.18),k=e.role==='aerial'?v*1.15:v;
      this.hiss(o,t,'highpass',2600,2600,.007,.13,.7);this.hiss(o,t,'bandpass',1050*k,520,.085,.32,.8);this.tone(o,t,'sine',174*k,73,.11,.43);this.tone(o,t,'triangle',347*k,218,.055,.08);
    }else if(e.type==='hit'){
      const o=this.thickVoice(e,heavyHit?.94:.78,heavyHit?.23:.13,heavyHit?.65:.38);
      this.hiss(o,t,'bandpass',1700*v,1100,.012,heavyHit?.16:.10,.8);
      if(heavyHit){
        this.bell(o,t,[[142*v,.60,.48],[239*v,.32,.34],[397*v,.18,.26],[673*v,.06,.16]],.84);
        this.tone(o,t,'sine',88*v,43,.34,.65,.003);this.hiss(o,t,'lowpass',1050,220,.27,.46,.7);
        this.tone(o,t+.009,'triangle',178*v,94,.18,.22,.004);
      }else{
        this.bell(o,t,[[187*v,.52,.25],[317*v,.30,.19],[529*v,.14,.13],[881*v,.035,.09]],.79);
        this.tone(o,t,'sine',130*v,66,.15,.43,.002);this.hiss(o,t,'lowpass',850,280,.13,.34,.7);
      }
    }else if(e.type==='base_hit'||e.type==='outpost_hit'){
      const heavy=(e.damage??0)>=100,o=this.thickVoice(e,e.type==='base_hit'?.95:.82,.28,1.05);
      this.bell(o,t,[[79*v,.53,.72],[133*v,.39,.58],[223*v,.26,.42],[371*v,.12,.30],[619*v,.045,.18]],heavy?.91:.67);
      this.hiss(o,t,'bandpass',1050,620,.034,.21,.7);this.hiss(o,t,'lowpass',670,145,.23,.30,.7);
      this.tone(o,t,'sine',heavy?72:105,heavy?35:56,.36,heavy?.58:.35,.003);
      if(e.weakspot)this.bell(o,t+.012,[[465*v,.09,.22],[782*v,.04,.15]],.6);
    }else if(e.type==='impact'){
      const o=this.thickVoice(e,.50,.07,.28);
      this.hiss(o,t,'bandpass',850*v,360,.07,.43,.65);this.tone(o,t,'sine',118*v,65,.10,.29,.002);
      this.bell(o,t,[[302*v,.13,.13],[506*v,.04,.08]],.5);
    }else if(e.type==='collision'){
      const k=Math.max(.25,Math.min(1,(e.impulse_n_s??20)/40)),o=this.voice(e,.4+k*.6,.15,.2);
      this.tone(o,t,'sine',95*v,48,.14,.6*k+.1);this.hiss(o,t,'lowpass',700,200,.1,.45*k+.1);this.tone(o,t,'square',190*v,140,.04,.04*k);
    }else if(e.type==='destroy'||e.type==='explosion'){
      const k=e.type==='destroy'?1:.65,o=this.voice(e,1.1*k,.55,2.4);
      this.hiss(o,t,'highpass',1600,700,.09,.9);this.tone(o,t,'sine',84,28,1.1,1,.006);this.hiss(o,t,'lowpass',2600,140,1.5,.85,.8,.004);this.hiss(o,t+.02,'lowpass',260,60,2.2,.5,.7,.06);
      if(e.type==='destroy')this.tone(this.filter(o,'lowpass',2400,2400,0,t),t+.06,'sawtooth',1300,70,.85,.09,.01);
      for(let i=0;i<10;i++)this.hiss(o,t+.08+Math.random()*.9,'bandpass',rand(1800,5200),rand(1800,5200),.018,rand(.05,.27),2);
    }else if(e.type==='respawn'){
      const o=this.voice(e,.55,.3,1.2);this.tone(o,t,'triangle',220,880,.6,.25,.35);this.tone(o,t,'sine',440,1760,.6,.12,.35);this.bell(o,t+.45,[[1318,.3,.6],[1976,.2,.45],[2637,.1,.3]],.7);
    }else if(e.type==='level_up'){
      const o=this.voice(e,.45,.3,1);[784,988,1175,1568].forEach((f,i)=>this.bell(o,t+i*.07,[[f,.3,.4],[f*2,.12,.25],[f*3.01,.05,.15]],1));
    }else if(e.type==='overheat'){
      const o=this.voice(e,.45,.2,.8);this.hiss(o,t,'highpass',2600,4200,.7,.35,.7,.03);this.tone(o,t,'square',1400,1400,.06,.05);this.tone(o,t+.11,'square',1400,1400,.06,.05);
    }else if((e.type==='ammo_purchase'&&e.remote)||e.type==='remote_heal_ordered'){
      // Ordering is not delivery. The latter can be cancelled by a death.
      const o=this.voice(e,.32,.06,.14);this.bell(o,t,[[1975,.25,.12]],1);
    }else if(e.type==='ammo_purchase'||e.type==='ammo_delivered'){
      const o=this.voice(e,.45,.15,.4);this.bell(o,t,[[1975,.25,.12]],1);this.bell(o,t+.06,[[2637,.25,.28]],1);
    }else if(e.type==='unit_pickup'||e.type==='assembly_start'){
      const o=this.voice(e,.42,.12,.3);this.tone(o,t,'square',300*v,180,.07,.18);this.tone(o,t,'sine',140,90,.09,.4);this.hiss(o,t,'bandpass',1300,900,.05,.55,1);this.hiss(o,t+.075,'highpass',3800,3800,.012,.35,.7);
    }else if(['assembly_success','radar_double','outpost_rebuilt','capture','skill'].includes(e.type)){
      const o=this.voice(e,.45,.35,1.2);[523.25,659.25,783.99].forEach((f,i)=>this.bell(o,t+i*.09,[[f,.3,.7],[f*2,.12,.4]],1));
    }else if(e.type==='assembly_first_core'){
      const o=this.voice(e,.4,.25,.6);this.bell(o,t,[[880,.3,.3],[1760,.12,.2]],1);this.bell(o,t+.08,[[1318.5,.3,.45],[2637,.1,.3]],1);
    }else if(e.type==='assembly_failed'){
      const o=this.voice(e,.8,.25,.8),buzz=this.filter(o,'lowpass',1400,700,.5,t);
      this.tone(buzz,t,'square',330,330,.16,.12,.005);this.tone(buzz,t+.18,'square',220,196,.32,.12,.005);this.hiss(o,t,'bandpass',600,400,.12,.2,1.5);
    }else if(e.type==='remote_heal'){
      const o=this.voice(e,.45,.4,1.2);[587.33,739.99,880,1174.66].forEach((f,i)=>this.bell(o,t+i*.06,[[f,.28,.5],[f*2,.1,.3]],1));this.hiss(o,t,'bandpass',2400,6000,.6,.12,2,.25);
    }else if(e.type==='income'){
      const o=this.voice(e,.35,.3,.7);this.bell(o,t,[[2093,.25,.2],[4186,.08,.12]],1);this.bell(o,t+.07,[[2637,.25,.4],[5274,.08,.2]],1);
    }else if(e.type==='rune_start'){
      const o=this.voice(e,.45,.4,1.3);this.tone(this.filter(o,'lowpass',300,1800,1,t),t,'sawtooth',110,220,1.1,.22,.4);this.tone(o,t,'sine',110,220,1.1,.18,.4);
    }else if(e.type==='rune_reset'){
      const o=this.voice(e,.5,.35,1);this.tone(this.filter(o,'lowpass',1600,300,.7,t),t,'sawtooth',330,110,.7,.2,.01);this.tone(o,t,'sine',220,90,.6,.25,.01);
    }else if(e.type==='rune_activated'){
      const o=this.voice(e,.55,.5,2),pad=this.filter(o,'lowpass',400,3200,.9,t);
      for(const f of [220,277.18,329.63,440])this.tone(pad,t,'sawtooth',f,f,1.7,.16,.12);this.bell(o,t+.25,[[1760,.2,.8],[2637,.12,.6]],1);
    }else if(e.type==='finish'&&!this.resolved.has('victory')){
      const o=this.voice(e,.8,.45,3),brass=this.filter(o,'lowpass',900,2400,.3,t),win=!!e.winner;
      for(const f of win?[196,246.94,293.66]:[196,233.08,293.66])for(const [d,a] of [[1,.14],[1.004,.08]])this.tone(brass,t,'sawtooth',f*d,f*d,.3,a,.02);
      for(const f of win?[261.63,329.63,392,523.25]:[220,261.63,329.63,440])for(const [d,a] of [[1,.14],[1.005,.08]])this.tone(brass,t+.28,'sawtooth',f*d,f*d,1.9,a,.04);
      this.tone(o,t,'sine',98,60,.6,.7);this.tone(o,t+.28,'sine',98,55,.9,.8);this.hiss(o,t+.28,'lowpass',500,120,.6,.4);
    }
  }
  private thickVoice(e:MatchEvent,gain:number,send:number,life:number){
    const out=this.voice(e,gain,send,life),warm=this.context!.createBiquadFilter(),drive=this.context!.createWaveShaper();
    warm.type='lowpass';warm.frequency.value=3100;warm.Q.value=.6;drive.curve=this.saturation;drive.oversample='2x';
    drive.connect(warm).connect(out);window.setTimeout(()=>{drive.disconnect();warm.disconnect();},(life+.35)*1000);return drive;
  }
  private voice(e:MatchEvent,gain:number,send:number,life:number|null){
    const c=this.context!,out=c.createGain();out.gain.value=gain;let tail:AudioNode=out,reverb:GainNode|null=null;
    if(e.x!==undefined&&e.y!==undefined){
      const p=c.createPanner();p.panningModel='equalpower';p.distanceModel='inverse';p.refDistance=7;p.rolloffFactor=.7;p.maxDistance=100;
      p.positionX.value=e.x-this.court.width/2;p.positionY.value=e.z??.5;p.positionZ.value=e.y-this.court.height/2;out.connect(p);tail=p;
    }
    tail.connect(this.bus);if(send>0&&this.roomInput){reverb=c.createGain();reverb.gain.value=send;tail.connect(reverb);reverb.connect(this.roomInput);}
    if(life!==null){
      this.voices.push(c.currentTime+life);window.setTimeout(()=>{tail.disconnect();out.disconnect();reverb?.disconnect();},(life+.3)*1000);
    }
    return out;
  }
  private envelope(param:AudioParam,t:number,peak:number,attack:number,dur:number){param.setValueAtTime(.0001,t);param.exponentialRampToValueAtTime(Math.max(.0002,peak),t+attack);param.exponentialRampToValueAtTime(.0001,t+Math.max(dur,attack+.005));}
  private tone(out:AudioNode,t:number,type:OscillatorType,f0:number,f1:number,dur:number,peak:number,attack=.003){
    const c=this.context!,o=c.createOscillator(),g=c.createGain();o.type=type;o.frequency.setValueAtTime(f0,t);if(f1!==f0)o.frequency.exponentialRampToValueAtTime(f1,t+dur);
    this.envelope(g.gain,t,peak,attack,dur);o.connect(g).connect(out);o.start(t);o.stop(t+dur+.05);
  }
  private hiss(out:AudioNode,t:number,type:BiquadFilterType,f0:number,f1:number,dur:number,peak:number,q=.8,attack=.002){
    const c=this.context!,s=c.createBufferSource(),f=c.createBiquadFilter(),g=c.createGain();s.buffer=this.noise;s.loop=true;f.type=type;f.Q.value=q;
    f.frequency.setValueAtTime(f0,t);if(f1!==f0)f.frequency.exponentialRampToValueAtTime(f1,t+dur);
    this.envelope(g.gain,t,peak,attack,dur);s.connect(f).connect(g).connect(out);s.start(t,Math.random()*1.9);s.stop(t+dur+.05);
  }
  private bell(out:AudioNode,t:number,partials:number[][],peak:number){for(const [f,a,d] of partials)this.tone(out,t,'sine',f,f,d,peak*a,.002);}
  private filter(out:AudioNode,type:BiquadFilterType,f0:number,f1:number,dur:number,t:number){
    const f=this.context!.createBiquadFilter();f.type=type;f.frequency.setValueAtTime(f0,t);if(f1!==f0)f.frequency.exponentialRampToValueAtTime(f1,t+dur);f.connect(out);return f;
  }
  private room(c:AudioContext,seconds:number){
    const length=Math.floor(c.sampleRate*seconds),buffer=c.createBuffer(2,length,c.sampleRate);
    for(let ch=0;ch<2;ch++){
      const data=buffer.getChannelData(ch);let low=0;
      for(let i=0;i<length;i++){const t=i/length;low+=(Math.random()*2-1-low)*(.5-.42*t);data[i]=low*Math.pow(1-t,3.2)*Math.min(1,i/(c.sampleRate*.008));}
      for(const [delay,gain] of [[.011,.5],[.019,.35],[.027+ch*.004,.3],[.041,.2]])data[Math.floor(delay*c.sampleRate)]+=gain*(ch?-1:1);
    }
    return buffer;
  }
}

// DOM ceremonies are not in the WebGL canvas, so the export redraws their essentials: countdown numerals and the result title.
export type RecorderOverlay={kind:'countdown';n:number}|{kind:'title';title:string;sub:string;color:string}|{kind:'intro';title:string;sub:string;lines:string[];image?:string}|{kind:'results';headline:string;rows:{label:string;red:string;blue:string}[]}|{kind:'mvp';name:string;team:string;lines:string[];image?:string}|null;
// The capture half of a recording: the broadcast canvas plus the mixed soundtrack, encoded as WebM.
// Saving, converting and retrying belong to `RecordingSession` (recording.ts).
export class BroadcastRecorder {
  canvas=document.createElement('canvas');ctx:CanvasRenderingContext2D;recorder:MediaRecorder|null=null;source:HTMLCanvasElement|null=null;stream:MediaStream|null=null;started=0;frames=0;chunks:Blob[]=[];overlay:RecorderOverlay=null;announcement:KillHighlight|null=null;
  private capture:Promise<{blob:Blob;error:string|null}>|null=null;private overlayImages=new Map<string,HTMLImageElement>();
  constructor(public audio:SoulAudio){this.canvas.width=1920;this.canvas.height=1080;this.ctx=this.canvas.getContext('2d')!;}
  get active(){return this.recorder?.state==='recording';}
  async start(){
    if(this.capture)throw new Error('录像已经开始');
    if(!this.source)throw new Error('请等待 3D 场景加载');
    if(!window.MediaRecorder)throw new Error('当前浏览器不支持录像，请使用 Chrome / Edge');
    const mime=['video/webm;codecs=vp9,opus','video/webm;codecs=vp8,opus','video/webm'].find(m=>MediaRecorder.isTypeSupported(m));
    if(!mime)throw new Error('当前浏览器不支持录像，请使用桌面应用或 Chrome / Edge');
    await this.audio.enable();
    // Seed a frame even if the renderer is still loading or the scene is paused.
    this.ctx.fillStyle='#10191f';this.ctx.fillRect(0,0,1920,1080);this.frames=0;
    const stream=this.canvas.captureStream(30);this.stream=stream;this.chunks=[];
    try{
      for(const track of this.audio.recordingOutput().stream.getAudioTracks())stream.addTrack(track.clone());
      const recorder=this.recorder=new MediaRecorder(stream,{mimeType:mime,videoBitsPerSecond:8000000});
      this.capture=new Promise(resolve=>{let error:string|null=null;
        recorder.ondataavailable=e=>{if(e.data.size)this.chunks.push(e.data);};
        recorder.onerror=()=>{error='录像编码失败';};
        recorder.onstop=()=>{const blob=new Blob(this.chunks,{type:recorder.mimeType||mime});stream.getTracks().forEach(t=>t.stop());this.stream=null;this.chunks=[];resolve({blob,error});};
      });
      this.started=performance.now();recorder.start(1000);
    }catch(error){stream.getTracks().forEach(t=>t.stop());this.stream=null;this.recorder=null;this.capture=null;throw error;}
  }
  // Ends the capture once the encoder has flushed its last chunk. `duration` is wall-clock time:
  // the canvas emits fewer frames while paused or under load, and the MP4 keeps the real length.
  // An encoder error still returns whatever was captured, so the original WebM can be kept.
  async stop():Promise<{blob:Blob;duration:number;error:string|null}>{
    const capture=this.capture;if(!capture)throw new Error('没有正在进行的录像');
    const duration=Math.max(.034,(performance.now()-this.started)/1000);
    if(this.recorder&&this.recorder.state!=='inactive')this.recorder.stop();
    const {blob,error}=await capture;this.capture=null;this.recorder=null;
    return {blob,duration,error};
  }
  async cancel(){const capture=this.capture;if(this.recorder&&this.recorder.state!=='inactive')this.recorder.stop();if(capture)await capture;this.capture=null;this.recorder=null;}
  draw(frame:Frame,metadata:Metadata|null){if(!this.active||!this.source)return;this.frames++;const c=this.ctx;c.fillStyle='#10191f';c.fillRect(0,0,1920,1080);const scale=Math.min(1920/this.source.width,942/this.source.height),w=this.source.width*scale,h=this.source.height*scale;c.drawImage(this.source,(1920-w)/2,90+(942-h)/2,w,h);c.fillStyle='#0f181ee8';c.fillRect(0,0,1920,90);c.fillRect(0,1030,1920,50);c.textBaseline='middle';c.textAlign='left';c.fillStyle='#e6b66c';c.font='bold 25px sans-serif';c.fillText('RMUC / STRATEGY LEAGUE',28,44);c.fillStyle='#e78e7e';c.font='bold 26px sans-serif';c.fillText(`${strategyDisplayName(metadata?.teams.red)||'红方'}  ${Math.floor(frame.teams.red.score)}`,470,44);c.textAlign='right';c.fillStyle='#83c5e9';c.fillText(`${Math.floor(frame.teams.blue.score)}  ${strategyDisplayName(metadata?.teams.blue)||'蓝方'}`,1490,44);c.textAlign='center';c.fillStyle='#edf2f5';c.font='32px monospace';c.fillText(clock(frame.remaining),960,44);c.font='16px sans-serif';c.fillStyle='#9cabb6';c.fillText(`RUST ENGINE · SEED ${frame.seed} · ${frame.court.name.toUpperCase()} · ${frame.status==='finished'?(frame.winner?.toUpperCase()||'DRAW')+' / MATCH COMPLETE':`${frame.robots.filter(r=>r.team==='red').length}v${frame.robots.filter(r=>r.team==='blue').length} / RMUC ${frame.season||(frame.court.name==='rmuc2027'?'2027':'2026')}`}`,960,1056);
    c.font='15px sans-serif';c.textAlign='left';c.fillStyle='#ca9f96';c.fillText(`基地 ${Math.ceil(frame.bases.red.hp)} / ${frame.bases.red.max_hp}   前哨 ${Math.ceil(frame.outposts?.red.hp||0)} / ${frame.outposts?.red.max_hp||1500}`,470,74);c.textAlign='right';c.fillStyle='#8ebacf';c.fillText(`基地 ${Math.ceil(frame.bases.blue.hp)} / ${frame.bases.blue.max_hp}   前哨 ${Math.ceil(frame.outposts?.blue.hp||0)} / ${frame.outposts?.blue.max_hp||1500}`,1490,74);
    // RMUC 2027 ranks timeouts by cumulative control degree, so the export carries it under the clock like the live HUD.
    if(frameSeason(frame)==='2027'){c.textAlign='center';c.fillStyle='#9cabb6';c.fillText('控制度',960,74);c.font='bold 18px sans-serif';c.textAlign='right';c.fillStyle='#e78e7e';c.fillText(formatControl(frame.teams.red.control),922,74);c.textAlign='left';c.fillStyle='#83c5e9';c.fillText(formatControl(frame.teams.blue.control),998,74);}
    for(const [side,team] of [[0,'red'],[1,'blue']] as const){let i=0;for(const r of frame.robots.filter(r=>r.team===team)){const x=side?1800:18,y=138+i++*47;c.fillStyle='#0f181ece';c.fillRect(x,y,102,37);c.textAlign='left';c.font='13px sans-serif';c.fillStyle=side?'#83c5e9':'#e78e7e';c.fillText(`${side?'B':'R'}${r.slot}  ${r.role==='aerial'?(r.support_active?'AIR':'PAD'):r.alive?Math.ceil(r.hp):'OUT'}`,x+8,y+12);c.fillRect(x+8,y+25,86*(r.max_hp>0?r.hp/r.max_hp:r.support_active?1:0),3);c.fillStyle='#ddba76';c.fillRect(x+8,y+31,86*(r.max_heat>0?r.heat/r.max_heat:0),2);}}
    if(this.announcement&&!this.overlay)this.drawAnnouncement(this.announcement,frame);
    const o=this.overlay;if(o){c.save();c.textAlign='center';c.textBaseline='middle';
      if(o.kind==='countdown'){c.fillStyle='rgba(0,0,0,.35)';c.fillRect(0,90,1920,940);c.font='italic 900 360px sans-serif';c.shadowColor='#a77bff';c.shadowBlur=60;c.fillStyle='#fff';c.fillText(o.n>0?String(o.n):'比赛开始',960,540);}
      else if(o.kind==='title'){const g=c.createRadialGradient(960,540,80,960,540,900);g.addColorStop(0,o.color+'aa');g.addColorStop(1,'rgba(0,0,0,.75)');c.fillStyle=g;c.fillRect(0,90,1920,940);c.font='italic 900 150px sans-serif';c.shadowColor=o.color;c.shadowBlur=40;c.fillStyle='#fff';c.fillText(o.title,960,500);c.shadowBlur=0;c.font='bold 44px sans-serif';c.fillText(o.sub,960,640);}
      else if(o.kind==='intro'){
        c.fillStyle='#07111cce';c.fillRect(160,690,1600,300);c.fillStyle='#e9bd78';c.font='bold 48px sans-serif';c.fillText(o.title,960,745);c.fillStyle='#e5edf4';c.font='28px sans-serif';c.fillText(o.sub,960,800);
        c.font='22px sans-serif';o.lines.slice(0,3).forEach((line,i)=>c.fillText(line,960,855+i*38));
      }else if(o.kind==='results'){
        c.fillStyle='#08131bf5';c.fillRect(130,115,1660,890);c.fillStyle='#e9bd78';c.font='bold 46px sans-serif';c.fillText('赛后数据面板',960,170);c.fillStyle='#dbe7f0';c.font='25px sans-serif';c.fillText(o.headline,960,222);
        o.rows.forEach((row,i)=>{const y=285+i*58;c.fillStyle=i%2?'#142330':'#10202b';c.fillRect(200,y-24,1520,50);c.textAlign='center';c.font='23px sans-serif';c.fillStyle='#adbfcd';c.fillText(row.label,960,y);c.fillStyle='#f4a294';c.fillText(row.red,480,y);c.fillStyle='#8ecff2';c.fillText(row.blue,1440,y);});
      }else if(o.kind==='mvp'){
        c.fillStyle='#08131bf2';c.fillRect(160,150,1600,820);c.fillStyle='#e9bd78';c.font='italic bold 90px sans-serif';c.fillText('MVP',960,255);c.fillStyle='#e6eff5';c.font='bold 42px sans-serif';c.fillText(o.name,960,355);c.font='28px sans-serif';c.fillText(o.team,960,415);
        if(o.image){let img=this.overlayImages.get(o.image);if(!img){img=new Image();img.src=o.image;this.overlayImages.set(o.image,img);}if(img.complete&&img.naturalWidth)c.drawImage(img,210,420,560,500);}
        c.font='32px sans-serif';o.lines.forEach((line,i)=>c.fillText(line,o.image?1210:960,540+i*72));
      }
      c.restore();}
  }
  private drawAnnouncement(h:KillHighlight,frame:Frame){
    const c=this.ctx,cue=KILL_CUES[h.cue],color=h.cue==='aced'?'#ffe2a0':h.team==='red'?'#ff7064':'#69bfff';
    const enter=Math.min(1,h.age/220),leave=Math.min(1,(h.life-h.age)/300),r=frame.robots.find(robot=>robot.id===h.killer);
    if(h.cue!=='aced'){
      c.save();c.globalAlpha=Math.max(0,Math.min(enter,leave));c.translate(1560+5*(1-enter),102);c.fillStyle='#08111ade';c.fillRect(0,0,330,32);c.fillStyle=color;c.fillRect(0,0,3,32);
      c.textAlign='left';c.textBaseline='middle';c.font='700 20px sans-serif';c.fillText(cue.title,12,16);c.textAlign='right';c.fillStyle='#bdcbd8';c.font='16px sans-serif';c.fillText(`${h.team==='red'?'红':'蓝'}方 ${r?.slot??'?'}号`,318,16);c.restore();return;
    }
    c.save();c.globalAlpha=Math.max(0,Math.min(enter,leave));c.translate(960,410);c.scale(.83+.17*(1-Math.pow(1-enter,3)),.83+.17*(1-Math.pow(1-enter,3)));
    const glow=c.createRadialGradient(0,0,30,0,0,380);glow.addColorStop(0,color+'55');glow.addColorStop(1,color+'00');c.fillStyle=glow;c.fillRect(-400,-190,800,380);
    c.fillStyle='#08111aee';c.fillRect(-320,-98,640,196);c.strokeStyle=color;c.lineWidth=2;c.beginPath();c.moveTo(-320,-98);c.lineTo(320,-98);c.moveTo(-320,98);c.lineTo(320,98);c.stroke();
    c.shadowColor=color;c.shadowBlur=24;c.fillStyle=color;c.textAlign='center';c.textBaseline='middle';c.font='800 22px sans-serif';c.fillText(cue.subtitle,0,-62);
    c.fillStyle='#fff';c.font='italic 900 76px sans-serif';c.fillText(cue.title,0,-5);c.shadowBlur=0;c.fillStyle='#cbd8e5';c.font='22px sans-serif';
    c.fillText(h.cue==='aced'?`${h.team==='red'?'蓝':'红'}方地面机器人全部阵亡`:`${h.team==='red'?'红':'蓝'}方 ${r?.slot??'?'}号 · ${r?robotTeam(r)||r.role:''}`,0,62);
    c.fillStyle=color;c.fillRect(-320,98,640*Math.max(0,1-h.age/h.life),3);
    if(h.age<850){c.globalAlpha*=1-h.age/850;for(let i=0;i<12;i++){const angle=i*Math.PI/6,distance=100+h.age*.2;c.save();c.rotate(angle);c.fillRect(-2,-distance,4,16);c.restore();}}
    c.restore();
  }
}
