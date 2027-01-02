import type {Frame,MatchEvent,Robot} from './types';
export type BgmCue='guide'|'home'|'setup'|'lobby'|'hangar'|'self_check_free'|'pick'|'countdown'|'match'|'match_alt'|'victory'|'results'|'mvp'|'highlight';
// Use the existing MP3 master for dual-format themes. Local overrides still accept both formats.
const themeMp3=(cue:string)=>`/assets/audio/${cue}-theme.mp3`;
const custom=(cue:string)=>[`/assets/audio/${cue}-custom.m4a`,`/assets/audio/${cue}-custom.mp3`];
// Playback levels every recording at decode time to the same measured loudness, so a cue change
// never jumps in volume. The per-cue gain is one shared trim; no cue is intentionally louder.
const LEVEL=1;
// Loop the matching backing before the recorded pips. The referee owns the signals.
export const MATCH_BODY={start:6.77,loopStart:8732258/44100,loopEnd:420};
export const MUSIC:Record<BgmCue,{url:string;loop:boolean;gain:number;override?:string|string[];fallback?:string|string[];then?:BgmCue;once?:boolean}>={
  guide:{url:'/assets/audio/guideMusic.mp3',loop:true,gain:LEVEL},
  home:{url:'/assets/audio/before-we-roll-out.mp3',loop:true,gain:LEVEL},
  setup:{url:'/assets/audio/home.mp3',loop:true,gain:LEVEL},
  lobby:{url:'/assets/audio/soul-theme.mp3',loop:true,gain:LEVEL},
  hangar:{url:'/assets/audio/hangar.m4a',loop:true,gain:LEVEL},
  // The three-minute prep cue runs from single-player selection through loading,
  // walk-on and self-check. The referee's first countdown signal takes over.
  pick:{url:'/assets/audio/pick-bgm.mp3',loop:true,gain:LEVEL,override:custom('pick'),
    fallback:[themeMp3('pick')]},
  self_check_free:{url:'/assets/audio/intro-free.m4a',loop:true,gain:LEVEL},
  countdown:{url:'/assets/audio/countdown.m4a',loop:false,gain:LEVEL,fallback:['/assets/audio/countdown.mp3']},
  // Only this exact file uses MATCH_BODY. Overrides and fallback tracks keep their full loops.
  match:{url:'/assets/audio/match-bgm.mp3',loop:true,gain:LEVEL,override:custom('match'),
    fallback:[themeMp3('match'),'/assets/audio/summoning-glory.mp3']},
  // The previous in-match sting, kept as the loop for a replay of an older match and as the last link
  // in the fallback chain above.
  match_alt:{url:'/assets/audio/summoning-glory.mp3',loop:true,gain:LEVEL},
  victory:{url:'/assets/audio/victory.m4a',loop:true,gain:LEVEL,fallback:['/assets/audio/victory.mp3']},
  // The post-match read sits in the same musical family as the pre-match build.
  results:{url:themeMp3('results'),loop:true,gain:LEVEL,override:custom('results')},
  // The MVP card's theme runs once and then the card sits in silence: `once` keeps a re-render (or
  // coming back to the card) from starting it again within the same match.
  mvp:{url:themeMp3('mvp'),loop:false,once:true,gain:LEVEL,fallback:['/assets/audio/victory.m4a'],override:custom('mvp')},
  // Post-match highlight reel. The legacy `highlight.m4a` / `.mp3` drop-in names still work.
  highlight:{url:themeMp3('highlight'),loop:true,gain:LEVEL,
    fallback:['/assets/audio/highlight.m4a','/assets/audio/highlight.mp3',
      '/assets/audio/victory.m4a'],override:custom('highlight')},
};

