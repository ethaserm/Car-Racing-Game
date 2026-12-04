"""
Golden Hour low-poly environment props for the racer.

Builds every prop from scratch with bpy/bmesh (seeded random variation, fully
reproducible) and exports them to client/public/models/props.glb.

Run:   python3 tools/blender/props.py            (bpy as a python module)
   or: blender -b -P tools/blender/props.py

Conventions
  * Blender is Z-up; the glTF exporter converts to Y-up, so Blender -Y == glTF +Z.
  * Each prop is ONE root mesh object, origin at its ground centre (z=0), metres.
  * One shared flat-colour material per palette key (no textures), flat shading.
  * barrier_seg / kerb_seg run along Blender Y (== glTF Z) centred on the origin
    and tile seamlessly (even number of alternating colour blocks).
  * gate: opening along X, banner faces +/-Y (== glTF +/-Z).
"""
import math
import os
import random
import sys
import zlib

import bpy
import bmesh
from mathutils import Matrix, Vector

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(os.path.dirname(HERE))
OUT = os.path.join(ROOT, "client", "public", "models", "props.glb")

TAU = math.tau

# --------------------------------------------------------------------------
# Palette (sRGB hex).  One material per key, shared across every prop.
# --------------------------------------------------------------------------
PALETTE = {
    # greens
    "meadow": "B2D463",
    "meadow_dk": "9BC85A",
    "leaf_lt": "A9D35B",
    "leaf": "7FBF4A",
    "leaf_dk": "5C9C3C",
    "pine_lt": "6CBB5A",
    "pine": "4E9C4C",
    "pine_dk": "336E3D",
    "palm": "8DCB4A",
    "palm_dk": "5E9F36",
    "autumn": "F0A93B",
    # woods
    "trunk_lt": "B37A4C",
    "trunk": "8E5B3A",
    "trunk_dk": "64402C",
    "wood": "D29B62",
    # rocks
    "rock_lt": "C7B8A4",
    "rock": "A8978A",
    "rock_dk": "857466",
    "ochre": "CFA167",
    "ochre_dk": "B08250",
    # accents
    "coral": "F2543D",
    "cream": "FFF6E3",
    "gold": "FFC43D",
    "teal": "2FA0A8",
    "purple": "7B4DFF",
    "pink": "FF86B0",
    "ink": "2E2A36",
    "wall": "F6E0C0",
    "terracotta": "DC6A44",
    "terracotta_dk": "B9503A",
    "glass": "A9E1E6",
    "cloud": "FFF8EE",
    "peach": "FFD2B8",
}


def srgb_to_linear(c):
    return c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4


def hex_lin(h):
    return tuple(srgb_to_linear(int(h[i:i + 2], 16) / 255.0) for i in (0, 2, 4))


MATS = {}


def get_mat(key):
    if key in MATS:
        return MATS[key]
    col = (*hex_lin(PALETTE[key]), 1.0)
    m = bpy.data.materials.new("M_" + key)
    m.diffuse_color = col
    nt = m.node_tree
    bsdf = nt.nodes.get("Principled BSDF") if nt else None
    if bsdf is None:
        m.use_nodes = True
        bsdf = m.node_tree.nodes.get("Principled BSDF")
    bsdf.inputs["Base Color"].default_value = col
    bsdf.inputs["Roughness"].default_value = 0.85
    bsdf.inputs["Metallic"].default_value = 0.0
    MATS[key] = m
    return m


# --------------------------------------------------------------------------
# Geometry helpers
# --------------------------------------------------------------------------
class Part:
    """A temporary bmesh plus optional per-face palette keys."""

    def __init__(self):
        self.bm = bmesh.new()
        self.keys = {}

    def transform(self, m):
        bmesh.ops.transform(self.bm, matrix=m, verts=self.bm.verts[:])
        return self

    def fix_normals(self):
        bmesh.ops.recalc_face_normals(self.bm, faces=self.bm.faces[:])
        return self


class Prop:
    """Accumulates parts into one bmesh -> one mesh object."""

    def __init__(self, name):
        self.name = name
        self.bm = bmesh.new()
        self.mats = []

    def mi(self, key):
        if key not in self.mats:
            self.mats.append(key)
        return self.mats.index(key)

    def add(self, part, mat="cream", matrix=None):
        if matrix is not None:
            part.transform(matrix)
        part.bm.normal_update()
        vmap = {}
        for v in part.bm.verts:
            vmap[v] = self.bm.verts.new(v.co)
        for f in part.bm.faces:
            key = part.keys.get(f)
            if key is None:
                key = mat(f) if callable(mat) else mat
            try:
                nf = self.bm.faces.new([vmap[v] for v in f.verts])
            except ValueError:
                continue
            nf.material_index = self.mi(key)
            nf.smooth = False
        part.bm.free()

    def build(self, collection):
        bm = self.bm
        bmesh.ops.triangulate(bm, faces=bm.faces[:])
        me = bpy.data.meshes.new(self.name)
        bm.to_mesh(me)
        bm.free()
        for k in self.mats:
            me.materials.append(get_mat(k))
        for p in me.polygons:
            p.use_smooth = False
        ob = bpy.data.objects.new(self.name, me)
        collection.objects.link(ob)
        return ob


def V(x, y, z):
    return Vector((x, y, z))


def ring(r, z, segs, rot=0.0, cx=0.0, cy=0.0, jit=0.0, rng=None, sx=1.0, sy=1.0):
    pts = []
    for s in range(segs):
        a = rot + TAU * s / segs
        p = V(cx + r * sx * math.cos(a), cy + r * sy * math.sin(a), z)
        if jit:
            p += V(rng.uniform(-jit, jit), rng.uniform(-jit, jit), rng.uniform(-jit, jit) * 0.5)
        pts.append(p)
    return pts


