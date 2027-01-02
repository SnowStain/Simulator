const test=require('node:test'),assert=require('node:assert/strict');
const T=require('three');
const court=require('../config/rmul2027.json');
const {leagueGeometry,leagueZoneTint,createLeagueField}=require('../frontend/src/leagueField.ts');
const {bindFieldBake,readFieldBake}=require('../frontend/src/fieldBake.ts');
const {terrainHeight,pointInPolygon}=require('../frontend/src/terrain.ts');
const {TEAM_COLORS}=require('../frontend/src/types.ts');

test('league boundaries are non-emitting floor paint with live ownership and contested colours',()=>{
  const field=createLeagueField(court);
  try{
    const {bounds,colors}=field.markings;
    assert.equal(field.root.children.length,2);
    for(const mesh of field.root.children){
      assert.ok(mesh.receiveShadow&&mesh.material.isMeshStandardMaterial);
      assert.equal(mesh.material.emissive.getHex(),0);
    }
    assert.equal(bounds.length,3);
    for(const {x,y,z,w} of bounds){
      assert.equal(y,terrainHeight(court,x+court.width/2,z+court.height/2));
      assert.equal(w,x===0?1.5:.6);
      for(const [dx,dz] of [[1,0],[-1,0],[0,1],[0,-1]]){
        const ray=new T.Raycaster(new T.Vector3(x+dx*(w-.009),.8,z+dz*(w-.009)),new T.Vector3(0,-1,0));
        const hit=ray.intersectObject(field.root.children[0])[0];
        assert.ok(Math.abs(hit.point.y-y)<.0005);
      }
    }
    const i=bounds.findIndex(v=>v.x===0&&v.z===0);
    assert.ok(i>=0);
    const neutral=colors[i].clone(),original=colors.map(c=>c.clone());
    for(const state of [{owner:'red'},{owner:'blue'},{contested:true},undefined]){
      field.update({central:state});
      const c=new T.Color(leagueZoneTint('central',state));
      assert.ok(colors[i].equals(c));
      assert.ok(colors.every((c,j)=>j===i||c.equals(original[j])));
    }
    assert.ok(neutral.equals(colors[i]));
  }finally{field.dispose();}
});

test('RMUL 2027 figures 3-5 to 3-10: mirrored supply, dock, control and tunnel cards',()=>{
  assert.deepEqual([court.width,court.height,court.floor_slope_deg],[12,8,0]);
  const card=id=>court.zones.find(z=>z.id===id);
  assert.deepEqual(card('central').polygon,[[4.5,2.5],[7.5,2.5],[7.5,5.5],[4.5,5.5]]);
  for(const side of ['red','blue']){
    const supply=card(side+'_supply'),bench=card(side+'_workbench');
    const spread=Object.values(court.spawn_points[side]);
    assert.equal(spread.length,3);
    for(const [i,[x,y]] of spread.entries()){
      assert.equal(terrainHeight(court,x,y),.003);
      for(const dx of [-.325,.325])for(const dy of [-.30,.30])
        assert.ok(pointInPolygon(x+dx,y+dy,supply.polygon));
      for(const [ox,oy] of spread.slice(i+1))assert.ok(Math.hypot(ox-x,oy-y)>.88);
    }
    const [x,y]=court.spawn_points[side]['1'];
    assert.ok(Math.hypot(bench.x-x,bench.y-y)<=bench.radius);
    const deck=card(side+'_highland'),tunnel=card(side+'_tunnel');
    assert.equal(deck.owner,null);
    assert.equal(terrainHeight(court,deck.x,deck.y),deck.card_z_m);
    assert.equal(terrainHeight(court,tunnel.x,tunnel.y),tunnel.card_z_m);
    assert.deepEqual([supply.group,supply.order,tunnel.group,tunnel.order],[side,1,side,2]);
  }
  assert.equal(leagueZoneTint('red_highland',{owner:'blue'}),TEAM_COLORS.blue);
  assert.equal(leagueZoneTint('central',{owner:'red'}),TEAM_COLORS.red);
  assert.notEqual(leagueZoneTint('central',{owner:'red',contested:true}),TEAM_COLORS.red);
});

