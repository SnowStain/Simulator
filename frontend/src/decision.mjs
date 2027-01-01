/** Self-contained so the desktop shell can render the same panel before the game loads. */
export function askSoul(title, detail, action, cancel='取消', kind='notice') {
  if(document.querySelector('dialog.soul-choice'))return Promise.resolve(false);
  const panel=document.createElement('dialog');
  panel.className='soul-choice';
  panel.setAttribute('role','alertdialog');
  panel.setAttribute('aria-labelledby','soul-choice-title');
  panel.setAttribute('aria-describedby','soul-choice-detail');
  panel.innerHTML=`<style>
    dialog.soul-choice{box-sizing:border-box;position:fixed;inset:0;margin:auto;padding:0;width:min(444px,calc(100vw - 32px));max-width:none;max-height:calc(100dvh - 24px);overflow:auto;color:#faf8ff;background:radial-gradient(ellipse at 100% 0%,#42297380,transparent 65%),#19132b;border:1px solid #b79bff54;border-radius:12px;box-shadow:0 24px 88px #060210a6;font:16px/1.5 "Segoe UI","PingFang SC","Microsoft YaHei",sans-serif;text-align:left;overscroll-behavior:contain}
    .soul-choice::backdrop{background:#090617a6;backdrop-filter:blur(5px)}
    .soul-choice article{padding:28px;overflow-wrap:anywhere;background:linear-gradient(112deg,#afff00 0 40px,#784cf6 41px,transparent 85%) top left/100% 3px no-repeat}
    .soul-choice header{display:flex;align-items:center;gap:13px}
    .soul-choice svg{box-sizing:content-box;flex:none;width:23px;height:23px;padding:10px;border-radius:10px;background:#784cf633;color:#ccbaff}
    .soul-choice:is([data-kind="danger"],[data-kind="delete"]) svg{background:#ff80651c;color:#ff9b89}
    .soul-choice h2{margin:0;font-weight:700;font-family:inherit;font-size:23px;line-height:1.35;color:inherit}
    .soul-choice p{margin:16px 0 25px;font:inherit;font-size:15px;line-height:1.7;white-space:pre-line;color:#d4cbe9}
    .soul-choice .choice-actions{display:flex;gap:12px}
    .soul-choice button{box-sizing:border-box;flex:1;display:flex;align-items:center;justify-content:center;min-height:46px;padding:8px;border:1px solid #c2abff50;border-radius:6px;color:#e3dbfc;background:#2a2042;font:inherit;font-weight:600;cursor:pointer;touch-action:manipulation;transition:background .16s}
    .soul-choice button:last-child{background:#7142e8;border-color:#996fff;color:white}
    .soul-choice button:hover{background:#402580}
    .soul-choice button:last-child:hover{background:#8052f6}
    .soul-choice button:active{filter:brightness(1.17)}
    .soul-choice button:focus-visible{outline:2px solid #afff00;outline-offset:3px}
    @media(max-height:380px),(max-width:420px){.soul-choice article{padding:18px 20px}.soul-choice h2{font-size:20px}.soul-choice p{margin:10px 0 16px;font-size:14px}.soul-choice button{font-size:15px}}
    @media(prefers-reduced-motion:no-preference){.soul-choice[open]{animation:soul-choice-in .2s ease-out}.soul-choice::backdrop{animation:soul-dim .16s ease-out}}
    @keyframes soul-choice-in{from{opacity:0;transform:translateY(12px)}}
    @keyframes soul-dim{from{opacity:0}}
  </style><article><header><svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path/></svg><h2 id="soul-choice-title"></h2></header>
  <p id="soul-choice-detail"></p><div class="choice-actions"><button type="button"></button><button type="button"></button></div></article>`;
  panel.dataset.kind=kind;
  panel.querySelector('path').setAttribute('d',kind==='danger'?'M10 3H4v18h6M9 12h12m-5-5 5 5-5 5':
    kind==='delete'?'M3 6h18M9 6V3h6v3M5 6l1 15h12l1-15M10 10v7m4-7v7':
    kind==='update'?'M12 3v12m-5-5 5 5 5-5M4 16v5h16v-5':'M12 22a10 10 0 1 1 0-20 10 10 0 1 1 0 20M12 11v5m0-9v.3');
  panel.querySelector('h2').textContent=title;
  panel.querySelector('p').textContent=detail;
  const [back,accept]=panel.querySelectorAll('button');
  back.textContent=cancel;
  if(!cancel)back.remove();
  accept.textContent=action;
  const previous=document.activeElement;
  if(document.pointerLockElement)document.exitPointerLock();
  document.body.append(panel);
  return new Promise(resolve=>{
    function finish(ok){
      if(!panel.isConnected)return;
      panel.close();
      panel.remove();
      window.removeEventListener('keydown',keys,true);
      if(previous instanceof HTMLElement&&previous.isConnected)previous.focus({preventScroll:true});
      resolve(ok);
    }
    function keys(e){
      e.stopImmediatePropagation();
      if(e.key==='Escape'){e.preventDefault();finish(false);}
      else if(e.key==='Tab'){
        e.preventDefault();
        const buttons=[...panel.querySelectorAll('button')];
        const next=buttons.indexOf(document.activeElement)+(e.shiftKey?-1:1);
        buttons[(next+buttons.length)%buttons.length].focus();
      }
      else if(e.repeat&&(e.key==='Enter'||e.key===' '))e.preventDefault();
    }
    if(kind==='mode'){
      const exit=back.cloneNode();
      exit.textContent='退出';
      exit.onclick=()=>finish(false);
      back.before(exit);
    }
    back.onclick=()=>finish(kind==='mode'?'original':false);
    accept.onclick=()=>finish(true);
    panel.oncancel=e=>{e.preventDefault();finish(false);};
    panel.onclose=()=>finish(false);
    panel.onclick=e=>{if(e.target===panel)finish(false);};
    window.addEventListener('keydown',keys,true);
    try{panel.showModal();}catch{finish(false);return;}
    (cancel&&kind!=='mode'?back:accept).focus({preventScroll:true});
  });
}

export function listenForUpdates(host){
  host.addEventListener('soul-update',async event=>{
    const {version,web}=event.detail;
    const state=host.document.documentElement.dataset;
    if(await askSoul(web?'更新网页游戏？':'更新云房间？','版本 '+version+' 已准备好。更新后将重新加载页面。','立即更新','稍后','update')
      &&state.soulLobby&&state.soulRound==='offered')host.location.reload();
  });
}