def loft(rings, colorfn=None, cap_bottom=True, cap_top=True, cap_keys=(None, None), fix=True):
    """Rings ordered bottom->top, each CCW seen from +Z; a 1-point ring is an apex."""
    part = Part()
    bm = part.bm
    vr = [[bm.verts.new(p) for p in r] for r in rings]
    for i in range(len(vr) - 1):
        A, B = vr[i], vr[i + 1]
        n = max(len(A), len(B))
        for s in range(n):
            s2 = (s + 1) % n
            if len(A) == 1:
                vs = (A[0], B[s2], B[s])
            elif len(B) == 1:
                vs = (A[s], A[s2], B[0])
            else:
                vs = (A[s], A[s2], B[s2], B[s])
            try:
                f = bm.faces.new(vs)
            except ValueError:
                continue
            if colorfn:
                k = colorfn(i, s)
                if k:
                    part.keys[f] = k
    if cap_bottom and len(vr[0]) > 2:
        f = bm.faces.new(list(reversed(vr[0])))
        if cap_keys[0]:
            part.keys[f] = cap_keys[0]
        elif colorfn:
            k = colorfn(-1, 0)
            if k:
                part.keys[f] = k
    if cap_top and len(vr[-1]) > 2:
        f = bm.faces.new(vr[-1])
        if cap_keys[1]:
            part.keys[f] = cap_keys[1]
        elif colorfn:
            k = colorfn(len(vr) - 1, 0)
            if k:
                part.keys[f] = k
    if fix:
        part.fix_normals()
    return part


def lathe(profile, segs, colorfn=None, rot=0.0, jit=0.0, rng=None, sx=1.0, sy=1.0, **kw):
    rings = []
    for r, z in profile:
        if r <= 1e-6:
            rings.append([V(0, 0, z)])
        else:
            rings.append(ring(r, z, segs, rot, jit=jit * r, rng=rng, sx=sx, sy=sy))
    return loft(rings, colorfn, **kw)


def box(cx, cy, cz, sx, sy, sz):
    part = Part()
    bmesh.ops.create_cube(part.bm, size=1.0)
    for v in part.bm.verts:
        v.co = V(cx + v.co.x * sx, cy + v.co.y * sy, cz + v.co.z * sz)
    return part


def blob(r, subdiv=2, jit=0.12, rng=None, scale=(1, 1, 1), center=(0, 0, 0), floor=None):
    part = Part()
    bmesh.ops.create_icosphere(part.bm, subdivisions=subdiv, radius=r)
    for v in part.bm.verts:
        if jit:
            v.co += V(rng.uniform(-1, 1), rng.uniform(-1, 1), rng.uniform(-1, 1)) * (jit * r)
        v.co = V(center[0] + v.co.x * scale[0], center[1] + v.co.y * scale[1], center[2] + v.co.z * scale[2])
        if floor is not None and v.co.z < floor:
            v.co.z = floor
    return part


def hull(points):
    part = Part()
    bm = part.bm
    vs = [bm.verts.new(p) for p in points]
    res = bmesh.ops.convex_hull(bm, input=vs)
    kill = [g for g in res["geom_interior"] + res["geom_unused"] if isinstance(g, bmesh.types.BMVert)]
    if kill:
        bmesh.ops.delete(bm, geom=list(set(kill)), context="VERTS")
    part.fix_normals()
    return part


def beam(p0, p1, w, sides=4, w1=None, rot=None, colorfn=None, caps=True):
    p0, p1 = Vector(p0), Vector(p1)
    d = p1 - p0
    part = lathe([(w, 0.0), (w if w1 is None else w1, d.length)], sides,
                 colorfn=colorfn, rot=(math.pi / sides if rot is None else rot),
                 cap_bottom=caps, cap_top=caps)
    m = Matrix.Translation(p0) @ d.to_track_quat("Z", "Y").to_matrix().to_4x4()
    return part.transform(m)


def rock_points(rng, n, rx, ry, rz, sink=0.25, cx=0.0, cy=0.0, cz=0.0):
    pts = []
    for _ in range(n):
        u = rng.uniform(-1, 1)
        th = rng.uniform(0, TAU)
        s = math.sqrt(max(0.0, 1 - u * u))
        d = rng.uniform(0.82, 1.06)
        p = V(s * math.cos(th) * rx * d, s * math.sin(th) * ry * d, u * rz * d)
        p.z += rz * (1 - sink)
        p.z = max(p.z, -0.05)
        pts.append(p + V(cx, cy, cz))
    return pts


def face_poly(part, pts, key=None, up=None):
    """Add an n-gon (optionally forcing its normal to point along `up`)."""
    bm = part.bm
    if up is not None:
        n = (pts[1] - pts[0]).cross(pts[2] - pts[0])
        if n.dot(up) < 0:
            pts = list(reversed(pts))
    vs = [bm.verts.new(p) for p in pts]
    f = bm.faces.new(vs)
    if key:
        part.keys[f] = key
    return f


def seed(name):
    return random.Random(zlib.crc32(name.encode()))


# --------------------------------------------------------------------------
# Props
# --------------------------------------------------------------------------
def pick(rng, main, alt, p):
    return alt if rng.random() < p else main


def pine_tier(rng, zb, R, h, segs, rot, lean=(0.0, 0.0)):
    under = ring(R * 0.32, zb + h * 0.22, segs, rot)
    outer = []
    for s in range(segs):
        a = rot + TAU * s / segs
        if s % 2 == 0:
            r, z = R * rng.uniform(0.95, 1.1), zb - rng.uniform(0.04, 0.16) * h
        else:
            r, z = R * 0.68, zb + h * 0.2
        outer.append(V(r * math.cos(a), r * math.sin(a), z))
    mid = ring(R * 0.52, zb + h * 0.5, segs, rot + math.pi / segs, jit=0.05 * R, rng=rng)
    apex = [V(lean[0] + rng.uniform(-0.05, 0.05), lean[1] + rng.uniform(-0.05, 0.05), zb + h)]

    def col(row, s):
        if row <= 0:
            return "pine_dk"
        if row == 1:
            return pick(rng, "pine", "pine_lt", 0.3)
        return pick(rng, "pine_lt", "pine", 0.35)

    return loft([under, outer, mid, apex], col, cap_bottom=True, cap_top=False)


