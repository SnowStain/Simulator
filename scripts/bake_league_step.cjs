// bun scripts/bake_league_step.cjs path/to/RMUL2027_3V3_V1.0.0.stp
// Specific to the planar Creo export identified below. Model attribution and
// changes are included in the output and in docs/RMUL_FIELD.md.
const fs=require('node:fs'),assert=require('node:assert/strict'),{createHash}=require('node:crypto');
const {ShapeUtils,Vector2,Vector3}=require('three');
const file=fs.readFileSync(process.argv[2]);
const sha256=createHash('sha256').update(file).digest('hex');
assert.equal(sha256,'7d47c1b6a6a0253a732e46cb122bb84410b11d5134bcb5658104299db4a48ca4');
const records=new Map();
for(const [,id,line] of file.toString('ascii').replace(/[\r\n]/g,'').matchAll(/#(\d+)=([^;]+);/g)){
  records.set(+id,{type:line.split('(')[0],line,refs:Array.from(line.matchAll(/#(\d+)/g),m=>+m[1])});
}
function read(id,type){
  const r=records.get(id);
  if(type)assert.equal(r.type,type,'#'+id);
  return r;
}
function vector(id,type){
  const xyz=read(id,type).line.split('(').at(-1).split(')')[0].split(',').map(Number);
  return new Vector3(-xyz[0],-xyz[1],xyz[2]);
}
const predefined={"DRAUGHTING_PRE_DEFINED_COLOUR('red')":[1,0,0],"DRAUGHTING_PRE_DEFINED_COLOUR('white')":[1,1,1],"DRAUGHTING_PRE_DEFINED_COLOUR('green')":[0,1,0]};
const palette={},styles=new Map();
for(const item of records.values()){
  if(item.type!=='STYLED_ITEM')continue;
  let [id,target]=item.refs;
  if(read(target).type!=='ADVANCED_FACE')continue;
  for(const type of ['PRESENTATION_STYLE_ASSIGNMENT','SURFACE_STYLE_USAGE','SURFACE_SIDE_STYLE','SURFACE_STYLE_FILL_AREA','FILL_AREA_STYLE','FILL_AREA_STYLE_COLOUR']){
    id=read(id,type).refs[0];
  }
  const colour=read(id);
  const rgb=colour.type==='COLOUR_RGB'?colour.line.slice(14,-1).split(',').map(Number):predefined[colour.line];
  assert.ok(rgb?.length===3&&rgb.every(x=>x>=0&&x<=1),colour.line);
  palette[id]=rgb;styles.set(target,id);
}

function loop(bound){
  const edges=read(read(bound).refs[0],'EDGE_LOOP').refs;
  let last,first;
  const points=edges.map(id=>{
    const edge=read(id,'ORIENTED_EDGE');
    let [a,b,line]=read(edge.refs[0],'EDGE_CURVE').refs;
    read(line,'LINE');
    if(edge.line.endsWith('.F.)'))[a,b]=[b,a];
    if(last!==undefined)assert.equal(a,last);
    first??=a;last=b;
    return vector(read(a,'VERTEX_POINT').refs[0],'CARTESIAN_POINT');
  });
  assert.equal(first,last);
  return points;
}

// Keep the exact printed outlines. Seat the raised/inset ink flush with the
// playing surface, and respect the manual's 400 mm workbench datum.
const levels=new Map([[2,3],[11,10],[201.6,201.2],[403,400]]);
function batch(){return {position:[],index:[],colours:[]};}
const top=batch(),side=batch();
function face(id){
  const f=read(id,'ADVANCED_FACE'),bounds=f.refs.slice(0,-1);
  const plane=read(f.refs.at(-1),'PLANE');
  const normal=vector(read(plane.refs[0],'AXIS2_PLACEMENT_3D').refs[1],'DIRECTION');
  if(f.line.endsWith('.F.)'))normal.negate();
  const axis=normal.clone().normalize(),u=new Vector3(Math.abs(axis.x)<.9?1:0,Math.abs(axis.x)<.9?0:1,0);
  const v=axis.clone().cross(u).normalize();u.crossVectors(v,axis);
  read(bounds[0],'FACE_OUTER_BOUND');
  const loops=bounds.map(loop),points=loops.flat();
  const [outer,...holes]=loops.map(path=>path.map(p=>new Vector2(p.dot(u),p.dot(v))));
  const tris=ShapeUtils.triangulateShape(outer,holes);
  const area=Math.abs(ShapeUtils.area(outer))-holes.reduce((a,h)=>a+Math.abs(ShapeUtils.area(h)),0);
  const cross=(a,b,c)=>b.clone().sub(a).cross(c.clone().sub(a));
  const actual=tris.reduce((a,[i,j,k])=>a+cross(points[i],points[j],points[k]).length()/2,0);
  assert.ok(Math.abs(area-actual)<.001,'area #'+id+' '+area+' '+actual);
  for(const p of points){
    p.fromArray(p.toArray().map(x=>Math.round(x*10000)/10000));
    p.y=levels.get(p.y)??p.y;
  }
  const out=axis.y>.7?top:side,start=out.index.length;
  const local=new Map();
  function index(i){
    if(!local.has(i)){
      local.set(i,out.position.length/3);
      out.position.push(...points[i].toArray());
    }
    return local.get(i);
  }
  for(let [i,j,k] of tris){
    const signed=cross(points[i],points[j],points[k]).dot(axis);
    if(Math.abs(signed)<1e-7)continue;
    if(signed<0)[j,k]=[k,j];
    out.index.push(index(i),index(j),index(k));
  }
  if(out.index.length!==start){
    assert.ok(styles.has(id));
    out.colours.push(id,styles.get(id),out.position.length/3);
  }
}
// #31842 is the outer shell. The other 60 closed shells are internal
// perimeter voids. Cap its service holes with the #44674 cover at 400 mm.
const shell=read(31842,'CLOSED_SHELL');
assert.equal(shell.refs.length,864);
for(const id of shell.refs)if(id!==13663)face(id);
assert.ok(read(45451,'OPEN_SHELL').refs.includes(44674));
styles.set(44674,read(45452,'FILL_AREA_STYLE_COLOUR').refs[0]);
face(44674);
const credit='RoboMaster 高校赛务 · RMU 2027场地图纸&可移动道具开源 · https://bbs.robomaster.com/article/1970956 · CC BY-NC-SA 4.0 https://creativecommons.org/licenses/by-nc-sa/4.0/ · RMUL2027_3V3_V1.0.0.stp 取外表面、三角化、转轴、校正印刷和工作台高度';
fs.writeFileSync('frontend/src/leagueStep.json',JSON.stringify({credit,sha256,palette,top,side})+'\n');
console.log(palette,top.index.length/3,side.index.length/3);
