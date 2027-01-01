import sys,os,zipfile,struct,stat,hashlib,plistlib,json,subprocess,shutil
from pathlib import Path
import fitz
from PIL import Image
from io import BytesIO

root=Path(__file__).resolve().parents[2]
src=Path(__file__).resolve().parent
d,win,mac,out=map(Path,sys.argv[1:5])
d=d.resolve()
out=out.resolve()
out.mkdir(exist_ok=True,parents=True)
doc=fitz.open(root/'frontend/public/favicon.svg')
page=doc[0]
def png(size):
    return page.get_pixmap(matrix=fitz.Matrix(size/page.rect.width,size/page.rect.height),alpha=True).tobytes('png')
icon=png(256)
checks=json.loads((d/'checksums.json').read_text('utf-8-sig'))
def electron(platform):
    f=d/('electron-v42.11.14-'+platform+'.zip')
    assert hashlib.sha256(f.read_bytes()).hexdigest()==checks[f.name]
    return zipfile.ZipFile(f)
def put(name,data,mode=0o100644):
    info=zipfile.ZipInfo(name)
    info.create_system=3
    info.external_attr=mode<<16
    z.writestr(info,data,compress_type=zipfile.ZIP_DEFLATED,compresslevel=1)
def resources(prefix,source,base):
    put(prefix+'app/package.json',json.dumps(dict(name='artinx-soul',productName='ARTINX-Soul',version='1.4.0',main='main.cjs')))
    put(prefix+'app/icon.png',icon)
    put(prefix+'app/main.cjs',(src/'main.cjs').read_bytes())
    put(prefix+'app/2711.webp',(root/'website/media/2711.webp').read_bytes())
    put(prefix+'app/start.html',subprocess.check_output([shutil.which('bun'),'scripts/desktop/splash.tsx'],cwd=root))
    game=prefix+'game/'
    with zipfile.ZipFile(source) as inp:
        for i in inp.infolist():
            if not i.filename.startswith(base) or i.is_dir():continue
            name=i.filename[len(base):]
            if name.startswith('frontend/dist/') or name in ['scripts/server.crt','scripts/cloud-address.txt','room.artinx','artinx-player.exe','artinx-player','THIRD_PARTY_NOTICES.md']:
                if name.endswith(('.py','.pyd','.pyc','.key')) or '..' in Path(name).parts:
                    raise ValueError(name)
                mode=0o100755 if name=='artinx-player' else 0o100600 if name=='room.artinx' else 0o100644
                put(game+name,inp.read(i),mode)
    required=['THIRD_PARTY_NOTICES.md','room.artinx','frontend/dist/index.html','frontend/dist/build.txt','artinx-player' if source==mac else 'artinx-player.exe']
    assert all(game+n in z.NameToInfo for n in required)
    with zipfile.ZipFile(source) as inp:
        assert inp.read(base+'frontend/dist/build.txt')==(root/'frontend/dist/build.txt').read_bytes()
def fat(x,a):
    pos=16384
    second=(pos+len(x)+16383)&~16383
    header=struct.pack('>II',0xcafebabe,2)
    for data,offset,cpu in [(x,pos,0x1000007),(a,second,0x100000c)]:
        magic,c,sub=struct.unpack_from('<III',data)
        assert magic==0xfeedfacf and c==cpu
        header+=struct.pack('>IIIII',c,sub,offset,len(data),14)
    return header.ljust(pos,b'\0')+x+b'\0'*(second-pos-len(x))+a
if sys.argv[5]=='win':
    archive=out/'Game.zip'
    with zipfile.ZipFile(archive,'w') as z,electron('win32-x64') as e:
        for i in e.infolist():
            if not i.is_dir() and i.filename!='resources/default_app.asar':
                put('ARTINX-Soul.exe' if i.filename=='electron.exe' else i.filename,e.read(i))
        resources('resources/',win,'ARTINX-Soul/')
    h=hashlib.sha256(archive.read_bytes()).hexdigest()
    (out/'Payload.cs').write_text('static class Payload {public const string Hash="'+h+'";}')
    Image.open(BytesIO(icon)).save(out/'app.ico')
    compiler=Path(os.environ['WINDIR'])/'Microsoft.NET/Framework64/v4.0.30319/csc.exe'
    dest=out/'ARTINX-Soul-Windows.exe'
    subprocess.run([str(compiler),'/nologo','/target:winexe','/platform:x64','/optimize+','/codepage:65001','/win32icon:app.ico','/r:System.IO.Compression.dll','/resource:Game.zip,Game.zip','/out:'+str(dest),'Payload.cs',str(src/'Launcher.cs')],cwd=out,check=True)
else:
    dest=out/'ARTINX-Soul-Mac.app.zip'
    pre='ARTINX-Soul.app/Contents/'
    with zipfile.ZipFile(dest,'w') as z,electron('darwin-x64') as x,electron('darwin-arm64') as a:
        for f in sorted(set(x.namelist())|set(a.namelist())):
            if f.endswith('/') or f.endswith('/default_app.asar'):continue
            inp=x if f in x.NameToInfo else a
            name=f.removeprefix('Electron.app/Contents/') if f.startswith('Electron.app/') else 'Resources/'+f
            b=inp.read(f)
            if f in x.NameToInfo and f in a.NameToInfo and x.getinfo(f).CRC!=a.getinfo(f).CRC:
                b=fat(b,a.read(f))
            if name=='Info.plist':
                p=plistlib.loads(b)
                p.pop('ElectronAsarIntegrity',None)
                p.update(CFBundleName='ARTINX-Soul',CFBundleDisplayName='ARTINX-Soul',CFBundleIdentifier='org.artinx.soul',CFBundleShortVersionString='1.4.0',CFBundleVersion='25',NSLocalNetworkUsageDescription='发现和加入本地 ARTINX-Soul 房间或主持对局。')
                b=plistlib.dumps(p)
            if name=='Resources/electron.icns':
                Image.open(BytesIO(png(1024))).save(d/'app.icns')
                b=(d/'app.icns').read_bytes()
            put(pre+name,b,inp.getinfo(f).external_attr>>16)
        resources(pre+'Resources/',mac,'ARTINX-Soul-Mac/game/')
print(dest,dest.stat().st_size,hashlib.sha256(dest.read_bytes()).hexdigest())
