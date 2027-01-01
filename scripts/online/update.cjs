'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const https = require('node:https');
const version = '1.4.0';
const publicKey = fs.readFileSync(path.join(__dirname,'public.pem'));
const product = 'ARTINX-Soul Online';
const releases = 'https://github.com/SnowStain/Simulator/releases/latest';
const manifest = releases+'/download/desktop-release.json';
const maxBytes = 4096;

function newer(latest, current) {
  const valid = /^(0|[1-9]\d{0,5})\.(0|[1-9]\d{0,5})\.(0|[1-9]\d{0,5})$/;
  if (typeof latest !== 'string' || !valid.test(latest) || !valid.test(current)) throw Error('版本信息有误');
  const local = current.split('.').map(Number);
  for (const [i,value] of latest.split('.').map(Number).entries()) {
    if (value!==local[i]) return value>local[i];
  }
  return false;
}

function verify(info, key=publicKey) {
  const body = Buffer.from(JSON.stringify({product,version:info.version}));
  if (info.product!==product || !crypto.verify(null,body,key,Buffer.from(info.signature,'base64')))
    throw Error('版本签名不正确');
  return info.version;
}

// GitHub routes latest through a tag and then to this repository's release CDN.
// Keep this in Node. The renderer's session accepts only the pinned room.
function redirect(from, location) {
  const to = new URL(location,from);
  if (to.username || to.password || to.hash || from.hostname!=='github.com') throw Error('版本地址有误');
  const tag = from.href===manifest && to.origin==='https://github.com' && !to.search &&
    /^\/SnowStain\/Simulator\/releases\/download\/v\d+\.\d+\.\d+\/desktop-release\.json$/.test(to.pathname);
  const asset = to.origin==='https://release-assets.githubusercontent.com' &&
    /^\/github-production-release-asset\/1215006312\/[a-zA-Z0-9-]+$/.test(to.pathname);
  if (!tag && !asset) throw Error('版本地址有误');
  return to;
}

async function latestVersion(get=https.get,details=false) {
  const signal = AbortSignal.timeout(10000);
  let url = new URL(manifest);
  for (let hop=0;hop<=2;hop++) {
    const response = await new Promise((resolve,reject)=>{
      get(url,{signal,agent:false,headers:{'User-Agent':'ARTINX-Soul-Online/'+version}},resolve).on('error',reject);
    });
    try {
      if (response.statusCode===302 && response.headers.location && hop<2) {
        url=redirect(url,response.headers.location);
        continue;
      }
      if (response.statusCode!==200 || Number(response.headers['content-length'])>maxBytes)
        throw Error('读取版本失败');
      const parts=[];
      let size=0;
      for await (const part of response) {
        size+=part.length;
        if (size>maxBytes) throw Error('版本信息过长');
        parts.push(part);
      }
      const info=JSON.parse(Buffer.concat(parts).toString('utf8'));
      const latest=verify(info);
      if(!details)return latest;
      if(info.delta&&!crypto.verify(null,Buffer.from(JSON.stringify([product,latest,info.delta])),publicKey,Buffer.from(info.deltaSignature,'base64')))
        throw Error('增量清单签名不正确');
      return info;
    } finally {
      response.destroy();
    }
  }
  throw Error('版本地址有误');
}

function install(origin, getWindow, {ask,shell}={ask:require('./panel.cjs').ask,shell:require('electron').shell}, read=latestVersion,automatic=true) {
  let busy=false, checked=false;
  const say=message=>ask(getWindow(),'桌面更新',message);
  async function check(manual=false) {
    if (busy) return;
    busy=true;
    try {
      const latest=await read();
      if (getWindow().isDestroyed()) return;
      checked=true;
      if (!newer(latest,version)) {
        if (manual) await say('当前桌面版本 '+version+' 已是最新版。');
        return;
      }
      const accepted=await ask(getWindow(),'发现新版本 '+latest,'当前桌面版本 '+version+'。将在系统浏览器打开 GitHub 发布页。','查看更新','稍后','update');
      if (accepted && !getWindow().isDestroyed()) await shell.openExternal(releases);
    } catch (error) {
      // Response errors may include temporary signed download URLs.
      console.warn('Desktop version',error.name);
      if (manual && !getWindow().isDestroyed()) await say('未能检查版本，请稍后重试。');
    } finally { busy=false; }
  }
  getWindow().webContents.on('did-finish-load',()=>{
    if (automatic && !checked && getWindow().webContents.getURL()===origin+'/') void check();
  });
  return {label:'检查桌面更新 · '+version,click:()=>check(true)};
}
module.exports={install,verify,newer,version,product,latestVersion};
