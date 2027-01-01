const fs=require('node:fs');
const path=require('node:path');
const {createHash}=require('node:crypto');

// Only reviewed display exports may enter the packaged client.
const approved=new Map([
  ['robot-heavy-concept.glb',['ee5a88c8366a','f2fb12b8ddb8','961c67894cc0','9f1425ab4bd3','e876144b0c13','31784de305fd','0894449614a6','c9f56dfd509c','10529abfc18a','056b43c60850','5689cc121d45']],
  ['rm27/A234.glb',['78e1dcec8c9e','f7a680fc2b25','bf9835066911','7290993f808c']],
]);
function check(dir){
  function inspect(file,text){
    if(/gitlab|drawings[/]|[.]sld(?:asm|prt)\b/i.test(text))
      throw Error('Internal design reference in '+file);
  }
  for(const file of ['config/rules.json','player/catalog.json'])inspect(file,fs.readFileSync(file,'utf8'));
  for(const name of approved.keys())fs.accessSync(path.join(dir,name));
  for(const name of fs.readdirSync(dir,{recursive:true})){
    if(!name.endsWith('.glb'))continue;
    const file=path.join(dir,name),key=name.split(path.sep).join('/');
    const data=fs.readFileSync(file);
    const json=JSON.parse(data.toString('utf8',20,20+data.readUInt32LE(12)));
    inspect(name,JSON.stringify(json));
    if(approved.has(key)&&(json.asset.generator!=='ARTINX display'||
      !approved.get(key).includes(createHash('sha256').update(data).digest('hex').slice(0,12))))
      throw Error('Review modified display export before packaging '+name);
  }
}
module.exports=check;
if(require.main===module)check('frontend/public/assets');
