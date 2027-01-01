"""Bake the V1.1.0 field and robot armor from the repository root.
Run python scripts/bake_structure_armor.py <path to RMUC2027_V1.1.0.stp>
with numpy, cadquery-ocp 7.7.2, Node and the project's JS dependencies.
Refresh the robot occlusion data and matrix lineup after changing this mesh.
"""
import hashlib
import json
import re
import struct
import sys
from pathlib import Path
from tempfile import TemporaryDirectory

import numpy as np
from OCP.BRep import BRep_Tool
from OCP.BRepMesh import BRepMesh_IncrementalMesh
from OCP.IFSelect import IFSelect_RetDone
from OCP.STEPControl import STEPControl_Reader
from OCP.TopAbs import TopAbs_FACE, TopAbs_REVERSED
from OCP.TopExp import TopExp_Explorer
from OCP.TopLoc import TopLoc_Location
from OCP.TopoDS import TopoDS

data = Path(sys.argv[1]).read_bytes()
digest = hashlib.sha256(data).hexdigest()
if digest != 'c41256f923d4f9e4abd72b41892f5a75a8a5c6e9533e7e9a33cade7ea45ad352':
    raise ValueError('Expected RMUC2027_V1.1.0.stp, December 30 export')
# Only feed the selected B-reps and their referenced topology to OpenCascade.
offsets = np.zeros(4999000, 'i')
for match in re.finditer(rb'#(\d+)=', data):
    offsets[int(match[1])] = match.end()


def record(i):
    a = int(offsets[i])
    return data[a:data.index(b';', a)]


def refs(i):
    return list(map(int, re.findall(rb'#(\d+)', record(i))))


def point(i):
    return np.array(list(map(float, record(i).split(b'(')[-1].split(b')')[0].split(b','))))


def lens(i):
    # Centre the UVs on the actual inset window, not on the housing.
    vertices = {refs(edge)[j] for oe in refs(refs(refs(i)[0])[0])
                for edge in refs(oe) for j in (0, 1)}
    pts = np.array([point(refs(v)[0]) for v in vertices])
    normal = point(refs(refs(refs(i)[-1])[0])[1])
    if record(i).endswith(b'.F.)'):
        normal *= -1
    right = np.cross([0, 1, 0], normal)
    right /= np.linalg.norm(right)
    basis = np.column_stack([right, np.cross(normal, right), normal])
    box = pts @ basis
    assert np.allclose(np.ptp(box, axis=0), [115, 100, 0], atol=.05)
    return ((box.max(0) + box.min(0)) / 2) @ basis.T, basis


def tessellate(solid):
    todo = [solid, 38510, 38506, 38513, 38519, 38560]
    records = {38511: b"ADVANCED_BREP_SHAPE_REPRESENTATION('',(#38510,#%d),#38506)" % solid}
    while todo:
        i = todo.pop()
        if i not in records:
            records[i] = record(i)
            todo.extend(refs(i))
    with TemporaryDirectory() as folder:
        path = Path(folder) / 'part.stp'
        with path.open('wb') as stream:
            stream.write(data[:data.index(b'DATA;')+5])
            for i in sorted(records):
                stream.write(b'\n#%d=%s;' % (i, records[i]))
            stream.write(b'\nENDSEC;\nEND-ISO-10303-21;\n')
        reader = STEPControl_Reader()
        if reader.ReadFile(str(path)) != IFSelect_RetDone or reader.TransferRoots() != 1:
            raise ValueError(f'Cannot transfer STEP solid #{solid}')
        shape = reader.OneShape()
    BRepMesh_IncrementalMesh(shape, .25, False, .55, True)
    exp = TopExp_Explorer(shape, TopAbs_FACE)
    while exp.More():
        face = TopoDS.Face_s(exp.Current())
        loc = TopLoc_Location()
        tri = BRep_Tool.Triangulation_s(face, loc)
        if tri and tri.NbTriangles():
            pos = np.array([tri.Node(j+1).Transformed(loc.Transformation()).Coord()
                            for j in range(tri.NbNodes())])
            ix = np.array([tri.Triangle(j+1).Get() for j in range(tri.NbTriangles())]) - 1
            if face.Orientation() == TopAbs_REVERSED:
                ix = ix[:, ::-1]
            yield pos, ix
        exp.Next()

# Weld the CAD edges before simplification. The front window is kept separate
# so it remains planar and no emissive UV ever leaks into the plastic rim.
def weld(chunks):
    offset = 0
    indices, points = [], []
    for p, ix in chunks:
        points.append(p)
        indices.append(ix + offset)
        offset += len(p)
    xyz, inv = np.unique(np.concatenate(points).round(3), axis=0, return_inverse=True)
    return xyz, inv.reshape(-1)[np.concatenate(indices)]


