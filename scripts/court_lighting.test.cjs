const {test}=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),ts=require('typescript');
const THREE=require('three');
const deps={three:THREE,'./levelArt':require('../frontend/src/levelArt.ts'),'./pilotHud':require('../frontend/src/pilotHud.ts')};
function load(name,append=''){
  const scope={exports:{},require:id=>deps[id]??require(id),performance};
  const source=fs.readFileSync(path.join(__dirname,'../frontend/src',name),'utf8');
  vm.runInNewContext(ts.transpileModule(source+append,{compilerOptions:{
    module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX,
  }}).outputText,scope);
  return scope.exports;
}
deps['../mobile/device']=deps['./mobile/device']=load('mobile/device.ts');
for(const name of ['collisionFlashes','player/options','fieldOcclusion','terrain','world','lightStrips','robotSignals','hallCues'])deps['./'+name]=load(name+'.ts');
const {fieldRelief}=deps['./fieldOcclusion'];
deps['./fieldGrain']=load('fieldGrain.ts');
const {setFieldSurface}=load('fieldSurfaces.ts');
deps['./vehicleLight']=load('vehicleLight.ts');
const {fieldLighting}=load('courtLighting.tsx');
const {hallCues,setHallCues,matchWhiteBalance}=deps['./hallCues'];

for(const low of [false,true])test('vehicle LED transport follows the lit window and receiving body, low='+low,()=>{
  const light=deps['./vehicleLight'].vehicleLight(low);
  const batch=deps['./lightStrips'].stripBatch(24,{value:1},light.emit);
  const v=(x,y,z)=>new THREE.Vector3(x,y,z),red=new THREE.Color(1,.03,.02),blue=new THREE.Color(.02,.16,1);
  const roots=['red-3','blue-3','red-7'].map(id=>{
    const m=new THREE.MeshStandardMaterial(),root=new THREE.Mesh(new THREE.BoxGeometry(),m);
    const old=m.onBeforeCompile,release=light.bind(id,root);
    const shader={...THREE.ShaderLib.standard,uniforms:{}};
    m.onBeforeCompile(shader);
    assert.ok(shader.fragmentShader.includes('RE_Direct(directLight'));
    const u=shader.uniforms;
    return {id,count:u.uNeighbourCount,data:u.uNeighbourLamps,dispose(){
      release();assert.equal(m.onBeforeCompile,old);m.dispose();root.geometry.dispose();
    }};
  });
  const [left,right,ally]=roots,pose=new THREE.Matrix4();
  const fire=(id,c,sign=1)=>{
    light.select(id);
    batch.add(pose,v(0,.14,0),v(0,.20,0),v(0,0,.004*sign),c,.85);
  };
  const place=(lit=true,x=.6)=>{
    light.reset();batch.commit();
    light.pose(left.id,v(-.25,0,0),.25,lit);
    light.pose(right.id,v(x,0,0),.25,true);
    light.pose(ally.id,v(.6,0,.65),.24,true);
  };
  try{
    place();fire(left.id,red);
    assert.equal(left.count.value,0);assert.equal(right.count.value,1);assert.equal(ally.count.value,1);
    assert.ok(ally.data.value[8]>ally.data.value[10]);
    pose.makeTranslation(.42,0,0);fire(right.id,blue,-1);
    assert.equal(left.count.value,1);assert.ok(left.data.value[10]>left.data.value[8]);
    assert.equal(ally.count.value,2);
    assert.ok(Math.abs(ally.data.value[12]-.42)<1e-5);
    pose.identity();place(false);fire(left.id,red);
    assert.equal(right.count.value,0);
    place();fire(left.id,red,-1);assert.equal(right.count.value,0);
    place(true,2);fire(left.id,red);assert.equal(right.count.value,0);
    place();light.pose(ally.id,v(.29,0,0),.22,false);fire(left.id,red);
    assert.equal(right.count.value,0);assert.equal(ally.count.value,1);
    const heights=new Uint8Array(128*128);
    const map=new THREE.DataTexture(heights,128,128,THREE.RedFormat);
    try{
      light.relief({map,scale:v(.5,2,.5)});
      for(let z=0;z<128;z++)heights.fill(96,128*z+73,128*z+80);
      place();fire(left.id,red);assert.equal(right.count.value,0);
      heights.fill(96);place();fire(left.id,red);assert.equal(right.count.value,1);
      heights.fill(0);place();
      const panel=new THREE.MeshStandardMaterial({emissive:blue});
      light.select(left.id);light.panel(pose.makeRotationY(Math.PI/2),panel);
      assert.equal(right.count.value,1);assert.ok(right.data.value[4]>.99);
      panel.dispose();
      pose.identity();for(let j=0;j<22;j++)fire(left.id,red);
      assert.equal(right.count.value,low?8:16);
      light.reset();assert.equal(right.count.value,0);
    }finally{map.dispose();}
  }finally{for(const root of roots)root.dispose();batch.dispose();}
});

test('both venues keep match light across camera cuts, countdown, pauses and replay seeks',()=>{
  for(const lens of [false,true]){
    assert.equal(matchWhiteBalance('ready','countdown',lens),1);
    assert.equal(matchWhiteBalance('running',undefined,lens),1);
    assert.equal(matchWhiteBalance('finished',undefined,lens),0);
    assert.equal(matchWhiteBalance(undefined,undefined,lens),0);
    assert.equal(matchWhiteBalance('ready','self_check',lens),Number(lens));
  }
  assert.equal(matchWhiteBalance('ready',undefined,false),0);
});

test('walk-on, inspection and countdown use the announced clock and support reduced motion',()=>{
  const c=hallCues(),f={time:0,status:'ready',winner:null};
  const stage={stage:'self_check',duration:38,remaining:27,lineup:true};
  const cue=c.uHallCue.value;
  setHallCues(c,f,stage,{kind:'open'},false);
  assert.equal(cue.y,1);assert.equal(cue.x,11);
  setHallCues(c,f,stage,{kind:'open'},true);
  assert.equal(cue.y,1);assert.equal(cue.x,0);
  setHallCues(c,f,stage,{kind:'robot',team:'red'},false);
  assert.equal(cue.x,11);assert.equal(cue.z,-1);
  assert.ok(cue.y<.8);
  const show=cue.y;
  setHallCues(c,f,stage,{kind:'team',team:'blue'},false);
  assert.equal(cue.z,1);
  setHallCues(c,f,{...stage,lineup:false},undefined,false);
  assert.equal(cue.z,0);assert.ok(cue.y<show);
  const count={stage:'countdown',duration:5,remaining:2};
  setHallCues(c,f,count,undefined,false);
  assert.equal(cue.w,1);
  setHallCues(c,f,count,undefined,true);
  assert.equal(cue.x,0);assert.equal(cue.w,0);
  setHallCues(c,f,{...count,remaining:0},undefined,false);
  const last=cue.clone();
  setHallCues(c,{...f,status:'running'},null,undefined,false);
  assert.equal(cue.y,last.y);assert.equal(cue.w,last.w);
});

test('final wash follows the verdict, holds in history and clears on a seek or manual stop',()=>{
  const c=hallCues(),wash=c.uFinalWash.value;
  const play={time:15,status:'running',winner:null},end={...play,status:'finished',winner:'red'};
  setHallCues(c,play,null,undefined,false);
  const live=c.uHallCue.value.clone();
  setHallCues(c,end,null,undefined,false,0);
  assert.equal(wash.w,0);
  setHallCues(c,end,null,undefined,false,1);
  assert.ok(wash.x>wash.z&&wash.w===1);
  setHallCues(c,{...end,winner:'blue'},null,undefined,false);
  assert.ok(wash.z>wash.x&&wash.w>0);
  const hold=wash.clone();
  setHallCues(c,{...end,winner:'blue'},null,undefined,true,0);
  assert.ok(wash.equals(hold));
  setHallCues(c,{...end,winner:null},null,undefined,false);
  assert.ok(wash.x>wash.y&&wash.y>wash.z&&wash.w<hold.w);
  setHallCues(c,{...end,reason:'stopped'},null,undefined,false);
  assert.equal(wash.w,0);
  setHallCues(c,play,null,undefined,false);
  assert.equal(wash.lengthSq(),0);assert.ok(live.equals(c.uHallCue.value));
});

