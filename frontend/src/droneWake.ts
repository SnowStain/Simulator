import * as THREE from 'three';
import type {Drone, TeamId} from './types';

const keep = .64;
const samples = 48;
const noPick = () => {};

// Points live in world space, but the meshes inherit visibility from the
// airframe. The map and each FPV camera can therefore hide the entire effect.
export class DroneWake {
  readonly group = new THREE.Group();
  private path = Array.from({length:samples}, () => new THREE.Vector3());
  private times = new Float64Array(samples);
  private count = 0;
  private head = 0;
  private previousTime = -Infinity;
  private generation = '';
  private shape = new THREE.InterleavedBuffer(new Float32Array(samples*12),6).setUsage(THREE.DynamicDrawUsage);
  private age = new THREE.BufferAttribute(new Float32Array(samples*2),1).setUsage(THREE.DynamicDrawUsage);
  private ribbon: THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>;
  private sparks: THREE.Points<THREE.BufferGeometry, THREE.ShaderMaterial>;
  private burst = -Infinity;
  private recovering = false;
  private lost = false;
  private landed = false;

  constructor(team:TeamId){
    const geometry = new THREE.BufferGeometry();
    const indices:number[] = [];
    for(let k=2;k<samples*2;k+=2) indices.push(k-2,k-1,k,k,k-1,k+1);
    geometry.setIndex(indices);
    geometry.setAttribute('position',new THREE.InterleavedBufferAttribute(this.shape,3,0));
    geometry.setAttribute('tangentDir',new THREE.InterleavedBufferAttribute(this.shape,3,3));
    geometry.setAttribute('age',this.age);
    const glow = {transparent:true, depthWrite:false, blending:THREE.AdditiveBlending, toneMapped:false};
    this.ribbon = new THREE.Mesh(geometry,new THREE.ShaderMaterial({
      ...glow,side:THREE.DoubleSide,forceSinglePass:true,
      uniforms:{tint:{value:new THREE.Color(team==='red'?'#ff3920':'#008aff')},time:{value:0}},
      vertexShader:`
        attribute vec3 tangentDir;
        attribute float age;
        varying vec2 coords;
        void main(){
          float side = mod(float(gl_VertexID),2.) * 2. - 1.;
          vec3 ortho = cross(tangentDir, cameraPosition - position);
          ortho /= max(length(ortho), 0.00001);
          vec4 eye = viewMatrix * vec4(position,1.);
          float width = clamp(-eye.z * .0028,.038,.105) * (1. - .85*age);
          coords = vec2(side,age);
          gl_Position = projectionMatrix * viewMatrix * vec4(position + side*ortho*width,1.);
        }`,
      fragmentShader:`
        uniform vec3 tint;
        uniform float time;
        varying vec2 coords;
        void main(){
          float x = abs(coords.x);
          float fade = pow(max(0.,1.-coords.y),1.6);
          float wave = pow(.5+.5*cos(15.*coords.y - 12.*time),4.);
          float line = exp(-x*x*90.);
          float halo = (.78*exp(-x*x*5.)+.22*exp(-x*x*2.))*(1.-smoothstep(.8,1.,x));
          vec3 light = tint * (.55 + .32*wave) + vec3(.56)*line*(.5+.5*wave);
          gl_FragColor = vec4(light,fade*(.32*halo+.24*line));
          #include <colorspace_fragment>
        }`
    }));
    const burstGeometry = new THREE.BufferGeometry();
    const velocities:number[]=[];
    for(let i=0;i<20;i++){
      const a=i*2.39996, speed=.36+i%6*.22;
      velocities.push(Math.cos(a)*speed,.4+(i*7%11)*.14,Math.sin(a)*speed);
    }
    burstGeometry.setAttribute('position',new THREE.Float32BufferAttribute(velocities,3));
    this.sparks = new THREE.Points(burstGeometry,new THREE.ShaderMaterial({
      ...glow,uniforms:{origin:{value:new THREE.Vector3()},elapsed:{value:0}},
      vertexShader:`
        uniform vec3 origin;
        uniform float elapsed;
        void main(){
          vec3 xyz = origin + position*elapsed;
          xyz.y -= 4.905*elapsed*elapsed;
          vec4 eye = viewMatrix * vec4(xyz,1.);
          gl_Position = projectionMatrix * eye;
          gl_PointSize = clamp(30./max(.1,-eye.z),2.,10.);
        }`,
      fragmentShader:`
        uniform float elapsed;
        void main(){
          float falloff = max(0.,1.-2.*length(gl_PointCoord-.5));
          gl_FragColor = vec4(1.,.54+falloff*.38,.16+.5*falloff,falloff*(1.-elapsed/.34));
        }`
    }));
    for(const mesh of [this.ribbon,this.sparks]){
      mesh.visible=false;
      mesh.frustumCulled=false;
      mesh.raycast=noPick;
      mesh.renderOrder=3;
      this.group.add(mesh);
    }
  }

