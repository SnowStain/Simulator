import {chromium} from 'playwright';
import {build} from 'esbuild';
import {readFileSync,writeFileSync,mkdirSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import assert from 'node:assert/strict';
import {timing} from './motion.mjs';

const local=path=>new URL(path,import.meta.url);
const out=path=>local('../../build/dual-heavy/'+path);
const read=path=>readFileSync(path,'utf8');
const file=out('review.html');
const browser=await chromium.launch({channel:'msedge',headless:true});
const errors=[];
try{
  const page=await browser.newPage({viewport:{width:1440,height:900}});
  page.on('pageerror',e=>{errors.push(e);console.error(e.message)});
  page.on('console',msg=>{if(msg.type()==='error')console.error(msg.text())});
  const stills=JSON.parse(read(out('source/index.json'))).frames;
  if(!process.argv.includes('--video')){
    for(const frame of stills){
      frame.src=await page.evaluate(async name=>{
        const img=new Image();img.src=name;await img.decode();
        const c=document.createElement('canvas');c.width=960;c.height=540;
        c.getContext('2d').drawImage(img,0,0,960,540);
        return c.toDataURL('image/jpeg',.91);
      },'data:image/png;base64,'+readFileSync(out('source/'+frame.file)).toString('base64'));
    }
    const result=await build({entryPoints:[fileURLToPath(local('viewer.mjs'))],minify:true,bundle:true,write:false,format:'iife'});
    const glb=readFileSync(local('../../build/dual-heavy/robot-heavy-dual.glb')).toString('base64');
    const html=read(local('review.html')).replace('__MODEL__',()=>glb).replace('__STILLS__',()=>JSON.stringify(stills))
      .replace('__TIMING__',()=>JSON.stringify(timing))
      .replace('__JS__',()=>result.outputFiles[0].text.replace(/<\/script/gi,'<\\/script'));
    writeFileSync(file,html);
    await page.goto(file.href);
    await page.waitForSelector('#load[hidden]',{state:'attached',timeout:9000});
    await page.screenshot({path:fileURLToPath(out('viewer.png'))});
    await page.locator('nav button').nth(3).click();
    await page.locator('#steps button').last().click();
    await page.locator('#steps button').nth(3).click();
    await page.locator('#bones').click();
    await page.screenshot({path:fileURLToPath(out('axes.png'))});
    await page.locator('#bones').click();
    await page.locator('nav button').nth(5).click();
    await page.locator('#steps button').nth(3).click();
    assert.match(await page.locator('#clock').textContent(),/40.07/);
    await page.locator('#steps button').nth(5).click();
    await page.screenshot({path:fileURLToPath(out('level4.png'))});
    await page.locator('#steps button').last().click();
    assert.match(await page.locator('#clock').textContent(),/38.85/);
    await page.locator('nav button').nth(3).click();
    await page.locator('#steps button').nth(3).click();
    await page.locator('#play').click();await page.waitForFunction(()=>Number(document.getElementById('seek').value)>4);
    await page.locator('#play').click();await page.locator('#refs').click();await page.locator('#next').click();
    assert.match(await page.locator('#ptext').textContent(),/0.20/);await page.locator('#close').click();
  }
  await page.setViewportSize({width:1280,height:800});
  await page.goto(file.href+'#clean');await page.reload();
  await page.waitForFunction(()=>window.frameAt!==undefined,null,{timeout:9000});
  const photo=async (path,params)=>{
    const result=await page.evaluate(args=>window.frameAt(...args),params);
    writeFileSync(out(path+'.jpg'),Buffer.from(result,'base64'));
  };
  if(process.argv.includes('--video')){
    mkdirSync(out('movie/'),{recursive:true});
    let n=0;
    for(const [i,length,scale,dir] of [[0,2.4,1,[1,.21,-.43]],[1,1.6,1,[1,.16,-.12]],[2,3.6,1,[1,.88,-.82]],[3,6,1,[.78,.48,-1]],[4,4.8,1,[1,.31,-.64]],[5,7.6,1,[-1,.92,-.19]]]){
      for(let j=0;j<Math.round(length*30);j++)
        await photo('movie/'+String(n++).padStart(4,'0'),[i,j/30,dir,scale,true]);
    }
    console.log(n+' frames');
  }else{
    const modelViews=[
      ['folded',0,0,[1,.31,-.49]],['spread',0,.4,[1,.13,-.43]],['rising',0,1.2,[1,.13,-.43]],
      ['ready',0,2.4,[1,.14,-.43]],['wide',1,1.6,1],['return',2,1.1,[1,1,-.84]],['stowed',2,3,[1,1,-.84]],
      ['grasp',3,1.6,[.9,.47,-1]],['carry',3,2.55,[.9,.47,-1]],['seat',3,3.85,[.9,.47,-1]],
      ['mounted',3,6,[.9,.47,-1]],['steer',4,1.6,[1,.14,-.5]],
      ['top',0,0,3],['side',3,3.85,2],['fold-side',0,0,2],['grasp-top',3,1.6,3],['fold-front',0,0,[1,.12,-.43]],
      ['pins',5,.6,[-1,1.4,-.11]],['insert',5,2.6,[-1,1.4,-.11]],['flip',5,4.5,[-1,.92,-.19]],
      ['confirm',5,5.76,[-1,.65,-.19]],['release',5,6.54,[-1,.64,-.22]],['clear',5,7.6,[-1,.64,-.22]],
    ];
    for(const [name,...args] of modelViews)await photo('views/'+name,args);
  }
  assert.equal(errors.length,0);
}finally{await browser.close()}
