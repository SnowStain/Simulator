const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),ts=require('typescript');
const source=fs.readFileSync(path.join(__dirname,'../frontend/src/player/Multiplayer.tsx'),'utf8');
const code=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,jsx:ts.JsxEmit.ReactJSX,
  target:ts.ScriptTarget.ES2022}}).outputText;
const context={exports:{},require:()=>({}),URL,location:{origin:'http://127.0.0.1:62716'}};
vm.runInNewContext(code,context);
const {roomAddress}=context.exports;

test('player link retains the supplied listener, bare private IP uses Linux default',()=>{
  assert.equal(roomAddress('192.168.50.3'),'http://192.168.50.3:62716/');
  assert.equal(roomAddress('10.1.1.1:62717'),'http://10.1.1.1:62717/');
  assert.equal(roomAddress(' https://172.16.20.6:8100/ '),'https://172.16.20.6:8100/');
  assert.equal(roomAddress('https://172.31.0.9/'),'https://172.31.0.9/');
});

test('join never navigates to arbitrary content, credentials, or the same local launcher',()=>{
  for(const bad of ['127.0.0.1','http://127.0.0.1:62716/','http://192.168.1.1:0','10.0.0.1:65536',
    'http://192.168.1.1/api/host/state','https://a@10.0.0.1','192.168.1.1/?key=x','1.1.1.1',
    '172.32.0.1','10.0.1.256','10.01.0.1','javascript:alert(0)'])assert.throws(()=>roomAddress(bad),bad);
});
