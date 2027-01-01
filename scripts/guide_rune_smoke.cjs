// node scripts/guide_rune_smoke.cjs URL BROWSER [SCREENSHOT_DIRECTORY] [--full]
// Drive the offline RMUC cockpit using the keyboard and locked mouse.
const assert=require('node:assert/strict');
const path=require('node:path');
const fs=require('node:fs/promises');
const {chromium}=require('playwright');
const {cockpit,buyRounds,capturePointer,turnMouse,aimAtInfantry}=require('./guide_smoke.cjs');
const [url,executablePath,out]=process.argv.slice(2);
assert.equal(new URL(url).hostname,'127.0.0.1');

async function run(browser){
  if(out)await fs.mkdir(out,{recursive:true});
  const viewport={width:1280,height:720};
  const page=await browser.newPage({viewport});
  // Keep the opening spawn and real transfer into the rune cockpit. Only
  // the lesson list in this isolated tab changes, never the referee or inputs.
  const manifest=await (await page.request.get(new URL('release.json',url).href)).json();
  const full=process.argv.includes('--full');
  const jump=process.argv.includes('--jump')&&!full;
  console.log('RMUC',manifest.build,full?'full':jump?'drive → jump → ore':'drive → rune → climb');
  if(jump)await page.addInitScript(()=>{
    // Replay the measured end of the road crossing as an opening pose.
    const post=Worker.prototype.postMessage;
    Worker.prototype.postMessage=function(data,...rest){
      if(data.op==='checkpoint'&&data.scene==='drive'){
        Object.assign(data.scenario.robots['red-4'],{x:8.30,y:13.11,heading:Math.PI/2,aim:Math.PI/2,pitch:0});
      }
      return post.call(this,data,...rest);
    };
  });
  if(!full){
    const script=Object.keys(manifest.files).find(f=>f.startsWith('assets/GuideMatchView-')&&f.endsWith('.js'));
    assert(script);
    const lessons=JSON.stringify(['drive','spin','duel','rune','climb','jump','ore','exchange','command','sentry','outpost','point','fortress','fit','heavy','base']);
    await page.route(new URL(script,url).href,async route=>{
      const response=await route.fetch(),body=await response.text();
      assert.equal(body.split(lessons).length,2,'Expected one RMUC lesson list');
      await route.fulfill({response,body:body.replace(lessons,JSON.stringify(jump?['drive','jump','ore']:['drive','rune','climb']))});
    });
  }
  const errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  page.on('request',r=>{if(r.url().endsWith('/api/drive/start'))errors.push('unexpected regular match');});
  const live=page.locator('.guide-live');
  const snap=async name=>{
    if(out)await page.screenshot({path:path.join(out,'rune-'+name+'.png'),timeout:8000});
  };
  const stage=(name,arrived)=>page.locator('.guide-live[data-scene="'+name+'"][data-arrived="'+arrived+'"]')
    .waitFor({state:'attached',timeout:18000});
  const state=()=>page.evaluate(()=>{
    const f=window.soulMotion.frame,r=f.robots.find(r=>r.id==='red-4');
    return {x:r.x,y:r.y,z:r.z,v:Math.hypot(r.vx,r.vy),yaw:window.soulMotion.cmdYaw,pitch:r.pitch,muzzle:r.muzzle_height_m,
      ammo:r.ammo,hub:f.court.rune,time:f.time,status:f.runes.red.status,hits:f.runes.red.hit_count,
      hit:f.events.find(e=>e.type==='rune_hit'&&e.robot===r.id&&e.valid),
      duel:f.robots.filter(r=>r.slot===3).map(r=>[r.id,r.x,r.y,r.aim,r.pitch,r.hp]),
      scene:document.querySelector('.guide-live')?.dataset.scene,lock:document.pointerLockElement?.id};
  });
  const hold=async (keys,until)=>{
    try{
      for(const k of keys)await page.keyboard.down(k);
      await until();
    }finally{for(const k of keys)await page.keyboard.up(k);}
  };
  async function driveTo(scene){
    // The gimbal may finish the spin at an angle to the next destination.
    await page.locator('.guide-live[data-scene="'+scene+'"]').waitFor({state:'attached'});
    if(await live.getAttribute('data-arrived')==='true')return;
    await capturePointer(page);
    const held=new Set(),deadline=Date.now()+16000;
    try{
      while(true){
        const hint=await live.evaluate(node=>node.dataset.arrived==='true'?null:node.querySelector('.guide-bind kbd').textContent);
        if(hint===null)break;
        assert(Date.now()<deadline,'Unable to reach '+scene);
        const wanted=hint.match(/[WASD]/g);
        assert(wanted,'No movement keys in '+hint);
        for(const k of held)if(!wanted.includes(k)){await page.keyboard.up(k.toLowerCase());held.delete(k);}
        for(const k of wanted)if(!held.has(k)){await page.keyboard.down(k.toLowerCase());held.add(k);}
        await page.waitForTimeout(55);
      }
    }finally{for(const k of held)await page.keyboard.up(k.toLowerCase());}
    await stage(scene,true);
    console.log('Reached',scene);
  }
  const turnBy=delta=>turnMouse(page,delta);
  async function turnTo(yaw){
    for(let i=0;i<12;i++){
      const r=await state(),angle=yaw-r.yaw,delta=Math.atan2(Math.sin(angle),Math.cos(angle));
      assert.equal(r.lock,'viewport');
      if(Math.abs(delta)<.025)return;
      if(i>=3)await hold([delta>0?'ArrowRight':'ArrowLeft'],()=>page.waitForTimeout(Math.max(12,Math.round(Math.abs(delta)*1000/4.1))));
      else await turnBy(delta);
      await page.waitForTimeout(290);
    }
    throw Error('Unable to turn the locked mouse to '+yaw);
  }
  try{
    await page.goto(url);
    await page.locator('.guide-briefing').waitFor({timeout:80000});
    for(let i=0;i<5;i++)await page.locator('.brief-next').click();
    await page.locator('.brief-uc').click();
    await page.waitForFunction(()=>window.soulMotion?.mode==='fpv'&&window.soulMotion.frame?.court.name==='rmuc2027',
      null,{timeout:80000});
    await live.locator('.guide-content').waitFor();
    await cockpit(page,false,false);
    await buyRounds(page,page,false,snap);
    await capturePointer(page);
    if(full){
      await hold(['c','w'],()=>page.locator('.guide-live[data-scene="spin"]').waitFor({state:'attached'}));
      await driveTo('spin');
      await hold(['Shift'],()=>stage('duel',false));
      await driveTo('duel');
      await page.waitForTimeout(420);
      await aimAtInfantry(page,3);
      try{
        await page.waitForTimeout(400);
        await page.mouse.down();
        await live.locator('.guide-trace').waitFor({timeout:12000});
      }finally{await page.mouse.up();await page.mouse.up({button:'right'});}
    }else await hold(['c','w'],()=>stage('transfer',false));
    await stage('transfer',false);
    const before=await state();
    await page.waitForTimeout(480);
    await snap('transfer');
    if(jump){
      await driveTo('jump');await page.waitForTimeout(850);
      await turnTo(0);await page.waitForTimeout(600);
      await snap('runup');
      for(const key of ['Space','z']){
        await page.keyboard.press(key);await page.waitForTimeout(1300);
        assert.equal((await state()).scene,'jump');
      }
      const lane=await page.evaluate(()=>window.soulMotion.frame.court.zones.find(z=>z.id==='red_far_tunnel_0'));
      const start=await state();
      await turnTo(Math.atan2(lane.y-start.y,lane.x-start.x));
      console.log('Run-up',await state());
      await hold(['w'],async()=>{
        await page.waitForFunction(()=>window.soulMotion.frame.robots.find(r=>r.id==='red-4').x>=window.soulMotion.frame.court.obstacles.find(w=>w.id==='red_far_tunnel_roof').x-1.4,null,{timeout:4500});
        await page.keyboard.press('z');
        await page.waitForTimeout(280);await snap('air');
        await page.locator('.guide-live[data-scene="transfer"]').waitFor({state:'attached',timeout:2500});
      });
      const landed=await state();
      console.log('Landing',landed.x,landed.y);
      const exit=await page.evaluate(()=>{const w=window.soulMotion.frame.court.obstacles.find(w=>w.id==='red_far_tunnel_roof');return w.x+w.w;});
      assert(landed.x>exit);
      await stage('ore',false);await snap('heavy');
      assert.deepEqual(errors,[]);return;
    }
    await stage('rune',false);
    await cockpit(page,false,false);
    await capturePointer(page);
    const start=await state(),h=start.hub,a=h.axis_yaw;
    assert(Math.hypot(start.x-before.x,start.y-before.y)<.1,'Handoff moved the infantry');
    const gx=h.x-9*Math.cos(a),gy=h.y-9*Math.sin(a);
    console.log('4 ready',start.x,start.y,'target',gx,gy);
    await turnTo(Math.atan2(gy-start.y,gx-start.x));
    await snap('route');
    await hold(['w'],async()=>{
      const end=Date.now()+18000;
      while(Date.now()<end){
        const r=await state(),distance=Math.hypot(gx-r.x,gy-r.y);
        if(distance<1.05)return;
        const angle=Math.atan2(gy-r.y,gx-r.x)-r.yaw;
        const delta=Math.atan2(Math.sin(angle),Math.cos(angle));
        if(Math.abs(delta)>.035)await turnBy(delta);
        await page.waitForTimeout(105);
      }
      throw Error('Unable to reach the rune station');
    });
    await stage('rune',true);
    await page.waitForFunction(()=>{
      const r=window.soulMotion.frame.robots.find(r=>r.id==='red-4');
      return Math.hypot(r.vx,r.vy)<.07;
    },null,{timeout:5000});
    const parked=await state();
    console.log('parked',parked.x,parked.y,parked.yaw,parked.pitch);
    assert(Math.hypot(parked.x-gx,parked.y-gy)<.92,'Missed the 9 m firing station');
    const dx=h.x-h.face_offset_m*Math.cos(a)-parked.x,dy=h.y-h.face_offset_m*Math.sin(a)-parked.y;
    await turnTo(Math.atan2(dy,dx));
    const pitch=Math.atan2(h.z-parked.z-parked.muzzle,Math.hypot(dx,dy));
    for(let i=0;i<4;i++){
      const delta=pitch-(await state()).pitch;
      if(Math.abs(delta)<.02)break;
      await turnMouse(page,0,-delta);
      await page.waitForTimeout(320);
    }
    // Wait for the physical gimbal to settle before using the sight. A
    // burst of pointer events can span multiple engine snapshots.
    await page.waitForTimeout(450);
    for(let i=0;i<8;i++){
      const current=await state();
      const angle=Math.atan2(dy,dx)-current.yaw;
      const yaw=Math.atan2(Math.sin(angle),Math.cos(angle));
      const tilt=pitch-current.pitch;
      if(Math.abs(yaw)<.045&&Math.abs(tilt)<.045)break;
      const horizontal=Math.abs(yaw)>Math.abs(tilt);
      const k=horizontal?(yaw>0?'ArrowRight':'ArrowLeft'):(tilt>0?'ArrowUp':'ArrowDown');
      const ms=1000*Math.abs(horizontal?yaw/4.1:tilt/2.3);
      await hold([k],()=>page.waitForTimeout(Math.max(12,Math.round(ms))));
      await page.waitForTimeout(350);
    }
    const aimed=await state();
    const deltaYaw=Math.atan2(dy,dx)-aimed.yaw;
    assert(Math.abs(Math.atan2(Math.sin(deltaYaw),Math.cos(deltaYaw)))<.06,'Rune is not centred');
    assert(Math.abs(aimed.pitch-pitch)<.06,'Rotor outside the sight');
    assert.equal(aimed.ammo,start.ammo);
    await page.keyboard.press('q');
    await page.locator('.pilot-aim-mode.rune').waitFor({timeout:4000});
    await snap('aim');
    await hold(['f'],()=>page.waitForFunction(()=>window.soulMotion.frame.runes.red.status==='activating',null,{timeout:6000}));
    await page.mouse.down({button:'right'});
    try{
      await page.locator('.pilot-aim-mode.rune em').filter({hasText:'预测追踪中'}).waitFor({timeout:3500});
      await page.evaluate(()=>{
        function sample(){
          const f=window.soulMotion.frame;
          const e=f.events.find(e=>e.type==='rune_hit'&&e.robot==='red-4'&&e.valid);
          if(e)window.guideProof=e;
          else if(document.querySelector('.guide-live')?.dataset.scene==='rune')requestAnimationFrame(sample);
        }
        sample();
      });
      for(let n=0;n<5;n++){
        const before=await state();
        assert.equal(before.scene,'rune');
        assert.equal(before.hits,n);
        await page.waitForFunction(()=>window.soulMotion.frame.runes.red.targets.some(t=>t.lit),null,{timeout:3000});
        await page.locator('.pilot-aim-mode.rune em').filter({hasText:'预测追踪中'}).waitFor({timeout:3000});
        await page.mouse.down();await page.mouse.up();
        await page.waitForFunction(n=>window.soulMotion.frame.runes.red.hit_count>n,n,{timeout:3000});
        console.log('Valid lights',n+1);
        if(n===2)await snap('third');
      }
      await stage('climb',false);
    }finally{await page.mouse.up();await page.mouse.up({button:'right'});}
    const result=await state();
    assert.equal(result.scene,'climb');
    assert.equal(result.status,'active');
    assert.equal(result.hits,5);
    assert(result.ammo<aimed.ammo,'No shot fired');
    const contact=await page.evaluate(()=>window.guideProof);
    assert(contact?.valid||await live.locator('.guide-success').count());
    await snap('hit');
    await stage('climb',false);
    await live.locator('.guide-direction').waitFor();
    assert.deepEqual(errors,[]);
    console.log('RMUC rune PASS',contact?.ring??'valid','ring, rounds fired',aimed.ammo-result.ammo,'next climb');
    await snap('climb');
  }catch(e){
    console.error('RMUC rune failure',errors,await state().catch(()=>null),
      await live.locator('.guide-content,.guide-loading,.pilot-aim-mode,.bay-error').allInnerTexts());
    await snap('failure');throw e;
  }finally{await page.close();}
}

(async()=>{
  const browser=await chromium.launch({headless:true,executablePath,args:['--mute-audio','--enable-gpu']});
  try{await run(browser);}finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
