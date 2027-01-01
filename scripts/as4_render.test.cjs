const {test}=require('node:test');
const assert=require('node:assert/strict');
const T=require('three');
const {gameDeck}=require('../frontend/src/as4Rig.mjs');

test('AS4 shares repeated hardware within one rig and releases it independently',()=>{
  const red=gameDeck('red'),blue=gameDeck('blue',true);
  function inspect(deck){
    const shapes=new Set(),coils=[];
    deck.model.traverse(o=>{
      if(!o.isMesh)return;
      shapes.add(o.geometry);
      if(o.geometry.parameters?.tubularSegments===648)coils.push(o);
    });
    assert.equal(coils.length,16);
    assert.equal(new Set(coils.map(o=>o.geometry)).size,1);
    return {shapes,coils};
  }
  try{
    const a=inspect(red),b=inspect(blue);
    assert.ok(a.shapes.size<300);
    for(const g of a.shapes)assert.ok(!b.shapes.has(g));
    red.pose(3,red.pads.map((_,i)=>[i===0?0:.094,1,0,0]));
    assert.notEqual(a.coils[0].scale.y,a.coils.at(-1).scale.y);
  }finally{red.dispose();blue.dispose();}
});

test('AS4 reduces distant fitting triangles and restores the original mesh on approach and zoom',()=>{
  for(const multi of [false,true]){
    const deck=gameDeck('blue',multi),camera=new T.PerspectiveCamera(42,16/9,.05,90);
    const faces=()=>deck.root.children.reduce((sum,o)=>{
      if(!o.isMesh)return sum;
      if(!o.isBatchedMesh)return sum+(o.geometry.index?.count??o.geometry.attributes.position.count)*o.count/3;
      for(let i=0;i<o.instanceCount;i++)sum+=o.getGeometryRangeAt(o.getGeometryIdAt(i)).count/3;
      return sum;
    },0);
    function move(z,zoom=1){
      camera.position.z=z;camera.zoom=zoom;camera.updateProjectionMatrix();camera.updateMatrixWorld();
      deck.selectDetail(camera,1147);
      return faces();
    }
    try{
      const near=move(1),far=move(10);
      assert.ok(far<near*.6,[near,far].join('/'));
      camera.position.z=18;camera.updateMatrixWorld();
      deck.selectDetail(camera,1147,true);
      assert.ok(deck.root.children.some(o=>o.isMesh&&!o.visible));
      assert.ok(deck.root.children.filter(o=>o.castShadow).every(o=>o.visible));
      deck.selectDetail(camera,1147,false);
      assert.ok(deck.root.children.every(o=>o.visible));
      assert.equal(move(6),far);
      assert.equal(move(10,5),near);
      assert.equal(move(6),near);
      assert.equal(move(10),far);
      assert.equal(move(1),near);
    }finally{deck.dispose();}
  }
});

function parts(deck){
  const rows=[],matrix=new T.Matrix4(),color=new T.Color(),bound=new T.Sphere();
  for(const obj of deck.root.children){
    if(!obj.isMesh)continue;
    const g=obj.geometry;
    assert.ok(obj.frustumCulled&&obj.receiveShadow);
    if(!obj.boundingSphere)obj.computeBoundingSphere();
    for(let i=0;i<(obj.isBatchedMesh?obj.instanceCount:obj.count);i++){
      if(obj.isBatchedMesh&&!obj.getVisibleAt(i))continue;
      obj.getMatrixAt(i,matrix);
      obj.getColorAt(i,color);
      let count;
      if(obj.isBatchedMesh){
        const id=obj.getGeometryIdAt(i);
        count=obj.getGeometryRangeAt(id).count;
        obj.getBoundingSphereAt(id,bound);
      }else{
        count=g.index?.count??g.attributes.position.count;
        bound.copy(g.boundingSphere);
      }
      bound.applyMatrix4(matrix);
      assert.ok(bound.center.distanceTo(obj.boundingSphere.center)+bound.radius<=obj.boundingSphere.radius+1e-6);
      rows.push([obj.scale.x,obj.castShadow,count,...color.toArray(),...matrix.elements].join(','));
    }
  }
  return rows.sort();
}

test('AS4 multi-draw keeps all visible part poses, finishes, shadow casters and bounds',()=>{
  const reference=gameDeck('blue'),packed=gameDeck('blue',true);
  try{
    assert.equal(packed.root.children.filter(o=>o.isMesh).length,8);
    const states=packed.pads.map(()=>[.094,1,0,0]);
    for(const [t,index,drop,grip,guide,reset] of [
      [0,0,.094,1,0,0],[1.5,3,.063,0,.3,0],[1.9,1,.03,0,.8,0],
      [2.6,2,0,0,1,0],[3,1,-.0325,0,1,1],[3,2,.094,1,0,0],[17.4,0,0,0,1,1],
    ]){
      states[index]=[drop,grip,guide,reset];
      reference.pose(t,states,.4,-.3);
      packed.pose(t,states,.4,-.3);
      const expected=parts(reference),actual=parts(packed);
      assert.equal(actual.length,expected.length);
      for(let i=0;i<actual.length;i++)assert.equal(actual[i],expected[i]);
    }
  }finally{reference.dispose();packed.dispose();}
});

test('AS4 reuses stationary branches while a camera swivels or one lift moves',()=>{
  const deck=gameDeck('red');
  try{
    const states=deck.pads.map(()=>[.094,1,0,0]);
    const versions=()=>deck.root.children.filter(o=>o.isMesh).map(o=>o.instanceMatrix.version);
    deck.pose(3,states);
    const initial=versions();
    deck.pose(3,states);
    assert.deepEqual(versions(),initial);
    deck.pose(3,states,.3,.1);
    const turned=versions();
    assert.ok(turned.some((x,i)=>x>initial[i])&&turned.some((x,i)=>x===initial[i]));
    states[2][0]=.05;
    deck.pose(3,states,.3,.1);
    assert.equal(deck.pads[2].platform.position.y,.15);
    const lifted=versions();
    assert.ok(lifted.some((x,i)=>x>turned[i])&&lifted.some((x,i)=>x===turned[i]));
  }finally{deck.dispose();}
});
