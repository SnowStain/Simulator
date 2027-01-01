// Exercise both offline tutorials on an isolated loopback player. Never start
// a regular match or store any rounds in the user's history.
const {chromium}=require('playwright');
const assert=require('node:assert/strict');
const path=require('node:path');
const [url,executablePath,out]=process.argv.slice(2);

async function cockpit(game,league,mobile){
  const viewport=game.locator('#viewport');
  await viewport.locator('.pilot-vitals').waitFor();
  await viewport.locator('.pilot-ammo').waitFor();
  await viewport.locator(league?'.league-strip':'.bc-top').waitFor();
  assert.equal(await game.locator('.guide-choice,.guide-hold,.guide-demo,.guide-touch,.guide-look').count(),0);
  if(mobile){
    await viewport.locator('.touch-drive .touch-stick').waitFor();
    await viewport.locator('.touch-drive .touch-shoot').waitFor();
    assert.equal(await viewport.locator('.touch-stick').count(),1);
    assert.equal(await game.evaluate(()=>!!document.pointerLockElement),false);
  }else assert.equal(await viewport.locator('.touch-drive').count(),0);
}

async function buyRounds(page,game,mobile,snap){
  const buy=game.locator('.pilot-store[data-supply="local"]');
  if(mobile)await game.locator('.touch-supply').getByRole('button',{name:'购弹',exact:true}).tap();
  else await page.keyboard.press('o');
  await buy.waitFor({timeout:7000});
  await game.waitForFunction(()=>!document.pointerLockElement);
  const plus=buy.getByRole('button',{name:'+50',exact:true});
  const confirm=buy.locator('.pilot-ammo-confirm');
  assert.equal(await confirm.isDisabled(),true);
  if(mobile)await plus.tap();else await plus.click();
  assert.match(await confirm.innerText(),/确认购买 50 发/);
  await snap('supply');
  if(mobile)await confirm.tap();else await confirm.click();
  await buy.waitFor({state:'hidden'});
  await game.waitForFunction(()=>window.soulMotion.frame.robots.find(r=>r.id==='red-3').ammo===50,null,{timeout:8000});
  await game.locator('.guide-direction').waitFor();
}

const cursors=new WeakMap();
async function capturePointer(page){
  const {width,height}=page.viewportSize();
  if(!await page.evaluate(()=>!!document.pointerLockElement)){
    await page.mouse.click(width/2,height/2);
    cursors.set(page,{x:width/2,y:height/2});
  }
  await page.waitForFunction(()=>document.pointerLockElement?.id==='viewport',null,{timeout:4500});
}

async function turnMouse(page,angle,down=0){
  // Use the standard driver's default sensitivity and 64° first-person lens.
  // Keep individual samples small enough for pointer discontinuity rejection.
  const delta=Math.round(angle/(.0042*64/80));
  const rise=Math.round(down/(.0032*64/80));
  const {width,height}=page.viewportSize();
  const from=cursors.get(page)??{x:width/2,y:height/2};
  const x=from.x+delta,y=from.y+rise;
  await page.mouse.move(x,y,{steps:Math.ceil(Math.max(Math.abs(delta),Math.abs(rise))/38)||1});
  cursors.set(page,{x,y});
}

async function aimAtInfantry(page,slot){
  await capturePointer(page);
  // Face the visible robot with the locked mouse. The live cockpit must
  // acquire the armor plate itself before we can pull the trigger.
  for(let i=0;i<6;i++){
    const [angle,down]=await page.evaluate(slot=>{
      const target=document.querySelector('.guide-target:not([hidden])');
      if(target){
        const box=target.getBoundingClientRect(),focal=innerHeight/(2*Math.tan(32*Math.PI/180));
        return [Math.atan2(box.x+box.width/2-innerWidth/2,focal),Math.atan2(box.y+box.height/2-innerHeight/2,focal)];
      }
      const robots=window.soulMotion.frame.robots;
      const r=robots.find(r=>r.id==='red-'+slot),enemy=robots.find(r=>r.id==='blue-3');
      const delta=Math.atan2(enemy.y-r.y,enemy.x-r.x)-r.aim;
      return [Math.atan2(Math.sin(delta),Math.cos(delta)),0];
    },slot);
    if(Math.hypot(angle,down)<.05)break;
    await turnMouse(page,angle,down);
    await page.waitForTimeout(420);
  }
  await page.mouse.down({button:'right'});
  await page.locator('.pilot-lock').filter({hasText:'蓝方 3 号'}).waitFor({timeout:6000});
}

// The real cockpit continues braking when the next goal appears. Bound
// motion by the speed at the previous tick and elapsed simulation time.
const infantryPose=game=>game.evaluate(()=>{
  const f=window.soulMotion.frame,r=f.robots.find(r=>r.id==='red-3');
  return {time:f.time,x:r.x,y:r.y,speed:Math.hypot(r.vx,r.vy),dt:f.dt};
});
function assertContinuous(before,after){
  const distance=Math.hypot(after.x-before.x,after.y-before.y);
  const coast=before.speed*(Math.max(0,after.time-before.time)+before.dt);
  assert.ok(distance<=Math.min(.6,.08+coast),JSON.stringify({distance,coast,before,after}));
}
module.exports={cockpit,buyRounds,capturePointer,turnMouse,aimAtInfantry,infantryPose,assertContinuous};

