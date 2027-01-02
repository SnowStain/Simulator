// The lobbed-fire sight a 2027 heavy can flip up with R. The cockpit owns the toggle and the sight
// line while the camera lives in `CourtScene`, so both are shared through this one object:
// `active` is the request to swing the sight up, `sight` is the swing itself (0 stowed, 1 on the
// eye) and `yaw`/`pitch` are the direction the reticle points — which is *not* the gun, because the
// launcher carries its own drop solution underneath the line of sight.
export const lobScope = {
  active: false,
  /** 0 above the VT03 hood, 1 seated on the optical axis. */
  sight: 0,
  /** The lens itself: 0 plain view, 1 fully magnified. It lags `active` so the glass clears before
   * the linkage swings away, and the sight rig holds its position until it has. */
  optic: 0,
  /** Magnification inside the lens; the world outside keeps the plain first-person fov. */
  zoom: 3,
  yaw: 0,
  pitch: 0,
};

// Per-draw aiming geometry in simulation coordinates.
type Point=[number,number,number];
export type VisionPose={
  focalMm?:import('./hikOptics').FocalMm;
  eye:Point;forward:Point;up:Point;muzzle:Point;
  hasRig?:(id:string)=>boolean;
  blocked?:(point:Point,target?:string,visible?:(point:Point)=>boolean,center?:Point,face?:number,u?:number,v?:number)=>boolean;
};
export const groundSight={id:'',yaw:0,pitch:0,eye:[0,0,0] as Point,muzzle:[0,0,0] as Point};
export const visionSight:VisionPose&{id:string}={
  id:'',eye:[0,0,0],forward:[0,0,0],up:[0,0,0],muzzle:[0,0,0]
};
export const tdtSight:{marker:HTMLDivElement|null}={marker:null};
export const pilotAim = {
  /** Live input target. The ground camera reads the posed joints after interpolation. */
  live: false,
  yaw: 0,
  pitch: 0,
  /** How many times the cockpit advanced the aim, and the last
   *  step it took, so a stall can be told from a slow turn in the live diagnostics. */
  runs: 0,
  step: 0,
};