test('hall and both field shaders share cues without tinting local plate spill',()=>{
  const {hallSkin}=load('hallSkin.ts'),grain=new THREE.Texture();
  const relief=fieldRelief(new THREE.Group(),4,2);
  for(const low of [true,false]){
    const lighting=fieldLighting(2,low),mat=new THREE.MeshStandardMaterial();
    const hall=hallSkin(grain,lighting.cues);
    lighting.bind(mat,{relief,grain},'rubber');
    const wall={...THREE.ShaderLib.basic,uniforms:{}},floor={...THREE.ShaderLib.standard,uniforms:{}};
    mat.onBeforeCompile(floor);hall.onBeforeCompile(wall);
    for(const k of ['uHallCue','uFinalWash','uDriverView']){
      assert.equal(wall.uniforms[k],lighting.cues[k]);assert.equal(floor.uniforms[k],wall.uniforms[k]);
    }
    const src=floor.fragmentShader;
    // Low and full lighting share the printed atlas. Filter its magnified
    // texels before albedo grading, never the chassis spill or the HUD.
    const filter=src.indexOf('textureLod(map,');
    assert.ok(filter>src.indexOf('#include <map_fragment>')&&filter<src.indexOf('float chroma='));
    assert.ok(src.includes('fwidth(vMapUv)')&&src.includes('if(closeUp>0.)'));
    assert.equal(lighting.cues.uDriverView.value,0);
    assert.ok(src.includes('if(uDriverView>0.)')&&wall.fragmentShader.includes('if(uDriverView>0.)'));
    lighting.cues.uDriverView.value=matchWhiteBalance('running',undefined,false);
    assert.equal(floor.uniforms.uDriverView.value,1);
    assert.equal(wall.uniforms.uDriverView.value,1);
    assert.ok(src.indexOf('if(uFinalWash.w>0.')>0&&src.indexOf('if(uFinalWash.w>0.')<src.indexOf('vec3 spill='));
    mat.dispose();hall.dispose();
  }
  grain.dispose();relief.map.dispose();
});

test('control stripes only modify the RMUL mat pigment before illumination and contact shadows',()=>{
  const relief=fieldRelief(new THREE.Group(),12,8),grain=new THREE.Texture();
  const markings={bounds:[new THREE.Vector4(0,.01,0,1.5)],colors:[new THREE.Color('#77e8a0')]};
  for(const low of [true,false]){
    const lighting=fieldLighting(6,low);
    for(const [league,kind] of [[true,'rubber'],[true,'aggregate'],[false,'rubber']]){
      const m=new THREE.MeshStandardMaterial();
      lighting.bind(m,{relief,grain,stepFloor:true,league,markings},kind);
      const shader={...THREE.ShaderLib.standard,uniforms:{}};
      m.onBeforeCompile(shader);
      const src=shader.fragmentShader;
      assert.equal(shader.uniforms.uControlPaint?.value,league&&kind==='rubber'?markings.colors:undefined);
      assert.ok(!src.includes('uZoneColor')&&!src.includes('ZONE_LIGHTS'));
      if(shader.uniforms.uControlPaint){
        assert.equal(shader.uniforms.uControlBounds.value,markings.bounds);
        const i=src.indexOf('paint=mix(paint,uControlPaint[j]');
        assert.ok(i>0&&i<src.indexOf('diffuseColor.rgb=paint'));
        assert.ok(src.lastIndexOf('uControlPaint')<src.indexOf('vec3 spill='));
      }
      m.dispose();
    }
  }
  grain.dispose();relief.map.dispose();
});

test('only the detailed RMUL path reads the live display, both use its field bake',()=>{
  const relief=fieldRelief(new THREE.Group(),12,8),grain=new THREE.Texture(),aoMap=new THREE.Texture();
  for(const low of [true,false]){
    const lighting=fieldLighting(6,low);
    for(const league of [true,false]){
      const mat=new THREE.MeshStandardMaterial({aoMap});
      lighting.bind(mat,{relief,grain,stepFloor:true,league},'rubber');
      const shader={...THREE.ShaderLib.standard,uniforms:{}};
      mat.onBeforeCompile(shader);
      assert.equal(shader.uniforms.uDriverView,lighting.cues.uDriverView);
      for(const onboard of [true,false]){
        lighting.cues.uDriverView.value=matchWhiteBalance('running',undefined,onboard);
        assert.equal(shader.uniforms.uDriverView.value,1);
      }
      assert.ok(shader.fragmentShader.includes('energy*uLightState[i].rgb+plateEnergy'));
      assert.equal(shader.fragmentShader.includes('texture2D(aoMap,vAoMapUv)'),league);
      assert.equal(shader.vertexShader.includes('vLeagueGloss=leagueGloss'),league&&!low);
      assert.equal(shader.uniforms.uLeagueScreen,league&&!low?lighting.screen.map:undefined);
      assert.equal(shader.uniforms.uLeagueCentre,league&&!low?lighting.screen.centre:undefined);
      mat.dispose();
    }
  }
  grain.dispose();aoMap.dispose();relief.map.dispose();
});

test('RMUL and RMUC use the same live key, fill and sky without sharing the shadow frustum',()=>{
  let tick;
  const scene=new THREE.Scene();
  deps.react={useMemo:fn=>fn(),useLayoutEffect:()=>{},useRef:current=>({current})};
  deps['@react-three/fiber']={useThree:()=>({scene}),useFrame:fn=>{tick=fn;}};
  try{
    const {CourtLighting}=load('courtLighting.tsx','\nconst window={matchMedia:()=>({matches:false})};');
    for(const league of [true,false]){
      const cues=hallCues(),frame={status:'running',time:4,winner:null,reason:null};
      const rig=CourtLighting({league,season:'2027',feed:{current:{frame}},cues});
      const [sky,key,fill]=rig.props.children;
      const ambient=sky.props.ref.current=new THREE.HemisphereLight();
      const main=key.props.ref.current=new THREE.DirectionalLight();
      const secondary=fill.props.ref.current=new THREE.DirectionalLight();
      assert.equal(key.props['shadow-camera-right'],league?8:16);
      for(const onboard of [false,true,false]){
        cues.uDriverView.value=matchWhiteBalance(frame.status,undefined,onboard);
        tick();
        assert.equal(main.intensity,4.05);
        assert.deepEqual(main.color.toArray(),[.99,1,1]);
        assert.equal(secondary.intensity,.43);
        assert.deepEqual(secondary.color.toArray(),[.84,.9,1]);
        assert.equal(ambient.color.getHex(),0xf8faff);
        assert.equal(ambient.groundColor.getHex(),0xafb0b8);
      }
      frame.status='finished';frame.reason='stopped';
      cues.uDriverView.value=matchWhiteBalance(frame.status,undefined,false);
      tick();
      assert.equal(main.intensity,league?3.55*.94:3.55);
    }
  }finally{
    delete deps.react;
    delete deps['@react-three/fiber'];
  }
});