def simplify(chunks, films):
    import subprocess
    xyz, ix = weld(chunks)
    script = """
    const fs=require('fs'),{MeshoptSimplifier:s}=require('meshoptimizer');
    s.ready.then(()=>{
    const p=new Float32Array(fs.readFileSync(process.argv[1]).buffer);
    const i=new Uint32Array(fs.readFileSync(process.argv[2]).buffer);
    const [out]=s.simplify(i,p,3,0,.38,['ErrorAbsolute','LockBorder']);
    // Cull enclosed internals. Keep a one-ring margin around all exposed
    // vertices, including holes and edges seen only at grazing angles.
    const T=require('three'),{MeshBVH}=require('three-mesh-bvh');
    const film=new Float32Array(fs.readFileSync(process.argv[3]).buffer);
    const g=new T.BufferGeometry(),v=new T.BufferAttribute(new Float32Array([...p,...film]),3);
    g.setAttribute('position',v);
    g.setIndex([...out,...Array.from({length:film.length/3},(_,j)=>p.length/3+j)]);
    const tree=new MeshBVH(g),ray=new T.Ray(),triangle=new T.Triangle(),visible=new Set();
    const directions=[];
    for(let x=-1;x<=1;x++)for(let y=-1;y<=1;y++)for(let z=-1;z<=1;z++)
        if(x||y||z)directions.push(new T.Vector3(x,y,z).normalize());
    for(let t=0;t<out.length;t+=3){
        triangle.setFromAttributeAndIndices(v,out[t],out[t+1],out[t+2]);
        const normal=triangle.getNormal(new T.Vector3());
        if(normal.lengthSq()<.5)continue;
        triangle.getMidpoint(ray.origin);
        for(const d of [normal,...directions]){
            if(d.dot(normal)<.001)continue;
            ray.direction.copy(d);
            if(!tree.raycastFirst(ray,T.DoubleSide,.003)){
                for(let k=0;k<3;k++)visible.add(out[t+k]);
                break;
            }
        }
    }
    const keep=[];
    for(let t=0;t<out.length;t+=3)if(visible.has(out[t])||visible.has(out[t+1])||visible.has(out[t+2]))
        keep.push(out[t],out[t+1],out[t+2]);
    fs.writeFileSync(process.argv[2],new Uint32Array(keep));});
    """
    with TemporaryDirectory() as tmp:
        p, f = Path(tmp)/'pos', Path(tmp)/'ix'
        xyz.astype('<f4').tofile(p)
        ix.astype('<u4').tofile(f)
        window = Path(tmp)/'window'
        np.vstack(films).astype('<f4').tofile(window)
        subprocess.run(['node', '-e', script, str(p), str(f), str(window)], check=True)
        return xyz, np.fromfile(f, '<u4').reshape(-1, 3)


doc = dict(asset=dict(version='2.0', generator='bake_structure_armor.py', extras=dict(sha256=digest)),
           materials=[dict(pbrMetallicRoughness={})], scene=0, scenes=[dict(nodes=[])], nodes=[], meshes=[], accessors=[], bufferViews=[])
binary = bytearray()


def accessor(array, kind, component, **extra):
    arr = array.astype({5126: '<f4', 5123: '<u2', 5121: 'u1'}[component])
    view = dict(buffer=0, byteOffset=len(binary), byteLength=arr.nbytes)
    binary.extend(arr.tobytes())
    binary.extend(bytes(-len(binary) % 4))
    doc['accessors'].append(dict(bufferView=len(doc['bufferViews']), componentType=component,
                                 count=len(arr), type=kind, **extra))
    doc['bufferViews'].append(view)
    return len(doc['accessors']) - 1