def make_pine(name, n, R0, h0, z0, dz, segs, taper, trunk_h, seed_name):
    rng = seed(seed_name)
    p = Prop(name)
    p.add(lathe([(0.26, -0.05), (0.2, 0.3), (0.14, trunk_h)], 7, rot=rng.uniform(0, 1),
                colorfn=lambda r, s: "trunk" if s % 2 else "trunk_lt"), "trunk")
    for i in range(n):
        t = i / (n - 1)
        R = R0 * (1 - taper * t) * rng.uniform(0.95, 1.05)
        h = h0 * (1 - 0.35 * t)
        zb = z0 + i * dz
        p.add(pine_tier(rng, zb, R, h, segs, rng.uniform(0, TAU)))
    return p


def palm_frond(rng, base, yaw, length, droop, width, n=7, keys=("palm", "palm_dk")):
    part = Part()
    bm = part.bm
    d = V(math.cos(yaw), math.sin(yaw), 0)
    side = V(-math.sin(yaw), math.cos(yaw), 0)
    up = V(0, 0, 1)
    rows = []
    for i in range(n + 1):
        s = i / n
        c = base + d * (length * s) + up * (length * (0.38 * s - droop * s * s))
        if i == n:
            rows.append((c, c, c))
            continue
        w = width * math.sin(math.pi * (0.18 + 0.82 * s)) ** 0.7
        if i % 2 == 1:
            w *= 1.45  # serrated leaflets
        rows.append((c + side * w - up * 0.32 * w, c + up * 0.04, c - side * w - up * 0.32 * w))

    def quad(a, b, c2, d2, key, flip_down=False):
        pts = [a, b, c2, d2]
        dedup = []
        for q in pts:
            if not any((q - e).length < 1e-6 for e in dedup):
                dedup.append(q)
        if len(dedup) < 3:
            return
        nrm = (dedup[1] - dedup[0]).cross(dedup[2] - dedup[0])
        want_up = not flip_down
        if (nrm.z > 0) != want_up:
            dedup.reverse()
        if flip_down:
            dedup = [q - up * 0.025 for q in dedup]
        vs = [bm.verts.new(q) for q in dedup]
        f = bm.faces.new(vs)
        part.keys[f] = key

    for i in range(n):
        L0, M0, R0 = rows[i]
        L1, M1, R1 = rows[i + 1]
        quad(M0, M1, L1, L0, keys[0])
        quad(M0, M1, R1, R0, keys[1])
        quad(M0, M1, L1, L0, "palm_dk", True)
        quad(M0, M1, R1, R0, "palm_dk", True)
    return part


def make_palm(name, H, segs_n, lean, n_fronds, frond_len, seed_name, coconuts=3):
    rng = seed(seed_name)
    p = Prop(name)

    def centre(t):
        return V(lean[0] * t * t, lean[1] * t * t, H * t)

    rings = [ring(0.42, -0.05, 6, 0.3)]
    keys = []
    rot = 0.3
    for k in range(segs_n):
        t0, t1 = k / segs_n, (k + 1) / segs_n
        c0, c1 = centre(t0), centre(t1)
        r = 0.30 - 0.11 * t0
        rot += rng.uniform(-0.25, 0.25)
        rings.append(ring(r * 0.86, c0.z, 6, rot, c0.x, c0.y))
        rings.append(ring(r * 1.04, c1.z - 0.02, 6, rot, c1.x, c1.y))
    keys = []

    def col(row, s):
        if row < 0:
            return "trunk_dk"
        if row == 0:
            return "trunk"
        seg = (row - 1) // 2
        if (row - 1) % 2 == 1:
            return "trunk_dk"
        return "trunk_lt" if seg % 2 == 0 else "trunk"

    p.add(loft(rings, col, cap_keys=("trunk_dk", "trunk_dk")))
    top = centre(1.0)
    p.add(blob(0.42, 1, 0.15, rng, scale=(1, 1, 0.7), center=(top.x, top.y, top.z + 0.05)), "palm_dk")
    for k in range(coconuts):
        a = TAU * k / coconuts + rng.uniform(-0.3, 0.3)
        p.add(blob(0.17, 1, 0.08, rng, center=(top.x + 0.28 * math.cos(a), top.y + 0.28 * math.sin(a), top.z - 0.22)),
              "trunk_dk")
    base = top + V(0, 0, 0.12)
    for k in range(n_fronds):
        yaw = TAU * k / n_fronds + rng.uniform(-0.2, 0.2)
        L = frond_len * rng.uniform(0.85, 1.1)
        droop = rng.uniform(0.7, 0.95)
        p.add(palm_frond(rng, base + V(0, 0, rng.uniform(-0.05, 0.08)), yaw, L, droop, 0.44 * L / 3.2))
    # two short upright young fronds in the centre
    for k in range(2):
        yaw = rng.uniform(0, TAU)
        p.add(palm_frond(rng, base + V(0, 0, 0.1), yaw, frond_len * 0.55, 0.15, 0.2, n=4))
    return p


def canopy_col(rng, light="leaf_lt", mid="leaf", dark="leaf_dk", accent=None, pa=0.0):
    def f(face):
        nz = face.normal.z
        if accent and rng.random() < pa:
            return accent
        if nz > 0.45:
            return pick(rng, light, mid, 0.25)
        if nz < -0.3:
            return dark
        return pick(rng, mid, light if nz > 0 else dark, 0.25)
    return f