test('an overheated speed module can render successive frames near the driver',()=>{
  const scene=new THREE.Scene(),camera=new THREE.PerspectiveCamera(),cleanups=[];
  let tick;
  deps.react={useMemo:fn=>fn(),useLayoutEffect:fn=>cleanups.push(fn())};
  deps['@react-three/fiber']={useThree:()=>({scene,camera}),useFrame:fn=>{tick=fn;}};
  const {ArmourHalos}=load('courtLighting.tsx');
  delete deps.react;
  delete deps['@react-three/fiber'];
  const window=new THREE.Mesh(new THREE.BoxGeometry(),new THREE.MeshStandardMaterial({emissive:0x00ffff}));
  window.geometry.computeBoundingBox();
  const display={value:1},sensor={windows:[window],display,detectorGrid:()=>({grid:new THREE.Vector4(0,0,3,3),pitch:1})};
  const lighting={capacity:1,vehicles:deps['./vehicleLight'].vehicleLight(false),windows:new Map([['sensor',sensor]]),strips:new Map(),plates:new Map(),cues:hallCues(),update(){}};
  try{
    const layer=ArmourHalos({lighting,feed:{current:{frame:{robots:[]}}}});
    const {geometry:geo,material:halo}=layer.props.object;
    assert.equal(halo.uniforms.uDriverView,lighting.cues.uDriverView);
    assert.equal(halo.depthWrite,false);assert.equal(halo.depthTest,true);
    assert.ok(halo.fragmentShader.includes('uDriverView'));
    for(const level of [1,2,2,1,0]){
      display.value=level;
      tick();scene.onBeforeRender({shadowMap:{autoUpdate:false,needsUpdate:level===1}});
      assert.equal(geo.instanceCount,level?2:0);
      if(!level)continue;
      const stream=geo.getAttribute('startPoint').data;
      assert.ok(stream.isInstancedInterleavedBuffer);
      assert.equal(stream.stride,13);
      for(const [name,offset,size] of [['startPoint',0,3],['endPoint',3,3],['across',6,3],['tint',9,4]]){
        const attr=geo.getAttribute(name);
        assert.equal(attr.data,stream);
        assert.equal(attr.offset,offset);
        assert.equal(attr.itemSize,size);
      }
      assert.deepEqual(stream.updateRanges,[{start:0,count:26}]);
      assert.equal(geo.getAttribute('tint').getX(0)>0,level===2);
      assert.ok(geo.getAttribute('across').getY(0)<0&&geo.getAttribute('across').getY(1)>0);
    }
  }finally{
    for(const cleanup of cleanups.reverse())cleanup();
    window.geometry.dispose();window.material.dispose();
  }
});

test('the shipped field, manifest and game rules all select the same STEP model',()=>{
  const assets=path.join(__dirname,'../frontend/public/assets');
  const file='map-rmuc2027-terrain.glb';
  const maps=files=>files.filter(f=>f.startsWith('map-')&&f.endsWith('.glb'));
  assert.deepEqual(maps(fs.readdirSync(assets)),[file]);
  assert.deepEqual(maps(require('../frontend/public/assets/manifest.json').assets),[file]);
  for(const court of Object.values(require('../config/rules.json').maps)){
    assert.equal(court.asset,'/assets/'+file);
  }
  const bytes=fs.readFileSync(path.join(assets,file));
  const glb=JSON.parse(bytes.subarray(20,20+bytes.readUInt32LE(12)).toString());
  assert.equal(glb.nodes.find(n=>n.name==='StepFloor').extras.stepInstance,38564);
  for(const name of ['StepFloor','StepSideFaces','CADGantry19A','StepBase_red','StepBase_blue']){
    assert.ok(glb.nodes.some(n=>n.name===name),name);
  }
});

test('the STEP powder batch keeps sand and white panels distinct in both lighting paths',async()=>{
  const {GLTFLoader}=require('three/examples/jsm/loaders/GLTFLoader.js');
  const loader=new GLTFLoader().register(()=>({name:'geometryOnly',loadTexture:async()=>new THREE.Texture()}));
  const bytes=fs.readFileSync(path.join(__dirname,'../frontend/public/assets/map-rmuc2027-terrain.glb'));
  const {scene}=await loader.parseAsync(Uint8Array.from(bytes).buffer,'');
  const pigments=new Set(),materials=new Set();
  scene.traverse(mesh=>{
    if(!mesh.isMesh||mesh.material.name!=='Step27_Powder')return;
    materials.add(mesh.material);
    const {color}=mesh.geometry.attributes;
    assert.ok(mesh.material.vertexColors&&color.normalized&&color.array instanceof Uint8Array);
    const index=mesh.geometry.index;
    const rgb=i=>color.array.slice(i*color.itemSize,i*color.itemSize+3).join(',');
    for(let j=0;j<index.count;j+=3){
      const a=rgb(index.getX(j));
      assert.equal(a,rgb(index.getX(j+1)));
      assert.equal(a,rgb(index.getX(j+2)));
      pigments.add(a);
    }
  });
  assert.deepEqual([...pigments].sort(),['147,147,116','255,255,255']);
  const relief=fieldRelief(new THREE.Group(),4,2),grain=new THREE.Texture();
  for(const m of materials){
    const kind=setFieldSurface(m);
    assert.equal(kind,'powder');
    assert.equal(m.side,THREE.DoubleSide);
    assert.equal(m.shadowSide,THREE.BackSide);
    for(const low of [true,false]){
      fieldLighting(1,low).bind(m,{relief,grain},kind);
      const shader={...THREE.ShaderLib.standard,uniforms:{}};
      m.onBeforeCompile(shader);
      const code=shader.fragmentShader;
      assert.ok(code.includes('vec3(147.,147.,116.)'));
      assert.ok(code.includes('metalnessFactor*=1.-sand'));
      assert.ok(code.includes('roughnessFactor=mix(roughnessFactor,'));
      assert.equal(code.split('texture2D(uGrain,').length-1,1);
      assert.equal(code.split('texture2D(aoMap,vAoMapUv)').length-1,1);
      assert.ok(!code.includes('#include <aomap_fragment>'));
      assert.ok(code.includes('1.-sand*min(.82,1.12*cover)'));
      if(low){
        assert.equal(code.split('textureLod(uRelief,').length-1,1);
        assert.ok(code.includes('sand*joint'));
      }else assert.ok(code.includes('floorShade(vFieldPoint,surfaceNormal,sand)'));
    }
  }
  relief.map.dispose();grain.dispose();
});

test('STEP print stays on its own floor and receives light in both effect modes',()=>{
  const relief=fieldRelief(new THREE.Group(),4,2),grain=new THREE.Texture();
  for(const low of [true,false]){
    const lighting=fieldLighting(1,low),keys=new Set();
    for(const [kind,stepFloor] of [['rubber',true],['rubber',false],['aggregate',true]]){
      const material=new THREE.MeshStandardMaterial();
      lighting.bind(material,{relief,grain,stepFloor},kind);
      keys.add(material.customProgramCacheKey());
      const shader={...THREE.ShaderLib.standard,uniforms:{}};
      material.onBeforeCompile(shader);
      const code=shader.fragmentShader,print=code.indexOf('float paintGrain=');
      assert.equal(print>=0,stepFloor&&kind==='rubber');
      const rubberGrain=code.indexOf('dot(grain,vec3(.86,.43,.12))+.13*wear');
      assert.equal(rubberGrain>=0,kind==='rubber');
      if(print>=0){
        const color=code.indexOf('#include <color_fragment>');
        assert.ok(color>=0&&color<code.indexOf('vec3 albedo=diffuseColor.rgb'));
        assert.ok(rubberGrain<print&&print<code.indexOf('vec3 spill='));
        assert.ok(code.includes('diffuseColor.rgb=albedo*paintGrain'));
        assert.ok(!code.includes('cleanMat'));
      }
      material.dispose();
    }
    assert.equal(keys.size,3);
  }
  relief.map.dispose();grain.dispose();
});

test('UC floor paint rolls off before bloom without dimming unprinted rubber or the league mat',()=>{
  const relief=fieldRelief(new THREE.Group(),28,15),grain=new THREE.Texture();
  for(const low of [true,false]){
    const lighting=fieldLighting(1,low);
    for(const [name,league,printed] of [
      ['MeasuredField',false,true],['MeasuredField',true,false],['MeasuredKerb',false,false],
      ['RedFieldPaint',false,true],['BlueFieldPaint',false,true],['WhiteFieldPaint',false,true],
      ['WarningAmber',false,true],['PadEnamel_red',false,true],['PadEnamel_blue',false,true]
    ]){
      const m=new THREE.MeshStandardMaterial({name}),kind=setFieldSurface(m);
      assert.ok(kind);
      lighting.bind(m,{relief,grain,stepFloor:true,league},kind);
      const shader={...THREE.ShaderLib.standard,uniforms:{}};
      m.onBeforeCompile(shader);
      const s=shader.fragmentShader,roll=s.indexOf('float paintPeak=');
      assert.equal(roll>=0,printed);
      if(printed){
        assert.ok(s.indexOf('outgoingLight+=spill')<s.indexOf('#include <tonemapping_fragment>'));
        assert.ok(s.indexOf('#include <tonemapping_fragment>')<roll&&roll<s.indexOf('#include <colorspace_fragment>'));
        assert.ok(s.includes('(.58+excess/(1.+5.*excess))/paintPeak'));
        assert.equal(s.includes('bool fieldInk=max(diffuseColor.r,diffuseColor.b)>.5;'),name==='MeasuredField');
        assert.equal(s.includes('if(fieldInk)\n{'),name==='MeasuredField');
      }
      m.dispose();
    }
  }
  // Even the asymptote rounds below the most sensitive coloured LED knee.
  const peak=new THREE.Color().setScalar(.58+1/5).convertLinearToSRGB().r;
  assert.ok(Math.ceil(peak*255)/255<.906);
  grain.dispose();relief.map.dispose();
});

