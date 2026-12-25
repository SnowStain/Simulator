const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),ts=require('typescript');
function compile(file){
  return ts.transpileModule(fs.readFileSync(path.join(__dirname,'../frontend/src',file),'utf8'),{
    fileName:file,compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX}
  }).outputText;
}
const code=compile('player/EntryControls.tsx'),hud={exports:{}};
vm.runInNewContext(compile('pilotHud.ts'),hud);
test('countdown is driven through the cockpit, only the authoritative distance flag shows the penalty',()=>{
  const scope={exports:{},require:id=>id==='../inspection'?{}:require(id)};
  vm.runInNewContext(code,scope);
  for(const season of ['2027','2026'])for(const outside of [false,true]){
    const view=scope.exports.EntryControls({robot:{slot:4},stage:'countdown',season,check:{outside}});
    const html=require('react-dom/server').renderToStaticMarkup(view);
    assert.match(html,outside?/开赛红牌生效/:/可自由驾驶/);
    assert.match(html,/5 米/);
  }
});
