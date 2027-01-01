const test=require('node:test')
const assert=require('node:assert/strict')
const {readFileSync}=require('node:fs')
const {GLTFLoader}=require('three/examples/jsm/loaders/GLTFLoader.js')
const {bindLauncherRollers,legRig,poseLegs}=require('../frontend/src/robotRig.ts')
const {Vector3}=require('three')
const {chainPath}=require('./balance_drive.mjs')

for(const name of ['balance','balance-three','ORIGIN'])test(name+' front and rear 19T drives on both sides',async()=>{
 const bytes=readFileSync('frontend/public/assets/rm27/'+name+'.glb')
 const {scene}=await new GLTFLoader().parseAsync(Uint8Array.from(bytes).buffer,'')
 const origin=name==='ORIGIN'
 for(const side of [-1,1])for(const dir of [-1,1]){
  const x=dir*(origin?94.74:94.74175426),y=-35
  const plane=origin?181.3-(dir>0?16.5:6):dir>0?166.5:159.5
  const loop=chainPath(x,y)
  for(const [i,[u,v]] of loop.entries()){
   const [a,b]=loop[(i+1)%loop.length]
   assert.ok(Math.abs(Math.hypot(a-u,b-v)-12.7)<.2)
  }
  const group=scene.getObjectByName(origin?(side>0?'RightHipDrive':'LeftHipDrive'):'Chassis_CAD')
  const scale=origin?60000/53:1000
  const tips=new Set()
  group.traverse(o=>{
   if(!o.isMesh)return
   const p=o.geometry.attributes.position
   for(let i=0;i<p.count;i++){
    const dx=p.getX(i)*scale-x,dy=p.getY(i)*scale-(origin?0:300)-y
    if(Math.abs(p.getZ(i)*scale*side-plane)>(origin?3:1.01))continue
    // CAD vertices are quantised to 0.01 mm on export.
    if(Math.abs(Math.hypot(dx,dy)-41.58)<(origin?.002:.008))tips.add(Math.round(Math.atan2(dy,dx)*1000))
   }
  })
  assert.equal(tips.size,2*19)
 }
})

test('305 CAD wheel, knee and four-bar axes close throughout asymmetric travel with either head',async()=>{
 const {leg_min_m:min,leg_max_m:max}=require('../config/rules.json').robot_designs[305]
 const point=(part,x=0,y=0)=>part.localToWorld(new Vector3(x,y,0)).setZ(0)
 const same=(p,q)=>assert.ok(p.distanceTo(q)<1e-6,p.toArray()+' vs '+q.toArray())
 for(const name of ['balance','balance-three']){
  const bytes=readFileSync('frontend/public/assets/rm27/'+name+'.glb')
  const {scene}=await new GLTFLoader().parseAsync(Uint8Array.from(bytes).buffer,'')
  const rig=legRig(scene),wheels=[0,1].map(i=>scene.getObjectByName('Wheel_'+i))
  for(let j=0;j<=100;j++){
   const f=j/100
   poseLegs(rig,[min+f*(max-min),max-f*(max-min)],wheels,[.3*f,-.3*f])
   scene.updateMatrixWorld(true)
   for(const [i,t] of rig.thigh.entries()){
    const part=k=>t.getObjectByName(t.name+'_'+k)
    same(point(rig.shank[i],0,-.25),point(wheels[i]))
    same(point(part('Piston')),point(rig.shank[i],0,-.0486))
    same(point(part('Crank'),-.1134),point(part('Tie')))
    same(point(part('Tie'),-.135),point(part('Rocker'),.135))
    same(point(part('Parallel')),point(part('Rocker'),-.064778,.017111))
    same(point(part('Parallel'),0,-.0966),point(rig.shank[i],.017111,.064778))
   }
  }
 }
})