test('pigment and relief keep the same real-world grain size across effect presets',()=>{
  const relief=fieldRelief(new THREE.Group(),4,2),grain=new THREE.Texture(),normal=new THREE.Texture();
  for(const [name,tiles] of [['MeasuredField',1.08],['MeasuredKerb',1.38],['MeasuredSide',1.38],['Step27_Powder',1.44]]){
    const material=new THREE.MeshStandardMaterial({name}),kind=setFieldSurface(material);
    const plane=kind==='rubber'?'vFieldPoint.xz':'st';
    for(const low of [true,false]){
      fieldLighting(1,low).bind(material,{relief,grain,normal},kind);
      const shader={...THREE.ShaderLib.standard,uniforms:{}};
      material.onBeforeCompile(shader);
      const code=shader.fragmentShader;
      assert.ok(code.includes(`texture2D(uGrain,${plane}*${tiles})`),name);
      assert.equal(code.includes(`vec2 uv=st*${tiles};`),!low);
      assert.equal(code.includes('texture2D(uFieldNormal,uv)'),!low);
      if(kind==='rubber')assert.ok(code.includes('texture2D(uGrain,vFieldPoint.zx*.153)'));
      if(kind==='aggregate')assert.ok(code.includes('texture2D(uGrain,st.yx*.93)'));
      assert.equal(code.includes('dot(slope,delta)'),!low,'compare depth at each shadow texel');
      assert.equal(code.includes('smoothHeight(uv+outward'),!low,'filter the wall contact band');
    }
    material.dispose();
  }
  relief.map.dispose();grain.dispose();normal.dispose();
});

test('relief follows the sloped floor and the top of transformed fixed solids only',()=>{
  const root=new THREE.Group(),bank=new THREE.Group();
  root.add(bank);
  const slope=new THREE.PlaneGeometry(4,2).rotateX(-Math.PI/2),p=slope.attributes.position;
  for(let i=0;i<p.count;i++)p.setY(i,.2+p.getX(i)*.05);
  root.add(new THREE.Mesh(slope,new THREE.MeshStandardMaterial({name:'MeasuredField'})));
  bank.position.set(1,.5,-.5);
  bank.add(new THREE.Mesh(new THREE.BoxGeometry(.6,.4,.5).toNonIndexed(),new THREE.MeshStandardMaterial({name:'MeasuredKerb'})));
  const hidden=new THREE.Mesh(new THREE.BoxGeometry(3,2,2),new THREE.MeshStandardMaterial({name:'MeasuredSide'}));
  hidden.visible=false;
  root.add(hidden,new THREE.Mesh(new THREE.BoxGeometry(3,2,2),new THREE.MeshStandardMaterial({name:'TeamGlow'})));
  const {map,scale}=fieldRelief(root,4,2);
  const {data,width,height}=map.image;
  function sample(x,z){
    return data[Math.floor((z*scale.z+.5)*height)*width+Math.floor((x*scale.x+.5)*width)]/255*scale.y;
  }
  assert.ok(Math.abs(sample(1,-.5)-.7)<.006);
  assert.ok(Math.abs(sample(1,.5)-.25)<.006);
  assert.ok(Math.abs(sample(-1,.5)-.15)<.006);
  assert.ok(data.every(v=>v>0),'no gaps on shared triangle edges');
  assert.ok(map.generateMipmaps);
  map.dispose();
});

test('the measured field shades the floor and paint together and scatters highlights only on rubber',()=>{
  const root=new THREE.Group(),lighting=fieldLighting(1);
  for(const [name,x,y] of [['MeasuredField',-1,.08],['MeasuredKerb',1,.42],['WhiteFieldPaint',-1,.9]]){
    const mesh=new THREE.Mesh(new THREE.BoxGeometry(2,.02,2),new THREE.MeshStandardMaterial({name}));
    mesh.position.set(x,y-.01,0);
    root.add(mesh);
  }
  const relief=fieldRelief(root,4,2),grain=new THREE.Texture();
  const {data,width,height}=relief.map.image;
  for(const [fraction,h] of [[.25,.08],[.75,.42]]){
    assert.ok(Math.abs(data[width*height/2+width*fraction]/255*relief.scale.y-h)<.005);
  }
  for(const name of ['MeasuredField','WhiteFieldPaint','RedFieldPaint','BlueFieldPaint','MeasuredKerb','MeasuredSide']){
    const material=new THREE.MeshStandardMaterial({name});
    const kind=setFieldSurface(material);
    const rubber=name==='MeasuredField';
    if(rubber){
      assert.equal(kind,'rubber');assert.equal(material.roughness,.96);assert.equal(material.metalness,0);
    }
    lighting.bind(material,{relief,grain},kind);
    const shader={...THREE.ShaderLib.standard,uniforms:{}};
    material.onBeforeCompile(shader);
    assert.equal(shader.uniforms.uRelief.value,relief.map);
    const code=shader.fragmentShader;
    assert.ok(code.includes('outgoingLight*=floorShade'));
    assert.ok(code.indexOf('outgoingLight*=floorShade')<code.indexOf('outgoingLight+=spill'));
    assert.equal(code.includes('reflectedLight.directSpecular*='),rubber);
    assert.equal(code.includes('textureLod(map,'),rubber);
    assert.equal(code.includes('texture2D(uGrain,'),rubber||name==='MeasuredKerb'||name==='MeasuredSide');
  }
  relief.map.dispose();grain.dispose();
});

test('low effects keep separate FI02 and plate emitters without dynamic PCF or specular rays',()=>{
  const lighting=fieldLighting(2,true);
  const m=new THREE.MeshStandardMaterial();
  const relief=fieldRelief(new THREE.Group(),4,2),grain=new THREE.Texture();
  lighting.bind(m,{relief,grain},'rubber');
  const shader={...THREE.ShaderLib.standard,uniforms:{}};
  m.onBeforeCompile(shader);
  const {uGroundCount,uGroundCentre,uReader,uPlate,uLightState}=shader.uniforms;
  for(const key of ['uWheelPair','uReaderOffset','uPlate','uReader','uTreadY'])assert.ok(key in shader.uniforms);
  assert.ok(!shader.uniforms.uMobileShadow&&!shader.uniforms.uGroundPower);
  assert.ok(!shader.fragmentShader.includes('lightPath('));
  assert.ok(!shader.fragmentShader.includes('#include <lights_fragment_begin>'));
  assert.equal(shader.fragmentShader.split('textureLod(uRelief').length-1,1);
  assert.ok(!shader.fragmentShader.includes('vec3 reflected=reflect'));
  assert.ok(shader.fragmentShader.includes('energy*uLightState[i].rgb+plateEnergy'));
  const robot={id:'blue-3',team:'blue',role:'infantry',x:2,y:1,z:0,radius:.35,alive:true,grounded:true};
  const feed={paused:true,frame:{time:0,court:{width:4,height:2,terrain:[]},robots:[robot]}};
  const lamp=new THREE.Mesh(new THREE.BoxGeometry(),new THREE.MeshStandardMaterial({emissive:0x0000ff}));
  lighting.plates.set(robot.id,[lamp]);
  lighting.windows.set(robot.id,{reader:lamp});
  lighting.update(feed);
  assert.equal(uGroundCount.value,1);
  assert.equal(uGroundCentre.value[0].w,-.35);
  assert.equal(uReader.value[0].w,1);
  assert.ok(uPlate.value[0].w>0);
  assert.ok(uLightState.value[0].z>0);
  lighting.strips.set(robot.id,{mask:{value:1}});
  lighting.update(feed);
  assert.equal(uPlate.value[0].w,0);
  assert.equal(uReader.value[0].w,1);
  robot.alive=false;
  lighting.update(feed);
  assert.equal(uGroundCount.value,1);
  assert.equal(uReader.value[0].w,0);
  assert.equal(uLightState.value[0].z,0);
  robot.grounded=false;
  lighting.update(feed);
  assert.equal(uGroundCount.value,0);
  relief.map.dispose();grain.dispose();lamp.geometry.dispose();lamp.material.dispose();m.dispose();
});

