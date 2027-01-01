// Build only the browser game. Leave desktop, Android and the rest of the site alone.
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const assert = require('node:assert/strict');
const {execFileSync} = require('node:child_process');
const {compactAssets} = require('./compact_assets.cjs');

process.chdir(path.resolve(__dirname, '..'));
const out = path.resolve('build/pages/play');
const target = 'wasm32-unknown-unknown';

function copyPublicAssets() {
  // Vite's default directory copy would include untracked files and local music overrides.
  const files = execFileSync('git', ['ls-files', '-z', '--', 'frontend/public'], {encoding:'utf8'});
  for (const source of files.split('\0')) {
    if (!source || source.includes('-custom.')) continue;
    const name = path.relative('frontend/public', source);
    assert.ok(name === 'favicon.svg' || source === 'frontend/public/assets/rmucWatch.jpg' ||
      source === 'frontend/public/assets/rmulWatch.jpg' || (name.startsWith('assets' + path.sep) &&
      ['.glb','.json','.png','.webp','.mp3','.m4a','.wav'].includes(path.extname(name))),
      'Review the new public asset before publishing: ' + source);
    assert.ok(fs.lstatSync(source).isFile(), source);
    const dest = path.join(out, name);
    fs.mkdirSync(path.dirname(dest), {recursive:true});
    fs.copyFileSync(source, dest);
  }
  compactAssets(out);
}

async function buildGame() {
  const {build} = await import('vite');
  execFileSync('node', [require.resolve('typescript/bin/tsc'), '-p', 'frontend/tsconfig.json'], {stdio:'inherit'});
  const remap = [process.cwd(), os.homedir()].map((dir,i) =>
    '--remap-path-prefix='+dir+'='+(i ? '/user' : '/project'));
  const flags = process.env.CARGO_ENCODED_RUSTFLAGS?.split('\x1f') ??
    (process.env.RUSTFLAGS || '').split(/\s+/).filter(Boolean);
  execFileSync('cargo', ['build','--locked','--release','--target',target,'--manifest-path','android/engine/Cargo.toml'],
    {stdio:'inherit',env:{...process.env,CARGO_ENCODED_RUSTFLAGS:[...flags,...remap].join('\x1f')}});
  await build({configFile:'frontend/vite.config.ts', mode:'web',
    build:{outDir:out, emptyOutDir:true, copyPublicDir:false}});
  const html = fs.readFileSync(path.join(out,'index.html'), 'utf8');
  assert.doesNotMatch(html, /(?:src|href)="\//, 'The game must load from a project subdirectory');
  copyPublicAssets();

  // Same static data as android/build_apk.py, without a local service or signing material.
  const catalog = JSON.parse(fs.readFileSync('player/catalog.json','utf8'));
  for (const key of ['health','drive/models','custom-models','profiles']) {
    const file = path.join(out, key === 'profiles' ? 'profiles.json' : 'api/' + key);
    fs.mkdirSync(path.dirname(file), {recursive:true});
    fs.writeFileSync(file, JSON.stringify(catalog[key]));
  }
  const wasm = path.join(out, 'soul_mobile.wasm');
  fs.copyFileSync(path.join('android/engine/target',target,'release/soul_mobile.wasm'), wasm);
  assert.ok(WebAssembly.validate(fs.readFileSync(wasm)), 'Invalid simulation module');
  fs.copyFileSync('THIRD_PARTY_NOTICES.md', path.join(out,'THIRD_PARTY_NOTICES.md'));
  const files={};
  const hash=bytes=>require('node:crypto').createHash('sha256').update(bytes).digest('hex');
  for(const name of fs.readdirSync(out,{recursive:true}).sort()){
    const file=path.join(out,name);
    if(!fs.statSync(file).isFile())continue;
    const data=fs.readFileSync(file);
    files[name.split(path.sep).join('/')]=[hash(data),data.length];
  }
  fs.writeFileSync(path.join(out,'release.json'),JSON.stringify({
    version:catalog.health.version,build:hash(JSON.stringify(files)),files
  }));
  for(const name of ['cloud-cache.js','cloud-start.js'])fs.copyFileSync('scripts/'+name,path.join(out,name));
  assert.ok(html.includes('<script type="module"'));
  fs.writeFileSync(path.join(out,'index.html'),html.replace('<script type="module"','<template id="game-resources"><script type="module"')
    .replace('</head>','</template><script defer data-web src="./cloud-start.js"></script></head>'));
  const bytes = fs.readdirSync(out, {recursive:true}).reduce((sum,name) => {
    const stat = fs.statSync(path.join(out,name));
    return sum + (stat.isFile() ? stat.size : 0);
  }, 0);
  console.log('Browser game:', out, (bytes/1e6).toFixed(1), 'MB');
}

buildGame().catch(error=>{console.error(error);process.exitCode=1;});
