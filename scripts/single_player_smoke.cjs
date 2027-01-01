// Run against a separate local instance. Creates one short driving record.
const {chromium}=require('playwright');
const assert=require('node:assert/strict');
const [url,executablePath]=process.argv.slice(2).filter(arg=>arg!=='--full-intro');
assert.equal(new URL(url).hostname,'127.0.0.1');
(async()=>{
  const browser=await chromium.launch({headless:true,executablePath,args:['--mute-audio','--enable-gpu']});
  const page=await browser.newPage({viewport:{width:1440,height:900}});
  page.setDefaultTimeout(45000);
  const errors=[];
  const maps=new Set(),field='/assets/map-rmuc2027-terrain.glb';
  page.on('request',request=>{
    const path=new URL(request.url()).pathname;
    if(path.startsWith('/assets/map-')&&path.endsWith('.glb'))maps.add(path);
  });
  async function checkField(stage){
    const state=await page.evaluate(()=>{
      const {scene}=window.soulDebug,frame=window.soulMotion.frame;
      const floor=scene.getObjectByName('MeasuredFloorBatch');
      return {asset:frame.court.asset,terrain:frame.court.field_geometry.player_terrain,
        floor:floor?.visible&&floor.material.name,gantry:!!scene.getObjectByName('CADGantry19A')};
    });
    assert.deepEqual([...maps],[field],stage);
    assert.deepEqual(state,{asset:field,terrain:true,floor:'MeasuredField',gantry:true},stage);
    console.log(stage,state.asset,state.floor);
  }
  const starts=new Map(),advanced=new Set();
  page.on('websocket',socket=>{
    if(!socket.url().endsWith('/api/drive/ws'))return;
    socket.on('framereceived',({payload})=>{
      const msg=JSON.parse(payload);
      if(msg.type!=='snapshot')return;
      for(const r of msg.state.frame.robots){
        if(!starts.has(r.id))starts.set(r.id,r);
        const initial=starts.get(r.id);
        if(Math.hypot(r.x-initial.x,r.y-initial.y)>1)advanced.add(r.id);
      }
    });
  });
  page.on('pageerror',err=>{errors.push(err.message);console.error(err.stack);});
  page.on('response',r=>{if(r.status()>=400)console.log(r.status(),r.url());});
  const press=name=>page.getByRole('button',{name}).first().click();
  const snap=name=>page.screenshot({path:'.tmp-qa/'+name+'.png'});
  try{
    await page.goto(new URL('/#strategy',url).href,{waitUntil:'domcontentloaded'});
    await page.waitForSelector('.bay-modes');
    await press('跳过教程');
    assert.match(await page.title(),/ARTINXSoul/);
    assert.equal(await page.getByText('策略仿真').count(),0);
    await page.waitForTimeout(2000);
    await page.locator('.bay-loading').waitFor({state:'hidden'});
    await page.waitForTimeout(900);
    await snap('menu');
    await press('车库');
    await page.locator('.bay.atlas').waitFor();
    const stage=page.locator('.bay-stage canvas');
    await stage.waitFor();
    const tools=await page.locator('.atlas-tools').boundingBox();
    assert.ok(tools.y+tools.height<=(await stage.boundingBox()).y+1,'camera controls must clear the model');
    await stage.hover();
    await page.mouse.wheel(0,-900);
    const reset=page.getByRole('button',{name:'还原大小'});
    await page.locator('.atlas-tools').getByText('300%',{exact:true}).waitFor();
    assert.ok(await page.getByRole('button',{name:'放大',exact:true}).isDisabled());
    await reset.click();
    assert.equal(await reset.innerText(),'100%');
    const orbit=page.getByRole('button',{name:'立体',exact:true});
    for(const button of ['left','right']){
      await stage.hover({position:{x:85,y:140}});
      await page.mouse.down({button});
      await stage.hover({position:{x:145,y:170}});
      await page.mouse.up({button});
      assert.equal(await orbit.getAttribute('aria-pressed'),String(button==='left'));
    }
    const first=await page.locator('.bay.atlas h2').innerText();
    await page.keyboard.press('ArrowRight');
    assert.notEqual(await page.locator('.bay.atlas h2').innerText(),first);
    await page.keyboard.press('ArrowLeft');
    await page.keyboard.press('Escape');
    await page.locator('.bay.atlas').waitFor({state:'hidden'});
    assert.ok(await page.getByRole('button',{name:'车库'}).evaluate(el=>el===document.activeElement));
    await page.evaluate(()=>{
      const plan=JSON.parse(localStorage.getItem('soul.player.plan.v3'));
      plan.squads['2027']=plan.squads['2027'][plan.team];
      delete plan.squads['2027'].modes;
      localStorage.removeItem('soul.player.plan.v3');
      plan.season='2026';
      plan.squads['2026']={};
      localStorage.setItem('soul.player.plan.v2',JSON.stringify(plan));
    });
    await page.reload();
    await page.waitForSelector('.bay-modes');
    await press('游戏设置');
    await page.waitForTimeout(450);
    await snap('settings');
    const dialog=page.locator('.bay-dialog');
    const setting=name=>dialog.getByRole('button',{name,exact:true}).click();
    const tabs=dialog.locator('.prefs-tabs'),initialTabs=await tabs.boundingBox();
    await setting('声音');
    assert.deepEqual(await tabs.boundingBox(),initialTabs,'settings tabs stay under the pointer');
    const music=dialog.getByRole('slider',{name:'音乐音量'});
    await music.press('Home');
    assert.equal(await page.evaluate(()=>window.soulDiagnostics().audio.bgmVolume),0);
    for(let i=0;i<6;i++)await music.press('PageUp');
    await setting('按键');
    await dialog.getByLabel('前进').selectOption('KeyS');
    assert.equal(await dialog.getByLabel('后退').inputValue(),'KeyW');
    await dialog.getByLabel('超电加速').selectOption({label:'Shift'});
    assert.equal(await dialog.getByLabel('底盘自旋').inputValue(),'KeyC');
    await setting('恢复默认键位');
    assert.equal(await dialog.getByLabel('底盘自旋').inputValue(),'ShiftLeft');
    await setting('语言');
    for(const [name,title] of [['English','Settings'],['日本語','設定'],['繁體中文','遊戲設定'],['简体中文','游戏设置']]){
      await setting(name);
      assert.equal(await dialog.locator('h2').innerText(),title);
    }
    await setting('鸣谢');
    const credits=dialog.getByRole('region',{name:'鸣谢'});
    assert.equal(await credits.getByRole('heading').innerText(),'ARENA-1');
    assert.match(await credits.innerText(),/设计思路和软件架构/);
    await page.keyboard.press('Escape');
    await press('下一台机体');
    await page.waitForTimeout(1600);
    await snap('heavy');
    await press('上一台机体');
    await press('开始游戏');
    await press('RMUC · 5V5');
    assert.equal(await page.getByText('2026',{exact:true}).count(),0);
    assert.deepEqual(await page.evaluate(()=>Object.keys(JSON.parse(localStorage.getItem('soul.player.plan.v3')).squads)),['2027']);
    const slot=(id,side='red')=>page.locator('[data-team="'+side+'"] [data-slot="'+id+'"]');
    const edit=id=>page.locator('[data-team="red"] [data-edit-slot="'+id+'"]').click();
    for(const side of ['red','blue'])assert.equal(await page.locator('[data-team="'+side+'"] [data-slot]').count(),5);
    const commanderSeat=slot(6);
    await commanderSeat.click();
    const hangar=page.getByLabel('无人机库');
    const original=await hangar.inputValue();
    for(const value of await hangar.locator('option').evaluateAll(options=>options.map(option=>option.value))){
      await hangar.selectOption(value);
      assert.equal(await hangar.inputValue(),value);
      // Active cards carry the model. The role is on the seat and console.
      assert.equal(await commanderSeat.getAttribute('title'),'选用红方 6 号指挥手 · '+await page.locator('.bay-unit-title h2').innerText());
      assert.equal(await page.locator('.bay-console').getAttribute('aria-label'),'红方 6 号指挥手');
      assert.equal(await page.locator('.bay-deploy span').last().innerText(),'指挥手');
    }
    await hangar.selectOption(original);
    await page.mouse.move(1,1);
    await page.waitForTimeout(1300);
    await snap('commander');
    await slot(4).click();
    await page.waitForTimeout(1300);
    await snap('ready');
    const picker=page.locator('[data-model-picker]');
    const chosen=await picker.inputValue();
    for(const [area,delta] of [[stage,-120],[page.locator('.bay-models button[aria-pressed=true]'),120]]){
      await area.hover();
      await page.mouse.wheel(0,delta);
      await page.waitForTimeout(200);
      assert.equal(await picker.inputValue(),chosen,'wheel zoom preserves the selected model');
    }
    const mode=name=>page.locator('[data-mode="'+name+'"]');
    await edit(3);
    await mode('idle').click();
    await edit(6);
    assert.equal(await page.locator('.bay-console').getAttribute('aria-label'),'红方 6 号指挥手');
    await mode('off').click();
    assert.equal(await slot(6).locator('strong').innerText(),'指挥手');
    await slot(3,'blue').click();
    await page.locator('[data-model-picker]').selectOption('305');
    await slot(1,'blue').click();
    await mode('off').click();
    assert.equal(await slot(4).getAttribute('data-control'),'player');
    await page.mouse.move(720,450);
    await page.waitForTimeout(500);
    await snap('lineup');
    await page.reload();
    await slot(4).waitFor();
    assert.equal(await slot(4).getAttribute('data-control'),'player');
    assert.equal(await slot(3).getAttribute('data-control'),'idle');
    assert.equal(await slot(6).getAttribute('data-control'),'off');
    assert.equal(await slot(3,'blue').getAttribute('data-control'),'ai');
    assert.equal(await slot(1,'blue').getAttribute('data-control'),'off');
    await slot(3,'blue').click();
    assert.equal(await page.locator('[data-model-picker]').inputValue(),'305');
    const start=page.waitForResponse(r=>r.url().endsWith('/api/drive/start'));
    await press('开始比赛');
    const response=await start;
    assert.equal(response.status(),200,await response.text());
    const config=response.request().postDataJSON();
    assert.equal(config.team,'red');
    assert.equal(config.lineup['3'],2733);
    assert.equal(config.opponent_lineup['3'],305);
    assert.deepEqual(config.modes.red,{'1':'ai','3':'idle','6':'off','7':'ai'});
    assert.equal(config.modes.blue['1'],'off');
    const {match_id}=await response.json();
    console.log('created',match_id);
    await page.waitForSelector('.soul-load');
    await page.waitForTimeout(400);
    await snap('loading');
    await page.getByRole('button',{name:'跳过展示'}).waitFor();
    await page.waitForTimeout(1000);
    await snap('opening');
    assert.deepEqual(await page.locator('.walk-versus span').allTextContents(),['红方　/　4 台','蓝方　/　4 台']);
    async function checkOpening(){
      for(const side of ['red','blue']){
        const team=page.locator('.walk-versus .side-'+side);
        // A text shadow over transparent glyphs obscures the team gradient.
        assert.equal(await team.locator('strong').evaluate(el=>getComputedStyle(el).textShadow),'none');
        assert.ok(await team.locator('.bc-emblem.'+side).isVisible());
        const portraits=await team.locator('.squad-photo>div').evaluateAll(nodes=>nodes.filter(node=>{
          const rect=node.getBoundingClientRect();
          return rect.width>0&&rect.height>0&&getComputedStyle(node).backgroundImage!=='none';
        }).length);
        assert.equal(portraits,4,side+' fielded portraits');
      }
    }
    await checkOpening();
    if(process.argv.includes('--full-intro')){
      await page.locator('.walk-face').waitFor();
      await page.waitForTimeout(850);
      assert.equal(await page.locator('.walk-face .walk-units>div').count(),8);
      assert.equal(await page.locator('.walk-face .mine b').innerText(),'4');
      const commander=page.locator('.walk-face .side-blue .walk-units>div').filter({has:page.getByText('6',{exact:true})});
      assert.equal(await commander.locator('span').evaluate(el=>el.firstChild.textContent),'指挥手');
      assert.equal(await page.locator('.walk-face img').evaluateAll(images=>images.filter(img=>img.src.includes('/assets/crew/')&&img.naturalWidth>0).length),8);
      assert.ok((await page.locator('.walk-face .mine strong').innerText()).trim());
      await snap('operators');
      await page.locator('.walk-squad .walk-team.side-red').waitFor();
      await page.waitForTimeout(720);
      const card=await page.locator('.walk-squad .walk-team.side-red').boundingBox();
      assert.equal(await page.locator('.walk-squad>strong').evaluate(el=>getComputedStyle(el).textShadow),'none');
      assert.ok(card.x+card.width<=1440&&card.x>=720);
      await snap('red');
      await page.locator('.walk-spec.side-red').first().waitFor();
      await page.waitForTimeout(720);
      await snap('unit');
      await page.locator('.walk-team.side-blue').waitFor();
      await page.locator('.walk-versus.duel').waitFor();
      await page.waitForTimeout(850);
      await checkOpening();
      await snap('duel');
    }else await press('跳过展示');
    await page.waitForSelector('.drive-inspection');
    const sensitivity=page.getByRole('slider',{name:'云台灵敏度（仅鼠标）'});
    assert.equal(await sensitivity.inputValue(),'100');
    await sensitivity.press('End');
    // SelfCheck ignores P while the connection is paused after scene loading.
    await page.locator('.drive-unpause').waitFor({state:'hidden'});
    await page.locator('.drive-check').waitFor();
    await page.keyboard.press('p');
    await page.locator('.drive-check').waitFor({state:'hidden'});
    await page.keyboard.press('p');
    await page.locator('.drive-check').waitFor();
    assert.equal(await sensitivity.inputValue(),'200');
    const loadout=page.locator('.seat-settings .seat-performance');
    assert.deepEqual(await loadout.locator('[aria-pressed=true] b').allTextContents(),['血量优先','冷却优先']);
    await loadout.getByRole('button',{name:/功率优先/}).click();
    await loadout.getByRole('button',{name:/爆发优先/}).click();
    await page.waitForTimeout(450);
    const panel=await page.locator('.soul-brief').boundingBox();
    assert.ok(Math.abs(panel.x+panel.width/2-720)<2&&panel.y>=0&&panel.y+panel.height<=900);
    await snap('check');
    await press('进入倒计时');
    await page.locator('.soul-count').waitFor();
    await page.waitForTimeout(500);
    await snap('countdown');
    await checkField('countdown');
    await page.waitForFunction(()=>window.soulDiagnostics?.().tick>=10);
    assert.equal(await page.evaluate(()=>window.soulDiagnostics().robots),8);
    await page.keyboard.down('w');
    await page.waitForTimeout(1150);
    await page.keyboard.up('w');
    await page.waitForFunction(()=>window.soulDiagnostics?.().tick>=150);
    console.log('moved > 1m', [...advanced]);
    assert.ok(advanced.has('red-7')||advanced.has('red-1'));
    assert.ok(['blue-3','blue-4','blue-7'].some(id=>advanced.has(id)));
    assert.ok(!advanced.has('red-3'));
    assert.ok(!starts.has('red-6')&&!starts.has('blue-1'));
    await checkField('driving without blue heavy');
    await snap('driving');
    await page.keyboard.press('p');
    await page.waitForFunction(()=>window.soulDiagnostics?.().paused);
    assert.equal(await sensitivity.inputValue(),'200');
    await loadout.waitFor();
    assert.deepEqual(await loadout.locator('.seat-row b').allTextContents(),['功率优先','爆发优先']);
    assert.equal(await loadout.locator('button').count(),0);
    await sensitivity.press('Home');
    await sensitivity.press('p');
    await page.waitForFunction(()=>!window.soulDiagnostics().paused);
    // The snapshot can arrive before React closes the previous pause menu.
    await page.locator('.drive-menu').waitFor({state:'hidden'});
    await page.keyboard.press('p');
    await page.waitForFunction(()=>window.soulDiagnostics().paused);
    assert.equal(await sensitivity.inputValue(),'10');
    await press('恢复默认云台灵敏度');
    assert.equal(await sensitivity.inputValue(),'100');
    await page.waitForTimeout(450);
    await snap('pause');
    await press('退出驾驶');
    await press('确认结束比赛');
    await page.waitForSelector('.drive-recap');
    await page.waitForTimeout(450);
    await snap('result');
    await press('返回首页');
    await press('比赛回放');
    const row=page.getByRole('row').filter({hasText:match_id.slice(0,8)});
    await row.waitFor();
    await page.waitForTimeout(450);
    await snap('journal');
    await row.getByRole('button',{name:'播放'}).click();
    await page.waitForSelector('.soul-replay canvas');
    await page.waitForFunction(()=>Number(document.querySelector('.soul-transport input')?.value)>0);
    await page.waitForTimeout(1200);
    await snap('replay');
    await checkField('replay');
    const [download]=await Promise.all([page.waitForEvent('download'),page.getByText('导出回放').click()]);
    assert.equal(await download.failure(),null);
    await press('比赛记录');
    await press('返回首页');
    await page.waitForSelector('.bay-modes');
    assert.deepEqual(errors,[]);
    console.log('PASS',match_id);
  }catch(e){console.log((await page.locator('body').innerText()).slice(-650));await snap('error');throw e;}
  finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
