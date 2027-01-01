// Regenerate the roster and picker portraits from the same player catalogue and
// renderer as the match cards. Run from the repo root with node and Playwright.
import {mkdirSync,readFileSync,writeFileSync} from 'node:fs';
import {chromium} from 'playwright';
import {createServer} from 'vite';

const matrix=process.argv.includes("--matrix");
const hardware=JSON.parse(readFileSync('player/catalog.json','utf8'))['drive/models'];
const server=await createServer({configFile:false,root:'frontend',server:{host:'127.0.0.1',port:0,hmr:false,open:false}});
let browser;
try{
  await server.listen();
  browser=await chromium.launch({executablePath:process.argv[2],args:['--enable-gpu']});
  const page=await browser.newPage();
  await page.route('**/portraits.html',route=>route.fulfill({contentType:'text/html',body:'<!doctype html><title>Portraits</title>'}));
  await page.goto(server.resolvedUrls.local[0]+'portraits.html');
  const {index,webp,cards}=await page.evaluate(async ({hardware,matrix})=>{
    const {playerHardware,modelsFor,sides}=await import('/src/player/formation.ts');
    const {renderPortrait}=await import('/src/thumbnails.ts');
    const catalog=playerHardware(hardware),season=catalog.default_season;
    const poses=[];
    for(const slot of catalog.seasons[season].slots)for(const model of modelsFor(catalog,season,slot)){
      const skins=catalog.builtin_skins.filter(s=>s.base_model===model.slot);
      for(const asset of new Set([model.asset,...skins.map(s=>s.asset)])){
        for(const team of sides)poses.push({team,asset,slot});
      }
    }
    const columns=6,rows=Math.ceil(poses.length/columns),keys=[],cards=[];
    const canvas=document.createElement('canvas'),w=288,h=180;
    canvas.width=columns*w;canvas.height=rows*h;
    const ctx=canvas.getContext('2d'),tile=document.createElement('canvas');
    tile.width=360;tile.height=240;
    const pixels=tile.getContext('2d',{willReadFrequently:true});
    for(const {team,asset,slot} of poses){
      const image=new Image();
      image.src=await renderPortrait(asset,team,'card',slot,matrix);
      cards.push(image.src.split(',')[1]);
      await image.decode();
      const {width,height}=image;
      pixels.clearRect(0,0,width,height);pixels.drawImage(image,0,0);
      const rgba=pixels.getImageData(0,0,width,height).data;
      let l=width,t=height,r=0,b=0;
      for(let y=0;y<height;y++)for(let x=0;x<width;x++)if(rgba[4*(y*width+x)+3]>16){
        l=Math.min(l,x);t=Math.min(t,y);r=Math.max(r,x);b=Math.max(b,y);
      }
      if(r<=l||b<=t)throw Error('Empty portrait '+asset);
      const k=keys.length,scale=Math.min((w-10)/(r-l+1),(h-10)/(b-t+1));
      const dw=(r-l+1)*scale,dh=(b-t+1)*scale;
      ctx.drawImage(image,l,t,r-l+1,b-t+1,k%columns*w+(w-dw)/2,Math.floor(k/columns)*h+(h-dh)/2,dw,dh);
      keys.push([team,slot,asset].join('|'));
    }
    return {index:{columns,rows,keys},cards,webp:canvas.toDataURL('image/webp',.92).split(',')[1]};
  },{hardware,matrix});
  if(matrix||process.argv.includes('--cards-only')){
    const atlas=JSON.parse(readFileSync('frontend/src/player/lineupArt.json','utf8'));
    if(JSON.stringify(atlas)!==JSON.stringify(index))throw Error('Roster changed. Regenerate the full lineup.');
    if(matrix)writeFileSync('frontend/src/player/lineupMatrix.webp',Buffer.from(webp,'base64'));
  }else{
    writeFileSync('frontend/src/player/lineupArt.webp',Buffer.from(webp,'base64'));
    writeFileSync('frontend/src/player/lineupArt.json',JSON.stringify(index,null,2)+'\n');
  }
  if(!matrix){
    mkdirSync('frontend/src/player/cards',{recursive:true});
    cards.forEach((png,i)=>writeFileSync('frontend/src/player/cards/'+i+'.png',Buffer.from(png,'base64')));
  }
  console.log(index.keys.length,'lineup portraits');
}finally{
  await browser?.close();
  await server.close();
}
