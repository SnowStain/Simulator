const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),ts=require('typescript');
const T=require(path.join(path.dirname(require.resolve('three')),'three.module.js'));
const {GLTFLoader}=require('three/examples/jsm/loaders/GLTFLoader.js');
const rules=require('../config/rules.json');

// Run the actual deck builder with a recording stencil canvas. No WebGL context required.
const circles=[];
const context={
  fillRect(){},fillText(){},beginPath(){},closePath(){},lineTo(){},stroke(){},
  save(){},translate(){},rect(){},clip(){},rotate(){},restore(){},
  arc(x,y){circles.push([x,y]);},
};
const document={createElement:()=>({getContext:()=>context})};
const deps={three:T,'./customModels':{}};
function load(name,extra=''){
  const scope={exports:{},require:id=>deps[id]??require(id),document};
  const src=fs.readFileSync(path.join(__dirname,'../frontend/src',name),'utf8');
  vm.runInNewContext(ts.transpileModule(src+extra,{compilerOptions:{
    module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX,
  }}).outputText,scope);
  return scope.exports;
}
for(const name of ['world','commandView','teamMaterials','rigidMeshes'])deps['./'+name]=load(name+'.ts');
const {buildDeck,droneSeatHeight,droneSeatOffset}=load('HangarDeck.tsx','\nexport {buildDeck};');

test('stock drones seat on the painted lift and clear the shaft throughout travel',async()=>{
  for(const slot of [2761,2762,2763]){
    const design=rules.robot_designs[slot],count=design.drone_count;
    const file=design.asset.replace('/robot-','/drone-');
    const bytes=fs.readFileSync(path.join(__dirname,'../frontend/public',file));
    const {scene}=await new GLTFLoader().parseAsync(Uint8Array.from(bytes).buffer,'');
    const body=deps['./rigidMeshes'].batchFlyingBody(scene);
    const bounds=new T.Box3().setFromObject(body,true),seat=droneSeatHeight(body);
    const edge=new Map(),v=new T.Vector3();
    body.traverse(o=>{
      if(!o.isMesh)return;
      const pos=o.geometry.getAttribute('position');
      for(let i=0;i<pos.count;i++){
        v.fromBufferAttribute(pos,i).applyMatrix4(o.matrixWorld);
        if(Math.max(Math.abs(v.x),Math.abs(v.z))>.06)edge.set(v.x+','+v.z,[v.x,v.z]);
      }
    });
    for(const team of ['red','blue']){
      circles.length=0;
      const bay=rules.maps.rmuc2027.hangars[team],deck=buildDeck(team,count);
      assert.deepEqual(circles,Array.from({length:count},()=>[256,256]));
      const top=design.chassis_size_m[2],half=design.drone.radius_m*.4;
      const dock=[bay.x,bay.y,bay.z+top+half];
      const offset=droneSeatOffset({dock,state:'docked'},bay.z,seat);
      for(const {platform} of deck.pads)platform.removeFromParent();
      deck.root.updateMatrixWorld(true);
      const ray=new T.Raycaster(new T.Vector3(),new T.Vector3(0,-1,0),0,.12);
      for(const [k,{platform}] of deck.pads.entries()){
        const {x,y,z}=platform.position;
        assert.equal(x,k%2?.075:-.075);
        assert.equal(z,k<2?-.075:.075);
        const marking=platform.children[0];
        assert.equal(marking.position.x,0);
        assert.equal(marking.position.z,0);
        if(k<count){
          for(const drop of [0,.054,.108]){
            const painted=y+marking.position.y-drop;
            const bottom=dock[2]-bay.z-drop+offset+bounds.min.y;
            assert.ok(Math.abs(painted-bottom)<1e-7);
          }
          assert.ok(bounds.max.x<.075&&bounds.min.x>-.075&&bounds.max.z<.075&&bounds.min.z>-.075);
        }
        // Cast through the full stroke against the actual rails, tabs and walls.
        const sweep=(dx,dz)=>{
          ray.ray.origin.set(x+dx,top+.001,z+dz);
          assert.equal(ray.intersectObject(deck.root,true).length,0,
            [slot,team,k,dx,dz].join(' '));
        };
        const pos=platform.geometry.getAttribute('position');
        for(let i=0;i<pos.count;i++)sweep(pos.getX(i),pos.getZ(i));
        if(k<count)for(const [dx,dz] of edge.values())sweep(dx,dz);
      }
      deck.dispose();
    }
  }
});
