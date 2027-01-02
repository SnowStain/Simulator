const {test}=require('node:test'),assert=require('node:assert/strict');
// Use the same Three module instance as the TS imports for instanceof.
const path=require('node:path');
const T=require(path.join(path.dirname(require.resolve('three')),'three.module.js'));
const {firstPersonBlur}=require('../frontend/src/firstPersonBlur.ts');
const {matchBloom}=require('../frontend/src/matchBloom.ts');
const {grainNormals}=require('../frontend/src/fieldSurfaces.ts');
const {lightVolumes}=require('../frontend/src/workingLights.tsx');
const {hallCues}=require('../frontend/src/hallCues.ts');
const {bindVenueMetal}=require('../frontend/src/metalReflections.ts');
const {decodeOptions}=require('../frontend/src/player/options.ts');

test('match bloom resolves the visible frame once, preserves depth and never leaks a target across cuts',()=>{
  for(const simple of [false,true]){
    const lens=matchBloom(simple),calls=[];
    let target=null,width=1919,last,copies=0,released=0;
    const gl={autoClear:true,info:{autoReset:true},getDrawingBufferSize:v=>v.set(width,1080),
      setRenderTarget(t){target=t;},getRenderTarget:()=>target,
      copyFramebufferToTexture(image){
        assert.equal(target,null);
        assert.equal(image.image.width,width);
        if(image!==last)image.addEventListener('dispose',()=>released++);
        last=image;copies++;
      },
      render(scene){
        const m=scene.children[0].material;
        assert.equal(m.depthWrite,false);assert.equal(m.depthTest,false);
        assert.equal(gl.autoClear,false);assert.equal(gl.info.autoReset,false);
        assert.equal(m.uniforms.uExposureImage.value,last);
        if(target)assert.equal(target.depthBuffer,false);
        else assert.equal(m.blendDst,T.OneMinusSrcColorFactor);
        calls.push([m.name,target?.width]);
      }};
    lens.begin(true);
    assert.equal(lens.gate.renderOrder,26);
    lens.gate.onBeforeRender(gl);
    assert.equal(copies,1);
    lens.draw(gl);
    assert.equal(copies,1);
    assert.deepEqual(calls,[['Match highlights',960],['Match scatter',simple?320:640],['Match bloom',undefined]]);
    lens.draw(gl);assert.equal(copies,2);assert.equal(released,0);
    target={};lens.draw(gl);assert.equal(copies,2);
    target=null;width=1280;lens.draw(gl);assert.equal(released,1);
    gl.render=()=>{throw Error('interrupted');};
    assert.throws(()=>lens.draw(gl),/interrupted/);
    assert.equal(target,null);assert.equal(gl.autoClear,true);assert.equal(gl.info.autoReset,true);
    lens.dispose();assert.equal(released,2);
  }
});

test('first-person exposure follows the drawn lens and resets on cuts, seeks and pauses',()=>{
  const pass=firstPersonBlur('standard'),eye=new T.PerspectiveCamera(64,1.6,.01,160);
  const feed={generation:'round',paused:false,frame:{status:'running',time:1,robots:[{id:'red-3',z:.1},{id:'blue-4',z:0}]}};
  let now=0,copies=0,disposed=0,last,uniforms,width=1440;
  const gl={
    autoClear:true,info:{autoReset:true},getDrawingBufferSize:v=>v.set(width,900),
    copyFramebufferToTexture(tex){
      assert.equal(tex.image.width,width);
      if(tex!==last)tex.addEventListener('dispose',()=>disposed++);
      last=tex;copies++;
    },
    render(scene){
      assert.equal(gl.autoClear,false);assert.equal(gl.info.autoReset,false);
      uniforms=scene.children[0].material.uniforms;
    }
  };
  eye.position.y=.6;
  function draw(id='red-3',ms=10){
    eye.updateMatrixWorld();now+=ms;
    return pass.draw(gl,eye,feed,id,now);
  }
  assert.equal(draw(),false);
  assert.equal(draw(),false);
  eye.rotation.y=.04;assert.equal(draw(),true);
  assert.ok(uniforms.eyeToPrevious.value.elements[8]>.03);
  assert.equal(uniforms.ground.value.w,.5);
  assert.equal(uniforms.exposure.value,.6);
  assert.equal(gl.autoClear,true);assert.equal(gl.info.autoReset,true);
  eye.position.x=.06;assert.equal(draw(),true);
  assert.ok(uniforms.eyeToPrevious.value.elements[12]>.05);
  assert.equal(draw(),false);
  eye.rotation.y=.08;assert.equal(draw('blue-4'),false);
  assert.equal(draw(''),false);
  assert.equal(draw(),false);
  feed.paused=true;eye.rotation.y+=.04;assert.equal(draw(),false);
  feed.paused=false;assert.equal(draw(),false);
  feed.frame.time=.6;eye.rotation.y+=.04;assert.equal(draw(),false);
  feed.generation='new';eye.rotation.y+=.04;assert.equal(draw(),false);
  eye.rotation.y+=.04;assert.equal(draw('red-3',120),false);
  eye.position.x+=3;assert.equal(draw(),false);
  eye.rotation.y+=1;assert.equal(draw(),false);
  width=960;eye.rotation.y+=.04;assert.equal(draw(),false);
  eye.rotation.y+=.04;assert.equal(draw(),true);
  assert.equal(copies,3);assert.equal(disposed,1);
  gl.render=()=>{throw Error('lost')};
  eye.rotation.y+=.04;assert.throws(()=>draw(),/lost/);
  assert.equal(gl.info.autoReset,true);assert.equal(gl.autoClear,true);
  pass.dispose();assert.equal(disposed,2);
});

