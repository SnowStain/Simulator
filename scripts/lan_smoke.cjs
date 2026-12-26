// Against an isolated LAN server on loopback. Creates one stopped replay.
const {chromium}=require('playwright');
const assert=require('node:assert/strict');
const [url,executablePath,profile]=process.argv.slice(2);
assert.equal(new URL(url).hostname,'127.0.0.1');
(async()=>{
  const browser=await chromium.launch({headless:true,executablePath,args:['--mute-audio','--enable-gpu']});
  const errors=[];
  const press=(page,name)=>page.getByRole('button',{name,exact:true}).click();
  const read=page=>page.evaluate(()=>window.arenaDiagnostics());
  const join=async(team,name)=>{
    const page=await browser.newPage({viewport:{width:1100,height:700}});
    page.setDefaultTimeout(45000);
    page.on('pageerror',e=>errors.push(e.message));
    // Local short test only. Hold blue's outgoing steering samples in order.
    // Throttle only blue's render callbacks, independently of WebSocket delivery.
    if(profile==='--timing'&&team==='蓝方')await page.addInitScript(()=>{
      const send=WebSocket.prototype.send,raf=requestAnimationFrame.bind(window);
      window.testLag=0;window.testFrameMin=0;
      let deadline=0;
      WebSocket.prototype.send=function(data){
        if(!this.url.endsWith('/api/drive/input'))return send.call(this,data);
        const now=performance.now();
        deadline=Math.max(now+window.testLag,deadline);
        if(deadline===now)return send.call(this,data);
        setTimeout(()=>{if(this.readyState===WebSocket.OPEN)send.call(this,data);},deadline-now);
      };
      window.requestAnimationFrame=fn=>{
        if(!window.testFrameMin)return raf(fn);
        const due=performance.now()+window.testFrameMin;
        const wait=t=>{
          if(t>=due){fn(t);}
          else raf(wait);
        };
        return raf(wait);
      };
    });
    await page.goto(url,{waitUntil:'domcontentloaded'});
    await press(page,'关闭声音');
    await page.getByLabel('玩家昵称').fill(name);
    if(team==='红方'){
      const heavy=page.getByLabel('红方1 号机体');
      await heavy.selectOption('2712');
      assert.equal(await heavy.locator('option:checked').innerText(),'华农26双臂魔改');
      await press(page,'加入红方1 号');
      await page.locator('.lan-seat.mine[data-seat="red-1"]').waitFor();
      assert.equal(await heavy.inputValue(),'2712');
    }
    await press(page,'加入'+team+'7 号');
    await page.locator('.lan-seat.mine[data-seat$="-7"]').waitFor();
    await press(page,'准备');
    return page;
  };
  const leave=async page=>{
    await page.keyboard.press('p');
    await press(page,'退出驾驶');
    await press(page,'确认退出驾驶');
    await page.getByText('局域网联机',{exact:true}).waitFor();
  };
  try{
    const red=await join('红方','红队测试'),blue=await join('蓝方','蓝队测试');
    await blue.reload({waitUntil:'domcontentloaded'});
    await blue.getByRole('button',{name:'取消准备'}).waitFor();
    const pair=[red,blue];
    const together=fn=>Promise.all(pair.map(fn));
    await red.getByText('蓝队测试',{exact:true}).waitFor();
    await red.screenshot({path:'.tmp-qa/lan-lobby.png'});
    await press(red,'开始比赛');
    await together(p=>p.locator('.cer-skip').waitFor());
    console.log('both scenes loaded');
    await together(p=>p.locator('.cer-skip').click());
    await together(p=>p.locator('.drive-check footer button').click());
    await together(p=>p.waitForFunction(()=>window.arenaDiagnostics?.().tick>=5));
    const [a,b]=await together(read);
    assert.equal(a.matchId,b.matchId);
    assert.deepEqual([a.team,a.slot,b.team,b.slot],['red',7,'blue',7]);
    assert.ok(a.connected&&b.connected&&a.robots===10&&b.robots===10);
    console.log('live',a.matchId,a.tick,b.tick);
    await together(p=>p.keyboard.down('w'));
    await red.waitForTimeout(450);
    await together(p=>p.keyboard.up('w'));
    await together(p=>p.waitForFunction(()=>window.arenaDiagnostics().network?.appliedSequence>0));
    if(profile==='--timing'){
      for(const [lag,frameMin] of [[0,0],[65,0],[65,48]]){
        await blue.evaluate(([delay,ms])=>{window.testLag=delay;window.testFrameMin=ms;},[lag,frameMin]);
        await red.waitForTimeout(1200);
        const rows=[];
        for(let i=0;i<12;i++){
          await red.waitForTimeout(140);
          rows.push((await together(read)).map(d=>d.network));
        }
        const fields=['fps','tickHz','rttMs','appliedMs','snapshotAgeMs','snapshotGapMs'];
        const median=a=>a.sort((a,b)=>a-b)[Math.floor(a.length/2)];
        console.log('timing',lag,frameMin,JSON.stringify([0,1].map(id=>Object.fromEntries(fields.map(key=>
          [key,Number(median(rows.map(row=>row[id][key]).filter(Number.isFinite))?.toFixed(1))])))));
        for(const row of rows.at(-1)){
          assert.ok(row.deltaSnapshots>0&&row.inputCount>0&&row.appliedTick>0&&row.fps>0);
        }
      }
    }
    await blue.reload({waitUntil:'domcontentloaded'});
    await blue.waitForFunction(n=>window.arenaDiagnostics?.().connected&&window.arenaDiagnostics().tick>n,b.tick);
    await blue.waitForFunction(()=>!document.querySelector('.soul-load'));
    const resumed=await read(blue);
    assert.deepEqual([resumed.matchId,resumed.team,resumed.slot],[a.matchId,'blue',7]);
    console.log('blue rejoined',resumed.tick);
    await leave(red);
    const tick=(await read(blue)).tick;
    await blue.waitForFunction(n=>window.arenaDiagnostics().tick>=n+4,tick);
    assert.equal((await read(blue)).paused,false);
    await leave(blue);
    await blue.waitForFunction(async()=>!(await (await fetch('/api/lan/state',{method:'POST',
      headers:{'Content-Type':'application/json'},body:'{}'})).json()).busy);
    await press(blue,'比赛回放');
    await blue.getByRole('row').filter({hasText:a.matchId.slice(0,8)}).waitFor();
    assert.equal(await blue.locator('.delete-match').count(),0);
    assert.deepEqual(errors,[]);
    console.log('independent exit and shared replay OK');
  }finally{await browser.close();}
})().catch(err=>{console.error(err);process.exitCode=1;});
