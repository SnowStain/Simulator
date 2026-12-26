// Private browser worker for lan_netlab.py. The parent owns the disposable server.
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const net = require('node:net');
const {setTimeout: sleep} = require('node:timers/promises');
const {chromium} = require(require.resolve('playwright', {paths:[process.cwd()]}));
const {ports, profile, browser, out} = JSON.parse(fs.readFileSync(0, 'utf8'));
if (fs.existsSync(path.join(out,'STOP'))) {
  console.error('Stopped between matches at the request of the local test operator.');
  process.exit(2);
}
const host = 'http://127.0.0.1:' + ports[0];
const teams = ['red', 'blue'];
const viewport = {width:1280, height:720};
const duration = 8000;
const wall = () => performance.timeOrigin + performance.now();
const until = t => sleep(Math.max(0, t - wall()));
const settings = {
  lan:[0,0,1], rtt60:[30,0,1], rtt180:[90,0,1], rtt180start:[90,0,1], jitter:[30,24,1],
  stall:[30,0,1], cpu:[0,0,4], cpu60:[30,0,4], cut:[30,0,1],
};

// Two independent loopback byte relays. Preserve TCP stream order, compression
// and WS control frames. A stall defers a byte chunk AND everything behind it.
// This is NOT packet loss, a congestion controller or an actual retransmission.
async function relay(red) {
  const clients = new Set(), chunks = [];
  const [delay,jitter] = settings[red ? profile : 'lan'];
  let begin = Infinity, offline = false, seed = 42;
  function pipe(from, to, up) {
    const queue = [];
    let timer, blocked = false, nextStall = 500;
    function drain() {
      timer = undefined;
      while (queue.length && !to.destroyed && !blocked) {
        const first = queue[0], now = wall();
        if (first.due > now + .5) {
          timer = setTimeout(drain, Math.ceil(first.due-now));
          return;
        }
        queue.shift();
        if (first.at >= begin && first.at < begin + duration) {
          chunks.push({at:first.at, up, size:first.data.length, wait:now-first.at, stall:first.stall});
        }
        if (!to.write(first.data)) {
          blocked = true;
          from.pause();
          to.once('drain', () => {blocked=false;from.resume();drain();});
        }
      }
    }
    from.on('data', data => {
      const at = wall(), elapsed = at-begin;
      if (elapsed < -600 && !fromStart && queue.length === 0 && !blocked) {
        if (!to.write(data)) {from.pause();to.once('drain', () => from.resume());}
        return;
      }
      seed = (Math.imul(1664525,seed) + 1013904223) >>> 0;
      const stall = red && profile==='stall' && elapsed >= nextStall && elapsed < duration;
      if (stall) nextStall += 1600;
      const due = at + delay + jitter*(2*seed/4294967296-1) + (stall ? 120 : 0);
      queue.push({at,due,data,stall});
      if (!timer && !blocked) drain();
    });
    from.once('close', () => {clearTimeout(timer);to.destroy();});
    from.on('error', () => from.destroy());
  }
  // By default the route changes during warmup. Use the same relay before
  // the first snapshot subscription to test a long path from the outset.
  let fromStart = false;
  const server = net.createServer(client => {
    if (offline) return client.destroy();
    const upstream = net.connect(ports[1], '127.0.0.2');
    clients.add(client);
    client.on('close', () => clients.delete(client));
    client.setNoDelay(true);
    upstream.setNoDelay(true);
    pipe(client,upstream,true);
    pipe(upstream,client,false);
  });
  await new Promise((resolve,reject) => server.on('error',reject).listen(0,'127.0.0.2',resolve));
  return {
    url:'http://127.0.0.2:' + server.address().port, chunks,
    start() {fromStart=red && profile==='rtt180start';},
    arm(t) {begin=t;},
    cut(value) {offline=value;if(value) for(const c of clients)c.destroy();},
    close() {server.close();for(const c of clients)c.destroy();},
  };
}