export interface AudioStage {page:string;hangar:boolean;modal?:boolean;free?:boolean;picking?:boolean;prematch:'self_check'|'countdown'|null;post:'victory'|'results'|'mvp'|'highlight'|null;status?:string|null;replay?:boolean;busy?:boolean;started?:boolean}
export function broadcastMusicCue(stage:AudioStage):BgmCue|null{
  if(stage.hangar)return 'hangar';
  if(stage.page==='home')return 'home';
  if(stage.page!=='court')return 'lobby';
  if(stage.modal)return 'setup';
  if(stage.prematch==='countdown')return 'match';
  // RM walk-on and self-check continue the selection music. Free battles keep their own theme.
  if(stage.picking)return 'pick';
  if(stage.prematch)return stage.free?'self_check_free':'pick';
  // The victory card is scored by the recorded match-end cue (`game-finish.mp3`), which lands on the
  // same frame. Starting the old victory theme underneath it put two fanfares on the air at once.
  if(stage.post==='victory')return null;
  if(stage.post)return stage.post;
  // A finished live match leaves its last frame (and the setup panel) on screen while the next one is
  // prepared: that stretch belongs to no cue, so the court goes quiet instead of looping the data
  // panel's theme. A replay of a finished match still reads as its data panel.
  if(stage.status==='finished')return stage.replay?'results':null;
  if(stage.status==='running'||stage.started)return 'match';
  return 'setup';
}
// One death is one alert. The robot the viewer is riding with gets the personal cue instead of the
// positional kill boom, and a death that reaches the client more than once — a re-delivered snapshot,
// an event resent with the next poll — is only counted once. 200 ticks is 10 s, far short of a respawn.
export const OWN_DEATH_WINDOW_TICKS=200;
export function ownDeaths(events:MatchEvent[],self:string|null,last:Map<string,number>){
  if(!self)return [];
  const own:MatchEvent[]=[];
  for(const event of events){
    if(event.type!=='destroy'||event.robot!==self)continue;
    if(event.tick-(last.get(self)??-1e9)<OWN_DEATH_WINDOW_TICKS)continue;
    last.set(self,event.tick);own.push(event);
  }
  return own;
}
// Public match announcements follow the scoreboard. Local controls still use seat audio.
export function cockpitSound(e:MatchEvent,robot:Robot){
  switch(e.type){
    case 'shot':case 'hit':case 'impact':case 'collision':case 'explosion':
    case 'base_hit':case 'outpost_hit':case 'finish':return true;
    case 'destroy':case 'respawn':case 'assembly_success':case 'rune_start':case 'rune_activated':
    case 'outpost_rebuilt':case 'outpost_destroyed':case 'base_armor_opened':case 'control_changed':
    case 'radar_double':case 'dart_gate_open':case 'dart_launch':case 'dart_hit':
    case 'yellow_card':case 'yellow_both':case 'red_card':case 'penalty_damage':case 'forfeit':
    case 'launcher_installed':case 'drone_strike':case 'capture':return true;
    case 'assembly_start':case 'assembly_first_core':case 'assembly_failed':
      return robot.role==='heavy'&&e.team===robot.team&&(!e.robot||e.robot===robot.id);
    default:return e.robot===robot.id;
  }
}
export function audibleEvents(events:MatchEvent[],previous?:Frame|null,frame?:Frame){
  // The killing blow on a base lands in the same batch as the finish. The recorded explosion owns that
  // instant, so the synthesised structure hit underneath it is dropped instead of layered on top.
  const ended=events.some(e=>e.type==='finish'&&e.reason==='base_destroyed');
  const judged=events.filter(e=>['hit','base_hit','outpost_hit'].includes(e.type)&&e.x!==undefined&&e.y!==undefined);
  // The referee emits both a judged hit and a generic contact for the same projectile.
  // Keep the richer steel impact once, rather than adding a second dry tap over it.
  const sounds=events.filter(e=>{
    if(frame&&e.time!=null&&frame.time-e.time>4)return false;
    if(e.type==='base_hit')return !ended;
    if(e.type==='outpost_hit'&&e.target_team)return !events.some(h=>h.type==='outpost_destroyed'&&
      h.tick===e.tick&&h.team===e.target_team);
    // 2027 set_position rebuilds a destroyed outpost and publishes the
    // change of control in the same tick. One capture sound covers both.
    if(e.type==='outpost_rebuilt'&&e.position)return !events.some(h=>h.type==='control_changed'&&h.control==='full'&&
      h.tick===e.tick&&h.position===e.position&&h.team===e.team);
    return e.type!=='impact'||!judged.some(h=>h.tick===e.tick&&h.team===e.team&&
      Math.abs(h.x!-e.x!)<.002&&Math.abs(h.y!-e.y!)<.002&&Math.abs((h.z??0)-(e.z??0))<.002);
  });
  // dart_open is the order. The broadcast signal is at the start of the firing
  // window. Derive it from consecutive frames so pause and replay speed apply.
  if(previous?.darts&&frame?.darts&&frame.tick>previous.tick){
    for(const team of ['red','blue'] as const){
      const before=previous.darts[team]?.phase;
      if((before==='opening'||before==='closed')&&frame.darts[team]?.phase==='open'){
        sounds.push({type:'dart_gate_open',team,tick:frame.tick});
      }
    }
  }
  return sounds;
}
