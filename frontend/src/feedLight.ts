import * as THREE from 'three';
import {mergeGeometries} from 'three/examples/jsm/utils/BufferGeometryUtils.js';

// Depth-tested shells approximate the small volume lit by the last TPU
// ball. The outer shells reach into gaps without lighting through covers.
const material=new THREE.ShaderMaterial({
  transparent:true,depthWrite:false,blending:THREE.AdditiveBlending,toneMapped:false,
  vertexShader:`
    attribute float strength;
    varying float light;
    void main(){
      vec4 eye=modelViewMatrix*vec4(position,1.);
      float facing=max(0.,dot(normalize(normalMatrix*normal),normalize(-eye.xyz)));
      light=strength*pow(facing,2.);
      gl_Position=projectionMatrix*eye;
    }`,
  fragmentShader:`
    varying float light;
    void main(){
      gl_FragColor=vec4(mix(vec3(.23,1.,.037),vec3(.74,1.,.48),light*light),light);
      #include <colorspace_fragment>
    }`
});
const shapes=new Map<number,THREE.BufferGeometry>();
function emission(reach:number){
  let geometry=shapes.get(reach);
  if(!geometry){
    const shell=(x:number,length:number,radius:number,level:number)=>{
      const g=new THREE.SphereGeometry(1,18,12);
      g.setAttribute('strength',new THREE.BufferAttribute(new Float32Array(g.attributes.position.count).fill(level),1));
      return g.scale(length,radius,radius).translate(x,0,0);
    };
    geometry=mergeGeometries([
      shell(0,.0084,.0084,.76),shell(0,.019,.017,.42),shell(0,.038,.032,.19),
      // Recess the bright core inside the bore. Only a faint wash reaches the lip.
      shell(reach-.009,.008,.0084,.72),shell(reach-.004,.0045,.014,.18)
    ])!;
    shapes.set(reach,geometry);
  }
  return new THREE.Mesh(geometry,material);
}

export function installFeedLight(root:THREE.Object3D){
  const pitch=root.getObjectByName('GunPitch'),muzzle=pitch?.getObjectByName('MuzzleSpeedModule');
  if(!pitch||!muzzle)return;
  const kind=root.getObjectByName('Chassis')?.userData.rm27;
  const local=(node:THREE.Object3D)=>pitch.worldToLocal(node.getWorldPosition(new THREE.Vector3()));
  const mouth=local(muzzle);
  const left=pitch.getObjectByName('BalanceUVLeft'),right=pitch.getObjectByName('BalanceUVRight');
  let inlet:number;
  if(left&&right){
    inlet=(local(left).x+local(right).x)/2;
  }else if(pitch.getObjectByName('NjustCharge')){
    // Project the centre of the two UV strips onto the feed axis.
    inlet=pitch.getObjectByName('LauncherInlet')?.position.x??-.050;
  }else if(kind==='TDT'){
    // Last centreline sample of TdtLauncherInlet in tunnel_trio/models.mjs.
    inlet=.006;
  }else{
    const names=kind==='NJUST'?['DriveLeft','DriveRight']:kind==='ORIGIN'?
      ['OriginLeftRoller','OriginRightRoller']:['LeftRoller','RightRoller'];
    const [a,b]=names.map(name=>pitch.getObjectByName(name));
    if(!a||!b)return;
    const l=local(a),r=local(b);
    // Contact of a 16.8 mm ball with the two 60 mm rollers.
    inlet=(l.x+r.x)/2-Math.sqrt((.030+.0084)**2-l.distanceToSquared(r)/4);
  }
  const light=emission(Math.round((mouth.x-inlet)*1e6)/1e6);
  light.name='FeedFluorescence';
  light.position.set(inlet,mouth.y,mouth.z);
  light.raycast=()=>{};
  // The dual-pivot arm compensates elevation below GunPitch.
  const frame=kind==='omni'?pitch.getObjectByName('GunPitch_CAD')!:pitch;
  frame.add(light);
  return light;
}