  update(d:Drone, point:THREE.Vector3, now:number, generation:string){
    const oldHead=this.head,oldCount=this.count,oldTime=this.previousTime;
    const reset = generation!==this.generation || now<this.previousTime || now-this.previousTime>keep;
    const recovering=d.flight_phase==='recover', lost=d.state==='disabled', landed=lost&&!!d.grounded;
    if(reset){
      this.count=0;
      this.burst=-Infinity;
    }else if((recovering&&!this.recovering)||(lost&&!this.lost)||(landed&&!this.landed)){
      this.burst=now;
      this.sparks.material.uniforms.origin.value.copy(point);
    }
    this.recovering=recovering;
    this.lost=lost;
    this.landed=landed;
    this.generation=generation;
    this.previousTime=now;
    this.sparks.visible=now-this.burst<.34;
    this.sparks.material.uniforms.elapsed.value=now-this.burst;
    while(this.count && now-this.times[(this.head+samples-this.count+1)%samples]>keep) this.count--;
    if(d.state==='docked') this.count=0;
    if(d.state==='flying' && Math.hypot(d.vx,d.vy,d.vz)>.12){
      if(!this.count || (now-this.times[this.head]>=1/72 && point.distanceToSquared(this.path[this.head])>.000025)){
        this.head=(this.head+1)%samples;
        this.count=Math.min(samples,this.count+1);
        this.path[this.head].copy(point);
        this.times[this.head]=now;
      }
    }
    this.ribbon.visible=this.count>1;
    if(!this.ribbon.visible)return;
    // Preserve the original 72 Hz sample rule. Between samples the shape
    // stays fixed but every live vertex still fades with simulation time.
    const changed=oldHead!==this.head||oldCount!==this.count;
    if(!changed && now===oldTime)return;
    const vertices=this.shape.array,ages=this.age.array;
    for(let j=0;j<this.count;j++){
      const index=(this.head+samples-j)%samples;
      ages[j*2]=ages[j*2+1]=(now-this.times[index])/keep;
      if(!changed)continue;
      const p=this.path[index],k=j*12;
      const newer=j===0?p:this.path[(index+1)%samples];
      const older=j===this.count-1?p:this.path[(index+samples-1)%samples];
      vertices[k]=vertices[k+6]=p.x;vertices[k+1]=vertices[k+7]=p.y;vertices[k+2]=vertices[k+8]=p.z;
      vertices[k+3]=vertices[k+9]=newer.x-older.x;
      vertices[k+4]=vertices[k+10]=newer.y-older.y;
      vertices[k+5]=vertices[k+11]=newer.z-older.z;
    }
    if(changed){
      this.shape.clearUpdateRanges();this.shape.addUpdateRange(0,this.count*12);this.shape.needsUpdate=true;
      this.ribbon.geometry.setDrawRange(0,(this.count-1)*6);
    }
    this.age.clearUpdateRanges();this.age.addUpdateRange(0,this.count*2);this.age.needsUpdate=true;
    this.ribbon.material.uniforms.time.value=now;
  }

  dispose(){
    for(const mesh of [this.ribbon,this.sparks]){
      mesh.geometry.dispose();
      mesh.material.dispose();
    }
  }
}
