"""Colour the raised RMUC 2027 print directly on the measured terrain.

Offline only. Requires numpy, scipy, shapely >= 2.1. From the repository root run
    python scripts/bake_step_paint.py path/to/RMUC2027_V1.1.0.stp
    bun scripts/bake_field.ts

Set the terrain entry in frontend/src/heavyConcept.ts to the printed cache
revision. The saved map path in the rules and replays stays unchanged.

Use the original, unmodified terrain as the template. The outpost foot also comes from STEP. Node
transforms, collision data and material definitions are not generated here.
"""

import argparse
import collections
import hashlib
import json
import re
import struct
import subprocess
from math import atan2, ceil, pi
from pathlib import Path

import numpy as np
import shapely as sh
from scipy.interpolate import BSpline

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument("step", type=Path)
parser.add_argument("--template", type=Path, help="Unmodified map from 9c463e98 (defaults to the Git object)")
parser.add_argument("--out", type=Path, default=Path("frontend/public/assets/map-rmuc2027-terrain.glb"))
args = parser.parse_args()
b = (
    args.template.read_bytes()
    if args.template
    else subprocess.check_output(["git", "cat-file", "blob", "64ca0881f17396db410e7de14d69cd0b850b1cb8"])
)
data = args.step.read_bytes()
if hashlib.sha256(b).hexdigest() != "eff6e4b619bfe1710a5216b09f8e193e66eb5f2e9b917f2718f7f3ef5f8bcfd8":
    raise ValueError("Expected original 9c463e98 map-rmuc2027-terrain.glb")
if hashlib.sha256(data).hexdigest() != "c41256f923d4f9e4abd72b41892f5a75a8a5c6e9533e7e9a33cade7ea45ad352":
    raise ValueError("Expected RMUC2027_V1.1.0.stp")
json_size = struct.unpack("<I", b[12:16])[0]
g = json.loads(b[20 : 20 + json_size])


def get(i):
    a = g["accessors"][i]
    v = g["bufferViews"][a["bufferView"]]
    return np.frombuffer(
        b,
        dtype={5126: "<f4", 5123: "<u2", 5125: "<u4"}[a["componentType"]],
        count=a["count"] * {"SCALAR": 1, "VEC3": 3, "VEC2": 2}[a["type"]],
        offset=28 + json_size + v["byteOffset"] + a.get("byteOffset", 0),
    ).reshape(a["count"], -1)


def nodes():
    for n in g["nodes"]:
        if "mesh" not in n:
            continue
        p = g["meshes"][n["mesh"]]["primitives"][0]
        if g["materials"][p["material"]]["name"] == "MeasuredField":
            attrs = p["attributes"]
            yield (
                n["name"],
                n["extras"]["stepInstance"],
                get(attrs["POSITION"]).astype(float),
                get(attrs["NORMAL"]),
                get(p["indices"]).reshape(-1, 3),
            )


# The file is ordered by entity type. Index the Part 21 record offsets
# once, decoding only the solids, faces and placement chains used below.
offsets = np.zeros(5000000, dtype="uint32")
for m in re.finditer(rb"^#(\d+)=", data, re.MULTILINE):
    offsets[int(m[1])] = m.end()


def s(i):
    k = int(offsets[i])
    assert k, i
    return data[k : data.index(b";", k)].decode("ascii").replace("\r", "").replace("\n", "")


def typ(i):
    return s(i).split("(")[0]


def refs(i):
    return list(map(int, re.findall(r"#(\d+)", s(i))))


def xyz(i):
    return np.array(list(map(float, s(i).split("(")[-1].split(")")[0].split(","))))


def place(i):
    p, z, x = map(xyz, refs(i))
    mat = np.eye(4)
    mat[:3, :3] = np.stack((x, np.cross(z, x), z), 1)
    mat[:3, 3] = p
    return mat


def transform(n):
    link = [
        i
        for i in range(n, n + 28)
        if offsets[i] and typ(i) == "CONTEXT_DEPENDENT_SHAPE_REPRESENTATION" and n in refs(refs(i)[1])
    ]
    assert len(link) == 1, (n, link)
    rep, up, t = refs(refs(link[0])[0])
    a, b = map(place, refs(t))
    return rep, up, b @ np.linalg.inv(a)


