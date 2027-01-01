'use strict';
const path=require('node:path'),fs=require('node:fs/promises'),crypto=require('node:crypto');
const {spawn}=require('node:child_process');
const {gunzipSync,inflateRawSync}=require('node:zlib');
const {latestVersion,newer}=require('./update.cjs');
const hash=b=>crypto.createHash('sha256').update(b).digest('hex');
const zip='ARTINX-Soul.zip';
const files={full:zip,online:'ARTINX-Soul-Online.exe',mac:'ARTINX-Soul-Online.app.zip'};
const marker=Buffer.from([0xe3,0x93]);
function blocks(bytes){
  const map=new Map();
  for(let i=0;i<bytes.length;){
    const limit=Math.min(i+524288,bytes.length);
    const found=bytes.subarray(i,limit).indexOf(marker,65536);
    const end=found<0?limit:i+found+2;
    const block=bytes.subarray(i,end);
    map.set(hash(block),block);
    i=end;
  }
  return map;
}
function ranges(version,request=fetch){
  const urls=new Map();
  return async(file,start,length)=>{
    if(!Number.isSafeInteger(start)||start<0||!Number.isSafeInteger(length)||length<=0)throw Error('range');
    const end=start+length-1;
    const origin='https://github.com/SnowStain/Simulator/releases/download/v'+version+'/'+file;
    let url=urls.get(file)||origin;
    for(let hop=0;hop<2;hop++){
      const r=await request(url,{redirect:'manual',signal:AbortSignal.timeout(120000),
        headers:{Range:'bytes='+start+'-'+end,'Accept-Encoding':'identity'}});
      if(r.status===302&&url===origin){
        await r.body?.cancel();
        const target=new URL(r.headers.get('location'));
        if(target.origin!=='https://release-assets.githubusercontent.com'||target.username||target.password||
          !target.pathname.startsWith('/github-production-release-asset/1215006312/'))throw Error('redirect');
        url=target.href;urls.set(file,url);continue;
      }
      if(r.status!==206||!r.headers.get('content-range')?.startsWith('bytes '+start+'-'+end+'/')){
        await r.body?.cancel();throw Error('range response');
      }
      const bytes=Buffer.from(await r.arrayBuffer());
      if(bytes.length!==length)throw Error('length');
      return bytes;
    }
    throw Error('redirect');
  };
}
async function reconstruct(local,index,read){
  const available=blocks(local),parts=[];
  let pos=0;
  for(let i=0;i<index.blocks.length;){
    const [length,key]=index.blocks[i++];
    if(available.has(key)){parts.push(available.get(key));pos+=length;continue;}
    let size=length;
    while(i<index.blocks.length&&!available.has(index.blocks[i][1]))size+=index.blocks[i++][0];
    parts.push(await read(files.online,pos,size));
    pos+=size;
  }
  const body=Buffer.concat(parts);
  if(hash(body)!==index.hash)throw Error('exe digest');
  return body;
}
async function stage(kind,exe,folder,ref,read){
  const [offset,length,digest]=ref;
  const compressed=await read(zip,offset,length);
  if(hash(compressed)!==digest)throw Error('index digest');
  const index=JSON.parse(gunzipSync(compressed,{maxOutputLength:8388608}));
  const mac=kind==='mac';
  const root=mac?path.resolve(exe,'../../..'):path.dirname(exe);
  const next=path.join(folder,'next');
  await fs.mkdir(next,{recursive:true});
  const plan=[];
  if(kind==='online'){
    const bytes=await reconstruct(await fs.readFile(exe),index,read);
    await fs.writeFile(path.join(next,path.basename(exe)),bytes);
    plan.push(index.hash+' '+path.basename(exe));
  }else{
    for(const [name,start,size,raw,key,mode,resource] of index){
      if(!name||name.includes('\\')||name.includes(':')||name.startsWith('/')||name.split('/').includes('..'))throw Error('path');
      const source=path.join(root,name),dest=path.join(next,name);
      const link=mac&&(mode&0o170000)===0o120000;
      let bytes;
      try{bytes=link?await fs.readlink(source,{encoding:'buffer'}):await fs.readFile(source);}catch(e){if(e.code!=='ENOENT')throw e;}
      if(resource&&kind==='full'&&name==='ARTINX-Soul.exe'&&bytes?.length===raw){
        const [offset,encoded]=resource;
        const replacement=Buffer.from(encoded,'base64');
        if(!bytes.subarray(offset,offset+replacement.length).equals(replacement)){
          replacement.copy(bytes,offset);
          if(hash(bytes)===key){
            await fs.writeFile(dest,bytes);
            plan.push(key+' '+name);
            continue;
          }
        }
      }
      if(!bytes||hash(bytes)!==key){
        bytes=inflateRawSync(await read(files[kind],start,size),{maxOutputLength:Math.max(raw,1)});
        if(bytes.length!==raw||hash(bytes)!==key)throw Error('file digest');
      }else if(!mac)continue;
      await fs.mkdir(path.dirname(dest),{recursive:true});
      if(link)await fs.symlink(bytes.toString(),dest);
      else await fs.writeFile(dest,bytes,{mode:mac?mode&0o777:0o644});
      plan.push(key+' '+name);
    }
  }
  if(mac){
    await fs.rename(next,path.join(folder,'next.app'));
    return ['/bin/sh',['-c',macInstall,'update',String(process.pid),root,folder]];
  }
  await fs.writeFile(path.join(folder,'files.txt'),plan.join('\n'));
  const helper=path.join(folder,'Apply.exe');
  await fs.copyFile(path.join(__dirname,'Apply.exe'),helper);
  return [helper,[String(process.pid),exe]];
}
const macInstall='while kill -0 "$1" 2>/dev/null; do sleep 0.2; done\n'+
  'mv "$2" "$3/previous.app" || exit 1\n'+
  'if mv "$3/next.app" "$2" && /usr/bin/open "$2"; then exit 0; fi\n'+
  'if test -e "$2"; then mv "$2" "$3/failed.app"; fi\n'+
  'mv "$3/previous.app" "$2" && /usr/bin/open "$2"';
