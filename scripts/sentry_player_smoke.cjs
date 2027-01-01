// Run only against an isolated loopback player server. Each run saves one short replay.
// node scripts/sentry_player_smoke.cjs <url> <browser executable> <sentry model>
const {chromium}=require('playwright');
const assert=require('node:assert/strict');
const [url,executablePath,modelId]=process.argv.slice(2);
assert.equal(new URL(url).hostname,'127.0.0.1');
const model=Number(modelId);
assert.ok(Number.isInteger(model));

(async()=>{
  const browser=await chromium.launch({headless:true,executablePath,args:['--mute-audio','--enable-gpu']});
  const page=await browser.newPage({viewport:{width:1366,height:768}});
  page.setDefaultTimeout(45000);
  let frame,me,input,started=false;
  const events=new Map(),errors=[];
  const wait=async(check,ms,label)=>{
    const end=Date.now()+ms;
    while(!check()){
      if(Date.now()>end)throw Error(label+' at tick '+frame?.tick);
      await page.waitForTimeout(25);
    }
  };
  const received=type=>[...events.values()].filter(e=>e.type===type);
  const press=name=>page.getByRole('button',{name}).first().click();
  async function approachFortress(){
    // TDT reaches its 5 degree elevation stop on level ground. Drive to the
    // near slope in the player map with WASD before acquiring pointer lock.
    await page.keyboard.down('w');
    await wait(()=>me.x>4.22,5000,'fortress approach');
    await page.keyboard.up('w');
    await page.waitForTimeout(900);
    for(let i=0;i<15;i++){
      const dx=5.88-me.x,dy=7.01-me.y;
      const distance=Math.hypot(dx,dy);
      if(distance<.045)break;
      const angle=Math.atan2(dy,dx)-input.aim;
      const x=Math.round(Math.cos(angle)),y=Math.round(Math.sin(angle));
      const keys=[...(x?[x>0?'w':'s']:[]),...(y?[y>0?'d':'a']:[])];
      for(const key of keys)await page.keyboard.down(key);
      await page.waitForTimeout(Math.min(350,Math.max(90,Math.sqrt(distance/3.8)*760)));
      for(const key of keys)await page.keyboard.up(key);
      await page.waitForTimeout(770);
    }
    console.log('fortress',me.x,me.y,me.z);
    assert.equal(me.transform_progress,0);
    await page.keyboard.press('ArrowUp',{delay:170});
  }
  async function finish(){
    await page.keyboard.press('p');
    await press('退出驾驶');
    await press('确认结束比赛');
    await page.waitForSelector('.drive-recap');
  }
  page.on('pageerror',e=>errors.push(e.message));
  page.on('websocket',socket=>{
    if(socket.url().endsWith('/api/drive/ws'))socket.on('framereceived',({payload})=>{
      const msg=JSON.parse(payload);
      if(msg.type!=='snapshot'||!msg.state.frame)return;
      frame=msg.state.frame;
      me=frame.robots.find(r=>r.id==='red-7');
      for(const event of frame.events)if(event.robot==='red-7')events.set(event.id,event);
    });
    if(socket.url().endsWith('/api/drive/input'))socket.on('framesent',({payload})=>{
      input=JSON.parse(payload).action;
    });
  });
  try{
    await page.goto(url,{waitUntil:'domcontentloaded'});
    await page.waitForSelector('.bay-modes');
    await press('跳过教程');
    await page.locator('.bay-loading').waitFor({state:'hidden'});
    // Keep the opposing seat idle so neither bot can hit the rune or move the player.
    await page.evaluate(model=>{
      const plan=JSON.parse(localStorage.getItem('soul.player.plan.v3'));
      plan.team='red';
      for(const side of ['red','blue']){
        const squad=plan.squads['2027'][side];
        squad.seat=squad.focus=7;
        squad.lineup[7]=model;
        for(const k of Object.keys(squad.modes))squad.modes[k]=k==='7'?'idle':'off';
      }
      localStorage.setItem('soul.player.plan.v3',JSON.stringify(plan));
    },model);
    await page.reload();
    await page.waitForSelector('.bay-modes');
    await page.locator('.bay-loading').waitFor({state:'hidden'});
    await press('开始游戏');
    await press('RMUC · 5V5');
    await page.locator('[data-team="red"] [data-slot="7"]').click();
    await press('操作说明');
    await page.getByText('装甲板 / 能量机关自瞄').first().waitFor();
    await page.keyboard.press('Escape');
    const start=page.waitForResponse(r=>r.url().endsWith('/api/drive/start'));
    await press('开始比赛');
    const response=await start;
    assert.equal(response.status(),200,await response.text());
    const {match_id}=await response.json();
    await press('跳过展示');
    await page.waitForSelector('.drive-inspection');
    await press('进入倒计时');
    await wait(()=>frame?.tick>=10,45000,'match start');
    started=true;
    assert.equal(me.model_slot,model);
    if(model===2774)await approachFortress();
    await page.mouse.click(683,384);
    await page.waitForFunction(()=>!!document.pointerLockElement);
    const hud=page.locator('.pilot-aim-mode');
    assert.equal(await hud.getAttribute('aria-label'),'装甲板自瞄');
    assert.ok(await hud.locator('svg').isVisible());
    await page.keyboard.down('q');
    await page.keyboard.down('q'); // OS repeat must not toggle the mode twice.
    await page.keyboard.up('q');
    await page.locator('.pilot-aim-mode.rune').waitFor({timeout:3000});
    assert.equal(await hud.getAttribute('aria-label'),'能量机关自瞄');
    await page.keyboard.down('f');
    await wait(()=>frame.runes.red.status==='activating',6000,'F');
    await page.keyboard.up('f');
    await page.mouse.down({button:'right'});
    await wait(()=>input?.rune_target,4000,'right button tracking');
    const {arm}=input.rune_target,ammo=me.ammo;
    await page.waitForTimeout(model===2774?360:600);
    assert.equal(me.ammo,ammo);
    await page.mouse.down();
    await page.waitForTimeout(90);
    await page.mouse.up();
    await wait(()=>received('rune_hit').some(e=>e.arm===arm&&e.valid),3000,'valid hit');
    await page.keyboard.press('q');
    await wait(()=>!input.rune_target,2000,'release target');
    await page.mouse.up({button:'right'});
    await page.waitForTimeout(400);
    assert.equal(await hud.getAttribute('aria-label'),'装甲板自瞄');
    assert.ok(await hud.locator('svg').isVisible());
    assert.equal(me.ammo,ammo-1);
    assert.equal(received('shot').length,1);
    if(model===2771){
      // From red 7 spawn, turn the locked mouse toward the south stair.
      // Recheck the transmitted heading after each move. Under load Edge can
      // coalesce mouse samples and the pilot rejects oversized cursor jumps.
      let mouseX=683;
      for(let turn=0;turn<6;turn++){
        const delta=-Math.PI/2-input.aim;
        const angle=Math.atan2(Math.sin(delta),Math.cos(delta));
        if(Math.abs(angle)<.01)break;
        const dx=Math.round(angle/(.0042*64/80));
        mouseX+=dx;
        await page.mouse.move(mouseX,384,{steps:Math.ceil(Math.abs(dx)/40)});
        await page.waitForTimeout(550);
      }
      await wait(()=>Math.abs(me.heading+Math.PI/2)<.04,3500,'align chassis');
      await page.keyboard.down('w');
      await wait(()=>me.y<5.18,4500,'approach');
      await page.waitForTimeout(350);
      const z=me.z;
      assert.equal(received('step_climb').length,0);
      await page.keyboard.down('x');
      await wait(()=>input.climb===1,1200,'X input');
      await wait(()=>received('step_climb').length===1,2500,'climb');
      await page.keyboard.up('x');
      await page.keyboard.up('w');
      await page.waitForTimeout(1800);
      assert.ok(me.y<4.85&&me.z>z+.10&&me.grounded,'settled on first tread');
      assert.equal(input.climb,undefined);
      console.log('step',z,me.z,me.y);
    }
    await finish();
    started=false;
    assert.deepEqual(errors,[]);
    console.log('PASS',match_id,model,received('rune_hit'));
  }catch(error){
    if(started)await finish().catch(console.error);
    throw error;
  }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
