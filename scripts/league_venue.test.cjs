const test=require('node:test'),assert=require('node:assert/strict');
const T=require('three');
const {hall,leagueStation,stations}=require('../frontend/src/leagueHall.ts');

test('RMUL scenery is selected from the match ID, independent of frame or playback position',()=>{
  const matches=['a','b','c','d'].map(s=>'round-'+s);
  const first=matches.map(leagueStation);
  assert.deepEqual(new Set(first),new Set(stations));
  assert.deepEqual(matches.map(leagueStation),first);
});

test('RMUL centres the LED wall, keeps the South floor and shields both operator desks',()=>{
  // No rasterizer required for the sight-line checks.
  const previous=globalThis.document;
  const noop=()=>{},printed=[];
  const context={save:noop,restore:noop,translate:noop,scale:noop,fillText:text=>printed.push(text),fillRect:noop,beginPath:noop,
    moveTo:noop,lineTo:noop,fill:noop,createLinearGradient:()=>({addColorStop:noop})};
  globalThis.document={createElement:()=>({getContext:()=>context})};
  try{
    let south;
    for(const station of stations){
      printed.length=0;
      const {room,signs,roof,display,glow}=hall(station);
      assert.ok(printed.some(line=>line.includes('XX站')));
      assert.ok(!printed.some(line=>stations.some(name=>line.includes(name))));
      assert.equal(display.x,0);
      assert.ok(display.z< -4);
      const ray=(x,y,z,dx,dy,dz)=>new T.Raycaster(new T.Vector3(x,y,z),new T.Vector3(dx,dy,dz)).intersectObject(room)[0]?.point;
      const mat=new T.Raycaster(new T.Vector3(1,.5,9),new T.Vector3(0,-1,0)).intersectObject(room)[0];
      const colour=new T.Color().fromBufferAttribute(room.geometry.attributes.color,mat.face.a);
      if(station==='华南站')south=colour;
      assert.ok(colour.r>.5&&colour.r>colour.b&&colour.equals(south));
      const paired=station==='重庆站'||station==='东北站';
      for(const side of [-1,1]){
        for(const h of [.47,1.2,1.92])for(const z of [-1.7,0,1.7]){
          const panel=paired?ray(side*3.84+z,h,0,0,0,-1):ray(0,h,z,side,0,0);
          assert.ok(paired?panel.z< -4.3&&panel.z> -5:panel.x*side>6.27&&panel.x*side<8,station+' front panel');
        }
        for(const end of [-1,1]){
          const wall=paired?ray(side*3.84,1.43,-6,end,0,0):ray(side*9,1.43,3*end,0,0,-end);
          const distance=paired?(wall.x-side*3.84)*end:wall.z*end;
          assert.ok(distance>1.95&&distance<2.2,station+' return');
        }
        assert.ok(ray(0,1.91,0,0,0,side).z*side>8,station+' open centre');
      }
      const camera=new T.PerspectiveCamera(50,1,.03,60);
      camera.position.set(0,1,0);
      for(const side of [-1,1,-1]){
        camera.lookAt(side*13,1,0);camera.updateMatrixWorld();
        room.onBeforeRender(null,null,camera);
        const {start,count}=room.geometry.drawRange;
        assert.equal(start===0,side<0);
        assert.equal(start+count===room.geometry.index.count,side>0);
      }
      camera.position.y=2;glow.onBeforeRender(null,null,camera);
      const inside=glow.geometry.drawRange.count;
      camera.position.y=9;glow.onBeforeRender(null,null,camera);
      assert.ok(glow.geometry.drawRange.count>0&&glow.geometry.drawRange.count<inside);
      for(const mesh of [room,signs,roof,glow]){
        assert.equal(mesh.castShadow,false);
        assert.equal(mesh.geometry.groups.length,0);
        mesh.geometry.dispose();mesh.material.map?.dispose();mesh.material.dispose();
      }
    }
  }finally{
    if(previous===undefined)delete globalThis.document;else globalThis.document=previous;
  }
});
