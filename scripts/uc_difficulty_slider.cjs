// node scripts/uc_difficulty_slider.cjs <browser executable> [screenshot directory]
const assert=require('node:assert/strict');
const path=require('node:path');
const {chromium}=require('playwright');

async function test(executablePath,output){
  const {build}=await import('vite');
  const entry=path.resolve('scripts/uc-slider-fixture.jsx');
  const bundle=await build({configFile:false,logLevel:'error',esbuild:{jsx:'automatic'},
    plugins:[{name:'uc-slider',resolveId(id){if(id===entry)return entry;},load(id){
      if(id!==entry)return;
      return `
        import {useState} from 'react';
        import {createRoot} from 'react-dom/client';
        import {DifficultyPicker} from '../frontend/src/player/DifficultyPicker';
        window.changes=[];
        function Room(){
          const [value,setValue]=useState('top16');
          return <><DifficultyPicker room value={value} disabled={false}
            onChange={level=>{window.changes.push(level);setValue(level)}}/>
            <DifficultyPicker room value={value} disabled onChange={()=>{throw Error('guest')}}/></>;
        }
        createRoot(document.querySelector('main')).render(<Room/>);`;
    }}],
    build:{write:false,rollupOptions:{input:entry,output:{format:'iife'}}}});
  const browser=await chromium.launch({executablePath,headless:true});
  try{
    for(const [width,height,scale,touch] of [[1280,720,1,false],[844,390,1.1,true],[320,568,1.1,true]]){
      const page=await browser.newPage({viewport:{width,height},hasTouch:touch});
      const errors=[];
      page.on('pageerror',e=>errors.push(e.message));
      await page.setContent('<style>body{margin:0;background:#10091f;--menu-scale:'+scale+'}</style><main class="bay"></main>');
      for(const a of bundle.output){
        if(a.type==='asset'&&a.fileName.endsWith('.css'))await page.addStyleTag({content:a.source});
        if(a.type==='chunk')await page.addScriptTag({content:a.code});
      }
      const buttons=page.locator('.ai-level-trigger'),track=page.getByRole('slider');
      assert.ok(await buttons.last().isDisabled());
      await buttons.first().click();
      await track.waitFor();
      assert.ok(await track.evaluate(t=>document.activeElement===t));
      assert.ok(await page.locator('dialog').evaluate(d=>d.scrollWidth<=d.clientWidth&&d.scrollHeight<=d.clientHeight));
      const values=()=>page.evaluate(()=>window.changes);
      const box=await page.locator('.ai-level-rail').boundingBox();
      const y=box.y+box.height/2,x=n=>box.x+n*box.width/3;
      const driver=await page.context().newCDPSession(page);
      const finger=(type,n)=>driver.send('Input.dispatchTouchEvent',{type,touchPoints:n==null?[]:[{x:x(n),y}]});
      if(touch){
        await finger('touchStart',1);
        await finger('touchMove',2.25);
        await finger('touchCancel');
        assert.deepEqual(await values(),[]);
        await finger('touchStart',1);
        for(const step of [1.5,2.1,2.8])await finger('touchMove',step);
      }else{
        await page.mouse.move(x(1),y);
        await page.mouse.down();
        await page.mouse.move(x(2.8),y,{steps:12});
      }
      await page.waitForSelector('[role=slider][aria-valuenow="4"]');
      assert.deepEqual(await values(),[]);
      if(touch)await finger('touchEnd');else await page.mouse.up();
      await page.waitForFunction(()=>window.changes.length>0);
      assert.deepEqual(await values(),['final']);
      const seen=new Set();
      const checkLevel=async(level,direction)=>{
        const area=page.locator('dialog section');
        assert.equal(await area.getAttribute('data-level'),level);
        assert.equal(await area.locator('.ai-level-fill span').getAttribute('data-direction'),direction);
        await area.evaluate(async d=>{await Promise.allSettled(d.getAnimations({subtree:true}).map(a=>a.finished))});
        seen.add(await area.locator('.ai-level-fill').evaluate(el=>getComputedStyle(el).backgroundColor));
        if(output)await page.locator('dialog').screenshot({path:path.join(output,'slider-'+width+'-'+level+'.png')});
      };
      await checkLevel('final','up');
      const extra=page.locator('[data-ai-level=infinity]'),end=await extra.boundingBox();
      const n=(end.x+end.width/2-box.x)*3/box.width;
      const bridge=async()=>{
        await page.waitForFunction(()=>+document.querySelector('[role=slider]').style.getPropertyValue('--merge')>.083);
        const progress=await track.evaluate(el=>+el.style.getPropertyValue('--merge'));
        assert.ok(progress>.083&&progress<.15,'bridge progress '+progress);
        assert.equal(await track.getAttribute('aria-valuenow'),'4');
        assert.deepEqual(await values(),['final']);
      };
      if(touch){
        await finger('touchStart',3);
        await finger('touchMove',(3+n)/2);
      }else{
        await page.mouse.move(x(3),y);
        await page.mouse.down();
        await page.mouse.move(x((3+n)/2),y,{steps:6});
      }
      await bridge();
      if(output)await page.locator('dialog').screenshot({path:path.join(output,'slider-'+width+'-bridge.png')});
      const held=3+.72*(n-3);
      if(touch)await finger('touchMove',held);else await page.mouse.move(x(held),y);
      await page.waitForSelector('.ai-level-charge');
      await page.waitForTimeout(350);
      assert.equal(await track.getAttribute('aria-valuenow'),'4');
      if(touch)await finger('touchEnd');else await page.mouse.up();
      await page.waitForSelector('[role=slider][data-dragging=false]');
      assert.equal(await track.evaluate(el=>+el.style.getPropertyValue('--merge')),0);
      assert.deepEqual(await values(),['final']);
      await track.evaluate(async t=>{await Promise.allSettled(t.getAnimations({subtree:true}).map(a=>a.finished))});
      if(touch){
        await finger('touchStart',3);
        await finger('touchMove',(3+n)/2);
        await bridge();
        await finger('touchMove',n);
      }else{
        await page.mouse.move(x(3),y);
        await page.mouse.down();
        await page.mouse.move(x((3+n)/2),y,{steps:6});
        await bridge();
        await page.mouse.move(x(n),y,{steps:8});
      }
      await page.waitForSelector('.ai-level-charge');
      await page.waitForTimeout(1500);
      assert.equal(await track.getAttribute('aria-valuenow'),'4');
      assert.deepEqual(await values(),['final']);
      if(output)await page.locator('dialog').screenshot({path:path.join(output,'slider-'+width+'-charge.png')});
      await page.waitForSelector('[role=slider][aria-valuenow="5"]',{timeout:2500});
      assert.deepEqual(await values(),['final']);
      if(touch)await finger('touchEnd');else await page.mouse.up();
      await checkLevel('infinity','up');
      assert.deepEqual(await values(),['final','infinity']);
      await track.press('Home');
      await checkLevel('group','down');
      await track.press('ArrowRight');
      await checkLevel('top16','up');
      await page.locator('[data-ai-level=top8]').click();
      await checkLevel('top8','up');
      assert.equal(seen.size,5);
      if(touch)await extra.tap();else await extra.click();
      await page.getByText('人机非常智能，真的要解锁无限难度嘛',{exact:true}).waitFor();
      assert.equal((await values()).at(-1),'top8');
      if(output)await page.locator('dialog').screenshot({animations:'disabled',path:path.join(output,'slider-'+width+'-unlock.png')});
      await page.locator('.ai-level-unlock').click();
      await page.locator('.ai-level-reset').click();
      await page.locator('.ai-level-close').click();
      assert.deepEqual(await values(),['final','infinity','group','top16','top8','infinity','top16']);
      await page.emulateMedia({reducedMotion:'reduce'});
      await buttons.first().click();
      await track.press('End');
      assert.equal(await track.evaluate(t=>getComputedStyle(t).outlineStyle),'none');
      assert.equal(await page.locator('dialog').evaluate(d=>d.getAnimations({subtree:true}).length),0);
      await track.press('Escape');
      await page.locator('dialog').waitFor({state:'hidden'});
      assert.deepEqual(errors,[]);
      await page.close();
      console.log(width,height,scale,touch?'touch':'mouse','OK');
    }
  }finally{await browser.close();}
}
test(...process.argv.slice(2)).catch(e=>{console.error(e);process.exitCode=1;});