test('cached cast shadows follow the displayed chassis without advancing the depth baseline',()=>{
  const lighting=fieldLighting(2,false),m=new THREE.MeshStandardMaterial();
  const relief=fieldRelief(new THREE.Group(),32,16),grain=new THREE.Texture();
  lighting.bind(m,{relief,grain},'rubber');
  const shader={...THREE.ShaderLib.standard,uniforms:{}};
  m.onBeforeCompile(shader);
  const {uCasterMotion,uCasterMoving}=shader.uniforms;
  const a=new THREE.Group(),b=new THREE.Group();
  const robots=[a,b].map((body,i)=>{
    const id='red-'+i;
    lighting.casters.set(id,body);
    return {id,team:'red',role:'infantry',x:16,y:8,z:0,radius:.35,alive:true,grounded:true};
  });
  const feed={paused:false,speed:1,replay:true,generation:'one',frame:{time:0,court:{width:32,height:16,terrain:[]},robots}};
  const near=(i,n)=>assert(Math.abs(uCasterMotion.value[i]-n)<1e-6);
  lighting.update(feed,true);
  assert.equal(uCasterMoving.value,false);
  for(let k=1;k<=3;k++){
    a.position.set(.015*k,0,-.012*k);
    a.rotation.y=.04*k;
    lighting.update(feed,false);
    assert.equal(uCasterMoving.value,true);
    near(0,-.015*k);near(1,.012*k);near(2,Math.cos(.04*k)-1);near(3,Math.sin(.04*k));
    near(4,0);near(5,0);
  }
  lighting.update(feed,true);
  assert.equal(uCasterMoving.value,false);near(0,0);
  a.position.y=.23;lighting.update(feed,false);near(0,.045);near(1,-.12);
  a.position.x+=2;lighting.update(feed,false);
  assert.equal(uCasterMoving.value,false);
  robots[0].grounded=false;b.position.x=.05;lighting.update(feed,false);
  assert.equal(uCasterMoving.value,false);
  lighting.update(feed,true);
  b.position.x=.1;feed.generation='two';lighting.update(feed,false);
  assert.equal(uCasterMoving.value,false);
  relief.map.dispose();grain.dispose();m.dispose();
});

test('desktop ground light grid preserves overlaps, edge cells and compacted chassis indices',()=>{
  const lighting=fieldLighting(10,false),m=new THREE.MeshStandardMaterial();
  lighting.bind(m,{relief:fieldRelief(new THREE.Group(),32,16),grain:new THREE.Texture()},'rubber');
  const shader={...THREE.ShaderLib.standard,uniforms:{}};
  m.onBeforeCompile(shader);
  const {uGroundAxes,uGroundData}=shader.uniforms;
  assert.ok(uGroundAxes&&uGroundData);
  assert.ok(shader.fragmentShader.includes('if ( pointLight.color != vec3( 0.0 ) )'));
  assert.equal(shader.fragmentShader.split('if ( directLight.visible ) RE_Direct(').length,2);
  assert.ok(shader.fragmentShader.includes('getPointShadow('));
  const spot=THREE.ShaderChunk.lights_fragment_begin.indexOf('#if ( NUM_SPOT_LIGHTS');
  assert.ok(spot>0&&shader.fragmentShader.includes(THREE.ShaderChunk.lights_fragment_begin.slice(spot)));
  assert.ok(shader.fragmentShader.includes('floatBitsToInt(float(nearby & -nearby))'));
  const bits=new Float32Array(1),words=new Int32Array(bits.buffer);
  for(const mask of [1,2,0x40000000,0x40404040,0x7fffffff]){
    const seen=[];
    for(let n=mask;n;n&=n-1){
      bits[0]=n&-n;
      seen.push((words[0]>>23)-127);
    }
    assert.deepEqual(seen,Array.from({length:31},(_,i)=>i).filter(i=>mask&(1<<i)));
  }
  const robots=[[0,0],[15.9,7.99],[16.5,8.3],[32,16],[10,13],[2,6],[13,3],[4,3],[7,9],[29,6]]
    .map(([x,y],i)=>({id:'red-'+i,team:'red',role:'infantry',x,y,z:0,radius:.35,alive:true,grounded:true}));
  const feed={paused:true,frame:{time:0,court:{width:32,height:16,terrain:[]},robots}};
  const plate=new THREE.Mesh(new THREE.BoxGeometry(),new THREE.MeshStandardMaterial({emissive:0xff0000,emissiveIntensity:1}));
  plate.position.set(.75,.2,.3);plate.updateMatrixWorld();
  lighting.plates.set(robots[2].id,[plate]);
  function check(){
    lighting.update(feed);
    const active=robots.filter(r=>r.grounded||r===robots[2]);
    const axes=uGroundAxes.value,data=uGroundData.value;
    assert.equal(data.length,Math.max(1,active.length)*36);
    for(let z=0;z<16;z++)for(let x=0;x<32;x++){
      let mask=0;
      active.forEach((r,i)=>{
        if(x>=Math.floor(r.x-1.51)&&x<=Math.floor(r.x+1.51)&&
           z>=Math.floor(r.y-1.51)&&z<=Math.floor(r.y+1.51))mask|=1<<i;
      });
      assert.equal(axes[x]&axes[32+z],mask);
    }
    active.forEach((r,i)=>{
      assert.equal(data[36*i],Math.fround(r.x-16));
      assert.equal(data[36*i+2],Math.fround(r.y-8));
      assert.equal(data[36*i+23],r===robots[2]?Math.fround(.56):0);
    });
  }
  check();
  robots[1].grounded=false;
  check();
  for(const r of robots)r.grounded=false;
  check();
  robots[2].grounded=true;
  check();
});

test('ground light follows posed lamps, cuts out with the plate, and retains unpowered wheel contact',()=>{
  const lighting=fieldLighting(1),m=new THREE.MeshStandardMaterial();
  lighting.bind(m,{relief:fieldRelief(new THREE.Group(),4,2),grain:new THREE.Texture()},'rubber');
  const shader={...THREE.ShaderLib.standard,uniforms:{}};
  m.onBeforeCompile(shader);
  const {uGroundCount,uGroundCentre,uPlate,uWheelPair}=shader.uniforms;
  const robot={id:'blue-3',team:'blue',role:'infantry',x:2,y:1,z:0,radius:.35,alive:true,grounded:true};
  const feed={paused:true,frame:{court:{width:4,height:2,terrain:[]},robots:[robot]}};
  const mount=new THREE.Group(),wheel=new THREE.Group();
  const lamp=new THREE.Mesh(new THREE.BoxGeometry(),new THREE.MeshStandardMaterial({emissive:0x2f8cff,emissiveIntensity:1.5}));
  mount.add(lamp);mount.position.set(.25,.2,0);wheel.position.set(.125,.08,.125);
  mount.updateMatrixWorld();wheel.updateMatrixWorld();
  lighting.plates.set(robot.id,[lamp]);lighting.axles.set(robot.id,[wheel]);
  lighting.update(feed);
  assert.equal(uGroundCount.value,1);
  const tiles=shader.uniforms.uGroundTiles.value;
  for(let z=0;z<16;z++)for(let x=0;x<32;x++)
    assert.equal(!!(tiles[z]&(1<<x)),x>=14&&x<=17&&z>=6&&z<=9);
  assert.equal(uGroundCentre.value[0].w,-robot.radius);
  assert.ok(uPlate.value[0].w>0);
  assert.equal(uPlate.value[0].x,.25);
  lighting.strips.set(robot.id,{mask:{value:1}});
  lighting.update(feed);
  assert.equal(uPlate.value[0].w,0);
  lighting.strips.get(robot.id).mask.value=2;
  lighting.update(feed);
  assert.ok(uPlate.value[0].w>0);
  mount.position.y=.4;mount.updateMatrixWorld();lighting.update(feed);
  assert.equal(uPlate.value[0].y,.4);
  mount.visible=false;lighting.update(feed);
  assert.equal(uPlate.value[0].w,0);
  mount.visible=true;lamp.material.emissiveIntensity=0;lighting.update(feed);
  assert.equal(uPlate.value[0].w,0);
  lamp.material.emissiveIntensity=1.5;robot.alive=false;lighting.update(feed);
  assert.equal(uGroundCentre.value[0].w,0);
  assert.equal(uPlate.value[0].w,0);
  assert.equal(uWheelPair.value[0].x,.125);
  robot.alive=true;lighting.update(feed);
  assert.ok(uPlate.value[0].w>0);
  const {uLightState,uPlateRGB}=shader.uniforms;
  for(let step=0;step<=40;step++){
    robot.z=step*.01;
    robot.grounded=step<5||step>35;
    mount.position.y=.25+robot.z;
    mount.updateMatrixWorld();
    lighting.update(feed);
    assert.equal(uGroundCount.value,1);
    assert.equal(uLightState.value[0].w,Number(robot.grounded));
    assert.ok(Math.abs(uPlate.value[0].y-.25)<1e-6);
    assert.ok(uPlate.value[0].w>0);
    assert.equal(uPlateRGB.value[0].x,lamp.material.emissive.getHex(THREE.LinearSRGBColorSpace));
  }
  robot.grounded=false;robot.alive=false;lighting.update(feed);
  assert.equal(uGroundCount.value,0);
  assert.ok(tiles.every(row=>row===0));
});


