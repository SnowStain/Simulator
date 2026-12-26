import {chromium} from 'playwright';
import {fileURLToPath} from 'node:url';
import {readFileSync} from 'node:fs';
const out=path=>new URL('../../build/dual-heavy/'+path,import.meta.url);
const frames=JSON.parse(readFileSync(out('source/index.json'),'utf8')).frames;
const browser=await chromium.launch({headless:true,channel:'msedge'});
try{
  const page=await browser.newPage({viewport:{width:1680,height:900}});
  await page.goto(out('source/index.json').href);
  const model=(key,label,time)=>[out('views/'+key+'.jpg').href,label,time];
  const original=f=>[out('source/'+f.file).href,f.label,f.seconds.toFixed(2)+' s'];
  async function sheet(path,title,sub,rows,n=3){
    const html=`<!doctype html><meta charset="utf-8"><style>
      *{box-sizing:border-box}
      body{font-family:"Microsoft YaHei",sans-serif;margin:0;padding:34px 42px 32px;background:#fafbfc;color:#18232f}
      header{display:flex;align-items:center;gap:26px;padding-bottom:26px;border-bottom:2px solid #223140}
      header b{font:bold 22px Arial;color:white;background:#18232f;letter-spacing:1px;padding:12px 17px;transform:skewX(-8deg)}
      b em{color:#c0f450}h1{margin:0;font-size:36px;letter-spacing:1px}
      header span{margin-left:auto;font-size:20px;color:#56616a}
      h3{display:flex;align-items:center;gap:14px;font-size:23px;margin:20px 0 14px}
      h3 i{width:8px;height:23px;background:#a5d33a;transform:skewX(-9deg)}
      main{display:grid;grid-template-columns:repeat(${n},1fr);gap:20px;padding:0 0 2px}
      img{width:100%;display:block;border-radius:6px}
      figure{margin:0}
      figcaption{display:flex;justify-content:space-between;align-items:center;padding:12px 0;font-size:${n===3?23:18}px;font-weight:700}
      time{font:normal ${n===3?19:16}px Consolas,monospace;color:#4b5966}
      </style>
      <header><b>ARTINX <em>/</em> SOUL</b><h1>${title}</h1><span>${sub}</span></header>
      ${rows.map(([label,cards])=>'<h3><i></i>'+label+'</h3><main>'+cards.map(([src,text,t])=>'<figure><img src="'+src+'"><figcaption>'+text+'<time>'+t+'</time></figcaption></figure>').join('')+'</main>').join('')}`;
    await page.setContent(html);
    await page.evaluate(async()=>{await document.fonts.ready;await Promise.all([...document.images].map(i=>i.decode()))});
    await page.screenshot({path:fileURLToPath(out(path+'.jpg')),type:'jpeg',quality:95,fullPage:true});
  }
  await sheet('overview','华农26双臂魔改','四轮独立转向　 /　 每臂 7 轴　 /　 双夹爪',[
    ['收纳与伸展　·　按视频姿态拟合',[
      model('folded','默认收纳','00.00 s'),model('ready','起身屈肘','02.40 s'),model('wide','双臂平展','59.40 s')]],
    ['胸前装配　·　按指定动作演示，计时从工位开始',[
      model('grasp','两侧同时夹紧','1.60 s'),model('seat','回拉至胸口','3.85 s'),model('mounted','松爪后随躯干转动','6.00 s')]],
    ['四级兑换　·　双臂各持一枚能量单元，按项目双核心机构演示',[
      model('insert','双销插入到位','2.60 s'),model('flip','抬升后翻转','4.50 s'),model('clear','确认后依次撤手','7.60 s')]],
  ]);
  const sources=[0,2.4,27.6].map(t=>original(frames.find(f=>f.seconds===t)));
  await sheet('comparison','华农26双臂魔改','华南农业大学工程机器人　 /　 实拍与模型对照',[
    ['视频原帧',sources],['三维运动模型',[
      model('fold-front','低位收纳','00.00 s'),model('ready','屈肘伸展','02.40 s'),model('stowed','双单元入仓','27.60 s')]],
  ]);
  await sheet('exchange','华农26双臂魔改','四级兑换　 /　 双核心协同',[
    ['视频近景　·　画面左侧先松开，右侧保持夹持',[16.9,19.5,20.1].map(t=>original(frames.find(f=>f.seconds===t)))],
    ['双核心到位起计 45 s　·　φ 70°，α ±15°　·　6.15 s 模拟确认，配对步骤最大时差 0.33 s',[
      model('pins','对准两枚装配销','0.60 s'),model('flip','双臂翻转','4.50 s'),model('release','左爪先松，右爪仍持握','6.54 s')]],
  ]);
  await sheet('source-frames','华农26双臂魔改','华南农业大学工程机器人　 /　 1920 × 1080　 /　 30 fps',[
    ['收纳、展开与起身',frames.slice(0,8).map(original)],
    ['双臂协同与抓取',frames.slice(8,16).map(original)],
    ['回收、兑换与双臂平展',frames.slice(16).map(original)],
  ],4);
}finally{await browser.close()}
