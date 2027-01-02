const assert=require('node:assert/strict');
const {spawn}=require('node:child_process');
const {createInterface}=require('node:readline');
const path=require('node:path');
const scratch=require('./test_directory.cjs');
const {chromium}=require('playwright');

async function test(){
  const cwd=scratch('settlement-');
  const exe=path.resolve(process.env.CARGO_TARGET_DIR||'player/target','release','artinx-player'+(process.platform==='win32'?'.exe':''));
  const child=spawn(exe,['--dist',path.resolve(process.env.DRIVE_DIST||'frontend/dist'),'--dedicated','--host','127.0.0.2','--port','0'],
    {cwd,windowsHide:true,env:{...process.env,RMUC_USER_DATA:cwd},stdio:['ignore','pipe','inherit']});
  let browser,page,viewer,probe;
  try{
    const lines=createInterface({input:child.stdout})[Symbol.asyncIterator]();
    const host=(await lines.next()).value.split(' ').pop();
    const url=(await lines.next()).value.split(' ').pop();
    async function api(route,body,status=200){
      const response=await fetch((route.startsWith('host/')?host:url)+'api/'+route,body?{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}:{});
      const data=await response.json();
      assert.equal(response.status,status,route+' '+JSON.stringify(data).slice(0,200));
      return data;
    }
    const ids=[];
    for(const team of ['red','blue']){
      const {player_id}=await api('lan/join',{team,slot:7,model:2771,name:team});
      ids.push(player_id);
      await api('lan/ready',{player_id,ready:true});
    }
    const {grant}=await api('host/role',{role:'referee'});
    await api('host/start',{});
    const {match}=await api('lan/state',{player_id:ids[0]});
    const match_id=match.match_id;
    let sequence=0;
    const control=command=>api('drive/control',{player_id:ids[1],match_id,sequence:++sequence,command});
    await control('ready');await control('skip_prematch');
    browser=await chromium.launch({channel:'msedge',headless:true,args:['--mute-audio','--no-proxy-server','--enable-gpu']});
    page=await browser.newPage({viewport:{width:1440,height:820}});
    page.setDefaultTimeout(90000);
    const errors=[];
    page.on('pageerror',e=>{errors.push(e.message);console.log(e.message)});
    await page.addInitScript(id=>sessionStorage.setItem('court.lan.seat.v1',id),ids[0]);
    await page.goto(url);
    await page.getByRole('button',{name:'跳过展示'}).click();
    await page.locator('.pilot-act-resume').waitFor();
    await control('confirm_profile');
    await page.locator('.pilot-act-resume').click();
    await page.waitForFunction(()=>window.soulDiagnostics?.().tick>5);
    viewer=await browser.newPage({viewport:{width:1366,height:768}});
    viewer.setDefaultTimeout(60000);
    viewer.on('pageerror',e=>{errors.push(e.message);console.log(e.message)});
    await viewer.goto(url);
    await viewer.getByRole('button',{name:'进入观战'}).first().click();
    await viewer.getByText('实况画面 · AI 16 强',{exact:true}).waitFor();
    await viewer.keyboard.down('Tab');
    await viewer.locator('.br-player').first().waitFor();
    assert.equal(await viewer.locator('.br-player').count(),2);
    const redPing='.br-side.red .br-ping',bluePing='.br-side.blue .br-ping';
    assert.equal(await viewer.locator('.br-ping').count(),2);
    assert.equal(await viewer.locator(bluePing).innerText(),'待测');
    assert.match(await viewer.locator(redPing).innerText(),/^\d+ ms$/);
    // Delay only the echo on the second seat, without blocking the browser or simulation.
    probe=new WebSocket(url.replace('http:','ws:')+'api/lan/ping');
    probe.onmessage=({data})=>{
      const message=JSON.parse(data);
      if(message.probe)setTimeout(()=>{
        if(probe.readyState===WebSocket.OPEN)probe.send(JSON.stringify({probe:message.probe,player_id:ids[1]}));
      },260);
    };
    await viewer.locator(bluePing+'[data-link=bad]').waitFor({timeout:12000});
    assert(parseInt((await viewer.locator(bluePing).innerText()).split(' ')[0],10)>=250);
    await viewer.keyboard.up('Tab');
    await page.bringToFront();
    await page.keyboard.down('Tab');
    await page.locator('.br-player').first().waitFor();
    assert.equal(await page.locator('.br-player').count(),2);
    for(const team of ['red','blue'])assert.equal(await page.locator('.br-side.'+team+' .br-id:has(.br-player) b').innerText(),'7');
    assert.equal(await page.locator('.br-ping').count(),2);
    await page.locator(bluePing+'[data-link=bad]').waitFor({timeout:10000});
    assert.match(await page.locator(redPing).innerText(),/^\d+ ms$/);
    for(const ping of await page.locator('.br-ping').all()){
      const aligned=await ping.evaluate(el=>{
        const n=el.parentElement.querySelector('b').getBoundingClientRect(),p=el.getBoundingClientRect();
        return p.top>=n.bottom&&Math.abs(p.left+p.width/2-n.left-n.width/2)<1;
      });
      assert(aligned,'Ping must be centered below the seat number');
    }
    console.log('Player Ping',await page.locator('.br-ping').allInnerTexts());
    if(process.env.ARTINX_REPORT_SCREENSHOT)await page.screenshot({path:process.env.ARTINX_REPORT_SCREENSHOT});
    probe.close();
    await page.locator(bluePing).filter({hasText:'超时'}).waitFor({timeout:10000});
    console.log('Tab and spectator Ping OK');
    await page.keyboard.up('Tab');
    await api('host/referee',{grant,sequence:1,match_id,command:{kind:'forfeit',team:'blue'}});
    // Both victory screens advance automatically. Don't wait for one before observing the other.
    await Promise.all([page,viewer].map(async tab=>{
      await tab.locator('.vic-next').waitFor({state:'attached'});
      await tab.locator('.vic-next:visible, .res-actions').first().waitFor();
      if(await tab.locator('.vic-next').isVisible())await tab.locator('.vic-next').click();
      await tab.locator('.res-actions').waitFor();
    }));
    await viewer.locator('.res-actions').getByRole('button',{name:'返回房间'}).click();
    await viewer.locator('.lan-head').waitFor();
    console.log('Victory and spectator return OK');
    if(process.argv.includes('--long')){
      await page.getByRole('button',{name:/查看对局高光/}).click();
      await page.getByRole('button',{name:'返回数据面板'}).waitFor();
      console.log('MVP OK');
    }
    await page.getByRole('button',{name:'返回个人结算'}).click();
    if(process.argv.includes('--long')){
      for(let i=0;i<5;i++){
        await page.waitForTimeout(9200);
        await api('lan/state',{player_id:ids[1]});
      }
      assert.equal((await api('lan/state',{player_id:ids[0]})).you.name,'red');
      console.log('Seat retained after 46s in recap');
    }
    await page.getByRole('button',{name:'返回房间',exact:true}).click();
    await page.getByRole('button',{name:'准备',exact:true}).waitFor();
    for(const player_id of ids){
      const state=await api('lan/state',{player_id});
      assert.equal(state.busy,false);
      assert.equal(state.players.length,2);
      assert(state.players.every(p=>!p.ready));
      assert.equal(state.you.name,player_id===ids[0]?'red':'blue');
    }
    await api('host/start',{},409);
    for(const player_id of ids)await api('lan/ready',{player_id,ready:true});
    await api('host/start',{});
    const again=await api('lan/state',{player_id:ids[0]});
    assert.notEqual(again.match.match_id,match_id);
    assert.deepEqual(errors,[]);
    console.log('PASS settlement, same seats and second round');
  }catch(e){
    if(viewer)console.log((await viewer.locator('body').innerText()).slice(-500));
    if(page)console.log((await page.locator('body').innerText()).slice(-500));
    throw e;
  }finally{probe?.close();await browser?.close();child.kill();}
}
test().catch(error=>{console.error(error);process.exitCode=1});