async function check(browser,mobile){
  const viewport=mobile?{width:844,height:390}:{width:1440,height:900};
  const page=await browser.newPage({viewport,hasTouch:mobile,isMobile:mobile,reducedMotion:mobile?'reduce':'no-preference'});
  page.setDefaultTimeout(90000);
  const errors=[];
  page.on('pageerror',err=>{errors.push(err.message);console.error(err.message);});
  page.on('request',r=>{
    if(r.url().includes('/assets/audio/nan-guide/'))errors.push('unexpected tutorial voice');
  });
  page.on('request',r=>{if(r.url().endsWith('/api/drive/start'))errors.push('unexpected match');});
  try{
  await page.goto(url);
  const frame=mobile?await (await page.locator('#soul-landscape').elementHandle()).contentFrame():page;
  const guide=frame.getByRole('dialog',{name:'新手教程'});
  const use=async name=>{
    const el=(name==='新手教程'?frame:guide).getByRole('button',{name,exact:typeof name==='string'});
    if(mobile)await el.tap();else await el.click();
  };
  const snap=async label=>{
    if(out)await page.screenshot({path:path.join(out,(mobile?'touch-':'desktop-')+label+'.png')});
  };
  const cue=async name=>{
    await frame.waitForFunction(expected=>window.soulDiagnostics().audio.cue===expected,name,{timeout:12000});
    const audio=await frame.evaluate(()=>window.soulDiagnostics().audio);
    assert.equal(audio.error,null);
    if(name==='guide')assert.equal(audio.file,'/assets/audio/guideMusic.mp3');
  };
  await guide.waitFor();
  assert.equal(await guide.getByLabel('重听提示').count(),0);
  await guide.locator('img').evaluate(img=>img.decode());
  assert.match(await guide.innerText(),/南方科技大学ARTINX战队队娘，简称小南娘QwQ/);
  assert.equal(await guide.locator('.guide-live,.brief-uc,.brief-ul').count(),0);
  await page.waitForTimeout(850);
  await snap('welcome');
  await cue('guide');
  await use('关闭游戏声音');
  await cue(null);
  await use('开启游戏声音');
  await cue('guide');
  if(mobile)assert.match(await guide.locator('img').getAttribute('src'),/still/);
  if(mobile)await use('跳过教程');else await page.keyboard.press('Escape');
  await guide.waitFor({state:'hidden'});
  await cue('home');
  await use('新手教程');
  await use('跳过教程');
  await page.reload();
  const game=mobile?await (await page.locator('#soul-landscape').elementHandle()).contentFrame():page;
  await game.getByRole('button',{name:'开始游戏',exact:true}).waitFor();
  assert.equal(await game.locator('.pilot-guide').count(),0);
  await snap('home');
  const press=async name=>{
    const el=game.getByRole('button',{name,exact:typeof name==='string'});
    if(mobile)await el.tap();else await el.click();
  };
  await press('新手教程');
  for(const pageName of ['intro','simulator','match','field','victory']){
    const briefing=game.locator('.guide-briefing[data-page="'+pageName+'"]');
    await briefing.waitFor();
    assert.equal(await briefing.locator('.brief-uc,.brief-ul,.guide-live').count(),0);
    if(out){await page.waitForTimeout(360);await snap(pageName);}
    await briefing.locator('.brief-next').click();
  }
  await game.locator('.brief-choice').waitFor();
  await page.waitForTimeout(360);await snap('choice');
  await game.locator(mobile?'.brief-ul':'.brief-uc').click();
  await game.waitForFunction(map=>window.soulMotion?.mode==='fpv'&&window.soulMotion?.frame?.court.name===map,mobile?'rmul2027':'rmuc2027');
  const live=game.locator('.guide-live');
  await live.locator('.guide-content').waitFor();
  await cockpit(game,mobile,mobile);
  if(!mobile){
    await page.keyboard.press('p');
    const full=game.locator('.seat-settings button.seat-row').filter({hasText:'全屏'});
    await full.click();
    await game.waitForFunction(()=>document.fullscreenElement?.matches('.pilot-guide .guide-screen'),null,{timeout:5000});
    // The modal still accepts clicks when a fullscreen backdrop hides the entire game.
    const shot=await page.screenshot();
    const contrast=await game.evaluate(async data=>{
      const image=new Image();
      image.src='data:image/png;base64,'+data;
      await image.decode();
      const ctx=new OffscreenCanvas(96,54).getContext('2d');
      ctx.drawImage(image,0,0,96,54);
      const green=ctx.getImageData(0,0,96,54).data.filter((_,i)=>i%4===1);
      return Math.max(...green)-Math.min(...green);
    },shot.toString('base64'));
    assert.ok(contrast>40,'Fullscreen tutorial rendered a blank frame');
    await snap('fullscreen');
    await full.click();
    await game.waitForFunction(()=>!document.fullscreenElement,null,{timeout:5000});
    await page.keyboard.press('p');
    await live.locator('.guide-content').waitFor();
  }
  const at=async (scene,arrived)=>game.locator('.guide-live[data-scene="'+scene+'"]'+
    (arrived==null?'':'[data-arrived="'+arrived+'"]')).waitFor({state:'attached',timeout:18000});
  const pos=()=>infantryPose(game);
  await at('drive',false);
  assert.equal(await live.getByLabel('重听提示').count(),0);
  assert.doesNotMatch(await live.locator('.guide-content').innerText(),/按住超电出发|演示这一步|下一步|RMUC|RMUL/);
  const origin=await pos();
  await snap('drive');
  await buyRounds(page,game,mobile,snap);
  if(!mobile)await capturePointer(page);
  await page.waitForTimeout(450);
  await snap('road');
  const stationary=await pos();
  assert.ok(Math.hypot(stationary.x-origin.x,stationary.y-origin.y)<.16);
  if(mobile){
    await game.locator('.touch-boost').tap();
    const stick=await game.locator('.touch-stick').boundingBox();
    const session=await page.context().newCDPSession(page);
    const pad=async (type,x)=>session.send('Input.dispatchTouchEvent',{type,touchPoints:type==='touchEnd'?[]:
      [{x:stick.x+stick.width*x,y:stick.y+stick.height/2,id:1}]});
    await pad('touchStart',.5);await pad('touchMove',.9);
    await at('spin');
    await pad('touchEnd',0);
  }else{
    await page.keyboard.down('c');await page.keyboard.down('w');
    await at('spin');
    await page.keyboard.up('c');await page.keyboard.up('w');
  }
  const after=await pos();
  assert.ok(Math.hypot(after.x-origin.x,after.y-origin.y)>.4);
  await live.locator('.guide-success').waitFor({timeout:3500});
  assert.equal(await game.locator('.pilot-panel').count(),0);
  if(!mobile)assert.equal(await game.evaluate(()=>document.pointerLockElement?.id),'viewport');
  await game.waitForFunction(t=>window.soulMotion.frame.time>t,after.time,{timeout:1200});
  assertContinuous(after,await pos());
  assert.ok(await game.evaluate(()=>Number.isFinite(window.soulMotion.pace)&&window.soulMotion.pace>0));
  await snap('spin');
  if(!mobile){
    if(await live.getAttribute('data-arrived')==='false'){
      await page.keyboard.down('Shift');
      await page.waitForTimeout(450);await page.keyboard.up('Shift');
      assert.equal(await live.getAttribute('data-complete'),'false');
      await page.keyboard.down('w');await at('spin',true);await page.keyboard.up('w');
    }
    await page.keyboard.down('Shift');await at('duel');await page.keyboard.up('Shift');
    assert.equal(await game.evaluate(()=>document.pointerLockElement?.id),'viewport');
    await page.keyboard.down('w');await at('duel',true);await page.keyboard.up('w');
    await aimAtInfantry(page,3);await page.waitForTimeout(400);
    await snap('duel');await page.mouse.down();
    await live.locator('.guide-trace').waitFor({timeout:12000});
    await page.waitForTimeout(450);await snap('flight-duel');
    await page.mouse.up();await page.mouse.up({button:'right'});
    await at('transfer');
    await live.locator('.guide-crossing').waitFor({timeout:3000});
    await snap('transfer');
    await at('rune');
    assert.equal(await live.locator('.guide-replay').count(),0);
    await live.locator('.guide-success').waitFor({timeout:3000});
    await snap('hit');
    await snap('rune');
  }
  if(!mobile&&await page.evaluate(()=>!!document.pointerLockElement)){
    await page.keyboard.press('p');
    await page.waitForFunction(()=>!document.pointerLockElement,null,{timeout:5000});
  }
  await press('跳过教程');
  await game.getByRole('button',{name:'开始游戏',exact:true}).waitFor();
  await page.reload();
  const home=mobile?await (await page.locator('#soul-landscape').elementHandle()).contentFrame():page;
  await home.getByRole('button',{name:'开始游戏',exact:true}).waitFor();
  assert.equal(await home.locator('.pilot-guide').count(),0);
  assert.deepEqual(errors,[]);
  }catch(err){console.error(errors);if(out)await page.screenshot({path:path.join(out,'failed.png')});throw err;}
  await page.close();
}
if(require.main===module)(async()=>{
  assert.equal(new URL(url).hostname,'127.0.0.1');
  const browser=await chromium.launch({headless:true,executablePath,args:['--mute-audio','--enable-gpu']});
  try{if(process.argv[5]!=='touch')await check(browser,false);if(process.argv[5]!=='desktop')await check(browser,true);}
  finally{await browser.close();}
})();
