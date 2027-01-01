// node scripts/drive_fps.cjs <browser executable> [balanced|performance|high] [seconds] [width height] [manual|assist]
// Use a production build, an isolated match and the browser's normal refresh limit.
const assert=require('node:assert/strict');
const {spawn}=require('node:child_process');
const path=require('node:path');
const {chromium}=require('playwright');
const [executablePath,quality='balanced',duration='60',width='2560',height='1440',aim='manual']=process.argv.slice(2);
assert.ok(['manual','assist'].includes(aim));
assert.ok(executablePath&&['balanced','performance','high'].includes(quality));
assert.ok(Number.isInteger(+duration)&&+duration>=10);
assert.ok([+width,+height].every(n=>Number.isInteger(n)&&n>0));

function summary(times,start,end){
  const elapsed=end-start;
  const fiveSecondFps=Array(Math.floor(elapsed/5000)).fill(0);
  const gaps=times.map((t,i)=>{
    const window=Math.floor((t-start)/5000);
    if(window<fiveSecondFps.length)fiveSecondFps[window]++;
    return t-(times[i-1]??start);
  });
  // Include a stall after the last completed draw, even at the end of the run.
  gaps.push(end-(times.at(-1)??start));
  const sorted=gaps.sort((a,b)=>a-b);
  const percentile=p=>+sorted[Math.ceil(p*sorted.length)-1].toFixed(2);
  return {frames:times.length,seconds:+(elapsed/1000).toFixed(3),fps:+(1000*times.length/elapsed).toFixed(1),
    fiveSecondFps:fiveSecondFps.map(n=>n/5),
    medianMs:percentile(.5),p95Ms:percentile(.95),p99Ms:percentile(.99),maxMs:percentile(1),
    over20ms:gaps.filter(t=>t>20).length};
}
async function test(){
  const cwd=require('./test_directory.cjs')('test-drive-fps-');
  const exe=path.resolve('player/target/release',process.platform==='win32'?'artinx-player.exe':'artinx-player');
  const child=spawn(exe,['--dist',path.resolve('frontend/dist'),'--port','0'],{
    cwd,env:{...process.env,RMUC_USER_DATA:cwd},windowsHide:true,stdio:['ignore','pipe','inherit']});
  let browser;
  try{
    const url=await new Promise((resolve,reject)=>{
      child.once('error',reject);
      child.once('exit',code=>reject(Error('player exit '+code)));
      child.stdout.once('data',data=>resolve(String(data).trim().split(' ').pop()));
    });
    assert.equal(new URL(url).hostname,'127.0.0.1');
    browser=await chromium.launch({executablePath,headless:true,args:['--mute-audio','--enable-gpu']});
    const viewport={width:+width,height:+height},page=await browser.newPage({viewport});
    const errors=[],workers=[];
    page.on('worker',worker=>workers.push(new URL(worker.url()).pathname.split('/').pop()));
    page.on('pageerror',e=>errors.push(e.message));
    page.setDefaultTimeout(150000);
    await page.addInitScript(quality=>localStorage.setItem('soul.player.options.v1',JSON.stringify({quality})),quality);
    await page.goto(url);
    const press=name=>page.getByRole('button',{name}).first().click();
    await page.waitForSelector('.bay-modes');
    await press('跳过教程');
    await page.locator('.bay-loading').waitFor({state:'hidden'});
    await press('开始游戏');
    await press('RMUC · 5V5');
    await page.locator('[data-team="red"] [data-slot="4"]').click();
    await press('开始比赛');
    await press('跳过展示');
    await press('进入倒计时');
    await page.waitForFunction(()=>window.soulDiagnostics?.().tick>=1&&window.soulDebug?.gl);
    const opened=await page.evaluate(()=>{
      const samples=[],phases=[],{gl,camera,scene}=window.soulDebug,render=gl.render;
      // Only count submissions of the main view. A HUD refresh or second
      // draw for motion blur should never improve the reported rate.
      gl.render=function(s,c){
        const main=s===scene&&c===camera&&!this.getRenderTarget();
        const result=render.apply(this,arguments);
        if(main){
          const now=performance.now(),frame=window.soulMotion?.frame;
          const darts=frame?.darts;
          if(darts){
            const last=phases.at(-1),flights=darts.red.flights.length+darts.blue.flights.length;
            if(last?.red!==darts.red.phase||last.blue!==darts.blue.phase||last.flights!==flights){
              phases.push({at:samples.length,time:frame.time,red:darts.red.phase,blue:darts.blue.phase,flights});
            }
          }
          samples.push(now);
        }
        return result;
      };
      window.driveSamples=samples;
      window.drivePhases=phases;
      return performance.now();
    });
    await page.waitForFunction(()=>window.soulDiagnostics().tick>=24);
    await page.keyboard.press('o');
    await page.locator('.pilot-ammo-stepper button:enabled').last().click();
    await page.locator('.pilot-ammo-confirm').click();
    await page.waitForFunction(()=>soulMotion.frame.robots.find(r=>r.id==='red-4').ammo>0);
    await page.mouse.click(viewport.width/2,viewport.height/2);
    await page.waitForFunction(()=>!!document.pointerLockElement);
    const start=await page.evaluate(()=>({ammo:soulMotion.frame.robots.find(r=>r.id==='red-4').ammo,
      robots:soulDiagnostics().robots,tick:soulDiagnostics().tick,at:driveSamples.length,
      time:soulMotion.frame.time,wall:performance.now()}));
    assert.equal(start.robots,10);
    // Sample both runs at the same cadence. Holding the button alone
    // doesn't tell us how often a target actually entered the camera.
    await page.evaluate(()=>{
      window.driveLocks={samples:0,locked:0};
      window.drivePoll=setInterval(()=>{
        driveLocks.samples++;
        if(document.querySelector('.pilot-lock span')?.textContent)driveLocks.locked++;
      },100);
    });
    if(aim==='assist')await page.mouse.down({button:'right'});
    await page.keyboard.down('w');
    for(let i=0;i<+duration;i++){
      if(i===3)await page.keyboard.up('w');
      if(i%6===1){await page.keyboard.down('ArrowRight');await page.mouse.down();}
      if(i%6===2){await page.keyboard.up('ArrowRight');await page.mouse.up();}
      if(i%6===4)await page.keyboard.down('ArrowLeft');
      if(i%6===5)await page.keyboard.up('ArrowLeft');
      await page.waitForTimeout(1000);
    }
    const {samples,phases,shot,tick,dpr,time,wall,fieldWorker,spriteWorker}=await page.evaluate(()=>({samples:driveSamples,phases:drivePhases,
      shot:soulMotion.frame.robots.find(r=>r.id==='red-4').last_shot_time,
      fieldWorker:window.soulRender?.fieldWorker,spriteWorker:window.soulRender?.spriteWorker,
      tick:soulDiagnostics().tick,dpr:soulDebug.gl.getPixelRatio(),time:soulMotion.frame.time,wall:performance.now()}));
    const locks=await page.evaluate(()=>{clearInterval(drivePoll);return driveLocks;});
    if(aim==='assist')await page.mouse.up({button:'right'});
    assert.ok(shot>0&&tick>start.tick&&time>start.time&&samples.length>start.at);
    assert.deepEqual(errors,[]);
    const build=(await (await fetch(new URL('build.txt',url))).text()).trim();
    const seconds=(wall-start.wall)/1000;
    const dartPhases=phases.map(({at,...phase},i)=>{
      const end=phases[i+1]?.at??samples.length;
      return {...phase,...summary(samples.slice(at,end),samples[at-1]??opened,samples[end-1])};
    });
    console.log(JSON.stringify({build,quality,viewport,dpr,aim,locks,robots:start.robots,tick,shot,workers,fieldWorker,spriteWorker,dartPhases,
      simulation:{ticks:tick-start.tick,seconds:+(time-start.time).toFixed(3),wallSeconds:+seconds.toFixed(3),
        speed:+((time-start.time)/seconds).toFixed(3)},
      openingAndPurchase:summary(samples.slice(0,start.at),opened,start.wall),
      driving:summary(samples.slice(start.at),start.wall,wall),all:summary(samples,opened,wall)},null,2));
  }finally{
    await browser?.close();
    if(child.kill())await new Promise(resolve=>child.once('exit',resolve));
  }
}
test().catch(e=>{console.error(e);process.exitCode=1;});