def faces(rep):
    for solid in refs(rep):
        if typ(solid) not in ("MANIFOLD_SOLID_BREP", "BREP_WITH_VOIDS"):
            continue
        yield from refs(refs(solid)[0])


# Child occurrence -> parent occurrences up to representation #38563.
paths = {
    38564: [],
    1973534: [2583883],
    1982565: [2583883],
    1991595: [2583883],
    70911: [1921046, 2583883],
    2602004: [2638642, 3752272],
    3770354: [3770442, 3776608],
    3792042: [3820547],
    3836446: [3836531],
    4082210: [4082260],
    4082276: [4082327],
}


def edges(bd):
    """Walk a STEP edge loop in order. Limit chord error on the rounded arrows to 0.1 mm."""
    for o in refs(refs(bd)[0]):
        e = refs(o)[0]
        a, b, c = refs(e)
        a, b = xyz(refs(a)[0]), xyz(refs(b)[0])
        if s(o).endswith(".F.)"):
            a, b = b, a
        yield a
        if typ(c) == "LINE":
            continue
        if typ(c) == "CIRCLE":
            pl = place(refs(c)[0])
            u = a - pl[:3, 3]
            v = np.cross(pl[:3, 2], u)
            angle = atan2((b - pl[:3, 3]) @ v, (b - pl[:3, 3]) @ u)
            sign = 1 if s(o).endswith(".T.)") == s(e).endswith(".T.)") else -1
            if angle * sign < 0:
                angle += sign * 2 * pi
            for t in np.linspace(0, angle, 1 + ceil(abs(angle) * np.sqrt(np.linalg.norm(u) / 0.8)))[1:-1]:
                yield pl[:3, 3] + u * np.cos(t) + v * np.sin(t)
        else:
            assert typ(c) == "B_SPLINE_CURVE_WITH_KNOTS"
            k = int(s(c).split(",")[1])
            cp = np.array([xyz(i) for i in refs(c)])
            m, w = re.findall(r"\(([^()]+)\)", s(c))[-2:]
            knots = np.repeat(np.fromstring(w, sep=","), np.fromstring(m, sep=",", dtype=int))
            p = BSpline(knots, cp, k)(np.linspace(knots[0], knots[-1], max(13, len(cp) * 3)))
            if np.linalg.norm(a - p[-1]) < np.linalg.norm(a - p[0]):
                p = p[::-1]
            assert np.linalg.norm(p[0] - a) + np.linalg.norm(p[-1] - b) < 0.01, c
            yield from p[1:-1]


def paint(n, parents=None):
    """Return upward paint faces with their original colours, height and cutouts."""
    rep, up, t = transform(n)
    # The two roads reference both surface models and solid representations.
    if n in (3792042, 3836446):
        relation = {3792042: 3791979, 3836446: 3836384}[n]
        assert refs(relation)[0] == rep
        rep = refs(relation)[1]
    for p in paths[n] if parents is None else parents:
        r, u, m = transform(p)
        assert r == up
        t = m @ t
        up = u
    assert up == 38563
    # Output [x,z,y] in mm
    m = np.array([[-1, 0, 0, 0.0072], [0, 1, 0, -1624.343676], [0, 0, 1, 1837.738086]]) @ t
    fs = set(faces(rep))
    for j in range(min(fs), rep):
        if not offsets[j] or typ(j) not in ("STYLED_ITEM", "OVER_RIDING_STYLED_ITEM"):
            continue
        st, f, *_ = refs(j)
        if f not in fs:
            continue
        col = refs(st)[0]
        while typ(col) not in ("COLOUR_RGB", "DRAUGHTING_PRE_DEFINED_COLOUR"):
            col = refs(col)[0]
        if col not in (1, 4, 8, 24, 26, 30):
            continue
        surface = refs(f)[-1]
        if typ(surface) != "PLANE":
            continue
        pl = place(refs(surface)[0])
        normal = m[:, :3] @ pl[:3, 2] * (1 if s(f).endswith(".T.)") else -1)
        if normal[2] < 0.5:
            continue
        rings = [np.array(list(edges(bd))) @ m[:, :3].T + m[:, 3] for bd in refs(f)[:-1]]
        pg = sh.Polygon(rings[0][:, :2], [p[:, :2] for p in rings[1:]])
        assert pg.is_valid, (f, sh.is_valid_reason(pg))
        color = {1: "B", 4: "B", 8: "B", 24: "R", 26: "R", 30: "W"}[col]
        if n == 4082276 and color == "R":
            color = "B"
        yield f, color, normal, rings[0][0] @ normal, pg


