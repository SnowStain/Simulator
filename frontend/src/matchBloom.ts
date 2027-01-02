import * as T from 'three';

// Optical scatter comes from the exposed image, after opaque depth, nets,
// transparent effects and local light transport, before scope glass and HUD.
// Do not re-render the match or keep a history across cuts and blackouts.
export function matchBloom(simple:boolean){
  const size=new T.Vector2();
  const source={value:null as T.FramebufferTexture|null};
  const hot=new T.WebGLRenderTarget(1,1,{depthBuffer:false,generateMipmaps:true,minFilter:T.LinearMipmapLinearFilter});
  const haze=new T.WebGLRenderTarget(1,1,{depthBuffer:false});
  const uniforms={uExposureImage:source,uMatchHighlights:{value:hot.texture},uScatter:{value:haze.texture},
    uSpread:{value:0}};
  const geometry=new T.PlaneGeometry(2,2),eye=new T.OrthographicCamera(-1,1,1,-1,0,1);
  function pass(name:string,fragment:string){
    const material=new T.ShaderMaterial({
      name,uniforms,toneMapped:false,depthTest:false,depthWrite:false,
      vertexShader:`varying vec2 p;
        void main(){p=uv;gl_Position=vec4(position.xy,0.,1.);}`,
      fragmentShader:'varying vec2 p;\n'+fragment
    });
    const scene=new T.Scene(),quad=new T.Mesh(geometry,material);
    quad.frustumCulled=false;scene.add(quad);
    return {scene,material};
  }
  const mask=pass('Match highlights',`
    uniform sampler2D uExposureImage;
    vec3 energy(vec2 at){
      // The canvas is already sRGB. Gate each pixel BEFORE averaging so
      // a one-pixel LED survives beside a black bezel. Give near-white
      // reflections less weight and leave the pale RMUL mat below the knee.
      vec3 c=texture2D(uExposureImage,at).rgb;
      float peak=max(max(c.r,c.g),c.b);
      float tint=smoothstep(.09,.46,peak-min(min(c.r,c.g),c.b));
      float knee=mix(.966,.906,tint);
      float heat=smoothstep(knee,1.,peak)*mix(.22,1.,tint);
      return c*c*heat;
    }
    void main(){
      vec2 d=.5/vec2(textureSize(uExposureImage,0));
      gl_FragColor=vec4(.25*(energy(p-d)+energy(p+d)+energy(p+vec2(-d.x,d.y))+energy(p+vec2(d.x,-d.y))),1.);
    }`);
  const blur=pass('Match scatter',`
    uniform sampler2D uMatchHighlights;
    uniform float uSpread;
    vec3 gatherLight(float level){
      vec2 d=vec2(.55,-.55)*exp2(level)/vec2(textureSize(uMatchHighlights,0));
      return .25*(textureLod(uMatchHighlights,p+d.xx,level).rgb+textureLod(uMatchHighlights,p+d.xy,level).rgb
        +textureLod(uMatchHighlights,p+d.yx,level).rgb+textureLod(uMatchHighlights,p+d.yy,level).rgb);
    }
    void main(){
      vec3 nearLight=gatherLight(max(0.,uSpread+1.25));
      vec3 farLight=gatherLight(max(0.,uSpread+3.8));
      // Broader, weaker skirt around a cluster of diodes. Preserve the
      // colour of overlapping red and blue sources independently.
      vec3 glow=.46*nearLight+1.68*farLight;
      gl_FragColor=vec4(glow/(1.+glow*2.15),1.);
    }`);
  const overlay=pass('Match bloom',`
    uniform sampler2D uScatter;
    void main(){gl_FragColor=vec4(texture2D(uScatter,p).rgb,0.);}`);
  // Screen blend only into the remaining headroom. The canvas alpha and
  // the resolved depth buffer are preserved for the subsequent lens pass.
  Object.assign(overlay.material,{transparent:true,blending:T.CustomBlending,blendSrc:T.OneFactor,
    blendDst:T.OneMinusSrcColorFactor,blendSrcAlpha:T.ZeroFactor,blendDstAlpha:T.OneFactor});
  const passes=[mask,blur,overlay];
  // Transparent world effects end before the floating damage labels (27)
  // and HP strips (28+). A zero-vertex render item marks that boundary
  // without a second traversal or an additional world draw.
  const gate=new T.Mesh(new T.BufferGeometry(),new T.MeshBasicMaterial({
    transparent:true,colorWrite:false,depthWrite:false,depthTest:false
  }));
  gate.geometry.setAttribute('position',new T.Float32BufferAttribute([],3));
  gate.frustumCulled=false;gate.renderOrder=26;gate.raycast=()=>{};
  let captured=false;
  function capture(gl:T.WebGLRenderer){
    gl.getDrawingBufferSize(size);
    const {x:w,y:h}=size;
    if(w<4||h<4||gl.getRenderTarget())return;
    const image=source.value;
    if(!image||image.image.width!==w||image.image.height!==h){
      image?.dispose();
      source.value=new T.FramebufferTexture(w,h);
      hot.setSize(Math.ceil(w/2),Math.ceil(h/2));
      const step=simple?6:3;
      haze.setSize(Math.ceil(w/step),Math.ceil(h/step));
      uniforms.uSpread.value=Math.log2(h/1080);
    }
    gl.copyFramebufferToTexture(source.value!);
    captured=true;
  }
  gate.onBeforeRender=capture;
  function draw(gl:T.WebGLRenderer){
    if(gl.getRenderTarget())return;
    // A command camera can supply a resolved video image instead of a
    // world pass. It has no in-world labels to exclude.
    if(!captured)capture(gl);
    if(!captured)return;
    captured=false;
    const clear=gl.autoClear,auto=gl.info.autoReset;
    gl.autoClear=false;gl.info.autoReset=false;
    try{
      gl.setRenderTarget(hot);gl.render(mask.scene,eye);
      gl.setRenderTarget(haze);gl.render(blur.scene,eye);
      gl.setRenderTarget(null);gl.render(overlay.scene,eye);
    }finally{
      if(gl.getRenderTarget())gl.setRenderTarget(null);
      gl.autoClear=clear;gl.info.autoReset=auto;
    }
  }
  return {gate,begin(enabled:boolean){captured=false;gate.visible=enabled;},draw,
    warm(gl:T.WebGLRenderer){for(const p of passes)void gl.compileAsync(p.scene,eye);},dispose(){
    source.value?.dispose();source.value=null;
    gate.geometry.dispose();gate.material.dispose();
    geometry.dispose();hot.dispose();haze.dispose();
    for(const p of passes)p.material.dispose();
  }};
}
