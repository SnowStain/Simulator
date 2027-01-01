const {test}=require('node:test');
const assert=require('node:assert/strict');
const {EventEmitter}=require('node:events');
const {Readable}=require('node:stream');
const {install,newer,verify,version,latestVersion}=require('./update.cjs');
const notice=require('../desktop-release.json');
const page='https://github.com/SnowStain/Simulator/releases/latest';
const metadata=page+'/download/desktop-release.json';
const tagged='https://github.com/SnowStain/Simulator/releases/download/v'+version+'/desktop-release.json';
const cdn='https://release-assets.githubusercontent.com/github-production-release-asset/1215006312/test-asset';
function requests(responses,seen=[]) {
  return (url,options,resolve)=>{
    seen.push(url.href);
    assert.deepEqual(Object.keys(options.headers),['User-Agent']);
    assert.ok(options.signal instanceof AbortSignal);
    const [statusCode,headers={},parts=[]]=responses.shift();
    const response=Object.assign(Readable.from(parts.map(x=>Buffer.from(x))),{statusCode,headers});
    queueMicrotask(()=>resolve(response));
    return new EventEmitter();
  };
}
test('release identity and numeric ordering',()=>{
  assert.equal(verify(notice),version);
  assert.throws(()=>verify({...notice,version:'9.0.0'}));
  assert.throws(()=>verify({...notice,product:'other'}));
  assert(newer('0.10.0','0.9.9'));
  assert(!newer('0.8.1','0.8.1'));
  assert(!newer('0.8.0','0.8.1'));
  assert.throws(()=>newer('0.8','0.8.1'));
});
test('only GitHub release metadata, with a matching signed body',async()=>{
  const seen=[];
  const body=JSON.stringify(notice);
  assert.equal(await latestVersion(requests([
    [302,{location:tagged}],[302,{location:cdn}],[200,{},[body.slice(0,30),body.slice(30)]]
  ],seen)),version);
  assert.deepEqual(seen,[metadata,tagged,cdn]);
  assert.equal(await latestVersion(requests([[200,{},[body]]])),version);
  await assert.rejects(latestVersion(requests([[200,{},[JSON.stringify({...notice,version:'9.1.1'})]]])),/版本签名/);
});
test('redirects stay on this project and asset, never an arbitrary URL',async()=>{
  for(const dest of [tagged.replace('https:','http:'),tagged.replace('github.com','github.com.invalid'),
    tagged.replace('github.com','user@github.com'),tagged.replace('github.com','github.com:8443'),
    tagged.replace('Simulator','other'),tagged.replace('desktop-release.json','app.exe'),tagged+'?ref=other',
    tagged+'#fragment',cdn.replace('1215006312','123'),cdn.replace('https:','http:'),cdn+'/file',metadata]){
    const seen=[];
    await assert.rejects(latestVersion(requests([[302,{location:dest}]],seen)),/版本地址/);
    assert.deepEqual(seen,[metadata]);
  }
  await assert.rejects(latestVersion(requests([[302,{location:cdn}],[302,{location:tagged}]])),/版本地址/);
  await assert.rejects(latestVersion(requests([[302,{location:tagged}],[302,{location:cdn}],[302,{location:cdn}]])));
});
test('limit announced and streamed sizes and handle connection errors',async()=>{
  await assert.rejects(latestVersion(requests([[200,{'content-length':'4097'},[JSON.stringify(notice)]]])),/读取版本/);
  await assert.rejects(latestVersion(requests([[200,{},[' '.repeat(4096),JSON.stringify(notice)]]])),/信息过长/);
  await assert.rejects(latestVersion(requests([[404]])),/读取版本/);
  await assert.rejects(latestVersion(()=>{
    const req=new EventEmitter();
    queueMicrotask(()=>req.emit('error',Error('offline')));
    return req;
  }),/offline/);
});
function menu(read,response=1) {
  let load;
  const origin='https://127.0.0.1:62719';
  const w={isDestroyed:()=>false,webContents:{on:(_,cb)=>load=cb,getURL:()=>origin+'/'}};
  const prompts=[],opened=[];
  const check=install(origin,()=>w,{
    ask:(_,title,message,action)=>{prompts.push({title,message,action});return response===0;},
    shell:{openExternal:url=>opened.push(url)}
  },read);
  return {prompts,opened,load,check,w};
}
test('silent automatic check runs only once, manual check remains available',async()=>{
  let count=0;
  const {prompts,opened,load,check}=menu(async()=>{count++;return version;});
  load();await new Promise(resolve=>setImmediate(resolve));load();
  assert.equal(count,1);
  assert.deepEqual(prompts,[]);
  await check.click();
  assert.equal(count,2);
  assert.match(prompts[0].message,/已是最新版/);
  assert.deepEqual(opened,[]);
});
test('only yes on a newer release opens a fixed project page in the system browser',async()=>{
  for (const choice of [0,1]) {
    const {check,prompts,opened}=menu(async()=>'9.0.0',choice);
    await check.click();
    assert.equal(prompts[0].action,'查看更新');
    assert.deepEqual(opened,choice===0?[page]:[]);
  }
  const {check,opened,w}=menu(async()=>'9.0.0',0);
  w.isDestroyed=()=>true;
  await check.click();
  assert.deepEqual(opened,[]);
});
