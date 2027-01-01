const test=require('node:test'),assert=require('node:assert/strict');
const ts=require('typescript'),fs=require('node:fs'),path=require('node:path');
const {PerspectiveCamera,Vector3}=require('three');
const config=require('../config/rules.json');
function load(file){
  const text=fs.readFileSync(path.join(__dirname,'../frontend/src',file),'utf8');
  const code=ts.transpileModule(text,{compilerOptions:{module:ts.ModuleKind.CommonJS,
    target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX}}).outputText;
  const result={};
  const imports={'./terrain':'terrain.ts','./pilotHud':'pilotHud.ts','./types':'types.ts'};
  new Function('require','exports',code)(name=>imports[name]?load(imports[name]):require(name),result);
  return result;
}
const {isJumpView,jumpLanes,jumpPaint,jumpHighlight,jumpDriver,diagonalKerbs,diagonalHighlight}=load('jumpApproach.tsx');
const {terrainHeight,pointInPolygon}=load('terrain.ts');
const {FPV_EYE_LIFT}=load('world.ts');
const classic=config.maps.rmuc2027;
const court={...classic,...require('../config/player_terrain_2027.json'),field_geometry:{player_terrain:true}};
const close=(a,b)=>assert.ok(Math.abs(a-b)<1e-6,a+' vs '+b);
const robot={id:'red-4',model_slot:305,alive:true,grounded:true,powered:true};
const frame={court,time:10,status:'running',robots:[robot,{...robot,id:'red-3',model_slot:2733}]};

test('RMUL balance approach marks stop at each tunnel chamfer',()=>{
  const field=require('../config/rmul2027.json');
  const pilot={...robot,id:'red-3'};
  assert.ok(isJumpView({...frame,court:field,robots:[pilot]},'fpv',pilot.id,pilot.id));
  const lanes=jumpLanes(field);
  assert.equal(lanes.length,2);
  for(const [index,lane] of lanes.entries()){
    close(lane.edge,index?9.5:2.5);
    close(lane.x,index?10:2);
    close(lane.low,index?3:1.02);
    close(lane.high,index?6.98:5);
    assert.ok(lane.quick);
    const {stripe,arrows}=jumpPaint(field,lane);
    assert.ok(stripe.position.length&&arrows.position.length);
    for(let i=1;i<arrows.position.length;i+=3)close(arrows.position[i],.202);
  }
});

test('only the active balance pilot has the 2027 jump markings',()=>{
  assert.ok(isJumpView(frame,'fpv',robot.id,robot.id));
  for(const mode of ['top','orbit','cinematic','follow'])assert.equal(isJumpView(frame,mode,robot.id,robot.id),false);
  for(const [selected,pilot] of [[robot.id,null],[robot.id,undefined],['red-3',robot.id],['red-3','red-3']]){
    assert.equal(isJumpView(frame,'fpv',selected,pilot),false);
  }
  assert.equal(isJumpView({...frame,court:config.maps.rmuc2026},'fpv',robot.id,robot.id),false);
  assert.equal(jumpDriver({frame},robot.id),robot);
  const origin={...robot,model_slot:2735,transform_progress:0};
  const drive={...frame,robots:[origin]};
  assert.ok(isJumpView(drive,'fpv',origin.id,origin.id));
  assert.equal(jumpDriver({frame:drive},origin.id),origin);
  origin.transform_progress=1;
  assert.equal(jumpDriver({frame:drive},origin.id),null);
  for(const props of [{paused:true},{replay:true},{prematch:{stage:'countdown'}},{frame:null},{frame:{...frame,status:'finished'}}]){
    assert.equal(jumpDriver({frame,...props},robot.id),null);
  }
  for(const patch of [{alive:false},{red_card:true},{overheated:true},{fpv_blocked_until:12},{model_slot:2771}]){
    assert.equal(jumpDriver({frame:{...frame,robots:[{...robot,...patch}]}},robot.id),null);
  }
});

test('Z cues follow the measured diagonal kerbs and the loaded approach on both sides',()=>{
  const edges=diagonalKerbs(court);
  assert.equal(edges.length,2);
  assert.equal(diagonalKerbs(classic).length,0);
  for(const edge of edges){
    const {nx,ny,x,y}=edge;
    const sections=court.obstacles.filter(w=>w.id===edge.id);
    sections.forEach((w,i)=>close(edge.arrows.position[i*36+1],w.bottom+w.height+.002));
    for(const [speed,gap] of [[1.60,.69],[2.77,1.147],[2.86,1.149]]){
      const r={...robot,x:x-nx*gap,y:y-ny*gap,vx:nx*speed,vy:ny*speed,wheel_loads_n:[110,110]};
      const cue=patch=>diagonalHighlight(edge,{...r,...patch},.061);
      close(cue({}),1);
      for(const change of [{wheel_loads_n:[110,0]},{grounded:false},{vx:-r.vx,vy:-r.vy},
          {vx:ny,vy:-nx},{x:x-nx*.25,y:y-ny*.25},{x:r.x+ny*edge.width,y:r.y-nx*edge.width}]){
        close(cue(change),0);
      }
    }
  }
});

