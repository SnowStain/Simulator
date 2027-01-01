'use strict';
const {test}=require('node:test');
const {chromium}=require('playwright');
const assert=require('node:assert/strict');
const http=require('node:http'),fs=require('node:fs'),crypto=require('node:crypto');
for(const web of [false,true])test(web?'static game':'cloud room',async()=>{
  const prefix=web?'/Simulator/play/':'/';
  let release=1;
  const requests=[],prompts=[];
  const server=http.createServer((req,res)=>{
    const url=new URL(req.url,'http://localhost');
    const name=url.pathname.slice(prefix.length);
    res.setHeader('Cache-Control','no-store');
    if(!name){
      res.setHeader('Content-Type','text/html');
      return res.end('<html><head><template id="game-resources"><script type="module" src="./assets/a.js"></script></template><script defer '+(web?'data-web':'')+' src="./cloud-start.js"></script></head><body><div id="root"><div></div></div></body></html>');
    }
    const files={'assets/a.js':'import {listenForUpdates} from "./decision.mjs";listenForUpdates(window);window.loaded='+release,'assets/b.js':'window.unchanged=true'};
    if(name===(web?'release.json':'api/room/release')){
      const entries=Object.entries(files).map(([k,v])=>[k,[crypto.createHash('sha256').update(v).digest('hex'),v.length]]);
      return res.end(JSON.stringify({version:'1.0.'+release,build:String(release),files:Object.fromEntries(entries)}));
    }
    res.setHeader('Content-Type','text/javascript; charset=utf-8');
    if(['cloud-cache.js','cloud-start.js'].includes(name))return res.end(fs.readFileSync('scripts/'+name));
    if(name==='assets/decision.mjs')return res.end(fs.readFileSync('frontend/src/decision.mjs'));
    if(files[name]){requests.push(name);return res.end(files[name]);}
    res.writeHead(404).end();
  });
  await new Promise(r=>server.listen(0,'127.0.0.1',r));
  let browser;
  try{
    browser=await chromium.launch({channel:'msedge'});
    const page=await browser.newPage();
    await page.addInitScript(()=>{
      const timer=window.setInterval;
      window.setInterval=(fn,ms)=>timer(fn,ms===30000?650:ms);
    });
    page.on('dialog',async d=>{await d.dismiss();throw Error(d.message());});
    await page.goto('http://127.0.0.1:'+server.address().port+prefix);
    await page.waitForFunction(()=>window.loaded===1);
    await page.evaluate(()=>document.documentElement.dataset.soulRound='playing');
    requests.length=0;release=2;
    await page.waitForFunction(()=>document.documentElement.dataset.soulUpgrade==='1.0.2');
    assert.deepEqual(requests,['assets/a.js']);
    assert.equal(await page.evaluate(()=>window.loaded),1);
    assert.deepEqual(prompts,[]);
    await page.evaluate(()=>Object.assign(document.documentElement.dataset,{soulRound:'left',soulLobby:'1'}));
    const panel=page.getByRole('alertdialog');
    prompts.push(await panel.innerText({timeout:4000}));
    await panel.getByRole('button',{name:'立即更新'}).click();
    await page.waitForFunction(()=>window.loaded===2,null,{timeout:4000}).catch(async e=>{
      console.log(prompts,requests,await page.evaluate(()=>[window.loaded,document.body.innerText,{...document.documentElement.dataset}]));throw e;
    });
    assert.equal(prompts.length,1);
    assert.match(prompts[0],/1\.0\.2/);
    assert.deepEqual(requests,['assets/a.js']);
  }finally{await browser?.close();server.close();}
});
