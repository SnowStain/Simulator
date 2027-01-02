import {MathUtils,Vector4} from 'three';
import type {Frame,Prematch} from './types';
import type {IntroSegment} from './intro';

// Shared by the rig, ground receivers, stands and fascia. All colours are
// linear. These uniforms are allocated once per match, including on phones.
export function hallCues(){
  return {
    // Show clock, walk-on level, side in the spotlight, countdown accent.
    uHallCue:{value:new Vector4(0,0,0,0)},
    // Winner colour and mix. A tie uses the warm white of the finals ribbon.
    uFinalWash:{value:new Vector4(0,0,0,0)},
    // Both venues share the onboard white balance across all match cameras.
    uDriverView:{value:0},
    // Travel in metres of each half of the two sliding safety gates.
    uGateTravel:{value:0},
  };
}
export type HallCues=ReturnType<typeof hallCues>;
export function matchWhiteBalance(status:Frame['status']|undefined,stage:Prematch['stage']|undefined,
                                  onboard:boolean){
  if(!status||status==='finished')return 0;
  if(onboard)return 1;
  return (stage?stage==='countdown':status==='running')?1:0;
}

const smooth=MathUtils.smoothstep;
export const gateStroke=1.321;

// The inspection clock starts over when the lineup ends. Do not reopen
// twice on that transition. A paused frame or replay seek has no wall clock.
export function gateTravel(frame:Pick<Frame,'status'|'time'>,stage:Prematch|null|undefined,reduced:boolean,drawTime=frame.time){
  if(frame.status==='finished')return 0;
  if(stage){
    if(reduced||stage.stage==='countdown'||stage.lineup===false)return gateStroke;
    return gateStroke*smooth(stage.duration-stage.remaining,0,1.15);
  }
  // The server can clear countdown one snapshot before the first live tick.
  if(frame.status==='ready')return gateStroke;
  return reduced?0:gateStroke*(1-smooth(drawTime,0,.9));
}

export function setHallCues(cues:HallCues,frame:Pick<Frame,'status'|'winner'|'reason'|'time'>,
                            stage:Prematch|null|undefined,segment:IntroSegment|undefined,
                            reduced:boolean,finishAge=Infinity,drawTime=frame.time){
  const cue=cues.uHallCue.value,wash=cues.uFinalWash.value;
  cues.uGateTravel.value=gateTravel(frame,stage,reduced,drawTime);
  wash.set(0,0,0,0);
  cue.set(reduced?0:frame.time,0,0,0);
  if(frame.status==='finished'){
    if(frame.reason==='stopped')return;
    // A paused history frame has no presentation clock. Resolve it directly
    // to the hold, even after seeking from the live part of the recording.
    const age=reduced?4:Math.min(4,Math.max(0,finishAge));
    cue.x=age;
    const level=smooth(age,0,.74)*(1-.16*smooth(age,1.1,3.8));
    if(frame.winner==='red')wash.set(1,.014,.042,level);
    else if(frame.winner==='blue')wash.set(.024,.105,1,level);
    else wash.set(1,.714,.36,.48*level);
    return;
  }
  if(stage){
    const t=Math.max(0,stage.duration-stage.remaining);
    if(stage.stage==='countdown'){
      // The last second hands the white work light back to the drivers.
      const beat=reduced?0:1-smooth(t%1,0,.62);
      cue.set(reduced?0:-stage.remaining,.38*smooth(stage.remaining,0,stage.duration),0,beat);
    }else if(stage.lineup!==false){
      const focus=segment?.kind==='team'||segment?.kind==='robot'?(segment.team==='red'?-1:1):0;
      const depth=segment?.kind==='open'?1:focus ? .78 : .68;
      cue.set(reduced?0:t,depth*(.52+.48*smooth(stage.remaining,0,2)),focus,0);
    }else cue.set(0,.35,0,0);
  }else if(frame.status==='running'&&!reduced){
    cue.w=1-smooth(frame.time,0,1.2);
  }
}

export const hallUniforms=/* glsl */`
uniform vec4 uHallCue;
uniform vec4 uFinalWash;
uniform float uDriverView;
`;

// Modulate overhead illumination before the chassis contact shadows and FI02
// pools. Stay in world metres across the STEP ramps, paint and merged floor.
export const floorBanks=/* glsl */`
{
  vec2 p=vFieldPoint.xz;
  vec2 bank=p*vec2(.18,.235);
  float overlap=dot(cos(bank*3.14159),vec2(.044,.031));
  outgoingLight*=mix(vec3(.89,.94,1.09),vec3(1.07,1.075,1.035),uDriverView)
    *(1.+overlap*(1.+.55*uDriverView));
  if(uHallCue.y>0.){
    float focus=uHallCue.z;
    vec2 q=(p-vec2(10.9*focus,0.))*vec2(.24,.29);
    float pool=exp2(-dot(q,q));
    vec3 side=mix(vec3(1.,.025,.1),vec3(.04,.12,1.),smoothstep(-2.,2.,p.x));
    float edge=1.-smoothstep(0.,3.6,abs(abs(p.x)-11.3));
    float spot=.47+.76*pool;
    vec3 gel=vec3(.66,.7,1.)*spot+side*(.31*edge+.35*pool);
    float opening=smoothstep(.8,1.,uHallCue.y);
    gel*=mix(1.,.28+1.1*pool,opening);
    if(opening>0.){
      // The opening shot has a white centre pin and mirrored moving heads.
      // Stagger three rows on the mat. The show clock freezes with the feed.
      float x=abs(p.x),t=uHallCue.x;
      float spots=0.;
      for(int i=-1;i<=1;i++){
        float row=float(i);
        float sweep=4.3+3.25*cos(1.32*t-.66*row);
        vec2 d=vec2(x-sweep,p.y-2.9*row-.45*sin(1.7*t+row));
        float power=exp2(-.46*dot(d,d));
        spots+=power*(1.32+4.4*power*power*power);
      }
      vec2 pin=p*vec2(.5,.31);
      float white=exp2(-dot(pin,pin));
      vec3 team=mix(vec3(1.,.012,.038),vec3(.018,.17,1.),smoothstep(-.9,.9,p.x));
      gel+=opening*(team*spots+vec3(.9,.94,1.)*3.3*white);
    }
    outgoingLight*=mix(vec3(1.),gel,uHallCue.y);
  }
  if(uFinalWash.w>0.){
    float pool=.77+.23*cos(length(p)*1.27-uHallCue.x*4.);
    outgoingLight*=mix(vec3(1.),vec3(.065)+uFinalWash.rgb*(1.47*pool),uFinalWash.w);
  }
}
`;