def mesh(points, ix, film, rotor):
    # Split normals at mechanical edges. Keep the housing and window in one draw.
    triangles = points[ix]
    normals = np.cross(triangles[:, 1]-triangles[:, 0], triangles[:, 2]-triangles[:, 0])
    lengths = np.linalg.norm(normals, axis=1)
    ix, normals = ix[lengths > 1e-6], normals[lengths > 1e-6]/lengths[lengths > 1e-6, None]
    keys = np.column_stack([ix.ravel(), np.repeat(np.rint(normals*1.6), 3, axis=0)])
    groups, inv = np.unique(keys.astype(int), axis=0, return_inverse=True)
    inv = inv.ravel()
    n = np.zeros((len(groups), 3))
    np.add.at(n, inv, np.repeat(normals, 3, axis=0))
    n /= np.maximum(np.linalg.norm(n, axis=1, keepdims=True), 1e-10)
    hull = points[groups[:, 0]]
    window, front = film
    assert len(hull) + len(window) < 65536
    pos = np.vstack([hull, window]) / 1000
    shade = np.where(hull[:, 2] > -22, 5, 11)
    color = np.repeat(np.r_[shade, np.full(len(window), 2)][:, None], 3, axis=1)
    uv = np.vstack([np.zeros((len(hull), 2)), .5+window[:, :2]/[120, 108]])
    normal = np.vstack([n, np.tile([0, 0, 1], (len(window), 1))])
    if not rotor:
        # Synchronous, shared with garage, thumbnails, AO bake and private rigs.
        plate.update(positions=np.rint(pos*100000).astype(int).ravel().tolist(),
                     normals=np.rint(normal*127).astype(int).ravel().tolist(),
                     window=len(hull), indices=np.r_[inv, front.ravel()+len(hull)].tolist())
        return
    attrs = dict(POSITION=accessor(pos, 'VEC3', 5126, min=pos.min(0).tolist(), max=pos.max(0).tolist()),
                 NORMAL=accessor(normal, 'VEC3', 5126),
                 COLOR_0=accessor(color, 'VEC3', 5121, normalized=True),
                 TEXCOORD_0=accessor(uv, 'VEC2', 5126))
    indices = np.r_[inv, front.ravel()+len(hull)]
    doc['meshes'].append(dict(primitives=[dict(attributes=attrs, material=0, indices=accessor(indices, 'SCALAR', 5123))]))
    print('triangles', len(indices)//3, 'bounds', pos.min(0), pos.max(0))
    return len(doc['meshes']) - 1


def bake(solid, windows, rotation, shift, rotor=False):
    poses = [lens(i) for i in windows]
    films = {}
    body = []
    for p, ix in tessellate(solid):
        for i, (origin, basis) in enumerate(poses):
            if len(p) >= 24 and np.max(abs((p-origin) @ basis[:, 2])) < .001:
                q = (p-origin) @ basis
                if np.allclose(np.ptp(q, axis=0), [115, 100, 0], atol=.05):
                    films[i] = (q, ix)
                    break
        else:
            body.append((p, ix))
    occluders = [(q[ix] @ poses[i][1].T + poses[i][0]).reshape(-1, 3) for i, (q, ix) in films.items()]
    points, faces = simplify(body, occluders)
    if rotor:
        # Split the one-piece rotating B-rep into three lighting zones only
        # after tessellation. No geometry is removed at the sector boundaries.
        centers = points[faces].mean(1)
        zones = np.argmin([np.linalg.norm(centers-o, axis=1) for o, _ in poses], axis=0)
        shift[1] = 1216 - np.mean([o[1] for o, _ in poses])
    for i, (origin, basis) in enumerate(poses):
        if rotor or i == 0:
            index = mesh((points-origin) @ basis, faces[zones == i] if rotor else faces, films[i], rotor)
        t = np.eye(4)
        t[:3, :3] = rotation @ basis
        t[:3, 3] = (rotation @ origin + shift) / 1000
        if not rotor:
            plate['crown'].append(t.T.ravel().tolist())
            continue
        doc['scenes'][0]['nodes'].append(len(doc['nodes']))
        doc['nodes'].append(dict(name='Rotor' + str(i), mesh=index,
                                 matrix=t.T.ravel().tolist(), extras=dict(stepSolidId=solid, stepFace=windows[i])))


# The three identical upper modules share one tessellation, in their actual
# STEP poses. The base's foot plane is at -1 mm. The rotor axis is the 41 mm
# cylinder in #2420107. Keep all three heights relative to the referee datum.
plate = dict(stepSolidId=4846161, crown=[])
bake(4846161, [4830105, 4726646, 4623117], np.array([[0, 0, 1], [0, 1, 0], [-1, 0, 0]]), [0, 1, 0])
Path('frontend/src/stepPlate.json').write_text(json.dumps(plate, separators=(',', ':'))+'\n')
bake(2420107, [2401770, 2287143, 2337563], np.diag([-1, 1, -1]), [-9.44, 0, -1.05], True)
doc['buffers'] = [dict(byteLength=len(binary))]
header = json.dumps(doc, separators=(',', ':')).encode()
header += b' ' * (-len(header) % 4)
output = Path('frontend/public/assets/structure-armor-v11.glb')
output.write_bytes(struct.pack('<4sIII4s', b'glTF', 2, 28+len(header)+len(binary), len(header), b'JSON')
                   + header + struct.pack('<I4s', len(binary), b'BIN\0') + binary)
