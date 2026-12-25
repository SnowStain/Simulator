const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const ts=require('typescript'),THREE=require('three');

test('hangar lens uses the current mouse angles on the first draw and never coasts',()=>{
  let now=0;
  const scope={exports:{},require,performance:{now:()=>now}};
  const src=fs.readFileSync(path.join(__dirname,'../frontend/src/commandView.ts'),'utf8');
  vm.runInNewContext(ts.transpileModule(src,{compilerOptions:{
    module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022
  }}).outputText,scope);
  const view=new scope.exports.CommandView(),scene=new THREE.Scene();
  let pose;
  const gl={render:(_,eye)=>{pose=[eye.rotation.x,eye.rotation.y];}};
  const frame={arena:{width:28,height:15},robots:[]};
  for(const team of ['red','blue']){
    const hangar={id:team+'-6',team,x:13,y:8,radius:.2,drones:[{state:'docked',dock:[13,8,2]}]};
    const gimbal={mode:'hangar',yaw:0,pitch:-.24};
    const draw=()=>view.draw(gl,scene,frame,hangar,1440,900,gimbal);
    draw();
    for(const yaw of [2.8,-1.4,0]){
      now+=8;
      Object.assign(gimbal,{yaw,pitch:yaw/3});
      draw();
      const expected=[gimbal.pitch,-Math.PI/2-((team==='red'?0:Math.PI)+yaw)];
      assert.deepEqual(pose,expected);
      for(const delta of [8,16,33,550]){
        now+=delta;
        draw();
        assert.deepEqual(pose,expected);
      }
    }
  }
});