// Runs only in disposable Playwright contexts. Keep no credentials, names,
// full input payloads or snapshots. Browser times use the same monotonic clock.
function observe() {
  const now = () => performance.timeOrigin + performance.now();
  const data = window.lab = {frames:[],keys:[],snaps:[],inputs:[],acks:[],closed:[],errors:[],
    subscriptions:[],seen:[]};
  const score = (f,t) => [f.teams[t].resources,f.teams[t].kills,f.bases[t].hp,f.outposts[t].hp];
  function sendInput(body, http) {
    const {sequence,tick,action} = JSON.parse(body);
    data.inputs.push({at:now(),sequence,tick,http,move:action.move});
    return sequence;
  }
  const fetch = window.fetch;
  window.fetch = function(url, init) {
    if (url !== '/api/drive/input') return fetch.apply(this,arguments);
    const sequence = sendInput(init.body,true);
    const res = fetch.apply(this,arguments);
    res.then(r => {
      const ack = {at:now(),sequence,status:r.status};
      data.acks.push(ack);
      if (!r.ok) r.clone().json().then(body=>{
        if (typeof body.detail==='string') ack.detail=body.detail;
      },()=>{});
    }, () => {});
    return res;
  };
  window.WebSocket = class extends WebSocket {
    constructor(...args) {
      super(...args);
      const route = new URL(this.url).pathname;
      let base;
      this.addEventListener('close', e => data.closed.push({at:now(),route,code:e.code}));
      this.addEventListener('message', e => {
        const at = now();
        try {
          const m = JSON.parse(e.data);
          if (route === '/api/drive/input') {
            data.acks.push({at,sequence:m.sequence,status:m.status,
              detail:typeof m.detail==='string' ? m.detail : undefined});
          } else if (route === '/api/drive/ws' && m.type==='snapshot') {
            const {frame,revision,base_revision,match_id} = m.state;
            if (base_revision!==undefined && base?.revision!==base_revision) throw Error('invalid base revision');
            const f = base_revision===undefined ? frame : {...base.frame,...frame};
            base = {revision,frame:f};
            if (f.tick>0) data.snaps.push({at,tick:f.tick,match:match_id,chars:e.data.length,
              delta:base_revision!==undefined,ack:m.input_ack,red:score(f,'red'),blue:score(f,'blue')});
          }
        } catch (error) {data.errors.push(String(error));}
      });
    }
    send(body) {
      const route = new URL(this.url).pathname;
      if (route==='/api/drive/input') sendInput(body,false);
      if (route==='/api/drive/ws') {
        const {compact,flow,seen} = JSON.parse(body);
        if (seen===undefined) data.subscriptions.push({at:now(),compact,flow});
        else data.seen.push({at:now(),seen});
      }
      return super.send(body);
    }
  };
  for (const type of ['keydown','keyup']) addEventListener(type,e => {
    if (['KeyW','KeyS'].includes(e.code)) data.keys.push({at:now(),type,code:e.code});
  }, true);
  // Observe the actual FPV scene draw, not requestAnimationFrame callbacks.
  window.measureScene = () => {
    const {gl,scene,camera} = window.arenaDebug;
    // Hold only the drawing-buffer resolution fixed for the experiment.
    // Keep the normal scene, shadows, simulation, HUD and render loop.
    data.initialDpr = gl.getPixelRatio();
    gl.setPixelRatio(1);
    gl.setPixelRatio = () => {};
    const render = gl.render;
    const ctx = gl.getContext(), ext = ctx.getExtension('WEBGL_debug_renderer_info');
    data.gpu = ext ? ctx.getParameter(ext.UNMASKED_RENDERER_WEBGL) : null;
    gl.render = function(s,c) {
      const result = render.apply(this,arguments);
      if (s===scene && c===camera) {
        const at = now(), d = window.arenaDiagnostics();
        const speed = document.querySelector('.pilot-speed b');
        data.frames.push({at,tick:d.tick,connected:d.connected,speed:speed ? Number(speed.textContent) : null,
          eye:[c.position.x,c.position.z],width:ctx.drawingBufferWidth,height:ctx.drawingBufferHeight,
          network:d.network});
      }
      return result;
    };
    data.clockErrorMs = Date.now()-now();
  };
}

