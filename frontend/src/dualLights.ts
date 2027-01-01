import * as T from 'three';

// Local, depth-tested glow. The double strip is measured in the lamp's own
// coordinates. A single pass per face, independent of the framebuffer size.
const panel=new T.PlaneGeometry(1,1);
export function dualLights(root:T.Object3D,studio=false){
  const bar=root.getObjectByName('DualBar')!,chest=root.getObjectByName('ChestSeat')!;
  const source=bar.children.find(o=>o instanceof T.Mesh&&o.material.name==='TeamGlow') as T.Mesh<T.BufferGeometry,T.MeshStandardMaterial>;
  const light=source.material;
  const nominal=light.emissiveIntensity;
  const energy={value:1},colour={value:light.emissive.clone()},installed={value:0};
  // The chest and the armour retain team colour during LI01 protection.
  const team={value:light.emissive.clone()};
  const passes:T.ShaderMaterial[]=[];
  function glow(parent:T.Object3D,width:number,height:number,spacing:number,soft:number,x:number,y:number,z:number,rot:number,status=false){
    const mat=new T.ShaderMaterial({
      uniforms:{energy,colour:parent===bar?colour:team,installed,halfSize:{value:new T.Vector2(width/2,height/2)},spacing:{value:spacing},soft:{value:soft},status:{value:status?1:0}},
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
        #ifdef LI01
          uniform float barLevel;
        #endif
        void main(){
          vec2 p=local*2.*(halfSize+vec2(spacing,0.)+soft);
          #ifdef LI01
            // The panel's +X points right on the face. Limit the bloom
            // to the lit interval, using the main lens's live HP uniform.
            if(barLevel<=0.)discard;
            p.x=max(-p.x,p.x+2.*halfSize.x*(1.-barLevel));
          #else
            p.x=abs(p.x)-spacing;
          #endif
          float d=length(max(abs(p)-halfSize,0.));
          float r=d/soft;
          float halo=(1.13*exp(-4.9*r)+.27*exp(-2.15*r))*(1.-smoothstep(.75,1.,r));
          float white=1.-smoothstep(0.,.002,d);
          float progress=step(.5-p.y/(2.*halfSize.y),installed)*step(.001,installed)*status;
          vec3 ink=mix(colour,vec3(.06,1.,.42),progress);
          #ifdef LI01
            gl_FragColor=vec4(ink*halo*.22+white*.09,energy);
          #else
            gl_FragColor=vec4(ink*halo*.62+white*(.40+.22*progress),energy);
          #endif
          #include <colorspace_fragment>
        }`,
      blending:T.AdditiveBlending,transparent:true,depthWrite:false,toneMapped:false
    });
    if(parent===bar&&source.name==='LightBarMain'){
      mat.defines={LI01:1};
      mat.uniforms.barLevel=source.userData.li01Level;
      mat.polygonOffset=true;
      mat.polygonOffsetUnits=-1;
    }
    const plane=new T.Mesh(panel,mat);
    plane.name='DualGlow';plane.scale.set(width+2*(spacing+soft),height+2*soft,1);
    plane.position.set(x,y,z);plane.rotation.y=rot;
    plane.raycast=()=>{};parent.add(plane);passes.push(mat);
  }
  // Use the prepared face, including its own offset on the inclined support.
  // The physical diffuser provides the solid colour. Keep only soft spill here.
  if(source.name==='LightBarMain'){
    const g=source.geometry;
    if(!g.boundingBox)g.computeBoundingBox();
    const size=g.boundingBox!.getSize(new T.Vector3());
    glow(bar,size.z,size.y,0,.05,source.position.x+g.boundingBox!.max.x,source.position.y,source.position.z,Math.PI/2);
  }else glow(bar,.254,.021,0,.05,.022,.006,0,Math.PI/2);
  glow(chest,.003,.074,.068,.023,0,0,-.0105,0,true);
  // Match and studio both use the original CAD pair for each plate.
  root.addEventListener('removed',()=>passes.forEach(m=>m.dispose()));
  return (time:number,power:boolean,progress:number)=>{
    energy.value=power?(studio?.74+.025*Math.cos(time*4*Math.PI):Math.min(1,.72*light.emissiveIntensity/nominal)):0;
    installed.value=progress;
    colour.value.copy(light.emissive);
  };
}
