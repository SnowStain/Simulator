'use strict';
const { _electron } = require('playwright');
const assert = require('node:assert/strict');
const path = require('node:path');
const scratch = require('../test_directory.cjs');

async function run() {
  const profile = scratch('electron-test-');
  const executablePath = path.resolve(process.argv[2]);
  const output = process.argv[3]==='--full-intro'?undefined:process.argv[3];
  const env = {...process.env};
  delete env.ELECTRON_RUN_AS_NODE;
  const app = await _electron.launch({executablePath, args:['--user-data-dir='+profile,'--mute-audio'],env,timeout:60000});
  let page, origin;
  try {
    assert.equal(await app.evaluate(({app})=>app.getPath('userData')),profile);
    page=await app.firstWindow();
    page.setDefaultTimeout(90000);
    const errors=[];
    page.on('pageerror',err=>errors.push(err.message));
    const press = name=>page.getByRole('button',{name}).first().click();
    await page.locator('.bay-modes').waitFor();
    await press('跳过教程');
    await page.locator('.soul-arrival,.bay-loading').first().waitFor({state:'hidden'});
    origin=new URL(page.url()).origin;
    assert.equal(new URL(origin).hostname,'127.0.0.1');
    assert.equal(await page.evaluate(()=>typeof require),'undefined');
    const health=await (await fetch(origin+'/api/health')).json();
    assert.equal(health.version,require('../../package.json').version);
    console.log('menu',origin,health.version);
    if(output)await page.screenshot({path:path.resolve(output,'menu.png')});
    await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].close());
    const panel=page.locator('dialog.soul-choice');
    await panel.waitFor({timeout:7000});
    assert.equal(await panel.locator('h2').innerText(),'退出游戏？');
    assert.equal(await panel.locator(':focus').innerText(),'取消');
    await page.keyboard.press('Escape');
    await panel.waitFor({state:'hidden'});
    assert.equal(app.windows().length,1);
    // CDP keyboard events bypass Electron's native before-input-event.
    const key = (keyCode,modifiers=[])=>app.evaluate(({BrowserWindow},{keyCode,modifiers})=>{
      const web=BrowserWindow.getAllWindows()[0].webContents;
      for(const type of ['keyDown','keyUp'])web.sendInputEvent({type,keyCode,modifiers});
    },{keyCode,modifiers});
    await key('Enter',['alt']);
    await page.waitForTimeout(600);
    assert.ok(await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].isFullScreen()));
    await key('F11');
    await page.waitForTimeout(600);
    assert.ok(!await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].isFullScreen()));
    await press('比赛回放');
    await page.locator('.archive-heading').waitFor();
    await page.locator('.archive-heading button').last().click();
    await press('多人联机');
    await page.locator('dialog.multiplayer').waitFor();
    await page.locator('dialog.multiplayer nav button').nth(1).click();
    await page.locator('#room-ip').waitFor();
    await page.keyboard.press('Escape');
    await page.locator('dialog.multiplayer').waitFor({state:'hidden'});
    console.log('PASS fullscreen, cancel exit, replay list, multiplayer');
    await press('开始游戏');
    const connections=[];
    page.on('websocket',socket=>{
      if(new URL(socket.url()).pathname!=='/api/drive/ws')return;
      const trace={frames:0,closed:false};
      connections.push(trace);
      socket.on('framereceived',()=>trace.frames++);
      socket.on('close',()=>{trace.closed=true;console.log('drive closed',trace);});
    });
    await page.evaluate(()=>{
      window.reconnecting=false;
      new MutationObserver(()=>{
        if(document.body.textContent.includes('连接中断，正在重连'))window.reconnecting=true;
      }).observe(document.body,{childList:true,subtree:true,characterData:true});
    });
    await press('RMUC · 5V5');
    await page.locator('[data-team="red"] [data-slot="7"]').click();
    await press('开始比赛');
    await page.getByRole('button',{name:'跳过展示'}).first().waitFor();
    if(process.argv.includes('--full-intro')){
      await page.getByRole('button',{name:'进入倒计时'}).first().waitFor();
    }else{
      await page.waitForTimeout(5000);
      await press('跳过展示');
      await page.waitForTimeout(3000);
      await press('进入倒计时');
    }
    await page.waitForFunction(()=>window.soulMotion?.frame?.tick>=10);
    const stats=await page.evaluate(()=>window.soulDiagnostics());
    assert.equal(stats.robots,10);
    assert.equal(stats.slot,7);
    console.log('drive',connections);
    assert.equal(connections.length,1);
    assert.equal(connections[0].closed,false);
    assert.equal(await page.evaluate(()=>window.reconnecting),false);
    if(output)await page.screenshot({path:path.resolve(output,'drive.png')});
    await page.keyboard.press('p');
    const home=page.locator('.seat-settings').getByRole('button',{name:'返回首页'});
    await home.click({timeout:8000});
    await panel.waitFor();
    assert.ok(await panel.locator('button').first().evaluate(b=>parseFloat(getComputedStyle(b).fontSize)>=15));
    if(output){
      await page.waitForTimeout(350);
      await page.screenshot({path:path.resolve(output,'decision.png')});
      await panel.screenshot({path:path.resolve(output,'panel.png')});
    }
    await page.keyboard.press('Escape');
    assert.ok(await home.isVisible());
    await home.click();
    await panel.getByRole('button',{name:'结束本局'}).click();
    await page.locator('.bay-modes').waitFor({timeout:15000});
    assert.deepEqual(errors,[]);
    console.log('PASS native match',stats.team,stats.slot,stats.robots);
  } catch(error) {
    if(page&&!page.isClosed())console.error(page.url(),(await page.locator('body').innerText({timeout:2000}).catch(()=>'')).slice(-500));
    throw error;
  } finally {
    if(page&&!page.isClosed()){
      await page.keyboard.press('Escape').catch(()=>{});
      await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].close()).catch(()=>{});
      await page.getByRole('button',{name:'退出游戏',exact:true}).click({timeout:5000}).catch(()=>{});
    }
    await app.close();
  }
  await assert.rejects(fetch(origin+'/api/health'));
  console.log('PASS engine shutdown');
}
run().catch(error=>{console.error(error);process.exitCode=1});
