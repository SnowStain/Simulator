const {test}=require('node:test')
const assert=require('node:assert/strict')
const fs=require('node:fs'),path=require('node:path')
const {createHash}=require('node:crypto')
const T=require(path.join(path.dirname(require.resolve('three')),'three.module.js'))
const {GLTFLoader}=require('three/examples/jsm/loaders/GLTFLoader.js')
const {prepareRobotScene}=require('../frontend/src/customModels.ts')
const {cloneForTeam}=require('../frontend/src/teamMaterials.ts')
const {bindGroundOptics}=require('../frontend/src/groundOptics.ts')
const {bindFoldingOmni}=require('../frontend/src/foldingOmni.ts')
const read=f=>fs.readFileSync(path.join(__dirname,'..',f))
const json=f=>JSON.parse(read(f))
const assets=json('frontend/src/rm26Assets.json')
const designs=json('config/rules.json').robot_designs
const hardware=json('player/catalog.json')['drive/models']
const slots=[2736,2737,2738,2775,2776]
const samples=read('simulation/src/rm26_envelope.in').toString().split(/\r?\n/)
const table=key=>JSON.parse(samples.find(l=>l.startsWith('static '+key+':')).split('=')[1].slice(0,-1))
const poses=samples.filter(l=>/^\[-?\d/.test(l)).map(l=>JSON.parse(l.slice(0,-1)))
const point=(o,v=new T.Vector3())=>o.localToWorld(v)
const bounds=o=>new T.Box3().setFromObject(o,true)
const near=(v,x,why='',eps=2e-6)=>assert.ok(Math.abs(v-x)<eps,why+' '+v+' != '+x)
const close=(p,a,label)=>p.toArray().forEach((x,i)=>near(x,a[i],label))

async function robot(slot){
  const url=designs[slot].asset,bytes=read('frontend/public'+url)
  assert.equal(createHash('sha256').update(bytes).digest('hex').slice(0,12),assets[url])
  const {scene}=await new GLTFLoader().parseAsync(Uint8Array.from(bytes).buffer,'')
  const root=cloneForTeam(prepareRobotScene(scene,url,false),'blue')
  const get=n=>{const o=root.getObjectByName(n);assert.ok(o,n+' for '+slot);return o}
  const set=bindFoldingOmni(root)
  const pose=(p,yaw=0,pitch=0)=>{
    get('Turret').rotation.y=yaw
    get('GunPitch').rotation.z=pitch
    set(p);root.updateMatrixWorld(true)
  }
  pose(0)
  return {root,get,pose}
}

test('RM26 roster has three infantry and two sentries in both the catalogue and game',()=>{
  assert.equal(poses.length,slots.length*61)
  assert.deepEqual(Object.keys(assets),slots.map(slot=>designs[slot].asset))
  for(const slot of slots){
    assert.equal(designs[slot].role,slot>=2775?'sentry':'infantry')
    assert.equal(designs[slot].asset,hardware.models[slot].asset)
    assert.equal(hardware.seasons['2027'].legal_models.filter(m=>m===slot).length,1)
    assert.ok(designs[slot].folded_height_m<=.25)
  }
})
for(const [index,slot] of slots.entries())test('RM26 '+slot+' geometry, motion, armour, camera and clearance agree with simulation',async()=>{
  const {root,get,pose}=await robot(slot)
  const sight=bindGroundOptics(root)
  const head=get('GunPitch'),turret=get('Turret'),bore=get('Bore'),aim=get('AimCamera'),eye=get('OpticalCenter')
  const vt=get(slot===2776?'VT03Upright':'VT03Inverted'),minor=root.getObjectByName('SmallYaw')
  const radar=root.getObjectByName('Radar')
  const base=table('YAW_X')[index],offset=table('SMALL_YAW_X')[index]
  near(base,turret.position.x);near(offset,minor?.position.x??0)
  assert.equal(!!minor,slot===2775);assert.equal(!!radar,slot===2775)
  const optics=table('OPTICS')[index]
  close(eye.position,optics,'eye')
  near(bore.position.x,designs[slot].muzzle_reach_m)
  near(bore.position.y,optics[3])
  near(bore.position.z,0)
  assert.equal(vt.parent,head)
  near(new T.Vector3(0,1,0).applyQuaternion(vt.quaternion).y,slot===2776?1:-1)
  close(point(eye),point(vt).toArray(),'upright optical frame')
  if(slot===2776){
    // +X is forward; from the operator's seat the camera is to the left.
    assert.equal(root.getObjectByName('VT03Inverted'),undefined)
    near(eye.position.y,.0282+.0139504,'lens above upright mounting feet')
    const pan=bounds(get('LiftPan'))
    near(pan.max.x-pan.min.x,.127,'motor bed length',.001)
    const motor=bounds(get('YawMotorPulley')),driven=bounds(get('YawPulley'))
    near(motor.max.z-motor.min.z,driven.max.z-driven.min.z,'equal yaw pulley diameters')
    near(pan.max.z-pan.min.z,.108,'compact lift pan width')
    near(aim.position.z,-.042,'left aim camera')
    near(aim.position.y,bore.position.y)
    near(vt.position.z,bore.position.z,'VT03 over bore')
    assert.ok(bounds(vt).min.y>bounds(get('MuzzleSpeedModule')).max.y)
    assert.ok(bounds(aim).max.z<bounds(get('MuzzleSpeedModule')).min.z)
    assert.equal(head.parent,turret)
    assert.equal(turret.parent,get('LiftTable'))
    assert.equal(get('LaunchRoof').parent,head)
    assert.equal(root.getObjectByName('Barrel17'),undefined)
    const beamSpacing=point(get('UpperBeamRightGuide')).z-point(get('UpperBeamLeftGuide')).z
    const tube=bounds(get('MuzzleSpeedModule')),roof=bounds(get('LaunchRoof'))
    near(beamSpacing,.192,'fixed beam centres')
    near(roof.max.z-roof.min.z,.112,'perforated plate width')
    near(bounds(get('RightRoller')).max.z-bounds(get('LeftRoller')).min.z,.1335,'roller envelope')
    near(tube.max.z-tube.min.z,.0434,'SM01 width')
    near(tube.max.x,point(bore).x,'shot leaves the end of the barrel')
    near(bounds(vt).max.z-bounds(vt).min.z,.060424,'unchanged VT03 housing')
    assert.equal(get('LiftNut').parent,get('LiftTable'))
    const cover=get('FrontServiceCover')
    assert.equal(cover.parent,get('Chassis'))
    for(const x of [.075,.105,.145,.19])for(const z of [-.05,0,.05]){
      const ray=new T.Raycaster(new T.Vector3(x,.3,z),new T.Vector3(0,-1,0))
      assert.ok(ray.intersectObject(cover,true).length,'closed front deck')
    }
    assert.equal(get('LiftScrew').parent,get('Chassis'))
    assert.equal(get('MuzzleWell').parent,get('FrontFrame'))
    const magazine=get('FrontMagazine'),span=bounds(magazine),sill=bounds(get('SlotFloor'))
    assert.equal(magazine.parent,get('MuzzleWell'))
    const rounds=get('StoredRounds')
    assert.equal(rounds.parent,magazine)
    assert.equal(rounds.children.length,1)
    const balls=rounds.children[0]
    assert.equal(balls.material.name,'FluorescentTPU')
    assert.ok(balls.material.emissive.g>0)
    const vertices=balls.geometry.attributes.position
    const filled=new Set()
    for(let i=0;i<vertices.count;i++){
      const x=vertices.getX(i),y=vertices.getY(i),z=vertices.getZ(i)
      if(x>.212&&Math.abs(z)<.093){
        assert.ok(x<.230&&y>.046&&y<.078,'inside recessed cross-bin')
        if(Math.abs(z)<.008)filled.add('centre')
      }else{
        assert.ok(Math.abs(z)>.066&&Math.abs(z)<.154&&y>.055&&y<.1155,'inside side bin')
        filled.add(z<0?'left':'right')
      }
    }
    assert.equal(filled.size,3)
    near(span.min.x,.024,'nested magazine sleeve')
    near(bounds(get('SlotLeft')).min.x,.100,'magazine starts beside beam ends')
    near(span.max.x,.238,'magazine reaches front tray edge')
    near(span.max.z-span.min.z,.312,'magazine across the front tray')
    near(sill.max.x,span.max.x,'sill reaches the leading edge')
    for(const name of ['SlotLeft','SlotRight']){
      const wall=get(name)
      assert.equal(wall.parent,magazine)
      assert.ok(sill.intersectsBox(bounds(wall)),'front sill spans both shoulders')
    }
    const rear=bounds(get('MagazineRear')),front=bounds(get('MagazineFrontWall'))
    near(front.max.y,.20535,'closed front wall below transmitter',.00003)
    near(span.max.y,.233,'raised shoulders')
    near(rear.max.y,span.max.y,'rear corners')
    for(const name of ['MagazineLeft','MagazineRight']){
      const side=bounds(get(name))
      near(side.max.y,span.max.y,'raised corner rim')
      assert.ok(side.intersectsBox(span)&&side.intersectsBox(rear),'side joins front and rear')
    }
    assert.deepEqual(get('Chassis').userData.foldTracks.map(([name])=>name),['Chassis','FrontFrame','LiftTable','WheelbaseLink','LowerGrille'])
  }else assert.ok(vt.position.z>bore.position.z&&bore.position.z>aim.position.z)
  if(slot===2775||slot===2736){
    const lamp=get('LI01')
    if(slot===2775){
      const bay=get('AftBay')
      assert.equal(bay.parent,turret)
      assert.equal(lamp.parent,bay)
    }else assert.equal(lamp.parent,get('Chassis'))
    const face=new T.Vector3(1,0,0).transformDirection(lamp.matrixWorld)
    if(slot===2775){
      assert.ok(lamp.position.z<-.18&&face.z<-.9,'lamp on the left of the sentry')
    }else {
      close(face,[Math.SQRT1_2,Math.SQRT1_2,0],'chassis LI01 faces forward and up')
      const before=point(lamp)
      pose(0,1)
      close(point(lamp),before.toArray(),'LI01 does not follow yaw')
      pose(0)
    }
  }
  if(minor){
    assert.equal(minor.parent,turret)
    assert.ok(minor.position.x>0)
    assert.equal(radar.parent,turret)
    assert.ok(radar.position.x>minor.position.x)
    assert.equal(root.getObjectsByProperty('name','Radar').length,1)
  }
  const sideSensors=slot===2776?['LeftMID360','RightMID360'].map(get):[]
  for(const [i,r] of sideSensors.entries()){
    assert.equal(r.parent,get('Chassis'))
    assert.ok(r.position.z*(i?1:-1)>0,'scanner behind its side plate')
  }
  const radar0=radar?.position.clone(),sweep=poses.slice(index*61,index*61+61)
  const entry=bounds(root)
  for(const [j,row] of sweep.entries()){
    pose(j/60)
    const box=bounds(root)
    near(box.min.y,0,'ground');near(box.max.y,row[0],'roof')
    near(point(get('Chassis')).y,row[1],'chassis')
    near(point(head).x,row[19],'pivot x');near(point(head).y,row[3],'pivot height')
    near(point(get('Wheel_0')).x,row[4]);near(point(get('Wheel_2')).x,row[5])
    near(Math.abs(point(get('Wheel_0')).z),row[6])
    near(new T.Vector3(1,0,0).transformDirection(head.matrixWorld).x,1,'level head')
    for(const [i,k] of [0,3,2,1].entries()){
      const c=point(get('PlateFace'+k),new T.Vector3(0,0,.009))
      const [x,z,y]=row.slice(7+i*3,10+i*3);close(c,[x,y,z],'plate '+i)
    }
    for(const key of slot===2736?['FeedBase','FeedSpine','GunPitch']:['FeedBase','FeedSpine','FeedUpper'])assert.ok(get(key).children.length,key)
    if(slot===2737||slot===2738){
      const rim=bounds(get('RecessedBase'))
      near(rim.max.y-point(get('Chassis')).y,slot===2738?.07618:.064,'recessed base height',.0002)
    }
    if(slot===2738){
      for(let i=0;i<4;i++){
        const wheel=point(get('Wheel_'+i))
        const upper=point(get('DamperBody'+i)),lower=point(get('DamperRod'+i))
        near(upper.z,wheel.z,'top eye on wheel centre plane')
        near(lower.z,wheel.z,'bottom eye on wheel centre plane')
        const axis=new T.Vector3(0,-1,0).transformDirection(get('DamperBody'+i).matrixWorld)
        near(axis.dot(lower.sub(upper).normalize()),1,'coaxial damper')
        const plates=bounds(get('Swing'+i)),tyre=bounds(get('Wheel_'+i))
        assert.ok(plates.min.z<tyre.min.z&&plates.max.z>tyre.max.z,'fork straddles the tyre')
      }
    }
    if(slot===2776){
      const u=(.30665-row[3])/.128,dx=row[5]-.2
      near(row[4]+row[5],0,'axle midpoint')
      near(row[19],-dx,'lift stays with rear carriage')
      for(let k=4;k<=18;k++){
        const sign=k===4||k===10||k===13||k===16?-1:k===5||k===7?1:0
        near(row[k],sweep[0][k]+sign*dx,'coupled axles and armour')
      }
      near(point(get('MuzzleWell')).x,dx,'magazine travels with front axle')
      if(j>8)assert.ok(row[5]>sweep[j-1][5]&&row[3]<sweep[j-1][3])
      const tip=point(get('WheelbaseLink'),new T.Vector3(.17,0,0))
      close(tip,point(get('FrontLinkPin')).toArray(),'170 mm link pin')
      for(const [pin,spindle] of [['LiftNut','LiftScrew'],['RearLiftNut','RearLiftScrew']]){
        const nut=point(get(pin)),screw=point(get(spindle))
        near(nut.x,screw.x,'screw x');near(nut.z,screw.z,'screw z')
        near(nut.y,point(head).y-.093,'traveller and platform')
        const shaft=bounds(get(spindle)),sleeve=bounds(get(pin))
        assert.ok(sleeve.max.y<shaft.max.y&&sleeve.min.y>shaft.min.y)
      }
      near(point(get('FrontServiceCover')).y,.127,'fixed recessed floor')
      near(point(get('LowerGrille')).y,.178-.064*u,'sliding screen')
      const upperScreen=bounds(get('UpperGrille')),lowerScreen=bounds(get('LowerGrille'))
      assert.ok(upperScreen.min.y<lowerScreen.max.y&&lowerScreen.min.y<.127,'overlapping grille leaves')
      const tube=bounds(get('MuzzleSpeedModule'))
      const left=bounds(get('SlotLeft')),right=bounds(get('SlotRight'))
      assert.ok(left.max.z<tube.min.z&&right.min.z>tube.max.z,'barrel clear of both cheeks')
      const sill=bounds(get('SlotFloor'))
      assert.ok(sill.min.x-tube.max.x>.002,'SM01 behind sill')
      const wall=get('MagazineFrontWall')
      assert.ok(bounds(wall).min.x-tube.max.x>.009,'barrel behind front wall')
      // No camera-specific cutaway. Check the complete shell starting from
      // the physical VT03 lens, even inside the renderer's near plane.
      assert.ok(wall.visible&&get('MuzzleSpeedModule').visible)
      assert.ok(bounds(vt).min.y>bounds(wall).max.y,'whole VT03 above the front wall')
      close(sight.sample({},0,0).position,point(eye).toArray(),'driver at physical lens')
      for(const z of [-.75,-.4,0,.4,.75])for(const y of [-.2,0,.25,.5]){
        const ray=new T.Raycaster(point(eye),new T.Vector3(1,y,z).normalize(),0,.5)
        assert.equal(ray.intersectObject(get('MuzzleWell'),true).length,0,'VT03 sightline '+j)
      }
      if(j===60){
        assert.ok(bounds(wall).max.y>bounds(get('MuzzleSpeedModule')).max.y,'speed module concealed')
        assert.ok(tube.min.y>left.min.y&&tube.max.y<left.max.y,'barrel inside slot')
        assert.ok(tube.max.x>left.min.x&&tube.max.x<left.max.x,'muzzle inside slot')
        const stopGap=tube.min.y-bounds(get('FrontServiceCover')).max.y
        assert.ok(stopGap>0&&stopGap<.0002,'SM01 seated over stop')
        near(bounds(get('LiftTable')).max.y,.2444,'low roof clears lintel')
        // Orthographic front rays must meet the closed face over the whole
        // SM01 housing.
        for(let y=0;y<=43;y++)for(let z=0;z<=44;z++){
          const from=new T.Vector3(.5,tube.min.y+y*(tube.max.y-tube.min.y)/43,tube.min.z+z*(tube.max.z-tube.min.z)/44)
          const hit=new T.Raycaster(from,new T.Vector3(-1,0,0),0,.5).intersectObject(wall,true)[0]
          assert.ok(hit&&hit.point.x>tube.max.x,'barrel covered in front view')
        }
      }
      for(const name of ['Right','Left']){
        for(const end of ['Front','Rear']){
          const a=bounds(get(end+'RunnerBridge'+name[0]))
          const b=bounds(get((end==='Front'?'Forward':'Aft')+'Guide'+name+'Guide'))
          assert.ok(a.intersectsBox(b),'runner contact '+end+name+' '+j)
          assert.ok(Math.min(a.max.y,b.max.y)-Math.max(a.min.y,b.min.y)>.035,'runner engagement')
        }
      }
    }else if(slot===2775||slot===2736){
      const hinge=point(get('ElevationLink')),upper=point(head)
      const length=slot===2736?.120:.123
      near(hinge.distanceTo(upper),length,'rigid link')
      close(point(get('FeedBase')),hinge.toArray(),'lower connection')
      close(point(get('FeedSpine'),new T.Vector3(0,length,0)),upper.toArray(),'upper connection')
    }
    if(j===0||j===60){
      const light=get('LightBarMain')
      if(slot===2776){
        const plate=bounds(get('PlateFace1')),housing=bounds(get('LightBarHousing'))
        assert.equal(get('LI01').parent,get('Chassis'))
        assert.ok(housing.min.y>plate.max.y&&housing.max.z<0,'LI01 above left armour')
        near(point(light).x,point(get('PlateFace1')).x,'light centred on left armour')
        close(new T.Vector3(1,0,0).transformDirection(light.matrixWorld),[0,0,-1],'faces left')
      }
      const normal=new T.Vector3(1,0,0).transformDirection(light.matrixWorld)
      for(let q=-11;q<=11;q++){
        const from=point(light,new T.Vector3(0,0,q*.01)).addScaledVector(normal,.5)
        const hit=new T.Raycaster(from,normal.clone().negate(),0,.501).intersectObject(root,true)[0]
        assert.ok(hit?.object===light,slot+' obscured lamp at frame '+j+', point '+q)
      }
      for(const o of [bore,eye,aim]){
        const from=point(o).add(new T.Vector3(.003,0,0))
        const hits=new T.Raycaster(from,new T.Vector3(1,0,0),0,.5).intersectObject(root,true)
        if(o===aim){
          const guard=get('HikAcrylic5mm')
          const window=hits.filter(h=>guard.getObjectById(h.object.id))
          assert.ok(window.length>0,slot+' missing camera window at '+j)
          for(const {object} of window){
            assert.ok(object.userData.clearOpticalWindow && object.material.transparent && !object.material.depthWrite)
          }
        }
        const hit=hits.find(h=>o!==aim||!get('HikAcrylic5mm').getObjectById(h.object.id))
        if(slot===2776&&j===60&&o!==eye)assert.equal(hit?.object.parent.name,'MagazineFrontWall')
        else assert.ok(!hit,slot+' '+o.name+' behind '+hit?.object.name+' at '+j)
      }
    }
  }
  if(slot===2776){
    near(bounds(root).max.x,entry.max.x+.0339,'front carriage')
    near(bounds(root).min.x,entry.min.x-.0339,'rear carriage')
    near(sweep[0][5]-sweep[0][4],.4,'short wheelbase')
    near(sweep.at(-1)[5]-sweep.at(-1)[4],.4678,'long wheelbase')
    near(sweep[0][0],.3724,'high roof')
    near(sweep.at(-1)[0],.2444,'low roof')
    near(sweep[0][3],.30665,'raised pitch height')
    near(sweep.at(-1)[3],.17865,'lowered pitch height')
    near(sweep[0][3]-sweep.at(-1)[3],.128,'lift travel')
    // Interpolate between the 61 exported poses and reverse without a reset.
    for(let i=0;i<=1200;i++){
      pose(1-Math.abs(i-600)/600)
      const tip=point(get('WheelbaseLink'),new T.Vector3(.17,0,0))
      near(tip.distanceTo(point(get('FrontLinkPin'))),0,'interpolated pin '+i,.000015)
    }
    for(const [p,yaw,pitch] of [[0,-.7,.25],[.12,1.4,-.2],[.5,.5,.2],[1,-2,.1]]){
      pose(p,yaw,pitch)
      const up=new T.Vector3(0,1,0),tube=point(bore).sub(point(head)).normalize()
      near(up.clone().transformDirection(turret.matrixWorld).y,1,'level yaw turntable')
      near(up.clone().transformDirection(get('LiftTable').matrixWorld).y,1,'level lift')
      near(get('YawMotorPulley').rotation.z,turret.rotation.y,'4310 open belt 1:1')
      near(tube.y,Math.sin(p===0?pitch:0),'pitch rotates bore')
      near(tube.z,p===0?-Math.cos(pitch)*Math.sin(yaw):0,'align before lowering')
      near(new T.Vector3(1,0,0).transformDirection(get('LaunchRoof').matrixWorld).dot(tube),1,'roof follows pitch')
    }
  }else assert.ok(sweep.at(-1)[19]<sweep[0][19])
  for(const [p,a,b] of [[0,1.1,.18],[.05,-1.25,-.11],[.55,2,.25],[1,1,.2]]){
    pose(p,a,b)
    const view=sight.sample({},a,b)
    const t=Math.max(0,1-p/get('Chassis').userData.foldAlignment),yaw=a*t,pitch=b*t
    const small=minor?Math.sin(yaw)*Math.PI/18:0
    near(turret.rotation.y,yaw-small);near(minor?.rotation.y??0,small)
    if(radar)close(point(radar),point(turret,radar0.clone()).toArray(),'scanner follows major yaw')
    close(view.position,point(eye).toArray(),'camera')
    close(view.muzzle,point(bore).toArray(),'bore')
    close(view.forward,[Math.cos(yaw)*Math.cos(pitch),Math.sin(pitch),-Math.sin(yaw)*Math.cos(pitch)],'aim')
  }
})


test('Taurus folding and aiming keep the two drives and loom attached in the exported rig',async()=>{
  for(const slot of [2736,2775]){
    const {get,pose}=await robot(slot)
    const at=(name,x=0,y=0,z=0)=>point(get(name),new T.Vector3(x,y,z))
    const samePin=(a,b,label)=>near(a.distanceTo(b),0,slot+' '+label)
    const foldLength=Math.hypot(.045,.015)-.0165
    const [lo,hi]=designs[slot].pitch_limits_rad
    for(const name of slot===2736?['TaurusPitchMotor','TaurusLiftMotor','UwbTray','TaurusComputer']:['TaurusSleeves','TaurusUpperPlug','TaurusLowerPlug','TaurusPitchMotor','TaurusLiftMotor']){
      assert.ok(get(name).children.some(n=>n.isMesh),name+' hardware')
    }
    const check=()=>{
      if(slot===2736){
        samePin(at('TaurusLiftCrank',.04),at('TaurusLiftRod'),'4310 crank')
        samePin(at('TaurusLiftRod',.03986785656),at('ElevationLink',0,.0648207432),'fold arm')
        samePin(at('TaurusPitchMotor'),at('GunPitch'),'direct pitch')
        return
      }
      samePin(at('TaurusLiftCrank',.0165),at('TaurusLiftRod'),'lower crank')
      samePin(at('TaurusLiftRod',foldLength),at('ElevationLink',-.012,.013),'fold arm')
      samePin(at('TaurusPitchCrank',0,.012),at('TaurusPitchRod',-.033),'upper crank')
      samePin(at('TaurusPitchRod'),at('GunPitch',0,.012),'upper output')
      samePin(at('TaurusSleeves'),at('TaurusLowerPlug'),'lower loom attachment')
      samePin(at('TaurusSleeves',0,slot===2736?.120:.123),at('TaurusUpperPlug'),'upper loom attachment')
      assert.ok(get('TaurusSleeves').parent.position.z>0&&bounds(get('FeedSpine')).getCenter(new T.Vector3()).z<0,'opposite sides')
    }
    for(let i=0;i<=60;i++){pose(i/60);check()}
    for(let i=0;i<=80;i++){pose(0,0,lo+(hi-lo)*i/80);check()}
  }
})

test('TCR assemblies retain their own upper axes, computer, optical datums and fold curves',async()=>{
 for(const [slot,offset,rise,drop,eye,uwb] of [
   [2737,-.015173744,.098842084,.045,.00955,[-.029051583,.007504585,-.1756]],
   [2738,-Math.sqrt(.1**2-.0995**2),.0995,.0345,.00772856,[-.027536,.00670448,-.19345]]
 ]){
  const {get,pose}=await robot(slot)
  const leg=slot===2738
  const head=get('GunPitch'),pivot=get('ElevationLink')
  assert.equal(get(leg?'TcrComputer':'TcrComputerBay').parent,head)
  assert.equal(get('Pitch4310').parent,pivot)
  assert.equal(get(leg?'Fold4340P':'Fold4310').parent,get('Turret'))
  const lens=get('VT03Inverted')
  close(lens.position,[.183314,eye,leg?.094872274:.094872],'VT03 mount')
  close(point(get('UW01')).sub(point(get('UwbTray'))),uwb,'UWB bracket')
  for(const k of ['FeedUpper','FeedSpine','UwbTray','UwbCoupler'])assert.ok(get(k).children.length)
  const radius=Math.hypot(rise,offset)
  for(let i=0;i<=60;i++){
    pose(i/60)
    const d=point(head).sub(point(pivot))
    near(d.length(),radius,'upper link length')
    const start=Math.atan2(rise,offset),end=Math.PI-Math.asin(drop/radius)
    const angle=start+(end-start)*Math.max(0,(i/60-.12)/.88)
    near(d.x,Math.cos(angle)*radius,'link x')
    near(d.y,Math.sin(angle)*radius,'link height')
    for(let j=0;j<4;j++){
      const datum=point(get('PlateFace'+j),new T.Vector3(0,0,.009))
      near(datum.y-point(get('Chassis')).y,.009*Math.sin(Math.PI/12)-(leg?.012:0),'armour face centre')
    }
  }
 }
})

test('TCR CAD chassis keep their own drive centres, cut plates and swing axes',async()=>{
 for(const slot of [2737,2738]){
  const {get,pose}=await robot(slot)
  for(const name of ['TcrFrame','TcrInterior','TcrLids'])assert.ok(get(name).children.length)
  const pulley=point(get('YawMotorPulley')),pivot=point(get('Turret'))
  near(Math.hypot(pulley.x-pivot.x,pulley.z-pivot.z),slot===2737?.140:.071,'yaw belt centres')
  if(slot===2737)continue
  const points=new Set()
  const key=(x,y,z)=>[x,y,z].map(v=>Math.round(v*1e6)).join(',')
  get('TcrLids').traverse(o=>{
   if(!o.isMesh)return
   const p=o.geometry.attributes.position
   for(let i=0;i<p.count;i++)points.add(key(p.getX(i),p.getY(i),p.getZ(i)))
  })
  assert.ok(points.size>0)
  for(const v of points){
   const [x,y,z]=v.split(',').map(Number)
   assert.ok(points.has([x,y,-z].join(',')),'unpaired cover vertex '+v)
  }
  for(const f of [0,.25,.5,.75,1]){
   pose(f)
   for(let i=0;i<4;i++){
    const wheel=get('Wheel_'+i),hub=point(wheel)
    near(hub.y,.077,'D154 wheel centre')
    near(hub.distanceTo(point(get('Swing'+i))),.171615053,'CAD swing radius')
    near(hub.distanceTo(point(get('Ankle'+i))),0,'hub on pivot')
    near(bounds(wheel).min.y,0,'tyre tangent',.00001)
   }
   near(point(get('Wheel_0')).z-point(get('Wheel_1')).z,.47834,'track')
  }
 }
},{timeout:90000})
