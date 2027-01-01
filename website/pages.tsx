import mediaFile from './media.cjs';
import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {Signature,Wordmark,Orbit} from '../frontend/src/player/Identity';
import {ArrowDownToLine,ChevronRight,ChevronLeft,ArrowUpRight,ArrowUp,Monitor,Smartphone,Play,Users,Maximize2,X,Keyboard,Gamepad2} from 'lucide-react';
import fs from 'node:fs';
import assert from 'node:assert/strict';
import {verify} from '../scripts/online/update.cjs';
import {Header,HomeGuide,Library,Handbook} from './handbook';
import {createHash} from 'node:crypto';
import localMobile from '../scripts/android-release.json';
import pkg from '../package.json';


const out = 'build/pages/';
const repo = pkg.homepage;
const home = 'https://snowstain.github.io/Simulator/';
const play = './play/';
const room = 'https://111.170.46.186:62719/';
const official = 'https://space.bilibili.com/zh-Hans/645940972';
import catalog from '../player/catalog.json';
const drive = catalog['drive/models'];
const ids = drive.seasons['2027'].legal_models;
const first = [2733,2734,2735,2711,2764,2771];
const models = [...first.filter(id=>ids.includes(id)),...ids.filter(id=>!first.includes(id))]
  .map(id=>drive.models[String(id) as keyof typeof drive.models]);
const guide = [
  ['RMUL 3V3 全场','3V3，先抢哪个点？','选「RMUL · 3V3」，驾驶 3 号步兵抢中场。看一眼两侧控制区的颜色，队友守住中路后就去补边路。'],
  ['安卓离线训练','没网也能打完整一局','安装安卓完整包，在机库点「开始游戏」。3V3 可以驾驶重装和步兵，7 号哨兵由 AI 操作。想自己开哨兵就选 5V5。'],
  ['RMUC 5V5 哨兵姿态','转弯时也能切姿态','在 5V5 驾驶 7 号哨兵，左手保持移动，右手按住「姿态」滑向进攻、防御或移动，松开确认。滑回中心可取消。'],
];

