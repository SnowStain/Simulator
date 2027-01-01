const {test}=require('node:test');
const assert=require('node:assert/strict');
const {Group,Vector3}=require('three');
const {galleryTarget}=require('../frontend/src/player/galleryTarget.ts');
const {galleryRounds}=require('../frontend/src/player/galleryRounds.ts');
const {displayScale}=require('../frontend/src/player/hangarView.ts');

test('garage target swaps all four faces without changing scoring planes',()=>{
  const previous=global.document;
  const ctx={scale(){},measureText:()=>({width:60,actualBoundingBoxLeft:30,actualBoundingBoxRight:30,
    actualBoundingBoxAscent:45,actualBoundingBoxDescent:45}),fillText(n){assert.equal(n,'3')}};
  global.document={createElement:()=>({getContext:()=>ctx})};
  try{
    for(const blue of [false,true]){
      const target=galleryTarget(blue,.4);
      const poses=target.panels.map(p=>{p.updateWorldMatrix(true,false);return p.matrixWorld.clone()});
      for(const matrix of [false,true,false,true]){
        const release=target.mount(matrix);
        for(const [i,p] of target.panels.entries()){
          const normal=p.getWorldDirection(new Vector3());
          assert.ok(p.matrixWorld.equals(poses[i]));
          const lamp=p.getObjectByName('SideArmorLamps');
          assert.equal(!!lamp,!matrix);
          assert.equal(!!p.getObjectByName('ArmorNumber'),!matrix);
          const face=matrix?p.children[0]:lamp;
          assert.equal(!!face.material.emissiveMap,matrix);
          assert.equal(face.material.emissive.getHex(),blue?0x008aff:0xff3020);
          const g=galleryRounds(.0084),balls=Array.from({length:g.capacity},()=>new Group());
          const muzzle=p.getWorldPosition(new Vector3()).addScaledVector(normal,.5*displayScale);
          const direction=normal.negate();
          g.fire(0,{muzzle,direction},25,direction,new Vector3(),0,0);
          g.step(.01,target.panels,balls);g.step(.03,target.panels,balls);
          assert.equal(g.hit,i);
          target.light(.7,g.hit);
          assert.equal(face.material.opacity,.7);
        }
        release();
        assert.ok(target.panels.every(p=>!p.children.length));
      }
      target.dispose();
    }
  }finally{if(previous===undefined)delete global.document;else global.document=previous;}
});