test('RMUL measured 3D surfaces match the Rapier probes including metal plate clearance',()=>{
  const {top,side,margin}=leagueGeometry(court);
  assert.equal(margin,.3);
  const mat=new T.MeshBasicMaterial();
  const objects=[new T.Mesh(top,mat),new T.Mesh(side,mat)];
  const v=(...p)=>new T.Vector3(...p);
  try{
    for(const d of [1,-1]){
      function cast(x,y,z,dx,dy,dz){
        const ray=new T.Raycaster(v(d*(x-6),z,d*(y-4)),v(d*dx,dz,d*dy).normalize(),0,Math.hypot(dx,dy,dz));
        return ray.intersectObjects(objects)[0]?.distance;
      }
      for(const [x,y,z] of [[.375,.225,.4],[1.25,1,.003],[1.9,4.1,0],[3.5,3.2,.2012],[2.6,3.2,.2],
        [4.4,3.2,.4],[3.5,.54,.27],[3.5,.03,.24],[3.5,1.05,.24],[6,4,.01]]){
        const actual=.8-cast(x,y,.8,0,0,-1);
        assert.ok(Math.abs(actual-z)<1e-6,'height '+x+','+y+' got '+actual);
      }
      assert.equal(cast(2.4,.54,.249,2.2,0,0),undefined);
      assert.ok(Math.abs(cast(2.4,.54,.26,2.2,0,0)-.925)<1e-6);
      assert.ok(Math.abs(cast(3.5,.54,.1,0,0,1)-.15)<1e-6);
      assert.ok(Math.abs(cast(.5,3.2,.18,-1,0,0)-.5)<1e-6);
      assert.equal(cast(.5,3.2,.41,-1,0,0),undefined);
    }
  } finally {top.dispose();side.dispose();mat.dispose();}
});

test('RMUL STEP colours and gloss survive the bake, with separate light above and below both tunnels',()=>{
  const field=createLeagueField(court);
  const bake=readFieldBake(require('node:fs').readFileSync('frontend/src/leagueBake.bin'));
  const binding=bindFieldBake(field.root,bake);
  try{
    assert.ok(binding);
    const [top,side]=field.root.children;
    for(const mesh of [top,side]){
      assert.equal(mesh.material.aoMap,binding.map);
      assert.equal(mesh.material.vertexColors,true);
      assert.equal(mesh.material.map,null);
    }
    const palette=new Set();
    const {color,leagueGloss}=top.geometry.attributes;
    for(let i=0;i<color.count;i++)palette.add(new T.Color().fromBufferAttribute(color,i).getHex());
    for(const tint of [0xff0000,0x0002ff,0x00ff00])assert.ok(palette.has(tint));
    for(const s of [-1,1]){
      function probe(x,y,h){
        const ray=new T.Raycaster(new T.Vector3(s*(x-6),h,s*(y-4)),new T.Vector3(0,-1,0));
        const {uv1,face}=ray.intersectObject(top)[0];
        const i=Math.floor(uv1.y*bake.height)*bake.width+Math.floor(uv1.x*bake.width);
        return {light:bake.pixels[i],gloss:leagueGloss.getX(face.a)};
      }
      const plate=probe(3.5,.54,.8),under=probe(3.5,.54,.18),open=probe(1,4,.8);
      assert.ok(plate.light>235&&open.light>235);
      assert.ok(under.light<plate.light-40);
      assert.ok(probe(2.48,3.1,.8).light<open.light-40);
      const desk=probe(.375,.225,.8);
      assert.ok(plate.gloss>desk.gloss&&desk.gloss>open.gloss);
    }
  }finally{binding?.dispose();field.dispose();}
});
