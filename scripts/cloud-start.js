'use strict';
// Shared by authenticated cloud players and the static browser game.
(async () => {
  const web=document.currentScript.hasAttribute('data-web');
  if(!web)document.documentElement.dataset.soulCloud='1';
  const base=new URL('./',location.href);
  const template = document.getElementById('game-resources');
  const phone=!!template.content.querySelector('script[src^="/phone/"]');
  let started=false;
  function start() {
    if(started)return;
    started=true;
    for (const tag of template.content.children) {
      const copy = document.createElement(tag.localName);
      for (const attr of tag.attributes) copy.setAttribute(attr.name, attr.value);
      document.head.append(copy);
    }
    template.remove();
  }
  const panel = document.querySelector('#root > div');
  const inner = panel.querySelector('.transfer-inner') || panel;
  const label = inner.querySelector('[role=status]') || document.createElement('strong');
  const bar = inner.querySelector('progress') || document.createElement('progress');
  const detail = inner.querySelector('small') || document.createElement('small');
  const actions = inner.querySelector('.transfer-actions') || document.createElement('div');
  if(!label.parentNode)inner.append(label,bar,detail,actions);
  const entering=web?'正在进入机库':'正在进入云房间';
  label.textContent = entering;
  if (!('serviceWorker' in navigator) || !window.caches || !crypto.subtle) return start();
  label.textContent = '正在检查游戏资源';
  try {
    async function release(){
      const response = await fetch(web?'./release.json':'/api/room/release', {cache:'no-store', redirect:'error',signal:AbortSignal.timeout(10000)});
      if (!response.ok) throw Error('release');
      const data=await response.json();
      if(phone) {
        for(const name of Object.keys(data.files))if(/^assets\/[^/]+\.(js|bin|css)$/.test(name))delete data.files[name];
        Object.assign(data.files,data.phone);
      }
      return data;
    }
    const current=await release();
    await navigator.serviceWorker.register('./cloud-cache.js', {updateViaCache:'none'});
    await Promise.race([
      navigator.serviceWorker.ready,
      new Promise((_,reject)=>setTimeout(()=>reject(Error('cache timeout')),8000))
    ]);
    if (!navigator.serviceWorker.controller) {
      await new Promise((resolve, reject) => {
        const timer = setTimeout(reject, 8000);
        navigator.serviceWorker.addEventListener('controllerchange', () => {
          clearTimeout(timer);
          resolve();
        }, {once:true});
      });
    }
    const cache = await caches.open('artinx-files-v1');
    async function prepare({files},background){
    const keys = new Set((await cache.keys()).map(k => new URL(k.url).pathname));
    const paths = {};
    const pending = new Map();
    for (const [name, [hash, size]] of Object.entries(files)) {
      if (!web&&!name.startsWith('assets/')&&!name.startsWith('phone/assets/'))continue;
      if(name==='index.html'||name.endsWith('.html'))continue;
      const url=new URL(name,base).pathname;
      const key = '/__artinx/' + hash;
      paths[url] = key;
      if(background&&(web||phone)&&current.files[name]?.[0]===hash)continue;
      if (!keys.has(key)) pending.set(key, {url, hash, size});
    }
    if(!background&&(web||phone))return paths;
    const queue = [...pending.entries()];
    const total = queue.reduce((n, [, file]) => n + file.size, 0);
    const mb = n => (n / 1000000).toFixed(1);
    let done = 0;
    bar.max = total || 1;
    function show() {
      if(background)return;
      bar.value = done;
      label.textContent = '正在准备游戏资源';
      detail.textContent = mb(done) + ' / ' + mb(total) + ' MB';
    }
    if (total) show();
    async function fill() {
      while (queue.length) {
        const [key, {url, hash, size}] = queue.shift();
        const local = await window.artinxPack?.read(hash);
        const result = local ? null : await fetch(url + '?download=' + hash, {cache:'no-store', redirect:'error',signal:AbortSignal.timeout(90000),priority:background?'low':'auto'});
        if (result && result.status !== 200) throw Error('download');
        const bytes = local?.bytes ?? await result.arrayBuffer();
        const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
        if (bytes.byteLength !== size || Array.from(digest, n => n.toString(16).padStart(2,'0')).join('') !== hash)
          throw Error('integrity');
        await cache.put(key, new Response(bytes, {headers:{
          'Content-Type':local?.type ?? result.headers.get('Content-Type'),
          'Content-Length':String(size), 'X-Content-Type-Options':'nosniff'
        }}));
        done += size;
        show();
      }
    }
    const results = await Promise.allSettled([fill(), fill(), fill()]);
    const failure = results.find(r => r.status === 'rejected');
    if (failure) throw failure.reason;
    return paths;
    }
    const paths=await prepare(current,false);
    const channel = new MessageChannel();
    await new Promise((resolve, reject) => {
      const timer = setTimeout(reject, 10000);
      channel.port1.onmessage = ({data}) => {
        clearTimeout(timer);
        data === true ? resolve() : reject();
      };
      navigator.serviceWorker.controller.postMessage({paths}, [channel.port2]);
    });
    channel.port1.close();
    label.textContent = entering;
    detail.textContent = '';
    bar.removeAttribute('value');
    start();
    const state=document.documentElement.dataset;
    let checking=false, prepared='', offered='';
    async function check(){
      if(checking)return;
      checking=true;
      state.soulChecking='1';
      try{
        const next=await release();
        if(next.build===current.build){delete state.soulUpgrade;return;}
        if(!next.version||offered===next.build)return;
        if(prepared!==next.build){await prepare(next,true);prepared=next.build;}
        state.soulUpgrade=next.version;
      }catch{/* Keep playing with this document's resource map. */}
      finally{checking=false;delete state.soulChecking;}
    }
    setInterval(check,30000);
    let previous='';
    setInterval(()=>{
      if(previous!==state.soulRound){
        previous=state.soulRound;
        if(previous==='left'&&!state.soulUpgrade)void check();
      }
      if(document.hidden||state.soulRound!=='left'||!state.soulLobby||!state.soulUpgrade)return;
      offered=prepared;
      const version=state.soulUpgrade;
      delete state.soulUpgrade;
      state.soulRound='offered';
      window.dispatchEvent(new CustomEvent('soul-update',{detail:{version,web}}));
    },400);
  } catch (error) {
    console.warn('Cloud resources', error);
    if(web||phone)return start();
    bar.hidden=true;
    bar.style.display='none';
    detail.textContent='';
    label.textContent = '资源准备失败，请检查网络和剩余空间';
    for (const [text, action] of [['重试', () => location.reload()], ['本次按需加载', start]]) {
      const button = document.createElement('button');
      button.textContent = text;
      button.onclick = () => {
        actions.replaceChildren();
        bar.style.display='';
        bar.hidden=false;
        bar.removeAttribute('value');
        label.textContent=entering;
        action();
      };
      actions.append(button);
    }
  }
})();