# One reference top per inclined section. The NAUO of each surface is
# retained in the GLB. The perimeter of each fortress is on the main mat.
references = {
    38564: [34744, 29429],
    1973534: [1948628, 1953628, 1946480, 1947224],
    1991595: [1988600],
    1982565: [1979831],
    70911: [60881],
    2602004: [2601808],
    3770354: [3770017],
    3792042: [3787393, 3781291, 3784631],
    3836446: [3831272, 3831672, 3831072],
    4082210: [4080410],
    4082276: [4080410],
}
colors = {
    key: next(mat for mat in g["materials"] if mat["name"] == name + "FieldPaint")["pbrMetallicRoughness"][
        "baseColorFactor"
    ][:3]
    for key, name in [("W", "White"), ("R", "Red"), ("B", "Blue")]
}
colors.update(dark=(0.037, 0.036, 0.031), light=(0.125, 0.122, 0.113))
inks = {n: list(paint(n)) for n in paths}
# Both narrow steps reuse one red part. Follow each assembly chain and
# apply the side colour, just as for the two fortress instances.
for deck, parents, side in [(2602004, [2636275, 2638642, 3752272], "R"),
                            (3770354, [3770388, 3770442, 3776608], "B")]:
    strips = list(paint(2603913, parents))
    assert {f for f, *_ in strips} == {2603550, 2603571}
    inks[deck].extend((f, side, normal, h, poly) for f, _, normal, h, poly in strips)
# The five new corner marks sit on the pitched mat, split at its ridge.
for n in [4082210, 4082276]:
    inks[38564].extend(item for item in inks[n] if item[3] < 200)