test('ORIGIN independent left aim lens and counter-rotating rollers stay on pitch',async()=>{
 const bytes=readFileSync('frontend/public/assets/rm27/ORIGIN.glb')
 const {scene}=await new GLTFLoader().parseAsync(Uint8Array.from(bytes).buffer,'')
 const get=name=>scene.getObjectByName(name),pitch=get('GunPitch')
 const tx=get('VT03'),cam=get('OriginAimCamera'),l=get('OriginLeftRoller'),r=get('OriginRightRoller')
 const receiver=get('OriginReceiver')
 assert.ok(receiver.parent===pitch)
 for(const part of [tx,cam,l,r])assert.ok(part.parent===receiver,part.name)
 for(const center of [tx.position.x+.078505/2,cam.position.x]){
  assert.ok(Math.abs(center-l.position.x-.0109)<1e-6)
  assert.ok(Math.abs(center-r.position.x-.0109)<1e-6)
 }
 assert.ok(cam.position.z<tx.position.z&&tx.position.y>0)
 assert.ok(l.position.z<0&&r.position.z>0&&l.position.x<get('MuzzleSpeedModule').position.x)
 const edges=[]
 cam.traverse(o=>{
  if(!o.isMesh)return
  o.geometry.computeBoundingBox()
  edges.push(o.geometry.boundingBox.min.x,o.geometry.boundingBox.max.x)
 })
 const center=cam.position.x+(Math.min(...edges)+Math.max(...edges))/2
 assert.ok(center>=.01&&center<=.02)
 const spin=bindLauncherRollers(scene)
 for(const a of [0,.72,1.8,0]){spin(a);assert.equal(l.rotation.y,a);assert.equal(r.rotation.y,-a)}
})

test('305 TB48 stays behind both rear guards and the 4310 flange follows yaw on both heads',async()=>{
 const {bindBalanceDrive}=require('../frontend/src/balancePitch.ts')
 const {Raycaster,DoubleSide}=require('three')
 for(const name of ['balance','balance-three']){
  const bytes=readFileSync('frontend/public/assets/rm27/'+name+'.glb')
  const {scene}=await new GLTFLoader().parseAsync(Uint8Array.from(bytes).buffer,'')
  const get=n=>scene.getObjectByName(n),drive=bindBalanceDrive(scene)
  const battery=get('BalanceTB48'),input=get('BalanceYawInput'),output=get('BalanceYawOutput')
  const yaw=get('Turret'),neck=get('BalanceNeck')
  assert.equal(battery.parent,get('Chassis'))
  assert.equal(input.parent,battery.parent)
  assert.equal(output.parent,yaw)
  assert.equal(neck.parent,yaw)
  const {position,color}=battery.geometry.attributes
  let top=0
  for(let i=0;i<position.count;i++){
   if(position.getY(i)<.345)continue
   assert.ok(color.getX(i)<.02&&color.getY(i)<.02&&color.getZ(i)<.02)
   top++
  }
  assert.ok(top>10)
  scene.updateMatrixWorld(true)
  neck.material.side=output.material.side=DoubleSide
  for(const sign of [-1,1]){
   const ray=new Raycaster(new Vector3(-.145,.302,sign*.1),new Vector3(0,0,-sign),0,.008)
   const hit=ray.intersectObject(get('Chassis_CAD'),true)[0]
   assert.ok(hit&&Math.abs(hit.distance-.006)<.00001)
   for(const x of [-.023,.023]){
    // The bore must go through both solids. Probe the mating faces
    // 3.5 mm above the bore, allowing 0.05 mm for mesh simplification.
    const probe=new Raycaster(new Vector3(x,.3645,sign*.025),new Vector3(0,0,-sign),0,.019)
    assert.equal(probe.intersectObjects([neck,output]).length,0)
    probe.ray.origin.y=.368
    const inner=probe.intersectObject(neck).at(-1),outer=probe.intersectObject(output)[0]
    assert.ok(Math.abs(inner.distance-outer.distance)<.00005)
   }
  }
  for(let i=0;i<=36;i++){
   yaw.rotation.y=i*Math.PI/18
   drive(.15)
   scene.updateMatrixWorld(true)
   assert.equal(input.rotation.y,yaw.rotation.y)
   for(const x of [-.023,.023])for(const z of [-.0148,.0148]){
    const p=new Vector3(x,.3645,z)
    assert.ok(neck.localToWorld(p.clone()).distanceTo(output.localToWorld(p.clone()))<1e-7)
   }
  }
 }
})