def make_broadleaf_a():
    rng = seed("broadleaf_a")
    p = Prop("broadleaf_a")
    p.add(lathe([(0.34, -0.05), (0.24, 0.5), (0.2, 2.6)], 7, rot=0.2,
                colorfn=lambda r, s: "trunk" if s % 2 else "trunk_lt"))
    p.add(beam((0.0, 0.0, 1.9), (0.9, 0.3, 3.0), 0.1, sides=5, w1=0.07), "trunk")
    p.add(beam((0.0, 0.0, 2.1), (-0.8, -0.5, 3.1), 0.1, sides=5, w1=0.07), "trunk")
    col = canopy_col(rng)
    for (x, y, z, r) in [(0.0, 0.0, 4.0, 1.75), (1.15, 0.35, 3.45, 1.25), (-1.1, -0.45, 3.5, 1.3),
                         (0.1, -0.2, 5.05, 1.2)]:
        p.add(blob(r, 2, 0.13, rng, scale=(1, 1, 0.9), center=(x, y, z)), col)
    return p


def make_broadleaf_b():
    rng = seed("broadleaf_b")
    p = Prop("broadleaf_b")
    p.add(lathe([(0.28, -0.05), (0.2, 0.4), (0.15, 3.0)], 6, rot=0.5,
                colorfn=lambda r, s: "trunk" if s % 2 else "trunk_lt"))
    col = canopy_col(rng, "gold", "autumn", "autumn")
    for (x, y, z, r, sz) in [(0.0, 0.0, 4.7, 1.45, 1.45), (0.95, -0.25, 3.7, 0.85, 1.0),
                             (-0.85, 0.3, 3.9, 0.8, 1.0), (0.1, 0.1, 6.3, 0.7, 1.1)]:
        p.add(blob(r, 2, 0.12, rng, scale=(1, 1, sz), center=(x, y, z)), col)
    return p


def rock_col(rng, top="rock_lt", mid="rock", dark="rock_dk", moss=None):
    def f(face):
        nz = face.normal.z
        if moss and nz > 0.82:
            return moss
        if nz > 0.55:
            return top
        if nz < -0.2:
            return dark
        return pick(rng, mid, dark, 0.3)
    return f


def make_rock_a():
    rng = seed("rock_a")
    p = Prop("rock_a")
    p.add(hull(rock_points(rng, 44, 1.1, 0.85, 0.7, 0.3)), rock_col(rng))
    p.add(hull(rock_points(rng, 14, 0.38, 0.32, 0.28, 0.3, cx=0.95, cy=0.45)), rock_col(rng))
    return p


def make_rock_b():
    rng = seed("rock_b")
    p = Prop("rock_b")
    col = rock_col(rng, "ochre", "ochre", "ochre_dk", moss="meadow_dk")
    p.add(hull(rock_points(rng, 30, 1.0, 0.9, 0.95, 0.2)), col)
    p.add(hull(rock_points(rng, 20, 0.65, 0.55, 0.5, 0.25, cx=1.05, cy=-0.35)), col)
    p.add(hull(rock_points(rng, 14, 0.4, 0.35, 0.3, 0.25, cx=-0.8, cy=0.7)), col)
    return p


def make_rock_c():
    rng = seed("rock_c")
    p = Prop("rock_c")
    pts = rock_points(rng, 36, 0.55, 0.45, 1.25, 0.12)
    m = Matrix.Rotation(0.12, 4, "Y")
    p.add(hull([m @ q for q in pts]), rock_col(rng))
    p.add(hull(rock_points(rng, 14, 0.42, 0.36, 0.3, 0.25, cx=0.6, cy=0.35)), rock_col(rng))
    return p


def make_cliff():
    rng = seed("cliff_a")
    p = Prop("cliff_a")
    layers = [
        # cx, cy, cz, rx, ry, rz, n, top, mid, dark
        (0.0, 0.0, 0.0, 4.0, 2.4, 2.3, 30, "ochre", "ochre", "ochre_dk"),
        (-0.5, 0.2, 2.2, 3.1, 2.0, 2.0, 26, "rock_lt", "rock", "rock_dk"),
        (0.5, 0.0, 4.0, 2.1, 1.5, 1.6, 22, "ochre", "ochre", "ochre_dk"),
        (3.0, -0.5, 0.0, 1.5, 1.3, 1.8, 18, "rock_lt", "rock", "rock_dk"),
        (-3.5, 0.6, 0.0, 1.4, 1.2, 1.3, 16, "rock_lt", "rock", "rock_dk"),
    ]
    for cx, cy, cz, rx, ry, rz, n, a, b, c in layers:
        p.add(hull(rock_points(rng, n, rx, ry, rz, 0.15 if cz == 0 else 0.4, cx, cy, cz)),
              rock_col(rng, a, b, c, moss="meadow"))
    return p


def grass_blade(rng, base, yaw, h, w, lean):
    d = V(math.cos(yaw), math.sin(yaw), 0)
    tri = [base + V(w * math.cos(a), w * math.sin(a), 0) for a in (0, TAU / 3, 2 * TAU / 3)]
    midc = base + d * (lean * 0.35) + V(0, 0, h * 0.55)
    mid = [midc + (q - base) * 0.6 for q in tri]
    tip = [base + d * lean + V(0, 0, h)]
    return loft([tri, mid, tip], cap_bottom=False, fix=False)


def make_grass(name, n, spread, hmin, hmax):
    rng = seed(name)
    p = Prop(name)
    for i in range(n):
        a = rng.uniform(0, TAU)
        r = spread * math.sqrt(rng.random())
        base = V(r * math.cos(a), r * math.sin(a), -0.02)
        yaw = a + rng.uniform(-0.6, 0.6)
        p.add(grass_blade(rng, base, yaw, rng.uniform(hmin, hmax), 0.045, rng.uniform(0.08, 0.22)),
              rng.choice(["meadow", "meadow_dk", "leaf", "meadow"]))
    return p


