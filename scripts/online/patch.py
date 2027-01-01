"""Write just the new desktop entry. Leave the installed main.cjs untouched."""
from pathlib import Path
import json
import sys
import zipfile

src = Path(__file__).resolve().parent
room, output = map(Path, sys.argv[1:3])
config = json.loads(room.read_text('utf8'))
if set(config) != {'origin','pin'}:
    raise ValueError('Room configuration must contain only the public endpoint and certificate pin')
entry = dict(name='artinx-soul',productName='ARTINX-Soul',version='0.8.0',main='online/choose.cjs')
with zipfile.ZipFile(output,'w',zipfile.ZIP_DEFLATED) as archive:
    archive.write(src.parents[1]/'frontend/src/decision.mjs','online/decision.mjs')
    for file in ('panel.cjs','choose.cjs','main.cjs','preload.cjs','update.cjs','public.pem'):
        archive.write(src/file,'online/'+file)
    archive.write(src.parents[1]/'THIRD_PARTY_NOTICES.md','online/THIRD_PARTY_NOTICES.md')
    archive.writestr('online/room.json',json.dumps(config))
    archive.writestr('package.json',json.dumps(entry))
    archive.writestr('package.original.json',json.dumps(dict(entry,main='main.cjs')))