for(const file of ['balance','balance-three','robot-2771-spec2027','robot-2771-three']){
  test(file+' has a closed 4310 belt, aligned flanges and independent yaw',async()=>{
    const {bindBalanceDrive}=require('../frontend/src/balancePitch.ts')
    const {MeshBVH}=require('three-mesh-bvh')
    const bytes=readFileSync('frontend/public/assets/rm27/'+file+'.glb')
    const {scene}=await new GLTFLoader().parseAsync(Uint8Array.from(bytes).buffer,'')
    const get=n=>scene.getObjectByName(n),yaw=get('Turret'),belt=get('BalanceYawBelt')
    const input=get('BalanceYawInput'),output=get('BalanceYawOutput'),drive=bindBalanceDrive(scene)
    assert.equal(input.parent,get('Chassis'))
    assert.equal(belt.parent,input.parent)
    assert.equal(output.parent,yaw)
    assert.equal(input.position.x,-.065)
    assert.equal(input.position.y,yaw.position.y)
    assert.equal(belt.position.y,yaw.position.y)
    const {position,uv}=belt.geometry.attributes
    assert.equal(uv.getX(0),0)
    assert.equal(uv.getX(uv.count-1),60)
    for(let i=0;i<position.count;i++){
      const x=position.getX(i),r=Math.hypot(x-Math.min(0,Math.max(-.065,x)),position.getZ(i))
      assert.ok(r>=.02655&&r<.0285)
      assert.ok(Math.abs(position.getY(i)-.3535)<.003)
    }
    const mount=get('DoglegYawMount')
    if(file.startsWith('robot-2771')){
      assert.equal(mount.parent,input.parent)
      assert.equal(mount.position.y,yaw.position.y)
      const g=mount.geometry
      const {color,position:p}=g.attributes
      let carbon=0,motor=0
      for(let i=0;i<p.count;i++){
        if(color.array[4*i+3]===102*256+79){
          carbon++
          assert.ok(p.getY(i)>.33249&&p.getY(i)<.33851)
        }
        if(p.getY(i)<.32&&Math.abs(p.getX(i)+.065)<.029)motor++
      }
      assert.ok(carbon>300&&motor>100)
    }
    const fixed=new MeshBVH(belt.geometry.clone())
    const links=[input,output,get('BalanceNeck'),mount].filter(Boolean).map(m=>[m,new MeshBVH(m.geometry.clone())])
    for(let i=0;i<=36;i++){
      yaw.rotation.y=i*Math.PI/18
      drive(.2)
      scene.updateMatrixWorld(true)
      assert.equal(input.rotation.y,yaw.rotation.y)
      assert.ok(Math.abs(belt.material.map.offset.x-(yaw.rotation.y*34/(2*Math.PI))%1)<1e-7)
      for(const [m,bvh] of links){
        if(i&&m===mount)continue
        const transform=belt.matrixWorld.clone().invert().multiply(m.matrixWorld)
        assert.equal(fixed.bvhcast(bvh,transform,{intersectsTriangles:(a,b)=>a.intersectsTriangle(b)}),false,m.name)
      }
    }
  },30000)
}

test('2771 reuses the 305 shaft and neck meshes without moving its pitch pivot',async()=>{
 const {read}=await import('./glb_io.mjs')
 const load=name=>read(readFileSync('frontend/public/assets/rm27/'+name+'.glb'))
 const streams=({node,doc,data},name)=>{
  const [part]=doc.meshes[node(name).mesh].primitives
  return [part.indices,...Object.values(part.attributes)].map(i=>data[doc.accessors[i].bufferView])
 }
 for(const [balance,dog] of [['balance','robot-2771-spec2027'],['balance-three','robot-2771-three']]){
  const original=load(balance),mounted=load(dog)
  for(const part of ['BalanceYawInput','BalanceYawOutput','BalanceNeck','BalanceYawBelt']){
   const src=streams(original,part),dst=streams(mounted,part)
   assert.equal(src.length,dst.length)
   src.forEach((b,i)=>assert.ok(b.equals(dst[i]),part))
  }
  assert.ok(Math.abs(mounted.node('Turret').translation[1]+.0447128527775)<1e-10)
  for(const [i,coordinate] of original.node('GunPitch').translation.entries()){
   assert.ok(Math.abs(mounted.node('GunPitch').translation[i]-coordinate)<1e-10)
  }
 }
})