def make_flowers():
    rng = seed("flowers_a")
    p = Prop("flowers_a")
    colours = ["coral", "gold", "purple", "cream", "pink", "coral"]
    for i in range(6):
        a = TAU * i / 6 + rng.uniform(-0.3, 0.3)
        r = rng.uniform(0.08, 0.32)
        base = V(r * math.cos(a), r * math.sin(a), -0.02)
        h = rng.uniform(0.35, 0.6)
        top = base + V(rng.uniform(-0.04, 0.04), rng.uniform(-0.04, 0.04), h)
        stem = loft([ring(0.018, base.z, 3, a, base.x, base.y), ring(0.012, top.z, 3, a, top.x, top.y)],
                    cap_bottom=False, cap_top=False, fix=False)
        p.add(stem, "leaf_dk")
        c = colours[i]
        head = lathe([(0, -0.03), (0.085, 0.0), (0.0, 0.035)], 5, rot=rng.uniform(0, TAU),
                     colorfn=lambda row, s, c=c: c if row == 1 else "gold" if c != "gold" else "coral")
        p.add(head, matrix=Matrix.Translation(top))
    for i in range(2):
        a = rng.uniform(0, TAU)
        p.add(grass_blade(rng, V(0.05 * math.cos(a), 0.05 * math.sin(a), -0.02), a, rng.uniform(0.15, 0.25),
                          0.05, 0.2), "meadow_dk")
    return p


def balloon_basket(p, rng, Zb, n_ropes=4):
    p.add(lathe([(0.7, 0.0), (0.8, 0.95)], 4, rot=math.pi / 4, cap_top=False,
                colorfn=lambda r, s: "wood" if s % 2 else "trunk_lt"), "wood")
    p.add(lathe([(0.86, 0.9), (0.9, 1.12), (0.75, 1.12), (0.72, 0.95)], 4, rot=math.pi / 4, cap_bottom=False,
                cap_top=False, fix=False), "trunk")
    for k in range(n_ropes):
        a = math.pi / 4 + TAU * k / n_ropes
        p0 = V(0.78 * math.cos(a), 0.78 * math.sin(a), 1.1)
        p1 = V(1.25 * math.cos(a), 1.25 * math.sin(a), Zb + 0.05)
        p.add(beam(p0, p1, 0.035, sides=3), "trunk_dk")
    p.add(box(0, 0, Zb - 0.9, 0.35, 0.35, 0.3), "ink")


def make_balloon_a():
    rng = seed("balloon_a")
    p = Prop("balloon_a")
    Zb = 4.2
    prof = [(1.25, 0.0), (2.4, 1.6), (4.5, 4.0), (6.4, 6.8), (7.3, 9.6), (7.2, 12.2), (6.1, 14.3),
            (4.0, 15.7), (1.7, 16.4), (0.0, 16.6)]
    segs = 12

    def col(row, s):
        if row < 0:
            return "ink"
        if row == 2:
            return "gold"
        return "coral" if s % 2 == 0 else "cream"

    p.add(lathe([(r, z + Zb) for r, z in prof], segs, colorfn=col, rot=0.0))
    balloon_basket(p, rng, Zb)
    return p


def make_balloon_b():
    rng = seed("balloon_b")
    p = Prop("balloon_b")
    Zb = 4.0
    prof = [(1.1, 0.0), (2.1, 1.4), (4.1, 3.6), (5.9, 6.2), (6.8, 8.9), (6.8, 11.4), (5.8, 13.5),
            (3.8, 14.9), (1.5, 15.6), (0.0, 15.8)]
    segs = 14

    def col(row, s):
        if row < 0:
            return "ink"
        if row in (0, 1):
            return "purple"
        if row == 2:
            return "gold" if s % 2 == 0 else "purple"
        if row in (3, 4):
            return "teal" if s % 2 == 0 else "cream"
        if row == 5:
            return "gold"
        return "teal" if row % 2 == 0 else "purple"

    p.add(lathe([(r, z + Zb) for r, z in prof], segs, colorfn=col, rot=0.1))
    balloon_basket(p, rng, Zb)
    return p


def torus(R, r, segs, rsegs, colorfn):
    part = Part()
    bm = part.bm
    grid = []
    for i in range(segs):
        a = TAU * i / segs
        c, s = math.cos(a), math.sin(a)
        row = []
        for j in range(rsegs):
            b = TAU * j / rsegs
            rr = R + r * math.cos(b)
            row.append(bm.verts.new(V(rr * c, rr * s, r * math.sin(b))))
        grid.append(row)
    for i in range(segs):
        for j in range(rsegs):
            i2, j2 = (i + 1) % segs, (j + 1) % rsegs
            f = bm.faces.new((grid[i][j], grid[i2][j], grid[i2][j2], grid[i][j2]))
            part.keys[f] = colorfn(i)
    return part.fix_normals()