def surface(n, x, norm, ix):
    """Cut the cap out of its mat so depth precision cannot produce stacked paint."""
    base = "dark" if n == 38564 else "light"
    a = x[ix][:, :, [0, 2, 1]] * 1000
    parts = []

    def add(points, normal, color):
        pts = points.reshape(-1, 3)
        parts.append(
            np.c_[
                pts[:, [0, 2, 1]] / 1000,
                np.broadcast_to(normal, pts.shape)[:, [0, 2, 1]],
                np.broadcast_to(colors[color], pts.shape),
            ]
        )

    def plane(shape, nn, h, color, base_height=None):
        # Separate vertices at colour seams. All positions are in [X,Z,Y] mm.
        def lift(xz, dist):
            return np.column_stack([xz, (dist - xz @ nn[:2]) / nn[2]])

        for poly in sh.get_parts(shape):
            if poly.geom_type != "Polygon" or poly.area < 0.0001:
                continue
            triangles = sh.get_parts(sh.constrained_delaunay_triangles(poly))
            assert abs(sh.area(triangles).sum() - poly.area) < 0.01
            coords = sh.get_coordinates(sh.orient_polygons(triangles, exterior_cw=True)).reshape(-1, 4, 2)[
                :, :3
            ]
            add(lift(coords.reshape(-1, 2), h), nn, color)
            if base_height is None:
                continue
            for ring in sh.get_rings(sh.orient_polygons(poly, exterior_cw=True)):
                xz = sh.get_coordinates(ring)
                high, low = lift(xz, h), lift(xz, base_height)
                # Close every edge, including holes in the lettering.
                tangent = np.diff(xz, axis=0)
                lengths = np.linalg.norm(tangent, axis=1)
                outward = (
                    np.column_stack([-tangent[:, 1], tangent[:, 0], np.zeros(len(tangent))])
                    / lengths[:, None]
                )
                wall = np.stack([high[:-1], low[:-1], high[1:], high[1:], low[:-1], low[1:]], 1)
                add(wall, np.repeat(outward, 6, axis=0), color)

    used = np.zeros(len(ix), bool)
    count = 0
    for ref in references[n]:
        _, _, nn, h, _ = next(i for i in inks[n] if i[0] == ref)
        # Select the 1 mm reference print, then lift each cap to its own
        # STEP level (including the raised labels on the mat). Include the original
        # export's triangles between the two levels, never a neighbouring deck.
        d = a @ nn - h
        select = (d.min(1) > -1.1) & (d.max(1) < 0.03) & ~used
        if n in (38564, 1973534):
            select &= a[:, :, 1].mean(1) * nn[1] > 0
        pg = sh.polygons(a[select, :, :2])
        # The largest triangle on each printed section belongs to the mat.
        support = a[select][sh.area(pg).argmax()]
        bottom = np.median(support @ nn)
        assert 0.95 < h - bottom < 1.03, (n, ref, bottom, h)
        used |= select
        # The GLB omitted the narrow returns and its simplified triangulation
        # bridged some caps to the mat. Retain the section perimeter, repairing
        # only sub-mm slits and holes left by those disconnected inner edges.
        patch = sh.union_all(pg, grid_size=0.01)
        polygons = [p for p in sh.get_parts(patch) if p.geom_type == "Polygon"]
        assert all(sh.Polygon(r).area < 200 for p in polygons for r in p.interiors)
        patch = sh.union_all([sh.Polygon(p.exterior) for p in polygons])
        areas = collections.defaultdict(list)
        for f, col, normal, level, poly in inks[n]:
            if np.linalg.norm(normal - nn) > 0.0001 or not 0.05 < level - bottom < (5 if n == 38564 else 1.5):
                continue
            areas[(col, round(level, 3))].append(poly)
            count += 1
        for (color, level), polys in sorted(areas.items(), key=lambda entry: -entry[0][1]):
            outline = sh.set_precision(sh.union_all(polys, grid_size=0.01).simplify(0.18), 0.01)
            cap = sh.intersection(patch, outline, grid_size=0.01)
            # A white edge on #1973534 meets the clipped boundary of the GLB.
            assert abs(cap.area - outline.area) < (220 if ref == 1953628 else 100), (n, ref, color, level, cap.area - outline.area)
            plane(cap, nn, level, color, bottom)
            patch = sh.difference(patch, outline, grid_size=0.01)
        plane(patch, nn, bottom, base)
    # Leave all other surfaces, transitions and raised details unchanged.
    if (~used).any():
        add(a[~used], norm[ix[~used]].reshape(-1, 3)[:, [0, 2, 1]], base)
    if n in screens:
        for points, normal in screen_faces(n):
            add(points, normal, "dark")
    vertices, idx = np.unique(np.concatenate(parts).astype("<f4"), axis=0, return_inverse=True)
    assert len(vertices) < 65536
    pts = vertices[:, :3]
    print(n, "STEP faces", count, "tri", len(ix), "->", len(idx) // 3, "vertices", len(vertices))
    return (
        pts,
        vertices[:, 3:6],
        (pts[:, [0, 2]] / [28, 15] + 0.5).astype("<f4"),
        idx.astype("<u2"),
        vertices[:, 6:],
    )


def placement(instance, parents):
    rep, up, local = transform(instance)
    for link in parents:
        child, root, parent = transform(link)
        assert child == up
        local = parent @ local
        up = root
    assert up == 38563
    world = np.array([[-1, 0, 0, 0.0072], [0, 1, 0, -1624.343676], [0, 0, 1, 1837.738086]])
    return rep, world[[0, 2, 1]] @ local


def planar_parts(instance, parents, selected=None):
    rep, m = placement(instance, parents)
    for f in faces(rep):
        if selected and f not in selected:
            continue
        surface = refs(f)[-1]
        assert typ(surface) == "PLANE"
        axis = place(refs(surface)[0])
        normal = m[:, :3] @ axis[:3, 2] * (1 if s(f).endswith(".T.)") else -1)
        borders = sorted(refs(f)[:-1], key=lambda bd: typ(bd) != "FACE_OUTER_BOUND")
        rings = [np.array(list(edges(bd))) for bd in borders]
        basis = axis[:3, :2]
        loops = [(ring - axis[:3, 3]) @ basis for ring in rings]
        polygon = sh.Polygon(loops[0], loops[1:])
        assert polygon.is_valid
        tris = sh.get_parts(sh.constrained_delaunay_triangles(polygon))
        assert abs(sh.area(tris).sum() - polygon.area) < .001
        points = sh.get_coordinates(sh.orient_polygons(tris)).reshape(-1, 4, 2)[:, :3]
        xyz = (points @ basis.T + axis[:3, 3]) @ m[:, :3].T + m[:, 3]
        if np.cross(xyz[0, 1]-xyz[0, 0], xyz[0, 2]-xyz[0, 0]) @ normal < 0:
            xyz = xyz[:, ::-1]
        yield xyz.reshape(-1, 3) / 1000, normal


def outpost_foot(node):
    # Retain the through slot and the stepped underside, even on the mirrored foot.
    parts = []
    for points, normal in planar_parts(1992474, [2583883]):
        parts.append(np.c_[points - node["translation"], np.broadcast_to(normal, points.shape)])
    assert len(parts) == 21
    vertices, indices = np.unique(np.vstack(parts).astype("<f4"), axis=0, return_inverse=True)
    return vertices[:, :3], vertices[:, 3:], indices.flatten().astype("<u2")


# Exposed safety screens on the independent narrow and wide stair assemblies.
# Keep only the perforated front and its rim. The opaque riser backs them.
screens = {
    2602004: ([2636140,2636157,2636174,2636191,2636208,2636225], [2636275,2638642,3752272]),
    3770354: ([2636140,2636157,2636174,2636191,2636208,2636225], [3770388,3770442,3776608]),
    3792042: ([3793138,3793155,3820446], [3820496,3820547]),
    3836446: ([3793138,3793155,3820446], [4998388]),
}


def screen_faces(n):
    instances, parents = screens[n]
    for instance in instances:
        exposed = {3811162,3811419} if instance == 3820446 else {2633833,2633993}
        for points, normal in planar_parts(instance, parents, exposed):
            yield points[:, [0,2,1]] * 1000, normal[[0,2,1]]


def roof_corners(x, normals=None):
    # The roof is split between the deck mesh and StepSideFaces in the template.
    # Use the outer loops of the separate top and soffit, without screw holes.
    for instance, parents in [(2638589,[2638642,3752272]), (3770371,[3770442,3776608])]:
        rep, m = placement(instance, parents)
        for face in [2637403,2637543]:
            assert face in faces(rep)
            outer, = [bd for bd in refs(face)[:-1] if typ(bd) == "FACE_OUTER_BOUND"]
            corners = (np.array(list(edges(outer))) @ m[:, :3].T + m[:, 3]) / 1000
            assert len(corners) == 4
            for corner in corners:
                # Old soffit ended at the supports. Its four vertices are
                # recessed by up to 69 mm along the pitch of the roof.
                same = (np.abs(x[:, 0]-corner[0]) < .0001) & (np.abs(x[:, 2]-corner[2]) < .071)
                same &= np.abs(x[:, 1]-corner[1]) < .002
                # Coincident front-facing vertices belong to the supports.
                # Moving those with the soffit would tilt the vertical walls.
                if normals is not None:
                    same &= np.abs(normals[:, 2]) < .5
                    assert same.sum() == (2 if face == 2637543 else 1)
                x[same] = corner
    return x


def write_asset(target):
    assert g["images"] == [{"bufferView": len(g["bufferViews"]) - 1, "mimeType": "image/jpeg"}]
    del g["textures"], g["images"]
    g["bufferViews"].pop()
    payload = [
        b[28 + json_size + v["byteOffset"] : 28 + json_size + v["byteOffset"] + v["byteLength"]]
        for v in g["bufferViews"]
    ]

    def replace(i, arr):
        acc = g["accessors"][i]
        v = acc["bufferView"]
        payload[v] = arr.tobytes()
        acc["count"] = len(arr)
        if "min" in acc:
            acc["min"] = np.atleast_1d(arr.min(axis=0)).tolist()
            acc["max"] = np.atleast_1d(arr.max(axis=0)).tolist()

    sides = next(n for n in g["nodes"] if n["name"] == "StepSideFaces")
    side_attr = g["meshes"][sides["mesh"]]["primitives"][0]["attributes"]
    position = side_attr["POSITION"]
    replace(position, roof_corners(get(position).copy(), get(side_attr["NORMAL"])))
    foot, mirror = [n for n in g["nodes"] if n["name"] in ("CADOutpostFoot18A", "CADOutpostFoot18B")]
    assert foot["mesh"] == mirror["mesh"] and mirror["rotation"] == [0, 1, 0, 0]
    foot["extras"] = {"stepInstance": 1992474}
    mirror["extras"] = {"stepInstance": 1992491}
    primitive = g["meshes"][foot["mesh"]]["primitives"][0]
    xyz, normals, indices = outpost_foot(foot)
    attr = primitive["attributes"]
    tint = np.frombuffer(payload[g["accessors"][attr["COLOR_0"]]["bufferView"]], np.uint8).reshape(-1, 4)
    assert np.all(tint == tint[0])
    replace(attr["POSITION"], xyz)
    replace(attr["NORMAL"], normals)
    replace(attr["COLOR_0"], np.broadcast_to(tint[0], (len(xyz), 4)))
    replace(primitive["indices"], indices)

    # The immutable template uses V1.0 occurrence numbers.
    occurrences = {
        24852: 38564, 1782087: 1973534, 1791076: 1982565, 1800066: 1991595,
        54269: 70911, 2643660: 2602004, 3776096: 3770354, 3797446: 3792042,
        3813268: 3836446, 4059151: 4082210, 4059193: 4082276,
    }
    for node in g["nodes"]:
        extra = node.get("extras", {})
        if extra.get("stepInstance") in occurrences:
            extra["stepInstance"] = occurrences[extra["stepInstance"]]
    for name, n, x, norm, ix in nodes():
        mesh = next(m for m in g["nodes"] if m["name"] == name)
        p = g["meshes"][mesh["mesh"]]["primitives"][0]
        attr = p["attributes"]
        if n in screens:
            mesh["extras"]["stepScreens"] = screens[n][0]
        if n in (2602004, 3770354):
            roof_corners(x)
        xyz, normals, uvs, indices, pigment = surface(n, x, norm, ix)
        for key, arr in [("POSITION", xyz), ("NORMAL", normals), ("TEXCOORD_0", uvs)]:
            replace(attr[key], arr)
        replace(p["indices"], indices)
        attr["COLOR_0"] = len(g["accessors"])
        g["accessors"].append(
            {"bufferView": len(payload), "componentType": 5126, "type": "VEC3", "count": len(pigment)}
        )
        g["bufferViews"].append({"buffer": 0})
        payload.append(pigment.tobytes())
    mat = next(m for m in g["materials"] if m["name"] == "MeasuredField")
    del mat["pbrMetallicRoughness"]["baseColorTexture"]
    blob = bytearray()
    for v, raw in zip(g["bufferViews"], payload, strict=True):
        v.update(byteOffset=len(blob), byteLength=len(raw))
        blob.extend(raw)
        blob.extend(bytes(-len(blob) % 4))
    g["buffers"][0]["byteLength"] = len(blob)
    head = json.dumps(g, separators=(",", ":")).encode()
    head += b" " * (-len(head) % 4)
    target.write_bytes(
        struct.pack("<4sIII4s", b"glTF", 2, 28 + len(head) + len(blob), len(head), b"JSON")
        + head
        + struct.pack("<I4s", len(blob), b"BIN\0")
        + blob
    )


write_asset(args.out)
print("Terrain cache revision", hashlib.sha256(args.out.read_bytes()).hexdigest()[:12])
