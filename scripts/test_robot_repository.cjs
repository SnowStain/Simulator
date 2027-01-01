const assert=require('node:assert/strict');
const {spawn}=require('node:child_process');
const {chromium}=require('playwright');
const robots=require('../config/robot_repository.json');
const dir=require('./test_directory.cjs')('robot-repository-');
const player=spawn('player/target/release/artinx-player.exe',['--no-open','--port','0'],{
  windowsHide:true,env:{...process.env,RMUC_USER_DATA:dir},stdio:['ignore','pipe','inherit']
});
(async()=>{
 const url=await new Promise((res,rej)=>{
   player.once('exit',code=>rej(Error('Player exit '+code)));
   player.stdout.once('data',b=>res(String(b).trim().split(' ').pop()));
 });
 console.log(url);
 const browser=await chromium.launch({channel:'msedge',headless:true,args:['--mute-audio','--enable-gpu']});
 try{
  const page=await browser.newPage({viewport:{width:1440,height:900}});
  page.setDefaultTimeout(30000);
  page.on('pageerror',err=>console.error(err.message));
  page.on('requestfailed',req=>{if(req.url().includes('github'))console.log(req.failure()?.errorText,req.url())});
  page.on('response',res=>{if(res.url().includes('github'))console.log(res.status(),res.url())});
  await page.addInitScript(()=>localStorage.setItem('soul.player.guide.v1','done'));
  const b=name=>page.getByRole('button',{name,exact:true});
  const branches=page.getByLabel('原装分支');
  await page.goto(url,{waitUntil:'domcontentloaded'});
  await b('导入机体').waitFor();
  await page.locator('.soul-arrival').waitFor({state:'hidden'});
  async function open(branch){
   await b('导入机体').click();
   await page.locator('.rig-repository summary').click();
   assert.deepEqual(await branches.locator('option').evaluateAll(nodes=>nodes.map(o=>o.value)),robots.map(r=>r.branch));
   await branches.selectOption(branch);
  }
  async function check(selector){
    await page.locator(selector+',.rig-bay [role=alert]').first().waitFor({timeout:75000});
    const error=await page.locator('.rig-bay [role=alert]').allTextContents();
    if(error.length)throw Error(error.join(', '));
  }
  // Exercise a community ZIP without publishing a test submission.
  const fs=require('node:fs'),crypto=require('node:crypto');
  const zip=require('fflate').zipSync({'demo.urdf':fs.readFileSync('docs/private-demo.urdf')});
  const sha256=crypto.createHash('sha256').update(zip).digest('hex');
  const sample='https://raw.githubusercontent.com/SnowStain/ARTINX-Soul-Robots/community/1/';
  let valid=false;
  await page.route(sample+'robot.json',r=>r.fulfill({json:{version:1,files:[{file:'robot.zip',size:zip.length,sha256:valid?sha256:'0'.repeat(64)}]}}));
  await page.route(sample+'robot.zip',r=>r.fulfill({body:Buffer.from(zip)}));
  await open('2774');
  await page.getByPlaceholder('填写投稿编号').fill('1');
  await b('导入社区机体').click();
  await page.locator('.rig-repository [role=alert]').filter({hasText:'文件校验失败'}).waitFor();
  assert.equal(await page.locator('.rig-preview canvas').count(),0);
  valid=true;
  await b('导入社区机体').click();
  await check('.rig-preview canvas');
  assert.equal(await page.getByLabel('机体名称').inputValue(),'ARTINX Demo');
  await b('返回首页').click();
  console.log('simulated community ZIP and digest rejection OK');
  await open('taurus-national');
  await b('导入原装配置').click();
  await check('.atlas');
  assert.equal(await page.locator('.alliance-picker [aria-pressed=true]').textContent(),'国赛');
  console.log('version-specific gallery selection OK');
  await b('返回首页').click();
  await open('2774');
  await b('ARTINX-2774-V.soulrig').click();
  await check('.rig-preview canvas');
  assert.equal(await page.getByLabel('基础机型').inputValue(),'2774');
  assert.equal(await page.locator('.rig-motions select').first().inputValue(),'KeyV');
  await b('保存到车库').click();
  await check('.atlas');
  const downloaded=page.waitForEvent('download');
  await b('导出 .soulrig').click();
  const saved=JSON.parse(fs.readFileSync(await (await downloaded).path()));
  assert.equal(saved.baseModel,2774);
  assert.equal(saved.motions[0].key,'KeyV');
  await b('试驾').click();
  await page.waitForFunction(()=>window.soulDiagnostics?.()?.tick>2,null,{timeout:60000});
  assert.equal(await page.evaluate(()=>window.soulDiagnostics().robots),2);
  await page.keyboard.press('v');
  await page.waitForFunction(()=>window.soulDiagnostics().transformProgress>.999,null,{timeout:18000});
  await b('结束试驾 · 返回车库').click();
  await b('试驾').waitFor();
  await b('返回首页').click();
  await b('开始游戏').click();
  await page.getByRole('dialog',{name:'选择比赛模式'}).waitFor();
  await page.keyboard.press('Enter');
  await page.locator('[data-team="red"] [data-slot="7"]').click();
  await page.locator('.bay-models [data-private]').click();
  await page.locator('.bay-models [data-private][aria-pressed=true]').waitFor();
  await page.locator('.bay-models [data-model="2774"]').click();
  assert.equal(await page.locator('.bay-models [data-private][aria-pressed=true]').count(),0);
  console.log('download, private save, TDT trial, V, exit, equip and restore OK');
 }finally{await browser.close()}
})().catch(e=>{console.error(e);process.exitCode=1}).finally(()=>player.kill());
