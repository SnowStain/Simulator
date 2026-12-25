// Run against a separate local ARTINX-Soul test room with the pre-match stages enabled.
const {chromium}=require('playwright');
const assert=require('node:assert/strict');
const [url,executablePath]=process.argv.slice(2);
assert.equal(new URL(url).hostname,'127.0.0.1');
(async()=>{
 const browser=await chromium.launch({headless:true,executablePath,args:['--mute-audio','--enable-gpu']});
 const page=await browser.newPage({viewport:{width:1440,height:900}});
 page.setDefaultTimeout(60000);
 const errors=[];
 let frame,firstApproach,firstOutcome;
 page.on('pageerror',err=>{errors.push(err.message);console.error(err.stack);});
 page.on('websocket',ws=>ws.on('framereceived',({payload})=>{
   if(ws.url().endsWith('/api/drive/ws')){
     const msg=JSON.parse(payload);
     if(msg.type==='snapshot'){
       frame=msg.state.frame;
       if(!firstApproach&&frame.darts?.blue.flights.length){
         const own=frame.robots.find(r=>r.team==='red'&&r.role==='aerial');
         firstApproach=own.drones.map(d=>d.flight_phase);
       }
       firstOutcome??=msg.state.events.find(e=>e.team==='blue'&&(e.type==='dart_hit'||e.type==='dart_miss'));
     }
   }
 }));
 page.on('response',r=>{if(r.status()>=400)console.log(r.status(),r.url());});
 const snap=name=>page.screenshot({path:'.tmp-qa/seat6-'+name+'.png'});
 const key=k=>page.keyboard.press(k);
 const press=name=>page.getByRole('button',{name}).first().click();
 const order=async fn=>{
   const [response]=await Promise.all([page.waitForResponse(url+'/api/commander'),fn()]);
   assert.equal(response.status(),200,await response.text());
   const data=response.request().postDataJSON();
   console.log(data.team,data.slot,data.action);
   assert.equal(data.team,'red');
   return data.action;
 };
 try{
   // Optional fixture exercises loss of all video channels without changing the engine.
   const fallback=process.argv.includes('--fallback');
   let interruptVideo=false;
   if(fallback)await page.routeWebSocket('**/api/drive/ws',ws=>{
     const server=ws.connectToServer();
     server.onMessage(raw=>{
       const msg=JSON.parse(raw);
       if(msg.type==='snapshot'){
         if(interruptVideo)msg.state.frame.darts.red.blind_until=msg.state.frame.time+8;
         const own=msg.state.frame.robots.filter(r=>r.team==='red');
         for(const r of own){
           if(r.role==='aerial')for(const d of r.drones)d.state='disabled';
           if(r.role==='sentry'){r.alive=false;r.hp=0;}
         }
       }
       ws.send(JSON.stringify(msg));
     });
   });
   await page.goto(url);
   await press('单人游戏');
   await page.locator('[data-slot="6"]').click();
   await page.getByLabel('无人机库').selectOption('2761');
   await page.getByLabel('哨兵控制方式').selectOption('semi_automatic');
   // Keep the sentry out of combat so both remote purchases can be exercised.
   await press('编辑阵容与外观');
   for(const slot of [1,3,4,7]){
     await page.locator('[data-slot="'+slot+'"]').click();
     await page.locator('[data-mode="idle"]').click();
   }
   await press('蓝方 · 对手');
   for(const slot of [1,3,4,7]){
     await page.locator('[data-slot="'+slot+'"]').click();
     await page.locator('[data-mode="idle"]').click();
   }
   await press('完成编成');
   await page.reload();
   await page.locator('[data-slot="6"][data-control="player"]').waitFor();
   await page.waitForTimeout(1300);
   await snap('seat');
   await press('开始比赛');
   await page.locator('.cer-skip').waitFor();
   await page.waitForFunction(()=>!!window.arenaDebug?.camera);
   assert.deepEqual(await page.evaluate(()=>window.arenaDebug.camera.up.toArray()),[0,1,0],
     'The lineup camera must be upright after loading the command station');
   const station=()=>page.evaluate(()=>{
     const scene=window.arenaScene;
     return ['red','blue'].map(team=>{
       const bay=scene.getObjectByName('DartStation_'+team);
       const rack=bay.getObjectByName('DartLauncher_'+team);
       return {lift:1-bay.getObjectByName('StationGate').position.length()/1.2,
         visible:rack.visible,rounds:[1,2,3,4].filter(i=>rack.getObjectByName('DartRound'+i).visible)};
     });
   });
   for(const side of await station()){
     assert.ok(Math.abs(side.lift)<1e-6);
     assert.equal(side.visible,false);
   }
   await press('跳过展示');
   await page.locator('.drive-inspection').waitFor();
   await key('Enter');
   await page.locator('.command-station').waitFor();
   await page.waitForFunction(()=>window.arenaDiagnostics().tick>130);
   assert.equal(await page.evaluate(()=>!!document.pointerLockElement),false);
   if(fallback){
     const gimbal=page.getByRole('region',{name:'机库二轴云台'});
     await gimbal.waitFor();
     await snap('gimbal');
     const checkLock=async locked=>{
       await page.waitForFunction(expected=>document.pointerLockElement===(expected?document.querySelector('.command-station'):null),locked,{timeout:5000});
     };
     await page.mouse.click(710,430);
     await checkLock(true);
     const heading=()=>page.locator('.command-gimbal .pilot-heatring g').last().getAttribute('transform');
     const before=await heading();
     await page.mouse.move(1010,505,{steps:10});
     await page.waitForFunction(initial=>document.querySelector('.command-gimbal .pilot-heatring g:last-child')?.getAttribute('transform')!==initial,before,{timeout:5000});
     assert.notEqual(await heading(),before);
     const stopped=await heading();
     await page.waitForTimeout(550);
     assert.equal(await heading(),stopped,'The hangar gimbal kept turning after mouse movement ended');
     console.log('Pointer lock, gimbal motion and immediate stop OK');
     await snap('turned');
     interruptVideo=true;
     const veil=page.locator('.pilot-video-veil');
     await veil.waitFor();
     await checkLock(true);
     assert.deepEqual(await veil.boundingBox(),await page.locator('#viewport').boundingBox());
     for(const selector of ['.bc-clock','.bc-minimap','.pilot-reticle','.pilot-readout','.command-health','.command-controls']){
       assert.ok(await page.locator(selector).isVisible(),selector);
     }
     await key('m');await page.locator('.command-map').waitFor();await checkLock(false);
     assert.equal(await veil.count(),0);
     await key('m');await gimbal.waitFor();await checkLock(true);
     await veil.waitFor();
     interruptVideo=false;
     await veil.waitFor({state:'detached'});
     await key('j');await checkLock(false);
     await page.getByRole('button',{name:'确认买活'}).waitFor();
     await snap('revive');
     await key('j');await checkLock(true);
     await key('i');await checkLock(false);
     await page.getByRole('dialog',{name:'飞镖目标'}).waitFor();
     await page.getByRole('button',{name:'关闭飞镖面板'}).click();await checkLock(true);
     await key('m');await checkLock(false);
     await key('j');await key('i');await key('i');await checkLock(false);
     await key('m');await checkLock(true);
     console.log('M/J/I release and return lock OK');
     await key('p');await press('退出驾驶');await press('确认结束比赛');
     assert.deepEqual(errors,[]);
     console.log('Gimbal and buyback UI OK');
     return;
   }
   const air=frame.robots.find(r=>r.team==='red'&&r.role==='aerial');
   console.log(air.drones.map(d=>[d.index,d.state]));
   assert.equal(air.drones.length,4);
   assert.ok(air.drones.some(d=>d.state==='flying'));
   await page.getByRole('region',{name:'机库二轴云台'}).waitFor();
   assert.equal(await page.locator('.command-health>div').count(),4);
   assert.ok(await page.locator('.bc-clock').first().isVisible());
   await snap('default');
   await key('n');await page.locator('.command-grid').waitFor();
   await snap('wall');
   await key('n');await page.locator('.command-gimbal').waitFor();
   const canvas=await page.locator('#viewport canvas').first().elementHandle();
   for(const k of ['m','n','m','m','n','n']){
     await key(k);
     await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve()))));
     assert.ok(await canvas.evaluate(el=>el.isConnected));
   }
   await page.locator('.command-gimbal').waitFor();
   const mode=async (label,value)=>{
     const button=page.getByRole('button',{name:label,exact:true});
     assert.deepEqual(await order(()=>button.click()),{drone_mode:value});
     await page.getByRole('button',{name:label,exact:true,pressed:true}).waitFor();
   };
   await mode('侦察','scout');
   await mode('进攻','attack');
   await mode('反导','intercept');
   await key('m');
   const map=page.locator('.command-map');
   await map.waitFor();
   await snap('map');
   await map.click();
   const dialog=page.getByRole('dialog',{name:'哨兵指挥'});
   await dialog.waitFor();
   assert.equal(await dialog.locator('option').count(),1);
   const submit=()=>dialog.getByRole('button',{name:'下达指令'}).click();
   const receipt=dialog.getByRole('status');
   const marker=await order(submit);
   assert.ok(Math.hypot(marker.marker[0]-14,marker.marker[1]-7.5)<.06);
   await receipt.filter({hasText:'已执行'}).waitFor();
   await snap('sentry');
   for(const name of ['购弹','回血','姿态']){
     await dialog.getByRole('button',{name,exact:true}).click();
     if(name==='购弹')await dialog.getByLabel('远程购弹').check();
     if(name==='姿态')await dialog.locator('.pilot-posture-options button[aria-pressed=false]:enabled').first().click();
     await snap(name);
     await order(submit);
     await receipt.filter({hasText:'已执行'}).waitFor();
   }
   await key('j');await dialog.waitFor({state:'hidden'});
   await key('j');await dialog.waitFor();
   await key('i');
   const dart=page.getByRole('dialog',{name:'飞镖目标'});
   await dart.waitFor();
   assert.equal(await dart.locator('button[aria-pressed]').count(),5);
   await dart.getByRole('button',{name:'基地固定',exact:true}).click();
   assert.ok(await dart.evaluate(el=>el.clientHeight>=el.scrollHeight-1));
   await snap('dart');
   await page.locator('.command-controls>button:enabled').filter({hasText:'开舱'}).waitFor({timeout:100000});
   // The enemy can launch first. Observe the four-second alert from the
   // start of the opening cycle, even while we wait for our own gate.
   const intercepted=page.getByText('无人机已拦截飞镖').waitFor({timeout:60000}).then(()=>true,()=>false);
   assert.deepEqual(await order(()=>key('l')),{dart_open:'fixed'});
   await page.waitForFunction(()=>{
     const gate=window.arenaScene.getObjectByName('DartStation_red').getObjectByName('StationGate');
     return gate.position.length()>.1&&gate.position.length()<1.1;
   });
   await page.locator('.command-fire').waitFor();
   await page.waitForFunction(()=>window.arenaScene.getObjectByName('DartStation_red').getObjectByName('StationGate').position.length()===0);
   const [opened,opponent]=await station();
   assert.ok(opened.visible);
   assert.equal(opponent.visible,frame.darts.blue.gate>0);
   assert.deepEqual(opened.rounds,[1,2,3,4]);
   assert.equal(frame.darts.red.phase,'open');
   assert.deepEqual(await order(()=>page.locator('.command-fire').click()),{dart_fire:true});
   await page.waitForFunction(()=>window.arenaDiagnostics().tick>820);

   // A fleet already on its mandatory landing approach cannot intercept.
   // Require a real hit in that case and the referee + UI intercept otherwise.
   console.log('First incoming dart',firstApproach,firstOutcome?.type);
   assert.equal(firstApproach.length,4);
   if(firstApproach.every(phase=>['return','align','descend','charge'].includes(phase))){
     assert.equal(firstOutcome.type,'dart_hit');
     await page.getByText('无人机已拦截飞镖').waitFor({state:'hidden'});
   }else{
     assert.equal(firstOutcome.type,'dart_miss');
     assert.ok(firstOutcome.drone);
     assert.ok(await intercepted,'No intercept alert seen');
     await snap('intercept');
   }
   assert.equal(frame.darts.red.remaining,3);
   assert.deepEqual((await station())[0].rounds,[2,3,4]);
   await page.waitForFunction(()=>window.arenaScene.getObjectByName('DartStation_red').getObjectByName('StationGate').position.length()>.35,null,{timeout:100000});
   const [closing]=await station();
   assert.ok(closing.visible&&closing.lift<1);
   await page.waitForFunction(()=>!window.arenaScene.getObjectByName('DartLauncher_red').visible);
   const [shut]=await station();
   assert.ok(Math.abs(shut.lift)<1e-6);
   assert.deepEqual(shut.rounds,[2,3,4]);
   await key('m');
   await key('p');
   await page.locator('.drive-menu').waitFor();
   await snap('pause');
   await press('退出驾驶');
   await press('确认结束比赛');
   assert.deepEqual(errors,[]);
   console.log('ARTINX-Soul command seat OK');
 }catch(e){
   console.error((await page.locator('body').innerText().catch(()=>'')).slice(-480));
   await snap('error').catch(()=>{});
   throw e;
 }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
