'use strict';
const {app, BrowserWindow, Menu, session, ipcMain, dialog, shell} = require('electron');
const {ask}=require('./panel.cjs');
const path = require('node:path');
const fs = require('node:fs/promises');
const {createHash, X509Certificate} = require('node:crypto');
const {origin, pin} = require('./room.json');
const name = 'ARTINX-Soul Online';
app.setName(name);
app.setPath('userData', path.join(app.getPath('appData'), name));
const types = {'.js':'text/javascript','.css':'text/css','.json':'application/json','.glb':'model/gltf-binary',
  '.bin':'application/octet-stream','.mp3':'audio/mpeg','.m4a':'audio/mp4','.wav':'audio/wav','.png':'image/png','.webp':'image/webp',
  '.webm':'video/webm'};
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const files = new Map();
async function scan(dir) {
  for (const item of await fs.readdir(dir,{withFileTypes:true})) {
    const file = path.join(dir,item.name);
    if (item.isDirectory()) await scan(file);
    const type = types[path.extname(file)];
    if (!type || !item.isFile() || item.name.includes('-custom.')) continue;
    const bytes = await fs.readFile(file);
    files.set(digest(bytes),{file,type});
  }
}
async function reuse() {
  const roots = [path.join(process.resourcesPath,'game')];
  if (process.platform === 'win32' && process.env.LOCALAPPDATA) {
    const versions = path.join(process.env.LOCALAPPDATA,'ARTINX-Soul','Versions');
    for (const v of await fs.readdir(versions,{withFileTypes:true}).catch(()=>[])) {
      if (v.isDirectory() && /^[0-9a-f]{24}$/.test(v.name))
        roots.push(path.join(versions,v.name,'resources','game'));
    }
  }
  if (process.platform === 'darwin') {
    roots.push('/Applications/ARTINX-Soul.app/Contents/Resources/game',
      path.join(path.dirname(app.getPath('exe')),'../../../ARTINX-Soul.app/Contents/Resources/game'));
  }
  for (const root of roots) {
    try {await scan(path.join(root,'frontend','dist','assets'));} catch {}
  }
}
const owned = url => {
  try {return [origin,origin.replace('https:','wss:')].includes(new URL(url).origin);}
  catch {return false;}
};
let win;
async function open() {
  const ses = session.defaultSession;
  ses.setCertificateVerifyProc(({hostname,certificate}, callback)=>{
    let valid = false;
    try {
      const cert = new X509Certificate(certificate.data);
      valid = hostname === new URL(origin).hostname && cert.checkIP(hostname) === hostname &&
        cert.fingerprint256 === pin && Date.parse(cert.validFrom) <= Date.now() && Date.now() <= Date.parse(cert.validTo);
    } catch {}
    callback(valid ? 0 : -2);
  });
  ses.webRequest.onBeforeRequest({urls:['http://*/*','https://*/*','ws://*/*','wss://*/*']},
    (details,reply)=>reply({cancel:!owned(details.url)}));
  const permissions = new Set(['pointerLock','keyboardLock','fullscreen']);
  ses.setPermissionCheckHandler((web,permission,url)=>permissions.has(permission)&&owned(url));
  ses.setPermissionRequestHandler((web,permission,reply)=>reply(permissions.has(permission)&&owned(web.getURL())));
  const ready = reuse();
  ipcMain.handle('artinx-read',async (event,hash)=>{
    if (event.sender !== win.webContents || event.senderFrame !== win.webContents.mainFrame ||
        event.senderFrame.url !== origin+'/' || !/^[0-9a-f]{64}$/.test(hash)) return null;
    await ready;
    const record = files.get(hash);
    if (!record) return null;
    try {
      const bytes = await fs.readFile(record.file);
      if (digest(bytes) === hash) return {bytes,type:record.type};
    } catch {}
    return null;
  });
  win = new BrowserWindow({title:name,width:1440,height:900,backgroundColor:'#100b1c',
    webPreferences:{preload:path.join(__dirname,'preload.cjs'),nodeIntegration:false,contextIsolation:true,sandbox:true}});
  win.webContents.setWindowOpenHandler(()=>({action:'deny'}));
  for (const event of ['will-navigate','will-redirect'])
    win.webContents.on(event,(e,url)=>{
      if(owned(url))return;
      e.preventDefault();
      if(event==='will-navigate'&&url==='https://snowstain.github.io/Simulator/play/')
        void shell.openExternal(url).then(()=>win.close(),()=>ask(win,'无法打开网页',url));
    });
  Menu.setApplicationMenu(Menu.buildFromTemplate([{label:'云房间',submenu:[
    require('./update.cjs').install(origin,()=>win,undefined,undefined,false),
    {label:'读取已有完整版资源…',click:async()=>{
      const result=await dialog.showOpenDialog(win,{title:'选择完整版的 frontend/dist/assets 文件夹',properties:['openDirectory']});
      if(result.canceled)return;
      try {
        await scan(result.filePaths[0]);
        await ask(win,'已读取本地资源','进入云房间时会自动复用。');
      } catch {await ask(win,'读取失败','无法读取资源文件夹。');}
    }},
    {role:'reload'}, {role:'togglefullscreen'}, {role:'quit'}
  ]}]));
  if(require('node:fs').existsSync(path.join(__dirname,'delta.cjs')))
    require('./delta.cjs').install(win,process.platform==='darwin'?'mac':'online',()=>app.quit(),url=>url===origin+'/');
  await win.loadURL(origin+'/');
}
app.on('window-all-closed',()=>app.quit());
if(!app.requestSingleInstanceLock()) app.quit();
else {
  app.on('second-instance',()=>win?.focus());
  app.whenReady().then(open).catch(()=>{dialog.showErrorBox(name,'云房间连接失败，请检查网络和服务器证书。');app.quit()});
}