type Asset = {name:string, size:number, digest:string, browser_download_url:string, state:string};
async function readRelease(){
  // Resolve each link once at publication. The public page makes no GitHub API calls.
  const endpoint = 'https://api.github.com/repos/SnowStain/Simulator/releases/latest';
  const release = process.argv[2] ? JSON.parse(fs.readFileSync(process.argv[2],'utf8')) :
    await fetch(endpoint,{headers:{Accept:'application/vnd.github+json',
      ...(process.env.GITHUB_TOKEN ? {Authorization:'Bearer '+process.env.GITHUB_TOKEN} : {})}})
    .then(r=>{assert.ok(r.ok,'GitHub Release HTTP '+r.status);return r.json()});
  assert.equal(release.draft,false);
  assert.equal(release.prerelease,false);
  assert.match(release.tag_name,/^v[0-9]+\.[0-9]+\.[0-9]+$/);
  return {release:release.assets as Asset[],tag:release.tag_name as string};
}
const {release,tag}=await readRelease();
function assetInfo(name:string){
  const file = release.find(asset=>asset.name===name);
  assert.ok(file && file.state==='uploaded' && file.size>0, 'Missing release asset '+name);
  assert.match(file.digest,/^sha256:[0-9a-f]{64}$/);
  assert.equal(file.browser_download_url,repo+'/releases/download/'+tag+'/'+name);
  return {size:file.size, hash:file.digest.slice(7), href:file.browser_download_url};
}
async function manifest(name:string,local?:string){
  const {href,hash,size}=assetInfo(name);
  assert.ok(size<=4096,name);
  const raw=local?fs.readFileSync(local):await fetch(href).then(async r=>{
    assert.ok(r.ok,name+' HTTP '+r.status);
    return Buffer.from(await r.arrayBuffer());
  });
  assert.equal(createHash('sha256').update(raw).digest('hex'),hash);
  return JSON.parse(raw.toString('utf8'));
}
const desktop=await manifest('desktop-release.json',process.argv[4]);
assert.equal('v'+verify(desktop),tag,'Desktop signature and release tag must match');
const mobile=await manifest('android-release.json',process.argv[3]);
assert.equal(mobile.package,localMobile.package);
assert.ok(Number.isSafeInteger(mobile.versionCode)&&mobile.versionCode>0);
assert.equal(mobile.versionName,desktop.version+'-mobile.'+mobile.versionCode);
const apkName='ARTINX-Soul-mobile.'+mobile.versionCode+'.apk';
const apk=assetInfo(apkName);
if(tag!=='v0.8.3'||mobile.apk){
  assert.equal(mobile.apk.name,apkName);
  assert.equal(mobile.apk.size,apk.size);
  assert.equal(mobile.apk.digest,'sha256:'+apk.hash);
}
const packages = [
  ['Windows 完整版 ZIP', 'Windows x64', '完整解压，双击 ARTINX-Soul.exe', 'ARTINX-Soul.zip', desktop.version, 'ZIP'],
  ['Windows 安装版', 'Windows x64', '安装后双击桌面图标启动', 'ARTINX-Soul-Setup.exe', desktop.version, 'EXE'],
  ['macOS 线上版', 'Apple 芯片与 Intel', '云房间专用，未签名、未公证', 'ARTINX-Soul-Online.app.zip', desktop.version, 'ZIP'],
  ['Android', 'Android 8.0 及以上', '离线训练、局域网和云房间', apkName, mobile.versionName, 'APK'],
];
const assets=packages.map(([,,,name])=>assetInfo(name));
const archive='ARTINX-Soul-Web.tar.gz';
if(process.env.GITHUB_OUTPUT&&release.some(a=>a.name===archive)){
  const {href,hash}=assetInfo(archive);
  fs.appendFileSync(process.env.GITHUB_OUTPUT,'web_url='+href+'\nweb_hash='+hash+'\n');
}
const description='ARTINX-Soul 是支持 RMUL 3V3 和 RMUC 5V5 的 机器人对抗模拟器。在浏览器里选车、驾驶、与 AI 对战，或加入云房间和队友联机。';
function Page(){return <html lang="zh-CN"><head>
  <meta charSet="utf-8"/><meta name="viewport" content="width=device-width, initial-scale=1"/>
  <title>ARTINX-Soul · 机器人对抗模拟器</title>
  <meta name="theme-color" content="#0f091f"/><meta name="description" content={description}/>
  <meta property="og:title" content="ARTINX-Soul · 机器人对抗模拟器"/><meta property="og:description" content={description}/>
  <meta property="og:image" content={home+mediaFile('game0.png')}/><link rel="canonical" href={home}/>
  <link rel="icon" href="favicon.svg"/><link rel="stylesheet" href="site.css?v=1.4.0"/><script defer src="site.js"/>
</head><body id="top">
  <Header/>
  <main>
    <section className="cover"><div className="rays"/><div className="wrap hero">
      <div className="pitch">
        <div className="eyebrow"><i/>ROBOMASTER <span>/</span> 2027</div>
        <h1><span className="sr">ARTINX-Soul </span><Wordmark/>机器人对抗模拟器</h1>
        <p>高校联盟赛 3V3 上线。<br/>选步兵抢点，或切到 5V5 指挥无人机。</p>
        <div className="actions">
          <a className="primary" href={play}><Play size={20} fill="currentColor"/>开始游戏</a>
          <a className="secondary" href="#download"><ArrowDownToLine size={19}/>下载客户端</a>
        </div>
        <div className="support"><Keyboard size={17}/>键鼠<Smartphone size={15}/>触控<span/>网页试玩 v{desktop.version}</div>
        <a className="roomlink" href="#online"><Users size={17}/>创建或加入线上房间<ChevronRight size={16}/></a>
      </div>
      <div className="bay" role="region" aria-label="机体展示">
        <Orbit/><div className="base"/><div className="shadow"/>
        <div aria-live="polite">{models.map(({slot:id,name,focus},i)=>
          <figure key={id} hidden={i!==0}>
            <img src={mediaFile(id+'.webp')} width="1300" height="1050" alt={name+'，'+focus} fetchPriority={i?'low':'high'}/>
            <figcaption><div><small>{i+1} / {models.length}</small><strong>{name}</strong><em>机体编号 {id}　/　2027</em></div></figcaption>
          </figure>)}</div>
        <div className="switch">
          <button data-dir="-1" aria-label="上一台机体"><ChevronLeft/></button>
          <select aria-label="选择机体" defaultValue="">
            <option value="">全部机体</option>
            {models.map(({slot,name},idx)=><option key={slot} value={idx}>{name}</option>)}
          </select>
          <button data-dir="1" aria-label="下一台机体"><ChevronRight/></button>
        </div>
      </div>
    </div></section>
    <HomeGuide/>
    <section id="intro" className="wrap section">
      <div><div className="eyebrow"><i/>GAMEPLAY</div><h2>从 3V3 开始</h2>
        <div className="modes">{guide.map(([caption,title,body],i)=>
          <button key={caption} aria-pressed={!i} data-mode={i}><b>{title}</b><ChevronRight size={18}/><span>{body}</span></button>
        )}</div>
      </div>
      <div className="shots">{guide.map(([caption],i)=>
        <figure key={caption} hidden={!!i}>
          <button aria-label={'放大'+caption+'截图'}><img src={mediaFile('game'+i+'.png')} alt={'ARTINX-Soul · '+caption} loading="lazy"/><Maximize2 size={19}/></button>
          <figcaption><Gamepad2 size={18}/>游戏实录　/　{caption}</figcaption>
        </figure>)}</div>
      <dialog className="viewer" aria-label="游戏实录"><form method="dialog"><button aria-label="关闭大图"><X/></button></form><img alt=""/></dialog>
    </section>
    {tag==='v0.8.3'&&<p className="wrap">当前公开试玩为 0.8.3。指南与演示使用 0.8.4 的同屏选车界面，旧版在「编辑阵容与外观」中换车。</p>}
    <Library/>
    <section id="download"><div className="wrap">
      <div className="eyebrow"><i/>DOWNLOAD</div>
      <div className="title-row"><h2>下载游戏</h2><a href={repo+'/releases'}>版本记录<ArrowUpRight size={16}/></a></div>
      <p>V1.4.0 支持同时开放 10 间云房。直接选择房间，或自定义房间名、赛制和加入方式。开启邀请后，把系统生成的六位邀请码分享给队友。</p>
      <p>Windows 两种格式都包含完整游戏，支持单人训练、局域网和云房间。任选一个下载即可。</p><div className="downloads">{packages.map(([name,os,note,file,version,type],i)=>{
        const {size,hash,href}=assets[i];
        return <article key={file}>
          <div className="platform">{type==='APK'?<Smartphone/>:<Monitor/>}<h3>{name}</h3></div>
          <div className="version">v{version}</div><p>{os}<br/>{note}</p>
          <a className="get" aria-label={'下载 '+name+' '+type} href={href} download={file}><ArrowDownToLine size={18}/>下载 {type}<small>{(size/1e6).toFixed(1)} MB</small></a>
          <details><summary>SHA-256 校验值</summary><code>{hash}</code></details>
        </article>
      })}</div>
      <div id="online"><div><h3>云房间联机</h3><p>直接进入列表，公开房点击即可加入，邀请房输入六位邀请码。<a href="./online.html">查看联机步骤</a></p><p>服务器使用自签发证书，浏览器会提示证书风险。也可使用上方的桌面或安卓客户端。</p></div>
        <a className="secondary" href={room} rel="noreferrer">打开云房间<ArrowUpRight size={18}/></a></div>
    </div></section>
    <section className="wrap help" id="guide"><div><div className="eyebrow"><i/>FAQ</div><h2>常见问题</h2></div><div>
      <details><summary>单人训练需要安装或登录吗？</summary><p>直接点「开始游戏」进入机库，无需账号。浏览器需要支持 WebGL 2 和 WebAssembly。首次进入会加载模型、场地和音频，建议使用 Wi-Fi。手机竖着打开也会自动排成横屏。把手机横过来，两手就能分别操作摇杆和开火键。</p></details>
      <details><summary>怎样和队友联机？单人训练会保存回放吗？</summary><p>网页单人训练在本机运行，使用简易 AI，不保存比赛回放。在机库点「线上房间」即可<a href="#online">创建房间或加入对局</a>。本地回放与导出功能见<a href="./replay.html">回放指南</a>。</p></details>
      <details><summary>怎么判断一局比赛的胜负？</summary><p>联盟赛双方各有 600 点。每占领一处控制区，每秒扣对方 1 点，己方机器人阵亡一次扣己方 10 点。超级对抗赛先摧毁对方基地即可获胜，双方基地都在时，时间到先比较控制度。<a href="./match.html">查看 2027 赛季规则说明</a></p></details>
      <details><summary>画面卡顿或加载失败怎么办？</summary><p>请检查浏览器是否开启图形加速，关闭其他占用显卡的应用后刷新。仍然无法进入时，请在<a href={repo+'/issues'}> GitHub Issues </a>附上设备型号、浏览器版本和出错画面。</p></details>
    </div></section>
  </main>
  <footer><div className="wrap">
    <div className="credits" id="contact">
      <p><strong>特别鸣谢 <a href="https://github.com/RM-Arena/Arena-1">ARENA-1<ArrowUpRight size={15}/></a> 的开发者和贡献者。</strong>开发 ARTINX-Soul 时，我们借鉴了你们的仿真设计思路和软件架构。</p>
      <p className="contact">个人微信 <strong>KirinLintl</strong></p>
    </div>
    <Signature/><span>南方科技大学 ARTINX 战队</span>
    <a href={official}>战队 B 站<ArrowUpRight size={15}/></a><a href="notices.txt">第三方声明</a><a href="#top" aria-label="返回顶部"><ArrowUp size={19}/></a></div>
  </footer>
</body></html>}
fs.mkdirSync(out,{recursive:true});
fs.writeFileSync(out+'index.html','<!doctype html>'+renderToStaticMarkup(<Page/>));
for(const ext of ['js','css']) fs.copyFileSync('website/pages.'+ext,out+'site.'+ext);
fs.copyFileSync('frontend/public/favicon.svg',out+'favicon.svg');
fs.copyFileSync('THIRD_PARTY_NOTICES.md',out+'notices.txt');
for(const file of [...models.map(({slot:id})=>id+'.webp'),...guide.map((_,i)=>'game'+i+'.png'),'gameplay.mp4','menu.png','ready.png','drive.png','touch.png','overview.png']){
  // Keep bookmarked media links working while each new page uses immutable URLs.
  fs.copyFileSync('website/media/'+file,out+mediaFile(file));
  fs.copyFileSync('website/media/'+file,out+file);
}
fs.writeFileSync(out+'files.json',JSON.stringify(Object.fromEntries(packages.map((pkg,i)=>[pkg[3],assets[i].hash]))));
Handbook(out,home);
for(const [name,info] of [['android',mobile],['desktop',desktop]] as const){
  const json=JSON.stringify(info);
  fs.writeFileSync(out+name+'-release.json',json);
  const dir=out+'api/room/'+name+'/';
  fs.mkdirSync(dir,{recursive:true});
  fs.writeFileSync(dir+'release.json',json);
}
