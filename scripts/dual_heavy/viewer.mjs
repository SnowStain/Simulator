import * as T from 'three';
import {dualLights} from '../../frontend/src/dualLights.ts';
import {lightControl} from '../../frontend/src/techCore.ts';
const indicators=[];
let lamp;
import {GLTFLoader} from 'three/examples/jsm/loaders/GLTFLoader.js';
import {OrbitControls} from 'three/examples/jsm/controls/OrbitControls.js';
import {RoomEnvironment} from 'three/examples/jsm/environments/RoomEnvironment.js';

const $=id=>document.getElementById(id);
const config=[
  ['收纳起身','原片 00.00 – 02.40 s','先向两侧打开，再抬起躯干、下沉双肘。',[[0,'默认收纳'],[.4,'外展'],[1.2,'起身'],[2.4,'屈肘伸展']]],
  ['双臂平展','原片 59.40 s  ·  姿态补间','从屈肘过渡到水平展臂，查看两侧臂长。',[[0,'屈肘'],[1.2,'水平展臂']]],
  ['双单元回收','原片 24.60 – 28.20 s  ·  动作拟合','两臂各持一枚能量单元，翻腕后分仓放下。',[[0,'分别持握'],[.76,'回摆'],[2.2,'对位'],[3,'入仓'],[3.6,'松手']]],
  ['胸前装配','装配演示  ·  6.00 s','双手共抓一个发射模块，装到胸口后松爪撤手。',[[0,'工位'],[1.6,'夹紧'],[2.55,'抬升'],[3.85,'贴合胸口'],[4.6,'松爪'],[6,'撤手']]],
  ['舵轮转向','底盘演示  ·  2712','四轮先转到切向，再差动滚转，最后回正。',[[0,'直行轮位'],[.65,'转舵'],[2.4,'原地旋转'],[4.8,'回正']]],
  ['四级兑换','RMUC 2027　§5.4.3　/　动作推演','双核心到位后起计。第 2、3、5、6 步两侧完成时间差各限 5 秒。',[[0,'对准双销'],[2.6,'插入到位'],[3.934,'抬升到位'],[4.934,'翻转到位'],[5.18,'独立转角'],[5.76,'双侧绿灯'],[6.15,'模拟按键确认'],[6.54,'左爪先松'],[7.6,'撤手']]],
];
const views=[[1,.32,-.51],[1,.06,0],[0,.13,-1],[.01,1,0]];
const stage=$('stage'),clean=location.hash==='#clean';
document.body.classList.toggle('clean',clean);
const scene=new T.Scene(),cam=new T.PerspectiveCamera(30,1,.01,32);
const gl=new T.WebGLRenderer({antialias:true,alpha:true,preserveDrawingBuffer:true});
gl.setPixelRatio(Math.min(window.devicePixelRatio,2));stage.append(gl.domElement);
gl.shadowMap.enabled=true;gl.shadowMap.type=T.PCFSoftShadowMap;
const env=new RoomEnvironment(),pm=new T.PMREMGenerator(gl);
scene.environment=pm.fromScene(env,.03).texture;env.dispose();pm.dispose();scene.environmentIntensity=.84;
const key=new T.DirectionalLight(0xfff4e7,3.1);
key.position.set(2,4,-2);key.castShadow=true;key.shadow.mapSize.set(2048,2048);
Object.assign(key.shadow.camera,{left:-1.35,right:1.35,top:1.35,bottom:-1.35,near:.2,far:9});
key.shadow.normalBias=.001;key.shadow.bias=-.00007;
const rim=new T.DirectionalLight(0xd5e9ff,3.4);rim.position.set(-2,2,1);
scene.add(key,rim,new T.HemisphereLight(0xf5faff,0x8295a7,1.33));
const ground=new T.Mesh(new T.PlaneGeometry(14,14),new T.ShadowMaterial({opacity:.29,color:0x202b39}));
ground.rotation.x=-Math.PI/2;ground.position.y=-.001;ground.receiveShadow=true;scene.add(ground);
const grid=new T.GridHelper(3.6,36,0x85909e,0x9aa5b1);
grid.material.transparent=true;grid.material.opacity=.21;grid.material.depthWrite=false;scene.add(grid);
const canvas=document.createElement('canvas');canvas.width=canvas.height=256;
const ctx=canvas.getContext('2d'),shade=ctx.createRadialGradient(128,128,1,128,128,128);
shade.addColorStop(0,'#18233272');shade.addColorStop(1,'#18233200');ctx.fillStyle=shade;ctx.fillRect(0,0,256,256);
const contact=new T.Mesh(new T.PlaneGeometry(1.18,1.18),new T.MeshBasicMaterial({map:new T.CanvasTexture(canvas),transparent:true,depthWrite:false}));
contact.rotation.x=-Math.PI/2;contact.position.y=.0001;scene.add(contact);
const controls=new OrbitControls(cam,gl.domElement);
controls.minDistance=.4;controls.maxDistance=6;controls.maxPolarAngle=Math.PI*.52;
let model,mixer,clips,action,index=0,t=0,speed=1,playing=false,reference=0,photo=0,guide=false,last=0;
const markers=[],lines=[];
const draw=()=>gl.render(scene,cam);
controls.addEventListener('change',draw);
function camera(i=0,scale=1){
  const target=controls.target.set(index===5?.21:index===3?.177:0,index===5?.51:.46,0);
  const d=Math.max(index===5?2.87:clean?(index===3?2.36:2.22):2.48,(clean?3.14:3.46)/cam.aspect)*scale;
  cam.position.copy(target).addScaledVector(new T.Vector3(...(Array.isArray(i)?i:views[i])).normalize(),d);
  controls.update();draw();
}
function resize(){
  gl.setSize(stage.clientWidth,stage.clientHeight);cam.aspect=stage.clientWidth/stage.clientHeight;
  cam.updateProjectionMatrix();camera();
}
function skeleton(){
  for(const [j,side] of ['Right','Left'].entries()){
    const nodes=['J1','J4','J5','TCP'].map(key=>model.getObjectByName(side+key));
    const color=[0x007ad4,0xde530b][j];
    const line=new T.Line(new T.BufferGeometry().setFromPoints(nodes.map(()=>new T.Vector3())),new T.LineBasicMaterial({color,depthTest:false}));
    line.renderOrder=5;lines.push(line);scene.add(line);
    nodes.forEach((n,i)=>{
      const sphere=new T.Mesh(new T.SphereGeometry(.011,14,10),new T.MeshBasicMaterial({color,depthTest:false}));
      sphere.renderOrder=6;markers.push({sphere,n,line,i});scene.add(sphere);
    });
  }
}
function render(){
  lamp(t,true,index===3?t/6:0);
  action.paused=false;mixer.setTime(t);model.updateMatrixWorld(true);
  model.getObjectByName('Level4Station').visible=index===5;
  if(index===5)for(const update of indicators)update(t);
  for(const {sphere,n,line,i} of markers){
    sphere.visible=line.visible=guide;
    if(guide){
      n.getWorldPosition(sphere.position);
      line.geometry.attributes.position.setXYZ(i,...sphere.position.toArray());
      line.geometry.attributes.position.needsUpdate=true;line.frustumCulled=false;
    }
  }
  if(guide){
    let values='关节角度 °     左臂   右臂\n';
    for(let i=1;i<=7;i++){
      values+='J'+i+['  肩','  肩','  肩','  肘','  腕','  腕','  腕'][i-1]+'    ';
      for(const side of ['Left','Right']){
        const n=model.getObjectByName(side+'J'+i),q=n.quaternion;
        const a=2*Math.atan2(new T.Vector3(q.x,q.y,q.z).dot(new T.Vector3(...n.userData.axis)),q.w);
        values+=(Math.round(Math.atan2(Math.sin(a),Math.cos(a))*180/Math.PI)+'').padStart(6);
      }
      values+='\n';
    }
    $('stats').textContent=values.trimEnd();
  }
  draw();
  if(clean)return;
  $('time').textContent=t.toFixed(2)+' / '+action.getClip().duration.toFixed(2)+' s';$('seek').value=t;
  const [title,source,desc,keys]=config[index];
  const k=keys.filter(v=>t>=v[0]-.00001).at(-1);
  $('phase').textContent=k[1];$('desc').textContent=desc;$('source').textContent=source;
  $('clock').hidden=index!==5;
  if(index===5){
    const {done,pose,targets,limit}=timing;
    const end=Math.max(...done.map(row=>row.at(-1))),used=Math.min(t,end);
    const gap=Math.abs(Math.min(used,done[0][3])-Math.min(used,done[1][3]));
    $('clock').textContent=[
      (t>=end?'确认时余量 ':'倒计时 ')+(limit-used).toFixed(2)+' / '+limit+' s',
      '左　θ −'+pose[3]+'°　φ '+pose[4]+'°　α +'+pose[5]+'°',
      '右　θ +'+pose[3]+'°　φ '+pose[4]+'°　α −'+pose[5]+'°',
      'Q 目标　'+targets[0]+'° / '+targets[1]+'°',
      '第 5 步时差　'+gap.toFixed(2)+' s',
      t>=end?'回收 · 三组灯 3 Hz':t>=done[0][3]?'双侧角度达标 · 绿灯':t>=done[0][2]?'蓝灯为目标角，白灯为当前角':t>=done[0][1]?'侧灯、销灯 3 Hz':t>=done[0][0]?'销灯 3 Hz':'三组灯 1 Hz'
    ].join('\n');
  }
  $('reference').hidden=index===3||index===4;
  if(!$('reference').hidden){
    const seconds=index===5?(t<3.93?16.9:t<5?17.5:t<5.75?18.5:t<6.54?19.5:20.1):[t,59.4,t+24.6][index];
    reference=stills.reduce((best,v,i)=>Math.abs(v.seconds-seconds)<Math.abs(stills[best].seconds-seconds)?i:best,0);
    if($('thumb').dataset.frame!==String(reference)){
      const r=stills[reference];$('thumb').src=r.src;$('thumb').dataset.frame=reference;
      $('caption').textContent=r.seconds.toFixed(2)+' s　'+r.label+'　↗';
    }
  }
}
function run(flag){
  playing=flag;last=performance.now();
  $('play').textContent=flag?'Ⅱ':'▶';$('play').ariaLabel=flag?'暂停':'播放';
}
function seek(x){
  run(false);t=Math.min(action.getClip().duration,Math.max(0,x));render();
}
function select(i){
  run(false);index=i;action?.stop();
  action=mixer.clipAction(clips[i]);action.setLoop(T.LoopOnce,1);action.clampWhenFinished=true;action.play();
  $('seek').max=clips[i].duration;
  Array.from(document.querySelectorAll('nav button')).forEach((b,k)=>b.setAttribute('aria-pressed',String(k===i)));
  $('steps').replaceChildren(...config[i][3].map(([at,label])=>{
    const b=document.createElement('button');b.textContent=label;b.onclick=()=>seek(at);return b;
  }));
  seek(0);camera(i===5?[-1,.92,-.19]:i===3?[1,.44,-.86]:i===2?[1,.82,-.53]:0);
}
function loop(now){
  if(playing){
    t=Math.min(t+(now-last)*.001*speed,action.getClip().duration);
    if(t>=action.getClip().duration)run(false);
    render();
  }
  last=now;requestAnimationFrame(loop);
}
function gallery(i){
  run(false);photo=(i+stills.length)%stills.length;
  const frame=stills[photo];$('photo').src=frame.src;
  $('ptext').textContent=frame.seconds.toFixed(2)+' s　'+frame.label+'　'+(photo+1)+' / '+stills.length;
  if(!document.querySelector('dialog').open)document.querySelector('dialog').showModal();
}
async function start(){
  const data=Uint8Array.from(atob(modelData),c=>c.charCodeAt(0));
  const parsed=await new GLTFLoader().parseAsync(data.buffer,'');
  model=parsed.scene;clips=parsed.animations;scene.add(model);mixer=new T.AnimationMixer(model);
  model.traverse(n=>{if(n.isMesh){n.castShadow=true;n.receiveShadow=true}});
  lamp=dualLights(model,true);
  for(const [i,side] of ['Left','Right'].entries()){
    const get=key=>model.getObjectByName(side+key);
    const strip=get('CoreAngleIndicators');
    const lights=lightControl({head:get('CoreHead'),mark:get('CoreMark'),
      lamps:{strip,ends:strip.userData.segmentEnds,windows:get('CoreSideLamps')}});
    indicators.push(time=>{
      const done=timing.done[i],step_times=done.map(at=>time+1e-7>=at?at:null);
      const rotation=T.MathUtils.radToDeg(get('CoreQ').rotation.x);
      const recovering=timing.done.every(stamps=>time>=stamps[4]);
      lights.update('blue',{stage:recovering?'complete':'inserting',repeat_cooldown_s:recovering?5:0},{
        step_times,inserted:.169-get('CoreUnit').position.x,lifted:get('CoreLift').position.y+.208,
        flipped:time>=done[2]?90:0,target_rotation:timing.targets[i],rotation,confirmed:time>=done[4]
      },time,rotation);
    });
  }
  skeleton();
  config.forEach(([label],i)=>{
    const b=document.createElement('button');
    b.innerHTML='<span class="mono">0'+(i+1)+'</span>'+label+'<small>'+clips[i].duration.toFixed(1)+' s</small>';
    b.onclick=()=>select(i);document.querySelector('nav').append(b);
  });
  document.querySelectorAll('.views button').forEach((b,i)=>b.onclick=()=>camera(i));
  $('play').onclick=()=>{if(t>=action.getClip().duration)seek(0);run(!playing)};
  $('seek').oninput=e=>seek(Number(e.target.value));
  $('speed').onclick=()=>{speed=({1:.5,.5:.25,.25:2,2:1})[speed];$('speed').textContent=speed+'×'};
  $('bones').onclick=()=>{guide=!guide;$('stats').hidden=!guide;$('bones').setAttribute('aria-pressed',guide);render()};
  $('save').onclick=()=>{
    const a=document.createElement('a');a.download=clips[index].name+'-'+t.toFixed(2)+'.png';
    scene.background=new T.Color(0xedf0f3);draw();a.href=gl.domElement.toDataURL();a.click();scene.background=null;draw();
  };
  $('reference').onclick=()=>gallery(reference);$('refs').onclick=()=>gallery(0);
  $('close').onclick=()=>document.querySelector('dialog').close();$('prev').onclick=()=>gallery(photo-1);$('next').onclick=()=>gallery(photo+1);
  window.addEventListener('keydown',e=>{
    if(document.querySelector('dialog').open){
      if(e.key==='ArrowRight')gallery(photo+1);if(e.key==='ArrowLeft')gallery(photo-1);
    }else if(e.code==='Space'){e.preventDefault();$('play').click()}
  });
  resize();select(0);window.addEventListener('resize',resize);$('load').hidden=true;
  if(clean){
    scene.background=new T.Color(0xedf0f3);
    const frame=document.createElement('canvas'),c=frame.getContext('2d');
    frame.width=gl.domElement.width;frame.height=gl.domElement.height;
    window.frameAt=(i,at,view,scale=1,movie=false)=>{
      if(index!==i)select(i);seek(at);camera(view,scale);
      if(!movie)return gl.domElement.toDataURL('image/jpeg',.95).split(',')[1];
      const [label,source,,keys]=config[i],k=keys.filter(v=>v[0]<=at+.001).at(-1);
      c.drawImage(gl.domElement,0,0);
      c.fillStyle='#18232b';c.fillRect(0,0,frame.width,6);
      c.fillStyle='#9aca36';c.fillRect(0,0,frame.width*t/clips[i].duration,6);
      c.fillStyle='#26313c';c.font='bold 16px Arial';c.fillText('ARTINX   /   SOUL      +      0'+(i+1),34,47);
      c.font='bold 20px Microsoft YaHei';c.fillText('华农26双臂魔改',1073,47);
      c.font='bold 29px Microsoft YaHei';c.fillText(label,32,90);
      c.fillStyle='#4b5c67';c.font='16px Microsoft YaHei';c.fillText(source,34,120);
      const stageLabel=i===3&&at>=5.14?'撤手 · 模块随躯干转动':i===2&&at>=3.04?'松手':i===4&&at>=4.15?'回正':k[1];
      c.font='bold 19px Microsoft YaHei';c.fillText(stageLabel,34,755);
      c.font='18px Consolas';c.fillText(at.toFixed(2)+' s',34,781);
      return frame.toDataURL('image/jpeg',.96).split(',')[1];
    };
  }else requestAnimationFrame(loop);
}
start().catch(e=>{$('load').textContent=e.message;throw e});
