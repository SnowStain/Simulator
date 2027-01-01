/// <reference types="vite/client" />
import {nativeHandset,offline,touch,webBuild,playerWindow} from './mobile/device';

import {listenForUpdates} from './decision.mjs';

type PhoneScreen=ScreenOrientation & {lock?:(orientation:'landscape')=>Promise<void>};

// Keep a single game document across rotations. Its viewport units, dialogs,
// WebGL buffers and pointer coordinates all use the same landscape axes.
function landscape(){
  const root=document.getElementById('root')!;
  const splash=root.firstElementChild;
  root.style.cssText='position:fixed;inset:env(safe-area-inset-top) env(safe-area-inset-right) env(safe-area-inset-bottom) env(safe-area-inset-left);overflow:hidden';
  const frame=document.createElement('iframe');
  frame.id='soul-landscape';
  frame.title=document.title;
  frame.style.cssText='position:absolute;left:0;top:0;border:0;transform-origin:0 0';
  const fit=()=>{
    const w=root.clientWidth,h=root.clientHeight;
    frame.style.width=Math.max(w,h)+'px';
    frame.style.height=Math.min(w,h)+'px';
    frame.style.transform=w<h?'translateX('+w+'px) rotate(90deg)':'none';
  };
  fit();
  new ResizeObserver(fit).observe(root);
  root.replaceChildren(frame);

  const orientation=screen.orientation as PhoneScreen|undefined;
  const lock=async()=>{
    try{await orientation?.lock?.('landscape');}
    catch{/* The rotated viewport also works without a native orientation lock. */}
  };
  void lock();
  document.addEventListener('fullscreenchange',()=>{
    if(document.fullscreenElement)void lock();
  });
  frame.addEventListener('load',()=>{
    // Fullscreen needs a user gesture. Never consume a tap or force reentry on exit.
    const game=frame.contentDocument;
    const fullscreen=(event:MouseEvent)=>{
      if(!event.isTrusted||(event.target as Element).closest('input,select,textarea,label'))return;
      game?.removeEventListener('click',fullscreen,true);
      if(orientation?.lock&&document.fullscreenEnabled&&!document.fullscreenElement&&root.clientWidth<root.clientHeight)
        void document.documentElement.requestFullscreen().catch(()=>{});
    };
    game?.addEventListener('click',fullscreen,true);
  },{once:true});
  if(import.meta.env.DEV){
    // The development server injects its own React refresh bootstrap.
    frame.src=location.href;
    return;
  }
  // Start only our entry module in a fresh same-origin document. No second
  // page request, login or game instance. The outer page owns navigation.
  const game=frame.contentDocument!;
  game.open();
  game.write('<!doctype html><html lang="zh-CN"><head><base target="_top"></head><body style="margin:0"><div id="root"></div></body></html>');
  game.close();
  if(splash)game.getElementById('root')!.append(splash);
  const script=game.createElement('script');
  script.type='module';
  script.src=import.meta.url;
  game.head.append(script);
}

// The APK's LAN and training pages share a landscape WebView. A second
// viewport is only needed for browsers that have to handle rotation.
if(touch&&!nativeHandset&&(webBuild||!offline)&&window===window.top&&Math.min(screen.width,screen.height)<=810)landscape();
else {
  listenForUpdates(playerWindow());
  void import('./main');
}
