'use strict';
// Never ask a remote game page to authorize an app update or external link.
async function ask(win,title,detail,action='知道了',cancel='',kind='notice'){
  const {BrowserWindow}=require('electron');
  const {askSoul}=await import('./decision.mjs');
  const code='('+askSoul.toString()+')(...'+JSON.stringify([title,detail,action,cancel,kind])+')';
  const panel=new BrowserWindow({parent:win,modal:!!win,width:490,height:300,useContentSize:true,
    show:false,frame:false,resizable:false,backgroundColor:'#0f091f',title:'ARTINX-Soul',
    webPreferences:{sandbox:true,contextIsolation:true,nodeIntegration:false}});
  try{
    await panel.loadURL('data:text/html;charset=utf-8,<html lang="zh-CN"><body></body></html>');
    const answer=panel.webContents.executeJavaScript(code);
    const closed=new Promise(resolve=>panel.once('closed',()=>resolve(false)));
    panel.show();
    return await Promise.race([answer,closed]);
  }catch{return false;}
  finally{if(!panel.isDestroyed())panel.destroy();}
}
module.exports={ask};
