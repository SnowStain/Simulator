import * as T from 'three';

// Local, depth-tested glow. The double strip is measured in the lamp's own
// coordinates. A single pass per face, independent of the framebuffer size.
const panel=new T.PlaneGeometry(1,1);
export function dualLights(root:T.Object3D,studio=false){
  const bar=root.getObjectByName('DualBar')!,chest=root.getObjectByName('ChestSeat')!;
  const source=bar.children.find(o=>o instanceof T.Mesh&&o.material.name==='TeamGlow') as T.Mesh<T.BufferGeometry,T.MeshStandardMaterial>;
  const light=source.material;
  const energy={value:1},colour={value:light.emissive.clone()},installed={value:0};
  const passes:T.ShaderMaterial[]=[];
  function glow(parent:T.Object3D,width:number,height:number,spacing:number,soft:number,x:number,y:number,z:number,rot:number,status=false){
    const mat=new T.ShaderMaterial({
      uniforms:{energy,colour,installed,halfSize:{value:new T.Vector2(width/2,height/2)},spacing:{value:spacing},soft:{value:soft},status:{value:status?1:0}},
      vertexShader:`
        varying vec2 local;
        void main(){
          local=position.xy;
          gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);
        }`,
      fragmentShader:`
        varying vec2 local;
        uniform vec3 colour;
        uniform vec2 halfSize;
        uniform float energy,installed,spacing,soft,status;
        void main(){
          vec2 p=local*2.*(halfSize+vec2(spacing,0.)+soft);
          p.x=abs(p.x)-spacing;
          float d=length(max(abs(p)-halfSize,0.));
          float halo=exp(-5.*d/soft);
          float white=1.-smoothstep(0.,.002,d);
          float progress=step(.5-p.y/(2.*halfSize.y),installed)*step(.001,installed)*status;
          vec3 ink=mix(colour,vec3(.06,1.,.42),progress);
          gl_FragColor=vec4(ink*halo*.62+white*(.31+.22*progress),energy);
          #include <colorspace_fragment>
        }`,
      blending:T.AdditiveBlending,transparent:true,depthWrite:false,toneMapped:false
    });
    const plane=new T.Mesh(panel,mat);
    plane.name='DualGlow';plane.scale.set(width+2*(spacing+soft),height+2*soft,1);
    plane.position.set(x,y,z);plane.rotation.y=rot;
    plane.raycast=()=>{};parent.add(plane);passes.push(mat);
  }
  glow(bar,.254,.021,0,.05,.022,.006,0,Math.PI/2);
  glow(chest,.003,.074,.068,.023,0,0,-.0105,0,true);
  // In a match, ArmourHalos batches all eight plate strips with the field.
  if(studio)for(let i=0;i<4;i++)glow(root.getObjectByName('DualPlate_'+i)!, .007,.064,.075,.035,.0025,0,0,Math.PI/2);
  root.addEventListener('removed',()=>passes.forEach(m=>m.dispose()));
  return (time:number,power:boolean,progress:number)=>{
    energy.value=power?.78+.1*Math.sin(time*5.5):0;
    installed.value=progress;
    colour.value.copy(light.emissive);
  };
}
