const {spawn}=require('node:child_process');
const fs=require('node:fs'),assert=require('node:assert/strict');
const {chromium}=require('playwright');
const {zipSync,strToU8}=require('fflate');
const dir=require('./test_directory.cjs')('private-rig-');
const specs={2774:[7,161001,17],305:[3,240842,23],2771:[7,119443,21],2773:[7,159437,8],2733:[3,124138,16]};
const id=Object.keys(specs).find(k=>process.argv.includes('--'+k));
const tunnel=process.argv.includes('--tunnel');
if(tunnel)assert(['2733','2774'].includes(id));
const real=!!id,out='build/private-'+id+'/',sourceName=out+'ARTINX-'+id,fileName=sourceName+(tunnel?'-V':'');
const [slot,faces,moving]=specs[id]??[7,0,0],model=Number(id??2771);
const sceneName='URDF ARTINX '+id,peerName='URDF Peer '+id;
const demo=fs.readFileSync('docs/private-demo.urdf','utf8');
const folder='player/target/release/';
async function withPlayer(lan,fn){
 const child=spawn(folder+'artinx-player.exe',['--port','0','--no-open',...(lan?['--lan']:[])],{windowsHide:true,env:{...process.env,RMUC_USER_DATA:dir},stdio:['ignore','pipe','inherit']});
 try{
  const url=await new Promise((res,rej)=>{child.once('exit',n=>rej(Error('exit '+n)));child.stdout.once('data',b=>res(String(b).trim().split(' ').pop()));});
  console.log(url);
  await fn(url);
 }finally{child.kill();if(child.exitCode===null)await new Promise(r=>child.once('exit',r));}
}
async function exerciseMotion(page){
  const summary=()=>page.evaluate(()=>window.soulDiagnostics?.());
  try{
    const skip=page.getByRole('button',{name:'跳过展示',exact:true});
    await Promise.race([skip.waitFor(),page.locator('.pilot-act-resume').first().waitFor()]);
    if(await skip.isVisible())await skip.click();
    await page.locator('.pilot-act-resume').first().click();
    await page.waitForFunction(()=>window.soulDiagnostics?.()?.tick>1);
    assert.equal((await summary()).armorNormals.length,4);
    await page.keyboard.press('v');
    await page.waitForFunction(()=>window.soulDiagnostics().transformProgress>.999,null,{timeout:16000});
    if(id==='2774'){
      const rig=JSON.parse(fs.readFileSync(fileName+'.soulrig'));
      const chain=name=>{
        const path=[];
        for(let k=rig.links.findIndex(l=>l.joint.name===name);k>0;){
          const parent=rig.links[k].joint.parent;
          path.unshift(rig.links.slice(0,k).filter(l=>l.joint.parent===parent).length);
          k=parent;
        }
        assert(path.length);
        return path;
      };
      const params={name:sceneName,axes:[['Turret','y',0],['Roll','x',-90],['TrimYaw','y',-13],['GunPitch','z',-10],
        ['TdtRollInput','x',-180]].map(([j,a,d])=>[chain(j),a,d])};
      const angles=({name,axes})=>axes.map(([path,a])=>{
        const root=window.courtScene.getObjectByName(name);
        const obj=path.reduce((o,k)=>o.children.filter(x=>x.isGroup)[k].children[0],root.children[0].children[0]);
        return obj.parent.rotation[a]*180/Math.PI;
      });
      let current;
      for(let i=0;i<25;i++){
        current=await page.evaluate(angles,params);
        if(current.every((x,k)=>Math.abs(x-params.axes[k][2])<.01))break;
        await page.waitForTimeout(120);
      }
      console.log('TDT folded axes + roll input',current);
      current.forEach((x,k)=>assert(Math.abs(x-params.axes[k][2])<.01));
    }else{
    await page.waitForFunction(name=>Math.abs(window.courtScene.getObjectByName(name).children[0].children[0].children[0].children[0].children[0].children[0].children[0].rotation.z+1.6929693744344996)<.001,sceneName,{timeout:5000});
    const stroke=await page.evaluate(name=>{
      const rig=window.courtScene.getObjectByName(name);
      return rig.children[0].children[0].children[0].children[0].children[0].children[0].children[0].rotation.z;
    },sceneName);
    console.log('V folded',stroke,(await summary()).transformProgress);
    assert(Math.abs(stroke+1.6929693744344996)<.001);
    }
    await page.keyboard.press('v');
    await page.waitForFunction(()=>window.soulDiagnostics().transformProgress<1e-7,null,{timeout:16000});
    console.log('V restored', (await summary()).transformProgress);
  }catch(e){const d=await summary();console.error(d?.tick,d?.prematch,d?.transformProgress,await page.locator('body').innerText().then(t=>t.slice(0,340)));throw e;}
}
async function ui(url){
 const browser=await chromium.launch({channel:'msedge',headless:true,args:['--mute-audio','--enable-gpu']});
 try{
  const page=await browser.newPage({viewport:{width:1440,height:900}});
  page.on('pageerror',e=>console.error(e.message));
  page.setDefaultTimeout(75000);
  const button=name=>page.getByRole('button',{name,exact:true});
  await page.goto(url,{waitUntil:'domcontentloaded'});
  await button('跳过教程').click();
  await button('开始游戏').waitFor();
  await page.locator('.soul-arrival').waitFor({state:'hidden'});
  await button('导入机体').click();
  await page.locator('main.rig-bay').waitFor();
  assert.equal(new URL(page.url()).hash,'#import');
  assert.equal(await page.locator('dialog[open],.bay-home').count(),0);
  const base=async()=>{await button('机体信息').click();await page.getByLabel('基础机型',{exact:true}).selectOption(String(model));};
  async function selectPrivate(name){
    await button('保存到车库').click();
    await button('全部机体').click({timeout:12000});
    await page.locator('.atlas nav [data-private][aria-pressed=true]').waitFor({timeout:12000});
    await page.keyboard.press('Escape');
    await page.locator('.atlas dialog').waitFor({state:'hidden'});
    assert.equal(await page.locator('.atlas h2').textContent(),name);
    console.log('enter trial',name);await button('试驾').click();
    await page.waitForFunction(()=>window.soulDiagnostics?.()?.tick>3,null,{timeout:60000});
    await page.waitForFunction(name=>!!window.courtScene?.getObjectByName('URDF '+name),name);
    const diag=await page.evaluate(()=>window.soulDiagnostics());
    console.log('trial tick',diag.tick);assert.equal(diag.robots,2);assert(!diag.prematch);assert.equal(diag.armorNormals.length,4);
    if(!real){
      await button('第三人称').click();
      const sample=name=>{
        const root=window.courtScene.getObjectByName('URDF '+name);
        const child=o=>o.children.filter(n=>n.isGroup)[0].children[0];
        const yaw=child(root.children[0].children[0]);
        return [yaw.rotation.z,child(yaw).position.x,root.visible];
      };
      await page.keyboard.press('k');
      let joint,turned=false;
      for(let i=0;i<70;i++){
        await page.waitForTimeout(75);
        joint=await page.evaluate(sample,name);
        if(joint[0]>.1&&joint[1]===0)turned=true;
        if(joint[1]>=.12)break;
      }
      assert(turned);
      assert(joint[2]&&Math.abs(joint[0]-1.57)<1e-6&&Math.abs(joint[1]-.12)<1e-6);
      await page.keyboard.press('k');
      for(let i=0;i<70&&joint[0]>0;i++){
        await page.waitForTimeout(75);
        joint=await page.evaluate(sample,name);
      }
      assert(joint[0]===0&&joint[1]===0);
      console.log('K motion timing, final yaw, extension and return OK');
    }
    if(id==='2774'){
      await page.waitForFunction(()=>window.soulDiagnostics()?.mounts?.aim,null,{timeout:12000});
      const poses=(await page.evaluate(()=>window.soulDiagnostics())).mounts;
      const span=(a,b)=>Math.hypot(...a.map((x,i)=>x-b[i]));
      console.log('trial lens data',poses);
      assert(Math.abs(span(poses.aim,poses.muzzle)-Math.hypot(.004,.039))<1e-6);
      assert(span(poses.vt03,poses.aim)>.15);
      await page.waitForTimeout(600);
      await page.screenshot({path:out+'vt03-trial.png'});
      await button('自瞄相机').click({timeout:5000});
      await page.locator('.rig-aim-frame').waitFor({timeout:5000});
      await page.waitForTimeout(500);
      await page.screenshot({path:out+'aim-trial.png'});
      await button('第三人称').click();
      await page.waitForFunction(name=>window.courtScene.getObjectByName('URDF '+name)?.visible,name);
      await button('向左环绕机体').click();
      await page.waitForTimeout(520);
      assert.equal(await page.locator('.rig-aim-frame').count(),0);
      await button('向右环绕机体').click();
    }
    if(tunnel){
      await page.keyboard.press('v');
      await page.waitForFunction(()=>window.soulDiagnostics().transformProgress>.999,null,{timeout:16000});
    }
    if(id==='2774'){
      await page.waitForTimeout(520);
      assert(await page.evaluate(name=>window.courtScene.getObjectByName('URDF '+name).visible,name));
      await page.screenshot({path:out+'exterior-trial.png'});
      await button('VT03 图传').click();
      await page.waitForFunction(name=>window.courtScene.getObjectByName('URDF '+name)?.visible===false,name);
    }
    await button('结束试驾 · 返回车库').click({timeout:7000});
    await button('试驾').waitFor({timeout:10000});
    assert.equal(await page.locator('.atlas h2').textContent(),name);
    console.log('trial and return OK',name);
    await button('返回首页').click();
    await button('开始游戏').click();
    await page.getByRole('dialog',{name:'选择比赛模式'}).waitFor();
    await page.keyboard.press('Enter');
    await page.locator('[data-team="red"] [data-slot="'+slot+'"]').click();
    assert.equal(await page.getByText('私人机库',{exact:true}).count(),0);
    assert.equal(await page.locator('.bay-models [data-private][aria-pressed=true]').count(),0);
    await page.locator('.bay-models [data-private]').click();
    await page.locator('.bay-models [data-private][aria-pressed=true]').waitFor();
    assert.equal(await page.locator('.bay-unit-title h2').textContent(),'私人 · '+name);
  }
  if(!real){
    await page.getByText('AI 导入',{exact:true}).click();
    await button('开启本机接口').click();
    const guide=await page.getByLabel('本机接口说明').inputValue({timeout:6000});
    const token=guide.split('Bearer ')[1].split('"')[0];
    const send=key=>fetch(url+'api/rig/import/urdf',{method:'POST',headers:{Authorization:'Bearer '+key},body:demo});
    assert.equal((await send('invalid')).status,401);
    const result=await send(token);
    assert.equal(result.status,200);assert.equal((await result.json()).preview,true);
    assert.equal((await send(token)).status,401);
    assert.equal(await page.getByLabel('本地机库').locator('option').count(),1);
    const paste=page.getByLabel('AI 导入内容');
    await paste.fill(JSON.stringify({version:1,controls:[{joint:'YAW',source:'KeyU'}]}));
    await button('载入预览').click();
    await page.getByText('可动关节不存在或重复指定 · YAW').waitFor({timeout:3000});
    const probe={joint:'',xyz:[.25,0,.3],normal:[1,0,0],up:[0,0,1]};
    await paste.fill(JSON.stringify({version:1,baseModel:model,controls:[{joint:'yaw',source:'KeyU'}],mounts:{aim:probe,vt03:probe,speed:probe},exitOffset:.009}));
    await button('载入预览').click();
    await page.waitForFunction(()=>document.querySelector('[aria-label="yaw 输入"]').value==='KeyU');
    await button('模块定位').click();
    assert.equal(await page.locator('[data-mount="speed"] strong').innerText(),'250 / 0 / 300');
    await button('机体信息').click();
    console.log('AI one-time transfer, preview only, exact controls and module positions OK');
    await page.getByText('AI 导入',{exact:true}).click();
  }
  const upload=page.locator('.rig-bay input[type=file]');
  const file=(name,s)=>({name,mimeType:'application/octet-stream',buffer:Buffer.from(s)});
  await upload.setInputFiles(file('broken.urdf',demo.replace('link="slide"','link="missing"')));
  await page.locator('.rig-bay [role=alert]').filter({hasText:'父子关系无效 · missing'}).waitFor();
  const zip=zipSync({'demo/robot.urdf':strToU8(demo.replace('<box size="0.52 0.46 0.22"/>','<mesh filename="package://demo/test.obj"/>')),'demo/test.obj':strToU8('v 0 0 0\nv 0 1 0\nv 1 0 0\nf 1 2 3\n')});
  await upload.setInputFiles(file('demo.zip',zip));
  await page.locator('.rig-preview canvas').waitFor();
  if(real){
   const annotated=process.argv.includes('--modules');
   await upload.setInputFiles(annotated?'build/TDT-2774-Drive/ARTINX-2774.zip':sourceName+'.zip');
   await page.getByLabel('Turret 输入',{exact:true}).waitFor({state:'attached'});
   if(annotated){
     assert.equal(id,'2774');
     await page.locator('[data-mount="speed"]').filter({hasText:'MuzzleSpeedModule'}).waitFor({state:'attached',timeout:5000});
     assert.equal(await page.getByLabel('基础机型',{exact:true}).inputValue(),'');
     console.log('URDF explicit mounting tags read before base selection');
   }
   if(id!=='2774'){
     await base();await button('保存到车库').click();
     const rejection=await page.locator('.rig-bay [role=alert]').first().innerText({timeout:7000});
     assert(rejection.includes(({2733:'S131',305:'S131',2771:'S125',2773:'S124'})[id]),rejection);
     console.log('original rejected',rejection);
     await upload.setInputFiles(sourceName+'-fit.zip');
     await page.locator('.rig-bay [role=alert]').waitFor({state:'hidden',timeout:10000});
   }
   await base();
   if(id==='2774'){
     const row=k=>page.locator('[data-mount="'+k+'"] strong');
     await button('模块定位').click();
     await button('水平 0°').click();
     assert.equal(await row('aim').innerText(),'291 / 0 / 333');
     assert.equal(await row('vt03').innerText(),'56.5 / 220 / 207');
     assert.equal(await row('speed').innerText(),'286 / 0 / 372');
     const capture=async n=>{
       await page.waitForTimeout(500);
       await page.locator('.rig-bay').screenshot({path:out+'mounts-'+n+'.png'});
     };
     await capture('level');
     await row('speed').click();
     await button('俯仰 +25°').click();
     assert.notEqual(await row('aim').innerText(),'291 / 0 / 333');
     assert.equal(await row('vt03').innerText(),'56.5 / 220 / 207');
     assert.notEqual(await row('speed').innerText(),'286 / 0 / 372');
     await capture('pitch');
     await button('水平 0°').click();
     const field=page.getByLabel('测速机构 局部 X',{exact:true});
     await field.fill('2');await field.press('Enter');
     assert.equal(await row('speed').innerText(),'288 / 0 / 372');
     await field.fill('0');await field.press('Enter');
     const attachment=page.getByLabel('模块挂点',{exact:true});
     await attachment.selectOption({label:'GunPitch'});
     assert.equal(await row('speed').innerText(),'286 / 0 / 372');
     await attachment.selectOption({label:'MuzzleSpeedModule'});
     assert.equal(await row('speed').innerText(),'286 / 0 / 372');
     await row('vt03').click();
     await button('大 Yaw 45°').click();
     assert.notEqual(await row('vt03').innerText(),'56.5 / 220 / 207');
     await capture('yaw');
     await button('收低').click();
     assert.equal(await row('vt03').innerText(),'56.5 / 220 / 207');
     await capture('fold');
     await button('水平 0°').click();
     await button('机体信息').click();
     console.log('TDT two camera centres, speed exit, local adjustment, pitch, yaw and roll passed');
   }
   await button('装甲检录').click();await button('检查装甲').click();
   const issue=await page.locator('.rig-bay [role=alert]').allTextContents();
   if(issue.length)throw Error(issue.join(' '));
   await page.getByText('四面静态几何检查通过',{exact:true}).waitFor({timeout:8000});
   if(tunnel){
    await button('自定义动作').click();
    console.log('motion input',await page.locator('.rig-motions').innerText({timeout:5000}));await button('添加收低 / 复位动作').click({timeout:5000});
    await page.locator('.rig-motions article input').first().fill('低姿通行',{timeout:5000});
    await page.locator('.rig-motions select').first().selectOption('KeyV',{timeout:5000});
    if(id==='2774'){
      const bar=page.getByLabel('低姿通行 试动进度',{exact:true});
      const axes=()=>page.locator('.rig-track-list [data-joint] strong').allTextContents();
      await button('从偏航 30°、俯仰 20° 试动').click();
      assert.deepEqual(await axes(),['30°','20°','20°','-20°','20°','0°','0°','0°']);
      await button('播放动作').click();
      await page.waitForFunction(()=>Number(document.querySelector('.rig-playback input')?.value)>8);
      await button('暂停').click();
      const paused=Number(await bar.inputValue());
      assert(paused>0&&paused<100);
      await page.waitForTimeout(150);
      assert.equal(Number(await bar.inputValue()),paused);
      await bar.fill('50');
      assert.equal(await page.locator('.rig-playback output').textContent(),'50%');
      await button('播放动作').click();
      await page.waitForFunction(()=>document.querySelector('.rig-playback output')?.textContent==='100%');
      assert.equal(await page.locator('.rig-playback span').textContent(),'横滚 -90°　小偏航 -13°');
      assert.deepEqual(await axes(),['0°','-10°','-10°','10°','-10°','-180°','-90°','-13°']);
      await button('恢复水平起姿').click();
      await page.locator('.rig-playback button').filter({hasText:'复位'}).click();
      assert.equal(await bar.inputValue(),'0');
      console.log('TDT motion preview, pause, scrub and reset OK');
    }
   }else {await button('关节控制').click();await button('全部跟随原机同名节点').click();}
   await page.waitForTimeout(1100);
   await page.locator('.rig-bay').screenshot({path:out+(tunnel?'preview-V.png':'preview.png')});
   const download=page.waitForEvent('download');
   await button('导出').click();
   const data=fs.readFileSync(await (await download).path());
   fs.writeFileSync(fileName+'.soulrig',data);
   const rig=JSON.parse(data);
   assert.equal(rig.armor.filter(Boolean).length,4);
   console.log(id,rig.links.length,'links',rig.links.filter(l=>l.joint.source==='template').length,'moving',data.length,'bytes');
   await selectPrivate(rig.name);
   await page.locator('.bay-action').click();
   await page.waitForFunction(name=>window.courtScene?.getObjectByName(name),sceneName,{timeout:90000});
   if(tunnel){
    if(id==='2774')assert.deepEqual(['aim','vt03','speed'].map(k=>rig.links[rig.mounts[k].link].joint.name),['GunPitch','OpticalCenter','MuzzleSpeedModule']);
    else assert(rig.links.every(l=>l.joint.kind==='fixed'||l.joint.source==='template'));
    assert.equal(rig.motions[0].key,'KeyV');
    await exerciseMotion(page);
   }
   await page.waitForTimeout(1500);
   const measure=await page.evaluate(({links,sceneName,tunnel})=>{
     const root=window.courtScene.getObjectByName(sceneName);
     const original=root.parent.children[0].children[0];
     root.parent.updateWorldMatrix(true,true);
     let count=0,triangles=0,worst=0;
     root.traverse(o=>{if(o.isMesh)triangles+=o.geometry.attributes.position.count/3;});
     function visit(obj,i){
       const j=links[i];
       if(j.source==='template'||(tunnel&&j.kind!=='fixed')){
         const ref=original.getObjectByName(j.name);
         if(!ref)throw Error(j.name);
         count++;
         const a=obj.matrixWorld.elements,b=ref.matrixWorld.elements.slice();
         if(ref.matrixWorld.determinant()<0)for(const x of [8,9,10])b[x]*=-1;
         worst=Math.max(worst,...a.map((v,n)=>Math.abs(v-b[n])));
       }
       const children=obj.children.filter(x=>x.isGroup);
       let k=0;
       links.forEach((l,m)=>{if(l.parent===i)visit(children[k++].children[0],m);});
     }
     visit(root.children[0].children[0],0);
     return {count,triangles,worst,parent:root.parent.name,visible:root.visible};
   },{links:rig.links.map(l=>l.joint),sceneName,tunnel});
   console.log(measure);assert.equal(measure.parent,'robot:red-'+slot);assert.equal(measure.triangles,faces);assert.equal(measure.count,moving);assert(measure.worst<1e-6);
   return data;
  }
  // Remove the front marker, then select its physical face off-center in the viewer.
  await upload.setInputFiles(file('manual.urdf',demo.replace(/<artinx_armor face="front"[^>]*\/>/,'')));
  await page.getByText('装甲检录　3 / 4',{exact:true}).waitFor({state:'attached',timeout:6000});
  await base();await button('保存到车库').click();
  await page.locator('.rig-bay [role=alert]').filter({hasText:'S124'}).waitFor({timeout:4000});
  await button('前 ＋').click();
  const canvas=page.locator('.rig-preview canvas');
  await canvas.scrollIntoViewIfNeeded();
  await page.waitForTimeout(650);
  const box=await canvas.boundingBox(),THREE=require('three');
  const camera=new THREE.PerspectiveCamera(38,box.width/box.height,.1,100);
  camera.position.set(2,1.2,2.4);camera.lookAt(0,0,0);camera.updateMatrixWorld();
  const target=new THREE.Vector3(.295,.125-.175,.012).multiplyScalar(2.35/Math.hypot(.638,.35,.578)).project(camera);
  await page.mouse.click(box.x+(1+target.x)*box.width/2,box.y+(1-target.y)*box.height/2);
  await page.getByText('装甲检录　4 / 4',{exact:true}).waitFor({timeout:6000});
  await button('检查装甲').click();
  const result=await page.locator('.rig-bay').innerText();
  assert(result.includes('四面静态几何检查通过'),result.slice(-340));
  console.log('missing plate blocked, manual front plate picked and checked');
  await button('机体信息').click();await page.getByLabel('机体名称').fill('双组测试');
  await button('关节控制').click();
  await page.getByLabel('yaw 输入').selectOption('KeyU');
  await page.getByLabel('slide_x 输入').selectOption('KeyU');
  await page.locator('.rig-bindings').filter({hasText:'yaw + slide_x'}).waitFor();
  await page.locator('.rig-bay [role=alert]').filter({hasText:'重叠'}).waitFor();
  await page.getByLabel('yaw 按键组').selectOption('1');
  await button('保存草稿').click();
  await page.locator('.rig-bay').waitFor({state:'hidden'});
  await button('导入机体').click();
  await page.locator('.rig-bay option',{hasText:'双组测试'}).first().waitFor({state:'attached'});
  await page.getByLabel('本地机库').selectOption('双组测试');
  await base();assert.equal(await page.getByLabel('slide_x 输入').inputValue(),'KeyU');
  await button('自定义动作').click();
  await button('添加关节动作').click();
  await page.getByLabel('动作名',{exact:true}).fill('转向伸展');
  await page.locator('.rig-motions article select').first().selectOption('KeyK');
  await page.getByLabel('时长 / 秒').fill('2');
  const add=page.getByLabel('转向伸展 添加关节');
  await add.selectOption('yaw');
  await page.getByLabel('yaw / rad').fill('1.57');
  await page.getByLabel('结束 %').fill('60');
  await add.selectOption('slide_x');
  await page.getByLabel('slide_x / m').fill('0.12');
  await page.getByLabel('开始 %').last().fill('55');
  await button('播放动作').click();
  await page.waitForFunction(()=>document.querySelector('.rig-playback output')?.textContent==='100%');
  await page.locator('.rig-playback button').filter({hasText:'复位'}).click();
  const download=page.waitForEvent('download');
  await button('导出').click();
  const data=fs.readFileSync(await (await download).path());
  page.once('dialog',d=>d.accept());await selectPrivate('双组测试');
  console.log('import, save, export, equip',data.length);
  await page.locator('.bay-action').click();
  await page.waitForFunction(()=>window.courtScene?.getObjectByName('URDF 双组测试'),null,{timeout:90000});
  const pos=()=>window.courtScene.getObjectByName('URDF 双组测试').children[0].children[0].children.filter(n=>n.isGroup)[0].children[0].children[1].children[0].position.x;
  await page.keyboard.down('u');
  await page.waitForFunction(()=>window.courtScene.getObjectByName('URDF 双组测试').children[0].children[0].children.filter(n=>n.isGroup)[0].children[0].children[1].children[0].position.x>.1);
  assert.equal(await page.evaluate(pos),.12);
  await page.keyboard.press('BracketRight');
  await page.waitForFunction(()=>window.courtScene.getObjectByName('URDF 双组测试').children[0].children[0].children.filter(n=>n.isGroup)[0].children[0].children[1].children[0].position.x===0);
  await page.keyboard.up('u');
  await page.keyboard.down('u');
  await page.waitForFunction(()=>window.courtScene.getObjectByName('URDF 双组测试').children[0].children[0].children.filter(n=>n.isGroup)[0].children[0].rotation.z>.99);
  assert.equal(await page.evaluate(pos),0);
  await page.keyboard.up('u');
  console.log('renamed, linked bindings, conflict notice and bank isolation OK');
  console.log('single player key clamped to 0.12 m');
  return data;
 }finally{await browser.close();}
}
async function roomUi(url){
 const browser=await chromium.launch({channel:'msedge',headless:true,args:['--mute-audio','--enable-gpu']});
 try{
  const page=await browser.newPage({viewport:{width:1440,height:900}});
  page.on('pageerror',e=>console.error(e.message));
  page.on('console',m=>{if(m.type()==='warning'&&m.text().includes('私人'))console.error(m.text());});
  page.setDefaultTimeout(75000);
  await page.goto(url,{waitUntil:'domcontentloaded'});
  await page.locator('[data-seat="red-'+slot+'"] button').click();
  const picker=page.locator('[data-seat="red-'+slot+'"] select');
  if(await picker.inputValue()!==id){
    await Promise.all([page.waitForResponse(r=>r.url().endsWith('/api/lan/join')),picker.selectOption(id)]);
  }
  const chooser=page.waitForEvent('filechooser');
  await picker.selectOption('file');
  page.once('dialog',d=>d.accept());
  await (await chooser).setFiles(fileName+'.soulrig');
  await page.waitForFunction(()=>document.querySelector('.mine select')?.value==='shared',null,{timeout:18000});
  console.log('room UI equipped');
  const api=async(path,q)=>{
    const r=await fetch(url+'api/lan/'+path,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(q)});
    assert.equal(r.status,200);return r.json();
  };
  if(tunnel){
    await page.getByText('机体已全部同步',{exact:false}).waitFor();
    await page.getByRole('button',{name:'准备',exact:true}).click();
    await page.getByRole('button',{name:'开始比赛',exact:true}).click();
    await page.waitForFunction(name=>window.courtScene?.getObjectByName(name),sceneName,{timeout:90000});
    await exerciseMotion(page);return;
  }
  const rig=JSON.parse(fs.readFileSync(fileName+'.soulrig'));
  rig.name='Peer '+id;
  const other=await api('join',{team:'blue',slot,model,name:'Peer',private_armor:plates,private_mounts:mounts,private_rig:require('node:zlib').gzipSync(JSON.stringify(rig)).toString('base64')});
  const pre=await api('state',{player_id:other.player_id,rig_cache:[]});
  const rig_cache=Object.keys(pre.rig_downloads);
  assert.equal(rig_cache.length,2);
  await api('ready',{player_id:other.player_id,ready:true,rig_cache});
  await page.getByText('机体已全部同步',{exact:false}).waitFor();
  await page.getByRole('button',{name:'准备',exact:true}).click();
  await page.getByRole('button',{name:'开始比赛',exact:true}).click();
  await page.waitForFunction(name=>window.courtScene?.getObjectByName(name),sceneName,{timeout:90000});
  await page.waitForFunction(name=>window.courtScene?.getObjectByName(name),peerName,{timeout:30000});
  const seats=await page.evaluate(names=>names.map(s=>window.courtScene.getObjectByName(s).parent.name),[sceneName,peerName]);
  assert.deepEqual(seats,['robot:red-'+slot,'robot:blue-'+slot]);
  console.log('LAN rendered local and remote '+id+' from room response',seats);
 }finally{await browser.close();}
}
async function room(url,rig){
 const api=async(path,q,status=200)=>{
  const res=await fetch(url+'api/'+path,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(q)});
  const data=await res.json();assert.equal(res.status,status,JSON.stringify(data).slice(0,120));return data;
 };
 const auth=[];
 for(const team of ['red','blue']){
  const q={team,slot,model,name:team};
  if(team==='blue'){
   await api('lan/join',{...q,private_rig:'invalid'},409);
   await api('lan/join',{...q,private_rig:rig},409);
   await api('lan/join',{...q,private_rig:rig,private_armor:plates.slice(0,3)},409);
   q.private_rig=rig;q.private_armor=plates;q.private_mounts=mounts;
   if(mounts){
    const bad=structuredClone(mounts);bad.speed.normal=[0,0,0];
    await api('lan/join',{...q,private_mounts:bad},409);
   }
  }
  const join=await api('lan/join',q);
  assert(!JSON.stringify(join).includes(rig));
  auth.push({player_id:join.player_id,team,slot:q.slot,sequence:0});
  if(team==='red')await api('lan/ready',{player_id:join.player_id,ready:true});
  else{
   const player_id=join.player_id;
   await api('lan/ready',{player_id,ready:true,rig_cache:[]},409);
   const pre=await api('lan/state',{player_id,rig_cache:[]});
   const rig_cache=Object.keys(pre.rig_downloads);
   assert.equal(pre.rig_downloads[join.you.rig_id],rig);
   await api('lan/ready',{player_id,ready:true,rig_cache});
   await api('lan/start',{player_id:auth[0].player_id},409);
   const host=await api('lan/state',{player_id:auth[0].player_id,rig_cache:[]});
   assert.equal(host.rig_downloads[join.you.rig_id],rig);
   const ack=await api('lan/state',{player_id:auth[0].player_id,rig_cache});
   assert(!ack.rig_downloads&&ack.players.every(p=>p.rigs_synced));
  }
 }
 const state=await api('lan/start',{player_id:auth[0].player_id});
 assert(state.match.players[1].rig_id&&!JSON.stringify(state).includes(rig));
 console.log('before kickoff: cache verified, blocked early ready/start, no geometry at start');
 assert(!JSON.stringify(await api('lan/state',{})).includes(rig));
 for(const a of auth)a.match_id=state.match.match_id;
 const ws=new WebSocket(url.replace('http:','ws:')+'api/drive/ws');
 let latest,mask;
 ws.onopen=()=>ws.send(JSON.stringify({...auth[0],compact:true,flow:true}));
 ws.onmessage=e=>{
  const data=JSON.parse(e.data);
  if(data.type!=='snapshot')return;
  latest=data.state;mask=data.rig_keys?.['blue-'+slot];
  ws.send(JSON.stringify({seen:latest.revision}));
 };
 async function wait(fn){for(let i=0;i<700;i++){if(latest&&fn(latest))return;await new Promise(r=>setTimeout(r,30));}throw Error('timeout '+JSON.stringify([latest?.prematch,latest?.frame.tick,mask]));}
 async function control(command){for(const a of auth)await api('drive/control',{...a,sequence:++a.sequence,command});}
 try{
  await wait(s=>s.prematch?.lineup);
  const peer=latest.frame.robots.find(r=>r.id==='blue-'+slot);
  assert.deepEqual(peer.armor_hit_centers_m,plates.map(p=>p.slice(0,3)));
  assert.deepEqual(peer.armor_hit_normals,plates.map(p=>p.slice(3,6)));
  console.log('4 detectors verified in LAN simulation');
  await control('ready');await control('skip_prematch');await wait(s=>s.prematch?.lineup===false);
  if(slot===3)for(const a of auth)await api('drive/control',{...a,sequence:++a.sequence,command:'profile',profile:{chassis:'hp',weapon:'cooling'}});
  await control('confirm_profile');await wait(s=>s.frame.tick>=2);
  const a=auth[1];
  for(const rig_keys of [1024,16778240,0]){
   await api('drive/input',{...a,sequence:++a.sequence,tick:latest.frame.tick,action:{move:[0,0],fire:false,rig_keys}});
   await wait(()=>mask===rig_keys);
  }
  console.log('two drivers, private model, key down/up OK');
 }finally{ws.close();}
}
let plates,mounts;
(async()=>{
 let data;
 if(process.argv.includes('--room-only'))data=fs.readFileSync(fileName+'.soulrig');
 else await withPlayer(false,async url=>{data=await ui(url);});
 const checker=require('node:path').resolve(dir,'inspect.cjs');
 require('esbuild').buildSync({entryPoints:['frontend/src/player/privateArmor.ts'],bundle:true,platform:'node',outfile:checker});
 plates=JSON.parse(JSON.stringify(require(checker).inspectArmor(JSON.parse(data))));
 const moduleCheck=require('node:path').resolve(dir,'mounts.cjs');
 require('esbuild').buildSync({entryPoints:['frontend/src/player/privateOptics.ts'],bundle:true,platform:'node',outfile:moduleCheck});
 mounts=require(moduleCheck).mountLayout(JSON.parse(data));
 const payload=require('node:zlib').gzipSync(data).toString('base64');
 console.log('room payload',payload.length);
 await withPlayer(true,url=>room(url,payload));
 if(real&&!process.argv.includes('--solo-only'))await withPlayer(true,roomUi);
})().catch(e=>{console.error(e);process.exitCode=1;});