test('the two fixed stripes on each half follow both floor slopes and end on supported ground',()=>{
  for(const field of [court,classic]){
    const lanes=jumpLanes(field);
    assert.deepEqual(lanes.map(l=>l.id),['central_red_band','central_red_rim','central_blue_band','central_blue_rim']);
    for(const [i,lane] of lanes.entries()){
      const {stripe,arrows}=jumpPaint(field,lane);
      const tread=field.terrain.find(t=>t.id===lane.id);
      const band=field.terrain.find(t=>t.id===lanes[i-i%2].id);
      const {low,high,edge,x,sign}=lane;
      assert.ok(low<field.height/2&&field.height/2<high);
      close(sign*(edge-x),i%2?.46:.50);
      if(i>=2){
        close(x+lanes[i-2].x,field.width);
        close(low+lanes[i-2].high,field.height);
        close(high+lanes[i-2].low,field.height);
      }
      for(const part of [stripe,arrows]){
        assert.equal(part.position.length/3,part.color.length/4);
        for(let j=0;j<part.position.length;j+=3){
          const px=part.position[j]+field.width/2,py=part.position[j+2]+field.height/2;
          const z=part.position[j+1]-.002;
          if(part===stripe){
            assert.ok(sign*(edge-px)>0);
            assert.ok(py>=low-1e-6&&py<=high+1e-6);
            const floor=Math.min(py,field.height-py)*Math.tan(field.floor_slope_deg*Math.PI/180);
            close(z,floor+(i%2?band.elevation:0));
          }else{
            assert.ok(pointInPolygon(px,py,tread.polygon));
            close(z,terrainHeight(field,px,py));
          }
        }
      }
      const alpha=stripe.color.filter((_,j)=>j%4===3);
      assert.equal(Math.min(...alpha),0);
      assert.ok(Math.max(...alpha)<.8);
      assert.ok(stripe.position.some((n,j)=>j%3===2&&n===0));
    }
  }
});

test('the upper lip is in the normal 64 degree lens at the actual Space and Z presses',()=>{
  // Chassis poses from verify_jump_approach.py --player-terrain and the same run on the centre line.
  const presses=[
    [0,8.7101225,6.9792597,.1227385],[1,9.5022891,6.9179979,.3217082],
    [0,8.7100517,7.3529251,.1298083],[1,9.5375237,7.3502796,.3298461],
    [1,9.5715,6.8831,.32],
  ];
  const lanes=jumpLanes(court);
  for(const [i,x,y,z] of presses)for(const sign of [1,-1]){
    const lane=lanes[i+(sign===1?0:2)];
    const r={...robot,x:sign===1?x:court.width-x,y:sign===1?y:court.height-y};
    assert.equal(jumpHighlight(lane,r),1);
    for(const change of [{x:r.x-sign},{y:lane.low-.1},{grounded:false},{powered:false},{tipped:true},{self_righting:true}]){
      assert.equal(jumpHighlight(lane,{...r,...change}),0);
    }
    const {arrows}=jumpPaint(court,lane);
    for(const aspect of [16/9,4/3]){
      const camera=new PerspectiveCamera(64,aspect,.1,160);
      camera.position.set(r.x-court.width/2,z+FPV_EYE_LIFT*config.robot_designs['305'].muzzle_z_m,r.y-court.height/2);
      camera.lookAt(camera.position.clone().add(new Vector3(sign,Math.tan(-.26),0)));
      camera.updateMatrixWorld();
      const points=[];
      for(let j=0;j<arrows.position.length;j+=3)points.push(new Vector3().fromArray(arrows.position,j).project(camera));
      assert.ok(points.some(p=>Math.abs(p.x)<.8&&p.y>-.72&&p.y<1&&Math.abs(p.z)<1));
    }
  }
});

test('STEP profile interpolation and lower 2027 second riser agree on both sides',()=>{
  const floor=y=>Math.min(y,court.height-y)*Math.tan(court.floor_slope_deg*Math.PI/180);
  close(terrainHeight(court,14,7.5),.346394);
  close(terrainHeight(court,12.65,7.25),.596394);
  const profiles=court.terrain.filter(t=>t.profile_m);
  assert.equal(profiles.length,2);
  for(const t of profiles){
    const y=t.y+t.h/2;
    assert.equal(t.profile_m.length,205);
    for(let i=1;i<t.profile_m.length;i++){
      const [ax,az]=t.profile_m[i-1],[bx,bz]=t.profile_m[i];
      close(terrainHeight(court,(ax+bx)/2,y),floor(y)+(az+bz)/2);
    }
  }
  for(const [i,{edge,sign}] of jumpLanes(court).entries()){
    const y=court.height/2;
    close(terrainHeight(court,edge+sign*1e-6,y)-terrainHeight(court,edge-sign*1e-6,y),i%2?.15005:.19996);
  }
});

test('305 quick cue matches 45, 60 and 80 W run-ups, leaving the rim and old field fixed',()=>{
  const lanes=jumpLanes(court);
  for(const i of [0,2]){
    const band=lanes[i],rim=lanes[i+1],sign=band.sign;
    const at=(x,vx)=>({...robot,x:sign===1?x:court.width-x,y:court.height/2,vx:sign*vx});
    for(const [x,vx] of [[8.5484675,1.9631059],[8.5722456,1.8054636],[8.5082343,2.1075684]]){
      assert.equal(jumpHighlight(band,at(x,vx)),1);
      assert.ok(jumpHighlight(band,at(x,-vx))<1);
      assert.ok(jumpHighlight(jumpLanes(classic)[i],at(x,vx))<1);
    }
    assert.equal(jumpHighlight(band,at(8.7101225,1.4215)),1);
    assert.equal(jumpHighlight(rim,at(9.52,2.08)),1);
  }
});