const press = (page,name) => page.getByRole('button',{name,exact:true}).click();
const read = page => page.evaluate(() => {
  const {matchId,connected,team,slot,robots,camera,tick,paused,network} = window.arenaDiagnostics();
  return {matchId,connected,team,slot,robots,camera,tick,paused,network};
});
async function run() {
  const engine = await chromium.launch({executablePath:browser || undefined,headless:true,
    args:['--mute-audio','--enable-gpu']});
  const pages = [], links = [], errors = [], panels = [];
  const both = fn => Promise.all(pages.map(fn));
  const page = async () => {
    const p = await engine.newPage({viewport,deviceScaleFactor:1});
    p.on('pageerror', e => errors.push(e.message));
    p.setDefaultTimeout(45000);
    return p;
  };
  const control = await page();
  try {
    control.on('response', async response => {
      if (response.url()!==host+'/api/host/state' || response.status()!==200) return;
      const {match,total,ready,seats} = await response.json().catch(()=>({}));
      if (match?.running) panels.push({tick:match.tick,id:match.match_id,total,ready,
        seats:seats.filter(s=>s.name&&!s.left).map(s=>[s.team,s.slot,s.loaded]),
        scores:teams.map(team=>{const t=match.teams[team];return [t.resources,t.kills,t.base,t.outpost];})});
    });
    await control.goto(host,{waitUntil:'domcontentloaded'});
    assert.equal((await control.request.post(host+'/api/drive/input',{data:{}})).status(),403);
    for (const [i,team] of teams.entries()) {
      const p = await page(), link = await relay(i===0);
      pages.push(p);links.push(link);
      await p.addInitScript(observe);
      const title = i===0 ? '红方' : '蓝方';
      assert.equal((await p.request.get(link.url+'/api/host/state')).status(),403);
      assert.equal((await p.request.post(link.url+'/api/host/start',{data:{}})).status(),403);
      await p.goto(link.url,{waitUntil:'domcontentloaded'});
      await press(p,'关闭声音');
      await p.getByLabel('玩家昵称').fill(title+'测试');
      await press(p,'加入'+title+'7 号');
      await p.locator('.lan-seat.mine[data-seat="'+team+'-7"]').waitFor();
      await press(p,'准备');
      await p.getByRole('button',{name:'取消准备'}).waitFor();
    }
    links.forEach(link=>link.start());
    await press(control,'开始比赛');
    await both(p=>p.locator('.cer-skip').waitFor());
    await both(p=>p.locator('.cer-skip').click());
    await both(p=>p.locator('.drive-check footer button').click());
    await both(p=>p.waitForFunction(()=>window.arenaDiagnostics?.().tick>=30 && window.arenaDebug &&
      document.querySelector('.pilot-speed b') && !document.querySelector('.soul-load')));
    const before = await both(read);
    const match = before[0].matchId;
    const verify = (d,i) => {
      assert.deepEqual([d.matchId,d.connected,d.team,d.slot,d.robots,d.camera,d.paused],
        [match,true,teams[i],7,10,'fpv',false]);
    };
    before.forEach(verify);
    assert.equal(await control.locator('canvas').count(),0);
    const cpu = settings[profile][2];
    const session = await pages[0].context().newCDPSession(pages[0]);
    await session.send('Emulation.setCPUThrottlingRate',{rate:cpu});
    await both(p=>p.evaluate(()=>window.measureScene()));
    const begin = wall()+1000;
    links.forEach(link=>link.arm(begin));
    console.log('FPV', match, before.map(d=>d.tick));
    const cut = {};
    const pulses = async (p,i) => {
      for (const [n,key] of ['w','s','w','s'].entries()) {
        if (!i && profile==='cut' && n===1) continue;
        await until(begin+500+1850*n);
        await p.keyboard.down(key);
        await until(begin+950+1850*n);
        await p.keyboard.up(key);
      }
    };
    async function interrupt() {
      if (profile!=='cut') return;
      await until(begin+795);
      cut.start=wall();links[0].cut(true);
      await until(cut.start+850);
      links[0].cut(false);cut.end=wall();
    }
    async function ruling() {
      await until(begin+3300);
      return control.evaluate(async id=>{
        async function request(route,body) {
          const response = await fetch(route,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
          return {status:response.status,body:await response.json()};
        }
        const {body:{grant}} = await request('/api/host/role',{role:'referee'});
        const command = {match_id:id,grant,sequence:1,command:{kind:'coins',team:'red',set:760}};
        const {body:{queued}} = await request('/api/host/referee',command);
        await request('/api/host/role',{role:'observer'});
        const revoked = await request('/api/host/referee',{...command,sequence:2});
        return {queued,revoked:revoked.status};
      },match);
    }
    const [,,decision] = await Promise.all([both(pulses),interrupt(),ruling(),until(begin+duration+350)]);
    assert.deepEqual(decision,{queued:true,revoked:403});
    const after = await both(read);
    after.forEach(verify);
    // Let the page serialize once. Expanding thousands of nested values via
    // Playwright's remote object protocol can itself block the input loop.
    const traces = await both(async p=>JSON.parse(await p.evaluate(()=>JSON.stringify(window.lab))));
    for(const t of traces) assert.deepEqual(t.errors,[]);
    if (profile==='lan') {
      // Keep GPU readback out of the performance window. Separately verify
      // that the speed instrument changes in a composited browser screenshot.
      const p = pages[0];
      await p.waitForFunction(()=>document.querySelector('.pilot-speed b')?.textContent==='0.0');
      await p.screenshot({path:path.join(out,'fpv.png')});
      await p.keyboard.down('w');
      await p.waitForFunction(()=>Number(document.querySelector('.pilot-speed b')?.textContent)>0);
      await p.screenshot({path:path.join(out,'moving.png')});
      await p.keyboard.up('w');
    }
    await session.send('Emulation.setCPUThrottlingRate',{rate:1});
    const post = await both(p=>p.evaluate(()=>({
      closes:window.lab.closed.length,
      http:window.lab.inputs.filter(x=>x.http).length,
      rejected:window.lab.acks.filter(x=>x.status!==200).length,
    })));
    await both(p=>p.keyboard.press('p'));
    await both(p=>press(p,'退出驾驶'));
    await both(p=>press(p,'确认退出驾驶'));
    await control.waitForFunction(async()=>!(await (await fetch('/api/host/state')).json()).busy);
    assert.deepEqual(errors,[]);
    const raw = {profile,match,viewport,begin,duration,settings:settings[profile],cut,decision,panels,
      browser:engine.version(),before,after,post,traces,chunks:links.map(l=>l.chunks)};
    fs.writeFileSync(path.join(out,profile+'.json'),JSON.stringify(raw),{flag:'wx'});
  } catch(e) {
    for (const p of [control,...pages]) console.error((await p.locator('body').innerText({timeout:1000}).catch(()=>'' )).slice(-380));
    console.error(errors);
    throw e;
  } finally {
    links.forEach(l=>l.close());
    await engine.close();
  }
}
run().catch(e=>{console.error(e);process.exitCode=1;});