def make_stall():
    rng = seed("stall_a")
    p = Prop("stall_a")
    # counter: front faces -Y (glTF +Z)
    p.add(box(0, -0.45, 0.5, 3.0, 0.9, 1.0), "wood")
    for k in range(6):
        x = -1.25 + k * 0.5
        p.add(box(x, -0.92, 0.5, 0.5, 0.06, 0.9), "teal" if k % 2 == 0 else "cream")
    p.add(box(0, -0.45, 1.04, 3.2, 1.05, 0.08), "cream")
    p.add(box(0, 0.85, 0.9, 3.0, 0.3, 1.8), "trunk")
    p.add(box(0, 0.75, 1.3, 2.9, 0.4, 0.06), "trunk_lt")
    # posts
    for sx in (-1.5, 1.5):
        p.add(box(sx, -0.95, 1.17, 0.1, 0.1, 2.35), "wood")
        p.add(box(sx, 1.0, 1.37, 0.1, 0.1, 2.75), "wood")
    # striped awning, sloping from back (high) to front (low)
    back, front = V(0, 1.15, 2.8), V(0, -1.45, 2.3)
    d = front - back
    ang = math.atan2(d.z, -d.y)  # downward slope toward -Y
    n = 7
    W = 3.5
    for k in range(n):
        x = -W / 2 + (k + 0.5) * W / n
        c = "coral" if k % 2 == 0 else "cream"
        part = box(0, 0, 0, W / n, d.length, 0.06)
        p.add(part, c, Matrix.Translation(V(x, (back.y + front.y) / 2, (back.z + front.z) / 2))
              @ Matrix.Rotation(-ang, 4, "X"))
        # scalloped valance
        x0, x1 = -W / 2 + k * W / n, -W / 2 + (k + 1) * W / n
        y = front.y - 0.02
        pts = []
        for yy in (y - 0.025, y + 0.025):
            pts += [V(x0, yy, front.z), V(x1, yy, front.z), V((x0 + x1) / 2, yy, front.z - 0.32),
                    V(x0 + 0.08, yy, front.z - 0.2), V(x1 - 0.08, yy, front.z - 0.2)]
        p.add(hull(pts), c)
    # sign on top
    p.add(box(0, -1.35, 2.75, 1.7, 0.08, 0.55), "teal")
    p.add(box(0, -1.4, 2.75, 1.5, 0.06, 0.4), "cream")
    p.add(box(-0.45, -1.44, 2.75, 0.18, 0.04, 0.18), "coral")
    p.add(box(0.0, -1.44, 2.75, 0.18, 0.04, 0.18), "gold")
    p.add(box(0.45, -1.44, 2.75, 0.18, 0.04, 0.18), "teal")
    # crates of fruit
    fruit = [["coral", "coral", "gold"], ["gold", "gold", "leaf"], ["leaf", "coral", "leaf_lt"]]
    for i, x in enumerate((-0.95, 0.0, 0.95)):
        p.add(box(x, -0.5, 1.2, 0.7, 0.5, 0.24), "trunk_lt")
        for j in range(5):
            fx = x + (j - 2) * 0.13 + rng.uniform(-0.02, 0.02)
            fy = -0.5 + rng.uniform(-0.1, 0.1)
            p.add(blob(0.1, 1, 0.06, rng, center=(fx, fy, 1.34)), fruit[i][j % 3])
    # lifebuoy hanging on the right front post
    lb = torus(0.32, 0.08, 12, 5, lambda i: "coral" if (i // 3) % 2 == 0 else "cream")
    p.add(lb, matrix=Matrix.Translation(V(1.62, -0.95, 1.55)) @ Matrix.Rotation(math.pi / 2, 4, "Y"))
    return p


def make_house():
    rng = seed("house_a")
    p = Prop("house_a")
    hx, hy, wz, rz = 3.0, 2.5, 3.0, 5.2
    p.add(box(0, 0, 0.15, 2 * hx + 0.3, 2 * hy + 0.3, 0.4), "rock")
    # gabled body (pentagon prism along X)
    pent = [(-hy, 0.3), (hy, 0.3), (hy, wz), (0, rz), (-hy, wz)]
    a = [V(-hx, y, z) for y, z in pent]
    b = [V(hx, y, z) for y, z in pent]
    p.add(loft([a, b]), "wall")
    # timber band under the eaves
    p.add(box(0, 0, wz - 0.05, 2 * hx + 0.04, 2 * hy + 0.04, 0.14), "trunk_lt")
    # roof: shingled rows on both slopes
    eave_y, eave_z = hy + 0.55, wz - 0.25
    ridge = V(0, 0, rz + 0.18)
    rows = 5
    for sgn in (-1, 1):
        eave = V(0, sgn * eave_y, eave_z)
        dvec = eave - ridge
        L = dvec.length
        theta = math.atan2(-dvec.z, abs(dvec.y))
        dn = dvec.normalized()
        nrm = V(0, sgn * math.sin(theta), math.cos(theta))
        for k in range(rows):
            t = (k + 0.5) / rows * L
            c = ridge + dn * t + nrm * (0.08 + 0.03 * k)
            slab = box(0, 0, 0, 2 * hx + 0.8, L / rows * 1.22, 0.13)
            key = "terracotta" if k % 2 == 0 else "terracotta_dk"
            rot = Matrix.Rotation(-sgn * (theta - math.radians(4)), 4, "X")
            p.add(slab, key, Matrix.Translation(c) @ rot)
    p.add(beam((-hx - 0.45, 0, ridge.z + 0.12), (hx + 0.45, 0, ridge.z + 0.12), 0.2, sides=4, rot=0.0),
          "terracotta_dk")
    # chimney
    p.add(box(1.5, 1.1, 5.0, 0.6, 0.6, 2.0), "rock")
    p.add(box(1.5, 1.1, 6.05, 0.78, 0.78, 0.16), "rock_dk")
    # door (front = -Y)
    fy = -hy
    p.add(box(0, fy - 0.03, 1.35, 1.25, 0.08, 2.15), "cream")
    p.add(box(0, fy - 0.07, 1.3, 1.0, 0.08, 1.95), "teal")
    p.add(box(0.33, fy - 0.13, 1.25, 0.1, 0.06, 0.1), "gold")
    p.add(box(0, fy - 0.35, 0.18, 1.5, 0.6, 0.18), "rock_lt")

    def window(c, axis):
        # c is wall-surface centre, axis 'y' (front/back) or 'x' (sides); outward sign in c
        if axis == "y":
            s = 1 if c.y > 0 else -1
            def B(dx, dz, w, d, h, off):
                return box(c.x + dx, c.y + s * off, c.z + dz, w, d, h)
        else:
            s = 1 if c.x > 0 else -1
            def B(dx, dz, w, d, h, off):
                return box(c.x + s * off, c.y + dx, c.z + dz, d, w, h)
        p.add(B(0, 0, 1.15, 0.1, 1.15, 0.03), "cream")
        p.add(B(0, 0, 0.9, 0.1, 0.9, 0.06), "glass")
        p.add(B(0, 0, 0.08, 0.1, 0.9, 0.08), "cream")
        p.add(B(0, 0, 0.9, 0.1, 0.08, 0.08), "cream")
        p.add(B(-0.82, 0, 0.42, 0.08, 1.1, 0.05), "coral")
        p.add(B(0.82, 0, 0.42, 0.08, 1.1, 0.05), "coral")
        p.add(B(0, -0.68, 1.15, 0.3, 0.22, 0.12), "wood")
        for k in range(4):
            fl = blob(0.11, 1, 0.1, rng)
            dx, dz, off = -0.42 + k * 0.28, -0.52, 0.14
            ctr = V(c.x + dx, c.y + s * off, c.z + dz) if axis == "y" else V(c.x + s * off, c.y + dx, c.z + dz)
            p.add(fl, ["pink", "gold", "coral", "purple"][k], Matrix.Translation(ctr))

    window(V(-1.75, fy, 1.75), "y")
    window(V(1.75, fy, 1.75), "y")
    window(V(-1.4, hy, 1.75), "y")
    window(V(1.4, hy, 1.75), "y")
    window(V(hx, 0, 1.75), "x")
    window(V(-hx, 0, 1.75), "x")
    # round gable windows
    for sx in (-1, 1):
        p.add(beam((sx * hx, 0, 4.0), (sx * (hx + 0.08), 0, 4.0), 0.42, sides=8), "cream")
        p.add(beam((sx * hx, 0, 4.0), (sx * (hx + 0.11), 0, 4.0), 0.3, sides=8), "glass")
    return p


def make_gate():
    p = Prop("gate")
    span = 14.0
    px = span / 2
    H = 6.4
    for sx in (-1, 1):
        x = sx * px
        p.add(lathe([(0.42, 0.0), (0.38, 0.3), (0.28, 0.42)], 8, cap_bottom=False), "rock_dk",
              Matrix.Translation(V(x, 0, 0)))
        band = lambda row, s: "coral" if row % 2 == 0 else "cream"
        prof = [(0.17, 0.35 + i * (H - 0.35) / 8) for i in range(9)]
        p.add(lathe(prof, 8, colorfn=band, cap_bottom=False), "cream", Matrix.Translation(V(x, 0, 0)))
        p.add(blob(0.26, 1, 0.0, None), "gold", Matrix.Translation(V(x, 0, H + 0.15)))
        # pennant flag
        flag = [V(x, -0.03, H - 0.05), V(x, -0.03, H - 0.75), V(x + sx * 1.1, -0.03, H - 0.42),
                V(x, 0.03, H - 0.05), V(x, 0.03, H - 0.75), V(x + sx * 1.1, 0.03, H - 0.42)]
        p.add(hull(flag), "teal" if sx < 0 else "coral")
    # checkered banner (faces +/-Y), opening along X
    x0, x1 = -px + 0.17, px - 0.17
    zb, zt = 4.55, 5.85
    cols, rows = 20, 2
    th = 0.05
    part = Part()
    bm = part.bm
    for side in (-1, 1):
        for r in range(rows):
            for c in range(cols):
                xa = x0 + (x1 - x0) * c / cols
                xb = x0 + (x1 - x0) * (c + 1) / cols
                za = zb + (zt - zb) * r / rows
                zc = zb + (zt - zb) * (r + 1) / rows
                y = side * th
                pts = [V(xa, y, za), V(xb, y, za), V(xb, y, zc), V(xa, y, zc)]
                face_poly(part, pts, "ink" if (r + c) % 2 == 0 else "cream", up=V(0, side, 0))
    p.add(part)
    p.add(box(0, 0, zt + 0.08, x1 - x0 + 0.1, 0.16, 0.16), "gold")
    p.add(box(0, 0, zb - 0.08, x1 - x0 + 0.1, 0.16, 0.16), "gold")
    p.add(box(x0 + 0.02, 0, (zb + zt) / 2, 0.08, 0.14, zt - zb), "gold")
    p.add(box(x1 - 0.02, 0, (zb + zt) / 2, 0.08, 0.14, zt - zb), "gold")
    return p


def make_barrier():
    p = Prop("barrier_seg")
    # jersey-style profile in XZ, extruded along Y (glTF Z), length 4 m centred
    prof = [(-0.3, 0.0), (0.3, 0.0), (0.3, 0.1), (0.17, 0.3), (0.13, 0.82), (-0.13, 0.82), (-0.17, 0.3),
            (-0.3, 0.1)]
    n = 4
    for k in range(n):
        y0, y1 = -2.0 + k * 4.0 / n, -2.0 + (k + 1) * 4.0 / n
        A = [V(x, y0, z) for x, z in prof]
        B = [V(x, y1, z) for x, z in prof]
        part = Part()
        bm = part.bm
        va = [bm.verts.new(q) for q in A]
        vb = [bm.verts.new(q) for q in B]
        m = len(prof)
        for i in range(m):
            i2 = (i + 1) % m
            if i == 0:
                continue  # no bottom
            bm.faces.new((va[i], va[i2], vb[i2], vb[i]))
        if k == 0:
            bm.faces.new(va)
        if k == n - 1:
            bm.faces.new(vb)
        # orient outward: centroid test
        bm.normal_update()
        ctr = V(0, (y0 + y1) / 2, 0.4)
        for f in bm.faces:
            if f.normal.dot(f.calc_center_median() - ctr) < 0:
                f.normal_flip()
        p.add(part, "coral" if k % 2 == 0 else "cream")
    # small top highlight strip
    return p


def make_kerb():
    p = Prop("kerb_seg")
    prof = [(-0.5, 0.0), (-0.5, 0.02), (-0.32, 0.075), (0.0, 0.09), (0.32, 0.075), (0.5, 0.02), (0.5, 0.0)]
    n = 4
    for k in range(n):
        y0, y1 = -1.0 + k * 2.0 / n, -1.0 + (k + 1) * 2.0 / n
        part = Part()
        bm = part.bm
        va = [bm.verts.new(V(x, y0, z)) for x, z in prof]
        vb = [bm.verts.new(V(x, y1, z)) for x, z in prof]
        for i in range(len(prof) - 1):
            bm.faces.new((va[i], va[i + 1], vb[i + 1], vb[i]))
        bm.normal_update()
        for f in bm.faces:
            if f.normal.z < -1e-4 or (abs(f.normal.z) < 1e-4 and f.normal.x * f.calc_center_median().x < 0):
                f.normal_flip()
        p.add(part, "coral" if k % 2 == 0 else "cream")
    return p


def make_post():
    p = Prop("post_a")
    H = 1.05

    def col(row, s):
        if row < 0:
            return "cream"
        return {0: "cream", 1: "ink", 2: "coral", 3: "cream"}.get(row, "ink")

    prof = [(0.09, 0.0), (0.09, 0.72), (0.09, 0.78), (0.09, 0.95), (0.09, H), (0.0, H + 0.08)]
    p.add(lathe(prof, 4, colorfn=col, rot=math.pi / 4, cap_bottom=False), "cream")
    p.add(box(0, -0.095, 0.865, 0.1, 0.02, 0.13), "gold")
    return p


def make_cloud():
    rng = seed("cloud_a")
    p = Prop("cloud_a")

    def col(face):
        nz = face.normal.z
        if nz < -0.35:
            return "peach"
        return "cloud"

    for (x, y, z, r) in [(0.0, 0.0, 2.0, 3.0), (-3.4, 0.3, 1.4, 2.3), (3.5, -0.2, 1.5, 2.4),
                         (-1.3, -0.6, 3.3, 2.1), (1.7, 0.6, 3.1, 2.2), (5.8, 0.2, 0.9, 1.4),
                         (-5.6, -0.2, 0.9, 1.3)]:
        p.add(blob(r, 2, 0.09, rng, scale=(1.0, 0.8, 0.85), center=(x, y, z), floor=0.0), col)
    return p


def make_bush_a():
    rng = seed("bush_a")
    p = Prop("bush_a")
    col = canopy_col(rng, "leaf_lt", "leaf", "leaf_dk")
    blobs = [(0.0, 0.0, 0.6, 0.78), (0.68, 0.25, 0.45, 0.55), (-0.62, -0.15, 0.47, 0.58),
             (0.1, 0.58, 0.42, 0.5)]
    for (x, y, z, r) in blobs:
        p.add(blob(r, 1, 0.1, rng, scale=(1, 1, 0.9), center=(x, y, z), floor=0.0), col)
    for k in range(7):
        x, y, z, r = blobs[k % len(blobs)]
        a = rng.uniform(0, TAU)
        e = rng.uniform(0.35, 1.0)
        d = V(math.cos(a) * math.cos(e), math.sin(a) * math.cos(e), math.sin(e) * 0.9)
        c = V(x, y, z) + d * (r * 0.92)
        p.add(lathe([(0, -0.07), (0.1, 0), (0, 0.07)], 5, rot=a,
                    colorfn=lambda row, s: "gold" if row == 0 else None),
              ["coral", "cream", "pink"][k % 3], Matrix.Translation(c))
    return p


# --------------------------------------------------------------------------
def build_all():
    bpy.ops.wm.read_factory_settings(use_empty=True)
    col = bpy.context.scene.collection
    props = [
        make_pine("pine_a", 5, 2.6, 2.6, 1.0, 1.2, 12, 0.68, 1.6, "pine_a"),
        make_pine("pine_b", 6, 1.75, 2.1, 1.2, 1.02, 10, 0.62, 1.8, "pine_b"),
        make_palm("palm_a", 6.4, 8, (1.4, 0.3), 9, 3.4, "palm_a", 3),
        make_palm("palm_b", 4.8, 6, (-0.6, -0.9), 8, 2.9, "palm_b", 2),
        make_broadleaf_a(),
        make_broadleaf_b(),
        make_bush_a(),
        make_rock_a(),
        make_rock_b(),
        make_rock_c(),
        make_cliff(),
        make_grass("grass_a", 7, 0.16, 0.45, 0.75),
        make_grass("grass_b", 11, 0.32, 0.25, 0.45),
        make_flowers(),
        make_balloon_a(),
        make_balloon_b(),
        make_stall(),
        make_house(),
        make_gate(),
        make_barrier(),
        make_kerb(),
        make_post(),
        make_cloud(),
    ]
    objs = [pr.build(col) for pr in props]
    return objs


def tri_count(ob):
    me = ob.data
    me.calc_loop_triangles()
    return len(me.loop_triangles)


def export(objs):
    os.makedirs(os.path.dirname(OUT), exist_ok=True)
    for o in bpy.context.scene.objects:
        o.select_set(o in objs)
    bpy.ops.export_scene.gltf(
        filepath=OUT,
        export_format="GLB",
        use_selection=True,
        export_apply=True,
        export_cameras=False,
        export_lights=False,
        export_yup=True,
        export_normals=True,
        export_texcoords=False,
        export_materials="EXPORT",
    )


def main():
    objs = build_all()
    total = 0
    for o in objs:
        t = tri_count(o)
        total += t
        d = o.dimensions
        print(f"{o.name:12s} tris={t:5d}  size(x,y,z)=({d.x:.2f},{d.y:.2f},{d.z:.2f})  mats={len(o.data.materials)}")
    print("total tris", total, "materials", len(MATS))
    export(objs)
    print("wrote", OUT, os.path.getsize(OUT), "bytes")


if __name__ == "__main__":
    main()
