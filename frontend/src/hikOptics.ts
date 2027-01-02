// MV-CS016-10UC, IMX273 full frame. Nominal focal lengths, no distortion.
export const focalLength=(role:string)=>role==='infantry'?6:8;
export const pixelPitch=.00345;
export const sensorWidth=1440,sensorHeight=1080;
export type FocalMm=6|8;
export const detectorFov=(mm:FocalMm,aspect=4/3)=>
  360/Math.PI*Math.atan(Math.max(sensorHeight,sensorWidth/aspect)*pixelPitch/(2*mm));
