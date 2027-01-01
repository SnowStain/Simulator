'use strict';
// Loaded by the legacy desktop package only. Keep its original entry intact.
const {app} = require('electron');
const {ask}=require('./panel.cjs');
app.whenReady().then(async() => {
  const hold=()=>{};
  app.on('window-all-closed',hold);
  const choice=await ask(undefined,'选择游戏模式','云房间会自动更新，也可打开原版主菜单。','云房间','原版主菜单','mode');
  app.removeListener('window-all-closed',hold);
  if (choice===true) require('./main.cjs');
  else if (choice==='original') require('../main.cjs');
  else app.quit();
});
