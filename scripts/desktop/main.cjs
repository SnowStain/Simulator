'use strict';
const {app,BrowserWindow,Menu,dialog,session}=require('electron');
const {spawn}=require('node:child_process');
const {createInterface}=require('node:readline');
const path=require('node:path');
const fs=require('node:fs');
const {pathToFileURL}=require('node:url');
const name='ARTINX-Soul';
const splash=pathToFileURL(path.join(__dirname,'start.html')).href;
const game=path.join(process.resourcesPath,'game');
const running=new Map();
const privatePrefs={nodeIntegration:false,contextIsolation:true,sandbox:true,webSecurity:true,webviewTag:false};
let win,child,home,hosting=false,quitting=false,timeout,pending;
app.setName(name);
if(!app.commandLine.hasSwitch('user-data-dir'))
  app.setPath('userData',path.join(app.getPath('appData'),name));
if(process.platform==='win32')app.setAppUserModelId('org.artinx.soul');
function owned(address) {
  try {
    const u=new URL(address);
    return ['http:','ws:'].includes(u.protocol)&&u.hostname==='127.0.0.1'&&!u.username&&!u.password&&
      running.has(Number(u.port));
  } catch {return false;}
}
function safeWindow(window) {
  const web=window.webContents;
  web.on('will-attach-webview',e=>e.preventDefault());
  web.on('will-redirect',(e,url)=>{if(!owned(url))e.preventDefault();});
  web.on('will-navigate',(e,url)=>{
    if(owned(url))return;
    e.preventDefault();
    // IPC and HTTP can arrive in either order. Never navigate to an unannounced port.
    if(window===win&&/^http:\/\/127\.0\.0\.1:\d{1,5}\/(?:#home=\d{1,5})?$/.test(url)){
      pending={url,until:Date.now()+2000};
    }
  });
  web.setWindowOpenHandler(({url})=>{
    if(owned(url)&&/^\/api\/matches\/[^/]+\/video$/.test(new URL(url).pathname))
      return {action:'allow',overrideBrowserWindowOptions:{webPreferences:privatePrefs,autoHideMenuBar:true}};
    return {action:'deny'};
  });
}
function fail(reason) {
  if(quitting)return;
  quitting=true;
  dialog.showErrorBox(name,reason);
  app.quit();
}
function navigate(url){
  if(!win||win.isDestroyed()||!owned(url))return;
  win.loadURL(url).catch(error=>{
    if(!quitting&&error.code!=='ERR_ABORTED')fail('游戏页面加载失败。请关闭后重新打开游戏。');
  });
}
function receive(line) {
  if(!line.startsWith('ARTINX ')||quitting)return;
  let event;
  try {event=JSON.parse(line.slice(7));}catch{return;}
  if(!Array.isArray(event))return;
  const [role,port]=event;
  if(!Number.isInteger(port)||port<1024||port>65535)return;
  if(role==='closed'){
    if(running.get(port)==='host'&&hosting)fail('局域网房间已关闭，请重新打开游戏。');
    running.delete(port);
    return;
  }
  if(!['menu','host','player'].includes(role))return;
  const url='http://127.0.0.1:'+port+'/';
  running.set(port,role);
  if(role==='menu'&&!home){
    clearTimeout(timeout);
    home=url;
    navigate(home);
  }
  if(role==='host')hosting=true;
  if(pending&&new URL(pending.url).origin===new URL(url).origin&&pending.until>Date.now()){
    const target=pending.url;
    pending=null;
    navigate(target);
  }
}
function start() {
  const data=path.join(app.getPath('userData'),'Game');
  fs.mkdirSync(data,{recursive:true});
  const windows=process.platform==='win32';
  const exe=path.join(game,windows?'artinx-player.exe':'artinx-player');
  const env={...process.env,RMUC_USER_DATA:data};
  delete env.ELECTRON_RUN_AS_NODE;
  // Prefer the same origin on every launch so settings in localStorage survive.
  // The engine falls back to a free loopback port if the default is occupied.
  child=spawn(exe,['--desktop'],{
    env,cwd:game,windowsHide:true,stdio:['pipe','pipe','ignore']
  });
  child.stdin.on('error',()=>{});
  createInterface({input:child.stdout}).on('line',receive);
  child.once('error',()=>fail('无法启动内置运行环境。请确认游戏包完整，并检查系统是否允许打开此应用。'));
  child.once('exit',()=>{
    child=null;
    if(quitting)app.quit();
    else fail('本机游戏服务已退出。请检查可用磁盘空间、系统权限和游戏文件完整性。');
  });
  timeout=setTimeout(()=>fail('本机游戏启动超时，请重新打开游戏。'),60000);
}
let asking=false;
async function question(title,detail,action){
  if(asking||!win||win.isDestroyed())return false;
  asking=true;
  try{
    const {askSoul}=await import('./decision.mjs');
    const args=JSON.stringify([title,detail,action,'取消','danger']);
    return await win.webContents.executeJavaScript('('+askSoul.toString()+')(...'+args+')');
  }catch{
    // Keep a way out if the renderer has already crashed.
    return win.isDestroyed()||win.webContents.isCrashed();
  }finally{asking=false;}
}
function requestExit(e){
  if(quitting||!win||win.isDestroyed())return;
  e.preventDefault();
  const detail=hosting?'退出将关闭本机主持的房间，并断开所有玩家。':'退出将结束本机对局并断开联机连接。';
  void question('退出游戏？',detail,'退出游戏').then(ok=>{
    if(ok&&!quitting){quitting=true;app.quit();}
  });
}
if(!app.requestSingleInstanceLock())app.quit();
else {
  app.on('second-instance',()=>{if(win&&!win.isDestroyed()){if(win.isMinimized())win.restore();win.focus();}});
  app.on('browser-window-created',(_,window)=>safeWindow(window));
  app.on('window-all-closed',()=>app.quit());
  app.on('before-quit',e=>{
    if(!quitting&&win&&!win.isDestroyed()){requestExit(e);return;}
    quitting=true;
    if(!child||child.exitCode!==null)return;
    e.preventDefault();
    if(!child.stdin.writableEnded){
      child.stdin.end();
      setTimeout(()=>{if(child)child.kill();},10000).unref();
    }
  });
  app.whenReady().then(async()=>{
    if(process.platform!=='darwin')Menu.setApplicationMenu(null);
    const ses=session.defaultSession;
    const permissions=new Set(['pointerLock','keyboardLock','fullscreen','clipboard-sanitized-write']);
    ses.setPermissionCheckHandler((web,permission,origin)=>permissions.has(permission)&&owned(origin));
    ses.setPermissionRequestHandler((web,permission,reply)=>reply(permissions.has(permission)&&owned(web.getURL())));
    ses.webRequest.onBeforeRequest({urls:['http://*/*','https://*/*','ws://*/*','wss://*/*']},(detail,reply)=>{
      reply({cancel:!owned(detail.url)});
    });
    win=new BrowserWindow({title:name,width:1440,height:900,minWidth:900,minHeight:540,show:false,
      icon:path.join(__dirname,'icon.png'),backgroundColor:'#100b1c',autoHideMenuBar:true,webPreferences:privatePrefs});
    win.on('close',requestExit);
    win.webContents.on('before-input-event',(event,input)=>{
      if(input.type!=='keyDown'||input.isAutoRepeat)return;
      if(input.key==='F11'||(input.alt&&input.key==='Enter')){
        event.preventDefault();win.setFullScreen(!win.isFullScreen());
      }
      if(input.key==='F5'||((input.control||input.meta)&&input.code==='KeyR'))event.preventDefault();
      if((input.control||input.meta)&&input.code==='KeyM'&&home&&!hosting&&win.webContents.getURL()!==home){
        event.preventDefault();
        void question('返回主菜单？','将离开当前页面。','返回主菜单').then(ok=>{if(ok&&!hosting)navigate(home);});
      }
    });
    await win.loadURL(splash);
    win.maximize();
    win.show();
    start();
    if(!fs.existsSync(path.join(path.dirname(process.execPath),'ready')))
      require('./delta.cjs').install(win,'full',()=>{quitting=true;app.quit();},url=>!hosting&&owned(url));
  }).catch(()=>fail('无法初始化游戏窗口，请检查当前账户的应用数据目录。'));
}
