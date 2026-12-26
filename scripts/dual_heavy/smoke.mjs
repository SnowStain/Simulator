// Use a separate loopback test server with a disposable replay directory.
import {chromium} from 'playwright';
import {strict as assert} from 'node:assert';
import {fileURLToPath} from 'node:url';
const url=process.argv[2];
assert.equal(new URL(url).hostname,'127.0.0.1');
const browser=await chromium.launch({channel:'msedge',headless:true,args:['--mute-audio','--enable-gpu']});
const page=await browser.newPage({viewport:{width:1440,height:900}});
page.setDefaultTimeout(60000);
const errors=[];
const optionalAudio=new Set(['pick','match'].flatMap(cue=>['m4a','mp3'].map(ext=>new URL('/assets/audio/'+cue+'-custom.'+ext,url).href)));
const missingAudio=new Set();
page.on('response',r=>{
  if(r.status()===404&&optionalAudio.has(r.url()))missingAudio.add(r.url());
  else if(r.status()>=400)errors.push(r.status()+' '+r.url());
});
page.on('pageerror',e=>{console.log(e.message);errors.push(e.message)});
page.on('console',m=>{
  if(m.type()!=='error'||(missingAudio.has(m.location().url)&&m.text().includes('404')))return;
  console.log(m.text().slice(0,480));errors.push(m.text());
});
const snap=async name=>{await page.screenshot({path:fileURLToPath(new URL('../../build/dual-heavy/'+name+'.png',import.meta.url))});console.log(name)};
const click=name=>{console.log('click',name);return page.getByRole('button',{name}).first().click()};
let first,latest;
page.on('websocket',s=>s.on('framereceived',({payload})=>{
  const packet=JSON.parse(payload);
  if(packet.type!=='snapshot')return;
  const heavy=packet.state.frame.robots.find(r=>r.id==='red-1');
  if(heavy){first??=heavy;latest=heavy;}
}));
try{
  await page.goto(url);
  await page.waitForSelector('.bay-modes');
  await click('单人游戏');
  await page.locator('[data-slot="1"]').click();
  await click('编辑阵容与外观');
  await page.locator('[data-slot="1"]').click();
  await page.locator('[data-model="2712"]').click();
  await page.locator('.bay-loading').waitFor({state:'hidden'});
  await page.waitForTimeout(3400);
  await snap('garage');
  assert.equal(await page.locator('.hangar-preview-failure').count(),0);
  await click('蓝方 · 对手');
  await page.locator('[data-slot="1"]').click();
  await page.locator('[data-model="2712"]').click();
  await page.waitForTimeout(3700);
  await snap('garage-blue');
  await click('完成编成');
  await page.reload();await page.locator('[data-slot="1"]').waitFor();
  assert.match(await page.locator('[data-slot="1"]').innerText(),/华农26双臂魔改/);
  await page.locator('[data-slot="1"]').click();
  await page.waitForTimeout(1800);
  await snap('ready-dual');
  if(!process.argv.includes('--garage')){
    const start=page.waitForResponse(r=>r.url().endsWith('/api/drive/start'));
    await click('开始比赛');
    const res=await start;
    assert.equal(res.status(),200,(await res.text()).slice(0,170));
    const request=res.request().postDataJSON();
    assert.equal(request.red_skins['2712'],'heavy-dual');assert.equal(request.blue_skins['2712'],'heavy-dual');
    assert.equal(request.slot,1);
    await click('跳过展示');
    await page.waitForSelector('.drive-inspection');
    await click('进入倒计时');
    await page.waitForFunction(()=>window.arenaDiagnostics?.().tick>=10);
    await page.keyboard.down('w');await page.waitForTimeout(1600);await page.keyboard.up('w');
    await page.waitForFunction(()=>window.arenaDiagnostics?.().tick>=55);
    await snap('driving');
    assert.equal(latest.model_slot,2712);assert.equal(latest.arm_count,2);
    const distance=Math.hypot(first.x-latest.x,first.y-latest.y);
    console.log('distance',distance);assert.ok(distance>0);
    await page.keyboard.press('p');
    await page.waitForFunction(()=>window.arenaDiagnostics?.().paused);
    await click('观战模式');await click('跟随');await page.waitForTimeout(1600);await snap('follow');
    await click('P 返回驾驶');
    if(!await page.getByRole('button',{name:'退出驾驶'}).isVisible())await page.keyboard.press('p');
    await click('退出驾驶');await click('确认结束比赛');await page.waitForSelector('.drive-recap');
  }
  assert.deepEqual(errors,[]);
} catch(e){
  await snap('smoke-debug');throw e;
} finally {await browser.close()}