function install(win,kind,quit,allowed){
  const {ask}=require('./panel.cjs');
  const {app}=require('electron');
  const exe=kind==='online'?process.env.ARTINX_ONLINE_LAUNCHER:process.execPath;
  if(!exe)return;
  let ready,busy=false,asking=false,skipped='';
  async function check(){
    if(busy||ready||win.isDestroyed())return;
    busy=true;
    let folder;
    try{
      const info=await latestVersion(undefined,true);
      if(!info.delta||!newer(info.version,app.getVersion())||info.version===skipped)return;
      const parent=kind==='mac'?path.resolve(exe,'../../../..'):app.getPath('userData');
      folder=await fs.mkdtemp(path.join(parent,'.soul-update-'));
      const command=await stage(kind,exe,folder,info.delta[kind],ranges(info.version));
      ready={command,folder,version:info.version};
    }catch(e){
      if(folder)await fs.rm(folder,{recursive:true,force:true}).catch(()=>{});
      console.warn('Update unavailable',e.name);
    }finally{busy=false;}
  }
  async function offer(){
    if(!ready||asking||win.isDestroyed()||!win.isFocused()||!allowed(win.webContents.getURL()))return;
    asking=true;
    try{
      const ok=await win.webContents.executeJavaScript("(()=>{const s=document.documentElement.dataset;return s.soulRound==='left'&&s.soulLobby==='1'&&!s.soulUpgrade&&!s.soulChecking})()");
      if(!ok||!ready||win.isDestroyed())return;
      const {version,command,folder}=ready;
      const accepted=await ask(win,'更新到 '+version+'？','更新包已下载。确认后游戏会自动重启。','立即更新','稍后','update');
      if(win.isDestroyed()||!allowed(win.webContents.getURL()))return;
      if(!accepted){skipped=version;ready=null;await fs.rm(folder,{recursive:true,force:true});return;}
      const child=spawn(command[0],command[1],{detached:true,cwd:folder,stdio:'ignore',windowsHide:true});
      child.once('error',()=>ask(win,'更新失败','无法启动更新程序，当前版本仍可使用。'));
      child.once('spawn',()=>{child.unref();quit();});
    }catch(e){console.warn('Update prompt',e.name);}
    finally{asking=false;}
  }
  void check();
  const timer=setInterval(check,120000),prompt=setInterval(offer,1000);
  win.once('closed',()=>{clearInterval(timer);clearInterval(prompt);});
}
module.exports={install,blocks,ranges,stage,reconstruct};