test('FI02 lenses drive local halos and floor reflection, including offsets and power loss',()=>{
  const {readerPower}=deps['./robotSignals'];
  const {chassisLighting}=load('teamMaterials.ts');
  const lighting=fieldLighting(1),floor=new THREE.MeshStandardMaterial(),grain=new THREE.Texture();
  const relief=fieldRelief(new THREE.Group(),4,2);
  lighting.bind(floor,{relief,grain},'rubber');
  const shader={...THREE.ShaderLib.standard,uniforms:{}};
  floor.onBeforeCompile(shader);
  const {uReader,uReaderOffset}=shader.uniforms;
  const root=new THREE.Group(),mount=new THREE.Group();
  root.add(mount);mount.name='FI02';mount.position.set(-.11,.1,0);mount.rotation.y=Math.PI/2;
  const plate=new THREE.MeshStandardMaterial({name:'TeamGlow',emissive:'#407bff',color:'#023895',emissiveIntensity:1.85});
  const lens=new THREE.Mesh(new THREE.BoxGeometry(),plate.clone());
  lens.name='FI02Windows';mount.add(lens);root.add(new THREE.Mesh(lens.geometry,plate));
  root.updateMatrixWorld();
  const r={id:'blue-7',role:'sentry',team:'blue',x:2,y:1,z:0,radius:.35,alive:true,grounded:true,last_raw_zones:[]};
  const feed={paused:true,frame:{time:.25,court:{width:4,height:2,terrain:[]},robots:[r]}};
  const lights=chassisLighting(root);
  assert.equal(lights.reader,lens);
  lighting.windows.set(r.id,lights);
  function update(){
    lights.power(r.alive);
    lights.flash(.25,readerPower(r,.25));
    lighting.update(feed);
    return uReader.value[0].w;
  }
  assert.equal(update(),1);
  assert.equal(lens.material.emissiveIntensity,plate.emissiveIntensity);
  const irradiance=()=>shader.uniforms.uLightState.value[0].z*uReader.value[0].w;
  const full=irradiance();
  assert.ok(full>0);
  assert.ok(Math.abs(uReader.value[0].z-.1)<1e-6);
  function rotation(){
    const a=uReader.value[0],b=uReaderOffset.value[0];
    return new THREE.Quaternion(a.x,a.y,b.z,b.w);
  }
  assert.ok(rotation().angleTo(mount.quaternion)<1e-6);
  mount.rotation.set(.38,0,Math.PI/2);root.updateMatrixWorld();update();
  assert.ok(rotation().angleTo(mount.quaternion)<1e-6);
  assert.ok(Math.abs(uReaderOffset.value[0].x+.11)<1e-6);
  r.last_raw_zones=['blue_base'];
  assert.equal(update(),.24);
  assert.ok(Math.abs(irradiance()/full-.24)<1e-6,'card pulse applied exactly once');
  assert.equal(lens.material.emissiveIntensity,plate.emissiveIntensity*.24);
  assert.equal(update(),.24);
  r.alive=false;assert.equal(update(),0);assert.equal(lens.material.emissiveIntensity,0);
  assert.equal(lens.visible,true);
  r.alive=true;r.last_raw_zones=[];assert.equal(update(),1);
  assert.equal(lens.material.emissiveIntensity,plate.emissiveIntensity);
  root.visible=false;assert.equal(update(),0);
  root.visible=true;r.role='aerial';assert.equal(update(),0);
  relief.map.dispose();grain.dispose();floor.dispose();lens.geometry.dispose();lens.material.dispose();plate.dispose();
});

test('adjacent red and blue emitters retain independent positions, masks and tyre heights',()=>{
  const relief=fieldRelief(new THREE.Group(),4,2),grain=new THREE.Texture();
  const robots=['red','blue'].map((team,k)=>({id:team+'-3',team,slot:3,role:'infantry',x:1.6+.8*k,y:1,z:0,radius:.35,alive:true,grounded:true}));
  const feed={paused:true,frame:{time:0,court:{width:4,height:2,terrain:[]},robots,robot_models:{3:{wheel_radius_m:.075}}}};
  for(const low of [true,false]){
    const lighting=fieldLighting(2,low),floor=new THREE.MeshStandardMaterial();
    lighting.bind(floor,{relief,grain},'rubber');
    const shader={...THREE.ShaderLib.standard,uniforms:{}};
    floor.onBeforeCompile(shader);
    const {uStripHalf,uPlateRGB,uTreadY}=shader.uniforms;
    const mounts=robots.map((r,i)=>{
      const plate=new THREE.Mesh(new THREE.BoxGeometry(),new THREE.MeshStandardMaterial({emissive:i?0x0000ff:0xff0000}));
      plate.position.set(r.x-2,.15,0);plate.rotation.y=i?Math.PI/2:0;plate.updateMatrixWorld();
      const wheel=new THREE.Group();wheel.position.set(r.x-2,.075+i*.12,0);wheel.updateMatrixWorld();
      lighting.axles.set(r.id,[wheel]);lighting.plates.set(r.id,[plate]);
      lighting.strips.set(r.id,{mask:{value:0},centres:[{mesh:plate,point:new THREE.Vector3(),left:new THREE.Vector3(0,0,.065)}]});
      return plate;
    });
    lighting.update(feed);
    assert.ok(Math.abs(uStripHalf.value[0].y-.065)<1e-6&&Math.abs(uStripHalf.value[2].x-.065)<1e-6);
    assert.equal(uTreadY.value[0].x,0);assert.ok(Math.abs(uTreadY.value[1].x-.12)<1e-6);
    assert.equal(uPlateRGB.value[0].x,0xff0000);assert.equal(uPlateRGB.value[1].x,0x0000ff);
    lighting.strips.get(robots[0].id).mask.value=1;lighting.update(feed);
    assert.equal(uPlateRGB.value[0].x,0);assert.equal(uPlateRGB.value[1].x,0x0000ff);
    for(const m of mounts){m.geometry.dispose();m.material.dispose();}
    floor.dispose();
  }
  relief.map.dispose();grain.dispose();
});

