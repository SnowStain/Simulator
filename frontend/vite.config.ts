import {defineConfig} from 'vite';
import react from '@vitejs/plugin-react';
import path from 'node:path';
import {readFileSync} from 'node:fs';

// The cloud bootstrap runs before Vite's application CSS can be downloaded.
const transferStyle=()=>readFileSync('frontend/src/player/transfer.css','utf8');

export default defineConfig(({mode})=>({root:path.resolve('frontend'),plugins:[react(),{
  name:'soul-transfer',
  transformIndexHtml(html){
    return html.replace('<!-- transfer-style -->','<style>'+transferStyle()+'</style>');
  },
}],
  define:{__SOUL_WEB__:mode==='web'},
  base:mode==='web'?'./':mode==='phone'?'/phone/':'/',publicDir:mode==='phone'?false:'public',build:{
  outDir:mode==='web'?'../build/web-player':mode==='phone'?'phone':'dist',emptyOutDir:true,
  rollupOptions:{input:{index:path.resolve('frontend/index.html'),
    ...(mode==='player'||mode==='web'?{}:{host:path.resolve('frontend/host.html'),client:path.resolve('frontend/client.html'),
      referee:path.resolve('frontend/assets/referee.html')})}},
},server:{host:'127.0.0.1',port:5173,proxy:{'/api':{target:'http://127.0.0.1:8765',ws:true}}}}));
