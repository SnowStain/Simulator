'use strict';
// node scripts/desktop/first_launch.cjs <unpacked ARTINX-Soul.exe> [--live]
const {_electron}=require('playwright');
const assert=require('node:assert/strict');
const path=require('node:path');
const profile=require('../test_directory.cjs')('first-launch-');
const live=process.argv.includes('--live');
async function launch(first){
  const env={...process.env};
  delete env.ELECTRON_RUN_AS_NODE;
  const app=await _electron.launch({executablePath:path.resolve(process.argv[2]),
    args:['--user-data-dir='+profile,'--mute-audio'],env,timeout:60000});
  let page;
  try{
    assert.equal(await app.evaluate(({app})=>app.getPath('userData')),profile);
    page=await app.firstWindow();
    page.setDefaultTimeout(30000);
    await page.locator('.bay-modes').waitFor();
    if(first){
      const skip=page.getByText('跳过教程',{exact:true});
      await skip.waitFor();
      if(!live){
        // The tutorial stays pending until the player explicitly leaves it.
        let failed=false;
        await page.route('**/api/court-preview*',r=>{failed=true;return r.abort();});
        await page.reload({waitUntil:'domcontentloaded'});
        await skip.waitFor();
        assert(failed);
      }
      await skip.click();
    }
    await page.locator('.soul-arrival').waitFor({state:'hidden'});
    assert.equal(await page.locator('.pilot-guide[open]').count(),0);
    if(!live){
      await page.route('**/api/local/cloud',r=>r.abort(),{times:1});
      await page.route('**/api/local/cloud/connect',r=>r.fulfill({status:502,json:{ok:false}}));
    }
    await page.locator('[data-entry=network]').click();
    await page.locator('#room-address').waitFor();
    if(!live)await page.getByText('重新检查',{exact:true}).click({timeout:4500});
    await page.locator('.cloud-entry button').click();
    if(live)await page.locator('.room-directory').waitFor();
    else await page.getByText('重试连接',{exact:true}).waitFor();
    console.log('PASS',first?'fresh profile':'second launch',live?'cloud directory':'cloud recovery');
  }finally{
    if(page&&!page.isClosed()){
      await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].close()).catch(()=>{});
      await page.getByRole('button',{name:'退出游戏',exact:true}).click({timeout:5000}).catch(()=>{});
    }
    await app.close();
  }
}
launch(true).then(()=>launch(false)).catch(e=>{console.error(e);process.exitCode=1});