test('the 17 mm tracer emits only the moving projectile with no chassis-space glow',()=>{
  for(const name of ['types','ricochets'])deps['./'+name]=load(name+'.ts');
  const {FxWorld}=load('effects.tsx','\nexport {FxWorld};');
  const r={id:'red-7',x:14,y:7.5,z:.15,role:'sentry',alive:true,ammo:2,muzzle_height_m:.45,aim:0,pitch:0};
  const p={x:15,y:7.5,z:.6,id:1,vx:23,vy:0,vz:0,radius:.0084,role:'sentry'};
  const frame={court:{width:28,height:15},robots:[r],projectiles:[p],dt:.05};
  function sample(){
    const fx=new FxWorld(),balls=new THREE.InstancedMesh(new THREE.BufferGeometry(),new THREE.MeshBasicMaterial(),2);
    fx.tracers({frame,previous:null},1,balls);
    fx.sparks.commit();fx.glow.commit();
    const spark=fx.sparks.geometry,light=fx.glow.geometry;
    assert.equal(spark.instanceCount,1);
    assert.ok(Math.abs(balls.instanceMatrix.array[0]-p.radius)<1e-6);
    const width=spark.getAttribute('aEnd').getX(0)-spark.getAttribute('aStart').getX(0);
    const colour=new THREE.Vector3().fromBufferAttribute(light.getAttribute('aColor'),light.drawRange.count-1);
    return {width,colour,points:light.drawRange.count};
  }
  const a=sample();
  assert.equal(a.points,1);
  assert.ok(a.colour.y>a.colour.x&&a.colour.x>a.colour.z);
  assert.ok(a.width>.1&&a.width<.22);
  r.ammo=0;assert.equal(sample().points,1);
  r.ammo=2;r.alive=false;assert.equal(sample().points,1);
  r.alive=true;r.role='heavy';p.role='heavy';p.radius=.02125;
  assert.equal(sample().points,1);
  assert.ok(Math.abs(sample().width-23*.035)<1e-5);
});

function fieldEffects(level='high'){
  for(const name of ['types','ricochets'])deps['./'+name]=load(name+'.ts');
  const {createEffects}=load('effects.tsx','\nexport {createEffects};');
  const fx=createEffects(level);
  fx.court={width:28,height:15,terrain:[],obstacles:[]};
  return fx;
}

test('lower effects budgets reduce secondary particles while retaining hit cues',()=>{
  for(const [level,lights,sparks] of [['low',0,5],['medium',1,11],['high',3,20]]){
    const fx=fieldEffects(level),point=new THREE.Vector3(0,.25,0);
    assert.equal(fx.lightCount,lights);
    fx.explode(point,'red');
    assert.equal(fx.sparks.items.length,sparks);
    assert.equal(fx.glow.items.length,2);
    assert.equal(fx.flashes.length,lights?1:0);
    fx.strike(point,null,true,'blue');
    assert.equal(fx.glow.items.length,4);
    assert.ok(fx.sparks.items.length>sparks);
  }
});

test('a scored contact keeps its rebound without lighting the same plate twice',()=>{
  const fx=fieldEffects(),r={id:'blue-4',team:'blue',x:14,y:7.5,z:0};
  const feed={frame:{court:fx.court,robots:[r],projectiles:[]}};
  const at={x:14.25,y:7.5,z:.25,team:'red',tick:1};
  fx.spawn({...at,type:'hit',robot:r.id,damage:19},feed,1);
  const sparks=fx.sparks.items.length,lights=fx.glow.items.length;
  assert.ok(sparks>0&&sparks<=5&&lights>0);
  assert.ok(fx.glow.items.every(s=>s.p.x===.25&&Math.max(s.s0,s.s1)<.4));
  fx.spawn({...at,type:'impact',radius:.0084,rebound:{vx:-2,vy:0,vz:1}},feed,1);
  assert.equal(fx.glow.items.length,lights);
  assert.equal(fx.sparks.items.length,sparks);
  const balls=new THREE.InstancedMesh(new THREE.BufferGeometry(),new THREE.MeshBasicMaterial(),1);
  fx.tracers(feed,1,balls);
  assert.equal(balls.count,1);
  assert.ok(Math.abs(balls.instanceMatrix.array[0]-.0084)<1e-6);
  fx.spawn({...at,type:'outpost_hit',target_team:'blue',damage:200},feed,1);
  assert.ok(fx.sparks.items.length-sparks>sparks);
  assert.ok(fx.flashes[0].range<2);
});

test('destruction is local, retains team colour and expires when the match advances',()=>{
  for(const team of ['red','blue']){
    const fx=fieldEffects(),feed={frame:null};
    fx.explode(new THREE.Vector3(0,.3,0),team);
    const flash=fx.flashes[0];
    assert.equal(flash.c.r>flash.c.b,team==='red');
    assert.ok(flash.range<=2&&fx.sparks.items.length<=24&&fx.smoke.items.length<=8);
    const before=fx.sparks.items[0].p.clone();
    fx.step(0,feed,1);fx.writeLights([],0);
    assert.equal(flash.age,0);
    assert.ok(fx.sparks.items[0].p.equals(before));
    for(let i=0;i<36;i++){fx.step(.05,feed,1);fx.writeLights([],.05);}
    assert.equal(fx.sparks.geometry.instanceCount+fx.glow.geometry.drawRange.count+
      fx.smoke.geometry.drawRange.count+fx.flashes.length,0);
  }
});

test('respawn ticks are sampled at the new pose, conform to the slope and skip a high ledge',()=>{
  const fx=fieldEffects();
  fx.court.floor_slope_deg=1.5;
  fx.court.terrain=[{x:14.12,y:3,w:1,h:2,elevation:.35}];
  const r={id:'red-3',team:'red',x:14,y:4,z:.105};
  const feed={frame:{court:fx.court,robots:[r]},previous:{robots:[{...r,x:5}]}};
  fx.spawn({type:'respawn',robot:r.id,tick:10},feed,0);
  const marks=fx.sparks.items;
  assert.equal(marks.length,6);
  assert.ok(marks.every(({p,floor})=>p.x<0&&Math.abs(p.x)<.6&&p.y>floor&&floor===fx.ground(p.x,p.z)));
  assert.ok(new Set(marks.map(s=>s.floor)).size>1);
  fx.clear();assert.equal(fx.sparks.items.length,0);
});

test('combat readouts group by match timestamps and reset on gaps, respawn or seek',()=>{
  for(const name of ['types','pilotRune','matchBatches','mechanismProgress','teamMaterials'])deps['./'+name]={};
  const {emptyReadout,recordStrike,damp}=load('hud.tsx','\nexport {emptyReadout,recordStrike,damp};');
  const state=emptyReadout();
  for(const tick of [269,270,273,274,274,276,277])recordStrike(state,{type:'hit',tick,damage:19},.05);
  recordStrike(state,{type:'level_up',tick:278},.05);
  assert.equal(state.hits,7);assert.equal(state.damage,133);assert.equal(state.levelAt,278*.05);
  recordStrike(state,{type:'hit',tick:288,time:14.44,damage:16},.05);
  assert.equal(state.hits,1);assert.equal(state.damage,16);assert.equal(state.hitAt,14.44);
  recordStrike(state,{type:'respawn',tick:290},.05);
  assert.equal(state.hits,0);assert.equal(state.damage,0);
  const bar={},feed={generation:'start',speed:2,paused:false};
  damp(bar,1,.02,feed);damp(bar,.5,.02,feed);
  assert.ok(bar.trail>.5&&bar.flash>0);
  const previous={...bar};feed.paused=true;damp(bar,.5,.05,feed);
  assert.deepEqual(bar,previous);
  feed.generation='seek';damp(bar,.25,.05,feed);
  assert.equal(bar.trail,.25);assert.equal(bar.flash,0);
});

test('crowded combat labels clear a neighbouring health bar in the current camera plane',()=>{
  for(const name of ['types','pilotRune','matchBatches','mechanismProgress','teamMaterials'])deps['./'+name]={};
  const {BILLBOARDS,alignBillboards,fitPlate,fitReadout}=load('hud.tsx','\nexport {BILLBOARDS,fitPlate,fitReadout};');
  const eye=new THREE.PerspectiveCamera(42,16/10,.1,220);
  eye.updateMatrixWorld();
  const bar=new THREE.Group(),label=new THREE.Mesh();
  bar.position.set(0,.33,-6);label.position.set(0,0,-6);
  label.userData={structure:false,aspect:2};
  BILLBOARDS.set(label,fitReadout);BILLBOARDS.set(bar,fitPlate);
  alignBillboards(eye,{width:1440,height:900});
  assert.ok(label.position.y-label.scale.y/2>bar.position.y+bar.scale.y*.31);
  const lifted=label.position.y;
  bar.visible=false;label.position.set(0,0,-6);
  alignBillboards(eye,{width:1440,height:900});
  assert.ok(label.position.y<lifted);
});