test('motion setting survives old preferences and disabled blur never copies the canvas',()=>{
  assert.equal(decodeOptions({}).motionBlur,'standard');
  for(const motionBlur of ['off','light','standard'])assert.equal(decodeOptions({motionBlur}).motionBlur,motionBlur);
  const pass=firstPersonBlur('off');
  assert.equal(pass.draw({},null,{frame:{status:'running'}},'red-3',100),false);
  pass.dispose();
});

test('grain slopes wrap across both tile edges and only cavities lose ambient visibility',()=>{
  const heights=new Float32Array(16);heights[0]=1;
  const map=grainNormals(heights,4),data=map.image.data;
  assert.ok(map.flipY&&map.generateMipmaps&&map.wrapS===T.RepeatWrapping&&map.wrapT===T.RepeatWrapping);
  assert.ok(data[4]>128&&data[12]<128);
  assert.ok(data[17]<128&&data[49]>128);
  assert.equal(data[3],255);assert.ok(data[7]<255);
  assert.deepEqual([...data.slice(40,44)],[128,128,255,255]);
  for(let j=0;j<16;j++){
    const v=[0,1,2].map(k=>data[4*j+k]/127.5-1);
    assert.ok(Math.abs(Math.hypot(...v)-1)<.01);
  }
  map.dispose();
});

test('shafts share one depth-tested batch at the ceiling emitters and cannot intercept picks',()=>{
  const cues=hallCues(),lamps=[-5,16.92,4,5,16.92,-4],beams=lightVolumes(lamps,cues);
  assert.equal(beams.count,2);assert.equal(beams.material.uniforms.uHallCue,cues.uHallCue);
  assert.ok(beams.material.depthTest&&!beams.material.depthWrite);
  const transform=new T.Matrix4();beams.getMatrixAt(1,transform);
  assert.ok(new T.Vector3().setFromMatrixPosition(transform).distanceTo(new T.Vector3(...lamps.slice(3)))<1e-5);
  const hits=[];beams.raycast(new T.Raycaster(),hits);assert.deepEqual(hits,[]);
  beams.dispose();beams.geometry.dispose();beams.material.dispose();
});

test('only arena metal receives the planar panel reflection and restores the original material on exit',()=>{
  const root=new T.Group(),atlas={value:new T.Texture()};
  const materials=['FieldAlloy','EdgeFrame','VentGrid','MeasuredField','RedFieldPaint','TeamGlowStep27']
    .map(name=>new T.MeshStandardMaterial({name}));
  const geometry=new T.BoxGeometry();
  for(const m of materials)root.add(new T.Mesh(geometry,m));
  const keys=materials.map(m=>m.customProgramCacheKey());
  const restore=bindVenueMetal(root,atlas,false,true);
  materials.forEach((m,i)=>{
    const shader={...T.ShaderLib.standard,uniforms:{}};
    m.onBeforeCompile(shader);
    assert.equal(shader.uniforms.uVenueAtlas,i<3?atlas:undefined);
    assert.equal(shader.fragmentShader.includes('distanceToBoard'),i<3);
  });
  restore();
  assert.deepEqual(materials.map(m=>m.customProgramCacheKey()),keys);
  for(const m of materials)m.dispose();
  geometry.dispose();atlas.value.dispose();
});