test('spectator bars sample one eye per render and keep the original camera fit on cuts',()=>{
  for(const name of ['types','pilotRune','matchBatches','mechanismProgress','teamMaterials'])deps['./'+name]={};
  const {BILLBOARDS,alignBillboards,fitPlate,fitStructure}=load('hud.tsx','\nexport {BILLBOARDS,fitPlate,fitStructure};');
  const {screenFit}=deps['./world'],size={width:1920,height:1080};
  const eye=new THREE.PerspectiveCamera(42,16/9,.1,220),parent=new THREE.Group();
  parent.add(eye);eye.position.set(1,1.5,4);
  for(let i=0;i<14;i++){
    const root=new THREE.Group();
    root.position.set(i-7,.5,-i);
    BILLBOARDS.set(root,i<10?fitPlate:fitStructure);
  }
  let samples=0;
  eye.getWorldPosition=function(p){samples++;return THREE.Camera.prototype.getWorldPosition.call(this,p);};
  for(const yaw of [0,.85,-1.38]){
    parent.rotation.y=yaw;parent.position.x=yaw*3;eye.fov=42+yaw*10;eye.updateProjectionMatrix();
    samples=0;alignBillboards(eye,size);
    assert.equal(samples,1);
    for(const [root,fit] of BILLBOARDS){
      const scale=fit===fitPlate?screenFit(root.position,eye,size,1.12,.075,.14):screenFit(root.position,eye,size,1.5,.12,.2);
      assert.deepEqual(root.scale.toArray(),[scale,scale,scale]);
    }
  }
  for(const root of BILLBOARDS.keys())root.visible=false;
  samples=0;alignBillboards(eye,size);assert.equal(samples,0);
});

test('spectator ammo, cargo and drone labels preserve the refresh interval and buff order',()=>{
  for(const name of ['pilotRune','matchBatches','mechanismProgress','teamMaterials'])deps['./'+name]={};
  deps['./types']=load('types.ts');
  const {ammoLabel,buffMask,buffOrder}=load('hud.tsx','\nexport {ammoLabel,buffMask,buffOrder};');
  const shown={kind:'empty',value:0,total:0,at:0},r={role:'infantry',ammo:30};
  assert.equal(ammoLabel(r,shown,.25),undefined);
  assert.equal(ammoLabel(r,shown,.26),'≡ 30');
  assert.equal(ammoLabel(r,shown,.99),undefined);
  r.ammo=24;assert.equal(ammoLabel(r,shown,1),'≡ 24');
  r.role='heavy';r.launcher='installing';r.launcher_progress=.456;
  assert.equal(ammoLabel(r,shown,1.1),undefined);
  assert.equal(ammoLabel(r,shown,1.3),'装配 46%');
  r.carried_units=2;assert.equal(ammoLabel(r,shown,1.6),'◆ 2');
  r.carried_units=0;r.launcher='locked';assert.equal(ammoLabel(r,shown,2),'');
  r.role='aerial';r.drones=['flying','disabled','docked'].map(state=>({state}));
  assert.equal(ammoLabel(r,shown,2.4),'✈ 1/2');
  r.drones[1].state='flying';assert.equal(ammoLabel(r,shown,2.9),'✈ 2/3');
  assert.deepEqual([...buffOrder],['attack','defense','cooling','invulnerable','weak']);
  for(let i=0;i<32;i++){
    const robot={alive:true,attack_multiplier:i&1?2:1,crossing_defense:i&2,
      cooling_multiplier:i&4?1.2:1,invulnerable:!!(i&8),weak:!!(i&16)};
    assert.equal(buffMask(robot),i);
    robot.alive=false;assert.equal(buffMask(robot),0);
  }
});

test('A234 and PlateFace exports distinguish armour from LI01 and speed modules',()=>{
  const {plateLamp,frontOnZ}=deps['./robotSignals'];
  const files=['/assets/rm27/A234.glb','/assets/rm27/ORIGIN.glb','/assets/rm27/NJUST.glb',
    ...Object.keys(JSON.parse(fs.readFileSync(path.join(__dirname,'../frontend/src/rm26Assets.json'),'utf8')))];
  for(const url of files){
    const file=fs.readFileSync(path.join(__dirname,'../frontend/public',url));
    const g=JSON.parse(file.subarray(20,20+file.readUInt32LE(12)));
    let count=0;
    g.nodes.forEach((node,i)=>{
      const parent=g.nodes.find(n=>n.children?.includes(i));
      if(node.mesh==null)return;
      for(const p of g.meshes[node.mesh].primitives){
        const mesh={name:node.name,parent,material:g.materials[p.material]};
        if(!plateLamp(mesh,url))continue;
        const bb=g.accessors[p.attributes.POSITION];
        const [width,height,depth]=bb.max.map((v,j)=>v-bb.min[j]);
        assert.equal(frontOnZ(mesh),width>depth,url);
        assert.ok(height<.07&&Math.max(width,depth)>.13,url);
        count++;
      }
    });
    assert.equal(count,4,url);
  }
});
test('17 mm launch clips the head and exposure to the articulated exit for all six firing substeps',()=>{
  for(const name of ['types','ricochets'])deps['./'+name]=load(name+'.ts');
  const {FxWorld,shotOutlets}=load('effects.tsx','\nexport {FxWorld};');
  const balls=new THREE.InstancedMesh(new THREE.BufferGeometry(),new THREE.MeshBasicMaterial(),2);
  for(const span of [.05,.1])for(let steps=1;steps<=6;steps++){
    const fx=new FxWorld(),distance=24*steps/120,exit=new THREE.Vector3(.22,.53,-.01);
    const p={id:5,source:'red-7',role:'sentry',radius:.0084,x:14.22+distance,y:7.5,z:.55,vx:24,vy:0,vz:0,remaining:40-distance};
    shotOutlets.set(p,exit);
    const feed={frame:{time:1,dt:.05,court:{width:28,height:15},projectiles:[p]},previous:{time:1-span,projectiles:[]}};
    const draw=alpha=>{
      fx.tracers(feed,alpha,balls);fx.sparks.commit();fx.glow.commit();
      const pos=key=>new THREE.Vector3().fromBufferAttribute(fx.sparks.geometry.getAttribute(key),0);
      return [pos('aStart'),pos('aEnd')];
    };
    const launch=1-steps/120/span;
    draw(launch-.01);assert.equal(balls.count,0);assert.equal(fx.glow.geometry.drawRange.count,0);
    const [tail,head]=draw(launch+.004/span);
    assert.equal(balls.count,1);assert.ok(tail.distanceTo(exit)<1e-6);
    const end=new THREE.Vector3(.22+distance,.55,0);
    assert.ok(head.distanceTo(exit.clone().lerp(end,.004*120/steps))<1e-6);
    assert.ok(fx.glow.geometry.getAttribute('aAlpha').getX(0)>.6);
    assert.ok(draw(1)[1].distanceTo(end)<1e-6);
    assert.ok(draw(1.01)[1].x>end.x);
  }
});

test('17 mm bursts never drive gimbal recoil while 42 mm shots retain it',()=>{
  for(const name of ['types','ricochets'])deps['./'+name]=load(name+'.ts');
  const {FxWorld,pulses}=load('effects.tsx','\nexport {FxWorld};');
  const fx=new FxWorld();
  fx.muzzle=()=>{};
  for(const role of ['infantry','sentry','hero','heavy']){
    const r={id:'red-7',role,x:14,y:7.5,z:0,aim:0,pitch:0};
    const feed={frame:{court:{width:28,height:15},robots:[r]},previous:null};
    pulses.clear();
    for(let i=0;i<10;i++){
      fx.spawn({type:'shot',robot:r.id,role,x:14.2,y:7.5,z:.5,muzzle_origin:true},feed,i/10);
      assert.equal(pulses.has('shot:'+r.id),role==='hero'||role==='heavy');
    }
  }
});
